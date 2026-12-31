import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { AssistantDispatch } from "../horizontal/assistant/dist/assistant-dispatch.js";
import { bench, HAND, until, type Call, type Reply } from "./fixtures/assistant-bench.js";

// 「完成条件」 (117-2, decision 129): one line the person may write. The conversation keeps it, its board says how far it is, and the Assistant
// goes on until it is reached, whoever does the steps.

const WORDS = "登录页的按钮是蓝色的\n首页的字号改大";
const at = (said: string) => ({ board: /Conversation board: ([\w-]+)/u.exec(said)![1]!, version: Number([...said.matchAll(/at version (\d+)/gu)].at(-1)?.[1] ?? 0) });
const plan = (...titles: string[]) => (): Call => ({ name: "board-plan", input: { nodes: titles.map(title => ({ id: title, title, dependsOn: [] })) } });
const report = (node: string, state: string) => (said: string): Call => ({ name: "board-report", input: { ...at(said), node, state, note: "核对过" } });
const board = async (b: Awaited<ReturnType<typeof bench>>, id: string) => b.adapter.conversationBoard!.read({ runtime_id: "prologue", session_id: b.store.get("web-user", id).session_id! });
const standing = async (b: Awaited<ReturnType<typeof bench>>, id: string) => { const { description: _words, open, ...rest } = (await board(b, id)).done_when!; return { ...rest, open: open.length }; };

test("written before the first message, it goes with the conversation; the last thing left is a plugin's, and it is reached once the Assistant looked at what came back", { timeout: 90_000 }, async t => {
  const told: string[] = [], seen: unknown[] = [], held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let id = "";
  const b = await bench(t, { assistant: [said => { told.push(said); return plan("改字号")(); }, report("改字号", "running"), report("改字号", "succeeded"), async () => { seen.push(await standing(b, b.store.list("web-user")[0]!.work_id)); return HAND; }, () => "字号改好了，按钮交给它了，在等它。",
    async said => { told.push(said); seen.push(await standing(b, id)); return plan("核对结果")(); }, report("核对结果", "running"), report("核对结果", "succeeded"), () => "都办到了：按钮蓝了，字号大了。"], maker: [async () => { await held.promise; return "蓝色好了。"; }] });
  id = await b.send("把这两处改了", { done_when: `  ${WORDS}  ` });
  await b.allow(id);
  await b.ended(id, 1);
  held.resolve();
  const view = await b.ended(id, 2);
  assert.equal(view.done_when, WORDS, "as they typed it");
  assert.equal(b.store.get("web-user", id).done_when, undefined, "the conversation keeps it, and nothing else does");
  assert.match(told[0]!, /登录页的按钮是蓝色的\\+n首页的字号改大/u);
  assert.match(told[1]!, /state\\+":\\+"unchecked\\+",\\+"done\\+":2,\\+"total\\+":2/u, "with the part back, the round knows all of it is there and is still to be looked at");
  assert.deepEqual(seen, [{ state: "unchecked", done: 1, total: 1, open: 0, stopped: 0 }, { state: "unchecked", done: 2, total: 2, open: 0, stopped: 0 }], "neither between two steps nor as the part came back is it said to be reached");
  assert.deepEqual(await standing(b, id), { state: "met", done: 3, total: 3, open: 0, stopped: 0 });
});

test("what a plugin brought falls short of the person's words: it is not reached, however finished the part says it is", { timeout: 90_000 }, async t => {
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", plan("核对结果"), report("核对结果", "running"), report("核对结果", "blocked"), () => "按钮还是灰的，要你定改哪个文件。"], maker: [() => "蓝色好了。"] });
  const id = await b.send("把按钮改成蓝色", { done_when: "按钮是蓝色的" });
  await b.allow(id);
  await b.ended(id, 2);
  assert.deepEqual(await standing(b, id), { state: "open", done: 1, total: 2, open: 1, stopped: 0 });
});

test("the Assistant is held to that look, and once it is reached a word of thanks takes nothing back", { timeout: 90_000 }, async t => {
  const pressed: string[] = [], seen: unknown[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "它说好了。", said => { pressed.push(said); return plan("核对结果")(); }, report("核对结果", "running"), report("核对结果", "succeeded"), () => "核对过了，是蓝色。",
    async () => { seen.push((await standing(b, id)).state); return "不客气。"; }], maker: [() => "蓝色好了。"] });
  const id = await b.send("把按钮改成蓝色", { done_when: "按钮是蓝色的" });
  await b.allow(id);
  await b.ended(id, 2);
  assert.match(pressed[0]!, /Not done yet\. The objective still needs: .*in a step of its own/u);
  assert.equal((await standing(b, id)).state, "met");
  await b.say("谢谢", id);
  await b.ended(id, 3);
  assert.deepEqual([seen, (await standing(b, id)).state], [["met"], "met"]);
});

