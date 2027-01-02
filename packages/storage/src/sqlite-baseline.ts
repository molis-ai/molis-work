import { closeSync, constants, existsSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { ActionError, errorMessage } from "@molis-ai/molis-work-contracts/platform/actions";
import { rollbackPreservingError } from "@molis-ai/molis-work-plugin-sdk";
import { resetSecretStoreCache } from "./adapters/file-secret-store.js";
import { closeHomeLibraryPools } from "./partition-library.js";
import { canonicalHomePath } from "./path-containment.js";
import { bindDatabaseSpace, ensureStorageSpace, readDatabaseSpace, readStorageSpace } from "./space.js";
import {
  describeSqliteSchema,
  runImmediateTransaction,
  SQLITE_BUSY_TIMEOUT_MS,
  sqliteCreations,
  sqliteStoreLabel,
  storageErrors,
  type SqliteBaselineDatabase,
  type SqliteSchemaShape,
} from "./sqlite-connection.js";
import {
  assertNotSymbolicLink,
  assertSafeSqlitePath,
  narrowSqliteSidecarsOwnerOnly,
  prepareOwnerOnlySqliteFile,
  SQLITE_SIDECAR_SUFFIXES,
  statExistingSafeSqliteFile,
} from "./sqlite-owner-boundary.js";

/** The store's library file: `<home>/<store>/<store>.db`. */
export function homeSqlitePath(homeDirectory: string, storeName: string): string {
  return join(homeDirectory, storeName, `${storeName}.db`);
}

/** What a file is right now, for telling whether it was written since. `database`: without its ctime, which moves when SQLite applies the file's mode again. */
export function fileStamp(path: string, database = false): string {
  const file = statSync(path, { bigint: true, throwIfNoEntry: false });
  return file ? [file.dev, file.ino, file.mode, file.uid, file.gid, file.size, database ? "" : file.ctimeNs, file.mtimeNs].join("/") : "-";
}

/** As `fileStamp`, for a database with its journals: it moves with every commit, whichever process made it, and nothing is opened. */
export const databaseStamp = (path: string): readonly string[] => [path, ...["", "-wal", "-journal"].map(suffix => fileStamp(path + suffix, true))];

export interface HomeSqliteOpenOptions {
  /** Busy lock wait timeout in milliseconds; applied before any DDL, space binding, or journal mode change. Defaults to 5000. */
  readonly busyTimeoutMs?: number;
  /** Enforce foreign key constraints on this connection. Defaults to true. */
  readonly foreignKeys?: boolean;
  /**
   * Journal mode to apply after space ownership binding:
   * - `"preserve"` (default): do not mutate an existing database's journal mode;
   * - `"wal"`: enable WAL mode;
   * - `"delete"`: pin rollback journal mode (defaults `synchronous` to `"EXTRA"` unless overridden).
   */
  readonly journalMode?: "wal" | "delete" | "preserve";
  /** Synchronous durability mode. Defaults to `"EXTRA"` when `journalMode === "delete"`, else `"FULL"`. */
  readonly synchronous?: "OFF" | "NORMAL" | "FULL" | "EXTRA";
  /** Enable SQLite defensive mode when supported by the runtime. Defaults to true. */
  readonly defensive?: boolean;
}

export function openHomeSqliteDatabase(
  homeDirectory: string,
  storeName: string,
  initialize?: (db: DatabaseSync) => void,
  options: HomeSqliteOpenOptions = {},
): DatabaseSync {
  const dbPath = homeSqlitePath(homeDirectory, storeName);
  assertSafeSqlitePath(homeDirectory, dbPath, { createDirectory: true });
  prepareOwnerOnlySqliteFile(dbPath);
  const busyTimeoutMs = Math.max(0, Math.trunc(options.busyTimeoutMs ?? SQLITE_BUSY_TIMEOUT_MS));
  const db = new DatabaseSync(dbPath);
  try {
    if (options.defensive !== false) {
      (db as DatabaseSync & { enableDefensive?: (active: boolean) => void }).enableDefensive?.(true);
    }
    const synchronous = options.synchronous ?? (options.journalMode === "delete" ? "EXTRA" : "FULL");
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    db.exec(`PRAGMA foreign_keys = ${options.foreignKeys === false ? "OFF" : "ON"};`);
    db.exec(`PRAGMA synchronous = ${synchronous};`);
    const space = ensureStorageSpace(homeDirectory);
    // C-11: refuse foreign-space databases BEFORE running initialize DDL so zero bytes are mutated.
    if (readDatabaseSpace(db) !== null) bindDatabaseSpace(db, space);
    initialize?.(db);
    bindDatabaseSpace(db, space);
    if (options.journalMode === "wal") {
      const currentMode = String((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase();
      if (currentMode !== "wal") db.exec("PRAGMA journal_mode = WAL;");
    } else if (options.journalMode === "delete") {
      const currentMode = String((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase();
      if (currentMode !== "delete") db.exec("PRAGMA journal_mode = DELETE;");
    }
  } catch (error) {
    db.close();
    throw error;
  } finally {
    narrowSqliteSidecarsOwnerOnly(dbPath);
  }
  return db;
}

/**
 * A connection to a library file by its path, opened as given: no directory is made, no baseline applied and no file mode set.
 * - `readOnly: true`: a missing file is an error and nothing is created.
 * - Otherwise the connection can write, and a missing file is created as an empty library (SQLite's default). A caller that must not
 *   create one checks first: the sandbox statement engine (PG-017 BL-490) opens its read-only connection before the writer, so a missing
 *   file fails there; a `file:` URL with `mode=rw` also refuses to create.
 * - `waitForLock`: waits as long as any other Home connection does when another connection is writing, instead of failing at once.
 */
export function openHomeSqliteFile(path: string, options: { readOnly?: boolean; waitForLock?: boolean } = {}): DatabaseSync {
  return new DatabaseSync(path, { readOnly: options.readOnly === true, ...(options.waitForLock ? { timeout: SQLITE_BUSY_TIMEOUT_MS } : {}) });
}

/** A second connection for query services. SQLite itself rejects writes and does not create missing files. */
export function openReadOnlyHomeSqlite(homeDirectory: string, storeName: string): DatabaseSync {
  const dbPath = homeSqlitePath(homeDirectory, storeName);
  assertSafeSqlitePath(homeDirectory, dbPath);
  let fd: number | undefined;
  try {
    fd = openSync(dbPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) {
      throw new ActionError("actions.forbidden", "Storage target is not a regular file", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ELOOP") {
      throw new ActionError("actions.forbidden", "Storage file is a link", { kind: "forbidden", text_key: "workbench.storage.error.linked-file" });
    }
    if (code !== "ENOENT") throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return new DatabaseSync(dbPath, { readOnly: true });
}

export interface SqliteBaseline {
  /** Informational schema version kept in `PRAGMA user_version` for new files (never used for hard open refusals under Decision 70). */
  readonly version: number;
  /** The current schema's complete creation statements. */
  readonly schema: string;
}

/** Rewrites plain `CREATE TABLE/INDEX/TRIGGER/VIEW` DDL into idempotent `IF NOT EXISTS` form. */
export function idempotentSqliteSchema(schema: string): string {
  let result = "", start = 0;
  for (const { insertAt } of sqliteCreations(schema).objects) {
    if (insertAt === undefined) continue;
    result += schema.slice(start, insertAt) + "IF NOT EXISTS ";
    start = insertAt;
  }
  return result + schema.slice(start);
}

const declaredObjectsCache = new Map<string, readonly string[]>();

function declaredSqliteObjectNames(schema: string): readonly string[] {
  const cached = declaredObjectsCache.get(schema);
  if (cached) return cached;
  const list = [...new Set(sqliteCreations(schema).objects.map(object => object.name))];
  if (declaredObjectsCache.size > 512) declaredObjectsCache.clear();
  declaredObjectsCache.set(schema, list);
  return list;
}

function baselineAlreadyApplied(db: SqliteBaselineDatabase, schema: string): boolean {
  const current = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (current === 0) return false;
  const declared = declaredSqliteObjectNames(schema);
  if (declared.length === 0) return false;
  const existing = new Set(
    (db.prepare("SELECT lower(name) AS name FROM sqlite_master WHERE sql IS NOT NULL").all() as Array<{ name: string }>)
      .map(row => row.name),
  );
  return declared.every(name => existing.has(name));
}

/**
 * Applies `baseline.schema` idempotently (`CREATE ... IF NOT EXISTS`) inside one immediate transaction.
 * Under Decision 70 (`SLIM-05` / `SLIM-14`), there is no runtime `user_version` refusal or `:memory:` shape diff on open.
 * Skips the write transaction when `user_version > 0` and every declared object already exists (so concurrent/nested opens never take an unnecessary write lock).
 */
export function applySqliteBaseline(db: SqliteBaselineDatabase, _path: string, baseline: SqliteBaseline): void {
  if (!Number.isInteger(baseline.version) || baseline.version < 1) throw new Error("Baseline version must be a positive integer");
  if (baselineAlreadyApplied(db, baseline.schema)) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(idempotentSqliteSchema(baseline.schema));
    const current = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (current === 0) db.exec(`PRAGMA user_version = ${baseline.version}`);
    db.exec("COMMIT");
  } catch (error) {
    rollbackPreservingError(error, () => db.exec("ROLLBACK"));
    throw error;
  }
}

/** Opens a Home SQLite store in WAL + synchronous=NORMAL mode, applying `baseline.schema` idempotently and binding space ownership (`C-11`). */
export function openBaselineHomeSqlite(homeDirectory: string, storeName: string, baseline: SqliteBaseline): DatabaseSync {
  const path = homeSqlitePath(homeDirectory, storeName);
  return openHomeSqliteDatabase(
    homeDirectory,
    storeName,
    db => {
      applySqliteBaseline(db, path, baseline);
    },
    { journalMode: "wal", synchronous: "NORMAL" },
  );
}

/** Pure space ownership check (`C-11`): refuses foreign or missing space bindings without mutating the file. */
export function assertExistingHomeSpace(db: SqliteBaselineDatabase, path: string, home?: string, allowUnbound = false): void {
  const expected = home === undefined ? null : readStorageSpace(home), actual = readDatabaseSpace(db);
  if (allowUnbound && actual === null) return;
  if (!expected || !actual || JSON.stringify(expected) !== JSON.stringify(actual)) {
    throw storageErrors.space_ownership_mismatch("Missing or mismatched store space binding", { key: "workbench.storage.error.space-mismatch" }, { path: sqliteStoreLabel(path, home) });
  }
}

const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "ascii");

/** A cleanly closed WAL store would gain `-wal`/`-shm` sidecars if opened normally and refused; pre-check it with `immutable=1`. */
function isClosedWalStore(path: string): boolean {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) assertNotSymbolicLink(path + suffix);
  if (["-wal", "-shm", "-journal"].some(suffix => existsSync(path + suffix))) return false;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!fstatSync(fd).isFile()) {
      throw new ActionError("actions.forbidden", "Storage target is not a regular file", { kind: "forbidden", text_key: "common.error.forbidden" });
    }
    const header = Buffer.alloc(20);
    const bytes = readSync(fd, header, 0, 20, 0);
    return bytes === 20 && header.subarray(0, 16).equals(SQLITE_HEADER_MAGIC) && (header[18] === 2 || header[19] === 2);
  } catch (error) {
    if (error instanceof ActionError) throw error;
    if ((error as NodeJS.ErrnoException | null)?.code === "ELOOP") {
      throw new ActionError("actions.forbidden", "Storage file is a link", { kind: "forbidden", text_key: "workbench.storage.error.linked-file" });
    }
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Pre-checks `C-11` space ownership via `immutable=1` on a cleanly closed WAL file so refusals leave zero `-wal`/`-shm` sidecars on disk. */
export function assertExistingHomeSpacePreflight(path: string, home?: string, allowUnbound = false): void {
  if (!isClosedWalStore(path)) return;
  const uri = pathToFileURL(path);
  uri.searchParams.set("immutable", "1");
  const db = new DatabaseSync(uri, { readOnly: true });
  try {
    assertExistingHomeSpace(db, path, home, allowUnbound);
  } finally {
    db.close();
  }
}

/** Opens an existing Home SQLite store read-only (`C-11` checked); returns `undefined` if missing or empty without creating files. */
export function openExistingHomeSqlite(home: string, storeName: string, options?: { allowUnbound?: boolean }): DatabaseSync | undefined {
  const path = homeSqlitePath(home, storeName);
  if (!statExistingSafeSqliteFile(home, path)) return undefined;
  const allowUnbound = options?.allowUnbound === true;
  assertExistingHomeSpacePreflight(path, home, allowUnbound);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assertExistingHomeSpace(db, path, home, allowUnbound);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Opens an existing Home SQLite store read-only (`C-11` checked); returns `undefined` if missing or empty without creating files. */
export function openExistingBaselineHomeSqlite(home: string, storeName: string, _baseline: SqliteBaseline, options?: { allowUnbound?: boolean }): DatabaseSync | undefined {
  return openExistingHomeSqlite(home, storeName, options);
}

export interface SqliteSchemaObject { type: string; name: string; table: string; automatic: boolean }

export function listSqliteObjects(db: SqliteBaselineDatabase): SqliteSchemaObject[] {
  return (db.prepare("SELECT type, name, tbl_name AS \"table\", sql IS NULL AS automatic FROM sqlite_master ORDER BY type, name").all() as
    Array<{ type: string; name: string; table: string; automatic: number }>)
    .map(row => ({ type: row.type, name: row.name, table: row.table, automatic: Boolean(row.automatic) }));
}

/** Describe DDL creation statements offline (used for sync trigger compilation & export table lists; never called on database open). */
export function describeSqliteBaseline(baseline: SqliteBaseline): SqliteSchemaShape {
  return tryOut(baseline.schema, describeSqliteSchema);
}

/** A table, index or trigger with the statement that made it, as SQLite keeps it. */
export interface SqliteDeclaredObject { readonly type: string; readonly name: string; readonly table: string; readonly sql: string }

/** Everything the creation statements declare, read the same way; an index that comes with a key has no statement and is left out. */
export function declaredSqliteObjects(schema: string): readonly SqliteDeclaredObject[] {
  return tryOut(schema, db => db.prepare("SELECT type, name, tbl_name AS \"table\", sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name").all()
    .map(row => ({ type: String(row.type), name: String(row.name), table: String(row.table), sql: String(row.sql) })));
}

function tryOut<T>(schema: string, read: (db: DatabaseSync) => T): T {
  const reference = new DatabaseSync(":memory:");
  try {
    reference.exec(schema);
    return read(reference);
  } finally { reference.close(); }
}

interface Held {
  readonly db: DatabaseSync;
  readonly dev: number;
  readonly ino: number;
  readonly data: number;
  readonly schema: number;
  readonly space: string;
  readonly stamp: string;
  readonly unbound: boolean;
  readonly prepared: WeakSet<(db: DatabaseSync) => void>;
  readonly baselines: WeakSet<SqliteBaseline>;
}
interface HeldSlots { readonly homeRoot: string; readonly rawRoot: string; readonly file: string; ro?: Held; rw?: Held }

const held = new Map<string, HeldSlots>();
let nextSlotGeneration = 0;

const versions = (db: DatabaseSync) => ({
  data: Number((db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version),
  schema: Number((db.prepare("PRAGMA schema_version").get() as { schema_version: number }).schema_version),
});
const identity = (file: string) => { const s = statSync(file, { throwIfNoEntry: false }); return s && s.size > 0 ? { dev: s.dev, ino: s.ino } : undefined; };
function spaceFileIdentity(home: string): string {
  const s = statSync(join(home, "storage-space.json"), { throwIfNoEntry: false });
  return s ? `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}` : "absent";
}
const closeHeld = (entry: Held | undefined) => { if (entry?.db.isOpen) entry.db.close(); };
function dropSlot(slots: HeldSlots, kind: "ro" | "rw"): void {
  const current = slots[kind];
  if (!current) return;
  slots[kind] = undefined;
  closeHeld(current);
  if (!slots.ro && !slots.rw) held.delete(slots.file);
}
function sameFile(file: string, homeRoot: string, current: Held): boolean {
  if (!current.db.isOpen) return false;
  const now = identity(file);
  return !!now && now.dev === current.dev && now.ino === current.ino && spaceFileIdentity(homeRoot) === current.space;
}
function slotFresh(file: string, homeRoot: string, current: Held): boolean {
  if (!sameFile(file, homeRoot, current)) return false;
  const seen = versions(current.db);
  return seen.data === current.data && seen.schema === current.schema;
}
function stillHeldEntry(file: string, homeRoot: string, kind: "ro" | "rw"): Held | undefined {
  const slots = held.get(file), current = slots?.[kind];
  if (!current) return undefined;
  if (slotFresh(file, homeRoot, current)) return current;
  dropSlot(slots!, kind);
  const otherKind = kind === "ro" ? "rw" : "ro";
  const sibling = slots?.[otherKind];
  if (sibling && (!sibling.db.isOpen || (!sibling.db.isTransaction && !slotFresh(file, homeRoot, sibling)))) {
    dropSlot(slots!, otherKind);
  }
  return undefined;
}
function ensurePrepared(slots: HeldSlots, kind: "ro" | "rw", entry: Held, prepare?: (db: DatabaseSync) => void): void {
  if (!prepare || entry.prepared.has(prepare)) return;
  try { prepare(entry.db); entry.prepared.add(prepare); }
  catch (error) { dropSlot(slots, kind); throw error; }
}
function rememberSlot(home: string, storeName: string, kind: "ro" | "rw", db: DatabaseSync, prepare?: (db: DatabaseSync) => void, baseline?: SqliteBaseline): Held {
  const homeRoot = canonicalHomePath(home), rawRoot = resolve(home), file = resolve(homeSqlitePath(homeRoot, storeName));
  const opened = identity(file);
  if (!opened) throw new Error("SQLite store disappeared while it was opened; retry");
  const cur = versions(db), space = spaceFileIdentity(homeRoot);
  const stamp = `${++nextSlotGeneration}:${opened.dev}:${opened.ino}:${cur.data}:${cur.schema}:${space}`;
  const prepared = new WeakSet<(db: DatabaseSync) => void>();
  if (prepare) prepared.add(prepare);
  const baselines = new WeakSet<SqliteBaseline>();
  if (baseline) baselines.add(baseline);
  const entry: Held = { db, ...opened, ...cur, space, stamp, unbound: kind === "ro" && readDatabaseSpace(db) === null, prepared, baselines };
  let slots = held.get(file);
  if (!slots) held.set(file, slots = { homeRoot, rawRoot, file });
  closeHeld(slots[kind]);
  slots[kind] = entry;
  return entry;
}

export function heldHomeSqlite(home: string, storeName: string, baseline: SqliteBaseline, prepare?: (db: DatabaseSync) => void): DatabaseSync {
  const homeRoot = canonicalHomePath(home), file = resolve(homeSqlitePath(homeRoot, storeName));
  const reused = stillHeldEntry(file, homeRoot, "rw");
  if (reused) {
    if (!reused.baselines.has(baseline)) {
      applySqliteBaseline(reused.db, file, baseline);
      reused.baselines.add(baseline);
    }
    ensurePrepared(held.get(file)!, "rw", reused, prepare);
    return reused.db;
  }
  const db = openBaselineHomeSqlite(home, storeName, baseline);
  try { prepare?.(db); return rememberSlot(home, storeName, "rw", db, prepare, baseline).db; }
  catch (error) { db.close(); throw error; }
}

/**
 * A snapshot reader keys its results by the stamp, never by the connection. A data-only commit can therefore
 * keep the read-only connection after checking ownership again. A changed file, space or schema needs a new one.
 */
export function readHomeSqliteSnapshot<T>(home: string, storeName: string, baseline: SqliteBaseline,
  read: (db: DatabaseSync, stamp: string) => T, { allowUnbound }: { allowUnbound: boolean }): T | undefined {
  const homeRoot = canonicalHomePath(home), file = resolve(homeSqlitePath(homeRoot, storeName));
  const slots = held.get(file), entry = slots?.ro;
  if (slots && entry && sameFile(file, homeRoot, entry) && !entry.db.isTransaction) {
    const seen = versions(entry.db);
    if (seen.schema === entry.schema && (allowUnbound || !entry.unbound)) {
      if (seen.data === entry.data) return read(entry.db, entry.stamp);
      try {
        assertExistingHomeSpace(entry.db, file, home, allowUnbound);
        slots.ro = { ...entry, ...seen, unbound: readDatabaseSpace(entry.db) === null, stamp: String(++nextSlotGeneration), prepared: new WeakSet() };
      } catch (error) {
        dropSlot(slots, "ro");
        throw error;
      }
      return read(entry.db, slots.ro.stamp);
    }
  }
  return withHeldHomeSqlite(home, storeName, baseline, read, { existingOnly: true, allowUnbound });
}

/** Depth of active `withHeldHomeSqlite` RW callbacks per canonical DB file so true nested callbacks share via SAVEPOINT while external `heldHomeSqlite` transactions still get an isolated connection (`B103-02`). */
const activeHeldRwDepth = new Map<string, number>();

export function withHeldHomeSqlite<T>(home: string, storeName: string, baseline: SqliteBaseline, work: (db: DatabaseSync, stamp: string) => T,
  options: { prepare?: (db: DatabaseSync) => void; existingOnly?: false }): T;
export function withHeldHomeSqlite<T>(home: string, storeName: string, baseline: SqliteBaseline, work: (db: DatabaseSync, stamp: string) => T,
  options: { prepare?: (db: DatabaseSync) => void; existingOnly: true; allowUnbound?: boolean }): T | undefined;
export function withHeldHomeSqlite<T>(home: string, storeName: string, baseline: SqliteBaseline, work: (db: DatabaseSync, stamp: string) => T,
  { prepare, existingOnly = false, allowUnbound = false }: { prepare?: (db: DatabaseSync) => void; existingOnly?: boolean; allowUnbound?: boolean }): T | undefined {
  const homeRoot = canonicalHomePath(home), file = resolve(homeSqlitePath(homeRoot, storeName));
  const slots = held.get(file);
  if (existingOnly) {
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat || stat.size === 0) { if (slots) { dropSlot(slots, "ro"); dropSlot(slots, "rw"); } return undefined; }
    const roBusy = Boolean(slots?.ro?.db.isOpen && slots.ro.db.isTransaction);
    const reused = !roBusy ? stillHeldEntry(file, homeRoot, "ro") : undefined;
    if (reused) {
      if (allowUnbound || !reused.unbound) { ensurePrepared(held.get(file)!, "ro", reused, prepare); return work(reused.db, reused.stamp); }
      dropSlot(held.get(file)!, "ro");
    }
    const db = openExistingBaselineHomeSqlite(home, storeName, baseline, { allowUnbound });
    if (!db) return undefined;
    if (slots?.ro?.db.isOpen && slots.ro.db.isTransaction) {
      try { prepare?.(db); return work(db, `${++nextSlotGeneration}`); } finally { db.close(); }
    }
    let entry: Held;
    try { prepare?.(db); entry = rememberSlot(home, storeName, "ro", db, prepare); }
    catch (error) { db.close(); throw error; }
    return work(entry.db, entry.stamp);
  }
  const rwDepth = activeHeldRwDepth.get(file) ?? 0;
  if (slots?.rw?.db.isOpen && slots.rw.db.isTransaction) {
    if (rwDepth === 0) {
      const own = openBaselineHomeSqlite(home, storeName, baseline);
      try { prepare?.(own); return work(own, `${++nextSlotGeneration}`); } finally { own.close(); }
    }
    const reused = slots.rw;
    if (!reused.baselines.has(baseline)) {
      applySqliteBaseline(reused.db, file, baseline);
      reused.baselines.add(baseline);
    }
    ensurePrepared(slots, "rw", reused, prepare);
    activeHeldRwDepth.set(file, rwDepth + 1);
    try {
      return runImmediateTransaction(reused.db, () => {
        const changes = Number((reused.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
        return work(reused.db, `${reused.stamp}:${changes}`);
      }, { savepointPrefix: "molis_held_sp" });
    } finally {
      activeHeldRwDepth.set(file, rwDepth);
    }
  }
  const db = heldHomeSqlite(home, storeName, baseline, prepare);
  const entry = held.get(file)?.rw;
  const changes = Number((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
  activeHeldRwDepth.set(file, rwDepth + 1);
  try {
    return work(db, entry ? `${entry.stamp}:${changes}` : `${++nextSlotGeneration}:${changes}`);
  } finally {
    if (rwDepth === 0) activeHeldRwDepth.delete(file);
    else activeHeldRwDepth.set(file, rwDepth);
  }
}

export type ReleasedHomes = (homeDirectory: string) => boolean;
const releaseListeners = new Set<(covers: ReleasedHomes) => void>();
const RELEASE_LISTENER_FAILED = "MOLIS_HOME_RELEASE_LISTENER_FAILED";

export function onHeldHomeSqliteReleased(listener: (covers: ReleasedHomes) => void): () => void {
  releaseListeners.add(listener);
  return () => { releaseListeners.delete(listener); };
}

export function releaseHeldHomeSqlite(home: string): void {
  closeHomeLibraryPools(home);
  resetSecretStoreCache();
  const roots = new Set([resolve(home), canonicalHomePath(home)]);
  const prefixes = [...roots].map(root => root + sep);
  const inside = (path: string) => roots.has(path) || prefixes.some(prefix => path.startsWith(prefix));
  for (const [file, slots] of held) {
    if (!roots.has(slots.homeRoot) && !roots.has(slots.rawRoot)
      && !prefixes.some(prefix => file.startsWith(prefix) || slots.homeRoot.startsWith(prefix) || slots.rawRoot.startsWith(prefix))) continue;
    held.delete(file);
    closeHeld(slots.ro);
    closeHeld(slots.rw);
  }
  const covers: ReleasedHomes = directory => inside(resolve(directory)) || inside(canonicalHomePath(directory));
  for (const listener of [...releaseListeners]) {
    try { listener(covers); } catch (error) {
      process.emitWarning(`a listener of releaseHeldHomeSqlite failed: ${errorMessage(error)}`, { code: RELEASE_LISTENER_FAILED, detail: error instanceof Error ? error.stack : undefined });
    }
  }
}

/** The last schemas described: a plugin's own is asked about several times at every opening, and what a schema says never changes. */
const describedTriggers = new Map<string, ReadonlyMap<string, string>>();
const DESCRIBED_KEPT = 256;

/** Describe only triggers created by the current schema, excluding trusted scratch-only platform tables. */
export function sqliteBaselineTriggers(schema: string, prelude = ''): ReadonlyMap<string, string> {
  const key = JSON.stringify([prelude, schema]), known = describedTriggers.get(key);
  if (known) return known;
  const described = describeTriggers(schema, prelude);
  if (describedTriggers.size >= DESCRIBED_KEPT) describedTriggers.delete(describedTriggers.keys().next().value!);
  describedTriggers.set(key, described);
  return described;
}

function describeTriggers(schema: string, prelude: string): ReadonlyMap<string, string> {
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec(prelude);
    const existing = new Set(reference.prepare("SELECT name FROM sqlite_schema WHERE type='trigger'").all().map(row => String(row.name)));
    reference.exec(schema);
    return new Map(reference.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger'").all()
      .filter(row => !existing.has(String(row.name))).map(row => [String(row.name),String(row.sql)]));
  } finally { reference.close(); }
}

/** Current-baseline comparison never creates missing triggers or derives trust from a database's own contents. */
export function assertSqliteBaselineTriggers(db: SqliteBaselineDatabase, expected: ReadonlyMap<string, string>): void {
  for (const [name, sql] of expected) {
    const actual = db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?").get(name) as {sql: string} | undefined;
    if (actual?.sql !== sql) throw new Error('SQLITE_BASELINE_TRIGGER_MISMATCH');
  }
}
