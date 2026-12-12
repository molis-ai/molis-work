import assert from "node:assert/strict";
import test from "node:test";
import { SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, SUBJECT_CONTEXT_TYPE, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";

const definition: ActionDefinition = { capability_id: "example.state", operation: "query", action: {
  title: "状态", description: "只读状态", kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: ["artifact:read"], subject_kinds: ["document"],
  input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_STATE_TYPE, input_schema: SUBJECT_STATE_INPUT_SCHEMA, output_schema: SUBJECT_STATE_OUTPUT_SCHEMA,
} };

test("A4-K state protocol accepts its query read for meaning and rejects context/state mixtures", () => {
  assert.deepEqual(inspectActionDeclarations([definition], []), []);
  // Meaning, not bytes: the same schemas with keys in another order and descriptions added, or an input that also takes optional fields.
  const reordered = (schema: Record<string, unknown>) => ({ description: "说明", ...Object.fromEntries(Object.entries(schema).reverse()) });
  for (const action of [
    { ...definition.action, input_schema: reordered(SUBJECT_STATE_INPUT_SCHEMA), output_schema: reordered(SUBJECT_STATE_OUTPUT_SCHEMA) },
    { ...definition.action, input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA },
  ]) assert.deepEqual(inspectActionDeclarations([{ ...definition, action }], []), [], JSON.stringify(action));
  for (const action of [
    { ...definition.action, input_type: "example.other" },
    { ...definition.action, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA },
    { ...definition.action, input_schema: { type: "object", properties: {} } },
    { ...definition.action, output_type: SUBJECT_CONTEXT_TYPE },
    { ...definition.action, scope: "home" as const },
  ]) assert.ok(inspectActionDeclarations([{ ...definition, action }], []).length, JSON.stringify(action));
  assert.ok(inspectActionDeclarations([{ ...definition, operation: "command" }], []).length);
  assert.deepEqual(inspectActionDeclarations([{ ...definition, action: { ...definition.action, output_type: SUBJECT_CONTEXT_TYPE, input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA } }], []), [], "existing context contract stays valid");
});
