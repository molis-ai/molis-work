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
        view: makeView("system.clock.now", 1, "system"),
        invoke: () => "2026-12-06T00:00:00Z",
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
        actions: [makeView("shared.read", 1, "provider-alpha")],
        invoke: async () => "from-alpha",
      },
    ],
    stubs: [
      {
        view: makeView("shared.read", 1, "system.stub"),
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
