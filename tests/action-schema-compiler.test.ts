import assert from "node:assert/strict";
import test from "node:test";
import { pluginConsentActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, DUE_REMINDER_SCHEMA, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { evaluationActions } from "@molis-ai/molis-work-contracts/services/evaluation";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { actionSchemaAccepts, assertActionInput, compileActionSchema, createActionSchemaCompiler, freezeActionDeclaration } from "../packages/kernel/dist/action-schema.js";
import { ActionService, checkCatalogActionSchemas, checkedSchemaDigests, freezeCatalogActions, trustCheckedSchemas } from "@molis-ai/molis-work-kernel";
import { pluginInstallationsFor } from "../apps/local-host/dist/installed-stage-identity.js";

const dialects = ["http://json-schema.org/draft-07/schema#", "https://json-schema.org/draft/2020-12/schema"];
const rootId = "https://schema.test/record";
const valueId = "https://schema.test/value";
const invalidSchema = { code: "actions.schema_invalid", text_key: "common.error.invalid" };

test("BFP-04 scene compatibility reads a mutable property of a shallow-frozen schema", () => {
  const item = { type: "string" };
  const target = Object.freeze({ type: "array", items: { type: "string" } });
  const source = Object.freeze({ type: "array", items: item });
  assert.equal(actionSchemaAccepts(target, source), true);
  item.type = "integer";
  assert.equal(actionSchemaAccepts(target, source), false);
});

test("a number in a schema is a finite one: what JSON reads from 1e400 is neither an integer nor a number", () => {
  for (const type of ["integer", "number"]) {
    const validate = createActionSchemaCompiler()({ type: "object", properties: { version: { type, minimum: 0 } }, required: ["version"] });
    assert.equal(validate(JSON.parse('{"version":3}')), true);
    assert.equal(validate(JSON.parse('{"version":1e400}')), false);
  }
});

test("G-11: a field's own word is an annotation in both dialects: it says nothing of the value, and anything but a text reference is refused", () => {
  for (const $schema of [undefined, "https://json-schema.org/draft/2020-12/schema"]) {
    const schema = (title_text: unknown) => ({ ...($schema ? { $schema } : {}), type: "object", properties: { note: { type: "string", title: "Note", title_text } } }) as ActionSchema;
    const validate = compileActionSchema(schema({ key: "shelf.field.note" }));
    assert.deepEqual([validate({ note: "x" }), validate({ note: 1 })], [true, false]);
    assert.throws(() => compileActionSchema(schema("shelf.field.note")), { code: "actions.schema_invalid" });
  }
});

test("the built-in default meta alias survives registration cleanup and cannot be claimed by business schemas", () => {
  const compile = createActionSchemaCompiler(), alias = "http://json-schema.org/schema";
  compile({ type: "string" });
  for (const dialect of dialects) {
    const validate = compile({ $schema: dialect, $ref: alias });
    assert.equal(validate({ type: "string" }), true);
    assert.equal(validate({ type: "invalid-type" }), false);
    assert.throws(() => compile({ $schema: dialect, $id: alias, type: "string" }), invalidSchema);
    const again = compile({ $schema: dialect, $ref: alias });
    assert.equal(again({ type: "integer" }), true);
    assert.equal(again({ type: "invalid-type" }), false);
  }
  for (let i = 0; i < 2; i++) {
    const validate = compile({ $schema: alias, type: "string" });
    assert.equal(validate("valid"), true);
    assert.equal(validate(1), false);
  }
});

function recordSchema($schema: string, minimum: number): ActionSchema {
  return { $schema, $id: rootId,
    $defs: { value: { $id: valueId, type: "integer", minimum } },
    type: "object", properties: { value: { $ref: valueId } }, required: ["value"] };
}

test("a catalog check covers only its exact schemas and still validates values on first use", () => {
  const definitions = [{ action: { input_schema: recordSchema(dialects[0]!, 2), output_schema: { type: "string" } } }];
  const digest = checkCatalogActionSchemas(definitions);
  const shipped = structuredClone(definitions);
  freezeCatalogActions(shipped, digest);
  const compile = createActionSchemaCompiler();
  const { input_schema, output_schema } = shipped[0]!.action;
  assert.equal(compile(input_schema)({ value: 1 }), false);
  assert.equal(compile(input_schema)({ value: 2 }), true);
  assert.equal(compile(output_schema)(2), false);
  assert.equal(compile(output_schema)("ok"), true);

  const changed = [{ action: { input_schema, output_schema: { $ref: "https://schema.test/missing" } } }];
  freezeCatalogActions(changed, digest);
  assert.throws(() => compile(changed[0]!.action.output_schema), invalidSchema);
  assert.throws(() => checkCatalogActionSchemas(changed), invalidSchema);
});

test("what the build checked of the Host's own contracts is not compiled again at registration; the same contract with any other text is", () => {
  const checked = { type: "object", properties: { build_checked: { type: "integer", minimum: 2 } }, required: ["build_checked"] }, broken = { $ref: "https://schema.test/never-there" };
  const digests = checkedSchemaDigests([{ action: { input_schema: checked, output_schema: { type: "string" } } }]);
  assert.equal(digests.length, 2);
  assert.throws(() => checkedSchemaDigests([{ action: { input_schema: broken } }]), invalidSchema);
  // A digest is of the exact text, dialect included: naming one says nothing of another schema.
  trustCheckedSchemas(digests);
  const validate = createActionSchemaCompiler()(structuredClone(checked));
  assert.deepEqual([validate({ build_checked: 2 }), validate({ build_checked: 1 })], [true, false], "it still validates on first use");
  assert.throws(() => createActionSchemaCompiler()(broken), invalidSchema);
  assert.throws(() => createActionSchemaCompiler()({ ...checked, properties: { build_checked: broken } }), invalidSchema);
});

for (const dialect of dialects) {
  test(`${dialect}: independent schemas may reuse ids without lending references or changing old validators`, () => {
    const compile = createActionSchemaCompiler();
    const first = compile(recordSchema(dialect, 1));
    const second = compile(recordSchema(dialect, 5));
    assert.equal(first({ value: 2 }), true);
    assert.equal(second({ value: 2 }), false);
    assert.equal(second({ value: 5 }), true);
    for (const $ref of [rootId, valueId]) {
      assert.throws(() => compile({ $schema: dialect, $ref }), invalidSchema);
    }
    assert.equal(first({ value: 2 }), true, "a later compile or cleanup cannot invalidate a retained validator");
    assert.equal(first({ value: "2" }), false);
  });

  test(`${dialect}: failed compilation removes root and nested references before the next schema`, () => {
    const compile = createActionSchemaCompiler();
    const failed: ActionSchema = { ...recordSchema(dialect, 1),
      properties: { value: { $ref: valueId }, missing: { $ref: "https://schema.test/missing" } } };
    assert.throws(() => compile(failed), invalidSchema);
    for (const $ref of [rootId, valueId]) {
      assert.throws(() => compile({ $schema: dialect, $ref }), invalidSchema);
    }
    assert.throws(() => compile({ ...recordSchema(dialect, 1), type: "invalid-type" }), invalidSchema);
    const recovered = compile(recordSchema(dialect, 5));
    assert.equal(recovered({ value: 2 }), false);
    assert.equal(recovered({ value: 5 }), true);
  });

  test(`${dialect}: reused compilation preserves formats, all errors, strict schemas and unchanged input data`, () => {
    const compile = createActionSchemaCompiler();
    const schema: ActionSchema = { $schema: dialect, type: "object", properties: {
      count: { type: "integer", minimum: 1, default: 3 }, address: { type: "string", format: "email" },
      note: { type: "string", default: "Do not inject" },
    }, required: ["count", "address"] };
    const originalSchema = structuredClone(schema);
    const validate = compile(schema);
    const valid = { count: 2, address: "reader@example.com" };
    assert.equal(validate(valid), true);
    assert.deepEqual(valid, { count: 2, address: "reader@example.com" });
    const invalid = { count: "2", address: "not an email", extra: true };
    const before = structuredClone(invalid);
    assert.equal(validate(invalid), false);
    assert.deepEqual(validate.errors!.map(error => error.keyword).sort(), ["format", "type"]);
    assert.deepEqual(invalid, before);
    const missing = { address: "reader@example.com" };
    assert.equal(validate(missing), false);
    assert.deepEqual(missing, { address: "reader@example.com" });
    assert.deepEqual(schema, originalSchema);
    assert.throws(() => compile({ $schema: dialect, type: "string", unknownConstraint: true }), invalidSchema);
    const next = compile(schema);
    assert.equal(next(valid), true, "strict-schema failure does not poison subsequent compilations");
  });
}

test("one compiler keeps draft-07 and draft-2020 tuple validation separate", () => {
  const compile = createActionSchemaCompiler();
  const items = [{ type: "integer" }, { type: "string" }];
  const draft7 = compile({ $schema: dialects[0], type: "array", items, additionalItems: false });
  const draft2020 = compile({ $schema: dialects[1], type: "array", prefixItems: items, items: false });
  assert.throws(() => compile({ $schema: dialects[0], type: "array", prefixItems: items }), invalidSchema);
  compile({ $schema: dialects[1], type: "boolean" });
  for (const validate of [draft7, draft2020]) {
    assert.equal(validate([1, "one"]), true);
    assert.equal(validate(["1", "one"]), false);
    assert.equal(validate([1, "one", "extra"]), false);
  }
});

test("single-use compilation does not retain another call's root or nested schema ids", () => {
  const first = compileActionSchema(recordSchema(dialects[0]!, 1));
  const second = compileActionSchema(recordSchema(dialects[0]!, 5));
  assert.equal(first({ value: 2 }), true);
  assert.equal(second({ value: 2 }), false);
  assert.throws(() => compileActionSchema({ $ref: valueId }), invalidSchema);
});

test("provider compilation isolates same-id input and output contracts and retains frozen registration snapshots", async () => {
  const settled: Array<{ ok: boolean; output_mismatch?: readonly string[] }> = [];
  const service = new ActionService(undefined, { settled: (_call, _described, outcome) => { settled.push(outcome); } });
  const input = recordSchema(dialects[0]!, 1);
  const output = recordSchema(dialects[0]!, 10);
  const definitions: ActionDefinition[] = ["schema.first", "schema.second"].map(capability_id => ({
    capability_id, operation: "query", action: {
      title: "Schema isolation", description: "Validate independent input and output contracts", kind: "query", effect: "read", scope: "project",
      audiences: ["user"], permissions: [], subject_kinds: [], input_schema: input, output_schema: output,
    },
  }));
  const caller: ActionCallContext = { actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "project", permissions: [] };
  let validOutput = true;
  const register = () => service.registerProvider({
    provider: { provider_id: "schema-test", title: "Schema test", kind: "system" }, definitions,
    handlers: definitions.map(definition => ({ ...definition, handle: (_caller: ActionExecutionContext, value: unknown) =>
      ({ value: (value as { value: number }).value + (validOutput ? 10 : 0) }) })),
  });
  let dispose = register();
  try {
    (input.$defs as { value: { minimum: number } }).value.minimum = 5;
    for (const definition of definitions) {
      assert.deepEqual(await service.invoke(caller, definition, { value: 2 }), { value: 12 });
      await assert.rejects(service.invoke(caller, definition, { value: "2" }), { code: "actions.input_invalid" });
    }
    validOutput = false;
    // Decision 70: query outputs are handed over without discarding work, while noting the output_schema mismatch in diagnostics.
    assert.deepEqual(await service.invoke(caller, definitions[0]!, { value: 2 }), { value: 2 });
    assert.ok(settled.at(-1)?.ok === true && (settled.at(-1)?.output_mismatch?.length ?? 0) > 0);
    validOutput = true;
    dispose(); dispose = register();
    for (const definition of definitions) {
      await assert.rejects(service.invoke(caller, definition, { value: 2 }), { code: "actions.input_invalid" });
      assert.deepEqual(await service.invoke(caller, definition, { value: 5 }), { value: 15 });
    }
  } finally { dispose(); }
});

test("two projects share a frozen contract but stop, replace and validate their handlers independently", async () => {
  const service = new ActionService();
  const caller = (project_id: string): ActionCallContext => ({ actor_id: "owner", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id, permissions: [] });
  const capability_id = "schema.partition";
  const declarations = (minimum: number) => freezeActionDeclaration<ActionDefinition[]>([{
    capability_id, operation: "query", action: {
      title: "Read", description: "Read in this project", kind: "query", effect: "read", scope: "project",
      audiences: ["user"], permissions: [], subject_kinds: [], input_schema: recordSchema(dialects[0]!, minimum),
    },
  }]);
  const register = (project_id: string, definitions: ActionDefinition[]) => service.registerProvider({
    provider: { provider_id: "probe", title: "Probe", kind: "system", project_id },
    definitions, handlers: [{ capability_id, handle: () => project_id }],
  });
  const first = declarations(1);
  let stopA = register("a", first);
  const stopB = register("b", first);
  try {
    const read = (project: string, value: number) => service.invoke(caller(project), { capability_id }, { value });
    assert.equal(await read("a", 2), "a");
    assert.equal(await read("b", 2), "b");
    stopA();
    stopA = register("a", declarations(5));
    await assert.rejects(read("a", 2), { code: "actions.input_invalid" });
    assert.equal(await read("b", 2), "b");
    assert.equal(await read("a", 5), "a");
  } finally { stopA(); stopB(); }
});

test("a registration check refuses exactly what a full compile refuses, with the same message", () => {
  const refused: ActionSchema[] = [
    { type: "string", unknownConstraint: true },
    { type: "string", format: "not-a-format" },
    { type: "string", pattern: "(" },
    { type: "invalid-type" },
    { $ref: "https://schema.test/nowhere" },
    { type: "object", properties: { a: { $ref: "#/$defs/missing" } } },
    { $schema: dialects[0], type: "array", prefixItems: [{ type: "string" }] },
    { $schema: dialects[1], type: "object", properties: { a: { $id: "https://schema.test/a" }, b: { $id: "https://schema.test/a" } } },
  ];
  const refusal = (run: () => unknown) => {
    try { run(); } catch (error) {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, invalidSchema.code);
      assert.equal(error.text_key, invalidSchema.text_key);
      return error;
    }
    assert.fail("Expected a schema refusal");
  };
  for (const schema of refused) {
    const checked = refusal(() => createActionSchemaCompiler()(schema)), compiled = refusal(() => compileActionSchema(schema));
    assert.deepEqual({ ...checked }, { ...compiled }, JSON.stringify(schema));
    assert.equal(checked.message, compiled.message);
    assert.ok(checked.cause instanceof Error && compiled.cause instanceof Error);
    assert.equal(checked.cause.message, compiled.cause.message);
  }
});

