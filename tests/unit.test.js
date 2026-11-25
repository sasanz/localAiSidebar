const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { renderMarkdown, escapeHtml, loadModels, normalizeBaseUrl, buildAuthHeaders, buildQuickActionPrompt } = require("../sidebar/sidebar.js");
const { classifyFile, extractTextFromDocxXml, buildUserMessagePayload, parseAttachment } = require("../sidebar/file-parser.js");
const { isRestricted, fetchAvailableModels, buildAuthHeaders: buildSwAuthHeaders, normalizeBaseUrl: normalizeSwBaseUrl } = require("../background/service-worker.js");
const { buildProviderProfiles, applyProviderProfile, shouldShowApiKey } = require("../options/options.js");

const rootDir = path.resolve(__dirname, "..");

test("escapeHtml sanitizes HTML special characters", () => {
  assert.equal(escapeHtml("<script>alert('x')</script>"), "&lt;script&gt;alert('x')&lt;/script&gt;");
});

test("renderMarkdown converts pipe tables into HTML tables", () => {
  const md = "| ColA | ColB |\n|---|---|\n| Val1 | Val2 |";
  const html = renderMarkdown(md);
  assert.match(html, /<table><thead><tr><th>ColA<\/th><th>ColB<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>Val1<\/td><td>Val2<\/td>/);
});

test("renderMarkdown preserves code blocks safely", () => {
  const md = "```js\nconst a = 1 < 2;\n```";
  assert.equal(renderMarkdown(md), "<pre><code>const a = 1 &lt; 2;</code></pre>");
});

test("renderMarkdown formats bold text and <br> inside table cells", () => {
  const md = "| Rule | Detail |\n|---|---|\n| **Bold** | Line 1<br>Line 2 |";
  const html = renderMarkdown(md);
  assert.match(html, /<td><strong>Bold<\/strong><\/td><td>Line 1<br>Line 2<\/td>/);
});

test("classifyFile detects pdf, docx, text, and image files", () => {
  assert.equal(classifyFile({ name: "report.pdf", type: "application/pdf" }), "pdf");
  assert.equal(classifyFile({ name: "contract.docx", type: "" }), "docx");
  assert.equal(classifyFile({ name: "notes.md", type: "text/markdown" }), "text");
  assert.equal(classifyFile({ name: "photo.jpg", type: "image/jpeg" }), "image");
  assert.equal(classifyFile({ name: "photo.png", type: "image/png" }), "image");
  assert.equal(classifyFile({ name: "archive.zip", type: "application/zip" }), "unsupported");
});

test("extractTextFromDocxXml extracts paragraphs cleanly", () => {
  const xml = "<w:document><w:body><w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t>World</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>";
  assert.equal(extractTextFromDocxXml(xml), "Hello World\nSecond line");
});

test("buildUserMessagePayload builds plain string for text docs and multimodal array for images", () => {
  const textMsg = buildUserMessagePayload("Summarize", [{ name: "a.txt", kind: "text", text: "Doc body" }]);
  assert.equal(textMsg.role, "user");
  assert.match(textMsg.content, /Summarize[\s\S]*ATTACHED FILE: a\.txt \(TEXT\)[\s\S]*Doc body/);

  const imgMsg = buildUserMessagePayload("Describe", [{ name: "pic.jpg", kind: "image", dataUrl: "data:image/jpeg;base64,AAA" }]);
  assert.equal(Array.isArray(imgMsg.content), true);
  assert.equal(imgMsg.content[0].type, "text");
  assert.equal(imgMsg.content[1].type, "image_url");
  assert.equal(imgMsg.content[1].image_url.url, "data:image/jpeg;base64,AAA");
});

test("normalizeBaseUrl ensures /v1 suffix without duplicate slashes", () => {
  assert.equal(normalizeBaseUrl("http://127.0.0.1:1234"), "http://127.0.0.1:1234/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:1234/"), "http://127.0.0.1:1234/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:1234/v1/"), "http://127.0.0.1:1234/v1");
});

test("isRestricted blocks Chrome, Edge, Firefox, and extension internal URLs", () => {
  assert.equal(isRestricted(""), true);
  assert.equal(isRestricted("chrome://extensions"), true);
  assert.equal(isRestricted("edge://extensions"), true);
  assert.equal(isRestricted("about:debugging#/runtime/this-firefox"), true);
  assert.equal(isRestricted("chrome-extension://abc/sidebar.html"), true);
  assert.equal(isRestricted("moz-extension://def/sidebar.html"), true);
  assert.equal(isRestricted("https://en.wikipedia.org/wiki/Reza_Shah"), false);
});

test("Edge/Chrome manifest.json is strictly valid for sidePanel click opening", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.permissions.includes("sidePanel"), true);
  assert.equal(manifest.side_panel?.default_path, "sidebar/sidebar.html");
  assert.equal(fs.existsSync(path.join(rootDir, manifest.side_panel.default_path)), true);
  assert.equal(manifest.action?.default_popup, undefined, "default_popup must not be set when using openPanelOnActionClick");
  assert.equal(manifest.background?.service_worker, "background/service-worker.js");
  assert.equal(manifest.background?.scripts, undefined);
});

test("Firefox dist/firefox/manifest.json is strictly valid for sidebar_action and active tab reading", () => {
  const ffManifest = JSON.parse(fs.readFileSync(path.join(rootDir, "dist", "firefox", "manifest.json"), "utf8"));
  assert.equal(ffManifest.manifest_version, 3);
  assert.deepEqual(ffManifest.background?.scripts, ["background/service-worker.js"]);
  assert.equal(ffManifest.background?.service_worker, undefined);
  assert.equal(ffManifest.sidebar_action?.default_panel, "sidebar/sidebar.html");
  assert.equal(ffManifest.host_permissions.includes("<all_urls>"), true);
  assert.ok(ffManifest.browser_specific_settings?.gecko?.id);
});

test("Edge/Chrome service worker sets openPanelOnActionClick=true without overriding action.onClicked", () => {
  const swModulePath = require.resolve("../background/service-worker.js");
  delete require.cache[swModulePath];
  delete globalThis.browser;

  let panelBehavior = null;
  let actionClickedListeners = 0;
  globalThis.chrome = {
    sidePanel: {
      setOptions: async () => {},
      setPanelBehavior: async (opts) => { panelBehavior = opts; }
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: () => {} },
      onConnect: { addListener: () => {} }
    },
    action: {
      onClicked: { addListener: () => { actionClickedListeners++; } }
    }
  };

  require("../background/service-worker.js");
  assert.deepEqual(panelBehavior, { openPanelOnActionClick: true });
  assert.equal(actionClickedListeners, 0, "Chromium/Edge must not attach action.onClicked when using openPanelOnActionClick");

  delete globalThis.chrome;
  delete require.cache[swModulePath];
});

test("Firefox background script wires action.onClicked to browser.sidebarAction.toggle()", () => {
  const swModulePath = require.resolve("../background/service-worker.js");
  delete require.cache[swModulePath];
  delete globalThis.chrome;

  let toggled = false;
  let clickHandler = null;
  globalThis.browser = {
    sidebarAction: {
      toggle: () => { toggled = true; }
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: () => {} },
      onConnect: { addListener: () => {} }
    },
    action: {
      onClicked: { addListener: (fn) => { clickHandler = fn; } }
    }
  };

  require("../background/service-worker.js");
  assert.equal(typeof clickHandler, "function");
  clickHandler();
  assert.equal(toggled, true);

  delete globalThis.browser;
  delete require.cache[swModulePath];
});

test("loadModels populates select via runtime message and falls back to direct storage+fetch when worker is asleep", async () => {
  const options = [{ value: "", textContent: "Auto Model" }];
  const fakeSelect = {
    options,
    remove(idx) { options.splice(idx, 1); },
    appendChild(opt) { options.push(opt); }
  };

  globalThis.document = {
    getElementById: (id) => (id === "model-select" ? fakeSelect : null),
    createElement: () => ({ value: "", textContent: "" })
  };

  globalThis.chrome = {
    runtime: { sendMessage: async () => ({ ok: true, models: ["gpt-oss-20b"] }) }
  };
  await loadModels();
  assert.equal(options.map((o) => o.textContent).includes("gpt-oss-20b"), true);

  globalThis.browser = {
    runtime: { sendMessage: async () => ({ ok: false, models: [] }) },
    storage: { local: { get: async () => ({ baseUrl: "http://127.0.0.1:9999" }) } }
  };
  globalThis.fetch = async (url) => {
    assert.equal(url, "http://127.0.0.1:9999/v1/models");
    return {
      ok: true,
      json: async () => ({ data: [{ id: "mock-local-model" }] })
    };
  };

  await loadModels();
  assert.equal(options.map((o) => o.textContent).includes("mock-local-model"), true);

  delete globalThis.document;
  delete globalThis.chrome;
  delete globalThis.browser;
  delete globalThis.fetch;
});

