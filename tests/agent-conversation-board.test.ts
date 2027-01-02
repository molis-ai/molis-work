import { compactionAnswer } from "./fixtures/compaction.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host/testing";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { createWorkStandings, stepWorkReader, type WorkPorts } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentBoardChange, AgentConversationBoardView, AgentRunRef, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { conversationBoardView, goalVerifier } from "../horizontal/agent-host/dist/adapters/prologue-board-view.js";
import { stoppedByThem, wholeGoal } from "../horizontal/agent-host/dist/adapters/prologue-goal.js";

const response = (text: string, tool?: { name: string; input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "call-" + randomUUID(), name: tool.name, input: tool.input } });
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } }); }
  emit("content_block_stop", { index: 0 }); emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } }); emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

const plan = { source: { version_uuid: randomUUID() }, title: "写志愿者提醒",
  steps: [{ id: "step-1", title: "写提醒", acceptance: "提醒写好" }, { id: "step-2", title: "发出去", acceptance: "发给全部志愿者" }] };

/** A Coding conversation whose model is `reply`: it is told the round's step board, which turn this is and its own adapter. */
async function conversation(t: TestContext, reply: (turn: number, board: AgentStepBoard, adapter: Adapter) => Promise<Response> | Response) {
  const root = await mkdtemp(join(tmpdir(), "molis-conversation-board-"));
  const home = await mkdtemp(join(tmpdir(), "molis-conversation-board-home-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  const run = Promise.withResolvers<AgentRunRef>();
  let turn = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    return reply(++turn, (await adapter.read(await run.promise)).step_board!, adapter);
  });
  const adapter = await createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService({ cautious: ["board"] }), boardPermission: sameProjectBoards,
    app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), questionTypes: QUESTION_CARD_TYPES,
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), permissions: testPermissionService({ cautious: ["board"] }) });
  host.register(adapter);
  const directory = { canonical_path: root, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "志愿者提醒" });
  const start = async () => {
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "写志愿者提醒。", execution_plan: plan,
      text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    run.resolve(started.ref);
    return started.ref;
  };
  /** Another round of the same conversation, in the person's words. */
  const say = async (task: string) => (await host.start("prologue", { ...owner, session, directory, role_id: "builder", task }, { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] })).ref;
  return { adapter, session, start, say };
}
type Adapter = Awaited<ReturnType<typeof createPrologueNodeAdapter>>;

