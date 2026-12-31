// A write that SQLite has already rolled back (a full disk, an I/O error) reports that cause. A hand-written `ROLLBACK` in the catch then
// fails itself ("no transaction is active") and used to replace it, so the person and the log saw a sentence about transactions instead.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { borrowedReplicaDatabase } from "@molis-ai/molis-work-module-sync-replication";
import { homeSqlitePath, openSqliteConnection, runImmediateTransaction, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { createSqliteReplica, initializeReplica, namespacedReplicaDatabase, readReplicaConflictPage, replicaSchemaSql, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { blueprintProvider } from "@molis-ai/molis-work-service-blueprints";
import { partitionEnablementJournal, projectCatalogJournal } from "../apps/local-host/dist/catalog-schema.js";
import { openPersonSettings } from "../apps/local-host/dist/person-settings/index.js";
import { pluginSyncDatabase } from "../apps/local-host/dist/plugin-sync-database.js";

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
  const provider = blueprintProvider({ home, locale: () => "en", access: async () => { throw new Error("unused"); }, packs: () => [], projectExists: async () => false, ensureProject: async () => {}, notify: () => {} });
  const saveDraft = provider.handlers.find(h => h.capability_id === blueprintActions.draftSave.capability_id)!;
  const caller = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], locale: "en", beforeEffect: async () => {} } as never;
  const input = { blueprint: { title: "Weekly review" } } as never;
  await saveDraft.handle(caller, input);
  fillDisk("blueprint_drafts");
  await assert.rejects(async () => saveDraft.handle(caller, input), { message: CAUSE });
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

function spyExec<T extends { exec(sql: string): unknown }>(target: T): { db: T; executed: string[] } {
  const executed: string[] = [];
  const db = new Proxy(target, {
    get(obj, prop) {
      if (prop === "exec") {
        return (sql: string) => {
          executed.push(sql);
          return obj.exec(sql);
        };
      }
      const value: unknown = Reflect.get(obj, prop, obj);
      return typeof value === "function" ? value.bind(obj) : value;
    },
  });
  return { db, executed };
}

