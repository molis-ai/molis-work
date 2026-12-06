import assert from "node:assert/strict";
import test from "node:test";
import { createIsolatedPluginHarness, IsolatedHostBoundaryError } from "../dist/index.js";

const makeView = (capability_id, version, provider_id) => ({
  capability_id,
  version,
  ...(provider_id ? { provider_id } : {}),
  title: capability_id,
  description: capability_id,
  effect_class: "read",
  input_schema: { type: "object", properties: {} },
  output_schema: { type: "object", properties: {} },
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
    { capability_id: "alpha.items.create", version: 1 },
    { title: "Isolated task" },
  );
  assert.deepEqual(created, { id: "item-1", input: { title: "Isolated task" } });
  assert.equal(harness.storageOf("plugin-alpha").size, 1);
  assert.deepEqual(harness.events, [{ pluginId: "plugin-alpha", event: "alpha.created", payload: { id: "item-1" } }]);

  await assert.rejects(
    () => harness.boundActions.invoke({ capability_id: "beta.items.list", version: 1 }, {}),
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
          const clock = await runtime.actions.invoke({ capability_id: "system.clock.now", version: 1 }, {});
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

  const result = await harness.boundActions.invoke({ capability_id: "alpha.ping", version: 1 }, {});
  assert.deepEqual(result, { ok: true, clock: "2026-12-06T00:00:00Z" });
  assert.deepEqual(harness.mountedPluginIds, ["plugin-alpha"]);
});