test("fetchAvailableModels handles both OpenAI data[] and Ollama models[] schemas", async () => {
  globalThis.browser = {
    storage: { local: { get: async () => ({ baseUrl: "http://127.0.0.1:1234" }) } }
  };
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ models: [{ name: "qwen3:8b" }] })
  });

  const models = await fetchAvailableModels();
  assert.deepEqual(models, ["qwen3:8b"]);

  delete globalThis.browser;
  delete globalThis.fetch;
});

test("parseAttachment rejects unsupported file types", async () => {
  await assert.rejects(
    parseAttachment({ name: "a.zip", type: "application/zip" }),
    /Unsupported file type/
  );
});

test("parseAttachment resolves text files with their text content", async () => {
  const result = await parseAttachment({
    name: "a.txt",
    type: "text/plain",
    text: async () => "hi"
  });
  assert.deepEqual(result, { name: "a.txt", kind: "text", text: "hi" });
});

test("parseAttachment resolves image files to a data URL via FileReader", async () => {
  try {
    globalThis.FileReader = class MockFileReader {
      readAsDataURL() {
        this.result = "data:image/png;base64,ABC";
        this.onload();
      }
    };

    const result = await parseAttachment({ name: "a.png", type: "image/png" });
    assert.deepEqual(result, {
      name: "a.png",
      kind: "image",
      dataUrl: "data:image/png;base64,ABC"
    });
  } finally {
    delete globalThis.FileReader;
  }
});

test("parseAttachment extracts DOCX text and rejects archives missing document.xml", async () => {
  try {
    globalThis.JSZip = {
      loadAsync: async () => ({
        file: (p) =>
          p === "word/document.xml"
            ? { async: async () => "<w:p><w:t>Docx text</w:t></w:p>" }
            : null
      })
    };

    const result = await parseAttachment({
      name: "doc.docx",
      type: "",
      arrayBuffer: async () => new ArrayBuffer(8)
    });
    assert.deepEqual(result, { name: "doc.docx", kind: "docx", text: "Docx text" });

    globalThis.JSZip = {
      loadAsync: async () => ({ file: () => null })
    };

    await assert.rejects(
      parseAttachment({
        name: "bad.docx",
        type: "",
        arrayBuffer: async () => new ArrayBuffer(8)
      }),
      /Invalid DOCX archive/
    );
  } finally {
    delete globalThis.JSZip;
  }
});

test("parseAttachment extracts PDF page text", async () => {
  try {
    globalThis.pdfjsLib = {
      GlobalWorkerOptions: {},
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({
            getTextContent: async () => ({ items: [{ str: "Page" }, { str: "one" }] })
          })
        })
      })
    };

    const result = await parseAttachment({
      name: "file.pdf",
      type: "application/pdf",
      arrayBuffer: async () => new ArrayBuffer(8)
    });
    assert.deepEqual(result, { name: "file.pdf", kind: "pdf", text: "[Page 1]\nPage one" });
  } finally {
    delete globalThis.pdfjsLib;
  }
});

test("content extractor ignores other messages and extracts normalized text on a clone", () => {
  const extractorPath = require.resolve("../content/extractor.js");
  const removedTags = [];
  let listener = null;
  let originalBodyQueried = false;
  const originalBody = {
    querySelectorAll() {
      originalBodyQueried = true;
      return { forEach: () => {} };
    }
  };
  const clonedBody = {
    innerText: "  Hello   \n\n  World  ",
    querySelectorAll(tag) {
      return {
        forEach(cb) {
          cb({ remove: () => removedTags.push(tag) });
        }
      };
    }
  };

  try {
    delete require.cache[extractorPath];

    globalThis.chrome = {
      runtime: { onMessage: { addListener: (fn) => { listener = fn; } } }
    };
    globalThis.window = { location: { href: "https://example.com/article" } };
    globalThis.document = {
      title: "Sample Page",
      body: {
        cloneNode: (deep) => {
          assert.equal(deep, true);
          return clonedBody;
        },
        querySelectorAll: originalBody.querySelectorAll
      }
    };

    require("../content/extractor.js");

    const otherResponses = [];
    const otherResult = listener({ type: "OTHER" }, {}, (r) => otherResponses.push(r));
    assert.equal(otherResult, undefined);
    assert.deepEqual(otherResponses, []);

    const responses = [];
    const result = listener({ type: "EXTRACT_TEXT" }, {}, (r) => responses.push(r));
    assert.equal(result, true);
    assert.deepEqual(removedTags, [
      "script", "style", "noscript", "nav", "footer", "header", "aside", "iframe", "svg"
    ]);
    assert.equal(originalBodyQueried, false, "extractor must not mutate the live document.body");
    assert.deepEqual(responses, [{
      title: "Sample Page",
      url: "https://example.com/article",
      text: "Hello World"
    }]);
  } finally {
    delete require.cache[extractorPath];
    delete globalThis.chrome;
    delete globalThis.window;
    delete globalThis.document;
  }
});

test("renderMarkdown renders headings, horizontal rules, and inline code", () => {
  assert.equal(renderMarkdown("# H1"), "<h2>H1</h2>");
  assert.equal(renderMarkdown("## H2"), "<h3>H2</h3>");
  assert.equal(renderMarkdown("### H3"), "<h4>H3</h4>");
  assert.equal(renderMarkdown("---"), "<hr>");
  assert.equal(renderMarkdown("`code`"), "<code>code</code>");
});

test("service worker handles page context and ai-stream chat errors with context truncation", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onMessage = null;
  let onConnect = null;
  const posted = [];
  let fetchBody = null;

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { onMessage = fn; } },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "lmstudio",
            baseUrl: "http://127.0.0.1:1234/v1",
            model: "test-model",
            systemPrompt: "Sys",
            maxContextChars: 5
          })
        }
      },
      tabs: {
        query: async () => [{ id: 1, url: "chrome://settings" }],
        sendMessage: async () => ({})
      }
    };

    require("../background/service-worker.js");
    assert.equal(typeof onMessage, "function");
    assert.equal(typeof onConnect, "function");

    const pageResponse = await new Promise((resolve) => {
      const returned = onMessage({ type: "GET_PAGE_CONTEXT" }, {}, resolve);
      assert.equal(returned, true);
    });
    assert.deepEqual(pageResponse, { error: "Cannot read browser system pages." });

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    assert.equal(typeof port.handler, "function");

    globalThis.fetch = async (_url, options) => {
      fetchBody = JSON.parse(options.body);
      return { ok: false, status: 500, text: async () => "Server failure" };
    };

    await port.handler({
      action: "CHAT",
      pageContext: { title: "T", url: "https://a.com", text: "1234567890" }
    });

    // Expect MODEL, STATUS (connecting), STATUS (HTTP response), and ERROR messages when there's a chat error
    assert.equal(posted.length, 4);
    assert.deepEqual(posted[0], { type: "MODEL", model: "test-model" });
    assert.equal(posted[1].type, "STATUS");
    assert.match(posted[1].status, /^Connecting to .+ \(test-model\)\.\.\.$/);
    assert.equal(posted[3].type, "ERROR");
    assert.match(posted[3].error, /HTTP 500: Server failure/);
    assert.match(posted[3].error, /\(model: "test-model", base_model: "none"\)/);
    assert.equal(fetchBody.messages[0].role, "system");
    assert.equal(fetchBody.messages[0].content.includes("Content:\n12345"), true);
    assert.equal(fetchBody.messages[0].content.includes("1234567890"), false);
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

// ---------------------------------------------------------------------------
// Cycle 2/3: Outlook Web thread extraction, reply insertion, quick actions
// ---------------------------------------------------------------------------

function loadExtractorModule() {
  const extractorPath = require.resolve("../content/extractor.js");
  delete require.cache[extractorPath];
  let listener = null;
  globalThis.chrome = {
    runtime: { onMessage: { addListener: (fn) => { listener = fn; } } }
  };
  const mod = require("../content/extractor.js");
  return { mod, listener };
}

function unloadExtractorModule() {
  delete require.cache[require.resolve("../content/extractor.js")];
  delete globalThis.chrome;
  delete globalThis.window;
  delete globalThis.document;
}

function makeOutlookBodyEl(headerText, bodyText) {
  const container = { innerText: `${headerText}\n${bodyText}` };
  return {
    innerText: bodyText,
    parentElement: container,
    closest: () => container
  };
}

