import { assertActionInput } from "@molis-ai/molis-work-kernel";
import assert from "node:assert/strict";
import test from "node:test";
import { WORK_EXECUTOR_PROTOCOL, WORK_EXECUTOR_ROLES, defineWorkExecutorActions, workExecutorRoleOf, type WorkExecutorActionOptions,
  type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionCrossReferences, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";

// specs/archive/repository-anti-corruption PG-036 (C8-1): the work-executor protocol v1. A plugin that takes on work from the Assistant
// publishes six role actions; the SDK checks each against its role and the set as a whole, the way it checks the other protocols.

const options = (name: WorkExecutorRole): WorkExecutorActionOptions =>
  ({ capability_id: `fixture.executor.${name}`, title: name, description: `执行方的 ${name}`, permissions: ["executor:use"] });
const whole = () => Object.values(defineWorkExecutorActions(Object.fromEntries(WORK_EXECUTOR_ROLES.map(name => [name, options(name)])) as Record<WorkExecutorRole, WorkExecutorActionOptions>));

test("VG-21 each role's two types are the same strings they always were, now that the table holds their versions", () => {
  assert.deepEqual(WORK_EXECUTOR_ROLES.map(name => [WORK_EXECUTOR_PROTOCOL[name].input_type, WORK_EXECUTOR_PROTOCOL[name].output_type]), [
    ["molis.work-executor.state.input.v1", "molis.work-executor.state.output.v1"],
    ["molis.work-executor.session.open.input.v1", "molis.work-executor.session.open.output.v1"],
    ["molis.work-executor.session.read.input.v1", "molis.work-executor.session.read.output.v1"],
    ["molis.work-executor.session.update.input.v1", "molis.work-executor.session.update.output.v1"],
    ["molis.work-executor.run.start.input.v1", "molis.work-executor.run.start.output.v1"],
    ["molis.work-executor.run.control.input.v1", "molis.work-executor.run.control.output.v1"],
  ]);
});

test("PG-036 an executor's whole set, made with defineWorkExecutorActions, passes the SDK's declaration and cross-reference checks", () => {
  const actions = whole();
  assert.deepEqual(actions.map(action => workExecutorRoleOf(action.action)), [...WORK_EXECUTOR_ROLES], "each action takes on its role by its two types");
  assert.deepEqual(inspectActionDeclarations(actions, undefined), []);
  assert.deepEqual(inspectActionCrossReferences(actions), []);
  for (const action of actions) {
    assert.equal(action.action.scope, "project");
    assert.ok(action.action.audiences.includes("user"), "the Assistant calls every role as the local person");
  }
});

test("PG-036 a role action that does not keep its role's contract is refused", () => {
  const [state, open] = whole();
  const broken: Record<string, unknown>[] = [
    { ...state, action: { ...state.action, audiences: ["agent"] } },
    { ...state, action: { ...state.action, scope: "home" } },
    { ...state, operation: "command" },
    { ...state, action: { ...state.action, kind: "operation" } },
    { ...open, action: { ...open.action, input_schema: { type: "object" } } },
    { ...open, action: { ...open.action, output_schema: { type: "object" } } },
    // Half a role: one type of `state`, the other of `session.read`.
    { ...state, action: { ...state.action, output_type: WORK_EXECUTOR_PROTOCOL["session.read"].output_type } },
  ];
  for (const action of broken) assert.match(inspectActionDeclarations([action], undefined).join("\n"), /does not satisfy work executor protocol v1/, JSON.stringify(action).slice(0, 200));
});

test("PG-036 an executor publishes every role once: half a set or a role twice is refused", () => {
  const actions = whole();
  assert.match(inspectActionCrossReferences(actions.slice(0, 4)).join("\n"), /missing run\.start, missing run\.control/);
  assert.match(inspectActionCrossReferences([...actions, { ...actions[0]!, capability_id: "fixture.executor.state-again" }]).join("\n"), /state repeated/);
});

test("SLIM-20-L1m a work executor chooses its modes, session window and number of answers", () => {
  const modes = Array.from({ length: 21 }, (_, i) => ({ id: `mode${i}`, title: "long mode ".repeat(20), role_id: "builder" }));
  const workspaces = Array.from({ length: 201 }, (_, i) => ({ workspace_id: `w${i}`, name: "shared", path: "/project" }));
  const state = { modes, default_mode: "mode0", workspaces };
  assert.deepEqual(assertActionInput(WORK_EXECUTOR_PROTOCOL.state.output_schema, state), state);
  const read = { session_id: "s", window: 51 };
  assert.deepEqual(assertActionInput(WORK_EXECUTOR_PROTOCOL["session.read"].input_schema, read), read);
  const answers = { session_id: "s", run_id: "r", kind: "answer", pending_id: "p", pending_revision: 1, answers: modes.map(({ id }) => ({ selected: id })) };
  assert.deepEqual(assertActionInput(WORK_EXECUTOR_PROTOCOL["run.control"].input_schema, answers), answers);
});
