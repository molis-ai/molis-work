import assert from "node:assert/strict";
import test from "node:test";

import {
  SETTINGS_READ_INPUT_SCHEMA, SETTINGS_READ_INPUT_TYPE, SETTINGS_READ_OUTPUT_SCHEMA, SETTINGS_READ_OUTPUT_TYPE,
  SETTINGS_WRITE_INPUT_SCHEMA, SETTINGS_WRITE_INPUT_TYPE, type SettingEntryDeclaration, type SettingsDeclaration,
} from "@molis-ai/molis-work-contracts/platform/settings";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { defineSettingsActions, resolveEffectiveSetting, validateSettingsDeclaration } from "@molis-ai/molis-work-plugin-sdk";

const action = (capability_id: string) => ({ capability_id, title: "Fixture settings", description: "Fixture settings", permissions: [] });
const read = action("fixture.settings.read"), write = action("fixture.settings.write");
const actions = defineSettingsActions({ scope: "project", read, write: { ...write, effect: "local_write" } });
const entry: SettingEntryDeclaration = {
  key: "another-prefix.interval", title: { key: "fixture.settings.interval" }, summary: { key: "common.done" },
  layers: ["project", "personal"], schema: { type: "integer", minimum: 0 }, consequence: ["schedule"],
};
const declaration: SettingsDeclaration = {
  entries: [entry], read: { capability_id: read.capability_id }, write: { capability_id: write.capability_id },
};
// The fixture plugin's Manifest keys its words `fixture.*` (`ui.locales.text_prefix`).
const manifest = { settings_entries: declaration, actions: [actions.read, actions.write], plugin_uuid: "98ad8919-eae1-4129-8894-3bfc9dcdb860",
  ui: { locales: { text_prefix: "fixture" } } };

function assertProblem(override: Partial<Parameters<typeof validateSettingsDeclaration>[0]>, path: string, reason: RegExp): void {
  const problems = validateSettingsDeclaration({ ...manifest, ...override });
  assert.ok(problems.some(problem => problem.path === path && reason.test(problem.reason)), JSON.stringify(problems));
}

test("SPC-C01: public settings action definitions carry the fixed schemas, types, scopes and audiences", () => {
  assert.deepEqual([actions.read.operation, actions.read.action.kind, actions.read.action.effect, actions.read.action.scope], ["query", "query", "read", "project"]);
  assert.deepEqual([actions.write.operation, actions.write.action.kind, actions.write.action.effect, actions.write.action.scope], ["command", "operation", "local_write", "project"]);
  assert.deepEqual(actions.read.action.audiences, ["user", "plugin", "agent"]);
  assert.deepEqual(actions.write.action.audiences, ["user"]);
  assert.equal(actions.read.action.input_type, SETTINGS_READ_INPUT_TYPE);
  assert.equal(actions.write.action.input_type, SETTINGS_WRITE_INPUT_TYPE);
  assert.deepEqual(actions.read.action.input_schema, SETTINGS_READ_INPUT_SCHEMA);
  assert.deepEqual(actions.write.action.input_schema, SETTINGS_WRITE_INPUT_SCHEMA);
  for (const definition of [actions.read, actions.write]) {
    assert.equal(definition.action.output_type, SETTINGS_READ_OUTPUT_TYPE);
    assert.deepEqual(definition.action.output_schema, SETTINGS_READ_OUTPUT_SCHEMA);
  }
  assert.deepEqual(validateSettingsDeclaration(manifest), [], "the key's prefix does not identify its owner");
  const reordered = { ...actions.read, action: { ...actions.read.action, audiences: ["agent", "user", "plugin"],
    input_schema: Object.fromEntries(Object.entries(SETTINGS_READ_INPUT_SCHEMA).reverse()) } };
  assert.deepEqual(validateSettingsDeclaration({ ...manifest, actions: [reordered, actions.write] }), []);
});

