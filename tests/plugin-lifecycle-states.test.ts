import { HOST_CODE_OWNERS } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { ActionService } from "@molis-ai/molis-work-kernel";
import test from "node:test";
import type { PluginDefinition, PluginExecutor, PluginInstanceRecord, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MemoryPluginRuntimeRepository, NativePluginExecutor, PluginEventBus, PluginRuntime, PluginSupervisor, pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { MemoryPluginEventsRepository } from "@molis-ai/molis-work-plugin-runtime/testing";
import { servicePlugin } from "./fixtures/integration-plugins.js";
import { listedPackage, ownersOf } from "./fixtures/isolated-host.js";

/**
 * Lifecycle states are facts of Plugin Runtime: a switched-off install can be replaced by other content and stays switched off (also
 * across a Host restart), an uninstalled one can be installed again with the content the person picks, a failed replacement
 * leaves the old code with its own event contract, and a bundled change can be started again by the next boot.
 * A plugin has no version (decision 70): the `Revision n` summary of `probe` only makes the content of one UUID differ.
 */
const ID = "4c4d7e85-c2fe-455e-93dc-cbdbf763982e";

test("RAC-196-U2 RAC-357-U1 uninstall cleanup retries stay revoked, serialized and replayable across a Runtime restart", async t => {
  for (const restart of [false, true]) await t.test(restart ? "new Runtime" : "same Runtime", async () => {
    const repository = new MemoryPluginRuntimeRepository(), native = new NativePluginExecutor();
    const contexts: PluginStartContext[] = [];
    let starts = 0, stops = 0, cleanups = 0, active = 0, mostActive = 0;
    const failure = new Error("Host cleanup unavailable");
    const executor: PluginExecutor = {
      async start(definition, context) { starts += 1; contexts.push(context); return native.start(definition, context); },
      async stop(definition, context) { stops += 1; return native.stop(definition, context); },
      async uninstalled(record) {
        cleanups += 1; active += 1; mostActive = Math.max(mostActive, active);
        try {
          assert.equal(record.state, "uninstalled");
          assert.deepEqual(repository.get(record.install_id), record);
          await new Promise<void>(resolve => setImmediate(resolve));
          if (cleanups === 1) throw failure;
        } finally { active -= 1; }
      },
    };
    const base = probe("1.0.0");
    const definition = { ...base, manifest: { ...base.manifest, permissions: [{ permission: "storage:private", reason: "probe" }] } };
    const original = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
    const id = original.install({ definition, deployment: "local", grants: ["storage:private"] }).install.install_id;
    await original.start(id);
    contexts[0]!.requireGrant("storage:private");
    await assert.rejects(original.uninstall(id, { retain_private_data: true }), error => error === failure);
    const saved = original.get(id);
    assert.equal(saved.state, "uninstalled");
    assert.equal(original.contribution(id), null);
    assert.throws(() => contexts[0]!.requireGrant("storage:private"), { code: "plugin.grant_denied" });
    assert.doesNotThrow(() => original.register({ ...definition }), "failed Host cleanup has already released the earlier implementation");

    const runtime = restart ? new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS }) : original;
    const receipts = await Promise.all([runtime.uninstall(id, { retain_private_data: false }), runtime.uninstall(id)]);
    assert.equal(cleanups, 3, "both retries reach idempotent Host cleanup, including an already-completed replay");
    assert.equal(mostActive, 1, "overlapping retries use the installation's lifecycle queue");
    for (const receipt of receipts) { assert.equal(receipt.replayed, true); assert.deepEqual(receipt.install, saved); }
    assert.deepEqual(repository.get(id), saved, "retries do not rewrite the uninstall or change the person's data choice");
    assert.equal(starts, 1); assert.equal(stops, 1, "cleanup retries do not reactivate or stop code again");
    assert.throws(() => contexts[0]!.requireGrant("storage:private"), { code: "plugin.grant_denied" });
    assert.doesNotThrow(() => runtime.register({ ...definition }));
  });
});

test("RAC-357-U1 reinstall requires a synchronous cleanup capability, also after restart; a Native executor without external cleanup stays usable", async t => {
  for (const restart of [false, true]) await t.test(restart ? "new Runtime" : "same Runtime", async () => {
    const stored = new MemoryPluginRuntimeRepository();
    let writes = 0, cleanups = 0;
    const repository = { get: (id: string) => stored.get(id), list: () => stored.list(), save(record: PluginInstanceRecord) { writes++; stored.save(record); } };
    const executor = Object.assign(new NativePluginExecutor(), { async uninstalled() { cleanups++; } });
    const before = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS }), definition = probe("1.0.0");
    const id = before.install({ definition, deployment: "local" }).install.install_id;
    await before.start(id); await before.uninstall(id, { retain_private_data: false });
    const saved = before.get(id), count = writes, runtime = restart ? new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS }) : before;
    assert.throws(() => runtime.install({ definition: { ...definition }, deployment: "local" }), { code: "plugin.state_invalid" });
    assert.equal(writes, count, "the missing synchronous capability does not create an installation or rewrite the old row");
    assert.deepEqual(runtime.get(id), saved);
    assert.equal(cleanups, 1, "a synchronous install must not start another asynchronous hook and leave it running");
    assert.equal(runtime.contribution(id), null);
    assert.doesNotThrow(() => runtime.register({ ...definition }), "a refused reinstall did not register its definition");
  });
  const native = new PluginRuntime(undefined, undefined, { owners: HOST_CODE_OWNERS }), definition = probe("1.0.0");
  const first = native.install({ definition, deployment: "local" }).install;
  await native.start(first.install_id); await native.uninstall(first.install_id, { retain_private_data: false });
  const again = native.install({ definition: { ...definition }, deployment: "local" }).install;
  assert.notEqual(again.installation_generation, first.installation_generation);
  await native.start(again.install_id);
  assert.equal(native.get(again.install_id).state, "running");
  await native.stop(again.install_id);
});

test("RAC-357-U1 reinstall validates grants before cleaning, preserves ActionError and maps an ordinary Host cleanup failure", async t => {
  for (const failure of [new ActionError("plugin.declaration_invalid", "unsafe owner-files path", { text_key: "" }), new Error("KV deletion unavailable")])
  await t.test(failure.name + ": " + failure.message, async () => {
    const stored = new MemoryPluginRuntimeRepository();
    let writes = 0, cleanups = 0;
    const repository = { get: (id: string) => stored.get(id), list: () => stored.list(), save(record: PluginInstanceRecord) { writes++; stored.save(record); } };
    const executor = Object.assign(new NativePluginExecutor(), { uninstalled() {}, keptDataDiscarded(record: PluginInstanceRecord) {
      cleanups++; assert.deepEqual(record, removed); throw failure;
    } });
    const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS }), definition = probe("1.0.0");
    const id = runtime.install({ definition, deployment: "local" }).install.install_id;
    await runtime.uninstall(id, { retain_private_data: false });
    const removed = runtime.get(id), count = writes;
    assert.throws(() => runtime.install({ definition, deployment: "local", grants: ["undeclared"] }), { code: "plugin.grant_denied" });
    assert.equal(cleanups, 0, "bad grants cannot trigger deletion");
    assert.throws(() => runtime.install({ definition: { ...definition }, deployment: "local" }), (error: unknown) =>
      failure instanceof ActionError ? error === failure : error instanceof ActionError && error.code === "plugin.executor_failed");
    assert.equal(cleanups, 1);
    assert.equal(writes, count);
    assert.deepEqual(runtime.get(id), removed);
    assert.equal(runtime.contribution(id), null);
    assert.doesNotThrow(() => runtime.register({ ...definition }));
  });
});

test("RAC-196-U3 a replay suspended in cleanup refuses reinstall, then immediately admits a new generation after it returns", { timeout: 10_000 }, async () => {
  const repository = new MemoryPluginRuntimeRepository();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let suspended = false, replacementStarted = false;
  const executor = Object.assign(new NativePluginExecutor(), {
    async uninstalled() { if (suspended) { entered.resolve(); await release.promise; } },
  });
  const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS }), definition = probe("1.0.0");
  const id = runtime.install({ definition, deployment: "local" }).install.install_id;
  await runtime.start(id); await runtime.uninstall(id);
  const removed = runtime.get(id);
  const replacement: PluginDefinition = { ...definition, async start(context) { replacementStarted = true; return definition.start(context); } };
  suspended = true;
  const replay = runtime.uninstall(id);
  try {
    await entered.promise;
    assert.throws(() => runtime.install({ definition: replacement, deployment: "local" }), { code: "plugin.state_invalid" });
    assert.deepEqual(repository.get(id), removed, "refused reinstall has no new generation or other stored side effect");
  } finally { release.resolve(); await replay; }
  // No extra turn is allowed here: await uninstall means its own queue marker is already released.
  const installed = runtime.install({ definition: replacement, deployment: "local" }).install;
  assert.notEqual(installed.installation_generation, removed.installation_generation);
  assert.equal(installed.manifest_digest, removed.manifest_digest);
  await runtime.start(id);
  assert.equal(runtime.get(id).state, "running");
  assert.equal(runtime.get(id).installation_generation, installed.installation_generation);
  assert.equal(replacementStarted, true, "the new definition, not the earlier one, can start");
  await runtime.stop(id);
});

