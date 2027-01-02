import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { idempotentSqliteSchema, checkedOwnerFilesBase, createLibraryPool, derivedIndex, ensureOwnerFilesBase, ensurePlatformOwnerFilesBase, ensureStorageSpace, forgetHomeProject, ownerFilesBase, removeOwnerFiles, openHomeDatabase, openPartitionLibrary, pluginLibraryFile, readDatabaseSpace, registerHomeTables,
  releaseHeldHomeSqlite, homeTransaction, runLibraryTransaction, withHomeDatabase, withHomeTransaction, type LibraryTransactionHooks } from "@molis-ai/molis-work-storage";

const UUID = "0b9d6c1e-5f1a-4c77-9a0e-3c1f2d4e5a60";

function scratch(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "partition-library-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const partitionRoot = join(root, "home", "partitions", "p1");
  mkdirSync(partitionRoot, { recursive: true });
  return { root, home, partitionRoot };
}

const notes = (db: DatabaseSync) => { db.exec("CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, body TEXT)"); };

function until(condition: () => boolean, limitMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (condition()) return resolve();
      if (Date.now() - started > limitMs) return reject(new Error("condition not reached"));
      setTimeout(poll, 5);
    };
    poll();
  });
}

test("SLIM-05 113-4① a plugin library lives at libraries/<plugin_uuid>.db: any name that is not a UUID, however safe it looks, is refused", () => {
  assert.equal(pluginLibraryFile("/p", UUID), join("/p", "libraries", `${UUID}.db`));
  for (const bad of ["", "..", "../x", "a/b", "a\\b", "Upper", UUID.toUpperCase(), "-lead", "a.b", "a\0b", ".hidden", "notes", "goals-notes",
    `${UUID}/../x`, `../${UUID}`, `${UUID}.db`]) {
    assert.throws(() => pluginLibraryFile("/p", bad), { code: "actions.input_invalid" }, JSON.stringify(bad));
  }
});

test("SLIM-05 113-4① a refused library name creates neither the directory nor a file", t => {
  const { home, partitionRoot } = scratch(t);
  assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: "../escape" }), { code: "actions.input_invalid" });
  assert.equal(existsSync(join(partitionRoot, "libraries")), false);
});

test("SLIM-05 113-4① the writer is WAL with synchronous NORMAL and foreign keys on, and the reader cannot write", t => {
  const { home, partitionRoot } = scratch(t);
  const library = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize: notes });
  t.after(() => library.close());
  assert.equal((library.writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  assert.equal((library.writer.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 1);
  assert.equal((library.writer.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  library.writer.prepare("INSERT INTO notes VALUES (?, ?)").run("a", "hello");
  assert.deepEqual({ ...(library.reader.prepare("SELECT body FROM notes WHERE id = ?").get("a") as object) }, { body: "hello" });
  assert.throws(() => library.reader.prepare("INSERT INTO notes VALUES ('b', 'no')").run(), /readonly/i);
  assert.equal(statSync(pluginLibraryFile(partitionRoot, UUID)).mode & 0o077, 0);
});

test("SLIM-05 113-4① initialize runs on each open, is idempotent across reopen, and data survives", t => {
  const { home, partitionRoot } = scratch(t);
  let runs = 0;
  const initialize = (db: DatabaseSync) => { runs += 1; notes(db); };
  const first = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize });
  first.writer.prepare("INSERT INTO notes VALUES ('a', 'kept')").run();
  first.close();
  first.close();
  const second = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize });
  t.after(() => second.close());
  assert.equal(runs, 2);
  assert.deepEqual({ ...(second.reader.prepare("SELECT body FROM notes").get() as object) }, { body: "kept" });
});

test("SLIM-05 113-4① the library is bound to the Home's storage space", t => {
  const { home, partitionRoot } = scratch(t);
  const library = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID });
  t.after(() => library.close());
  const space = ensureStorageSpace(home);
  assert.deepEqual(readDatabaseSpace(library.reader), space);
});

test("SLIM-05 113-4① C-09 a partition that no longer exists is not recreated by opening its library", t => {
  const { home, partitionRoot } = scratch(t);
  rmSync(partitionRoot, { recursive: true });
  assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID }), { code: "actions.forbidden" });
  assert.equal(existsSync(partitionRoot), false);
});

test("SLIM-05 113-4① C-11 a library from another Home's space is refused before WAL or the caller's tables touch it", t => {
  const { root, home, partitionRoot } = scratch(t);
  const other = join(root, "other-home");
  mkdirSync(other);
  openPartitionLibrary({ homeDirectory: other, partitionRoot, pluginUuid: UUID }).close();
  rmSync(pluginLibraryFile(partitionRoot, UUID) + "-wal", { force: true });
  rmSync(pluginLibraryFile(partitionRoot, UUID) + "-shm", { force: true });
  let initialized = false;
  assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize: () => { initialized = true; } }), { message: "SPACE_OWNERSHIP_MISMATCH" });
  assert.equal(initialized, false);
});

test("SLIM-05 113-4① a libraries directory that is a link out of the partition is refused before anything is made outside", t => {
  const { root, home, partitionRoot } = scratch(t);
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(partitionRoot, "libraries"));
  assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID }), { code: "actions.forbidden" });
  assert.deepEqual(readdirSync(outside), []);
});

test("SLIM-05 113-4① a library file that is a link out of the partition is refused", t => {
  const { root, home, partitionRoot } = scratch(t);
  const outside = join(root, "outside");
  mkdirSync(outside);
  mkdirSync(join(partitionRoot, "libraries"));
  symlinkSync(join(outside, "x.db"), pluginLibraryFile(partitionRoot, UUID));
  assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID }), { code: "actions.forbidden" });
  assert.deepEqual(readdirSync(outside), []);
});

test("SLIM-05 113-4① C-03 a -wal or -shm that is a link out of the partition is refused, and the file it points to keeps its mode and bytes", t => {
  for (const suffix of ["-wal", "-shm"]) {
    const { root, home, partitionRoot } = scratch(t);
    const outside = join(root, "outside");
    mkdirSync(outside);
    const target = join(outside, "victim");
    writeFileSync(target, "outside the partition");
    chmodSync(target, 0o644);
    mkdirSync(join(partitionRoot, "libraries"));
    symlinkSync(target, pluginLibraryFile(partitionRoot, UUID) + suffix);
    assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID }), { code: "actions.forbidden" }, suffix);
    assert.equal(statSync(target).mode & 0o777, 0o644, `${suffix}: the linked file's mode is untouched`);
    assert.equal(readFileSync(target, "utf8"), "outside the partition", `${suffix}: the linked file's bytes are untouched`);
    assert.equal(existsSync(pluginLibraryFile(partitionRoot, UUID)), false, `${suffix}: no library was made`);
  }
});

test("SLIM-05 113-4① a failing initialize closes the writer and leaves the library openable later", t => {
  const { home, partitionRoot } = scratch(t);
  assert.throws(() => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize: () => { throw new Error("boom"); } }), /boom/);
  const again = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize: notes });
  again.close();
});

