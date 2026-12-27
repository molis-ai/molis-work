import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { createRequire, syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginRuntimeRepository, PluginRuntime, PluginSupervisor, SqlitePluginRuntimeRepository,
  definitionOrigin, isFrozenRegisteredManifest, platformDefinition, pluginManifestDigest, readInstalledManifest } from "@molis-ai/molis-work-plugin-runtime";
import { captureRuntimeStageOwner } from "@molis-ai/molis-work-app-local-host/testing";
import { openInstallTestDatabase } from "./fixtures/plugin-test-database.js";

/**
 * T402 stage owner fence and S-75 (SECURITY-INVARIANTS「Home 的提供方、库归属只认宿主实际定义对象」): the platform keeps a deep-frozen copy
 * of the Manifest it is handed and reads only that copy, so the caller changing its own declaration has no effect on the running
 * instance, and the fence no longer re-serializes the copy on every check. The platform's view of a definition is still the Host's
 * object for every identity the Host keyed by it, and a copy of that view is not.
 */
const ID = "cca15fd8-a945-492d-b1e1-36817c651aef";
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;

function probe(manifestTweak?: (manifest: PluginManifest) => void) {
  const manifest = {
    plugin_uuid: ID, name: "Frozen probe",
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [ID + ".main"], views: [{ view_id: "main", slot: "stage", title: "Main" }] },
    events: { publishes: [], subscribes: [] },
  } as PluginManifest;
  manifestTweak?.(manifest);
  const seen: { self?: unknown; starts: number } = { starts: 0 };
  const definition = {
    manifest,
    event_types: [],
    async start() {
      // A method runs with `this` as the object it was defined on, as when the Runtime called it on that object directly.
      seen.self = this; seen.starts++;
      return { views: [{ descriptor: { contribution_id: ID + ".main", kind: "primary-page", label: "m", slots: [] } }] };
    },
    async stop() {},
  } as PluginDefinition;
  return { definition, manifest, seen };
}

async function running(definition: PluginDefinition) {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition, grants: [] }]);
  assert.equal(supervisor.state(ID)?.status, "running");
  return { runtime, supervisor };
}

