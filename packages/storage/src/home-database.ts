import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeSqlitePath } from "./home-sqlite.js";
import { canonicalHome, createLibraryPool, openLibraryFile, type LibraryLease, type LibraryPool, type PartitionLibrary } from "./partition-library.js";
import { describeSqliteSchema, storageErrors, type SqliteBaseline, type SqliteBaselineDatabase } from "./sqlite-baseline.js";

/**
 * `home.db` (113-4 ②, the first of the Home's four blocks): the one library the platform packages keep their Home-wide tables in, at
 * `<Home>/home/home.db`. Plugins never put tables here; each plugin keeps its own library in its partition (`openPartitionLibrary`).
 */
export const HOME_DATABASE_STORE = "home";

/** One owner's tables in `home.db`. */
export interface HomeTables {
  /** The package that creates the tables and is the only one that reads and writes them (`tooling/gates/table-owners.json`). */
  readonly owner: string;
  /** Statements that can run again and again (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`): no version, no upgrade step. */
  readonly schema: string;
}

const invalid = (message: string) => new ActionError("actions.input_invalid", message, { kind: "invalid" });

/** Every owner's tables as the Host's list gave them, in order: plain data, nothing is read or checked when they are listed. */
const listed: HomeTables[] = [];
/** How many of `listed` have been worked out (`resolveListed`); each entry is worked out once. */
let resolvedCount = 0;
/** Every object (table, index, trigger) of an accepted registration, by lowercase name, with its owner and creation statement. */
const objects = new Map<string, { readonly owner: string; readonly sql: string }>();
/** Every accepted table by its name, with its owner and its structure (columns, CHECKs, foreign keys, indexes) as SQLite makes it. */
const tableShapes = new Map<string, { readonly owner: string; readonly shape: string }>();
/** The registrations whose tables are in `home.db`, in the order they were listed. */
const accepted: HomeTables[] = [];
/** Each refused registration with why: its owner gets this error when it opens `home.db`. */
const refused = new Map<HomeTables, ActionError>();
/** Bumped by every new registration, so a connection opened before it gets the new tables on its next lease. */
let generation = 0;

const sameTables = (known: HomeTables, tables: HomeTables) => known.owner === tables.owner && known.schema === tables.schema;

/** What a schema creates, read with SQLite itself on a scratch connection; running it twice must work, as every open runs it again. */
function objectsOf(tables: HomeTables): { readonly objects: ReadonlyMap<string, string>; readonly shapes: ReadonlyMap<string, string> } {
  const db = new DatabaseSync(":memory:");
  try {
    try {
      db.exec(tables.schema);
      db.exec(tables.schema);
    } catch (error) {
      throw invalid(`${tables.owner} 给 home.db 的建表语句要能重复执行（CREATE … IF NOT EXISTS）：${(error as Error).message}`);
    }
    const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL").all() as Array<{ name: string; sql: string }>;
    return { objects: new Map(rows.map(row => [row.name.toLowerCase(), row.sql])), shapes: shapesOf(db) };
  } finally {
    db.close();
  }
}

/** Each table's structure in a database, by its lowercase name. */
function shapesOf(db: SqliteBaselineDatabase): ReadonlyMap<string, string> {
  return new Map(Object.entries(describeSqliteSchema(db).tables).map(([name, shape]) => [name.toLowerCase(), JSON.stringify(shape)]));
}

/**
 * Lists an owner's tables: only the Host's assembly does this (`HOME_DATABASE_TABLES` in `apps/local-host/src/home-stores.ts`), so a
 * process that never opened `home.db` knows the same tables as one that did. Listing is plain data: it opens nothing and checks nothing, so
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
  const { objects: created, shapes } = objectsOf(tables);
  if (shapes.size === 0) throw invalid(`${tables.owner} 给 home.db 的建表语句没有建任何表`);
  for (const [name, sql] of created) {
    const known = objects.get(name);
    if (known && (known.owner !== tables.owner || known.sql !== sql)) {
      throw invalid(known.owner === tables.owner ? `home.db 里的 ${name} 已由 ${known.owner} 以不同的结构登记`
        : `home.db 里的 ${name} 已由 ${known.owner} 登记，${tables.owner} 不能再用这个名字`);
    }
  }
  for (const [name, sql] of created) objects.set(name, { owner: tables.owner, sql });
  for (const [name, shape] of shapes) tableShapes.set(name, { owner: tables.owner, shape });
  accepted.push(tables);
}

/**
 * Works out the list and throws the first refusal in it: a backup or restore check never compares fewer owners than the Host listed
 * without anyone knowing. Only an open goes on past a refused entry, for the other owners (`openHomeDatabase`).
 */
