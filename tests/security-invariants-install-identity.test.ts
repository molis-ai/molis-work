import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionError, type ActionDefinition, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginExecutor, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { MemoryPluginRuntimeRepository, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL, PluginRuntime, SqlitePluginRuntimeRepository, resolveActionProviderId, type PluginOwners, type ReleasePackages } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { ISOLATED_OWNERS, listedPackage, ownersOf } from "./fixtures/isolated-host.js";

const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const caller = { actor_id: "identity-test", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "p", permissions: [] };

function manifest(pluginId: string, signature: string): PluginManifest {
  return { plugin_uuid: pluginId, name: "Identity fixture",
    publisher: { publisher_id: signature }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
}
const definition = (value: PluginManifest): PluginDefinition => ({ manifest: value, async start() { return { views: [] }; }, async stop() {} });
const install = (runtime: PluginRuntime, pluginId: string, signature: string) =>
  runtime.install({ definition: definition(manifest(pluginId, signature)), deployment: "local", grants: [] });
/** Installs the package the test's release lists for its UUID (129-6 ②): listed first, run in the extension process with that digest. */
const installListed = (runtime: PluginRuntime, owners: ReturnType<typeof ownersOf>, value: PluginManifest) => {
  const listed = listedPackage(definition(value)); owners.list(listed);
  return runtime.install({ definition: listed, deployment: "local", grants: [] });
};

/** Observe all writes through the actual Runtime ports, including the kept-data hook that must never run on an identity refusal. */
function observed(owners: PluginOwners = ISOLATED_OWNERS, releaseIds?: ReleasePackages) {
  const repository = new MemoryPluginRuntimeRepository(), consents = new MemoryPluginConsentLedger(), actions = new ActionService();
  const effects: string[] = [], privateData = new Map<string, string>();
  const rows = new Map<string, PluginInstanceRecord>();
  const executor: PluginExecutor = {
    start: async (d, c) => { effects.push("start"); return { contribution: await d.start(c) }; },
    stop: async (d, c) => { effects.push("stop"); await d.stop?.(c); },
    uninstalled: r => { effects.push("uninstalled"); if (!r.retain_private_data) privateData.delete(r.install_id); },
    keptDataDiscarded: r => { effects.push("discard"); privateData.delete(r.install_id); },
  };
  const ledger = { record: (entry: Parameters<MemoryPluginConsentLedger["record"]>[0]) => { effects.push("consent"); return consents.record(entry); },
    consents: (id: string) => consents.consents(id), consent: (id: string) => consents.consent(id), revoke: consents.revoke.bind(consents) };
  const storage = { get: repository.get.bind(repository), list: repository.list.bind(repository), save: (r: PluginInstanceRecord) => {
    effects.push("save"); rows.set(r.install_id, structuredClone(r)); repository.save(r);
  } };
  const runtime = new PluginRuntime(storage, executor, { owners, ...(releaseIds ? { releaseIds } : {}), consents: ledger, actions: { registry: actions, project_id: "p" } });
  const snapshot = () => ({ installs: runtime.list(), effects: [...effects], rows: [...rows.values()], privateData: [...privateData],
    consents: runtime.list().flatMap(r => consents.consents(r.plugin_id)) });
  function refused(run: () => unknown, expected = "plugin.id_namespace_conflict") {
    const before = snapshot(); assert.throws(run, code(expected)); assert.deepEqual(snapshot(), before, "refusal has no install, consent or private-data effect");
  }
  return { runtime, repository, consents, effects, privateData, actions, snapshot, refused };
}

test("RAC-395 S-75 BL-586 one UUID identifies one installation regardless of the author label", () => {
  const h = observed(), id = "5d0b3f0e-3a7c-4c55-9a8e-2b6f1d0c9e41";
  const first = install(h.runtime, id, "First");
  assert.equal(first.install.install_id, id);
  assert.equal(installIdentity(manifest(id, "Second")), id);
  assert.deepEqual(h.runtime.list().map(row => row.install_id), [id]);
});

test("UUID-05 UPP-21 S-75 an installed package cannot use the in-process default or an explicit host boundary", () => {
  const h = observed(), value = manifest("5d0b3f0e-3a7c-4c55-9a8e-2b6f1d0c9e41", "Example");
  for (const execution of [undefined, "host"] as const) {
    const packaged = { ...definition(value), package_digest: "a".repeat(64), execution };
    h.refused(() => h.runtime.install({ definition: packaged, deployment: "local" }), "plugin.in_process_denied");
  }
});

test("RAC-399 S-75 S-reserved-host-prefix a UUID the release preinstalls refuses every package but the listed one", () => {
  const shipped = "d816edfb-1ff5-4964-bb10-5e9ffe1f0617", owners = ownersOf(), h = observed(owners);
  owners.list(listedPackage(definition(manifest(shipped, "host-label"))));
  // Whatever a package says about itself, or whoever signed it, code that is not the listed package does not take the id: in the Host's
  // process, in the extension process without a package, or with another package's digest.
  for (const signature of ["someone", "a".repeat(64), "host-label"]) {
    h.refused(() => install(h.runtime, shipped, signature));
    h.refused(() => h.runtime.install({ definition: { ...definition(manifest(shipped, signature)), execution: "sandbox" }, deployment: "local", grants: [] }));
    h.refused(() => h.runtime.install({ definition: { ...definition(manifest(shipped, signature)), execution: "sandbox", package_digest: "c".repeat(64) }, deployment: "local", grants: [] }));
  }
  // 129-6 ②: the listed package (UUID, package digest, Manifest), run in the extension process, holds it, whichever object carries it: the
  // release's list decides, not which object the Host made (a copy equal in every field is the same package, in another Runtime). One Runtime
  // still keeps one implementation of the same content: a second object is refused there, as for any plugin.
  const first = listedPackage(definition(manifest(shipped, "host-label")));
  assert.equal(h.runtime.install({ definition: first, deployment: "local", grants: [] }).install.state, "installed");
  assert.equal(new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners }).install({ definition: { ...first }, deployment: "local", grants: [] }).install.state, "installed");
  assert.throws(() => h.runtime.install({ definition: { ...first }, deployment: "local", grants: [] }), code("plugin.definition_conflict"));
  // Another UUID is another plugin: nothing about it is held for the release.
  assert.equal(install(h.runtime, "ec816a07-64a6-4a90-a5d1-0df59fc85458", "someone").install.state, "installed");
});

