import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomeStoreDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { createLibraryPool, openLibraryFile, type LibraryLease, type LibraryPool, type PartitionLibrary } from "./partition-library.js";
import { canonicalHomePath } from "./path-containment.js";
import { assertExistingHomeSpace, assertExistingHomeSpacePreflight, homeSqlitePath, idempotentSqliteSchema, onHeldHomeSqliteReleased, openHomeSqliteDatabase } from "./sqlite-baseline.js";
import { sqliteCreations, type SqliteBaselineDatabase } from "./sqlite-connection.js";
import { statExistingSafeSqliteFile } from "./sqlite-owner-boundary.js";

export type { HomeStoreDeclaration };

/**
 * The Home's 4 unified SQLite blocks (`SLIM-05`):
 * - `home`: `<Home>/home/home.db` — platform Home-wide facts, installations, assistant, connectors, rules, characters, memory, sessions, etc.
 * - `observation`: `<Home>/observation/observation.db` — work records; the evaluation's tables too, once the Home uses it (`on_demand`).
 * - `search`: `<Home>/search/search.db` — rebuildable full-text & overview indexes.
 * - `sync`: `<Home>/sync/sync.db` — device sync cursors, queues, and payload modes.
 * Plugins never put tables in a block; each plugin keeps its own library in its partition (`openPartitionLibrary`).
 */
export const HOME_BLOCKS = ["home", "observation", "search", "sync"] as const;
export type HomeBlock = (typeof HOME_BLOCKS)[number];

/** What one owner forgets of a deleted project in its block: run in one transaction of that block (`forgetHomeProject`). */
export interface HomeProjectForgetting {
  /** The step the deletion receipt records, and the id a running service takes the step over by. */
  readonly id: string;
  /** What the confirmation lists; null when the person need not be told. */
  readonly label: TextRef | null;
  /** Deletes the project's rows; synchronous, on the block's writer, inside the transaction. */
  forget(db: PartitionLibrary["writer"], projectId: string, home?: string): void;
}

/** One owner's tables in one block. */
export interface HomeTables {
  /** The block the tables are in. */
  readonly block: HomeBlock;
  /** The package that creates the tables and is the only one that reads and writes them (`tooling/gates/table-owners.json`). */
  readonly owner: string;
  /** Statements that can run again and again (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`): no version, no upgrade step. */
  readonly schema: string;
  /**
   * Set for tables an ordinary Home has no use for (the evaluation's, BLIND-26): opening the block for another owner leaves them out, and
   * opening it for one of them makes every on-demand table of that block. Deleting a project never makes them.
   */
  readonly on_demand?: true;
  /** What the owner forgets when a project is deleted; the Host's deletion steps are read from the list, not written per owner. */
  readonly forgetProject?: HomeProjectForgetting;
}

const invalid = (message: string) => new ActionError("actions.input_invalid", message, { kind: "invalid", text_key: "common.error.invalid" });

/** Every owner's tables as the Host's list gave them, in order: plain data, nothing is read or checked when they are listed. */
const listed: HomeTables[] = [];
/** How many of `listed` have been worked out (`resolveListed`); each entry is worked out once. */
let resolvedCount = 0;
/** Every object (table, index, trigger, view) of an accepted registration, by lowercase name, with its owner and normalized DDL statement. */
const objects = new Map<string, { readonly block: HomeBlock; readonly owner: string; readonly sql: string; readonly on_demand: boolean }>();
/** The accepted registrations, in the order they were listed; each block's library is made of those in it. */
const accepted: HomeTables[] = [];
/** Each refused registration with why: its owner gets this error when it opens its block. */
const refused = new Map<HomeTables, ActionError>();
/** Bumped by every new registration, so a connection opened before it gets the new tables on its next lease. */
let generation = 0;

const sameTables = (known: HomeTables, tables: HomeTables) => known.block === tables.block && known.owner === tables.owner && known.schema === tables.schema
  && known.on_demand === tables.on_demand;

/**
 * Extracts declared SQLite objects (tables, indexes, triggers, views) from `tables.schema` purely syntactically without
 * opening a `:memory:` database (Decision 88 / Ruling 28 D7). Every `CREATE` statement must use `IF NOT EXISTS`.
 */
