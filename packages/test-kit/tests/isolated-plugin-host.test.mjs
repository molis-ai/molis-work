import assert from "node:assert/strict";
import test from "node:test";
import { createIsolatedPluginHarness, IsolatedHostBoundaryError } from "../dist/index.js";

const makeView = (capability_id, _version, provider_id) => ({
  capability_id,
  operation: "query",
  ...(provider_id ? { provider: { provider_id, title: provider_id, kind: "plugin" } } : {}),
  action: {
    title: capability_id,
    description: capability_id,
    kind: "query",
    effect: "read",
    scope: "project",
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: {} },
  },
  availability: { available: true },
});

test("D85 isolated plugin harness boots with zero built-in plugins by default", async () => {
  const empty = createIsolatedPluginHarness();
  assert.deepEqual(empty.mountedPluginIds, []);
  assert.deepEqual(await empty.boundActions.discover(), []);
  assert.throws(() => empty.storageOf("goals"), IsolatedHostBoundaryError);
});

test("D85 isolated plugin harness mounts only the target plugin and refuses unmounted cross-plugin calls", async () => {
  const harness = createIsolatedPluginHarness({
    plugins: [
      {
        id: "plugin-alpha",
        actions: [makeView("alpha.items.create", 1, "plugin-alpha")],
        invoke: async (_ref, input, _caller, runtime) => {
          const id = `item-${runtime.storage.size + 1}`;
          runtime.storage.set(id, input);
          runtime.emit("alpha.created", { id });
          return { id, input };
        },
      },
    ],
  });

  assert.deepEqual(harness.mountedPluginIds, ["plugin-alpha"]);
  const created = await harness.boundActions.invoke(
    { capability_id: "alpha.items.create" },
    { title: "Isolated task" },
  );
  assert.deepEqual(created, { id: "item-1", input: { title: "Isolated task" } });
  assert.equal(harness.storageOf("plugin-alpha").size, 1);
  assert.deepEqual(harness.events, [{ pluginId: "plugin-alpha", event: "alpha.created", payload: { id: "item-1" } }]);

  await assert.rejects(
    () => harness.boundActions.invoke({ capability_id: "beta.items.list" }, {}),
    (error) => error instanceof IsolatedHostBoundaryError && error.code === "ISOLATED_HOST_CROSS_PLUGIN_DENIED",
  );

  harness.reset();
  assert.equal(harness.storageOf("plugin-alpha").size, 0);
  assert.deepEqual(harness.events, []);
});

test("D85 isolated plugin harness allows explicit boundary stubs without loading sibling plugins", async () => {
  const harness = createIsolatedPluginHarness({
    plugins: [
      {
        id: "plugin-alpha",
        actions: [makeView("alpha.ping", 1, "plugin-alpha")],
        invoke: async (_ref, _input, _caller, runtime) => {
          const clock = await runtime.actions.invoke({ capability_id: "system.clock.now" }, {});
          return { ok: true, clock };
        },
      },
    ],
    stubs: [
      {
        view: {
          ...makeView("system.clock.now", 1, "system"),
          action: { ...makeView("system.clock.now", 1, "system").action, audiences: ["plugin"], output_schema: { type: "string" } },
        },
        invoke: (_input, caller) => {
          assert.equal(caller.audience, "plugin");
          assert.deepEqual(caller.principal, { kind: "plugin", plugin_uuid: "plugin-alpha" });
          assert.equal(caller.delegated_by, "plugin-alpha");
          return "2026-12-06T00:00:00Z";
        },
      },
    ],
  });

  const result = await harness.boundActions.invoke({ capability_id: "alpha.ping" }, {});
  assert.deepEqual(result, { ok: true, clock: "2026-12-06T00:00:00Z" });
  assert.deepEqual(harness.mountedPluginIds, ["plugin-alpha"]);
});

test("P1-15 isolated plugin harness resolves real ActionView.provider.provider_id for mounted plugins, stubs, and discoverOne", async () => {
  const harness = createIsolatedPluginHarness({
    plugins: [
      {
        id: "plugin-alpha",
        actions: [{
          ...makeView("shared.read", 1, "provider-alpha"),
          action: { ...makeView("shared.read", 1, "provider-alpha").action, output_schema: { type: "string" } },
        }],
        invoke: async () => "from-alpha",
      },
    ],
    stubs: [
      {
        view: {
          ...makeView("shared.read", 1, "system.stub"),
          action: { ...makeView("shared.read", 1, "system.stub").action, output_schema: { type: "string" } },
        },
        invoke: () => "from-stub",
      },
    ],
  });

  assert.equal(
    await harness.boundActions.invoke({ capability_id: "shared.read", provider_id: "provider-alpha" }, {}),
    "from-alpha",
  );
  assert.equal(
    await harness.boundActions.invoke({ capability_id: "shared.read", provider_id: "system.stub" }, {}),
    "from-stub",
  );
  const discoveredStub = await harness.boundActions.discoverOne({ capability_id: "shared.read", provider_id: "system.stub" });
  assert.equal(discoveredStub?.provider.provider_id, "system.stub");
  await assert.rejects(
    () => harness.boundActions.invoke({ capability_id: "shared.read", provider_id: "unmounted-provider" }, {}),
    (error) => error instanceof IsolatedHostBoundaryError && error.code === "ISOLATED_HOST_CROSS_PLUGIN_DENIED",
  );
});

