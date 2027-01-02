import { codingWithChild } from "./fixtures/coding-child.js";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { DEFAULT_AGENT_EXECUTION_REMINDERS } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { AgentHost, AgentReviewQueue, COORDINATION_PROMPTS, createPrologueNodeAdapter, modelDispatch, savedAgentHistoryView } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunRef, AgentSessionRef, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { declaredPrompts, resolvedPrompt } from "./fixtures/agent-prompts.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { roundOpening } from "./fixtures/round-parts.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));

type Adapter = Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
type Call = { name: string; input: Record<string, unknown> };
/** What the model sees and answers: a tool call, or the round's reply. */
type Turn = (seen: string, at: { board: string; version: number }) => Call | string | Promise<Call | string>;

const response = (answer: Call | string) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  const tool = typeof answer === "string" ? undefined : answer;
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + randomUUID(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

/** A conversation of some plugin with the board's tools, whose model answers from `script`, one entry per model call. */
async function conversation(t: TestContext, script: Turn[], manifest = codingAgentManifest) {
  const root = await mkdtemp(join(tmpdir(), "molis-conversation-state-")), home = await mkdtemp(join(tmpdir(), "molis-conversation-state-home-"));
  const seen: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = init.body, text = JSON.stringify(JSON.parse(body));
    seen.push(text);
    const at = [...text.matchAll(/board ([\w-]+) at version (\d+)/g)].sort((a, b) => Number(a[2]) - Number(b[2])).at(-1);
    // A round that has not touched its board yet knows only which one it is; it was made empty.
    const own = /Conversation board: ([\w-]+)/.exec(text)?.[1];
    const turn = script.shift();
    assert.ok(turn, "the model was asked more often than the script answers");
    return response(await turn(text, { board: at?.[1] ?? own ?? "", version: Number(at?.[2] ?? 0) }));
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "0f5d2b0e-6f0c-4c53-9c0b-7d2f5c0a4a11", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const at = { adapter: await open(), host: new AgentHost({ prompts, permissions: testPermissionService() }) };
  at.host.register(at.adapter);
  t.after(async () => { await at.adapter.close(); await Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]); });
  const session = await at.adapter.createSession({ ...owner, title: "志愿者提醒" });
  return { at, queue, session, seen, owner, script,
    async restart() {
      await at.adapter.close();
      at.adapter = await open();
      at.host = new AgentHost({ prompts, permissions: testPermissionService() });
      at.host.register(at.adapter);
    },
    start: async (task: string, where: AgentSessionRef = session, extra: object = {}, authority: object = {}) => (await at.host.start("prologue",
      { ...owner, session: where, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task, ...extra },
      { manifest, prompts: codingPrompts, authorizedDirectories: [root], ...authority })).ref };
}
const ended = (adapter: Adapter, run: AgentRunRef) => until(async () => {
  const view = await adapter.read(run);
  return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined;
});
const openTask = (id: string, title: string): Call => ({ name: "board-open", input: { id, title, onFailure: "block-for-human" } });
const take = (node: string): Call => ({ name: "board-open", input: { node } });
const report = (node: string, state: string, note: string): Turn => (_seen, at) => ({ name: "board-report", input: { ...at, node, state, note } });
const finish = (node: string): Turn => report(node, "succeeded", "核对过");
/** Steps the AI lists ahead of itself, without taking one up. */
const list = (nodes: ReadonlyArray<{ id: string; title: string; dependsOn?: string[] }>): Turn => (_seen, at) =>
  ({ name: "board-plan", input: { ...at, nodes: nodes.map(node => ({ dependsOn: [], ...node })) } });
const states = async (adapter: Adapter, session: AgentSessionRef) =>
  Object.fromEntries((await adapter.conversationBoard!.read(session)).tasks.map(task => [task.id, task.state]));

test("2A-2 with no goal set, the AI works its own list to the end instead of stopping at a half-way reply", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    list([{ id: "draft", title: "写提醒" }, { id: "send", title: "发出去", dependsOn: ["draft"] }]), () => "我先列了两步。",
    () => take("draft"), finish("draft"), () => "写好了，接下来发。", () => take("send"), finish("send"), () => "都发好了。",
  ]);
  const { adapter } = c.at;
  const done = await ended(adapter, await c.start("把提醒写好发出去"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.deepEqual(await states(adapter, c.session), { draft: "done", send: "done" });
  assert.match(c.seen[2]!, /Not done yet\. The objective still needs: your own steps/, "it is told what is still open");
  assert.equal((await adapter.conversation!.read(c.session)).goal, undefined, "nobody set a goal, so none is shown");
  assert.deepEqual(done.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text), ["我先列了两步。", "写好了，接下来发。", "都发好了。"]);
});

test("2A-2 a round that lists nothing ends with its reply, and a step waiting for the person lets the round end", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [() => "你好。", () => openTask("ask", "定发送名单"), report("ask", "blocked", "要你定名单"), () => "等你定名单。",
    () => take("ask"), finish("ask"), () => "名单记下了。"]);
  const { adapter } = c.at;
  assert.equal((await ended(adapter, await c.start("你好"))).phase, "completed");
  assert.equal(c.seen.length, 1, "a plain answer is one model call");
  assert.equal((await ended(adapter, await c.start("开始吧"))).phase, "completed");
  assert.equal(c.seen.length, 4);
  assert.deepEqual(await states(adapter, c.session), { ask: "waiting" });
  // Answered, the same step is taken up again: no second one is opened beside it.
  assert.equal((await ended(adapter, await c.start("就发给上次那批人"))).phase, "completed");
  assert.deepEqual(await states(adapter, c.session), { ask: "done" });
});

test("2A-2 a step that waits for the person ends the round though another could be done, and each one answered is taken up again", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    list([{ id: "names", title: "定名单" }, { id: "tone", title: "定语气" }]), () => take("names"), report("names", "blocked", "要你定名单"), () => "等你定名单。",
    () => take("tone"), report("tone", "blocked", "要你定语气"), () => "语气也要你定。",
    () => take("names"), finish("names"), () => take("tone"), finish("tone"), () => "都定好了。",
  ]);
  const { adapter } = c.at;
  // The board lets a round that holds a blocked step take up no other one, so pressing it on would only be refused.
  assert.equal((await ended(adapter, await c.start("开始吧"))).phase, "completed");
  assert.deepEqual([c.seen.length, await states(adapter, c.session)], [4, { names: "waiting", tone: "queued" }]);
  assert.equal((await ended(adapter, await c.start("先看语气"))).phase, "completed");
  assert.deepEqual([c.seen.length, await states(adapter, c.session)], [7, { names: "waiting", tone: "waiting" }]);
  const done = await ended(adapter, await c.start("名单用上次的，语气轻松一点"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.deepEqual(await states(adapter, c.session), { names: "done", tone: "done" });
});

test("2A-2 what the person says to a conversation that waits is read once: as the wait starts, during the last reply, or left for the next turn", { timeout: 60_000 }, async t => {
  const starting = Promise.withResolvers<void>(), waits = Promise.withResolvers<void>(), replying = Promise.withResolvers<void>(), sent = Promise.withResolvers<void>();
  const c = await conversation(t, [
    () => openTask("cmd", "跑命令"), () => ({ name: "start-command", input: { executable: "sh", argv: ["-c", "sleep 30"] } }),
    async seen => { starting.resolve(); await waits.promise; return { name: "await-commands", input: { handles: [seen.match(/started (\S+) in the background/)![1]], park: true, reason: "等命令" } }; },
    async () => { replying.resolve(); await sent.promise; return "在等命令。"; }, () => "好，换一种做法。", () => "还在等。", () => "嗯。",
  ]);
  const { adapter } = c.at, run = await c.start("开始吧"), say = (key: string, text: string, more: object = {}) => adapter.inputs!.send(run, { text, key, ...more });
  const heard = (view: { turns: readonly { text: string; steer?: { state: string } }[] }) => view.turns.flatMap(turn => turn.steer ? [[turn.text, turn.steer.state]] : []);
  await until(async () => { for (const review of c.queue.list("project", "pending")) await c.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }); return c.seen.length >= 3; });
  await starting.promise;
  await say("table", "结果用表格"); waits.resolve();
  await replying.promise;
  await say("instead", "别等了，换一种做法"); await say("tell", "做完告诉我", { mode: "after-run" }); sent.resolve();
  const done = await ended(adapter, run);
  assert.deepEqual([done.phase, c.seen.length], ["completed", 5], done.stop_reason);
  assert.deepEqual(heard(done), [["结果用表格", "read"], ["别等了，换一种做法", "read"]]);
  // The command still runs: a round that starts meanwhile is not pressed either, and hands nothing on to the one after it.
  assert.deepEqual(heard(await ended(adapter, await c.start("到哪了", c.session, { queued: "carry" }))), [["做完告诉我", "read"]]);
  assert.deepEqual(heard(await ended(adapter, await c.start("好", c.session, { queued: "carry" }))), []);
});

