import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";

/**
 * specs/proactive-assistant/resident-runtime-design.md §4, §5: what runs on its own here, on the pages that show it.
 *
 * The desktop is faked in the page (`__TAURI__`): 设置 › 运行 changes its two switches through it. The Home page asks the Host
 * through the shared request client; its two runtime routes are answered by a stub here, since the overview's assembly from the
 * owners is RES-05 (`tests/runtime-overview.test.ts`). The native half — which windows may call these commands — is in the
 * Rust tests. The capsule's 「运行」 section and its quit confirmation (RES-09, RES-10's capsule half) were deleted with the
 * capsule (specs/plugin-equal-standing PEQ-13); their tests went with them.
 */

const NOW = Date.now();
const at = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const source = (provider: string, title: string, scope: string | null = "p1") => ({ scope_project_id: scope, provider_id: provider, surface: provider, title });
const run = (id: string, hours: number, extra: Record<string, unknown> = {}) =>
  ({ run_id: id, title: `任务 ${id}`, due_at: at(hours), project_id: "p1", needs: [], source: source("schedule", "定时任务"), ...extra });
const missed = (id: string, hours: number, provider = "schedule", scope: string | null = "p1") =>
  ({ ...run(id, hours), missed_at: at(-0.1), source: source(provider, provider === "assistant" ? "助理定时" : "定时任务", scope) });

const OVERVIEW = {
  state: "running", waiting: { network: false, model: true },
  gaps: [{ from: at(-8), to: at(-1), cause: "sleep" }],
  upcoming: [run("u1", 1), run("u2", 2, { needs: ["model"], waiting: true }), run("u3", 3), run("u4", 4), run("u5", 5), run("u6", 6), run("u7", 30)],
  missed: [missed("m1", -3), missed("followup:a:1", -2, "assistant", null)],
  expired: { count: 0, through: at(0), sources: [] },
  unavailable_sources: [],
};
/** BL-missed-runs-never-expire: three missed runs went seven days without a decision since the person was last told. */
const EXPIRED = { count: 3, through: at(0), sources: [{ title: "定时任务", count: 2 }, { title: "Feed 来源", count: 1 }] };

/** The desktop, faked: every command is recorded; the next settings write can be refused. */
const FAKE_DESKTOP = `(() => {
  if (new URLSearchParams(location.search).get("desktop") !== "1") return;
  const calls = []; let refuseNextSet = false;
  let settings = { launch_at_login: false, keep_running: true };
  Object.assign(globalThis, { __calls: calls, __refuseNextSet: () => { refuseNextSet = true; } });
  globalThis.__TAURI__ = { core: { invoke: async (command, args) => {
    calls.push([command, args ?? null]);
    if (command === "runtime_settings_get") return settings;
    if (command === "runtime_settings_set") {
      if (refuseNextSet) { refuseNextSet = false; throw "系统没有改成"; }
      settings = { ...settings, [args.key]: args.value }; return settings;
    }
    return null;
  } } };
})();`;

/** The Home page's two runtime routes, answered here; every other request goes to the Host. */
const STUB_HOME_ROUTES = `(() => {
  if (location.pathname !== "/") return;
  const posted = []; let overview = globalThis.__initialOverview ?? ${JSON.stringify({ ...OVERVIEW, missed: [missed("m1", -3)], expired: EXPIRED })};
  let staleSeenOnce = true;
  let overviewReads = 0;
  globalThis.__posted = posted;
  globalThis.__overviewReads = () => overviewReads;
  globalThis.__setOverview = value => { overview = value; };
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.origin);
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.pathname === "/api/runtime/overview") {
      overviewReads += 1;
      return answer(overview);
    }
    if (url.pathname === "/api/runtime/runs/decide") {
      const body = JSON.parse(init.body); posted.push({ body, key: new Headers(init.headers).get("x-molis-work-idempotency-key") });
      overview = { ...overview, missed: overview.missed.filter(row => row.run_id !== body.run_id) };
      return answer({ state: "skipped" });
    }
    if (url.pathname === "/api/runtime/expired/seen") {
      const body = JSON.parse(init.body); posted.push({ body, key: new Headers(init.headers).get("x-molis-work-idempotency-key") });
      if (staleSeenOnce) {
        staleSeenOnce = false;
        overview = { ...overview, expired: { ...overview.expired, through: "2026-11-12T09:05:00.000Z" } };
        return answer({ applied: false, code: "runtime.expired_summary_stale", error: "这份汇总已失效，请刷新后再确认" }, 409);
      }
      overview = { ...overview, expired: { count: 0, through: body.through, sources: [] } };
      return answer({ applied: true, seen_through: body.through });
    }
    return original(input, init);
  };
})();`;