test("129-6 S-75 a definition with the listed UUID and package digest but another Manifest is not the release's package", () => {
  const shipped = "d816edfb-1ff5-4964-bb10-5e9ffe1f0617", owners = ownersOf(), h = observed(owners);
  const listed = listedPackage(definition(manifest(shipped, "host-label")));
  owners.list(listed);
  // The list names the Manifest as well as the bytes: a copy that pairs the listed digest with another Manifest is refused, by a person's
  // install and by the release's, before anything is written.
  const other = { ...listed, manifest: { ...manifest(shipped, "host-label"), name: "Another plugin" } };
  h.refused(() => h.runtime.install({ definition: other, deployment: "local", grants: [] }));
  h.refused(() => h.runtime.installPreinstalled(other));
  assert.equal(h.runtime.installPreinstalled(listed).install.state, "installed");
});

test("129-6 S-75 the release never replaces an installation its list did not make: another package on a UUID it later ships stays as it is", () => {
  const later = "3e9c2a71-5d84-4b0f-9a6e-7c1d2b3e4f50", owners = ownersOf(), h = observed(owners);
  // A person's package installed before any release listed the UUID; then a release lists its own package of that UUID.
  const own = install(h.runtime, later, "someone").install;
  const listed = listedPackage(definition(manifest(later, "host-label")));
  owners.list(listed);
  h.refused(() => h.runtime.installPreinstalled(listed));
  assert.deepEqual(h.runtime.get(own.install_id), own, "the person's installation is untouched");
});

test("PSD-04 S-reserved-host-prefix no package installs under the platform's own prefix system., not even one a release would list", () => {
  const owners = ownersOf(), h = observed(owners);
  // 44B: the platform's own parts are `system.*`, which the Host mounts itself (Shelf, `shelf-part.ts`) and never installs; no package
  // installs under that prefix, whoever signed it, and no list makes one the release's.
  for (const id of ["system.characters", "system.assistant", "system.artifacts", "system.shelf", "system.not-yet-named"]) {
    h.refused(() => install(h.runtime, id, "someone")); h.refused(() => install(h.runtime, id, "a".repeat(64)));
    h.refused(() => installListed(h.runtime, owners, manifest(id, "host-label")));
  }
});