test("2A-2 a question asked after the person stopped the work is answered without taking the work up again", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>();
  const c = await conversation(t, [
    list([{ id: "draft", title: "写提醒" }, { id: "print", title: "打印" }]), () => take("draft"),
    async () => { reached.resolve(); return new Promise<never>(() => {}); },
    () => "刚写到一半。",
    // A small thing asked for beside it is a step of its own, and is all this round is kept to.
    () => openTask("typo", "改错别字"), finish("typo"), () => "错别字改好了。",
    // Taken up again at the person's word, the whole list counts again.
    () => take("print"), finish("print"), () => "打印好了。", () => take("draft"), finish("draft"), () => "都好了。",
  ]);
  const { adapter } = c.at, run = await c.start("开始吧");
  await reached.promise;
  await adapter.control(run, { kind: "stop" });
  assert.equal((await ended(adapter, run)).phase, "stopped");
  assert.equal((await ended(adapter, await c.start("刚才做到哪了？"))).phase, "completed");
  assert.equal(c.seen.length, 4, "the round was not sent back to the stopped work");
  assert.equal((await ended(adapter, await c.start("先改个错别字"))).phase, "completed");
  assert.equal(c.seen.length, 7, "nor was the one that did something else");
  const done = await ended(adapter, await c.start("接着做吧"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.deepEqual(await states(adapter, c.session), { draft: "done", print: "done", typo: "done" });
});

test("2A-2 replies that move nothing forward stop the round with its reason, and the next round starts afresh", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    () => openTask("draft", "写提醒"), () => "快好了。", () => "马上就好。", () => "再等等。", () => "还差一点。",
    () => take("draft"), () => "这次能写完。", finish("draft"), () => "写好了。",
  ]);
  const { adapter } = c.at;
  const stuck = await ended(adapter, await c.start("写提醒"));
  assert.deepEqual([stuck.phase, stuck.stop_category], ["failed", "no-progress"]);
  assert.equal(c.seen.length, 5, "opening the step was progress; the three replies after it were not");
  assert.equal(stuck.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "还差一点。", "its last words stay");
  const done = await ended(adapter, await c.start("换一种写法"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.deepEqual(await states(adapter, c.session), { draft: "done" });
});

test("2A-2 the file a round writes for a step does not make its own report on that step stale", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [() => openTask("note", "写便条"), () => ({ name: "write", input: { path: "note.txt", text: "明天见" } }), finish("note"), () => "写好了。", () => "便条不用跑什么，写好了。"]);
  const run = await c.start("写张便条");
  await until(async () => { for (const review of c.queue.list("project", "pending")) await c.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }); return c.seen.length >= 3; });
  const done = await ended(c.at.adapter, run);
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.deepEqual([c.seen.length, await states(c.at.adapter, c.session)], [5, { note: "done" }], "reported once, with the version it read before it wrote; then asked once about the file nothing looked at (115-7)");
});

test("2A-2 a round has no turn limit unless its caller gives one", { timeout: 60_000 }, async t => {
  const look: Turn = (_seen, at) => ({ name: "board-read", input: { board: at.board } });
  const c = await conversation(t, [() => openTask("draft", "写提醒"), ...Array.from({ length: 24 }, () => look), finish("draft"), () => "写好了。"]);
  const done = await ended(c.at.adapter, await c.start("写提醒"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(done.frozen.budget, null);
  assert.equal(c.seen.length, 27, "past the 20 the runtime would stop at by itself");
});

test("2A-2 a goal that stalled is taken up again when the person goes on", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    () => openTask("draft", "写提醒"), () => "快好了。", () => "马上就好。", () => "再等等。", () => "还差一点。",
    () => take("draft"), finish("draft"), () => "写好了。",
  ]);
  const { adapter } = c.at, goal = () => adapter.conversation!.read(c.session).then(state => state.goal?.state);
  await adapter.conversation!.setGoal(c.session, { description: "写好提醒" });
  assert.equal((await ended(adapter, await c.start("开始吧"))).stop_category, "no-progress");
  assert.equal(await goal(), "stalled");
  const done = await ended(adapter, await c.start("接着写"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.match(c.seen[5]!, /The person set a goal for this conversation/);
  assert.equal(await goal(), "met");
});

test("a goal keeps the round going until the tasks opened for it are finished, whatever the model says and whatever else is on the board", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    // A task from before the goal stays unfinished: it must not hold the goal back.
    () => openTask("old", "以前没做完的事"), report("old", "blocked", "本人说先放着"), () => "先放着。",
    () => openTask("draft", "写提醒"), () => "已经全部完成！", finish("draft"), () => "写好了。",
  ]);
  await ended(c.at.adapter, await c.start("先开个头"));
  await c.at.adapter.conversation!.setGoal(c.session, { description: "  写好志愿者提醒\n发给全部人  " });
  assert.deepEqual((await c.at.adapter.conversation!.read(c.session)).goal, { description: "  写好志愿者提醒\n发给全部人  ", state: "open" });

  const done = await ended(c.at.adapter, await c.start("开始吧"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.match(c.seen[3]!, /写好志愿者提醒\\+n发给全部人/, "the round is told the goal in the person's words");
  assert.match(c.seen[5]!, /Not done yet/, "saying it is finished does not end the round while its task is open");
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal?.state, "met");
  assert.equal((await c.at.adapter.conversationBoard!.read(c.session)).tasks.find(task => task.id === "old")?.state, "waiting");
});

test("tasks that wait for the person let the round end while the goal stays open, and ending the conversation puts it down", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    () => openTask("ask", "定发送名单"), (_seen, at) => ({ name: "board-report", input: { ...at, node: "ask", state: "blocked", note: "要你定名单" } }), () => "等你定名单。",
  ]);
  await c.at.adapter.conversation!.setGoal(c.session, { description: "发出提醒" });
  const done = await ended(c.at.adapter, await c.start("开始吧"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal?.state, "open");
  // Ending the conversation puts the goal down with its tasks.
  await c.at.adapter.sessionLifecycle!.end(c.session);
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal, undefined);
});

/** What the conversation's board says of a goal the whole board measures, without its words. */
const standing = async (adapter: Adapter, session: AgentSessionRef) => { const { description: _words, ...goal } = (await adapter.conversationBoard!.read(session)).done_when!; return goal; };

