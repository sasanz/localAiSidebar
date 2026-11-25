const { test, expect, chromium } = require("@playwright/test");
const http = require("node:http");
const path = require("path");
const fs = require("fs");
const os = require("os");

const EXTENSION_PATH = path.resolve(__dirname, "..");

function startMockServers() {
  return new Promise((resolve) => {
    const capturedRequests = [];
    const capturedChatSyncs = [];
    let nextOpenWebUiChatSeq = 0;
    let slowStreamMode = false;
    let delayedStreamMs = 0;
    let openWebUiMode = "json"; // "json" | "hang"
    let openWebUiDelayMs = 1500;
    const openWebUiHungResponses = [];

    const aiServer = http.createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.url === "/api/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "qwen3-14b",
                name: "qwen3-14b"
              },
              {
                id: "text-embedding-nomic-embed-text-v1.5",
                name: "text-embedding-nomic-embed-text-v1.5"
              },
              {
                id: "shadow-villas-front",
                name: "Shadow Villas Front",
                info: {
                  base_model_id: "qwen3-14b",
                  meta: {
                    knowledge: [{ type: "collection", id: "kb-hoa" }]
                  }
                }
              },
              {
                id: "shadow-villas-front-desk",
                name: "Shadow Villas Front Desk",
                info: {
                  base_model_id: "qwen3-14b",
                  meta: {
                    knowledge: [{ type: "collection", id: "kb-hoa" }]
                  }
                }
              },
              {
                id: "shadow-villas-president",
                name: "Shadow Villas President",
                info: {
                  base_model_id: "qwen3-14b"
                }
              }
            ]
          })
        );
        return;
      }

      if (req.url.endsWith("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "qwen3-30b-mock" }, { id: "gemma-4-mock" }] }));
        return;
      }

      if (req.url === "/api/v1/chats/new" || req.url.startsWith("/api/v1/chats/")) {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
          let body = null;
          try { body = JSON.parse(raw); } catch {}
          const isNew = req.url === "/api/v1/chats/new";
          const chatId = isNew
            ? `owui-chat-${++nextOpenWebUiChatSeq}`
            : decodeURIComponent(req.url.slice("/api/v1/chats/".length));
          capturedChatSyncs.push({ method: req.method, url: req.url, chatId, body });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ id: chatId, title: body?.chat?.title || "Chat" }));
        });
        return;
      }

      if (req.url === "/api/chat/completions") {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
          let parsedReq = null;
          try { parsedReq = JSON.parse(raw); capturedRequests.push(parsedReq); } catch {}

          if (openWebUiMode === "hang") {
            openWebUiHungResponses.push(res);
            res.on("close", () => {
              if (!res.writableEnded) res.end();
            });
            return;
          }

          setTimeout(() => {
            if (res.writableEnded) return;
            const respModel = parsedReq?.model || "shadow-villas-front";
            if (parsedReq?.stream === true) {
              res.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive"
              });
              res.write(
                `data: ${JSON.stringify({
                  id: "chatcmpl-owui-draft",
                  model: respModel,
                  choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Internal reasoning: draft a polite acknowledgement to Ivette." } }]
                })}\n\n`
              );
              setTimeout(() => {
                if (res.writableEnded) return;
                res.write(
                  `data: ${JSON.stringify({
                    id: "chatcmpl-owui-draft",
                    model: respModel,
                    choices: [{ index: 0, delta: { content: "Hi Ivette,\n\nThank you for letting the Board know about your Tuesday appointment and the recent processing delays. " } }]
                  })}\n\n`
                );
                res.write(
                  `data: ${JSON.stringify({
                    id: "chatcmpl-owui-draft",
                    model: respModel,
                    choices: [{ index: 0, delta: { content: "We appreciate the update and look forward to catching up on Wednesday.\n\nBest regards,\nBoard Member" }, finish_reason: "stop" }]
                  })}\n\n`
                );
                res.write("data: [DONE]\n\n");
                res.end();
              }, 250);
              return;
            }

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "chatcmpl-owui-draft",
                model: respModel,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: "assistant",
                      reasoning_content: "Internal reasoning: draft a polite acknowledgement to Ivette.",
                      content:
                        "Hi Ivette,\n\nThank you for letting the Board know about your Tuesday appointment and the recent processing delays. We appreciate the update and look forward to catching up on Wednesday.\n\nBest regards,\nBoard Member"
                    },
                    finish_reason: "stop"
                  }
                ]
              })
            );
          }, openWebUiDelayMs);
        });
        return;
      }

      if (req.url.endsWith("/chat/completions")) {
        let raw = "";
        req.on("data", (chunk) => { raw += chunk; });
        req.on("end", () => {
          try { capturedRequests.push(JSON.parse(raw)); } catch {}
          if (delayedStreamMs > 0) {
            setTimeout(() => {
              if (res.writableEnded) return;
              res.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache",
                "Connection": "keep-alive"
              });
              res.write('data: {"choices":[{"delta":{"content":"First streamed chunk "}}]}\n\n');
              setTimeout(() => {
                if (res.writableEnded) return;
                res.write('data: {"choices":[{"delta":{"content":"and second streamed chunk."}}]}\n\n');
                res.write("data: [DONE]\n\n");
                res.end();
              }, 300);
            }, delayedStreamMs);
            return;
          }

          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive"
          });

          if (slowStreamMode) {
            res.write('data: {"choices":[{"delta":{"content":"Partial output before stop..."}}]}\n\n');
            const timer = setInterval(() => {
              if (res.writableEnded) {
                clearInterval(timer);
                return;
              }
              res.write('data: {"choices":[{"delta":{"content":" more"}}]}\n\n');
            }, 150);
            req.on("close", () => clearInterval(timer));
            return;
          }

          res.write('data: {"choices":[{"delta":{"reasoning_content":"Analyzing context..."}}]}\n\n');
          res.write('data: {"choices":[{"delta":{"content":"| Metric | Value |\\n|---|---|\\n| Status | Verified |"}}]}\n\n');
          res.write("data: [DONE]\n\n");
          res.end();
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    const webServer = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      if (req.url === "/email") {
        res.end(`<!DOCTYPE html><html><head><title>Schedule Update and Processing Delay</title></head>
          <body>
            <h1>Schedule Update and Processing Delay</h1>
            <p>From: Ivette Corea &lt;Ivette@highergroundmgmt.com&gt;</p>
            <p>Dear Board Members, I will be out of the office all day Tuesday for a doctor's appointment and will return on Wednesday. I am experiencing some delays beyond my normal processing time.</p>
          </body></html>`);
        return;
      }
      res.end(`<!DOCTYPE html><html><head><title>Shadow Villas HOA Notice</title></head>
        <body><h1>Annual Roof Inspection</h1><p>Inspection begins Monday at 9:00 AM for all 18 units.</p></body></html>`);
    });

    aiServer.listen(0, "127.0.0.1", () => {
      const aiPort = aiServer.address().port;
      webServer.listen(0, "127.0.0.1", () => {
        const webPort = webServer.address().port;
        resolve({
          aiBaseUrl: `http://127.0.0.1:${aiPort}/v1`,
          openWebUiBaseUrl: `http://127.0.0.1:${aiPort}/api`,
          webUrl: `http://127.0.0.1:${webPort}/notice`,
          emailUrl: `http://127.0.0.1:${webPort}/email`,
          capturedRequests,
          capturedChatSyncs,
          setSlowStream: (val) => { slowStreamMode = val; },
          setDelayedStream: (ms) => { delayedStreamMs = Number(ms) || 0; },
          setOpenWebUiMode: (mode) => { openWebUiMode = mode; },
          setOpenWebUiDelay: (ms) => { openWebUiDelayMs = Number(ms) || 0; },
          close: () => {
            for (const hung of openWebUiHungResponses) {
              try { if (!hung.writableEnded) hung.end(); } catch {}
            }
            aiServer.close();
            webServer.close();
          }
        });
      });
    });
  });
}

