const extApi = globalThis.browser || globalThis.chrome;

const CHAT_STREAM_STALL_MS = 300000;
const NO_OPENWEBUI_WORKSPACE_MODELS_WARNING =
  "No Open WebUI Workspace models found. Create a custom model in Open WebUI Workspace → Models.";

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
  apiKey: "",
  streamStallMs: CHAT_STREAM_STALL_MS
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

// Open WebUI serves its native chat/completions endpoints under /api (not /api/v1).
// Also detect Open WebUI on its default port 3000 when the user omitted /api
// (which normalizeBaseUrl turns into /v1), without matching LM Studio or Ollama.
function isOpenWebUiUrl(baseUrl) {
  try {
    const url = new URL(String(baseUrl || ""));
    const p = url.pathname.replace(/\/+$/, "") || "/";
    if (p === "/api" || p.endsWith("/api")) return true;
    if (url.port === "3000" && (p === "/" || p === "/v1")) return true;
    return false;
  } catch {
    return false;
  }
}

// Strict Open WebUI Workspace model predicate: custom Workspace models define
// info.base_model_id (or top-level base_model_id), whereas raw upstream base
// models (e.g. qwen3-14b, embedding models) do not.
function isOpenWebUiWorkspaceModel(entry) {
  if (!entry || typeof entry !== "object") return false;
  return Boolean(String(entry.info?.base_model_id || entry.base_model_id || "").trim());
}

function getOpenWebUiApiRoot(baseUrl) {
  const trimmed = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (/\/api$/i.test(trimmed)) return trimmed;
  if (/\/v1$/i.test(trimmed)) return `${trimmed.slice(0, -3)}/api`;
  return `${trimmed}/api`;
}

