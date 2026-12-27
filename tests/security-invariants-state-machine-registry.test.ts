import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  STATE_MACHINES_PROVIDER_ID, stateMachineActions,
  type PluginContribution, type PluginDefinition, type PluginInstanceRecord, type PluginLifecycleState, type PluginManifest,
  type StateMachineDeclaration, type StateMachineGetResult, type StateMachineListResult,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { STATE_VOCABULARIES } from "@molis-ai/molis-work-contracts/platform/state-vocabulary";
import {
  MemoryPluginRuntimeRepository, PLUGIN_LIFECYCLE_MACHINE,
  PluginRuntime, SqlitePluginRuntimeRepository,
  lifecycleGuarded, pluginManifestDigest, projectStateMachines, stateMachineActionProvider, type PluginStartNotice,
} from "@molis-ai/molis-work-plugin-runtime";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PREINSTALLED_LIST, installedPluginDeclarations, openHomePluginStore, molisWorkHostProjectReference, PluginPackageStore, readCodePackage, readKeptPackage, HOST_CODE_OWNERS } from "@molis-ai/molis-work-app-local-host/testing";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { codeBundle, PACKAGE_PLUGIN_ID, packageFiles, payloadOf } from "./fixtures/code-package.js";
import { preinstalled, preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

/**
 * The three state machine boundaries of the Runtime (specs/state-machine-platform §4.3, §4.4, §5.2): a lifecycle step the platform
 * machine does not list is not written; a plugin whose code runs other machines than its Manifest declares does not start; and the
 * registry reads declarations as data — it runs no entrypoint, grants nothing and returns only the five declared fields.
 */
const machineOf = (pluginId: string, states: StateMachineDeclaration["states"] = { open: "idle", closed: "done" }): StateMachineDeclaration =>
  ({ machine_id: pluginId + ".item", version: 1, states, initial: "open", terminal: ["closed"] });

function manifestOf(pluginId: string, machines?: readonly unknown[]): PluginManifest {
  return {
    plugin_uuid: pluginId, name: pluginId,
    publisher: { publisher_id: "state-registry" },
    entrypoints: [{ deployment: "local", entrypoint: "./must-not-run.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...(machines ? { state_machines: machines as PluginManifest["state_machines"] } : {}),
  };
}

function definitionOf(manifest: PluginManifest, delivered: (() => unknown) | undefined, starts: string[] = []): PluginDefinition {
  return {
    manifest,
    async start() {
      starts.push(manifest.plugin_uuid);
      return { views: [], ...(delivered ? { state_machines: delivered() } : {}) } as PluginContribution;
    },
    async stop() {},
  };
}

const record = (state: PluginLifecycleState): PluginInstanceRecord => ({
  install_id: "install-1", installation_generation: "g1", plugin_id: "1afae392-cea7-41ed-bc51-b6214dc07be0", publisher_id: "p",
  manifest_digest: "d", deployment: "local", selected_entrypoint: "./entry.mjs", grants: [], execution: "host",
  state, recovery_count: 0, last_error_code: null, installed_at: "2026-11-21T00:00:00.000Z",
  updated_at: "2026-11-21T00:00:00.000Z", uninstalled_at: null, retain_private_data: false,
});

test("SMP-05 SMP-20 S-state-machine-lifecycle-steps a lifecycle step the platform machine does not list is refused and nothing is written", () => {
  assert.deepEqual(PLUGIN_LIFECYCLE_MACHINE.describe().states, STATE_VOCABULARIES.pluginLifecycle.states, "the machine's states are the public vocabulary's");
  assert.equal(PLUGIN_LIFECYCLE_MACHINE.describe().machine_id, "platform.plugin-runtime.lifecycle");
  const refused: Array<[PluginLifecycleState | undefined, PluginLifecycleState]> = [
    [undefined, "running"], [undefined, "quarantined"], ["quarantined", "running"], ["quarantined", "installed"], ["quarantined", "disabled"],
    ["uninstalled", "running"], ["uninstalled", "disabled"], ["uninstalled", "crashed"], ["installed", "quarantined"], ["running", "quarantined"],
    ["disabled", "quarantined"],
  ];
  for (const [from, to] of refused) {
    const inner = new MemoryPluginRuntimeRepository(), guarded = lifecycleGuarded(inner);
    if (from) inner.save(record(from));
    assert.throws(() => guarded.save(record(to)), { code: "state_machines.transition_invalid" }, `${from ?? "none"} → ${to}`);
    assert.equal(inner.get("install-1")?.state, from, "the refused step left the stored record as it was");
  }
  assert.throws(() => lifecycleGuarded(new MemoryPluginRuntimeRepository()).save(record("made-up" as PluginLifecycleState)), { code: "state_machines.state_unknown" });
  const inner = new MemoryPluginRuntimeRepository(), guarded = lifecycleGuarded(inner);
  for (const state of ["installed", "running", "crashed", "quarantined", "crashed", "disabled", "running", "installed", "uninstalled", "installed"] as const) {
    guarded.save(record(state));
    assert.equal(inner.get("install-1")?.state, state);
  }
});

test("SMP-06 S-state-machine-redemption a built-in plugin whose code runs other machines than its Manifest declares does not start; the others do", async () => {
  const id = "a4ef7e48-dcae-4707-ac0b-4d9dc9300cf5", other = "68ac225e-e07a-4462-89b0-1e83ca92e640";
  const declared = { ...machineOf(id, { open: "idle", closed: "done", archived: "archived" }), terminal: ["closed", "archived"] };
  const wrong: Array<[string, () => unknown]> = [
    ["a different family", () => [{ ...declared, states: { open: "running", closed: "done" } }]],
    ["a different version", () => [{ ...declared, version: 2 }]],
    ["an extra state", () => [{ ...declared, states: { ...declared.states, lost: "failed" } }]],
    ["a different terminal state", () => [{ ...declared, terminal: [] }]],
    // B47-F5: equal length and membership alone would let this silently omit the second terminal.
    ["a repeated terminal state", () => [{ ...declared, terminal: ["closed", "closed"] }]],
    ["an undeclared machine", () => [declared, { ...declared, machine_id: id + ".extra" }]],
    ["the same machine twice", () => [declared, declared]],
    ["not a list", () => ({ [declared.machine_id]: declared })],
  ];
  for (const [label, delivered] of wrong) {
    const starts: string[] = [];
    const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
    const broken = runtime.install({ definition: preinstalled(definitionOf(manifestOf(id, [declared]), delivered, starts)), deployment: "local" }).install.install_id;
    const sound = runtime.install({ definition: preinstalled(definitionOf(manifestOf(other, [machineOf(other)]), () => [machineOf(other)], starts)), deployment: "local" }).install.install_id;
    await assert.rejects(runtime.start(broken), error => error instanceof Error && /state machine/i.test(error.message) && (!Array.isArray(delivered()) || error.message.includes(id + ".")), label);
    assert.notEqual(runtime.get(broken).state, "running", label);
    assert.equal(runtime.contribution(broken), null, label);
    await runtime.start(sound);
    assert.equal(runtime.get(sound).state, "running", label + ": another plugin still starts");
  }
  const notices: PluginStartNotice[] = [];
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS, notice: notice => notices.push(notice) });
  const matching = runtime.install({ definition: preinstalled(definitionOf(manifestOf(id, [declared]), () => [declared])), deployment: "local" }).install.install_id;
  await runtime.start(matching);
  assert.equal(runtime.get(matching).state, "running");
  assert.deepEqual(notices, [], "code that gives its machines leaves nothing to note");
  // Decision 70 (D-07): machines are declared by choice, so code that gives none owes none, whoever wrote it; the start is only noted.
  const silent = runtime.install({ definition: preinstalled(definitionOf(manifestOf(other, [machineOf(other)]), undefined)), deployment: "local" }).install.install_id;
  await runtime.start(silent);
  assert.equal(runtime.get(silent).state, "running", "the Host's own code that gives no machines is not checked against code");
  assert.deepEqual(notices, [{ code: "plugin.state_machines_undelivered", plugin_id: other, install_id: silent, machines: 1 }],
    "a Manifest's machines its code never gave are noted once, with a count and never the machines");
});

test("SMP-06 SMP-15 a development plugin is checked when its code gives machines, and starts when it gives none", async () => {
  const id = "c7c068f4-2310-42e8-8acb-b620bd25bab6", declared = machineOf(id);
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const silent = runtime.install({ definition: definitionOf(manifestOf(id, [declared]), undefined), deployment: "local" }).install.install_id;
  await runtime.start(silent);
  assert.equal(runtime.get(silent).state, "running", "a form with no code declaration is not checked against code");
  const second = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const lying = second.install({ deployment: "local",
    definition: definitionOf(manifestOf(id, [declared]), () => [{ ...declared, states: { open: "blocked", closed: "done" } }]) }).install.install_id;
  await assert.rejects(second.start(lying), error => error instanceof Error && error.message.includes(declared.machine_id));
  assert.notEqual(second.get(lying).state, "running");
});

function registryFixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), "molis-machine-registry-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const { db } = openHomePluginStore(home);
  const repository = new SqlitePluginRuntimeRepository(db);
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const starts: string[] = [];
  const install = (manifest: PluginManifest, archive = true) => {
    const id = runtime.install({ definition: definitionOf(manifest, undefined, starts), deployment: "local" }).install.install_id;
    if (!archive) db.prepare("UPDATE plugin_runtime_installs SET manifest_json = NULL WHERE install_id = ?").run(id);
    return id;
  };
  const builtin = PREINSTALLED_LIST.find(entry => entry.manifest.databases?.partition)!.manifest;
  assert.ok(!installedPluginDeclarations(home).some(entry => entry.plugin_id === builtin.plugin_uuid));
  const provider = stateMachineActionProvider(async projectId => projectId === "p1" ? installedPluginDeclarations(home) : []);
  const person: ActionCallContext = { actor_id: "local-person", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const invoke = <T>(capability: string, input: unknown, caller: ActionCallContext = person, from = provider) => {
    const handler = from.handlers.find(one => one.capability_id === capability)!;
    return handler.handle({ ...caller, beforeEffect: async () => {} } as Parameters<typeof handler.handle>[0], input) as Promise<T>;
  };
  return { home, db, runtime, repository, install, invoke, provider, person, starts, builtin };
}