function resolveWhole(): void {
  resolveListed();
  for (const tables of listed) {
    const refusal = refused.get(tables);
    if (refusal !== undefined) throw refusal;
  }
}

const acceptedSchema = () => accepted.map(tables => `${tables.schema};`).join("\n");

/** The statements `home.db` is made with: every listed registration's, in order; a refused one is thrown (`resolveWhole`). There is no version. */
export function homeDatabaseBaseline(): SqliteBaseline {
  resolveWhole();
  return { version: 0, schema: acceptedSchema() };
}

const pools = new Map<string, LibraryPool<"home", PartitionLibrary>>();
const applied = new WeakMap<PartitionLibrary, number>();
/** How long `home.db` stays open with no lease; the next lease opens it again. */
const IDLE_MS = 30_000;

/**
 * The first registered table a `home.db` holds in another structure than its registration (columns, CHECKs, foreign keys, indexes), with
 * its owner; `undefined` when every registered table there matches. The one comparison for `home.db`: an open, a backup and a restore all
 * use it, and a refused entry in the Host's list is thrown, not skipped (`resolveWhole`). A registered table not there yet is no mismatch (an open makes it), and a table nobody registers is left as it is: nobody reads
 * it, so there is nothing to refuse it for (an owner that drops a table leaves it on disk).
 */
export function homeDatabaseMismatch(db: SqliteBaselineDatabase): { readonly table: string; readonly owner: string } | undefined {
  resolveWhole();
  return mismatchOf(db);
}

function mismatchOf(db: SqliteBaselineDatabase): { readonly table: string; readonly owner: string } | undefined {
  const found = shapesOf(db);
  for (const [table, { owner, shape }] of tableShapes) {
    const there = found.get(table);
    if (there !== undefined && there !== shape) return { table, owner };
  }
  return undefined;
}

/**
 * Makes the registered tables that are missing, then compares every registered table already there with its registration. There is no
 * version and no upgrade (113-4 ②, zero migration): a table an owner has since given another statement stays as it was on disk, so it is
 * refused here, naming the table and its owner, instead of being read and written in its old shape.
 */
function applyRegistered(db: SqliteBaselineDatabase): void {
  resolveListed();
  db.exec(acceptedSchema());
  const mismatch = mismatchOf(db);
  if (mismatch === undefined) return;
  throw storageErrors.schema_structure_mismatch(`home.db 里的 ${mismatch.table} 与 ${mismatch.owner} 现在登记的建表语句结构不同；home.db 没有版本、不迁移，不会就地修改。请移走这个 Home 的 home/home.db 让它重建。`,
    { path: `${HOME_DATABASE_STORE}/${HOME_DATABASE_STORE}.db`, ...mismatch });
}

function refreshRegistered(library: PartitionLibrary): void {
  if ((applied.get(library) ?? -1) === generation) return;
  applyRegistered(library.writer);
  applied.set(library, generation);
}

function poolOf(home: string): LibraryPool<"home", PartitionLibrary> {
  const key = canonicalHome(home);
  let pool = pools.get(key);
  if (pool === undefined) {
    pool = createLibraryPool<"home", PartitionLibrary>({
      homeDirectory: home,
      idleMs: IDLE_MS,
      open: () => {
        const library = openLibraryFile(home, home, homeSqlitePath(home, HOME_DATABASE_STORE), applyRegistered);
        applied.set(library, generation);
        return library;
      },
    });
    pools.set(key, pool);
  }
  return pool;
}

/**
 * The one way into `home.db`: checks the caller's tables are registered as they are given (`registerHomeTables`, by the Host's assembly),
 * so a table an owner uses but the Host's list lacks is refused at its first open, not later by a backup or restore; a listed registration
 * `resolveListed` refused is refused here with its reason. Then lends the Home's shared connection (a WAL writer with
 * `synchronous=NORMAL` and a read-only reader, see `openPartitionLibrary`). Give the lease back when done. The Home must already exist;
 * `releaseHeldHomeSqlite(home)` closes the connection (a restore swap, a revocation), and the next lease opens it again. A lease asked for
 * while the shared writer is in a transaction is refused (and given back): its writes would join that transaction and leave with its rollback.
 */