test.describe("Local AI Sidebar Full Functional Suite", () => {
  test("Covers Options persistence, active tab context toggle, multimodal attachments, streaming tables, multi-turn history, stop abort, and offline errors", async () => {
    const env = await startMockServers();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ai-func-"));

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`
      ]
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
      const extId = sw.url().split("/")[2];

      // 1. OPTIONS PAGE: Save custom settings, verify persistence, test reset
      const optionsPage = await context.newPage();
      await optionsPage.goto(`chrome-extension://${extId}/options/options.html`);

      // Wait for the initial default-settings model probe to settle so a late
      // response cannot overwrite the mock model list populated below.
      await expect(optionsPage.locator("#baseUrl")).toHaveValue("http://localhost:1234/v1");
      await expect(optionsPage.locator("#server-status")).not.toHaveText("Checking server...");

      await optionsPage.selectOption("#provider", "ollama");
      await optionsPage.fill("#baseUrl", env.aiBaseUrl);
      await optionsPage.fill("#maxContextChars", "5000");
      await optionsPage.fill("#systemPrompt", "Custom test system prompt.");
      await optionsPage.click("#refresh-models-btn");
      await expect(optionsPage.locator("#model")).toContainText("qwen3-30b-mock");

      await optionsPage.click('button[type="submit"]');
      await expect(optionsPage.locator("#status-msg")).not.toBeEmpty();

      await optionsPage.reload();
      await expect(optionsPage.locator("#baseUrl")).toHaveValue(env.aiBaseUrl);
      await expect(optionsPage.locator("#maxContextChars")).toHaveValue("5000");
      await expect(optionsPage.locator("#systemPrompt")).toHaveValue("Custom test system prompt.");
      await optionsPage.close();

      // 2. ACTIVE WEBPAGE CONTEXT: Open live HTTP webpage, then open sidebar
      const contentTab = await context.newPage();
      await contentTab.goto(env.webUrl);
      await expect(contentTab.locator("h1")).toHaveText("Annual Roof Inspection");

      const sidebar = await context.newPage();
      await sidebar.goto(`chrome-extension://${extId}/sidebar/sidebar.html`);
      await expect(sidebar.locator("#model-select")).toContainText("qwen3-30b-mock");
      await sidebar.selectOption("#model-select", "gemma-4-mock");

      // Refresh page context while contentTab is active
      await contentTab.bringToFront();
      await sidebar.locator("#refresh-page-btn").click();
      await expect(sidebar.locator("#page-status")).toContainText("Shadow Villas HOA Notice");

      // 3. QUICK ACTION + SSE STREAMING TABLE + PAGE CONTEXT INCLUDED
      await sidebar.locator("#btn-summarize").click();
      await expect(sidebar.locator("#chat-messages table")).toBeVisible();
      await expect(sidebar.locator("#chat-messages td").last()).toHaveText("Verified");

      const firstReq = env.capturedRequests.at(-1);
      expect(firstReq.model).toBe("gemma-4-mock");
      expect(firstReq.messages[0].content).toContain("Shadow Villas HOA Notice");
      expect(firstReq.messages[0].content).toContain("Annual Roof Inspection");

      // 4. UNCHECK PAGE CONTEXT TOGGLE + MULTI-TURN CONVERSATION HISTORY
      await sidebar.locator("#include-page-toggle").uncheck();
      await sidebar.fill("#user-input", "Follow up without page context");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#chat-messages .message")).toHaveCount(4); // 2 user + 2 assistant

      const secondReq = env.capturedRequests.at(-1);
      expect(secondReq.messages[0].content).not.toContain("Annual Roof Inspection");
      expect(secondReq.messages.length).toBeGreaterThanOrEqual(4);

      // 5. NEW CHAT RESET (#new-chat-btn)
      await sidebar.click("#new-chat-btn");
      await expect(sidebar.locator("#chat-messages .message")).toHaveCount(0);
      await expect(sidebar.locator("#welcome-state")).toBeVisible();

      // 6. MULTIMODAL ATTACHMENTS (Text + PNG Image)
      const tinyPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
      );
      await sidebar.setInputFiles("#file-input", [
        { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Attached spec notes") },
        { name: "diagram.png", mimeType: "image/png", buffer: tinyPng }
      ]);
      await expect(sidebar.locator("#attachment-list")).toBeVisible();
      await expect(sidebar.locator("#attachment-list")).toContainText("notes.txt");
      await expect(sidebar.locator("#attachment-list")).toContainText("diagram.png");

      await sidebar.fill("#user-input", "Inspect attached files");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#chat-messages table")).toBeVisible();

      const attachmentReq = env.capturedRequests.at(-1);
      const lastUserMsg = attachmentReq.messages.at(-1);
      expect(Array.isArray(lastUserMsg.content)).toBe(true);
      expect(lastUserMsg.content[0].text).toContain("Attached spec notes");
      expect(lastUserMsg.content[1].type).toBe("image_url");

      // 7. MID-STREAM ABORT (#stop-btn)
      env.setSlowStream(true);
      await sidebar.fill("#user-input", "Stream slowly");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#stop-btn")).toBeVisible();
      await expect(sidebar.locator("#send-btn")).toBeHidden();
      await expect(sidebar.locator("#chat-messages")).toContainText("Partial output before stop...");
      await sidebar.click("#stop-btn");
      await expect(sidebar.locator("#send-btn")).toBeVisible();
      await expect(sidebar.locator("#stop-btn")).toBeHidden();
      env.setSlowStream(false);

      // 8. OFFLINE SERVER ERROR RECOVERY
      await sidebar.evaluate(async () => {
        await chrome.storage.local.set({ baseUrl: "http://127.0.0.1:1/v1" });
      });
      await sidebar.fill("#user-input", "Test offline handling");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#chat-messages .message").last()).toContainText(/error|failed|fetch/i);
    } finally {
      await context.close();
      env.close();
    }
  });

  test("Covers options provider defaults and reset, attachment removal, multiline input, and restricted page context", async () => {
    test.setTimeout(90000);
    const env = await startMockServers();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ai-edge-"));

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`
      ]
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
      const extId = sw.url().split("/")[2];

      // 1. OPTIONS PAGE EDGE CASES: provider-driven baseUrl, unreachable server, reset
      const optionsPage = await context.newPage();
      await optionsPage.goto(`chrome-extension://${extId}/options/options.html`);
      await expect(optionsPage.locator("#baseUrl")).toHaveValue("http://localhost:1234/v1");

      await optionsPage.selectOption("#provider", "ollama");
      await expect(optionsPage.locator("#baseUrl")).toHaveValue("http://127.0.0.1:11434/v1");

      await optionsPage.selectOption("#provider", "lmstudio");
      await expect(optionsPage.locator("#baseUrl")).toHaveValue("http://localhost:1234/v1");

      await optionsPage.fill("#baseUrl", "http://127.0.0.1:1/v1");
      await optionsPage.click("#refresh-models-btn");
      await expect(optionsPage.locator("#server-status")).toHaveText("Server not reachable");

      await optionsPage.click("#reset-btn");
      await expect(optionsPage.locator("#provider")).toHaveValue("lmstudio");
      await expect(optionsPage.locator("#baseUrl")).toHaveValue("http://localhost:1234/v1");
      await expect(optionsPage.locator("#maxContextChars")).toHaveValue("12000");
      await expect(optionsPage.locator("#status-msg")).toHaveText("Reset to defaults.");
      await optionsPage.close();

      // 2. SIDEBAR EDGE CASES
      const sidebar = await context.newPage();
      await sidebar.goto(`chrome-extension://${extId}/sidebar/sidebar.html`);
      await sidebar.evaluate(async (url) => {
        await chrome.storage.local.set({ provider: "lmstudio", baseUrl: url, model: "qwen3-30b-mock" });
      }, env.aiBaseUrl);
      await sidebar.reload();
      await expect(sidebar.locator("#model-select")).toContainText("qwen3-30b-mock");

      // 2a. Removing one of two attached text files
      await sidebar.setInputFiles("#file-input", [
        { name: "keep.txt", mimeType: "text/plain", buffer: Buffer.from("keep this file") },
        { name: "drop.txt", mimeType: "text/plain", buffer: Buffer.from("drop this file") }
      ]);
      await expect(sidebar.locator("#attachment-list")).toContainText("keep.txt");
      await expect(sidebar.locator("#attachment-list")).toContainText("drop.txt");

      await sidebar
        .locator(".attachment-pill", { hasText: "drop.txt" })
        .locator('button[title="Remove"]')
        .click();

      await expect(sidebar.locator("#attachment-list")).toContainText("keep.txt");
      await expect(sidebar.locator("#attachment-list")).not.toContainText("drop.txt");

      // 2b. Shift+Enter inserts a newline without sending; Enter sends
      await expect(sidebar.locator("#chat-messages .message")).toHaveCount(0);
      await sidebar.locator("#user-input").focus();
      await sidebar.keyboard.type("Line 1");
      await sidebar.keyboard.press("Shift+Enter");
      await sidebar.keyboard.type("Line 2");
      await expect(sidebar.locator("#user-input")).toHaveValue("Line 1\nLine 2");
      await expect(sidebar.locator("#chat-messages .message")).toHaveCount(0);

      await sidebar.keyboard.press("Enter");
      await expect(sidebar.locator("#chat-messages .message.user")).toHaveCount(1);
      await expect(sidebar.locator("#chat-messages .message.user")).toContainText("Line 1");
      await expect(sidebar.locator("#chat-messages .message.user")).toContainText("Line 2");

      // 2c. Refreshing page context from a restricted browser tab
      const restrictedTab = await context.newPage();
      try {
        await restrictedTab.goto("chrome://version");
      } catch {
        await restrictedTab.goto("chrome://settings");
      }
      await restrictedTab.bringToFront();
      await sidebar.locator("#refresh-page-btn").click();
      await expect(sidebar.locator("#page-status")).toHaveText("Cannot read browser system pages.");
    } finally {
      await context.close();
      env.close();
    }
  });

  test("Covers live waiting ticker, receiving SSE stream chunks, and completion unlock", async () => {
    test.setTimeout(90000);
    const env = await startMockServers();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ai-stream-"));

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`
      ]
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
      const extId = sw.url().split("/")[2];

      const sidebar = await context.newPage();
      await sidebar.goto(`chrome-extension://${extId}/sidebar/sidebar.html`);
      await sidebar.evaluate(async (url) => {
        await chrome.storage.local.set({ provider: "lmstudio", baseUrl: url, model: "qwen3-30b-mock" });
      }, env.aiBaseUrl);
      await sidebar.reload();
      await expect(sidebar.locator("#model-select")).toContainText("qwen3-30b-mock");
      await sidebar.selectOption("#model-select", "qwen3-30b-mock");

      env.setDelayedStream(2500);
      await sidebar.locator("#include-page-toggle").uncheck();

      await sidebar.fill("#user-input", "Stream delayed");
      await sidebar.click("#send-btn");

      const assistant = sidebar.locator("#chat-messages .message.assistant");
      await expect(assistant).toContainText("Waiting for", { timeout: 5000 });
      await expect(sidebar.locator("#send-btn")).toBeHidden();
      await expect(sidebar.locator("#stop-btn")).toBeVisible();
      await expect(assistant).toContainText("First streamed chunk", { timeout: 10000 });
      await expect(assistant).toContainText("First streamed chunk and second streamed chunk.", { timeout: 10000 });
      await expect(sidebar.locator("#send-btn")).toBeVisible();
      await expect(sidebar.locator("#send-btn")).toBeEnabled();
      await expect(sidebar.locator("#stop-btn")).toBeHidden();
    } finally {
      await context.close();
      env.close();
    }
  });

  test("Covers Open WebUI RAG Draft Reply completion and hung-request timeout recovery", async () => {
    test.setTimeout(90000);
    const env = await startMockServers();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ai-owui-draft-"));

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`
      ]
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
      const extId = sw.url().split("/")[2];

      // 1. Open mock email page and load it as page context in the sidebar
      const emailTab = await context.newPage();
      await emailTab.goto(env.emailUrl);
      await expect(emailTab.locator("h1")).toHaveText("Schedule Update and Processing Delay");

      const sidebar = await context.newPage();
      await sidebar.goto(`chrome-extension://${extId}/sidebar/sidebar.html`);
      await sidebar.evaluate(async (url) => {
        await chrome.storage.local.set({
          provider: "openwebui",
          baseUrl: url,
          model: "shadow-villas-front",
          defaultModel: "shadow-villas-front",
          providers: {
            openwebui: { baseUrl: url, apiKey: "", defaultModel: "shadow-villas-front" }
          }
        });
      }, env.openWebUiBaseUrl);
      await sidebar.reload();

      await expect(sidebar.locator("#sidebar-provider-select")).toHaveValue("openwebui");
      await expect(sidebar.locator("#model-select")).toContainText("Shadow Villas Front");
      await sidebar.selectOption("#model-select", "shadow-villas-front");

      await emailTab.bringToFront();
      await sidebar.locator("#refresh-page-btn").click();
      await expect(sidebar.locator("#page-status")).toContainText("Schedule Update and Processing Delay");

      // 2. Click Draft Reply and verify waiting UI -> completed email response -> unlocked composer
      env.setOpenWebUiMode("json");
      env.setOpenWebUiDelay(1800);
      await sidebar.locator("#btn-draft-reply").click();

      const firstAssistant = sidebar.locator("#chat-messages .message.assistant").last();
      await expect(firstAssistant).toContainText("Waiting for Open WebUI response", { timeout: 5000 });
      await expect(firstAssistant.locator(".typing-dots")).toBeVisible();
      await expect(firstAssistant.locator(".typing-dots span")).toHaveCount(3);
      await expect(sidebar.locator("#send-btn")).toBeHidden();
      await expect(sidebar.locator("#stop-btn")).toBeVisible();

      // Must complete with the actual drafted email body, NOT stay stuck on Waiting or leak reasoning_content
      await expect(firstAssistant).toContainText("Hi Ivette,", { timeout: 10000 });
      await expect(firstAssistant).toContainText("Wednesday", { timeout: 10000 });
      await expect(firstAssistant).not.toContainText("Waiting for Open WebUI response");
      await expect(firstAssistant).not.toContainText("Internal reasoning:");
      await expect(firstAssistant.locator(".typing-dots")).toHaveCount(0);

      // Verify action buttons appear and composer unlocks
      await expect(firstAssistant.locator(".msg-action-btn", { hasText: "Copy" })).toBeVisible();
      await expect(firstAssistant.locator(".msg-action-btn", { hasText: "Insert into Outlook" })).toBeVisible();
      await expect(sidebar.locator("#send-btn")).toBeVisible();
      await expect(sidebar.locator("#send-btn")).toBeEnabled();
      await expect(sidebar.locator("#stop-btn")).toBeHidden();

      // Verify exact Open WebUI RAG payload keeps stream:true and forwards files
      const draftReq = env.capturedRequests.at(-1);
      expect(draftReq.model).toBe("shadow-villas-front");
      expect(draftReq.stream).toBe(true);
      expect(draftReq.max_tokens).toBe(2048);
      expect(draftReq.files).toEqual([{ type: "collection", id: "kb-hoa" }]);
      expect(draftReq.messages[0].content).toContain("Schedule Update and Processing Delay");
      expect(draftReq.messages[0].content).toContain("Ivette Corea");
      expect(draftReq.messages.at(-1).content).toContain("Draft a clear, ready-to-send reply");

      // 3. Hung Open WebUI request must time out cleanly instead of hanging forever, then recover
      env.setOpenWebUiMode("hang");
      await sidebar.evaluate(async () => {
        await chrome.storage.local.set({ streamStallMs: 2500 });
      });

      await sidebar.locator("#btn-draft-reply").click();
      const timedOutAssistant = sidebar.locator("#chat-messages .message.assistant").last();
      await expect(timedOutAssistant).toContainText("Waiting for Open WebUI response", { timeout: 5000 });
      await expect(sidebar.locator("#send-btn")).toBeHidden();
      await expect(sidebar.locator("#stop-btn")).toBeVisible();

      // Request must come to an end with a clear timeout error and unlock Send
      await expect(timedOutAssistant).toContainText("Request timed out: no response from", { timeout: 10000 });
      await expect(sidebar.locator("#send-btn")).toBeVisible();
      await expect(sidebar.locator("#send-btn")).toBeEnabled();
      await expect(sidebar.locator("#stop-btn")).toBeHidden();

      // 4. Verify composer recovers and completes a follow-up request cleanly
      env.setOpenWebUiMode("json");
      env.setOpenWebUiDelay(200);
      await sidebar.fill("#user-input", "Please make it shorter");
      await sidebar.click("#send-btn");

      const recoveredAssistant = sidebar.locator("#chat-messages .message.assistant").last();
      await expect(recoveredAssistant).toContainText("Hi Ivette,", { timeout: 10000 });
      await expect(sidebar.locator("#send-btn")).toBeVisible();
      await expect(sidebar.locator("#stop-btn")).toBeHidden();
    } finally {
      await context.close();
      env.close();
    }
  });

  test("Covers Open WebUI Workspace-only model filtering, no Auto option, blocked send until selected, and explicit selection", async () => {
    test.setTimeout(90000);
    const env = await startMockServers();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ai-owui-workspace-"));

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`
      ]
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
      const extId = sw.url().split("/")[2];

      const sidebar = await context.newPage();
      await sidebar.goto(`chrome-extension://${extId}/sidebar/sidebar.html`);
      await sidebar.evaluate(async (url) => {
        await chrome.storage.local.set({
          provider: "openwebui",
          baseUrl: url,
          model: "",
          defaultModel: "",
          selectedModel: "",
          providers: {
            openwebui: { baseUrl: url, apiKey: "", defaultModel: "" }
          }
        });
      }, env.openWebUiBaseUrl);
      await sidebar.reload();

      await expect(sidebar.locator("#sidebar-provider-select")).toHaveValue("openwebui");
      await expect(sidebar.locator("#model-select")).toContainText("Shadow Villas Front Desk");
      await expect(sidebar.locator("#model-select")).toContainText("Shadow Villas President");

      // Inspect exact options rendered in #model-select
      const optionInfo = await sidebar.locator("#model-select option").evaluateAll((els) =>
        els.map((el) => ({ value: el.value, text: el.textContent, disabled: el.disabled }))
      );

      expect(optionInfo[0]).toEqual({
        value: "",
        text: "Select a WebUI model…",
        disabled: true
      });
      expect(optionInfo.some((o) => /Auto/i.test(o.text))).toBe(false);
      expect(optionInfo.some((o) => o.value === "qwen3-14b" || o.text === "qwen3-14b")).toBe(false);
      expect(optionInfo.some((o) => o.value === "text-embedding-nomic-embed-text-v1.5")).toBe(false);
      expect(optionInfo.some((o) => o.value === "shadow-villas-front-desk")).toBe(true);
      expect(optionInfo.some((o) => o.value === "shadow-villas-president")).toBe(true);
      await expect(sidebar.locator("#model-select")).toHaveValue("");

      // Attempting to send while placeholder is selected must block and prompt the user
      await sidebar.locator("#include-page-toggle").uncheck();
      await sidebar.fill("#user-input", "Hello without selecting model");
      await sidebar.click("#send-btn");

      const promptBubble = sidebar.locator("#chat-messages .message.assistant").last();
      await expect(promptBubble).toContainText("Please select an Open WebUI Workspace model before sending.");
      expect(env.capturedRequests.length).toBe(0);

      // Explicitly select shadow-villas-president and send -> request uses exact Workspace model ID
      env.setOpenWebUiMode("json");
      env.setOpenWebUiDelay(150);
      await sidebar.selectOption("#model-select", "shadow-villas-president");
      await sidebar.click("#send-btn");

      const replyBubble = sidebar.locator("#chat-messages .message.assistant").last();
      await expect(replyBubble).toContainText("Hi Ivette,", { timeout: 10000 });
      expect(env.capturedRequests.length).toBe(1);
      expect(env.capturedRequests[0].model).toBe("shadow-villas-president");

      // Confirm placeholder still does not revert to "Auto (...)" after MODEL event
      const firstOptionText = await sidebar.locator("#model-select option").first().textContent();
      expect(firstOptionText).toBe("Select a WebUI model…");
    } finally {
      await context.close();
      env.close();
    }
  });

  test("Covers Open WebUI web chat history persistence across multi-turn updates and New Chat (+) reset", async () => {
    test.setTimeout(90000);
    const env = await startMockServers();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-ai-owui-history-"));

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`
      ]
    });

    try {
      let [sw] = context.serviceWorkers();
      if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
      const extId = sw.url().split("/")[2];

      const sidebar = await context.newPage();
      await sidebar.goto(`chrome-extension://${extId}/sidebar/sidebar.html`);
      await sidebar.evaluate(async (url) => {
        await chrome.storage.local.set({
          provider: "openwebui",
          baseUrl: url,
          model: "shadow-villas-president",
          defaultModel: "shadow-villas-president",
          selectedModel: "shadow-villas-president",
          providers: {
            openwebui: { baseUrl: url, apiKey: "sk-e2e", defaultModel: "shadow-villas-president" }
          }
        });
      }, env.openWebUiBaseUrl);
      await sidebar.reload();

      await expect(sidebar.locator("#sidebar-provider-select")).toHaveValue("openwebui");
      await expect(sidebar.locator("#model-select")).toHaveValue("shadow-villas-president");
      await sidebar.locator("#include-page-toggle").uncheck();

      env.setOpenWebUiMode("json");
      env.setOpenWebUiDelay(100);

      // Turn 1 -> creates new Open WebUI chat via /api/v1/chats/new
      await sidebar.fill("#user-input", "First HOA board question");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#chat-messages .message.assistant").last()).toContainText("Hi Ivette,", { timeout: 10000 });
      await expect(sidebar.locator("#send-btn")).toBeVisible();

      expect(env.capturedChatSyncs.length).toBe(1);
      expect(env.capturedChatSyncs[0].url).toBe("/api/v1/chats/new");
      expect(env.capturedChatSyncs[0].chatId).toBe("owui-chat-1");
      const firstChat = env.capturedChatSyncs[0].body.chat;
      expect(firstChat.title).toBe("First HOA board question");
      expect(firstChat.models).toEqual(["shadow-villas-president"]);
      expect(firstChat.messages.length).toBe(2);
      expect(firstChat.history.currentId).toBe(firstChat.messages[1].id);
      expect(firstChat.messages[1].parentId).toBe(firstChat.messages[0].id);

      // Turn 2 -> updates existing chat via /api/v1/chats/owui-chat-1
      await sidebar.fill("#user-input", "Second follow-up question");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#chat-messages .message.assistant")).toHaveCount(2, { timeout: 10000 });
      await expect(sidebar.locator("#chat-messages .message.assistant").last()).toContainText("Hi Ivette,", { timeout: 10000 });
      await expect(sidebar.locator("#send-btn")).toBeVisible();

      expect(env.capturedChatSyncs.length).toBe(2);
      expect(env.capturedChatSyncs[1].url).toBe("/api/v1/chats/owui-chat-1");
      const secondChat = env.capturedChatSyncs[1].body.chat;
      expect(secondChat.messages.length).toBe(4);
      expect(secondChat.messages[2].content).toBe("Second follow-up question");
      expect(secondChat.messages[3].parentId).toBe(secondChat.messages[2].id);
      expect(secondChat.history.currentId).toBe(secondChat.messages[3].id);

      // Click New Chat (+) -> resets currentOpenWebUiChatId so next turn calls /api/v1/chats/new again
      await sidebar.click("#new-chat-btn");
      await expect(sidebar.locator("#chat-messages .message")).toHaveCount(0);

      await sidebar.fill("#user-input", "Brand new conversation");
      await sidebar.click("#send-btn");
      await expect(sidebar.locator("#chat-messages .message.assistant").last()).toContainText("Hi Ivette,", { timeout: 10000 });
      await expect(sidebar.locator("#send-btn")).toBeVisible();

      expect(env.capturedChatSyncs.length).toBe(3);
      expect(env.capturedChatSyncs[2].url).toBe("/api/v1/chats/new");
      expect(env.capturedChatSyncs[2].chatId).toBe("owui-chat-2");
      expect(env.capturedChatSyncs[2].body.chat.messages.length).toBe(2);
      expect(env.capturedChatSyncs[2].body.chat.title).toBe("Brand new conversation");
    } finally {
      await context.close();
      env.close();
    }
  });
});