// 91-2T: the conversation board a page shows is the board the AI works on, read by the Host. The AI here has taken up a step and
// not written a single note when the page looks, and the board still says who holds what, where each stands and since when.
test("with no note from the AI, the conversation board still shows who holds each task, where it stands and since when", { timeout: 45_000 }, async t => {
  let during: AgentConversationBoardView | undefined;
  const { adapter, session, start } = await conversation(t, async (turn, board, adapter) => {
    if (turn === 1) return response("", { name: "board-open", input: { node: `plan-${board.plan}.step-1` } });
    if (turn === 2) during = await adapter.conversationBoard!.read(session);
    // The round keeps to its plan, so it finishes both steps before its last words.
    const finish = (step: string) => response("", { name: "board-report", input: { board: board.taskboard_id, version: board.version, node: `plan-${board.plan}.${step}`, state: "succeeded", note: "写好了" } });
    if (turn === 2) return finish("step-1");
    if (turn === 3) return response("", { name: "board-open", input: { node: `plan-${board.plan}.step-2` } });
    if (turn === 4) return finish("step-2");
    return response("都写好了。");
  });

  // A page follows the board from before the round starts: what it has first is the empty board, then each change in order.
  const frames: AgentConversationBoardView[] = [];
  let failures = 0;
  const stop = adapter.conversationBoard!.observe(session, view => frames.push(view), () => failures++);
  t.after(stop);
  await until(() => frames.length > 0);
  assert.deepEqual(frames[0]!.tasks, []);

  const started = await start();
  const done = await until(async () => { const view = await adapter.read(started); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
  assert.equal(done.phase, "completed", done.stop_reason);

  // While the round held the step: this conversation holds it, it is under way, and it has started; the next one waits on it.
  const [writing, sending] = during!.tasks;
  assert.equal(writing!.state, "running");
  assert.deepEqual(writing!.holder, { kind: "session", relation: "self", session_id: session.session_id });
  assert.equal(writing!.attempt?.session_id, session.session_id);
  assert.equal(writing!.attempt?.run_id, started.run_id);
  assert.equal(typeof writing!.started_at_ms, "number");
  assert.equal(sending!.state, "queued");
  assert.equal(sending!.started_at_ms, undefined);
  // The titles are the confirmed plan's, not words the model wrote on the board.
  assert.deepEqual(during!.tasks.map(task => [task.title, task.title_from]), [["写提醒", "host"], ["发出去", "host"]]);

  // The page saw the same board, version by version, and never an old one after a newer one.
  const versions = frames.map(view => view.version);
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
  assert.equal(new Set(versions).size, versions.length);
  assert.equal(failures, 0);
  const now = await adapter.conversationBoard!.read(session);
  await until(() => frames.at(-1)!.version === now.version);
  assert.deepEqual(frames.at(-1), now);

  // Leaving stops it: no frame after.
  stop();
  const seen = frames.length;
  await adapter.conversationBoard!.read(session);
  assert.equal(frames.length, seen);
});

// A running task whose round stops to ask the person is the person's: a question and an approval alike. The board itself still
// says the task is running, so the Host adds this from the round, and a page following the board sees it change.
for (const [what, tool, phase] of [
  ["a question", { name: "ask-user", input: { why: "发给谁", questions: [{ id: "who", type: "text", prompt: "发给哪些志愿者？" }] } }, "awaiting-input"],
  ["an approval", { name: "run-command", input: { executable: "node", argv: ["-e", "process.exit(0)"] } }, "awaiting-review"],
] as const) {
  test(`a running task whose round waits for ${what} is the person's on the board`, { timeout: 45_000 }, async t => {
    const { adapter, session, start } = await conversation(t, async (turn, board) =>
      turn === 1 ? response("", { name: "board-open", input: { node: `plan-${board.plan}.step-1` } }) : turn === 2 ? response("", tool) : response("好了。"));
    const frames: AgentConversationBoardView[] = [];
    let failures = 0;
    const stop = adapter.conversationBoard!.observe(session, view => frames.push(view), () => failures++);
    const started = await start();
    await until(async () => (await adapter.read(started)).phase === phase || undefined);
    const writing = (await adapter.conversationBoard!.read(session)).tasks[0]!;
    assert.equal(writing.state, "waiting");
    assert.equal(writing.attempt?.run_id, started.run_id, "the task still leads to the round that asks");
    await until(() => frames.at(-1)?.tasks[0]?.state === "waiting" || undefined);
    stop();
    assert.equal(failures, 0);
  });
}

// A plain conversation has no step of the platform's own that its rounds stand on, as a work does: what tells there is the round that took the step up.
test("a step whose round the person stopped is said to be nobody's, also while a round talks of something else, until one takes it up again", { timeout: 60_000 }, async t => {
  const holds = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  t.after(() => holds.forEach(one => one.resolve()));
  let node = "", at = 0;
  const { adapter, session, start, say } = await conversation(t, async (turn, board) => {
    if (turn === 1) return response("", { name: "board-open", input: { node: node = `plan-${board.plan}.step-1` } });
    if (turn === 4) return response("", { name: "board-open", input: { node } });
    await holds[at++]!.promise;
    return response("好。");
  });
  const states = async () => (await adapter.conversationBoard!.read(session)).tasks.map(task => task.state), frames: string[] = [];
  t.after(adapter.conversationBoard!.observe(session, view => { if (view.tasks[0]) frames.push(view.tasks[0].state); }, () => frames.push("unreadable")));
  const over = (ref: AgentRunRef) => until(async () => (await adapter.read(ref)).ended_at || undefined);
  const first = await start();
  await until(() => at === 1 || undefined);
  assert.deepEqual(await states(), ["running", "queued"]);
  await adapter.control(first, { kind: "stop" });
  await over(first);
  await until(() => frames.at(-1) === "held" || undefined);
  assert.deepEqual(await states(), ["held", "queued"], "the page is told without asking, and what it asks says the same");

  const second = await say("现在到哪一步了？");
  await until(() => at === 2 || undefined);
  assert.deepEqual(await states(), ["held", "queued"], "this round has not taken it up");
  holds[1]!.resolve();
  await over(second);
  const third = await say("接着写提醒。");
  await until(() => at === 3 || undefined);
  assert.deepEqual(await states(), ["running", "queued"]);
  assert.deepEqual(frames.filter((state, index) => state !== frames[index - 1]), ["queued", "running", "held", "running"]);
  await adapter.control(third, { kind: "stop" });
  await over(third);
});

// Where a round leaves nothing on the step itself, what the step is under tells: a work's rounds stand on its root, a part's on the part (#3746).
test("a step still open is nobody's once no round stands on it or on what it is under, and a part only once its round was cut off", () => {
  const PART = "p-0123abcd-012", talk = { kind: "session", id: "talk" }, coder = { kind: "session", id: "coder" };
  const step = (id: string, more: object = {}) => ({ id, generation: 1, title: id, state: "running", dependsOn: [], assignee: talk, attempts: [], reports: [], ...more });
  const on = (state: string, code?: string) => ({ attempts: [{ generation: 1, session: talk, run: { id: "r" }, state, startedAtMs: 0, ...(code ? { reason: { code } } : {}) }] });
  const seen = (...nodes: object[]) => Object.fromEntries(conversationBoardView({ subagents: { list: () => [] }, waits: { list: () => [] } } as never, { ref: { id: "board" }, version: 1, nodes } as never, "talk",
    new Map([["coder", { plugin: "coding", own: false, part: true }]]), () => undefined).tasks.map(task => [task.id, task.state]));
  const work = (root: object) => seen(step("work", root), step("a", { parent: "work" }), step("a.1", { parent: "a" }));
  assert.deepEqual(work(on("running")), { a: "running", "a.1": "running" });
  assert.deepEqual(work(on("settled")), { a: "held", "a.1": "held" });
  assert.deepEqual(work({ ...on("settled"), state: "waiting" }), { a: "running", "a.1": "running" }, "it goes on by itself once the wait is over");
  // Given back to a plain conversation by a sub-task that ended: whoever took up the step above it is on it.
  const back = (above: object) => seen(step("docs", above), step("docs.part", { parent: "docs", generation: 2 }));
  assert.deepEqual([back(on("running")), back(on("settled"))], [{ docs: "running", "docs.part": "running" }, { docs: "held", "docs.part": "held" }]);
  const part = (at: object) => seen(step("work", on("running")), step(PART, { parent: "work", assignee: coder, ...at }), step("b", { parent: PART, assignee: coder }));
  assert.deepEqual(part(on("settled")), { [PART]: "running", b: "running" }, "between two of its rounds it is still being done");
  assert.deepEqual(part(on("settled", "RUN_CANCELLED")), { [PART]: "held", b: "held" });
});

// 2A-2: two waits side by side in one conversation. The round that goes on with the first step cannot report what came back under the
// second, whose wait starts a round of its own.
test("a round is not held by a step whose wait goes on in a round of its own, nor by what came back under it", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], assignee: { kind: "session", id: "talk" }, attempts: [], reports: [], ...more });
  const mine = step("module", "succeeded", { addedIn: { run: "before" }, attempts: [{ run: { id: "now" }, generation: 1 }] }), back = step("docs.part", "running", { parent: "docs" });
  let looked = 0;
  const check = goalVerifier({ held: () => false, check: () => undefined, tellUnsettled: async () => { looked++; return false; } } as never);
  const standing = async (...nodes: object[]) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes: [mine, ...nodes] } } as never)).status;
  assert.equal(await standing(step("docs", "waiting"), back), "met", "its wait is still open");
  assert.equal(await standing(step("docs", "ready", { continuation: { state: "eligible" } }), back), "met", "its wait is over and the platform starts its round");
  assert.equal(await standing(step("docs", "running", { continuation: { state: "started" } }), back), "continue", "taken up in this round, what came back is this round's to finish");
  assert.equal(await standing(step("print", "ready")), "continue", "the list it took a step of again counts whole");
  assert.equal(looked, 0, "the work goes on, so what it changed is not looked at yet (115-7)");
  assert.deepEqual([await standing(step("docs", "succeeded")), looked], ["met", 1], "all of it is over: now it is");
});

// 2A-2: the Host waits for the parts a work handed out again and again. The runtime sends nobody who waits back to their steps, but between
// one wait and the next it sees none open and asks.
test("a work with a part out with another session is not sent back to its own steps, and is once that part has ended", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], attempts: [], reports: [], ...more });
  let looked = 0;
  const check = goalVerifier({ held: () => false, check: () => undefined, tellUnsettled: async () => { looked++; return false; } } as never), at = (id: string) => ({ parent: "work", assignee: { kind: "session", id } });
  const standing = async (part: string) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes: [
    step("work", "running", { assignee: { kind: "session", id: "talk" } }), step("part-1", part, at("helper")), step("tidy", "ready", { parent: "work", addedIn: { run: "now", modelCall: "c" } })] } } as never)).status;
  assert.equal(await standing("running"), "met");
  assert.equal(await standing("succeeded"), "continue");
  // A part stands on the board of the conversation that handed it out: another part of that one is not its to wait for, so it finishes its own steps.
  const part = async (step_of: string) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes: [
    step("work", "running", { assignee: { kind: "session", id: "parent" } }), step("mine", "running", at("talk")), step("part-1", step_of, at("helper")),
    step("tidy", "ready", { parent: "mine", addedIn: { run: "now", modelCall: "c" } })] } } as never)).status;
  assert.deepEqual([await part("running"), await part("succeeded")], ["continue", "continue"]);
  assert.equal(looked, 0, "it ends for what the part brings, not because it is done (115-7)");
});