test("3C #49 isolated plugin harness enforces availability, audiences, permissions, owner_only, schemas, duplicates, and plugin principal by default", async () => {
  assert.throws(
    () => createIsolatedPluginHarness({
      plugins: [{
        id: "dup-plugin",
        actions: [makeView("dup.read", 1, "dup-plugin"), makeView("dup.read", 1, "dup-plugin")],
        invoke: async () => ({}),
      }],
    }),
    /Duplicate isolated action view: dup-plugin:dup\.read/,
  );

  const strict = createIsolatedPluginHarness({
    ownerActorId: "owner-person",
    plugins: [{
      id: "plugin-strict",
      actions: [
        {
          ...makeView("strict.unavailable", 1, "plugin-strict"),
          availability: { available: false, code: "fixture.offline", reason: "Offline", text_key: "common.error.unavailable" },
        },
        {
          ...makeView("strict.perm", 1, "plugin-strict"),
          action: {
            ...makeView("strict.perm", 1, "plugin-strict").action,
            permissions: ["notes:write"],
            input_schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
            output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
          },
        },
        {
          ...makeView("strict.owner", 1, "plugin-strict"),
          action: { ...makeView("strict.owner", 1, "plugin-strict").action, owner_only: true },
        },
        {
          ...makeView("strict.bad-output", 1, "plugin-strict"),
          action: { ...makeView("strict.bad-output", 1, "plugin-strict").action, output_schema: { type: "object", required: ["ok"] } },
        },
        {
          ...makeView("strict.escalate", 1, "plugin-strict"),
          action: { ...makeView("strict.escalate", 1, "plugin-strict").action, audiences: ["user"] },
        },
      ],
      invoke: async (ref, _input, _caller, runtime) => {
        if (ref.capability_id === "strict.escalate") {
          return await runtime.actions.invoke({ capability_id: "strict.owner" }, {});
        }
        if (ref.capability_id === "strict.bad-output") return {};
        return { ok: true };
      },
    }],
  });

  const baseCaller = {
    actor_id: "owner-person",
    principal: { kind: "human", entry: "workbench" },
    project_id: "isolated-test-project",
    audience: "user",
    permissions: [],
  };

  await assert.rejects(
    () => strict.actions.invoke(baseCaller, { capability_id: "strict.unavailable" }, {}),
    { code: "fixture.offline" },
  );
  await assert.rejects(
    () => strict.actions.invoke({ ...baseCaller, audience: "mcp" }, { capability_id: "strict.owner" }, {}),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    () => strict.actions.invoke(baseCaller, { capability_id: "strict.perm" }, { name: "x" }),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    () => strict.actions.invoke({ ...baseCaller, permissions: ["notes:write"] }, { capability_id: "strict.perm" }, {}),
    { code: "actions.input_invalid" },
  );
  assert.deepEqual(
    await strict.actions.invoke({ ...baseCaller, permissions: ["notes:write"] }, { capability_id: "strict.perm" }, { name: "ok" }),
    { ok: true },
  );
  await assert.rejects(
    () => strict.actions.invoke({ ...baseCaller, actor_id: "intruder" }, { capability_id: "strict.owner" }, {}),
    { code: "actions.owner_mismatch" },
  );
  await assert.rejects(
    () => strict.actions.invoke(baseCaller, { capability_id: "strict.bad-output" }, {}),
    { code: "actions.output_invalid" },
  );
  await assert.rejects(
    () => strict.actions.invoke(baseCaller, { capability_id: "strict.escalate" }, {}),
    { code: "actions.forbidden" },
  );
});