test("SLIM-05 113-4① standalone openPartitionLibrary (homeDirectory: null) opens WAL without creating Home space metadata", t => {
  const { home, partitionRoot } = scratch(t);
  const library = openPartitionLibrary({ homeDirectory: null, partitionRoot, pluginUuid: UUID, initialize: notes });
  t.after(() => library.close());
  assert.equal((library.writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  assert.equal(readDatabaseSpace(library.reader), null);
  assert.equal(existsSync(join(home, "storage-space.json")), false);
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = pluginLibraryFile(partitionRoot, UUID) + suffix;
    if (existsSync(file)) assert.equal(statSync(file).mode & 0o077, 0, suffix || ".db");
  }
});

class Handle {
  closed = false;
  constructor(readonly key: string) {}
  close() { this.closed = true; }
}

function trackedPool(idleMs = 20) {
  const opened: Handle[] = [];
  const pool = createLibraryPool<string, Handle>({ homeDirectory: join(tmpdir(), "pool-test-home"), idleMs, open: key => { const handle = new Handle(key); opened.push(handle); return handle; } });
  return { pool, opened };
}

test("SLIM-05 113-4① the pool opens lazily and leases share one connection per key", t => {
  const { pool, opened } = trackedPool(1000);
  t.after(() => pool.closeAll());
  assert.equal(opened.length, 0);
  assert.equal(pool.openCount(), 0);
  const a = pool.acquire("one");
  const b = pool.acquire("one");
  const c = pool.acquire("two");
  assert.equal(a.connection, b.connection);
  assert.notEqual(a.connection, c.connection);
  assert.equal(opened.length, 2);
  assert.equal(pool.openCount(), 2);
  a.release();
  a.release();
  assert.equal(b.connection.closed, false);
  b.release();
  c.release();
});

test("SLIM-05 113-4① the pool closes a connection once its last lease has been idle, and holds none afterwards", async t => {
  const { pool, opened } = trackedPool(20);
  t.after(() => pool.closeAll());
  const a = pool.acquire("one");
  const b = pool.acquire("one");
  a.release();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(opened[0]!.closed, false, "a lease is still held");
  b.release();
  await until(() => pool.openCount() === 0);
  assert.equal(opened[0]!.closed, true);
  const again = pool.acquire("one");
  assert.equal(opened.length, 2);
  again.release();
});

test("SLIM-05 113-4① acquiring again before the idle timer fires keeps the connection open", async t => {
  const { pool, opened } = trackedPool(40);
  t.after(() => pool.closeAll());
  pool.acquire("one").release();
  const second = pool.acquire("one");
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(opened.length, 1);
  assert.equal(opened[0]!.closed, false);
  assert.equal(pool.openCount(), 1);
  second.release();
  await until(() => pool.openCount() === 0);
  assert.equal(opened[0]!.closed, true);
});

test("SLIM-05 113-4① closeAll and close(key) close now, and a later acquire reopens", () => {
  const { pool, opened } = trackedPool(10_000);
  const held = pool.acquire("one");
  pool.acquire("two").release();
  pool.close("two");
  assert.equal(opened[1]!.closed, true);
  pool.closeAll();
  assert.equal(opened[0]!.closed, true);
  assert.equal(pool.openCount(), 0);
  held.release();
  const again = pool.acquire("one");
  assert.equal(opened.length, 3);
  assert.equal(again.connection.closed, false);
  again.release();
  pool.closeAll();
});

test("a library lease returns to the pool even when reading or calling then throws", async t => {
  const { pool, opened } = trackedPool(0);
  t.after(() => pool.dispose());
  const problem = new Error("cannot inspect result");
  for (const result of [{ get then(): unknown { throw problem; } }, { then() { throw problem; } }]) {
    assert.throws(() => pool.with("one", () => result), error => error === problem);
  }
  await until(() => pool.openCount() === 0);
  assert.ok(opened.every(handle => handle.closed));
});

test("SLIM-05 113-4① with() releases after sync results, thrown errors and settled promises", async t => {
  const { pool } = trackedPool(10_000);
  t.after(() => pool.closeAll());
  assert.equal(pool.with("one", handle => handle.key), "one");
  assert.throws(() => pool.with("one", () => { throw new Error("nope"); }), /nope/);
  await assert.rejects(pool.with("one", async () => { throw new Error("late"); }), /late/);
  assert.equal(await pool.with("one", async handle => handle.key), "one");
  // All leases are back: closing by key then reopening shows no lease kept the old handle alive.
  pool.close("one");
  assert.equal(pool.openCount(), 0);
});

test("SLIM-05 113-4① a connection whose close throws is forgotten and reported, not rethrown from the timer", async t => {
  const errors: unknown[] = [];
  const pool = createLibraryPool<string, { close(): void }>({ homeDirectory: join(tmpdir(), "pool-test-home"), idleMs: 10, open: () => ({ close() { throw new Error("close failed"); } }), onError: (_key, error) => errors.push(error) });
  t.after(() => pool.closeAll());
  pool.acquire("one").release();
  await until(() => pool.openCount() === 0);
  assert.equal(errors.length, 1);
});

test("SLIM-05 113-4① the pool drives real partition libraries and leaves no open handle after idle", async t => {
  const { home, partitionRoot } = scratch(t);
  const pool = createLibraryPool({ homeDirectory: home, idleMs: 20, open: (name: string) => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: name, initialize: notes }) });
  t.after(() => pool.closeAll());
  assert.equal(existsSync(join(partitionRoot, "libraries")), false);
  pool.with(UUID, library => library.writer.prepare("INSERT INTO notes VALUES ('a', 'x')").run());
  assert.equal(existsSync(pluginLibraryFile(partitionRoot, UUID)), true);
  await until(() => pool.openCount() === 0);
  const body = pool.with(UUID, library => (library.reader.prepare("SELECT body FROM notes").get() as { body: string }).body);
  assert.equal(body, "x");
});

test("SLIM-05 113-4① releaseHeldHomeSqlite closes the pooled libraries of that Home, by any alias, and leaves other Homes' pools open", t => {
  const { root, home, partitionRoot } = scratch(t);
  const other = scratch(t);
  const alias = join(root, "alias");
  symlinkSync(home, alias);
  const mine = createLibraryPool({ homeDirectory: alias, idleMs: 60_000, open: (name: string) => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: name, initialize: notes }) });
  const theirs = createLibraryPool({ homeDirectory: other.home, idleMs: 60_000, open: (name: string) => openPartitionLibrary({ homeDirectory: other.home, partitionRoot: other.partitionRoot, pluginUuid: name, initialize: notes }) });
  t.after(() => { mine.closeAll(); theirs.closeAll(); });
  const lease = mine.acquire(UUID);
  theirs.with(UUID, library => library.writer.prepare("INSERT INTO notes VALUES ('b', 'y')").run());
  releaseHeldHomeSqlite(home);
  assert.equal(mine.openCount(), 0, "the restore or revocation path leaves none of this Home's libraries open");
  assert.equal(lease.connection.writer.isOpen, false);
  assert.equal(theirs.openCount(), 1, "another Home's pool is not touched");
  lease.release();
  assert.equal(mine.with(UUID, library => library.writer.isOpen), true, "the next acquire reopens");
});

test("SLIM-05 113-4① a disposed pool closes its libraries, leaves its Home's registry and refuses to open again", t => {
  const { home, partitionRoot } = scratch(t);
  const open = (name: string) => openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: name, initialize: notes });
  const kept = createLibraryPool({ homeDirectory: home, idleMs: 60_000, open });
  t.after(() => kept.closeAll());
  const ended = createLibraryPool({ homeDirectory: home, idleMs: 60_000, open });
  const lease = ended.acquire(UUID);
  ended.dispose();
  assert.equal(ended.openCount(), 0);
  assert.equal(lease.connection.writer.isOpen, false);
  assert.throws(() => ended.acquire(UUID), /disposed/);
  kept.with(UUID, library => library.writer.prepare("INSERT INTO notes VALUES ('a', 'x')").run());
  releaseHeldHomeSqlite(home);
  assert.equal(kept.openCount(), 0, "the Home's remaining pool is still released");
});

test("SLIM-05 113-4① pool.acquire(key, open) uses the per-call factory on cache miss without module globals, shares on hit, and rejects missing openers", t => {
  const { home } = scratch(t);
  const perCallPool = createLibraryPool<string, Handle>({ homeDirectory: home, idleMs: 60_000 });
  t.after(() => perCallPool.dispose());

  // Without a default open callback, acquiring a cold key without a per-call factory throws cleanly and caches nothing.
  assert.throws(() => perCallPool.acquire("cold"), /No open callback/);
  assert.equal(perCallPool.openCount(), 0);

  // Per-call factory opens on cache miss and is skipped on cache hit.
  let firstCalls = 0;
  let secondCalls = 0;
  const first = perCallPool.acquire("k1", key => { firstCalls += 1; return new Handle(`${key}:first`); });
  const second = perCallPool.acquire("k1", key => { secondCalls += 1; return new Handle(`${key}:second`); });
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 0, "cache hit must reuse the pooled connection without calling the per-call factory");
  assert.equal(first.connection, second.connection);
  assert.equal(first.connection.key, "k1:first");

  // Throwing from a per-call factory must not poison the pool.
  assert.throws(() => perCallPool.acquire("boom", () => { throw new Error("open exploded"); }), /open exploded/);
  assert.equal(perCallPool.openCount(), 1);
  const recovered = perCallPool.acquire("boom", key => new Handle(`${key}:ok`));
  assert.equal(recovered.connection.key, "boom:ok");

  // After closing the key, a later acquire uses the new per-call factory.
  first.release();
  second.release();
  perCallPool.close("k1");
  const reopened = perCallPool.acquire("k1", key => new Handle(`${key}:reopened`));
  assert.equal(reopened.connection.key, "k1:reopened");
  reopened.release();
  recovered.release();

  // When the pool has a default open callback, an explicit per-call factory overrides it on cache miss only.
  const defaultOpened: string[] = [];
  const withDefault = createLibraryPool<string, Handle>({
    homeDirectory: home,
    idleMs: 60_000,
    open: key => { defaultOpened.push(key); return new Handle(`${key}:default`); },
  });
  t.after(() => withDefault.dispose());
  const custom = withDefault.acquire("override", key => new Handle(`${key}:custom`));
  assert.equal(custom.connection.key, "override:custom");
  assert.deepEqual(defaultOpened, [], "per-call open overrides the pool's default open on cache miss");
  const shared = withDefault.acquire("override");
  assert.equal(shared.connection, custom.connection);
  const fallback = withDefault.acquire("plain");
  assert.equal(fallback.connection.key, "plain:default");
  assert.deepEqual(defaultOpened, ["plain"]);
  custom.release();
  shared.release();
  fallback.release();
});