test("RAC-196-U4 failed cleanup lets its queued retry continue and cannot release the newer retry's queue marker", { timeout: 10_000 }, async () => {
  const firstEntered = Promise.withResolvers<void>(), firstRelease = Promise.withResolvers<void>();
  const nextEntered = Promise.withResolvers<void>(), nextRelease = Promise.withResolvers<void>();
  const failure = new Error("cleanup temporarily unavailable"), events: string[] = [];
  let calls = 0;
  const executor = Object.assign(new NativePluginExecutor(), {
    async uninstalled() {
      calls += 1;
      if (calls === 2) {
        events.push("first enters"); firstEntered.resolve(); await firstRelease.promise;
        events.push("first fails"); throw failure;
      }
      if (calls === 3) { events.push("next enters"); nextEntered.resolve(); await nextRelease.promise; }
    },
  });
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), executor, { owners: HOST_CODE_OWNERS }), definition = probe("1.0.0");
  const id = runtime.install({ definition, deployment: "local" }).install.install_id;
  await runtime.start(id); await runtime.uninstall(id);
  const removed = runtime.get(id), replacement = { ...definition };
  const failed = assert.rejects(runtime.uninstall(id), error => error === failure);
  await firstEntered.promise;
  const next = runtime.uninstall(id);
  try {
    firstRelease.resolve(); await failed; await nextEntered.promise;
    assert.deepEqual(events, ["first enters", "first fails", "next enters"], "the next cleanup starts only after the failed one ends");
    assert.throws(() => runtime.install({ definition: replacement, deployment: "local" }), { code: "plugin.state_invalid" });
    assert.deepEqual(runtime.get(id), removed, "the queued retry still owns the uninstall; reinstall did not change it");
  } finally { firstRelease.resolve(); nextRelease.resolve(); await failed; await next; }
  const installed = runtime.install({ definition: replacement, deployment: "local" }).install;
  assert.notEqual(installed.installation_generation, removed.installation_generation);
  await runtime.start(id);
  assert.equal(runtime.get(id).state, "running");
  await runtime.stop(id);
});

interface ProbeOptions {
  starts?: string[];
  publishes?: string[];
  sandbox?: boolean;
  failStart?: boolean;
  optionalPermission?: boolean;
}

function probe(version: string, options: ProbeOptions = {}): PluginDefinition {
  const publishes = options.publishes ?? [];
  return {
    manifest: {
      plugin_uuid: ID, name: ID, summary: "Revision " + version,
      publisher: { publisher_id: "molis" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [ID + ".main"], views: [{ view_id: "main", slot: "stage", title: "Main" }] },
      events: { publishes: publishes.map(name => ({ event_type_id: ID + "." + name, type_version: 1 })), subscribes: [] },
    },
    ...(options.sandbox ? { execution: "sandbox" as const } : {}),
    event_types: publishes.map(name => ({ event_type_id: ID + "." + name, type_version: 1, validate: (payload: unknown) => payload })),
    async start() {
      options.starts?.push(version);
      if (options.failStart) throw new Error(version + " cannot start");
      return { views: [{ descriptor: { contribution_id: ID + ".main", kind: "primary-page", label: "m", slots: [] } }] };
    },
    async stop() {},
  } as PluginDefinition;
}

/** The record of an installation holds the content it was installed with, by its Manifest digest. */
const digestOf = (definition: PluginDefinition) => pluginManifestDigest(definition.manifest);

async function code(operation: Promise<unknown> | (() => unknown)): Promise<string | undefined> {
  try { await (typeof operation === "function" ? operation() : operation); return undefined; }
  catch (error) { return (error as { code?: string }).code; }
}

test("FSS-38 a viewless Runtime offer loses its exact text source before a replacement starts", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const executor = Object.assign(new NativePluginExecutor(), {
    async stop(definition: PluginDefinition) {
      if (definition.manifest.summary === "Revision 1.0.0") { entered.resolve(); await release.promise; }
    },
  });
  const runtime = new PluginRuntime(undefined, executor, { owners: HOST_CODE_OWNERS }), supervisor = new PluginSupervisor(runtime);
  const viewless = (version: string): PluginDefinition => {
    const definition = probe(version, { sandbox: true });
    return { ...definition, manifest: { ...definition.manifest, name: "Viewless " + version, ui: { contributions: [] } },
      start: async () => ({}) };
  };
  const started = await supervisor.start([{ definition: viewless("1.0.0"), grants: [] }]);
  assert.deepEqual(started.failed, []);
  const previous = supervisor.activeInstance(ID)!;
  assert.equal(previous.contribution.views, undefined);
  const before = previous.source!()!;
  assert.equal(before.manifest.name, "Viewless 1.0.0");
  const upgrading = supervisor.upgrade(ID, viewless("2.0.0"));
  try {
    await entered.promise;
    assert.equal(previous.source!(), undefined, "the retained cleanup context is unavailable as a producer");
  } finally { release.resolve(); }
  assert.equal((await upgrading).status, "running");
  const next = supervisor.activeInstance(ID)!, current = next.source!()!;
  assert.equal(next.install_id, previous.install_id);
  assert.equal(current.manifest.name, "Viewless 2.0.0");
  assert.notEqual(current.activation, before.activation);
  assert.equal(previous.source!(), undefined, "a stable install id cannot rebind an earlier offer");
  supervisor.revoke(ID);
  assert.equal(next.source!(), undefined);
  await runtime.stop(next.install_id);
});

test("upgrading or rolling back a disabled install switches the code and leaves it disabled", async () => {
  const starts: string[] = [];
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { starts, sandbox: true }), v2 = probe("2.0.0", { starts, sandbox: true });
  const id = runtime.install({ definition: v1, deployment: "local", grants: [] }).install.install_id;
  await runtime.start(id);
  await runtime.stop(id);
  assert.equal(runtime.get(id).state, "disabled");
  starts.length = 0;

  const upgraded = await runtime.upgrade({ install_id: id, definition: v2 });
  assert.equal(upgraded.install.state, "disabled", "the person's disable is not undone by a new version");
  assert.equal(runtime.get(id).manifest_digest, digestOf(v2));
  assert.equal(runtime.contribution(id), null);
  assert.deepEqual(starts, [], "replacing a disabled install ran no code");

  await runtime.start(id);
  assert.equal(runtime.get(id).state, "running", "only an explicit start enables it again");
  assert.deepEqual(starts, ["2.0.0"]);
  await runtime.stop(id);
});

test("a running install that fails its upgrade transitions to crashed without rollback (SLIM-14)", async () => {
  const starts: string[] = [];
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { starts }), v2 = probe("2.0.0", { starts, failStart: true });
  const id = runtime.install({ definition: v1, deployment: "local" }).install.install_id;
  await runtime.start(id);
  assert.equal(await code(runtime.upgrade({ install_id: id, definition: v2 })), "plugin.executor_failed");
  assert.equal(runtime.get(id).state, "crashed");
  assert.equal(runtime.contribution(id), null);
  await runtime.stop(id);
});

test("upgrading or rolling back a disabled install still works after a restart, and it stays disabled", async () => {
  const starts: string[] = [];
  const repository = new MemoryPluginRuntimeRepository();
  const v1 = probe("1.0.0", { starts, sandbox: true }), v2 = probe("2.0.0", { starts, sandbox: true });
  const before = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const id = before.install({ definition: v1, deployment: "local", grants: [] }).install.install_id;
  await before.start(id);
  await before.stop(id);
  starts.length = 0;

  const restarted = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  assert.equal((await restarted.upgrade({ install_id: id, definition: v2 })).install.state, "disabled");
  assert.equal(restarted.get(id).manifest_digest, digestOf(v2));
  assert.deepEqual(starts, [], "no code ran");
});