test("ReplicaDatabase wrappers forward transaction/open state so top-level runImmediateTransaction uses BEGIN IMMEDIATE and nested calls use SAVEPOINT", () => {
  type Case = {
    name: string;
    setup: () => {
      wrapper: ReplicaDatabase;
      rawExec: (sql: string) => void;
      executed: string[];
      close: () => void;
      isTx: () => boolean | undefined;
      isOpen: () => boolean | (() => void) | undefined;
    };
  };

  const cases: Case[] = [
    {
      name: "borrowedReplicaDatabase(DatabaseSync)",
      setup() {
        const raw = new DatabaseSync(":memory:");
        const { db, executed } = spyExec(raw);
        const wrapper = borrowedReplicaDatabase(db);
        return { wrapper, rawExec: sql => raw.exec(sql), executed, close: () => raw.close(), isTx: () => wrapper.isTransaction, isOpen: () => wrapper.isOpen };
      },
    },
    {
      name: "borrowedReplicaDatabase(SqliteDatabase)",
      setup() {
        const raw = openSqliteConnection(":memory:");
        const { db, executed } = spyExec(raw);
        const wrapper = borrowedReplicaDatabase({
          get inTransaction() { return db.inTransaction; },
          get open() { return db.open; },
          exec: sql => db.exec(sql),
          prepare: sql => db.prepare(sql),
        });
        return { wrapper, rawExec: sql => raw.exec(sql), executed, close: () => raw.close(), isTx: () => wrapper.inTransaction, isOpen: () => wrapper.open };
      },
    },
    {
      name: "namespacedReplicaDatabase(DatabaseSync)",
      setup() {
        const raw = new DatabaseSync(":memory:");
        const { db, executed } = spyExec(raw);
        const wrapper = namespacedReplicaDatabase(db, "test_ns");
        return { wrapper, rawExec: sql => raw.exec(sql), executed, close: () => raw.close(), isTx: () => wrapper.isTransaction, isOpen: () => wrapper.isOpen };
      },
    },
    {
      name: "projectCatalogJournal(SqliteDatabase)",
      setup() {
        const raw = openSqliteConnection(":memory:");
        const { db, executed } = spyExec(raw);
        const wrapper = projectCatalogJournal(db);
        return { wrapper, rawExec: sql => raw.exec(sql), executed, close: () => raw.close(), isTx: () => wrapper.inTransaction, isOpen: () => wrapper.open };
      },
    },
    {
      name: "partitionEnablementJournal(SqliteDatabase)",
      setup() {
        const raw = openSqliteConnection(":memory:");
        const { db, executed } = spyExec(raw);
        const wrapper = partitionEnablementJournal(db);
        return { wrapper, rawExec: sql => raw.exec(sql), executed, close: () => raw.close(), isTx: () => wrapper.inTransaction, isOpen: () => wrapper.open };
      },
    },
    {
      name: "LocalProjectDatabase.replicationDatabase",
      setup() {
        const store = new LocalProjectDatabase(":memory:");
        const executed: string[] = [];
        const originalExec = store.db.exec.bind(store.db);
        store.db.exec = (sql: string) => { executed.push(sql); return originalExec(sql); };
        const wrapper = store.replicationDatabase;
        return { wrapper, rawExec: sql => originalExec(sql), executed, close: () => store.close(), isTx: () => wrapper.inTransaction, isOpen: () => wrapper.open };
      },
    },
    {
      name: "pluginSyncDatabase(DatabaseSync)",
      setup() {
        const raw = new DatabaseSync(":memory:");
        const { db, executed } = spyExec(raw);
        const wrapper = pluginSyncDatabase(db, "sync_aabbcc");
        return { wrapper, rawExec: sql => raw.exec(sql), executed, close: () => raw.close(), isTx: () => wrapper.isTransaction, isOpen: () => wrapper.isOpen };
      },
    },
  ];

  for (const entry of cases) {
    const { wrapper, rawExec, executed, close, isTx, isOpen } = entry.setup();
    try {
      wrapper.exec("CREATE TABLE tx_probe (id INTEGER PRIMARY KEY)");
      executed.length = 0;

      assert.equal(isOpen(), true, `${entry.name}: open before close`);
      if (entry.name.includes("(DatabaseSync)")) {
        assert.equal(wrapper.open, undefined, `${entry.name}: does not leak unbound DatabaseSync.prototype.open`);
      }
      assert.equal(isTx(), false, `${entry.name}: not in transaction before top-level run`);

      // Top-level commit + nested savepoint rollback + nested: "reject"
      runImmediateTransaction(wrapper, () => {
        assert.equal(isTx(), true, `${entry.name}: in transaction inside top-level run`);
        wrapper.prepare("INSERT INTO tx_probe (id) VALUES (?)").run(1);

        runImmediateTransaction(wrapper, () => {
          wrapper.prepare("INSERT INTO tx_probe (id) VALUES (?)").run(2);
        }, { savepointPrefix: "_nested_ok" });

        assert.throws(() => runImmediateTransaction(wrapper, () => {
          wrapper.prepare("INSERT INTO tx_probe (id) VALUES (?)").run(3);
          throw new Error("inner-abort");
        }, { savepointPrefix: "_nested_err" }), { message: "inner-abort" });

        assert.throws(
          () => runImmediateTransaction(wrapper, () => undefined, { nested: "reject" }),
          /Nested SQLite transaction/,
        );
      });

      assert.equal(isTx(), false, `${entry.name}: not in transaction after commit`);
      assert.deepEqual(executed, [
        "BEGIN IMMEDIATE",
        "SAVEPOINT _nested_ok_1",
        "RELEASE _nested_ok_1",
        "SAVEPOINT _nested_err_1",
        "ROLLBACK TO _nested_err_1; RELEASE _nested_err_1",
        "COMMIT",
      ], `${entry.name}: exact SQL sequence`);
      assert.deepEqual(
        wrapper.prepare("SELECT id FROM tx_probe ORDER BY id").all().map(row => row.id),
        [1, 2],
        `${entry.name}: committed rows match outer + succeeded nested savepoint`,
      );

      // Top-level rollback uses BEGIN IMMEDIATE -> ROLLBACK
      executed.length = 0;
      assert.throws(() => runImmediateTransaction(wrapper, () => {
        wrapper.prepare("INSERT INTO tx_probe (id) VALUES (?)").run(99);
        throw new Error("outer-abort");
      }), { message: "outer-abort" });
      assert.deepEqual(executed, ["BEGIN IMMEDIATE", "ROLLBACK"], `${entry.name}: top-level rollback SQL`);
      assert.equal(isTx(), false, `${entry.name}: not in transaction after rollback`);
      assert.deepEqual(
        wrapper.prepare("SELECT id FROM tx_probe ORDER BY id").all().map(row => row.id),
        [1, 2],
      );

      // Outer raw transaction on the underlying connection is observed through wrapper getters.
      executed.length = 0;
      rawExec("BEGIN IMMEDIATE");
      try {
        assert.equal(isTx(), true, `${entry.name}: reflects external outer transaction`);
        runImmediateTransaction(wrapper, () => {
          wrapper.prepare("INSERT INTO tx_probe (id) VALUES (?)").run(4);
        }, { savepointPrefix: "_ext_sp" });
        assert.throws(
          () => runImmediateTransaction(wrapper, () => undefined, { nested: "reject" }),
          /Nested SQLite transaction/,
        );
        rawExec("COMMIT");
      } catch (error) {
        rawExec("ROLLBACK");
        throw error;
      }
      assert.deepEqual(executed, ["SAVEPOINT _ext_sp_0", "RELEASE _ext_sp_0"], `${entry.name}: uses savepoint inside external tx`);
      assert.deepEqual(
        wrapper.prepare("SELECT id FROM tx_probe ORDER BY id").all().map(row => row.id),
        [1, 2, 4],
      );
    } finally {
      close();
    }
    assert.equal(isOpen(), false, `${entry.name}: reflects closed state`);
  }
});

