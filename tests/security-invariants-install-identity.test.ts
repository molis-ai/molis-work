import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionError, type ActionDefinition, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginExecutor, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { HOST_BUILD_TRUST, MemoryPluginConsentLedger, MemoryPluginRuntimeRepository, PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL, PluginRuntime,
  SqlitePluginRuntimeRepository, UNSIGNED_TRUST, resolveActionProviderId, type ReleasePackages } from "@molis-ai/molis-work-plugin-runtime";
import { ISOLATED_HOST_IDS } from "./fixtures/isolated-host.js";

const FINGERPRINT = `ed25519:sha256:${"a".repeat(64)}`;
const OTHER_KEY = `ed25519:sha256:${"b".repeat(64)}`;
const PINNED = { level: "pinned", publisher_key_id: FINGERPRINT } as const;
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const caller = { actor_id: "identity-test", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "p", permissions: [] };

function manifest(pluginId: string, signature: string): PluginManifest {
  return { plugin_uuid: pluginId, version: "1.0.0", name: "Identity fixture", kind: "app",
    publisher: { publisher_id: "identity", signature }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [], capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] } };
}
const definition = (value: PluginManifest): PluginDefinition => ({ manifest: value, async start() { return { kind: "app", views: [] }; }, async stop() {} });
const install = (runtime: PluginRuntime, pluginId: string, signature: string, trust: Parameters<PluginRuntime["install"]>[0]["trust"] = UNSIGNED_TRUST) =>
  runtime.install({ definition: definition(manifest(pluginId, signature)), deployment: "local", grants: [], trust });

/** Observe all writes through the actual Runtime ports, including the kept-data hook that must never run on an identity refusal. */
function observed(hostIds: ReadonlySet<string> = ISOLATED_HOST_IDS, releaseIds?: ReleasePackages, reservedTextPrefixes?: ReadonlySet<string>) {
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
    consents: (id: string) => consents.consents(id), publishers: () => consents.publishers(), pinPublisher: consents.pinPublisher.bind(consents) };
  const storage = { get: repository.get.bind(repository), list: repository.list.bind(repository), save: (r: PluginInstanceRecord) => {
    effects.push("save"); rows.set(r.install_id, structuredClone(r)); repository.save(r);
  } };
  const runtime = new PluginRuntime(storage, executor, { hostIds, ...(releaseIds ? { releaseIds } : {}),
    ...(reservedTextPrefixes ? { reservedTextPrefixes: () => reservedTextPrefixes } : {}), consents: ledger, actions: { registry: actions, project_id: "p" } });
  const snapshot = () => ({ installs: runtime.list(), effects: [...effects], rows: [...rows.values()], privateData: [...privateData],
    consents: runtime.list().flatMap(r => consents.consents(r.plugin_id)), publishers: consents.publishers() });
  function refused(run: () => unknown, expected = "plugin.id_namespace_conflict") {
    const before = snapshot(); assert.throws(run, code(expected)); assert.deepEqual(snapshot(), before, "refusal has no install, consent or private-data effect");
  }
  return { runtime, repository, consents, effects, privateData, actions, snapshot, refused };
}

test("RAC-394 S-75 a signature in the fingerprint form is for a pinned key only, never for a label the author wrote", () => {
  const h = observed();
  for (const signature of [FINGERPRINT, FINGERPRINT.toUpperCase(), ` ${FINGERPRINT}`, `${FINGERPRINT}\t`, ` \n${FINGERPRINT.toUpperCase()} \t`]) {
    for (const trust of [UNSIGNED_TRUST, HOST_BUILD_TRUST]) h.refused(() => install(h.runtime, "68dcffac-65ed-4a72-aff2-6583f995b490", signature, trust), "plugin.signer_mismatch");
  }
  h.refused(() => install(h.runtime, "68dcffac-65ed-4a72-aff2-6583f995b490", OTHER_KEY, PINNED), "plugin.signer_mismatch");
  h.refused(() => install(h.runtime, "68dcffac-65ed-4a72-aff2-6583f995b490", "copied-label", PINNED), "plugin.signer_mismatch");
  assert.equal(install(h.runtime, "68dcffac-65ed-4a72-aff2-6583f995b490", FINGERPRINT, PINNED).install.publisher_trust, "pinned");
  assert.equal(install(h.runtime, "a3af9bf3-bfbb-45a0-976b-2eb566a9550f", "my-own-label").install.publisher_trust, "unsigned");
});

