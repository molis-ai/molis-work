import type { VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginInstanceRecord, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PERSONAL_SPACE_PROJECT_ID, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { readInstalledManifest, readPluginRuntimeRecords, SqlitePluginRuntimeRepository, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { existsSync } from "node:fs";
import path from "node:path";
import { partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";
import { isHomePluginStoreRefusal, openHomelessInstallStore, openReadOnlyHomePluginStore, withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";

const sharedRepositories = new WeakMap<PluginRuntimeDatabase, PluginRuntimeRepository>();

function repositoryFor(db: PluginRuntimeDatabase): PluginRuntimeRepository {
  let rows = sharedRepositories.get(db);
  if (!rows) sharedRepositories.set(db, rows = new SqlitePluginRuntimeRepository(db));
  return rows;
}

/**
 * There is one install table, the Home's (`home/home.db`): a partition's library
 * has none. A reader given a partition's connection reads the Home's rows, each overlaid with the running state of the instance that runs that
 * plugin in this partition, when one does (`notePartitionInstalls`); an install store reads its own table, and a library that is no
 * Home's (a test's standalone library, a development run's) reads the store beside it (`homelessInstallDatabase`).
 */
export function pluginInstallRecords(library: PluginRuntimeDatabase): PluginRuntimeRepository {
  const db = homeless.get(library) ?? library;
  const joined = partitionInstalls.get(db);
  const home = joined ? undefined : partitionHomeOf(db);
  if (home !== undefined) return homeRowsFor(home);
  if (!joined) return standaloneRows(db);
  // Each instance keeps its running state in memory (`plugin-platform`): while one runs a plugin here, that plugin's record is read and written
  // through it, so this partition's readers see it running; else the Home row. The Home install table is opened on the first read that needs
  // it, not when the partition opens: a Home whose table cannot be opened (too new, damaged) reads as nothing installed here, and starting
  // anything opens the table itself and reports why it cannot (`partition-plugin-host`). Asked each time: the Home's table is closed with the
  // partition plugin host, and a later read opens a new one or none. The Home rows are shared per connection; the running overlay is read fresh.
  const rows = () => repositoryFor(joined.installs());
  const readable = () => { try { return rows(); } catch { return undefined; } };
  const live = (record: PluginInstanceRecord) => joined.running(record.plugin_id)?.get(record.install_id) ?? record;
  return {
    get: installId => {
      const there = readable()?.get(installId) ?? null;
      return there ? live(there) : null;
    },
    list: plugin => (readable()?.list(plugin) ?? []).map(live),
    save: (record, manifest) => {
      const instance = joined.running(record.plugin_id);
      // The instance keeps the lifecycle and hands durable facts to the Home row; with none running here, only the installation's own
      // facts reach the Home row (installed, uninstalled), never one partition's lifecycle (running, crashed, quarantined) nor its 「停用」,
      // which is kept with the partition's member row (user decision 2026-11-28) and switches off nothing in the other partitions.
      if (instance) {
        instance.save(record, manifest);
        return;
      }
      const homeRows = rows();
      homeRows.save(INSTALL_STATES.has(record.state) ? record
        : { ...record, state: homeRows.get(record.install_id)?.state ?? "installed", recovery_count: 0, last_error_code: null }, manifest);
    },
  };
}

// SQLite's in-memory name must be recognized before path.resolve turns it into a file in the current directory.
function libraryPath(db: PluginRuntimeDatabase): string | undefined {
  const file = "name" in db ? db.name : undefined;
  return typeof file === "string" && file !== "" && file !== ":memory:" ? path.resolve(file) : undefined;
}

/**
 * The Home of a partition's library opened outside the assembly (a restore, a read of a closed project), by its file: `<Home>/projects/<id>/`
 * (including `<Home>/projects/personal/`) in a Home with a storage space. None for any other connection.
 */
export function partitionHomeOf(db: PluginRuntimeDatabase): string | undefined {
  const file = libraryPath(db);
  if (!file) return undefined;
  const partition = partitionOfDatabasePath(file);
  return partition && existsSync(path.join(partition.homeDirectory, "storage-space.json")) ? partition.homeDirectory : undefined;
}

/** The Home's rows as a partition opened outside the assembly reads them: read-only, each read on its own connection; nothing runs here to overlay. */
function homeRowsFor(home: string): PluginRuntimeRepository {
  const read = <T>(work: (rows: SqlitePluginRuntimeRepository) => T, none: T): T => {
    const store = openReadOnlyHomePluginStore(home);
    if (!store) return none;
    try { return work(new SqlitePluginRuntimeRepository(store)); } finally { store.close(); }
  };
  return {
    get: installId => read(rows => rows.get(installId), null),
    list: plugin => read(rows => rows.list(plugin), []),
    save: () => { throw new Error("Cannot change installation records without a running partition"); },
  };
}

/** The states that are the installation's, kept in the Home row; any other is one partition instance's lifecycle or switch. */
const INSTALL_STATES: ReadonlySet<PluginInstanceRecord["state"]> = new Set(["installed", "uninstalled"]);

interface PartitionInstalls {
  /** The Home install table, opened when first needed. */
  installs(): PluginRuntimeDatabase;
  /** The records of the instance running this plugin in this partition, if one is. */
  running(pluginId: string): PluginRuntimeRepository | undefined;
}
const partitionInstalls = new WeakMap<PluginRuntimeDatabase, PartitionInstalls>();

/** Where a partition's installations are kept: the Home install table (their archived builds are there too); undefined for a connection that is no partition's. */
export function partitionInstallDatabase(partition: PluginRuntimeDatabase): PluginRuntimeDatabase | undefined {
  return partitionInstalls.get(partition)?.installs();
}

/** The assembly says where a partition's installations are kept, so every reader of the partition's records reads the Home's. */
export function notePartitionInstalls(partition: PluginRuntimeDatabase, installs: () => PluginRuntimeDatabase,
  running: (pluginId: string) => PluginRuntimeRepository | undefined): void {
  partitionInstalls.set(partition, { installs: () => {
    const db = installs();
    if (db === partition) throw new Error("Partition installations must use the Home installation table");
    return db;
  }, running });
}

/** Whether this connection is a partition's: its installations are the Home's, never a table of its own. */
export const isPartitionConnection = (db: PluginRuntimeDatabase): boolean => partitionInstalls.has(db);

const homeless = new WeakMap<PluginRuntimeDatabase, PluginRuntimeDatabase>();

/**
 * The install table of a platform that runs without a Home (a test's standalone library, a generated plugin's trial): a store of its own beside
 * that library, opened on first use with the Home store's baseline (`openHomelessInstallStore`); every reader given the library reads it. A Home's
 * partition never gets one; its installations are the Home's one table.
 */
export function homelessInstallDatabase(db: PluginRuntimeDatabase): PluginRuntimeDatabase {
  if (isPartitionConnection(db) || partitionHomeOf(db) !== undefined) throw new Error("Partition installations must use the Home installation table");
  let installs = homeless.get(db);
  if (!installs) {
    installs = openHomelessInstallStore(libraryPath(db));
    homeless.set(db, installs);
  }
  return installs;
}

const ownInstallTable = new WeakMap<PluginRuntimeDatabase, boolean>();

/** Whether this connection is an install store itself (the Home's, a homeless one): it holds the install table, where a library holds none. */
function holdsInstallTable(db: PluginRuntimeDatabase): boolean {
  let holds = ownInstallTable.get(db);
  if (holds === undefined) {
    holds = sqliteTableExists(db, "plugin_runtime_installs");
    ownInstallTable.set(db, holds);
  }
  return holds;
}

/**
 * Where the installations read through a connection that is no Home partition's are kept: the install store itself when given one, else the
 * homeless store beside that library (`homelessInstallDatabase`), opened on the first read so any reader of a Home-less library, not only its
 * platform, reads and writes the one table its platform does.
 */
function standaloneInstalls(db: PluginRuntimeDatabase): PluginRuntimeDatabase {
  return homeless.get(db) ?? (holdsInstallTable(db) ? db : homelessInstallDatabase(db));
}

const standaloneRepositories = new WeakMap<PluginRuntimeDatabase, PluginRuntimeRepository>();

/** The records of a connection that is no Home partition's, read from the table `standaloneInstalls` finds on each call. */
function standaloneRows(db: PluginRuntimeDatabase): PluginRuntimeRepository {
  const existing = standaloneRepositories.get(db);
  if (existing) return existing;
  const rows = () => repositoryFor(standaloneInstalls(db));
  const repo: PluginRuntimeRepository = { get: installId => rows().get(installId), list: plugin => rows().list(plugin), save: (record, manifest) => rows().save(record, manifest) };
  standaloneRepositories.set(db, repo);
  return repo;
}

/**
 * The connection that holds the install and release tables of the installations read through `db`: the Home install table for a partition the
 * assembly opened, the store itself or a Home-less library's own beside it; undefined for a Home partition opened outside the assembly, whose
 * Home table is opened read-only for each read (`installedReleaseManifest`).
 */
export function installDatabaseOf(db: PluginRuntimeDatabase): PluginRuntimeDatabase | undefined {
  const archive = partitionInstallDatabase(db);
  if (archive) return archive;
  return partitionHomeOf(db) === undefined ? standaloneInstalls(db) : undefined;
}

/**
 * Runs `read` once against the release archive database beside the install table `db` reads: the Home install table for a running
 * partition, a homeless library's own, or a single read-only open of the Home store for a closed partition (closed before returning).
 */
export function withInstallArchive<T>(db: PluginRuntimeDatabase, read: (archive: PluginRuntimeDatabase) => T): T | null {
  const archive = installDatabaseOf(db);
  if (archive) return read(archive);
  const home = partitionHomeOf(db);
  if (home === undefined) return null;
  const store = openReadOnlyHomePluginStore(home);
  if (!store) return null;
  try { return read(store); } finally { store.close(); }
}

/**
 * The Manifest an installation was installed with, from the release archive beside the install table its record is in: the Home's for a
 * partition (opened read-only for this read when the partition is not running), a homeless library's own.
 */
export function installedReleaseManifest(db: PluginRuntimeDatabase, record: Pick<PluginInstanceRecord, "plugin_id" | "manifest_digest">) {
  return withInstallArchive(db, archive => readInstalledManifest(archive, record));
}

const NONE: ReadonlySet<string> = new Set();
/** Read again only once the install table changed. */
const onTrial = new WeakMap<object, { readonly stamp: string; readonly ids: ReadonlySet<string> }>();

/**
 * The plugins this Home holds back in a partition (`ProjectPluginRegistry.heldBack`): one the person is only trying runs in the personal space and
 * nowhere else (S-plugin-trial). A project that lists it keeps it in its list, and has it again once it is kept.
 */
export function pluginsHeldBack(home: string, partitionId: string): ReadonlySet<string> {
  if (partitionId === PERSONAL_SPACE_PROJECT_ID) return NONE;
  try {
    return withReadOnlyHomePluginStore(home, (db, stamp) => {
      let known = onTrial.get(db);
      if (known?.stamp !== stamp) onTrial.set(db, known = { stamp, ids: new Set(readPluginRuntimeRecords(db).flatMap(({ plugin_id, trial }) => trial ? [plugin_id] : [])) });
      return known.ids;
    }) ?? NONE;
  } catch (error) {
    // The table is another space's: nothing in it is installed here, on trial or not.
    if (isHomePluginStoreRefusal(error)) return NONE;
    throw error;
  }
}

/** A space's members as they are told outside: one held back there is off like one the person switched off. What is stored, and goes along with a copy of the project, is theirs alone. */
export function membershipTold<T extends Pick<VersionedProjectPluginMembership, "plugins" | "switched_off">>(home: string, partitionId: string, membership: T): T {
  const held = pluginsHeldBack(home, partitionId), switched_off = membership.plugins.filter(id => held.has(id) || membership.switched_off?.includes(id));
  return switched_off.length ? { ...membership, switched_off } : membership;
}

type PluginOff = Extract<ActionAvailability, { available: false }>;
export const DISABLED_IN_PROJECT: PluginOff = { available: false, code: "actions.plugin_disabled", reason: "Plugin disabled in this project", text_key: "common.error.plugin-disabled" };
/** The same refusal in its own words: nothing has to be switched on, it is back by itself once the person keeps it. */
const ON_TRIAL: PluginOff = { ...DISABLED_IN_PROJECT, reason: "A plugin on trial runs in the personal space only", text_key: "workbench.plugin-trial.off-here" };

/** What a plugin that is off in a partition answers there. */
export const pluginOffHere = (home: string, partitionId: string, pluginId: string): PluginOff => pluginsHeldBack(home, partitionId).has(pluginId) ? ON_TRIAL : DISABLED_IN_PROJECT;
