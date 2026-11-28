import assert from "node:assert/strict";
import test from "node:test";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { gitActions } from "@molis-ai/molis-work-plugin-git";

// PG-035: parallel writers, the Git plugin's since batch 109-2. A source names its session and run; the child only for a
// parallel-writers round. The required names are one readonly literal tuple (N22 follow-up, 2026-11-09), private to the plugin: the
// read action's schema says exactly these two, and the produced schemas keep the values they had, so action snapshots do not move.
test("a source requires the two literal names, and the produced source schema takes a source with or without its child", () => {
  const schema = gitActions.integrationRead.action.input_schema as { required?: readonly string[] };
  assert.deepEqual(schema.required, ["session_id", "run_id"]);
  assert.doesNotThrow(() => assertActionInput(schema, { session_id: "s", run_id: "r" }));
  assert.doesNotThrow(() => assertActionInput(schema, { session_id: "s", run_id: "r", subagent_id: "c" }));
  assert.throws(() => assertActionInput(schema, { session_id: "s" }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(schema, { run_id: "r" }), { code: "actions.input_invalid" });
});

test("the two writer integration definitions keep the required lists their actions shipped with", () => {
  const read = gitActions.integrationRead.action.input_schema as { required?: readonly string[] };
  const prepare = gitActions.integrationPrepare.action.input_schema as { required?: readonly string[] };
  assert.deepEqual(read.required, ["session_id", "run_id"]);
  assert.deepEqual(prepare.required, ["session_id", "run_id", "operation_id", "files"]);
});
