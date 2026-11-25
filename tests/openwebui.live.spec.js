const { test, expect, chromium } = require("@playwright/test");
const fs = require("fs");
const os = require("os");
const path = require("path");

const EXTENSION_PATH = path.resolve(__dirname, "..");

test("Open WebUI live E2E round-trip", async () => {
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

    await optionsPage.click('[data-provider="openwebui"]');
    await optionsPage.selectOption("#provider", "openwebui");
    await optionsPage.fill(
      "#baseUrl",
      process.env.OPENWEBUI_URL || "http://localhost:3000/api"
    );
    await optionsPage.fill("#api-key", process.env.OPENWEBUI_API_KEY);

    // Re-check the connection with the values just entered, then fail fast
    // if Open WebUI is not reachable, surfacing the live #server-status text.
    await optionsPage.click("#refresh-models-btn");
    const serverStatus = optionsPage.locator("#server-status");
    await serverStatus.waitFor({ state: "visible", timeout: 15000 });
    await expect(serverStatus).not.toHaveText("Checking server...", {
      timeout: 30000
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

    await optionsPage.click('button[type="submit"]');
    await expect(
      optionsPage.locator("#status-msg")
    ).toHaveText("Settings saved.", { timeout: 10000 });

    // --- Sidebar page: send a message and assert an assistant reply ---
    const sidebarPage = await context.newPage();
    await sidebarPage.goto(
      `chrome-extension://${extId}/sidebar/sidebar.html`
    );

    await expect(
      sidebarPage.locator("#sidebar-provider-select")
    ).toHaveValue("openwebui");

    const modelSelect = sidebarPage.locator("#model-select");
    let modelValue = process.env.OPENWEBUI_MODEL;
    if (!modelValue) {
      const nonEmptyOptions = modelSelect.locator(
        "option:not([value=''])"
      );
      if ((await nonEmptyOptions.count()) > 0) {
        modelValue = await nonEmptyOptions.first().evaluate((el) => el.value);
      }
    }
    if (modelValue) {
      await modelSelect.selectOption(modelValue);
    }

    const includePageToggle = sidebarPage.locator("#include-page-toggle");
    if (
      (await includePageToggle.count()) > 0 &&
      (await includePageToggle.isChecked())
    ) {
      await includePageToggle.uncheck();
    }

    await sidebarPage.fill("#user-input", "Reply with the single word: OK");
    await sidebarPage.click("#send-btn");

    const assistantBubble = sidebarPage.locator(
      "#chat-messages .message.assistant"
    ).last();
    await assistantBubble.waitFor({ state: "visible", timeout: 10000 });

    let capturedText = "";
    try {
      // Wait until the assistant bubble stops showing a transient placeholder
      // ("Thinking..." / connection status) so a stall surfaces as a timeout.
      await sidebarPage.waitForFunction(() => {
        const bubbles = document.querySelectorAll(
          "#chat-messages .message.assistant"
        );
        const last = bubbles[bubbles.length - 1];
        if (!last) return false;
        const text = (last.textContent || "").trim();
        return (
          text.length > 0 &&
          !/^(Thinking\.\.\.|Working\.\.\.|Connecting to\b)/i.test(text)
        );
      }, { timeout: 45000 });

      capturedText = (await assistantBubble.textContent()) || "";

      if (/error/i.test(capturedText)) {
        throw new Error(
          `Assistant bubble reported an error: ${capturedText.trim()}`
        );
      }
      expect(capturedText.trim()).not.toBe("");
    } catch (err) {
      throw new Error(
        `Assistant message did not render non-empty text within 45s. ` +
        `Captured assistant bubble/status text: ${JSON.stringify(
          capturedText.trim()
        )}. ` +
        `Underlying error: ${err.message}`
      );
    }
  } finally {
    await context.close();
  }
});