// 2A-2: what a step's helper left unfinished under it is that step's, whoever tried it first.
test("a round goes on with what a sub-task left unfinished under a step of its own, and leaves an earlier list alone while it does something new", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], attempts: [], reports: [], ...more });
  const check = goalVerifier({ held: () => false, check: () => undefined, tellUnsettled: async () => false } as never), by = (run: string) => ({ attempts: [{ run: { id: run }, generation: 1 }] });
  const standing = async (...nodes: object[]) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes } } as never)).status;
  const part = step("docs.part", "running", { parent: "docs", ...by("helper") });
  assert.equal(await standing(step("docs", "running", by("now")), part), "continue");
  assert.equal(await standing(step("docs", "running", by("before")), part, step("typo", "succeeded", by("now"))), "met");
});

// 2A-3: a step the person put on the list is part of it, for a round that works from the list and for no other.
test("a round goes on with a step the person added while it works on its list, and one that only answers does not", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], attempts: [], reports: [], ...more });
  const check = goalVerifier({ held: () => false, check: () => undefined, tellUnsettled: async () => false } as never), added = step("user-1a2b3c", "ready");
  const standing = async (...nodes: object[]) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes } } as never)).status;
  assert.equal(await standing(step("draft", "succeeded", { addedIn: { run: "now" } }), added), "continue");
  assert.equal(await standing(step("draft", "succeeded", { addedIn: { run: "before" } }), added), "met");
});

// 117-2 「完成条件」: a goal of the whole board, written at 1970-01-01T00:00:01Z. What stands for what, on the board alone.
const PART = "p-0123abcd-012", GOAL = { with_open_steps: true as const, set_at: new Date(1_000).toISOString() };
const node = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, parent: "work", dependsOn: [], assignee: { kind: "session", id: "talk" }, attempts: [], reports: [],
  ...(["succeeded", "failed", "cancelled"].includes(state) ? { endedAtMs: 2_000 } : {}), ...more });
const began = { assignee: { kind: "session", id: "helper" }, attempts: [{ run: { id: "theirs" }, session: { id: "helper" }, generation: 1 }] }, down = { abandoned: { atMs: 2_000, note: "另外办成了" } };
const root = { ...node("work", "running"), parent: undefined };
const whole = (...nodes: object[]) => { const { open, cancelled, done, total } = wholeGoal({ ref: { id: "board" }, nodes: [root, ...nodes] } as never, GOAL, "talk"); return { done, total, open: open.map(one => one.id), cancelled: cancelled.map(one => one.id) }; };

test("完成条件 a failed part is stood for only by the conversation sending it on: not by what the person asks there, nor by a call that never started", () => {
  const failed = node(PART, "failed", began);
  assert.deepEqual(whole(failed), { done: 0, total: 1, open: [PART], cancelled: [] });
  assert.deepEqual(whole(failed, node(`${PART}.r1`, "succeeded", began)), { done: 0, total: 1, open: [PART], cancelled: [] }, "the person asked why, and was answered");
  assert.deepEqual(whole(failed, node(`${PART}.f1`, "cancelled")), { done: 0, total: 1, open: [PART], cancelled: [`${PART}.f1`] }, "refused before anything ran");
  assert.deepEqual(whole(failed, node(`${PART}.f1`, "running", began)), { done: 0, total: 1, open: [`${PART}.f1`], cancelled: [] });
  assert.deepEqual(whole(failed, node(`${PART}.f1`, "succeeded", began)), { done: 1, total: 1, open: [], cancelled: [] });
  assert.deepEqual(whole(failed, node(`${PART}.f1`, "failed", began)).open, [`${PART}.f1`]);
  assert.deepEqual(whole(node(PART, "succeeded", began), node(`${PART}.r1`, "failed", began)), { done: 1, total: 1, open: [], cancelled: [] }, "what they asked there later does not take it back");
});

test("完成条件 each of the board's own tasks is one thing: nothing under it is achieved, missing or in the way by itself", () => {
  const inside = [node("x", "failed", { parent: PART }), node("y", "succeeded", { parent: PART }), node("z", "ready", { parent: PART })], stopped = { ...began, reports: [{ human: { id: "person" } }] };
  assert.deepEqual(whole(node(PART, "running", began), ...inside), { done: 0, total: 1, open: [PART], cancelled: [] });
  assert.deepEqual(whole(node(PART, "failed", began), ...inside), { done: 0, total: 1, open: [PART], cancelled: [] });
  assert.deepEqual(whole(node(PART, "failed", { ...began, ...down }), ...inside, node("own", "succeeded")), { done: 1, total: 1, open: [], cancelled: [] });
  assert.deepEqual(whole(node(PART, "cancelled", stopped), ...inside), { done: 0, total: 0, open: [], cancelled: [PART] }, "stopped half-way, nothing was achieved");
  assert.deepEqual(whole(node(PART, "succeeded", began), ...inside), { done: 1, total: 1, open: [], cancelled: [] });
});