test("RAC-395 S-75 BL-586 one UUID under another publisher's label is another installation in the Runtime; the Host keeps one per library", () => {
  // The Runtime keys an installation by UUID and signature, so the two never share a record, grants or data. That a library holds only one of
  // them is the Host's rule, refused at the confirmation (S-75 ③, RAC-1500 in security-invariants-plugin-install).
  const h = observed(), first = install(h.runtime, "5d0b3f0e-3a7c-4c55-9a8e-2b6f1d0c9e41", "first");
  const second = install(h.runtime, "5d0b3f0e-3a7c-4c55-9a8e-2b6f1d0c9e41", "second");
  assert.notEqual(second.install.install_id, first.install.install_id, "BL-586 remains a separate decision");
  assert.equal(second.install.plugin_id, first.install.plugin_id);
});

test("RAC-399 S-75 S-reserved-host-prefix a UUID the Host's build ships is not for another trust level, unsigned or under a pinned key", () => {
  const shipped = "d816edfb-1ff5-4964-bb10-5e9ffe1f0617", h = observed(new Set([shipped]));
  h.refused(() => install(h.runtime, shipped, "someone")); h.refused(() => install(h.runtime, shipped, FINGERPRINT, PINNED));
  assert.equal(install(h.runtime, shipped, "host-label", HOST_BUILD_TRUST).install.publisher_trust, "host");
  assert.equal(install(h.runtime, "d0a4ba9e-9fc0-4a40-b1f3-3140d00e04a5", "host-label", HOST_BUILD_TRUST).install.publisher_trust, "host");
  // Another UUID is another plugin: nothing about it is held for the Host.
  assert.equal(install(h.runtime, "ec816a07-64a6-4a90-a5d1-0df59fc85458", "someone").install.publisher_trust, "unsigned");
});

test("PSD-04 S-reserved-host-prefix no package of any trust installs under the platform's own prefix system.; only the Host's build runs a part there", () => {
  const h = observed(new Set<string>());
  // 44B: the platform's own parts are `system.*`; no package installs under that prefix, unsigned or pinned. Only the Host's own build
  // runs one there (the Shelf the runtime hosts).
  for (const id of ["system.characters", "system.assistant", "system.artifacts", "system.shelf", "system.not-yet-named"]) {
    h.refused(() => install(h.runtime, id, "someone")); h.refused(() => install(h.runtime, id, FINGERPRINT, PINNED));
  }
  assert.equal(install(h.runtime, "system.shelf", "host-label", HOST_BUILD_TRUST).install.publisher_trust, "host", "the platform's own Shelf runs in the runtime");
});

/** A release folder that carries `ids`, each signed by `signer` (the folder's key, or this Home's for a package it ships unsigned). */
const release = (ids: readonly string[], signer = FINGERPRINT): ReleasePackages => ({ has: id => ids.includes(id), signedBy: (id, signature) => ids.includes(id) && signature === signer });