test("SLIM-05 D7 listing home.db tables opens no SQLite: importing the Host's list and resolving registrations touch no database until a real block opens", t => {
  // The same preload a forwarding MCP runs under (`tests/fixtures/mcp-autostart-no-local-sql.mjs`): any SQLite connection fails loudly.
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  const preload = new URL("./fixtures/mcp-autostart-no-local-sql.mjs", import.meta.url).href;
  const storage = import.meta.resolve("@molis-ai/molis-work-storage");
  const child = `
    const storage = await import(${JSON.stringify(storage)});
    const valid = { block: "home", owner: "tests/listed-only", schema: "CREATE TABLE IF NOT EXISTS slim05_listed_only (id TEXT PRIMARY KEY)" };
    storage.registerHomeTables(valid);
    storage.registerHomeTables({ block: "observation", owner: "tests/listed-only-bad", schema: "SELECT 1" });
    let used = "no SQLite";
    // Opening a real Home block is the first place SQLite is touched; registration parsing uses zero :memory: databases.
    try { storage.openHomeDatabase(${JSON.stringify(home)}, valid); } catch (error) { used = error.message; }
    process.stdout.write(used);`;
  const env = { ...process.env };
  delete env.MOLIS_WORK_MCP_WEB_STARTUP;
  const out = execFileSync(process.execPath, ["--import", preload, "--input-type=module", "-e", child], { env, encoding: "utf8" });
  assert.equal(out, "Forwarding MCP attempted to open a local SQLite database",
    "listing and syntactic registration parsing open zero SQLite connections; only opening the real Home block opens SQLite");
});

test("SLIM-05 D7 home.db refuses a table name another owner registered, a second shape of one name, and non-idempotent/empty DDL without opening :memory: SQLite", t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  const storage = import.meta.resolve("@molis-ai/molis-work-storage");
  const child = `
    const storage = await import(${JSON.stringify(storage)});
    const home = ${JSON.stringify(home)};
    const owned = { block: "home", owner: "tests/owner-a", schema: "CREATE TABLE IF NOT EXISTS slim05_shared (id TEXT PRIMARY KEY)" };
    const taken = { block: "home", owner: "tests/owner-b", schema: "CREATE TABLE IF NOT EXISTS slim05_shared (id TEXT PRIMARY KEY)" };
    const reshaped = { block: "home", owner: "tests/owner-a", schema: "CREATE TABLE IF NOT EXISTS slim05_shared (id TEXT PRIMARY KEY, extra TEXT)" };
    const once = { block: "home", owner: "tests/owner-c", schema: "CREATE TABLE slim05_plain (id TEXT)" };
    const empty = { block: "home", owner: "tests/owner-d", schema: "SELECT 1" };
    for (const tables of [owned, owned, taken, reshaped, once, empty]) storage.registerHomeTables(tables);
    const outcome = run => { try { return { ok: run() }; } catch (error) { return { code: error.code, text_key: error.text_key, message: error.message }; } };
    const result = {
      taken: outcome(() => storage.openHomeDatabase(home, taken)),
      reshaped: outcome(() => storage.openHomeDatabase(home, reshaped)),
      once: outcome(() => storage.openHomeDatabase(home, once)),
      empty: outcome(() => storage.openHomeDatabase(home, empty)),
      kept: (() => { const caught = []; for (let i = 0; i < 2; i += 1) try { storage.openHomeDatabase(home, taken); } catch (error) { caught.push(error); } return caught.length === 2 && caught[0] === caught[1]; })(),
      owned: outcome(() => storage.withHomeDatabase(home, owned, library => library.reader.prepare("SELECT count(*) AS n FROM slim05_shared").get().n)),
    };
    storage.releaseHeldHomeSqlite(home);
    process.stdout.write(JSON.stringify(result));`;
  const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8" })) as
    Record<string, { ok?: unknown; code?: string; text_key?: string; message?: string }> & { kept: boolean };
  assert.equal(result.taken!.code, "actions.input_invalid");
  assert.equal(result.taken!.text_key, "common.error.invalid");
  assert.match(result.taken!.message!, /slim05_shared.*tests\/owner-a.*home\.db.*tests\/owner-b.*home\.db/u, "another owner cannot take the name");
  assert.equal(result.reshaped!.code, "actions.input_invalid", "one name never has two shapes");
  assert.equal(result.once!.code, "actions.input_invalid", "every open runs it again");
  assert.equal(result.empty!.code, "actions.input_invalid", "it has to make a table");
  assert.equal(result.kept, true, "the refusal is worked out once and kept");
  assert.deepEqual(result.owned, { ok: 0 }, "the owner that listed it first opens as before; only the refused owners fail");
});

test("two incompatible declarations of one table in the same registration leave no partial schema", t => {
  const { home } = scratch(t);
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = { block: "home" as const, owner: "tests/duplicate", schema: `
    CREATE TABLE IF NOT EXISTS slim05_conflicting (id TEXT);
    CREATE TABLE IF NOT EXISTS slim05_conflicting (id TEXT, other TEXT)` };
  registerHomeTables(tables);
  assert.throws(() => withHomeDatabase(home, tables, () => {}), { code: "actions.input_invalid" });
  assert.equal(existsSync(join(home, "home", "home.db")), false);
});

