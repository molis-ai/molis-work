import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { enforceDiskCap } from "../horizontal/observation/dist/cleanup.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ObservationCleanupPreview, ObservationCoverageGetOutput, ObservationSettingsView } from "@molis-ai/molis-work-contracts/services/observation";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

type Home = Awaited<ReturnType<typeof serveHomeRuntime>>;

function recordUsage(home: Home, project_id: string | null, dates = [new Date().toISOString()]) {
  const observation = home.host.observation;
  assert.ok(observation);
  const sink = observation.sink("agent").bind({ kind: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id, entry: "agent" });
  for (const occurred_at of dates) sink.record({ fact: "agent.usage", outcome: "succeeded", occurred_at });
  observation.layer.flush();
}

async function recordsPage(t: TestContext, home: Home, start: "beforeScript" | "wide" | "normal" = "normal") {
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  const navigate = () => page.command("Page.navigate", { url: home.origin + "/settings/work-records" });
  if (start === "wide") await page.viewport(1200, 900);
  if (start !== "beforeScript") {
    await navigate();
    await page.wait("document.querySelector('[data-wr-use]')");
  }
  return { page, browser, navigate };
}

test("work records keep the first tab choice, exact space reminders and results of the last selected filter", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const { browser, page, navigate } = await recordsPage(t, home, "beforeScript");
  const held = Promise.withResolvers<string>();
  const off = browser.on("Fetch.requestPaused", (event, session) => {
    if (session === page.sessionId) held.resolve(String(event.requestId));
  });
  await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/assets/molis-work-work-records.js*" }] });
  try {
    await navigate();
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

test("the work record gap gives the reason when the storage limit cleared a record", async t => {
  const home = await serveHomeRuntime(t);
  recordUsage(home, null);
  // Exercise the same sweep with a tiny budget instead of filling the test Home.
  const db = new DatabaseSync(homeSqlitePath(home.home, "observation"));
  try { assert.ok(enforceDiskCap(db, 1, new Date()).result?.gap_recorded); }
  finally { db.close(); }
  const { gaps } = await home.web.post<ObservationCoverageGetOutput>("/api/observation/coverage", { use: "lookback", all_projects: true });
  const gap = gaps.find(g => g.state === "expired" && g.reason === "disk_cap");
  assert.ok(gap);

  const { page } = await recordsPage(t, home);
  await page.click('[data-wr-tab="gaps"]');
  const target = `document.querySelector('[data-wr-open="gap-${gap.gap_id}"]')`;
  await page.wait(target);
  const visibleReason = await page.evaluate(`${target}.closest("li").querySelector("small").textContent`);
  assert.ok(!String(visibleReason).includes(await page.evaluate<string>('t.text("workbench.settings-work-records.cause-generic")')));
  const expected = await page.evaluate<string>('t.text("workbench.settings-work-records.cause-disk-cap")');
  assert.ok(String(visibleReason).includes(expected));
});

test("work records require confirmation before applying an automatic cleanup period", async t => {
  const home = await serveHomeRuntime(t);
  recordUsage(home, null, [new Date(Date.now() - 45 * 86_400_000).toISOString()]);
  const stored = async () => {
    const { retention } = await home.web.post<ObservationSettingsView>("/api/observation/settings", {});
    const { matching_records } = await home.web.post<ObservationCleanupPreview>("/api/observation/cleanup/preview", { time_range: "before_30d" });
    return [retention.mode, matching_records];
  };

  const { page } = await recordsPage(t, home, "wide");
  await page.click('[data-wr-tab="clean"]');
  const apply = '[data-wr-act="applyPeriod"]';
  const visible = `document.querySelector('${apply}')`;
  const noDialog = () => page.evaluate("!document.querySelector('[data-page-dialog=confirm][open]')");
  const selected = "document.querySelector('[data-wr-period]:enabled')";
  const choose = async (period: string) => {
    await page.click("[data-wr-panel] [data-mw-select-trigger]");
    await page.click(`[data-wr-panel] [data-mw-select-option][data-value="${period}"]`);
    if (period !== "keep" && period !== "manual") await page.wait(`${visible}?.matches(':enabled') && ${selected}?.value === '${period}'`);
  };
  const warnings = () => page.evaluate("document.querySelectorAll('.mw-items .mw-status--attention').length");
  const saved = async (period: string, remaining: number) => {
    await page.wait(`!${visible} && ${selected}?.value === '${period}'`);
    assert.deepEqual(await stored(), [period, remaining]);
  };
  await saved("90", 1);
  await choose("30");
  assert.deepEqual(await stored(), ["90", 1], "the initial selection cannot change the policy or remove records");
  assert.equal(await page.evaluate(`(() => {
    const text = [...document.querySelectorAll("[data-wr-panel] li:has(.mw-status--attention)")].map(row => row.textContent).join(" ");
    return text.includes(t.text("workbench.settings-work-records.need-compare")) && text.includes(t.text("workbench.settings-work-records.need-eval"))
      && !text.includes(t.text("workbench.settings-work-records.need-weekly"));
  })()`), true);
  assert.equal(await warnings(), 2);
  assert.equal(await noDialog(), true);
  assert.equal(await page.evaluate(`(() => {
    const button = ${visible}, warning = button.closest('[role=status]');
    return warning.querySelector('strong').textContent === t.text('workbench.settings-work-records.period-warning', { days: { kind: "number", number: 30, style: "decimal" } })
      && warning.querySelector('p').textContent === t.text('workbench.settings-work-records.period-scope')
      && button.textContent.trim() === t.text('workbench.settings-work-records.period-apply');
  })()`), true);
  await page.click('[data-wr-act="cancelPeriod"]');
  await saved("90", 1);
  await choose("30");
  await page.click('[data-wr-tab="space"]');
  await page.click('[data-wr-tab="clean"]');
  await saved("90", 1);
  await choose("30");
  await page.click(apply);
  assert.equal(await noDialog(), true);
  await saved("30", 0);
  await choose("manual");
  await saved("manual", 0);
  await choose("365");
  assert.equal(await warnings(), 0);
  assert.equal(await page.evaluate("document.activeElement.dataset.wrAct"), "cancelPeriod");
  for (const type of ["rawKeyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await saved("manual", 0);
  assert.equal(await page.evaluate("document.activeElement.matches('[data-wr-panel] [data-mw-select-trigger]')"), true);
  await choose("keep");
  await saved("keep", 0);
  await choose("90");
  assert.equal(await warnings(), 1);
  await page.click('[data-wr-act="cancelPeriod"]');
  await saved("keep", 0);
});

test("work record storage counts only projects with stored records", async t => {
  const home = await serveHomeRuntime(t);
  const active = await home.project("Tracked");
  recordUsage(home, active.project_id);
  await home.web.post("/api/observation/settings/set", { paused: true });
  await home.project("Created while paused");
  await home.project("Also empty");
  const { by_project } = await home.web.post<{ by_project: { project_id: string }[] }>("/api/observation/space", {});
  assert.ok(by_project.some(item => item.project_id === active.project_id));
  const { recording } = await home.web.post<ObservationSettingsView>("/api/observation/settings", {});
  assert.ok(recording.earliest_record_at);

  const { page } = await recordsPage(t, home);
  assert.ok(await page.evaluate<number>("JSON.parse(document.querySelector('[data-wr-projects]').dataset.wrProjects).length") > by_project.length);
  await page.click('[data-wr-tab="space"]');
  const expected = await page.evaluate(`(() => {
    const at = ${JSON.stringify(recording.earliest_record_at)};
    const style = new Date(at).getFullYear() === new Date().getFullYear() ? "month-day" : "date";
    const since = t.text("common.generated.formatted", { value: { kind: "date", at, style } });
    return t.text("workbench.settings-work-records.space-delta", { since, count: { kind: "number", number: ${by_project.length}, style: "decimal" } });
  })()`);
  assert.equal(await page.evaluate("document.querySelector('[data-wr-panel] .mw-stat__delta').textContent"), expected);
});

for (const failure of ["preview", "apply"] as const) test(failure === "preview"
  ? "cleanup waits for a preview matching the current selection and retries a failed preview in the dialog"
  : "cleanup loses the reply after deletion and the dialog offers only a fresh preview", async t => {
  const home = await serveHomeRuntime(t);
  const { page } = await recordsPage(t, home);
  await page.click('[data-wr-tab="clean"]');
  await page.evaluate(`
    const request = globalThis.molisWorkRequest;
    const failure = ${JSON.stringify(failure)};
    globalThis.cleanupCalls = [];
    globalThis.molisWorkRequest = Object.assign(async (url, options) => {
      if (!url.startsWith("/api/observation/cleanup/")) return request(url, options);
      const op = url.split("/").at(-1);
      const n = cleanupCalls.push({ op, scope: options.body });
      if (failure === "preview" && n === 2) await new Promise(resolve => { globalThis.release = resolve; });
      if (failure === "preview" && n === 3) throw Object.assign(new Error("Preview unavailable"), { callId: "cleanup-preview" });
      const result = await request(url, options);
      if (failure === "apply" && n === 2) throw Object.assign(new Error("Lost reply"), { callId: "cleanup-lost", recovery: "check_result" });
      if (failure === "preview" && n === 2) globalThis.lateScope = options.body;
      return result;
    }, request);
  `);
  const ready = "document.querySelector('[data-wr-act=applyDlg]:enabled')";
  const operations = () => page.evaluate("cleanupCalls.map(item => item.op)");
  const sameScope = () => page.evaluate("JSON.stringify(cleanupCalls.at(-2).scope) === JSON.stringify(cleanupCalls.at(-1).scope)");
  await page.click("[data-wr-act=openDlg]");
  await page.wait(ready);
  if (failure === "preview") {
    await page.click("[data-wr-dk=user]");
    await page.wait("globalThis.release");
    assert.equal(await page.evaluate("!!" + ready), false);
    await page.click("[data-wr-dk=user]");
    await page.wait("document.querySelector('[data-wr-act=retryPreview]')");
    assert.equal(await page.evaluate("document.querySelector('[data-wr-dialog] [data-molis-call-id]')?.dataset.molisCallId"), "cleanup-preview");
    await page.evaluate("release()");
    await page.wait("globalThis.lateScope?.kinds.length === 4");
  } else {
    await page.click("[data-wr-act=applyDlg]");
    await page.wait("document.querySelector('[data-molis-call-id=cleanup-lost]')");
    assert.equal(await page.evaluate("!!document.querySelector('[data-wr-dialog][open] [data-molis-call-id=cleanup-lost]')"), true);
  }
  assert.equal(await page.evaluate("!!" + ready), false);
  await page.click("[data-wr-act=retryPreview]");
  await page.wait(ready);
  const expected = failure === "preview" ? ["preview", "preview", "preview", "preview"] : ["preview", "apply", "preview"];
  assert.deepEqual(await operations(), expected);
  assert.equal(await sameScope(), true);
  await page.click("[data-wr-act=applyDlg]");
  await page.wait("!document.querySelector('[data-wr-dialog]').open");
  assert.deepEqual(await operations(), [...expected, "apply"]);
  assert.equal(await sameScope(), true);
});

test("work record dates distinguish the same month and day in different years", async t => {
  const home = await serveHomeRuntime(t);
  const key = "observation.retention";
  const { values } = await home.web.post<{ values: { revision: string }[] }>("/api/observation/preferences/read", { keys: [key] });
  await home.web.post("/api/observation/preferences/write", {
    key, layer: "personal", change: { set: "keep" }, expected_revision: values[0]!.revision, request_id: crypto.randomUUID(),
  });
  const old = (ago: number) => new Date(new Date().getFullYear() - ago, 4, 6, 12).toISOString();
  const earlier = old(3), later = old(2);
  recordUsage(home, null, [earlier, later]);
  await home.web.post("/api/observation/cleanup/apply", { time_range: "custom", since: later, until: later });
  const { recording } = await home.web.post<ObservationSettingsView>("/api/observation/settings", {});
  assert.deepEqual([recording.earliest_record_at, recording.complete_since], [earlier, later]);

  const { page } = await recordsPage(t, home);
  const date = (at: string) => page.evaluate<string>(`t.text("common.generated.formatted", { value: { kind: "date", at: ${JSON.stringify(at)}, style: "date" } })`);
  const panel = () => page.evaluate<string>("document.querySelector('[data-wr-panel]').textContent");
  const earliest = await date(earlier), latest = await date(later);
  assert.ok((await panel()).includes(earliest) && (await panel()).includes(latest));
  await page.click('[data-wr-tab="space"]');
  assert.ok((await panel()).includes(earliest));
  await page.click('[data-wr-tab="gaps"]');
  assert.ok((await page.evaluate<string>("document.querySelector('[data-wr-open^=gap-]').closest('li').textContent")).includes(latest));
});