test("SMP-08 SMP-13 the registry reads stopped, switched-off and never-started installations from their stored release and says unknown instead of guessing", async t => {
  const f = registryFixture(t);
  try {
    const stopped = "18c364d2-f07d-4517-a471-0a0c504dbfcf", off = "8982cd2b-651a-451b-8c99-c3f3140d659a", bare = "670ae5bb-2a07-4c3c-a6f0-69168540f3f3",
      lost = "4c4a5dce-ed44-46d0-bd6f-52c754f96879", gone = "8d2a4ffb-4f8b-4b97-963d-0c7f37b8d1da";
    preinstalledEntry(f.db, definitionOf(f.builtin, undefined, f.starts));
    f.install(manifestOf(stopped, [machineOf(stopped)]));
    const offId = f.install(manifestOf(off, [machineOf(off), { ...machineOf(off), machine_id: off + ".second" }]));
    await f.runtime.start(offId);
    await f.runtime.stop(offId);
    const bundle = codeBundle(undefined, undefined, { pluginId: bare, scope: "home" });
    const release = new PluginPackageStore(f.home).save(bundle, readKeptPackage(bundle.payload));
    f.runtime.install({ definition: { ...definitionOf(release.packaged.manifest, undefined, f.starts), execution: "sandbox",
      package_digest: release.digest }, deployment: "local" });
    f.install(manifestOf(lost, [machineOf(lost)]), false);
    const goneId = f.install(manifestOf(gone, [machineOf(gone)]));
    await f.runtime.uninstall(goneId, { retain_private_data: true });

    const started = [...f.starts];
    const listed = await f.invoke<StateMachineListResult>("state_machines.list", {});
    assert.equal(listed.empty_reason, undefined);
    const by = new Map(listed.entries.map(entry => [entry.owner_id, entry]));
    assert.deepEqual(by.get("platform.plugin-runtime"), { owner: "platform", owner_id: "platform.plugin-runtime", scope: "platform",
      source: "platform", install_id: null, installation_state: null, machines: [PLUGIN_LIFECYCLE_MACHINE.describe()] });
    assert.deepEqual(by.get(f.builtin.plugin_uuid), { owner: "plugin", owner_id: f.builtin.plugin_uuid, scope: "project", source: "installed",
      install_id: f.builtin.plugin_uuid, installation_state: "installed", machines: f.builtin.state_machines ?? [] });
    assert.equal(by.get(stopped)?.installation_state, "installed");
    assert.deepEqual(by.get(stopped)?.machines, [machineOf(stopped)]);
    assert.equal(by.get(off)?.installation_state, "disabled");
    assert.deepEqual(by.get(off)?.machines.map(machine => machine.machine_id), [off + ".item", off + ".second"]);
    assert.equal(by.get(bare)?.scope, "home", "a third-party installation declares its own scope");
    assert.deepEqual([by.get(bare)?.machines, by.get(bare)?.unknown], [[], undefined], "a plugin that declares none has an entry with no machines");
    assert.deepEqual([by.get(lost)?.machines, by.get(lost)?.unknown], [[], "manifest_unavailable"], "no stored release: unknown with the reason");
    assert.equal(by.has(gone), false, "an uninstalled plugin leaves no entry");
    assert.deepEqual(f.starts, started, "reading the registry started nothing");

    assert.deepEqual((await f.invoke<StateMachineListResult>("state_machines.list", { plugin_id: off })).entries.map(entry => entry.owner_id), [off]);
    const got = await f.invoke<StateMachineGetResult>("state_machines.get", { machine_id: off + ".second" });
    assert.deepEqual(got.entry?.machines, [{ ...machineOf(off), machine_id: off + ".second" }]);
    assert.equal(got.entry?.install_id, offId);
    assert.deepEqual(await f.invoke<StateMachineGetResult>("state_machines.get", { machine_id: off + ".second", install_id: "another-install" }), { entry: null });
    assert.deepEqual(await f.invoke<StateMachineGetResult>("state_machines.get", { machine_id: gone + ".item" }), { entry: null });
    assert.deepEqual((await f.invoke<StateMachineGetResult>("state_machines.get", { machine_id: "platform.plugin-runtime.lifecycle" })).entry?.owner, "platform");
  } finally { f.db.close(); }
});