test("extractOutlookThread reads subject and both expanded message bodies as isOutlook", () => {
  try {
    const bodies = [
      makeOutlookBodyEl("Alice Chen\nTue, Nov 24, 9:14 AM", "Hi team, please review the Q4 budget."),
      makeOutlookBodyEl("Bob Patel\nTue, Nov 24, 10:02 AM", "Looks good. I will confirm Tuesday.")
    ];
    const mainEl = {
      querySelector(sel) {
        return sel.includes("h1") ? { innerText: "Quarterly Budget Review" } : null;
      },
      querySelectorAll(sel) {
        return sel.includes("Message body") ? bodies : [];
      }
    };

    globalThis.window = {
      location: { hostname: "outlook.office.com", href: "https://outlook.office.com/mail/id/1" }
    };
    globalThis.document = {
      title: "Quarterly Budget Review - Outlook",
      querySelector: (sel) => (sel === '[role="main"]' ? mainEl : null)
    };

    const { mod } = loadExtractorModule();
    const thread = mod.extractOutlookThread();

    assert.ok(thread, "thread payload should be returned");
    assert.equal(thread.isOutlook, true);
    assert.equal(thread.title, "Quarterly Budget Review");
    assert.equal(thread.url, "https://outlook.office.com/mail/id/1");
    assert.match(
      thread.text,
      /^Outlook Email Thread\nSubject: Quarterly Budget Review\n\n--- Message 1 ---/
    );
    assert.match(thread.text, /--- Message 2 ---/);
    assert.match(thread.text, /Alice Chen \| Tue, Nov 24, 9:14 AM/);
    assert.match(thread.text, /Hi team, please review the Q4 budget\./);
    assert.match(thread.text, /Bob Patel \| Tue, Nov 24, 10:02 AM/);
    assert.match(thread.text, /Looks good\. I will confirm Tuesday\./);
  } finally {
    unloadExtractorModule();
  }
});

test("extractOutlookThread falls back to generic extraction when no message body is expanded", () => {
  try {
    const mainEl = {
      querySelector: () => null,
      querySelectorAll: () => []
    };

    globalThis.window = {
      location: { hostname: "outlook.office.com", href: "https://outlook.office.com/mail/id/2" }
    };
    globalThis.document = {
      title: "Inbox - Outlook",
      querySelector: (sel) => (sel === '[role="main"]' ? mainEl : null),
      body: {
        cloneNode: () => ({
          innerText: "  Inbox   Two unread messages  ",
          querySelectorAll: () => ({ forEach: () => {} })
        })
      }
    };

    const { mod, listener } = loadExtractorModule();
    assert.equal(mod.extractOutlookThread(), null);

    const responses = [];
    const returned = listener({ type: "EXTRACT_TEXT" }, {}, (r) => responses.push(r));
    assert.equal(returned, true);
    assert.equal(responses.length, 1);
    assert.equal(responses[0].isOutlook, undefined);
    assert.deepEqual(responses[0], {
      title: "Inbox - Outlook",
      url: "https://outlook.office.com/mail/id/2",
      text: "Inbox Two unread messages"
    });
  } finally {
    unloadExtractorModule();
  }
});

test("insertReplyIntoCompose writes safe paragraph nodes and reports a missing compose box", () => {
  try {
    const created = [];
    const editor = {
      firstChild: null,
      focused: false,
      appended: null,
      events: [],
      focus() { this.focused = true; },
      removeChild() {},
      appendChild(node) { this.appended = node; },
      dispatchEvent(ev) { this.events.push(ev); return true; }
    };

    globalThis.window = { location: { href: "https://outlook.office.com/mail/id/3" } };
    globalThis.document = {
      title: "Re: Budget - Outlook",
      querySelector: (sel) => (String(sel).includes("Message body") ? editor : null),
      createElement: (tag) => {
        const el = {
          tagName: String(tag).toUpperCase(),
          textContent: "",
          children: [],
          appendChild(child) { this.children.push(child); }
        };
        created.push(el);
        return el;
      },
      createDocumentFragment: () => ({
        children: [],
        appendChild(child) { this.children.push(child); }
      })
    };

    const { mod } = loadExtractorModule();
    const result = mod.insertReplyIntoCompose("Hi team,\n\nConfirm Tuesday?");

    assert.deepEqual(result, { ok: true });
    assert.equal(editor.focused, true);
    assert.ok(editor.appended, "paragraph fragment should be appended");
    assert.equal(editor.appended.children.length, 3);
    assert.equal(editor.appended.children[0].tagName, "P");
    assert.equal(editor.appended.children[0].textContent, "Hi team,");
    assert.equal(editor.appended.children[1].children[0].tagName, "BR");
    assert.equal(editor.appended.children[2].textContent, "Confirm Tuesday?");
    assert.equal(editor.events.length, 1);
    assert.equal(editor.events[0].type, "input");
    assert.equal(editor.events[0].bubbles, true);

    // No editor open anymore
    globalThis.document.querySelector = () => null;
    const missing = mod.insertReplyIntoCompose("Reply body");
    assert.equal(missing.ok, false);
    assert.match(missing.error, /No open Outlook reply box found/);
  } finally {
    unloadExtractorModule();
  }
});

test("buildQuickActionPrompt includes optional guidance for summarize and draft reply", () => {
  const summarize = buildQuickActionPrompt("summarize", "focus on the budget numbers");
  assert.match(summarize, /Summarize the provided email thread or webpage/);
  assert.match(summarize, /key points and a short list of action items/);
  assert.match(summarize, /focus on the budget numbers/);

  const withoutGuidance = buildQuickActionPrompt("summarize", "");
  assert.equal(withoutGuidance.includes("Additional guidance"), false);

  const draft = buildQuickActionPrompt("draft-reply", "confirm Tuesday");
  assert.match(draft, /Draft a clear, ready-to-send reply to the latest message/);
  assert.match(draft, /ONLY the email body text/);
  assert.match(draft, /confirm Tuesday/);
  assert.equal(draft.includes("Additional guidance from the user: confirm Tuesday"), true);
});

// ---------------------------------------------------------------------------
// Cycle 4: Open WebUI provider, API key auth, URL normalization
// ---------------------------------------------------------------------------

test("normalizeBaseUrl maps Open WebUI URLs to /api and keeps LM Studio/Ollama at /v1", () => {
  assert.equal(normalizeBaseUrl("http://localhost:3000/api"), "http://localhost:3000/api");
  assert.equal(normalizeBaseUrl("http://localhost:3000/api/v1"), "http://localhost:3000/api");
  assert.equal(normalizeBaseUrl("http://localhost:3000/api/v1/"), "http://localhost:3000/api");
  assert.equal(normalizeBaseUrl("http://localhost:3000/api/"), "http://localhost:3000/api");
  assert.equal(normalizeSwBaseUrl("http://localhost:3000/api"), "http://localhost:3000/api");
  assert.equal(normalizeSwBaseUrl("http://localhost:3000/api/v1"), "http://localhost:3000/api");

  // Existing LM Studio / Ollama behavior is unchanged.
  assert.equal(normalizeBaseUrl("http://127.0.0.1:1234"), "http://127.0.0.1:1234/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:1234/v1/"), "http://127.0.0.1:1234/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:11434/"), "http://127.0.0.1:11434/v1");
});

test("buildAuthHeaders adds a trimmed Bearer token only when an API key is configured", () => {
  assert.deepEqual(buildAuthHeaders("sk-test"), {
    "Content-Type": "application/json",
    Authorization: "Bearer sk-test"
  });
  assert.deepEqual(buildAuthHeaders("  sk-test  "), {
    "Content-Type": "application/json",
    Authorization: "Bearer sk-test"
  });
  assert.deepEqual(buildAuthHeaders(""), { "Content-Type": "application/json" });
  assert.deepEqual(buildAuthHeaders(undefined), { "Content-Type": "application/json" });
  assert.deepEqual(buildAuthHeaders("sk-test", false), { Authorization: "Bearer sk-test" });
  assert.deepEqual(buildAuthHeaders("", false), {});

  // Service worker helper must behave identically.
  assert.deepEqual(buildSwAuthHeaders("sk-test"), {
    "Content-Type": "application/json",
    Authorization: "Bearer sk-test"
  });
  assert.deepEqual(buildSwAuthHeaders("", false), {});
});

test("fetchAvailableModels sends Authorization only when apiKey is stored", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  const calls = [];
  const settings = { baseUrl: "http://localhost:3000/api", apiKey: "sk-test" };

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: { local: { get: async () => ({ ...settings }) } }
    };
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ data: [{ id: "open-webui-model", info: { base_model_id: "qwen3-14b" } }] }) };
    };

    const { fetchAvailableModels: freshFetchAvailableModels } = require("../background/service-worker.js");

    const models = await freshFetchAvailableModels();
    assert.deepEqual(models, ["open-webui-model"]);
    assert.equal(calls[0].url, "http://localhost:3000/api/models");
    assert.equal(calls[0].options.headers.Authorization, "Bearer sk-test");
    assert.equal(calls[0].options.headers["Content-Type"], undefined);

    settings.baseUrl = "http://localhost:3000/api/v1";
    settings.apiKey = "";
    await freshFetchAvailableModels();
    assert.equal(calls[1].url, "http://localhost:3000/api/models");
    assert.equal(calls[1].options.headers.Authorization, undefined);

    // An explicit per-request key overrides storage.
    await freshFetchAvailableModels("http://localhost:3000/api", "sk-override");
    assert.equal(calls[2].options.headers.Authorization, "Bearer sk-override");
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

