import { declaredPrompts } from "./fixtures/agent-prompts.js";
// P4-C2 (specs/prologue-adoption §6.0j): a person's change to a round's plan is the Agent Host's action
// `agent.collaboration.revise` (v1, v2 since receipts 3d-3 added `origin`), in place of the typed `agent.run.step-board.amend.v1`.
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, emptyCapabilityMatrix, registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { assertActionInput, compileActionSchema } from "@molis-ai/molis-work-kernel";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentHostCapabilities, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionRef, type AgentStepAmendment } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "owner" };
const input = { runtime_id: "fixture", session_id: "own-session", run_id: "own-run", amendment: { kind: "skip", node: "step-2", reason: "这次不做📝".repeat(100) + "\n原因的结尾" }, expected_version: 4 };

function registered() {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), handlers = new Map<string, Function>();
  const revised: Array<{ run: unknown; amendment: AgentStepAmendment; version: number | undefined; actor: string }> = [];
  // The round's own record: one supplement it read, one taken back, one it has received and not read yet.
  const turns = [{ turn_id: "t1", kind: "user", text: "顺便覆盖注册", steer: { id: "in-read", state: "read" } }, { turn_id: "t2", kind: "user", text: "算了", steer: { id: "in-withdrawn", state: "withdrawn" } },
    { turn_id: "t3", kind: "user", text: "再加个登出", steer: { id: "in-received", state: "received" } }];
  const adapter = { descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async readSession(ref: AgentSessionRef) { return { session: ref, owner, title: "Owned", runs: [{ session_id: "own-session", run_id: "own-run" }], latest_run: null }; },
    async read() { return { turns: structuredClone(turns) }; },
    collaboration: {
      async read() { return []; }, serveStarts() { return () => {}; }, async control() { throw new Error("not in this test"); },
      async revise(run: AgentRunRef, amendment: AgentStepAmendment, version: number | undefined, actor: string) { revised.push({ run, amendment, version, actor }); return { taskboard_id: "p", plan: 1, version: (version ?? 0) + 1, terminal: false, nodes: [] }; },
    },
  } as unknown as AgentRuntimeAdapter;
  host.register(adapter);
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: () => owner.project_id, authority: () => ({ manifest: { roles: [], prompts: [] }, authorizedDirectories: [] }) });
  const call = (value: Record<string, unknown>, invocation: Record<string, unknown>) => handlers.get(agentCollaborationActions.revise.capability_id)!({}, value, invocation);
  return { call, revised, handlers, turns };
}
const live = (assertAuthorityCurrent: () => void = () => {}, beforeEffect: () => Promise<void> = async () => {}) =>
  ({ consumer: "plugin" as const, plugin: { ...owner, assertActive() {}, declaration: { manifest: {} as never } }, assertAuthorityCurrent, beforeEffect });