test("SLIM-05 113-4② home.db is one WAL library per Home, gets tables registered later on the next lease, is closed by releaseHeldHomeSqlite and never makes a missing Home", t => {
  const { root, home } = scratch(t);
  mkdirSync(home, { recursive: true });
  const first = { block: "home" as const, owner: "tests/home-first", schema: "CREATE TABLE IF NOT EXISTS slim05_first (id TEXT PRIMARY KEY, body TEXT)" };
  registerHomeTables(first);
  const lease = openHomeDatabase(home, first);
  t.after(() => releaseHeldHomeSqlite(home));
  lease.connection.writer.prepare("INSERT INTO slim05_first VALUES ('a', 'x')").run();
  assert.equal(existsSync(join(home, "home", "home.db")), true);
  assert.equal((lease.connection.writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  assert.deepEqual(readDatabaseSpace(lease.connection.reader), ensureStorageSpace(home), "bound to its Home's space");
  assert.equal(withHomeDatabase(home, first, library => library === lease.connection), true, "one shared connection per Home");
  const later = { block: "home" as const, owner: "tests/home-later", schema: "CREATE TABLE IF NOT EXISTS slim05_later (id TEXT PRIMARY KEY)" };
  registerHomeTables(later);
  assert.equal(withHomeDatabase(home, later, library => (library.reader.prepare("SELECT count(*) AS n FROM slim05_later").get() as { n: number }).n), 0,
    "a table registered after the connection opened is there on the next lease");
  releaseHeldHomeSqlite(home);
  assert.equal(lease.connection.writer.isOpen, false, "a restore swap or a revocation leaves no connection on the old file");
  lease.release();
  assert.equal(withHomeDatabase(home, first, library => (library.reader.prepare("SELECT body FROM slim05_first").get() as { body: string }).body), "x", "the next lease opens it again");
  const missing = join(root, "gone");
  assert.throws(() => openHomeDatabase(missing, first), { code: "actions.forbidden" });
  assert.equal(existsSync(missing), false, "opening never makes a Home");
});

test("SLIM-05 113-4② item 9: each Home block is its own WAL file with its own connection and transactions, built from the tables registered in it", t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const inHome = { block: "home" as const, owner: "tests/block-home", schema: "CREATE TABLE IF NOT EXISTS slim05_block_home (id TEXT PRIMARY KEY)" };
  const inObservation = { block: "observation" as const, owner: "tests/block-observation", schema: "CREATE TABLE IF NOT EXISTS slim05_block_observation (id TEXT PRIMARY KEY)" };
  registerHomeTables(inHome);
  registerHomeTables(inObservation);
  const tablesOf = (library: { reader: DatabaseSync }) => new Set((library.reader.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(row => row.name));
  withHomeTransaction(home, inHome, homeWriter => {
    homeWriter.prepare("INSERT INTO slim05_block_home VALUES ('h')").run();
    // The observation block is another file and another writer: a transaction on home.db neither holds it nor takes its writes.
    withHomeTransaction(home, inObservation, observationWriter => {
      assert.notEqual(observationWriter, homeWriter);
      observationWriter.prepare("INSERT INTO slim05_block_observation VALUES ('o')").run();
    });
  });
  assert.equal(existsSync(join(home, "home", "home.db")), true);
  assert.equal(existsSync(join(home, "observation", "observation.db")), true, "<Home>/<block>/<block>.db");
  withHomeDatabase(home, inObservation, library => {
    assert.equal((library.writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
    assert.deepEqual(readDatabaseSpace(library.reader), ensureStorageSpace(home), "bound to its Home's space");
    const tables = tablesOf(library);
    assert.equal(tables.has("slim05_block_observation") && !tables.has("slim05_block_home"), true, "a block holds only the tables registered in it");
  });
  assert.equal(withHomeDatabase(home, inHome, library => tablesOf(library).has("slim05_block_observation")), false);
  assert.throws(() => withHomeTransaction(home, inObservation, writer => {
    writer.prepare("INSERT INTO slim05_block_observation VALUES ('rolled back')").run();
    throw new Error("observation rolls back");
  }), /observation rolls back/);
  assert.deepEqual(withHomeDatabase(home, inHome, ({ reader }) => reader.prepare("SELECT id FROM slim05_block_home").all().map(row => row.id)), ["h"],
    "a rollback in one block leaves the other's committed write");
  assert.deepEqual(withHomeDatabase(home, inObservation, ({ reader }) => reader.prepare("SELECT id FROM slim05_block_observation").all().map(row => row.id)), ["o"]);
});

test("SLIM-05 113-4② item 9: a table name is the Home's, not a block's, and a block outside the Home's set is refused", () => {
  // Its own process: a refused entry stays in the list, and every whole-list check throws it from then on.
  const storage = import.meta.resolve("@molis-ai/molis-work-storage");
  const home = mkdtempSync(join(tmpdir(), "partition-library-blocks-"));
  try {
    const child = `
      const storage = await import(${JSON.stringify(storage)});
      const home = ${JSON.stringify(home)};
      const first = { block: "home", owner: "tests/name-first", schema: "CREATE TABLE IF NOT EXISTS slim05_one_name (id TEXT PRIMARY KEY)" };
      const copy = { block: "observation", owner: "tests/name-first", schema: first.schema };
      const unknown = { block: "bogus", owner: "tests/name-unknown", schema: "CREATE TABLE IF NOT EXISTS slim05_unknown_block (id TEXT PRIMARY KEY)" };
      for (const tables of [first, copy, unknown]) storage.registerHomeTables(tables);
      const outcome = run => { try { return { ok: run() }; } catch (error) { return { code: error.code, text_key: error.text_key, message: error.message }; } };
      const result = {
        copy: outcome(() => storage.withHomeDatabase(home, copy, () => 1)),
        unknown: outcome(() => storage.withHomeDatabase(home, unknown, () => 1)),
        first: outcome(() => storage.withHomeDatabase(home, first, () => 1)),
        blocks: storage.HOME_BLOCKS,
      };
      storage.releaseHeldHomeSqlite(home);
      process.stdout.write(JSON.stringify(result));`;
    const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", child], { encoding: "utf8" })) as
      Record<string, { ok?: unknown; code?: string; text_key?: string; message?: string }> & { blocks: string[] };
    assert.equal(result.copy!.code, "actions.input_invalid");
    assert.equal(result.copy!.text_key, "common.error.invalid");
    assert.match(result.copy!.message!, /slim05_one_name.*tests\/name-first.*home\.db.*tests\/name-first.*observation\.db/u,
      "even its own owner cannot keep a second copy of a table in another block");
    assert.equal(result.unknown!.code, "actions.input_invalid");
    assert.equal(result.unknown!.text_key, "common.error.invalid");
    assert.match(result.unknown!.message!, /tests\/name-unknown.*bogus/u, "a block is added by adding it to HOME_BLOCKS, nowhere else");
    assert.deepEqual(result.first, { ok: 1 }, "the owner that listed the name first opens as before");
    assert.deepEqual(result.blocks, ["home", "observation", "search", "sync"]);
    assert.equal(existsSync(join(home, "observation")), false, "the refused registrations made no block");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("SLIM-05 113-4② item 9: forgetHomeProject runs the owner's forgetProject in one transaction of its block, and opens nothing for a block the Home never made", t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = {
    block: "observation" as const, owner: "tests/block-forget", schema: "CREATE TABLE IF NOT EXISTS slim05_forget (id TEXT PRIMARY KEY, project_id TEXT NOT NULL)",
    forgetProject: { id: "tests-forget", label: null, forget: (db: DatabaseSync, projectId: string) => {
      assert.equal(db.isTransaction, true, "the owner's rows go in one transaction");
      db.prepare("DELETE FROM slim05_forget WHERE project_id = ?").run(projectId);
    } },
  };
  registerHomeTables(tables);
  forgetHomeProject(home, tables, "p1");
  assert.equal(existsSync(join(home, "observation")), false, "a Home that never made the block has nothing to forget and gets no file");
  withHomeDatabase(home, tables, ({ writer }) => {
    for (const [id, project] of [["a", "p1"], ["b", "p2"], ["c", "p1"]]) writer.prepare("INSERT INTO slim05_forget VALUES (?, ?)").run(id, project);
  });
  forgetHomeProject(home, tables, "p1");
  assert.deepEqual(withHomeDatabase(home, tables, ({ reader }) => reader.prepare("SELECT id FROM slim05_forget ORDER BY id").all().map(row => row.id)), ["b"]);
  const silent = { block: "observation" as const, owner: "tests/block-forget-none", schema: "CREATE TABLE IF NOT EXISTS slim05_forget_none (id TEXT PRIMARY KEY)" };
  registerHomeTables(silent);
  assert.throws(() => forgetHomeProject(home, silent, "p1"), { code: "actions.definition_invalid" }, "an owner that declared nothing to forget is not asked");
});

// home.db closes its connection 30 s after the last lease is given back (packages/storage/src/home-database.ts); a lease kept by mistake keeps it open.
const HOME_DATABASE_IDLE_MS = 30_000;

test("SLIM-05 C-12 113-4② a home.db borrow takes synchronous work only: work that returns a promise is refused and the connection is given back", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = { block: "home" as const, owner: "tests/home-borrow", schema: "CREATE TABLE IF NOT EXISTS slim05_borrow (id TEXT PRIMARY KEY)" };
  registerHomeTables(tables);
  let lent: DatabaseSync | undefined;
  // @ts-expect-error a borrow only takes synchronous work
  assert.throws(() => withHomeDatabase(home, tables, async ({ writer }) => { lent = writer; return 1; }), { code: "actions.definition_invalid" });
  assert.equal(lent?.isTransaction, false, "the refused borrow left no transaction on the shared writer");
  t.mock.timers.tick(HOME_DATABASE_IDLE_MS);
  assert.equal(lent?.isOpen, false, "the refused borrow gave its lease back: with no lease left, the idle close ran");
});

test("SLIM-05 C-12 113-4② a borrow asked for while the shared writer is in a transaction is refused, so another owner's write never joins that transaction or leaves with its rollback", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const mine = { block: "home" as const, owner: "tests/home-nested-a", schema: "CREATE TABLE IF NOT EXISTS slim05_nested_a (id TEXT PRIMARY KEY)" };
  const theirs = { block: "home" as const, owner: "tests/home-nested-b", schema: "CREATE TABLE IF NOT EXISTS slim05_nested_b (id TEXT PRIMARY KEY)" };
  registerHomeTables(mine);
  registerHomeTables(theirs);
  const theirWrite = (writer: DatabaseSync, id: string) => writer.prepare("INSERT INTO slim05_nested_b VALUES (?)").run(id);
  let shared: DatabaseSync | undefined;
  assert.throws(() => withHomeTransaction(home, mine, db => {
    shared = db;
    db.prepare("INSERT INTO slim05_nested_a VALUES ('mine')").run();
    assert.throws(() => withHomeDatabase(home, theirs, ({ writer }) => { theirWrite(writer, "plain"); }), { code: "actions.definition_invalid" });
    assert.throws(() => withHomeTransaction(home, theirs, writer => { theirWrite(writer, "transaction"); }), { code: "actions.definition_invalid" });
    assert.throws(() => openHomeDatabase(home, theirs), { code: "actions.definition_invalid" });
    throw new Error("mine rolls back");
  }), /mine rolls back/);
  withHomeDatabase(home, theirs, ({ writer }) => { theirWrite(writer, "after"); });
  const read = (table: string) => withHomeDatabase(home, mine, ({ reader }) => (reader.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map(row => row.id));
  assert.deepEqual(read("slim05_nested_a"), [], "my rolled-back write is gone");
  assert.deepEqual(read("slim05_nested_b"), ["after"], "their write, refused inside my transaction, lands on its own once it ends");
  t.mock.timers.tick(HOME_DATABASE_IDLE_MS);
  assert.equal(shared?.isOpen, false, "every refused borrow gave its lease back: with no lease left, the idle close ran");
});

test("SLIM-05 C-12 113-4② a home.db transaction commits synchronous work, rolls back a throw, refuses and rolls back work that returns a promise, and does not nest", t => {
  // Every owner writes through the Home's one shared writer, so a transaction never spans an await (packages/storage/README.md).
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = { block: "home" as const, owner: "tests/home-transaction", schema: "CREATE TABLE IF NOT EXISTS slim05_tx (id TEXT PRIMARY KEY)" };
  registerHomeTables(tables);
  const ids = () => withHomeDatabase(home, tables, ({ reader }) => (reader.prepare("SELECT id FROM slim05_tx ORDER BY id").all() as { id: string }[]).map(row => row.id));
  const insert = (db: DatabaseSync, id: string) => db.prepare("INSERT INTO slim05_tx VALUES (?)").run(id);
  assert.equal(withHomeTransaction(home, tables, db => { insert(db, "kept"); return 1; }), 1);
  assert.throws(() => withHomeTransaction(home, tables, db => { insert(db, "thrown"); throw new Error("refused"); }), /refused/);
  // @ts-expect-error the transaction entry only takes synchronous work
  assert.throws(() => withHomeTransaction(home, tables, async db => { insert(db, "awaited"); }), { code: "actions.definition_invalid" });
  // Nesting is refused at the inner start, before it writes; the outer transaction is left as it was and commits its own work.
  withHomeTransaction(home, tables, db => {
    insert(db, "outer");
    assert.throws(() => homeTransaction(db, () => { insert(db, "inner"); }), { code: "actions.definition_invalid" });
    assert.equal(db.isTransaction, true, "the outer transaction is still open after the refused inner one");
  });
  assert.deepEqual(ids(), ["kept", "outer"], "only the synchronous transactions' rows are there");
  assert.equal(withHomeDatabase(home, tables, ({ writer }) => writer.isTransaction), false, "no transaction is left open on the shared writer");
});

test("a thrown result inspection rolls back the work and leaves the Home writer usable", t => {
  const { home } = scratch(t);
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = { block: "home" as const, owner: "tests/inspect", schema: "CREATE TABLE IF NOT EXISTS slim05_inspect (id TEXT)" };
  registerHomeTables(tables);
  const problem = new Error("cannot inspect result");
  assert.throws(() => withHomeTransaction(home, tables, writer => {
    writer.exec("INSERT INTO slim05_inspect VALUES ('refused')");
    return { get then(): unknown { throw problem; } };
  }), error => error === problem);
  const rows = withHomeTransaction(home, tables, writer => {
    writer.exec("INSERT INTO slim05_inspect VALUES ('kept')");
    return writer.prepare("SELECT id FROM slim05_inspect").all().map(row => row.id);
  });
  assert.deepEqual(rows, ["kept"]);
});

test("a Home transaction does not inspect the caller's return value again after committing", t => {
  const { home } = scratch(t);
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = { block: "home" as const, owner: "tests/result", schema: "CREATE TABLE IF NOT EXISTS slim05_result (id TEXT)" };
  registerHomeTables(tables);
  const answer = withHomeTransaction(home, tables, writer => {
    writer.exec("INSERT INTO slim05_result VALUES ('kept')");
    return { get then(): unknown {
      if (!writer.isTransaction) throw new Error("inspected after commit");
      return undefined;
    } };
  });
  assert.ok(answer);
  assert.equal(withHomeDatabase(home, tables, ({ reader }) => reader.prepare("SELECT id FROM slim05_result").get()?.id), "kept");
});

test("SLIM-05 C-12 113-4② a COMMIT that fails is rolled back, so the shared writer is not left in a transaction and the next borrow goes ahead; when the rollback fails too, the writer is closed and home.db opens again", t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  // A deferred foreign key is checked at COMMIT: an orphan row makes the COMMIT itself fail, as a full disk or an I/O error would.
  const tables = { block: "home" as const, owner: "tests/home-commit-fails", schema: `CREATE TABLE IF NOT EXISTS slim05_commit_parent (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS slim05_commit_child (id TEXT PRIMARY KEY, parent TEXT REFERENCES slim05_commit_parent (id) DEFERRABLE INITIALLY DEFERRED)` };
  registerHomeTables(tables);
  const orphan = (db: DatabaseSync, id: string) => db.prepare("INSERT INTO slim05_commit_child VALUES (?, 'missing')").run(id);
  const children = () => withHomeDatabase(home, tables, ({ reader }) => reader.prepare("SELECT id FROM slim05_commit_child ORDER BY id").all().map(row => row.id));
  let shared: DatabaseSync | undefined;
  assert.throws(() => withHomeTransaction(home, tables, db => { shared = db; orphan(db, "orphan"); }), /FOREIGN KEY/u);
  assert.equal(shared?.isTransaction, false, "the failed COMMIT was rolled back on the shared writer");
  assert.equal(withHomeTransaction(home, tables, db => { db.prepare("INSERT INTO slim05_commit_parent VALUES ('p')").run(); return "next"; }), "next",
    "the next borrow and transaction go ahead");
  assert.deepEqual(children(), [], "nothing of the failed transaction was kept");
  // The rollback fails as well: the writer is closed, which discards its transaction, and the next borrow opens home.db again.
  const stuck = shared!, exec = stuck.exec.bind(stuck);
  stuck.exec = (sql: string) => { if (sql === "ROLLBACK") throw new Error("rollback failed"); return exec(sql); };
  assert.throws(() => withHomeTransaction(home, tables, db => { orphan(db, "orphan-2"); }), /FOREIGN KEY/u, "the caller gets the COMMIT's error");
  assert.equal(stuck.isOpen, false, "a writer stuck in a transaction is closed, not kept");
  assert.equal(withHomeDatabase(home, tables, ({ writer }) => writer !== stuck && writer.isOpen && !writer.isTransaction), true, "the next borrow gets a fresh writer");
  assert.deepEqual(children(), []);
});

test("SLIM-05 C-12 113-4② one owner's transaction on the shared writer gives no other owner a turn before it returns, so a rollback never takes another owner's write", async t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const mine = { block: "home" as const, owner: "tests/home-isolation-a", schema: "CREATE TABLE IF NOT EXISTS slim05_iso_a (id TEXT PRIMARY KEY)" };
  const theirs = { block: "home" as const, owner: "tests/home-isolation-b", schema: "CREATE TABLE IF NOT EXISTS slim05_iso_b (id TEXT PRIMARY KEY, in_transaction INTEGER NOT NULL)" };
  registerHomeTables(mine);
  registerHomeTables(theirs);
  // The other owner asks to write at every point it could be scheduled while mine runs: a microtask, a promise continuation, a timer, an immediate.
  const turns: Promise<void>[] = [];
  const theirWrite = (id: string) => withHomeDatabase(home, theirs, ({ writer }) => {
    writer.prepare("INSERT INTO slim05_iso_b VALUES (?, ?)").run(id, writer.isTransaction ? 1 : 0);
  });
  assert.throws(() => withHomeTransaction(home, mine, db => {
    db.prepare("INSERT INTO slim05_iso_a VALUES ('mine')").run();
    turns.push(new Promise(resolve => queueMicrotask(() => { theirWrite("microtask"); resolve(); })));
    turns.push(Promise.resolve().then(() => theirWrite("then")));
    turns.push(new Promise(resolve => setTimeout(() => { theirWrite("timer"); resolve(); }, 0)));
    turns.push(new Promise(resolve => setImmediate(() => { theirWrite("immediate"); resolve(); })));
    const during = (db.prepare("SELECT count(*) AS n FROM slim05_iso_b").get() as { n: number }).n;
    assert.equal(during, 0, "none of their writes ran inside my transaction");
    throw new Error("mine rolls back");
  }), /mine rolls back/);
  await Promise.all(turns);
  const read = (table: string) => withHomeDatabase(home, mine, ({ reader }) => reader.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map(row => ({ ...row })));
  assert.deepEqual(read("slim05_iso_a"), [], "my rolled-back write is gone");
  assert.deepEqual(read("slim05_iso_b"), ["immediate", "microtask", "then", "timer"].map(id => ({ id, in_transaction: 0 })),
    "each of their writes landed on its own, after my transaction ended, and none was rolled back with mine");
});

test("SLIM-05 C-03 an owner's files are <root>/plugin-files/<owner>/, made owner-only, and a link out of the root is refused before anything is made or removed", t => {
  // The caller passes the root canonical (the Host resolves the Home's real path first); the temporary area may sit behind a link.
  const scratched = scratch(t), root = realpathSync(scratched.root), partitionRoot = realpathSync(scratched.partitionRoot);
  assert.equal(ownerFilesBase(partitionRoot, "plugin-studio"), join(partitionRoot, "plugin-files", "plugin-studio"));
  for (const owner of ["", "..", "a/b", ".hidden"]) assert.throws(() => ownerFilesBase(partitionRoot, owner), { code: "actions.input_invalid" }, owner);
  const base = ensureOwnerFilesBase(partitionRoot, "plugin-studio");
  assert.equal(statSync(base).mode & 0o777, 0o700);
  writeFileSync(join(base, "draft.txt"), "mine");

  const outside = join(root, "outside");
  mkdirSync(join(outside, "plugin-files", "victim"), { recursive: true });
  writeFileSync(join(outside, "plugin-files", "victim", "kept.txt"), "not yours");
  const other = join(root, "home", "partitions", "p2");
  mkdirSync(other, { recursive: true });
  symlinkSync(join(outside, "plugin-files"), join(other, "plugin-files"));
  assert.throws(() => ensureOwnerFilesBase(other, "intruder"), { code: "actions.forbidden" });
  assert.equal(existsSync(join(outside, "plugin-files", "intruder")), false, "nothing is made through the link");
  assert.throws(() => checkedOwnerFilesBase(other, "victim"), { code: "actions.forbidden" });
  assert.throws(() => removeOwnerFiles(other, "victim"), { code: "actions.forbidden" });
  assert.equal(readFileSync(join(outside, "plugin-files", "victim", "kept.txt"), "utf8"), "not yours", "nothing is removed through the link");

  symlinkSync(join(outside, "plugin-files", "victim"), join(partitionRoot, "plugin-files", "linked"));
  removeOwnerFiles(partitionRoot, "linked");
  assert.equal(existsSync(join(partitionRoot, "plugin-files", "linked")), false, "a link is unlinked");
  assert.equal(readFileSync(join(outside, "plugin-files", "victim", "kept.txt"), "utf8"), "not yours", "never what it points at");
});

test("SLIM-05 a platform package's owner name in a plugin's UUID form is refused before its folder is made", t => {
  // Plugins own `plugin-files/<plugin_uuid>/` folders; a platform package's constant never takes that form.
  const partitionRoot = realpathSync(scratch(t).partitionRoot);
  assert.throws(() => ensurePlatformOwnerFilesBase(partitionRoot, UUID), { code: "actions.input_invalid" });
  assert.equal(existsSync(join(partitionRoot, "plugin-files", UUID)), false, "nothing is made");
  assert.equal(ensurePlatformOwnerFilesBase(partitionRoot, "plugin-studio"), join(partitionRoot, "plugin-files", "plugin-studio"));
  assert.equal(ensureOwnerFilesBase(partitionRoot, UUID), join(partitionRoot, "plugin-files", UUID), "a plugin still opens its own");
});

test("SLIM-05 113-4② home.db opens only for tables registered by the Host's list, as they were registered", t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const unlisted = { block: "home" as const, owner: "tests/home-unlisted", schema: "CREATE TABLE IF NOT EXISTS slim05_unlisted (id TEXT PRIMARY KEY)" };
  assert.throws(() => openHomeDatabase(home, unlisted), { code: "actions.definition_invalid", text_key: "common.error.invalid", message: /tests\/home-unlisted.*HOME_DATABASE_TABLES/u },
    "a package that opens home.db with tables the Host does not list is refused at once, not later by a backup");
  assert.throws(() => withHomeDatabase(home, unlisted, () => undefined), { code: "actions.definition_invalid" });
  const sameName = { block: "home" as const, owner: "tests/home-unlisted-name", schema: unlisted.schema };
  registerHomeTables(sameName);
  assert.equal(withHomeDatabase(home, sameName, library => (library.reader.prepare("SELECT count(*) AS n FROM slim05_unlisted").get() as { n: number }).n), 0,
    "opening registered nothing: another owner can still take the name");
  const listed = { block: "home" as const, owner: "tests/home-listed", schema: "CREATE TABLE IF NOT EXISTS slim05_listed (id TEXT PRIMARY KEY)" };
  registerHomeTables(listed);
  assert.throws(() => openHomeDatabase(home, { ...listed, schema: `${listed.schema}; CREATE INDEX IF NOT EXISTS slim05_listed_id ON slim05_listed (id)` }),
    { code: "actions.definition_invalid" }, "the same owner with statements other than the ones listed is refused too");
  assert.equal(withHomeDatabase(home, listed, library => (library.reader.prepare("SELECT count(*) AS n FROM slim05_listed").get() as { n: number }).n), 0);
});

test("SLIM-05 D7 data-05 a home.db table whose registered statement changed does not block opening home.db or sibling owners; drifted columns fail at the drifted owner's own query", t => {
  const { home } = scratch(t);
  mkdirSync(home, { recursive: true });
  t.after(() => releaseHeldHomeSqlite(home));
  const base = { block: "home" as const, owner: "tests/home-drift-base", schema: "CREATE TABLE IF NOT EXISTS slim05_drift_base (id TEXT PRIMARY KEY)" };
  registerHomeTables(base);
  withHomeDatabase(home, base, ({ writer }) => {
    writer.prepare("INSERT INTO slim05_drift_base VALUES ('ok')").run();
  });
  releaseHeldHomeSqlite(home);
  // The table as an earlier build of its owner made it.
  const file = join(home, "home", "home.db");
  const old = new DatabaseSync(file);
  try { old.exec("CREATE TABLE slim05_drift (id TEXT PRIMARY KEY); INSERT INTO slim05_drift VALUES ('kept')"); } finally { old.close(); }
  const now = { block: "home" as const, owner: "tests/home-drift", schema: "CREATE TABLE IF NOT EXISTS slim05_drift (id TEXT PRIMARY KEY, body TEXT NOT NULL DEFAULT '')" };
  registerHomeTables(now);
  // Both sibling and drifted owners open cleanly without :memory: schema diff or whole-block refusal.
  const baseRow = withHomeDatabase(home, base, ({ reader }) => ({ ...(reader.prepare("SELECT id FROM slim05_drift_base").get() as { id: string }) }));
  assert.deepEqual(baseRow, { id: "ok" }, "sibling owner reads normally despite drifted table in same block");
  assert.throws(
    () => withHomeDatabase(home, now, ({ reader }) => reader.prepare("SELECT body FROM slim05_drift").all()),
    /no such column: body/iu,
    "drifted table surfaces SQLite's own error at the drifted owner's read/write",
  );
  const after = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual((after.prepare("PRAGMA table_info(slim05_drift)").all() as Array<{ name: string }>).map(column => column.name), ["id"], "no column added: no migration");
    assert.deepEqual(after.prepare("SELECT id FROM slim05_drift").all().map(row => ({ ...row })), [{ id: "kept" }]);
  } finally { after.close(); }
});

test("113 item 20 S1 C-09 a library transaction runs its after-commit effects only once COMMIT succeeded, in order and once each when asked; a rollback or a rolled-back savepoint drops theirs, its hooks are refused once it is over, and an effect that throws leaves the library committed", () => {
  const db = new DatabaseSync(":memory:");
  notes(db);
  const connection = { exec: (sql: string) => db.exec(sql), inTransaction: () => db.isTransaction };
  const ran: string[] = [];
  const effect = (name: string) => () => { ran.push(name); };
  const shared = effect("shared");
  let kept: LibraryTransactionHooks | undefined;
  const value = runLibraryTransaction(connection, hooks => {
    kept = hooks;
    db.prepare("INSERT INTO notes VALUES ('a', 'kept')").run();
    hooks.afterCommit(effect("first"));
    hooks.afterCommit(shared, true);
    hooks.afterCommit(shared, true);
    hooks.savepoint(() => { db.prepare("INSERT INTO notes VALUES ('b', 'dropped')").run(); hooks.afterCommit(effect("in-dropped-savepoint")); return { keep: false, value: 0 }; });
    assert.throws(() => hooks.savepoint(() => { db.prepare("INSERT INTO notes VALUES ('c', 'thrown')").run(); hooks.afterCommit(effect("in-thrown-savepoint")); throw new Error("refused"); }), /refused/);
    hooks.savepoint(() => { hooks.afterCommit(effect("in-kept-savepoint")); return { keep: true, value: 0 }; });
    assert.deepEqual(ran, [], "nothing runs before COMMIT");
    return "done";
  });
  assert.equal(value, "done");
  assert.deepEqual(ran, ["first", "shared", "in-kept-savepoint"], "after COMMIT, in the order registered, once for the deduplicated one");
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["a"], "the rolled-back savepoints kept no rows");
  assert.throws(() => kept!.afterCommit(effect("late")), { code: "actions.forbidden" }, "a hook used after the transaction is refused");
  assert.throws(() => kept!.savepoint(() => ({ keep: true, value: 0 })), { code: "actions.forbidden" });

  ran.length = 0;
  assert.throws(() => runLibraryTransaction(connection, hooks => { db.prepare("INSERT INTO notes VALUES ('d', 'rolled back')").run(); hooks.afterCommit(effect("rolled-back")); throw new Error("boom"); }), /boom/);
  // The body only takes synchronous work: an async one is refused by the types, and at run time when it returns.
  // @ts-expect-error a promise-returning body is not a transaction body
  assert.throws(() => runLibraryTransaction(connection, async hooks => { hooks.afterCommit(effect("awaited")); }), { code: "actions.async_required" });
  // A check that no longer holds before COMMIT rolls the transaction back, effects and all (C-09: revoked mid-transaction, zero business writes).
  assert.throws(() => runLibraryTransaction(connection, hooks => { db.prepare("INSERT INTO notes VALUES ('e', 'revoked')").run(); hooks.afterCommit(effect("revoked")); },
    { check: () => { throw new Error("revoked"); } }), /revoked/);
  assert.deepEqual(ran, [], "no effect of a rolled-back transaction ran");
  assert.equal(db.isTransaction, false);
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["a"]);
  // An effect that throws once COMMIT succeeded stops the ones after it and reaches the caller, with the library already committed.
  assert.throws(() => runLibraryTransaction(connection, hooks => {
    db.prepare("INSERT INTO notes VALUES ('f', 'committed')").run();
    hooks.afterCommit(() => { throw new Error("effect failed"); });
    hooks.afterCommit(effect("after-the-failed-one"));
  }), /effect failed/);
  assert.deepEqual(ran, [], "the effects after the failed one did not run");
  assert.equal(db.isTransaction, false);
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["a", "f"], "the caller saw the error, the library is committed");
  db.close();
});