test("a goal of the whole board counts what was open when it was written and what is added later, keeps its place in other words, and stays once reached", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    () => openTask("old", "早做完的"), finish("old"), () => openTask("ask", "定名单"), report("ask", "blocked", "要你定名单"), () => "等你定名单。",
    () => take("ask"), finish("ask"), () => "都好了！", () => openTask("send", "发出去"), finish("send"), () => "名单定了，也发出去了。",
    () => "不客气。",
    () => openTask("thanks", "写致谢"), () => "写好了！", finish("thanks"), () => "致谢也写好了。",
  ]);
  const { adapter } = c.at, words = "  名单定好\n提醒发给全部人  ";
  await ended(adapter, await c.start("先开个头"));
  await adapter.conversation!.setGoal(c.session, { description: words, with_open_steps: true });
  assert.deepEqual((await adapter.conversationBoard!.read(c.session)).done_when, { description: words, state: "open", done: 0, total: 1, open: ["ask"], stopped: 0 }, "what had ended before does not count, what was open does");
  const done = await ended(adapter, await c.start("名单用上次的"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.match(c.seen[5]!, /名单定好\\+n提醒发给全部人/, "the round is told it in the person's words");
  assert.deepEqual(await standing(adapter, c.session), { state: "met", done: 1, total: 1, open: [], stopped: 0 });
  assert.equal(c.seen.length, 8, "with every counted step done the round may end");
  // Written anew once reached, it starts from here. In other words while it is open, it goes on from where it stands.
  await adapter.conversation!.setGoal(c.session, { description: "提醒发出去", with_open_steps: true });
  assert.deepEqual(await standing(adapter, c.session), { state: "open", done: 0, total: 0, open: [], stopped: 0 });
  await ended(adapter, await c.start("看看还缺什么"));
  assert.match(c.seen[8]!, /total\\+":0,/, "it is told nothing on the board counts yet");
  assert.deepEqual(await standing(adapter, c.session), { state: "met", done: 1, total: 1, open: [], stopped: 0 });
  // Reached, it stays and presses nothing until a round adds to it.
  await ended(adapter, await c.start("谢谢"));
  assert.match(c.seen[11]!, /state\\+":\\+"met/);
  await ended(adapter, await c.start("再写一段致谢"));
  assert.match(c.seen[14]!, /Not done yet\. The objective still needs: every open step/);
  assert.deepEqual([c.script.length, await standing(adapter, c.session)], [0, { state: "met", done: 2, total: 2, open: [], stopped: 0 }]);
  await adapter.sessionLifecycle!.end(c.session);
  await adapter.sessionLifecycle!.unarchive(c.session);
  assert.equal((await adapter.conversation!.read(c.session)).goal?.description, "提醒发出去", "ending the conversation does not take their words away");
});

test("a goal of the whole board: ending the conversation with steps still to do does not leave it reached by the ones already done", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    list([{ id: "draft", title: "写提醒" }, { id: "print", title: "打印" }, { id: "post", title: "贴出去" }]), () => take("draft"), finish("draft"),
    () => take("print"), report("print", "blocked", "打印机要你开"), report("post", "blocked", "等打印"), () => "等你开打印机。",
    () => openTask("rest", "打印并贴出去"), finish("rest"), () => "都贴好了。",
  ]);
  const { adapter } = c.at;
  await adapter.conversation!.setGoal(c.session, { description: "提醒贴在门口", with_open_steps: true });
  await ended(adapter, await c.start("开始吧"));
  assert.deepEqual(await standing(adapter, c.session), { state: "open", done: 1, total: 3, open: ["print", "post"], stopped: 0 });
  // A page has the board open meanwhile: what it reads across the archive stands, and is no failure.
  const failures: unknown[] = [];
  t.after(adapter.conversationBoard!.observe(c.session, () => {}, error => { failures.push(error); }));
  await adapter.sessionLifecycle!.archive(c.session);
  await adapter.sessionLifecycle!.unarchive(c.session);
  assert.deepEqual(await standing(adapter, c.session), { state: "open", done: 0, total: 0, open: [], stopped: 0 }, "what was left was cancelled with the conversation, not done");
  await ended(adapter, await c.start("接着做"));
  assert.match(c.seen[7]!, /state\\+":\\+"open/);
  assert.deepEqual([c.script.length, await standing(adapter, c.session)], [0, { state: "met", done: 1, total: 1, open: [], stopped: 0 }]);
  // Nothing was left this time: what is reached stays reached.
  await adapter.sessionLifecycle!.end(c.session);
  await adapter.sessionLifecycle!.unarchive(c.session);
  assert.deepEqual(await standing(adapter, c.session), { state: "met", done: 1, total: 1, open: [], stopped: 0 });
  assert.deepEqual(failures, []);
});

test("a session read across its archive is read once more as it stands, and one that takes no reading refuses", async () => {
  const { readAsItStands } = await import("../horizontal/agent-host/dist/adapters/prologue-session-index.js");
  const refused = Object.assign(new Error("changed while read"), { code: "SESSION_NOT_ACTIVE" }), other = Object.assign(new Error("broken"), { code: "OTHER" });
  let reads = 0;
  assert.equal(await readAsItStands(async () => { if (!reads++) throw refused; return "kept"; }), "kept");
  assert.equal(reads, 2);
  reads = 0;
  await assert.rejects(readAsItStands(async () => { reads++; throw refused; }), refused);
  assert.equal(reads, 2, "asked twice, not for ever");
  reads = 0;
  await assert.rejects(readAsItStands(async () => { reads++; throw other; }), other);
  assert.equal(reads, 1, "any other failure is told at once");
});

test("a goal of the whole board: the person's own end of the last step reaches it at once, and a question after they stopped the work is only answered", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>();
  const c = await conversation(t, [
    list([{ id: "draft", title: "写提醒" }, { id: "print", title: "打印" }]), () => take("draft"), async () => { reached.resolve(); return new Promise<never>(() => {}); },
    () => "写到一半。",
    () => take("draft"), finish("draft"), () => take("print"), report("print", "blocked", "打印机要你开"), () => "等你开打印机。",
  ]);
  const { adapter } = c.at, views: string[] = [];
  await adapter.conversation!.setGoal(c.session, { description: "提醒打印出来", with_open_steps: true });
  const stop = adapter.conversationBoard!.observe(c.session, ({ done_when: goal }) => { views.push(`${goal?.state} ${goal?.done}/${goal?.total}`); }, error => { throw error; });
  t.after(stop);
  const run = await c.start("开始吧");
  await reached.promise;
  await adapter.control(run, { kind: "stop" });
  await ended(adapter, run);
  const text = "做到哪了？", original_input = { input_id: "asked", text, written_by: "person", occurred_at: new Date().toISOString(), install_id: "i" };
  assert.equal((await ended(adapter, await c.start(text, c.session, { original_input }, { original_input }))).phase, "completed");
  assert.equal(c.seen.length, 4, "not sent back to the stopped work");
  await ended(adapter, await c.start("接着做"));
  assert.deepEqual(await standing(adapter, c.session), { state: "open", done: 1, total: 2, open: ["print"], stopped: 0 });
  await adapter.collaboration!.revise(c.session.session_id, { kind: "assign", node: "print", to: "me" }, "user");
  await adapter.collaboration!.revise(c.session.session_id, { kind: "resolve", node: "print", state: "succeeded" }, "user");
  assert.deepEqual(await standing(adapter, c.session), { state: "met", done: 2, total: 2, open: [], stopped: 0 }, "no round had to look");
  await until(async () => views.at(-1) === "met 2/2");
  assert.equal(c.seen.length, 9);
});

test("a goal of the whole board that stalled says so until the next round takes it up, and one taken away is gone from the board", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [() => openTask("draft", "写提醒"), () => "快好了。", () => "马上就好。", () => "再等等。", () => "还差一点。", () => take("draft"), finish("draft"), () => "写好了。"]);
  const { adapter } = c.at;
  await adapter.conversation!.setGoal(c.session, { description: "提醒写好", with_open_steps: true });
  assert.equal((await ended(adapter, await c.start("写提醒"))).stop_category, "no-progress");
  assert.deepEqual(await standing(adapter, c.session), { state: "stalled", done: 0, total: 1, open: ["draft"], stopped: 0 });
  await ended(adapter, await c.start("换一种写法"));
  assert.equal((await standing(adapter, c.session)).state, "met");
  await adapter.conversation!.closeGoal(c.session);
  assert.equal((await adapter.conversationBoard!.read(c.session)).done_when, undefined);
});

test("words written, changed and taken away while a round runs reach that round, and it goes by them", { timeout: 60_000 }, async t => {
  const held = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], reached = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const c = await conversation(t, [
    list([{ id: "draft", title: "写提醒" }]), async (_seen, at) => { reached[0]!.resolve(); await held[0]!.promise; return { name: "board-read", input: { board: at.board } }; },
    async () => { reached[1]!.resolve(); await held[1]!.promise; return "先写到这里。"; }, () => "好的，不按那个来了。",
  ]);
  const { adapter } = c.at, run = await c.start("写提醒");
  await reached[0]!.promise;
  await adapter.conversation!.setGoal(c.session, { description: "提醒写好并打印", with_open_steps: true });
  assert.deepEqual(await standing(adapter, c.session), { state: "open", done: 0, total: 1, open: ["draft"], stopped: 0 });
  held[0]!.resolve();
  await reached[1]!.promise;
  assert.match(c.seen[2]!, /提醒写好并打印/, "told before its next reply");
  await adapter.conversation!.closeGoal(c.session);
  held[1]!.resolve();
  const done = await ended(adapter, run);
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.match(c.seen[3]!, /goal\\+":null/);
  assert.equal(c.seen.length, 4, "with the words gone, nothing holds it to them");
});

test("a plugin's own check is asked only once the goal's tasks are finished, and its answer decides", { timeout: 60_000 }, async t => {
  const asked: Array<{ reference: unknown; input: { goal: { description: string; set_at: string }; board: { tasks: unknown[] } } }> = [], answers = ["continue", "met"];
  const manifest = { ...codingAgentManifest, conversation: { done: { done_action: "fixture.verify-goal" } } };
  const c = await conversation(t, [
    () => openTask("draft", "写提醒"), () => "写完了。", finish("draft"), () => "好了。", () => "补上了电话。",
  ], manifest);
  const before = new Date().toISOString();
  await c.at.adapter.conversation!.setGoal(c.session, { description: "写好提醒，要有电话" });
  const after = new Date().toISOString();
  const actions = async () => ({ discover: async () => [], discoverOne: async () => undefined,
    invoke: async (reference: unknown, input: never) => { asked.push({ reference, input }); return { status: answers.shift() }; } });
  const done = await ended(c.at.adapter, await c.start("开始吧", c.session, {}, { actions }));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(asked.length, 2, "not asked while the task was open");
  assert.deepEqual(asked[0]!.reference, { capability_id: "fixture.verify-goal", provider_id: c.owner.plugin_id });
  const { set_at, ...goal } = asked[0]!.input.goal;
  assert.deepEqual(goal, { description: "写好提醒，要有电话" });
  assert.ok(before <= set_at && set_at <= after, "what was there before it was set does not reach it");
  assert.equal(asked[0]!.input.board.tasks.length, 1);
  assert.deepEqual(done.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text), ["写完了。", "好了。", "补上了电话。"], "each reply stands by itself");
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal?.state, "met");
});

