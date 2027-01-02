import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { tmpdir } from "node:os";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { seedDemoBoard, DEMO_PROJECT_ID, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { DIFF_PLUGIN_ID } from "@molis-ai/molis-work-plugin-diff";
import { ensureProjectPlugins, releaseProjectPlugins } from "../apps/local-host/dist/project-plugins.js";
import { projectPluginPlatform, projectPluginPlatforms, type ProjectPluginState } from "../apps/local-host/dist/project-plugin-state.js";
import type { PluginPlatform } from "../apps/local-host/dist/plugin-platform.js";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginActions } from "./fixtures/plugin-actions.js";

test("background startup shares its instance with later UI execution adapters and closing revokes providers", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-plugin-startup-")), file = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  let capabilityCalls = 0;
  const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user", homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const, actions,
    capabilities: { async invoke<I, O>(_definition: { capability_id: string }, _input: I): Promise<O> {
      capabilityCalls++;
      return { workspaces: [], selected: null } as O;
    } },
  };
  const caller = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["artifact:read"] };
  try {
    const [first, concurrent] = await Promise.all([ensureProjectPlugins(ports), ensureProjectPlugins(ports)]);
    const firstDiff = projectPluginPlatform(first, DIFF_PLUGIN_ID);
    assert.equal(first, concurrent); assert.equal(firstDiff?.supervisor.state(DIFF_PLUGIN_ID)?.status, "running", first.error); assert.ok(firstDiff);
    assert.equal(capabilityCalls, 0, "discovery must not read business capabilities");
    const later = await ensureProjectPlugins(ports);
    assert.equal(projectPluginPlatform(later, DIFF_PLUGIN_ID), firstDiff);
    const directory = await actions.client.discover(caller);
    const count = directory.find(row => row.capability_id === "diff.compare")!;
    assert.ok(count);
    for (const changed of [{ actorId: "other" }, { homeDirectory: home + "-other" }, { actions: { ...actions, project_id: "other" } }]) {
      await assert.rejects(ensureProjectPlugins({ ...ports, ...changed }), error => error instanceof Error && error.constructor === Error);
      assert.equal(await ensureProjectPlugins(ports), first, "a conflicting caller cannot replace the original project instance");
    }
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.equal((await actions.client.discover(caller)).length, 0);
    await assert.rejects(actions.client.invoke(caller, count, { before: "closed", after: "closed" }), { code: "actions.missing" });
    const reopened = await ensureProjectPlugins(ports);
    const reopenedDiff = projectPluginPlatform(reopened, DIFF_PLUGIN_ID);
    assert.notEqual(reopenedDiff, firstDiff);
    assert.ok(reopenedDiff);
    assert.equal((await actions.client.discover(caller)).find(row => row.capability_id === count.capability_id)!.provider.provider_id, count.provider.provider_id);
    let stopped = 0;
    const stopFailure = new Error("one plugin stop failed");
    for (const platform of projectPluginPlatforms(reopened)) {
      const stop = platform.runtime.stop.bind(platform.runtime);
      platform.runtime.stop = async installId => {
        const receipt = await stop(installId);
        if (++stopped === 1) throw stopFailure;
        return receipt;
      };
    }
    // The failed stop is reported (the Host's close goes on with its other owners); the rest are still stopped and revoked.
    await assert.rejects(releaseProjectPlugins(store, DEMO_PROJECT_ID), error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 1);
      assert.equal(error.errors[0], stopFailure);
      return true;
    });
    assert.ok(stopped > 1, "one failure cannot leave the other plugin providers live");
    assert.equal((await actions.client.discover(caller)).length, 0);
  } finally { await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(home, { recursive: true, force: true }); }
});

type RunningPlugin = { readonly id: string; readonly install: string; readonly platform: PluginPlatform };

async function openProject() {
  const home = mkdtempSync(join(tmpdir(), "project-plugin-close-")), file = join(home, "project.sqlite");
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user", homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const, actions: pluginActions(store, DEMO_PROJECT_ID) };
  return { home, store, ports };
}

/** Every running plugin across this project's per-partition instances, with its own platform and installation. */
function runningPlugins(state: ProjectPluginState): RunningPlugin[] {
  return projectPluginPlatforms(state).flatMap(platform => platform.supervisor.enabledPluginIds().flatMap(id => {
    const entry = platform.supervisor.state(id);
    return entry?.status === "running" && entry.install_id ? [{ id, install: entry.install_id, platform }] : [];
  }));
}