test("readReplicaConflictPage bootstraps its conflict page table via BEGIN IMMEDIATE on wrapped journals", () => {
  const raw = openSqliteConnection(":memory:");
  try {
    raw.exec(replicaSchemaSql("project_catalog"));
    initializeReplica(projectCatalogJournal(raw));
    const { db, executed } = spyExec<SqliteDatabase>(raw);
    const journal = projectCatalogJournal(db);
    const replica = createSqliteReplica(journal, {
      authorize() {},
      wholeJournalConflictPages: true,
      read: () => null,
      apply() {},
    });
    const page = readReplicaConflictPage(replica);
    assert.ok(page);
    assert.equal(page.decisionCount, 0);
    assert.equal(page.waitingCount, 0);
    const beginIndex = executed.indexOf("BEGIN IMMEDIATE");
    const commitIndex = executed.indexOf("COMMIT");
    assert.ok(beginIndex >= 0, `expected BEGIN IMMEDIATE in ${JSON.stringify(executed)}`);
    assert.ok(commitIndex > beginIndex, `expected COMMIT after BEGIN IMMEDIATE in ${JSON.stringify(executed)}`);
    assert.equal(
      executed.slice(0, commitIndex).some(sql => sql.startsWith("SAVEPOINT _molis_tx_")),
      false,
      `conflict page bootstrap must not downgrade to a deferred savepoint: ${JSON.stringify(executed)}`,
    );
  } finally {
    raw.close();
  }
});