const plan = { source: { version_uuid: randomUUID() }, title: "写志愿者提醒",
  steps: [{ id: "step-1", title: "写提醒", acceptance: "提醒写好" }, { id: "step-2", title: "发出去", acceptance: "发给全部志愿者" }] };
const withPlan = { execution_plan: plan, text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] };

test("2A-2 a confirmed plan is worked to its end in the round that executes it, and another round leaves it to the person", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>();
  const c = await conversation(t, [
    () => take("plan-1.step-1"), finish("plan-1.step-1"), () => "第一步写好了。",
    async () => { reached.resolve(); return new Promise<never>(() => {}); },
    () => openTask("typo", "改错别字"), finish("typo"), () => "错别字改好了。",
  ]);
  const { adapter } = c.at, run = await c.start("开始吧", c.session, withPlan);
  await reached.promise;
  assert.match(c.seen[3]!, /Not done yet/, "one step done does not end the plan's round");
  await adapter.control(run, { kind: "stop" });
  await ended(adapter, run);
  const done = await ended(adapter, await c.start("先改个错别字"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(c.seen.length, 7, "the rest of the plan waits for the person to choose it");
  assert.equal((await states(adapter, c.session))["plan-1.step-2"], "queued");
});

test("a conversation goes on in a fresh session with its board, goal, pause and history, and keeps them across a restart", { timeout: 90_000 }, async t => {
  const c = await conversation(t, [
    () => ({ name: "board-open", input: { node: "plan-1.step-1" } }), finish("plan-1.step-1"), () => ({ name: "board-open", input: { node: "plan-1.step-2" } }),
    (_seen, at) => ({ name: "board-report", input: { ...at, node: "plan-1.step-2", state: "blocked", note: "等名单" } }), () => "第一步好了，第二步等名单。",
    () => take("plan-2.step-1"), finish("plan-2.step-1"), () => "第一步写好了。", () => take("plan-2.step-2"), finish("plan-2.step-2"), () => "都好了。",
  ]);
  const { adapter } = c.at;
  await adapter.conversation!.setGoal(c.session, { description: "发出提醒" });
  await adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const first = await c.start("志愿者提醒要写得短", c.session, withPlan);
  const review = await until(() => c.queue.list("project", "pending")[0]);
  await c.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
  await ended(adapter, first);

  const next = await adapter.conversation!.continue(c.session);
  assert.notEqual(next.session_id, c.session.session_id);
  assert.deepEqual(await adapter.conversation!.continue(c.session), next, "asked again, it is the same session");
  assert.deepEqual(adapter.collaboration!.boards!.handouts.answersTo(next.session_id), [[c.session.session_id]], "one conversation still, known by the session it began in");
  assert.equal((await adapter.sessionLifecycle!.read(c.session)).view.state, "archived");
  await c.restart();
  const state = await c.at.adapter.conversation!.read(next);
  assert.deepEqual(state, { session: next, continues: c.session, step_pause_mode: "ask_before_next_step", network: "on", goal: { description: "发出提醒", state: "open" } });
  assert.deepEqual((await c.at.adapter.conversation!.read(c.session)).continued_by, next);

  const board = await c.at.adapter.conversationBoard!.read(next);
  assert.deepEqual(board.tasks.map(task => [task.title, task.state, task.holder?.kind === "session" && task.holder.relation]), [["写提醒", "done", "self"], ["发出去", "waiting", "self"]]);
  // The session it went on from holds nothing any more: ending or deleting it leaves the conversation's board as it is, and it is not reopened.
  const lifecycle = c.at.adapter.sessionLifecycle!;
  assert.deepEqual(await lifecycle.end(c.session), { cancelled: [] });
  assert.deepEqual(await lifecycle.remove(c.session), { cancelled: [] });
  assert.deepEqual((await c.at.adapter.conversationBoard!.read(next)).tasks, board.tasks);
  await assert.rejects(lifecycle.unarchive(c.session), { code: "agent.session_busy", text_key: "workbench.handoff.closed" });
  await c.at.adapter.conversation!.closeGoal(next);
  await c.at.adapter.conversation!.setStepPause(next, "auto");
  // The next plan is numbered after the one the earlier session left on the same board.
  const run = await ended(c.at.adapter, await c.start("名单有了，重新列一下", next, withPlan));
  assert.equal(run.phase, "completed", run.stop_reason);
  assert.equal((await c.at.adapter.conversationBoard!.read(next)).tasks.length, 4);
  assert.match(c.seen.at(-1)!, /Earlier in this conversation/);
  // A project deleted later takes both sessions and the board with it.
  await c.at.adapter.sessionLifecycle!.removeProject("project");
  await assert.rejects(c.at.adapter.conversation!.read(next), { code: "agent.session_unknown" });
});

test("a conversation set to ask before each next step starts it only after the person's yes", { timeout: 90_000 }, async t => {
  const second = () => ({ name: "board-open", input: { node: "plan-1.step-2" } });
  const c = await conversation(t, [
    // The first step follows from the person's own words, so nothing is asked; the second waits for them.
    () => ({ name: "board-open", input: { node: "plan-1.step-1" } }), finish("plan-1.step-1"), second, second, () => "先停在这里。",
    // The person starts a round: the step goes on without another question.
    second, finish("plan-1.step-2"), () => "发好了。",
  ]);
  const { adapter } = c.at;
  await adapter.conversation!.setGoal(c.session, { description: "发出提醒" });
  await adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const run = await c.start("开始吧", c.session, withPlan);
  const review = await until(() => c.queue.list("project", "pending")[0]);
  assert.deepEqual(review.document, { kind: "step-continuation", finished: { cell_id: "plan-1.step-1", title: "写提醒" }, next: { cell_id: "plan-1.step-2", title: "发出去" } });
  assert.equal((await adapter.conversationBoard!.read(c.session)).tasks[1]!.state, "queued", "nothing started while it asks");
  assert.equal((await adapter.read(run)).phase, "awaiting-review", "the round waits for approval, as at any other question to the person");
  await c.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "user" });
  const held = await ended(adapter, run);
  assert.equal(held.phase, "completed", held.stop_reason);
  assert.equal(c.queue.list("project", "pending").length, 0, "a no is not asked again in the same round");
  assert.equal((await adapter.conversation!.read(c.session)).goal?.state, "open");

  const done = await ended(adapter, await c.start("可以了，发吧", c.session, { continue_plan_of: run.run_id, ...withPlan }));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal((await adapter.conversation!.read(c.session)).goal?.state, "met");
});

test("one yes covers what the round takes up after that finished step: it is not asked again for the same one", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [() => openTask("draft", "写提醒"), finish("draft"), () => openTask("send", "发出去"), report("send", "blocked", "等名单"),
    () => openTask("check", "核对名单"), report("check", "blocked", "等名单"), () => "都等名单。"]);
  await c.at.adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const run = await c.start("开始吧");
  const review = await until(() => c.queue.list("project", "pending")[0]);
  await c.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
  assert.equal((await ended(c.at.adapter, run)).phase, "completed");
  assert.equal(c.queue.list("project").filter(row => row.document.kind === "step-continuation").length, 1, "asked once");
});

test("after a yes, a step finished later is asked about again before the round takes up the next one", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    () => openTask("draft", "写提醒"), finish("draft"), () => openTask("send", "发出去"), finish("send"), () => openTask("check", "核对名单"), () => "先停在这里。",
  ]);
  await c.at.adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const run = await c.start("开始吧");
  const first = await until(() => c.queue.list("project", "pending")[0]);
  await c.queue.respond({ review_id: first.review_id, version: first.reference.version, decision: "approve", actor_id: "user" });
  const second = await until(() => c.queue.list("project", "pending").find(row => row.review_id !== first.review_id));
  assert.deepEqual(second.document, { kind: "step-continuation", finished: { cell_id: "send", title: "发出去" }, next: { cell_id: "check", title: "核对名单" } });
  await c.queue.respond({ review_id: second.review_id, version: second.reference.version, decision: "reject", actor_id: "user" });
  assert.equal((await ended(c.at.adapter, run)).phase, "completed");
});

