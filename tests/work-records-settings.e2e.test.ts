import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObservationCleanupPreview, ObservationSettingsView } from "@molis-ai/molis-work-contracts/services/observation";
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

test("changing to automatic cleanup waits for one explicit choice, even when the new period covers all reports", async t => {
  const home = await serveHomeRuntime(t);
  const observation = home.host.observation;
  assert.ok(observation);
  const sink = observation.sink("agent").bind({ kind: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, entry: "agent" });
  sink.record({ fact: "agent.usage", outcome: "succeeded", occurred_at: new Date(Date.now() - 45 * 86_400_000).toISOString() });
  observation.layer.flush();
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1200, 900);
  await page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
  await page.wait("document.querySelector('[data-wr-use]')");
  await page.click('[data-wr-tab="clean"]');
  const apply = "[data-wr-act=applyPeriod]";
  const select = async (days: string) => {
    await page.click("[data-wr-panel] [data-mw-select-trigger]");
    await page.click(`[data-wr-panel] [data-mw-select-option][data-value="${days}"]`);
  };
  const stored = async (mode: string, remaining: number) => {
    const { retention } = await home.web.post<ObservationSettingsView>("/api/observation/settings", {});
    const { matching_records } = await home.web.post<ObservationCleanupPreview>("/api/observation/cleanup/preview", { time_range: "before_30d" });
    assert.deepEqual([retention.mode, matching_records], [mode, remaining]);
  };
  const expectSaved = async (mode: string, remaining: number) => {
    await page.wait(`!document.querySelector('${apply}') && document.querySelector('[data-wr-period]:enabled')?.value === '${mode}'`);
    await stored(mode, remaining);
  };
  const warnings = () => page.evaluate("document.querySelectorAll('.mw-items .mw-status--attention').length");
  await expectSaved("90", 1);
  await select("30");
  await stored("90", 1);
  assert.equal(await warnings(), 2);
  await page.click("[data-wr-act=cancelPeriod]");
  await expectSaved("90", 1);
  await select("30");
  await page.click('[data-wr-tab="space"]');
  await page.click('[data-wr-tab="clean"]');
  await expectSaved("90", 1);
  await select("30");
  await page.click(apply);
  await expectSaved("30", 0);
  await select("manual");
  await expectSaved("manual", 0);
  await select("365");
  assert.equal(await warnings(), 0);
  assert.equal(await page.evaluate("document.activeElement.dataset.wrAct"), "cancelPeriod");
  for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await expectSaved("manual", 0);
  assert.equal(await page.evaluate("document.activeElement.matches('[data-wr-panel] [data-mw-select-trigger]')"), true);
  await select("keep");
  await expectSaved("keep", 0);
  await select("90");
  assert.equal(await warnings(), 1);
  await page.click("[data-wr-act=cancelPeriod]");
  await expectSaved("keep", 0);
});