test("完成条件 what had ended when it was written does not count, a step that failed only with the one before it counts from then, and one held by a step put down sends the round on", async () => {
  assert.deepEqual(whole(node("old", "succeeded", { endedAtMs: 1_000 }), node("gone", "failed", { endedAtMs: 500 }), node("with", "failed", { endedAtMs: undefined, dependsOn: ["gone"] })), { done: 0, total: 0, open: [], cancelled: [] });
  assert.deepEqual(whole(node("a", "failed", down), node("b", "failed", { endedAtMs: undefined, dependsOn: ["a"] }), node("a2", "succeeded")).open, ["b"]);
  let looked = 0;
  const check = async (nodes: object[], asked = false) => { const board = { ref: { id: "board" }, nodes: [root, ...nodes] }; return (await goalVerifier({ held: () => false, check: () => undefined, tellUnsettled: async () => { looked++; return false; }, asked: () => asked, readBoard: async () => board, stopped: (of: never) => stoppedByThem(of, "talk", records()) } as never)(
    { session: { id: "talk" }, run: { id: "now" }, params: GOAL, signal: new AbortController().signal, board } as never)).status; };
  const waits = (more: object = {}) => node("b", "blocked", { dependsOn: ["a"], ...more });
  assert.equal(await check([node("a", "failed", down), node("a2", "succeeded"), waits()]), "continue");
  assert.equal(await check([node("a", "cancelled", { ...began, reports: [{ human: { id: "person" } }] }), node("a2", "succeeded"), waits()]), "park", "the person stopped what it waits for: whether it goes on is theirs to say");
  assert.equal(await check([node("a", "running", began), waits({ state: "not-started" })]), "park", "what it waits for is still being done");
  assert.equal(looked, 0, "what the work waits for is somebody else's to bring, so nothing of it is looked at yet (115-7)");
  assert.equal(await check([node("a", "ready")], true), "park", "the person asked something beside it");
  assert.equal(looked, 1, "what that changed is looked at");
  assert.equal(await check([node("a", "ready"), node("c", "succeeded", { addedIn: { run: "now" } })], true), "continue", "this round is at it");
  assert.equal(await check([node("a", "succeeded")]), "met");
  // What somebody else finished says nothing of the person's words until the conversation has looked at it.
  const back = node(PART, "succeeded", began), own = (startedAtMs: number, state = "succeeded") => node("look", state, { endedAtMs: 4_000, attempts: [{ run: { id: "now" }, session: { id: "talk" }, generation: 1, startedAtMs }] });
  assert.equal(await check([back]), "continue");
  assert.equal(await check([back], true), "park", "the person asked something beside it");
  assert.equal(await check([back, own(1_500)]), "continue", "begun before the part was back, it is no look at it");
  assert.equal(await check([back, own(2_500)]), "met");
  assert.equal(await check([back, own(2_500, "failed")]), "continue", "it was looked at and falls short");
  assert.equal(await check([back, node("user-1", "succeeded", { endedAtMs: 3_000, reports: [{ human: { id: "person" } }] })]), "met", "the person's own word");

  // Checking `takenUp >= brought` and `settled` must hold on the same own node, never stitched across a cut-off node and an earlier-started settled node.
  const cutOffAfterPart = node("look-cut", "succeeded", {
    endedAtMs: 3_000,
    attempts: [{ run: { id: "r-cut" }, session: { id: "talk" }, generation: 1, startedAtMs: 2_500, state: "settled", reason: { code: "RUN_CANCELLED" } }],
  });
  const settledBeforePart = node("earlier-settled", "succeeded", {
    endedAtMs: 4_000,
    attempts: [{ run: { id: "r-ok" }, session: { id: "talk" }, generation: 1, startedAtMs: 1_500, state: "settled" }],
  });
  assert.equal(wholeGoal({ ref: { id: "board" }, nodes: [root, back, cutOffAfterPart, settledBeforePart] } as never, GOAL, "talk").checked(), false);
  const settledAfterPart = node("look-ok", "succeeded", {
    endedAtMs: 3_500,
    attempts: [{ run: { id: "r-ok2" }, session: { id: "talk" }, generation: 1, startedAtMs: 2_500, state: "settled" }],
  });
  assert.equal(wholeGoal({ ref: { id: "board" }, nodes: [root, back, settledAfterPart, settledBeforePart] } as never, GOAL, "talk").checked(), true);
});

/** What the sessions keep: how a round of a part was ended, and which steps the conversation stopped itself. */
const records = (round: object = {}, stopped: string[] = []) => ({ read: async () => ({ attempts: [{ run_id: "theirs", ...round }] }), handouts: { load: async () => {}, of: () => [{ node_id: PART, part_id: "part", stopped }] } }) as never;

test("完成条件 a part that was stopped is the person's stop by the word kept with its round, unless the conversation stopped it or the platform did", async () => {
  const theirs = async (at: object, kept: never) => [...await stoppedByThem({ ref: { id: "board" }, nodes: [root, at] } as never, "talk", kept)], cut = node(PART, "cancelled", began), told = { stop_intent: "stopped" };
  assert.deepEqual(await theirs(cut, records(told)), [PART]);
  assert.deepEqual(await theirs(cut, records(told, [PART])), [], "the conversation stopped it itself");
  assert.deepEqual(await theirs(cut, records({ ...told, stop_category: "budget" })), [], "the platform did");
  assert.deepEqual(await theirs(cut, records()), [], "cut off: nobody stopped it");
  assert.deepEqual(await theirs(node(`${PART}.f1`, "cancelled"), records(told)), [], "nothing of it ran");
  assert.deepEqual(await theirs(node("a", "cancelled", { reports: [{ human: { id: "person" } }] }), records()), ["a"], "they said so on the board");
});