/** A release folder that carries `ids`, each signed by `signer` (the folder's key, or this Home's for a package it ships unsigned). */
const RELEASE_DIGEST = "a".repeat(64), OTHER_DIGEST = "b".repeat(64);
const release = (ids: readonly string[], signer = RELEASE_DIGEST): ReleasePackages => ({ has: id => ids.includes(id), matches: (id, signature) => ids.includes(id) && signature === signer });
const sandboxed = (pluginId: string, signature: string): PluginDefinition => ({ ...definition(manifest(pluginId, "Example")), package_digest: signature, execution: "sandbox" });

test("PSD-04a S-reserved-host-prefix a UUID this release ships in its package folder installs only as that folder's package, and other UUIDs stay open", () => {
  // 44C P-13, kept under decision 70 until X-6's official-UUID list replaces it: where the code comes from decides, not a trust level.
  const shipped = "6f847bc6-d6e6-45fe-9f2e-98fc57c5fda7", h = observed(ownersOf(), release([shipped]));
  // Another signer, an unsigned label, or code in the Host's process (a development directory's plugin) does not take the release's id.
  h.refused(() => h.runtime.install({ definition: sandboxed(shipped, OTHER_DIGEST), deployment: "local", grants: [] }));
  h.refused(() => h.runtime.install({ definition: sandboxed(shipped, "official-looking-label"), deployment: "local", grants: [] }));
  h.refused(() => install(h.runtime, shipped, RELEASE_DIGEST));
  assert.equal(h.runtime.install({ definition: sandboxed(shipped, RELEASE_DIGEST), deployment: "local", grants: [] }).install.plugin_id, shipped);
  assert.equal(install(h.runtime, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", "someone").install.plugin_id, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9");
  assert.equal(h.runtime.install({ definition: sandboxed("294ae82b-b3fe-4dd6-8e65-28613de2a18e", OTHER_DIGEST), deployment: "local", grants: [] }).install.plugin_id, "294ae82b-b3fe-4dd6-8e65-28613de2a18e");
});

test("W1-c2 S-reserved-host-prefix the Runtime refuses a platform text_prefix to every installation but its owner, whatever path reached it", () => {
  // Batch 113 W1-c2: the signed preview is not the only way in (plugin dev installs straight into the Runtime), so the Runtime checks it too.
  // X-1a: each prefix has one owner; the Host's build is not exempt.
  const shelf = "9e2c4a51-3f7b-4d8e-a0c6-1b5d7f9e2a43";
  const owners = ownersOf([], { textPrefixes: new Map<string, string | null>([["workbench", null], ["shelf", shelf]]) }), h = observed(owners);
  const worded = (pluginId: string, signature: string, prefix: string): PluginManifest =>
    ({ ...manifest(pluginId, signature), ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: prefix } } });
  const installWorded = (pluginId: string, signature: string, prefix: string) =>
    h.runtime.install({ definition: definition(worded(pluginId, signature, prefix)), deployment: "local", grants: [] });
  for (const prefix of ["workbench", "shelf"]) {
    h.refused(() => installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "someone", prefix));
    h.refused(() => installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "a".repeat(64), prefix));
    h.refused(() => installListed(h.runtime, owners, worded("3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", "host-label", prefix)));
  }
  assert.equal(installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "someone", "notes").install.state, "installed", "its own prefix installs");
  assert.equal(installListed(h.runtime, owners, worded(shelf, "host-label", "shelf")).install.state, "installed", "the owner holds its own prefix");
});

test("RAC-399 S-75 identity refusals precede consents and retained or discarded private-data cleanup", async () => {
  for (const retain_private_data of [false, true]) {
    const owners = ownersOf(), h = observed(owners), id = "c1903a2b-8bf7-4fc1-bea1-d584042b9fe5";
    const original = install(h.runtime, id, "owner");
    h.privateData.set(original.install.install_id, "private bytes");
    await h.runtime.uninstall(original.install.install_id, { retain_private_data });
    // This id becomes part of the next Host build. A refusal must not prepare/erase the earlier uninstalled installation's data.
    owners.ids.add(id);
    const requested = manifest(id, "owner");
    h.refused(() => h.runtime.install({ definition: definition(requested), deployment: "local", grants: []}));
  }
});