test("a savepoint rolls back its rows and effects if reading the result fails, leaving the outer transaction in use", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  notes(db);
  const ran: string[] = [];
  const problem = new Error("no result");
  runLibraryTransaction({ exec: sql => db.exec(sql), inTransaction: () => db.isTransaction }, hooks => {
    assert.throws(() => hooks.savepoint(() => {
      db.prepare("INSERT INTO notes VALUES ('inner', 'drop')").run();
      hooks.beforeCommit(() => { ran.push("inner"); });
      hooks.afterCommit(() => { ran.push("inner"); });
      return { keep: true, get value(): never { throw problem; } };
    }), error => error === problem);
    db.prepare("INSERT INTO notes VALUES ('outer', 'keep')").run();
    hooks.afterCommit(() => { ran.push("outer"); });
  });
  assert.deepEqual(ran, ["outer"]);
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["outer"]);
});

test("113 X-2a C-12 a library transaction frees the write lock however it ends: a throw, a promise-returning body or a failed check rolls back and another connection writes at once; one asked for inside another on the same connection is refused and rolls back neither; its end is signalled before its effects run", t => {
  const directory = mkdtempSync(join(tmpdir(), "library-commit-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "library.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL");
  notes(db);
  const other = new DatabaseSync(path, { timeout: 0 });
  t.after(() => { other.close(); db.close(); });
  const connection = { exec: (sql: string) => db.exec(sql), inTransaction: () => db.isTransaction };
  // Another connection takes the write lock with no wait: it fails at once while a transaction holds it.
  const otherWrites = (id: string) => other.exec(`BEGIN IMMEDIATE; INSERT INTO notes VALUES ('${id}', 'other'); COMMIT`);
  runLibraryTransaction(connection, () => {
    db.prepare("INSERT INTO notes VALUES ('held', 'x')").run();
    assert.throws(() => otherWrites("while-held"), /locked|busy/i, "the lock is held while the transaction is open");
  });
  assert.throws(() => runLibraryTransaction(connection, () => { db.prepare("INSERT INTO notes VALUES ('thrown', 'x')").run(); throw new Error("boom"); }), /boom/);
  otherWrites("after-throw");
  // @ts-expect-error a promise-returning body is not a transaction body
  assert.throws(() => runLibraryTransaction(connection, async () => { db.prepare("INSERT INTO notes VALUES ('awaited', 'x')").run(); }), { code: "actions.async_required" });
  otherWrites("after-promise");
  assert.throws(() => runLibraryTransaction(connection, () => { db.prepare("INSERT INTO notes VALUES ('checked', 'x')").run(); }, { check: () => { throw new Error("revoked"); } }), /revoked/);
  otherWrites("after-check");
  // A transaction inside another on the same connection is refused before it begins; the outer one goes on and commits.
  runLibraryTransaction(connection, () => {
    db.prepare("INSERT INTO notes VALUES ('outer', 'x')").run();
    assert.throws(() => runLibraryTransaction(connection, () => { db.prepare("INSERT INTO notes VALUES ('inner', 'x')").run(); }), /transaction/i);
    assert.equal(db.isTransaction, true, "the refused inner transaction did not roll back the outer");
  });
  const order: string[] = [];
  runLibraryTransaction(connection, hooks => { hooks.afterCommit(() => order.push("effect")); },
    { ended: () => order.push(`ended in transaction: ${db.isTransaction}`), committed: () => order.push("committed") });
  assert.deepEqual(order, ["ended in transaction: false", "committed", "effect"]);
  assert.equal(db.isTransaction, false);
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["after-check", "after-promise", "after-throw", "held", "outer"]);
});

test("113 item 20 S2 S-49 a before-commit effect runs after the check and before COMMIT, inside the transaction; one that throws rolls the write back, and a rolled-back savepoint drops it", () => {
  const db = new DatabaseSync(":memory:");
  notes(db);
  const connection = { exec: (sql: string) => db.exec(sql), inTransaction: () => db.isTransaction };
  const seen: string[] = [];
  runLibraryTransaction(connection, hooks => {
    db.prepare("INSERT INTO notes VALUES ('a', 'kept')").run();
    hooks.beforeCommit(() => { seen.push(`before:${db.isTransaction}:${db.prepare("SELECT count(*) AS n FROM notes").get()!.n}`); });
    hooks.savepoint(() => { hooks.beforeCommit(() => { seen.push("in-dropped-savepoint"); }); return { keep: false, value: 0 }; });
    hooks.afterCommit(() => { seen.push(`after:${db.isTransaction}`); });
  }, { check: () => { seen.push("check"); } });
  assert.deepEqual(seen.slice(-3), ["check", "before:true:1", "after:false"], "the last check, then the mark inside the transaction with the write beside it, then COMMIT");
  assert.ok(!seen.includes("in-dropped-savepoint"));
  seen.length = 0;
  assert.throws(() => runLibraryTransaction(connection, hooks => {
    db.prepare("INSERT INTO notes VALUES ('b', 'rolled back')").run();
    hooks.beforeCommit(() => { throw new Error("mark refused"); });
    hooks.afterCommit(() => { seen.push("after"); });
  }), /mark refused/);
  assert.deepEqual(seen, [], "nothing after COMMIT ran");
  assert.equal(db.isTransaction, false);
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["a"], "a before-commit effect that throws rolls the write back");
  db.close();
});

