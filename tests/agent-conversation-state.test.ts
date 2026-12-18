import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentRunRef, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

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
    const turn = script.shift();
    assert.ok(turn, "the model was asked more often than the script answers");
    return response(await turn(text, { board: at?.[1] ?? "", version: Number(at?.[2] ?? 0) }));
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
  return { at, queue, session, seen, owner,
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
const finish = (node: string): Turn => (_seen, at) => ({ name: "board-report", input: { ...at, node, state: "succeeded", note: "核对过" } });

test("a goal keeps the round going until the tasks opened for it are finished, whatever the model says and whatever else is on the board", { timeout: 60_000 }, async t => {
  const c = await conversation(t, [
    // A task from before the goal stays unfinished: it must not hold the goal back.
    () => openTask("old", "以前没做完的事"), () => "先放着。",
    () => openTask("draft", "写提醒"), () => "已经全部完成！", finish("draft"), () => "写好了。",
  ]);
  await ended(c.at.adapter, await c.start("先开个头"));
  await c.at.adapter.conversation!.setGoal(c.session, { description: "  写好志愿者提醒\n发给全部人  " });
  assert.deepEqual((await c.at.adapter.conversation!.read(c.session)).goal, { description: "  写好志愿者提醒\n发给全部人  ", state: "open" });

  const done = await ended(c.at.adapter, await c.start("开始吧"));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.match(c.seen[2]!, /写好志愿者提醒\\+n发给全部人/, "the round is told the goal in the person's words");
  assert.match(c.seen[4]!, /Not done yet/, "saying it is finished does not end the round while its task is open");
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal?.state, "met");
  assert.equal((await c.at.adapter.conversationBoard!.read(c.session)).tasks.find(task => task.id === "old")?.state, "running");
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

test("a plugin's own check is asked only once the goal's tasks are finished, and its answer decides", { timeout: 60_000 }, async t => {
  const asked: Array<{ reference: unknown; input: { goal: unknown; board: { tasks: unknown[] } } }> = [], answers = ["continue", "met"];
  const manifest = { ...codingAgentManifest, conversation_board: { goal_verifier_action: "fixture.verify-goal" } };
  const c = await conversation(t, [
    () => openTask("draft", "写提醒"), () => "写完了。", finish("draft"), () => "好了。", () => "补上了电话。",
  ], manifest);
  await c.at.adapter.conversation!.setGoal(c.session, { description: "写好提醒，要有电话" });
  const actions = async () => ({ discover: async () => [], discoverOne: async () => undefined,
    invoke: async (reference: unknown, input: never) => { asked.push({ reference, input }); return { status: answers.shift() }; } });
  const done = await ended(c.at.adapter, await c.start("开始吧", c.session, {}, { actions }));
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(asked.length, 2, "not asked while the task was open");
  assert.deepEqual(asked[0]!.reference, { capability_id: "fixture.verify-goal", provider_id: c.owner.plugin_id });
  assert.deepEqual(asked[0]!.input.goal, { description: "写好提醒，要有电话" });
  assert.equal(asked[0]!.input.board.tasks.length, 1);
  assert.deepEqual(done.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text), ["写完了。", "好了。", "补上了电话。"], "each reply stands by itself");
  assert.equal((await c.at.adapter.conversation!.read(c.session)).goal?.state, "met");
});

const plan = { source: { version_uuid: randomUUID() }, title: "写志愿者提醒",
  steps: [{ id: "step-1", title: "写提醒", acceptance: "提醒写好" }, { id: "step-2", title: "发出去", acceptance: "发给全部志愿者" }] };
const withPlan = { execution_plan: plan, text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] };

test("a conversation goes on in a fresh session with its board, goal, pause and history, and keeps them across a restart", { timeout: 90_000 }, async t => {
  const c = await conversation(t, [
    () => ({ name: "board-open", input: { node: "plan-1.step-1" } }), finish("plan-1.step-1"), () => ({ name: "board-open", input: { node: "plan-1.step-2" } }),
    (_seen, at) => ({ name: "board-report", input: { ...at, node: "plan-1.step-2", state: "blocked", note: "等名单" } }), () => "第一步好了，第二步等名单。",
    () => "接着看。",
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
  assert.equal((await adapter.sessionLifecycle!.read(c.session)).view.state, "archived");
  await c.restart();
  const state = await c.at.adapter.conversation!.read(next);
  assert.deepEqual(state, { session: next, continues: c.session, step_pause_mode: "ask_before_next_step", goal: { description: "发出提醒", state: "open" } });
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
  const c = await conversation(t, [() => openTask("draft", "写提醒"), finish("draft"), () => openTask("send", "发出去"), () => openTask("check", "核对名单"), () => "都开好了。"]);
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
  // After a restart the branch still says where it came from, and its carried-over rounds need no checking before it goes on.
  await c.restart();
  assert.deepEqual((await c.at.adapter.readSession(branch)).forked_from, origin);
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

test("handing the next step to a sub-task waits for the person's yes too", { timeout: 60_000 }, async t => {
  // The coordinator hands its second step to a child role, whose character is offered to it by id.
  const handOut = (seen: string) => ({ name: "dispatch-subagent", input: { idempotencyKey: "send", instruction: "发出去", character: /molis-child-[0-9a-f-]{36}/.exec(seen)![0] } });
  const c = await conversation(t, [() => openTask("draft", "写提醒"), finish("draft"), handOut, () => "先停在这里。"]);
  await c.at.adapter.conversation!.setStepPause(c.session, "ask_before_next_step");
  const run = await c.start("开始吧", c.session, { role_id: "coordinator" });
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