test("checking a schema that refers to its meta schema leaves that meta schema validating in full", () => {
  for (const dialect of dialects) {
    const compile = createActionSchemaCompiler();
    const metaShaped = compile({ $schema: dialect, $ref: dialect });
    assert.throws(() => compile({ $schema: dialect, type: "invalid-type" }), invalidSchema);
    assert.equal(metaShaped({ type: "string" }), true);
    assert.equal(metaShaped({ type: "invalid-type" }), false);
    assert.ok(metaShaped.errors?.length);
    assert.throws(() => compile({ $schema: dialect, minimum: "one" }), invalidSchema);
  }
});

// Batch 113 W1-b: objects are open. An undeclared field is dropped before a handler sees it, never refused.
test("an undeclared field is dropped, at any depth and in array items, and a map or an explicitly open object keeps what it got", () => {
  const schema: ActionSchema = { type: "object", required: ["title"], properties: {
    title: { type: "string" }, tags: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } },
    meta: { type: "object", additionalProperties: { type: "string" } }, free: { type: "object" },
  } };
  assert.deepEqual(assertActionInput(schema, { title: "t", actor_id: "forged", tags: [{ name: "a", owner: "x" }], meta: { any: "kept" }, free: { any: 1 } }),
    { title: "t", tags: [{ name: "a" }], meta: { any: "kept" }, free: { any: 1 } });
  assert.throws(() => assertActionInput(schema, { title: 1, actor_id: "forged" }), { code: "actions.input_invalid" }, "declared fields are still checked");
  assert.throws(() => assertActionInput({ type: "object", properties: { range: { type: "object", minProperties: 1, properties: { line: { type: "integer" } } } } }, { range: { offset: 1 } }),
    { code: "actions.input_invalid" }, "what is left after dropping is what gets checked");
});

