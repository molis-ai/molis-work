// 120-3 on the two pages that show it: under the person's words, in the task's own row, beside each attachment, and on the Goal it came to.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { goalApplicationFor, seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { openConversation, TASK_COLUMN_SHOWN } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { openWork, sendBrowser, waitWork } from "./fixtures/assistant-send-journey.js";
import type { IssueModelBehavior } from "./fixtures/issue-model.js";
import { foldConversation } from "./fixtures/workbench-bar.js";

const chrome = sharedGoalChrome();
type Shown = { command: (method: string, params: Record<string, unknown>, session: string) => Promise<unknown>; sessionId: string };
const shot = async (page: Shown, name: string) => {
  const dir = process.env.MOLIS_TEST_SHOTS;
  if (dir) await writeFile(join(dir, `receipt-${name}.png`), Buffer.from(((await page.command("Page.captureScreenshot", { format: "png" }, page.sessionId)) as { data: string }).data, "base64"));
};

test("120-3: the receipt names the step it brought and opens it, the step names the words, and each attachment says what became of it", { timeout: 120_000 }, async t => {
  const page = await replayWork(t, "project");
  if (!page) return;
  const { evaluate, waitFor, click, command, sessionId } = page;
  await evaluate(`(() => {
    window.one = selector => document.querySelector(selector);
    window.said = text => [...document.querySelectorAll('.mw-receipt')].find(node => node.previousElementSibling?.textContent.includes(text));
    const round = sample.rounds.at(-1), session_id = sample.work.session_id, run_id = round.run_id;
    const words = (id, text, read_by) => ({ turn_id: id, kind: "user", text, at: null, steer: { id, key: "send." + id, state: "read", read_by } });
    round.turns.splice(1, 0, words("s1", "顺便在指引里写上票价 60 元", "call-3"), words("s2", "辛苦了", "call-4"));
    round.materials = [["票价表.xlsx","cited"],["场地合同.pdf","opened"],["往年方案.docx","unopened"],["海报.png","given"],["三年访谈记录合集（含每位受访者原话与现场照片说明）.docx","clipped"],["补充说明.txt"]]
      .map(([title, use], i) => ({ material_id: "m" + i, kind: i === 3 ? "image" : "file", title, explicit: true, ...(use ? { use } : {}), file_attachment: { subject: { kind: "conversation_attachment", id: "a" + i }, pin: { mode: "current" } } }));
    const task = (id, title, state, extra = {}) => ({ id, title, state, generation: 1, title_from: "ai", holder: { kind: "session", relation: "self", session_id }, attempt: { session_id, run_id, commands: [], checkpoints: [] }, ...extra });
    window.tasks = [task("t1", "改入场时间", "done"), task("t2", "写上票价 60 元", "running", { added_in: { run_id, model_call_id: "call-3" }, started_at_ms: Date.now() - 70000 }), task("t3", "通知志愿者", "queued")];
    window.board = version => emitFrame({ type: "board", board: { type: "view", view: { session_id, version, tasks } } });
    snapshot(); board(2);
  })()`);
  const added = "said('票价')?.querySelector('.mw-receipt__added')?.textContent";
  await waitFor(added);
  assert.equal(await evaluate(added), "已新增步骤「写上票价 60 元」 · 进行中");
  assert.equal(await evaluate("said('辛苦了').querySelector('.mw-receipt__added')"), null, "words nothing came of say only that they were read");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.assistant-attachment')].map(chip => chip.querySelector('.assistant-attachment-use')?.textContent ?? '')"),
    ["回答中已引用", "AI 已读取", "本轮未打开", "已提供给 AI", "仅提供了开头部分", ""]);
  assert.equal(await evaluate("document.querySelectorAll('.assistant-attachment-again').length"), 1, "only the one that was never opened can be asked for");
  await shot(page, "assistant");

  // From the words to the step.
  await click(".mw-receipt summary");
  await waitFor("said('票价').open");
  await shot(page, "assistant-open");
  await evaluate("[...said('票价').querySelectorAll('.mw-receipt__body button')].find(button => button.textContent.includes('写上票价')).id = 'to-step'");
  await click("#to-step");
  await waitFor("one('[data-task=\"t2\"]')?.getAttribute('aria-current') === 'true'");
  await shot(page, "assistant-step");
  // And back: the step's row says whose words it came of.
  assert.match(await evaluate("one('[data-task=\"t2\"]').title"), /来自补充「顺便在指引里写上票价 60 元」/u);
  await evaluate("said('票价').open = false");
  await click("[data-task-source='t2']");
  await waitFor("said('票价').open && document.activeElement === said('票价').querySelector('summary')");
  await evaluate("tasks[1].state = 'done'; board(3)");
  await waitFor(`${added} === "已新增步骤「写上票价 60 元」 · 已完成"`);

  for (const [name, width, height, scheme] of [["wide-dark", 1440, 900, "dark"], ["1024", 1024, 768, "light"], ["600", 600, 844, "light"], ["390-dark", 390, 844, "dark"]] as const) {
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, sessionId);
    await page.setViewport(width, height, width < 700);
    await waitFor(`innerWidth === ${width}`);
    await evaluate("one('.assistant-attachments').scrollIntoView({ block: 'start' })");
    await shot(page, "assistant-" + name);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, name);
    assert.equal(await evaluate("(() => { const [chip, key] = one('.assistant-attachment-again').parentElement.children, a = chip.getBoundingClientRect(), b = key.getBoundingClientRect(); return b.top < a.bottom && b.left >= a.right; })()"), true, name + ": what can be done with it stands beside it");
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.assistant-attachment')].filter(chip => chip.scrollWidth > chip.clientWidth + 1 || chip.getBoundingClientRect().right > innerWidth).map(chip => chip.textContent)`), [], name + ": the name gives way, what became of it stays whole");
  }
  // Put away while it is open: nothing can be asked in it, so nothing offers to. Taken out again, it does.
  await evaluate("sample.work.archived = true; snapshot()");
  await waitFor("!one('.assistant-attachment-again')");
  await evaluate("sample.work.archived = false; snapshot()");
  await waitFor("one('.assistant-attachment-again')");
  // A later round may have read it since: nothing more is said of it, nor offered.
  await evaluate("delete sample.rounds.at(-1).materials[2].use; snapshot()");
  await waitFor("!one('.assistant-attachment-again')");
  assert.deepEqual(await evaluate("(() => { const chip = [...document.querySelectorAll('.assistant-attachment')][2]; return [chip.textContent, chip.getAttribute('aria-label') ?? '', chip.dataset.use ?? '']; })()"), ["往年方案.docx", "往年方案.docx · 附件 3", ""], "its name is all that is left, for a screen reader too");
});