test("revise is a plugin's action, and its schema refuses a change of the wrong shape before any handler runs", () => {
  const { action } = agentCollaborationActions.revise;
  assert.deepEqual([action.kind, action.effect, action.audiences], ["operation", "local_write", ["plugin"]]);
  const refused = (value: unknown) => assert.throws(() => assertActionInput(action.input_schema, value), (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid", JSON.stringify(value));
  refused({ ...input, amendment: { kind: "skip", node: "../x", reason: "x" } });
  refused({ ...input, amendment: { kind: "skip", node: "step-2", reason: 42 } });
  refused({ ...input, amendment: { kind: "rename", node: "step-2" } });
  refused({ ...input, amendment: { kind: "move", node: "step-2", direction: "left" } });
  refused({ ...input, amendment: { kind: "insert", after: "step-1", title: "t", acceptance: "a", mine: false } });
  refused({ ...input, amendment: { kind: "resolve", node: "user-1", state: "done", note: "x" } });
  refused({ ...input, expected_version: 0 });
  refused({ ...input, expected_version: 1.5 });
  // Who revises is the caller the Host passed: a name in the change or beside it is dropped (W1-b), and the change is the declared one.
  assert.deepEqual(assertActionInput(action.input_schema, { ...input, amendment: { kind: "skip", node: "step-2", reason: "x", by: "someone" } }),
    { ...input, amendment: { kind: "skip", node: "step-2", reason: "x" } });
  assert.deepEqual(assertActionInput(action.input_schema, { ...input, actor_id: "someone-else" }), input);
  const { expected_version: _version, ...without } = input;
  assert.deepEqual(assertActionInput(action.input_schema, without), without, "expected_version is optional (P1-06)");
  // RCPT-349: a new step may name one supplement, by its id only; nothing else takes one.
  refused({ ...input, amendment: { kind: "insert", after: "step-1", title: "t", acceptance: "a", origin: "" } });
  refused({ ...input, amendment: { kind: "insert", after: "step-1", title: "t", acceptance: "a", origin: ["in-read"] } });
  refused({ ...input, amendment: { kind: "insert", after: "step-1", title: "t", acceptance: "a", origin: { session_id: "other", input_id: "in-read" } } });
  refused({ ...input, amendment: { kind: "skip", node: "step-2", reason: "x", origin: "in-read" } });
  for (const amendment of [input.amendment, { kind: "skip", node: "step-2" }, { kind: "skip", node: "step-2", reason: "   " }, { kind: "insert", after: "step-1", title: "补测试", acceptance: "测试通过", mine: true }, { kind: "unblock", node: "step-2", note: "按 A 做" },
    { kind: "insert", after: "step-1", title: "覆盖注册", acceptance: "注册测试通过", origin: "in-read" },
    { kind: "move", node: "user-1", direction: "up" }, { kind: "assign", node: "step-3", to: "me" }, { kind: "resolve", node: "step-3", state: "failed", note: "没做成" }]) {
    assertActionInput(action.input_schema, { ...input, amendment });
  }
});

test("the typed step-board amend is gone: the plan is changed only through revise", () => {
  assert.equal("amendStepBoard" in agentHostCapabilities, false);
  assert.equal(registered().handlers.has("agent.run.step-board.amend.v1"), false);
});

test("a revise goes to the round with the person's change, the version they saw, and the calling plugin's actor", async () => {
  const { call, revised } = registered();
  assert.deepEqual(await call(input, live()), { board: { taskboard_id: "p", plan: 1, version: 5, terminal: false, nodes: [] } });
  assert.deepEqual(revised, [{ run: { session_id: "own-session", run_id: "own-run" }, amendment: input.amendment, version: 4, actor: "owner" }]);
});

test("a cancelled or revoked revise changes nothing, and another session's round is not reachable through it", async () => {
  const cancelled = registered();
  await assert.rejects(cancelled.call(input, live(() => {}, async () => { throw new Error("call cancelled"); })), /call cancelled/);
  assert.deepEqual(cancelled.revised, []);
  const revoked = registered();
  await assert.rejects(revoked.call(input, live(() => { throw new Error("activation revoked"); })), /activation revoked/);
  assert.deepEqual(revoked.revised, []);
  const foreign = registered();
  await assert.rejects(foreign.call({ ...input, run_id: "foreign-run" }, live()), (error: unknown) => (error as { code?: string }).code === "agent.run_unknown");
  await assert.rejects(foreign.call({ ...input, session_id: "foreign-session" }, live()), (error: unknown) => (error as { code?: string }).code === "agent.run_unknown");
  assert.deepEqual(foreign.revised, []);
});

test("RCPT-349 a new step names a supplement only of this round, as its own record has it: a forged, foreign or withdrawn one is refused and nothing is written", async () => {
  const insert = (origin: string) => ({ ...input, amendment: { kind: "insert", after: "step-1", title: "覆盖注册", acceptance: "注册测试通过", origin } });
  const notOrigin = (error: unknown) => (error as { code?: string }).code === "agent.input_not_origin";
  for (const [origin, why] of [["forged-id", "an id the round never had"], ["other-session-input", "another session's input"], ["in-withdrawn", "one taken back"]] as const) {
    const refused = registered();
    await assert.rejects(refused.call(insert(origin), live()), notOrigin, why);
    assert.deepEqual(refused.revised, [], `${why}: refused before the board is touched, nothing is written`);
  }
  const { call, revised } = registered();
  await call(insert("in-read"), live());
  assert.deepEqual(revised.map(entry => entry.amendment), [insert("in-read").amendment], "the round's own read supplement goes on, by its id");
});

test("RCPT-357 the supplement is checked once the call is current: one taken back while the call waits is refused and nothing is written", async () => {
  const { call, revised, turns } = registered();
  let checks = 0;
  // The third wait is the handler's own, after the registration's and the session read's; the supplement is taken back during it.
  const takeBack = async () => { if (++checks === 3) turns[2]!.steer.state = "withdrawn"; };
  await assert.rejects(call({ ...input, amendment: { kind: "insert", after: "step-1", title: "加登出", acceptance: "登出测试通过", origin: "in-received" } }, live(() => {}, takeBack)),
    (error: unknown) => (error as { code?: string }).code === "agent.input_not_origin");
  assert.equal(checks, 3, "taken back during the handler's own wait, and refused right after it");
  assert.deepEqual(revised, [], "nothing goes on to the runtime");
});

test("agentCollaborationActions.revise schema allows skip and remove-scope without reason", () => {
  const validateRevise = compileActionSchema(agentCollaborationActions.revise.action.input_schema);
  assert.equal(validateRevise({ runtime_id: "r1", session_id: "s1", run_id: "run1", expected_version: 1, amendment: { kind: "skip", node: "step-1" } }), true);
  assert.equal(validateRevise({ runtime_id: "r1", session_id: "s1", run_id: "run1", expected_version: 1, amendment: { kind: "remove-scope", node: "step-2" } }), true);
});
