import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { sqliteCreations } from "./sqlite-statement-shape.js";
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeSqlitePath, openHomeSqliteDatabase } from "./home-sqlite.js";
import { canonicalHomePath } from "./path-containment.js";
import { closeHomeLibraryPools } from "./partition-library.js";
import { assertNotSymbolicLink, SQLITE_SIDECAR_SUFFIXES, statExistingSafeSqliteFile } from "./safe-sqlite.js";
import { resetSecretStoreCache } from "./adapters/file-secret-store.js";
import { ensureStorageSpace, bindDatabaseSpace, readDatabaseSpace, readStorageSpace } from "./space.js";
import { rollbackPreservingError } from "./transaction-errors.js";

/** What a baseline needs from a connection: `node:sqlite` itself and the project connection both fit. */
export interface SqliteBaselineDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[]; run(...params: unknown[]): unknown };
}

export interface SqliteBaseline {
  /** Informational schema version kept in `PRAGMA user_version` for new files (never used for hard open refusals under Decision 70). */
  readonly version: number;
  /** The current schema's complete creation statements. */
  readonly schema: string;
}

/** Storage ownership and diagnostic error codes (`path` in `details` is relative to the Home, or just the file's name). */
export const storageErrors = defineErrorCodes("storage", {
  space_ownership_mismatch: "forbidden",
  schema_version_mismatch: "invalid",
});

/** What a refusal may show about where the store is: never the absolute path. */
export function sqliteStoreLabel(path: string, home?: string): string {
  if (home !== undefined) {
    const inside = relative(home, path);
    if (inside && !inside.startsWith("..") && !isAbsolute(inside)) return inside;
  }
  return basename(path);
}