test("120-3: in Coding, words sent while a round works name the step the AI added on reading them, and the step names the words", { timeout: 120_000 }, async t => {
  const started = Promise.withResolvers<string>(), words = "登录失败的提示也改一下";
  let turn = 0;
  const list = (request: object, ...titles: string[]) => cogniaScriptedResponse({ name: "board-plan", input: {
    version: Number([...JSON.stringify(request).matchAll(/version (\d+)/g)].at(-1)?.[1] ?? 1), nodes: titles.map((title, index) => ({ id: `s${turn}-${index}`, title })) } });
  const c = await openConversation(t, async request => {
    turn += 1;
    if (turn === 1) {
      await c.post("/control", { run_id: await started.promise, kind: "steer", text: words, key: "send.words-1", mode: "next-boundary", original_input: { input_id: "words-1", text: words, use: "supplement" } });
      return list(request, "改登录接口", "跑测试");
    }
    return turn === 2 ? list(request, "改失败提示") : cogniaModelResponse("先到这里。");
  });
  const { frame, page } = c, run = (await c.start("改登录")).run_id;
  started.resolve(run);
  const added = `document.querySelector('[data-run="${run}"] .mw-receipt__added')?.textContent`;
  await frame.waitFor(added, 15_000);
  assert.match(await frame.evaluate(added), /^已新增步骤「改失败提示」 · /u);
  await shot({ command: (method, params) => page.command(method, params), sessionId: "" }, "coding");
  // The step is not taken up yet and has no record: it is shown where it stands, on the board beside the conversation.
  await frame.click(`[data-run="${run}"] .mw-receipt summary`);
  await frame.click(`[data-run="${run}"] .mw-receipt__body .mw-tray__list button`);
  await page.wait(TASK_COLUMN_SHOWN, { timeoutMs: 15_000 });
  const side = await c.column(), row = "[data-coding-tasks] [data-task]";
  await side.waitFor(`[...document.querySelectorAll('${row}')].some(one => one.title.includes('来自补充「${words}」'))`, 30_000);
  assert.equal(await side.evaluate(`[...document.querySelectorAll('${row}')].filter(one => one.title.includes('来自补充')).length`), 1, "the steps listed for the task itself came of no supplement");
  await shot({ command: (method, params) => page.command(method, params), sessionId: "" }, "coding-column");
});

