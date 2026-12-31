import assert from "node:assert/strict";
import test from "node:test";
import type { EvaluationRoundDetail, EvaluationRunView, EvaluationSampleListOutput } from "@molis-ai/molis-work-contracts/services/evaluation";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { madePlugin, STUDIO_RESULTS, studioId, studioRound, studioRun } from "./fixtures/evaluation-studio-results.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// 63-2b: 设置 › 评测. Its program is fetched only by a page that shows it; a question of the person's own is kept word for word as they wrote it
// (decision 91), and a round starts with what the sentence above its button says.

const PROGRAM = "performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/assets/molis-work-evaluation.js')).length";
const own = async (web: Awaited<ReturnType<typeof serveHomeRuntime>>["web"]) =>
  (await web.post<EvaluationSampleListOutput>("/api/evaluation/samples/list", { purpose: "own" })).samples;

test("a completed round supplies the retry count but cannot predict the current question bank", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(820, 860);
  const tally = { total: 1, passed: 0, failed: 1, unknown: 0 };
  const round = { round_id: "previous", scope: { kind: "all" }, state: "completed", times: 1,
    model: { provider_id: "p1", model_id: "m1" }, platform_version: "1.0.0", started_at: "2026-12-18T10:00:00Z", tally,
    usage: { elapsed_ms: 1000, timed_runs: 1, model_requests: 1, requests_without_usage: 0, input_tokens: 100, output_tokens: 50, cache_read_tokens: 0 } };
  const question = { sample_id: "bank.documents.seats", title: "按人数预留座位", set_id: "documents", verdict: "failed" };
  const detail = { round, questions: [question], sets: [{ set_id: "documents", tally }] };
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/observation/settings") return Promise.resolve(Response.json({ uses: { evaluation: true } }));
      if (path === "/api/evaluation/rounds/list") return Promise.resolve(Response.json({ rounds: [${JSON.stringify(round)}] }));
      if (path === "/api/evaluation/rounds/get") return Promise.resolve(Response.json(${JSON.stringify(detail)}));
      return original(input, init);
    };
  }` });
  await page.command("Page.navigate", { url: home.origin + "/settings/evaluation" });
  await page.wait("document.querySelector('[data-ev-start]') && document.querySelector('[data-ev-set]')");
  const scope = '[data-ev-pick="scope"]';
  assert.equal(await page.evaluate(`document.querySelector('${scope}').textContent === globalThis.t.text("workbench.settings-evaluation.scope-all")`), true);
  await page.click(scope);
  const pick = await page.evaluate<string>(`[...document.querySelectorAll('[data-ev-menu] [data-at]')]
    .find(item => item.textContent.includes(globalThis.t.text("workbench.settings-evaluation.set-documents")))?.dataset.at`);
  assert.ok(pick);
  await page.click(`[data-ev-menu] [data-at="${pick}"]`);
  await page.wait("!document.querySelector('[data-ev-menu]')");
  assert.equal(await page.evaluate(`document.querySelector('${scope}').textContent === globalThis.t.text("workbench.settings-evaluation.scope-set",
    { set: globalThis.t.text("workbench.settings-evaluation.set-documents") })`), true);
  await page.click(scope);
  const retry = await page.evaluate<string>(`[...document.querySelectorAll('[data-ev-menu] [data-at]')]
    .find(item => item.textContent.includes(globalThis.t.text("workbench.settings-evaluation.scope-failed-note")))?.dataset.at`);
  assert.ok(retry);
  await page.click(`[data-ev-menu] [data-at="${retry}"]`);
  await page.wait("!document.querySelector('[data-ev-menu]')");
  assert.equal(await page.evaluate(`document.querySelector('${scope}').textContent === globalThis.t.text("workbench.settings-evaluation.scope-failed",
    { count: { kind: "number", number: 1, style: "decimal" } })`), true);
});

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
  assert.match(await page.evaluate<string>("document.querySelector('[data-ev-side-body]').textContent"), /未运行/u);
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

  for (const [index, [set_id, key]] of [
    ["documents", "workbench.settings-evaluation.set-documents"],
    ["sources", "workbench.settings-evaluation.set-sources"],
  ].entries()) {
    await page.click('[data-ev-pick="scope"]');
    const at = await page.evaluate<string>(`[...document.querySelectorAll('[data-ev-menu] [data-at]')]
      .find(item => item.textContent.includes(globalThis.t.text(${JSON.stringify(key)})))?.dataset.at`);
    assert.ok(at, set_id);
    await page.click(`[data-ev-menu] [data-at="${at}"]`);
    await page.wait("!document.querySelector('[data-ev-menu]')");
    await page.click("[data-ev-start]");
    await page.wait(`globalThis.started.length === ${index + 2}`);
    assert.deepEqual(await page.evaluate(`globalThis.started[${index + 1}]`), { scope: { kind: "set", set_id }, times: 3 });
  }
});

test("a person who has only run one set can open the experiment without doing every question", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  const round = { round_id: "set-only", state: "completed", scope: { kind: "set", set_id: "documents" },
    started_at: "2026-12-23T05:00:00Z", tally: { passed: 1, failed: 0, unknown: 0, total: 1 } };
  const question = { sample_id: "bank.documents.seats", title: "按人数预留座位", verdict: "passed" };
  const experiment = { experiment_id: "same-data", title: "核算座位", hypothesis: "同一份报名表的合计应相同", decision: "undecided",
    layers: [
      { purpose: "tuning", compared: 1, baseline: { passed: 0, failed: 1, unknown: 0 }, candidate: { passed: 1, failed: 0, unknown: 0 } },
      { purpose: "validation", compared: 1, baseline: { passed: 1, failed: 0, unknown: 0 }, candidate: { passed: 0, failed: 0, unknown: 1 } },
    ] };
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const path = new URL(String(input), location.href).pathname;
      if (path === "/api/evaluation/rounds/list") return Promise.resolve(Response.json({ rounds: [${JSON.stringify(round)}] }));
      if (path === "/api/evaluation/rounds/get") return Promise.resolve(Response.json(${JSON.stringify({ round, questions: [question] })}));
      if (path === "/api/evaluation/experiments/list") return Promise.resolve(Response.json({ experiments: [${JSON.stringify(experiment)}] }));
      return original(input, init);
    };
  }` });
  await page.command("Page.navigate", { url: home.origin + "/settings/evaluation" });
  await page.wait(`document.querySelector('[data-ev-question="${question.sample_id}"]')`);
  const entry = `[data-ev-try="${experiment.experiment_id}"]`;
  for (const width of [1280, 820, 560]) {
    await page.viewport(width, 860);
    assert.equal(await page.evaluate(`(() => {
      const row = document.querySelector('${entry}').closest('tr');
      const label = globalThis.t.text("workbench.settings-evaluation.mark-cannot-tell");
      return row.innerText.includes(label) && !row.querySelector('.ev-bad') && row.getBoundingClientRect().right <= innerWidth;
    })()`), true);
  }
  await page.click(entry);
  await page.wait(`document.querySelector('[data-ev-body]').innerText.includes(${JSON.stringify(experiment.hypothesis)})`);
  assert.equal(await page.evaluate(`document.querySelector('${entry}').closest('tr').getBoundingClientRect().right <= innerWidth`), true);
  await page.click(entry);
  await page.wait(`!document.querySelector('[data-ev-body]').innerText.includes(${JSON.stringify(experiment.hypothesis)})`);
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

