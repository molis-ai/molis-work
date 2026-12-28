// A write that SQLite has already rolled back (a full disk, an I/O error) reports that cause. A hand-written `ROLLBACK` in the catch then
// fails itself ("no transaction is active") and used to replace it, so the person and the log saw a sentence about transactions instead.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { homeSqlitePath, openSqliteConnection, runImmediateTransaction } from "@molis-ai/molis-work-storage";
import { createBlueprintsService } from "@molis-ai/molis-work-service-blueprints";
import { openPersonSettings } from "../apps/local-host/dist/person-settings/index.js";

const CAUSE = "database or disk is full";
async function openHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "home-transaction-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  /** From here on, a write into `table` ends the way SQLite ends one it cannot finish: rolled back already, with the cause. */
  const fillDisk = (table: string) => {
    const db = new DatabaseSync(homeSqlitePath(home, "home"));
    try { db.exec(`CREATE TRIGGER disk_full BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ROLLBACK, '${CAUSE}'); END`); } finally { db.close(); }
  };
  return { home, fillDisk };
}

test("a personal setting that could not be written says why, and the next write works", async t => {
  const { home, fillDisk } = await openHome(t);
  const settings = openPersonSettings(home);
  t.after(() => settings.close());
  const person = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as never;
  const owner = { install_id: "install", plugin_id: "plugin" }, declared = { keys: [{ key: "tone", kind: "preference" }] } as never;
  fillDisk("person_settings");
  assert.throws(() => settings.set(person, owner, declared, "tone", "calm"), { message: CAUSE });
  settings.db.exec("DROP TRIGGER disk_full");
  assert.equal(settings.set(person, owner, declared, "tone", "calm").value, "calm");
});

test("a scenario draft that could not be saved says why", async t => {
  const { home, fillDisk } = await openHome(t);
  const drafts = createBlueprintsService(home), scope = { actor_id: "web-user", project_id: null };
  const input = { blueprint: { title: "Weekly review" } } as never;
  drafts.saveDraft(scope, input, "en");
  fillDisk("blueprint_drafts");
  assert.throws(() => drafts.saveDraft(scope, input, "en"), { message: CAUSE });
});

test("runImmediateTransaction handles raw DatabaseSync, nested savepoints, reject mode, async refusal, and ProjectConnection", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)");

    // Basic commit + nested savepoint rollback preserving outer write.
    runImmediateTransaction(db, () => {
      db.prepare("INSERT INTO items (id, label) VALUES (?, ?)").run(1, "outer");
      assert.throws(() => runImmediateTransaction(db, () => {
        db.prepare("INSERT INTO items (id, label) VALUES (?, ?)").run(2, "inner");
        throw new Error("inner-failed");
      }, { savepointPrefix: "_test_sp" }), { message: "inner-failed" });
    });
    assert.deepEqual(
      db.prepare("SELECT id, label FROM items ORDER BY id").all().map(row => ({ ...row })),
      [{ id: 1, label: "outer" }],
    );

    // nested: "reject" refuses inside an active transaction without corrupting outer commit.
    runImmediateTransaction(db, () => {
      db.prepare("INSERT INTO items (id, label) VALUES (?, ?)").run(3, "outer-2");
      assert.throws(
        () => runImmediateTransaction(db, () => undefined, { nested: "reject" }),
        /Nested SQLite transaction/,
      );
    });
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM items").get() as { count: number }).count, 2);

    // Returning a promise rolls back synchronous writes and throws TypeError.
    assert.throws(
      () => runImmediateTransaction(db, () => {
        db.prepare("INSERT INTO items (id, label) VALUES (?, ?)").run(4, "async-bad");
        return Promise.resolve("nope");
      }),
      /cannot return a promise/i,
    );
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM items").get() as { count: number }).count, 2);

    // Preserves SQLite's own rollback error (e.g. disk full trigger) without replacing it.
    db.exec(`CREATE TRIGGER disk_full BEFORE INSERT ON items WHEN NEW.id = 99 BEGIN SELECT RAISE(ROLLBACK, '${CAUSE}'); END`);
    assert.throws(() => runImmediateTransaction(db, () => {
      db.prepare("INSERT INTO items (id, label) VALUES (?, ?)").run(99, "full");
    }), { message: CAUSE });
  } finally {
    db.close();
  }

  // ProjectConnection delegation works cleanly with nested immediate transactions.
  const conn = openSqliteConnection(":memory:");
  try {
    conn.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY)");
    runImmediateTransaction(conn, () => {
      conn.prepare("INSERT INTO entries (id) VALUES (?)").run(1);
      runImmediateTransaction(conn, () => {
        conn.prepare("INSERT INTO entries (id) VALUES (?)").run(2);
      });
    });
    assert.equal((conn.prepare("SELECT COUNT(*) AS count FROM entries").get() as { count: number }).count, 2);
  } finally {
    conn.close();
  }

  // Bare exec-only handle (no isTransaction/inTransaction) also enforces nested: "reject" via savepoint depth.
  const executed: string[] = [];
  const bare = { exec(sql: string) { executed.push(sql); } };
  runImmediateTransaction(bare, () => {
    assert.throws(() => runImmediateTransaction(bare, () => undefined, { nested: "reject" }), /Nested SQLite transaction/);
  }, { savepointPrefix: "_bare_tx" });
  assert.deepEqual(executed, ["SAVEPOINT _bare_tx_0", "RELEASE _bare_tx_0"]);
});

test("a refused async transaction does not leave an unhandled rejection after rollback", async t => {
  for (const db of [new DatabaseSync(":memory:"), openSqliteConnection(":memory:")]) {
    t.after(() => { db.close(); });
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY)");
    assert.throws(() => runImmediateTransaction(db, async () => {
      db.exec("INSERT INTO items VALUES ('refused')");
      await Promise.resolve();
      throw new Error("late failure");
    }), TypeError);
    await new Promise<void>(resolve => setImmediate(resolve));
    runImmediateTransaction(db, () => db.exec("INSERT INTO items VALUES ('kept')"));
    assert.deepEqual(db.prepare("SELECT id FROM items").all().map(row => ({ ...row as object })), [{ id: "kept" }]);
  }
});

test("refusing a lazy transaction result never starts its work after rollback", async t => {
  for (const db of [new DatabaseSync(":memory:"), openSqliteConnection(":memory:")]) {
    t.after(() => { db.close(); });
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY)");
    const change = () => {
      db.exec("INSERT INTO items VALUES ('rolled back')");
      return { then() { db.exec("INSERT INTO items VALUES ('delayed')"); } };
    };
    assert.throws(() => runImmediateTransaction(db, change), TypeError);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(db.prepare("SELECT id FROM items").all(), []);
    if ("transaction" in db) {
      assert.throws(() => db.transaction(change)(), TypeError);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.deepEqual(db.prepare("SELECT id FROM items").all(), []);
    }
    runImmediateTransaction(db, () => db.exec("INSERT INTO items VALUES ('kept')"));
  }
});