test("oneOf branches told apart by which fields are present stay apart, and only the satisfied branch's fields are kept", () => {
  const save: ActionSchema = { oneOf: [
    { type: "object", required: ["draft"], properties: { draft: { type: "string" } } },
    { type: "object", required: ["draft", "page_id", "expected_version"], properties: { draft: { type: "string" }, page_id: { type: "string" }, expected_version: { type: "integer" } } },
  ] };
  assert.deepEqual(assertActionInput(save, { draft: "d", note: "x" }), { draft: "d" });
  assert.deepEqual(assertActionInput(save, { draft: "d", page_id: "p", expected_version: 1 }), { draft: "d", page_id: "p", expected_version: 1 }, "a narrower branch does not also match");
  assert.throws(() => assertActionInput(save, { draft: "d", page_id: "p" }), { code: "actions.input_invalid" }, "a half-written observed version is not taken as a new draft");
  const either: ActionSchema = { type: "object", properties: { item: { oneOf: [
    { type: "object", required: ["ref"], properties: { ref: { type: "string" } } }, { type: "object", required: ["subject"], properties: { subject: { type: "string" } } },
  ] } } };
  assert.throws(() => assertActionInput(either, { item: { ref: "r", subject: "s" } }), { code: "actions.input_invalid" }, "a reference or a subject, not both");
  assert.deepEqual(assertActionInput(either, { item: { ref: "r", extra: true } }), { item: { ref: "r" } });
  // Branches that only narrow fields the object itself declares (the Session-clear preview: at least one count above zero) share them.
  const counts: ActionSchema = { type: "object", required: ["memory_count", "candidate_count"],
    properties: { memory_count: { type: "integer", minimum: 0 }, candidate_count: { type: "integer", minimum: 0 } },
    anyOf: [{ properties: { memory_count: { type: "integer", minimum: 1 } } }, { properties: { candidate_count: { type: "integer", minimum: 1 } } }] };
  assert.equal(compileActionSchema(counts)({ memory_count: 1, candidate_count: 0 }), true);
  assert.equal(compileActionSchema(counts)({ memory_count: 2, candidate_count: 3 }), true);
  assert.equal(compileActionSchema(counts)({ memory_count: 0, candidate_count: 0 }), false, "none above zero still fails");
  assert.deepEqual(assertActionInput(counts, { memory_count: 0, candidate_count: 1, extra: true }), { memory_count: 0, candidate_count: 1 });
});