test("My questions imports a past conversation turn with error recovery, empty state, Escape focus return, and project-scoped pagination", { timeout: 120_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  const sent = "把上周  客户反馈汇总，\n按模块列出";
  const capability = { capability_id: "notes.read", provider_id: "notes", provider_title: "笔记", title: "读笔记", description: "读一条笔记", effect: "read",
    input_schema: { type: "object", properties: {} }, answers: [{ output: { items: 4 } }] };
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const original = window.fetch.bind(window);
    window.__evMode = "fail";
    window.fetch = (input, init) => {
      const url = new URL(String(input), location.href);
      if (url.pathname === "/api/assistant/works") {
        if (window.__evMode === "fail") return Promise.resolve(new Response(JSON.stringify({ code: "internal", message: "boom" }), { status: 500, headers: { "content-type": "application/json" } }));
        if (window.__evMode === "empty") return Promise.resolve(Response.json({ items: [], next_cursor: null }));
        return Promise.resolve(Response.json({
          items: [
            { work_id: "w-proj", title: "项目复盘", scope: { kind: "project", project_id: "proj-a" }, scope_title: "项目 A", session_id: "s-proj", updated_at: "2026-12-12T08:00:00.000Z" },
            { work_id: "w-draft", title: "未发送草稿", scope: { kind: "project", project_id: "personal" }, session_id: null, updated_at: "2026-12-12T07:00:00.000Z" },
          ],
          next_cursor: null,
        }));
      }
      if (url.pathname === "/projects/proj-a/api/assistant/works/w-proj" && !url.searchParams.has("before")) {
        return Promise.resolve(Response.json({
          rounds: [
            { run_id: "run-host", written_by: "host", text: "系统提醒", materials: [], started_at: "2026-12-12T07:30:00.000Z" },
            { run_id: "run-new", text: "再补充一条", materials: [], started_at: "2026-12-12T08:00:00.000Z" },
          ],
          earlier_rounds: "c1",
        }));
      }
      if (url.pathname === "/projects/proj-a/api/assistant/works/w-proj/rounds" && url.searchParams.get("before") === "c1") {
        return Promise.resolve(Response.json({
          rounds: [{ run_id: "run-old", text: ${JSON.stringify(sent)}, materials: [{ material_id: "m1", kind: "text", title: "反馈表", explicit: true }], started_at: "2026-12-11T08:00:00.000Z" }],
        }));
      }
      if (url.pathname === "/api/evaluation/samples/draft") {
        return Promise.resolve(Response.json({ materials: [{ material_id: "m1", title: "m1", text: "模块,内容" }], capabilities: [${JSON.stringify(capability)}], missing: [] }));
      }
      return original(input, init);
    };
  }` });
  await page.command("Page.navigate", { url: home.origin + "/settings/evaluation" });
  await page.wait("document.querySelector('[data-ev-import]')");

  // Error state with retry -> empty state -> Escape returns focus to trigger button.
  await page.click("[data-ev-import]");
  await page.wait("document.querySelector('[data-ev-import-retry-works]')");
  await page.evaluate("window.__evMode = 'empty'");
  await page.click("[data-ev-import-retry-works]");
  await page.wait("document.querySelector('[data-ev-side-body]')?.textContent.includes('还没有可导入的历史对话')");
  for (const type of ["rawKeyDown", "keyUp"]) {
    await page.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await page.wait("!document.querySelector('[data-ev-side]') && document.activeElement?.hasAttribute('data-ev-import')");

  // Loaded conversation -> pick earlier project-scoped turn -> draft opens with exact text and saves cleanly.
  await page.evaluate("window.__evMode = 'list'");
  await page.click("[data-ev-import]");
  await page.wait("document.querySelector('[data-ev-import-work=\"w-proj\"]')");
  assert.equal(await page.evaluate("Boolean(document.querySelector('[data-ev-import-work=\"w-draft\"]'))"), false);
  await page.click('[data-ev-import-work="w-proj"]');
  await page.wait("document.querySelector('[data-ev-import-round=\"run-new\"]') && document.querySelector('[data-ev-import-more-rounds]')");
  assert.equal(await page.evaluate("Boolean(document.querySelector('[data-ev-import-round=\"run-host\"]'))"), false);
  await page.click("[data-ev-import-more-rounds]");
  await page.wait("document.querySelector('[data-ev-import-round=\"run-old\"]')");
  await page.click('[data-ev-import-round="run-old"]');
  await page.wait(`document.querySelector('[data-ev-request]')?.value === ${JSON.stringify(sent)}`);
  assert.match(await page.evaluate<string>("document.querySelector('[data-ev-side]').textContent"), /反馈表/u);
  await page.fill('[data-ev-point="0"]', "按模块列出反馈");
  await page.click('[data-ev-save=""]');
  await page.wait("!document.querySelector('[data-ev-side]') && document.querySelector('[data-ev-question]')");

  const [imported] = await own(home.web);
  assert.ok(imported);
  assert.deepEqual(imported.task, { turns: [sent], materials: [{ title: "反馈表", text: "模块,内容" }], capabilities: [capability] });
  assert.equal(imported.project_id, "proj-a");
  assert.deepEqual(imported.origin, { kind: "work", work_id: "w-proj", run_id: "run-old", at: "2026-12-11T08:00:00.000Z" });
});

/** The page over a Home whose evaluation answers with these rounds, newest first. What the page asks to change is kept in `window.asked`. */
async function studioPage(t: import("node:test").TestContext, rounds: readonly EvaluationRoundDetail[], runs: readonly EvaluationRunView[], installed: readonly string[] = []) {
  const home = await serveHomeRuntime(t);
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 1000);
  await page.command("Page.enable");
  await page.command("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const original = window.fetch.bind(window), rounds = ${JSON.stringify(rounds)}, runs = ${JSON.stringify(runs)};
    window.asked = JSON.parse(sessionStorage.getItem("asked") ?? "[]");
    window.fetch = (input, init) => {
      const path = new URL(String(input), location.href).pathname, body = init?.body ? JSON.parse(init.body) : {}, name = path.replace("/api/evaluation/", "");
      const say = value => Promise.resolve(Response.json(value));
      if (path === "/api/observation/settings") return say({ uses: { evaluation: true } });
      if (path === "/projects/personal/api/plugin-trust/overview") return say({ plugins: ${JSON.stringify(installed)}.map(plugin_id => ({ plugin_id })) });
      if (name === "rounds/list") return say({ rounds: rounds.map(({ round }) => round), next_cursor: null });
      if (name === "rounds/get") return say(rounds.find(({ round }) => round.round_id === body.round_id));
      if (name === "runs/get") return say(runs.find(({ run_id }) => run_id === body.run_id));
      if (name === "runs/package") return say({ bundle: { payload: { manifest: { made: body.run_id }, files: [] } } });
      if (["rounds/start", "rounds/stop", "rounds/resume", "reviews/record"].includes(name)) { window.asked.push([name, body]); return say({}); }
      return original(input, init);
    };
  }` });
  const open = async () => {
    await page.command("Page.navigate", { url: home.origin + "/settings/evaluation" });
    await page.wait("document.querySelector('[data-ev-apart-start], [data-ev-stop]')");
  };
  await open();
  const rowOf = (id: string) => page.evaluate<string>(`document.querySelector('[data-ev-item="${studioId(id)}"]').innerText.replace(/\\s+/gu, " ").trim()`);
  return { page, open, rowOf, asked: () => page.evaluate<[string, Record<string, unknown>][]>("window.asked"), text: () => page.evaluate<string>("document.querySelector('[data-ev-body]').innerText") };
}