test("SPC-C01: settings inputs and observations are checked at the action schema, and an identity in the input never reaches the owner", () => {
  const input = { key: entry.key, layer: "personal", expected_revision: "seen", request_id: "retry", change: { set: null } };
  const withoutRevision = { key: entry.key, layer: "personal", request_id: "retry-no-rev", change: { set: 1 } };
  assertActionInput(SETTINGS_READ_INPUT_SCHEMA, { keys: [entry.key] });
  assertActionInput(SETTINGS_WRITE_INPUT_SCHEMA, input);
  assertActionInput(SETTINGS_WRITE_INPUT_SCHEMA, withoutRevision);
  assertActionInput(SETTINGS_WRITE_INPUT_SCHEMA, { ...input, change: { inherit: true } });
  for (const bad of [
    { ...input, change: { inherit: false } }, { ...input, change: { set: null, inherit: true } }, { ...input, change: {} },
    { ...input, layer: "provider_default" }, { ...input, expected_revision: "" }, { ...input, request_id: " " },
  ]) assert.throws(() => assertActionInput(SETTINGS_WRITE_INPUT_SCHEMA, bad), { code: "actions.input_invalid" });
  assert.deepEqual(assertActionInput(SETTINGS_WRITE_INPUT_SCHEMA, { ...input, actor_id: "forged", project_id: "elsewhere", owner_id: "another-owner" }), input);
  assert.deepEqual(assertActionInput(SETTINGS_READ_INPUT_SCHEMA, { keys: [entry.key], project_id: "forged" }), { keys: [entry.key] });

  const unavailable = { key: entry.key, revision: "seen", state: "unavailable", reason: "Waiting for setup" };
  assertActionInput(SETTINGS_READ_OUTPUT_SCHEMA, { values: [unavailable] });
  assertActionInput(SETTINGS_READ_OUTPUT_SCHEMA, { values: [unavailable], previous: { set: 1 } });
  assertActionInput(SETTINGS_READ_OUTPUT_SCHEMA, { values: [unavailable], previous: { inherit: true } });
  assert.throws(() => assertActionInput(SETTINGS_READ_OUTPUT_SCHEMA, { values: [unavailable], previous: { inherit: false } }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(SETTINGS_READ_OUTPUT_SCHEMA, { values: [{ ...unavailable, value: 0 }] }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(SETTINGS_READ_OUTPUT_SCHEMA, { values: [{ ...unavailable, reason: "" }] }), { code: "actions.input_invalid" });
});

test("SPC-C01: a declaration must name the exact local action, schema and write audience", () => {
  assertProblem({ settings_entries: { ...declaration, write: { capability_id: "fixture.settings.unknown" } } }, "settings_entries.write", /this owner declares exactly once/u);
  assertProblem({ settings_entries: { ...declaration, write: { ...declaration.write, version: 2 } } }, "settings_entries.write.version", /Unknown field/u);
  assertProblem({ settings_entries: { ...declaration, write: { ...declaration.write, provider_id: "another-owner" } } }, "settings_entries.write.provider_id", /Unknown field/u);
  assertProblem({ actions: [actions.read, { ...actions.write, action: { ...actions.write.action, input_schema: {} } }] }, "settings_entries.write", /fixed input and output/u);
  assertProblem({ actions: [actions.read, { ...actions.write, action: { ...actions.write.action, output_type: "another.type" } }] }, "settings_entries.write", /fixed input and output/u);
  assertProblem({ actions: [actions.read, { ...actions.write, action: { ...actions.write.action, audiences: ["user", "agent"] } }] }, "settings_entries.write", /audiences/u);
  assertProblem({ actions: [actions.read, { ...actions.write, action: { ...actions.write.action, effect: "external_send" } }] }, "settings_entries.write", /effects/u);
  assertProblem({ actions: [actions.read, { ...actions.write, action: { ...actions.write.action, scope: "home" } }] }, "settings_entries.write", /the same scope/u);

  for (const narrowed of [["user"], ["user", "agent"], ["user", "plugin"], ["user", "plugin", "agent"]] as const) {
    const custom = defineSettingsActions({ scope: "project", readAudiences: narrowed, read, write: { ...write, effect: "local_write" } });
    assert.deepEqual(custom.read.action.audiences, [...narrowed]);
    assert.deepEqual(validateSettingsDeclaration({ ...manifest, actions: [custom.read, custom.write] }), [], JSON.stringify(narrowed));
  }
  for (const invalid of [[], ["plugin"], ["agent"], ["user", "mcp"], ["user", "workflow"], ["user", "user"]] as const) {
    assertProblem({ actions: [{ ...actions.read, action: { ...actions.read.action, audiences: [...invalid] } }, actions.write] }, "settings_entries.read", /audiences/u);
  }
});

test("SPC-C01: entries reject duplicate keys, bad layers and consequences, malformed schemas and foreign text", () => {
  assertProblem({ settings_entries: { ...declaration, entries: [entry, entry] } }, "settings_entries.entries[1].key", /repeated/u);
  for (const [field, value, reason] of [
    ["key", " ", /non-empty/u], ["layers", [], /write layers/u], ["layers", ["project", "project"], /distinct/u],
    ["layers", ["provider_default"], /write layers/u], ["consequence", ["permission"], /Setting consequences/u],
    ["title", { literal: "Hard-coded" }, /does not take literal/u], ["summary", { key: "foreign.summary" }, /this owner's prefix/u],
    ["owner_id", "another-owner", /Unknown field/u],
  ] as const) assertProblem({ settings_entries: { ...declaration, entries: [{ ...entry, [field]: value }] } }, `settings_entries.entries[0].${field}`, reason);
});

test("SPC-C01: resolving a snapshot preserves each value and reports unavailability separately", () => {
  const observed = { key: entry.key, revision: "r1" };
  for (const [layers, source, value] of [
    [{ project: null, personal: false, provider_default: 0 }, "project", null],
    [{ personal: false, provider_default: 0 }, "personal", false],
    [{ provider_default: 0 }, "provider_default", 0],
  ] as const) {
    assert.deepEqual(resolveEffectiveSetting({ ...observed, state: "ok", layers }), { ...observed, state: "ok", layers, source, value });
  }
  const unavailable = { ...observed, state: "unavailable", reason: "Owner offline" } as const;
  assert.deepEqual(resolveEffectiveSetting(unavailable), unavailable);
  const layers = { personal: { notes: true }, project: { coding: false } };
  const merged = { notes: true, coding: false };
  assert.deepEqual(resolveEffectiveSetting({ ...observed, state: "ok", layers, effective_value: merged }),
    { ...observed, state: "ok", value: merged, source: "project", layers }, "SPC-04: show the merged value while retaining the exact project override");
  const layer_revisions = { personal: "p-4", project: "local-3" };
  const versioned = resolveEffectiveSetting({ ...observed, state: "ok", layers, effective_value: merged, layer_revisions });
  assert.ok(versioned.state === "ok");
  assert.deepEqual(versioned.layer_revisions, layer_revisions);
  assert.throws(() => resolveEffectiveSetting({ ...observed, state: "ok", layers, layer_revisions: { personal: "" } }), { code: "actions.output_invalid" });
  assert.equal(resolveEffectiveSetting({ ...observed, state: "ok", layers: {} }).state, "unavailable");
});