test("service worker chat completions attach Bearer auth from stored apiKey", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  const fetchOptions = [];
  const makePort = () => {
    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    return port;
  };

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "sk-test",
            model: "open-webui-model",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");
    assert.equal(typeof onConnect, "function");

    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/models")) {
        return { ok: true, json: async () => ({ data: [{ id: "open-webui-model", info: { base_model_id: "qwen3-14b" } }] }) };
      }
      fetchOptions.push({ url, options });
      return {
        ok: true,
        body: { getReader: () => ({ read: async () => ({ value: undefined, done: true }) }) }
      };
    };

    const port = makePort();
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "hi" }] });

    assert.equal(fetchOptions[0].url, "http://localhost:3000/api/chat/completions");
    assert.equal(fetchOptions[0].options.headers.Authorization, "Bearer sk-test");
    assert.equal(fetchOptions[0].options.headers["Content-Type"], "application/json");

    // Without a stored key, no Authorization header is sent.
    globalThis.chrome.storage.local.get = async () => ({
      provider: "openwebui",
      baseUrl: "http://localhost:3000/api/v1",
      apiKey: "",
      model: "open-webui-model",
      systemPrompt: "Sys",
      maxContextChars: 100
    });
    const port2 = makePort();
    onConnect(port2);
    await port2.handler({ action: "CHAT", messages: [{ role: "user", content: "hi again" }] });

    assert.equal(fetchOptions[1].url, "http://localhost:3000/api/chat/completions");
    assert.equal(fetchOptions[1].options.headers.Authorization, undefined);
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

test("Open WebUI model ids (not display names) populate option values and chat payloads", async () => {
  // Part A: the sidebar dropdown must use the id slug as its value.
  const options = [{ value: "", textContent: "Auto Model" }];
  const fakeSelect = {
    options,
    remove(idx) { options.splice(idx, 1); },
    appendChild(opt) { options.push(opt); }
  };

  try {
    globalThis.document = {
      getElementById: (id) => (id === "model-select" ? fakeSelect : null),
      createElement: () => ({ value: "", textContent: "" })
    };
    globalThis.chrome = {
      runtime: {
        sendMessage: async () => ({
          ok: true,
          models: [{ id: "shadow-villas-hoa", name: "Shadow Villas HOA" }]
        })
      }
    };

    await loadModels();
    const modelOption = options.find((o) => o.value === "shadow-villas-hoa");
    assert.ok(modelOption, "option value must be the model id slug");
    assert.equal(modelOption.textContent, "Shadow Villas HOA");
    assert.equal(options.some((o) => o.value === "Shadow Villas HOA"), false);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
  }

  // Part B: Auto Model must resolve to the id slug in the chat request.
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  let chatBody = null;
  const posted = [];
  const fetchUrls = [];

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url, opts) => {
      fetchUrls.push(url);
      if (String(url).endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { id: "shadow-villas-hoa", name: "Shadow Villas HOA", info: { base_model_id: "qwen3-14b" } },
              { id: "other-model", name: "Other Model", info: { base_model_id: "qwen3-14b" } }
            ]
          })
        };
      }
      chatBody = JSON.parse(opts.body);
      return {
        ok: true,
        body: { getReader: () => ({ read: async () => ({ value: undefined, done: true }) }) }
      };
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "hi" }] });

    assert.equal(fetchUrls[0], "http://localhost:3000/api/models");
    assert.equal(fetchUrls[1], "http://localhost:3000/api/chat/completions");
    assert.equal(chatBody.model, "shadow-villas-hoa");
    assert.deepEqual(
      posted.find((m) => m.type === "MODEL"),
      { type: "MODEL", model: "shadow-villas-hoa" }
    );
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

// ---------------------------------------------------------------------------
// Cycle 5: per-provider profiles and Open WebUI knowledge forwarding
// ---------------------------------------------------------------------------

test("provider profiles keep baseUrl, apiKey, and defaultModel isolated", () => {
  const stored = {
    custom: {
      baseUrl: "http://127.0.0.1:9090/v1",
      apiKey: "custom-key",
      defaultModel: "custom-workspace-model"
    }
  };

  const profiles = buildProviderProfiles(stored, {
    provider: "lmstudio",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
    model: "",
    defaultModel: ""
  });

  assert.deepEqual(applyProviderProfile(profiles, "custom"), {
    baseUrl: "http://127.0.0.1:9090/v1",
    apiKey: "custom-key",
    defaultModel: "custom-workspace-model"
  });
  assert.equal(applyProviderProfile(profiles, "ollama").baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(applyProviderProfile(profiles, "openwebui").baseUrl, "http://localhost:3000/api");
  assert.equal(applyProviderProfile(profiles, "openwebui").apiKey, "");
  assert.equal(applyProviderProfile(profiles, "lmstudio").baseUrl, "http://localhost:1234/v1");

  // Legacy top-level settings seed the active provider when no profile exists yet.
  const legacy = buildProviderProfiles({}, {
    provider: "openwebui",
    baseUrl: "http://localhost:3000/api",
    apiKey: "sk-legacy",
    model: "legacy-model",
    defaultModel: ""
  });
  assert.equal(legacy.openwebui.baseUrl, "http://localhost:3000/api");
  assert.equal(legacy.openwebui.apiKey, "sk-legacy");
  assert.equal(legacy.openwebui.defaultModel, "legacy-model");
  assert.equal(legacy.lmstudio.defaultModel, "");

  assert.equal(shouldShowApiKey("openwebui"), true);
  assert.equal(shouldShowApiKey("custom"), true);
  assert.equal(shouldShowApiKey("lmstudio"), false);
  assert.equal(shouldShowApiKey("ollama"), false);
});

test("Open WebUI workspace knowledge is forwarded as files while plain models omit it", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const requestedUrls = [];
  const chatBodies = [];
  const makePort = () => {
    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: () => {}
    };
    return port;
  };

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url, options) => {
      requestedUrls.push(String(url));
      if (String(url).endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "custom-workspace-model",
                name: "Custom Workspace Model",
                info: { meta: { knowledge: [{ type: "collection", id: "kb-generic" }] } }
              },
              { id: "plain-openai-model", name: "Plain OpenAI Model" }
            ]
          })
        };
      }
      chatBodies.push(JSON.parse(options.body));
      return {
        ok: true,
        body: { getReader: () => ({ read: async () => ({ value: undefined, done: true }) }) }
      };
    };

    const workspacePort = makePort();
    onConnect(workspacePort);
    await workspacePort.handler({
      action: "CHAT",
      messages: [{ role: "user", content: "hi" }],
      modelOverride: "custom-workspace-model"
    });

    assert.equal(chatBodies[0].model, "custom-workspace-model");
    assert.deepEqual(chatBodies[0].files, [{ type: "collection", id: "kb-generic" }]);

    const plainPort = makePort();
    onConnect(plainPort);
    await plainPort.handler({
      action: "CHAT",
      messages: [{ role: "user", content: "hello again" }],
      modelOverride: "plain-openai-model"
    });

    assert.equal(chatBodies[1].model, "plain-openai-model");
    assert.equal("files" in chatBodies[1], false);
    assert.equal(requestedUrls[0], "http://localhost:3000/api/models");
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});
test("sidebar provider profile resolution and switching use saved provider profiles", async () => {
  const { getProviderProfile, switchProvider, PROVIDER_DEFAULTS } = require("../sidebar/sidebar.js");

  const stored = {
    provider: "lmstudio",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
    model: "lm-local",
    providers: {
      openwebui: { baseUrl: "http://localhost:3000/api", apiKey: "sk-ui", defaultModel: "workspace-model" }
    }
  };

  assert.deepEqual(getProviderProfile(stored, "openwebui"), {
    baseUrl: "http://localhost:3000/api",
    apiKey: "sk-ui",
    defaultModel: "workspace-model"
  });
  assert.deepEqual(getProviderProfile(stored, "ollama"), PROVIDER_DEFAULTS.ollama);
  // Legacy active provider with no saved profile uses top-level values.
  assert.deepEqual(getProviderProfile(stored, "lmstudio"), {
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
    defaultModel: "lm-local"
  });

  const writes = [];
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const prevDoc = globalThis.document;
  try {
    globalThis.chrome = {
      storage: {
        local: {
          get: async () => ({ ...stored, providers: { ...stored.providers } }),
          set: async (payload) => { writes.push(payload); }
        }
      },
      runtime: { sendMessage: async () => ({ ok: true, models: [{ id: "m1", name: "Model 1" }] }) }
    };
    globalThis.document = {
      getElementById: (id) => id === "model-select" ? { options: [{ textContent: "" }], remove() {}, appendChild() {} } : null,
      createElement: () => ({ value: "", textContent: "" })
    };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [] }) });

    await switchProvider("openwebui");

    assert.ok(writes.length >= 1);
    assert.equal(writes[0].provider, "openwebui");
    assert.equal(writes[0].baseUrl, "http://localhost:3000/api");
    assert.equal(writes[0].apiKey, "sk-ui");
    assert.equal(writes[0].model, "workspace-model");
    assert.equal(writes[0].defaultModel, "workspace-model");
    assert.equal(writes[0].providers.openwebui.defaultModel, "workspace-model");
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
    globalThis.document = prevDoc;
  }
});