test("W1-b review 3: when no oneOf/anyOf branch fits, no declared field is dropped, so a value the schema refuses stays refused", () => {
  // Outer `kind`; branch a narrows with `limit_to`, branch b takes `x`. Dropping the unmatched branches' fields would leave `{ kind: "a" }`,
  // which branch a accepts: the input asked for a narrowed a and a b field together, and is refused as it was before W1-b.
  for (const key of ["oneOf", "anyOf"] as const) {
    const schema: ActionSchema = { type: "object", required: ["kind"], properties: { kind: { enum: ["a", "b"] } }, [key]: [
      { type: "object", properties: { kind: { const: "a" }, limit_to: { type: "string" } } },
      { type: "object", required: ["x"], properties: { kind: { const: "b" }, x: { type: "string" } } },
    ] };
    const forged = { kind: "a", limit_to: "proj-1", x: "oops" };
    assert.equal(compileActionSchema(schema)(forged), false, key);
    assert.throws(() => assertActionInput(schema, forged), { code: "actions.input_invalid" }, key);
    // A field no branch declares is still dropped once a branch fits.
    assert.deepEqual(assertActionInput(schema, { kind: "a", limit_to: "proj-1", note: "dropped" }), { kind: "a", limit_to: "proj-1" }, key);
  }
});

