import { AsyncLocalStorage } from "node:async_hooks";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersion } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { isPluginUuid, pluginLibraryPath } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { canonicalHomePath, isPathInsideRoot } from "./path-containment.js";
import { bindDatabaseSpace, ensureStorageSpace } from "./space.js";
import { SQLITE_BUSY_TIMEOUT_MS } from "./sqlite-connection.js";
import { assertSafeSqlitePath, narrowSqliteSidecarsOwnerOnly, prepareOwnerOnlySqliteFile } from "./sqlite-owner-boundary.js";
import { sqliteTableExists } from "@molis-ai/molis-work-plugin-sdk";


/**
 * `<root>/libraries/<plugin_uuid>.db`: the one place a plugin library's file is resolved, for a partition and for the Home alike. The name is
 * the plugin's UUID and nothing else, so a library is owned by its file name and no two plugins can share one; the path is built by contracts'
 * `pluginLibraryPath` and checked to stay inside `root` (C-03).
 */
export function pluginLibraryFile(root: string, pluginUuid: string): string {
  if (!isPluginUuid(pluginUuid)) {
    throw new ActionError("actions.input_invalid", "Plugin library name requires a plugin UUID", { kind: "invalid", text_key: "common.error.invalid" });
  }
  const file = join(root, pluginLibraryPath(pluginUuid));
  assertInsidePartition(root, file);
  return file;
}

export interface PartitionLibraryOpenInput {
  /** The Home directory whose storage space the library is bound to, or `null` for a Home-free standalone project. */
  readonly homeDirectory: string | null;
  readonly partitionRoot: string;
  /** The plugin whose library this is; its UUID is the file's name. */
  readonly pluginUuid: string;
  /** Idempotent schema setup, such as `CREATE TABLE IF NOT EXISTS`; there is no version, baseline or diff step. */
  readonly initialize?: (db: DatabaseSync) => void;
}

export interface PartitionLibrary {
  readonly writer: DatabaseSync;
  readonly reader: DatabaseSync;
  /** Closes the reader and the writer; closing again does nothing. */
  close(): void;
}