test("PSD-04a S-reserved-host-prefix a UUID this release ships in its package folder installs under that package's signer, and other UUIDs stay open", () => {
  const h = observed(new Set<string>(), release(["6f847bc6-d6e6-45fe-9f2e-98fc57c5fda7"]));
  assert.equal(install(h.runtime, "6f847bc6-d6e6-45fe-9f2e-98fc57c5fda7", FINGERPRINT, PINNED).install.publisher_trust, "pinned");
  assert.equal(install(h.runtime, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9", "someone").install.plugin_id, "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9");
  assert.equal(install(h.runtime, "294ae82b-b3fe-4dd6-8e65-28613de2a18e", FINGERPRINT, PINNED).install.plugin_id, "294ae82b-b3fe-4dd6-8e65-28613de2a18e");
});

test("W1-c2 S-reserved-host-prefix the Runtime refuses a platform text_prefix to every installation but the Host's build, whatever path reached it", () => {
  // Batch 113 W1-c2: the signed preview is not the only way in (plugin dev installs straight into the Runtime), so the Runtime checks it too.
  const h = observed(new Set<string>(), undefined, new Set(["workbench", "shelf"]));
  const worded = (pluginId: string, signature: string, prefix: string): PluginManifest =>
    ({ ...manifest(pluginId, signature), ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: prefix } } });
  const installWorded = (pluginId: string, signature: string, prefix: string, trust: Parameters<PluginRuntime["install"]>[0]["trust"]) =>
    h.runtime.install({ definition: definition(worded(pluginId, signature, prefix)), deployment: "local", grants: [], trust });
  for (const prefix of ["workbench", "shelf"]) {
    h.refused(() => installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "someone", prefix, UNSIGNED_TRUST));
    h.refused(() => installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", FINGERPRINT, prefix, PINNED));
  }
  assert.equal(installWorded("0b4f7d1e-7a6d-4c0e-9d3c-5b1f2a7e8c90", "someone", "notes", UNSIGNED_TRUST).install.publisher_trust, "unsigned", "its own prefix installs");
  assert.equal(installWorded("9e2c4a51-3f7b-4d8e-a0c6-1b5d7f9e2a43", "host-label", "shelf", HOST_BUILD_TRUST).install.publisher_trust, "host", "the Host's build holds its own prefix");
});

test("P-13 S-reserved-host-prefix a release id is taken only under that package's signer, at install and again at every start, so a record that skipped the preview never runs", async () => {
  const shipped = "6f847bc6-d6e6-45fe-9f2e-98fc57c5fda7";
  // At install: the same id signed by another pinned key, or under an unsigned label, is refused with nothing written.
  const h = observed(new Set<string>(), release([shipped]));
  h.refused(() => install(h.runtime, shipped, OTHER_KEY, { level: "pinned", publisher_key_id: OTHER_KEY }));
  h.refused(() => install(h.runtime, shipped, "official-looking-label"));
  // At start: a record for the id signed by another key arrives through the repository (as if installed past the preview, here by a
  // Runtime that let any signer through); the Host's Runtime, which binds the signer, refuses it before activation, at start and recovery.
  for (const restart of [false, true]) {
    const db = openTestSqlite(":memory:"); db.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
    try {
      const repository = new SqlitePluginRuntimeRepository(db), service = new ActionService(), calls: string[] = [];
      const forged = actionable(shipped, OTHER_KEY, calls), genuine = actionable(shipped, FINGERPRINT, calls);
      const lax = new PluginRuntime(repository, undefined, { hostIds: ISOLATED_HOST_IDS, actions: { registry: service, project_id: "p" } });
      const record = lax.install({ definition: forged.plugin, deployment: "local", grants: [], trust: { level: "pinned", publisher_key_id: OTHER_KEY } }).install;
      const strictOptions = { hostIds: ISOLATED_HOST_IDS, releaseIds: release([shipped]), actions: { registry: service, project_id: "p" } };
      const runtime = restart ? new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, strictOptions) : new PluginRuntime(repository, undefined, strictOptions);
      runtime.register(forged.plugin);
      await assert.rejects(runtime.start(record.install_id), code("plugin.id_namespace_conflict"));
      assert.equal(runtime.get(record.install_id).state, "crashed"); assert.equal(runtime.get(record.install_id).last_error_code, "plugin.id_namespace_conflict");
      await assert.rejects(runtime.recover(record.install_id), code("plugin.id_namespace_conflict"));
      assert.deepEqual(calls, [], "the forged package never started");
      assert.deepEqual(service.discover(caller), [], "nothing registered under the release id");
      await runtime.uninstall(record.install_id);
      // The package as the release signs it installs and starts in the same Runtime.
      const kept = runtime.install({ definition: genuine.plugin, deployment: "local", grants: [], trust: PINNED }).install;
      await runtime.start(kept.install_id);
      assert.deepEqual(calls, [`start:${shipped}`]);
      await runtime.stop(kept.install_id);
    } finally { db.close(); }
  }
});