test("concurrent connections calling readReplicaConflictPage wait cleanly via busy_timeout instead of failing with SQLITE_BUSY", async t => {
  const dir = await mkdtemp(join(tmpdir(), "replica-conflict-busy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const storageUrl = import.meta.resolve("@molis-ai/molis-work-storage");
  const syncJournalUrl = import.meta.resolve("@molis-ai/molis-work-sync-journal");
  const localHostTestingUrl = import.meta.resolve("@molis-ai/molis-work-app-local-host/testing");
  const catalogSchemaUrl = new URL("../apps/local-host/dist/catalog-schema.js", import.meta.url).href;
  const pluginSyncUrl = new URL("../apps/local-host/dist/plugin-sync-database.js", import.meta.url).href;

  async function verifyConcurrentBootstrap(kind: "catalog" | "plugin" | "project") {
    const dbPath = join(dir, `${kind}.db`);
    const projectStoreA = kind === "project" ? new LocalProjectDatabase(dbPath) : null;
    const connA: SqliteDatabase = projectStoreA ? projectStoreA.db : openSqliteConnection(dbPath);
    t.after(() => {
      if (projectStoreA) { if (projectStoreA.db.open) projectStoreA.close(); }
      else if (connA.open) connA.close();
    });
    const namespace = kind === "catalog" ? "project_catalog" : kind === "plugin" ? "sync_aabbcc" : "project_approvals";
    connA.exec("CREATE TABLE hold_lock (id INTEGER PRIMARY KEY)");
    if (kind !== "project") connA.exec(replicaSchemaSql(namespace));
    const setupJournal = kind === "catalog"
      ? projectCatalogJournal(connA)
      : kind === "project"
        ? namespacedReplicaDatabase(projectStoreA!.replicationDatabase, namespace)
        : pluginSyncDatabase(borrowedReplicaDatabase({
          get inTransaction() { return connA.inTransaction; },
          get open() { return connA.open; },
          exec: sql => connA.exec(sql),
          prepare: sql => connA.prepare(sql),
        }), namespace);
    initializeReplica(setupJournal);
    setupJournal
      .prepare("INSERT INTO replica_conflicts (key, event, reason, waiting) VALUES (?, ?, ?, ?)")
      .run(`${kind}-conflict-1`, JSON.stringify({ key: `${kind}-conflict-1`, operationId: "op-1", base: 0, revision: 1, value: "v" }), "retained", 0);

    // Hold the WAL write lock on connection A while connection B bootstraps the conflict page.
    connA.exec("BEGIN IMMEDIATE");
    connA.prepare("INSERT INTO hold_lock (id) VALUES (?)").run(1);

    const workerScript = `
      const { parentPort, workerData } = require("node:worker_threads");
      (async () => {
        const { DatabaseSync } = await import("node:sqlite");
        const { openSqliteConnection } = await import(workerData.storageUrl);
        const { createSqliteReplica, namespacedReplicaDatabase, readReplicaConflictPage } = await import(workerData.syncJournalUrl);
        const { LocalProjectDatabase } = await import(workerData.localHostTestingUrl);
        const { projectCatalogJournal } = await import(workerData.catalogSchemaUrl);
        const { pluginSyncDatabase } = await import(workerData.pluginSyncUrl);
        if (workerData.kind === "catalog") {
          const connB = openSqliteConnection(workerData.dbPath);
          try {
            const journal = projectCatalogJournal(connB);
            const replica = createSqliteReplica(journal, {
              authorize() {},
              wholeJournalConflictPages: true,
              read: () => null,
              apply() {},
            });
            parentPort.postMessage({ type: "ready" });
            const page = readReplicaConflictPage(replica);
            parentPort.postMessage({ type: "done", page });
          } finally {
            connB.close();
          }
        } else if (workerData.kind === "project") {
          const storeB = new LocalProjectDatabase(workerData.dbPath, { existingOnly: true });
          try {
            const journal = namespacedReplicaDatabase(storeB.replicationDatabase, workerData.namespace);
            const replica = createSqliteReplica(journal, {
              authorize() {},
              wholeJournalConflictPages: true,
              read: () => null,
              apply() {},
            });
            parentPort.postMessage({ type: "ready" });
            const page = readReplicaConflictPage(replica);
            parentPort.postMessage({ type: "done", page });
          } finally {
            storeB.close();
          }
        } else {
          const connB = new DatabaseSync(workerData.dbPath);
          try {
            connB.exec("PRAGMA busy_timeout = 5000");
            const journal = pluginSyncDatabase(connB, workerData.namespace);
            const replica = createSqliteReplica(journal, {
              authorize() {},
              wholeJournalConflictPages: true,
              read: () => null,
              apply() {},
            });
            parentPort.postMessage({ type: "ready" });
            const page = readReplicaConflictPage(replica);
            parentPort.postMessage({ type: "done", page });
          } finally {
            connB.close();
          }
        }
      })().catch(error => {
        parentPort.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error), code: error?.code, errstr: error?.errstr });
      });
    `;

    const worker = new Worker(workerScript, {
      eval: true,
      workerData: { kind, dbPath, namespace, storageUrl, syncJournalUrl, localHostTestingUrl, catalogSchemaUrl, pluginSyncUrl },
    });
    const ready = Promise.withResolvers<void>();
    const done = Promise.withResolvers<{ decisionCount: number; waitingCount: number; conflicts: Array<{ key: string; reason: string; waiting?: boolean }> }>();
    worker.on("message", (message: { type: string; page?: { decisionCount: number; waitingCount: number; conflicts: Array<{ key: string; reason: string; waiting?: boolean }> }; message?: string; errstr?: string }) => {
      if (message.type === "ready") ready.resolve();
      else if (message.type === "done" && message.page) done.resolve(message.page);
      else if (message.type === "error") {
        const err = new Error(`worker failed: ${message.message} (${message.errstr ?? ""})`);
        ready.reject(err);
        done.reject(err);
      }
    });
    worker.on("error", err => { ready.reject(err); done.reject(err); });
    worker.on("exit", code => {
      if (code !== 0) {
        const err = new Error(`worker exited with code ${code}`);
        ready.reject(err);
        done.reject(err);
      }
    });

    try {
      await ready.promise;
      // Hold the lock long enough for connection B to hit BEGIN IMMEDIATE and block on busy_timeout.
      await new Promise(resolve => setTimeout(resolve, 120));
      connA.exec("COMMIT");
      const page = await done.promise;
      assert.equal(page.decisionCount, 1, `${kind}: decisionCount`);
      assert.equal(page.waitingCount, 0, `${kind}: waitingCount`);
      assert.deepEqual(
        page.conflicts.map(({ key, reason, waiting }) => ({ key, reason, waiting })),
        [{ key: `${kind}-conflict-1`, reason: "retained", waiting: false }],
        `${kind}: conflict rows`,
      );
      assert.ok(
        connA.prepare(`SELECT 1 FROM sqlite_schema WHERE name='${namespace}_replica_conflict_page_state' AND type='table'`).get(),
        `${kind}: conflict page state table created`,
      );
    } finally {
      if (connA.inTransaction) connA.exec("ROLLBACK");
      await worker.terminate();
    }
  }

  await verifyConcurrentBootstrap("catalog");
  await verifyConcurrentBootstrap("project");
  await verifyConcurrentBootstrap("plugin");
});