// P1-18: Coding builder has `board-revise`, and `molis-plan-kept` protects confirmed plans (including `add` under them),
// person-added `user-*` steps, and host `job.*` steps (including cancelled jobs so `depends-on` cannot revive them).
test("P1-18: Coding builder cannot inject sub-steps under a confirmed plan step via board-revise add", { timeout: 45_000 }, async t => {
  const toolResults: string[] = [];
  const root = await mkdtemp(join(tmpdir(), "molis-p1-18-plan-"));
  const home = await mkdtemp(join(tmpdir(), "molis-p1-18-plan-home-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  const run = Promise.withResolvers<AgentRunRef>();
  let turn = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body) as { messages?: Array<{ content?: unknown }> };
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    toolResults.push(JSON.stringify(body.messages ?? []));
    const board = (await adapter.read(await run.promise)).step_board!;
    turn += 1;
    if (turn === 1) return response("", { name: "board-revise", input: { board: board.taskboard_id, version: board.version, node: "injected", change: "add", title: "Unauthorized sub-step", parent: `plan-${board.plan}.step-1` } });
    if (turn === 2) return response("", { name: "board-open", input: { node: `plan-${board.plan}.step-1` } });
    if (turn === 3) return response("", { name: "board-report", input: { board: board.taskboard_id, version: board.version, node: `plan-${board.plan}.step-1`, state: "succeeded", note: "done 1" } });
    if (turn === 4) return response("", { name: "board-open", input: { node: `plan-${board.plan}.step-2` } });
    if (turn === 5) return response("", { name: "board-report", input: { board: board.taskboard_id, version: board.version, node: `plan-${board.plan}.step-2`, state: "succeeded", note: "done 2" } });
    return response("完成。");
  });
  const adapter = await createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService({ cautious: ["board"] }), boardPermission: sameProjectBoards,
    app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), questionTypes: QUESTION_CARD_TYPES,
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), permissions: testPermissionService({ cautious: ["board"] }) });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "plan guard" });
  const started = await host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "执行计划。", execution_plan: plan,
    text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] },
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
  run.resolve(started.ref);
  const done = await until(async () => { const view = await adapter.read(started.ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.ok(toolResults[1]!.includes("confirmed"), "molis-plan-kept must refuse adding a child under plan-1.step-1");
  assert.equal((await adapter.conversationBoard!.read(session)).tasks.some(task => task.id === "injected"), false);
});

test("P1-18: Coding builder cannot revise or add children under a person-added user-* step", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-p1-18-user-"));
  const home = await mkdtemp(join(tmpdir(), "molis-p1-18-user-home-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  let userStepId = "";
  let turn = 0;
  const toolResults: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body) as { messages?: Array<{ content?: unknown }> };
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    const serialized = JSON.stringify(body.messages ?? []);
    toolResults.push(serialized);
    const boardId = /Conversation board:\s*([^\s\\"]+)/u.exec(serialized)?.[1];
    assert.ok(boardId, "expected conversation board id in model context");
    const { version } = await adapter.conversationBoard!.read(session);
    turn += 1;
    if (turn === 1) return response("", { name: "board-revise", input: { board: boardId, version, node: userStepId, change: "depends-on", dependsOn: [] } });
    if (turn === 2) return response("", { name: "board-revise", input: { board: boardId, version, node: userStepId, change: "assignee" } });
    if (turn === 3) return response("", { name: "board-revise", input: { board: boardId, version, node: "under-user", change: "add", title: "Sub-step", parent: userStepId } });
    return response("知道了。");
  });
  const adapter = await createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService({ cautious: ["board"] }), boardPermission: sameProjectBoards,
    app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), questionTypes: QUESTION_CARD_TYPES,
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), permissions: testPermissionService({ cautious: ["board"] }) });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "user step guard" });
  const added = await adapter.collaboration!.revise!(session.session_id, { kind: "add", title: "人工核对" }, "user");
  userStepId = added.node;
  assert.match(userStepId, /^user-/u);
  const started = await host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "只回复即可。" },
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
  const done = await until(async () => { const view = await adapter.read(started.ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
  assert.equal(done.phase, "completed", done.stop_reason);
  for (const idx of [1, 2, 3]) assert.ok(toolResults[idx]!.includes("confirmed"), `turn ${idx} board-revise on user-* must be denied`);
  const tasks = (await adapter.conversationBoard!.read(session)).tasks;
  assert.deepEqual(tasks.map(task => task.id), [userStepId]);
});

test("P1-18: Coding builder cannot revise or revive a cancelled host job.* step via board-revise", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-p1-18-job-"));
  const home = await mkdtemp(join(tmpdir(), "molis-p1-18-job-home-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  let jobNodeId = "";
  let boardId = "";
  let turn = 0;
  const toolResults: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body) as { messages?: Array<{ content?: unknown }> };
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    toolResults.push(JSON.stringify(body.messages ?? []));
    const { version } = await adapter.conversationBoard!.read(session);
    turn += 1;
    if (turn === 1) return response("", { name: "board-revise", input: { board: boardId, version, node: jobNodeId, change: "depends-on", dependsOn: [] } });
    if (turn === 2) return response("", { name: "board-revise", input: { board: boardId, version, node: "under-job", change: "add", title: "Sub", parent: jobNodeId } });
    return response("明白了。");
  });
  const adapter = await createPrologueNodeAdapter({
    budgets: DEFAULT_ASSISTANT_BUDGETS, permissions: testPermissionService({ cautious: ["board"] }), boardPermission: sameProjectBoards,
    app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), questionTypes: QUESTION_CARD_TYPES,
    reviewQueue: new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), permissions: testPermissionService({ cautious: ["board"] }) });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "job step guard" });
  const boards = adapter.collaboration!.boards!;
  const { taskboard_id } = await boards.open({ session_id: session.session_id, title: "job step guard" });
  boardId = taskboard_id;
  const followed = await boards.follow({
    taskboard_id, key: `conversation.${session.session_id}.bg`, job_id: "bg-1", title: "Background build",
    query: { action: { provider_id: owner.plugin_id, capability_id: "coding.job.status" }, input: {}, path: ["status"], done: ["done"], failed: ["failed"] },
    every: { first_ms: 60_000, max_ms: 60_000 },
  });
  jobNodeId = followed.node_id;
  assert.match(jobNodeId, /^job\./u);
  await boards.end({ taskboard_id, node_id: jobNodeId, note: "Cancelled by user", actor_id: "user" });
  const started = await host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "只回复即可。" },
    { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
  const done = await until(async () => { const view = await adapter.read(started.ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
  assert.equal(done.phase, "completed", done.stop_reason);
  for (const idx of [1, 2]) assert.ok(toolResults[idx]!.includes("confirmed"), `turn ${idx} board-revise on job.* must be denied`);
  const cells = await boards.read(taskboard_id);
  const jobCell = cells.find(cell => cell.node_id === jobNodeId);
  assert.equal(jobCell?.state, "cancelled", "cancelled job.* step must NEVER be revived to ready");
});

// 115-2A 2A-3: the person changes the steps of a conversation's board, the AI's own and a confirmed plan's alike; the round running there is
// told by the Host, and opening a step shows what was done at it.
const reportBoardStep = (request: string, nodeId: string, state: string, version: number) =>
  cogniaScriptedResponse({ name: "board-report", input: { board: /Conversation board: ([\w-]+)/u.exec(request)![1], node: nodeId, state, note: "ok", version } });

function notedBoardChange(request: string, kind: string) {
  const texts: string[] = [], collect = (json: string) => { JSON.parse(json, (_key, value) => { if (typeof value === "string") texts.push(value); return value; }); };
  collect(request);
  for (const text of [...texts]) for (const line of text.split("\n")) if (line.startsWith('{"text":')) collect(line);
  return texts.flatMap(text => [...text.matchAll(/(HOST_[\w-]+)\n(.+)\nEND_\1/gu)].map(match => JSON.parse(match[2]!))).find(data => data.change?.kind === kind)?.change;
}

const ENDED_PHASES = ["completed", "failed", "stopped", "cancelled"];
const CODING_PLUGIN_ID = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const changesPlan = { source: { version_uuid: randomUUID() }, title: "Keep quotes", steps: [
  { id: "step-1", title: "Read the parser", acceptance: "Token kinds named" }, { id: "step-2", title: "Change the parser", acceptance: "Quotes kept" }, { id: "step-3", title: "Run the tests", acceptance: "All green" }] };

async function boardChangesConversation(t: TestContext, reply: (turn: number, request: string, board: AgentConversationBoardView) => Response | Promise<Response>) {
  const rootDir = await mkdtemp(join(tmpdir(), "molis-board-changes-")), home = await mkdtemp(join(tmpdir(), "molis-board-changes-home-"));
  await writeFile(join(rootDir, "note.txt"), "one\ntwo\n");
  t.after(() => Promise.all([rm(rootDir, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  let turn = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body), snapshot = compactionAnswer(body);
    return snapshot === undefined ? reply(++turn, init.body, await read()) : cogniaModelResponse(snapshot);
  });
  const permissions = testPermissionService(), reviewQueue = new AgentReviewQueue({ permissions });
  const adapter = await createPrologueNodeAdapter({ budgets: DEFAULT_ASSISTANT_BUDGETS, permissions, boardPermission: sameProjectBoards,
    app: { appId: randomUUID(), appVersion: "1.0.0" }, storageRoot: join(rootDir, "runtime"), reviewQueue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(() => adapter.close());
  const owner = { project_id: "board", plugin_id: CODING_PLUGIN_ID, install_id: "i", actor_id: "user" };
  const host = new AgentHost({ prompts: await registeredCodingPrompts(home, CODING_PLUGIN_ID), permissions });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Quotes" });
  const read = () => adapter.conversationBoard!.read(session);
  const start = async (task: string, extra: object = {}, manifest = codingAgentManifest) => (await host.start("prologue", { ...owner, session, directory: { canonical_path: rootDir, realpath_verified: true }, role_id: "builder", task, ...extra },
    { manifest, prompts: codingPrompts, authorizedDirectories: [rootDir] })).ref;
  return { adapter, session, reviewQueue, root: rootDir, read, start,
    startPlan: () => start("Follow the plan.", { execution_plan: changesPlan, text_materials: [{ material_id: "plan", source_version_uuid: changesPlan.source.version_uuid, title: changesPlan.title, text: JSON.stringify(changesPlan) }] }),
    change: (change: AgentBoardChange) => adapter.collaboration!.revise(session.session_id, change, "user"),
    end: async (ref: AgentRunRef) => until(async () => { const view = await adapter.read(ref); return ENDED_PHASES.includes(view.phase) ? view : undefined; }),
    lines: async () => { const { tasks } = await read(); return tasks.map(task => [task.title, task.state, (task.after ?? []).map(id => tasks.find(one => one.id === id)?.title ?? id).join("+"), task.holder?.kind ?? "nobody"].join(" | ")); },
    idOf: async (title: string) => (await read()).tasks.find(task => task.title === title)!.id };
}

test("the person rewords, orders, takes on, takes off and adds the AI's own steps while it works, and its next model call reads of each", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  let heard = "";
  const place = await boardChangesConversation(t, async (turn, request, board) => {
    const nodeOf = (title: string) => board.tasks.find(task => task.title === title)!.id;
    const done = (title: string) => reportBoardStep(request, nodeOf(title), "succeeded", board.version);
    switch (turn) {
      case 1: return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "look", title: "Look around" }, { id: "docs", title: "Write docs" }, { id: "ship", title: "Ship it", dependsOn: ["docs"] }, { id: "tidy", title: "Tidy up" }] } });
      case 2: return cogniaScriptedResponse({ name: "board-open", input: { node: "look" } });
      case 3: reached.resolve(); await go.promise; return done("Look around");
      case 4: heard = request; return cogniaScriptedResponse({ name: "board-open", input: { node: nodeOf("Write the README, in two parts: \"why\" & how") } });
      case 5: return done("Write the README, in two parts: \"why\" & how");
      case 6: return cogniaScriptedResponse({ name: "board-open", input: { node: nodeOf("Tell the team") } });
      case 7: return done("Tell the team");
      default: return cogniaModelResponse("Done.");
    }
  });
  const ref = await place.start("Get this out.");
  await reached.promise;
  const { tasks } = await place.read();
  assert.deepEqual(tasks.map(task => [task.id, task.changeable ?? false]), [["look", false], ["docs", true], ["ship", true], ["tidy", true]], "only what nobody has begun can be changed");

  // Other words: the new step stands exactly where the old one stood, and what waited for the old one waits for it.
  const words = "Write the README, in two parts: \"why\" & how";
  const reworded = await place.change({ kind: "rename", node: "docs", title: `  ${words}\n` });
  assert.deepEqual(await place.lines(), ["Look around | running |  | session", `${words} | queued |  | nobody`, `Ship it | queued | ${words} | nobody`, "Tidy up | queued |  | nobody"]);
  assert.equal(reworded.node, await place.idOf(words));
  assert.deepEqual((await place.read()).tasks.map(task => task.title_from), ["ai", "person", "ai", "ai"], "whose words each step is in");
  assert.equal(reworded.told, true);
  await place.change({ kind: "assign", node: "ship", to: "me" });
  await place.change({ kind: "remove", node: "tidy", reason: "not now" });
  await place.change({ kind: "add", title: "Tell the team" });
  // Last on the list, so it waits for what is last there; let it wait for nothing instead.
  assert.equal((await place.lines()).at(-1), "Tell the team | queued | Ship it | session");
  await place.change({ kind: "order", node: await place.idOf("Tell the team"), after: await place.idOf(words) });

  // A step under way stays as it is, and says so.
  for (const change of [{ kind: "rename", node: "look", title: "Look harder" }, { kind: "remove", node: "look" }, { kind: "order", node: "look", after: null }, { kind: "assign", node: "look", to: "me" }] as const)
    await assert.rejects(place.change(change), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-running" }, change.kind);
  go.resolve();
  assert.equal((await place.end(ref)).phase, "completed");

  // The Host's own note, in its own words. A plugin's page makes the change and its own code can too, so the note says that it was changed and
  // not by whom; what was typed there is data in it, exactly as it was.
  assert.match(heard, /The task board of this conversation was changed from its page while you work/);
  assert.doesNotMatch(heard, /The person changed|\\"source\\":\\"person\\"/);
  assert.deepEqual(notedBoardChange(heard, "rename"), { kind: "rename", node: "docs", title: `  ${words}\n` }, "the new words, untouched");
  for (const kind of ["assign", "remove", "add", "order"]) assert.ok(notedBoardChange(heard, kind), kind);
  // It did what is now its to do, and left the rest: the step the person took on and the one taken off.
  assert.deepEqual((await place.lines()).map(line => line.split(" | ").slice(0, 2).join(" | ")).sort(), ["Look around | done", "Ship it | waiting", "Tell the team | done", "Tidy up | skipped", `${words} | done`].sort());
  // What the person holds they finish themselves; a finished step takes no more changes.
  await place.change({ kind: "resolve", node: "ship", state: "succeeded" });
  await assert.rejects(place.change({ kind: "rename", node: "ship", title: "Ship again" }), { code: "agent.board_step_started", text_key: "workbench.agent-host.error.step-ended" });
});

