// Per-provider connection profiles for the Local AI Sidebar extension.
const PROVIDER_PRESETS = {
  lmstudio: { label: "LM Studio", baseUrl: "http://localhost:1234/v1" },
  ollama: { label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  openwebui: { label: "Open WebUI", baseUrl: "http://localhost:3000/api" },
  custom: { label: "Custom", baseUrl: "http://127.0.0.1:8080/v1" },
};

const DEFAULT_PROFILES = Object.keys(PROVIDER_PRESETS).reduce((acc, id) => {
  acc[id] = {
    baseUrl: PROVIDER_PRESETS[id].baseUrl,
    apiKey: "",
    defaultModel: "",
  };
  return acc;
}, {});

const DEFAULT_SETTINGS = {
  provider: "lmstudio",
  baseUrl: PROVIDER_PRESETS.lmstudio.baseUrl,
  model: "",
  defaultModel: "",
  systemPrompt:
    "You are a helpful AI assistant. Use the provided webpage context to answer the user's questions accurately and concisely.",
  maxContextChars: 12000,
  apiKey: "",
  providers: {},
};

function providerLabel(providerId) {
  return PROVIDER_PRESETS[providerId]?.label || "Custom";
}

function shouldShowApiKey(providerId) {
  return providerId === "openwebui" || providerId === "custom";
}

/**
 * Merges saved per-provider profiles over the defaults. When the active provider
 * has no saved profile yet, top-level settings are used for backward compatibility.
 */
function buildProviderProfiles(storedProviders, activeSettings) {
  const stored = storedProviders && typeof storedProviders === "object" ? storedProviders : {};
  const profiles = {};

  for (const id of Object.keys(PROVIDER_PRESETS)) {
    profiles[id] = { ...DEFAULT_PROFILES[id], ...(stored[id] || {}) };
  }

  const activeProvider = activeSettings?.provider || DEFAULT_SETTINGS.provider;
  const activeProfile = stored[activeProvider];
  if (activeSettings && !activeProfile) {
    profiles[activeProvider] = {
      ...profiles[activeProvider],
      baseUrl: activeSettings.baseUrl || profiles[activeProvider].baseUrl,
      apiKey: activeSettings.apiKey || "",
      defaultModel:
        activeSettings.defaultModel || activeSettings.model || profiles[activeProvider].defaultModel,
    };
  }

  return profiles;
}

function applyProviderProfile(profiles, providerId) {
  const profile = profiles?.[providerId] || DEFAULT_PROFILES[providerId] || DEFAULT_PROFILES.lmstudio;
  return { ...profile };
}

function normalizeModelEntry(entry) {
  if (entry == null) return null;
  if (typeof entry === "string") {
    const id = entry.trim();
    return id ? { id, name: id } : null;
  }
  const id = String(entry.id || entry.model || entry.name || "").trim();
  if (!id) return null;
  const name = String(entry.name || id).trim() || id;
  return { id, name };
}

let providerProfiles = buildProviderProfiles({}, DEFAULT_SETTINGS);
let activeProvider = DEFAULT_SETTINGS.provider;
let modelLoadToken = 0;

/**
 * Utility to get an element by ID, returning null if not found.
 */
function $(id) {
  return typeof document !== "undefined" ? document.getElementById(id) : null;
}

function setFormValues(profile) {
  const baseUrlEl = $("baseUrl");
  const apiKeyEl = $("api-key");
  const modelEl = $("model");

  if (baseUrlEl) baseUrlEl.value = profile.baseUrl || "";
  if (apiKeyEl) apiKeyEl.value = profile.apiKey || "";
  if (modelEl) modelEl.value = profile.defaultModel || "";
}

function updateProviderUi() {
  const providerEl = $("provider");
  if (providerEl) providerEl.value = activeProvider;

  const apiKeyGroup = $("api-key-group");
  if (apiKeyGroup) apiKeyGroup.hidden = !shouldShowApiKey(activeProvider);

  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    document.querySelectorAll(".provider-tab").forEach((tab) => {
      const isActive = tab.getAttribute("data-provider") === activeProvider;
      tab.classList.toggle("active", isActive);
      tab.setAttribute("aria-selected", isActive ? "true" : "false");
    });
  }
}