/**
 * Every installation's Runtime record, read the way the Host's record store reads it (`plugin_runtime_installs.record_json`): in the Home's one
 * install table (batch 109), which a partition's library no longer has.
 */
function installRecords(store: LocalProjectDatabase): Array<{ install_id: string; state: string }> {
  const home = dirname(store.path);
  const db = openTestSqlite(join(home, "home", "home.db"), { readonly: true });
  try {
    const rows = db.prepare("SELECT record_json FROM plugin_runtime_installs").all() as Array<{ record_json: string }>;
    return rows.map(row => JSON.parse(row.record_json) as { install_id: string; state: string });
  } finally { db.close(); }
}

/** A writable connection to the Home's one install table, where a partition's installations are (batch 109). */
const homeInstalls = new Map<string, ReturnType<typeof openTestSqlite>>();
function installs(store: LocalProjectDatabase): ReturnType<typeof openTestSqlite> {
  const file = join(dirname(store.path), "home", "home.db");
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
  const { home, store, ports } = await openProject();
  let running: RunningPlugin[] = [];
  let saved: Record<string, unknown> | undefined;
  let failure: unknown;
  try {
    const opened = await ensureProjectPlugins(ports);
    running = runningPlugins(opened);
    assert.ok(running.length > 1, "a project has more than one running plugin");
    // RAC-1922 T-124: the plugin whose record goes is one that offers actions, so letting go of it shows in the action directory too.
    const offered = (rows: ReadonlyArray<{ provider: { provider_id: string } }>, plugin: RunningPlugin) => rows.filter(row => [plugin.id, plugin.install].includes(row.provider.provider_id));
    const directory = () => ports.actions.client.discover({ actor_id: ports.actorId, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] });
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
      assert.equal(error.name, "AggregateError");
      assert.equal(error.errors.length, 1);
      assert.equal((error.errors[0] as { code?: string }).code, "plugin.definition_missing");
      return true;
    });
    assert.equal(installs(store).prepare("SELECT 1 FROM plugin_runtime_installs WHERE install_id = ?").get(gone.install), undefined);
    const records = installRecords(store);
    for (const plugin of rest) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed", `${plugin.id} stops after the plugin whose record is gone`);
    // RAC-1922: the instance whose record is gone is let go all the same: no contribution kept, no action left in the directory.
    assert.equal(gone.platform.runtime.contribution(gone.install), null, `${gone.id} keeps no contribution`);
    assert.deepEqual(offered(await directory(), gone), [], `${gone.id} offers no action after the close`);
    for (const plugin of running) {
      assert.ok(!plugin.platform.supervisor.enabledPluginIds().includes(plugin.id), `${plugin.id} is revoked`);
      assert.equal(plugin.platform.supervisor.state(plugin.id)?.code, "plugin.revoked");
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const cleanup: Array<() => void | Promise<void>> = [() => {
      if (!saved) return;
      const present = installs(store).prepare("SELECT 1 FROM plugin_runtime_installs WHERE install_id = ?").get(saved.install_id);
      if (present) return;
      const columns = Object.keys(saved);
      installs(store).prepare(`INSERT INTO plugin_runtime_installs (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
        .run(...columns.map(column => saved![column]));
    }];
    for (const plugin of running) cleanup.push(async () => {
      if (plugin.platform.runtime.get(plugin.install).state === "running") await plugin.platform.runtime.stop(plugin.install);
    });
    cleanup.push(() => releaseProjectPlugins(store, DEMO_PROJECT_ID), () => store.close(), () => rmSync(home, { recursive: true, force: true }));
    const errors = await collectCleanupErrors(cleanup);
    throwCleanupErrors(failure, errors);
  }
});

// RAC-1923 T-124: the close reads only the installation it is stopping. Another installation whose stored record cannot be parsed
// is that installation's own failure: the plugins around it still get their shutdown stop (recorded installed), and the plugin whose
// record is gone is still let go.
test("RAC-1453 RAC-1922 RAC-1923 another installation's unreadable record fails only that installation: the others still stop and the one without a record is still let go", async () => {
  const { home, store, ports } = await openProject();
  let running: RunningPlugin[] = [];
  let saved: Record<string, unknown> | undefined;
  let corrupt: { install_id: string; record_json: string } | undefined;
  let failure: unknown;
  try {
    const opened = await ensureProjectPlugins(ports);
    running = runningPlugins(opened);
    assert.ok(running.length > 2, "a project has more than two running plugins");
    const offered = (rows: ReadonlyArray<{ provider: { provider_id: string } }>, plugin: RunningPlugin) => rows.filter(row => [plugin.id, plugin.install].includes(row.provider.provider_id));
    const directory = () => ports.actions.client.discover({ actor_id: ports.actorId, project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] });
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
      assert.equal(error.name, "AggregateError");
      assert.equal(error.errors.length, 2, "one failure for the missing record, one for the unreadable one, none for the others");
      assert.equal(error.errors.filter(item => (item as { code?: string }).code === "plugin.definition_missing").length, 1);
      assert.equal(error.errors.filter(item => item instanceof SyntaxError).length, 1);
      return true;
    });
    const rows = installs(store).prepare("SELECT install_id, record_json FROM plugin_runtime_installs WHERE install_id <> ?").all(broken.install) as Array<{ install_id: string; record_json: string }>;
    const states = new Map(rows.map(row => [row.install_id, (JSON.parse(row.record_json) as { state: string }).state]));
    for (const plugin of rest) assert.equal(states.get(plugin.install), "installed", `${plugin.id} gets its shutdown stop`);
    assert.equal(gone.platform.runtime.contribution(gone.install), null, `${gone.id} keeps no contribution`);
    assert.deepEqual(offered(await directory(), gone), [], `${gone.id} offers no action after the close`);
    for (const plugin of running) assert.equal(plugin.platform.supervisor.state(plugin.id)?.code, "plugin.revoked", `${plugin.id} is revoked`);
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
    for (const plugin of running) cleanup.push(async () => {
      if (plugin.platform.runtime.get(plugin.install).state === "running") await plugin.platform.runtime.stop(plugin.install);
    });
    cleanup.push(() => releaseProjectPlugins(store, DEMO_PROJECT_ID), () => store.close(), () => rmSync(home, { recursive: true, force: true }));
    const errors = await collectCleanupErrors(cleanup);
    throwCleanupErrors(failure, errors);
  }
});

test("RAC-1454 a crashed installation the supervisor still counts running is not stopped, does not fail the close, and keeps its record", async () => {
  const { home, store, ports } = await openProject();
  let failure: unknown;
  try {
    const state = await ensureProjectPlugins(ports);
    const running = runningPlugins(state);
    assert.ok(running.length > 1);
    const crashed = running[0]!;
    await crashed.platform.runtime.reportCrash(crashed.install);
    assert.equal(crashed.platform.runtime.get(crashed.install).state, "crashed");
    assert.equal(crashed.platform.supervisor.state(crashed.id)?.status, "running", "the supervisor does not hear about a crash");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    const records = installRecords(store);
    // A crash is this partition's instance's own state (batch 109, UPP-06): the Home's one row of the installation stays installed, so
    // another partition running it is not touched, and the next start here runs it again.
    assert.equal(records.find(record => record.install_id === crashed.install)?.state, "installed");
    for (const plugin of running.slice(1)) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed");
    for (const plugin of running) {
      assert.ok(!plugin.platform.supervisor.enabledPluginIds().includes(plugin.id));
      assert.equal(plugin.platform.supervisor.state(plugin.id)?.code, "plugin.revoked");
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors = await collectCleanupErrors([
      () => releaseProjectPlugins(store, DEMO_PROJECT_ID),
      () => store.close(),
      () => rmSync(home, { recursive: true, force: true }),
    ]);
    throwCleanupErrors(failure, errors);
  }
});

test("RAC-1455 every running project plugin is stopped exactly once with preserve_enabled, recorded installed, and starts again when the project reopens", async () => {
  const { home, store, ports } = await openProject();
  let failure: unknown;
  try {
    const state = await ensureProjectPlugins(ports);
    const running = runningPlugins(state);
    assert.ok(running.length > 0);
    const stopped: Array<{ install: string; options: { preserve_enabled?: boolean } | undefined }> = [];
    for (const plugin of running) {
      const stop = plugin.platform.runtime.stop.bind(plugin.platform.runtime);
      plugin.platform.runtime.stop = async (installId, options) => {
        stopped.push({ install: installId, options });
        return stop(installId, options);
      };
    }
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.deepEqual(stopped.map(entry => entry.install).sort(), running.map(plugin => plugin.install).sort());
    for (const entry of stopped) assert.deepEqual(entry.options, { preserve_enabled: true });
    const records = installRecords(store);
    for (const plugin of running) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed");
    const reopened = await ensureProjectPlugins(ports);
    for (const plugin of running) assert.equal(projectPluginPlatform(reopened, plugin.id)?.supervisor.state(plugin.id)?.status, "running");
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // The release below is the platform this test reopened; it cannot be skipped.
    const errors = await collectCleanupErrors([
      () => releaseProjectPlugins(store, DEMO_PROJECT_ID),
      () => store.close(),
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
  const { home, store, ports } = await openProject();
  let failure: unknown;
  try {
    const state = await ensureProjectPlugins(ports);
    // One that publishes no events: the target below carries only the one event type its Manifest does not declare.
    const running = runningPlugins(state), failed = running.find(plugin => !plugin.platform.supervisor.manifest(plugin.id)?.events?.publishes?.length);
    assert.ok(failed);
    // Only the definition's Manifest and event types are read before the upgrade is refused; it is never started.
    const target: PluginDefinition = { manifest: failed.platform.supervisor.manifest(failed.id)!, event_types: [{ event_type_id: "closeprobe.undeclared", type_version: 1, validate: payload => payload }],
      start: async () => { throw new Error("an upgrade refused before the Runtime is asked does not start its target"); } };
    const upgraded = await failed.platform.supervisor.upgrade(failed.id, target);
    assert.deepEqual([upgraded.status, upgraded.install_id, upgraded.code], ["failed", failed.install, "plugin.event_type_undeclared"]);
    assert.equal(failed.platform.runtime.get(failed.install).state, "running", "the Runtime still runs it");
    assert.ok(failed.platform.supervisor.enabledPluginIds().includes(failed.id), "and it is still enabled");
    const stopped: Array<{ install: string; options: { preserve_enabled?: boolean } | undefined }> = [];
    for (const plugin of running) {
      const stop = plugin.platform.runtime.stop.bind(plugin.platform.runtime);
      plugin.platform.runtime.stop = async (installId, options) => {
        stopped.push({ install: installId, options });
        return stop(installId, options);
      };
    }
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    assert.deepEqual(stopped.filter(entry => entry.install === failed.install), [{ install: failed.install, options: { preserve_enabled: true } }], "it is stopped once and kept enabled");
    assert.deepEqual(stopped.map(entry => entry.install).sort(), running.map(plugin => plugin.install).sort(), "the running ones are stopped as before");
    for (const entry of stopped) assert.deepEqual(entry.options, { preserve_enabled: true });
    const records = installRecords(store);
    for (const plugin of running) assert.equal(records.find(record => record.install_id === plugin.install)?.state, "installed");
    const reopened = await ensureProjectPlugins(ports);
    assert.equal(projectPluginPlatform(reopened, failed.id)?.supervisor.state(failed.id)?.status, "running", "a close is not switching it off");
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors = await collectCleanupErrors([
      () => releaseProjectPlugins(store, DEMO_PROJECT_ID),
      () => store.close(),
      () => rmSync(home, { recursive: true, force: true }),
    ]);
    throwCleanupErrors(failure, errors);
  }
});

// 1032: a project deleted (MCP, the demo rebuild) has its library file removed before its open runtime closes. The plugin's own
// stop record then writes to a moved file and SQLite answers SQLITE_READONLY_DBMOVED (1032); that must be a stopped runtime, not a
// cleanup failure. This is the direct version of the path exercised through the deletion service and the MCP delete test.
test("1032 a project library moved under an open runtime closes without a stop failure", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-plugins-moved-"));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const database = join(home, "project.db");
  seedDemoBoard(database);
  const store = new LocalProjectDatabase(database);
  try {
    const ports = { store, ...openProjectVersionStores(store), projectId: DEMO_PROJECT_ID, actorId: "web-user",
      homeDirectory: home, membersWithoutCatalog: "every shipped plugin" as const,
      actions: pluginActions(store, DEMO_PROJECT_ID), escapeHtml: String, translate: (value: string) => value, installedByHand: new Set<PluginDefinition>() };
    const state = await ensureProjectPlugins(ports);
    assert.ok(projectPluginPlatforms(state).length > 0);
    renameSync(database, `${database}.moved`);
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