test("sidebar clears stale provider model and sends canonical Open WebUI model id", async () => {
  const { loadModels, switchProvider } = require("../sidebar/sidebar.js");
  const swPath = require.resolve("../background/service-worker.js");

  const storage = {
    provider: "lmstudio",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
    model: "lmstudio-only",
    defaultModel: "lmstudio-only",
    providers: {
      lmstudio: { baseUrl: "http://localhost:1234/v1", apiKey: "", defaultModel: "lmstudio-only" },
      openwebui: { baseUrl: "http://localhost:3000/api", apiKey: "", defaultModel: "" }
    }
  };
  const writes = [];
  const modelSelectEl = { options: [{ value: "", textContent: "Auto Model" }], value: "", remove(idx) { this.options.splice(idx, 1); }, appendChild(opt) { this.options.push(opt); } };
  const prevChrome = globalThis.chrome;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;

  try {
    globalThis.chrome = {
      storage: {
        local: {
          get: async (defaults) => {
            if (defaults && typeof defaults === "object" && !Array.isArray(defaults)) {
              return { ...defaults, ...JSON.parse(JSON.stringify(storage)) };
            }
            return JSON.parse(JSON.stringify(storage));
          },
          set: async (payload) => {
            writes.push(payload);
            Object.assign(storage, payload);
            if (payload.providers) storage.providers = { ...storage.providers, ...payload.providers };
          }
        }
      },
      runtime: {
        sendMessage: async (msg) => {
          if (msg?.type === "FETCH_MODELS") {
            return { ok: true, models: [{ id: "custom-workspace-model", name: "Custom Workspace Model" }] };
          }
          return { ok: false };
        }
      }
    };
    globalThis.document = {
      getElementById: (id) => (id === "model-select" ? modelSelectEl : null),
      createElement: () => ({ value: "", textContent: "" })
    };

    await switchProvider("openwebui");
    await loadModels();

    assert.equal(storage.model, "");
    assert.equal(storage.defaultModel, "");
    assert.equal(storage.providers.openwebui.defaultModel, "");
    assert.equal(modelSelectEl.value, "");
    assert.ok(writes.length >= 1);
    assert.ok(writes.some((w) => w.provider === "openwebui"));
    assert.ok(writes.some((w) => w.model === "" && w.defaultModel === ""));

    let onConnect = null;
    const posted = [];
    const fetchCalls = [];
    delete require.cache[swPath];
    globalThis.chrome.runtime.onConnect = { addListener: (fn) => { onConnect = fn; } };
    globalThis.chrome.runtime.onMessage = { addListener: () => {} };
    globalThis.chrome.runtime.onInstalled = { addListener: () => {} };
    globalThis.chrome.runtime.onStartup = { addListener: () => {} };

    require("../background/service-worker.js");
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/models")) {
        return { ok: true, json: async () => ({ data: [{ id: "custom-workspace-model", name: "Custom Workspace Model", info: { base_model_id: "qwen3-14b" } }] }) };
      }
      fetchCalls.push({ url, options: JSON.parse(options.body) });
      return { ok: true, body: { getReader: () => ({ read: async () => ({ value: undefined, done: true }) }) } };
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "hi" }] });

    assert.equal(fetchCalls[0].url, "http://localhost:3000/api/chat/completions");
    assert.equal(fetchCalls[0].options.model, "custom-workspace-model");
    assert.deepEqual(posted.find((m) => m.type === "MODEL"), { type: "MODEL", model: "custom-workspace-model" });
  } finally {
    delete require.cache[swPath];
    globalThis.chrome = prevChrome;
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
  }
});

test("stale display-name model resolves to canonical id in chat completions", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const fetchBodies = [];
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  try {
    delete require.cache[swPath];
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "Custom Workspace Model",
            defaultModel: "Custom Workspace Model",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };
    require("../background/service-worker.js");
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/models")) {
        return { ok: true, json: async () => ({ data: [{ id: "custom-workspace-model", name: "Custom Workspace Model", info: { base_model_id: "qwen3-14b" } }] }) };
      }
      fetchBodies.push(JSON.parse(options.body));
      return { ok: true, body: { getReader: () => ({ read: async () => ({ value: undefined, done: true }) }) } };
    };
    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: () => {}
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "hi" }] });
    assert.equal(fetchBodies[0].model, "custom-workspace-model");
  } finally {
    delete require.cache[swPath];
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
  }
});

test("chat HTTP 400 error includes resolved model id for debugging", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  try {
    delete require.cache[swPath];
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "custom-workspace-model",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };
    require("../background/service-worker.js");
    globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => '{"detail":"Model not found"}' });
    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "hi" }] });
    assert.equal(posted[0].type, "MODEL");
    const error = posted.find((m) => m.type === "ERROR");
    assert.ok(error, `expected an ERROR message, got ${JSON.stringify(posted)}`);
    assert.match(error.error, /HTTP 400/);
    assert.match(error.error, /Model not found/);
    assert.match(error.error, /\(model: "custom-workspace-model", base_model: "none"\)/);
  } finally {
    delete require.cache[swPath];
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
  }
});

test("Open WebUI 400 Model not found retries the workspace base model with system prompt and knowledge", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const chatBodies = [];
  const posted = [];

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "custom-workspace-model",
                name: "Custom Workspace Model",
                base_model_id: "base-chat-model",
                info: {
                  params: { system: "Workspace system prompt" },
                  meta: { knowledge: [{ id: "kb-1" }] }
                }
              }
            ]
          })
        };
      }
      chatBodies.push(JSON.parse(options.body));
      if (chatBodies.length === 1) {
        return { ok: false, status: 400, text: async () => '{"detail":"Model not found"}' };
      }
      return {
        ok: true,
        body: { getReader: () => ({ read: async () => ({ value: undefined, done: true }) }) }
      };
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "hi" }] });

    assert.equal(chatBodies.length, 2);
    assert.equal(chatBodies[0].model, "custom-workspace-model");
    assert.equal(chatBodies[1].model, "base-chat-model");
    assert.ok(
      chatBodies[1].messages.some((m) => m.content === "Workspace system prompt"),
      "retry must include the workspace system prompt"
    );
    assert.deepEqual(chatBodies[1].files, [{ type: "collection", id: "kb-1" }]);
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

// ---------------------------------------------------------------------------
// Cycle 9: Open WebUI chat completions parsing (SSE + non-streaming JSON)
// ---------------------------------------------------------------------------

function makeStreamResponse(chunks, extra = {}) {
  const queue = [...chunks];
  const encoder = new TextEncoder();
  return {
    ok: true,
    ...extra,
    body: {
      getReader: () => ({
        read: async () => {
          if (queue.length === 0) return { value: undefined, done: true };
          return { value: encoder.encode(queue.shift()), done: false };
        }
      })
    }
  };
}

async function runOpenWebUiChat(responseFactory, messages, modelsPayload) {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  const fetchBodies = [];

  try {
    delete require.cache[swPath];
    // Derive model from modelsPayload if provided, otherwise use default
    const modelFromPayload =
      modelsPayload && modelsPayload.data && modelsPayload.data.length > 0
        ? modelsPayload.data[0].id || "test-model"
        : "test-model";
    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: modelFromPayload,
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("/models")) {
        return { ok: true, json: async () => (modelsPayload || { data: [{ id: "test-model", name: "Test Model" }] }) };
      }
      if (String(url).includes("/v1/chats")) {
        return { ok: true, json: async () => ({ id: "mock-chat-id" }) };
      }
      fetchBodies.push(JSON.parse(options.body));
      return responseFactory();
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: messages || [{ role: "user", content: "hi" }] });
    return { posted, fetchBodies };
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
}