const calls = (name: string) => `globalThis.__calls.filter(([command]) => command === ${JSON.stringify(name)})`;

test("RES-10 RES-11 the Home's missed notice and 设置 › 运行", { timeout: 180_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin } = browser;
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `${FAKE_DESKTOP}\n${STUB_HOME_ROUTES}` }, sessionId);
  const text = (key: string, values: Record<string, string | number> = {}) => evaluate<string>(`globalThis.t.text(${JSON.stringify(`workbench.runtime-panel.${key}`)}, ${JSON.stringify(values)})`);

  // ---- RES-10: the Home's notice of what was missed, through the Host's routes ----
  await navigate(() => command("Page.navigate", { url: `${origin}/` }, sessionId));
  await waitFor(`document.querySelector('[data-runtime-panel]:not([hidden]) [data-runtime-row="m1"]')`);
  assert.equal(await evaluate(`document.querySelector('[data-runtime-panel] .mw-alert--warning strong').textContent`), await text("missed-during-sleep", { count: 1 }));
  assert.equal(await evaluate(`document.querySelector('[data-runtime-row="m1"] [data-runtime-decide="run_now"]').className.includes('mw-btn--primary')`), true);
  assert.equal(await evaluate(`document.querySelector('[data-runtime-row="m1"] [data-runtime-decide="skip"]').className.includes('mw-btn--secondary')`), true, "跳过 is the quiet one");
  await evaluate(`document.querySelector('[data-runtime-row="m1"] [data-runtime-decide="skip"]').click()`);
  await waitFor(`document.querySelector('[data-runtime-panel] .mw-alert--success')`);
  assert.deepEqual(await evaluate(`globalThis.__posted.map(entry => entry.body)`), [{ scope_project_id: "p1", provider_id: "schedule", run_id: "m1", decision: "skip" }]);
  assert.equal(await evaluate(`typeof globalThis.__posted[0].key === "string" && globalThis.__posted[0].key.length > 0`), true, "sent as every page's writes are, with a one-time key");
  // BL-missed-runs-never-expire: a 409 stale summary reloads overview with an inline status notice instead of hiding the banner; confirming the refreshed summary hides it.
  assert.equal(await evaluate(`document.querySelector('[data-runtime-panel] [data-runtime-expired] > strong').textContent`), await text("expired", { count: 3 }));
  assert.equal(await evaluate(`document.querySelector('[data-runtime-panel] [data-runtime-expired-notice]')`), null, "no refresh notice before a stale confirmation");
  assert.equal(await evaluate(`document.querySelector('[data-runtime-expired-seen]').className.includes('mw-btn--secondary')`), true, "知道了 is a quiet button");
  await evaluate(`document.querySelector('[data-runtime-expired-seen]').click()`);
  await waitFor(`globalThis.__overviewReads() >= 2 && document.querySelector('[data-runtime-expired-seen]')?.dataset.runtimeExpiredSeen === '2026-11-12T09:05:00.000Z'`);
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-runtime-panel] [data-runtime-expired]'))`), true, "409 reloads instead of optimistically hiding banner");
  assert.equal(
    await evaluate(`document.querySelector('[data-runtime-panel] [data-runtime-expired] [role="status"][data-runtime-expired-notice]')?.textContent`),
    await text("expired-updated"),
    "409 reload renders an inline role=status notice explaining the updated summary",
  );
  await evaluate(`document.querySelector('[data-runtime-expired-seen]').click()`);
  await waitFor(`!document.querySelector('[data-runtime-panel] [data-runtime-expired]')`);
  assert.deepEqual(await evaluate(`globalThis.__posted.at(-1).body`), { through: "2026-11-12T09:05:00.000Z" });

  // ---- RES-11: 设置 › 运行 is the desktop's ----
  await navigate(() => command("Page.navigate", { url: `${origin}/settings/running` }, sessionId));
  const listed = `!!document.querySelector('[data-directory-panel=settings] [data-settings-section=running]')`;
  const shown = (selector: string) => `!document.querySelector('[data-running-settings] ${selector}').closest('[hidden]')`;
  await waitFor(`document.querySelector('[data-running-settings]')`);
  assert.equal(await evaluate(shown("[data-running-elsewhere]")), true, "in a browser the page says where the switches are");
  assert.equal(await evaluate(shown("[data-running-setting]")), false, "and has none");
  assert.equal(await evaluate(listed), false, "nor is it listed");
  await navigate(() => command("Page.navigate", { url: `${origin}/settings/running?desktop=1` }, sessionId));
  await waitFor(`document.querySelector('[data-running-setting=keep_running]')?.disabled === false`);
  assert.equal(await evaluate(listed), true, "listed in the desktop");
  assert.equal(await evaluate(shown("[data-running-elsewhere]")), false);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-running-setting]')].map(toggle => [toggle.dataset.runningSetting, toggle.checked])`),
    [["launch_at_login", false], ["keep_running", true]], "read from the desktop each time the page opens");
  await evaluate(`document.querySelector('[data-running-setting=launch_at_login]').click()`);
  await waitFor(`${calls("runtime_settings_set")}.length === 1 && document.querySelector('[data-running-setting=launch_at_login]').disabled === false`);
  assert.deepEqual(await evaluate(`${calls("runtime_settings_set")}[0][1]`), { key: "launch_at_login", value: true });
  assert.equal(await evaluate(`document.querySelector('[data-running-setting=launch_at_login]').checked`), true);
  await evaluate(`globalThis.__refuseNextSet(); document.querySelector('[data-running-setting=keep_running]').click()`);
  await waitFor(`!document.querySelector('[data-running-error]').hidden`);
  assert.equal(await evaluate(`document.querySelector('[data-running-setting=keep_running]').checked`), true, "a refusal puts the switch back");
});

