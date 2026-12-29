import type { PluginInstanceRecord, PluginLifecycleState, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensurePreinstalled, installDatabaseOf, openHomePluginStore, pluginInstallRecords, PREINSTALLED_LIST, readHomePluginInstallations, runningProjectPluginPlatforms } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import { prepareMemoryHome } from "../../apps/local-host/dist/memory/memory-plugin-scene.js";
import { pluginManifestDigest, SqlitePluginRuntimeRepository, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";
import path from "node:path";

type InstallDatabase = PluginRuntimeDatabase;
const homeTables = new WeakMap<PluginRuntimeDatabase, InstallDatabase>();

/** Compare every install and manifest on a fresh Home without printing entire packages in a failing assertion. */
export function assertReleaseInstallations(home: string) {
  const installed = readHomePluginInstallations(home);
  assert.ok(PREINSTALLED_LIST.length);
  assert.deepEqual(installed.map(row => row.install_id).sort(), PREINSTALLED_LIST.map(row => row.plugin_uuid).sort());
  const expected = new Map(PREINSTALLED_LIST.map(row => [row.plugin_uuid, row.manifest_digest]));
  for (const row of installed) {
    assert.equal(row.manifest.plugin_uuid, row.install_id);
    assert.equal(pluginManifestDigest(row.manifest), expected.get(row.install_id), row.install_id);
  }
}

/** Give a catalog-only test an installed release without leaving a running Host or plugin instance. */
export function installTestRelease(home: string): void {
  // Like the Host, initialize memory before opening the Home database for the first time.
  prepareMemoryHome(home);
  const { db } = openHomePluginStore(home);
  try { ensurePreinstalled({ key: db, db, home }); }
  finally { db.close(); }
}

/**
 * The connection holding the install table and release archive of a project's library: the Home's one install table for a partition the
 * Host opened, the store beside a Home-less library (batch 109); a project's library keeps none of its own. A partition's library the test
 * opened itself reads its Home's table on a connection of the test's own, opened (made, before the Home first ran) once per library.
 */
export function installDatabaseFor(library: PluginRuntimeDatabase): InstallDatabase {
  const installs = installDatabaseOf(library);
  if (installs) return installs as InstallDatabase;
  const opened = homeTables.get(library);
  if (opened) return opened;
  const file = (library as { readonly name?: unknown }).name;
  const partition = typeof file === "string" ? partitionOfDatabasePath(path.resolve(file)) : undefined;
  if (!partition) throw new Error("this library's installations are in no install table a test can find");
  const home = openHomePluginStore(partition.homeDirectory).db as InstallDatabase;
  homeTables.set(library, home);
  return home;
}

/**
 * The installation records a bare Runtime a test builds over a project's library reads and writes: the rows of the install table that
 * library's installations are kept in (`installDatabaseFor`) as they are, so a state the test's Runtime saves is what every reader of the
 * project sees, as when the library kept them itself.
 */
export function installRecordsOf(library: PluginRuntimeDatabase): PluginRuntimeRepository {
  return pluginInstallRecords(installDatabaseFor(library));
}

/**
 * The rows a Runtime start leaves for one installation of a project's library: the build in the release archive and the installation's
 * record, both in the install table that library's installations are kept in (`installDatabaseFor`). A test that composes a plugin's
 * pieces over a library it opened itself (no Runtime start) uses this to have the platform see the plugin installed, because what the
 * platform reads of a plugin's Manifest (its `attention.waiting`, say) comes from these rows. `grants` are what the person granted it
 * (an Attention owner holds `attention:write`).
 */
export function recordInstallation(library: InstallDatabase, manifest: PluginManifest, state: PluginLifecycleState = "running", options: { archived?: boolean; grants?: readonly string[] } = {}): void {
  const db = installDatabaseFor(library);
  const at = "2026-10-25T00:00:00.000Z";
  const record: PluginInstanceRecord = { install_id: `install-${manifest.plugin_uuid}`, installation_generation: "generation-1", plugin_id: manifest.plugin_uuid,
    publisher_id: manifest.publisher?.publisher_id ?? "local", manifest_digest: pluginManifestDigest(manifest), deployment: "local",
    selected_entrypoint: "main", grants: [...options.grants ?? []], execution: "host", state, recovery_count: 0, last_error_code: null, installed_at: at, updated_at: at, uninstalled_at: null, retain_private_data: true };
  new SqlitePluginRuntimeRepository(db).save(record, options.archived === false ? undefined : manifest);
}

/**
 * The Runtime of a project's own plugin platform, where a test installs a plugin it admitted to the process (`pluginFixtures.installed`,
 * S-75 ⑥). A partition runs its plugins on its platform over the Home's one install table (batch 109), so a test builds no second Runtime
 * over the partition's records: one would keep the plugin's lifecycle where no reader of the partition sees it.
 */
export async function projectPluginRuntime(host: MolisWorkLocalHost, reference: Parameters<MolisWorkLocalHost["withProject"]>[0]) {
  const [platform] = await host.withProject(reference, runtime => runningProjectPluginPlatforms(runtime.store, reference.project_id), { activatePlugins: true });
  if (!platform) throw new Error(`the plugins of ${reference.project_id} do not run`);
  return platform.runtime;
}