/** Diagnostic refusal constructor for versioned files / catalog format checks. */
export function sqliteVersionRefusal(path: string, found: number, expected: number, home?: string) {
  const store = sqliteStoreLabel(path, home);
  return storageErrors.schema_version_mismatch(
    `Store schema version mismatch: found ${found}, expected ${expected}`,
    { key: "workbench.storage.error.version-mismatch", args: { store, found, expected } }, { path: store, found, expected });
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
      // C-11: refuse a foreign space binding BEFORE any DDL or journal-mode mutation writes to the file.
      if (readDatabaseSpace(db) !== null) bindDatabaseSpace(db, ensureStorageSpace(homeDirectory));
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
export function openExistingBaselineHomeSqlite(home: string, storeName: string, _baseline: SqliteBaseline, options?: { allowUnbound?: boolean }): DatabaseSync | undefined {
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

/** Structural description of a SQLite database (tables, columns, CHECKs, foreign keys, indexes) used by DDL inspection & sync trigger compilers. */
export interface SqliteSchemaShape {
  tables: Record<string, {
    columns: Array<{ name: string; type: string; notnull: boolean; default: string | null; pk: number }>;
    checks: string[];
    foreign_keys: Array<{ table: string; from: string; to: string | null; on_delete: string; on_update: string }>;
    indexes: Array<{ name: string; unique: boolean; columns: string[]; where: string | null }>;
  }>;
}

const squash = (text: string) => text.replace(/\s+/g, " ").replace(/\s*([(),])\s*/g, "$1").trim();

function checkClauses(sql: string): string[] {
  const clauses: string[] = [];
  const pattern = /\bCHECK\s*\(/giu;
  for (let match = pattern.exec(sql); match; match = pattern.exec(sql)) {
    let depth = 1, index = match.index + match[0].length;
    for (; index < sql.length && depth > 0; index += 1) {
      if (sql[index] === "(") depth += 1;
      else if (sql[index] === ")") depth -= 1;
    }
    clauses.push(squash(sql.slice(match.index + match[0].length, index - 1)));
  }
  return clauses.sort();
}

export function describeSqliteSchema(db: SqliteBaselineDatabase): SqliteSchemaShape {
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string; sql: string }>;
  const shape: SqliteSchemaShape = { tables: {} };
  for (const table of tables) {
    const quoted = `"${table.name.replace(/"/g, '""')}"`;
    const columns = (db.prepare(`PRAGMA table_info(${quoted})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>)
      .map(column => ({ name: column.name, type: column.type.toUpperCase(), notnull: Boolean(column.notnull), default: column.dflt_value, pk: column.pk }));
    const foreignKeys = (db.prepare(`PRAGMA foreign_key_list(${quoted})`).all() as Array<{ table: string; from: string; to: string | null; on_delete: string; on_update: string }>)
      .map(key => ({ table: key.table, from: key.from, to: key.to, on_delete: key.on_delete, on_update: key.on_update }))
      .sort((left, right) => compareCodeUnits(`${left.table}.${left.from}`, `${right.table}.${right.from}`));
    const indexes = (db.prepare(`PRAGMA index_list(${quoted})`).all() as Array<{ name: string; unique: number; origin: string }>)
      .map(index => {
        const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(index.name) as { sql: string | null } | undefined)?.sql ?? null;
        const where = sql && /\bWHERE\b/iu.test(sql) ? squash(sql.slice(sql.search(/\bWHERE\b/iu) + 5)) : null;
        const indexColumns = (db.prepare(`PRAGMA index_info("${index.name.replace(/"/g, '""')}")`).all() as Array<{ name: string | null }>).map(column => column.name ?? "<expr>");
        return { name: index.origin === "c" ? index.name : `auto:${index.origin}:${indexColumns.join(",")}`, unique: Boolean(index.unique), columns: indexColumns, where };
      })
      .sort((left, right) => compareCodeUnits(left.name, right.name));
    shape.tables[table.name] = { columns, checks: checkClauses(table.sql ?? ""), foreign_keys: foreignKeys, indexes };
  }
  return shape;
}

export interface SqliteSchemaObject { type: string; name: string; table: string; automatic: boolean }

export function listSqliteObjects(db: SqliteBaselineDatabase): SqliteSchemaObject[] {
  return (db.prepare("SELECT type, name, tbl_name AS \"table\", sql IS NULL AS automatic FROM sqlite_master ORDER BY type, name").all() as
    Array<{ type: string; name: string; table: string; automatic: number }>)
    .map(row => ({ type: row.type, name: row.name, table: row.table, automatic: Boolean(row.automatic) }));
}

/** Describe DDL creation statements offline (used for sync trigger compilation & export table lists; never called on database open). */
export function describeSqliteBaseline(baseline: SqliteBaseline): SqliteSchemaShape {
  const reference = new DatabaseSync(":memory:");
  try {
    reference.exec(baseline.schema);
    return describeSqliteSchema(reference);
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

function canonicalPath(target: string): string {
  return canonicalHomePath(target);
}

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
  const homeRoot = canonicalPath(home), rawRoot = resolve(home), file = resolve(homeSqlitePath(homeRoot, storeName));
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
  const homeRoot = canonicalPath(home), file = resolve(homeSqlitePath(homeRoot, storeName));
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
  const homeRoot = canonicalPath(home), file = resolve(homeSqlitePath(homeRoot, storeName));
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
  const homeRoot = canonicalPath(home), file = resolve(homeSqlitePath(homeRoot, storeName));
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
    const savepoint = `molis_held_sp_${++nextSlotGeneration}`;
    reused.db.exec(`SAVEPOINT ${savepoint}`);
    activeHeldRwDepth.set(file, rwDepth + 1);
    try {
      const changes = Number((reused.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
      const result = work(reused.db, `${reused.stamp}:${changes}`);
      reused.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      rollbackPreservingError(error, () => {
        if (reused.db.isOpen && reused.db.isTransaction) {
          reused.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
        }
      });
      throw error;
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
  const roots = new Set([resolve(home), canonicalPath(home)]);
  const prefixes = [...roots].map(root => root + sep);
  const inside = (path: string) => roots.has(path) || prefixes.some(prefix => path.startsWith(prefix));
  for (const [file, slots] of held) {
    if (!roots.has(slots.homeRoot) && !roots.has(slots.rawRoot)
      && !prefixes.some(prefix => file.startsWith(prefix) || slots.homeRoot.startsWith(prefix) || slots.rawRoot.startsWith(prefix))) continue;
    held.delete(file);
    closeHeld(slots.ro);
    closeHeld(slots.rw);
  }
  const covers: ReleasedHomes = directory => inside(resolve(directory)) || inside(canonicalPath(directory));
  for (const listener of [...releaseListeners]) {
    try { listener(covers); } catch (error) {
      process.emitWarning(`a listener of releaseHeldHomeSqlite failed: ${error instanceof Error ? error.message : String(error)}`, { code: RELEASE_LISTENER_FAILED, detail: error instanceof Error ? error.stack : undefined });
    }
  }
}
