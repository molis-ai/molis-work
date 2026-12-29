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

test("cleanup loses the reply after deletion and the dialog offers only a fresh preview", async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
  await page.wait("document.querySelector('[data-wr-use]')");
  await page.click('[data-wr-tab="clean"]');
  await page.evaluate(`
    const request = globalThis.molisWorkRequest;
    globalThis.cleanupCalls = [];
    globalThis.molisWorkRequest = Object.assign(async (url, options) => {
      if (!url.startsWith("/api/observation/cleanup/")) return request(url, options);
      const op = url.split("/").at(-1);
      cleanupCalls.push({ op, scope: options.body });
      const result = await request(url, options);
      if (op === "apply" && cleanupCalls.filter(item => item.op === "apply").length === 1) {
        throw Object.assign(new Error("Lost reply"), { callId: "cleanup-lost", recovery: "check_result" });
      }
      return result;
    }, request);
  `);
  const ready = "document.querySelector('[data-wr-act=applyDlg]:enabled')";
  await page.click("[data-wr-act=openDlg]");
  await page.wait(ready);
  await page.click("[data-wr-act=applyDlg]");
  await page.wait("document.querySelector('[data-molis-call-id=cleanup-lost]')");
  assert.equal(await page.evaluate("!!document.querySelector('[data-wr-dialog][open] [data-molis-call-id=cleanup-lost]')"), true);
  assert.equal(await page.evaluate("!!" + ready), false);
  await page.click("[data-wr-act=retryPreview]");
  await page.wait(ready);
  assert.deepEqual(await page.evaluate("cleanupCalls.map(item => item.op)"), ["preview", "apply", "preview"]);
  assert.equal(await page.evaluate("JSON.stringify(cleanupCalls[1].scope) === JSON.stringify(cleanupCalls[2].scope)"), true);
  await page.click("[data-wr-act=applyDlg]");
  await page.wait("!document.querySelector('[data-wr-dialog]').open");
  assert.deepEqual(await page.evaluate("cleanupCalls.map(item => item.op)"), ["preview", "apply", "preview", "apply"]);
});