test("a round that works in no folder is told of a change like any other", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  t.after(() => go.resolve());
  let heard = "";
  const place = await boardChangesConversation(t, async (turn, request) => {
    if (turn === 1) { reached.resolve(); await go.promise; return cogniaScriptedResponse({ name: "board-open", input: { id: "look", title: "Look around" } }); }
    if (turn === 2) heard = request;
    return cogniaModelResponse("Done.");
  });
  // One that hands nothing on: a helper works in a folder.
  const { subagents: _none, ...alone } = codingAgentManifest;
  const ref = await place.start("Get this out.", { directory: undefined }, { ...alone, roles: alone.roles.map(role => ({ ...role, host_tools: role.host_tools?.filter(tool => tool.startsWith("board-")) })) });
  await reached.promise;
  assert.equal((await place.change({ kind: "add", title: "Rename the button" })).told, true);
  go.resolve();
  await place.end(ref);
  assert.deepEqual(notedBoardChange(heard, "add"), { kind: "add", title: "Rename the button" });
});

test("with nothing running the change waits on the board for the next round, which reads it there and does it", { timeout: 60_000 }, async t => {
  let opening = "";
  const place = await boardChangesConversation(t, async (turn, request, board) => {
    if (turn === 1) return cogniaModelResponse("Hello.");
    if (turn === 2) { opening = request; return cogniaScriptedResponse({ name: "board-open", input: { node: board.tasks[0]!.id } }); }
    if (turn === 3) return reportBoardStep(request, board.tasks[0]!.id, "succeeded", board.version);
    return cogniaModelResponse("Done.");
  });
  await place.end(await place.start("Hi."));
  assert.deepEqual(await place.lines(), []);
  const added = await place.change({ kind: "add", title: "Rename the button" });
  assert.equal(added.told, false, "nobody is running to be told");
  await place.end(await place.start("Go on."));
  assert.match(opening, /Rename the button/);
  assert.deepEqual(await place.lines(), ["Rename the button | done |  | session"]);
  await assert.rejects(place.change({ kind: "add", title: "  \n" }), { code: "agent.plan_input_invalid" });
  await assert.rejects(place.change({ kind: "remove", node: "nowhere" }), { code: "agent.plan_step_unknown" });
});

