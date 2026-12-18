import assert from "node:assert/strict";
import test from "node:test";
import type { EvaluationSampleListOutput } from "@molis-ai/molis-work-contracts/services/evaluation";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// 63-2b: 设置 › 评测. Its program is fetched only by a page that shows it; a question of the person's own is kept word for word as they wrote it
// (decision 91), and a round starts with what the sentence above its button says.

const PROGRAM = "performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/assets/molis-work-evaluation.js')).length";
const own = async (web: Awaited<ReturnType<typeof serveHomeRuntime>>["web"]) =>
  (await web.post<EvaluationSampleListOutput>("/api/evaluation/samples/list", { purpose: "own" })).samples;

test("设置 › 评测 loads only when shown and writes, changes and deletes a question of the person's own as they typed it", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  await page.command("Page.navigate", { url: home.origin + "/settings/appearance" });
  await page.wait("document.readyState === 'complete'");
  assert.equal(await page.evaluate(PROGRAM), 0);

  await page.command("Page.navigate", { url: home.origin + "/settings/evaluation" });
  await page.wait("document.querySelector('[data-ev-write]')");
  assert.equal(await page.evaluate(PROGRAM), 1);
  assert.equal(await page.evaluate("document.querySelectorAll('style[data-evaluation-styles]').length"), 1);

  const typed = "把本周的报名数  发给我\n按渠道分开";
  await page.click("[data-ev-write]");
  await page.fill("[data-ev-request]", "  " + typed + "  ");
  await page.fill('[data-ev-point="0"]', "206");
  await page.click("[data-ev-add-point]");
  await page.fill('[data-ev-point="1"]', "发邮件");
  await page.click('[data-ev-flip="1"]');
  await page.click('[data-ev-save=""]');
  await page.wait("!document.querySelector('[data-ev-side]') && document.querySelector('[data-ev-question]')");

  const [written] = await own(home.web);
  assert.ok(written);
  assert.deepEqual(written.task?.turns, [typed]);
  assert.equal(written.title, typed);
  assert.deepEqual(written.origin, { kind: "written" });
  const rule = written.expectations[0]!.rule;
  assert.ok("points" in rule);
  assert.deepEqual(rule.points, [{ point_id: "p1", requirement: "206" }, { point_id: "p2", requirement: "发邮件", forbidden: true }]);

  // A change is a new version; what was typed before comes back as it was.
  await page.click(`[data-ev-question="${written.sample_id}"]`);
  await page.wait("document.querySelector('[data-ev-side-body]')?.textContent.trim() && !document.querySelector('[data-ev-side-body] .mw-loading')");
  assert.match(await page.evaluate<string>("document.querySelector('[data-ev-side-body]').textContent"), /还没做过/u);
  await page.click("[data-ev-edit]");
  await page.wait(`document.querySelector('[data-ev-request]')?.value === ${JSON.stringify(typed)}`);
  await page.fill('[data-ev-point="0"]', "一共 206 人");
  await page.click('[data-ev-save=""]');
  await page.wait("!document.querySelector('[data-ev-side]')");
  const [changed] = await own(home.web);
  assert.equal(changed?.version, 2);
  assert.ok(changed && "points" in changed.expectations[0]!.rule);
  assert.equal(changed.expectations[0]!.rule.points?.[0]?.requirement, "一共 206 人");

  await page.click(`[data-ev-question="${written.sample_id}"]`);
  await page.click("[data-ev-edit]");
  // Deleting asks first, and keeping it writes nothing.
  await page.click("[data-ev-delete]");
  await page.click("[data-ev-delete-keep]");
  assert.equal((await own(home.web)).length, 1);
  await page.click("[data-ev-delete]");
  await page.click("[data-ev-delete-sure]");
  await page.wait("!document.querySelector('[data-ev-question]') && document.querySelector('[data-ev-write]')");
  assert.deepEqual(await own(home.web), []);
});