test("W1-b review 6: tagged branches stay apart too: another kind's field is refused, a field no kind declares is dropped", () => {
  // The Agent's subagent commands (`kind` with a value of its own in each branch) were open before W1-b. Every other built-in union was
  // closed, so a field another branch declares was refused, and session attribution relies on that (SRB-14/15). One rule for all: another
  // branch's field is refused, a field no branch declares is dropped. Real callers build each kind's input on its own.
  const command: ActionSchema = { anyOf: [
    { type: "object", required: ["kind", "text"], properties: { kind: { enum: ["send", "continue"] }, text: { type: "string" } } },
    { type: "object", required: ["kind"], properties: { kind: { const: "stop" } } },
    { type: "object", required: ["kind", "attempts"], properties: { kind: { const: "extend-budget" }, attempts: { type: "integer" } } },
  ] };
  for (const schema of [command, freezeActionDeclaration(structuredClone(command))]) {
    assert.deepEqual(assertActionInput(schema, { kind: "stop", note: "n" }), { kind: "stop" }, "a field no kind declares is dropped");
    assert.throws(() => assertActionInput(schema, { kind: "stop", attempts: 3 }), { code: "actions.input_invalid" }, "another kind's field is refused");
    assert.deepEqual(assertActionInput(schema, { kind: "send", text: "hi" }), { kind: "send", text: "hi" });
    // The same answer twice: a frozen contract keeps each branch's check with it (review 10), and gives what a fresh read gives.
    assert.deepEqual(assertActionInput(schema, { kind: "extend-budget", attempts: 2, x: 1 }), { kind: "extend-budget", attempts: 2 });
    assert.deepEqual(assertActionInput(schema, { kind: "extend-budget", attempts: 2, x: 1 }), { kind: "extend-budget", attempts: 2 });
  }
});

