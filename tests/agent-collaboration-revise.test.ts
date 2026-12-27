import { declaredPrompts } from "./fixtures/agent-prompts.js";
// A person's change to a step of a conversation's board is the Agent Host's action `agent.collaboration.revise` (115-2A 2A-3), addressed to
// the conversation; what was done at a step is read with `agent.collaboration.step.read`.
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentHostCapabilities, type AgentBoardChange, type AgentRuntimeAdapter, type AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "owner" };
const input = { runtime_id: "fixture", session_id: "own-session", change: { kind: "remove", node: "plan-1.step-2", reason: "这次不做📝".repeat(100) + "\n原因的结尾" } };

function registered(startedBy?: "person" | "job") {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), handlers = new Map<string, Function>();
  const revised: Array<{ session: string; change: AgentBoardChange; actor: string }> = [];
  const adapter = { descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async readSession(ref: AgentSessionRef) {
      if (ref.session_id !== "own-session") throw new Error("no such session");
      return { session: ref, owner, title: "Owned", runs: [{ session_id: "own-session", run_id: "own-run" }], latest_run: null };
    },
    conversationBoard: { async step(_session: AgentSessionRef, node: string) { return { files: [{ path: node, added_lines: 1, removed_lines: 0 }], commands: [] }; } },
    collaboration: {
      async read() { return []; }, serveStarts() { return () => {}; }, async control() { throw new Error("not in this test"); },
      async revise(session: string, change: AgentBoardChange, actor: string) { revised.push({ session, change, actor }); return { node: "user-1", told: true }; },
    },
  } as unknown as AgentRuntimeAdapter;
  host.register(adapter);
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: () => owner.project_id, authority: () => ({ manifest: { roles: [], prompts: [] }, authorizedDirectories: [], ...(startedBy ? { startedBy } : {}) }) });
  const call = (value: Record<string, unknown>, invocation: Record<string, unknown>) => handlers.get(agentCollaborationActions.revise.capability_id)!({}, value, invocation);
  return { call, revised, handlers };
}
/** As the calling plugin's open page asks for it. */
const live = (assertAuthorityCurrent: () => void = () => {}, beforeEffect: () => Promise<void> = async () => {}) =>
  ({ consumer: "plugin" as const, from_page: true as const, plugin: { ...owner, assertActive() {}, declaration: { manifest: {} as never } }, assertAuthorityCurrent, beforeEffect });

test("revise is a plugin's action, and its schema refuses a change of the wrong shape before any handler runs", () => {
  const { action } = agentCollaborationActions.revise;
  assert.deepEqual([action.kind, action.effect, action.audiences], ["operation", "local_write", ["plugin"]]);
  const refused = (change: unknown) => assert.throws(() => assertActionInput(action.input_schema, { ...input, change }), (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid", JSON.stringify(change));
  refused({ kind: "remove", node: "" });
  refused({ kind: "remove", node: "a", reason: 42 });
  refused({ kind: "rename", node: "a" });
  refused({ kind: "rename", node: "a", title: " \n" });
  refused({ kind: "order", node: "a" });
  refused({ kind: "add" });
  refused({ kind: "assign", node: "a", to: "someone" });
  refused({ kind: "resolve", node: "a", state: "done" });
  // Who revises is the caller the Host passed: a name in the change or beside it is dropped (W1-b), and the change is the declared one.
  assert.deepEqual(assertActionInput(action.input_schema, { ...input, change: { kind: "remove", node: "a", by: "someone" } }), { ...input, change: { kind: "remove", node: "a" } });
  // A change applies to the board as it is now (decision 88 D6): a version or a round beside it is dropped, not checked.
  assert.deepEqual(assertActionInput(action.input_schema, { ...input, actor_id: "someone-else", expected_version: 4, run_id: "r" }), input);
  // Which words a step came of is the runtime's record (120-3), never the caller's to state: said beside the change, it is dropped.
  assert.deepEqual(assertActionInput(action.input_schema, { ...input, change: { kind: "add", title: "t", origin: "in-read" } }), { ...input, change: { kind: "add", title: "t" } });
  refused({ kind: "add", title: "t", after: "a" });
  for (const change of [input.change, { kind: "add", title: "补测试" }, { kind: "rename", node: "anything the AI named it", title: "换个说法" },
    { kind: "order", node: "a", after: "b" }, { kind: "order", node: "a", after: null }, { kind: "assign", node: "a", to: "me" }, { kind: "resolve", node: "a", state: "failed" }, { kind: "resolve", node: "a", state: "failed", note: "" },
    { kind: "unblock", node: "a" }, { kind: "skip", node: "a", reason: "   " }, { kind: "reconcile", node: "a", action: "rerun" }, { kind: "estimate", node: "a", story_points: null }, { kind: "progress", node: "a", progress: 0.5 }])
    assert.deepEqual(assertActionInput(action.input_schema, { ...input, change }), { ...input, change });
});

test("the typed step-board amend is gone: steps are changed only through revise", () => {
  assert.equal("amendStepBoard" in agentHostCapabilities, false);
  assert.equal(registered().handlers.has("agent.run.step-board.amend.v1"), false);
});

test("a revise goes to the conversation with the person's change and the calling plugin's actor", async () => {
  const { call, revised } = registered();
  assert.deepEqual(await call(input, live()), { node: "user-1", told: true });
  assert.deepEqual(revised, [{ session: "own-session", change: input.change, actor: "owner" }]);
});

test("a cancelled or revoked revise changes nothing, and another's conversation is neither changed nor read through it", async () => {
  const cancelled = registered();
  await assert.rejects(cancelled.call(input, live(() => {}, async () => { throw new Error("call cancelled"); })), /call cancelled/);
  assert.deepEqual(cancelled.revised, []);
  const revoked = registered();
  await assert.rejects(revoked.call(input, live(() => { throw new Error("activation revoked"); })), /activation revoked/);
  assert.deepEqual(revoked.revised, []);
  const foreign = registered(), step = foreign.handlers.get(agentCollaborationActions.step.capability_id)!;
  await assert.rejects(foreign.call({ ...input, session_id: "foreign-session" }, live()), (error: unknown) => (error as { code?: string }).code === "agent.session_unknown");
  await assert.rejects(step({}, { runtime_id: "fixture", session_id: "foreign-session", node: "a" }, live()), (error: unknown) => (error as { code?: string }).code === "agent.session_unknown");
  assert.deepEqual(foreign.revised, []);
  assert.deepEqual(await step({}, { runtime_id: "fixture", session_id: "own-session", node: "a" }, live()), { files: [{ path: "a", added_lines: 1, removed_lines: 0 }], commands: [] });
});

test("only the person revises: by their own action or the plugin's open page, never the plugin's code, its job or its AI alone", async () => {
  const { from_page: _page, ...alone } = live();
  for (const by of [undefined, "job"] as const) {
    const { call, revised } = registered(by);
    await assert.rejects(call(input, alone), (error: unknown) => (error as { code?: string }).code === "agent.capability_unavailable");
    assert.deepEqual(revised, []);
  }
  const { call, revised } = registered("person");
  await call(input, alone);
  assert.equal(revised.length, 1);
});