test("Supervisor replaces the content of a plugin the Host switched off, keeps it off, and enable starts the new content", async () => {
  const starts: string[] = [];
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const v1 = probe("1.0.0", { starts, sandbox: true }), v2 = probe("2.0.0", { starts, sandbox: true });
  await supervisor.start([{ definition: v1, grants: [] }]);
  const id = supervisor.state(ID)!.install_id!;
  supervisor.revoke(ID);
  await runtime.stop(id);
  starts.length = 0;

  const switched = await supervisor.upgrade(ID, v2);
  assert.equal(switched.code, "plugin.revoked", "the plugin is still switched off");
  assert.equal(runtime.get(id).manifest_digest, digestOf(v2), "but the installation moved");
  assert.equal(runtime.get(id).state, "disabled");
  assert.equal(supervisor.manifest(ID)?.summary, "Revision 2.0.0");
  assert.equal(supervisor.state(ID)?.code, "plugin.revoked");
  assert.equal(supervisor.state(ID)?.install_id, id);
  assert.equal(supervisor.contribution(ID), null);
  assert.deepEqual(starts, []);

  assert.equal((await supervisor.enable(ID)).status, "running");
  assert.deepEqual(starts, ["2.0.0"], "enabling starts the version it was switched to");
  assert.equal((await supervisor.upgrade(ID, probe("4.0.0", { starts, sandbox: true }))).status, "running", "an enabled plugin upgrades as before");
  await runtime.stop(id);
});

test("Supervisor replaces the content of a disabled install it has never been told about (after a restart)", async () => {
  const starts: string[] = [];
  const repository = new MemoryPluginRuntimeRepository();
  const v1 = probe("1.0.0", { starts, sandbox: true }), v2 = probe("2.0.0", { starts, sandbox: true });
  const first = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const id = first.install({ definition: v1, deployment: "local", grants: [] }).install.install_id;
  await first.start(id);
  await first.stop(id);
  starts.length = 0;

  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS }), supervisor = new PluginSupervisor(runtime);
  assert.equal(supervisor.manifest(ID), undefined, "nothing was registered for it");
  const switched = await supervisor.upgrade(ID, v2);
  assert.equal(switched.code, "plugin.revoked");
  assert.equal(switched.install_id, id);
  assert.equal(runtime.get(id).manifest_digest, digestOf(v2));
  assert.equal(runtime.get(id).state, "disabled");
  assert.equal(supervisor.manifest(ID)?.summary, "Revision 2.0.0", "it is registered now, so enable can find it");
  assert.equal(supervisor.contribution(ID), null);
  assert.deepEqual(starts, []);
  assert.equal((await supervisor.enable(ID)).status, "running");
  assert.deepEqual(starts, ["2.0.0"]);
  await runtime.stop(id);
});

test("Supervisor says it does not know an install it never started, and does not remember the question", async () => {
  const repository = new MemoryPluginRuntimeRepository();
  const v1 = probe("1.0.0", { sandbox: true }), v2 = probe("2.0.0", { sandbox: true });
  const first = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const id = first.install({ definition: v1, deployment: "local", grants: [] }).install.install_id;
  await first.start(id);
  await first.stop(id, { preserve_enabled: true });
  assert.equal(first.get(id).state, "installed");

  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS }), supervisor = new PluginSupervisor(runtime);
  const refused = await supervisor.upgrade(ID, v2);
  assert.equal(refused.code, "plugin_unknown");
  assert.equal(supervisor.state(ID), null, "a question about a plugin nobody registered leaves no state behind");
  assert.equal(supervisor.manifest(ID), undefined);
  assert.equal(runtime.get(id).manifest_digest, digestOf(v1));
  assert.equal((await supervisor.start([{ definition: v1, grants: [] }])).running.length, 1, "starting it afterwards is not blocked");
  await runtime.stop(id);
});

test("after an uninstall a confirmed install with other content is a fresh installation of that content", async () => {
  const repository = new MemoryPluginRuntimeRepository();
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { sandbox: true }), v2 = probe("2.0.0", { sandbox: true });
  const first = runtime.install({ definition: v1, deployment: "local", grants: [] }).install;
  await runtime.start(first.install_id);
  await runtime.uninstall(first.install_id, { retain_private_data: true });

  const again = runtime.install({ definition: v2, deployment: "local", grants: [] }).install;
  assert.equal(again.install_id, first.install_id, "the data identity is kept");
  assert.equal(again.manifest_digest, digestOf(v2));
  assert.equal(again.state, "installed");
  assert.equal(again.uninstalled_at, null);
  assert.notEqual(again.installation_generation, first.installation_generation, "a reinstall is a new installation");
  assert.equal(again.retain_private_data, true);
  assert.notEqual(again.manifest_digest, first.manifest_digest);
  await runtime.start(first.install_id);
  assert.equal(runtime.get(first.install_id).state, "running");
  assert.equal(runtime.get(first.install_id).manifest_digest, digestOf(v2));
  await runtime.stop(first.install_id);
});

test("an install that did not finish goes back to the uninstalled record it replaced, and only that install can be taken back", async () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { sandbox: true }), v3 = probe("3.0.0", { sandbox: true });
  const id = runtime.install({ definition: v1, deployment: "local", grants: [] }).install.install_id;
  await runtime.start(id);
  await runtime.uninstall(id, { retain_private_data: true });
  const earlier = runtime.get(id);

  const fresh = runtime.install({ definition: v3, deployment: "local", grants: []}).install;
  await runtime.start(id);
  assert.equal(runtime.get(id).state, "running");
  assert.equal(await code(() => runtime.abandonInstall(fresh, { ...earlier, state: "installed" })), "plugin.state_invalid", "only an uninstalled record can be gone back to");
  const receipt = await runtime.abandonInstall(fresh, earlier);
  assert.deepEqual(runtime.get(id), earlier, "the Manifest digest, installation generation and kept data are the earlier ones, whole");
  assert.equal(receipt.replayed, false);
  assert.equal(runtime.contribution(id), null, "the running code was stopped");
  assert.equal((await runtime.abandonInstall(fresh, earlier)).replayed, true, "taking it back twice changes nothing");

  const another = runtime.install({ definition: v1, deployment: "local", grants: [] }).install;
  assert.equal(await code(() => runtime.abandonInstall(fresh, earlier)), "plugin.install_replaced",
    "an install that started over since is not undone by the old attempt, and the refusal says why, apart from a wrong record being named");
  assert.deepEqual(runtime.get(id), another);
});

test("a first-ever install that did not finish is taken back only while it is still the row's install", async () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { sandbox: true });
  const first = runtime.install({ definition: v1, deployment: "local", grants: [] }).install;
  await runtime.start(first.install_id);
  const receipt = await runtime.abandonInstall(first);
  assert.equal(receipt.replayed, false);
  assert.equal(runtime.get(first.install_id).state, "uninstalled");
  assert.equal(runtime.get(first.install_id).installation_generation, first.installation_generation);
  assert.equal(runtime.get(first.install_id).retain_private_data, false, "an install that never finished has nothing to keep");
  assert.equal(runtime.contribution(first.install_id), null, "the running code was stopped");

  // The person uninstalled it, or uninstalled it and installed again: the attempt is no longer the one the row holds.
  const second = runtime.install({ definition: v1, deployment: "local", grants: [] }).install;
  await runtime.start(second.install_id);
  assert.equal(await code(() => runtime.abandonInstall(first)), "plugin.install_replaced", "a newer install is not undone by the old attempt");
  assert.deepEqual(runtime.get(second.install_id).state, "running");
  assert.equal(runtime.get(second.install_id).installation_generation, second.installation_generation);
  await runtime.uninstall(second.install_id, { retain_private_data: true });
  const uninstalled = runtime.get(second.install_id);
  assert.equal(await code(() => runtime.abandonInstall(second)), "plugin.install_replaced", "an attempt the person uninstalled is theirs to have uninstalled: its choice about the data stands");
  assert.deepEqual(runtime.get(second.install_id), uninstalled);
});

test("an install over kept data that the person uninstalled meanwhile is not taken back over their choice", async () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { sandbox: true }), v3 = probe("3.0.0", { sandbox: true });
  const id = runtime.install({ definition: v1, deployment: "local", grants: [] }).install.install_id;
  await runtime.start(id);
  await runtime.uninstall(id, { retain_private_data: true });
  const earlier = runtime.get(id);

  const fresh = runtime.install({ definition: v3, deployment: "local", grants: []}).install;
  await runtime.start(id);
  await runtime.uninstall(id, { retain_private_data: false });   // the person drops the data while the install is starting
  const chosen = runtime.get(id);
  assert.ok(chosen.state === "uninstalled" && !chosen.retain_private_data && chosen.installation_generation === fresh.installation_generation);
  assert.equal(await code(() => runtime.abandonInstall(fresh, earlier)), "plugin.install_replaced");
  assert.deepEqual(runtime.get(id), chosen, "the record keeps what the person chose; it does not go back to the one that kept the data");
});