test("a confirmed plan's steps are changed the same way, and the plan keeps counting what was put in and taken off", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const place = await boardChangesConversation(t, async (turn, request, board) => {
    if (turn === 1) return cogniaScriptedResponse({ name: "board-open", input: { node: "plan-1.step-1" } });
    if (turn === 2) { reached.resolve(); await go.promise; }
    const open = board.tasks.find(task => task.state === "running"), next = board.tasks.find(task => task.state === "queued" && (task.after ?? []).every(id => ["done", "skipped"].includes(board.tasks.find(one => one.id === id)?.state ?? "done")));
    return open ? reportBoardStep(request, open.id, "succeeded", board.version)
      : next ? cogniaScriptedResponse({ name: "board-open", input: { node: next.id } }) : cogniaModelResponse("Done.");
  });
  const ref = await place.startPlan();
  await reached.promise;
  // The last step first: it leaves its place, and what comes after stays in order.
  await place.change({ kind: "order", node: "plan-1.step-2", after: "plan-1.step-3" });
  assert.deepEqual(await place.lines(), ["Read the parser | running |  | session", "Run the tests | queued | Read the parser | session", "Change the parser | queued | Run the tests | session"]);
  const reworded = await place.change({ kind: "rename", node: "plan-1.step-3", title: "Run the parser tests" });
  assert.equal(reworded.node, "plan-1.user-1", "the new step is the plan's");
  const added = await place.change({ kind: "add", title: "Write a changelog" });
  assert.equal(added.node, "plan-1.user-2");
  assert.deepEqual(await place.lines(), ["Read the parser | running |  | session", "Run the parser tests | queued | Read the parser | session", "Change the parser | queued | Run the parser tests | session", "Write a changelog | queued | Change the parser | session"]);
  const during = (await place.adapter.read(ref)).step_board!;
  assert.deepEqual(during.nodes.map(item => [item.id, item.title, item.scope_removed ?? false, item.inserted?.acceptance]), [
    ["step-1", "Read the parser", false, undefined], ["user-1", "Run the parser tests", false, "All green"], ["step-2", "Change the parser", false, undefined],
    ["user-2", "Write a changelog", false, undefined], ["step-3", "Run the tests", true, undefined]]);
  await assert.rejects(place.change({ kind: "order", node: "plan-1.step-2", after: "plan-1.step-2" }), { code: "agent.plan_step_refused", text_key: "workbench.agent-host.error.step-dependencies" });
  go.resolve();
  const done = await place.end(ref);
  assert.equal(done.phase, "completed", done.stop_reason);
  assert.equal(done.step_board!.terminal, true, "the plan is finished with what the person put in it");
  // Its plan is over: a step added now is the conversation's, and opens no finished plan again.
  assert.match((await place.change({ kind: "add", title: "One more thing" })).node, /^user-/);
  assert.equal((await place.adapter.read(ref)).step_board!.terminal, true);
});

test("a command that failed and was run again only to be stopped still says what it came to, as its round does", async () => {
  const owner = { project_id: "p", plugin_id: "coding", install_id: "i", actor_id: "user" };
  type End = number | "stopped" | "running";
  const endOf = (end: End) => typeof end === "number" ? { command_end: end } : end === "stopped" ? { command_end: "cancelled" as const } : {};
  let reports: object[] = [];
  const read = (...ends: End[]) => {
    const kept = (id: string) => new TextEncoder().encode(JSON.stringify(id === "patch" ? { kind: "workspace-patch", path: "a.ts", baseExists: false, nextText: "1\n" }
      : { kind: "workspace-command-receipt", executable: "pnpm", argv: ["test"], receipt: { commandId: id, ...(typeof ends[Number(id)] === "number" ? { exitCode: ends[Number(id)] } : { cancelled: true }) } }));
    const activity = [{ call_id: "w", name: "write", activity_kind: "file-change", target: "a.ts", state: "completed" }, ...ends.map((end, id) => ({ call_id: `c${id}`, name: end === "running" ? "start-command" : "run-command", activity_kind: "command", target: "pnpm test", state: "completed", output: `started bg-${id}`, ...endOf(end) }))];
    const index = { owner, attempts: [{ run_id: "r", frozen: {} }] }, rounds: WorkPorts = { rounds: async () => index.attempts as never, read: async () => ({ ref: { session_id: "s", run_id: "r" }, phase: "completed", frozen: {}, activity, turns: [] }) as never, children: async () => [], stopped: async () => false, ends: async () => ({}), background: () => [] };
    return stepWorkReader({
      runtime: { effects: { get: () => ({ proposal: { reviewRef: { id: "patch" } } }) }, resources: { inspect: (ref: { id: string }) => ({ ref, byteLength: kept(ref.id).byteLength }), readChunk: async (ref: { id: string }) => ({ offset: 0, bytes: kept(ref.id), done: true }) },
        subagents: { list: () => [] }, background: { list: () => ends.flatMap((end, id) => end === "running" ? [{ id: `bg-${id}`, run: { id: "r" }, startedAtMs: 1 }] : []) } },
      index: { read: async () => index }, rounds, standings: createWorkStandings({ read: async () => structuredClone(index) as never, update: async () => {} }, rounds),
      boards: { read: async () => ({ nodes: [{ id: "fix", generation: 1, state: "succeeded", reports, attempts: [{ session: { id: "s" }, run: { id: "r" }, startedAtMs: 0, receipts: [{ kind: "file" }, ...ends.flatMap((end, id) => end === "running" ? [] : [{ kind: "command", commandId: String(id), receiptRef: { id: String(id) } }])] }] }] }) },
    } as unknown as Parameters<typeof stepWorkReader>[0])("s", "fix");
  }, work = async (...ends: End[]) => (await read(...ends)).commands;
  const cmd = { command: "pnpm test" };
  assert.deepEqual([await work(1, "stopped"), await work(1, 0), await work("stopped"), await work(1, "running")], [[{ ...cmd, end: 1, unpassed: true }], [{ ...cmd, end: 0 }], [{ ...cmd, end: "cancelled" }], [cmd]]);
  // What the Host writes to close a step for somebody is not what they said of it.
  const own = { note: "改好了。", madeIn: { run: "r" } }, hosts = { note: "This turn ended: completed", session: { id: "c" } };
  const said = async (...all: object[]) => { reports = all; return (await read()).said; };
  assert.deepEqual([await said(own, hosts), await said(hosts), await said()], ["改好了。", undefined, undefined]);
  // Taken up again in a later round, each file is read in the round that wrote it.
  const patches: Record<string, string> = { one: "first.ts", two: "second.ts", again: "first.ts" }, bytes = ({ id }: { id: string }) => new TextEncoder().encode(JSON.stringify({ kind: "workspace-patch", path: patches[id], baseExists: false, nextText: id }));
  const twice = async (...later: string[]) => (await stepWorkReader({ runtime: { effects: { get: (id: string) => ({ proposal: { reviewRef: { id } } }) }, resources: { inspect: (ref: { id: string }) => ({ ref, byteLength: bytes(ref).byteLength }), readChunk: async (ref: { id: string }) => ({ offset: 0, bytes: bytes(ref), done: true }) }, subagents: { list: () => [] }, background: { list: () => [] } },
    index: { read: async () => ({ owner, attempts: [] }) }, rounds: {}, standings: { left: async () => [] },
    boards: { read: async () => ({ nodes: [{ id: "fix", generation: 1, state: "succeeded", reports: [], attempts: [["one"], later].map((files, n) => ({ session: { id: "s" }, run: { id: `r${n}` }, startedAtMs: n, receipts: files.map(effectRef => ({ kind: "file", effectRef })) })) }] }) } } as unknown as Parameters<typeof stepWorkReader>[0])("s", "fix")).files.map(one => [one.path, one.run_id]);
  assert.deepEqual([await twice("two"), await twice("two", "again")], [[["first.ts", "r0"], ["second.ts", "r1"]], [["first.ts", "r1"], ["second.ts", "r1"]]]);
});