test("RAC-394 RAC-399 S-75 identity refusals precede consents and retained or discarded private-data cleanup", async () => {
  for (const retain_private_data of [false, true]) {
    const hostIds = new Set<string>(), h = observed(hostIds), id = "c1903a2b-8bf7-4fc1-bea1-d584042b9fe5";
    const original = install(h.runtime, id, "owner");
    h.privateData.set(original.install.install_id, "private bytes");
    await h.runtime.uninstall(original.install.install_id, { retain_private_data });
    // This id becomes part of the next Host build. A refusal must not prepare/erase the earlier uninstalled installation's data.
    hostIds.add(id);
    const requested = manifest(id, "owner");
    h.refused(() => h.runtime.install({ definition: definition(requested), deployment: "local", grants: [], trust: UNSIGNED_TRUST,
      discard_kept_data: true }));
  }
});

function actionable(id: string, signature: string, calls: string[]) {
  const action: ActionDefinition<Record<string, never>, string> = { capability_id: `${id}.read`, version: 1, operation: "query",
    action: { title: "Read identity", description: "Read the running installation", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "string" } } };
  const plugin: PluginDefinition = { manifest: { ...manifest(id, signature), actions: [action] },
    async start() { calls.push(`start:${id}`); return { kind: "app", actions: [{ ...action, handle: () => { calls.push(`handle:${id}`); return id; } }] }; } };
  return { plugin, action };
}

test("RAC-396 S-75 an installation's actions are registered under its install id, and under its bare plugin UUID only when it is of the Host's build or runs in the sandbox", async () => {
  const id = "54b72863-5464-4221-bf2d-5fbae3fd2d8d";
  for (const { trust, execution } of [{ trust: UNSIGNED_TRUST }, { trust: PINNED }, { trust: UNSIGNED_TRUST, execution: "sandbox" as const },
    { trust: PINNED, execution: "sandbox" as const }, { trust: HOST_BUILD_TRUST }]) {
    const service = new ActionService(), calls: string[] = [], fixture = actionable(id, trust.level === "pinned" ? FINGERPRINT : "label", calls);
    const registered: string[] = [];
    const registry = { registerProvider: (r: ActionProviderRegistration) => { registered.push(r.provider.provider_id); return service.registerProvider(r); } };
    // The embedder has no say in the name: what it would answer is not read.
    const runtime = new PluginRuntime(undefined, undefined, { hostIds: ISOLATED_HOST_IDS,
      actions: { registry, project_id: "p", providerId: () => id } as NonNullable<ConstructorParameters<typeof PluginRuntime>[2]["actions"]> });
    const installed = runtime.install({ definition: { ...fixture.plugin, ...(execution ? { execution } : {}) }, deployment: "local", trust, grants: [] }).install;
    const own = trust.level === "host" || execution === "sandbox" ? id : installed.install_id;
    await runtime.start(installed.install_id);
    assert.deepEqual(registered, [own]);
    assert.equal(resolveActionProviderId(runtime.get(installed.install_id)), own);
    if (own !== id) {
      await assert.rejects(Promise.resolve(service.invoke(caller, { ...fixture.action, provider_id: id }, {})), code("actions.provider_changed"));
      assert.deepEqual(calls, [`start:${id}`], "nothing answers under the plugin id");
    }
    assert.equal(await service.invoke(caller, { ...fixture.action, provider_id: own }, {}), id);
    await runtime.stop(installed.install_id);
  }
  const impostor = new PluginRuntime(undefined, undefined, { hostIds: ISOLATED_HOST_IDS });
  assert.throws(() => install(impostor, `plugin:${id}`, "label"), code("plugin.manifest_invalid"), "a plugin is its UUID: no other spelling installs, so none can pose as another provider");
});