test("QEA-119 taking back an older install attempt leaves a newer edition of that installation running", async () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const v1 = probe("1.0.0", { sandbox: true }), v2 = probe("2.0.0", { sandbox: true });
  const first = runtime.install({ definition: v1, deployment: "local", grants: [] }).install;
  const id = first.install_id;
  await runtime.start(id);
  try {
    const { install: upgraded } = await runtime.upgrade({ install_id: id, definition: v2 });
    assert.equal(upgraded.installation_generation, first.installation_generation);
    assert.equal(await code(() => runtime.abandonInstall(first)), "plugin.install_replaced");
    assert.deepEqual(runtime.get(id), upgraded);
    assert.ok(runtime.contribution(id), "the later edition still runs");
  } finally { if (runtime.get(id).state === "running") await runtime.stop(id); }
});

test("after an uninstall, other content under the same UUID installs as that UUID's installation again (decision 70)", async () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const original = probe("1.0.0");
  const id = runtime.install({ definition: original, deployment: "local" }).install.install_id;
  await runtime.uninstall(id);
  const changed = probe("1.0.0", { publishes: ["extra"] });
  // The person confirmed this content at the install service, which tells them what the uninstall kept.
  assert.equal(await code(() => runtime.install({ definition: changed, deployment: "local" })), undefined);
  assert.equal(runtime.get(id).state, "installed");
  assert.equal(runtime.get(id).manifest_digest, pluginManifestDigest(changed.manifest));
});

test("129-6 an update moves a preinstalled plugin onto the release's new package with every permission it declares, and each start replays the row", async () => {
  const original = servicePlugin("github");
  const v1 = listedPackage<PluginDefinition>({ ...original, manifest: { ...original.manifest } }, "a".repeat(64));
  const v2 = listedPackage<PluginDefinition>({ ...original, manifest: { ...original.manifest, summary: "Updated GitHub integration" } }, "b".repeat(64));
  assert.notEqual(pluginManifestDigest(v1.manifest), pluginManifestDigest(v2.manifest));
  const repository = new MemoryPluginRuntimeRepository();
  // Each launch: the Home is reconciled with the release's list (`ensurePreinstalled`), then the partition starts the row's package.
  const boot = async (definition: PluginDefinition) => {
    const runtime = new PluginRuntime(repository, undefined, { owners: ownersOf([definition]), actions: { registry: new ActionService() } });
    const { install } = runtime.installPreinstalled(definition);
    const report = await new PluginSupervisor(runtime).start([{ definition, grants: install.grants }]);
    for (const record of runtime.list()) if (record.state === "running") await runtime.stop(record.install_id, { preserve_enabled: true });
    return { report, runtime };
  };
  const first = await boot(v1);
  assert.deepEqual(first.report.running, [v1.manifest.plugin_uuid]);
  const initial = first.runtime.list()[0]!;
  assert.equal(initial.manifest_digest, pluginManifestDigest(v1.manifest));
  const second = await boot(v2);
  assert.deepEqual(second.report.running, [v2.manifest.plugin_uuid], "the update moves the install onto the new package");
  assert.equal(second.runtime.list()[0]!.install_id, initial.install_id);
  assert.equal(second.runtime.list()[0]!.package_digest, v2.package_digest);
  assert.equal(second.runtime.list()[0]!.manifest_digest, pluginManifestDigest(v2.manifest));
  assert.deepEqual(second.runtime.list()[0]!.grants, v2.manifest.permissions.map(permission => permission.permission).sort(), "the new package holds every permission it declares");
  const third = await boot(v2);
  assert.deepEqual(third.report.failed, [], "the next launch of the same release changes nothing");
  assert.deepEqual(third.report.running, [v2.manifest.plugin_uuid]);
  assert.equal(third.runtime.list()[0]!.manifest_digest, pluginManifestDigest(v2.manifest));
});

test("a failed upgrade from a crashed install stays crashed and does not publish the failed candidate's event contract (SLIM-14)", async () => {
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: HOST_CODE_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const bus = new PluginEventBus({ projectId: "p", lifecycle: supervisor, repository: new MemoryPluginEventsRepository() });
  const v1 = probe("1.0.0", { publishes: ["a"] }), v2 = probe("2.0.0", { publishes: ["b"], failStart: true });
  await supervisor.start([{ definition: v1 }]);
  const id = supervisor.state(ID)!.install_id!;
  const publish = (name: string) => {
    try { bus.publish({ project_id: "p", plugin_id: ID, install_id: id }, { event_type_id: ID + "." + name, type_version: 1, payload: {} }); return "accepted"; }
    catch (error) { return (error as { code?: string }).code; }
  };
  assert.equal(publish("a"), "accepted");
  await runtime.reportCrash(id);
  const upgrade = await supervisor.upgrade(ID, v2);
  assert.equal(upgrade.status, "failed");
  assert.equal(runtime.get(id).state, "crashed");
  assert.equal(publish("b"), "plugin.event_identity_invalid", "nothing the failed candidate declared is active");
  await runtime.stop(id);
});

/** A Runtime over the Native executor that counts stop hooks; `failStop` makes the next ones throw. */
function countingRuntime(repository = new MemoryPluginRuntimeRepository()) {
  const native = new NativePluginExecutor(), seen = { stops: 0, failStop: false };
  const executor: PluginExecutor = {
    start: (definition, context) => native.start(definition, context),
    async stop(definition, context) { seen.stops += 1; if (seen.failStop) throw new Error("stop hook failed"); return native.stop(definition, context); },
  };
  return { repository, executor, seen, runtime: new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS }) };
}

// RAC-1193 T-034: stopping a crashed or never-started install is the person switching it off. Nothing runs, so no stop hook runs;
// the record says disabled and keeps its crash code and recovery count, a new Runtime on the same repository reads it back, and
// start runs it again.
test("RAC-1193 stopping a crashed or never-started install records disabled, keeps its crash code and recovery count, and start runs it again", async t => {
  for (const crashed of [true, false]) await t.test(crashed ? "crashed" : "never started", async () => {
    const { repository, executor, seen, runtime } = countingRuntime(), options = { failStart: false };
    const definition = probe("1.0.0", options);
    const id = runtime.install({ definition, deployment: "local", grants: [] }).install.install_id;
    if (crashed) {
      await runtime.start(id); await runtime.reportCrash(id);
      options.failStart = true;
      await assert.rejects(runtime.recover(id), { code: "plugin.executor_failed" });
      options.failStart = false;
    }
    const before = runtime.get(id), stops = seen.stops;
    assert.equal(before.state, crashed ? "crashed" : "installed");
    assert.deepEqual([before.last_error_code, before.recovery_count], crashed ? ["plugin.executor_failed", 1] : [null, 0]);

    const receipt = await runtime.stop(id);
    assert.equal(receipt.replayed, false);
    const kept = (record: PluginInstanceRecord) => [record.state, record.last_error_code, record.recovery_count];
    assert.deepEqual(kept(runtime.get(id)), ["disabled", before.last_error_code, before.recovery_count], "only the state changes");
    assert.deepEqual(kept(receipt.install), kept(runtime.get(id)));
    assert.equal(seen.stops, stops, "nothing was running, so no stop hook runs");

    const restarted = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
    restarted.register(definition);
    assert.deepEqual(kept(restarted.get(id)), ["disabled", before.last_error_code, before.recovery_count], "the switch-off outlives the Runtime");
    assert.equal((await restarted.start(id)).install.state, "running");
    // An ordinary start preserves the diagnostics from before the switch-off.
    assert.equal(restarted.get(id).recovery_count, before.recovery_count);
    await restarted.stop(id);
  });
});

