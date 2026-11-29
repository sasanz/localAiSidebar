const test = require("node:test");
const assert = require("node:assert/strict");
require("../sidebar/prompt-templates.js");

const {
  DEFAULT_TEMPLATES,
  renderTemplate,
  mergeTemplates,
  loadTemplates,
  saveCustomTemplate,
  deleteCustomTemplate,
  STORAGE_KEY
} = globalThis.PromptTemplates;

function createMockStorage(initial = {}) {
  const store = { ...initial };
  return {
    async get(keys) {
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) out[k] = store[k];
        return out;
      }
      const out = {};
      for (const [k, defVal] of Object.entries(keys || {})) {
        out[k] = k in store ? store[k] : defVal;
      }
      return out;
    },
    async set(items) {
      Object.assign(store, items);
    }
  };
}

test("DEFAULT_TEMPLATES provides 5 unique valid templates", () => {
  assert.equal(DEFAULT_TEMPLATES.length, 5);
  const ids = new Set(DEFAULT_TEMPLATES.map((t) => t.id));
  assert.equal(ids.size, 5);
});

test("renderTemplate substitutes variables and handles guidance_block", () => {
  const tpl = "Title: {{page_title}}\nURL: {{page_url}}\nSel: {{selection}}{{guidance_block}}";
  const rendered = renderTemplate(tpl, {
    pageTitle: "HOA Agenda",
    pageUrl: "https://example.com",
    selection: "Section 4.2",
    guidance: "Keep it brief"
  });
  assert.equal(
    rendered,
    "Title: HOA Agenda\nURL: https://example.com\nSel: Section 4.2\n\nAdditional guidance: Keep it brief"
  );

  const withoutGuidance = renderTemplate(tpl, {
    pageTitle: "HOA Agenda",
    pageUrl: "https://example.com",
    selection: "Section 4.2",
    guidance: ""
  });
  assert.equal(withoutGuidance, "Title: HOA Agenda\nURL: https://example.com\nSel: Section 4.2");
});

test("mergeTemplates filters malformed entries and marks custom entries", () => {
  const merged = mergeTemplates([
    null,
    { id: "", name: "Bad", prompt: "x" },
    { id: "c1", name: "Valid Custom", prompt: "Hello {{guidance}}" }
  ]);
  assert.equal(merged.length, DEFAULT_TEMPLATES.length + 1);
  const custom = merged.at(-1);
  assert.equal(custom.id, "c1");
  assert.equal(custom.isCustom, true);
  assert.equal(custom.category, "Custom");
});

test("loadTemplates, saveCustomTemplate, and deleteCustomTemplate persist end-to-end", async () => {
  const storage = createMockStorage();

  const initial = await loadTemplates(storage);
  assert.equal(initial.length, DEFAULT_TEMPLATES.length);

  const afterSave = await saveCustomTemplate(
    { id: "custom-1", name: "My Preset", prompt: "Check {{selection}}", autoSend: false },
    storage
  );
  assert.equal(afterSave.length, DEFAULT_TEMPLATES.length + 1);

  const reloaded = await loadTemplates(storage);
  assert.equal(reloaded.at(-1).name, "My Preset");

  const afterUpdate = await saveCustomTemplate(
    { id: "custom-1", name: "My Updated Preset", prompt: "Check {{selection}}", autoSend: true },
    storage
  );
  assert.equal(afterUpdate.length, DEFAULT_TEMPLATES.length + 1);
  assert.equal(afterUpdate.at(-1).name, "My Updated Preset");
  assert.equal(afterUpdate.at(-1).autoSend, true);

  const afterDelete = await deleteCustomTemplate("custom-1", storage);
  assert.equal(afterDelete.length, DEFAULT_TEMPLATES.length);
  assert.equal((await storage.get([STORAGE_KEY]))[STORAGE_KEY].length, 0);
});