function captureActiveProfile() {
  const baseUrl = $("baseUrl")?.value?.trim() || "";
  const apiKey = $("api-key")?.value || "";
  const defaultModel = $("model")?.value || "";
  providerProfiles = {
    ...providerProfiles,
    [activeProvider]: { baseUrl, apiKey, defaultModel },
  };
  return providerProfiles[activeProvider];
}

/**
 * Populate form fields with settings values (used on initial load and reset).
 */
function populateForm(settings) {
  activeProvider = settings.provider || DEFAULT_SETTINGS.provider;
  setFormValues(applyProviderProfile(providerProfiles, activeProvider));

  const systemPromptEl = $("systemPrompt");
  const maxContextCharsEl = $("maxContextChars");
  if (systemPromptEl) systemPromptEl.value = settings.systemPrompt || "";
  if (maxContextCharsEl) maxContextCharsEl.value = settings.maxContextChars;

  updateProviderUi();
}

/**
 * Load settings from (globalThis.browser || globalThis.chrome).storage.local, falling back to defaults.
 */
function loadSettings() {
  return new Promise((resolve) => {
    (globalThis.browser || globalThis.chrome).storage.local.get(null, (items) => {
      const settings = { ...DEFAULT_SETTINGS, ...(items || {}) };
      providerProfiles = buildProviderProfiles(items?.providers, settings);
      populateForm(settings);
      resolve(settings);
    });
  });
}

function setServerStatus(ok, count, detail) {
  const statusEl = $("server-status");
  if (!statusEl) return;
  if (ok) {
    statusEl.textContent = `Connected (${count} models)`;
    statusEl.className = "server-status is-ok";
    statusEl.title = "";
  } else {
    // Keep the stable label expected by automation, expose detail via tooltip.
    statusEl.textContent = "Server not reachable";
    statusEl.className = "server-status is-error";
    statusEl.title = detail || "";
  }
}

function fillModelOptions(models, desiredModel) {
  const modelEl = $("model");
  if (!modelEl) return;

  while (modelEl.options.length > 1) modelEl.remove(1);
  if (modelEl.options[0]) modelEl.options[0].textContent = "Auto-select first model";

  models.forEach((entry) => {
    const model = normalizeModelEntry(entry);
    if (!model) return;
    const opt = document.createElement("option");
    opt.value = model.id;
    opt.textContent = model.name;
    modelEl.appendChild(opt);
  });

  const options = Array.from(modelEl.options || []);
  const hasDesired = desiredModel && options.some((opt) => opt.value === desiredModel);
  modelEl.value = hasDesired ? desiredModel : "";
}

async function loadModels(preferredModel) {
  const token = ++modelLoadToken;
  const baseUrl = $("baseUrl")?.value?.trim() || DEFAULT_SETTINGS.baseUrl;
  const apiKey = $("api-key")?.value || "";
  const desiredModel =
    preferredModel !== undefined ? preferredModel : $("model")?.value || "";

  const statusEl = $("server-status");
  if (statusEl) {
    statusEl.textContent = "Checking server...";
    statusEl.className = "server-status";
    statusEl.title = "";
  }

  let res = null;
  try {
    res = await new Promise((resolve) => {
      const maybePromise = (globalThis.browser || globalThis.chrome).runtime.sendMessage(
        { type: "FETCH_MODELS", baseUrl, apiKey },
        (response) => resolve(response || null)
      );
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then((response) => resolve(response || null)).catch(() => resolve(null));
      }
    });
  } catch (error) {
    res = null;
  }

  if (token !== modelLoadToken) return;

  if (res?.ok && Array.isArray(res.models)) {
    fillModelOptions(res.models, desiredModel);
    setServerStatus(true, res.models.length);
  } else {
    fillModelOptions([], "");
    setServerStatus(false, 0, res?.error || "Server not reachable");
  }
}

function broadcastSettingsUpdated() {
  try {
    const api = globalThis.browser || globalThis.chrome;
    const maybePromise = api?.runtime?.sendMessage?.({ action: "SETTINGS_UPDATED" });
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch(() => {});
    }
  } catch (error) {
    // No sidebar open; nothing to notify.
  }
}

/**
 * Save the active form values plus the active provider's profile.
 */