test("a step that only ran the tests answers for what the steps before it changed, and is clear once a later one has put it right", { timeout: 60_000 }, async t => {
  const tests = ["test ! -f broken", "true"].map(line => ({ name: "run-command", input: { executable: "bash", argv: ["-c", line] } })), started = { name: "start-command", input: { executable: "bash", argv: ["-c", "exit 4"] } };
  const steps = [{ name: "board-plan", input: { nodes: ["change", "check", "mend"].map(id => ({ id, title: id })) } },
    { name: "board-open", input: { node: "change" } }, { name: "write", input: { path: "broken", text: "1\n" } }, "change",
    { name: "board-open", input: { node: "check" } }, tests[0]!, started, "wait", "check",
    { name: "board-open", input: { node: "mend" } }, { name: "run-command", input: { executable: "rm", argv: ["broken"] } }, tests[0]!, "mend"] as const;
  const halfway = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const place = await boardChangesConversation(t, async (turn, request, board) => {
    const step = steps[turn - 1];
    if (turn === 10) { halfway.resolve(); await go.promise; }
    return step === undefined ? cogniaModelResponse("Done.") : step === "wait" ? cogniaScriptedResponse({ name: "await-commands", input: { handles: [/started (\S+) in the background/u.exec(request)![1]!] } })
      : typeof step === "string" ? reportBoardStep(request, step, "succeeded", board.version) : cogniaScriptedResponse(step);
  });
  const ref = await place.start("Change it, check it and mend it."), stepOf = async (id: string) => (await place.adapter.conversationBoard!.step(place.session, id)).commands.map(({ command, end, unpassed }) => [command, end, unpassed ?? false]);
  const allow = async () => { for (const review of place.reviewQueue.list("board").filter(one => place.reviewQueue.receipt(one.review_id)?.status === "pending"))
    await place.reviewQueue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }); };
  let half = false; void halfway.promise.then(() => { half = true; });
  await until(async () => { await allow(); return half || undefined; });
  assert.deepEqual(await stepOf("check"), [["bash -c 'test ! -f broken'", 1, true], ["bash -c 'exit 4'", 4, true]], "what it left in the background is among what it ran");
  go.resolve();
  await until(async () => { await allow(); return ENDED_PHASES.includes((await place.adapter.read(ref)).phase) || undefined; });
  assert.deepEqual(await stepOf("check"), [["bash -c 'test ! -f broken'", 1, false], ["bash -c 'exit 4'", 4, true]], "the last run of that one passed");
  assert.deepEqual(await stepOf("mend"), [["rm broken", 0, false], ["bash -c 'test ! -f broken'", 0, false]]);
});

test("opening a step shows the files it changed with their lines and the commands it ran with how each ended", { timeout: 60_000 }, async t => {
  const place = await boardChangesConversation(t, async (turn, request, board) => {
    switch (turn) {
      case 1: return cogniaScriptedResponse({ name: "board-plan", input: { nodes: [{ id: "fix", title: "Fix the note" }, { id: "later", title: "Later" }] } });
      case 2: return cogniaScriptedResponse({ name: "board-open", input: { node: "fix" } });
      case 3: return cogniaScriptedResponse({ name: "read", input: { path: "note.txt" } });
      case 4: return cogniaScriptedResponse({ name: "write", input: { path: "note.txt", text: "one\n2\nthree\n" } });
      case 5: return cogniaScriptedResponse({ name: "write", input: { path: "note.txt", text: "one\n2\n3\n" } });
      case 6: return cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["-e", "process.exit(3)"] } });
      case 7: return cogniaScriptedResponse({ name: "run-command", input: { executable: "node", argv: ["-e", "0"] } });
      case 8: return reportBoardStep(request, "fix", "succeeded", board.version);
      case 9: return cogniaScriptedResponse({ name: "board-open", input: { node: "later" } });
      case 10: return reportBoardStep(request, "later", "blocked", board.version);
      default: return cogniaModelResponse("Done.");
    }
  });
  const ref = await place.start("Fix the note.");
  await until(async () => {
    for (const review of place.reviewQueue.list("board").filter(one => place.reviewQueue.receipt(one.review_id)?.status === "pending"))
      await place.reviewQueue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
    return ENDED_PHASES.includes((await place.adapter.read(ref)).phase) || undefined;
  });
  const { said, generation, ...fixed } = await place.adapter.conversationBoard!.step(place.session, "fix");
  assert.deepEqual(fixed, { ended: "succeeded", run_id: ref.run_id, files: [{ path: "note.txt", added_lines: 2, removed_lines: 1, run_id: ref.run_id }],
    commands: [{ command: "node -e 'process.exit(3)'", end: 3, unpassed: true }, { command: "node -e 0", end: 0 }] }, "two writes of one file are one change; a command says how it ended, and which one is left");
  assert.ok(said, "what it reported stands beside that");
  assert.ok(Number.isSafeInteger(generation) && generation > 0, "which handling of the step this is, which a verdict is kept by");
  const later = await place.adapter.conversationBoard!.step(place.session, "later");
  assert.deepEqual([later.ended, later.files, later.commands], [undefined, [], []]);
  await assert.rejects(place.adapter.conversationBoard!.step(place.session, "nowhere"), { code: "agent.plan_step_unknown" });
});
