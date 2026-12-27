import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ActionError,
  LOCAL_PERSON_ACTOR_ID,
  assertCallerCurrent,
  bindArtifactCompare,
  formatLocalDate,
  parseLocalDayBoundary,
  protocolSchemaFits,
  type ActionDefinition,
  type ActionExecutionContext,
  type ActionReference,
  type ArtifactCompareInput,
  type ArtifactCompareResult,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { finishCursorPage, pageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import {
  isDirectLocalPerson,
  type LocalPersonCaller,
} from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  SENSITIVE_CREDENTIAL_KEY_EXACT,
  SENSITIVE_CREDENTIAL_KEY_SUBSTRINGS,
  SENSITIVE_CREDENTIAL_KEY_TOKENS,
  SENSITIVE_KEY_MAX_DEPTH,
  SENSITIVE_TEAM_KEY_EXACT,
  containsSensitiveKey,
  containsSensitiveTeamKey,
  isSensitiveKey,
  isSensitiveTeamKey,
} from "@molis-ai/molis-work-contracts/platform/sensitive-keys";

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
  assert.equal(isDirectLocalPerson({ ...baseLocalPerson(), judgment_use: { use_id: "s1" } }), false);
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

  // P2-2 regressions: combinator branches must return once satisfied instead of falling through to top-level checks.
  // 1. enum vs anyOf const
  assert.equal(
    protocolSchemaFits(
      { type: "string", enum: ["a", "b", "c"] },
      { anyOf: [{ type: "string", const: "a" }, { type: "string", const: "b" }] },
      true,
    ),
    true,
  );
  assert.equal(
    protocolSchemaFits(
      { type: "string", enum: ["a"] },
      { anyOf: [{ type: "string", const: "a" }, { type: "string", const: "b" }] },
      true,
    ),
    false,
  );
  // 2. minLength vs anyOf minLength
  assert.equal(
    protocolSchemaFits(
      { type: "string", minLength: 3 },
      { anyOf: [{ type: "string", minLength: 3 }, { type: "string", minLength: 5 }] },
      true,
    ),
    true,
  );
  assert.equal(
    protocolSchemaFits(
      { type: "string", minLength: 4 },
      { anyOf: [{ type: "string", minLength: 3 }, { type: "string", minLength: 5 }] },
      true,
    ),
    false,
  );
  // 3. minLength vs allOf minLength
  assert.equal(
    protocolSchemaFits(
      { type: "string", minLength: 3 },
      { allOf: [{ type: "string" }, { type: "string", minLength: 5 }] },
      true,
    ),
    true,
  );
  assert.equal(
    protocolSchemaFits(
      { type: "string", minLength: 6 },
      { allOf: [{ type: "string" }, { type: "string", minLength: 5 }] },
      true,
    ),
    false,
  );
});

test("C-02 sensitive-keys shared detector matches sensitive-keys.json fixture, accepts DAGs, and bounds recursion", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/sensitive-keys.json", import.meta.url), "utf8"),
  ) as {
    max_depth: number;
    credential_exact: string[];
    credential_substrings: string[];
    credential_tokens: string[];
    team_exact: string[];
    credential_sensitive: string[];
    team_only_sensitive: string[];
    allowed: string[];
  };

  assert.equal(SENSITIVE_KEY_MAX_DEPTH, fixture.max_depth);
  assert.deepEqual([...SENSITIVE_CREDENTIAL_KEY_EXACT], fixture.credential_exact);
  assert.deepEqual([...SENSITIVE_CREDENTIAL_KEY_SUBSTRINGS], fixture.credential_substrings);
  assert.deepEqual([...SENSITIVE_CREDENTIAL_KEY_TOKENS], fixture.credential_tokens);
  assert.deepEqual([...SENSITIVE_TEAM_KEY_EXACT], fixture.team_exact);

  for (const key of fixture.credential_sensitive) {
    assert.equal(isSensitiveKey(key), true, `credential_sensitive must match isSensitiveKey: ${key}`);
    assert.equal(isSensitiveTeamKey(key), true, `credential_sensitive must match isSensitiveTeamKey: ${key}`);
    assert.equal(containsSensitiveKey({ wrapper: { [key]: "v" } }), true, `nested credential key: ${key}`);
    assert.equal(containsSensitiveTeamKey({ wrapper: { [key]: "v" } }), true, `nested team credential key: ${key}`);
  }
  for (const key of fixture.team_only_sensitive) {
    assert.equal(isSensitiveKey(key), false, `team_only_sensitive must not match base isSensitiveKey: ${key}`);
    assert.equal(isSensitiveTeamKey(key), true, `team_only_sensitive must match isSensitiveTeamKey: ${key}`);
    assert.equal(containsSensitiveTeamKey({ wrapper: { [key]: "v" } }), true, `nested team key: ${key}`);
  }
  for (const key of fixture.allowed) {
    assert.equal(isSensitiveKey(key), false, `allowed key must not match isSensitiveKey: ${key}`);
    assert.equal(isSensitiveTeamKey(key), false, `allowed key must not match isSensitiveTeamKey: ${key}`);
    assert.equal(containsSensitiveKey({ [key]: "ok" }), false, `allowed value: ${key}`);
    assert.equal(containsSensitiveTeamKey({ [key]: "ok" }), false, `allowed team value: ${key}`);
  }

  // DAG backtracking: shared non-cyclic sub-objects must not be falsely flagged as cycles.
  const shared = { futureFlag: true, note: "benign" };
  assert.equal(containsSensitiveKey([shared, shared]), false);
  assert.equal(containsSensitiveTeamKey({ left: shared, right: shared }), false);

  // Exponential diamond DAG completes in linear time rather than hanging.
  let diamond: unknown = { note: "leaf" };
  for (let i = 0; i < 40; i++) diamond = [diamond, diamond];
  assert.equal(containsSensitiveKey(diamond), false);

  // True cycles fail closed.
  const cyclic: Record<string, unknown> = { note: "cycle" };
  cyclic.self = cyclic;
  assert.equal(containsSensitiveKey(cyclic), true);
  assert.equal(containsSensitiveTeamKey(cyclic), true);

  // Depth bound: 100 nested objects pass, 101 and 12,000 fail closed without throwing RangeError.
  let okNested: unknown = "leaf";
  for (let i = 0; i < SENSITIVE_KEY_MAX_DEPTH; i++) okNested = { future: okNested };
  assert.equal(containsSensitiveKey(okNested), false);
  assert.equal(containsSensitiveTeamKey(okNested), false);

  const tooDeep = { future: okNested };
  assert.equal(containsSensitiveKey(tooDeep), true);
  assert.equal(containsSensitiveTeamKey(tooDeep), true);

  const deepJson = JSON.parse('{"a":'.repeat(12_000) + "1" + "}".repeat(12_000)) as unknown;
  assert.equal(containsSensitiveKey(deepJson), true);
  assert.equal(containsSensitiveTeamKey(deepJson), true);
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