test("a conversation branches off after a finished round: the branch sees its history up to there, says where it came from, and the original goes on", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [() => "第一轮答完。", () => "第二轮答完。", () => "从分叉接着答。", () => "原对话接着答。"]);
  const { adapter } = c.at;
  const one = await ended(adapter, await c.start("第一问：提醒发给谁"));
  await ended(adapter, await c.start("第二问：什么时候发"));
  await assert.rejects(adapter.conversation!.fork(c.session, "not-a-round"), { code: "agent.session_unknown" });
  const branch = await adapter.conversation!.fork(c.session, one.ref.run_id);
  const origin = { session: c.session, run: { session_id: c.session.session_id, run_id: one.ref.run_id } };
  assert.deepEqual((await adapter.conversation!.read(branch)).forked_from, origin);
  assert.deepEqual((await adapter.readSession(branch)).forked_from, origin);
  assert.equal((await adapter.readSession(c.session)).forked_from, undefined);
  const line = [[branch.session_id, c.session.session_id]];
  assert.deepEqual(adapter.collaboration!.boards!.handouts.answersTo(branch.session_id), line, "what was chosen for the conversation it came from is found too");
  // After a restart the branch still says where it came from, and its carried-over rounds need no checking before it goes on.
  await c.restart();
  assert.deepEqual((await c.at.adapter.readSession(branch)).forked_from, origin);
  assert.deepEqual(c.at.adapter.collaboration!.boards!.handouts.answersTo(branch.session_id), line);
  assert.equal((await ended(c.at.adapter, await c.start("接着第一问说", branch))).phase, "completed");
  assert.match(c.seen.at(-1)!, /第一问/, "the branch carries the history up to the round it branched after");
  assert.doesNotMatch(c.seen.at(-1)!, /第二问/, "and nothing after it");
  assert.equal((await ended(c.at.adapter, await c.start("第三问"))).phase, "completed");
  assert.match(c.seen.at(-1)!, /第二问/, "the original goes on with its own history");
  assert.doesNotMatch(c.seen.at(-1)!, /接着第一问说/);
  // Removing the branch leaves the original and the rounds it shared as they were; deleting the project takes every branch with it.
  await c.at.adapter.sessionLifecycle!.remove(branch);
  assert.equal((await c.at.adapter.readSession(c.session)).runs.length, 3);
  assert.match(JSON.stringify(await c.at.adapter.read(one.ref)), /第一问/);
  const another = await c.at.adapter.conversation!.fork(c.session);
  assert.deepEqual((await c.at.adapter.conversation!.read(another)).forked_from?.run, (await c.at.adapter.readSession(c.session)).runs.at(-1), "without a round named, it branches after the last one");
  await c.at.adapter.sessionLifecycle!.removeProject("project");
  for (const gone of [c.session, another]) await assert.rejects(c.at.adapter.conversation!.read(gone), { code: "agent.session_unknown" });
});

test("a branch is copied out for the person's other devices with the rounds it was given, and can be compacted before it has one of its own", { timeout: 60_000 }, async t => {
  const c = await conversation(t, ["第一轮答完。", "第二轮答完。", "提醒发给志愿者。", "提醒发给志愿者。", "从分叉接着答。"].map(text => () => text));
  const say = async (text: string, where = c.session) => {
    const original_input = { input_id: randomUUID(), text, written_by: "person", occurred_at: new Date().toISOString(), install_id: "i" };
    return ended(c.at.adapter, await c.start(text, where, { original_input }, { original_input }));
  };
  await say("第一问：提醒发给谁");
  await say("第二问：什么时候发");
  const saved = async (session: AgentSessionRef) => savedAgentHistoryView(await c.at.adapter.savedHistory.read(session.session_id, c.owner, () => {})).runs.map(run => run.turns.map(turn => turn.text));
  const branch = await c.at.adapter.conversation!.fork(c.session), given = [["第一问：提醒发给谁", "第一轮答完。"], ["第二问：什么时候发", "第二轮答完。"]];
  assert.deepEqual(await saved(branch), given);
  assert.deepEqual(await c.at.adapter.conversation!.compact(branch, { prompt: "压缩", window_ratio: 0.8 }, {}), { status: "compacted" });
  assert.equal((await say("接着说", branch)).phase, "completed");
  assert.match(c.seen.at(-1)!, /提醒发给志愿者。/, "it goes on from what the compaction made");
  // One branched off the branch has all of it, whichever conversation a round was run in.
  const another = await c.at.adapter.conversation!.fork(branch);
  await c.restart();
  assert.deepEqual(await saved(another), [...given, ["接着说", "从分叉接着答。"]]);
  assert.deepEqual(await saved(c.session), given);
});

test("a branch from an earlier round is told that what was open then is not any more, however often it changed after that round", { timeout: 60_000 }, async t => {
  const c = await conversation(t, Array.from({ length: 4 }, () => () => "看到了。")), page = (text: string) => ({ text_materials: [{ material_id: "page", title: "Current page", text }] });
  const first = await ended(c.at.adapter, await c.start("现在开着什么", undefined, page("PAGE_A is open")));
  for (const text of ["PAGE_B is open", "PAGE_C is open"]) await ended(c.at.adapter, await c.start("现在呢", undefined, page(text)));
  const branch = await c.at.adapter.conversation!.fork(c.session, first.ref.run_id);
  await ended(c.at.adapter, await c.start("还开着吗", branch));
  const said = c.seen.at(-1)!;
  assert.ok(said.includes("PAGE_A is open") && !said.includes("PAGE_B is open"));
  assert.match(roundOpening(said, "given:page")!, /^Nothing is given under this name now\./);
});

test("handing the next step to a sub-task waits for the person's yes too", { timeout: 60_000 }, async t => {
  // The round hands its second step to a child role, whose character is offered to it by id.
  const handOut = (seen: string) => ({ name: "dispatch-subagent", input: { idempotencyKey: "send", instruction: "发出去", character: /molis-child-[0-9a-f-]{36}/.exec(seen)![0] } });
  const c = await conversation(t, [() => openTask("draft", "写提醒"), finish("draft"), handOut, () => "先停在这里。"], codingWithChild());
  await c.at.adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const run = await c.start("开始吧", c.session, { role_id: "builder" });
  const review = await until(() => c.queue.list("project", "pending")[0]);
  assert.deepEqual(review.document, { kind: "step-continuation", finished: { cell_id: "draft", title: "写提醒" }, next: { cell_id: "send", title: "发出去" } });
  await c.queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "reject", actor_id: "user" });
  assert.equal((await ended(c.at.adapter, run)).phase, "completed");
  assert.equal(c.seen.length, 4, "no sub-task started");
});

test("a round that cannot use the board ends with its reply while the goal waits, unless the plugin checks it", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [() => "看完了。"]);
  await c.at.adapter.conversation!.setGoal(c.session, { description: "看一遍提醒" });
  const done = await ended(c.at.adapter, await c.start("看一遍", c.session, { role_id: "reader" }));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(c.seen.length, 1, "the round was not sent on");
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal?.state, "open");
});

test("stopping a round that asks for its next step takes the question away and leaves the goal open", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    () => openTask("draft", "写提醒"), finish("draft"), () => openTask("send", "发出去"), () => "不该问到这里。",
  ]);
  const { adapter } = c.at;
  await adapter.conversation!.setGoal(c.session, { description: "发出提醒" });
  await adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const run = await c.start("开始吧");
  const review = await until(() => c.queue.list("project", "pending")[0]);
  await adapter.control(run, { kind: "stop" });
  assert.equal((await ended(adapter, run)).phase, "stopped");
  assert.equal(c.queue.receipt(review.review_id)?.status, "cancelled");
  assert.deepEqual((await adapter.conversationBoard!.read(c.session)).tasks.map(task => task.id), ["draft"], "the step never started");
  assert.equal((await adapter.conversation!.read(c.session)).goal?.state, "open");
});