// RAC-1194 T-034: what a stop still refuses, leaving the record as it was. A quarantine is released only explicitly, and a disabled
// install can be started, so a stop does not turn one into the other. Host shutdown's preserve_enabled neither erases a crash nor
// turns a never-started install into the person's choice. An uninstalled install has nothing to stop. And a running install whose
// stop hook fails is still recorded crashed.
test("RAC-1194 a stop still refuses a quarantined or uninstalled install and a preserve_enabled stop of a crashed or never-started one; a failing stop hook still records crashed", async () => {
  const { repository, seen, runtime } = countingRuntime();
  const id = runtime.install({ definition: probe("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  const refused = async (options?: { preserve_enabled: true }) => {
    const before = runtime.get(id), stops = seen.stops;
    assert.equal(await code(runtime.stop(id, options)), "plugin.state_invalid", before.state);
    assert.deepEqual(runtime.get(id), before, before.state + " stays as it was");
    assert.equal(seen.stops, stops, "no stop hook runs");
  };

  await refused({ preserve_enabled: true });
  assert.equal(runtime.get(id).state, "installed");
  await runtime.start(id); await runtime.reportCrash(id);
  await refused({ preserve_enabled: true });
  assert.equal(runtime.get(id).state, "crashed");

  repository.save({ ...runtime.get(id), state: "quarantined" });
  await refused();
  await refused({ preserve_enabled: true });
  assert.equal(runtime.get(id).state, "quarantined");

  await runtime.recover(id, { release_quarantine: true });
  seen.failStop = true;
  assert.equal(await code(runtime.stop(id)), "plugin.executor_failed");
  assert.equal(runtime.get(id).state, "crashed");
  assert.equal(runtime.get(id).last_error_code, "plugin.executor_failed");

  await runtime.uninstall(id);
  await refused();
  assert.equal(runtime.get(id).state, "uninstalled");
});

/**
 * T-042: a Runtime whose probe start obeys a mode. `run` starts; `fail` throws; `hold` (only the next start) says it has been
 * reached, waits at a gate the test releases, then asks for its grant. `writes` lists the state of every record the repository
 * saved, since a queued stop overwrites the last record and would hide a crash written on the way.
 */
function steered(options: { maxRecoveryAttempts?: number } = {}) {
  const repository = new MemoryPluginRuntimeRepository(), writes: string[] = [], save = repository.save.bind(repository);
  repository.save = record => { writes.push(record.state); save(record); };
  const base = probe("1.0.0");
  let mode: "run" | "fail" | "hold" = "run", held = { reached: () => {}, gate: Promise.resolve() };
  const definition = {
    ...base,
    manifest: { ...base.manifest, permissions: [{ permission: "storage:private", reason: "probe" }] },
    async start(context: PluginStartContext) {
      const now = mode;
      if (now === "hold") mode = "run";
      if (now === "fail") throw new Error("probe start failed");
      if (now === "hold") { held.reached(); await held.gate; context.requireGrant("storage:private"); }
      return base.start(context);
    },
  } as PluginDefinition;
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS, ...options });
  return {
    repository, runtime, definition, writes,
    install: () => runtime.install({ definition, deployment: "local", grants: ["storage:private"] }).install.install_id,
    fail() { mode = "fail"; },
    hold() {
      let reached!: () => void, release!: () => void;
      const entered = new Promise<void>(resolve => { reached = resolve; });
      held = { reached, gate: new Promise<void>(resolve => { release = resolve; }) };
      mode = "hold";
      return { entered, release };
    },
  };
}

// RAC-1465 T-042: a person's stop arrives while a start is still running. The stop revokes the activation at once and waits for the
// lifecycle lock; the start then meets the revoked grant. That is a cancelled start, not a crash.
test("RAC-1465 a start interrupted by a stop fails with plugin.state_invalid, never records crashed, and the queued stop records disabled", async () => {
  const { repository, runtime, writes, install, hold } = steered();
  const id = install();
  const { entered, release } = hold();
  const starting = code(runtime.start(id));
  await entered;
  const stopping = code(runtime.stop(id));
  release();
  assert.equal(await starting, "plugin.state_invalid");
  assert.equal(await stopping, undefined);
  const record = repository.get(id)!;
  assert.deepEqual([record.state, record.last_error_code, record.recovery_count], ["disabled", null, 0]);
  assert.equal(writes.filter(state => state === "crashed").length, 0, "no crash was written on the way");
});

// RAC-1466 T-042: the same for a recovery. With a budget of one attempt, counting the interrupted one would quarantine the plugin.
test("RAC-1466 a recovery interrupted by a stop fails with plugin.state_invalid, spends no recovery budget, and the queued stop records disabled", async () => {
  const { repository, runtime, writes, install, hold } = steered({ maxRecoveryAttempts: 1 });
  const id = install();
  await runtime.start(id); await runtime.reportCrash(id);
  const before = repository.get(id)!, from = writes.length;
  const { entered, release } = hold();
  const recovering = code(runtime.recover(id));
  await entered;
  const stopping = code(runtime.stop(id));
  release();
  assert.equal(await recovering, "plugin.state_invalid");
  assert.equal(await stopping, undefined);
  const record = repository.get(id)!;
  assert.deepEqual([record.state, record.last_error_code, record.recovery_count], ["disabled", before.last_error_code, before.recovery_count]);
  assert.deepEqual(writes.slice(from).filter(state => state !== "disabled"), [], "nothing but the stop was written");
});

// RAC-1467 T-042: a quarantine release interrupted by a stop puts the quarantine back as it was, and the queued stop is still refused:
// only an explicit release lifts a quarantine (T-034).
test("RAC-1467 a quarantine release interrupted by a stop restores the quarantine with its count and code, and the queued stop is refused", async () => {
  const { repository, runtime, install, fail, hold } = steered({ maxRecoveryAttempts: 1 });
  const id = install();
  await runtime.start(id); await runtime.reportCrash(id);
  fail();
  assert.equal(await code(runtime.recover(id)), "plugin.quarantined");
  const before = repository.get(id)!;
  assert.equal(before.state, "quarantined");
  const { entered, release } = hold();
  const releasing = code(runtime.recover(id, { release_quarantine: true }));
  await entered;
  const stopping = code(runtime.stop(id));
  release();
  assert.equal(await releasing, "plugin.state_invalid");
  assert.equal(await stopping, "plugin.state_invalid");
  const record = repository.get(id)!;
  assert.deepEqual([record.state, record.last_error_code, record.recovery_count], ["quarantined", before.last_error_code, before.recovery_count]);
});

// RAC-1468 T-042: with nobody stopping it, a failing start or recovery is still a crash, and the recovery budget still runs out.
test("RAC-1468 a start or recovery that fails by itself still records crashed, counts the attempt and quarantines at the limit", async () => {
  const first = steered();
  const started = first.install();
  first.fail();
  assert.equal(await code(first.runtime.start(started)), "plugin.executor_failed");
  const crashed = first.repository.get(started)!;
  assert.equal(crashed.state, "crashed");
  assert.notEqual(crashed.last_error_code, null);

  const second = steered({ maxRecoveryAttempts: 1 });
  const recovered = second.install();
  await second.runtime.start(recovered); await second.runtime.reportCrash(recovered);
  second.fail();
  assert.equal(await code(second.runtime.recover(recovered)), "plugin.quarantined");
  const record = second.repository.get(recovered)!;
  assert.deepEqual([record.state, record.recovery_count], ["quarantined", 1]);
});

// RAC-1469 T-042: the project refresh's two steps (Supervisor revoke, then Runtime stop) land while the Supervisor is recovering a
// crashed plugin. The Supervisor reports the revoke; the Runtime record says disabled and the recovery count did not move.
test("RAC-1469 a project refresh that switches a plugin off during a Supervisor restart leaves the Runtime record disabled with its recovery count", async () => {
  const { runtime, definition, hold } = steered();
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition }]);
  const id = supervisor.state(ID)!.install_id!;
  assert.equal(runtime.get(id).state, "running");
  await runtime.reportCrash(id);
  const before = runtime.get(id);
  const { entered, release } = hold();
  const restarting = supervisor.restart(ID);
  await entered;
  supervisor.revoke(ID);
  const stopping = code(runtime.stop(id));
  release();
  assert.equal((await restarting).code, "plugin.revoked");
  assert.equal(await stopping, undefined);
  const record = runtime.get(id);
  assert.deepEqual([record.state, record.recovery_count], ["disabled", before.recovery_count]);
});

/**
 * T-124: a Runtime whose repository can lose one installation's record, over an executor that notes, at each stop hook, whether the
 * instance still offered its contribution then (it must already be withdrawn) and can make the hook throw.
 */
function forgetting() {
  const repository = new MemoryPluginRuntimeRepository(), native = new NativePluginExecutor(), get = repository.get.bind(repository);
  const seen = { gone: "", failStop: false, hooks: [] as Array<{ offered: boolean }> };
  repository.get = installId => installId === seen.gone ? null : get(installId);
  const executor: PluginExecutor = {
    start: (definition, context) => native.start(definition, context),
    async stop(definition, context) {
      seen.hooks.push({ offered: runtime.contribution(context.install_id) !== null });
      if (seen.failStop) throw new Error("stop hook failed");
      return native.stop(definition, context);
    },
  };
  const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
  return { seen, runtime };
}

