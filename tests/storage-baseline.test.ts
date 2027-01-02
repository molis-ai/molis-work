import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { canonicalHomePath, createEvidenceContentStore, createFileSecretStore, derivedIndex, describeSqliteSchema, ensureStorageSpace, evidenceContentRef, homeKey, homeSqlitePath, isPathInsideRoot, LocalSqliteStorage, LOCAL_JOURNAL_SCHEMA_SQL, onEventAppended, openBaselineHomeSqlite, openExistingBaselineHomeSqlite, openExistingHomeBlockDatabase, openHomeBlockDatabase, openHomeSqliteDatabase, openReadOnlyHomeSqlite, openSearchStoreDatabase, readHomeSqliteSnapshot, realPathThroughExisting, releaseHeldHomeSqlite, resolveMolisWorkHome, runLibraryTransaction, runWithMolisWorkHome, heldHomeSqlite, onHeldHomeSqliteReleased, TEXT_SEARCH_STORE, withHeldHomeSqlite, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import { openOverviewIndex, openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";

test('binding a new Home store before first use does not masquerade as an old business schema', t => {
  const home = mkdtempSync(join(tmpdir(), 'molis-bound-baseline-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const raw = openHomeSqliteDatabase(home, 'notes');
  const owner = raw.prepare('SELECT descriptor FROM molis_storage_space').get();
  const db = openBaselineHomeSqlite(home, 'notes', {version: 1, schema: 'CREATE TABLE notes(id TEXT PRIMARY KEY)'});
  assert.deepEqual(db.prepare('SELECT descriptor FROM molis_storage_space').get(), owner);
  db.close(); raw.close();
});

test("initializing a bound library refuses a foreign space binding without a write (C-11)", t => {
  const root = mkdtempSync(join(tmpdir(), "bound-mismatch-")), a = join(root,"a"), b = join(root,"b");
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const baseline = {version:1,schema:"CREATE TABLE notes(id TEXT PRIMARY KEY)"};
  openHomeSqliteDatabase(a,"notes").close(); ensureStorageSpace(b);
  const source=homeSqlitePath(a,"notes"), target=homeSqlitePath(b,"notes"); mkdirSync(dirname(target)); copyFileSync(source,target);
  const foreign=readFileSync(target);
  assert.throws(() => openBaselineHomeSqlite(b,"notes",baseline),/SPACE_OWNERSHIP_MISMATCH/);
  assert.deepEqual(readFileSync(target),foreign);
});

// Decision 70 (`SLIM-05`): baseline stores initialize idempotently (`CREATE ... IF NOT EXISTS`) in WAL mode without runtime version refusals.
test("a baseline store is created idempotently, reopened without touching data, and recovers from failed DDL", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-baseline-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const v1 = { version: 1, schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);" };
  let db = openBaselineHomeSqlite(home, "notes", v1);
  db.prepare("INSERT INTO notes VALUES ('a', 'kept')").run();
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 1);
  assert.equal(String((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase(), "wal");
  db.close();
  db = openBaselineHomeSqlite(home, "notes", v1);
  assert.equal((db.prepare("SELECT body FROM notes").get() as { body: string }).body, "kept", "reopening keeps existing rows untouched");
  db.close();

  // A failing baseline leaves an empty, unversioned file behind, so the next open can create it again.
  assert.throws(() => openBaselineHomeSqlite(home, "broken", { version: 1, schema: "CREATE TABLE ok (id TEXT); CREATE TABL nope;" }), { code: "ERR_SQLITE_ERROR", message: "near \"TABL\": syntax error" });
  db = openBaselineHomeSqlite(home, "broken", v1);
  db.close();
});

// A store built by the old way (create, then add columns in place) is the same schema as the one merged creation
// statement when, and only when, its structure is the same: how the statements were written does not matter.
test("schema description sees through how a table was written but not through a different structure", () => {
  const shape = (sql: string) => { const db = new DatabaseSync(":memory:"); try { db.exec(sql); return describeSqliteSchema(db); } finally { db.close(); } };
  const patched = shape(`CREATE TABLE items (id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('open','done')));
    ALTER TABLE items ADD COLUMN note TEXT NOT NULL DEFAULT '';
    CREATE INDEX items_open ON items(state) WHERE state = 'open';`);
  const merged = shape(`CREATE TABLE items (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL CHECK ( state IN ( 'open' , 'done' ) ),
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX items_open ON items (state) WHERE state = 'open';`);
  assert.deepEqual(merged, patched);
  for (const different of [
    `CREATE TABLE items (id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('open','done')), note TEXT NOT NULL DEFAULT 'x'); CREATE INDEX items_open ON items(state) WHERE state = 'open';`,
    `CREATE TABLE items (id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('open')), note TEXT NOT NULL DEFAULT ''); CREATE INDEX items_open ON items(state) WHERE state = 'open';`,
    `CREATE TABLE items (id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('open','done')), note TEXT NOT NULL DEFAULT ''); CREATE INDEX items_open ON items(state);`,
    `CREATE TABLE items (id TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', state TEXT NOT NULL CHECK (state IN ('open','done'))); CREATE INDEX items_open ON items(state) WHERE state = 'open';`,
  ]) assert.notDeepEqual(shape(different), patched, different);
});

// RAC-2719: a write killed before commit in rollback-journal mode leaves a hot journal; opening recovers it and keeps committed rows.
test("RAC-2719 a store with a hot journal still opens and keeps only committed rows", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-baseline-hot-journal-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const v1 = { version: 1, schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);" };
  const create = (store: string) => {
    const db = openBaselineHomeSqlite(home, store, v1);
    try { db.exec("PRAGMA journal_mode = DELETE"); db.prepare("INSERT INTO notes VALUES ('a', 'kept')").run(); } finally { db.close(); }
    const path = homeSqlitePath(home, store);
    const killed = spawnSync(process.execPath, ["-e", `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(path)});
      db.exec("PRAGMA cache_size = 2"); db.exec("BEGIN IMMEDIATE");
      const insert = db.prepare("INSERT INTO notes VALUES (?, ?)");
      for (let index = 0; index < 400; index += 1) insert.run("b" + index, "uncommitted " + "x".repeat(800));
      process.kill(process.pid, "SIGKILL");`], { encoding: "utf8" });
    assert.equal(killed.signal, "SIGKILL", "the write is killed before it commits");
    const journal = `${path}-journal`;
    assert.ok(existsSync(journal), "so a journal is left beside the database");
    assert.ok(statSync(journal).size > 0, "and it has bytes: a hot journal needs a valid, non-zero header");
    return path;
  };
  const path = create("notes");
  const recovered = openBaselineHomeSqlite(home, "notes", v1);
  try {
    assert.deepEqual((recovered.prepare("SELECT id FROM notes ORDER BY id").all() as Array<{ id: string }>).map(row => row.id), ["a"],
      "only the committed row survives the recovery");
  } finally { recovered.close(); }
  assert.equal(existsSync(`${path}-journal`), false, "the writable open rolled the hot journal back");
});

// D0276: missing and empty stores are never initialized by pure reads.
test("D0276 existing-only reads neither create a store nor initialize an empty file", async t => {
  const { openExistingBaselineHomeSqlite, openBaselineHomeSqlite, homeSqlitePath } = await import("@molis-ai/molis-work-storage");
  const { mkdtempSync, existsSync, mkdirSync, writeFileSync, statSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os"); const { join, dirname } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "molis-existing-read-")); t.after(() => rmSync(home, { recursive: true, force: true }));
  const baseline = { version: 1, schema: "CREATE TABLE notes(id TEXT PRIMARY KEY);" };
  const path = homeSqlitePath(home, "notes");
  assert.equal(openExistingBaselineHomeSqlite(home, "notes", baseline), undefined); assert.equal(existsSync(path), false);
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "");
  assert.equal(openExistingBaselineHomeSqlite(home, "notes", baseline), undefined); assert.equal(statSync(path).size, 0);
  const writer = openBaselineHomeSqlite(home, "notes", baseline); writer.prepare("INSERT INTO notes VALUES (?)").run("kept"); writer.close();
  const reader = openExistingBaselineHomeSqlite(home, "notes", baseline)!;
  try { assert.equal(reader.prepare("SELECT id FROM notes").get()?.id, "kept"); assert.throws(() => reader.prepare("INSERT INTO notes VALUES (?)").run("refused"), { code: "ERR_SQLITE_ERROR", errcode: 8 }); }
  finally { reader.close(); }
});

test("a stamped reader observes committed replacements, rollbacks and deletions without reopening for each row", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-snapshot-read-"));
  const baseline = { version: 1, schema: "CREATE TABLE notes(id TEXT PRIMARY KEY, body TEXT)" };
  const writer = openBaselineHomeSqlite(home, "notes", baseline);
  t.after(() => { writer.close(); releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const read = () => readHomeSqliteSnapshot(home, "notes", baseline, (db, stamp) => ({
    db, stamp, body: db.prepare("SELECT body FROM notes WHERE id = ?").get("one")?.body,
  }), { allowUnbound: false })!;
  writer.prepare("INSERT INTO notes VALUES (?, ?)").run("one", "first");
  const first = read();
  assert.equal(first.body, "first");
  writer.exec("BEGIN");
  writer.prepare("UPDATE notes SET body = ?").run("uncommitted");
  assert.equal(read().body, "first");
  writer.exec("ROLLBACK");
  assert.equal(read().body, "first");
  writer.prepare("UPDATE notes SET body = ?").run("second");
  const next = read();
  assert.equal(next.db, first.db);
  assert.notEqual(next.stamp, first.stamp);
  assert.equal(next.body, "second");
  writer.prepare("DELETE FROM notes WHERE id = ?").run("one");
  assert.equal(read().body, undefined);
  writer.exec("ALTER TABLE notes ADD COLUMN extra TEXT");
  assert.notEqual(read().db, first.db);
  assert.equal(first.db.isOpen, false);
});

test("B103-02 a Home store holds separate RO and RW connections keyed by canonical path; replaced files, nested writes and releases stay clean", t => {
  const root = mkdtempSync(join(tmpdir(), "molis-held-store-"));
  const home = join(root, "home"), alias = join(root, "home-link");
  mkdirSync(home);
  symlinkSync(home, alias);
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(root, { recursive: true, force: true }); });
  const baseline = { version: 1, schema: "CREATE TABLE notes(id TEXT PRIMARY KEY)" };
  let prepared = 0;
  const prepare = () => { prepared += 1; };
  assert.equal(withHeldHomeSqlite(home, "notes", baseline, () => "read", { prepare, existingOnly: true }), undefined, "a read does not create the store");
  assert.equal(existsSync(homeSqlitePath(home, "notes")), false);
  const first = heldHomeSqlite(home, "notes", baseline, prepare);
  first.prepare("INSERT INTO notes VALUES ('a')").run();
  assert.equal(heldHomeSqlite(home, "notes", baseline, prepare), first, "the next RW borrower gets the same connection");
  assert.equal(heldHomeSqlite(join(home, "."), "notes", baseline, prepare), first, "equivalent home path spellings share the same held connection");
  assert.equal(heldHomeSqlite(alias, "notes", baseline, prepare), first, "a symlinked Home path shares the same RW slot");
  assert.equal(heldHomeSqlite(join(home, ".", "..", basename(home)), "notes", baseline, prepare), first, "a non-normalized Home path shares the same RW slot");
  const reader = withHeldHomeSqlite(home, "notes", baseline, db => db, { prepare, existingOnly: true });
  assert.ok(reader, "existingOnly opens the separate read-only slot");
  assert.notEqual(reader, first, "existingOnly never hands out or upgrades to the RW connection");
  assert.equal((reader.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n, 1);
  assert.throws(() => reader.prepare("INSERT INTO notes VALUES ('refused')").run(), /readonly/iu, "the RO slot refuses writes");
  assert.equal(withHeldHomeSqlite(alias, "notes", baseline, db => db, { prepare, existingOnly: true }), reader, "repeated RO reads reuse the same canonical slot");
  assert.equal(prepared, 2, "checked and prepared once for RW and once for RO");
  // Warm RO reads must not touch the idle RW sibling handle (and vice versa).
  const touched = new Set<DatabaseSync>();
  const origPrepare = DatabaseSync.prototype.prepare;
  const siblingProbe = t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    touched.add(this);
    return origPrepare.call(this, sql);
  });
  try {
    withHeldHomeSqlite(home, "notes", baseline, db => db.prepare("SELECT count(*) AS n FROM notes").get(), { prepare, existingOnly: true });
    assert.deepEqual([...touched], [reader], "warm RO read only touches the RO handle, never the idle RW sibling");
    touched.clear();
    withHeldHomeSqlite(home, "notes", baseline, db => db.prepare("SELECT count(*) AS n FROM notes").get(), { prepare });
    assert.deepEqual([...touched], [first], "warm RW borrow only touches the RW handle, never the idle RO sibling");
  } finally {
    siblingProbe.mock.restore();
  }
  // A call made inside another call's write gets its own connection: it neither joins nor breaks the transaction around it.
  first.exec("BEGIN IMMEDIATE");
  first.prepare("INSERT INTO notes VALUES ('b')").run();
  const inside = withHeldHomeSqlite(home, "notes", baseline, db => ({ db, rows: (db.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n }), { prepare });
  assert.notEqual(inside.db, first);
  assert.equal(inside.rows, 1, "it reads what was committed, not the open write");
  assert.equal(inside.db.isOpen, false, "and is closed after");
  const readDuringTx = withHeldHomeSqlite(home, "notes", baseline, db => (db.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n, { prepare, existingOnly: true });
  assert.equal(readDuringTx, 1, "an RO read during an open RW transaction still sees only committed rows");
  first.exec("COMMIT");
  // The file is replaced under the process (a restore, a Home made again at the same path): the next borrower opens the new file.
  const file = homeSqlitePath(home, "notes");
  rmSync(file);
  const replaced = heldHomeSqlite(home, "notes", baseline, prepare);
  assert.notEqual(replaced, first);
  assert.equal(first.isOpen, false, "the RW connection to the old file is closed");
  assert.equal(reader.isOpen, false, "the stale RO sibling is closed too");
  assert.equal((replaced.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n, 0);
  const replacedReader = withHeldHomeSqlite(home, "notes", baseline, db => db, { prepare, existingOnly: true });
  assert.ok(replacedReader && replacedReader !== replaced);
  // An owner keeping an in-memory copy hears the release for its Home however the Home was named; one listener throwing stops nothing.
  const heard: boolean[] = [];
  const stopThrowing = onHeldHomeSqliteReleased(() => { throw new Error("a listener's own failure"); });
  const stopHearing = onHeldHomeSqliteReleased(covers => { heard.push(covers(home), covers(join(home, "..", "another-home"))); });
  t.after(() => { stopThrowing(); stopHearing(); });
  const warned = t.mock.method(process, "emitWarning", () => undefined);
  releaseHeldHomeSqlite(alias);
  warned.mock.restore();
  assert.deepEqual(heard, [true, false], "the release through the alias covers the real Home and no other");
  // The failing listener is reported, never dropped.
  assert.deepEqual(warned.mock.calls.map(call => [String(call.arguments[0]).includes("a listener's own failure"), (call.arguments[1] as { code?: string } | undefined)?.code]),
    [[true, "MOLIS_HOME_RELEASE_LISTENER_FAILED"]]);
  assert.equal(replaced.isOpen, false, "RW released with the Home via symlink alias");
  assert.equal(replacedReader.isOpen, false, "RO released with the Home via symlink alias");
  assert.notEqual(heldHomeSqlite(home, "notes", baseline, prepare), replaced, "a later borrower opens again");
});

test("B103-02 RAR-02 another connection's commit, space change, or structure change makes the next borrow check again; a read opens once and never binds", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-held-recheck-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const baseline = { version: 1, schema: "CREATE TABLE notes(id TEXT PRIMARY KEY)" };
  const file = homeSqlitePath(home, "notes");
  const first = heldHomeSqlite(home, "notes", baseline);
  first.prepare("INSERT INTO notes VALUES ('a')").run();
  assert.equal(heldHomeSqlite(home, "notes", baseline), first, "its own writes keep the connection");
  const initialReader = withHeldHomeSqlite(home, "notes", baseline, (db, stamp) => ({ db, stamp }), { existingOnly: true })!;
  assert.notEqual(initialReader.db, first);
  const secondRead = withHeldHomeSqlite(home, "notes", baseline, (db, stamp) => ({ db, stamp }), { existingOnly: true })!;
  assert.equal(secondRead.db, initialReader.db);
  assert.equal(secondRead.stamp, initialReader.stamp, "unchanged RO reads keep the same stamp");
  // Another connection commits: the next borrower gets a connection checked again, and the old ones are closed.
  const other = new DatabaseSync(file);
  other.prepare("INSERT INTO notes VALUES ('b')").run();
  other.close();
  const rechecked = withHeldHomeSqlite(home, "notes", baseline, (db, stamp) => ({ db, stamp }), { existingOnly: true })!;
  assert.ok(rechecked, "the store exists, so a read gets a connection");
  assert.notEqual(rechecked.db, first);
  assert.notEqual(rechecked.db, initialReader.db);
  assert.notEqual(rechecked.stamp, initialReader.stamp, "reopening after an external commit advances the stamp");
  assert.equal(first.isOpen, false, "the RW connection checked before the outside write is closed");
  assert.equal(initialReader.db.isOpen, false, "the RO connection checked before the outside write is closed");
  assert.equal((rechecked.db.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n, 2);
  assert.throws(() => rechecked.db.prepare("INSERT INTO notes VALUES ('no')").run(), /readonly/iu);
  // Removing storage-space.json invalidates the held RO handle immediately on the next read.
  const spacePath = join(home, "storage-space.json");
  const savedSpace = readFileSync(spacePath);
  rmSync(spacePath);
  assert.throws(() => withHeldHomeSqlite(home, "notes", baseline, () => "read", { existingOnly: true }), (error: ActionError) => error.code === "storage.space_ownership_mismatch");
  assert.equal(rechecked.db.isOpen, false, "missing space descriptor closes the held RO handle");
  // Restore storage-space.json, re-acquire RO, then test dropping molis_storage_space.
  ensureStorageSpace(home, JSON.parse(savedSpace.toString("utf8")));
  const activeWriter = heldHomeSqlite(home, "notes", baseline);
  const reboundReader = withHeldHomeSqlite(home, "notes", baseline, db => db, { existingOnly: true })!;
  assert.ok(reboundReader.isOpen);
  assert.equal(withHeldHomeSqlite(home, "notes", baseline, db => db, { existingOnly: true }), reboundReader);
  assert.ok(activeWriter.isOpen);
  // Switch to WAL so an external writer can commit while an outer RO transaction holds a snapshot.
  activeWriter.exec("PRAGMA journal_mode = WAL");
  const walReader = withHeldHomeSqlite(home, "notes", baseline, db => db, { existingOnly: true })!;
  // A nested existingOnly read during an outer RO transaction must never close the outer RO handle even after an external commit.
  withHeldHomeSqlite(home, "notes", baseline, outerDb => {
    assert.equal(outerDb, walReader);
    outerDb.exec("BEGIN");
    try {
      const beforeRows = (outerDb.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n;
      assert.equal(beforeRows, 2);
      const externalDuringRoTx = new DatabaseSync(file);
      try {
        externalDuringRoTx.prepare("INSERT INTO notes VALUES ('c')").run();
      } finally {
        externalDuringRoTx.close();
      }
      const nested = withHeldHomeSqlite(home, "notes", baseline, (nestedDb, nestedStamp) => {
        assert.notEqual(nestedDb, outerDb, "nested RO read uses its own short-lived connection");
        assert.throws(() => nestedDb.prepare("INSERT INTO notes VALUES ('bad')").run(), /readonly/iu);
        return { db: nestedDb, stamp: nestedStamp, rows: (nestedDb.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n };
      }, { existingOnly: true })!;
      assert.equal(nested.rows, 3, "nested RO connection sees the newly committed external write");
      assert.equal(nested.db.isOpen, false, "nested short-lived RO connection is closed on return");
      assert.equal(outerDb.isOpen, true, "outer held RO handle stays open for its active transaction");
      assert.equal(outerDb.isTransaction, true, "outer held RO transaction remains active");
      assert.equal((outerDb.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n, 2, "outer RO snapshot stays intact");
    } finally {
      outerDb.exec("COMMIT");
    }
  }, { existingOnly: true });
  const afterRoTx = withHeldHomeSqlite(home, "notes", baseline, db => db, { existingOnly: true })!;
  assert.notEqual(afterRoTx, walReader, "once the outer RO transaction finishes, the next RO read detects the external commit and reopens");
  assert.equal(walReader.isOpen, false, "previous RO handle is closed once idle and replaced");
  // Another connection drops the space binding: a read refuses the store and leaves it unbound, as a read that opened it did.
  const unbind = new DatabaseSync(file);
  unbind.exec("DROP TABLE molis_storage_space");
  unbind.close();
  assert.throws(() => withHeldHomeSqlite(home, "notes", baseline, () => "read", { existingOnly: true }), (error: ActionError) => error.code === "storage.space_ownership_mismatch");
  assert.equal(afterRoTx.isOpen, false);
  // An explicit allowUnbound RO handle is never reused by a strict caller without allowUnbound.
  const unboundRo = withHeldHomeSqlite(home, "notes", baseline, db => db, { existingOnly: true, allowUnbound: true })!;
  assert.ok(unboundRo.isOpen);
  assert.throws(() => withHeldHomeSqlite(home, "notes", baseline, () => "read", { existingOnly: true }), (error: ActionError) => error.code === "storage.space_ownership_mismatch");
  assert.equal(unboundRo.isOpen, false, "strict caller rejects and drops the unbound RO slot");
  const after = new DatabaseSync(file, { readOnly: true });
  assert.equal(after.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'molis_storage_space'").get()!.n, 0, "the read wrote no binding");
  after.close();
});

test("RAC-427 platform env prefix, project database filename and security directory path stay on Molis Work names", async (t) => {
  const { PROJECT_DATABASE_FILENAME, readProductEnv, resolveHomeSecurityDirectory, resolveMolisWorkHome, runWithMolisWorkHome } = await import("@molis-ai/molis-work-storage");
  const { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  runWithMolisWorkHome("/tmp/pg097-home", () => {
    assert.equal(resolveHomeSecurityDirectory(), join(realpathSync("/tmp"), "pg097-home", "security"));
  });
  const previousNext = process.env.MOLIS_WORK_HOME;
  const previousLegacy = process.env.GOALBOARD_HOME;
  try {
    delete process.env.MOLIS_WORK_HOME;
    process.env.GOALBOARD_HOME = "/tmp/legacy-goalboard-home";
    assert.equal(readProductEnv("HOME"), undefined);
    process.env.MOLIS_WORK_HOME = "/tmp/molis-work-home";
    assert.equal(readProductEnv("HOME"), "/tmp/molis-work-home");
    assert.equal(resolveMolisWorkHome(), join(realpathSync("/tmp"), "molis-work-home"));
  } finally {
    if (previousNext == null) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = previousNext;
    if (previousLegacy == null) delete process.env.GOALBOARD_HOME; else process.env.GOALBOARD_HOME = previousLegacy;
  }
  const dir = mkdtempSync(join(tmpdir(), "molis-work-db-name-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const leftover = join(dir, "goalboard.db");
  writeFileSync(leftover, "fixture");
  assert.equal(existsSync(leftover), true);
  assert.equal(existsSync(join(dir, PROJECT_DATABASE_FILENAME)), false);
});

test("a test that names no Home is stopped before the person's real one, and only there", t => {
  // The account's home folder is a stand-in here, so not even a broken guard reaches the real one.
  const account = realpathSync(mkdtempSync(join(tmpdir(), "molis-account-home-"))), own = join(account, "own-home");
  t.after(() => rmSync(account, { recursive: true, force: true }));
  mkdirSync(own);
  const before = { home: process.env.MOLIS_WORK_HOME, context: process.env.NODE_TEST_CONTEXT };
  t.after(() => {
    if (before.home === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = before.home;
    if (before.context === undefined) delete process.env.NODE_TEST_CONTEXT; else process.env.NODE_TEST_CONTEXT = before.context;
  });
  t.mock.method(os, "userInfo", () => ({ homedir: account }));
  const userHome = t.mock.method(os, "homedir", () => account);
  delete process.env.MOLIS_WORK_HOME;
  process.env.NODE_TEST_CONTEXT = "child-v8";

  assert.throws(() => resolveMolisWorkHome(), /names none.*set MOLIS_WORK_HOME/u);
  assert.equal(runWithMolisWorkHome(own, () => resolveMolisWorkHome()), own, "a Host's own scope still decides");
  userHome.mock.mockImplementation(() => own);
  assert.equal(resolveMolisWorkHome(), join(own, ".molis-work"), "a process a test gives its own HOME keeps the default inside it");
  userHome.mock.mockImplementation(() => account);
  delete process.env.NODE_TEST_CONTEXT;
  assert.equal(resolveMolisWorkHome(), join(account, ".molis-work"), "outside a test the default is the person's Home");
  assert.equal(existsSync(join(account, ".molis-work")), false);
});

test("R-03 openHomeSqliteDatabase enforces baseline pragmas and supports explicit journalMode overrides", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-home-pragmas-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const standard = openHomeSqliteDatabase(home, "default-store");
  try {
    assert.equal((standard.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout, 5000);
    assert.equal((standard.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
    assert.equal((standard.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 2);
  } finally {
    standard.close();
  }
  const wal = openHomeSqliteDatabase(home, "wal-store", undefined, { journalMode: "wal", synchronous: "NORMAL", busyTimeoutMs: 3000 });
  try {
    assert.equal((wal.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout, 3000);
    assert.equal(String((wal.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase(), "wal");
    assert.equal((wal.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 1);
  } finally {
    wal.close();
  }
  const del = openHomeSqliteDatabase(home, "delete-store", undefined, { journalMode: "delete" });
  try {
    assert.equal(String((del.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toLowerCase(), "delete");
    assert.equal((del.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 3);
  } finally {
    del.close();
  }
});

test("F-cf-02 search.db rebuilds only on SQLite corruption and refuses foreign space ownership without deleting the file", t => {
  const root = mkdtempSync(join(tmpdir(), "molis-search-db-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const homeA = join(root, "home-a");
  const homeB = join(root, "home-b");
  const indexA = openTextSearchIndex({ homeDirectory: homeA });
  indexA.close();
  ensureStorageSpace(homeB);
  const srcPath = homeSqlitePath(homeA, TEXT_SEARCH_STORE);
  const foreignPath = homeSqlitePath(homeB, TEXT_SEARCH_STORE);
  mkdirSync(dirname(foreignPath), { recursive: true });
  copyFileSync(srcPath, foreignPath);
  const beforeBytes = readFileSync(foreignPath);

  assert.throws(() => openTextSearchIndex({ homeDirectory: homeB }), /SPACE_OWNERSHIP_MISMATCH/);
  assert.deepEqual(readFileSync(foreignPath), beforeBytes, "openTextSearchIndex must not delete a foreign-space search.db");
  assert.throws(() => openOverviewIndex({ homeDirectory: homeB, partitionRoot }), /SPACE_OWNERSHIP_MISMATCH/);
  assert.deepEqual(readFileSync(foreignPath), beforeBytes, "openOverviewIndex must not delete a foreign-space search.db");

  const homeCorrupt = join(root, "home-corrupt");
  const corruptPath = homeSqlitePath(homeCorrupt, TEXT_SEARCH_STORE);
  mkdirSync(dirname(corruptPath), { recursive: true });
  writeFileSync(corruptPath, "not a sqlite database");
  const healed = openTextSearchIndex({ homeDirectory: homeCorrupt });
  healed.close();
  writeFileSync(corruptPath, "corrupted again");
  const healedOverview = openOverviewIndex({ homeDirectory: homeCorrupt, partitionRoot });
  healedOverview.close();
});

test("R-08 isPathInsideRoot canonicalizes symlinks and rejects sibling prefixes, traversals, and NUL bytes", t => {
  const base = mkdtempSync(join(tmpdir(), "molis-path-root-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "project");
  const sibling = join(base, "project-evil");
  mkdirSync(join(root, "nested"), { recursive: true });
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(root, "nested", "a.txt"), "ok");
  writeFileSync(join(root, "..dotfile.ts"), "ok");
  writeFileSync(join(sibling, "secret.txt"), "no");
  symlinkSync(join(sibling, "secret.txt"), join(root, "escape-file.txt"));
  symlinkSync(sibling, join(root, "escape-dir"));

  assert.equal(isPathInsideRoot(root, root), true);
  assert.equal(isPathInsideRoot(root, join(root, "nested", "a.txt")), true);
  assert.equal(isPathInsideRoot(root, join(root, "..dotfile.ts")), true);
  assert.equal(isPathInsideRoot(root, join(root, "nested", "future", "new.txt")), true);
  assert.equal(isPathInsideRoot(root, sibling), false);
  assert.equal(isPathInsideRoot(root, join(sibling, "secret.txt")), false);
  assert.equal(isPathInsideRoot(root, join(root, "..", "project-evil", "secret.txt")), false);
  assert.equal(isPathInsideRoot(root, join(root, "escape-file.txt")), false);
  assert.equal(isPathInsideRoot(root, join(root, "escape-dir", "secret.txt")), false);
  assert.equal(isPathInsideRoot(root, join(root, "escape-dir", "nonexistent.txt")), false);
  assert.equal(isPathInsideRoot(root, `${root}/a\0b`), false);
  assert.equal(isPathInsideRoot("", root), false);
});

test("withHeldHomeSqlite nested SAVEPOINT transaction avoids SQLITE_BUSY and isolates inner rollback", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-storage-savepoint-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  ensureStorageSpace(home);
  const baseline: SqliteBaseline = {
    version: 1,
    schema: "CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, val TEXT NOT NULL);",
  };
  const t0 = Date.now();
  withHeldHomeSqlite(home, "nested-test", baseline, db => {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO items (id, val) VALUES (?, ?)").run("outer", "kept");
      withHeldHomeSqlite(home, "nested-test", baseline, innerDb => {
        innerDb.prepare("INSERT INTO items (id, val) VALUES (?, ?)").run("inner-ok", "yes");
      }, {});
      assert.throws(() => withHeldHomeSqlite(home, "nested-test", baseline, innerDb => {
        innerDb.prepare("INSERT INTO items (id, val) VALUES (?, ?)").run("inner-bad", "no");
        throw new Error("inner fail");
      }, {}), /inner fail/);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }, {});
  assert.ok(Date.now() - t0 < 2_000, "nested SAVEPOINT completed immediately without 5s SQLITE_BUSY self-deadlock");
  const rows = withHeldHomeSqlite(home, "nested-test", baseline, db =>
    (db.prepare("SELECT id, val FROM items ORDER BY id").all() as Array<{ id: string; val: string }>).map(row => ({ id: row.id, val: row.val })), {});
  assert.deepEqual(rows, [{ id: "inner-ok", val: "yes" }, { id: "outer", val: "kept" }]);
});

test("PR-06 / P0-06: Home SQLite, block stores, search store, evidence blobs, and secret store refuse symlinks (C-03)", t => {
  const root = mkdtempSync(join(tmpdir(), "molis-storage-c03-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const outside = join(root, "outside");
  mkdirSync(home, { recursive: true });
  mkdirSync(outside, { recursive: true });
  ensureStorageSpace(home);

  const outsideDb = join(outside, "victim.db");
  writeFileSync(outsideDb, "ORIGINAL_BYTES");
  chmodSync(outsideDb, 0o644);
  const originalMode = statSync(outsideDb).mode & 0o777;

  // Store dir symlink
  const linkedDirStore = join(home, "dirlink");
  symlinkSync(outside, linkedDirStore);
  assert.throws(() => openHomeSqliteDatabase(home, "dirlink"), /actions\.forbidden|escapes|link/iu);

  // .db file symlink (and dangling symlink)
  const dbDir = join(home, "dblink");
  mkdirSync(dbDir, { recursive: true });
  symlinkSync(outsideDb, join(dbDir, "dblink.db"));
  assert.throws(() => openHomeSqliteDatabase(home, "dblink"), /link|escapes/iu);
  assert.throws(() => openReadOnlyHomeSqlite(home, "dblink"), /link|escapes/iu);
  assert.equal(readFileSync(outsideDb, "utf8"), "ORIGINAL_BYTES");
  assert.equal(statSync(outsideDb).mode & 0o777, originalMode);

  // -wal sidecar symlink
  const walDir = join(home, "wallink");
  mkdirSync(walDir, { recursive: true });
  symlinkSync(join(outside, "missing-wal"), join(walDir, "wallink.db-wal"));
  assert.throws(() => openHomeSqliteDatabase(home, "wallink"), /link/iu);
  assert.throws(() => openBaselineHomeSqlite(home, "wallink", { version: 1, schema: "CREATE TABLE t(id TEXT);" }), /link/iu);
  assert.throws(() => openExistingBaselineHomeSqlite(home, "wallink", { version: 1, schema: "CREATE TABLE t(id TEXT);" }), /link/iu);

  // Home block store symlink (openHomeBlockDatabase / openExistingHomeBlockDatabase)
  const blockTables = { block: "home" as const, owner: "test-owner", schema: "CREATE TABLE IF NOT EXISTS t_c03 (id TEXT PRIMARY KEY);" };
  const homeBlockDir = join(home, "home");
  mkdirSync(homeBlockDir, { recursive: true });
  symlinkSync(outsideDb, join(homeBlockDir, "home.db"));
  assert.throws(() => openHomeBlockDatabase(home, blockTables), /link|escapes/iu);
  assert.throws(() => openExistingHomeBlockDatabase(home, blockTables), /link|escapes/iu);
  assert.equal(readFileSync(outsideDb, "utf8"), "ORIGINAL_BYTES");
  assert.equal(statSync(outsideDb).mode & 0o777, originalMode);

  // Search store symlink refused without deleting target
  const searchDir = join(home, TEXT_SEARCH_STORE);
  mkdirSync(searchDir, { recursive: true });
  symlinkSync(outsideDb, join(searchDir, `${TEXT_SEARCH_STORE}.db`));
  assert.throws(() => openSearchStoreDatabase(home, "test-search"), /link|escapes/iu);
  assert.equal(readFileSync(outsideDb, "utf8"), "ORIGINAL_BYTES");

  // Evidence content store refuses symlinked blobs/shard/blob file
  const evidenceRoot = join(root, "evidence");
  mkdirSync(evidenceRoot, { recursive: true });
  const sampleMd = "hello evidence";
  const ref = evidenceContentRef(sampleMd);
  const digest = ref.split("/").pop()!;
  const outsideBlob = join(outside, "secret.blob");
  writeFileSync(outsideBlob, "SECRET");
  const shardDir = join(evidenceRoot, "blobs", digest.slice(0, 2));
  mkdirSync(shardDir, { recursive: true });
  symlinkSync(outsideBlob, join(shardDir, `${digest}.blob`));
  const evidenceStore = createEvidenceContentStore({
    rootDirectory: evidenceRoot,
    secretStore: {
      get: () => Buffer.alloc(32, 7).toString("base64"),
      put: () => {},
      delete: () => {},
      createIfAbsent: () => true,
      deleteIfPresent: () => false,
      backend: () => ({ kind: "aes-gcm-file", label: "test", masterKeyExternal: false, formatVersion: 1 }),
    },
  });
  assert.throws(() => evidenceStore.read(ref), /link|escapes/iu);
  assert.throws(() => evidenceStore.write(sampleMd), /link|escapes/iu);
  assert.throws(() => evidenceStore.delete(ref), /link|escapes/iu);
  assert.equal(readFileSync(outsideBlob, "utf8"), "SECRET");

  // Secret store refuses symlinked secrets.key and secrets.json
  const secHome = join(root, "sec-home");
  const secDir = join(secHome, "security");
  mkdirSync(secDir, { recursive: true });
  const outsideKey = join(outside, "key.txt");
  writeFileSync(outsideKey, Buffer.alloc(32, 3).toString("base64"));
  symlinkSync(outsideKey, join(secDir, "secrets.key"));
  runWithMolisWorkHome(secHome, () => {
    assert.throws(() => createFileSecretStore(), /link|escapes/iu);
  });
  const secHome2 = join(root, "sec-home-2");
  const secDir2 = join(secHome2, "security");
  mkdirSync(secDir2, { recursive: true });
  const outsideSecrets = join(outside, "secrets.json");
  writeFileSync(outsideSecrets, JSON.stringify({ version: 1, backend: "aes-gcm-file", entries: {} }));
  symlinkSync(outsideSecrets, join(secDir2, "secrets.json"));
  runWithMolisWorkHome(secHome2, () => {
    assert.throws(() => {
      const store = createFileSecretStore();
      store.get("k");
    }, /link|escapes/iu);
  });
});

test("PR-06 / P2-11: canonicalHomePath rethrows ELOOP instead of falling back lexically", t => {
  const root = mkdtempSync(join(tmpdir(), "molis-eloop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, "a");
  const b = join(root, "b");
  symlinkSync(b, a);
  symlinkSync(a, b);
  assert.throws(() => canonicalHomePath(a), (error: NodeJS.ErrnoException) => error.code === "ELOOP");
  assert.throws(() => canonicalHomePath(`${root}/a\0b`), /Invalid path|forbidden/iu);
});

test("PR-06 / P1-11: derivedIndex isolates cancel generator errors and compensates failed mark() asynchronously", async () => {
  const events: string[] = [];
  let markAttempts = 0;
  let shouldMarkFail = true;
  let shouldDeriveFail = true;
  const index = derivedIndex<string>({
    key: owner => owner,
    stale: () => true,
    mark: () => {
      markAttempts += 1;
      if (shouldMarkFail) throw new Error("transient mark lock");
      events.push("marked");
    },
    *derive() {
      try {
        yield;
        return !shouldDeriveFail;
      } finally {
        events.push("finally");
        if (shouldDeriveFail) throw new Error("cleanup boom");
      }
    },
  });
  // Start a suspended generator job.
  assert.equal(index.derive("p1"), "pending");
  // Cancelling inside beforeCommit must not throw or roll back the owner's transaction.
  const conn = {
    tx: false,
    exec(sql: string) {
      if (sql === "BEGIN IMMEDIATE") this.tx = true;
      if (sql === "COMMIT" || sql === "ROLLBACK") this.tx = false;
    },
    inTransaction() {
      return this.tx;
    },
  };
  const committed = runLibraryTransaction(conn, hooks => {
    index.join(hooks, "p1");
    return "saved";
  });
  assert.equal(committed, "saved");
  assert.equal(markAttempts, 1);

  // Second write while suspect must NOT block on mark() synchronously.
  runLibraryTransaction(conn, hooks => {
    index.join(hooks, "p1");
    return "saved-while-suspect";
  });
  assert.equal(markAttempts, 1);

  // Once the transient lock clears while derive still fails, the next turn persists the dirty mark asynchronously.
  shouldMarkFail = false;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(markAttempts, 2);
  assert.ok(events.includes("marked"));
  index.close();
});

test("PR-06 / P1-11: LocalSqliteJournal.appendEvent suppresses ghost events on rollback and emits after commit", t => {
  const dir = mkdtempSync(join(tmpdir(), "molis-journal-evt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = new LocalSqliteStorage(join(dir, "project.db"));
  t.after(() => storage.close());
  storage.db.exec("CREATE TABLE project_root (project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p1');");
  storage.db.exec(LOCAL_JOURNAL_SCHEMA_SQL);

  const seen: string[] = [];
  const off = onEventAppended(projectId => seen.push(projectId));
  t.after(off);

  const event = (id: string) => ({
    eventId: id,
    projectId: "p1",
    actorId: "u1",
    type: "test.evt",
    objectType: "test",
    objectId: id,
    reason: "test",
    payload: {},
    at: new Date().toISOString(),
  });

  // Rolled-back outer transaction fires 0 events.
  assert.throws(() => storage.db.transaction(() => {
    storage.appendEvent(event("e-rollback"));
    assert.equal(seen.length, 0);
    throw new Error("abort");
  })(), /abort/);
  assert.equal(seen.length, 0);
  assert.equal(storage.readEventsDescending("p1").length, 0);

  // Rolled-back nested savepoint inside committed outer transaction fires only the outer event after commit.
  storage.db.transaction(() => {
    storage.appendEvent(event("e-outer"));
    assert.throws(() => storage.db.transaction(() => {
      storage.appendEvent(event("e-inner-fail"));
      throw new Error("inner abort");
    })(), /inner abort/);
    assert.equal(seen.length, 0);
  })();
  assert.deepEqual(seen, ["p1"]);
  assert.deepEqual(storage.readEventsDescending("p1").map(row => row.event_id), ["e-outer"]);

  // Manual BEGIN + ROLLBACK fires 0 events.
  storage.db.exec("BEGIN");
  storage.appendEvent(event("e-manual-rollback"));
  storage.db.exec("ROLLBACK");
  assert.deepEqual(seen, ["p1"]);
});

// Merged from tests/storage-real-paths.test.ts: homeKey, canonicalHomePath, realPathThroughExisting, and dangling symlink containment (C-03).
function realPathFolder(t: test.TestContext): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "molis-real-paths-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "real"));
  symlinkSync(join(root, "real"), join(root, "link"));
  return root;
}

test("one Home has one key through a link, before its folder is made and after", t => {
  const root = realPathFolder(t), home = join(root, "link", "home");
  const before = homeKey(home);
  assert.equal(before, join(root, "real", "home"));
  mkdirSync(home);
  assert.equal(homeKey(home), before);
  assert.equal(homeKey(join(root, "real", "home", "..", "home")), before);
});

test("a key is made for what cannot be read: a path below a file, or a loop of links", t => {
  const root = realPathFolder(t);
  writeFileSync(join(root, "file"), "");
  symlinkSync(join(root, "loop"), join(root, "loop"));
  assert.equal(homeKey(join(root, "file", "home")), join(root, "file", "home"));
  assert.equal(homeKey(join(root, "loop")), join(root, "loop"));
  assert.throws(() => canonicalHomePath(join(root, "loop")), { code: "ELOOP" });
});

test("another letter case names the same Home on a disk that does not tell them apart", t => {
  const root = realPathFolder(t), home = join(root, "real", "CaseHome");
  mkdirSync(home);
  const typed = join(root, "real", "casehome");
  if (!existsSync(typed)) return t.skip("this disk tells letter cases apart");
  assert.equal(homeKey(typed), home);
  assert.equal(realPathThroughExisting(typed), typed);
});

test("a key is made below a folder that cannot be entered, where the strict walk refuses", t => {
  if (process.getuid?.() === 0) return t.skip("root reads every folder");
  const root = realPathFolder(t), closed = join(root, "real", "closed");
  mkdirSync(closed);
  chmodSync(closed, 0);
  try {
    assert.equal(homeKey(join(root, "link", "closed", "home")), join(closed, "home"));
    assert.throws(() => canonicalHomePath(join(closed, "home")), { code: "EACCES" });
    assert.throws(() => realPathThroughExisting(join(closed, "home")), { code: "EACCES" });
  } finally { chmodSync(closed, 0o700); }
});

test("C-03 the walk a write goes through follows links and throws on anything but a path not made yet", t => {
  const root = realPathFolder(t);
  writeFileSync(join(root, "file"), "");
  symlinkSync(join(root, "loop"), join(root, "loop"));
  assert.equal(realPathThroughExisting(join(root, "link", "new", "file.txt")), join(root, "real", "new", "file.txt"));
  assert.throws(() => realPathThroughExisting(join(root, "file", "below")), { code: "ENOTDIR" });
  assert.throws(() => realPathThroughExisting(join(root, "loop")), { code: "ELOOP" });
});

test("C-03 a link to nowhere is not taken for a place inside: what would be written through it is refused", t => {
  const root = realPathFolder(t), space = join(root, "space"), outside = join(root, "outside");
  mkdirSync(space); mkdirSync(outside); writeFileSync(join(outside, "file"), "");
  symlinkSync(join(outside, "not-there-yet"), join(space, "file-link"));
  symlinkSync(join(outside, "no-folder"), join(space, "folder-link"));
  symlinkSync(join(outside, "file", "below"), join(space, "below-a-file"));
  symlinkSync(join(space, "later"), join(space, "own-link"));
  for (const path of ["file-link", "folder-link/new.txt", "below-a-file", "own-link"].map(name => join(space, name))) {
    assert.throws(() => canonicalHomePath(path), { code: "actions.forbidden", text_key: "common.error.forbidden" }, path);
    assert.throws(() => realPathThroughExisting(path), error => ["actions.forbidden", "ENOTDIR"].includes((error as { code: string }).code), path);
    assert.equal(isPathInsideRoot(space, path), false, path);
  }
  const fresh = join(space, "new", "file.txt");
  assert.deepEqual([canonicalHomePath(fresh), realPathThroughExisting(fresh), isPathInsideRoot(space, fresh)], [fresh, fresh, true]);
  const belowFile = join(outside, "file", "below", "deeper");
  assert.equal(canonicalHomePath(belowFile), belowFile, "below a plain file is only not there");
});

// Merged from tests/sync-baseline-triggers.test.ts (S08->S07)
test("SLIM-05: a missing baseline trigger is recreated idempotently on reopen", t => {
  const home = mkdtempSync(join(tmpdir(), "sync-trigger-baseline-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home);
  const baseline = { version: 1, schema: "CREATE TABLE business(id TEXT);CREATE TABLE changes(id TEXT);CREATE TRIGGER business_mark AFTER INSERT ON business BEGIN INSERT INTO changes VALUES(NEW.id);END;" };
  const db = openBaselineHomeSqlite(home, "test", baseline);
  db.close();
  const filename = homeSqlitePath(home, "test"), modified = new DatabaseSync(filename);
  modified.exec("DROP TRIGGER business_mark;PRAGMA wal_checkpoint(TRUNCATE)");
  modified.close();
  const reopened = openBaselineHomeSqlite(home, "test", baseline);
  try {
    assert.ok(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='business_mark'").get(), "missing trigger recreated idempotently");
    reopened.exec("INSERT INTO business VALUES ('a')");
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM changes WHERE id='a'").get()!.n, 1);
  } finally {
    reopened.close();
  }
});
