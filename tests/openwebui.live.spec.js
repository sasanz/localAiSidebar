const { test, expect, chromium } = require("@playwright/test");
const fs = require("fs");
const os = require("os");
const path = require("path");

const EXTENSION_PATH = path.resolve(__dirname, "..");

test("Open WebUI live E2E round-trip", async () => {
  test.setTimeout(300000);

  test.skip(
    !process.env.OPENWEBUI_API_KEY,
    "Set OPENWEBUI_API_KEY to run live Open WebUI E2E test"
  );

  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "local-ai-openwebui-")
  );

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`
    ]
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
    }
    const extId = sw.url().split("/")[2];

    // --- Options page: configure the Open WebUI provider ---
    const optionsPage = await context.newPage();
    await optionsPage.goto(
      `chrome-extension://${extId}/options/options.html`
    );

    const serverStatus = optionsPage.locator("#server-status");

    async function readServerStatus() {
      try {
        return (await serverStatus.textContent() || "").trim();
      } catch {
        return "(unavailable)";
      }
    }

    async function failOptions(label, cause) {
      const statusText = await readServerStatus();
      let statusClass = "";
      try {
        statusClass = (await serverStatus.getAttribute("class")) || "";
      } catch {
        /* ignore */
      }
      throw new Error(
        `Open WebUI options setup failed at: ${label} (${cause.message}). ` +
        `#server-status text: ${JSON.stringify(statusText)} (class: ${statusClass})`
      );
    }

    try {
      await optionsPage.click('[data-provider="openwebui"]', {
        timeout: 10000
      });
      await optionsPage.selectOption("#provider", "openwebui", {
        timeout: 10000
      });
      await optionsPage.fill(
        "#baseUrl",
        process.env.OPENWEBUI_URL || "http://localhost:3000/api",
        { timeout: 10000 }
      );
      await optionsPage.fill("#api-key", process.env.OPENWEBUI_API_KEY, {
        timeout: 10000
      });

      await optionsPage.click("#refresh-models-btn", { timeout: 10000 });
      await serverStatus.waitFor({ state: "visible", timeout: 10000 });
      await expect(serverStatus).not.toHaveText("Checking server...", {
        timeout: 10000
      });
      const statusText = (await serverStatus.textContent() || "").trim();
      const statusClass = await serverStatus.getAttribute("class") || "";
      if (/\bis-error\b/.test(statusClass) || statusText === "Server not reachable") {
        const detail = (await serverStatus.getAttribute("title")) || "";
        throw new Error(
          `Open WebUI is not reachable: ${statusText}${
            detail ? ` — ${detail}` : ""
          }`
        );
      }

      await optionsPage.click('button[type="submit"]', { timeout: 10000 });
      await expect(
        optionsPage.locator("#status-msg")
      ).toHaveText("Settings saved.", { timeout: 10000 });
    } catch (err) {
      await failOptions("options setup", err);
    }

    // --- Sidebar page: send a message and assert an assistant reply ---
    const sidebarPage = await context.newPage();
    await sidebarPage.goto(
      `chrome-extension://${extId}/sidebar/sidebar.html`
    );

    async function readModelOptions() {
      try {
        return await sidebarPage.locator("#model-select option").evaluateAll(
          (els) => els.map((el) => el.value),
          { timeout: 10000 }
        );
      } catch {
        return ["<unavailable>"];
      }
    }

    await expect(
      sidebarPage.locator("#sidebar-provider-select")
    ).toHaveValue("openwebui", { timeout: 10000 });

    const modelSelect = sidebarPage.locator("#model-select");
    let modelValue = process.env.OPENWEBUI_MODEL;
    if (!modelValue) {
      try {
        const nonEmptyOptions = modelSelect.locator(
          "option:not([value=''])"
        );
        if ((await nonEmptyOptions.count()) > 0) {
          modelValue = await nonEmptyOptions.first().evaluate(
            (el) => el.value,
            { timeout: 10000 }
          );
        }
      } catch (err) {
        const options = await readModelOptions();
        throw new Error(
          `Model selection failed: could not read #model-select options (${err.message}). ` +
          `#model-select options: ${JSON.stringify(options)}`
        );
      }
    }
    if (modelValue) {
      try {
        await modelSelect.selectOption(modelValue, { timeout: 10000 });
      } catch (err) {
        const options = await readModelOptions();
        throw new Error(
          `Model selection failed: could not select model ${JSON.stringify(
            modelValue
          )} in #model-select (${err.message}). ` +
          `#model-select options: ${JSON.stringify(options)}`
        );
      }
    }

    const includePageToggle = sidebarPage.locator("#include-page-toggle");
    if (
      (await includePageToggle.count()) > 0 &&
      (await includePageToggle.isChecked())
    ) {
      await includePageToggle.uncheck();
    }

    await sidebarPage.fill("#user-input", "Reply with the single word: OK", {
      timeout: 10000
    });
    await sidebarPage.click("#send-btn", { timeout: 10000 });

    const assistantBubble = sidebarPage.locator(
      "#chat-messages .message.assistant"
    ).last();
    await assistantBubble.waitFor({ state: "visible", timeout: 10000 });

    let capturedText = "";
    try {
      // Wait until the assistant bubble stops showing a transient placeholder
      // ("Thinking..." / "Connecting to..." / "Waiting for..." / "HTTP ..." /
      // "Receiving stream...") so a stall surfaces as a 240s timeout with the
      // live bubble text attached.
      await sidebarPage.waitForFunction(() => {
        const bubbles = document.querySelectorAll(
          "#chat-messages .message.assistant"
        );
        const last = bubbles[bubbles.length - 1];
        if (!last) return false;
        const text = (last.textContent || "").trim();
        return (
          text.length > 0 &&
          !/^(Thinking\.\.\.|Working\.\.\.|Connecting to\b|Waiting for\b|HTTP \d+\b|Receiving stream\b)/i.test(
            text
          )
        );
      }, { timeout: 240000 });

      capturedText = (await assistantBubble.textContent()) || "";

      if (/error/i.test(capturedText)) {
        throw new Error(
          `Assistant bubble reported an error: ${capturedText.trim()}`
        );
      }
      expect(capturedText.trim()).not.toBe("");
      await expect(assistantBubble.locator(".typing-dots")).toHaveCount(0, { timeout: 10000 });
      await expect(sidebarPage.locator("#send-btn")).toBeVisible({ timeout: 10000 });
      await expect(sidebarPage.locator("#stop-btn")).toBeHidden({ timeout: 10000 });
    } catch (err) {
      const liveText = (await assistantBubble.textContent() || "").trim();
      throw new Error(
        `Assistant message did not render non-empty text within 240s. ` +
        `Live #chat-messages .message.assistant bubble text: ${JSON.stringify(
          liveText
        )} (e.g. "Connecting to...", "Waiting for...", "Receiving stream...", "Thinking..."). ` +
        `Underlying error: ${err.message}`
      );
    }
  } finally {
    await context.close();
  }
});
