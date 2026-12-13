import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("work records keep exact space reminders and the results of the last selected filter", async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
  await page.wait("document.querySelector('[data-wr-use]')");
  await page.click('[data-wr-tab="space"]');
  const input = "[data-wr-rem-input]";
  await page.wait("document.querySelector('[data-wr-act=remToggle]')");
  await page.click('[data-wr-act="remToggle"]');
  for (const gb of [0.125, 0]) {
    await page.fill(input, String(gb));
    await page.evaluate("document.querySelector('[data-wr-rem-input]').blur()");
    await page.click('[data-wr-act="remSave"]');
    await page.wait(`!document.querySelector('[data-wr-act="remSave"]')`);
    assert.equal(await page.evaluate("document.querySelector('[data-wr-rem-input]').valueAsNumber"), gb);
    const stored = await home.web.post<{ space_reminder_bytes: number }>("/api/observation/settings", {});
    assert.equal(stored.space_reminder_bytes, gb * 1e9);
  }

  await page.click('[data-wr-tab="gaps"]');
  await page.evaluate(`
    const request = globalThis.molisWorkRequest;
    globalThis.molisWorkRequest = async (url, options) => {
      if (url !== "/api/observation/coverage") return request(url, options);
      const result = await request(url, options);
      const scope = options.body.scope_filter;
      if (scope === "entry") await new Promise(resolve => { globalThis.release = resolve; });
      return {...result, entries:[{owner:"source-" + scope, kind:"user", state:"complete"}]};
    };
  `);
  await page.click('[data-wr-filter="entry"]');
  await page.wait("globalThis.release");
  await page.click('[data-wr-filter="plugin"]');
  await page.wait("document.querySelector('[data-wr-panel]').textContent.includes('source-plugin')");
  await page.evaluate("release()");
  assert.equal(await page.evaluate("document.querySelector('[data-wr-panel]').textContent.includes('source-entry')"), false);
  assert.equal(await page.evaluate("document.querySelector('[data-wr-filter][aria-pressed=true]').dataset.wrFilter"), "plugin");
});