test("SMP-07 SMP-08 S-state-machine-registry-metadata stored declarations are data: no entrypoint runs, nothing is granted, and only the five declared fields leave", async t => {
  const f = registryFixture(t);
  try {
    const sound = "a09ea666-b9d2-4620-9086-949811bbd247", forged = "912de439-eb44-445a-a95b-c7e448ee290a", stuffed = "b9028f2e-1d9a-4ca0-9197-a2f0f62df302";
    f.install(manifestOf(sound, [machineOf(sound)]));
    // A stored release is not trusted to be well formed: these two rows are written the way a damaged or forged library would hold them.
    const plant = (pluginId: string, machines: readonly unknown[]) => {
      const clean = manifestOf(pluginId, [machineOf(pluginId)]), id = f.install(clean, false);
      const planted = { ...clean, state_machines: machines } as PluginManifest, digest = pluginManifestDigest(planted);
      f.repository.save({ ...f.repository.get(id)!, manifest_digest: digest });
      f.db.prepare("UPDATE plugin_runtime_installs SET manifest_json = ? WHERE install_id = ?").run(JSON.stringify(planted), id);
      return id;
    };
    plant(forged, [{ ...machineOf(forged), machine_id: "platform.plugin-runtime.lifecycle" }]);
    plant(stuffed, [{ ...machineOf(stuffed), secret: "sk-live-value", rows: [{ title: "business contents" }], transitions: { close: { from: ["open"], to: "closed" } } }]);

    const agent: ActionCallContext = { actor_id: "agent-1", project_id: "p1", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
    for (const caller of [undefined, agent]) {
      const listed = await f.invoke<StateMachineListResult>("state_machines.list", {}, caller);
      const by = new Map(listed.entries.map(entry => [entry.owner_id, entry]));
      assert.deepEqual([by.get(forged)?.machines, by.get(forged)?.unknown], [[], "declaration_invalid"], "a machine under another owner's id is not listed under any name");
      assert.deepEqual([by.get(stuffed)?.machines, by.get(stuffed)?.unknown], [[], "declaration_invalid"], "a declaration carrying other fields is refused whole");
      assert.equal(listed.entries.filter(entry => entry.machines.some(machine => machine.machine_id === "platform.plugin-runtime.lifecycle")).length, 1);
      const text = JSON.stringify(listed);
      for (const leaked of ["sk-live-value", "business contents", "entrypoint executed", "module_source", "must-not-run", "permissions", "grants", "publisher_signature"]) {
        assert.equal(text.includes(leaked), false, leaked);
      }
      for (const entry of listed.entries) {
        assert.deepEqual(Object.keys(entry).filter(key => key !== "unknown").sort(), ["install_id", "installation_state", "machines", "owner", "owner_id", "scope", "source"]);
        for (const machine of entry.machines) assert.deepEqual(Object.keys(machine).sort(), ["initial", "machine_id", "states", "terminal", "version"]);
      }
    }
    assert.deepEqual(f.starts, []);
    assert.deepEqual(f.runtime.list().map(installed => installed.grants), f.runtime.list().map(() => []), "a declaration grants nothing");
    for (const definition of [stateMachineActions.list, stateMachineActions.get]) {
      assert.equal(definition.operation, "query");
      assert.deepEqual(definition.action.permissions, [], "the registry asks for no permission and adds none");
      assert.equal(definition.action.kind, "query");
    }
    // The project is the caller's own: neither query takes one in its input, so a caller cannot read another project's registry.
    for (const definition of [stateMachineActions.list, stateMachineActions.get]) assert.equal(Object.hasOwn(definition.action.input_schema.properties as object, "project_id"), false);
    // Through the action service, naming another project is an input the queries do not take: it is dropped before the handler (batch 113
    // W1-b), so the read is the caller's own project's, exactly as without it.
    const service = new ActionService();
    service.registerProvider(f.provider);
    for (const [definition, own] of [[stateMachineActions.list, {}], [stateMachineActions.get, { machine_id: "platform.plugin-runtime.lifecycle" }]] as const) {
      const read = (input: object) => service.invoke(f.person, { capability_id: definition.capability_id }, input);
      assert.deepEqual(await read({ ...own, project_id: "another-project" }), await read(own), definition.capability_id);
    }
    await assert.rejects(f.invoke("state_machines.list", {}, { ...agent, signal: AbortSignal.abort() }), { name: "AbortError" });
  } finally { f.db.close(); }
});

test("SMP-06 SMP-11 a code package's machines are its Manifest's: one that declares a machine twice is not installed, and the registry reads the ones its stored release has", async t => {
  // A code package declares its machines in its Manifest like any other plugin; the package reader checks the declaration as data, without
  // running the code, and the registry reads it from the stored release.
  const machines = [{ machine_id: PACKAGE_PLUGIN_ID + ".status", version: 1, states: { draft: "idle", final: "done" }, initial: "draft", terminal: ["final"] }];
  const read = (declared: unknown) => {
    const { files, manifest } = packageFiles("example", (_files, manifest) => { (manifest as { state_machines?: unknown }).state_machines = declared; });
    return readCodePackage(payloadOf(manifest, files));
  };

  const sound = read(machines);
  assert.deepEqual(sound.manifest.state_machines, machines, "the Manifest's machines, as written");
  const duplicate = [...machines, machines[0]!];
  assert.throws(() => parsePluginManifest({ ...sound.manifest, state_machines: duplicate }),
    (error: unknown) => error instanceof ActionError && error.code === "state_machines.declaration_invalid" && error.text_key === "common.error.invalid"
      && /duplicate/i.test(error.message) && error.message.includes(machines[0]!.machine_id));
  assert.throws(() => read(duplicate), { code: "plugin.declaration_invalid", text_key: "common.error.invalid" }, "the Manifest declares one machine twice");

  const f = registryFixture(t);
  try {
    const id = f.install(sound.manifest);
    const listed = await f.invoke<StateMachineListResult>("state_machines.list", {});
    assert.deepEqual(listed.entries.find(entry => entry.install_id === id)?.machines, machines, "read from the stored release, like any other plugin's");
    assert.deepEqual(f.starts, []);
  } finally { f.db.close(); }
});

test("SMP-08 the provider stays registered without a Home and answers an empty list with the reason", async () => {
  const provider = stateMachineActionProvider();
  assert.equal(provider.provider.provider_id, STATE_MACHINES_PROVIDER_ID);
  assert.deepEqual(provider.definitions.map(definition => `${definition.capability_id}`), ["state_machines.list", "state_machines.get"]);
  const caller: ActionExecutionContext = { actor_id: "local-person", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
  const call = <T>(capability: string, input: unknown) => {
    const handler = provider.handlers.find(one => one.capability_id === capability)!;
    return handler.handle(caller, input) as Promise<T>;
  };
  assert.deepEqual(await call<StateMachineListResult>("state_machines.list", {}), { entries: [], empty_reason: "no_home" });
  assert.deepEqual(await call<StateMachineGetResult>("state_machines.get", { machine_id: "60a0143d-8a80-48eb-9920-d485c632d850.item" }), { entry: null });
  const empty = stateMachineActionProvider(async () => []);
  const handler = empty.handlers.find(one => one.capability_id === "state_machines.list")!;
  const listed = await handler.handle(caller, {}) as StateMachineListResult;
  assert.equal(listed.empty_reason, "no_plugins_in_scope");
  assert.deepEqual(listed.entries.map(entry => entry.owner), ["platform"]);
  assert.deepEqual(projectStateMachines([]), listed.entries, "the page data path and the action share one projection");
});

test("F-hc2-24: dormant project state_machines.list reads a 0o444 project database strictly read-only without mutating mtime or creating sidecars", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-state-machines-ro-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const created = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: "Read-only dormant project", actor_id: "local-person" }),
  );
  const reference = molisWorkHostProjectReference({ projectId: created.project_id, databasePath: created.database_path });
  // Open and close once through the Host so the catalog-owned WAL database settles cleanly with no sidecars.
  const first = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  try {
    await first.withProject(reference, () => undefined);
  } finally {
    await first.close();
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    assert.equal(existsSync(created.database_path + suffix), false, `precondition: no ${suffix} sidecar`);
  }
  await chmod(created.database_path, 0o444);
  const beforeMtime = (await stat(created.database_path)).mtimeMs;
  const beforeBytes = readFileSync(created.database_path);

  const dormant = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  dormant.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  try {
    const homeListed = await dormant.homeActionClient().invoke(
      { actor_id: "local-person", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] },
      stateMachineActions.list,
      {},
    ) as StateMachineListResult;
    assert.ok(homeListed.entries.some(entry => entry.owner === "platform" && entry.owner_id === "platform.plugin-runtime"));
    assert.equal(dormant.projects().length, 0, "Home state_machines.list never wakes a dormant project runtime");
    const listed = await dormant.actionClient(reference).invoke(
      { actor_id: "local-person", project_id: created.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] },
      stateMachineActions.list,
      {},
    ) as StateMachineListResult;
    assert.ok(listed.entries.some(entry => entry.owner === "platform" && entry.owner_id === "platform.plugin-runtime"));
    assert.equal((await stat(created.database_path)).mtimeMs, beforeMtime, "read-only query must not mutate project database mtime");
    assert.deepEqual(readFileSync(created.database_path), beforeBytes, "read-only query must not mutate project database bytes");
    if (existsSync(created.database_path + "-wal")) {
      assert.equal(statSync(created.database_path + "-wal").size, 0, "WAL read must write zero frames");
    }
    assert.equal(existsSync(created.database_path + "-journal"), false, "read-only query must not create -journal sidecar");
  } finally {
    await dormant.close();
    await chmod(created.database_path, 0o644).catch(() => {});
  }
});

