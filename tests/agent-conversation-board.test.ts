import { compactionAnswer } from "./fixtures/compaction.js";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { QUESTION_CARD_TYPES } from "@molis-ai/molis-work-app-local-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentConversationBoardView, AgentRunRef, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { goalVerifier } from "../horizontal/agent-host/dist/adapters/prologue-board-view.js";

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
  return { adapter, session, start };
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

// 2A-2: two waits side by side in one conversation. The round that goes on with the first step cannot report what came back under the
// second, whose wait starts a round of its own.
test("a round is not held by a step whose wait goes on in a round of its own, nor by what came back under it", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], assignee: { kind: "session", id: "talk" }, attempts: [], reports: [], ...more });
  const mine = step("module", "succeeded", { addedIn: { run: "before" }, attempts: [{ run: { id: "now" }, generation: 1 }] }), back = step("docs.part", "running", { parent: "docs" });
  const check = goalVerifier({ held: () => false, check: () => undefined } as never);
  const standing = async (...nodes: object[]) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes: [mine, ...nodes] } } as never)).status;
  assert.equal(await standing(step("docs", "waiting"), back), "met", "its wait is still open");
  assert.equal(await standing(step("docs", "ready", { continuation: { state: "eligible" } }), back), "met", "its wait is over and the platform starts its round");
  assert.equal(await standing(step("docs", "running", { continuation: { state: "started" } }), back), "continue", "taken up in this round, what came back is this round's to finish");
  assert.equal(await standing(step("print", "ready")), "continue", "the list it took a step of again counts whole");
});

// 2A-2: the Host waits for the parts a work handed out again and again. The runtime sends nobody who waits back to their steps, but between
// one wait and the next it sees none open and asks.
test("a work with a part out with another session is not sent back to its own steps, and is once that part has ended", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], attempts: [], reports: [], ...more });
  const check = goalVerifier({ held: () => false, check: () => undefined } as never), at = (id: string) => ({ parent: "work", assignee: { kind: "session", id } });
  const standing = async (part: string) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes: [
    step("work", "running", { assignee: { kind: "session", id: "talk" } }), step("part-1", part, at("helper")), step("tidy", "ready", { parent: "work", addedIn: { run: "now", modelCall: "c" } })] } } as never)).status;
  assert.equal(await standing("running"), "met");
  assert.equal(await standing("succeeded"), "continue");
  // A part stands on the board of the conversation that handed it out: another part of that one is not its to wait for, so it finishes its own steps.
  const part = async (step_of: string) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes: [
    step("work", "running", { assignee: { kind: "session", id: "parent" } }), step("mine", "running", at("talk")), step("part-1", step_of, at("helper")),
    step("tidy", "ready", { parent: "mine", addedIn: { run: "now", modelCall: "c" } })] } } as never)).status;
  assert.deepEqual([await part("running"), await part("succeeded")], ["continue", "continue"]);
});

// 2A-2: what a step's helper left unfinished under it is that step's, whoever tried it first.
test("a round goes on with what a sub-task left unfinished under a step of its own, and leaves an earlier list alone while it does something new", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], attempts: [], reports: [], ...more });
  const check = goalVerifier({ held: () => false, check: () => undefined } as never), by = (run: string) => ({ attempts: [{ run: { id: run }, generation: 1 }] });
  const standing = async (...nodes: object[]) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes } } as never)).status;
  const part = step("docs.part", "running", { parent: "docs", ...by("helper") });
  assert.equal(await standing(step("docs", "running", by("now")), part), "continue");
  assert.equal(await standing(step("docs", "running", by("before")), part, step("typo", "succeeded", by("now"))), "met");
});

// 2A-3: a step the person put on the list is part of it, for a round that works from the list and for no other.
test("a round goes on with a step the person added while it works on its list, and one that only answers does not", async () => {
  const step = (id: string, state: string, more: object = {}) => ({ id, generation: 1, title: id, state, dependsOn: [], attempts: [], reports: [], ...more });
  const check = goalVerifier({ held: () => false, check: () => undefined } as never), added = step("user-1a2b3c", "ready");
  const standing = async (...nodes: object[]) => (await check({ session: { id: "talk" }, run: { id: "now" }, params: { own: true }, signal: new AbortController().signal, board: { ref: { id: "board" }, nodes } } as never)).status;
  assert.equal(await standing(step("draft", "succeeded", { addedIn: { run: "now" } }), added), "continue");
  assert.equal(await standing(step("draft", "succeeded", { addedIn: { run: "before" } }), added), "met");
});