test("120-3: a Goal lists the conversations that worked on it, how each stands, and opens one at the round that did", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { projectPlugins: ["goals"], chrome, requireChrome: true });
  assert.ok(b, "A dedicated Chrome is required");
  const project_id = b.projectId!, person = { project_id, actor_kind: "user" as const, actor_id: "goal-browser" };
  const app = goalApplicationFor(b.store, project_id);
  for (const [goal_id, title] of [["FIRST", "办周六的露天放映"], ["SECOND", "整理访谈反馈"]] as const) app.goalEvents.createIntent({ ...person, goal_id, title, outcome: title, idempotency_key: "create-" + goal_id });
  // The gateway answers for real; what it would list is stood in for, since no conversation ran here.
  b.observePageClient(GOALS_PLUGIN_ID, `
    window.answers = []; window.works = [
      { work_id: "w1", title: "把入场指引和票价都写好", state: "running", relation: "result", recorded_revision: null, updated_at: "2026-12-24T08:00:00.000Z", acted_in: "run-7", results: [] },
      { work_id: "w2", title: "周六放映会要准备什么", state: "waiting-input", relation: "result", recorded_revision: null, updated_at: "2026-12-23T08:00:00.000Z", acted_in: "run-2", results: [] },
      { work_id: "w3", title: "只是提到过它", state: "completed", relation: "origin", recorded_revision: null, updated_at: "2026-12-22T08:00:00.000Z", results: [] }];
    const real = host.invokeAction.bind(host);
    host = new Proxy(host, { get: (target, key) => key !== "invokeAction" ? Reflect.get(target, key, target) : async (ref, input) => {
      if (ref.capability_id !== "assistant.works.related") return real(ref, input);
      window.answers.push([input, await real(ref, input).catch(error => String(error.code ?? error))]);
      return { works: input.id === "FIRST" ? window.works : [] };
    } });`);
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + project_id + "/" }, b.sessionId));
  await b.click(`[data-work-surface-open="${GOALS_PLUGIN_ID}"]`);
  const { goals } = b, section = "document.querySelector('[data-goal-conversations]')";
  await b.setViewport(1440, 900);
  await goals.clientReady();
  await goals.click('.tree-node[data-select-goal="SECOND"]');
  await goals.waitFor("document.querySelector('[data-goal-event-document]')?.dataset.goalView === 'SECOND' && window.answers.length === 1");
  assert.deepEqual(await goals.evaluate("window.answers[0]"), [{ kind: "goal", id: "SECOND" }, { works: [] }], "the page may ask this of its own Goals");
  assert.equal(await goals.evaluate(`${section}.checkVisibility()`), false, "none worked on it: nothing is said");
  await goals.click(".goal-node-back");
  await goals.click('.tree-node[data-select-goal="FIRST"]');
  await goals.waitFor(`${section}?.checkVisibility()`);
  assert.deepEqual(await goals.evaluate(`[...${section}.querySelectorAll('[data-goal-conversation]')].map(row => row.innerText.replace(/\\s+/g, " ").trim())`), ["把入场指引和票价都写好 进行中", "周六放映会要准备什么 等待回答"], "one that only started from it did nothing to it");
  await shot(b, "goal");
  // The conversation goes on beside the page: how it stands is read again, and the Goal itself, which did not change, is left as it is.
  const live = pluginPagesFor(b.homeDirectory), owner = live.refreshOwner(GOALS_PLUGIN_ID, project_id)!.owner, moved = () => live.events.invalidate(owner, { topics: ["view:stage"], subjects: [{ kind: "goal", id: "FIRST" }] });
  const first = `${section}.querySelector("[data-goal-conversation='w1']").innerText`;
  await goals.evaluate("window.shownArticle = document.querySelector('[data-goal-event-document]'); window.works[0].state = 'waiting-review'"); moved();
  await goals.waitFor(`${first}.includes('等你决定')`);
  await goals.evaluate("window.works[0].state = 'completed'"); moved();
  await goals.waitFor(`${first}.includes('本轮结束')`);
  assert.equal(await goals.evaluate("window.shownArticle.isConnected"), true);
  // Read again with nothing new, the row a person may be pressing stays the same row.
  const answered = await goals.evaluate<number>("(window.shownRow = document.querySelector(\"[data-goal-conversation='w1']\"), window.answers.length)"); moved();
  await goals.waitFor(`window.answers.length > ${answered}`);
  assert.equal(await goals.evaluate("window.shownRow.isConnected"), true);
  assert.equal(await goals.evaluate("[...document.querySelectorAll('[data-event-form=\"type\"] input[data-new-id]')].map(one => one.value.replace(/-[0-9a-f]{8}$/, '')).join()"), "type,field", "what a new record template would be called is given by the page, once");
  // A deliverable proposed since is new in the Goal itself: the page says it waits, and the closure form lists it when it opens again.
  const form = "document.querySelector('[data-event-form=\"closure\"]')", closure = "[data-event-form-open='closure']";
  await goals.evaluate(`document.querySelector("${closure}").click()`);
  await goals.waitFor(`${form}.querySelector('[data-closure-deliverables]').dataset.loadedFor === 'FIRST'`);
  assert.equal(await goals.evaluate(`${form}.innerText.includes('这是验收时用的版本')`), false);
  await goals.evaluate(`${form}.querySelector('[data-event-back]').click()`);
  const scope = { kind: "personal" as const, id: project_id };
  const library = openPartitionLibraryDatabase(b.homeDirectory, project_id, GOALS_PLUGIN_ID);
  createContextLedger(library, { authorize: () => true }).commands.put({ actor_id: "assistant", scope }, { key: GOALS_PLUGIN_ID + ":goal.output.proposal:FIRST:fixture", type: "goal.output.proposal", cause: "这是验收时用的版本",
    source: { module: "plugins", plugin_id: GOALS_PLUGIN_ID, object_type: "goal", id: "FIRST", version: null, scope }, target: { module: "artifacts", id: "9e41426d-e76b-45fb-94d4-34ea215a1571", version: null, scope } });
  library.close();
  moved();
  await goals.waitFor("document.querySelector('[data-goal-deliverables-entry]')?.textContent === '交付物1 份待确认'");
  await goals.evaluate(`document.querySelector("${closure}").click()`);
  await goals.waitFor(`${form}.innerText.includes('这是验收时用的版本')`);
  await goals.evaluate(`${form}.querySelector('[data-event-back]').click()`);
  await b.evaluate("window.opened = []; document.addEventListener('molis:assistant-open', event => window.opened.push(event.detail))");
  await goals.click("[data-goal-conversation='w1']");
  await b.waitFor("window.opened.length");
  assert.deepEqual(await b.evaluate("[window.opened[0].work_id, window.opened[0].run_id]"), ["w1", "run-7"]);
  await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, b.sessionId);
  await b.setViewport(390, 844);
  await goals.waitFor("innerWidth <= 390");
  await goals.evaluate(`${section}.scrollIntoView({ block: "center" })`);
  await shot(b, "goal-390-dark");
});