test("Open WebUI SSE stream posts the answer when reasoning_content arrives before delta.content", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Thinking about it" } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello there" } }] })}\n\n`,
    "data: [DONE]\n\n"
  ];
  const { posted, fetchBodies } = await runOpenWebUiChat(() => makeStreamResponse(sse));
  assert.equal(fetchBodies[0].stream, true);
  const chunks = posted.filter((m) => m.type === "CHUNK").map((m) => m.content);
  assert.ok(chunks.includes("Hello there"), `expected answer chunk, got ${JSON.stringify(posted)}`);
  assert.equal(posted[posted.length - 1].type, "DONE");
});

test("Open WebUI reasoning-only SSE stream surfaces the reasoning text instead of a blank bubble", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Model is thinking out loud" } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`,
    "data: [DONE]\n\n"
  ];
  const { posted } = await runOpenWebUiChat(() => makeStreamResponse(sse));
  const chunks = posted.filter((m) => m.type === "CHUNK").map((m) => m.content);
  assert.ok(chunks.includes("Model is thinking out loud"), `expected the reasoning chunk, got ${JSON.stringify(posted)}`);
  assert.equal(posted[posted.length - 1].type, "DONE");
});

test("Open WebUI answers with non-streaming JSON even when stream: true was requested", async () => {
  const body = JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hi from JSON" } }] });
  const { posted, fetchBodies } = await runOpenWebUiChat(() => makeStreamResponse([body]));
  assert.equal(fetchBodies[0].stream, true);
  const chunks = posted.filter((m) => m.type === "CHUNK").map((m) => m.content);
  assert.ok(chunks.includes("Hi from JSON"), `expected JSON content chunk, got ${JSON.stringify(posted)}`);
  assert.equal(posted[posted.length - 1].type, "DONE");
});

test("Open WebUI empty 200 OK response surfaces a clear error instead of a blank bubble", async () => {
  const { posted } = await runOpenWebUiChat(() => makeStreamResponse([]));
  const errors = posted.filter((m) => m.type === "ERROR");
  assert.ok(errors.length > 0, `expected an ERROR, got ${JSON.stringify(posted)}`);
  assert.match(errors[0].error, /Empty response from model \(0 tokens returned\)/);
  assert.equal(posted.some((m) => m.type === "DONE"), false);
});

test("processThinkBlocks strips think blocks only when an answer follows", () => {
  const { processThinkBlocks } = require("../background/service-worker.js");
  assert.equal(processThinkBlocks("<think>reasoning</think>Answer"), "Answer");
  assert.equal(processThinkBlocks("<think>a</think><think>b</think>final answer"), "final answer");
  assert.equal(processThinkBlocks("<think>only reasoning"), "");
  assert.equal(processThinkBlocks("<think>only reasoning", { surfaceThink: true }), "only reasoning");
});

// ---------------------------------------------------------------------------
// Cycle 10: live stream telemetry (STATUS), files normalization, SSE variants
// ---------------------------------------------------------------------------

test("normalizeKnowledgeFiles maps id-bearing knowledge entries to the Open WebUI files schema", () => {
  const { normalizeKnowledgeFiles } = require("../background/service-worker.js");
  assert.deepEqual(
    normalizeKnowledgeFiles([
      { id: "kb-1" },
      { id: "kb-2", type: "file" },
      { id: "kb-3", type: "" },
      { noId: true }
    ]),
    [
      { type: "collection", id: "kb-1" },
      { type: "file", id: "kb-2" },
      { type: "collection", id: "kb-3" }
    ]
  );
  assert.equal(normalizeKnowledgeFiles(null), null);
  assert.equal(normalizeKnowledgeFiles([]), null);
});

test("Open WebUI SSE accepts data:{...} without a space after the colon", async () => {
  const sse = [
    `data:${JSON.stringify({ choices: [{ delta: { content: "NoSpaceHello" } }] })}\n\n`,
    "data:[DONE]\n\n"
  ];
  const { posted } = await runOpenWebUiChat(() => makeStreamResponse(sse));
  const chunks = posted.filter((m) => m.type === "CHUNK").map((m) => m.content);
  assert.ok(chunks.includes("NoSpaceHello"), `expected a NoSpaceHello chunk, got ${JSON.stringify(posted)}`);
  assert.equal(posted.some((m) => m.type === "ERROR"), false);
});

test("Open WebUI extracts visible text from delta.thinking and message.thinking chunks", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { thinking: "delta thinking text" } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ message: { thinking: "message thinking text" } }] })}\n\n`,
    "data: [DONE]\n\n"
  ];
  const { posted } = await runOpenWebUiChat(() => makeStreamResponse(sse));
  const visible = posted.filter((m) => m.type === "CHUNK").map((m) => m.content).join("");
  assert.ok(visible.includes("delta thinking text"), `expected delta.thinking text in ${JSON.stringify(posted)}`);
  assert.ok(visible.includes("message thinking text"), `expected message.thinking text in ${JSON.stringify(posted)}`);
  assert.equal(posted.some((m) => m.type === "ERROR"), false);
});

test("Open WebUI stream posts live STATUS messages while waiting", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n`,
    "data: [DONE]\n\n"
  ];
  const { posted } = await runOpenWebUiChat(() => makeStreamResponse(sse));
  const statuses = posted.filter((m) => m.type === "STATUS").map((m) => m.status);
  assert.ok(
    statuses.some((s) => /^Connecting to .+ \(test-model\)\.\.\.$/.test(s)),
    `expected a Connecting STATUS, got ${JSON.stringify(statuses)}`
  );
  assert.ok(
    statuses.some((s) => /^Receiving stream \(\d+ chunks, \d+ chars\)\.\.\.$/.test(s)),
    `expected a Receiving stream STATUS, got ${JSON.stringify(statuses)}`
  );
});

test("Open WebUI 200 OK stream with 0 visible chars reports HTTP, Content-Type, chunks, and raw body", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "" } }] })}\n\n`,
    "data: [DONE]\n\n"
  ];
  const { posted } = await runOpenWebUiChat(() =>
    makeStreamResponse(sse, {
      status: 200,
      headers: { get: (name) => (name === "content-type" ? "text/event-stream" : "") }
    })
  );
  const errors = posted.filter((m) => m.type === "ERROR");
  assert.ok(errors.length > 0, `expected an ERROR, got ${JSON.stringify(posted)}`);
  assert.match(errors[0].error, /HTTP 200/);
  assert.match(errors[0].error, /Content-Type: text\/event-stream/);
  assert.match(errors[0].error, /chunks: \d+/);
  assert.match(errors[0].error, /raw: "data:/);
});

// ---------------------------------------------------------------------------
// Cycle 11: Open WebUI stream:false with knowledge files + wait ticker
// ---------------------------------------------------------------------------

test("Open WebUI with Knowledge files keeps stream:true, forwards files, and renders JSON fallback", async () => {
  const { posted, fetchBodies } = await runOpenWebUiChat(
    () =>
      makeStreamResponse(
        [JSON.stringify({ choices: [{ message: { role: "assistant", content: "Knowledge answer" } }] })],
        { headers: { get: (name) => (name === "content-type" ? "application/json" : "") } }
      ),
    undefined,
    {
      data: [
        {
          id: "workspace-model",
          name: "Workspace Model",
          info: { meta: { knowledge: [{ type: "collection", id: "kb-42" }] } }
        }
      ]
    }
  );
  assert.equal(fetchBodies[0].stream, true, "knowledge files must keep stream:true so Open WebUI streams SSE immediately");
  assert.deepEqual(fetchBodies[0].files, [{ type: "collection", id: "kb-42" }]);
  const chunks = posted.filter((m) => m.type === "CHUNK").map((m) => m.content);
  assert.ok(chunks.includes("Knowledge answer"), `expected message content chunk, got ${JSON.stringify(posted)}`);
  assert.equal(posted[posted.length - 1].type, "DONE");
  assert.equal(posted.some((m) => m.type === "ERROR"), false);
});

test("Open WebUI without files keeps stream:true with HTTP/Receiving statuses and multi-chunk SSE", async () => {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: "world" } }] })}\n\n`,
    "data: [DONE]\n\n"
  ];
  const { posted, fetchBodies } = await runOpenWebUiChat(
    () =>
      makeStreamResponse(sse, {
        status: 200,
        headers: { get: (name) => (name === "content-type" ? "text/event-stream" : "") }
      }),
    undefined,
    { data: [{ id: "test-model", name: "Test Model" }] }
  );
  assert.equal(fetchBodies[0].stream, true, "standard Open WebUI models must stay stream:true");
  assert.equal("files" in fetchBodies[0], false);
  const statuses = posted.filter((m) => m.type === "STATUS").map((m) => m.status);
  const httpStatus = statuses.find((s) => s.startsWith("HTTP 200 ("));
  assert.ok(httpStatus, `expected an HTTP reading-response STATUS, got ${JSON.stringify(statuses)}`);
  assert.match(httpStatus, / — reading response\.\.\.$/);
  assert.ok(
    statuses.some((s) => /^Receiving stream \(\d+ chunks, \d+ chars\)\.\.\.$/.test(s)),
    `expected a Receiving stream STATUS, got ${JSON.stringify(statuses)}`
  );
  const chunks = posted.filter((m) => m.type === "CHUNK").map((m) => m.content);
  assert.equal(chunks.join(""), "Hello world", `expected streamed deltas to concatenate, got ${JSON.stringify(chunks)}`);
  assert.equal(posted[posted.length - 1].type, "DONE");
});