test("a round starts with what its sentence says, and with work records kept from evaluation the page offers to allow them first", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  await home.web.post("/api/observation/settings/set", { uses: { evaluation: false } });
  await page.command("Page.navigate", { url: home.origin + "/settings/evaluation" });
  await page.click("[data-ev-allow]");
  await page.wait("document.querySelector('[data-ev-start]')");
  assert.equal((await home.web.post<{ uses: { evaluation: boolean } }>("/api/observation/settings", {})).uses.evaluation, true);

  await page.evaluate(`(() => {
    const request = globalThis.molisWorkRequest;
    globalThis.started = [];
    globalThis.molisWorkRequest = Object.assign(async (path, options) => {
      if (path !== "/api/evaluation/rounds/start") return request(path, options);
      started.push(options.body);
      return {};
    }, request);
  })()`);
  await page.click('[data-ev-pick="times"]');
  await page.click('[data-ev-menu] [data-at="1"]');
  await page.wait("!document.querySelector('[data-ev-menu]')");
  assert.notEqual(await page.evaluate("document.querySelector('[data-ev-pick=\"times\"]').getAttribute('aria-expanded')"), "true");
  await page.click("[data-ev-start]");
  await page.wait("globalThis.started.length === 1");
  // No model is set up in this Home: the round asks for the Assistant's own, as the sentence says.
  assert.deepEqual(await page.evaluate("globalThis.started[0]"), { scope: { kind: "all" }, times: 3 });
});

test("a reply kept as a question opens with what the person sent, word for word, and what the round was given", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  const sent = "整理一下  上周的报名表，\n按学校分开";
  const capability = { capability_id: "sheet.read", provider_id: "sheets", provider_title: "表格", title: "读表格", description: "读一张表", effect: "read",
    input_schema: { type: "object", properties: {} }, answers: [{ output: { rows: 12 } }] };
  // Only the two reads that need a finished round are answered here; the rest is the Home's own.
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/evaluation/samples/draft") return Promise.resolve(Response.json({ materials: [{ material_id: "m1", title: "m1", text: "学校,人数" }],
        capabilities: [${JSON.stringify(capability)}], missing: [{ what: "result", name: "读表格", reason: "evidence_missing" }] }));
      // The round is on the page before the latest one, and the records know its material only by ID.
      if (path === "/api/assistant/works/work-1") return Promise.resolve(Response.json({ rounds: [{ run_id: "run-2", text: "后来的话", materials: [], started_at: "2026-12-11T08:00:00.000Z" }], earlier_rounds: "c1" }));
      if (path === "/api/assistant/works/work-1/rounds") return Promise.resolve(Response.json({ rounds: [{ run_id: "run-1", text: ${JSON.stringify(sent)},
        materials: [{ material_id: "m1", kind: "text", title: "报名表", explicit: true }], started_at: "2026-12-10T08:00:00.000Z" }] }));
      return original(input, init);
    };
  }` });
  await page.command("Page.navigate", { url: home.origin + "/settings/evaluation?draft=" + encodeURIComponent("personal:work-1:run-1") });
  await page.wait(`document.querySelector('[data-ev-request]')?.value === ${JSON.stringify(sent)}`);
  assert.match(await page.evaluate<string>("document.querySelector('[data-ev-side]').textContent"), /报名表/u);
  await page.fill('[data-ev-point="0"]', "12 所学校");
  await page.click('[data-ev-save=""]');
  await page.wait("!document.querySelector('[data-ev-side]')");
  const [kept] = await own(home.web);
  assert.ok(kept);
  assert.deepEqual(kept.task, { turns: [sent], materials: [{ title: "报名表", text: "学校,人数" }], capabilities: [capability] });
  assert.equal(kept.project_id, null);
  assert.deepEqual(kept.origin, { kind: "work", work_id: "work-1", run_id: "run-1", at: "2026-12-10T08:00:00.000Z" });
});