function generateChatMessageId(index) {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `msg-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildOpenWebUiChatPayload({ model, modelName, messages, pageContext, openWebUiChatId }) {
  const turns = Array.isArray(messages)
    ? messages.filter((m) => m && (m.role === "user" || m.role === "assistant"))
    : [];
  const firstUserTurn = turns.find((m) => m.role === "user");
  const firstUserText = extractContentText(firstUserTurn?.content).replace(/\s+/g, " ").trim();
  const rawTitle = String(pageContext?.title || firstUserText || "Local AI Chat").trim();
  const title = rawTitle.length > 60 ? `${rawTitle.slice(0, 57).trimEnd()}...` : rawTitle;

  const nowSec = Math.floor(Date.now() / 1000);
  const historyMap = {};
  const flatMessages = [];
  let prevId = null;

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const id = generateChatMessageId(i);
    const isAssistant = turn.role === "assistant";
    const textContent = extractContentText(turn.content);
    const hasImage = Array.isArray(turn.content) && turn.content.some((p) => p?.type === "image_url");
    const content = textContent || (hasImage ? "[Image attachment]" : "");
    const node = {
      id,
      parentId: prevId,
      childrenIds: [],
      role: isAssistant ? "assistant" : "user",
      content,
      timestamp: nowSec + i
    };
    if (isAssistant) {
      node.model = model;
      node.modelName = modelName || model;
      node.modelIdx = 0;
      node.done = true;
    } else {
      node.models = [model];
    }
    if (prevId && historyMap[prevId]) {
      historyMap[prevId].childrenIds.push(id);
    }
    historyMap[id] = node;
    flatMessages.push(node);
    prevId = id;
  }

  return {
    chat: {
      id: openWebUiChatId || "",
      title,
      models: [model],
      messages: flatMessages,
      history: {
        messages: historyMap,
        currentId: prevId
      },
      params: {},
      timestamp: Date.now()
    }
  };
}

async function syncOpenWebUiChatHistory({
  baseUrl,
  apiKey,
  model,
  modelName,
  messages,
  pageContext,
  openWebUiChatId,
  timeoutMs = 5000
}) {
  let timer = null;
  try {
    const apiRoot = getOpenWebUiApiRoot(baseUrl);
    const existingId = String(openWebUiChatId || "").trim();
    const url = existingId
      ? `${apiRoot}/v1/chats/${encodeURIComponent(existingId)}`
      : `${apiRoot}/v1/chats/new`;
    const payload = buildOpenWebUiChatPayload({
      model,
      modelName,
      messages,
      pageContext,
      openWebUiChatId: existingId
    });
    const ac = new AbortController();
    timer = setTimeout(() => {
      try { ac.abort(); } catch { /* ignore */ }
    }, timeoutMs);
    timer?.unref?.();

    const res = await fetch(url, {
      method: "POST",
      headers: buildAuthHeaders(apiKey, true),
      body: JSON.stringify(payload),
      signal: ac.signal
    });
    if (!res?.ok) {
      console.warn(`Open WebUI chat history sync failed: HTTP ${res?.status || "unknown"} from ${url}`);
      return null;
    }
    if (existingId) return existingId;
    const data = typeof res.json === "function" ? await res.json() : null;
    const newId = String(data?.id || "").trim();
    return newId || null;
  } catch (err) {
    console.warn("Open WebUI chat history sync failed:", err?.message || err);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function buildAuthHeaders(apiKey, includeContentType = true) {
  const headers = includeContentType ? { "Content-Type": "application/json" } : {};
  const key = String(apiKey || "").trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

// --- /chat/completions response parsing ----------------------------------------

// Extract text from a content field: plain strings, or arrays of content parts
// that carry text (OpenAI-style [{ type: "text", text: "..." }]).
function extractContentText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part.text === "string") return part.text;
        return "";
      })
      .join("");
  }
  return "";
}

// Extract the user-visible text from a streamed or non-streamed chat chunk.
// Falls back to reasoning fields (and output_text) when `content` is empty so
// reasoning-only responses still yield text instead of a blank bubble.
function extractChunkText(json) {
  const choices = Array.isArray(json?.choices) ? json.choices : [];
  const choice = choices[0] || {};
  const message = choice.message || choice.delta || {};
  const content = extractContentText(message.content);
  if (content) return content;
  const reasoning =
    extractContentText(message.reasoning_content) ||
    extractContentText(message.thinking) ||
    extractContentText(choice.delta?.thinking) ||
    extractContentText(choice.delta?.reasoning_content) ||
    extractContentText(choice.message?.reasoning_content);
  if (reasoning) return reasoning;
  return extractContentText(json.output_text) || extractContentText(message.output_text);
}

// Strip <think>...</think> blocks when a final answer follows them; when the
// entire output was inside <think> (e.g. max tokens hit), surface the think
// content instead of returning a blank string.
function processThinkBlocks(text, { surfaceThink = false } = {}) {
  const raw = String(text || "");
  if (!raw.includes("<think")) return raw.trim();
  const thinkBlocks = [];
  const remaining = raw.replace(/<think\b[^>]*>[\s\S]*?(<\/think>|$)/gi, (match) => {
    thinkBlocks.push(match);
    return "";
  });
  const answer = remaining.trim();
  if (answer) return answer;
  if (!surfaceThink) return "";
  return thinkBlocks
    .map((block) => block.replace(/^<think\b[^>]*>/i, "").replace(/<\/think>$/i, ""))
    .join("")
    .trim();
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

// Normalize workspace knowledge entries into Open WebUI's
// /api/chat/completions "files" schema:
//   [{ type: "collection" | "file" | ..., id: "<knowledge id>" }]
// Entries without an id are dropped.
function normalizeKnowledgeFiles(knowledge) {
  if (!Array.isArray(knowledge)) return null;
  const files = [];
  for (const entry of knowledge) {
    const id = String(entry?.id || "").trim();
    if (!id) continue;
    const type = String(entry?.type || "collection").trim() || "collection";
    files.push({ type, id });
  }
  return files.length > 0 ? files : null;
}

async function fetchAvailableModels(customBaseUrl, customApiKey) {
  const settings = await getSettings();
  const baseUrl = normalizeBaseUrl(customBaseUrl || settings.baseUrl);
  const apiKey = customApiKey !== undefined ? customApiKey : settings.apiKey;
  const openWebUi = isOpenWebUiUrl(baseUrl);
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
    // For Open WebUI, strictly return only Workspace models (those declaring base_model_id).
    if (openWebUi && !isOpenWebUiWorkspaceModel(entry)) continue;
    formatted.push(model.name !== model.id ? model : model.id);
  }
  return formatted;
}

extApi?.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "FETCH_MODELS") {
    (async () => {
      try {
        const settings = await getSettings();
        const baseUrl = normalizeBaseUrl(message.baseUrl || settings.baseUrl);
        const models = await fetchAvailableModels(message.baseUrl, message.apiKey);
        const payload = { ok: true, models };
        if (isOpenWebUiUrl(baseUrl) && models.length === 0) {
          payload.warning = NO_OPENWEBUI_WORKSPACE_MODELS_WARNING;
        }
        sendResponse(payload);
      } catch (err) {
        sendResponse({ ok: false, error: err.message, models: [] });
      }
    })();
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
  let cleanupActiveTimers = null;

  port.onDisconnect.addListener(() => {
    if (cleanupActiveTimers) cleanupActiveTimers();
    if (controller) controller.abort();
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.action === "STOP") {
      if (cleanupActiveTimers) cleanupActiveTimers();
      if (controller) controller.abort();
      return;
    }

    if (msg?.action !== "CHAT") return;

    controller = new AbortController();

    // Stall diagnostics are armed before fetch() and re-armed on every stream
    // chunk; they abort the request and post an ERROR if no headers or bytes
    // arrive within stallMs (default CHAT_STREAM_STALL_MS).
    let baseUrl = "";
    let waitTicker = null;
    let stallTimer = null;
    let timedOut = false;
    let responseHeadersReceived = false;
    let stallMs = CHAT_STREAM_STALL_MS;

    const clearWaitTicker = () => {
      if (waitTicker) {
        clearInterval(waitTicker);
        waitTicker = null;
      }
    };
    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };
    const cleanupTimers = () => {
      clearWaitTicker();
      clearStallTimer();
    };
    cleanupActiveTimers = cleanupTimers;

    const startWaitTicker = (fn) => {
      clearWaitTicker();
      waitTicker = setInterval(fn, 1000);
      waitTicker?.unref?.();
    };

    const armStallTimer = () => {
      clearStallTimer();
      stallTimer = setTimeout(() => {
        stallTimer = null;
        timedOut = true;
        clearWaitTicker();
        try { controller.abort(); } catch { /* stream already ended */ }
        const secs = Math.round(stallMs / 1000);
        const error = responseHeadersReceived
          ? `Stream stalled: no data received from ${baseUrl} within ${secs}s`
          : `Request timed out: no response from ${baseUrl} within ${secs}s`;
        port.postMessage({ type: "ERROR", error });
      }, stallMs);
      stallTimer?.unref?.();
    };

    try {
      const settings = await getSettings();
      const customStallMs = Number(settings.streamStallMs);
      if (Number.isFinite(customStallMs) && customStallMs > 0) {
        stallMs = customStallMs;
      }
      baseUrl = normalizeBaseUrl(settings.baseUrl);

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
      port.postMessage({ type: "STATUS", status: `Connecting to ${baseUrl} (${model})...` });

      let systemContent = settings.systemPrompt || DEFAULT_SETTINGS.systemPrompt;
      if (msg.pageContext?.text) {
        const snippet = msg.pageContext.text.slice(0, Number(settings.maxContextChars) || 12000);
        systemContent += `\n\n--- CURRENT WEBPAGE CONTEXT ---\nTitle: ${msg.pageContext.title || ""}\nURL: ${msg.pageContext.url || ""}\nContent:\n${snippet}`;
      }

      const fullMessages = [{ role: "system", content: systemContent }, ...(msg.messages || [])];

      // Open WebUI workspace models declare knowledge; forward it as `files`
      // while keeping stream: true so Open WebUI streams SSE tokens as soon as
      // RAG retrieval completes (and still falls back to JSON parsing if the
      // server responds with application/json).
      if (!modelCatalog.has(model)) {
        try {
          await fetchAvailableModels(baseUrl);
        } catch (error) {
          // Metadata is optional; chat can proceed without knowledge files.
        }
      }

      const requestBody = { model, messages: fullMessages, stream: true, max_tokens: 2048 };
      const meta = modelCatalog.get(model);
      const knowledge = Array.isArray(meta?.knowledge) ? meta.knowledge : null;
      const files = normalizeKnowledgeFiles(knowledge);
      if (files) {
        requestBody.files = files;
      }

      // Keep the MV3 service worker port alive while the server spins up.
      // RAG retrieval + GPU inference can take minutes before HTTP headers
      // arrive, so post an elapsed-time STATUS every second and arm the
      // timeout so a hung request never waits forever.
      const waitStartedAt = Date.now();
      const postWaitStatus = () => {
        if (timedOut) return;
        const elapsed = Math.floor((Date.now() - waitStartedAt) / 1000);
        port.postMessage({
          type: "STATUS",
          status: `Waiting for Open WebUI response (${elapsed}s)...`
        });
      };
      startWaitTicker(postWaitStatus);
      armStallTimer();

      let response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: buildAuthHeaders(settings.apiKey),
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });
      responseHeadersReceived = true;
      clearWaitTicker();
      clearStallTimer();
      if (timedOut) return;

      // Report the HTTP status immediately so the sidebar shows progress
      // while the body is read (especially for non-streaming JSON responses).
      const responseContentType = String(response.headers?.get?.("content-type") || "unknown");
      port.postMessage({
        type: "STATUS",
        status: `HTTP ${response.status} (${responseContentType}) — reading response...`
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
          const retryFiles = normalizeKnowledgeFiles(meta.knowledge);
          if (retryFiles) {
            retryBody.files = retryFiles;
          }
          responseHeadersReceived = false;
          startWaitTicker(postWaitStatus);
          armStallTimer();
          response = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: buildAuthHeaders(settings.apiKey),
            body: JSON.stringify(retryBody),
            signal: controller.signal
          });
          responseHeadersReceived = true;
          clearWaitTicker();
          clearStallTimer();
          if (timedOut) return;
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

      const reader = response.body?.getReader ? response.body.getReader() : null;
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let rawBodyText = "";
      let assistantText = "";
      let postedText = "";
      let pendingText = "";
      let chunkCount = 0;
      let receivedChars = 0;

      // Progress: post "Receiving stream (N chunks, M chars)..." for every
      // chunk read so the sidebar shows real-time status while waiting.
      const postStreamStatus = () => {
        port.postMessage({
          type: "STATUS",
          status: `Receiving stream (${chunkCount} chunks, ${receivedChars} chars)...`
        });
      };

      // Post any answer text that processThinkBlocks now accepts. While the
      // model is still inside an open <think> block this yields "", so the
      // stream is never cut short on empty-content intermediate chunks.
      const postNewText = (surfaceThink) => {
        const finalText = processThinkBlocks(assistantText, { surfaceThink });
        if (finalText.startsWith(postedText)) {
          const rest = finalText.slice(postedText.length);
          if (rest) {
            port.postMessage({ type: "CHUNK", content: rest });
            postedText = finalText;
          }
        }
        return finalText;
      };

      const processJsonChunk = (json) => {
        if (typeof json?.model === "string" && json.model && json.model !== model) {
          model = json.model;
          port.postMessage({ type: "MODEL", model });
        }
        const choice = Array.isArray(json?.choices) ? json.choices[0] : null;
        const message = choice ? (choice.message || choice.delta || {}) : {};
        const contentText = extractContentText(message.content);
        const text = extractChunkText(json);
        if (!text) return;
        receivedChars += text.length;
        if (!contentText) {
          // No content in this chunk: the text is reasoning or output_text.
          // Hold it back — if the final answer still arrives later it is
          // dropped, and if the stream ends here we surface it instead of
          // returning a blank bubble.
          pendingText += text;
          if (!postedText) port.postMessage({ type: "THINKING" });
          return;
        }
        // A real answer follows the buffered reasoning.
        pendingText = "";
        assistantText += text;
        postNewText(false);
      };

      // Accept SSE "data: {...}" and "data:{...}" variants alike.
      const processSseLine = (line) => {
        const trimmed = line.trim();
        const dataMatch = trimmed.match(/^data:(.*)$/);
        if (!dataMatch) return false;
        const payload = dataMatch[1].trim();
        if (payload === "[DONE]") return true;
        if (payload) {
          try {
            processJsonChunk(JSON.parse(payload));
          } catch {
            // Ignore partial or malformed frames.
          }
        }
        return false;
      };

      armStallTimer();
      if (reader) {
        let sawDone = false;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          chunkCount++;
          const chunkText = decoder.decode(value, { stream: true });
          rawBodyText += chunkText;
          buffer += chunkText;

          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            if (processSseLine(rawLine)) {
              sawDone = true;
              break;
            }
          }
          armStallTimer();
          postStreamStatus();
          if (sawDone) break;
        }
        const flushed = decoder.decode();
        if (flushed) {
          rawBodyText += flushed;
          buffer += flushed;
        }
        if (buffer.trim()) {
          processSseLine(buffer);
          buffer = "";
        }
      } else if (typeof response.text === "function") {
        rawBodyText = await response.text();
      }
      clearStallTimer();
      if (timedOut) return;

      // Some servers answer with application/json even when streaming was
      // requested; fall back to parsing the accumulated body.
      if (!assistantText && rawBodyText) {
        try {
          processJsonChunk(JSON.parse(rawBodyText));
        } catch {
          // Not JSON; SSE parsing above already handled text frames.
        }
      }

      if (!assistantText) assistantText = pendingText;
      const finalText = postNewText(true);

      if (!finalText.trim()) {
        // 200 OK but nothing visible: report the diagnostic details so the
        // user can see what came back instead of a blank bubble.
        // Extract non-standard Open WebUI JSON fields for debugging.
        let detail = "", apiError = "", choicesText = "", choicesDeltaText = "";
        try {
          const parsed = JSON.parse(rawBodyText);
          const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : {};
          const message = choice.message || choice.delta || {};
          choicesText = extractContentText(message.content);
          choicesDeltaText = extractContentText(choice.text || choice.delta?.text || "");
          detail = extractContentText(parsed.detail || parsed.error?.message || "");
          apiError = extractContentText(parsed.error?.message || "");
        } catch {
          // Not JSON; keep defaults empty.
        }
        const contentType = String(response.headers?.get?.("content-type") || "unknown");
        const rawPreview = rawBodyText.slice(0, 200);
        const elapsedSecs = Math.floor((Date.now() - waitStartedAt) / 1000);
        port.postMessage({
          type: "ERROR",
          error: `Empty response from model (0 tokens returned); HTTP ${response.status}; Content-Type: ${contentType}; chunks: ${chunkCount}; elapsed(s): ${elapsedSecs}; detail: "${detail}"; apiError: "${apiError}"; choices.content: "${choicesText}"; choices.delta.text: "${choicesDeltaText}"; raw: "${rawPreview}"`
        });
        return;
      }

      if (isOpenWebUiUrl(baseUrl) && finalText.trim()) {
        const syncedChatId = await syncOpenWebUiChatHistory({
          baseUrl,
          apiKey: settings.apiKey,
          model,
          modelName: meta?.name || model,
          messages: [...(msg.messages || []), { role: "assistant", content: finalText }],
          pageContext: msg.pageContext || null,
          openWebUiChatId: msg.openWebUiChatId || null
        });
        if (syncedChatId && !msg.openWebUiChatId) {
          port.postMessage({ type: "OPENWEBUI_CHAT_ID", chatId: syncedChatId });
        }
      }

      port.postMessage({ type: "DONE" });
    } catch (err) {
      if (!timedOut && err.name !== "AbortError") {
        port.postMessage({ type: "ERROR", error: err.message || "Connection failed." });
      }
    } finally {
      cleanupTimers();
      if (cleanupActiveTimers === cleanupTimers) cleanupActiveTimers = null;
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
    getModelId,
    extractContentText,
    extractChunkText,
    normalizeKnowledgeFiles,
    processThinkBlocks,
    isOpenWebUiUrl,
    isOpenWebUiWorkspaceModel,
    buildOpenWebUiChatPayload,
    syncOpenWebUiChatHistory,
    CHAT_STREAM_STALL_MS
  };
}