test("conditional fields survive projection and nullable containers still check their contents", () => {
  const input = { layout: "note", body: "the whole note" };
  assert.deepEqual(assertActionInput({ type: "object", properties: { layout: { type: "string" } },
    if: { properties: { layout: { const: "note" } } }, then: { required: ["body"], properties: { body: { type: "string" } } } }, input), input);
  const array = (type: string) => ({ type: ["array", "null"], items: { type } });
  assert.equal(actionSchemaAccepts(array("integer"), array("string")), false);
  assert.equal(actionSchemaAccepts(array("number"), array("integer")), true);
});

// 62-4B-1d (decision 90): a refused input names the fields that broke which rule as data, so no reader parses the message to find them.
test("a refused input carries which fields broke which rule in its details, paths and keywords only, never the values", () => {
  const schema = { type: "object", required: ["title"], properties: { title: { type: "string" }, count: { type: "integer", maximum: 3 } } } as ActionSchema;
  let refused: unknown;
  try { assertActionInput(schema, { count: 9 }); } catch (error) { refused = error; }
  assert.ok(refused instanceof ActionError && refused.code === "actions.input_invalid");
  const fields = refused.details?.fields as { path: string; rule: string }[];
  assert.deepEqual([...fields].sort((a, b) => a.path.localeCompare(b.path)), [{ path: "/", rule: "required" }, { path: "/count", rule: "maximum" }]);
  assert.ok(fields.every(field => Object.keys(field).sort().join() === "path,rule"), "nothing of what was sent");
});