test("P2-6 isolated plugin harness enforces query_only, allowed_effects, allowed_actions, signal.aborted, and narrows plugin caller permissions", async () => {
  let handlerCalls = 0;
  const harness = createIsolatedPluginHarness({
    plugins: [
      {
        id: "plugin-a",
        actions: [
          {
            ...makeView("alpha.read", 1, "plugin-a"),
            action: { ...makeView("alpha.read", 1, "plugin-a").action, audiences: ["user", "plugin"], output_schema: { type: "object" } },
          },
          {
            ...makeView("alpha.metered", 1, "plugin-a"),
            action: {
              ...makeView("alpha.metered", 1, "plugin-a").action,
              audiences: ["user", "plugin"],
              execution: { cost: "metered" },
              output_schema: { type: "object" },
            },
          },
          {
            ...makeView("alpha.write", 1, "plugin-a"),
            operation: "command",
            action: {
              ...makeView("alpha.write", 1, "plugin-a").action,
              kind: "operation",
              effect: "local_write",
              audiences: ["user", "plugin"],
              output_schema: { type: "object" },
            },
          },
          {
            ...makeView("shared.read", 1, "plugin-a"),
            action: { ...makeView("shared.read", 1, "plugin-a").action, audiences: ["user", "plugin"], output_schema: { type: "object" } },
          },
          {
            ...makeView("alpha.call-admin-stub", 1, "plugin-a"),
            action: { ...makeView("alpha.call-admin-stub", 1, "plugin-a").action, permissions: ["secret:admin"], output_schema: { type: "object" } },
          },
        ],
        invoke: async (ref, _input, _caller, runtime) => {
          handlerCalls += 1;
          if (ref.capability_id === "alpha.call-admin-stub") {
            return await runtime.actions.invoke({ capability_id: "stub.admin-only", provider_id: "system.admin" }, {});
          }
          return { capability_id: ref.capability_id };
        },
      },
      {
        id: "plugin-b",
        permissions: ["plugin:granted"],
        actions: [
          {
            ...makeView("beta.call-granted", 1, "plugin-b"),
            action: { ...makeView("beta.call-granted", 1, "plugin-b").action, output_schema: { type: "object" } },
          },
          {
            ...makeView("beta.call-admin", 1, "plugin-b"),
            action: { ...makeView("beta.call-admin", 1, "plugin-b").action, permissions: ["secret:admin"], output_schema: { type: "object" } },
          },
        ],
        invoke: async (ref, _input, _caller, runtime) => {
          if (ref.capability_id === "beta.call-granted") {
            return await runtime.actions.invoke({ capability_id: "stub.plugin-granted", provider_id: "system.admin" }, {});
          }
          return await runtime.actions.invoke({ capability_id: "stub.admin-only", provider_id: "system.admin" }, {});
        },
      },
    ],
    stubs: [
      {
        view: {
          ...makeView("shared.read", 1, "system.shared"),
          provider: { provider_id: "system.shared", title: "System", kind: "system" },
          action: { ...makeView("shared.read", 1, "system.shared").action, audiences: ["user"], output_schema: { type: "object" } },
        },
        invoke: () => ({ source: "system" }),
      },
      {
        view: {
          ...makeView("stub.admin-only", 1, "system.admin"),
          provider: { provider_id: "system.admin", title: "Admin", kind: "system" },
          action: {
            ...makeView("stub.admin-only", 1, "system.admin").action,
            audiences: ["plugin"],
            permissions: ["secret:admin"],
            output_schema: { type: "object" },
          },
        },
        invoke: () => ({ leaked: true }),
      },
      {
        view: {
          ...makeView("stub.plugin-granted", 1, "system.admin"),
          provider: { provider_id: "system.admin", title: "Admin", kind: "system" },
          action: {
            ...makeView("stub.plugin-granted", 1, "system.admin").action,
            audiences: ["plugin"],
            permissions: ["plugin:granted"],
            output_schema: { type: "object" },
          },
        },
        invoke: (_input, caller) => ({ permissions: [...caller.permissions] }),
      },
    ],
  });

  const user = {
    actor_id: "owner-person",
    principal: { kind: "human", entry: "workbench" },
    project_id: "isolated-test-project",
    audience: "user",
    permissions: ["secret:admin"],
  };

  // 1. query_only refuses commands, non-read actions, and metered queries while allowing plain read queries.
  assert.deepEqual(
    await harness.actions.invoke({ ...user, query_only: true }, { capability_id: "alpha.read" }, {}),
    { capability_id: "alpha.read" },
  );
  await assert.rejects(
    () => harness.actions.invoke({ ...user, query_only: true }, { capability_id: "alpha.write" }, {}),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    () => harness.actions.invoke({ ...user, query_only: true }, { capability_id: "alpha.metered" }, {}),
    { code: "actions.forbidden" },
  );

  // 2. allowed_effects refuses disallowed effects and metered queries under read-only effect lists.
  assert.deepEqual(
    await harness.actions.invoke({ ...user, allowed_effects: ["read"] }, { capability_id: "alpha.read" }, {}),
    { capability_id: "alpha.read" },
  );
  await assert.rejects(
    () => harness.actions.invoke({ ...user, allowed_effects: ["read"] }, { capability_id: "alpha.write" }, {}),
    { code: "actions.forbidden" },
  );
  await assert.rejects(
    () => harness.actions.invoke({ ...user, allowed_effects: ["read"] }, { capability_id: "alpha.metered" }, {}),
    { code: "actions.forbidden" },
  );

  // 3. allowed_actions filters discover & invoke, and an un-scoped entry matches system providers only (never plugin providers).
  const onlyAlphaRead = { ...user, allowed_actions: [{ capability_id: "alpha.read", provider_id: "plugin-a" }] };
  assert.deepEqual(
    (await harness.actions.discover(onlyAlphaRead)).map(v => `${v.provider.provider_id}:${v.capability_id}`),
    ["plugin-a:alpha.read"],
  );
  assert.deepEqual(await harness.actions.invoke(onlyAlphaRead, { capability_id: "alpha.read", provider_id: "plugin-a" }, {}), { capability_id: "alpha.read" });
  await assert.rejects(
    () => harness.actions.invoke(onlyAlphaRead, { capability_id: "alpha.write", provider_id: "plugin-a" }, {}),
    { code: "actions.forbidden" },
  );
  const systemSharedOnly = { ...user, allowed_actions: [{ capability_id: "shared.read" }] };
  assert.deepEqual(
    (await harness.actions.discover(systemSharedOnly)).map(v => `${v.provider.provider_id}:${v.capability_id}`),
    ["system.shared:shared.read"],
  );
  assert.deepEqual(
    await harness.actions.invoke(systemSharedOnly, { capability_id: "shared.read", provider_id: "system.shared" }, {}),
    { source: "system" },
  );
  await assert.rejects(
    () => harness.actions.invoke(systemSharedOnly, { capability_id: "shared.read", provider_id: "plugin-a" }, {}),
    { code: "actions.forbidden" },
  );

  // 4. signal?.aborted rejects before entering the handler.
  const callsBeforeAbort = handlerCalls;
  const aborted = new AbortController();
  aborted.abort(new Error("already cancelled"));
  await assert.rejects(
    () => harness.actions.invoke({ ...user, signal: aborted.signal }, { capability_id: "alpha.read" }, {}),
    { message: "already cancelled" },
  );
  assert.equal(handlerCalls, callsBeforeAbort, "aborted invoke must not enter plugin handler");

  // 5. derivePluginCaller strips human caller permissions instead of inheriting them; explicit plugin permissions work.
  await assert.rejects(
    () => harness.actions.invoke(user, { capability_id: "alpha.call-admin-stub" }, {}),
    { code: "actions.forbidden" },
  );
  assert.deepEqual(
    await harness.actions.invoke(user, { capability_id: "beta.call-granted" }, {}),
    { permissions: ["plugin:granted"] },
  );
  await assert.rejects(
    () => harness.actions.invoke(user, { capability_id: "beta.call-admin" }, {}),
    { code: "actions.forbidden" },
  );
});