test("pageSize clamps Number.MAX_SAFE_INTEGER for lookahead fetches and rejects non-positive or non-integer sizes", () => {
  assert.equal(pageSize(undefined, 50), 50);
  assert.equal(pageSize(25, 50), 25);
  assert.equal(pageSize(Number.MAX_SAFE_INTEGER - 1, 50), Number.MAX_SAFE_INTEGER - 1);
  assert.equal(pageSize(Number.MAX_SAFE_INTEGER, 50), Number.MAX_SAFE_INTEGER - 1);
  assert.equal(pageSize(undefined, Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER - 1);
  assert.equal(Number.isSafeInteger(pageSize(Number.MAX_SAFE_INTEGER, 50) + 1), true);

  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "10", null]) {
    assert.throws(
      () => pageSize(bad, 50),
      (error: unknown) => error instanceof ActionError && error.code === "actions.input_invalid",
      `pageSize(${String(bad)}) must throw actions.input_invalid`,
    );
  }

  assert.deepEqual(
    finishCursorPage(["a", "b"], Number.MAX_SAFE_INTEGER, item => item),
    { items: ["a", "b"], next_cursor: null },
  );
});

test("assertCallerCurrent enforces abort signal, synchronous authority check, argument forwarding, and async rejection", () => {
  // No signal and no authority callback succeeds cleanly.
  assert.doesNotThrow(() => assertCallerCurrent({}));

  // Aborted signal throws its abort reason before touching assert_authority_current.
  const aborted = new AbortController();
  const reason = new DOMException("stopped", "AbortError");
  aborted.abort(reason);
  let calledAfterAbort = false;
  assert.throws(
    () => assertCallerCurrent({
      signal: aborted.signal,
      assert_authority_current: () => { calledAfterAbort = true; },
    }),
    (error: unknown) => error === reason,
  );
  assert.equal(calledAfterAbort, false);

  // Invokes assert_authority_current with 0 arguments when reference and requiredPermissions are omitted.
  const calls: Array<{ length: number; reference?: ActionReference; permissions?: readonly string[] }> = [];
  const live = new AbortController();
  const ref: ActionReference = { capability_id: "notes.write", provider_id: "notes" };
  const perms = ["notes:write"] as const;
  const caller = {
    signal: live.signal,
    assert_authority_current(...args: [reference?: ActionReference, requiredPermissions?: readonly string[]]) {
      calls.push({ length: args.length, reference: args[0], permissions: args[1] });
    },
  };
  assertCallerCurrent(caller);
  assertCallerCurrent(caller, ref);
  assertCallerCurrent(caller, ref, perms);
  assert.deepEqual(calls, [
    { length: 0, reference: undefined, permissions: undefined },
    { length: 2, reference: ref, permissions: undefined },
    { length: 2, reference: ref, permissions: perms },
  ]);

  // Synchronous revocation errors propagate verbatim.
  const revoked = new ActionError("actions.authority_revoked", "Authority revoked", { text_key: "common.error.forbidden" });
  assert.throws(
    () => assertCallerCurrent({ assert_authority_current: () => { throw revoked; } }),
    (error: unknown) => error === revoked,
  );

  // Async/thenable assert_authority_current is rejected synchronously with actions.async_required.
  assert.throws(
    () => assertCallerCurrent({
      assert_authority_current: (() => Promise.reject(new Error("late async failure"))) as unknown as () => void,
    }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.async_required",
  );
});
