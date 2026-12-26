import assert from "node:assert/strict";
import test from "node:test";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { gitActions } from "@molis-ai/molis-work-plugin-git";

// PG-035: separate worktrees, the Git plugin's since batch 109-2. A source names its session and run.
// The required names are one readonly literal tuple (N22 follow-up, 2026-11-09), private to the plugin.
test("a source requires the two literal names", () => {
  const schema = gitActions.integrationRead.action.input_schema as { required?: readonly string[] };
  assert.deepEqual(schema.required, ["session_id", "run_id"]);
  assert.doesNotThrow(() => assertActionInput(schema, { session_id: "s", run_id: "r" }));
  assert.throws(() => assertActionInput(schema, { session_id: "s" }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(schema, { run_id: "r" }), { code: "actions.input_invalid" });
});

test("the two writer integration definitions keep the required lists their actions shipped with", () => {
  const read = gitActions.integrationRead.action.input_schema as { required?: readonly string[] };
  const prepare = gitActions.integrationPrepare.action.input_schema as { required?: readonly string[] };
  assert.deepEqual(read.required, ["session_id", "run_id"]);
  assert.deepEqual(prepare.required, ["session_id", "run_id", "operation_id", "files"]);
});