/** Leaves an unread platform execution reminder in `session`'s SDK queue (via crash/reopen before call #7 answers). */
async function sessionWithUnreadReminder(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-conv-reminder-")), project = join(home, "project");
  await mkdir(project);
  const bodies: string[] = [];
  const state = { calls: 0, ref: undefined as AgentRunRef | undefined, carrying: Promise.withResolvers<void>() };
  const write = (text: string) => cogniaScriptedResponse({ name: "write", input: { path: "notes.md", text } });
  const read = () => cogniaScriptedResponse({ name: "read", input: { path: "notes.md" } });
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    bodies.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    switch (++state.calls) {
      case 1: return write("one\n");
      case 2: case 4: return read();
      case 3: return write("one\ntwo\n");
      case 5: return write("one\ntwo\nthree\n");
      case 6: {
        await until(async () => (await adapter.read(state.ref!)).turns.some(turn => turn.notice === "execution-reminder") || undefined);
        return read();
      }
      case 7: {
        state.carrying.resolve();
        await new Promise<void>(resolve => { if (init.signal?.aborted) resolve(); else init.signal?.addEventListener("abort", () => resolve(), { once: true }); });
        return cogniaModelResponse("Too late.");
      }
      default: return cogniaModelResponse("Done.");
    }
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "0b7c5f0e-9a43-4d55-a3d1-6f0f6c8e2a92", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    executionReminders: () => ({ ...DEFAULT_AGENT_EXECUTION_REMINDERS, living_document: { enabled: true, appends: 2, min_bytes: 1 } }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  let adapter = await open();
  t.after(async () => { await adapter.close(); await rm(home, { recursive: true, force: true }); });
  let approving = true;
  void (async () => {
    while (approving) {
      for (const review of queue.list("board", "pending")) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "owner" }).catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  })();
  t.after(() => { approving = false; });
  const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: project, realpath_verified: true } };
  const session = await adapter.createSession({ ...owner, title: "Notes" });
  const role: NonNullable<AgentStartRequest["role"]> = { role_id: "writer", execution: "text-edit", host_tools: ["read-file", "write"],
    prompts: [resolvedPrompt("base", "You keep the notes the person asks for.", { layer: "base" })] };
  const start = async (task: string, where: AgentSessionRef = session, queued?: "carry") => {
    const handle = await adapter.start({ ...owner, session: where, role_id: "writer", task, role, ...(queued ? { queued } : {}) },
      { beforeDispatch: modelDispatch(() => undefined, () => undefined, () => undefined) });
    state.ref = handle.ref;
    return handle.ref;
  };
  const first = await start("Keep notes.md", session, "carry");
  await state.carrying.promise;
  const noteId = (await adapter.read(first)).turns.find(turn => turn.notice === "execution-reminder")!.steer!.id;
  await adapter.close();
  adapter = await open();
  // Close the interrupted run without calling `readSession` first so the unread reminder stays in the SDK queue.
  const { runs } = await adapter.recovery!.inspect(session);
  const cut = runs.find(run => run.run_id === first.run_id);
  if (cut) await adapter.recovery!.close(session, first.run_id, cut.version);
  const living = COORDINATION_PROMPTS.find(prompt => prompt.prompt_id === "reminder.living-document")!.body.slice(0, 40);
  return { get adapter() { return adapter; }, session, start, bodies, living, noteId };
}

test("P1-3: continue, handoff, and non-queued start strip unread platform execution reminders without leaking to successor sessions", { timeout: 90_000 }, async t => {
  // 1. conversation.continue(S1) -> S2 strips queued reminder before handoffSession.
  {
    const r = await sessionWithUnreadReminder(t);
    const next = await r.adapter.conversation!.continue(r.session);
    assert.deepEqual((await r.adapter.readSession(next)).queued_inputs ?? [], [], "successor queue must not inherit unread platform reminders");
    const from = r.bodies.length;
    const second = await r.start("Continue notes.md", next, "carry");
    const view = await ended(r.adapter, second);
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.ok(r.bodies.slice(from).every(body => !body.includes(r.living) && !body.includes("Platform notice")), "successor model requests must not carry leaked reminder");
    assert.ok(!view.turns.some(turn => turn.text.includes("Platform notice") || turn.notice === "execution-reminder"), "successor run view must not leak platform reminder");
  }
  // 2. sessionLifecycle.handoff(S1) -> S2 also strips queued reminder before handoffSession.
  {
    const r = await sessionWithUnreadReminder(t);
    const next = await r.adapter.sessionLifecycle!.handoff!(r.session, "handoff-strip-reminder", "Notes continued");
    assert.deepEqual((await r.adapter.readSession(next)).queued_inputs ?? [], [], "handoff successor queue must not inherit unread platform reminders");
    const from = r.bodies.length;
    const second = await r.start("Continue after handoff", next, "carry");
    const view = await ended(r.adapter, second);
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.ok(r.bodies.slice(from).every(body => !body.includes(r.living) && !body.includes("Platform notice")), "handoff successor requests must not carry leaked reminder");
  }
  // 3. Starting a round without `queued` (Coding / external plugin path) still strips stale reminders from the queue.
  {
    const r = await sessionWithUnreadReminder(t);
    const from = r.bodies.length;
    const second = await r.start("Fresh turn without queued option");
    const view = await ended(r.adapter, second);
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.deepEqual(await r.adapter.inputs!.read!({ session_id: r.session.session_id, input_id: r.noteId }),
      { state: "withdrawn", ref: { session_id: r.session.session_id, input_id: r.noteId } });
    assert.ok(r.bodies.slice(from).every(body => !body.includes(r.living) && !body.includes("Platform notice")));
  }
});

test("2A-2: conversation end cancels S1..Sk waits synchronously and remove keeps sessions until removeProject purges them", { timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-conv-end-remove-")), home = await mkdtemp(join(tmpdir(), "molis-conv-end-remove-home-"));
  const appId = "0f5d2b0e-6f0c-4c53-9c0b-7d2f5c0a4a12", storageRoot = join(root, "runtime");
  const script: Turn[] = [() => openTask("hold", "还在办"), report("hold", "blocked", "等资料"), () => "等资料。"];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.stringify(JSON.parse(init.body));
    const at = [...body.matchAll(/board ([\w-]+) at version (\d+)/g)].sort((a, b) => Number(a[2]) - Number(b[2])).at(-1);
    const turn = script.shift();
    assert.ok(turn);
    return response(await turn(body, { board: at?.[1] ?? "", version: Number(at?.[2] ?? 0) }));
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const open = () => createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId, appVersion: "1.0.0" }, storageRoot, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  let adapter = await open(), host = new AgentHost({ prompts, permissions: testPermissionService() });
  host.register(adapter);
  t.after(async () => { await adapter.close(); await Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]); });

  const s1 = await adapter.createSession({ ...owner, title: "原会话" });
  const other = await adapter.createSession({ ...owner, title: "另一对话" });
  const otherRun = (await host.start("prologue", { ...owner, session: other, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "开个任务" },
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] })).ref;
  await ended(adapter, otherRun);

  // Arm a session-scoped wait directly on S1 (handoffSession allows session-scoped waits to remain on archived S1).
  await adapter.close();
  let raw = await createRuntime({ app: { appId, appVersion: "1.0.0" }, host: createNodeHost({ storageRoot }) });
  const otherBoard = raw.boards.refs().find((ref: { id: string }) => raw.boards.get(ref).nodes.some((node: { id: string }) => node.id === "hold"));
  assert.ok(otherBoard, "other conversation opened a task on its board");
  const { wait: sessionWait } = await raw.waits.arm({
    session: { kind: "session", id: s1.session_id, revision: 1 },
    reason: "watch other session", by: "app",
    arrangement: { scope: { kind: "session", session: { kind: "session", id: s1.session_id, revision: 1 } }, mode: "all", until: "success",
      on: [{ kind: "node", board: otherBoard.id, node: "hold" }] },
  });
  assert.equal(raw.waits.get(sessionWait.ref.id)?.state, "waiting");
  await raw.shutdown();

  adapter = await open(); host = new AgentHost({ prompts, permissions: testPermissionService() }); host.register(adapter);
  const s2 = await adapter.conversation!.continue(s1);
  // Arm a board-step wait on S2 queued behind `other`.
  const queued = await adapter.projectBoard!.queue("project", { session: s2, directory: root, task: "等另一对话结束", after: other.session_id }, "user");
  assert.ok(queued.wait_id);
  assert.equal((await adapter.collaboration!.read("project", s2.session_id))[0]?.wait?.state, "waiting");

  // Ending S2 must cancel BOTH S2's board-step wait AND S1's session-scoped wait synchronously before returning.
  await adapter.sessionLifecycle!.end(s2);
  assert.equal((await adapter.collaboration!.read("project", s2.session_id)).some(item => item.wait?.state === "waiting"), false,
    "no waiting wait remains on S2 when end() resolves");
  await adapter.close();
  raw = await createRuntime({ app: { appId, appVersion: "1.0.0" }, host: createNodeHost({ storageRoot }) });
  assert.equal(raw.waits.get(sessionWait.ref.id)?.state, "cancelled", "S1 session-scoped wait is cancelled by end(S2)");
  assert.equal(raw.waits.get(queued.wait_id!)?.state, "cancelled", "S2 board-step wait is persisted as cancelled");
  await raw.shutdown();

  // Per #2573 / Ruling A1, removing head S2 takes it off its board without purging S1, S2, or their SessionIndex records.
  adapter = await open(); host = new AgentHost({ prompts, permissions: testPermissionService() }); host.register(adapter);
  await adapter.sessionLifecycle!.remove(s2);
  assert.equal((await adapter.conversation!.read(s2)).session.session_id, s2.session_id);
  assert.equal((await adapter.conversation!.read(s1)).session.session_id, s1.session_id);
  assert.equal((await adapter.conversation!.read(other)).session.session_id, other.session_id);

  const indexKind = `molis-agent-index-${createHash("sha256").update(appId).digest("hex").slice(0, 24)}`;
  const liveIndexesAfterRemove = (await createNodeHost({ storageRoot }).storage.list({ kind: indexKind })).records
    .filter((record: { tombstoned?: boolean }) => !record.tombstoned).map((record: { id: string }) => record.id).sort();
  assert.deepEqual(liveIndexesAfterRemove, [s1.session_id, s2.session_id, other.session_id].sort(),
    "remove() keeps S1, S2, and unrelated indexes until the project is deleted");

  await adapter.close();
  raw = await createRuntime({ app: { appId, appVersion: "1.0.0" }, host: createNodeHost({ storageRoot }) });
  assert.equal((await raw.sessions.open({ kind: "session", id: s1.session_id, revision: 1 }))?.state, "archived", "S1 stays in SDK storage until removeProject");
  assert.equal((await raw.sessions.open({ kind: "session", id: s2.session_id, revision: 1 }))?.state, "active", "S2 stays in SDK storage until removeProject");
  assert.equal((await raw.sessions.open({ kind: "session", id: other.session_id, revision: 1 }))?.state, "active");
  await raw.shutdown();

  // Deleting the project purges S1, S2, and other along with their SessionIndex records.
  adapter = await open(); host = new AgentHost({ prompts, permissions: testPermissionService() }); host.register(adapter);
  await adapter.sessionLifecycle!.removeProject("project");
  const liveIndexesAfterProjectDelete = (await createNodeHost({ storageRoot }).storage.list({ kind: indexKind })).records
    .filter((record: { tombstoned?: boolean }) => !record.tombstoned).map((record: { id: string }) => record.id);
  assert.deepEqual(liveIndexesAfterProjectDelete, [], "removeProject() removes S1, S2, and other indexes");
  await adapter.close();
  raw = await createRuntime({ app: { appId, appVersion: "1.0.0" }, host: createNodeHost({ storageRoot }) });
  assert.equal(await raw.sessions.open({ kind: "session", id: s1.session_id, revision: 1 }), undefined, "S1 is purged by removeProject");
  assert.equal(await raw.sessions.open({ kind: "session", id: s2.session_id, revision: 1 }), undefined, "S2 is purged by removeProject");
  assert.equal(await raw.sessions.open({ kind: "session", id: other.session_id, revision: 1 }), undefined, "other is purged by removeProject");
  await raw.shutdown();
  adapter = await open();
});