test("RAC-399 S-75 a record whose UUID the Host's build later ships crashes before activation in the same or a new Runtime", async () => {
  for (const restart of [false, true]) for (const pinned of [false, true]) {
    const db = openTestSqlite(":memory:"); db.exec(PLUGIN_RUNTIME_INSTALLS_SCHEMA_SQL);
    try {
      const repository = new SqlitePluginRuntimeRepository(db), service = new ActionService(), calls: string[] = [], registrations: string[] = [];
      const hostIds = new Set<string>(), consents = new MemoryPluginConsentLedger();
      const registry = { registerProvider: (r: ActionProviderRegistration) => { registrations.push(r.provider.provider_id); return service.registerProvider(r); } };
      const runtimeOptions = { hostIds, consents, actions: { registry, project_id: "p" } };
      const original = new PluginRuntime(repository, undefined, runtimeOptions), id = "36bc17c0-a311-4382-9581-ab926e87f36c";
      const old = actionable(id, pinned ? FINGERPRINT : "same-label", calls);
      const installed = original.install({ definition: old.plugin, deployment: "local", grants: [], trust: pinned ? PINNED : UNSIGNED_TRUST }).install;
      await original.start(installed.install_id);
      assert.equal(await service.invoke(caller, { ...old.action, provider_id: installed.install_id }, {}), id);
      if (restart) await original.stop(installed.install_id, { preserve_enabled: true });
      hostIds.add(id);
      const runtime = restart ? new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, runtimeOptions) : original;
      if (restart) runtime.register(old.plugin); // The usual load path for an existing installation; it does not reinstall it.
      const priorCalls = [...calls], priorConsents = consents.consents(id), priorRegistrations = [...registrations];
      await assert.rejects(runtime.start(installed.install_id), code("plugin.id_namespace_conflict"));
      assert.equal(runtime.get(installed.install_id).state, "crashed"); assert.equal(runtime.get(installed.install_id).last_error_code, "plugin.id_namespace_conflict");
      assert.deepEqual(calls, priorCalls); assert.deepEqual(registrations, priorRegistrations); assert.deepEqual(consents.consents(id), priorConsents);
      assert.deepEqual(service.discover(caller), [], "an existing live provider is withdrawn and a new one is never registered");
      await assert.rejects(service.invoke(caller, { ...old.action, provider_id: installed.install_id }, {}));
      await assert.rejects(runtime.recover(installed.install_id), code("plugin.id_namespace_conflict"));
      assert.equal(runtime.get(installed.install_id).state, "crashed"); assert.equal(runtime.get(installed.install_id).last_error_code, "plugin.id_namespace_conflict");
      assert.deepEqual(calls, priorCalls); assert.deepEqual(registrations, priorRegistrations);
      // Removing the conflict permits explicit recovery on the same public path, without reinstalling or losing data.
      hostIds.clear();
      await runtime.recover(installed.install_id);
      assert.equal(await service.invoke(caller, { ...old.action, provider_id: installed.install_id }, {}), id);
      await runtime.stop(installed.install_id);
    } finally { db.close(); }
  }
});

test("RAC-399 S-75 Runtime construction requires the Host catalog even for JavaScript callers", () => {
  // @ts-expect-error Deliberately missing the required catalog, as an untyped embedder might do.
  assert.throws(() => new PluginRuntime(), code("plugin.state_invalid"));
  // @ts-expect-error An options object that omits hostIds must not silently disable the boundary.
  assert.throws(() => new PluginRuntime(undefined, undefined, {}), code("plugin.state_invalid"));
});