export function openHomeDatabase(home: string, tables: HomeTables): LibraryLease<PartitionLibrary> {
  const entry = listed.find(known => sameTables(known, tables));
  if (entry === undefined) {
    throw new ActionError("actions.definition_invalid", `${tables.owner} 的 home.db 表没有登记在 Host 的表清单里（apps/local-host/src/home-stores.ts 的 HOME_DATABASE_TABLES），或与登记的建表语句不同`,
      { kind: "invalid" });
  }
  resolveListed();
  const refusal = refused.get(entry);
  if (refusal !== undefined) throw refusal;
  if (!statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "Home 不存在，不能打开 home.db", { kind: "forbidden" });
  }
  const pool = poolOf(home);
  let lease = pool.acquire("home");
  if (!lease.connection.writer.isOpen) {
    // A transaction that could neither commit nor roll back closed the writer (`abandon`): home.db is opened again.
    lease.release();
    pool.close("home");
    lease = pool.acquire("home");
  }
  if (lease.connection.writer.isTransaction) {
    // Every owner shares this writer: a borrow taken while a transaction is open would put its writes into that transaction, and the
    // transaction's rollback would take them away. A borrow only starts with the writer outside any transaction.
    lease.release();
    throw new ActionError("actions.definition_invalid", `${tables.owner} 在 home.db 的事务里借用 home.db；借用只在事务之外开始，事务里的读写用事务自己的连接`);
  }
  try {
    refreshRegistered(lease.connection);
  } catch (error) {
    lease.release();
    throw error;
  }
  return lease;
}

/** What a borrow or a transaction on `home.db` may hand back: anything but a promise. */
export type HomeDatabaseResult<T> = T extends PromiseLike<unknown> ? never : T;

const isThenable = (value: unknown): value is PromiseLike<unknown> => typeof (value as { then?: unknown } | null)?.then === "function";
const notSynchronous = (owner: string, what: string, value: PromiseLike<unknown>) => {
  value.then(undefined, () => undefined);
  return new ActionError("actions.definition_invalid", `${owner} ${what}返回了 Promise；home.db 的借用与事务只收同步函数，等外部结果放在借用之外`);
};

/**
 * Borrows the Home's shared `home.db` connection for synchronous work and gives it back before returning. Every owner in the Home reads and
 * writes through that one connection, so nothing that waits (another owner's action, a model, `beforeEffect()`) happens while it is borrowed:
 * the type refuses a function that returns a promise, and one that gets through anyway is refused when it returns (the connection is given
 * back either way). Read synchronously, wait outside, then borrow again to write and commit against what was read.
 */
export function withHomeDatabase<T>(home: string, tables: HomeTables, work: (library: PartitionLibrary) => HomeDatabaseResult<T>): T {
  const lease = openHomeDatabase(home, tables);
  try {
    const result: unknown = work(lease.connection);
    if (isThenable(result)) throw notSynchronous(tables.owner, "借用 home.db 时", result);
    return result as T;
  } finally {
    lease.release();
  }
}

/**
 * The one place a `home.db` transaction begins, commits and rolls back, on the writer a borrow handed out: `BEGIN IMMEDIATE`, the synchronous
 * work, `COMMIT`, or `ROLLBACK` when it throws. Work that returns a promise is rolled back and refused, never committed after an `await`.
 * Transactions do not nest: starting one while the writer is already in one is refused and the outer one is left as it was.
 */
export function homeTransaction<T>(db: PartitionLibrary["writer"], work: () => HomeDatabaseResult<T>, owner = "home.db"): T {
  if (db.isTransaction) throw new ActionError("actions.definition_invalid", `${owner} 在 home.db 的事务里又开事务；home.db 的事务不嵌套`);
  db.exec("BEGIN IMMEDIATE");
  let result: unknown;
  try {
    result = work();
  } catch (error) {
    abandon(db);
    throw error;
  }
  if (isThenable(result)) {
    abandon(db);
    throw notSynchronous(owner, "在 home.db 的事务里", result);
  }
  try {
    db.exec("COMMIT");
  } catch (error) {
    // A COMMIT that fails (a disk full, an I/O error, a deferred constraint) can leave the transaction open on the shared writer, and every
    // later borrow is refused while it is: the work is undone instead, and the error is the caller's.
    abandon(db);
    throw error;
  }
  return result as T;
}

/**
 * Undoes a transaction that will not commit, so the shared writer is never left in one. When the rollback itself fails, the writer is closed:
 * SQLite discards a closed connection's open transaction, and the next borrow finds the writer closed and opens home.db again
 * (`openHomeDatabase`). Keeping it open would refuse every borrow of home.db for as long as anyone kept borrowing it.
 */
function abandon(db: PartitionLibrary["writer"]): void {
  if (!db.isTransaction) return;
  try { db.exec("ROLLBACK"); } catch { /* closed below */ }
  if (db.isTransaction) db.close();
}

/** A borrow that is one transaction: `withHomeDatabase` and `homeTransaction` together. */
export function withHomeTransaction<T>(home: string, tables: HomeTables, work: (db: PartitionLibrary["writer"]) => HomeDatabaseResult<T>): T {
  return withHomeDatabase<T>(home, tables, ({ writer }) => homeTransaction<T>(writer, () => work(writer), tables.owner) as HomeDatabaseResult<T>);
}