test("derivePluginCaller strips outer allowed_actions so plugins can invoke readPluginContext and permitted actions under outer allowed_actions", async () => {
  const harness = createIsolatedPluginHarness({
    context: { selection: { text: "selected text", truncated: false, unsaved: false } },
    plugins: [
      {
        id: "plugin-ctx",
        permissions: ["plugin:granted"],
        actions: [
          {
            ...makeView("ctx.use", 1, "plugin-ctx"),
            action: { ...makeView("ctx.use", 1, "plugin-ctx").action, output_schema: { type: "object" } },
          },
        ],
        invoke: async (_ref, _input, _caller, runtime) => {
          const selection = await runtime.actions.invoke({ capability_id: "context.selection.read", provider_id: "system.context" }, {});
          const granted = await runtime.actions.invoke({ capability_id: "stub.plugin-granted", provider_id: "system.helper" }, {});
          return { selection: selection.value, granted };
        },
      },
    ],
    stubs: [
      {
        view: {
          ...makeView("stub.plugin-granted", 1, "system.helper"),
          provider: { provider_id: "system.helper", title: "Helper", kind: "system" },
          action: {
            ...makeView("stub.plugin-granted", 1, "system.helper").action,
            audiences: ["plugin"],
            permissions: ["plugin:granted"],
            output_schema: { type: "object" },
          },
        },
        invoke: (_input, caller) => ({ hasAllowedActions: Object.hasOwn(caller, "allowed_actions"), permissions: [...caller.permissions] }),
      },
    ],
  });

  const pinnedCaller = {
    actor_id: "owner-person",
    principal: { kind: "human", entry: "workbench" },
    project_id: "isolated-test-project",
    audience: "user",
    permissions: [],
    allowed_actions: [{ capability_id: "ctx.use", provider_id: "plugin-ctx" }],
  };

  assert.deepEqual(
    await harness.actions.invoke(pinnedCaller, { capability_id: "ctx.use", provider_id: "plugin-ctx" }, {}),
    {
      selection: { text: "selected text", truncated: false, unsaved: false },
      granted: { hasAllowedActions: false, permissions: ["plugin:granted"] },
    },
  );
});