test("113 item 20 S2 the derived index marks before the owner's commit and derives after it; a mark that fails does not fail the write and leaves the owner stale; one mark per owner until it is derived", () => {
  const db = new DatabaseSync(":memory:");
  notes(db);
  const connection = { exec: (sql: string) => db.exec(sql), inTransaction: () => db.isTransaction };
  const dirty = new Set<string>(), current = new Set<string>(), calls: string[] = [];
  let markFails = false;
  const index = derivedIndex<string>({
    key: owner => owner,
    stale: owner => dirty.has(owner) || !current.has(owner),
    mark: owner => { calls.push(`mark:${owner}:${db.isTransaction}`); if (markFails) throw new Error("index busy"); dirty.add(owner); },
    derive: owner => { calls.push(`derive:${owner}`); dirty.delete(owner); current.add(owner); return true; },
  });
  const write = (owner: string, id: string) => runLibraryTransaction(connection, hooks => {
    db.prepare("INSERT INTO notes VALUES (?, 'x')").run(id);
    index.join(hooks, owner);
    index.join(hooks, owner);
  });
  write("a", "1");
  assert.deepEqual(calls, ["mark:a:true", "derive:a"], "one mark inside the transaction, one read after it, however often the write joins");
  // A mark that cannot be written does not stop the write: the owner is stale in this process until it is derived.
  calls.length = 0;
  markFails = true;
  runLibraryTransaction(connection, hooks => {
    db.prepare("INSERT INTO notes VALUES ('2', 'x')").run();
    index.join(hooks, "a");
    hooks.afterCommit(() => { calls.push("committed"); });
  });
  assert.deepEqual(db.prepare("SELECT id FROM notes ORDER BY id").all().map(row => row.id), ["1", "2"], "the write committed");
  assert.deepEqual(calls.slice(0, 1), ["mark:a:true"]);
  // A failing derive keeps it stale; the next write does not wait on the index again while it is known stale here.
  calls.length = 0;
  const failing = derivedIndex<string>({ key: owner => owner, stale: () => false, mark: () => { calls.push("mark"); throw new Error("index busy"); }, derive: () => { calls.push("derive"); return false; } });
  for (const id of ["3", "4"]) runLibraryTransaction(connection, hooks => { db.prepare("INSERT INTO notes VALUES (?, 'x')").run(id); failing.join(hooks, "b"); });
  assert.deepEqual(calls, ["mark", "derive", "derive"], "after a failed mark the owner is suspect: the second write does not mark again");
  assert.deepEqual(failing.refresh(["b"]), { pending: [], unavailable: ["b"] }, "the index says it holds b, but this process knows its mark did not go in: still stale");
  failing.close();
  index.close();
  db.close();
});