function actionable(id: string, signature: string, calls: string[]) {
  const action: ActionDefinition<Record<string, never>, string> = { capability_id: `${id}.read`, operation: "query",
    action: { title: "Read identity", description: "Read the running installation", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "string" } } };
  const plugin: PluginDefinition = { manifest: { ...manifest(id, signature), actions: [action] },
    async start() { calls.push(`start:${id}`); return { actions: [{ ...action, handle: () => { calls.push(`handle:${id}`); return id; } }] }; } };
  return { plugin, action };
}

test("P-13 S-reserved-host-prefix a release id is taken only as that folder's package, at install and again at every start, so a record that skipped the preview never runs", async () => {
  const shipped = "6f847bc6-d6e6-45fe-9f2e-98fc57c5fda7";
  // At start: a record for the id signed by another key arrives through the repository (as if installed past the preview, here by a
  // Runtime that was told of no release package); the Host's Runtime, which knows the folder, refuses it before activation, at start and recovery.
  for (const restart of [false, true]) {
    const db = openTestSqlite(":memory:"); db.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
    try {
      const repository = new SqlitePluginRuntimeRepository(db), service = new ActionService(), calls: string[] = [];
      const forged = actionable(shipped, OTHER_DIGEST, calls), genuine = actionable(shipped, RELEASE_DIGEST, calls);
      const forgedPlugin: PluginDefinition = { ...forged.plugin, execution: "sandbox" }, genuinePlugin: PluginDefinition = { ...genuine.plugin, package_digest: RELEASE_DIGEST, execution: "sandbox" };
      const lax = new PluginRuntime(repository, undefined, { owners: ownersOf(), actions: { registry: service, project_id: "p" } });
      const record = lax.install({ definition: forgedPlugin, deployment: "local", grants: [] }).install;
      const strictOptions = { owners: ownersOf(), releaseIds: release([shipped]), actions: { registry: service, project_id: "p" } };
      const runtime = restart ? new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, strictOptions) : new PluginRuntime(repository, undefined, strictOptions);
      runtime.register(forgedPlugin);
      await assert.rejects(runtime.start(record.install_id), code("plugin.id_namespace_conflict"));
      assert.equal(runtime.get(record.install_id).state, "crashed"); assert.equal(runtime.get(record.install_id).last_error_code, "plugin.id_namespace_conflict");
      await assert.rejects(runtime.recover(record.install_id), code("plugin.id_namespace_conflict"));
      assert.deepEqual(calls, [], "the forged package never started");
      assert.deepEqual(service.discover(caller), [], "nothing registered under the release id");
      await runtime.uninstall(record.install_id);
      // The package as the release signs it installs and starts in the same Runtime.
      const kept = runtime.install({ definition: genuinePlugin, deployment: "local", grants: [] }).install;
      await runtime.start(kept.install_id);
      assert.deepEqual(calls, [`start:${shipped}`]);
      await runtime.stop(kept.install_id);
    } finally { db.close(); }
  }
});

test("RAC-396 S-75 an installation's actions are registered under its bare plugin UUID wherever its code runs, and neither the embedder nor another spelling gives it another id", async () => {
  const id = "54b72863-5464-4221-bf2d-5fbae3fd2d8d";
  for (const { owned, execution } of [{ owned: false }, { owned: false, execution: "sandbox" as const }, { owned: true }]) {
    const service = new ActionService(), calls: string[] = [], fixture = actionable(id, "label", calls), owners = ownersOf();
    const registered: string[] = [];
    const registry = { registerProvider: (r: ActionProviderRegistration) => { registered.push(r.provider.provider_id); return service.registerProvider(r); } };
    // The embedder has no say in the name: what it would answer is not read.
    const runtime = new PluginRuntime(undefined, undefined, { owners,
      actions: { registry, project_id: "p", providerId: () => "embedder-chosen" } as NonNullable<ConstructorParameters<typeof PluginRuntime>[2]["actions"]> });
    const installing = owned ? listedPackage(fixture.plugin) : { ...fixture.plugin, ...(execution ? { execution } : {}) };
    if (owned) owners.list(installing);
    const installed = runtime.install({ definition: installing, deployment: "local", grants: [] }).install;
    // Batch 113 W1-f: a plugin's provider is its UUID, in the sandbox as in the Host's process (no `plugin:` prefix).
    await runtime.start(installed.install_id);
    assert.deepEqual(registered, [id]);
    assert.equal(resolveActionProviderId(runtime.get(installed.install_id)), id);
    await assert.rejects(Promise.resolve(service.invoke(caller, { ...fixture.action, provider_id: "embedder-chosen" }, {})), code("actions.provider_changed"));
    assert.deepEqual(calls, [`start:${id}`], "nothing answers under the id the embedder would have given");
    assert.equal(await service.invoke(caller, { ...fixture.action, provider_id: id }, {}), id);
    await runtime.stop(installed.install_id);
  }
  const impostor = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  assert.throws(() => install(impostor, `plugin:${id}`, "label"), code("plugin.manifest_invalid"), "a plugin is its UUID: no other spelling installs, so none can pose as another provider");
});