test("written when everything was already done, nothing of it counts yet: the look at it is what reaches it", { timeout: 90_000 }, async t => {
  const b = await bench(t, { assistant: [plan("改字号"), report("改字号", "running"), report("改字号", "succeeded"), () => "改好了。",
    said => { assert.match(said, /total\\+":0/u); return plan("对照完成条件")(); }, report("对照完成条件", "running"), report("对照完成条件", "succeeded"), () => "对过了，字号大了。"], maker: [] });
  const id = await b.say("把字号改大");
  await b.ended(id, 1);
  assert.equal((await b.read(id)).done_when, "", "none written, and one may be");
  await b.service.dispatcher.setDoneWhen(id, "首页的字号改大");
  assert.deepEqual(await standing(b, id), { state: "open", done: 0, total: 0, open: 0, stopped: 0 });
  // As the page has it looked at: the person's own act, in the page's words.
  await b.service.send({ work_id: id, request_id: randomUUID(), text: "对照看一眼", written_by: "page", board_go_on: true } as never, { own_act: true } as never);
  await b.ended(id, 2);
  assert.deepEqual(await standing(b, id), { state: "met", done: 1, total: 1, open: 0, stopped: 0 });
  await b.service.dispatcher.setDoneWhen(id, "   ");
  assert.deepEqual([(await b.read(id)).done_when, (await board(b, id)).done_when], ["", undefined], "left empty, there is none");
});

test("a part that failed and was done another way does not keep it open once the Assistant puts it down", { timeout: 90_000 }, async t => {
  const pressed: string[] = [];
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", plan("自己改按钮"), report("自己改按钮", "running"), report("自己改按钮", "succeeded"), () => "我自己改好了。",
    said => { pressed.push(said); return { name: "board-revise", input: { ...at(said), node: /\b(p-[0-9a-f]{8}-[0-9a-f]{3})\b/u.exec(said)![1]!, change: "abandon", note: "我自己改好了" } }; }, () => "按钮蓝了。"],
    maker: Array.from({ length: 20 }, () => () => { throw new Error("The model is away"); }) });
  const id = await b.send("把按钮改成蓝色", { done_when: "按钮是蓝色的" });
  await b.allow(id);
  await b.ended(id, 2);
  assert.match(pressed[0]!, /Not done yet\. The objective still needs: every open step/u, "its failure still stands in the way until then");
  assert.deepEqual(await standing(b, id), { state: "met", done: 1, total: 1, open: 0, stopped: 0 });
});

test("a step that waited for the one put down is gone on with once the Assistant says what it waits for now", { timeout: 90_000 }, async t => {
  const pressed: string[] = [], revise = (input: object) => (said: string): Call => ({ name: "board-revise", input: { ...at(said), ...input } });
  const b = await bench(t, { assistant: [() => ({ name: "board-plan", input: { nodes: [{ id: "量尺寸", title: "量尺寸", dependsOn: [] }, { id: "下单", title: "下单", dependsOn: ["量尺寸"] }] } }), report("量尺寸", "running"), report("量尺寸", "failed"),
    plan("问尺寸"), report("问尺寸", "running"), report("问尺寸", "succeeded"), revise({ node: "量尺寸", change: "abandon", note: "问到了" }), () => "尺寸问到了。",
    said => { pressed.push(said); return revise({ node: "下单", change: "depends-on", dependsOn: ["问尺寸"] })(said); }, report("下单", "running"), report("下单", "succeeded"), () => "单也下了。"], maker: [] });
  const id = await b.send("量好尺寸再下单", { done_when: "单下好了" });
  await b.ended(id, 1);
  assert.match(pressed[0]!, /Not done yet\. The objective still needs/u, "it does not end there without a word");
  assert.deepEqual(await standing(b, id), { state: "met", done: 2, total: 2, open: 0, stopped: 0 });
});

test("a part the person takes back is not waited for, and the board says it was left out", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), b = await bench(t, { assistant: [plan("改字号"), () => HAND, report("改字号", "running"), report("改字号", "succeeded"), () => "字号改好了，在等按钮。", () => "除了你停掉的按钮，都办到了。"], maker: [async () => { await held.promise; return "好了。"; }] });
  t.after(() => held.resolve());
  const id = await b.send("把这两处改了", { done_when: WORDS });
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part");
  await until(async () => (await b.read(id)).work.state !== "running" && (await standing(b, id)).done === 1, "its own step");
  assert.deepEqual(await standing(b, id), { state: "open", done: 1, total: 2, open: 1, stopped: 0 });
  await b.service.takeBack(work_id, { subtask: (await b.service.workSubtasks.conversation(work_id)).binding!, request_id: randomUUID() });
  await until(async () => (await standing(b, id)).state === "met", "it to be reached");
  assert.deepEqual(await standing(b, id), { state: "met", done: 1, total: 1, open: 0, stopped: 1 });
});