function saveSettings() {
  captureActiveProfile();
  const profile = applyProviderProfile(providerProfiles, activeProvider);

  const systemPrompt = $("systemPrompt")?.value || DEFAULT_SETTINGS.systemPrompt;
  const maxContextChars = parseInt($("maxContextChars")?.value, 10);

  const settings = {
    provider: activeProvider,
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey,
    model: profile.defaultModel,
    defaultModel: profile.defaultModel,
    systemPrompt,
    maxContextChars: isNaN(maxContextChars) ? DEFAULT_SETTINGS.maxContextChars : maxContextChars,
    providers: providerProfiles,
  };

  (globalThis.browser || globalThis.chrome).storage.local.set(settings, () => {
    const statusMsg = $("status-msg");
    if (statusMsg) {
      statusMsg.textContent = "Settings saved.";
      setTimeout(() => {
        statusMsg.textContent = "";
      }, 2000);
    }
    broadcastSettingsUpdated();
  });
}

/**
 * Reset form (and in-memory profiles) to default settings.
 */
function resetToDefaults() {
  activeProvider = DEFAULT_SETTINGS.provider;
  providerProfiles = buildProviderProfiles({}, DEFAULT_SETTINGS);
  setFormValues(applyProviderProfile(providerProfiles, activeProvider));

  const systemPromptEl = $("systemPrompt");
  const maxContextCharsEl = $("maxContextChars");
  if (systemPromptEl) systemPromptEl.value = DEFAULT_SETTINGS.systemPrompt;
  if (maxContextCharsEl) maxContextCharsEl.value = DEFAULT_SETTINGS.maxContextChars;

  updateProviderUi();

  const statusMsg = $("status-msg");
  if (statusMsg) {
    statusMsg.textContent = "Reset to defaults.";
    setTimeout(() => {
      statusMsg.textContent = "";
    }, 2000);
  }
}

/**
 * Switch providers: persist the current profile, load the target profile,
 * and immediately refresh its models and connection status.
 */
function switchProvider(providerId) {
  if (!PROVIDER_PRESETS[providerId] || providerId === activeProvider) {
    if (providerId && PROVIDER_PRESETS[providerId]) updateProviderUi();
    return;
  }

  captureActiveProfile();
  activeProvider = providerId;
  const profile = applyProviderProfile(providerProfiles, providerId);
  setFormValues(profile);
  updateProviderUi();
  loadModels(profile.defaultModel);
}

/**
 * Auto-switch baseUrl/profile based on provider selection.
 */
function handleProviderChange() {
  const providerEl = $("provider");
  if (!providerEl) return;
  providerEl.addEventListener("change", (event) => {
    switchProvider(event.target.value);
  });
}

function setupProviderTabs() {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
  document.querySelectorAll(".provider-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      switchProvider(tab.getAttribute("data-provider"));
    });
  });
}

/**
 * Set up event listeners for form submission and reset button.
 */
function setupEventListeners() {
  const form = $("settings-form");
  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      saveSettings();
    });
  }

  const resetBtn = $("reset-btn");
  if (resetBtn) {
    resetBtn.addEventListener("click", (event) => {
      event.preventDefault();
      resetToDefaults();
    });
  }
}

// Initialize on DOMContentLoaded
if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", async () => {
    await loadSettings();
    handleProviderChange();
    setupProviderTabs();
    setupEventListeners();

    await loadModels(applyProviderProfile(providerProfiles, activeProvider).defaultModel);

    const baseUrlEl = $("baseUrl");
    if (baseUrlEl) baseUrlEl.addEventListener("blur", () => loadModels());

    const apiKeyEl = $("api-key");
    if (apiKeyEl) apiKeyEl.addEventListener("blur", () => loadModels());

    const refreshBtn = $("refresh-models-btn");
    if (refreshBtn) refreshBtn.addEventListener("click", () => loadModels());
  });
}

if (typeof module !== "undefined") {
  module.exports = {
    DEFAULT_SETTINGS,
    DEFAULT_PROFILES,
    PROVIDER_PRESETS,
    providerLabel,
    shouldShowApiKey,
    buildProviderProfiles,
    applyProviderProfile,
    normalizeModelEntry,
  };
}
