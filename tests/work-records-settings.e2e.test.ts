import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

test("work records keep the first tab choice, exact space reminders and results of the last selected filter", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  const held = Promise.withResolvers<string>();
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session === page.sessionId) held.resolve(String(event.requestId));
  });
  await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/assets/molis-work-work-records.js*" }] });
  try {
    await page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
    await page.wait("document.querySelector('script[data-work-records-client]')");
    await page.click('[data-wr-tab="clean"]');
    await page.click('[data-wr-tab="space"]');
    await page.command("Fetch.continueRequest", { requestId: await held.promise });
  } finally {
    off();
    await page.command("Fetch.disable");
  }
  const input = "[data-wr-rem-input]";
  await page.wait("document.querySelector('[data-wr-tab=space]')?.ariaSelected === 'true'");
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
    if (gb === 0) {
      const space = await home.web.post<{ total_bytes: number }>("/api/observation/space", {});
      assert.ok(space.total_bytes > 0);
      const usage = await page.evaluate<string>("document.querySelector('.mw-stat strong').innerText.replace(/\\s/g, '')");
      const warning = await page.evaluate<string>("document.querySelector('.mw-alert--warning strong').innerText.replace(/\\s/g, '')");
      assert.ok(warning.includes(usage), `${warning} should show ${usage}`);
    }
  }

  await page.click('[data-wr-tab="gaps"]');
  await page.evaluate(`
    const request = globalThis.molisWorkRequest;
    globalThis.molisWorkRequest = Object.assign(async (url, options) => {
      if (url !== "/api/observation/coverage") return request(url, options);
      const result = await request(url, options);
      const scope = options.body.scope_filter;
      if (scope === "entry") await new Promise(resolve => { globalThis.release = resolve; });
      return {...result, entries:[{owner:"source-" + scope, kind:"user", state:"complete"}]};
    }, request);
  `);
  await page.click('[data-wr-filter="entry"]');
  await page.wait("globalThis.release");
  await page.click('[data-wr-filter="plugin"]');
  await page.wait("document.querySelector('[data-wr-panel]').textContent.includes('source-plugin')");
  await page.evaluate("release()");
  assert.equal(await page.evaluate("document.querySelector('[data-wr-panel]').textContent.includes('source-entry')"), false);
  assert.equal(await page.evaluate("document.querySelector('[data-wr-filter][aria-pressed=true]').dataset.wrFilter"), "plugin");
});

test("cleanup waits for a preview matching the current selection and retries a failed preview in the dialog", async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
  await page.wait("document.querySelector('[data-wr-use]')");
  await page.click('[data-wr-tab="clean"]');
  await page.evaluate(`
    const request = globalThis.molisWorkRequest;
    globalThis.attempts = 0;
    globalThis.applied = [];
    globalThis.molisWorkRequest = Object.assign(async (url, options) => {
      if (url.endsWith("/cleanup/apply")) { applied.push(options.body); return request(url, options); }
      if (!url.endsWith("/cleanup/preview")) return request(url, options);
      const n = ++attempts;
      if (n === 2) await new Promise(resolve => { globalThis.release = resolve; });
      if (n === 3) throw Object.assign(new Error("Preview unavailable"), { callId: "cleanup-preview" });
      globalThis.lastScope = options.body;
      return request(url, options);
    }, request);
  `);
  await page.click('[data-wr-act="openDlg"]');
  const ready = "document.querySelector('[data-wr-act=applyDlg]:enabled')";
  await page.wait(ready);
  await page.click("[data-wr-dk=user]");
  await page.wait("globalThis.release");
  assert.equal(await page.evaluate("!!" + ready), false);
  await page.click("[data-wr-dk=user]");
  await page.wait("document.querySelector('[data-wr-act=retryPreview]')");
  assert.equal(await page.evaluate("document.querySelector('[data-wr-dialog] [data-molis-call-id]')?.dataset.molisCallId"), "cleanup-preview");
  await page.evaluate("release()");
  await page.wait("globalThis.lastScope.kinds.length === 4");
  assert.equal(await page.evaluate("!!" + ready), false);
  await page.click("[data-wr-act=retryPreview]");
  await page.wait(ready);
  await page.click("[data-wr-act=applyDlg]");
  await page.wait("!document.querySelector('[data-wr-dialog]').open");
  assert.equal(await page.evaluate("applied.length === 1 && JSON.stringify(applied[0]) === JSON.stringify(lastScope)"), true);
});

test("shortening retention below the required history waits for an explicit choice", async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  const saved = async () => (await home.web.post<{ retention: { mode: string } }>("/api/observation/settings", {})).retention.mode;
  const select = (days: string) => page.evaluate(`{
    const period = document.querySelector("[data-wr-period]");
    period.value = ${JSON.stringify(days)};
    period.dispatchEvent(new Event("change", { bubbles: true }));
  }`);
  await page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
  await page.wait("document.querySelector('[data-wr-use]')");
  await page.click('[data-wr-tab="clean"]');
  const ready = "document.querySelector('[data-wr-period]:enabled')";
  const apply = "[data-wr-act=applyPeriod]";
  const initial = await saved();
  await select("30");
  await page.wait(ready);
  assert.equal(await saved(), initial);
  assert.equal(await page.evaluate("document.querySelectorAll('.mw-items .mw-status--attention').length"), 2);
  await page.click("[data-wr-act=cancelPeriod]");
  assert.equal(await page.evaluate(ready + ".value"), initial);
  await select("30");
  await page.click('[data-wr-tab="space"]');
  await page.click('[data-wr-tab="clean"]');
  assert.equal(await page.evaluate(ready + ".value"), initial);
  await select("30");
  await page.click(apply);
  await page.wait(ready);
  assert.equal(await saved(), "30");
  await select("keep");
  await page.wait(ready);
  assert.equal(await saved(), "keep");
  await select("90");
  assert.equal(await page.evaluate("document.querySelectorAll('.mw-items .mw-status--attention').length"), 1);
  await page.click("[data-wr-act=cancelPeriod]");
  assert.equal(await saved(), "keep");
});
