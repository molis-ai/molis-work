import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { tmpdir } from "node:os";
import { MolisWorkLocalHost, seedDemoBoard, DEMO_PROJECT_ID, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureProjectPlugins, releaseProjectPlugins } from "../apps/local-host/dist/project-plugins.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { fakeAgentHostActions, pluginActions } from "./fixtures/plugin-actions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

test("background startup shares its instance with later UI execution adapters and closing revokes providers", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-plugin-startup-")), file = join(home, "project.sqlite");
  // The Host stays open: it is what says this Home's partitions enable every shipped plugin while no catalog is bound.
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  // The Agent service is attached to the Host after the project's plugins start; until it is, nothing provides its actions, and a
  // call to one is refused as a call to any action nobody provides is.
  let agentCalls = 0, capabilityCalls = 0;
  const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user", homeDirectory: home, actions,
    capabilities: { async invoke<I, O>(_definition: { capability_id: string }, _input: I): Promise<O> {
      capabilityCalls++;
      return { workspaces: [], selected: null } as O;
    } },
  };
  const caller = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user" as const, permissions: ["artifact:read"] };
  try {
    const [first, concurrent] = await Promise.all([ensureProjectPlugins(ports), ensureProjectPlugins(ports)]);
    assert.equal(first, concurrent); assert.equal(first.platform?.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")?.status, "running", first.error); assert.ok(first.platform);
    assert.equal(capabilityCalls, 0, "discovery must not read business capabilities");
    const invokeState = () => first.platform!.router().dispatch({ method: "GET", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state", actor_id: ports.actorId });
    // Before the Agent service is attached: the first call, to its runtime directory, is the one that fails, as an action nobody provides.
    // Coding has no `ready` gate of its own to answer first any more, and the Agent actions initialize themselves when called.
    const refused = await invokeState();
    assert.notEqual(refused!.status, 200);
    assert.match(JSON.stringify(refused!.body), /actions\.dependency_missing/);
    assert.equal(capabilityCalls + agentCalls, 0, "the first call was the refused one; nothing was waited on before it");
    // The model list is not a port a later caller attaches: it is the Home's own provider catalog through `services.model`, so a model
    // configured now is listed as soon as the Agent service answers, by the same plugin instance.
    await seedConfiguredModels(home, [{ provider_id: "late", model_id: "chosen" }], undefined, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    fakeAgentHostActions(actions, definition => {
      agentCalls++;
      if (definition.capability_id === agentHostCapabilities.listRuntimes.capability_id) return [];
      throw new Error(`Unexpected agent action ${definition.capability_id}`);
    });
    const later = await ensureProjectPlugins(ports);
    assert.equal(later.platform, first.platform);
    const response = await invokeState();
    assert.equal(response!.status, 200, JSON.stringify(response));
    const models = (response!.body as { models: Array<{ provider_id: string; model_id: string }> }).models;
    assert.deepEqual(models.map(({ provider_id, model_id }) => ({ provider_id, model_id })), [{ provider_id: "late", model_id: "chosen" }]);
    const directory = await actions.client.discover(caller);
    const count = directory.find(row => row.capability_id === "diff.compare")!;
    assert.ok(count);
    for (const changed of [{ actorId: "other" }, { homeDirectory: home + "-other" }, { actions: { ...actions, project_id: "other" } }]) {
      await assert.rejects(ensureProjectPlugins({ ...ports, ...changed }), /身份不一致/);
    }
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.equal((await actions.client.discover(caller)).length, 0);
    await assert.rejects(actions.client.invoke(caller, count, { before: "closed", after: "closed" }));
    const reopened = await ensureProjectPlugins(ports);
    assert.notEqual(reopened.platform, first.platform);
    assert.ok(reopened.platform);
    assert.equal((await actions.client.discover(caller)).find(row => row.capability_id === count.capability_id)!.provider.provider_id, count.provider.provider_id);
    const stop = reopened.platform.runtime.stop.bind(reopened.platform.runtime);
    let stopped = 0;
    reopened.platform.runtime.stop = async installId => {
      const receipt = await stop(installId);
      if (++stopped === 1) throw new Error("one plugin stop failed");
      return receipt;
    };
    // The failed stop is reported (the Host's close goes on with its other owners); the rest are still stopped and revoked.
    await assert.rejects(releaseProjectPlugins(store, DEMO_PROJECT_ID), /项目插件停止失败/);
    assert.ok(stopped > 1, "one failure cannot leave the other plugin providers live");
    assert.equal((await actions.client.discover(caller)).length, 0);
  } finally { await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); await host.close(); rmSync(home, { recursive: true, force: true }); }
});

type RunningPlugin = { readonly id: string; readonly install: string };
type RunningPlatform = NonNullable<Awaited<ReturnType<typeof ensureProjectPlugins>>["platform"]>;

async function openProject() {
  const home = mkdtempSync(join(tmpdir(), "project-plugin-close-")), file = join(home, "project.sqlite");
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user", homeDirectory: home, actions: pluginActions(store, DEMO_PROJECT_ID) };
  return { home, store, ports, host };
}

/** The plugins the close loop stops, in the loop's own order, and each one's installation. */
function runningPlugins(platform: RunningPlatform): RunningPlugin[] {
  return platform.supervisor.enabledPluginIds().flatMap(id => {
    const state = platform.supervisor.state(id);
    return state?.status === "running" && state.install_id ? [{ id, install: state.install_id }] : [];
  });
}

/**
 * Every installation's Runtime record, read the way the Host's record store reads it (`plugin_runtime_installs.record_json`): in the Home's one
 * install table (batch 109), which a partition's library no longer has.
 */
function installRecords(store: LocalProjectDatabase): Array<{ install_id: string; state: string }> {
  const home = dirname(store.path);
  const db = openTestSqlite(join(home, "plugin-runtime", "plugin-runtime.db"), { readonly: true });
  try {
    const rows = db.prepare("SELECT record_json FROM plugin_runtime_installs").all() as Array<{ record_json: string }>;
    return rows.map(row => JSON.parse(row.record_json) as { install_id: string; state: string });
  } finally { db.close(); }
}

/** A writable connection to the Home's one install table, where a partition's installations are (batch 109). */
const homeInstalls = new Map<string, ReturnType<typeof openTestSqlite>>();
function installs(store: LocalProjectDatabase): ReturnType<typeof openTestSqlite> {
  const file = join(dirname(store.path), "plugin-runtime", "plugin-runtime.db");
  let db = homeInstalls.get(file);
  if (!db) homeInstalls.set(file, db = openTestSqlite(file));
  return db;
}

/** Run the cleanup steps one by one: a failing step is recorded, and the later steps still run. Every case below starts its try right
 * after openProject(): whether the platform never started, started, or was already released, the finally still runs its cleanup (RAC-1600). */
async function collectCleanupErrors(steps: ReadonlyArray<() => void | Promise<void>>): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

/** After the cleanup steps: throw the recorded failures with the test body's own failure first, so nothing masks it. */
function throwCleanupErrors(failure: unknown, errors: readonly unknown[]): void {
  if (errors.length === 0) return;
  throw new AggregateError(failure === undefined ? [...errors] : [failure, ...errors], "测试收尾失败");
}

test("RAC-1453 RAC-1922 a project plugin whose install record the Runtime cannot give is one close failure, is still let go, and the plugins after it still stop and are revoked", async () => {
  const { home, store, ports, host } = await openProject();
  let platform: RunningPlatform | undefined;
  let running: RunningPlugin[] = [];
  let saved: Record<string, unknown> | undefined;
  let failure: unknown;
  try {
    const opened = (await ensureProjectPlugins(ports)).platform;
    assert.ok(opened);
    platform = opened;
    running = runningPlugins(opened);
    assert.ok(running.length > 1, "a project has more than one running plugin");
    // RAC-1922 T-124: the plugin whose record goes is one that offers actions, so letting go of it shows in the action directory too.
    const offered = (rows: ReadonlyArray<{ provider: { provider_id: string } }>, plugin: RunningPlugin) => rows.filter(row => [plugin.id, plugin.install].includes(row.provider.provider_id));
    const directory = () => ports.actions.client.discover({ actor_id: ports.actorId, project_id: DEMO_PROJECT_ID, audience: "user" as const, permissions: [] });
    const before = await directory();
    const gone = running.find(plugin => offered(before, plugin).length > 0);
    assert.ok(gone, "a running plugin offers actions");
    const rest = running.filter(plugin => plugin !== gone);
    // Keep the row so the finally can put it back; deleting it is how the close meets a record the Runtime cannot give.
    saved = installs(store).prepare("SELECT * FROM plugin_runtime_installs WHERE install_id = ?").get(gone.install) as Record<string, unknown>;
    assert.ok(saved);
    installs(store).prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run(gone.install);
    await assert.rejects(releaseProjectPlugins(store, DEMO_PROJECT_ID), error => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /项目插件停止失败/);
      assert.equal(error.errors.length, 1);
      assert.equal((error.errors[0] as { code?: string }).code, "plugin.definition_missing");
      return true;
    });
    assert.equal(installs(store).prepare("SELECT 1 FROM plugin_runtime_installs WHERE install_id = ?").get(gone.install), undefined);
    const records = installRecords(store);
    for (const plugin of rest) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed", `${plugin.id} stops after the plugin whose record is gone`);
    // RAC-1922: the instance whose record is gone is let go all the same: no contribution kept, no action left in the directory.
    assert.equal(platform.runtime.contribution(gone.install), null, `${gone.id} keeps no contribution`);
    assert.deepEqual(offered(await directory(), gone), [], `${gone.id} offers no action after the close`);
    for (const plugin of running) {
      assert.ok(!platform.supervisor.enabledPluginIds().includes(plugin.id), `${plugin.id} is revoked`);
      assert.equal(platform.supervisor.state(plugin.id)?.code, "plugin.revoked");
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // Nobody stopped the instances the close left running (on the red branch, all of `rest` too); the project is already
    // forgotten, so release cannot reach them, and each installation is its own cleanup step. A failure before the row was
    // saved or before the platform was assigned skips only that step.
    const cleanup: Array<() => void | Promise<void>> = [() => {
      if (!saved) return;
      const present = installs(store).prepare("SELECT 1 FROM plugin_runtime_installs WHERE install_id = ?").get(saved.install_id);
      if (present) return;
      const columns = Object.keys(saved);
      installs(store).prepare(`INSERT INTO plugin_runtime_installs (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...columns.map(column => saved![column]));
    }];
    const live = platform;
    if (live) for (const plugin of running) cleanup.push(async () => {
      if (live.runtime.get(plugin.install).state === "running") await live.runtime.stop(plugin.install);
    });
    cleanup.push(() => releaseProjectPlugins(store, DEMO_PROJECT_ID), () => store.close(), () => host.close(), () => rmSync(home, { recursive: true, force: true }));
    const errors = await collectCleanupErrors(cleanup);
    throwCleanupErrors(failure, errors);
  }
});

// RAC-1923 T-124: the close reads only the installation it is stopping. Another installation whose stored record cannot be parsed
// is that installation's own failure: the plugins around it still get their shutdown stop (recorded installed), and the plugin whose
// record is gone is still let go.
test("RAC-1453 RAC-1922 RAC-1923 another installation's unreadable record fails only that installation: the others still stop and the one without a record is still let go", async () => {
  const { home, store, ports, host } = await openProject();
  let platform: RunningPlatform | undefined;
  let running: RunningPlugin[] = [];
  let saved: Record<string, unknown> | undefined;
  let corrupt: { install_id: string; record_json: string } | undefined;
  let failure: unknown;
  try {
    const opened = (await ensureProjectPlugins(ports)).platform;
    assert.ok(opened);
    platform = opened;
    running = runningPlugins(opened);
    assert.ok(running.length > 2, "a project has more than two running plugins");
    const offered = (rows: ReadonlyArray<{ provider: { provider_id: string } }>, plugin: RunningPlugin) => rows.filter(row => [plugin.id, plugin.install].includes(row.provider.provider_id));
    const directory = () => ports.actions.client.discover({ actor_id: ports.actorId, project_id: DEMO_PROJECT_ID, audience: "user" as const, permissions: [] });
    const before = await directory();
    const gone = running.find(plugin => offered(before, plugin).length > 0);
    assert.ok(gone, "a running plugin offers actions");
    // The unreadable one comes after the gone one in the loop's order, and another plugin after it, when the order allows.
    // It offers no action: the directory read after the close asks every provider still registered for its record, and this one stays.
    const later = running.slice(running.indexOf(gone) + 1, -1).filter(plugin => offered(before, plugin).length === 0);
    const broken = later[0] ?? running.find(plugin => plugin !== gone && offered(before, plugin).length === 0)!;
    assert.ok(broken, "a running plugin that offers no action");
    const rest = running.filter(plugin => plugin !== gone && plugin !== broken);
    saved = installs(store).prepare("SELECT * FROM plugin_runtime_installs WHERE install_id = ?").get(gone.install) as Record<string, unknown>;
    corrupt = installs(store).prepare("SELECT install_id, record_json FROM plugin_runtime_installs WHERE install_id = ?").get(broken.install) as typeof corrupt;
    assert.ok(saved && corrupt);
    installs(store).prepare("DELETE FROM plugin_runtime_installs WHERE install_id = ?").run(gone.install);
    installs(store).prepare("UPDATE plugin_runtime_installs SET record_json = '{' WHERE install_id = ?").run(broken.install);
    await assert.rejects(releaseProjectPlugins(store, DEMO_PROJECT_ID), error => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /项目插件停止失败/);
      assert.equal(error.errors.length, 2, "one failure for the missing record, one for the unreadable one, none for the others");
      assert.equal(error.errors.filter(item => (item as { code?: string }).code === "plugin.definition_missing").length, 1);
      assert.equal(error.errors.filter(item => item instanceof SyntaxError).length, 1);
      return true;
    });
    const rows = installs(store).prepare("SELECT install_id, record_json FROM plugin_runtime_installs WHERE install_id <> ?").all(broken.install) as Array<{ install_id: string; record_json: string }>;
    const states = new Map(rows.map(row => [row.install_id, (JSON.parse(row.record_json) as { state: string }).state]));
    for (const plugin of rest) assert.equal(states.get(plugin.install), "installed", `${plugin.id} gets its shutdown stop`);
    assert.equal(platform.runtime.contribution(gone.install), null, `${gone.id} keeps no contribution`);
    assert.deepEqual(offered(await directory(), gone), [], `${gone.id} offers no action after the close`);
    for (const plugin of running) assert.equal(platform.supervisor.state(plugin.id)?.code, "plugin.revoked", `${plugin.id} is revoked`);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // Both rows go back first, so each installation the close left running can be read and stopped in its own cleanup step.
    const cleanup: Array<() => void | Promise<void>> = [() => {
      if (corrupt) installs(store).prepare("UPDATE plugin_runtime_installs SET record_json = ? WHERE install_id = ?").run(corrupt.record_json, corrupt.install_id);
    }, () => {
      if (!saved || installs(store).prepare("SELECT 1 FROM plugin_runtime_installs WHERE install_id = ?").get(saved.install_id)) return;
      const columns = Object.keys(saved);
      installs(store).prepare(`INSERT INTO plugin_runtime_installs (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...columns.map(column => saved![column]));
    }];
    const live = platform;
    if (live) for (const plugin of running) cleanup.push(async () => {
      if (live.runtime.get(plugin.install).state === "running") await live.runtime.stop(plugin.install);
    });
    cleanup.push(() => releaseProjectPlugins(store, DEMO_PROJECT_ID), () => store.close(), () => host.close(), () => rmSync(home, { recursive: true, force: true }));
    const errors = await collectCleanupErrors(cleanup);
    throwCleanupErrors(failure, errors);
  }
});

test("RAC-1454 a crashed installation the supervisor still counts running is not stopped, does not fail the close, and keeps its record", async () => {
  const { home, store, ports, host } = await openProject();
  let failure: unknown;
  try {
    const platform = (await ensureProjectPlugins(ports)).platform;
    assert.ok(platform);
    const running = runningPlugins(platform);
    assert.ok(running.length > 1);
    const crashed = running[0];
    await platform.runtime.reportCrash(crashed.install);
    assert.equal(platform.runtime.get(crashed.install).state, "crashed");
    assert.equal(platform.supervisor.state(crashed.id)?.status, "running", "the supervisor does not hear about a crash");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    const records = installRecords(store);
    // A crash is this partition's instance's own state (batch 109, UPP-06): the Home's one row of the installation stays installed, so
    // another partition running it is not touched, and the next start here runs it again.
    assert.equal(records.find(record => record.install_id === crashed.install)?.state, "installed");
    for (const plugin of running.slice(1)) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed");
    for (const plugin of running) {
      assert.ok(!platform.supervisor.enabledPluginIds().includes(plugin.id));
      assert.equal(platform.supervisor.state(plugin.id)?.code, "plugin.revoked");
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors = await collectCleanupErrors([
      () => releaseProjectPlugins(store, DEMO_PROJECT_ID),
      () => store.close(),
      () => host.close(),
      () => rmSync(home, { recursive: true, force: true }),
    ]);
    throwCleanupErrors(failure, errors);
  }
});

test("RAC-1455 every running project plugin is stopped exactly once with preserve_enabled, recorded installed, and starts again when the project reopens", async () => {
  const { home, store, ports, host } = await openProject();
  let failure: unknown;
  try {
    const platform = (await ensureProjectPlugins(ports)).platform;
    assert.ok(platform);
    const running = runningPlugins(platform);
    assert.ok(running.length > 0);
    const stop = platform.runtime.stop.bind(platform.runtime);
    const stopped: Array<{ install: string; options: { preserve_enabled?: boolean } | undefined }> = [];
    platform.runtime.stop = async (installId, options) => {
      stopped.push({ install: installId, options });
      return stop(installId, options);
    };
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.deepEqual(stopped.map(entry => entry.install).sort(), running.map(plugin => plugin.install).sort());
    for (const entry of stopped) assert.deepEqual(entry.options, { preserve_enabled: true });
    const records = installRecords(store);
    for (const plugin of running) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed");
    const reopened = await ensureProjectPlugins(ports);
    assert.ok(reopened.platform);
    for (const plugin of running) assert.equal(reopened.platform.supervisor.state(plugin.id)?.status, "running");
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // The release below is the platform this test reopened; it cannot be skipped.
    const errors = await collectCleanupErrors([
      () => releaseProjectPlugins(store, DEMO_PROJECT_ID),
      () => store.close(),
      () => host.close(),
      () => rmSync(home, { recursive: true, force: true }),
    ]);
    throwCleanupErrors(failure, errors);
  }
});

// RAC-2051 T-227b: an upgrade that fails before the Runtime is asked anything leaves the Supervisor counting the plugin as failed, with the
// installation the Runtime still runs. The project close stopped only what the Supervisor counted as running, so the revoke stopped that one with
// no options and its record was stored disabled. Now it is stopped kept enabled and stored installed, as the running ones are (RAC-1455). A project
// restarts a disabled record too (BL-755, choice A; RAC-1034), so the reopen at the end held before as well: it is a guard, not the difference.
test("RAC-2051 a project plugin the Supervisor counts as failed while the Runtime still runs it is stopped kept enabled and stored installed", async () => {
  const { home, store, ports, host } = await openProject();
  let failure: unknown;
  try {
    const platform = (await ensureProjectPlugins(ports)).platform;
    assert.ok(platform);
    // One that publishes no events: the target below carries only the one event type its Manifest does not declare.
    const running = runningPlugins(platform), failed = running.find(plugin => !platform.supervisor.manifest(plugin.id)?.events?.publishes?.length);
    assert.ok(failed);
    // Only the definition's Manifest and event types are read before the upgrade is refused; it is never started.
    const target: PluginDefinition = { manifest: platform.supervisor.manifest(failed.id)!, event_types: [{ event_type_id: "closeprobe.undeclared", type_version: 1, validate: payload => payload }],
      start: async () => { throw new Error("an upgrade refused before the Runtime is asked does not start its target"); } };
    const upgraded = await platform.supervisor.upgrade(failed.id, target);
    assert.deepEqual([upgraded.status, upgraded.install_id, upgraded.code], ["failed", failed.install, "plugin.event_type_undeclared"]);
    assert.equal(platform.runtime.get(failed.install).state, "running", "the Runtime still runs it");
    assert.ok(platform.supervisor.enabledPluginIds().includes(failed.id), "and it is still enabled");
    const stop = platform.runtime.stop.bind(platform.runtime);
    const stopped: Array<{ install: string; options: { preserve_enabled?: boolean } | undefined }> = [];
    platform.runtime.stop = async (installId, options) => {
      stopped.push({ install: installId, options });
      return stop(installId, options);
    };
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.deepEqual(stopped.filter(entry => entry.install === failed.install), [{ install: failed.install, options: { preserve_enabled: true } }], "it is stopped once and kept enabled");
    assert.deepEqual(stopped.map(entry => entry.install).sort(), running.map(plugin => plugin.install).sort(), "the running ones are stopped as before");
    for (const entry of stopped) assert.deepEqual(entry.options, { preserve_enabled: true });
    const records = installRecords(store);
    for (const plugin of running) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed");
    const reopened = await ensureProjectPlugins(ports);
    assert.ok(reopened.platform);
    assert.equal(reopened.platform.supervisor.state(failed.id)?.status, "running", "a close is not switching it off");
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors = await collectCleanupErrors([
      () => releaseProjectPlugins(store, DEMO_PROJECT_ID),
      () => store.close(),
      () => host.close(),
      () => rmSync(home, { recursive: true, force: true }),
    ]);
    throwCleanupErrors(failure, errors);
  }
});
