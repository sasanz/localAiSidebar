const modelSelect = globalThis.document?.getElementById("model-select");
const newChatBtn = globalThis.document?.getElementById("new-chat-btn");
const optionsBtn = globalThis.document?.getElementById("options-btn");
const includePageToggle = globalThis.document?.getElementById("include-page-toggle");
const pageStatus = globalThis.document?.getElementById("page-status");
const refreshPageBtn = globalThis.document?.getElementById("refresh-page-btn");
const chatMessages = globalThis.document?.getElementById("chat-messages");
const welcomeState = globalThis.document?.getElementById("welcome-state");
const userInput = globalThis.document?.getElementById("user-input");
const templateSelect = globalThis.document?.getElementById("template-select");
const saveTemplateBtn = globalThis.document?.getElementById("save-template-btn");
const deleteTemplateBtn = globalThis.document?.getElementById("delete-template-btn");
const sendBtn = globalThis.document?.getElementById("send-btn");
const stopBtn = globalThis.document?.getElementById("stop-btn");
const attachBtn = globalThis.document?.getElementById("attach-btn");
const fileInput = globalThis.document?.getElementById("file-input");
const attachmentList = globalThis.document?.getElementById("attachment-list");
const summarizeBtn = globalThis.document?.getElementById("btn-summarize");
const draftReplyBtn = globalThis.document?.getElementById("btn-draft-reply");
const keyTakeawaysBtn = globalThis.document?.getElementById("btn-key-takeaways");
const providerBadge = globalThis.document?.getElementById("provider-badge");
const providerSelect = globalThis.document?.getElementById("sidebar-provider-select");

const PROVIDER_LABELS = {
  lmstudio: "LM Studio",
  ollama: "Ollama",
  openwebui: "Open WebUI",
  custom: "Custom",
};

const PROVIDER_DEFAULTS = {
  lmstudio: { baseUrl: "http://localhost:1234/v1", apiKey: "", defaultModel: "" },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", defaultModel: "" },
  openwebui: { baseUrl: "http://localhost:3000/api", apiKey: "", defaultModel: "" },
  custom: { baseUrl: "http://127.0.0.1:8080/v1", apiKey: "", defaultModel: "" },
};

