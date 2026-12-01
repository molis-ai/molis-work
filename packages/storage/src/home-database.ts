import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeSqlitePath } from "./home-sqlite.js";
import { canonicalHome, createLibraryPool, openLibraryFile, type LibraryLease, type LibraryPool, type PartitionLibrary } from "./partition-library.js";
import type { SqliteBaseline } from "./sqlite-baseline.js";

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

/** Every object (table, index, trigger) registered in this process, by lowercase name, with its owner and creation statement. */
const objects = new Map<string, { readonly owner: string; readonly sql: string }>();
const registered: HomeTables[] = [];
/** Bumped by every new registration, so a connection opened before it gets the new tables on its next lease. */
let generation = 0;

/** What a schema creates, read with SQLite itself on a scratch connection; running it twice must work, as every open runs it again. */
function objectsOf(tables: HomeTables): ReadonlyMap<string, string> {
  const db = new DatabaseSync(":memory:");
  try {
    try {
      db.exec(tables.schema);
      db.exec(tables.schema);
    } catch (error) {
      throw invalid(`${tables.owner} 给 home.db 的建表语句要能重复执行（CREATE … IF NOT EXISTS）：${(error as Error).message}`);
    }
    const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL").all() as Array<{ name: string; sql: string }>;
    return new Map(rows.map(row => [row.name.toLowerCase(), row.sql]));
  } finally {
    db.close();
  }
}

/**
 * Records an owner's tables. A name another owner already registered, or the same owner registering a name again with a different
 * statement, is refused: two packages never share a table, and a table never has two shapes in one process.
 */
export function registerHomeTables(tables: HomeTables): void {
  if (registered.some(known => known.owner === tables.owner && known.schema === tables.schema)) return;
  const created = objectsOf(tables);
  if (created.size === 0) throw invalid(`${tables.owner} 给 home.db 的建表语句没有建任何表`);
  for (const [name, sql] of created) {
    const known = objects.get(name);
    if (known && (known.owner !== tables.owner || known.sql !== sql)) {
      throw invalid(known.owner === tables.owner ? `home.db 里的 ${name} 已由 ${known.owner} 以不同的结构登记`
        : `home.db 里的 ${name} 已由 ${known.owner} 登记，${tables.owner} 不能再用这个名字`);
    }
  }
  for (const [name, sql] of created) objects.set(name, { owner: tables.owner, sql });
  registered.push(tables);
  generation += 1;
}

/**
 * The structure `home.db` should have: every registered owner's statements. A backup or restore compares a `home.db` with it (every table
 * there must be registered and have this shape; a registered table not there yet is made on the next open). There is no version.
 */
export function homeDatabaseBaseline(): SqliteBaseline {
  return { version: 0, schema: registered.map(tables => `${tables.schema};`).join("\n") };
}

const pools = new Map<string, LibraryPool<"home", PartitionLibrary>>();
const applied = new WeakMap<PartitionLibrary, number>();
/** How long `home.db` stays open with no lease; the next lease opens it again. */
const IDLE_MS = 30_000;

function applyRegistered(library: PartitionLibrary): void {
  if ((applied.get(library) ?? -1) === generation) return;
  library.writer.exec(homeDatabaseBaseline().schema);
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
        const library = openLibraryFile(home, home, homeSqlitePath(home, HOME_DATABASE_STORE), db => db.exec(homeDatabaseBaseline().schema));
        applied.set(library, generation);
        return library;
      },
    });
    pools.set(key, pool);
  }
  return pool;
}

/**
 * The one way into `home.db`: registers the caller's tables, then lends the Home's shared connection (a WAL writer with
 * `synchronous=NORMAL` and a read-only reader, see `openPartitionLibrary`). Give the lease back when done. The Home must already exist;
 * `releaseHeldHomeSqlite(home)` closes the connection (a restore swap, a revocation), and the next lease opens it again.
 */
export function openHomeDatabase(home: string, tables: HomeTables): LibraryLease<PartitionLibrary> {
  registerHomeTables(tables);
  if (!statSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ActionError("actions.forbidden", "Home 不存在，不能打开 home.db", { kind: "forbidden" });
  }
  const lease = poolOf(home).acquire("home");
  try {
    applyRegistered(lease.connection);
  } catch (error) {
    lease.release();
    throw error;
  }
  return lease;
}

/** Runs `work` on `home.db` and gives the lease back afterwards (after a returned promise settles). */
export function withHomeDatabase<T>(home: string, tables: HomeTables, work: (library: PartitionLibrary) => T): T {
  const lease = openHomeDatabase(home, tables);
  let result: T;
  try {
    result = work(lease.connection);
  } catch (error) {
    lease.release();
    throw error;
  }
  if (typeof (result as { then?: unknown } | null)?.then === "function") {
    const settle = () => lease.release();
    (result as PromiseLike<unknown>).then(settle, settle);
  } else {
    lease.release();
  }
  return result;
}