test("P1-21: the DueReminder schema rejects null project_id and accepts PERSONAL_SPACE_PROJECT_ID", () => {
  const validateReminder = compileActionSchema(DUE_REMINDER_SCHEMA as unknown as ActionSchema);
  const baseReminder = { reminder_id: "r1", due_at: "2026-12-01T10:00:00.000Z", title: "Review", subject: null, open: null };
  assert.equal(validateReminder({ ...baseReminder, project_id: PERSONAL_SPACE_PROJECT_ID }), true, JSON.stringify(validateReminder.errors));
  assert.equal(validateReminder({ ...baseReminder, project_id: "proj-1" }), true, JSON.stringify(validateReminder.errors));
  assert.equal(validateReminder({ ...baseReminder, project_id: null }), false);
  assert.equal(validateReminder({ ...baseReminder, project_id: "" }), false);
});

test("P1-22: observation prompts use hash and evaluation baseline_conditions.plugins uses UUID list", () => {
  const validateReport = compileActionSchema(observationActions.report.action.input_schema);
  const fact = (prompts: unknown) => ({ facts: [{ fact: "round.started", outcome: "succeeded", conditions: { prompts } }] });
  assert.equal(validateReport(fact([{ key: "assistant-base", hash: "abc123" }])), true, JSON.stringify(validateReport.errors));
  assert.equal(validateReport(fact([{ key: "assistant-base", version: 2 }])), false);

  const validateSample = compileActionSchema(evaluationActions.samplesPut.action.input_schema);
  const sample = (plugins: unknown) => ({
    sample_id: "s-1",
    version: 1,
    title: "Check",
    purpose: "own",
    work_mode: "assistant",
    initial_intent: "Summarize",
    query: {},
    expectations: [{
      expectation_id: "e1",
      stage: "delivery",
      description: "Produces summary",
      source: "human_reference",
      rule: { reference_id: "ref-1", guidance: "Summary is accurate" },
    }],
    baseline_conditions: { plugins },
  });
  assert.equal(validateSample(sample(["3fa81c26-b3c3-4aa7-acca-772ed57b1d6c"])), true, JSON.stringify(validateSample.errors));
  assert.equal(validateSample(sample({ "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c": "1.0.0" })), false);
});

test("P1-22 / P2-16: consent and bundled plugin action metadata drop retired always-on, Diff and official pack wording", () => {
  for (const action of Object.values(pluginConsentActions)) {
    assert.equal(action.action.description.includes("常开"), false, `${action.capability_id} mentions retired 常开`);
    assert.equal(action.action.description.includes("Diff"), false, `${action.capability_id} hardcodes Diff`);
  }
  assert.equal(pluginInstallActions.bundled.action.description.includes("官方技能包"), false);
  assert.equal(pluginInstallActions.bundled.action.description.includes("版本"), false);
});

test("3C #2: pluginInstallationsFor exposes only list and get with no projects() method", () => {
  const client = pluginInstallationsFor(
    { requireGrant: () => {} } as never,
    null,
    { list: () => [], get: () => null },
    () => {},
  );
  assert.ok(client);
  assert.deepEqual(Object.keys(client).sort(), ["get", "list"]);
  assert.equal("projects" in client, false);
});
