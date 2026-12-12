import type { PluginInstanceRecord, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentReadCheckGeneration, readInstalledManifest, SqlitePluginRuntimeRepository, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { existsSync } from "node:fs";
import path from "node:path";
import { forgetAcrossDirectoryPasses, forgetInDirectoryPass, rememberAcrossDirectoryPasses } from "@molis-ai/molis-work-kernel";
import { partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";
import { openHomelessInstallStore, openReadOnlyHomePluginStore } from "./home-plugin-store.js";

const sharedRepositories = new WeakMap<PluginRuntimeDatabase, PluginRuntimeRepository>();
const LIST_PASS_KEY = Symbol("plugin-install-records.list");

/** A record as JSON gives it, frozen through: a kept answer is handed to every later listing, so none of them can change it for the next. */
function frozen<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const part of Object.values(value)) frozen(part);
    Object.freeze(value);
  }
  return value;
}

/**
 * Whether the connection is still open (`node:sqlite`'s `isOpen`, the storage connection's `open`); one that says neither counts as open.
 * That is safe only because what is kept here feeds listings: the gate reads the install row itself, so a closed connection that does not
 * say so still refuses the call there.
 */
const connectionOpen = (db: PluginRuntimeDatabase) => {
  const { open, isOpen } = db as { readonly open?: unknown; readonly isOpen?: unknown };
  return open !== false && isOpen !== false;
};

function repositoryFor(db: PluginRuntimeDatabase): PluginRuntimeRepository {
  const existing = sharedRepositories.get(db);
  if (existing) return existing;
  const rows = new SqlitePluginRuntimeRepository(db);
  // A closed connection keeps nothing: what was kept for it goes, and the read reaches the connection, which refuses as it would have.
  const remembered = <T>(key: unknown, read: () => T): T => {
    if (connectionOpen(db)) return rememberAcrossDirectoryPasses(rows, key, currentReadCheckGeneration(), read);
    forgetAcrossDirectoryPasses(rows);
    sharedRepositories.delete(db);
    return read();
  };
  const repo: PluginRuntimeRepository = {
    get: installId => remembered(installId, () => frozen(rows.get(installId))),
    // The list is copied on the way out, its records shared frozen: a caller may sort or filter what it was given.
    list: plugin => plugin !== undefined ? rows.list(plugin) : [...remembered(LIST_PASS_KEY, () => frozen(rows.list()))],
    save: (record, manifest) => {
      rows.save(record, manifest);
      forgetInDirectoryPass(rows, record.install_id);
      forgetInDirectoryPass(rows, LIST_PASS_KEY);
    },
  };
  sharedRepositories.set(db, repo);
  return repo;
}

/**
 * The installation records a Plugin Runtime reads. Every action of an installation asks its record for its availability; while listing the
 * action directory, that is one read per installation until a write anywhere moves the read-check generation (`rememberAcrossDirectoryPasses`:
 * every save does, `SqlitePluginRuntimeRepository.save`, and so does the Host once a Worker that may have written the Home row has gone and
 * once a version switch is rolled back from disk). Anything else, a call's gate and its checks included, reads the row as it is.
 *
 * There is one install table, the Home's (`plugin-runtime.db`, specs/unified-partition-plugins §4.2 第 1 条, batch 109): a partition's library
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
  // partition plugin host, and a later read opens a new one or none. The Home rows are shared per connection, so one directory pass reads
  // each row and the list once (`repositoryFor`); the running overlay is read fresh.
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

/**
 * The Home of a partition's library opened outside the assembly (a restore, a read of a closed project), by its file: `<Home>/projects/<id>/`
 * (including `<Home>/projects/personal/`) in a Home with a storage space. None for any other connection.
 */
export function partitionHomeOf(db: PluginRuntimeDatabase): string | undefined {
  const file = (db as { readonly name?: unknown }).name;
  if (typeof file !== "string" || file === "" || file === ":memory:") return undefined;
  const partition = partitionOfDatabasePath(path.resolve(file));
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
    save: () => { throw new Error("没有运行的分区不改 Home 的安装记录"); },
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
    if (db === partition) throw new Error("分区的安装记录要从 Home 的安装表读");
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
  if (isPartitionConnection(db) || partitionHomeOf(db) !== undefined) throw new Error("分区的安装记录在 Home 的安装表里");
  let installs = homeless.get(db);
  if (!installs) {
    const file = (db as { readonly name?: unknown }).name;
    installs = openHomelessInstallStore(typeof file === "string" && file !== "" ? path.resolve(file) : undefined);
    homeless.set(db, installs);
  }
  return installs;
}

const ownInstallTable = new WeakMap<PluginRuntimeDatabase, boolean>();

/** Whether this connection is an install store itself (the Home's, a homeless one): it holds the install table, where a library holds none. */
function holdsInstallTable(db: PluginRuntimeDatabase): boolean {
  let holds = ownInstallTable.get(db);
  if (holds === undefined) {
    holds = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plugin_runtime_installs'").get() !== undefined;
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