function declaredObjectsOf(tables: HomeTables): { readonly objects: ReadonlyMap<string, string>; readonly hasTable: boolean } {
  const { sql: stripped, objects: matches } = sqliteCreations(tables.schema);
  if (matches.some(match => match.insertAt !== undefined)) {
    throw invalid(`${tables.owner} must use IF NOT EXISTS in ${tables.block}.db`);
  }
  const created = new Map<string, string>();
  let hasTable = false;
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i]!;
    if (current.kind === "TABLE") hasTable = true;
    const end = i + 1 < matches.length ? matches[i + 1]!.index : stripped.length;
    const normalized = stripped.slice(current.index, end).replace(/\s+/gu, " ").trim().replace(/;$/u, "");
    const previous = created.get(current.name);
    if (previous !== undefined && previous !== normalized) {
      throw invalid(`${tables.owner} registered conflicting schemas for ${current.name} in ${tables.block}.db`);
    }
    created.set(current.name, normalized);
  }
  return { objects: created, hasTable };
}

/**
 * Lists an owner's tables: only the Host's assembly does this (`HOME_DATABASE_TABLES` in `apps/local-host/src/home-stores.ts`), so a
 * process that never opened a block knows the same tables as one that did. Listing is plain data: it opens nothing and checks nothing, so
 * importing the Host's assembly never touches SQLite (a forwarding process must not, 113-4 lazy opening). The statements are worked out the
 * first time something needs them (`resolveListed`).
 */
export function registerHomeTables(tables: HomeTables): void {
  if (listed.some(known => sameTables(known, tables))) return;
  listed.push(tables);
  generation += 1;
}

/**
 * Works out every listed registration not worked out yet, in the order they were listed, and keeps the result. A name another owner took
 * first, the same owner giving a name a second statement, a statement that cannot run twice or one that makes no table is refused: two
 * packages never share a table, and a table never has two shapes in one process. A refused registration adds nothing; its owner's open
 * gets the refusal.
 */
function resolveListed(): void {
  for (; resolvedCount < listed.length; resolvedCount += 1) {
    const tables = listed[resolvedCount]!;
    try {
      accept(tables);
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      refused.set(tables, error);
    }
  }
}

function accept(tables: HomeTables): void {
  if (!(HOME_BLOCKS as readonly string[]).includes(tables.block)) throw invalid(`${tables.owner} registered an unknown Home block: ${String(tables.block)}`);
  const { objects: created, hasTable } = declaredObjectsOf(tables);
  if (!hasTable) throw invalid(`${tables.owner} declares no tables in ${tables.block}.db`);
  // A name is the Home's, not a block's: one table never has a copy in two blocks.
  for (const [name, sql] of created) {
    const known = objects.get(name);
    if (known && (known.block !== tables.block || known.owner !== tables.owner || known.sql !== sql)) {
      throw invalid(known.owner === tables.owner && known.block === tables.block ? `${known.owner} registered conflicting schemas for ${name} in ${tables.block}.db`
        : `${name} already registered by ${known.owner} in ${known.block}.db, cannot register for ${tables.owner} in ${tables.block}.db`);
    }
  }
  for (const [name, sql] of created) objects.set(name, { block: tables.block, owner: tables.owner, sql, on_demand: tables.on_demand === true });
  accepted.push(tables);
}

/** With `onDemand`, the block's on-demand tables are part of it too; without, they are neither made nor missed. */
const acceptedSchema = (block: HomeBlock, onDemand: boolean) =>
  accepted.filter(tables => tables.block === block && (onDemand || !tables.on_demand)).map(tables => `${tables.schema};`).join("\n");

/** One owner forgets a deleted project in one transaction of its block; a Home that never made the block has nothing to open. */
export function forgetHomeProject(home: string, tables: HomeTables, projectId: string): void {
  const forgetting = tables.forgetProject;
  if (forgetting === undefined) throw new ActionError("actions.definition_invalid", `${tables.owner} did not declare forgetProject`, { text_key: "common.error.invalid" });
  if (!homeTablesExist(home, tables)) return;
  withHomeTransaction(home, tables, db => forgetting.forget(db, projectId, home));
}

