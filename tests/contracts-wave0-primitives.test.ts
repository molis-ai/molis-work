import assert from "node:assert/strict";
import test from "node:test";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  bindArtifactCompare,
  formatLocalDate,
  parseLocalDayBoundary,
  protocolSchemaFits,
  type ActionDefinition,
  type ActionExecutionContext,
  type ArtifactCompareInput,
  type ArtifactCompareResult,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  isDirectLocalPerson,
  type LocalPersonCaller,
} from "@molis-ai/molis-work-contracts/platform/permissions";

function baseLocalPerson(): LocalPersonCaller {
  return {
    audience: "user",
    actor_id: LOCAL_PERSON_ACTOR_ID,
    principal: { kind: "human", entry: "workbench" },
  };
}

function compareDefinition(): ActionDefinition<ArtifactCompareInput, ArtifactCompareResult> {
  return {
    capability_id: "fixture.compare",
    operation: "query",
    action: {
      title: "Compare",
      description: "Compare pinned version",
      kind: "query",
      effect: "read",
      scope: "project",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };
}

function executionContext(): ActionExecutionContext {
  return {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    principal: { kind: "human", entry: "workbench" },
    project_id: "proj-1",
    audience: "user",
    permissions: [],
    beforeEffect: async () => undefined,
  };
}

test("isDirectLocalPerson accepts only the direct local person without delegation, scene, or plugin markers", () => {
  assert.equal(isDirectLocalPerson(baseLocalPerson()), true);

  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), audience: "agent" }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), actor_id: "other-user" }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), principal: { kind: "system" } }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000001" } }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), scene_binding: { scene_id: "s1", binding_id: "b1" } }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), delegated_by: "some.plugin" }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), host_plugin: {} as NonNullable<LocalPersonCaller["host_plugin"]> }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), calling_plugin_uuid: "00000000-0000-4000-8000-000000000001" }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), calling_install_id: "install-1" }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), plugin_install_id: "install-1" }), false);
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), delegated_action: { capability_id: "a.b", provider_id: "p1" } }), false);
});

test("formatLocalDate and parseLocalDayBoundary handle local civil days, rollovers, offsets, and explicit time zones", () => {
  const sampleInstant = new Date("2026-07-01T02:30:00.000Z");
  assert.equal(formatLocalDate(sampleInstant, "America/Los_Angeles"), "2026-06-30");
  assert.equal(formatLocalDate(sampleInstant, "Asia/Shanghai"), "2026-07-01");

  const startMs = Date.parse("2026-03-15T00:00:00.000");
  const endMs = Date.parse("2026-03-15T23:59:59.999");
  assert.equal(parseLocalDayBoundary("2026-03-15", false), new Date(startMs).toISOString());
  assert.equal(parseLocalDayBoundary(" 2026-03-15 ", true), new Date(endMs).toISOString());

  assert.equal(parseLocalDayBoundary("2026-02-30", false), null);
  assert.equal(parseLocalDayBoundary("not-a-date", false), null);
  assert.equal(parseLocalDayBoundary("   ", false), null);

  assert.equal(parseLocalDayBoundary("2026-03-15T12:00:00-07:00", false), "2026-03-15T19:00:00.000Z");
});

test("protocolSchemaFits checks oneOf, anyOf, and allOf combinators structurally", () => {
  const nullableString = { oneOf: [{ type: "string" }, { type: "null" }] };

  // P1-19 exact regression: number output must not satisfy string | null.
  assert.equal(protocolSchemaFits({ type: "number" }, nullableString, false), false);
  assert.equal(protocolSchemaFits({ type: "string" }, nullableString, false), true);
  assert.equal(protocolSchemaFits({ oneOf: [{ type: "string" }, { type: "null" }] }, nullableString, false), true);
  assert.equal(protocolSchemaFits({ oneOf: [{ type: "string" }, { type: "number" }] }, nullableString, false), false);

  // Input side: owner must accept every branch offered by the protocol.
  assert.equal(protocolSchemaFits({ type: "string" }, nullableString, true), false);
  assert.equal(protocolSchemaFits({ anyOf: [{ type: "string" }, { type: "null" }] }, nullableString, true), true);
  assert.equal(protocolSchemaFits({ anyOf: [{ type: "string" }, { type: "number" }] }, { type: "string" }, true), true);
  assert.equal(protocolSchemaFits({ anyOf: [{ type: "string" }, { type: "number" }] }, { type: "boolean" }, true), false);
  assert.equal(protocolSchemaFits({ anyOf: [{ type: "string" }, { type: "null" }] }, { type: "string" }, false), false);

  // allOf combinators.
  const bothObj = {
    allOf: [
      { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
      { type: "object", properties: { b: { type: "number" } }, required: ["b"] },
    ],
  };
  assert.equal(protocolSchemaFits({ type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a", "b"] }, bothObj, false), true);
  assert.equal(protocolSchemaFits({ type: "object", properties: { a: { type: "string" } }, required: ["a"] }, bothObj, false), false);
  assert.equal(protocolSchemaFits({ type: "object", properties: { a: { type: "string" } } }, bothObj, true), true);
  assert.equal(protocolSchemaFits({ type: "string" }, { allOf: [{ type: "number" }] }, true), false);
  assert.equal(protocolSchemaFits({ allOf: [{ type: "object", properties: { a: { type: "string" } } }, { type: "object", properties: { a: { type: "string", minLength: 1 } } }] }, { type: "object", properties: { a: { type: "string", minLength: 1 } } }, true), true);
  assert.equal(protocolSchemaFits({ allOf: [{ type: "object", properties: { a: { type: "string" } } }, { type: "object", properties: { a: { type: "number" } } }] }, { type: "object", properties: { a: { type: "string" } } }, true), false);
  assert.equal(protocolSchemaFits({ allOf: [{ type: "string" }, { type: "string", minLength: 1 }] }, { type: "string" }, false), true);
});

test("bindArtifactCompare rejects missing or non-string origin.subject.id with ActionError in sync and async kept modes", async () => {
  const malformedInputs = [
    { artifact: { artifact_type_id: "fixture.note", origin: { kind: "pinned" } } },
    { artifact: { artifact_type_id: "fixture.note", origin: { kind: "pinned", subject: { id: 42 } } } },
    { artifact: { artifact_type_id: "fixture.note", origin: { kind: "pinned", subject: { id: "" } } } },
  ];

  const syncBinding = bindArtifactCompare(
    compareDefinition(),
    "fixture.note",
    () => ({ id: "n1" }),
    () => true,
  );
  const asyncBinding = bindArtifactCompare(
    compareDefinition(),
    "fixture.note",
    () => ({ id: "n1" }),
    () => true,
    undefined,
    async () => ({ id: "n1" }),
  );

  for (const input of malformedInputs) {
    assert.throws(
      () => syncBinding.handle(executionContext(), input),
      (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
    );
    await assert.rejects(
      async () => asyncBinding.handle(executionContext(), input),
      (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
    );
  }
});