test("T402 the platform reads a deep-frozen copy of the Manifest: changing it is refused, and the caller's changes reach nothing running", async () => {
  const { definition, manifest, seen } = probe();
  const before = JSON.stringify(manifest);
  const { runtime, supervisor } = await running(definition);
  const platform = supervisor.manifest(ID)!;
  assert.notEqual(platform, manifest, "the platform holds its own copy");
  assert.equal(JSON.stringify(platform), before);
  assert.equal(isFrozenRegisteredManifest(platform), true);
  assert.equal(isFrozenRegisteredManifest(manifest), false, "the caller's object is left as it was, unfrozen");
  assert.ok(Object.isFrozen(platform) && Object.isFrozen(platform.ui.views![0]) && Object.isFrozen(platform.permissions), "every level of the copy is frozen");
  assert.throws(() => { (platform as { name: string }).name = "Renamed"; }, TypeError);
  assert.throws(() => { (platform.ui.views![0] as { title: string }).title = "Retitled"; }, TypeError);
  assert.throws(() => { (platform.permissions as unknown[]).push({ permission: "storage:private", reason: "late" }); }, TypeError);
  assert.equal(seen.self, definition, "the plugin's method ran with `this` as its own object");

  const owner = captureRuntimeStageOwner({ runtime, supervisor }, "project", { manifest })!;
  assert.ok(owner, "the running instance owns its stage");
  assert.equal(owner.entry.manifest, platform, "the owner is judged on the platform's copy");
  const record = runtime.get(owner.install_id);
  const descriptor = structuredClone(owner.view.descriptor);
  assert.equal(descriptor.contribution_id, ID + ".main");

  // The caller that handed the definition over changes its declaration in place, and then replaces it outright.
  Object.assign(manifest, { name: "Changed by the caller", version: "9.9.9" });
  (manifest.ui.views![0] as { slot: string }).slot = "island";
  (manifest.permissions as unknown[]).push({ permission: "storage:private", reason: "late" });
  Object.assign(definition, { manifest: { ...manifest, plugin_uuid: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" } });

  assert.equal(supervisor.manifest(ID), platform, "the running instance keeps the same Manifest");
  assert.equal(JSON.stringify(platform), before, "and its content");
  assert.doesNotThrow(() => owner.assertCurrent(), "the owner fence still holds");
  const again = captureRuntimeStageOwner({ runtime, supervisor }, "project", { manifest: platform })!;
  assert.equal(again.install_id, owner.install_id);
  assert.equal(again.producer, owner.producer, "the same owner is judged");
  assert.deepEqual(runtime.get(owner.install_id), record, "the install record is unchanged");
  assert.deepEqual(owner.view.descriptor, descriptor, "the original stage declaration is unchanged");
  assert.deepEqual(again.view.descriptor, descriptor, "the same stage is selected again");

  // Every other part of the fence is still checked: a stopped instance is refused.
  supervisor.revoke(ID);
  assert.throws(() => owner.assertCurrent(), code("actions.provider_changed"));
});

test("T402 a declaration that is not plain data is not copied, and the fence keeps comparing its serialization", async () => {
  let label = "Accessor probe";
  const { definition, manifest } = probe(value => { Object.defineProperty(value, "name", { enumerable: true, configurable: true, get: () => label }); });
  const withFunction = probe(value => { Object.defineProperty(value, "~standard", { value: { validate: () => ({}) }, enumerable: false }); });
  assert.equal(platformDefinition(withFunction.definition), withFunction.definition, "a hidden function-valued key is not copied away silently");
  const { runtime, supervisor } = await running(definition);
  assert.equal(supervisor.manifest(ID), manifest, "the platform reads the caller's object as before");
  assert.equal(isFrozenRegisteredManifest(manifest), false);
  assert.equal(Object.isFrozen(manifest), false, "nothing is frozen");
  const owner = captureRuntimeStageOwner({ runtime, supervisor }, "project", { manifest })!;
  assert.doesNotThrow(() => owner.assertCurrent());
  label = "Changed after capture";
  assert.throws(() => owner.assertCurrent(), code("actions.provider_changed"), "a changed serialization is still refused");
});

test("S-75 the platform's view of the Host's definition is admitted as that object; a copy of the view is not", async () => {
  const { definition } = probe();
  const view = platformDefinition(definition);
  assert.notEqual(view, definition);
  assert.equal(definitionOrigin(view), definition, "the view answers as the Host's object");
  assert.equal(platformDefinition(definition), view, "the same view while the declaration is unchanged");
  assert.equal(platformDefinition(view), view);
  const copy = { ...view };
  assert.equal(definitionOrigin(copy), copy, "a copy of the view is its own object, not the Host's");
  assert.notEqual(copy.manifest, definition.manifest);

  const admitted = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS, inProcess: { admit: new Set([definition]) } });
  assert.throws(() => admitted.install({ definition: copy, deployment: "local", grants: [] }), code("plugin.in_process_denied"), "a copy of the view");
  assert.throws(() => admitted.install({ definition: { ...definition }, deployment: "local", grants: [] }), code("plugin.in_process_denied"), "a copy of the Host's object");
  const { install } = admitted.install({ definition: view, deployment: "local", grants: [] });
  await admitted.start(install.install_id);
  assert.equal(admitted.get(install.install_id).state, "running", "the view of the admitted object runs");
});

test("BRC-06 · only a Runtime-owned Manifest skips a repeated SHA-256", t => {
  const crypto = createRequire(import.meta.url)("node:crypto") as typeof import("node:crypto");
  const createHash = crypto.createHash;
  let hashes = 0;
  const hash = t.mock.method(crypto, "createHash", (...args: Parameters<typeof createHash>) => {
    if (args[0] === "sha256") hashes++;
    return createHash(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { hash.mock.restore(); syncBuiltinESMExports(); });

  const { definition, manifest } = probe();
  const snapshot = platformDefinition(definition).manifest;
  const digest = pluginManifestDigest(snapshot);
  assert.equal(pluginManifestDigest(snapshot), digest);
  assert.equal(hashes, 1);

  const original = Object.getOwnPropertyDescriptor(Array.prototype, "toJSON");
  try {
    Object.defineProperty(Array.prototype, "toJSON", { value: () => [], configurable: true });
    assert.equal(isFrozenRegisteredManifest(snapshot), false);
    assert.equal(pluginManifestDigest(snapshot), digest, "the original canonical serializer is still used");
    assert.equal(hashes, 2, "a prototype toJSON bypasses even a seeded cache");
  } finally {
    if (original) Object.defineProperty(Array.prototype, "toJSON", original);
    else Reflect.deleteProperty(Array.prototype, "toJSON");
  }
  assert.equal(pluginManifestDigest(snapshot), digest);
  assert.equal(hashes, 2);

  const outside = Object.freeze(manifest);
  assert.equal(pluginManifestDigest(outside), digest);
  assert.equal(pluginManifestDigest(outside), digest);
  assert.equal(hashes, 4, "the caller's own frozen object is checked each time");
  Object.assign(outside.ui.views![0]!, { title: "Revised external declaration" });
  assert.notEqual(pluginManifestDigest(outside), digest);
  assert.equal(pluginManifestDigest(snapshot), digest);
  assert.equal(hashes, 5);
});

test("BRC-06 · a Manifest decoded from plugin_runtime_installs is checked again after tampering", t => {
  const crypto = createRequire(import.meta.url)("node:crypto") as typeof import("node:crypto");
  const createHash = crypto.createHash;
  let hashes = 0;
  const hash = t.mock.method(crypto, "createHash", (...args: Parameters<typeof createHash>) => {
    if (args[0] === "sha256") hashes++;
    return createHash(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { hash.mock.restore(); syncBuiltinESMExports(); });

  // Stored installs live in the Home's one install table (`home/home.db`), not in a project library.
  const db = openInstallTestDatabase(":memory:");
  t.after(() => db.close());
  const installs = new SqlitePluginRuntimeRepository(db);
  const manifest = platformDefinition(probe().definition).manifest;
  const runtime = new PluginRuntime(installs, undefined, { owners: ISOLATED_OWNERS });
  const record = runtime.install({ definition: probe().definition, deployment: "local", grants: [] }).install;
  const beforeReads = hashes;
  const decoded = readInstalledManifest(db, record);
  assert.ok(decoded);
  assert.equal(hashes - beforeReads, 1, "first decode from SQLite verifies SHA-256 once");
  assert.equal(readInstalledManifest(db, record), decoded, "unchanged SQLite row reuses decoded manifest without re-hashing");
  assert.equal(hashes - beforeReads, 1, "unchanged SQLite manifest_json skips repeated SHA-256");
  const another = { prepare: (sql: string) => db.prepare(sql) };
  assert.equal(readInstalledManifest(another, record), decoded, "the same text through another connection is the Manifest already verified");
  assert.equal(readInstalledManifest(another, { ...record, plugin_id: "another-plugin" }), null, "and it stands for no other plugin");
  assert.equal(hashes - beforeReads, 1);
  assert.equal(pluginManifestDigest(decoded), record.manifest_digest);
  const tampered = { ...manifest, name: "Tampered release" };
  db.prepare("UPDATE plugin_runtime_installs SET manifest_json = ? WHERE install_id = ?").run(JSON.stringify(tampered), record.install_id);
  assert.equal(readInstalledManifest(db, record), null, "a tampered manifest whose digest no longer matches the install row is refused");
  assert.equal(readInstalledManifest(another, record), null, "through any connection");
});

test("D0151 supervisor single and directory views expose starting while activation is pending", async () => {
  const { definition } = probe();
  const original = definition.start.bind(definition);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  definition.start = async (...args) => { enter(); await held; return original(...args); };
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const start = supervisor.start([{ definition, grants: [] }]); await entered;
  try {
    assert.equal(supervisor.state(ID)?.status, "starting");
    assert.equal(supervisor.states().find(state => state.plugin_id === ID)?.status, "starting");
  } finally { release(); await start; }
  assert.equal(supervisor.state(ID)?.status, "running");
  const installId = supervisor.state(ID)?.install_id; assert.ok(installId); await runtime.stop(installId);
});