/** Whether the Home already has the tables, without making them: an ordinary Home has the block but none of its on-demand tables. */
export function homeTablesExist(home: string, tables: HomeTables): boolean {
  if (!existsSync(homeSqlitePath(home, tables.block))) return false;
  if (!tables.on_demand) return true;
  const beside = listed.find(known => known.block === tables.block && !known.on_demand);
  if (beside === undefined) return true;
  return withHomeDatabase(home, beside, ({ writer }) => hasRegistered(writer, [...declaredObjectsOf(tables).objects.keys()]));
}

const pools = new Map<string, LibraryPool<HomeBlock, PartitionLibrary>>();
/** What an open library was last given: the registrations known then, and whether its on-demand tables are among them. */
const applied = new WeakMap<PartitionLibrary, { readonly generation: number; readonly on_demand: boolean }>();
/** How long a block stays open with no lease; the next lease opens it again. */
const IDLE_MS = 30_000;

function hasRegistered(db: SqliteBaselineDatabase, names: readonly string[]): boolean {
  const rows = db.prepare("SELECT lower(name) AS name FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
  const existing = new Set(rows.map(row => row.name));
  return names.every(name => existing.has(name));
}

const hasAllRegisteredObjects = (block: HomeBlock, db: SqliteBaselineDatabase, onDemand: boolean) =>
  hasRegistered(db, [...objects].filter(([, entry]) => entry.block === block && (onDemand || !entry.on_demand)).map(([name]) => name));

/**
 * Creates any missing registered tables/indexes idempotently (`CREATE ... IF NOT EXISTS`, C-12 / Decision 88 Ruling 28 D7).
 * Does not compare on-disk table structures against `:memory:` DDL or refuse the whole block when one owner's table drifts;
 * any drifted table surfaces at that owner's own read/write without affecting sibling owners or `permission_grants`.
 */
function applyRegistered(block: HomeBlock, db: SqliteBaselineDatabase, onDemand: boolean): void {
  resolveListed();
  if (!hasAllRegisteredObjects(block, db, onDemand)) db.exec(idempotentSqliteSchema(acceptedSchema(block, onDemand)));
}

function refreshRegistered(tables: HomeTables, library: PartitionLibrary): void {
  const done = applied.get(library), onDemand = tables.on_demand === true || done?.on_demand === true;
  if (done?.generation === generation && done.on_demand === onDemand) return;
  applyRegistered(tables.block, library.writer, onDemand);
  applied.set(library, { generation, on_demand: onDemand });
}

function poolOf(home: string): LibraryPool<HomeBlock, PartitionLibrary> {
  const key = canonicalHomePath(home);
  let pool = pools.get(key);
  if (pool === undefined) {
    pool = createLibraryPool<HomeBlock, PartitionLibrary>({
      homeDirectory: home,
      idleMs: IDLE_MS,
      open: block => {
        const library = openLibraryFile(home, home, homeSqlitePath(home, block), db => applyRegistered(block, db, false));
        applied.set(library, { generation, on_demand: false });
        return library;
      },
    });
    pools.set(key, pool);
  }
  return pool;
}

onHeldHomeSqliteReleased(covers => {
  for (const [key, pool] of [...pools]) {
    if (!covers(key)) continue;
    pools.delete(key);
    pool.dispose();
  }
});

/**
 * The one way into a block (`tables.block`): checks the caller's tables are registered as they are given (`registerHomeTables`, by the Host's assembly),
 * so a table an owner uses but the Host's list lacks is refused at its first open, not later by a backup or restore; a listed registration
 * `resolveListed` refused is refused here with its reason. Then lends the Home's shared connection (a WAL writer with
 * `synchronous=NORMAL` and a read-only reader, see `openPartitionLibrary`). Give the lease back when done. The Home must already exist;
 * `releaseHeldHomeSqlite(home)` closes the connection (a restore swap, a revocation), and the next lease opens it again. A lease asked for
 * while the shared writer is in a transaction is refused (and given back): its writes would join that transaction and leave with its rollback.
 */
export function openHomeDatabase(home: string, tables: HomeTables): LibraryLease<PartitionLibrary> {
  const entry = listed.find(known => sameTables(known, tables));
  if (entry === undefined) {
    throw new ActionError("actions.definition_invalid", `${tables.owner} tables in ${tables.block}.db do not match HOME_DATABASE_TABLES`,
      { kind: "invalid", text_key: "common.error.invalid" });
  }
  resolveListed();
  const refusal = refused.get(entry);
  if (refusal !== undefined) throw refusal;
  if (!statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", `Home missing when opening ${tables.block}.db`, { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  const pool = poolOf(home);
  let lease = pool.acquire(tables.block);
  if (!lease.connection.writer.isOpen) {
    // A transaction that could neither commit nor roll back closed the writer (`abandon`): the block is opened again.
    lease.release();
    pool.close(tables.block);
    lease = pool.acquire(tables.block);
  }
  if (lease.connection.writer.isTransaction) {
    // Every owner shares this writer: a borrow taken while a transaction is open would put its writes into that transaction, and the
    // transaction's rollback would take them away. A borrow only starts with the writer outside any transaction.
    lease.release();
    throw new ActionError("actions.definition_invalid", `${tables.owner} requested a lease inside a ${tables.block}.db transaction`, { text_key: "common.error.invalid" });
  }
  try {
    refreshRegistered(tables, lease.connection);
  } catch (error) {
    lease.release();
    throw error;
  }
  return lease;
}

/** What a borrow or a transaction on a block may hand back: anything but a promise. */
export type HomeDatabaseResult<T> = T extends PromiseLike<unknown> ? never : T;

const isThenable = (value: unknown): value is PromiseLike<unknown> => typeof (value as { then?: unknown } | null)?.then === "function";
const notSynchronous = (owner: string, what: string, value: PromiseLike<unknown>) => {
  value.then(undefined, () => undefined);
  return new ActionError("actions.definition_invalid", `${owner} returned a promise from a ${what} callback`, { text_key: "common.error.invalid" });
};

/**
 * Borrows the Home's shared connection to the tables' block for synchronous work and gives it back before returning. Every owner in the Home reads and
 * writes through that one connection, so nothing that waits (another owner's action, a model, `beforeEffect()`) happens while it is borrowed:
 * the type refuses a function that returns a promise, and one that gets through anyway is refused when it returns (the connection is given
 * back either way). Read synchronously, wait outside, then borrow again to write and commit against what was read.
 */
export function withHomeDatabase<T>(home: string, tables: HomeTables, work: (library: PartitionLibrary) => HomeDatabaseResult<T>): T {
  const lease = openHomeDatabase(home, tables);
  try {
    const result: unknown = work(lease.connection);
    if (isThenable(result)) throw notSynchronous(tables.owner, `${tables.block}.db lease`, result);
    return result as T;
  } finally {
    lease.release();
  }
}

/**
 * The one place a block's transaction begins, commits and rolls back, on the writer a borrow handed out: `BEGIN IMMEDIATE`, the synchronous
 * work, `COMMIT`, or `ROLLBACK` when it throws. Work that returns a promise is rolled back and refused, never committed after an `await`.
 * Transactions do not nest: starting one while the writer is already in one is refused and the outer one is left as it was.
 */
export function homeTransaction<T>(db: PartitionLibrary["writer"], work: () => HomeDatabaseResult<T>, owner = "Home block"): T {
  if (db.isTransaction) throw new ActionError("actions.definition_invalid", `${owner} attempted a nested Home transaction`, { text_key: "common.error.invalid" });
  db.exec("BEGIN IMMEDIATE");
  let result: unknown;
  try {
    result = work();
    // Inspecting the return value may itself throw, for example when it has a getter for then.
    if (!isThenable(result)) {
      db.exec("COMMIT");
      return result as T;
    }
  } catch (error) {
    // A COMMIT that fails (a disk full, an I/O error, a deferred constraint) can leave the transaction open on the shared writer, and every
    // later borrow is refused while it is: the work is undone instead, and the error is the caller's.
    abandon(db);
    throw error;
  }
  abandon(db);
  throw notSynchronous(owner, "transaction", result);
}

/**
 * Undoes a transaction that will not commit, so the shared writer is never left in one. When the rollback itself fails, the writer is closed:
 * SQLite discards a closed connection's open transaction, and the next borrow finds the writer closed and opens the block again
 * (`openHomeDatabase`). Keeping it open would refuse every borrow of the block for as long as anyone kept borrowing it.
 */
function abandon(db: PartitionLibrary["writer"]): void {
  if (!db.isTransaction) return;
  try { db.exec("ROLLBACK"); } catch { /* closed below */ }
  if (db.isTransaction) db.close();
}

/** A borrow that is one transaction: `withHomeDatabase` and `homeTransaction` together. */
export function withHomeTransaction<T>(home: string, tables: HomeTables, work: (db: PartitionLibrary["writer"]) => HomeDatabaseResult<T>): T {
  // homeTransaction already checked the result before committing. Do not read a caller's then getter again on release.
  return withHomeDatabase(home, tables, ({ writer }) => ({ value: homeTransaction<T>(writer, () => work(writer), tables.owner) })).value;
}

/**
 * Opens a dedicated WAL + synchronous=NORMAL connection to `<home>/<tables.block>/<tables.block>.db`, ensuring `tables`
 * and all registered tables of that block exist idempotently. Used by long-lived platform store handles whose callers
 * manage their own lifecycle (`.close()`), while keeping all platform state inside the 4 unified Home DB blocks.
 */
export function openHomeBlockDatabase(home: string, tables: HomeTables): DatabaseSync {
  registerHomeTables(tables);
  resolveListed();
  const entry = listed.find(known => sameTables(known, tables));
  const refusal = entry ? refused.get(entry) : undefined;
  if (refusal !== undefined) throw refusal;
  return openHomeSqliteDatabase(home, tables.block, db => {
    db.exec("PRAGMA foreign_keys = ON;");
    applyRegistered(tables.block, db, tables.on_demand === true);
  }, { journalMode: "wal", synchronous: "NORMAL", busyTimeoutMs: 5000 });
}

/** Opens an existing Home block read-only (`C-11` space checked) without creating the file; returns `undefined` if absent. */
export function openExistingHomeBlockDatabase(home: string, tables: HomeTables, options?: { allowUnbound?: boolean }): DatabaseSync | undefined {
  const file = homeSqlitePath(home, tables.block);
  if (!statExistingSafeSqliteFile(home, file)) return undefined;
  const allowUnbound = options?.allowUnbound === true;
  assertExistingHomeSpacePreflight(file, home, allowUnbound);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assertExistingHomeSpace(db, file, home, allowUnbound);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** A registered store: the declaration and who owns it (a plugin's id, or the package directory of any other owner). */
export interface HomeStore extends HomeStoreDeclaration {
  readonly owner: string;
}

export interface HomeStoreRegistry<Store extends HomeStore = HomeStore> {
  readonly stores: readonly Store[];
  get(storePath: string): Store | undefined;
  /** Where each store is in `homeDirectory`, in registry order. */
  paths(homeDirectory: string): string[];
  /** The library file of a store that is one: `<home>/<path>/<file>`. */
  libraryPath(homeDirectory: string, store: HomeStore): string;
}

const SEGMENT = /^[a-z][a-z0-9.-]*$/u;

/**
 * The Home's stores in one place. A path is refused when it is not a plain relative path of one or two segments (the second
 * only under `config/`), when two owners register it, or when one store would lie inside another.
 */
export function homeStoreRegistry<Store extends HomeStore>(stores: readonly Store[]): HomeStoreRegistry<Store> {
  const byPath = new Map<string, Store>();
  for (const store of stores) {
    const segments = store.path.split("/");
    if (!segments.every(segment => SEGMENT.test(segment)) || segments.length > 2 || (segments.length === 2 && segments[0] !== "config")) {
      throw new Error(`Invalid Home store path: ${JSON.stringify(store.path)}`);
    }
    if (store.library && segments.length !== 1) throw new Error(`Home library ${store.path} requires a top-level directory`);
    const taken = byPath.get(store.path);
    if (taken) throw new Error(`Duplicate Home store ${store.path} (${taken.owner}, ${store.owner})`);
    byPath.set(store.path, Object.freeze({ ...store }));
  }
  if (byPath.has("config")) throw new Error("Only individual files can be registered under config/");
  const registered = Object.freeze([...byPath.values()]);
  return {
    stores: registered,
    get: storePath => byPath.get(storePath),
    paths: homeDirectory => registered.map(store => path.join(homeDirectory, ...store.path.split("/"))),
    libraryPath: (homeDirectory, store) => path.join(homeDirectory, store.path, store.library?.file ?? `${store.path}.db`),
  };
}