function assertInsidePartition(partitionRoot: string, target: string): void {
  if (!isPathInsideRoot(partitionRoot, target)) {
    throw new ActionError("actions.forbidden", "Plugin library path escapes its directory", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
}

/**
 * Opens one partition library: a WAL writer (`synchronous=NORMAL`, defensive when the runtime has it) and a read-only reader, bound to the
 * Home's storage space. The path is checked inside the partition root before the directory is made and again after, so a link swapped in
 * under the partition cannot lead the library elsewhere.
 */
export function openPartitionLibrary(input: PartitionLibraryOpenInput): PartitionLibrary {
  // The partition must already exist: a removed or revoked partition is never recreated by opening one of its libraries (C-09).
  if (!statSync(input.partitionRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "Plugin library partition missing", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  return openLibraryFile(input.homeDirectory, input.partitionRoot, pluginLibraryFile(input.partitionRoot, input.pluginUuid), input.initialize);
}

/**
 * Opens the library `file` under `root` (a partition, or the Home for its own `home.db`) the same way for every caller: the directory and the
 * file are checked inside `root` before and after the directory is made, and neither the file nor its `-wal`/`-shm` may be a link (C-03).
 */
export function openLibraryFile(homeDirectory: string | null, root: string, file: string, initialize?: (db: DatabaseSync) => void): PartitionLibrary {
  assertSafeSqlitePath(root, file, { createDirectory: true });
  const space = homeDirectory !== null ? ensureStorageSpace(homeDirectory) : null;
  prepareOwnerOnlySqliteFile(file);
  const writer = new DatabaseSync(file);
  let reader: DatabaseSync | undefined;
  try {
    (writer as DatabaseSync & { enableDefensive?: (active: boolean) => void }).enableDefensive?.(true);
    writer.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
    // Bound before anything else is written: a file from another Home's space is refused before WAL or the caller's tables touch it.
    if (space !== null) bindDatabaseSpace(writer, space);
    const currentMode = String((writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase();
    if (currentMode !== "wal") writer.exec("PRAGMA journal_mode = WAL;");
    writer.exec("PRAGMA synchronous = NORMAL;");
    initialize?.(writer);
    reader = new DatabaseSync(file, { readOnly: true });
    reader.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (error) {
    try { reader?.close(); } catch { /* Already failing. */ }
    writer.close();
    throw error;
  } finally {
    narrowSqliteSidecarsOwnerOnly(file);
  }
  const opened = reader;
  let closed = false;
  return {
    writer,
    reader: opened,
    close() {
      if (closed) return;
      closed = true;
      try { opened.close(); } finally { writer.close(); }
    },
  };
}

export interface LibraryLease<C> {
  readonly connection: C;
  /** Gives the lease back; giving it back again does nothing. */
  release(): void;
}

export interface LibraryPoolOptions<K extends string, C extends { close(): void }> {
  /**
   * The Home whose libraries the pool holds. `releaseHeldHomeSqlite(home)` closes the pool's connections along with the Home's held stores,
   * so a restore swap or a revocation (C-09) never leaves one of them open on the old file.
   */
  readonly homeDirectory: string;
  /** Opens one key's connection; called lazily, at most once while the connection stays open. Optional when callers pass `open` to `acquire`. */
  readonly open?: (key: K) => C;
  /** How long a connection with no lease stays open before it is closed. */
  readonly idleMs: number;
  /** Told when closing a connection fails; closing never throws out of a timer. */
  readonly onError?: (key: K, error: unknown) => void;
}

export interface LibraryPool<K extends string, C extends { close(): void }> {
  acquire(key: K, open?: (key: K) => C): LibraryLease<C>;
  with<T>(key: K, work: (connection: C) => T): T;
  /** How many connections are open right now. */
  openCount(): number;
  /** Closes one key's connection now, even with leases outstanding; a later acquire reopens it. */
  close(key: K): void;
  /** Closes every connection and clears every timer now; a later acquire reopens. */
  closeAll(): void;
  /**
   * Ends the pool: closes every connection and drops it from its Home's registry, so a pool made per partition or per activation does
   * not pile up. A later acquire throws instead of opening a connection `releaseHeldHomeSqlite` would no longer reach.
   */
  dispose(): void;
}

/** Every pool this process made and has not disposed, by the canonical path of its Home. */
const homePools = new Map<string, Set<{ closeAll(): void }>>();

/** Closes every pooled connection of the Home now; each pool reopens on its next acquire. Called by `releaseHeldHomeSqlite`. */
export function closeHomeLibraryPools(home: string): void {
  for (const key of new Set([resolve(home), canonicalHomePath(home)])) for (const pool of homePools.get(key) ?? []) pool.closeAll();
}

/** Outside every call: a timer keeps the call it was set in alive for as long as it waits, and a stopped plugin with it (BL-359). */
const outsideCalls = AsyncLocalStorage.snapshot();

interface Entry<C> {
  readonly connection: C;
  leases: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * One shared connection per key, opened on first use and closed after `idleMs` with no lease. There is no cap on connections and no other
 * limit: the pool only keeps idle handles from piling up.
 */
export function createLibraryPool<K extends string, C extends { close(): void }>(options: LibraryPoolOptions<K, C>): LibraryPool<K, C> {
  const entries = new Map<K, Entry<C>>();
  const home = canonicalHomePath(options.homeDirectory);
  let disposed = false;
  // Node timers hold a signed 32-bit delay; a larger or non-finite value would fire at once, so it is clamped (a physical limit, not a policy).
  const idleMs = Number.isFinite(options.idleMs) ? Math.min(Math.max(0, options.idleMs), MAX_TIMER_MS) : MAX_TIMER_MS;

  const closeEntry = (key: K, entry: Entry<C>): void => {
    if (entries.get(key) === entry) entries.delete(key);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    entry.timer = undefined;
    try {
      entry.connection.close();
    } catch (error) {
      options.onError?.(key, error);
    }
  };

  const scheduleIdleClose = (key: K, entry: Entry<C>): void => {
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    const timer = outsideCalls(() => setTimeout(() => {
      entry.timer = undefined;
      if (entry.leases === 0 && entries.get(key) === entry) closeEntry(key, entry);
    }, idleMs));
    timer.unref();
    entry.timer = timer;
  };

  const acquire = (key: K, open?: (key: K) => C): LibraryLease<C> => {
    if (disposed) throw new Error("This library pool was disposed; make a new one.");
    let entry = entries.get(key);
    if (entry === undefined) {
      const opener = open ?? options.open;
      if (!opener) throw new Error("No open callback provided for library pool acquire.");
      entry = { connection: opener(key), leases: 0, timer: undefined };
      entries.set(key, entry);
    }
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    entry.leases += 1;
    const held = entry;
    let released = false;
    return {
      connection: held.connection,
      release() {
        if (released) return;
        released = true;
        held.leases -= 1;
        if (held.leases === 0 && entries.get(key) === held) scheduleIdleClose(key, held);
      },
    };
  };

  const pool: LibraryPool<K, C> = {
    acquire,
    with<T>(key: K, work: (connection: C) => T): T {
      const lease = acquire(key);
      try {
        const result = work(lease.connection);
        const then = (result as { then?: unknown } | null)?.then;
        if (typeof then === "function") {
          const settle = () => lease.release();
          then.call(result, settle, settle);
        } else {
          lease.release();
        }
        return result;
      } catch (error) {
        lease.release();
        throw error;
      }
    },
    openCount: () => entries.size,
    close(key: K) {
      const entry = entries.get(key);
      if (entry !== undefined) closeEntry(key, entry);
    },
    closeAll() {
      for (const [key, entry] of [...entries]) closeEntry(key, entry);
    },
    dispose() {
      disposed = true;
      pool.closeAll();
      const registered = homePools.get(home);
      registered?.delete(pool);
      if (registered?.size === 0) homePools.delete(home);
    },
  };
  homePools.set(home, (homePools.get(home) ?? new Set()).add(pool));
  return pool;
}

/** What runs once a library's transaction has committed; `once` keeps a single copy of the same function. */
export type AfterCommit = (effect: () => void, once?: boolean) => void;

/**
 * What a transaction body is handed: before-commit and after-commit effects, and savepoints that drop the effects they registered when
 * rolled back.
 */
export interface LibraryTransactionHooks {
  /**
   * Runs after `check` and right before `COMMIT`, in the order registered, still inside the transaction: one that throws rolls the
   * transaction back. For the host's own bookkeeping that must be on disk before the library's write is (a derived index's dirty mark);
   * the host never hands it to a plugin.
   */
  readonly beforeCommit: AfterCommit;
  readonly afterCommit: AfterCommit;
  /** A savepoint around a synchronous `body`: rolled back (with its effects) when `keep` is false or when it throws. */
  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T;
}

/** The one connection a library's transaction runs on. */
export interface LibraryCommitConnection {
  exec(sql: string): unknown;
  /** Whether the connection is still inside the transaction; SQLite rolls some failures back by itself (SQLITE_FULL, IOERR, NOMEM). */
  inTransaction(): boolean;
}

export interface LibraryTransactionOptions {
  /** Asked after a savepoint's body and before `COMMIT`: whatever made the transaction allowed must still hold. */
  readonly check?: () => void;
  /** Told when a `ROLLBACK` itself fails; the original error is still the one thrown. */
  readonly rollbackFailed?: (error: unknown) => void;
  /** Runs once the transaction is over, committed or not, before anything after the commit. */
  readonly ended?: () => void;
  /** Runs right after `COMMIT`, before the after-commit effects; if it throws, the effects do not run. */
  readonly committed?: () => void;
}

/** What a library transaction's body may hand back: anything but a promise. */
export type LibraryTransactionResult<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * The one place a library's write transaction begins, commits and rolls back: `BEGIN IMMEDIATE`, the synchronous `body`, `COMMIT`; on a throw or
 * a body that returns a promise, `ROLLBACK`. Effects registered with `beforeCommit` run after `check` and before `COMMIT` (a throw rolls back);
 * those registered with `afterCommit` run only after `COMMIT` succeeded, in the order registered; a rollback drops them all and a rolled-back
 * savepoint drops those registered inside it. Hooks used once the transaction is over are refused.
 * The type refuses a body that returns a promise; one that gets through anyway is refused when it returns. An effect that throws stops
 * the ones after it and reaches the caller as is, with the library already committed.
 */
export function runLibraryTransaction<T>(connection: LibraryCommitConnection, body: (hooks: LibraryTransactionHooks) => LibraryTransactionResult<T>,
  options: LibraryTransactionOptions = {}): T {
  const before: Array<() => void> = [], effects: Array<() => void> = [];
  let open = true, savepoints = 0;
  const register = (list: Array<() => void>) => (effect: () => void, once?: boolean) => {
    live();
    if (!once || !list.includes(effect)) list.push(effect);
  };
  const live = () => {
    if (!open) throw new ActionError("actions.forbidden", "Transaction has ended", { text_key: "common.error.forbidden" });
  };
  const rollBack = (sql: string) => {
    try { if (connection.inTransaction()) connection.exec(sql); }
    catch (error) { options.rollbackFailed?.(error); }
  };
  const hooks: LibraryTransactionHooks = Object.freeze({
    beforeCommit: register(before),
    afterCommit: register(effects),
    savepoint<V>(savepointBody: () => { readonly keep: boolean; readonly value: V }): V {
      live();
      // The point's name is the primitive's: nothing a caller passes reaches the SQL text.
      const name = `library_savepoint_${++savepoints}`, beforeMark = before.length, mark = effects.length;
      connection.exec(`SAVEPOINT ${name}`);
      const undo = () => {
        before.length = beforeMark;
        effects.length = mark;
        connection.exec(`ROLLBACK TO ${name}`);
      };
      try {
        const result = savepointBody();
        requireSynchronous(result, "Savepoint callback must be synchronous");
        const { keep, value } = result;
        options.check?.();
        if (!keep) undo();
        connection.exec(`RELEASE ${name}`);
        return value;
      } catch (error) {
        try {
          if (connection.inTransaction()) {
            undo();
            connection.exec(`RELEASE ${name}`);
          }
        } catch (rollbackError) { options.rollbackFailed?.(rollbackError); }
        throw error;
      }
    },
  });
  // Outside the `try`: a connection already in someone else's transaction refuses this one and is not rolled back for it.
  connection.exec("BEGIN IMMEDIATE");
  let result: T;
  try {
    result = body(hooks) as T;
    requireSynchronous(result, "Transaction callback must be synchronous");
    options.check?.();
    for (const effect of before) effect();
    connection.exec("COMMIT");
  } catch (error) {
    rollBack("ROLLBACK");
    throw error;
  } finally {
    open = false;
    options.ended?.();
  }
  options.committed?.();
  for (const effect of effects) effect();
  return result;
}

/**
 * The platform's record of an owner's fixed versions, kept inside the owner's own partition library (batch 111, publish-and-reference §2):
 * the bytes are in the Home's asset store, this says which object and which ordinal each version is. The plugin's own SQL never reaches it
 * (it is not one of the plugin's business tables), so a plugin can neither forge a version nor rewrite an old one; the Host writes it for
 * the plugin through `services.fixedVersions`. The object's own row is never touched by a pin.
 */
export const FIXED_VERSIONS_TABLE = "molis_fixed_versions";

export const FIXED_VERSIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS ${FIXED_VERSIONS_TABLE} (
  version_uuid TEXT PRIMARY KEY,
  object_kind TEXT NOT NULL,
  object_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  source_revision TEXT,
  artifact_type_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  title TEXT NOT NULL,
  media_type TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  fixed_at TEXT NOT NULL,
  fixed_by TEXT NOT NULL,
  withdrawn_at TEXT,
  local_refs_json TEXT
);
CREATE INDEX IF NOT EXISTS ${FIXED_VERSIONS_TABLE}_object ON ${FIXED_VERSIONS_TABLE}(object_kind, object_id, ordinal DESC, version_uuid);
`;

/** What the record needs of a connection: the plugin library's own, never handed to the plugin. */
export interface FixedVersionsDatabase {
  prepare(sql: string): {
    run(...parameters: unknown[]): unknown;
    get(...parameters: unknown[]): Record<string, unknown> | undefined;
    all(...parameters: unknown[]): Record<string, unknown>[];
  };
}

const FIXED_VERSION_COLUMNS = "version_uuid, object_kind, object_id, ordinal, source_revision, artifact_type_id, schema_version, title, media_type, sha256, size, fixed_at, fixed_by, withdrawn_at, local_refs_json";

export function fixedVersionOf(row: Record<string, unknown>): PluginFixedVersion {
  return {
    version_uuid: String(row.version_uuid), object_kind: String(row.object_kind), object_id: String(row.object_id), ordinal: Number(row.ordinal),
    source_revision: row.source_revision === null || row.source_revision === undefined ? null : String(row.source_revision),
    artifact_type_id: String(row.artifact_type_id), schema_version: Number(row.schema_version), title: String(row.title),
    media_type: String(row.media_type), sha256: String(row.sha256), size: Number(row.size), fixed_at: String(row.fixed_at), fixed_by: String(row.fixed_by),
    local_refs_json: row.local_refs_json == null ? null : String(row.local_refs_json),
    withdrawn_at: row.withdrawn_at === null || row.withdrawn_at === undefined ? null : String(row.withdrawn_at),
  };
}

/** Whether `molis_fixed_versions` exists in this library. */
export function hasFixedVersionsTable(db: { prepare(sql: string): { get(...parameters: string[]): unknown } }): boolean {
  return sqliteTableExists(db, FIXED_VERSIONS_TABLE);
}

export function fixedVersionRows(db: FixedVersionsDatabase) {
  return {
    get(versionUuid: string): PluginFixedVersion | null {
      const row = db.prepare(`SELECT ${FIXED_VERSION_COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid = ?`).get(versionUuid);
      return row ? fixedVersionOf(row) : null;
    },
    list(objectKind: string, objectId: string): PluginFixedVersion[] {
      return db.prepare(`SELECT ${FIXED_VERSION_COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ? ORDER BY ordinal DESC, version_uuid`)
        .all(objectKind, objectId).map(fixedVersionOf);
    },
    /** The newest version left unwithdrawn: a pin with the same digest answers it instead of keeping the same bytes twice. */
    newestOpen(objectKind: string, objectId: string): PluginFixedVersion | null {
      const row = db.prepare(`SELECT ${FIXED_VERSION_COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ? AND withdrawn_at IS NULL
        ORDER BY ordinal DESC, fixed_at DESC, version_uuid DESC LIMIT 1`).get(objectKind, objectId);
      return row ? fixedVersionOf(row) : null;
    },
    nextOrdinal(objectKind: string, objectId: string): number {
      const row = db.prepare(`SELECT COALESCE(MAX(ordinal), 0) AS ordinal FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ?`).get(objectKind, objectId);
      return Number(row?.ordinal ?? 0) + 1;
    },
    insert(version: PluginFixedVersion): void {
      db.prepare(`INSERT INTO ${FIXED_VERSIONS_TABLE} (${FIXED_VERSION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        version.version_uuid, version.object_kind, version.object_id, version.ordinal, version.source_revision, version.artifact_type_id,
        version.schema_version, version.title, version.media_type, version.sha256, version.size, version.fixed_at, version.fixed_by, version.withdrawn_at, version.local_refs_json);
    },
    /** Remove one or more fixed versions (when an object and its kept versions move to another partition). */
    remove(versionUuids: string | readonly string[]): void {
      const list = typeof versionUuids === "string" ? [versionUuids] : versionUuids;
      if (list.length === 0) return;
      const statement = db.prepare(`DELETE FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid = ?`);
      for (const versionUuid of list) statement.run(versionUuid);
    },
    /** Record the first local withdrawal timestamp; subsequent calls leave the initial withdrawal timestamp intact. */
    withdrawFirst(versionUuid: string, withdrawnAt: string): void {
      db.prepare(`UPDATE ${FIXED_VERSIONS_TABLE} SET withdrawn_at = ? WHERE version_uuid = ? AND withdrawn_at IS NULL`).run(withdrawnAt, versionUuid);
    },
    /** Monotonically advance `withdrawn_at` during replica convergence without ever reopening or backdating a withdrawal. */
    mergeWithdrawnAt(versionUuid: string, withdrawnAt: string): void {
      db.prepare(`UPDATE ${FIXED_VERSIONS_TABLE} SET withdrawn_at = ? WHERE version_uuid = ? AND (withdrawn_at IS NULL OR withdrawn_at < ?)`).run(withdrawnAt, versionUuid, withdrawnAt);
    },
    /**
     * Numbers an object's versions by when they were fixed, then by UUID, after versions fixed apart came together (another device's, or ones
     * that followed the object later than a new pin). Every device reaches the same numbers. Answers the versions whose number changed.
     */
    renumber(objectKind: string, objectId: string): string[] {
      return db.prepare(`WITH ranked AS (
        SELECT version_uuid, row_number() OVER (ORDER BY fixed_at, version_uuid) AS position FROM ${FIXED_VERSIONS_TABLE} WHERE object_kind = ? AND object_id = ?
      ) UPDATE ${FIXED_VERSIONS_TABLE} AS v SET ordinal = ranked.position FROM ranked
        WHERE v.version_uuid = ranked.version_uuid AND v.ordinal <> ranked.position RETURNING version_uuid`).all(objectKind, objectId).map(row => String(row.version_uuid));
    },
    /** All versions in a stable order, a page at a time: what the 成果库 rebuilds its index from. */
    page(after: string | null, limit: number): PluginFixedVersion[] {
      return db.prepare(`SELECT ${FIXED_VERSION_COLUMNS} FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid > ? ORDER BY version_uuid LIMIT ?`)
        .all(after ?? "", limit).map(fixedVersionOf);
    },
  };
}
