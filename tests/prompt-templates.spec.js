const { test, expect, chromium } = require("@playwright/test");
const path = require("path");

const EXTENSION_PATH = path.resolve(__dirname, "..");

async function launchExtension() {
  const context = await chromium.launchPersistentContext("", {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`
    ]
  });

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker");
  const extensionId = sw.url().split("/")[2];

  return { context, extensionId };
}

async function openSidebar(context, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/sidebar/sidebar.html`);
  await expect(
    page.locator('#template-select option[value="builtin-hoa-reply"]')
  ).toHaveCount(1);
  return page;
}

test("built-in HOA template renders guidance in the sidebar", async () => {
  const { context, extensionId } = await launchExtension();

  try {
    const page = await openSidebar(context, extensionId);

    await page.fill("#user-input", "Focus on roof repairs");
    await page.selectOption("#template-select", "builtin-hoa-reply");

    const userInput = page.locator("#user-input");
    await expect(userInput).toHaveValue(/Davis-Stirling/);
    await expect(userInput).toHaveValue(/Focus on roof repairs/);
    await expect(page.locator("#delete-template-btn")).toBeHidden();
  } finally {
    await context.close();
  }
});

test("quick-save creates a custom template and delete removes it", async () => {
  const { context, extensionId } = await launchExtension();

  try {
    const page = await openSidebar(context, extensionId);

    await page.fill("#user-input", "Check the roof warranty terms and vendor COI.");
    await page.evaluate(() => {
      window.prompt = () => "Quick Roof Check";
    });

    await page.click("#save-template-btn");

    const selectedOption = page.locator("#template-select option:checked");
    await expect(selectedOption).toHaveText("Quick Roof Check");
    await expect(page.locator("#delete-template-btn")).toBeVisible();

    await page.click("#delete-template-btn");

    await expect(
      page.locator("#template-select option", { hasText: "Quick Roof Check" })
    ).toHaveCount(0);
    await expect(page.locator("#delete-template-btn")).toBeHidden();
  } finally {
    await context.close();
  }
});

test("options page creates, edits, and persists a custom template", async () => {
  const { context, extensionId } = await launchExtension();

  try {
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);

    await optionsPage.fill("#tpl-name", "Vendor Insurance Check");
    await optionsPage.fill("#tpl-category", "HOA");
    await optionsPage.fill(
      "#tpl-prompt",
      "Verify CSLB and COI for {{guidance}}"
    );
    await optionsPage.click("#tpl-save-btn");

    const createdItem = optionsPage.locator(
      "#custom-templates-list .template-item",
      { hasText: "Vendor Insurance Check" }
    );
    await expect(createdItem).toHaveCount(1);

    await createdItem.locator('button[data-action="edit"]').click();
    await expect(optionsPage.locator("#tpl-name")).toHaveValue(
      "Vendor Insurance Check"
    );
    await optionsPage.fill("#tpl-name", "Vendor Insurance Check v2");
    await optionsPage.click("#tpl-save-btn");

    await expect(
      optionsPage.locator("#custom-templates-list .template-item", {
        hasText: "Vendor Insurance Check v2"
      })
    ).toHaveCount(1);

    const sidebarPage = await context.newPage();
    await sidebarPage.goto(
      `chrome-extension://${extensionId}/sidebar/sidebar.html`
    );
    await expect(
      sidebarPage.locator("#template-select option", {
        hasText: "Vendor Insurance Check v2"
      })
    ).toHaveCount(1);
  } finally {
    await context.close();
  }
});
