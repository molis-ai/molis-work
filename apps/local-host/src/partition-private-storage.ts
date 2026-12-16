import { SQLITE_BUSY_TIMEOUT_MS } from "@molis-ai/molis-work-storage";
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PluginManifest, PluginPrivateStorage, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL,
  SqlitePluginPrivateStorage,
  type PluginPrivateStorageDatabase,
} from "@molis-ai/molis-work-plugin-runtime";
import {
  createLibraryPool,
  isPathInsideRoot,
  openPartitionLibrary,
  openSqliteConnection,
  pluginLibraryFile,
  type LibraryPool,
  type PartitionLibrary,
  type SqliteDatabase,
} from "@molis-ai/molis-work-storage";

const IDLE_MS = 30_000;
const NOOP_STATEMENT = {
  get: () => undefined,
  run: () => ({ changes: 0 }),
  all: () => [],
};

function assertNotLink(file: string): void {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    throw new ActionError("actions.forbidden", "Plugin database is a symbolic link", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
}

function openStandalonePrivateLibrary(root: string, pluginUuid: string): SqliteDatabase {
  const file = pluginLibraryFile(root, pluginUuid);
  const directory = path.dirname(file);
  if (!isPathInsideRoot(root, directory)) {
    throw new ActionError("actions.forbidden", "Plugin database outside its directory", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!isPathInsideRoot(root, file)) {
    throw new ActionError("actions.forbidden", "Plugin database outside its directory", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  for (const suffix of ["", "-wal", "-shm"]) assertNotLink(file + suffix);
  const db = openSqliteConnection(file, { timeout: SQLITE_BUSY_TIMEOUT_MS });
  try {
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`);
    db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL);
    try { chmodSync(file, 0o600); } catch { /* Mode is best-effort on this volume. */ }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface PartitionPrivateStorageOptions {
  /** Home directory when running inside a Home (enables `C-11` space binding and `releaseHeldHomeSqlite` pool closure). */
  readonly homeDirectory: string | null;
  /** Partition root on disk (`<home>/projects/<id>`, `<home>/personal`, or standalone project dir), or `null` for `:memory:`. */
  readonly partitionRoot: string | null;
}

/**
 * Per-plugin private key/value storage (`SLIM-05`): keeps each plugin's `plugin_private_values` inside its own isolated
 * WAL library `<partitionRoot>/libraries/<plugin_uuid>.db`, never in the shared partition `molis-work.db`.
 *
 * Reads/deletes on a plugin whose library file does not yet exist return empty without creating any `.db` file.
 * All grant, input, and `C-09` (`assertPluginActionCurrent`) checks execute in `SqlitePluginPrivateStorage` before
 * the lazy database adapter touches disk.
 */
export class PartitionPrivateStorage {
  private readonly homeDirectory: string | null;
  private readonly partitionRoot: string | null;
  private readonly pool: LibraryPool<string, PartitionLibrary> | null;
  private readonly standalone = new Map<string, SqliteDatabase>();
  private readonly ephemeral = new Map<string, SqliteDatabase>();

  constructor(options: PartitionPrivateStorageOptions) {
    this.homeDirectory = options.homeDirectory;
    this.partitionRoot = options.partitionRoot ? resolveRoot(options.partitionRoot) : null;
    this.pool = this.homeDirectory !== null && this.partitionRoot !== null
      ? createLibraryPool<string, PartitionLibrary>({
        homeDirectory: this.homeDirectory,
        idleMs: IDLE_MS,
        open: pluginUuid => openPartitionLibrary({
          homeDirectory: this.homeDirectory!,
          partitionRoot: this.partitionRoot!,
          pluginUuid,
          initialize: db => db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL),
        }),
      })
      : null;
  }

  forPlugin(context: Omit<PluginStartContext, "services">, manifest: PluginManifest): PluginPrivateStorage {
    const pluginUuid = manifest.plugin_uuid;
    const adapter = this.lazyDatabaseFor(pluginUuid);
    return new SqlitePluginPrivateStorage(adapter).forPlugin(context, manifest);
  }

  /** Read-only listing of one plugin's private values without creating a missing `.db` file. */
  readInstallationData(installId: string): ReadonlyArray<{ item_key: string; item_value: string }> {
    return new SqlitePluginPrivateStorage(this.lazyDatabaseFor(installId)).readInstallationData(installId);
  }

  /** Called by the owning Host after a non-retaining uninstall or before reinstall; never creates a missing `.db` file. */
  deleteInstallationData(installId: string): void {
    const memoryDb = this.ephemeral.get(installId);
    if (memoryDb) {
      new SqlitePluginPrivateStorage(memoryDb).deleteInstallationData(installId);
      memoryDb.close();
      this.ephemeral.delete(installId);
    }
    if (this.partitionRoot === null || !isPluginUuid(installId)) return;
    this.closePlugin(installId);
    const file = pluginLibraryFile(this.partitionRoot, installId);
    for (const suffix of ["", "-wal", "-shm"]) assertNotLink(file + suffix);
    if (!existsSync(file)) return;
    if (this.pool) {
      const lease = this.pool.acquire(installId);
      try {
        new SqlitePluginPrivateStorage(lease.connection.writer).deleteInstallationData(installId);
      } finally {
        lease.release();
        this.pool.close(installId);
      }
      return;
    }
    const db = openStandalonePrivateLibrary(this.partitionRoot, installId);
    try {
      new SqlitePluginPrivateStorage(db).deleteInstallationData(installId);
    } finally {
      db.close();
    }
  }

  close(): void {
    this.pool?.closeAll();
    for (const db of this.standalone.values()) {
      if (db.open) db.close();
    }
    this.standalone.clear();
    for (const db of this.ephemeral.values()) {
      if (db.open) db.close();
    }
    this.ephemeral.clear();
  }

  private closePlugin(pluginUuid: string): void {
    this.pool?.close(pluginUuid);
    const db = this.standalone.get(pluginUuid);
    if (db) {
      if (db.open) db.close();
      this.standalone.delete(pluginUuid);
    }
  }

  private hasLibraryOnDisk(pluginUuid: string): boolean {
    if (this.partitionRoot === null || !isPluginUuid(pluginUuid)) return this.ephemeral.has(pluginUuid);
    if (this.standalone.has(pluginUuid)) return true;
    const file = pluginLibraryFile(this.partitionRoot, pluginUuid);
    return lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  }

  private withWriter<T>(pluginUuid: string, work: (db: PluginPrivateStorageDatabase) => T): T {
    if (this.partitionRoot === null || !isPluginUuid(pluginUuid)) {
      let db = this.ephemeral.get(pluginUuid);
      if (!db || !db.open) {
        db = openSqliteConnection(":memory:");
        db.exec(PLUGIN_PRIVATE_STORAGE_SCHEMA_SQL);
        this.ephemeral.set(pluginUuid, db);
      }
      return work(db);
    }
    if (this.pool) {
      const lease = this.pool.acquire(pluginUuid);
      try {
        return work(lease.connection.writer);
      } finally {
        lease.release();
      }
    }
    let db = this.standalone.get(pluginUuid);
    if (!db || !db.open) {
      db = openStandalonePrivateLibrary(this.partitionRoot, pluginUuid);
      this.standalone.set(pluginUuid, db);
    }
    return work(db);
  }

  private lazyDatabaseFor(pluginUuid: string): PluginPrivateStorageDatabase {
    const canSkipWhenAbsent = (sql: string): boolean => {
      const trimmed = sql.trimStart();
      return trimmed.startsWith("SELECT ") || trimmed.startsWith("DELETE ") || trimmed.startsWith("UPDATE ");
    };
    return {
      exec: sql => this.withWriter(pluginUuid, db => db.exec(sql)),
      prepare: sql => {
        if (canSkipWhenAbsent(sql) && !this.hasLibraryOnDisk(pluginUuid)) return NOOP_STATEMENT;
        return {
          get: (...parameters) => this.withWriter(pluginUuid, db => db.prepare(sql).get(...parameters as never[])),
          run: (...parameters) => this.withWriter(pluginUuid, db => db.prepare(sql).run(...parameters as never[])),
          all: (...parameters) => this.withWriter(pluginUuid, db => db.prepare(sql).all?.(...parameters as never[]) ?? []),
        };
      },
    };
  }
}

function resolveRoot(root: string): string {
  try { return realpathSync(root); }
  catch { return path.resolve(root); }
}

/** Convenience read-only reader for one plugin's private values in `<partitionRoot>/libraries/<installId>.db`; returns `[]` when absent. */
export function readPartitionPrivateValues(
  partitionRoot: string | null,
  installId: string,
  homeDirectory?: string,
): ReadonlyArray<{ item_key: string; item_value: string }> {
  const storage = new PartitionPrivateStorage({ homeDirectory: homeDirectory ?? null, partitionRoot });
  try { return storage.readInstallationData(installId); }
  finally { storage.close(); }
}
