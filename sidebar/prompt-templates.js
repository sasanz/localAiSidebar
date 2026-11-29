// Universal ESM/CJS/Browser PromptTemplates module
(function (global) {
  "use strict";

  const DEFAULT_TEMPLATES = [
    {
      id: "builtin-summarize",
      name: "Summarize Thread / Page",
      category: "General",
      prompt: "Summarize the provided email thread or webpage into concise key points and a short list of action items.{{guidance_block}}",
      autoSend: true
    },
    {
      id: "builtin-hoa-reply",
      name: "HOA Board Reply",
      category: "HOA",
      prompt: "Draft a clear, professional, Davis-Stirling compliant response on behalf of the HOA Board regarding: {{guidance}}\n\nPage/Email context: {{page_title}} ({{page_url}})",
      autoSend: false
    },
    {
      id: "builtin-vendor-followup",
      name: "Vendor RFP / Bid Follow-Up",
      category: "HOA",
      prompt: "Draft a concise follow-up email to a vendor requesting their itemized quote, active license/insurance verification, and earliest start date.{{guidance_block}}",
      autoSend: false
    },
    {
      id: "builtin-code-review",
      name: "Code Review & Refactor",
      category: "Dev",
      prompt: "Review the following code or error for bugs, edge cases, and simpler structure. Provide concrete fixes.\n\n{{selection}}{{guidance_block}}",
      autoSend: false
    },
    {
      id: "builtin-plain-english",
      name: "Rewrite in Plain English",
      category: "General",
      prompt: "Rewrite the following text in clear, concise plain English without jargon.{{guidance_block}}\n\n{{selection}}",
      autoSend: true
    }
  ];

  const STORAGE_KEY = "promptTemplates";

  function renderTemplate(templatePrompt, vars = {}) {
    let result = String(templatePrompt || "");
    const guidance = (vars.guidance || "").trim();

    result = result.replace(/\{\{selection\}\}/g, (vars.selection || "").trim());
    result = result.replace(/\{\{page_title\}\}/g, (vars.pageTitle || "").trim());
    result = result.replace(/\{\{page_url\}\}/g, (vars.pageUrl || "").trim());
    result = result.replace(/\{\{guidance\}\}/g, guidance);
    result = result.replace(
      /\{\{guidance_block\}\}/g,
      guidance ? "\n\nAdditional guidance: " + guidance : ""
    );

    return result.trim().replace(/\n{3,}/g, "\n\n");
  }

  function mergeTemplates(customTemplates) {
    const list = Array.isArray(customTemplates) ? customTemplates : [];
    const normalizedCustom = list
      .filter(
        (entry) =>
          entry &&
          typeof entry.id === "string" &&
          entry.id.trim() !== "" &&
          typeof entry.name === "string" &&
          entry.name.trim() !== "" &&
          typeof entry.prompt === "string"
      )
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        category: entry.category || "Custom",
        prompt: entry.prompt,
        autoSend: Boolean(entry.autoSend),
        isCustom: true
      }));

    return [...DEFAULT_TEMPLATES, ...normalizedCustom];
  }

  function getStorageArea(storageArea) {
    const storage = storageArea || (global.browser || global.chrome)?.storage?.local;
    if (!storage) {
      throw new Error("Storage area not available");
    }
    return storage;
  }

  function storageGet(storage, keys) {
    if (storage.get.length <= 1) {
      return Promise.resolve(storage.get(keys));
    }
    return new Promise((resolve, reject) => {
      storage.get(keys, (result) => {
        const lastErr = global.chrome?.runtime?.lastError;
        if (lastErr) reject(new Error(lastErr.message));
        else resolve(result || {});
      });
    });
  }

  function storageSet(storage, items) {
    if (storage.set.length <= 1) {
      return Promise.resolve(storage.set(items));
    }
    return new Promise((resolve, reject) => {
      storage.set(items, () => {
        const lastErr = global.chrome?.runtime?.lastError;
        if (lastErr) reject(new Error(lastErr.message));
        else resolve();
      });
    });
  }

  async function loadTemplates(storageArea) {
    const storage = getStorageArea(storageArea);
    const result = await storageGet(storage, { [STORAGE_KEY]: [] });
    return mergeTemplates(result?.[STORAGE_KEY]);
  }

  async function saveCustomTemplate(template, storageArea) {
    const storage = getStorageArea(storageArea);
    const result = await storageGet(storage, { [STORAGE_KEY]: [] });
    const existing = Array.isArray(result?.[STORAGE_KEY]) ? [...result[STORAGE_KEY]] : [];
    const entry = {
      id: template.id || "custom-" + Date.now(),
      name: String(template.name || "").trim(),
      category: template.category || "Custom",
      prompt: String(template.prompt || ""),
      autoSend: Boolean(template.autoSend)
    };

    const idx = existing.findIndex((t) => t.id === entry.id);
    if (idx !== -1) {
      existing[idx] = entry;
    } else {
      existing.push(entry);
    }

    await storageSet(storage, { [STORAGE_KEY]: existing });
    return mergeTemplates(existing);
  }

  async function deleteCustomTemplate(id, storageArea) {
    const storage = getStorageArea(storageArea);
    const result = await storageGet(storage, { [STORAGE_KEY]: [] });
    const existing = Array.isArray(result?.[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
    const updated = existing.filter((t) => t.id !== id);

    await storageSet(storage, { [STORAGE_KEY]: updated });
    return mergeTemplates(updated);
  }

  global.PromptTemplates = {
    DEFAULT_TEMPLATES,
    renderTemplate,
    mergeTemplates,
    loadTemplates,
    saveCustomTemplate,
    deleteCustomTemplate,
    STORAGE_KEY
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = global.PromptTemplates;
  }
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : global);