test("P2-2a: a failed run start after its openings were staged revokes every staged textResource", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-conv-revoke-")), home = await mkdtemp(join(tmpdir(), "molis-conv-revoke-home-"));
  const appId = "0f5d2b0e-6f0c-4c53-9c0b-7d2f5c0a4a13", storageRoot = join(root, "runtime");
  const script: Turn[] = [() => openTask("step-1", "先开一个任务"), report("step-1", "blocked", "等资料"), () => "开好了。"];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.stringify(JSON.parse(init.body));
    const at = [...body.matchAll(/board ([\w-]+) at version (\d+)/g)].sort((a, b) => Number(a[2]) - Number(b[2])).at(-1);
    const turn = script.shift();
    assert.ok(turn);
    return response(await turn(body, { board: at?.[1] ?? "", version: Number(at?.[2] ?? 0) }));
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId, appVersion: "1.0.0" }, storageRoot, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(async () => { await adapter.close(); await Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]); });
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const host = new AgentHost({ prompts, permissions: testPermissionService() });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "资源撤销" });
  const role: NonNullable<AgentStartRequest["role"]> = {
    role_id: "builder", execution: "text-edit", host_tools: ["read-file", "board-open", "board-read", "board-report"],
    prompts: [resolvedPrompt("base", "Work on the task board.", { layer: "base" })],
  };
  // Open a board task so the next start stages BOTH `agent-material` and `agent-board-focus`.
  const first = (await adapter.start({ ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", role, task: "开个任务" })).ref;
  await ended(adapter, first);

  const storage = createNodeHost({ storageRoot }).storage;
  const activeResources = async () => (await storage.list({ kind: `${appId}~published-resource` })).records
    .filter((record: { tombstoned?: boolean }) => !record.tombstoned);
  const beforeIds = new Set((await activeResources()).map((record: { id: string }) => record.id));
  let sawBothStaged = false;
  await assert.rejects(adapter.start({
    ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", role, task: "这轮会在启动阶段被拒",
    queued: "carry",
    text_materials: [{ material_id: "m1", title: "需求材料", text: "必须在启动失败时撤销的材料正文" }],
  }, {
    async beforeStart() {
      const freshLabels = (await activeResources()).filter((record: { id: string }) => !beforeIds.has(record.id))
        .map((record: { metadata?: { label?: string } }) => record.metadata?.label);
      // Which boards there are has not changed since the first round, so that text is not stored again.
      if (freshLabels.includes("agent-material") && !freshLabels.includes("agent-boards") && freshLabels.includes("agent-board-focus")) {
        sawBothStaged = true;
        throw Object.assign(new Error("start refused after staging"), { code: "actions.revoked" });
      }
    },
  }), /start refused after staging/);

  assert.equal(sawBothStaged, true, "both roundMaterials and roundFocus staged resources before start failed");
  const leaked = (await activeResources()).filter((record: { id: string }) => !beforeIds.has(record.id));
  assert.deepEqual(leaked, [], "every textResource staged by a failed start must be revoked");
});

test("R-2B: parallel board-open/dispatch-subagent calls after the same finished step emit one card and share its outcome cleanly", async () => {
  const { registerStepPause } = await import("../horizontal/agent-host/dist/adapters/prologue-conversation-board.js");
  type Hook = (context: { origin?: { session?: string; run?: string }; input?: unknown }) => Promise<{ kind: string; why?: string }>;
  let hook!: Hook;
  const runtime = { boards: { attemptOf: () => undefined }, hooks: { register(reg: { handler: Hook }) { hook = reg.handler; } } } as never;
  const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i" };
  const startedAt = new Date(1_000).toISOString();
  const savedSession = {
    ref: { id: "session-1" },
    owner,
    step_pause_mode: "ask_before_next_step" as const,
    attempts: [{ run_id: "run-0", started_at: startedAt }],
  };
  let nodes = [{ id: "draft", title: "写提醒", state: "succeeded", endedAtMs: 2_000, assignee: { kind: "session", id: "session-1" } }];
  const conversationBoards = { read: async () => ({ nodes }) } as never;
  const index = { read: async (id: string) => (id === "session-1" ? savedSession : undefined) } as never;
  const state = { heldSteps: new Set<string>(), personAsks: new Set(), stepLets: new Map(), activeRuns: new Map<string, { signal: AbortSignal; assertAuthority(): void; steer(): Promise<void> }>() };
  const queue = new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store });
  try {
    registerStepPause({ runtime, index, conversationBoards, state: state as never, queue });

    // 1. Concurrent board-open + dispatch-subagent after the same finished cell -> only 1 card; approving allows both.
    const approveCtrl = new AbortController();
    state.activeRuns.set("run-approve", { signal: approveCtrl.signal, assertAuthority() {}, steer: async () => {} });
    const parallelApprove = Promise.all([
      hook({ origin: { session: "session-1", run: "run-approve" }, input: { id: "send", title: "发出去" } }),
      hook({ origin: { session: "session-1", run: "run-approve" }, input: { idempotencyKey: "check", instruction: "核对名单" } }),
    ]);
    const card = await until(() => queue.list("project", "pending")[0]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(queue.list("project", "pending").length, 1, "concurrent calls share a single pending review card");
    await queue.respond({ review_id: card.review_id, version: card.reference.version, decision: "approve", actor_id: "user" });
    assert.deepEqual(await parallelApprove, [{ kind: "allow" }, { kind: "allow" }]);
    assert.equal(queue.list("project").filter(row => row.document.kind === "step-continuation").length, 1);

    // Subsequent call after the same finished step passes without asking; a newer finished step asks again.
    assert.deepEqual(await hook({ origin: { session: "session-1", run: "run-approve" }, input: { id: "extra", title: "补发" } }), { kind: "allow" });
    nodes = [...nodes, { id: "send", title: "发出去", state: "succeeded", endedAtMs: 3_000, assignee: { kind: "session", id: "session-1" } }];
    const afterNewFinish = hook({ origin: { session: "session-1", run: "run-approve" }, input: { id: "close", title: "收尾" } });
    const nextCard = await until(() => queue.list("project", "pending")[0]);
    assert.equal(nextCard.document.kind, "step-continuation");
    if (nextCard.document.kind === "step-continuation") assert.equal(nextCard.document.finished?.cell_id, "send");
    await queue.respond({ review_id: nextCard.review_id, version: nextCard.reference.version, decision: "approve", actor_id: "user" });
    assert.deepEqual(await afterNewFinish, { kind: "allow" });
    approveCtrl.abort();
    state.activeRuns.delete("run-approve");

    // 2. Concurrent calls after the same finished cell -> only 1 card; rejecting denies both and holds the run.
    const rejectCtrl = new AbortController();
    state.activeRuns.set("run-reject", { signal: rejectCtrl.signal, assertAuthority() {}, steer: async () => {} });
    const parallelReject = Promise.all([
      hook({ origin: { session: "session-1", run: "run-reject" }, input: { id: "a", title: "步骤 A" } }),
      hook({ origin: { session: "session-1", run: "run-reject" }, input: { idempotencyKey: "b", instruction: "步骤 B" } }),
    ]);
    const rejectCard = await until(() => queue.list("project", "pending")[0]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(queue.list("project", "pending").length, 1, "concurrent calls emit only one card before rejection");
    await queue.respond({ review_id: rejectCard.review_id, version: rejectCard.reference.version, decision: "reject", actor_id: "user" });
    const rejectedVerdicts = await parallelReject;
    assert.deepEqual(rejectedVerdicts.map(v => v.kind), ["deny", "deny"]);
    assert.equal(state.heldSteps.has("run-reject"), true);
    assert.equal((await hook({ origin: { session: "session-1", run: "run-reject" }, input: { id: "c", title: "步骤 C" } })).kind, "deny");
    assert.equal(queue.list("project", "pending").length, 0, "rejected run does not emit another card");
    rejectCtrl.abort();
    state.activeRuns.delete("run-reject");
    state.heldSteps.delete("run-reject");

    // 3. Aborting/stopping an in-flight run cleans up pending without leaking heldSteps or poisoning unrelated runs.
    const abortCtrl = new AbortController();
    const otherCtrl = new AbortController();
    state.activeRuns.set("run-abort", { signal: abortCtrl.signal, assertAuthority() {}, steer: async () => {} });
    state.activeRuns.set("run-other", { signal: otherCtrl.signal, assertAuthority() {}, steer: async () => {} });
    const abortedCalls = Promise.all([
      hook({ origin: { session: "session-1", run: "run-abort" }, input: { id: "x1", title: "中断 1" } }),
      hook({ origin: { session: "session-1", run: "run-abort" }, input: { id: "x2", title: "中断 2" } }),
    ]);
    const abortCard = await until(() => queue.list("project", "pending")[0]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(queue.list("project", "pending").length, 1);
    state.activeRuns.delete("run-abort");
    abortCtrl.abort();
    assert.deepEqual((await abortedCalls).map(v => v.kind), ["deny", "deny"]);
    assert.equal(queue.receipt(abortCard.review_id)?.status, "cancelled");
    assert.equal(state.heldSteps.has("run-abort"), false, "ended run does not leak into heldSteps");

    const otherCall = hook({ origin: { session: "session-1", run: "run-other" }, input: { id: "y1", title: "另一轮" } });
    const otherCard = await until(() => queue.list("project", "pending")[0]);
    await queue.respond({ review_id: otherCard.review_id, version: otherCard.reference.version, decision: "approve", actor_id: "user" });
    assert.deepEqual(await otherCall, { kind: "allow" });
    otherCtrl.abort();
    state.activeRuns.delete("run-other");

    // 4. Error in queue.request cleans up pending in finally (no poisoned promise) and C-09 revocation blocks approval.
    const retryCtrl = new AbortController();
    let revoked = false;
    state.activeRuns.set("run-retry", {
      signal: retryCtrl.signal,
      assertAuthority() { if (revoked) throw new Error("revoked"); },
      steer: async () => {},
    });
    const origRequest = queue.request.bind(queue);
    let failOnce = true;
    queue.request = ((...args: Parameters<typeof origRequest>) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("transient queue failure");
      }
      return origRequest(...args);
    }) as typeof queue.request;
    try {
      await assert.rejects(Promise.all([
        hook({ origin: { session: "session-1", run: "run-retry" }, input: { id: "r1", title: "重试 1" } }),
        hook({ origin: { session: "session-1", run: "run-retry" }, input: { id: "r2", title: "重试 2" } }),
      ]), /transient queue failure/);
    } finally {
      queue.request = origRequest;
    }
    // After the failure is cleaned up from pending, a fresh call asks cleanly and approves.
    const recoveredCall = hook({ origin: { session: "session-1", run: "run-retry" }, input: { id: "r3", title: "恢复后" } });
    const recoveredCard = await until(() => queue.list("project", "pending")[0]);
    await queue.respond({ review_id: recoveredCard.review_id, version: recoveredCard.reference.version, decision: "approve", actor_id: "user" });
    assert.deepEqual(await recoveredCall, { kind: "allow" });
    retryCtrl.abort();
    state.activeRuns.delete("run-retry");

    // 5. C-09 revocation refuses without emitting a review card and does not record approval.
    const revokedCtrl = new AbortController();
    revoked = true;
    state.activeRuns.set("run-revoked", {
      signal: revokedCtrl.signal,
      assertAuthority() { if (revoked) throw new Error("revoked"); },
      steer: async () => {},
    });
    assert.equal((await hook({ origin: { session: "session-1", run: "run-revoked" }, input: { id: "r4", title: "撤权后" } })).kind, "deny");
    assert.equal(queue.list("project", "pending").length, 0, "revoked run emits no review card (C-09)");
    revokedCtrl.abort();
    state.activeRuns.delete("run-revoked");
    state.heldSteps.delete("run-revoked");
  } finally {
    queue.close();
  }
});