for (const how of ["stopped", "taken back"] as const) test(`a sub-task of the Assistant's own the person has ${how} is left out and said so, and what waited for it is theirs to say`, { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), pressed: string[] = [];
  const mine: Reply[] = [() => ({ name: HAND.name, input: { title: "按钮", brief: "蓝色。", acceptance: "按钮是蓝色的" } }), said => ({ name: "board-read", input: { board: at(said).board } }),
    said => ({ name: "board-plan", input: { nodes: [{ id: "发布", title: "发布", dependsOn: [/p-[0-9a-f]{8}-[0-9a-f]{3}/u.exec(said)![0]] }] } }), () => "在等按钮。",
    plan("改字号"), report("改字号", "running"), report("改字号", "succeeded"), () => "字号好了。还要发布吗？", said => { pressed.push(said); return "还要发布吗？"; }];
  // Both answer from here, and only the one that handed it out has done so.
  let first = true;
  const turn: Reply = async said => { if (first || said.includes(HAND.name)) { first = false; return mine.shift()!(said); } await held.promise; return "好了。"; };
  const b = await bench(t, { assistant: Array.from({ length: 12 }, () => turn), maker: Array.from({ length: 3 }, () => turn) });
  t.after(() => held.resolve());
  const id = await b.send("按钮改蓝再发布", { done_when: "都发出去" });
  const { work_id } = await until(() => b.part(id), "the part");
  await b.ended(id, 1);
  await until(async () => (await b.part(id))!.state === "running", "it to run");
  const subtask = (await b.service.workSubtasks.conversation(work_id)).binding!;
  if (how === "stopped") await b.service.control(work_id, { kind: "stop", subtask, request_id: randomUUID() } as never); else await b.service.takeBack(work_id, { subtask, request_id: randomUUID() });
  await until(async () => (await standing(b, id)).stopped === 1, "it to be left out");
  await b.say("顺便把字号改大", id);
  await b.ended(id, 2);
  assert.deepEqual([await standing(b, id), pressed.length], [{ state: "open", done: 1, total: 2, open: 1, stopped: 1 }, 0]);
});

test("a sub-task the Assistant stops itself is no stop of the person's: nothing is said of one, and it goes on with what waited for it", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(), pressed: string[] = [], part = (said: string) => /p-[0-9a-f]{8}-[0-9a-f]{3}/u.exec(said)![0];
  let work = "", step = "";
  const mine: Reply[] = [() => ({ name: HAND.name, input: { title: "按钮", brief: "蓝色。", acceptance: "按钮是蓝色的" } }), said => ({ name: "board-read", input: { board: at(said).board } }),
    said => ({ name: "board-plan", input: { nodes: [{ id: "发布", title: "发布", dependsOn: [step = part(said)] }] } }),
    async () => { await until(async () => (await b.part(id))?.state === "running", "it to run"); return { name: "stop-delegated-work", input: { work_id: work = (await b.part(id))!.work_id } }; },
    () => "先停了按钮。", said => { pressed.push(said); return { name: "board-revise", input: { ...at(said), node: "发布", change: "depends-on", dependsOn: [] } }; },
    report("发布", "running"), report("发布", "succeeded"), () => "发布了。"];
  let first = true;
  const turn: Reply = async said => { if (first || said.includes(HAND.name)) { first = false; return mine.shift()!(said); } await held.promise; return "好了。"; };
  const b = await bench(t, { assistant: Array.from({ length: 12 }, () => turn), maker: Array.from({ length: 3 }, () => turn) });
  t.after(() => held.resolve());
  const id = await b.send("按钮改蓝再发布", { done_when: "发布出去" });
  await b.ended(id, 1);
  assert.equal(pressed.length, 1, "it is held to what it can go on with now");
  assert.deepEqual([(await board(b, id)).tasks.find(task => task.id === step)?.state, b.store.get("web-user", work).continuation_hold], ["skipped", undefined]);
  assert.deepEqual(await standing(b, id), { state: "met", done: 1, total: 1, open: 0, stopped: 0 });
});