let conversationHistory = [];
let pendingAttachments = [];
let currentPageContext = null;
let activePort = null;
let activeAssistantBubble = null;
let activeAssistantHasText = false;
let currentProvider = "lmstudio";
let currentBaseUrl = "";
let suppressStorageReload = false;
let currentOpenWebUiChatId = null;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderMarkdown(text) {
  const codeBlocks = [];
  let src = String(text).replace(/```(\w*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
    const idx = codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`) - 1;
    return `@@CODEBLOCK_${idx}@@`;
  });

  const lines = src.split("\n");
  const out = [];
  let i = 0;

  const formatInline = (str) => {
    let s = escapeHtml(str).replace(/&lt;br\s*\/?&gt;/gi, "<br>");
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    return s;
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
      const headers = line.trim().replace(/^\|+|\|+$/g, "").split("|").map((c) => formatInline(c.trim()));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().replace(/^\|+|\|+$/g, "").split("|").map((c) => formatInline(c.trim()));
        rows.push(cells);
        i++;
      }
      let tableHtml = '<div class="table-wrap"><table><thead><tr>' + headers.map((h) => `<th>${h}</th>`).join("") + "</tr></thead><tbody>";
      for (const r of rows) {
        tableHtml += "<tr>" + headers.map((_h, idx) => `<td>${r[idx] || ""}</td>`).join("") + "</tr>";
      }
      tableHtml += "</tbody></table></div>";
      out.push(tableHtml);
      continue;
    }

    const hMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length + 1;
      out.push(`<h${level}>${formatInline(hMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*---+\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }

    out.push(formatInline(line));
    i++;
  }

  let html = out.join("<br>").replace(/(<br>)+(<div class="table-wrap">|<h[234]>|<hr>)/g, "$2").replace(/(<\/div>|<\/h[234]>|<hr>)(<br>)+/g, "$1");
  html = html.replace(/@@CODEBLOCK_(\d+)@@/g, (_m, idx) => codeBlocks[Number(idx)] || "");
  return html;
}

function renderAttachments() {
  if (!attachmentList) return;
  attachmentList.innerHTML = "";
  if (pendingAttachments.length === 0) {
    attachmentList.hidden = true;
    return;
  }
  attachmentList.hidden = false;
  pendingAttachments.forEach((att, idx) => {
    const pill = document.createElement("div");
    pill.className = "attachment-pill";
    pill.innerHTML = `<span>${escapeHtml(att.name)}</span><button type="button" title="Remove">×</button>`;
    pill.querySelector("button").addEventListener("click", () => {
      pendingAttachments.splice(idx, 1);
      renderAttachments();
    });
    attachmentList.appendChild(pill);
  });
}

function setStreamingState(isStreaming) {
  if (sendBtn) sendBtn.hidden = isStreaming;
  if (stopBtn) stopBtn.hidden = !isStreaming;
}

function normalizeBaseUrl(rawUrl) {
  let u = String(rawUrl || "http://127.0.0.1:1234/v1").trim().replace(/\/+$/, "");
  const lower = u.toLowerCase();
  // Open WebUI exposes native endpoints under /api, not /api/v1.
  if (lower.endsWith("/api/v1")) return u.slice(0, -3);
  if (lower.endsWith("/api")) return u;
  if (!lower.endsWith("/v1")) u += "/v1";
  return u;
}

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

function isOpenWebUiWorkspaceModel(entry) {
  if (!entry || typeof entry !== "object") return false;
  return Boolean(String(entry.info?.base_model_id || entry.base_model_id || "").trim());
}

function isOpenWebUiActive(stored) {
  const providerId =
    stored?.provider ||
    globalThis.document?.getElementById("sidebar-provider-select")?.value ||
    providerSelect?.value ||
    currentProvider;
  if (providerId === "openwebui") return true;
  const baseUrl = stored?.baseUrl || currentBaseUrl;
  return Boolean(baseUrl && isOpenWebUiUrl(baseUrl));
}

function buildAuthHeaders(apiKey, includeContentType = true) {
  const headers = includeContentType ? { "Content-Type": "application/json" } : {};
  const key = String(apiKey || "").trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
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

function resolveModelSelection(models, requestedValue) {
  const raw = String(requestedValue == null ? "" : requestedValue).trim();
  if (!raw) return "";
  const list = Array.isArray(models) ? models : [];
  const exactId = list.find((m) => m.id === raw);
  if (exactId) return exactId.id;
  const exactName = list.find((m) => m.name === raw);
  if (exactName) return exactName.id;
  const lower = raw.toLowerCase();
  const ci = list.find((m) => m.id.toLowerCase() === lower || m.name.toLowerCase() === lower);
  return ci ? ci.id : "";
}

function normalizeModelList(list) {
  return Array.isArray(list) ? list.map(normalizeModelEntry).filter(Boolean) : [];
}

function getProviderProfile(stored, providerId) {
  const id = PROVIDER_DEFAULTS[providerId] ? providerId : "lmstudio";
  const profiles = stored?.providers && typeof stored.providers === "object" ? stored.providers : {};
  const saved = profiles[id] && typeof profiles[id] === "object" ? profiles[id] : null;
  const defaults = PROVIDER_DEFAULTS[id] || PROVIDER_DEFAULTS.lmstudio;

  if (saved) {
    return {
      baseUrl: String(saved.baseUrl || defaults.baseUrl),
      apiKey: String(saved.apiKey || ""),
      defaultModel: String(saved.defaultModel || saved.model || ""),
    };
  }

  // Backward compat: use top-level active settings when switching to the active provider
  // and no explicit profile has been saved yet.
  if (stored?.provider === id) {
    return {
      baseUrl: String(stored.baseUrl || defaults.baseUrl),
      apiKey: String(stored.apiKey || ""),
      defaultModel: String(stored.defaultModel || stored.model || ""),
    };
  }

  return { ...defaults };
}

function syncProviderUi(providerId) {
  const id = PROVIDER_DEFAULTS[providerId] ? providerId : "lmstudio";
  const label = PROVIDER_LABELS[id] || PROVIDER_LABELS.custom;
  currentProvider = id;

  if (providerSelect) providerSelect.value = id;
  if (providerBadge) {
    providerBadge.textContent = label;
    providerBadge.dataset.provider = id;
    providerBadge.title = `Active provider: ${label}`;
  }
  return id;
}

async function refreshProviderStatus() {
  const api = globalThis.browser || globalThis.chrome;
  let provider = "lmstudio";
  try {
    const stored = await api?.storage?.local?.get?.({ provider: "lmstudio", baseUrl: "" });
    if (stored?.provider && PROVIDER_DEFAULTS[stored.provider]) provider = stored.provider;
    if (typeof stored?.baseUrl === "string") currentBaseUrl = stored.baseUrl;
  } catch (error) {
    // Keep the previous/default selection on storage errors.
  }

  syncProviderUi(provider);
  return provider;
}

async function switchProvider(providerId) {
  const api = globalThis.browser || globalThis.chrome;
  const id = PROVIDER_DEFAULTS[providerId] ? providerId : "lmstudio";
  currentOpenWebUiChatId = null;
  syncProviderUi(id);

  if (!api?.storage?.local?.get || !api?.storage?.local?.set) {
    await loadModels();
    return id;
  }

  try {
    const stored = await api.storage.local.get(null);
    const profile = getProviderProfile(stored, id);
    const providers = {
      ...(stored?.providers && typeof stored.providers === "object" ? stored.providers : {}),
      [id]: profile,
    };

    await api.storage.local.set({
      provider: id,
      providers,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: profile.defaultModel,
      defaultModel: profile.defaultModel,
      selectedModel: profile.defaultModel,
    });
    currentBaseUrl = profile.baseUrl;
  } catch (error) {
    console.error("Failed to switch provider:", error);
  }

  await loadModels();
  return id;
}

async function loadModels() {
  const api = globalThis.browser || globalThis.chrome;
  try {
    let models = [];
    let fetchOk = false;
    let stored = null;
    let warning = "";

    if (api?.storage?.local?.get) {
      stored = await api.storage.local.get(null).catch(() => null);
    }

    if (stored?.provider && PROVIDER_DEFAULTS[stored.provider]) {
      currentProvider = stored.provider;
    }
    if (typeof stored?.baseUrl === "string") {
      currentBaseUrl = stored.baseUrl;
    }
    const openWebUi = isOpenWebUiActive(stored);

    if (api?.runtime?.sendMessage) {
      const res = await api.runtime.sendMessage({ type: "FETCH_MODELS" }).catch(() => null);
      if (res?.warning) warning = String(res.warning);
      if (res?.ok && Array.isArray(res.models)) {
        models = normalizeModelList(res.models);
        fetchOk = true;
      } else if (Array.isArray(res?.models)) {
        models = normalizeModelList(res.models);
        fetchOk = res.ok === true;
      } else if (Array.isArray(res?.models?.data)) {
        models = normalizeModelList(res.models.data);
        fetchOk = res.ok === true;
      }
    }

    // Fallback: query storage + /models directly if service worker was still waking up
    if (!fetchOk && models.length === 0 && typeof globalThis.fetch === "function") {
      const fallbackStored = stored || (await api?.storage?.local?.get?.({ baseUrl: "http://127.0.0.1:1234/v1", apiKey: "" }).catch(() => null));
      const baseUrl = normalizeBaseUrl(fallbackStored?.baseUrl);
      const directRes = await globalThis.fetch(`${baseUrl}/models`, {
        headers: buildAuthHeaders(fallbackStored?.apiKey, false)
      }).catch(() => null);
      if (directRes?.ok) {
        const data = await directRes.json().catch(() => null);
        let list = Array.isArray(data)
          ? data
          : Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.models)
          ? data.models
          : [];
        if (openWebUi || isOpenWebUiUrl(baseUrl)) {
          list = list.filter(isOpenWebUiWorkspaceModel);
        }
        models = normalizeModelList(list);
        fetchOk = true;
      }
    }

    const selectEl = globalThis.document?.getElementById("model-select");
    if (!selectEl) return models;
    while (selectEl.options.length > 1) selectEl.remove(1);
    if (selectEl.options[0]) {
      selectEl.options[0].value = "";
      if (openWebUi) {
        selectEl.options[0].textContent = "Select a WebUI model…";
        selectEl.options[0].disabled = true;
      } else {
        selectEl.options[0].textContent = models.length > 0 ? `Auto (${models[0].name})` : "Auto Model";
        selectEl.options[0].disabled = false;
      }
    }
    if (warning) {
      selectEl.title = warning;
    } else if (selectEl.title) {
      selectEl.title = "";
    }
    // Option value must be the exact model id slug so chat requests resolve.
    models.forEach((m) => {
      const opt = globalThis.document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.name;
      selectEl.appendChild(opt);
    });

    // Clear stale model/defaultModel when it no longer exists in the current provider.
    const activeProvider = PROVIDER_DEFAULTS[stored?.provider] ? stored.provider : "lmstudio";
    const storedModel = String(stored?.selectedModel || stored?.defaultModel || stored?.model || "").trim();
    const resolvedStoredModel = resolveModelSelection(models, storedModel);
    if (fetchOk && storedModel && !resolvedStoredModel) {
      const providers = { ...(stored?.providers && typeof stored.providers === "object" ? stored.providers : {}) };
      const activeProfile = { ...(getProviderProfile(stored, activeProvider) || {}), defaultModel: "" };
      providers[activeProvider] = activeProfile;
      try {
        await api?.storage?.local?.set?.({ model: "", defaultModel: "", selectedModel: "", providers });
      } catch (error) {
        console.error("Failed to clear stale model:", error);
      }
      selectEl.value = "";
      if (selectEl.options.length > 0) selectEl.selectedIndex = 0;
    } else if (resolvedStoredModel) {
      selectEl.value = resolvedStoredModel;
    } else {
      selectEl.value = "";
      if (selectEl.options.length > 0) selectEl.selectedIndex = 0;
    }

    return models;
  } catch (err) {
    console.error("Failed to load models:", err);
    return [];
  }
}

async function refreshPageContext() {
  if (pageStatus) pageStatus.textContent = "Reading current tab...";
  try {
    const res = await chrome.runtime.sendMessage({ type: "GET_PAGE_CONTEXT" });
    if (res?.error) {
      currentPageContext = null;
      if (pageStatus) pageStatus.textContent = res.error;
    } else if (res?.text) {
      currentPageContext = res;
      if (pageStatus) pageStatus.textContent = res.title || res.url || "Page loaded";
    } else {
      currentPageContext = null;
      if (pageStatus) pageStatus.textContent = "No page content";
    }
  } catch (err) {
    currentPageContext = null;
    if (pageStatus) pageStatus.textContent = "Page unavailable";
  }
}

function renderStatusIndicator(label) {
  const status = escapeHtml(String(label || "Working..."));
  return `<span class="status-indicator"><em>${status}</em><span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span></span>`;
}

function appendBubble(role, htmlContent) {
  if (welcomeState) welcomeState.style.display = "none";
  const div = document.createElement("div");
  div.className = `message ${role}`;
  div.innerHTML = htmlContent;
  chatMessages?.appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
  return div;
}

async function sendMessage(overrideText) {
  const text = (typeof overrideText === "string" ? overrideText : userInput?.value || "").trim();
  if ((!text && pendingAttachments.length === 0) || activePort) return;

  // Require an explicit Open WebUI Workspace model selection before sending.
  const selectEl = globalThis.document?.getElementById("model-select") || modelSelect;
  const selectedModel = String(selectEl?.value || "").trim();
  if (isOpenWebUiActive() && !selectedModel) {
    appendBubble(
      "assistant",
      `<span style="color:#f28b82;">${escapeHtml("Please select an Open WebUI Workspace model before sending.")}</span>`
    );
    selectEl?.focus?.();
    return;
  }

  const currentFiles = [...pendingAttachments];
  pendingAttachments = [];
  renderAttachments();

  if (userInput) {
    userInput.value = "";
    userInput.style.height = "auto";
  }

  let userHtml = "";
  if (currentFiles.length > 0) {
    const badges = currentFiles
      .map((f) => {
        if (f.kind === "image") {
          return `<span class="msg-attachment-badge">${escapeHtml(f.name)}</span><img class="msg-attachment-thumb" src="${f.dataUrl}" alt="${escapeHtml(f.name)}">`;
        }
        return `<span class="msg-attachment-badge">${escapeHtml(f.name)}</span>`;
      })
      .join("");
    userHtml += `<div class="msg-attachments">${badges}</div>`;
  }
  if (text) {
    userHtml += escapeHtml(text).replace(/\n/g, "<br>");
  }

  appendBubble("user", userHtml);

  const parser = globalThis.FileParser || require("./file-parser.js");
  const userMessage = parser.buildUserMessagePayload(text, currentFiles);
  conversationHistory.push(userMessage);

  if (includePageToggle?.checked && !currentPageContext) {
    await refreshPageContext();
  }

  const assistantBubble = appendBubble("assistant", renderStatusIndicator("Thinking..."));
  let assistantText = "";
  activeAssistantBubble = assistantBubble;
  activeAssistantHasText = false;
  setStreamingState(true);

  const port = chrome.runtime.connect({ name: "ai-stream" });
  activePort = port;

  port.onMessage.addListener((msg) => {
    if (msg.type === "THINKING" && !assistantText) {
      assistantBubble.innerHTML = renderStatusIndicator("Thinking...");
    } else if (msg.type === "STATUS") {
      // Live stream progress ("Connecting to <host> (<model>)...",
      // "Receiving stream (N chunks, M chars)...") — show it inside the
      // assistant bubble instead of freezing on "Thinking...".
      if (!assistantText) {
        assistantBubble.innerHTML = renderStatusIndicator(msg.status || "Working...");
      }
    } else if (msg.type === "CHUNK") {
      assistantText += msg.content || "";
      if (assistantText) activeAssistantHasText = true;
      assistantBubble.innerHTML = renderMarkdown(assistantText);
      assistantBubble.scrollIntoView({ behavior: "smooth", block: "end" });
    } else if (msg.type === "DONE") {
      if (assistantText) {
        conversationHistory.push({ role: "assistant", content: assistantText });
        addMessageActions(assistantBubble, assistantText);
      } else {
        assistantBubble.innerHTML = `<span style="color:#f28b82;">Error: Empty response from model (0 tokens returned)</span>`;
      }
      activePort = null;
      activeAssistantBubble = null;
      activeAssistantHasText = false;
      setStreamingState(false);
      port.disconnect();
    } else if (msg.type === "ERROR") {
      assistantBubble.innerHTML = `<span style="color:#f28b82;">Error: ${escapeHtml(msg.error || "Unknown error")}</span>`;
      activePort = null;
      activeAssistantBubble = null;
      activeAssistantHasText = false;
      setStreamingState(false);
      port.disconnect();
    } else if (msg.type === "OPENWEBUI_CHAT_ID" && msg.chatId) {
      currentOpenWebUiChatId = String(msg.chatId);
    } else if (msg.type === "MODEL" && msg.model) {
      const selectEl = globalThis.document?.getElementById("model-select");
      if (selectEl?.options?.[0] && !isOpenWebUiActive()) {
        selectEl.options[0].textContent = `Auto (${msg.model})`;
      }
    }
  });

  port.onDisconnect.addListener(() => {
    activePort = null;
    activeAssistantBubble = null;
    activeAssistantHasText = false;
    setStreamingState(false);
  });

  port.postMessage({
    action: "CHAT",
    messages: conversationHistory,
    pageContext: includePageToggle?.checked ? currentPageContext : null,
    modelOverride: modelSelect?.value || "",
    openWebUiChatId: currentOpenWebUiChatId
  });
}

function buildQuickActionPrompt(kind, guidance) {
  const extra = guidance ? `\n\nAdditional guidance from the user: ${guidance}` : "";

  if (kind === "summarize") {
    return (
      "Summarize the provided email thread or webpage into concise key points and a short list of action items." +
      " If an email thread is provided, focus on the current conversation and the latest message." +
      extra
    );
  }

  if (kind === "key-takeaways") {
    return (
      "Extract the key takeaways from the provided email thread or webpage as clear, concise bullet points." +
      " Focus on decisions, risks, dates, and action items when present." +
      extra
    );
  }

  return (
    "Draft a clear, ready-to-send reply to the latest message in the email thread." +
    " Use the provided email thread as context." +
    " Output ONLY the email body text, with no preamble, no subject line, and no markdown wrappers or code fences." +
    extra
  );
}

async function triggerQuickAction(kind) {
  if (activePort) return;

  // Always include the active Outlook thread or webpage as context.
  if (includePageToggle) {
    includePageToggle.checked = true;
    includePageToggle.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const guidance = (userInput?.value || "").trim();
  if (userInput) {
    userInput.value = "";
    userInput.style.height = "auto";
  }

  // Await extraction so the very first prompt includes the Outlook thread/webpage.
  if (includePageToggle?.checked && !currentPageContext) {
    await refreshPageContext();
  }

  await sendMessage(buildQuickActionPrompt(kind, guidance));
}

function showActionNote(noteEl, message, timeoutMs) {
  if (!noteEl) return;
  noteEl.textContent = message;
  if (message && timeoutMs) {
    setTimeout(() => {
      if (noteEl.textContent === message) noteEl.textContent = "";
    }, timeoutMs);
  }
}

function addMessageActions(bubble, rawText) {
  if (!bubble || !rawText || !globalThis.document?.createElement) return;
  if (bubble.querySelector?.(".msg-actions")) return;

  const actions = document.createElement("div");
  actions.className = "msg-actions";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "msg-action-btn";
  copyBtn.textContent = "Copy";

  const insertBtn = document.createElement("button");
  insertBtn.type = "button";
  insertBtn.className = "msg-action-btn";
  insertBtn.textContent = "Insert into Outlook";

  const note = document.createElement("span");
  note.className = "msg-action-note";

  copyBtn.addEventListener("click", async () => {
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await globalThis.navigator.clipboard.writeText(rawText);
      copyBtn.textContent = "Copied!";
      copyBtn.classList.add("is-success");
      setTimeout(() => {
        copyBtn.textContent = "Copy";
        copyBtn.classList.remove("is-success");
      }, 1500);
    } catch (err) {
      showActionNote(note, "Copy failed. Select the text manually.", 2500);
    }
  });

  insertBtn.addEventListener("click", async () => {
    const extApi = globalThis.browser || globalThis.chrome;
    if (!extApi?.tabs?.query || !extApi?.tabs?.sendMessage) {
      showActionNote(note, "Tab messaging unavailable in this browser.", 3000);
      return;
    }

    insertBtn.disabled = true;
    showActionNote(note, "", 0);

    try {
      const tabs = await extApi.tabs.query({ active: true, currentWindow: true });
      const tab = Array.isArray(tabs) ? tabs[0] : null;
      if (!tab?.id) {
        showActionNote(note, "No active tab found.", 3000);
        return;
      }

      const res = await extApi.tabs.sendMessage(tab.id, { action: "INSERT_REPLY", text: rawText });
      if (res?.ok) {
        insertBtn.textContent = "Inserted!";
        insertBtn.classList.add("is-success");
        setTimeout(() => {
          insertBtn.textContent = "Insert into Outlook";
          insertBtn.classList.remove("is-success");
        }, 1500);
      } else {
        showActionNote(
          note,
          res?.error || "No open Outlook reply box found. Click Reply in Outlook first.",
          4000
        );
      }
    } catch (err) {
      showActionNote(
        note,
        err?.message || "No open Outlook reply box found. Click Reply in Outlook first.",
        4000
      );
    } finally {
      insertBtn.disabled = false;
    }
  });

  actions.appendChild(copyBtn);
  actions.appendChild(insertBtn);
  actions.appendChild(note);
  bubble.appendChild(actions);
}

function normalizeTemplateList(raw) {
  if (Array.isArray(raw)) return raw.filter((tpl) => tpl && typeof tpl === "object");
  const nested = raw?.templates || raw?.items;
  return Array.isArray(nested) ? nested.filter((tpl) => tpl && typeof tpl === "object") : [];
}

async function getPromptTemplates() {
  let templates = [];
  try {
    templates = normalizeTemplateList(await globalThis.PromptTemplates?.loadTemplates?.());
  } catch (error) {
    templates = [];
  }
  if (templates.length === 0) {
    templates = normalizeTemplateList(globalThis.PromptTemplates?.DEFAULT_TEMPLATES || []);
  }
  return templates;
}

async function refreshTemplateSelect(selectedId = "") {
  if (!templateSelect) return;

  const templates = await getPromptTemplates();
  const doc = globalThis.document;
  if (!doc?.createElement) return;

  while (templateSelect.options.length > 0) templateSelect.remove(0);

  const placeholder = doc.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Templates...";
  templateSelect.appendChild(placeholder);

  const groups = new Map();
  templates.forEach((tpl) => {
    if (tpl?.id == null) return;
    const category = String(tpl.category || "General").trim() || "General";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(tpl);
  });

  groups.forEach((items, category) => {
    const optgroup = doc.createElement("optgroup");
    optgroup.label = category;
    items.forEach((tpl) => {
      const opt = doc.createElement("option");
      opt.value = String(tpl.id);
      opt.textContent = String(tpl.name || tpl.label || tpl.id);
      optgroup.appendChild(opt);
    });
    if (optgroup.children.length > 0) templateSelect.appendChild(optgroup);
  });

  const selectedTpl = templates.find((tpl) => String(tpl?.id) === String(selectedId));
  templateSelect.value = selectedId ? String(selectedId) : "";
  if (deleteTemplateBtn) deleteTemplateBtn.hidden = !selectedTpl?.isCustom;
}

templateSelect?.addEventListener("change", async () => {
  const id = String(templateSelect?.value || "");
  if (!id) {
    if (deleteTemplateBtn) deleteTemplateBtn.hidden = true;
    return;
  }

  const templates = await getPromptTemplates();
  const tpl = templates.find((entry) => String(entry?.id) === id);
  if (!tpl) {
    if (deleteTemplateBtn) deleteTemplateBtn.hidden = true;
    return;
  }
  if (deleteTemplateBtn) deleteTemplateBtn.hidden = !tpl.isCustom;

  const vars = {
    selection: (currentPageContext?.selectedText || currentPageContext?.selection || "").trim(),
    pageTitle: (currentPageContext?.title || "").trim(),
    pageUrl: (currentPageContext?.url || "").trim(),
    guidance: (userInput?.value || "").trim(),
  };

  const rendered = globalThis.PromptTemplates?.renderTemplate?.(tpl.prompt, vars);
  const text = typeof rendered === "string" ? rendered : "";

  if (tpl.autoSend === true && !activePort) {
    if (userInput) {
      userInput.value = "";
      userInput.style.height = "auto";
    }
    if (includePageToggle) includePageToggle.checked = true;
    if (!currentPageContext) await refreshPageContext();
    await sendMessage(text);
    return;
  }

  if (userInput) {
    userInput.value = text;
    userInput.style.height = "auto";
    userInput.style.height = `${userInput.scrollHeight}px`;
    userInput.focus();
  }
});

saveTemplateBtn?.addEventListener("click", async () => {
  const promptText = (userInput?.value || "").trim();
  if (!promptText) {
    userInput?.focus?.();
    return;
  }

  const answer = globalThis.prompt?.("Template name:", "");
  if (answer == null || !String(answer).trim()) return;

  let updated = null;
  try {
    updated = await globalThis.PromptTemplates?.saveCustomTemplate?.({
      name: String(answer).trim(),
      category: "Custom",
      prompt: promptText,
      autoSend: false,
    });
  } catch (error) {
    console.error("Failed to save custom template:", error);
    return;
  }

  const list = normalizeTemplateList(updated);
  const customs = list.filter((tpl) => tpl?.isCustom);
  const lastCustom = customs.length > 0 ? customs[customs.length - 1] : null;
  const newId =
    lastCustom?.id != null
      ? String(lastCustom.id)
      : updated && typeof updated === "object" && updated.id != null
      ? String(updated.id)
      : "";

  await refreshTemplateSelect(newId);
});

deleteTemplateBtn?.addEventListener("click", async () => {
  const id = String(templateSelect?.value || "");
  if (!id) return;

  try {
    await globalThis.PromptTemplates?.deleteCustomTemplate?.(id);
  } catch (error) {
    console.error("Failed to delete custom template:", error);
    return;
  }

  await refreshTemplateSelect("");
});

providerSelect?.addEventListener("change", (e) => {
  switchProvider(e.target.value);
});

modelSelect?.addEventListener("change", async (e) => {
  const api = globalThis.browser || globalThis.chrome;
  const chosen = String(e.target?.value || "").trim();
  if (!api?.storage?.local?.get || !api?.storage?.local?.set) return;
  try {
    suppressStorageReload = true;
    const stored = await api.storage.local.get(null);
    const activeProvider = PROVIDER_DEFAULTS[stored?.provider] ? stored.provider : currentProvider;
    const providers = { ...(stored?.providers && typeof stored.providers === "object" ? stored.providers : {}) };
    const profile = { ...getProviderProfile(stored, activeProvider), defaultModel: chosen };
    providers[activeProvider] = profile;
    await api.storage.local.set({
      model: chosen,
      defaultModel: chosen,
      selectedModel: chosen,
      providers,
    });
  } catch (error) {
    console.error("Failed to save selected model:", error);
  } finally {
    setTimeout(() => { suppressStorageReload = false; }, 100);
  }
});

summarizeBtn?.addEventListener("click", () => triggerQuickAction("summarize"));
draftReplyBtn?.addEventListener("click", () => triggerQuickAction("draft-reply"));
keyTakeawaysBtn?.addEventListener("click", () => triggerQuickAction("key-takeaways"));

attachBtn?.addEventListener("click", () => fileInput?.click());

fileInput?.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  for (const file of files) {
    try {
      const parsed = await globalThis.FileParser.parseAttachment(file);
      pendingAttachments.push(parsed);
    } catch (err) {
      appendBubble("assistant", `<span style="color:#f28b82;">Attachment error: ${escapeHtml(err.message)}</span>`);
    }
  }
  fileInput.value = "";
  renderAttachments();
});

sendBtn?.addEventListener("click", () => sendMessage());

stopBtn?.addEventListener("click", () => {
  if (activeAssistantBubble && !activeAssistantHasText) {
    activeAssistantBubble.innerHTML = "<em>Stopped.</em>";
  }
  activeAssistantBubble = null;
  activeAssistantHasText = false;
  if (activePort) {
    activePort.postMessage({ action: "STOP" });
    activePort.disconnect();
    activePort = null;
  }
  setStreamingState(false);
});

userInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

(globalThis.document?.querySelectorAll(".prompt-chip") || []).forEach((chip) => {
  chip.addEventListener("click", () => sendMessage(chip.textContent.trim()));
});

newChatBtn?.addEventListener("click", () => {
  if (activePort) {
    activePort.postMessage({ action: "STOP" });
    activePort.disconnect();
    activePort = null;
  }
  setStreamingState(false);
  conversationHistory = [];
  pendingAttachments = [];
  currentOpenWebUiChatId = null;
  renderAttachments();
  chatMessages?.querySelectorAll(".message").forEach((el) => el.remove());
  if (welcomeState) welcomeState.style.display = "flex";
});

optionsBtn?.addEventListener("click", () => chrome.runtime.openOptionsPage());
refreshPageBtn?.addEventListener("click", () => refreshPageContext());

(globalThis.browser || globalThis.chrome)?.tabs?.onActivated?.addListener(() => refreshPageContext());
(globalThis.browser || globalThis.chrome)?.tabs?.onUpdated?.addListener((_tabId, info) => {
  if (info.status === "complete") refreshPageContext();
});

globalThis.document?.addEventListener("DOMContentLoaded", () => {
  refreshProviderStatus();
  loadModels();
  refreshPageContext();
  refreshTemplateSelect();
});

if (typeof module !== "undefined") {
  module.exports = {
    renderMarkdown,
    escapeHtml,
    loadModels,
    normalizeBaseUrl,
    buildAuthHeaders,
    buildQuickActionPrompt,
    addMessageActions,
    refreshProviderStatus,
    getProviderProfile,
    syncProviderUi,
    switchProvider,
    PROVIDER_DEFAULTS,
  };
}

// Refresh models and the provider badge whenever Options saves a new profile.
(globalThis.browser || globalThis.chrome)?.runtime?.onMessage?.addListener((message) => {
  if (message?.action !== "SETTINGS_UPDATED") return;
  refreshProviderStatus();
  loadModels();
});

// Reload models automatically when the active provider or its connection details change.
(globalThis.browser || globalThis.chrome)?.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "local" || !changes || suppressStorageReload) return;
  if (changes.promptTemplates) refreshTemplateSelect();
  const relevantKeys = ["provider", "baseUrl", "apiKey", "providers", "model", "defaultModel", "selectedModel"];
  if (!relevantKeys.some((key) => changes[key])) return;
  refreshProviderStatus();
  if (typeof loadModels === "function") loadModels();
});
setTimeout(() => {
  refreshProviderStatus();
  if (modelSelect && modelSelect.options.length <= 1 && typeof loadModels === "function") {
    loadModels();
  }
}, 300);