test("deleting a project purges its conversations for good and leaves other projects' alone; taking one off its board keeps it until its project goes", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-conversation-removal-"));
  const modelEndpoint = await loopbackModel(t, async () => response("看过了。"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "06b0e933-6612-422f-8634-67800f8e9abb", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const lifecycle = adapter.sessionLifecycle!;
    const directory = { canonical_path: root, realpath_verified: true };
    const authority = { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] };
    const owner = (project_id: string) => ({ project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" });
    const [ran, idle] = await Promise.all(["跑过一轮", "没跑过"].map(title => adapter.createSession({ ...owner("gone"), title })));
    const [kept, removed] = await Promise.all(["别的项目", "单独删掉"].map(title => adapter.createSession({ ...owner("kept"), title })));
    const run = await host.start("prologue", { ...owner("gone"), session: ran, directory, role_id: "reader", task: "看看这个目录" } as never, authority);
    for (const deadline = Date.now() + 10_000; (await adapter.projectBoard!.read("gone")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("the round never ended"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    void run;
    const ref = (session: { session_id: string }) => ({ runtime_id: "prologue", session_id: session.session_id });

    await lifecycle.removeProject("gone");
    for (const session of [ran, idle]) {
      await assert.rejects(lifecycle.read(ref(session)), { code: "agent.session_unknown" });
      assert.equal(await lifecycle.readOwner!(ref(session)), undefined, "its Host index went with it");
    }
    assert.deepEqual((await adapter.projectBoard!.read("gone")).items, []);
    await lifecycle.removeProject("gone");

    const alone = await adapter.createSession({ ...owner("kept"), title: "只删这一段" });
    await host.start("prologue", { ...owner("kept"), session: alone, directory, role_id: "reader", task: "看看这个目录" } as never, authority);
    for (const deadline = Date.now() + 10_000; (await adapter.projectBoard!.read("kept")).items.some(item => item.state === "running");) {
      if (Date.now() > deadline) throw new Error("the round never ended"); await new Promise(resolve => setTimeout(resolve, 20));
    }
    await lifecycle.erase(ref(alone));
    await assert.rejects(lifecycle.read(ref(alone)), { code: "agent.session_unknown" });
    assert.equal(await lifecycle.readOwner!(ref(alone)), undefined);
    await lifecycle.erase(ref(alone));

    assert.equal((await lifecycle.read(ref(kept))).view.state, "active");
    await lifecycle.remove(ref(removed));
    assert.deepEqual(await lifecycle.readOwner!(ref(removed)), owner("kept"), "a conversation taken off its board is not purged");
    assert.equal((await lifecycle.read(ref(kept))).view.state, "active");
    await lifecycle.removeProject("kept");
    for (const session of [kept, removed]) assert.equal(await lifecycle.readOwner!(ref(session)), undefined, "its project's deletion takes it along");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