test("120-3: a Goal the Assistant made and then changed lists that conversation as it goes, and opens it at the round that changed it last", { timeout: 150_000 }, async t => {
  const change = (capability_id: string, input: object) => ({ name: "change-capability", input: { capability_id, provider_id: GOALS_PLUGIN_ID, input } });
  let goal_id = "";
  const behavior: IssueModelBehavior = { script: [
    change("goals.create", { title: "办周六的露天放映", outcome: "放映办成", idempotency_key: "create" }), { text: "建好了。" },
    () => change("goals.note", { goal_id, body: "票价改成 60 元", idempotency_key: "note" }), { text: "记下了。" },
  ] };
  const page = await sendBrowser(t, true, ["goals"], behavior, chrome);
  assert.ok(page, "A dedicated Chrome is required");
  const { goals } = page;
  await page.navigate(() => page.command("Page.navigate", { url: `${page.origin}/projects/${page.projectId}/` }, page.sessionId));
  await page.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  const say = async (text: string, work_id?: string) => {
    const body = { text, scope: page.projectId, materials: [], ...(work_id ? { work_id } : {}) };
    const { work, run_id } = await page.evaluate<{ work: { work_id: string }; run_id: string }>(`fetch("/projects/${page.projectId}/api/assistant/send", { method: "POST", headers: molisWorkControlHeaders(), body: JSON.stringify({ ...${JSON.stringify(body)}, request_id: crypto.randomUUID() }) }).then(answer => answer.json())`);
    await waitWork(page, work.work_id, view => view.reviews.some(review => review.run_id === run_id));
    return { work: work.work_id, run: run_id };
  };
  const approve = async (work: string, run: string) => {
    await openWork(page, work);
    await page.click(`[data-round="${run}"] > [data-review] [data-assistant-decision="approve"]`);
    const view = await waitWork(page, work, one => one.work.state === "completed");
    await foldConversation(page);
    return view;
  };
  const first = await say("帮我建一个周六露天放映的目标");
  goal_id = (await approve(first.work, first.run)).rounds[0]!.made!.find(item => item.subject.kind === "goal")!.subject.id;
  await page.click(`[data-work-surface-open="${GOALS_PLUGIN_ID}"]`);
  await goals.clientReady();
  await goals.click(`.tree-node[data-select-goal="${goal_id}"]`);
  const row = `document.querySelector('[data-goal-conversations] [data-goal-conversation="${first.work}"]')`;
  const stands = (run: string, word: string) => goals.waitFor(`${row}?.checkVisibility() && ${row}.dataset.run === ${JSON.stringify(run)} && ${row}.innerText.includes(${JSON.stringify(word)})`, 20_000);
  await stands(first.run, "本轮结束");
  // It goes on while the Goal is on show: no reload, and nobody told the page but the platform.
  const second = await say("记一条：票价改成 60 元", first.work);
  await stands(first.run, "等你决定");
  await approve(second.work, second.run);
  await stands(second.run, "本轮结束");
  await goals.click(`[data-goal-conversation="${first.work}"]`);
  await page.waitFor(`document.querySelector('[data-assistant-head]')?.dataset.about === '${first.work}'`, 15_000);
  await page.waitFor(`(() => { const round = document.querySelector('[data-round="${second.run}"]')?.getBoundingClientRect(), thread = document.querySelector('[data-assistant-thread]').getBoundingClientRect(); return round && round.top >= thread.top - 1 && round.top < thread.bottom; })()`, 15_000);
});