test("113 item 20 S2 a read derives only the stale owners: one now, more over turns reported as pending; a failure is backed off in memory until a change or retry; dropped owners leave the backlog", async () => {
  const current = new Set<string>(), derived: string[] = [];
  let failing = new Set<string>(), clock = 0;
  const drains: Array<readonly [number, number]> = [];
  const index = derivedIndex<string>({
    key: owner => owner,
    stale: owner => !current.has(owner),
    mark: owner => { current.delete(owner); },
    derive: owner => { derived.push(owner); if (failing.has(owner)) return false; current.add(owner); return true; },
  }, { now: () => clock, retryAfterMs: 1000, drained: (done, failed) => drains.push([done, failed]) });
  assert.deepEqual(index.refresh(["a"]), { pending: [], unavailable: [] }, "one stale owner with no backlog is read now");
  assert.deepEqual(index.refresh(["a"]), { pending: [], unavailable: [] });
  assert.deepEqual(derived, ["a"], "a current owner is not read again");
  // Several stale: none is read inline, all are pending, then read one a turn.
  const first = index.refresh(["b", "c", "d"]);
  assert.deepEqual(first, { pending: ["b", "c", "d"], unavailable: [] }, "a reader is told which are still being read, not an empty answer");
  await until(() => drains.length === 1);
  assert.deepEqual(derived, ["a", "b", "c", "d"]);
  assert.deepEqual(drains, [[3, 0]]);
  // A failure: listed unavailable, not tried again by a read within the back-off, tried at once after retry.
  failing = new Set(["e"]);
  assert.deepEqual(index.refresh(["e"]), { pending: [], unavailable: ["e"] });
  assert.deepEqual(index.refresh(["e"]), { pending: [], unavailable: ["e"] });
  assert.deepEqual(derived.filter(owner => owner === "e"), ["e"], "within the back-off a read does not try it again");
  clock = 1001;
  assert.deepEqual(index.refresh(["e"]), { pending: [], unavailable: ["e"] }, "past the back-off it is tried again");
  index.retry(owner => owner === "e");
  failing = new Set();
  assert.deepEqual(index.refresh(["e"]), { pending: [], unavailable: [] }, "retry tries it at once");
  // Dropped while queued: the backlog does not read it back in.
  const queued = index.refresh(["f", "g"]);
  assert.deepEqual(queued.pending, ["f", "g"]);
  index.drop(owner => owner === "g");
  await until(() => drains.length === 2);
  assert.ok(!derived.includes("g"), "a dropped owner is not derived from the backlog");
  assert.ok(derived.includes("f"));
  index.close();
});