test("RAC-399 S-75 a record whose UUID a later release preinstalls crashes before activation in the same or a new Runtime", async () => {
  for (const restart of [false, true]) {
    const db = openTestSqlite(":memory:"); db.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
    try {
      const repository = new SqlitePluginRuntimeRepository(db), service = new ActionService(), calls: string[] = [], registrations: string[] = [];
      const owners = ownersOf(), consents = new MemoryPluginConsentLedger();
      const registry = { registerProvider: (r: ActionProviderRegistration) => { registrations.push(r.provider.provider_id); return service.registerProvider(r); } };
      const runtimeOptions = { owners, consents, actions: { registry, project_id: "p" } };
      const original = new PluginRuntime(repository, undefined, runtimeOptions), id = "36bc17c0-a311-4382-9581-ab926e87f36c";
      const old = actionable(id, "same-label", calls);
      const installed = original.install({ definition: old.plugin, deployment: "local", grants: [] }).install;
      await original.start(installed.install_id);
      assert.equal(await service.invoke(caller, { ...old.action, provider_id: id }, {}), id);
      if (restart) await original.stop(installed.install_id, { preserve_enabled: true });
      // The next release preinstalls this UUID (another package): the person's installation is never run as it, nor replaced.
      owners.list({ manifest: old.plugin.manifest, package_digest: "d".repeat(64) });
      const runtime = restart ? new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, runtimeOptions) : original;
      if (restart) runtime.register(old.plugin); // The usual load path for an existing installation; it does not reinstall it.
      const priorCalls = [...calls], priorConsents = consents.consents(id), priorRegistrations = [...registrations];
      await assert.rejects(runtime.start(installed.install_id), code("plugin.id_namespace_conflict"));
      assert.equal(runtime.get(installed.install_id).state, "crashed"); assert.equal(runtime.get(installed.install_id).last_error_code, "plugin.id_namespace_conflict");
      assert.deepEqual(calls, priorCalls); assert.deepEqual(registrations, priorRegistrations); assert.deepEqual(consents.consents(id), priorConsents);
      assert.deepEqual(service.discover(caller), [], "an existing live provider is withdrawn and a new one is never registered");
      await assert.rejects(service.invoke(caller, { ...old.action, provider_id: id }, {}), { code: "actions.missing" });
      await assert.rejects(runtime.recover(installed.install_id), code("plugin.id_namespace_conflict"));
      assert.equal(runtime.get(installed.install_id).state, "crashed"); assert.equal(runtime.get(installed.install_id).last_error_code, "plugin.id_namespace_conflict");
      assert.deepEqual(calls, priorCalls); assert.deepEqual(registrations, priorRegistrations);
      // Removing the conflict permits explicit recovery on the same public path, without reinstalling or losing data.
      owners.unlist(id);
      await runtime.recover(installed.install_id);
      assert.equal(await service.invoke(caller, { ...old.action, provider_id: id }, {}), id);
      await runtime.stop(installed.install_id);
    } finally { db.close(); }
  }
});

test("RAC-399 S-75 Runtime construction requires the Host's owners even for JavaScript callers", () => {
  // @ts-expect-error Deliberately missing the required owners, as an untyped embedder might do.
  assert.throws(() => new PluginRuntime(), code("plugin.state_invalid"));
  // @ts-expect-error An options object that omits owners must not silently disable the boundary.
  assert.throws(() => new PluginRuntime(undefined, undefined, {}), code("plugin.state_invalid"));
});