test("Open WebUI posts elapsed-time Waiting for STATUS updates while awaiting fetch", async () => {
  const { posted } = await runOpenWebUiChat(
    async () => {
      // Simulate long RAG + GPU inference: HTTP headers arrive late.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return makeStreamResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n`,
        "data: [DONE]\n\n"
      ]);
    },
    undefined,
    { data: [{ id: "test-model", name: "Test Model" }] }
  );
  const statuses = posted.filter((m) => m.type === "STATUS").map((m) => m.status);
  assert.ok(
    statuses.some((s) => /Waiting for Open WebUI response \(\d+s\)\.\.\./.test(s)),
    `expected an elapsed-time Waiting for STATUS while awaiting fetch, got ${JSON.stringify(statuses)}`
  );
});

// ---------------------------------------------------------------------------
// Cycle 12: New checks for max_tokens, stall threshold, URL detection, and detail error fields
// ---------------------------------------------------------------------------

test("default max_tokens 2048 is included in /chat/completions payload", async () => {
  const { fetchBodies } = await runOpenWebUiChat(() =>
    makeStreamResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
      "data: [DONE]\n\n"
    ])
  );
  const body = fetchBodies[0];
  assert.ok(body, "fetch should have been called");
  assert.equal(body.max_tokens, 2048, `expected max_tokens=2048 in payload, got ${JSON.stringify(body)}`);
});

test("CHAT_STREAM_STALL_MS is at least 300000 ms", () => {
  const swPath = require.resolve("../background/service-worker.js");
  try {
    delete require.cache[swPath];
    const sw = require("../background/service-worker.js");
    assert.ok(sw.CHAT_STREAM_STALL_MS >= 300000, `CHAT_STREAM_STALL_MS should be >= 300000, got ${sw.CHAT_STREAM_STALL_MS}`);
  } finally {
    delete require.cache[swPath];
  }
});

test("isOpenWebUiUrl detects Open WebUI URLs without misclassifying LM Studio or Ollama", () => {
  const swPath = require.resolve("../background/service-worker.js");
  try {
    delete require.cache[swPath];
    const { isOpenWebUiUrl } = require("../background/service-worker.js");
    assert.equal(isOpenWebUiUrl("http://localhost:3000/api"), true);
    assert.equal(isOpenWebUiUrl("http://localhost:3000/v1"), true);
    assert.equal(isOpenWebUiUrl("http://localhost:3000"), true);
    assert.equal(isOpenWebUiUrl("https://chat.example.com/api"), true);
    assert.equal(isOpenWebUiUrl("http://127.0.0.1:1234/v1"), false);
    assert.equal(isOpenWebUiUrl("http://127.0.0.1:11434/v1"), false);
    assert.equal(isOpenWebUiUrl("http://127.0.0.1:8080/v1"), false);
  } finally {
    delete require.cache[swPath];
  }
});

test("non-standard error/detail fields surface as ERROR message instead of blank bubble", async () => {
  const jsonStr = JSON.stringify({
    choices: [
      {
        message: {
          role: "assistant",
          // Empty content triggers the empty-response diagnostic path while
          // preserving the raw JSON `detail` field in the error message.
          content: ""
        }
      }
    ],
    detail: "Rate limit exceeded, please try again later."
  });

  const { posted } = await runOpenWebUiChat(() =>
    makeStreamResponse([jsonStr], {
      status: 200,
      headers: { get: (name) => (name === "content-type" ? "application/json" : "") }
    })
  );

  const errors = posted.filter((m) => m.type === "ERROR");
  assert.ok(errors.length > 0, `expected an ERROR message, got ${JSON.stringify(posted)}`);
  const detailError = errors.find((m) => m.error && m.error.includes("detail"));
  assert.ok(detailError, `expected ERROR to contain "detail", got ${JSON.stringify(errors)}`);
  assert.match(
    detailError.error,
    /Rate limit exceeded/,
    `expected error message to contain "Rate limit exceeded", got ${detailError.error}`
  );
});

test("hung fetch before HTTP headers times out via streamStallMs and clears waitTicker", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  let aborted = false;

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "shadow-villas-front",
            systemPrompt: "Sys",
            maxContextChars: 100,
            streamStallMs: 1200
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = (url, options = {}) => {
      if (String(url).endsWith("/models")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: [
              {
                id: "shadow-villas-front",
                name: "Shadow Villas Front",
                info: { meta: { knowledge: [{ type: "collection", id: "kb-hoa" }] } }
              }
            ]
          })
        });
      }
      // Simulate an Open WebUI request that never returns HTTP headers until aborted.
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => {
          aborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({ action: "CHAT", messages: [{ role: "user", content: "Draft a reply" }] });

    assert.equal(aborted, true, "hung fetch must be aborted when streamStallMs expires");
    const errors = posted.filter((m) => m.type === "ERROR");
    assert.equal(errors.length, 1, `expected exactly one timeout ERROR, got ${JSON.stringify(posted)}`);
    assert.match(errors[0].error, /Request timed out: no response from/);
    assert.equal(posted.some((m) => m.type === "DONE"), false);

    // Ensure waitTicker was cleared and no more STATUS messages arrive after timeout.
    const countAfterTimeout = posted.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(posted.length, countAfterTimeout, "waitTicker must not post STATUS after timeout");
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

// ---------------------------------------------------------------------------
// Cycle 13: Strict Open WebUI Workspace-only model filtering & explicit selection
// ---------------------------------------------------------------------------

test("FETCH_MODELS for Open WebUI filters strictly to Workspace models with base_model_id", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onMessage = null;

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { onMessage = fn; } },
        onConnect: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "sk-test",
            model: "",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url) => {
      assert.equal(String(url), "http://localhost:3000/api/models");
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: "qwen3-14b", name: "qwen3-14b" },
            { id: "text-embedding-nomic-embed-text-v1.5", name: "text-embedding-nomic-embed-text-v1.5" },
            {
              id: "shadow-villas-front-desk",
              name: "Shadow Villas Front Desk",
              info: { base_model_id: "qwen3-14b" }
            },
            {
              id: "shadow-villas-president",
              name: "Shadow Villas President",
              base_model_id: "qwen3-14b"
            }
          ]
        })
      };
    };

    const res = await new Promise((resolve) => {
      onMessage({ type: "FETCH_MODELS" }, {}, resolve);
    });

    assert.equal(res.ok, true);
    assert.equal(res.warning, undefined);
    assert.deepEqual(res.models, [
      { id: "shadow-villas-front-desk", name: "Shadow Villas Front Desk" },
      { id: "shadow-villas-president", name: "Shadow Villas President" }
    ]);
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

test("FETCH_MODELS for Open WebUI returns warning when zero Workspace models exist", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onMessage = null;

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: (fn) => { onMessage = fn; } },
        onConnect: { addListener: () => {} },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "sk-test",
            model: "",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        data: [
          { id: "qwen3-14b", name: "qwen3-14b" },
          { id: "text-embedding-nomic-embed-text-v1.5", name: "text-embedding-nomic-embed-text-v1.5" }
        ]
      })
    });

    const res = await new Promise((resolve) => {
      onMessage({ type: "FETCH_MODELS" }, {}, resolve);
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.models, []);
    assert.equal(
      res.warning,
      "No Open WebUI Workspace models found. Create a custom model in Open WebUI Workspace → Models."
    );
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

test("sidebar Open WebUI mode omits Auto option, shows placeholder, and preserves saved Workspace model", async () => {
  const { loadModels } = require("../sidebar/sidebar.js");
  const prevChrome = globalThis.chrome;
  const prevDocument = globalThis.document;

  const makeSelect = () => {
    const options = [{ value: "", textContent: "Auto Model", disabled: false }];
    return {
      options,
      value: "",
      selectedIndex: 0,
      title: "",
      remove(idx) { options.splice(idx, 1); },
      appendChild(opt) { options.push(opt); }
    };
  };

  try {
    // 1. No saved model -> placeholder shown, no Auto option, value stays empty
    const selectEmpty = makeSelect();
    globalThis.document = {
      getElementById: (id) => (id === "model-select" ? selectEmpty : null),
      createElement: () => ({ value: "", textContent: "", disabled: false })
    };
    globalThis.chrome = {
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            model: "",
            defaultModel: "",
            selectedModel: ""
          }),
          set: async () => {}
        }
      },
      runtime: {
        sendMessage: async () => ({
          ok: true,
          models: [
            { id: "shadow-villas-front-desk", name: "Shadow Villas Front Desk" },
            { id: "shadow-villas-president", name: "Shadow Villas President" }
          ]
        })
      }
    };

    await loadModels();
    assert.equal(selectEmpty.options[0].textContent, "Select a WebUI model…");
    assert.equal(selectEmpty.options[0].disabled, true);
    assert.equal(selectEmpty.options.some((o) => /Auto/i.test(o.textContent)), false);
    assert.equal(selectEmpty.value, "");

    // 2. Saved Workspace model matches -> pre-selected automatically
    const selectSaved = makeSelect();
    globalThis.document = {
      getElementById: (id) => (id === "model-select" ? selectSaved : null),
      createElement: () => ({ value: "", textContent: "", disabled: false })
    };
    globalThis.chrome.storage.local.get = async () => ({
      provider: "openwebui",
      baseUrl: "http://localhost:3000/api",
      selectedModel: "shadow-villas-president"
    });

    await loadModels();
    assert.equal(selectSaved.options[0].textContent, "Select a WebUI model…");
    assert.equal(selectSaved.value, "shadow-villas-president");
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.document = prevDocument;
  }
});