test("SQL examples stay literal in a plugin library and do not reserve Home table names", t => {
  const { home, partitionRoot } = scratch(t);
  const example = "It's CREATE TABLE sample (id) -- CREATE VIEW copy";
  const columns = "(body TEXT DEFAULT 'It''s CREATE TABLE sample (id) -- CREATE VIEW copy')";
  const initialize = (db: DatabaseSync) => db.exec(idempotentSqliteSchema("CREATE TABLE lessons " + columns));
  const first = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize });
  try { first.writer.exec("INSERT INTO lessons DEFAULT VALUES"); } finally { first.close(); }
  const second = openPartitionLibrary({ homeDirectory: home, partitionRoot, pluginUuid: UUID, initialize });
  try { assert.equal(second.reader.prepare("SELECT body FROM lessons").get()!.body, example); } finally { second.close(); }

  const tables = { block: "home" as const, owner: "tests/sql-examples", schema:
    "CREATE /* note */ TABLE IF NOT EXISTS sql_examples " + columns + "; CREATE TABLE IF NOT EXISTS sample (id);" };
  registerHomeTables(tables);
  t.after(() => releaseHeldHomeSqlite(home));
  withHomeDatabase(home, tables, db => {
    db.writer.exec("INSERT INTO sql_examples DEFAULT VALUES");
    assert.equal(db.reader.prepare("SELECT body FROM sql_examples").get()!.body, example);
  });
});

test("a refused Home lease or transaction does not start a deferred write", t => {
  const { home } = scratch(t);
  t.after(() => releaseHeldHomeSqlite(home));
  const tables = { block: "home" as const, owner: "tests/deferred", schema: "CREATE TABLE IF NOT EXISTS slim05_deferred (id TEXT)" };
  registerHomeTables(tables);
  const delayed = (db: DatabaseSync): unknown => ({
    then() { db.exec("INSERT INTO slim05_deferred VALUES ('delayed')"); },
  });
  assert.throws(() => withHomeDatabase(home, tables, ({ writer }) => delayed(writer)), { code: "actions.definition_invalid" });
  assert.throws(() => withHomeTransaction(home, tables, db => {
    db.exec("INSERT INTO slim05_deferred VALUES ('rolled back')");
    return delayed(db);
  }), { code: "actions.definition_invalid" });
  const ids = withHomeTransaction(home, tables, db => db.prepare("SELECT id FROM slim05_deferred").all());
  assert.deepEqual(ids, []);
});

test("a refused library callback or savepoint cannot start a deferred write", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE items (id TEXT)");
  const connection = { exec: (sql: string) => db.exec(sql), inTransaction: () => db.isTransaction };
  const deferred = () => ({
    keep: true, value: 0,
    then() { db.exec("INSERT INTO items VALUES ('delayed')"); },
  });
  assert.throws(() => runLibraryTransaction(connection, deferred), { code: "actions.async_required" });
  runLibraryTransaction(connection, hooks => {
    assert.throws(() => hooks.savepoint(deferred), { code: "actions.async_required" });
    db.exec("INSERT INTO items VALUES ('kept')");
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(db.prepare("SELECT id FROM items").all().map(row => row.id), ["kept"]);
});

test("the derived index waits for queued owners through their final page and reports cancellation", async t => {
  const pages: string[] = [];
  const index = derivedIndex<string>({
    key: owner => owner, stale: () => true, mark() {},
    *derive(owner) {
      pages.push(owner);
      yield;
      pages.push(owner);
      return owner !== "failed";
    },
  });
  t.after(() => index.close());
  index.refresh(["first", "failed", "dropped"]);
  const first = index.settled("first"), failed = index.settled("failed"), removed = index.settled("dropped");
  index.drop(owner => owner === "dropped");
  assert.equal(await removed, "failed");
  assert.equal(await first, "derived");
  assert.deepEqual(pages, ["first", "failed", "first"]);
  assert.equal(await failed, "failed");
  assert.deepEqual(pages, ["first", "failed", "first", "failed"]);
  index.refresh(["queued", "other"]);
  const pending = index.settled("queued");
  index.close();
  assert.equal(await pending, "failed");
});

test("a queued owner read immediately is counted once and an immediate failure still backs off", async t => {
  const attempts: string[] = [], drains: number[][] = [];
  const index = derivedIndex<string>({
    key: owner => owner, stale: () => true, mark() {},
    derive(owner) { attempts.push(owner); return owner !== "failed"; },
  }, { now: () => 1, drained: (done, failures) => drains.push([done, failures]) });
  t.after(() => index.close());
  index.refresh(["failed", "now", "later"]);
  const outcome = index.settled("failed");
  assert.equal(index.derive("failed"), "failed");
  assert.equal(index.derive("now"), "derived");
  await until(() => drains.length === 1);
  assert.deepEqual(attempts, ["failed", "now", "later"]);
  assert.equal(await outcome, "failed");
  assert.deepEqual(drains, [[2, 1]]);
  assert.deepEqual(index.refresh(["failed"]), { pending: [], unavailable: ["failed"] });
});