test("BL-b47 ⑤ C-1 & C-2: PluginRuntime lifecycle saves avoid redundant repository.get calls, and Host state_machines.get reads single-key without full-table scan", async t => {
  // C-1: Every lifecycle operation in PluginRuntime reads the record once under its lock and saves via saveFrom without a second repository.get.
  const id = "31a83c54-2b10-4b26-8453-4271be7be312";
  const inner = new MemoryPluginRuntimeRepository();
  let gets = 0;
  const counted = {
    get: (installId: string) => { gets += 1; return inner.get(installId); },
    list: () => inner.list(),
    save: (next: PluginInstanceRecord, manifest?: PluginManifest) => inner.save(next, manifest),
  };
  let changes = 0;
  const runtime = new PluginRuntime(counted, undefined, { owners: HOST_CODE_OWNERS, installationChanged: () => { changes += 1; } });
  const initialManifest = manifestOf(id, [machineOf(id)]);
  const upgradedManifest = { ...initialManifest, name: "Upgraded " + id };

  gets = 0;
  runtime.install({ definition: definitionOf(initialManifest, () => [machineOf(id)]), deployment: "local" });
  assert.equal(gets, 1, "install reads repository.get once and does not re-read inside lifecycleGuarded");

  gets = 0;
  await runtime.start(id);
  assert.equal(gets, 1, "start reads repository.get once");

  gets = 0;
  await runtime.stop(id);
  assert.equal(gets, 1, "stop reads repository.get once");

  gets = 0;
  await runtime.upgrade({ install_id: id, definition: definitionOf(upgradedManifest, () => [machineOf(id)]) });
  assert.equal(gets, 1, "disabled upgrade reads repository.get once");

  await runtime.start(id);
  gets = 0;
  await runtime.reportCrash(id, "plugin.process_crashed");
  assert.equal(gets, 1, "reportCrash reads repository.get once");

  gets = 0;
  await runtime.recover(id);
  assert.equal(gets, 1, "recover reads repository.get once");

  gets = 0;
  await runtime.uninstall(id, { retain_private_data: false });
  assert.equal(gets, 1, "uninstall reads repository.get once");
  assert.equal(changes > 0, true, "installationChanged notifications still fire on state/manifest transitions");

  // C-2: state_machines.get (and plugin-filtered list) on MolisWorkLocalHost queries only the target primary-key row.
  const home = await mkdtemp(join(tmpdir(), "molis-state-machines-single-key-"));
  t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  // Initialize Home once through MolisWorkLocalHost before seeding plugin_runtime_installs.
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const targetId = "44d7e6f0-90b5-4c09-8d32-89b9d62259a2";
  const siblingId = "77c3b201-56e8-4b4e-8f8a-20d97d810c11";
  {
    const { db } = openHomePluginStore(home);
    try {
      const repo = new SqlitePluginRuntimeRepository(db);
      const seedRuntime = new PluginRuntime(repo, undefined, { owners: HOST_CODE_OWNERS });
      seedRuntime.install({ definition: definitionOf(manifestOf(targetId, [machineOf(targetId)]), undefined), deployment: "local" });
      seedRuntime.install({ definition: definitionOf(manifestOf(siblingId, [machineOf(siblingId)]), undefined), deployment: "local" });
    } finally {
      db.close();
    }
  }
  releaseHeldHomeSqlite(home);

  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  // Corrupt the unrelated sibling's record_json AFTER Host boot so any full-table scan in state_machines.get throws SyntaxError.
  {
    const { db } = openHomePluginStore(home);
    try {
      db.prepare("UPDATE plugin_runtime_installs SET record_json = '{corrupt-unrelated-row' WHERE install_id = ?").run(siblingId);
    } finally {
      db.close();
    }
  }
  releaseHeldHomeSqlite(home);

  const caller: ActionCallContext = { actor_id: "local-person", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  try {
    const gotPlugin = await host.homeActionClient().invoke(caller, stateMachineActions.get, { machine_id: targetId + ".item" }) as StateMachineGetResult;
    assert.deepEqual(gotPlugin.entry?.machines, [machineOf(targetId)], "single-key get reads target plugin without touching corrupt sibling row");
    assert.equal(gotPlugin.entry?.install_id, targetId);

    const mismatchedInstall = await host.homeActionClient().invoke(caller, stateMachineActions.get, { machine_id: targetId + ".item", install_id: "wrong-install" }) as StateMachineGetResult;
    assert.deepEqual(mismatchedInstall, { entry: null });

    const gotPlatform = await host.homeActionClient().invoke(caller, stateMachineActions.get, { machine_id: "platform.plugin-runtime.lifecycle" }) as StateMachineGetResult;
    assert.equal(gotPlatform.entry?.owner, "platform", "platform machine lookup skips plugin table scan");

    const filteredList = await host.homeActionClient().invoke(caller, stateMachineActions.list, { plugin_id: targetId }) as StateMachineListResult;
    assert.deepEqual(filteredList.entries.map(entry => entry.owner_id), [targetId], "plugin_id filtered list also uses single-key lookup");

    // Control check: an unfiltered full list DOES scan all rows and encounters the corrupt sibling row.
    await assert.rejects(host.homeActionClient().invoke(caller, stateMachineActions.list, {}), SyntaxError);
  } finally {
    await host.close();
  }
});