// RAC-1920 T-124: the installation record of a running plugin is deleted under the Runtime. The stop cannot record anything, so it
// reports the missing record as before, but it still lets go of what this process activated: the contribution is withdrawn first, then
// the stop hook runs once with the context it started with. A second stop finds nothing live, so no hook runs again.
test("RAC-1920 a stop that finds no installation record withdraws the live instance, runs its stop hook once and reports the missing record", async () => {
  const { seen, runtime } = forgetting();
  const id = runtime.install({ definition: probe("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  await runtime.start(id);
  assert.ok(runtime.contribution(id), "the started instance offers its contribution");
  seen.gone = id;

  assert.equal(await code(runtime.stop(id, { preserve_enabled: true })), "plugin.definition_missing");
  assert.deepEqual(seen.hooks, [{ offered: false }], "one stop hook, after the contribution was withdrawn");
  assert.equal(runtime.contribution(id), null, "nothing of the instance is kept");

  assert.equal(await code(runtime.stop(id)), "plugin.definition_missing");
  assert.equal(seen.hooks.length, 1, "nothing live is left to stop");
});

// RAC-1921 T-124: with no record there is nothing to mark crashed, so a failing stop hook still leaves the stop reporting the missing
// record, and the instance is let go all the same.
test("RAC-1921 when the stop hook of an instance without a record throws, the stop still reports the missing record and keeps nothing", async () => {
  const { seen, runtime } = forgetting();
  const id = runtime.install({ definition: probe("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  await runtime.start(id);
  seen.gone = id;
  seen.failStop = true;

  assert.equal(await code(runtime.stop(id)), "plugin.definition_missing");
  assert.equal(seen.hooks.length, 1);
  assert.equal(runtime.contribution(id), null);
});

// RAC-2400 T-264: the contract only says the stop hook returns a promise, so an executor may throw before it does. The missing record
// is still the failure the stop reports, and the instance is let go all the same: grant withdrawn, hook called once, nothing kept.
test("RAC-2400 a stop hook that throws synchronously still reports the missing installation record, after the grant was withdrawn", async () => {
  const repository = new MemoryPluginRuntimeRepository(), native = new NativePluginExecutor(), get = repository.get.bind(repository);
  let gone = "", hooks = 0;
  const contexts: PluginStartContext[] = [];
  repository.get = installId => (installId === gone ? null : get(installId));
  const executor: PluginExecutor = {
    async start(definition, context) { contexts.push(context); return native.start(definition, context); },
    stop() { hooks += 1; throw new Error("stop hook failed synchronously"); },
  };
  const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
  const base = probe("1.0.0");
  const definition = { ...base, manifest: { ...base.manifest, permissions: [{ permission: "storage:private", reason: "probe" }] } };
  const id = runtime.install({ definition, deployment: "local", grants: ["storage:private"] }).install.install_id;
  await runtime.start(id);
  contexts[0]!.requireGrant("storage:private");
  gone = id;

  assert.equal(await code(runtime.stop(id)), "plugin.definition_missing", "the missing record is the failure, not the hook's own error");
  assert.equal(hooks, 1, "the stop hook ran once");
  assert.throws(() => contexts[0]!.requireGrant("storage:private"), { code: "plugin.grant_denied" }, "the grant was withdrawn before the hook");
  assert.equal(runtime.contribution(id), null, "nothing of the instance is kept");
});


test("SKC-10 cancellation after successful Runtime start revokes and releases the instance without a crash record", async t => {
  for (const cleanupFailure of [false, true]) await t.test(cleanupFailure ? "cleanup rejects" : "cleanup succeeds", async () => {
    const repository = new MemoryPluginRuntimeRepository(), writes: PluginInstanceRecord[] = [], save = repository.save.bind(repository);
    repository.save = record => { writes.push(record); save(record); };
    const controller = new AbortController(), cancelled = new Error("cancelled after entrypoint started");
    const resources = new Set<PluginStartContext>(), base = probe("1.0.0");
    let stops = 0, started: PluginStartContext | undefined;
    const definition: PluginDefinition = {
      ...base, manifest: { ...base.manifest, permissions: [{ permission: "storage:private", reason: "probe" }] },
      async start(context) {
        const contribution = await base.start(context);
        context.requireGrant("storage:private"); resources.add(context); started = context;
        controller.abort(cancelled);
        return contribution;
      },
      async stop(context) {
        stops++;
        assert.equal(context, started, "cleanup uses the context of the successful activation");
        assert.throws(() => context.requireGrant("storage:private"), { code: "plugin.grant_denied" });
        assert.equal(runtime.contribution(context.install_id), null);
        resources.delete(context);
        if (cleanupFailure) throw new Error("cleanup failed after releasing resources");
      },
    };
    const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
    const installed = runtime.install({ definition, deployment: "local", grants: ["storage:private"] }).install;
    writes.length = 0;
    await assert.rejects(runtime.start(installed.install_id, { assertCurrent: () => controller.signal.throwIfAborted() }), error => error === cancelled);
    assert.equal(stops, 1, "the successful entrypoint must be stopped even though running was not saved");
    assert.equal(resources.size, 0, "the cancelled instance owns no surviving resources");
    assert.deepEqual(runtime.get(installed.install_id), installed);
    assert.deepEqual(writes, [], "neither running nor crashed nor a cleanup failure is saved");
    assert.equal(runtime.contribution(installed.install_id), null);
    await runtime.stop(installed.install_id);
    assert.equal(stops, 1, "queued or later cleanup cannot stop this activation twice");
  });
});

test("SKC-10 cancellation after candidate Runtime start releases it before restoring the old instance", async () => {
  const repository = new MemoryPluginRuntimeRepository(), writes: PluginInstanceRecord[] = [], save = repository.save.bind(repository);
  repository.save = record => { writes.push(record); save(record); };
  const controller = new AbortController(), cancelled = new Error("cancelled after candidate started");
  const resources = new Map<PluginStartContext, string>(), order: string[] = [];
  const definition = (version: string): PluginDefinition => {
    const base = probe(version, {});
    return {
      ...base, manifest: { ...base.manifest, permissions: [{ permission: "storage:private", reason: "probe" }] },
      async start(context) {
        assert.equal(resources.size, 0, "starting another version cannot overwrite an unreleased instance");
        const contribution = await base.start(context);
        resources.set(context, version); order.push("start " + version);
        if (version === "2.0.0") controller.abort(cancelled);
        return contribution;
      },
      async stop(context) {
        assert.throws(() => context.requireGrant("storage:private"), { code: "plugin.grant_denied" });
        assert.equal(resources.get(context), version);
        resources.delete(context); order.push("stop " + version);
      },
    };
  };
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const id = runtime.install({ definition: definition("1.0.0"), deployment: "local", grants: ["storage:private"] }).install.install_id;
  await runtime.start(id);
  runtime.get(id); writes.length = 0;
  try {
    await assert.rejects(runtime.upgrade({ install_id: id, definition: definition("2.0.0"), assertCurrent: () => controller.signal.throwIfAborted() }), error => error === cancelled);
    assert.deepEqual(order, ["start 1.0.0", "stop 1.0.0", "start 2.0.0", "stop 2.0.0"]);
    assert.deepEqual([...resources.values()], [], "cancelled candidate is cleanly stopped without rollback restart");
    assert.equal(runtime.contribution(id), null);
    assert.ok(writes.every(record => record.state !== "crashed" && record.last_error_code === null), "cancellation and cleanup never write failure accounting");
    assert.ok(writes.every(record => record.manifest_digest !== digestOf(definition("2.0.0")) || record.state === "installed"), "the cancelled candidate is never published as running");
  } finally { await runtime.stop(id); }
  assert.equal(resources.size, 0);
});

test("D11 host-08 same-UUID sandboxed replacement with changed databases.partition schema and version upgrades cleanly", async () => {
  const repository = new MemoryPluginRuntimeRepository();
  const starts: string[] = [];
  const makeDraft = (label: string, digest: string, version: number, schema: string): PluginDefinition => {
    const base = probe(label, { sandbox: true });
    return {
      ...base,
      execution: "sandbox",
      package_digest: digest,
      manifest: {
        ...base.manifest,
        permissions: [
          { permission: "items:read", reason: "read draft items" },
          { permission: "items:write", reason: "write draft items" },
        ],
        databases: { partition: { version, schema, read_permission: "items:read", write_permission: "items:write" } },
      },
      async start(context) { starts.push(label); return base.start(context); },
    };
  };
  const v1 = makeDraft("draft-1", "a".repeat(64), 1, "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);");
  const v2 = makeDraft("draft-2", "b".repeat(64), 2, "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, note TEXT); CREATE TABLE IF NOT EXISTS item_tags (tag TEXT PRIMARY KEY);");
  const v3 = makeDraft("draft-3", "c".repeat(64), 3, "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, note TEXT, done INTEGER NOT NULL DEFAULT 0);");

  const firstRuntime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const installed = firstRuntime.install({ definition: v1, deployment: "local" }).install;
  await firstRuntime.start(installed.install_id);
  assert.equal(firstRuntime.get(installed.install_id).execution, "sandbox");

  // Same Runtime: changing both databases.partition version and schema on the same UUID succeeds (Decision 88 / Ruling 28 D11).
  const upgraded = await firstRuntime.upgrade({ install_id: installed.install_id, definition: v2 });
  assert.equal(upgraded.operation, "upgrade");
  assert.equal(upgraded.install.state, "running");
  assert.equal(upgraded.install.install_id, installed.install_id);
  assert.equal(upgraded.install.installation_generation, installed.installation_generation);
  assert.equal(upgraded.install.package_digest, v2.package_digest);
  assert.equal(upgraded.install.manifest_digest, pluginManifestDigest(v2.manifest));
  await firstRuntime.stop(installed.install_id);

  // Fresh Runtime without the prior definition cached in memory: changing databases.partition again also succeeds cleanly.
  const secondRuntime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const replacedWhileDisabled = await secondRuntime.upgrade({ install_id: installed.install_id, definition: v3 });
  assert.equal(replacedWhileDisabled.install.state, "disabled");
  assert.equal(replacedWhileDisabled.install.package_digest, v3.package_digest);
  assert.equal(replacedWhileDisabled.install.manifest_digest, pluginManifestDigest(v3.manifest));
  await secondRuntime.start(installed.install_id);
  assert.equal(secondRuntime.get(installed.install_id).state, "running");
  assert.deepEqual(starts, ["draft-1", "draft-2", "draft-3"]);
  await secondRuntime.stop(installed.install_id);
});

/** An executor that counts the stops of each revision and can hold one revision's start until released. */
function countingExecutor(hold?: { readonly version: string; readonly entered: PromiseWithResolvers<void>; readonly release: PromiseWithResolvers<void> }) {
  const stops: string[] = [];
  const executor = Object.assign(new NativePluginExecutor(), {
    async start(definition: PluginDefinition, context: PluginStartContext) {
      if (hold && definition.manifest.summary === "Revision " + hold.version) { hold.entered.resolve(); await hold.release.promise; }
      return { actor_id: context.actor_id, contribution: await definition.start(context) };
    },
    async stop(definition: PluginDefinition) { stops.push(definition.manifest.summary!.replace("Revision ", "")); },
  });
  return { executor, stops };
}

test("a start whose record cannot be written is let go before the crash is recorded", async () => {
  let closed = false;
  // The library closed under the start (a project closed while it ran): no write reaches it.
  const repository = Object.assign(new MemoryPluginRuntimeRepository(), {});
  const save = repository.save.bind(repository);
  repository.save = (record, manifest) => { if (closed) throw new Error("database is closed"); save(record, manifest); };
  const { executor, stops } = countingExecutor();
  const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
  const installId = runtime.install({ definition: probe("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  await assert.rejects(runtime.start(installId, { assertCurrent: () => {}, beforeEffect: async () => { closed = true; } }), { message: "database is closed" });
  assert.deepEqual(stops, ["1.0.0"], "the started activation stops although neither running nor crashed could be written");
});

test("a live instance stops with the code it started with after another runtime moved the shared record to other content", async () => {
  const repository = new MemoryPluginRuntimeRepository();
  const { executor, stops } = countingExecutor();
  const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
  const installId = runtime.install({ definition: probe("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  await runtime.start(installId);
  // Another partition's runtime replaced the content in the Home's one install table; this one never registered that code.
  repository.save({ ...repository.get(installId)!, manifest_digest: digestOf(probe("2.0.0")) });
  await runtime.stop(installId, { preserve_enabled: true });
  assert.deepEqual(stops, ["1.0.0"]);
  assert.equal(runtime.get(installId).state, "installed");
});

test("an upgrade under way when its platform closes stops the release it started, kept enabled, and settle waits for that", async () => {
  const hold = { version: "2.0.0", entered: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  const { executor, stops } = countingExecutor(hold);
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), executor, { owners: HOST_CODE_OWNERS }), supervisor = new PluginSupervisor(runtime);
  assert.deepEqual((await supervisor.start([{ definition: probe("1.0.0"), grants: [] }])).failed, []);
  const installId = supervisor.state(ID)!.install_id!;
  const upgrading = supervisor.upgrade(ID, probe("2.0.0"));
  await hold.entered.promise;
  // A close at this point finds no running record (the old code stopped, the new one has not started) and only revokes.
  assert.notEqual(runtime.get(installId).state, "running");
  supervisor.revoke(ID, { preserve_enabled: true });
  const settled = supervisor.settle(ID);
  hold.release.resolve();
  await settled;
  assert.equal(runtime.get(installId).state, "installed", "the release started for nobody stops, and closing does not switch it off");
  assert.deepEqual(stops, ["1.0.0", "2.0.0"]);
  assert.equal((await upgrading).code, "plugin.revoked");
});

test("a revoke that comes while an enable waits for the gate stands", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const starts: string[] = [];
  const executor = Object.assign(new NativePluginExecutor(), {
    async stop() { entered.resolve(); await release.promise; },
  });
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), executor, { owners: HOST_CODE_OWNERS }), supervisor = new PluginSupervisor(runtime);
  assert.deepEqual((await supervisor.start([{ definition: probe("1.0.0", { starts }), grants: [] }])).failed, []);
  const installId = supervisor.state(ID)!.install_id!;
  supervisor.revoke(ID);
  await entered.promise;
  const enabling = supervisor.enable(ID);
  supervisor.revoke(ID);
  release.resolve();
  assert.equal((await enabling).code, "plugin.revoked");
  await supervisor.settle(ID);
  assert.notEqual(runtime.get(installId).state, "running");
  assert.deepEqual(starts, ["1.0.0"], "the earlier enable does not start it again");
});

test("a start the runtime committed stays supervised when its caller turned stale, so a later close still stops it", async () => {
  const { executor, stops } = countingExecutor();
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), executor, { owners: HOST_CODE_OWNERS }), supervisor = new PluginSupervisor(runtime);
  // The caller turns stale right after the runtime committed the start (its record reads running).
  const stale = () => { if (runtime.list().some(record => record.plugin_id === ID && record.state === "running")) throw new ActionError("actions.provider_replaced", "stale", { text_key: "" }); };
  let announced = 0;
  supervisor.observeActivation(() => { announced += 1; });
  await assert.rejects(supervisor.start([{ definition: probe("1.0.0"), grants: [] }], { assertCurrent: stale }), { code: "actions.provider_replaced" });
  const installId = supervisor.state(ID)?.install_id;
  assert.ok(installId, "the supervisor still knows the installation it started");
  assert.equal(announced, 0, "a start whose caller turned stale is not announced as an activation");
  supervisor.revoke(ID);
  await supervisor.settle(ID);
  assert.notEqual(runtime.get(installId).state, "running");
  assert.deepEqual(stops, ["1.0.0"]);
});

test("P1-14 assertCurrent-only last-waiter revocation preserves the refusal without recording crashed, and callers arriving during stopActivation queue a clean new start", async () => {
  const repository = new MemoryPluginRuntimeRepository(), writes: string[] = [], save = repository.save.bind(repository);
  repository.save = (record, manifest) => { writes.push(record.state); save(record, manifest); };
  const start1Entered = Promise.withResolvers<void>(), start1Release = Promise.withResolvers<void>();
  const stop1Entered = Promise.withResolvers<void>(), stop1Release = Promise.withResolvers<void>();
  const events: string[] = [];
  let starts = 0, active = 0, maxActive = 0;
  const native = new NativePluginExecutor();
  const executor: PluginExecutor = {
    async start(definition, context) {
      starts += 1;
      const run = starts;
      active += 1;
      maxActive = Math.max(maxActive, active);
      events.push(`start:${run}`);
      try {
        if (run === 1) { start1Entered.resolve(); await start1Release.promise; }
        return await native.start(definition, context);
      } finally {
        active -= 1;
      }
    },
    async stop(definition, context) {
      const stopRun = starts;
      active += 1;
      maxActive = Math.max(maxActive, active);
      events.push(`stop:${stopRun}:enter`);
      try {
        if (stopRun === 1) { stop1Entered.resolve(); await stop1Release.promise; }
        await native.stop(definition, context);
      } finally {
        events.push(`stop:${stopRun}:exit`);
        active -= 1;
      }
    },
  };

  const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
  const id = runtime.install({ definition: probe("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  writes.length = 0;

  const errA = new ActionError("actions.cancelled", "caller A revoked before assertCurrent", { text_key: "" });
  const errB = new ActionError("actions.cancelled", "caller B revoked in beforeEffect", { text_key: "" });
  let aRevoked = false, pauseB = false, bAssertCalls = 0;
  const bJoining = Promise.withResolvers<void>(), bInBeforeEffect = Promise.withResolvers<void>(), bRelease = Promise.withResolvers<void>();

  // Caller A has only assertCurrent (no beforeEffect); Caller B joins the same in-flight start.
  const startA = runtime.start(id, { assertCurrent: () => { if (aRevoked) throw errA; } });
  await start1Entered.promise;
  const startB = runtime.start(id, {
    assertCurrent: () => { bAssertCalls += 1; if (bAssertCalls === 2) bJoining.resolve(); },
    beforeEffect: async () => {
      if (!pauseB) return;
      bInBeforeEffect.resolve();
      await bRelease.promise;
      throw errB;
    },
  });
  await bJoining.promise;
  assert.equal(starts, 1, "callers A and B share one in-flight start");

  // After executor.start returns, sharedControl.beforeEffect checks A (still valid), then pauses in B's beforeEffect.
  // Revoking A while B fails removes B first so beforeEffect completes with A still waiting, and ONLY assertCurrent()
  // throws A's last-waiter refusal (leaving waiters empty before catch runs stopActivation).
  pauseB = true;
  start1Release.resolve();
  await bInBeforeEffect.promise;
  aRevoked = true;
  bRelease.resolve();

  // Catch detaches the doomed shared entry before awaiting stopActivation.
  await stop1Entered.promise;
  assert.equal(starts, 1);

  // Authorized callers C and D arrive DURING stopActivation: they must not hitchhike on A/B's doomed teardown,
  // must stay serialized behind stopActivation via InstallLocks, and must deduplicate onto one clean start #2.
  const startC = runtime.start(id, { assertCurrent: () => {} });
  const startD = runtime.start(id, { assertCurrent: () => {} });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(starts, 1, "new start must wait for stopActivation to finish before invoking executor.start");
  assert.deepEqual(events, ["start:1", "stop:1:enter"]);

  stop1Release.resolve();
  await assert.rejects(startA, error => error === errA);
  await assert.rejects(startB, error => error === errB);
  const [receiptC, receiptD] = await Promise.all([startC, startD]);
  assert.equal(receiptC.install.state, "running");
  assert.equal(receiptD.install.state, "running");
  assert.equal(receiptC.replayed, false);
  assert.equal(starts, 2, "callers C and D shared one clean start after cleanup finished");
  assert.equal(maxActive, 1, "stopActivation and the replacement start never overlapped");
  assert.deepEqual(events, ["start:1", "stop:1:enter", "stop:1:exit", "start:2"]);
  assert.deepEqual(writes.filter(state => state === "crashed"), [], "assertCurrent revocation never writes crashed");
  assert.equal(runtime.get(id).state, "running");
  assert.equal(runtime.get(id).last_error_code, null);
  await runtime.stop(id);
});

test("P1-14 captureStartControl caches an assertCurrent-only refusal without beforeEffect so upgrade cleanup never records crashed", async () => {
  const repository = new MemoryPluginRuntimeRepository(), writes: string[] = [], save = repository.save.bind(repository);
  repository.save = (record, manifest) => { writes.push(record.state); save(record, manifest); };
  const stops: string[] = [];
  let v2Started = false;
  const makeDef = (version: string): PluginDefinition => {
    const base = probe(version);
    return {
      ...base,
      async start(context) {
        const contribution = await base.start(context);
        if (version === "2.0.0") v2Started = true;
        return contribution;
      },
      async stop() { stops.push(version); },
    };
  };
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const id = runtime.install({ definition: makeDef("1.0.0"), deployment: "local", grants: [] }).install.install_id;
  await runtime.start(id);
  writes.length = 0;

  const revoked = new ActionError("actions.cancelled", "upgrade caller revoked once", { text_key: "" });
  let threwOnce = false, callsAfterThrow = 0;
  // One-shot assertCurrent (no beforeEffect): throws once after candidate start and would succeed if called again after stopActivation.
  const assertCurrent = () => {
    if (threwOnce) { callsAfterThrow += 1; return; }
    if (v2Started) { threwOnce = true; throw revoked; }
  };

  await assert.rejects(
    runtime.upgrade({ install_id: id, definition: makeDef("2.0.0"), assertCurrent }),
    error => error === revoked,
  );
  assert.equal(callsAfterThrow, 0, "cached refusal must replay through cleanup without re-invoking assertCurrent");
  assert.deepEqual(stops, ["1.0.0", "2.0.0"]);
  assert.deepEqual(writes.filter(state => state === "crashed"), [], "refused upgrade never writes crashed");
  assert.equal(runtime.get(id).state, "installed");
  assert.equal(runtime.get(id).last_error_code, null);
  assert.equal(runtime.contribution(id), null);
});

test("P0-05: startOnce and recoverOnce stop activation without publishing running or crashed when revoked while executor.start resolves normally", async () => {
  for (const mode of ["start", "recover"] as const) {
    const repository = new MemoryPluginRuntimeRepository();
    const writes: string[] = [];
    const save = repository.save.bind(repository);
    repository.save = (record, manifest) => { writes.push(record.state); save(record, manifest); };
    let stops = 0;
    let armStop = mode === "start";
    let activeContext: PluginStartContext | undefined;
    let stopPromise: Promise<unknown> | undefined;
    const base = probe("1.0.0");
    const definition: PluginDefinition = { ...base, manifest: { ...base.manifest, permissions: [] } };
    const executor: PluginExecutor = {
      async start(def, context) {
        activeContext = context;
        const handle = await new NativePluginExecutor().start(def, context);
        if (armStop && !stopPromise) {
          // Concurrent user stop revokes authority synchronously while executor.start is about to resolve normally.
          stopPromise = runtime.stop(id);
        }
        return handle;
      },
      async stop() { stops += 1; },
    };
    const runtime = new PluginRuntime(repository, executor, { owners: HOST_CODE_OWNERS });
    const id = runtime.install({ definition, deployment: "local", grants: [] }).install.install_id;
    if (mode === "recover") {
      await runtime.start(id);
      await runtime.reportCrash(id, "boom");
      armStop = true;
    }
    stops = 0;
    writes.length = 0;

    await assert.rejects(
      mode === "start" ? runtime.start(id) : runtime.recover(id),
      { code: "plugin.state_invalid" },
    );
    await stopPromise;
    assert.ok(activeContext);
    assert.equal(stops, 1, `${mode}: started activation must be stopped on revocation`);
    assert.equal(runtime.contribution(id), null, `${mode}: revoked activation must not publish`);
    assert.deepEqual(writes.filter(state => state === "running" || state === "crashed"), [], `${mode}: revoked activation must write neither running nor crashed`);
  }
});

test("P1-10 upgrade allows shrinking undeclared permissions without grants, rejects omitting declared grants when passed explicitly, and exposes new grants during start", async () => {
  const repository = new MemoryPluginRuntimeRepository();
  const withPerms = (summary: string, perms: string[], onStart?: () => void): PluginDefinition => ({
    manifest: {
      plugin_uuid: ID,
      name: "Probe",
      summary,
      publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: perms.map(permission => ({ permission, reason: "test" })),
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
    },
    async start() { onStart?.(); return {}; },
  });
  const runtime = new PluginRuntime(repository, undefined, { owners: HOST_CODE_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: withPerms("v1", ["alpha:read", "beta:write"]), grants: ["alpha:read", "beta:write"] }]);
  const id = runtime.list()[0]!.install_id;

  // Implicit upgrade to a smaller permission set drops the removed permission instead of refusing.
  const shrunk = await supervisor.upgrade(ID, withPerms("v2-shrunk", ["alpha:read"]));
  assert.equal(shrunk.status, "running");
  assert.deepEqual(runtime.get(id).grants, ["alpha:read"]);

  // Explicit grants that omit a permission still declared by the manifest remain refused.
  await runtime.upgrade({ install_id: id, definition: withPerms("v3-both", ["alpha:read", "beta:write"]) });
  assert.deepEqual(runtime.get(id).grants, ["alpha:read", "beta:write"]);
  await assert.rejects(
    runtime.upgrade({ install_id: id, definition: withPerms("v4-still-both", ["alpha:read", "beta:write"]), grants: ["alpha:read"] }),
    { code: "plugin.grant_denied", text_key: "workbench.plugin-runtime.error.upgrade-permissions" },
  );

  // Expanding permissions exposes the new grant to supervisor.grantsOf() during candidate start().
  let grantsDuringStart: readonly string[] | undefined;
  const expanded = await supervisor.upgrade(
    ID,
    withPerms("v5-expanded", ["alpha:read", "beta:write", "gamma:use"], () => {
      grantsDuringStart = supervisor.grantsOf(ID);
    }),
  );
  assert.equal(expanded.status, "running");
  assert.deepEqual([...(grantsDuringStart ?? [])].sort(), ["alpha:read", "beta:write", "gamma:use"]);
  await runtime.stop(id);
});