// ---------------------------------------------------------------------------
// Cycle 14: Open WebUI web chat history persistence (/v1/chats/new & /v1/chats/<id>)
// ---------------------------------------------------------------------------

test("Open WebUI first turn persists chat via /v1/chats/new and emits OPENWEBUI_CHAT_ID", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  const syncCalls = [];

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "sk-history",
            model: "shadow-villas-front-desk",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url, options = {}) => {
      const u = String(url);
      if (u.endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "shadow-villas-front-desk",
                name: "Shadow Villas Front Desk",
                info: { base_model_id: "qwen3-14b" }
              }
            ]
          })
        };
      }
      if (u.endsWith("/chat/completions")) {
        return makeStreamResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Drafted reply." } }] })}\n\n`,
          "data: [DONE]\n\n"
        ]);
      }
      if (u.includes("/v1/chats")) {
        syncCalls.push({ url: u, method: options.method, headers: options.headers, body: JSON.parse(options.body) });
        return { ok: true, status: 200, json: async () => ({ id: "chat-uuid-1" }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({
      action: "CHAT",
      modelOverride: "shadow-villas-front-desk",
      messages: [{ role: "user", content: "Summarize the HOA rules" }],
      openWebUiChatId: null
    });

    assert.equal(syncCalls.length, 1);
    assert.equal(syncCalls[0].url, "http://localhost:3000/api/v1/chats/new");
    assert.equal(syncCalls[0].method, "POST");
    assert.equal(syncCalls[0].headers.Authorization, "Bearer sk-history");

    const chat = syncCalls[0].body.chat;
    assert.equal(chat.title, "Summarize the HOA rules");
    assert.deepEqual(chat.models, ["shadow-villas-front-desk"]);
    assert.equal(chat.messages.length, 2);
    assert.equal(chat.messages[0].role, "user");
    assert.equal(chat.messages[0].parentId, null);
    assert.deepEqual(chat.messages[0].childrenIds, [chat.messages[1].id]);
    assert.equal(chat.messages[1].role, "assistant");
    assert.equal(chat.messages[1].content, "Drafted reply.");
    assert.equal(chat.messages[1].parentId, chat.messages[0].id);
    assert.equal(chat.history.currentId, chat.messages[1].id);
    assert.equal(chat.history.messages[chat.messages[0].id].content, "Summarize the HOA rules");
    assert.equal(chat.history.messages[chat.messages[1].id].content, "Drafted reply.");

    const idMsgIdx = posted.findIndex((m) => m.type === "OPENWEBUI_CHAT_ID");
    const doneIdx = posted.findIndex((m) => m.type === "DONE");
    assert.ok(idMsgIdx >= 0, `expected OPENWEBUI_CHAT_ID in ${JSON.stringify(posted)}`);
    assert.equal(posted[idMsgIdx].chatId, "chat-uuid-1");
    assert.ok(doneIdx > idMsgIdx, "OPENWEBUI_CHAT_ID must be emitted before DONE");
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

test("Open WebUI follow-up turn updates existing chat via /v1/chats/<id>", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  const syncCalls = [];

  try {
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "sk-history",
            model: "shadow-villas-president",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    globalThis.fetch = async (url, options = {}) => {
      const u = String(url);
      if (u.endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              {
                id: "shadow-villas-president",
                name: "Shadow Villas President",
                info: { base_model_id: "qwen3-14b" }
              }
            ]
          })
        };
      }
      if (u.endsWith("/chat/completions")) {
        return makeStreamResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Second answer." } }] })}\n\n`,
          "data: [DONE]\n\n"
        ]);
      }
      if (u.includes("/v1/chats")) {
        syncCalls.push({ url: u, method: options.method, body: JSON.parse(options.body) });
        return { ok: true, status: 200, json: async () => ({ id: "chat-uuid-1" }) };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);
    await port.handler({
      action: "CHAT",
      modelOverride: "shadow-villas-president",
      openWebUiChatId: "chat-uuid-1",
      messages: [
        { role: "user", content: "First question" },
        { role: "assistant", content: "First answer" },
        { role: "user", content: "Second question" }
      ]
    });

    assert.equal(syncCalls.length, 1);
    assert.equal(syncCalls[0].url, "http://localhost:3000/api/v1/chats/chat-uuid-1");
    assert.equal(syncCalls[0].method, "POST");
    const chat = syncCalls[0].body.chat;
    assert.equal(chat.messages.length, 4);
    assert.equal(chat.messages[3].content, "Second answer.");
    assert.equal(chat.messages[3].parentId, chat.messages[2].id);
    assert.deepEqual(chat.messages[2].childrenIds, [chat.messages[3].id]);
    assert.equal(chat.history.currentId, chat.messages[3].id);
    assert.equal(posted.some((m) => m.type === "OPENWEBUI_CHAT_ID"), false);
    assert.equal(posted[posted.length - 1].type, "DONE");
  } finally {
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});

test("Open WebUI chat history sync failure logs warning without blocking DONE", async () => {
  const swPath = require.resolve("../background/service-worker.js");
  let onConnect = null;
  const posted = [];
  const warnings = [];
  const prevWarn = console.warn;

  try {
    console.warn = (...args) => warnings.push(args.join(" "));
    delete require.cache[swPath];

    globalThis.chrome = {
      runtime: {
        onMessage: { addListener: () => {} },
        onConnect: { addListener: (fn) => { onConnect = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      storage: {
        local: {
          get: async () => ({
            provider: "openwebui",
            baseUrl: "http://localhost:3000/api",
            apiKey: "",
            model: "shadow-villas-front-desk",
            systemPrompt: "Sys",
            maxContextChars: 100
          })
        }
      }
    };

    require("../background/service-worker.js");

    let failMode = "http500";
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith("/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [{ id: "shadow-villas-front-desk", name: "Shadow Villas Front Desk", info: { base_model_id: "qwen3-14b" } }]
          })
        };
      }
      if (u.endsWith("/chat/completions")) {
        return makeStreamResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Answer still delivered." } }] })}\n\n`,
          "data: [DONE]\n\n"
        ]);
      }
      if (u.includes("/v1/chats")) {
        if (failMode === "http500") return { ok: false, status: 500, json: async () => ({ detail: "DB error" }) };
        throw new Error("Network failure");
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const port = {
      name: "ai-stream",
      onDisconnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { port.handler = fn; } },
      postMessage: (msg) => posted.push(msg)
    };
    onConnect(port);

    // HTTP 500 on /v1/chats/new
    await port.handler({
      action: "CHAT",
      modelOverride: "shadow-villas-front-desk",
      messages: [{ role: "user", content: "Hi" }]
    });
    assert.equal(posted[posted.length - 1].type, "DONE");
    assert.equal(posted.some((m) => m.type === "ERROR"), false);
    assert.ok(warnings.some((w) => w.includes("HTTP 500")));

    // Network throw on /v1/chats/new
    posted.length = 0;
    failMode = "throw";
    await port.handler({
      action: "CHAT",
      modelOverride: "shadow-villas-front-desk",
      messages: [{ role: "user", content: "Hi again" }]
    });
    assert.equal(posted[posted.length - 1].type, "DONE");
    assert.equal(posted.some((m) => m.type === "ERROR"), false);
    assert.ok(warnings.some((w) => w.includes("Network failure")));
  } finally {
    console.warn = prevWarn;
    delete require.cache[swPath];
    delete globalThis.chrome;
    delete globalThis.fetch;
  }
});
