import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTestHome } from "./fixtures/test-home.js";

test("Roles retry the client script and the catalog in the same settings page", async (t) => {
  if (!process.env.MOLIS_WORK_TEST_CHROME) return t.skip("A dedicated test browser is required");
  const home = await openTestHome(t);
  const project = await home.createProject("Settings modules");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.command("Emulation.setDeviceMetricsOverride", { width: 600, height: 840, deviceScaleFactor: 1, mobile: false });
    await page.command("Network.enable");
    await page.command("Network.setBlockedURLs", { urls: ["*/assets/platform/characters.js*"] });
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/settings/characters" });
    const retry = "[data-character-body]:not([aria-busy]) [role=alert] + button:enabled";
    await page.wait(`document.querySelector('${retry}')`);
    await page.command("Network.setBlockedURLs", { urls: ["*/api/platform/characters/roles"] });
    await page.click(retry);
    await page.wait(`document.querySelector('[data-characters-mounted] ${retry}')`);
    await page.command("Network.setBlockedURLs", { urls: [] });
    await page.click(retry);
    await page.wait("document.querySelector('[data-character-body] [data-roles-act=add]')");
    assert.equal(await page.evaluate("document.querySelector('[data-character-body]').ariaBusy"), null);
    await page.click("[data-character-body] [data-roles-act=add]");
    await page.wait("document.querySelector('#roles-add-title') && document.activeElement.matches('[data-roles-act=add]')");
    assert.equal(await page.evaluate("['.roles-page', '[data-character-body]', '[aria-labelledby=roles-add-title]'].every(selector => { const el = document.querySelector(selector); return el.clientWidth > 0 && el.scrollWidth <= el.clientWidth; })"), true);
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.wait("!document.querySelector('#roles-add-title') && document.activeElement.matches('[data-roles-act=add]')");
  } finally {
    await browser.close();
  }
});