test("114-3b the plugins a round had made stand in one list with each result and its reason, and nothing opens beside the page", { timeout: 120_000 }, async t => {
  const { page, rowOf, asked, text } = await studioPage(t, [studioRound("r1", STUDIO_RESULTS)], STUDIO_RESULTS);
  assert.match(await text(), /制作插件[^]*通过 5\/8 题\s*1 题需要试用\s*1 题未通过\s*1 题无法判定[^]*DeepSeek · 平均每题 26 分钟，返工 1 次/u);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll("[data-ev-item]")].map(item => item.dataset.evItem)`), ["weekly", "lending", "outing", "units", "expenses", "travel", "bills", "medicine"].map(studioId), "what needs a look comes first");
  assert.equal(await rowOf("weekly"), "每周周报草稿 插件已制作完成。以下 2 项无法在评测中验证，需要你试用后判定： 每周五 17:00 自动生成草稿 点击「复制」后，内容能粘贴到其他应用 安装插件 需要试用");
  assert.equal(await rowOf("lending"), "器材借还与催还 插件执行的操作不正确。正确结果：新增 1 条待办，催小冯归还麦克风。 未通过");
  assert.equal(await rowOf("units"), "单位换算 通过");
  // The set is not among those the sentence above the page's own button offers: it has its own.
  await page.click('[data-ev-pick="scope"]');
  assert.equal(await page.evaluate("document.querySelector('[data-ev-menu]').innerText.includes('制作插件')"), false);
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await page.click(`[data-ev-item="${studioId("outing")}"] [data-ev-apart-start]`);
  await page.wait("window.asked.length === 1");
  assert.deepEqual(await asked(), [["rounds/start", { scope: { kind: "set", set_id: "studio", sample_ids: [studioId("outing")] }, times: 1 }]], "one question can be done again without the other seven");
  assert.equal(await page.evaluate("document.querySelector('[data-ev-side]')"), null);
});

test("114-3b a plugin only the person can check goes to the ordinary install sheet, and is decided in its own row once it is there", { timeout: 120_000 }, async t => {
  const rounds = [studioRound("r1", STUDIO_RESULTS)], before = await studioPage(t, rounds, STUDIO_RESULTS);
  await before.page.click("[data-ev-install]");
  // The page there takes the package up and checks it as any other. A question asked of the page being left is asked again of the next one.
  for (let left = 10; ; left--) {
    try { await before.page.wait("location.pathname === '/settings/plugins' && document.readyState === 'complete' && sessionStorage.getItem('molis-work:kit-package') === null"); break; }
    catch (error) { if (!left || !/navigated or closed/u.test(String((error as Error).message))) throw error; }
  }
  await before.open();
  await before.page.wait("document.querySelector('[data-ev-decide]')");
  assert.match(await before.rowOf("weekly"), /安装插件 判为通过 判为未通过/u, "handed over, it can be decided wherever it was installed");

  const { page, rowOf, asked } = await studioPage(t, rounds, STUDIO_RESULTS, [madePlugin("weekly")]);
  assert.match(await rowOf("weekly"), /插件已安装到「我的工作台」。请试用以下 2 项，再选择结果： 每周五 17:00 自动生成草稿 .* 判为通过 判为未通过 需要试用/u);
  await page.click('[data-ev-decide="passed"]');
  await page.wait("window.asked.length === 1");
  assert.deepEqual(await asked(), [["reviews/record", { run_id: "run-weekly", verdict: "passed" }]]);
});

test("114-3b why a question did not pass names what was wrong and the right result; one done again by itself takes the place of its old result", { timeout: 120_000 }, async t => {
  const old = [studioRun("units", "wrong_plugin"), studioRun("expenses", "wrong_both"), studioRun("medicine", "unfinished"), studioRun("weekly", "decided"), studioRun("outing", "no_answer"), studioRun("bills", "not_used"), studioRun("travel", "no_answer")], again = studioRun("outing", "passed", "run-outing-2");
  const { rowOf, text } = await studioPage(t, [studioRound("r2", [again], { scope: { kind: "set", set_id: "studio", sample_ids: [studioId("outing")] }, started_at: "2026-12-30T08:05:00.000Z" }), studioRound("r1", old)], [...old, again]);
  assert.equal(await rowOf("units"), "单位换算 插件返回的结果不正确。正确结果：5 公里约为 3.107 英里，3 斤约为 3.307 磅。 未通过");
  assert.equal(await rowOf("expenses"), "报销记录 插件和助理给出的结果都不正确。正确结果：共 10 笔，合计 3,084.50 元。 未通过");
  assert.equal(await rowOf("medicine"), "药品有效期 插件未制作完成，仍有要求未通过或未验证。 快到期的排在最前面 能改到期日 未通过");
  assert.equal(await rowOf("weekly"), "每周周报草稿 由你判定。 通过");
  assert.equal(await rowOf("outing"), "周末出游排序 通过");
  assert.equal(await rowOf("bills"), "合租水电费分摊 助理没有使用该插件。 未通过");
  assert.equal(await rowOf("travel"), "? 出差申请核对 评测过程出错，本题未完成。 重新评测此题 无法判定");
  assert.match(await text(), /通过 2\/7 题\s*4 题未通过\s*1 题无法判定/u);
});

test("114-3b while it runs the page says which question is under way and for how long, keeps the last result and can stop it", { timeout: 120_000 }, async t => {
  const since = new Date(Date.now() - 12 * 60_000).toISOString();
  const running = studioRound("r2", [studioRun("units", "passed", "run-units-2"), "expenses", "weekly"], { state: "running", started_at: since, question_since: since });
  const { page, rowOf, asked, text } = await studioPage(t, [running, studioRound("r1", STUDIO_RESULTS)], [...STUDIO_RESULTS, studioRun("units", "passed", "run-units-2")]);
  assert.match(await text(), /已完成 1\/3 题\s*通过 1，未通过 0[^]*停止/u);
  assert.equal(await rowOf("expenses"), "报销记录 已用 12 分钟，每题约需 10 分钟至 1 小时 评测中");
  assert.equal(await rowOf("weekly"), "每周周报草稿 未开始");
  assert.match(await text(), /上次评测：.*，通过 5\/8 题/u);
  assert.equal(await page.evaluate("document.querySelector('[data-ev-start]').disabled"), true, "only one round runs at a time");
  await page.click("[data-ev-stop]");
  await page.wait("window.asked.length === 1");
  assert.deepEqual(await asked(), [["rounds/stop", { round_id: "r2" }]]);
});

test("114-3b a round that was stopped leaves the results as they were, and can be gone on with or begun anew with another model", { timeout: 120_000 }, async t => {
  const stopped = studioRound("r2", [studioRun("units", "wrong_plugin", "run-units-2"), "expenses", "weekly"], { state: "stopped", stopped_by: "person", started_at: "2026-12-30T08:05:00.000Z" });
  const { page, rowOf, asked, text } = await studioPage(t, [stopped, studioRound("r1", STUDIO_RESULTS)], [...STUDIO_RESULTS, studioRun("units", "wrong_plugin", "run-units-2")]);
  assert.match(await text(), /再次评测\s*[^]*1\/3 题[^]*继续[^]*通过 4\/8 题/u);
  assert.equal(await rowOf("units"), "单位换算 插件返回的结果不正确。正确结果：5 公里约为 3.107 英里，3 斤约为 3.307 磅。 未通过");
  assert.equal(await rowOf("expenses"), "报销记录 通过", "what the stopped round did not get to keeps its earlier result");
  assert.match(await rowOf("weekly"), /安装插件 需要试用$/u);
  assert.match(await rowOf("outing"), /重新评测此题/u);
  await page.click("[data-ev-apart-start]:not([data-ev-only])");
  await page.wait("window.asked.length === 1 && document.querySelector('[data-ev-apart-start]:not([data-ev-only]):not([disabled])')");
  await page.click("[data-ev-resume]");
  await page.wait("window.asked.length === 2");
  assert.deepEqual(await asked(), [["rounds/start", { scope: { kind: "set", set_id: "studio" }, times: 1 }], ["rounds/resume", { round_id: "r2" }]]);
});

test("114-3b a plugin is the person's to decide only when a trial is all that is open; questions done again many times hide none of the others", { timeout: 120_000 }, async t => {
  const runs = [...STUDIO_RESULTS.filter(({ run_id }) => run_id !== "run-weekly"), studioRun("weekly", "unjudged")], redone = Array.from({ length: 11 }, (_, at) => studioRun("units", "passed", `run-units-${at}`));
  const rounds = [...redone.map((run, at) => studioRound(`redo-${at}`, [run], { scope: { kind: "set", set_id: "studio", sample_ids: [studioId("units")] }, started_at: `2026-12-30T${String(20 - at).padStart(2, "0")}:05:00.000Z` })), studioRound("r1", runs)];
  const { rowOf, text } = await studioPage(t, rounds, [...runs, ...redone]);
  const row = await rowOf("weekly");
  assert.match(row, /重新评测此题 无法判定$/u);
  assert.doesNotMatch(row, /试用|判为通过/u, "passing it here would pass an answer nobody judged");
  assert.match(await text(), /通过 5\/8 题/u);
});

test("114-3b before its first round the set says what it does, what one question takes and that a round of all questions leaves it out", { timeout: 120_000 }, async t => {
  const { page, asked, text } = await studioPage(t, [], []);
  assert.match(await text(), /创作台按一句需求制作插件并安装，再由助理用它完成指定任务。任务结果正确才算通过。\s*共 8 题，每题约需 10 分钟至 1 小时。选择「全部题目」时不含这一组。\s*开始评测/u);
  await page.click("[data-ev-apart-start]");
  await page.wait("window.asked.length === 1");
  assert.deepEqual(await asked(), [["rounds/start", { scope: { kind: "set", set_id: "studio" }, times: 1 }]]);
});