test("RES-10 a Home overview that is only refreshing leaves the panel shut, so the project filter stays where the pointer is going", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true); if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin } = browser;
  const quiet = { ...OVERVIEW, missed: [], expired: { count: 0, through: at(0), sources: [] }, updating: true };
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.__initialOverview = ${JSON.stringify(quiet)};\n${STUB_HOME_ROUTES}` }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/` }, sessionId));
  const filterTop = "Math.round(document.querySelector('#chooser-q').getBoundingClientRect().top)";
  await waitFor("globalThis.__overviewReads() >= 1");
  const top = await evaluate<number>(filterTop);
  // While the overview keeps refreshing (read again every 750 ms) with nothing missed or expired, there is nothing to say: the panel stays shut.
  await waitFor("globalThis.__overviewReads() >= 3", 15_000);
  assert.equal(await evaluate("document.querySelector('[data-runtime-panel]').hidden"), true, "a lone 「正在刷新」 does not open the panel");
  assert.equal(await evaluate<number>(filterTop), top, "the filter has not moved");
  // Once there is something to show, the panel opens with it, and 「正在刷新」 follows it while the refresh goes on.
  await evaluate(`globalThis.__setOverview(${JSON.stringify({ ...quiet, missed: [missed("m1", -3)] })})`);
  await waitFor(`document.querySelector('[data-runtime-panel]:not([hidden]) [data-runtime-row="m1"]')`, 15_000);
  assert.equal(await evaluate("document.querySelector('[data-runtime-panel] [data-runtime-body] > p[role=status]')?.textContent"),
    await evaluate("globalThis.t.text('workbench.home.refreshing')"));
  // Handling the last missed run while the refresh goes on keeps the panel open, again so nothing below jumps, until the refresh ends
  // and the panel says everything is handled.
  await evaluate(`(() => { const panel = document.querySelector('[data-runtime-panel]'); globalThis.__panelShut = 0;
    new MutationObserver(() => { if (panel.hidden) globalThis.__panelShut += 1; }).observe(panel, { attributes: true, attributeFilter: ['hidden'] }); })()`);
  await evaluate(`document.querySelector('[data-runtime-row="m1"] [data-runtime-decide="skip"]').click()`);
  await waitFor(`globalThis.__posted.length === 1 && !document.querySelector('[data-runtime-row="m1"]')`, 15_000);
  assert.equal(await evaluate("document.querySelector('[data-runtime-panel]').hidden"), false, "handling the last run mid-refresh keeps the panel open");
  assert.equal(await evaluate("document.querySelector('[data-runtime-panel] [data-runtime-body] > p[role=status]')?.textContent"),
    await evaluate("globalThis.t.text('workbench.home.refreshing')"));
  await evaluate(`globalThis.__setOverview(${JSON.stringify({ ...quiet, updating: false })})`);
  await waitFor(`document.querySelector('[data-runtime-panel]:not([hidden]) .mw-alert--success')`, 15_000);
  assert.equal(await evaluate("globalThis.__panelShut"), 0, "the panel never shut between the run handled and 「全部处理完」");
});
