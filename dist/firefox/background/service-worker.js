const extApi = globalThis.browser || globalThis.chrome;

function initSidePanel() {
  if (extApi?.sidePanel?.setOptions) {
    extApi.sidePanel.setOptions({ path: "sidebar/sidebar.html", enabled: true }).catch(() => {});
  }
  if (extApi?.sidePanel?.setPanelBehavior) {
    extApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

initSidePanel();
extApi?.runtime?.onInstalled?.addListener(() => initSidePanel());
extApi?.runtime?.onStartup?.addListener(() => initSidePanel());

// Only attach action.onClicked in Firefox (where sidebarAction exists);
// in Edge/Chrome, attaching action.onClicked overrides openPanelOnActionClick!
if (extApi?.sidebarAction?.toggle) {
  extApi.action?.onClicked?.addListener(() => {
    extApi.sidebarAction.toggle();
  });
}
const DEFAULT_SETTINGS = {
  provider: "lmstudio",
  baseUrl: "http://127.0.0.1:1234/v1",
  model: "",
  systemPrompt: "You are a helpful AI assistant. Use the provided webpage context to answer the user's questions accurately and concisely.",
  maxContextChars: 12000,
  apiKey: ""
};

function normalizeBaseUrl(rawUrl) {
  let u = String(rawUrl || DEFAULT_SETTINGS.baseUrl).trim().replace(/\/+$/, "");
  const lower = u.toLowerCase();
  // Open WebUI exposes native endpoints under /api, not /api/v1.
  if (lower.endsWith("/api/v1")) return u.slice(0, -3);
  if (lower.endsWith("/api")) return u;
  if (!lower.endsWith("/v1")) u += "/v1";
  return u;
}

function buildAuthHeaders(apiKey, includeContentType = true) {
  const headers = includeContentType ? { "Content-Type": "application/json" } : {};
  const key = String(apiKey || "").trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

function isRestricted(url) {
  if (!url || typeof url !== "string") return true;
  return /^(chrome|edge|about|chrome-extension|moz-extension):/i.test(url);
}

async function getSettings() {
  const stored = await extApi?.storage.local.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

function normalizeModelEntry(entry) {
  if (entry == null) return null;
  if (typeof entry === "string") {
    const id = entry.trim();
    return id ? { id, name: id } : null;
  }
  // Canonical id first; Open WebUI may nest id/name under info.
  const id = String(entry.id || entry.info?.id || entry.model || entry.name || entry.info?.name || "").trim();
  if (!id) return null;
  const name = String(entry.name || entry.info?.name || id).trim() || id;
  return { id, name };
}

// Always use the exact model id (slug) as the value, never the display name.
function getModelId(entry) {
  if (entry == null) return "";
  if (typeof entry === "string") return entry.trim();
  return String(entry.id || entry.info?.id || entry.model || entry.name || entry.info?.name || "").trim();
}

// Cache model metadata by canonical id so we can resolve stale names/ids and
// forward Open WebUI workspace knowledge.
const modelCatalog = new Map();

function cacheModelMetadata(entry) {
  const model = normalizeModelEntry(entry);
  if (!model) return null;
  modelCatalog.set(model.id, {
    id: model.id,
    name: model.name,
    baseModelId: String(entry?.base_model_id || entry?.info?.base_model_id || "").trim(),
    systemPrompt: String(entry?.info?.params?.system || entry?.params?.system || "").trim(),
    knowledge: extractKnowledge(entry)
  });
  return model;
}

function resolveModelId(rawValue) {
  const raw = String(rawValue == null ? "" : rawValue).trim();
  if (!raw) return "";

  if (modelCatalog.has(raw)) return raw;

  // Resolve stale display names (or legacy aliases) to a canonical id.
  for (const item of modelCatalog.values()) {
    if (item?.name === raw) return item.id;
  }
  for (const item of modelCatalog.values()) {
    if (item?.id && item.id.toLowerCase() === raw.toLowerCase()) return item.id;
    if (item?.name && item.name.toLowerCase() === raw.toLowerCase()) return item.id;
  }
  return raw;
}

function extractKnowledge(entry) {
  if (!entry || typeof entry !== "object") return null;
  const knowledge =
    entry.info?.meta?.knowledge || entry.meta?.knowledge || entry.knowledge || null;
  return Array.isArray(knowledge) && knowledge.length > 0 ? knowledge : null;
}

async function fetchAvailableModels(customBaseUrl, customApiKey) {
  const settings = await getSettings();
  const baseUrl = normalizeBaseUrl(customBaseUrl || settings.baseUrl);
  const apiKey = customApiKey !== undefined ? customApiKey : settings.apiKey;
  const res = await fetch(`${baseUrl}/models`, {
    headers: buildAuthHeaders(apiKey, false)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${baseUrl}/models`);
  const data = await res.json();
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
    ? data.models
    : [];

  const formatted = [];
  for (const entry of list) {
    const model = cacheModelMetadata(entry);
    if (!model) continue;
    formatted.push(model.name !== model.id ? model : model.id);
  }
  return formatted;
}

extApi?.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "FETCH_MODELS") {
    fetchAvailableModels(message.baseUrl, message.apiKey)
      .then((models) => sendResponse({ ok: true, models }))
      .catch((err) => sendResponse({ ok: false, error: err.message, models: [] }));
    return true;
  }

  if (message?.type === "GET_PAGE_CONTEXT") {
    (async () => {
      try {
        const [tab] = await extApi?.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tab || !tab.id || isRestricted(tab.url)) {
          sendResponse({ error: "Cannot read browser system pages." });
          return;
        }
        await extApi?.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content/extractor.js"]
        });
        const result = await extApi?.tabs.sendMessage(tab.id, { type: "EXTRACT_TEXT" });
        sendResponse(result || { error: "Empty page response." });
      } catch (err) {
        sendResponse({ error: err.message || "Failed to read tab." });
      }
    })();
    return true;
  }
});

extApi?.runtime.onConnect.addListener((port) => {
  if (port.name !== "ai-stream") return;
  let controller = null;

  port.onDisconnect.addListener(() => {
    if (controller) controller.abort();
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.action === "STOP") {
      if (controller) controller.abort();
      return;
    }

    if (msg?.action !== "CHAT") return;

    controller = new AbortController();

    try {
      const settings = await getSettings();
      const baseUrl = normalizeBaseUrl(settings.baseUrl);

      let requestedModel =
        getModelId(msg.modelOverride) ||
        getModelId(settings.defaultModel) ||
        getModelId(settings.model);
      let models = [];
      let model = resolveModelId(requestedModel);

      // Refresh catalog when we need to resolve a stale name/id or auto-select.
      if (!model || !modelCatalog.has(model)) {
        try {
          models = await fetchAvailableModels(baseUrl);
        } catch (error) {
          models = [];
        }
        model = resolveModelId(requestedModel);
        if (!model) model = getModelId(models[0]);
      }

      if (!model) {
        port.postMessage({ type: "ERROR", error: "No model loaded in LM Studio / Ollama." });
        return;
      }
      port.postMessage({ type: "MODEL", model });

      let systemContent = settings.systemPrompt || DEFAULT_SETTINGS.systemPrompt;
      if (msg.pageContext?.text) {
        const snippet = msg.pageContext.text.slice(0, Number(settings.maxContextChars) || 12000);
        systemContent += `\n\n--- CURRENT WEBPAGE CONTEXT ---\nTitle: ${msg.pageContext.title || ""}\nURL: ${msg.pageContext.url || ""}\nContent:\n${snippet}`;
      }

      const fullMessages = [{ role: "system", content: systemContent }, ...(msg.messages || [])];

      // Open WebUI workspace models declare knowledge; forward it as `files`.
      if (!modelCatalog.has(model)) {
        try {
          await fetchAvailableModels(baseUrl);
        } catch (error) {
          // Metadata is optional; chat can proceed without knowledge files.
        }
      }

      const requestBody = { model, messages: fullMessages, stream: true };
      const meta = modelCatalog.get(model);
      const knowledge = Array.isArray(meta?.knowledge) ? meta.knowledge : null;
      if (knowledge && knowledge.length > 0) {
        requestBody.files = knowledge;
      }

      let response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: buildAuthHeaders(settings.apiKey),
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });

      // Open WebUI workspace models can be listed while their base model is not
      // loaded. When the server says "Model not found" and we know the
      // workspace's base model, retry once against it with the workspace
      // system prompt and knowledge attached.
      if (!response.ok && response.status === 400) {
        const firstError = await response.text();
        if (firstError.includes("Model not found") && meta?.baseModelId) {
          const retryBody = { ...requestBody, model: meta.baseModelId };
          if (meta.systemPrompt && !requestBody.messages.some((m) => m?.content === meta.systemPrompt)) {
            retryBody.messages = [{ role: "system", content: meta.systemPrompt }, ...requestBody.messages];
          }
          if (Array.isArray(meta.knowledge) && meta.knowledge.length > 0) {
            retryBody.files = meta.knowledge;
          }
          response = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: buildAuthHeaders(settings.apiKey),
            body: JSON.stringify(retryBody),
            signal: controller.signal
          });
        }
      }

      if (!response.ok) {
        const errText = await response.text();
        port.postMessage({
          type: "ERROR",
          error: `HTTP ${response.status}: ${errText} (model: "${model}", base_model: "${meta?.baseModelId || "none"}")`
        });
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") {
            port.postMessage({ type: "DONE" });
            return;
          }
          try {
            const json = JSON.parse(payload);
            if (typeof json.model === "string" && json.model && json.model !== model) {
              model = json.model;
              port.postMessage({ type: "MODEL", model });
            }
            const delta = json.choices?.[0]?.delta || {};
            if (delta.reasoning_content || delta.reasoning) {
              port.postMessage({ type: "THINKING" });
            }
            if (typeof delta.content === "string" && delta.content.length > 0) {
              port.postMessage({ type: "CHUNK", content: delta.content });
            }
          } catch {
            // Ignore partial JSON frames
          }
        }
      }

      port.postMessage({ type: "DONE" });
    } catch (err) {
      if (err.name !== "AbortError") {
        port.postMessage({ type: "ERROR", error: err.message || "Connection failed." });
      }
    }
  });
});

if (typeof module !== "undefined") {
  module.exports = {
    isRestricted,
    fetchAvailableModels,
    DEFAULT_SETTINGS,
    initSidePanel,
    normalizeBaseUrl,
    buildAuthHeaders,
    normalizeModelEntry,
    getModelId
  };
}