test("only a new conversation takes it with a message, and a part of another one keeps none", { timeout: 90_000 }, async t => {
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "好了。"], maker: [() => "蓝色好了。"] });
  const id = await b.say("把按钮改成蓝色");
  await b.allow(id);
  const { work_id } = await until(() => b.part(id), "the part");
  await b.ended(id, 2);
  await assert.rejects(b.send("再改", { work_id: id, done_when: "按钮是蓝色的" }), { text_key: "common.error.invalid" });
  await assert.rejects(b.service.dispatcher.setDoneWhen(work_id, "按钮是蓝色的"), { text_key: "common.error.invalid" });
  assert.equal((await b.read(work_id)).done_when, undefined);
  // An archived one has no line to write on; restored, the words are there again.
  await b.service.dispatcher.setDoneWhen(id, "按钮是蓝色的");
  await b.service.archive(id, true);
  assert.equal((await b.read(id)).done_when, undefined);
  await assert.rejects(b.service.dispatcher.setDoneWhen(id, "按钮是红色的"), { text_key: "common.error.invalid" });
  await b.service.archive(id, false);
  assert.equal((await b.read(id)).done_when, "按钮是蓝色的");
});

test("setDoneWhen and setAskEachStep serialize with openSession so stale pre-session state never overwrites live session flags", async () => {
  let stored: {
    work_id: string; scope: { project_id: string }; project_ref: string; title: string; archived: boolean;
    executor: { kind: "assistant" }; session_id?: string; done_when?: string; ask_each_step?: true;
  } = { work_id: "w1", scope: { project_id: "proj" }, project_ref: "proj", title: "Test", archived: false, executor: { kind: "assistant" }, done_when: "旧条件", ask_each_step: true };

  let liveGoal: string | undefined;
  let livePause: "auto" | "ask_before_next_step" = "auto";
  const createGate = Promise.withResolvers<void>();
  const flushEntered = Promise.withResolvers<void>();
  const flushGate = Promise.withResolvers<void>();
  let firstPause = true;

  const conversation = {
    read: async () => ({ goal: liveGoal ? { description: liveGoal, with_open_steps: true as const } : undefined, step_pause_mode: livePause }),
    setGoal: async (_ref: unknown, goal: { description: string }) => { liveGoal = goal.description; },
    closeGoal: async () => { liveGoal = undefined; },
    setStepPause: async (_ref: unknown, mode: "auto" | "ask_before_next_step") => {
      if (firstPause) { firstPause = false; flushEntered.resolve(); await flushGate.promise; }
      livePause = mode;
    },
  };
  const host = {
    createSession: async () => { await createGate.promise; return { session_id: "s1" }; },
    adapter: () => ({ conversation }),
  };
  const store = {
    get: () => ({ ...stored }),
    update: (_actor: string, _id: string, _rev: unknown, patch: Partial<typeof stored>) => { stored = { ...stored, ...patch }; return { ...stored }; },
  };
  const dispatcher = new AssistantDispatch(
    store as never,
    { host: async () => host, authority: async () => ({}) } as never,
    "user",
    () => new Date(),
    new Map(),
    new Map(),
    {} as never,
  );

  // Start openSession (via prepareDelegation) while pre-session flags exist; mutate done_when during createSession
  // and flip both flags while openSession is flushing onto the live session.
  const opening = dispatcher.prepareDelegation(stored as never, () => undefined);
  await dispatcher.setDoneWhen("w1", "创建期间的新条件");
  assert.equal(stored.done_when, "创建期间的新条件");
  createGate.resolve();
  await flushEntered.promise;

  // Concurrent updates arrive while openSession is flushing pre-session flags: they must run after the flush and win.
  const toggleOff = dispatcher.setAskEachStep("w1", false);
  const clearGoal = dispatcher.setDoneWhen("w1", "");
  flushGate.resolve();
  await Promise.all([opening, toggleOff, clearGoal]);

  assert.equal(stored.session_id, "s1");
  assert.equal(stored.done_when, undefined, "pre-session done_when slot must be cleared once session exists");
  assert.equal(stored.ask_each_step, undefined, "pre-session ask_each_step slot must be cleared once session exists");
  assert.equal(livePause, "auto", "latest concurrent setAskEachStep(false) must not be overwritten by pre-session flush");
  assert.equal(liveGoal, undefined, "latest concurrent setDoneWhen('') must close goal and not be overwritten by stale pre-session goal");
});
