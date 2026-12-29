import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { awaitPluginEffect } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginDatabase, PluginDatabaseDeclaration, PluginDefinition, PluginHostServices, PluginManifest, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSyncDatabaseDeclaration, pluginSyncNamespace, createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, partitionPluginScope, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { partitionDatabasePath } from "@molis-ai/molis-work-module-projects";
import {
  applySqliteBaseline,
  ensureStorageSpace,
  LocalSqliteStorage,
  nativeSqliteOwnerBoundary,
  openHomeSqliteFile,
  openPartitionLibrary,
  sqliteBaselineTriggers,
  sqliteErrorName
} from "@molis-ai/molis-work-storage";
import {
  type ReplicaDatabase
} from "@molis-ai/molis-work-sync-journal";
import {
  installReplicaTrigger
} from "@molis-ai/molis-work-module-sync-replication";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { codePackageServices, serviceAction, servicesCode } from "./fixtures/code-package-services.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { preinstalledEntry } from "./fixtures/preinstalled-fixture.js";

// S-46 (PLIB-06, PLIB-08, 113-4 own partition libraries): a plugin given `services.database` reaches its own tables in its own partition
// library and nothing else. Every statement runs under SQLite's native authorizer (`nativeSqliteOwnerBoundary`), which refuses schema
// changes, pragmas, platform technical tables (`events`, `idempotency_records`, `context_edges`, sync journals, `molis_storage_space`,
// `sqlite_schema`), attached/temp databases, writes in a read, recursive CTEs, and virtual tables other than JSON functions.

const isRefused = (error: unknown) => {
  const coded = error as { code?: string; message?: string } | undefined;
  return coded?.code === "actions.forbidden" || coded?.code === "ERR_SQLITE_ERROR" || /not authorized|no such table/iu.test(coded?.message ?? "");
};
const isBridgedRefused = (result: { value?: string; refused?: string }) =>
  result.value === undefined && typeof result.refused === "string"
  && (result.refused === "actions.forbidden" || result.refused === "ERR_SQLITE_ERROR" || /not authorized|no such table/iu.test(result.refused));

interface Probe { readonly id: string; readonly declaration: PluginDatabaseDeclaration; readonly definition: PluginDefinition; services(): PluginHostServices }

/** A plugin that exists only for the test: it declares its tables in its own partition library and keeps the services it started with. */
function probe(name: string, schema: string): Probe {
  const id = testPluginUuid(`com.example.${name}`);
  const declaration: PluginDatabaseDeclaration = { version: 1, read_permission: `${name}:read`, write_permission: `${name}:write`, schema };
  const manifest: PluginManifest = { plugin_uuid: id, name: id,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", declaration.read_permission, declaration.write_permission].map(permission => ({ permission, reason: "读写自己的表" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    routes: [{ route_id: "save", method: "POST", path: "/save" }], databases: { partition: declaration } };
  let services: PluginHostServices | undefined;
  return { id, declaration, services: () => services ?? assert.fail(`${name} has not started`),
    definition: { manifest, async start(context) {
      services = context.services;
      return { views: [], actions: [], routes: [{ route_id: "save", async handle({ body }) {
        const { sql, parameters } = body as { sql: string; parameters: string[] };
        await context.services!.database!.transaction(tx => tx.run(sql, parameters));
        return { status: 200, body: {} };
      } }] };
    } } };
}

const notes = () => probe("libprobe", `
  CREATE TABLE libprobe_notes (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, text TEXT NOT NULL);
  CREATE INDEX libprobe_notes_text ON libprobe_notes(text);
  CREATE TABLE libprobe_tags (id INTEGER PRIMARY KEY, note_id INTEGER NOT NULL REFERENCES libprobe_notes(id) ON DELETE CASCADE, tag TEXT NOT NULL);`);
const items = () => probe("libother", "CREATE TABLE libother_items (id INTEGER PRIMARY KEY, text TEXT NOT NULL);");

/** Per-plugin partition platforms over one Home and project, with both probes started in their own isolated partition DBs. */
async function platform(t: TestContext, trackNotes = false) {
  const home = mkdtempSync(join(tmpdir(), "plugin-project-library-")), file = partitionDatabasePath(home, DEMO_PROJECT_ID);
  mkdirSync(dirname(file), { recursive: true });
  ensureStorageSpace(home);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const artifacts = new ArtifactsModule(ports), processItems = new ProcessItemsModule(ports), ui = new UiHost();
  const platforms = new Map<string, ReturnType<typeof createPluginPlatform>>();
  const mine = notes(), other = items();
  if (trackNotes) mine.definition.manifest.sync = { protocol_version: 1, collections: [{ id: "notes", title: "Notes", schema_version: 1, requires: [],
    tracking: [{ table: "libprobe_notes", key: [{ column: "id" }] }] }] };
  for (const item of [mine, other]) {
    const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
      artifacts, processItems, ui,
      privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
      home: testPluginPlatformHome(home, () => null),
      partitionScope: partitionPluginScope(home, DEMO_PROJECT_ID, item.id, item.id) });
    platforms.set(item.id, running);
    const started = await running.start([preinstalledEntry(running, item.definition)]);
    assert.deepEqual([...started.running], [item.id], JSON.stringify(started));
  }
  const ownPath = (plugin: Probe) => partitionPluginScope(home, DEMO_PROJECT_ID, plugin.id, plugin.id).libraryPath();
  const mineDb = openHomeSqliteFile(ownPath(mine));
  const otherDb = openHomeSqliteFile(ownPath(other));
  t.after(async () => {
    try {
      mineDb.close();
      otherDb.close();
      for (const running of platforms.values()) {
        await running.closeCoordination();
        for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
      }
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const database = (plugin: Probe): PluginDatabase => plugin.services().database ?? assert.fail(`${plugin.id} was given no services.database`);
  const dbOf = (plugin: Probe) => plugin === other ? otherDb : mineDb;
  const count = (table: string, plugin: Probe = mine) => Number((dbOf(plugin).prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
  const runtimeOf = (plugin: Probe) => platforms.get(plugin.id)!.runtime;
  const installId = (plugin: Probe) => runtimeOf(plugin).list().find(record => record.plugin_id === plugin.id)!.install_id;
  return { home, store, file, mine, other, mineDb, otherDb, ownPath, runtimeOf, database, count, installId };
}

const write = (database: PluginDatabase, sql: string, parameters: Array<string | number | null> = []) =>
  database.transaction(tx => tx.run(sql, parameters));

test("S-46 trusted sync journals are atomic but confer no direct or transitive foreign-table access", async t => {
  const { mine, mineDb, database, count } = await platform(t, true);
  const db = database(mine), manifest = mine.definition.manifest;
  const namespace = pluginSyncNamespace(manifest, "notes"), log = namespace + "_replica_changes", insert = namespace + "_track_0_insert";
  const baseline = pluginSyncDatabaseDeclaration(manifest, mine.declaration);
  const original = sqliteBaselineTriggers(baseline.schema).get(insert);
  assert.ok(original, "the Host compiled a journal trigger from the admitted declaration");
  // Add a hidden non-business table in the same file to prove a rogue trigger cannot pivot into a foreign table.
  mineDb.exec("CREATE TABLE foreign_secret (text TEXT NOT NULL);");
  await write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "journaled"]);
  assert.equal(count(log), 1);
  assert.throws(() => db.all("SELECT * FROM sqlite_sequence"), isRefused);
  await assert.rejects(write(db, "UPDATE sqlite_sequence SET seq=0"), isRefused);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,(SELECT name FROM sqlite_sequence LIMIT 1))", [DEMO_PROJECT_ID]), isRefused);
  assert.throws(() => db.all(`SELECT * FROM ${log}`), isRefused);
  await assert.rejects(write(db, `INSERT INTO ${log}(key) VALUES('forbidden')`), isRefused);
  await assert.rejects(db.transaction(tx => {
    tx.run("INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "rolled back"]);
    throw new Error("revoke-before-commit");
  }), /revoke-before-commit/);
  assert.equal(count(log), 1);
  mineDb.exec(`CREATE TRIGGER rogue_nested AFTER INSERT ON ${log} BEGIN INSERT INTO foreign_secret(text) VALUES('stolen'); END`);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "nested"]), isRefused);
  assert.equal(count("foreign_secret"), 0);
  assert.equal(count(log), 1);
  mineDb.exec("DROP TRIGGER rogue_nested");
  const late = "CREATE TRIGGER late_journal AFTER INSERT ON libprobe_notes BEGIN INSERT INTO foreign_secret(text) VALUES('late'); END";
  installReplicaTrigger(mineDb as unknown as ReplicaDatabase, "late_journal", late);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "late"]), isRefused);
  assert.equal(count(log), 1);
  assert.equal(count("foreign_secret"), 0, "registering a late trigger does not extend the live handle");
  mineDb.exec(`DROP TRIGGER late_journal; DROP TRIGGER ${insert}`);
  mineDb.exec(`CREATE TRIGGER ${insert} AFTER INSERT ON libprobe_notes BEGIN INSERT INTO foreign_secret(text) VALUES('replaced'); END`);
  assert.throws(() => installReplicaTrigger(mineDb as unknown as ReplicaDatabase, insert, original), { code: "storage.replica_journal_invalid" });
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "replaced"]), isRefused);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "still replaced"]), isRefused);
  assert.equal(count("foreign_secret"), 0);
});

test("PLIB-06 a plugin that declares databases.partition gets services.database: its tables are made at start, and it reads and writes them", async t => {
  const { mine, mineDb, otherDb, database, count } = await platform(t);
  assert.ok(mineDb.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='libprobe_notes'").get());
  assert.ok(otherDb.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='libother_items'").get());
  const db = database(mine);
  await write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "一行"]);
  await db.transaction(tx => {
    const note = tx.get("SELECT id FROM libprobe_notes WHERE text = ?", ["一行"])!;
    tx.run("INSERT INTO libprobe_tags (note_id, tag) VALUES (?, ?)", [Number(note.id), "标签"]);
    tx.run("UPDATE libprobe_notes SET text = ? WHERE id = ?", ["改过", Number(note.id)]);
  });
  assert.deepEqual(db.all("SELECT n.text, t.tag FROM libprobe_notes n JOIN libprobe_tags t ON t.note_id = n.id ORDER BY n.id").map(row => ({ ...row })),
    [{ text: "改过", tag: "标签" }]);
  // A delete that cascades into the plugin's own child table runs the foreign key's sub-program: its steps are checked the same.
  await write(db, "DELETE FROM libprobe_notes WHERE text = ?", ["改过"]);
  assert.equal(count("libprobe_tags"), 0);
  // The JSON functions are the virtual tables a statement may read from: each reads only its argument.
  await write(db, "INSERT INTO libprobe_notes (project_id, text) SELECT ?, value FROM json_each(?)", [DEMO_PROJECT_ID, JSON.stringify(["甲", "乙"])]);
  assert.deepEqual(db.all("SELECT text FROM libprobe_notes WHERE text IN (SELECT value FROM json_each(?)) ORDER BY id", [JSON.stringify(["甲", "乙"])]).map(row => row.text), ["甲", "乙"]);
  assert.equal(db.all("SELECT key FROM json_tree(?)", ['{"a":[1]}']).length, 3);
});

test("PLIB-06 a read method runs only SELECT or WITH", async t => {
  const { mine, mineDb, database, count } = await platform(t);
  const db = database(mine);
  await write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "留着"]);
  const readOnly = { code: "actions.forbidden", text_key: "common.error.forbidden", details: { reason: "read_statement_required" } };
  for (const sql of ["DELETE FROM libprobe_notes", "INSERT INTO libprobe_notes (project_id, text) VALUES ('x', 'y')", "PRAGMA table_info(libprobe_notes)",
    "PRAGMA foreign_keys = OFF", "REINDEX libprobe_notes", "ATTACH DATABASE ':memory:' AS spare", "BEGIN", "VACUUM", "/* SELECT */ PRAGMA foreign_keys = OFF"]) {
    assert.throws(() => db.get(sql), readOnly, sql);
    assert.throws(() => db.all(sql), readOnly, sql);
  }
  assert.equal(count("libprobe_notes"), 1);
  assert.deepEqual({ ...(mineDb.prepare("PRAGMA foreign_keys").get() as object) }, { foreign_keys: 1 }, "the Host's connection keeps its foreign keys");
});

test("PLIB-06 a write runs only INSERT, UPDATE or DELETE", async t => {
  const { mine, mineDb, database } = await platform(t);
  const db = database(mine);
  for (const sql of ["CREATE TABLE libprobe_more (a)", "DROP TABLE libprobe_tags", "ALTER TABLE libprobe_notes ADD COLUMN extra TEXT", "PRAGMA foreign_keys = OFF",
    "REINDEX libprobe_notes", "SELECT * FROM libprobe_notes", "ATTACH DATABASE ':memory:' AS spare", "SAVEPOINT inside", "COMMIT"]) {
    await assert.rejects(write(db, sql), { code: "actions.forbidden", text_key: "common.error.forbidden", details: { reason: "write_statement_required" } }, sql);
    assert.equal(mineDb.isTransaction, false, `${sql}: rolled back`);
  }
  assert.ok(mineDb.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'libprobe_tags'").get(), "nothing dropped");
  assert.deepEqual({ ...(mineDb.prepare("PRAGMA foreign_keys").get() as object) }, { foreign_keys: 1 }, "the Host's connection keeps its foreign keys");
});

test("PLIB-06 a schema step or a pragma step is refused by SQLite's native authorizer, behind the keywords", async t => {
  const { mine, mineDb, database } = await platform(t);
  const boundary = nativeSqliteOwnerBoundary(mineDb, new Set(["libprobe_notes", "libprobe_tags"]), new Map());
  for (const sql of ["CREATE TABLE libprobe_more (a)", "CREATE INDEX libprobe_more_text ON libprobe_notes(text)", "DROP TABLE libprobe_tags",
    "DROP INDEX libprobe_notes_text", "ALTER TABLE libprobe_notes RENAME TO libprobe_renamed", "ALTER TABLE libprobe_notes ADD COLUMN extra TEXT",
    "PRAGMA journal_mode", "PRAGMA user_version = 9", "PRAGMA integrity_check", "VACUUM", "BEGIN", "SAVEPOINT inside"]) {
    assert.throws(() => boundary(sql, [], "write", () => mineDb.exec(sql)), isRefused, sql);
    assert.throws(() => boundary(sql, [], "read", () => mineDb.exec(sql)), isRefused, sql);
  }
  // Pragmas and other virtual tables written as table-valued functions pass the keywords and are refused by the native authorizer.
  const db = database(mine);
  for (const sql of ["SELECT * FROM pragma_table_info('libprobe_notes')", "SELECT * FROM pragma_table_info('libother_items') AS json_each",
    "SELECT name FROM pragma_database_list", "SELECT * FROM pragma_foreign_key_list('libprobe_notes')", "SELECT * FROM dbstat",
    "SELECT * FROM libprobe_notes WHERE text IN (SELECT name FROM pragma_table_list)"]) {
    assert.throws(() => db.all(sql), isRefused, sql);
  }
  await assert.rejects(write(db, "INSERT INTO libprobe_notes (project_id, text) SELECT ?, name FROM pragma_table_list", [DEMO_PROJECT_ID]), isRefused);
  assert.equal(mineDb.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'libprobe_tags'").get() !== undefined, true, "nothing dropped");
});

test("PLIB-06 another plugin's tables are physically isolated and neither read nor written", async t => {
  const { mine, other, database, count } = await platform(t);
  await write(database(other), "INSERT INTO libother_items (text) VALUES (?)", ["别人的"]);
  const db = database(mine);
  for (const sql of ["SELECT * FROM libother_items", "SELECT count(*) FROM libother_items", "WITH x AS (SELECT text FROM libother_items) SELECT * FROM x",
    "SELECT text FROM libprobe_notes WHERE text IN (SELECT text FROM libother_items)", "SELECT * FROM libprobe_notes JOIN libother_items"]) {
    assert.throws(() => db.all(sql), isRefused, sql);
  }
  for (const sql of ["INSERT INTO libother_items (text) VALUES ('mine')", "UPDATE libother_items SET text = 'mine'", "DELETE FROM libother_items",
    "INSERT INTO libprobe_notes (project_id, text) SELECT ?, text FROM libother_items"]) {
    await assert.rejects(write(db, sql, sql.includes("?") ? [DEMO_PROJECT_ID] : []), isRefused, sql);
  }
  assert.deepEqual(database(other).all("SELECT text FROM libother_items").map(row => row.text), ["别人的"]);
  assert.equal(count("libprobe_notes"), 0);
});

test("PLIB-06 the platform's technical tables in the partition library are neither read nor written", async t => {
  const { mine, database, count } = await platform(t);
  const db = database(mine), events = count("events"), spaces = count("molis_storage_space");
  for (const sql of ["DELETE FROM events", "DELETE FROM idempotency_records", "DELETE FROM context_edges", "DELETE FROM molis_storage_space"]) {
    await assert.rejects(write(db, sql), isRefused, sql);
  }
  for (const sql of ["SELECT * FROM events", "SELECT * FROM idempotency_records", "SELECT * FROM context_edges",
    "SELECT * FROM molis_storage_space", "SELECT * FROM sqlite_schema", "SELECT * FROM main.sqlite_master"]) {
    assert.throws(() => db.all(sql), isRefused, sql);
  }
  assert.equal(count("events"), events);
  assert.equal(count("molis_storage_space"), spaces);
});

test("PLIB-06 only the library itself: not temp, not an attached database", async t => {
  const { mine, database } = await platform(t);
  const db = database(mine);
  for (const sql of ["SELECT * FROM temp.sqlite_schema", "SELECT * FROM sqlite_temp_master", "SELECT * FROM main.libprobe_notes JOIN temp.sqlite_schema"]) {
    assert.throws(() => db.all(sql), isRefused, sql);
  }
  // `main.` is the library itself.
  assert.deepEqual(db.all("SELECT * FROM main.libprobe_notes"), []);
});

test("PLIB-06 a read method refuses a statement with a write step, and runs nothing of it", async t => {
  const { mine, database, count } = await platform(t);
  const db = database(mine);
  const sql = "WITH x AS (SELECT 1) INSERT INTO libprobe_notes (project_id, text) SELECT ?, 'through a read' FROM x RETURNING id";
  assert.throws(() => db.get(sql, [DEMO_PROJECT_ID]), isRefused);
  assert.throws(() => db.all(sql, [DEMO_PROJECT_ID]), isRefused);
  assert.throws(() => db.all("WITH x AS (SELECT 1) DELETE FROM libprobe_notes RETURNING id"), isRefused);
  // The same statement through the transaction's read methods: still a read.
  await assert.rejects(db.transaction(tx => tx.get(sql, [DEMO_PROJECT_ID])), isRefused);
  assert.equal(count("libprobe_notes"), 0);
});

test("PLIB-06 one statement at a time", async t => {
  const { mine, database, count } = await platform(t);
  const db = database(mine);
  assert.throws(() => db.all("SELECT 1; DELETE FROM libprobe_notes"), /more than one statement/u);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, 'a'); DELETE FROM libother_items", [DEMO_PROJECT_ID]), /more than one statement/u);
  assert.equal(count("libprobe_notes"), 0);
});

test("PLIB-06 a write body must finish in the same turn, and the transaction's handle is refused once the transaction is over", async t => {
  const { mine, mineDb, database, count } = await platform(t);
  const db = database(mine);
  await assert.rejects(db.transaction(async tx => {
    tx.run("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "异步"]);
    await Promise.resolve();
  }), { code: "actions.async_required" });
  assert.equal(count("libprobe_notes"), 0, "rolled back");
  assert.equal(mineDb.isTransaction, false);
  let kept: Parameters<Parameters<PluginDatabase["transaction"]>[0]>[0] | undefined;
  await db.transaction(tx => { kept = tx; });
  assert.throws(() => kept!.run("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "之后"]), { code: "actions.forbidden" });
  assert.throws(() => kept!.get("SELECT 1 FROM libprobe_notes"), { code: "actions.forbidden" });
  assert.equal(count("libprobe_notes"), 0);
});

test("PLIB-06 S-18 a page's route writes for its request: once the request ended the write is refused, though the route hands the service no check", async t => {
  const { mine, runtimeOf, installId, count } = await platform(t);
  const save = runtimeOf(mine).contribution(installId(mine))!.routes![0]!;
  const request = (text: string, refusal?: Error) => save.handle({ params: {}, query: new URLSearchParams(), method: "POST", pathname: "/save",
    body: { sql: "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", parameters: [DEMO_PROJECT_ID, text] },
    execution: { beforeEffect: async () => { if (refusal) throw refusal; } } } as unknown as PluginRouteRequest);
  const ended = new ActionError("actions.forbidden", "the page signed out", { text_key: "common.error.forbidden" });
  assert.equal((await request("signed out", ended)).status, 403);
  assert.equal(count("libprobe_notes"), 0, "nothing is written for a request that ended");
  assert.equal((await request("current")).status, 200);
  assert.equal(count("libprobe_notes"), 1);
});

test("S-18 C-09 P1-2 a route write started after the route returned, aborted, or ended mid-beforeEffect is rejected with actions.expired and writes 0 rows", async t => {
  const home = mkdtempSync(join(tmpdir(), "plugin-route-ended-")), file = partitionDatabasePath(home, DEMO_PROJECT_ID);
  mkdirSync(dirname(file), { recursive: true });
  ensureStorageSpace(home);
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file), actions = pluginActions(store, DEMO_PROJECT_ID);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const id = testPluginUuid("com.example.routeended");
  const declaration: PluginDatabaseDeclaration = { version: 1, read_permission: "routeended:read", write_permission: "routeended:write",
    schema: "CREATE TABLE routeended_notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);" };
  let deferredDbWrite: Promise<unknown> | undefined;
  let deferredEffectCheck: Promise<unknown> | undefined;
  let deferredReady = Promise.withResolvers<void>();
  let inflightWrite: Promise<unknown> | undefined;
  const manifest: PluginManifest = { plugin_uuid: id, name: id,
    publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", declaration.read_permission, declaration.write_permission].map(permission => ({ permission, reason: "test route writes" })),
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    routes: [
      { route_id: "defer", method: "POST", path: "/defer" },
      { route_id: "abort-mid-route", method: "POST", path: "/abort-mid-route" },
      { route_id: "fire-and-forget", method: "POST", path: "/fire-and-forget" },
    ],
    databases: { partition: declaration } };
  const definition: PluginDefinition = { manifest, async start(context) {
    const db = context.services!.database!;
    return { views: [], actions: [], routes: [
      { route_id: "defer", async handle() {
        setTimeout(() => {
          deferredEffectCheck = awaitPluginEffect();
          deferredDbWrite = db.transaction(tx => tx.run("INSERT INTO routeended_notes(text) VALUES(?)", ["after-return"]));
          // Prevent unhandled rejection before the test awaits both promises.
          void deferredEffectCheck.catch(() => {});
          void deferredDbWrite.catch(() => {});
          deferredReady.resolve();
        }, 0);
        return { status: 200, body: { ok: true } };
      } },
      { route_id: "abort-mid-route", async handle({ body }) {
        const { abort } = body as { abort: () => void };
        abort();
        await db.transaction(tx => tx.run("INSERT INTO routeended_notes(text) VALUES(?)", ["after-abort"]));
        return { status: 200, body: { ok: true } };
      } },
      { route_id: "fire-and-forget", async handle() {
        inflightWrite = db.transaction(tx => tx.run("INSERT INTO routeended_notes(text) VALUES(?)", ["mid-before-effect"]));
        void inflightWrite.catch(() => {});
        return { status: 200, body: { ok: true } };
      } },
    ] };
  } };
  const running = createPluginPlatform({ actions, project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }),
    home: testPluginPlatformHome(home, () => null),
    partitionScope: partitionPluginScope(home, DEMO_PROJECT_ID, id, id) });
  const started = await running.start([preinstalledEntry(running, definition)]);
  assert.deepEqual([...started.running], [id]);
  const ownDb = openHomeSqliteFile(partitionPluginScope(home, DEMO_PROJECT_ID, id, id).libraryPath());
  t.after(async () => {
    try {
      ownDb.close();
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
  const installId = running.runtime.list().find(record => record.plugin_id === id)!.install_id;
  const route = (routeId: string) => running.runtime.contribution(installId)!.routes!.find(r => r.route_id === routeId)!;
  const rowCount = () => Number((ownDb.prepare("SELECT count(*) AS n FROM routeended_notes").get() as { n: number }).n);
  const expired = { code: "actions.expired", text_key: "common.error.forbidden" };

  // 1. Timer fires after route returned HTTP 200 (`ended.has(route) === true`).
  let beforeEffectCalls = 0;
  const deferAnswer = await route("defer").handle({ params: {}, query: {}, method: "POST", pathname: "/defer", actor_id: "tester", body: {},
    execution: { beforeEffect: async () => { beforeEffectCalls += 1; } } } as unknown as PluginRouteRequest);
  assert.equal(deferAnswer.status, 200);
  await deferredReady.promise;
  await assert.rejects(deferredEffectCheck!, expired);
  await assert.rejects(deferredDbWrite!, expired);
  assert.equal(beforeEffectCalls, 0, "ended route never silently bypasses or re-runs beforeEffect");
  assert.equal(rowCount(), 0, "0 rows persisted by deferred post-return write");

  // 2. Caller signal aborts while the route handler is still running (even with a no-op beforeEffect).
  const controller = new AbortController();
  const abortAnswer = await route("abort-mid-route").handle({ params: {}, query: {}, method: "POST", pathname: "/abort-mid-route", actor_id: "tester",
    body: { abort: () => controller.abort() },
    execution: { signal: controller.signal, beforeEffect: async () => {} } } as unknown as PluginRouteRequest);
  assert.equal(abortAnswer.status, 409);
  assert.equal((abortAnswer.body as { code?: string }).code, "actions.expired");
  assert.equal(rowCount(), 0, "0 rows persisted after route signal aborted");

  // 3. Unawaited write starts while route is open, route returns 200 before beforeEffect settles.
  const releaseBeforeEffect = Promise.withResolvers<void>();
  const fafAnswer = await route("fire-and-forget").handle({ params: {}, query: {}, method: "POST", pathname: "/fire-and-forget", actor_id: "tester", body: {},
    execution: { beforeEffect: () => releaseBeforeEffect.promise } } as unknown as PluginRouteRequest);
  assert.equal(fafAnswer.status, 200);
  releaseBeforeEffect.resolve();
  await assert.rejects(inflightWrite!, expired);
  assert.equal(rowCount(), 0, "0 rows persisted when route ended while beforeEffect was pending");
});

test("PLIB-06 a stopped plugin's client is refused, the same after it starts again", async t => {
  const { runtimeOf, mine, database, installId, count } = await platform(t);
  const old = database(mine);
  await runtimeOf(mine).stop(installId(mine));
  for (const phase of ["stopped", "restarted"] as const) {
    if (phase === "restarted") await runtimeOf(mine).start(installId(mine));
    // BL-411: outside every call the stopped activation's client is refused and does nothing: a read gives nothing, a write never settles.
    assert.equal(old.all("SELECT * FROM libprobe_notes"), undefined, phase);
    assert.equal(await within(write(old, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, phase])), PENDING, phase);
  }
  assert.equal(count("libprobe_notes"), 0);
  await write(database(mine), "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "这一次的"]);
  assert.equal(count("libprobe_notes"), 1);
});

test("PLIB-06 SQLD-06 a Host connection without native SQLite setAuthorizer refuses every statement", () => {
  const unprotected = { exec: () => undefined, prepare: () => ({ get: () => undefined, all: () => [], run: () => undefined }) };
  assert.throws(() => nativeSqliteOwnerBoundary(unprotected as never, new Set(["libprobe_notes"]), new Map()), { code: "actions.service_unavailable" });
});

test("PLIB-06 the native authorizer re-reads the schema on schema_version change so rogue views and triggers are refused immediately", async t => {
  const { mine, mineDb, database } = await platform(t);
  const db = database(mine);
  assert.deepEqual(db.all("SELECT * FROM libprobe_notes"), []);
  mineDb.exec("CREATE VIEW rogue_view AS SELECT * FROM molis_storage_space;");
  assert.throws(() => db.all("SELECT * FROM rogue_view"), isRefused);
  mineDb.exec("DROP VIEW rogue_view;");
  assert.deepEqual(db.all("SELECT * FROM libprobe_notes"), []);
});

/** What another process gets from `BEGIN IMMEDIATE` on the file, right now: SQLite's result code, or 0 when it got the write lock. */
const writeLockFromOutside = (file: string) => Number(execFileSync(process.execPath, ["--input-type=module", "-e", `
  import { DatabaseSync } from "node:sqlite";
  const db = new DatabaseSync(process.argv[1], { timeout: 0 });
  try { db.exec("BEGIN IMMEDIATE; ROLLBACK"); process.stdout.write("0"); }
  catch (error) { process.stdout.write(String(error.errcode)); }
  finally { db.close(); }`, file], { encoding: "utf8" }));

test("PLIB-08 SQLD-05 one SQLite library per file: the reader is read-only and opening and closing it does not let go of the Host's write lock", async t => {
  const { home, mine, mineDb, ownPath, database } = await platform(t);
  const file = ownPath(mine);
  const scope = partitionPluginScope(home, DEMO_PROJECT_ID, mine.id, mine.id);
  const baseline = pluginSyncDatabaseDeclaration(mine.definition.manifest, mine.declaration);
  const openReader = () => openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), baseline),
  });
  const library = openReader();
  try {
    assert.equal(library.reader.constructor, mineDb.constructor, "the reader is the same kind of connection as the Host's");
    assert.notEqual(library.reader, library.writer);
    assert.throws(() => library.reader.prepare("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)").run(DEMO_PROJECT_ID, "经读连接"),
      error => sqliteErrorName(error) === "SQLITE_READONLY", "SQLite itself refuses a write through it: the option took effect");
  } finally { library.close(); }
  // Two SQLite libraries in one process drop each other's POSIX locks when either closes a connection on the file. The lock itself says.
  assert.equal(writeLockFromOutside(file), 0, "free before the Host writes");
  const second = openReader();
  mineDb.exec("BEGIN IMMEDIATE");
  try {
    assert.equal(writeLockFromOutside(file), 5, "the Host's transaction holds it");
    assert.deepEqual({ ...(second.reader.prepare("SELECT count(*) AS n FROM libprobe_notes").get() as object) }, { n: 0 }, "the reader has touched the file");
    second.close();
    assert.equal(writeLockFromOutside(file), 5, "and still holds it after a reader closed");
    const third = new LocalSqliteStorage(file, { readonly: true });
    third.db.prepare("SELECT count(*) AS n FROM libprobe_notes").get();
    third.close();
    assert.equal(writeLockFromOutside(file), 5, "and after a reader opened and closed while it was held");
  } finally { mineDb.exec("ROLLBACK"); }
  await database(mine).transaction(tx => {
    tx.run("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "经宿主连接"]);
  });
  assert.deepEqual(mineDb.prepare("SELECT text FROM libprobe_notes").all().map(row => (row as { text: string }).text), ["经宿主连接"]);
});

/** The notes probe's library, given to a code package's `index.mjs` running in the ExtensionHost's confined process, where the database crosses as the Host's own client. */
async function bridged(t: TestContext) {
  const running = await platform(t);
  const { mine, runtimeOf, database, installId } = running;
  const record = runtimeOf(mine).list().find(row => row.plugin_id === mine.id) ?? assert.fail("the probe is installed");
  const attempt = (body: string) => `try { return { value: JSON.stringify(${body}) }; } catch (error) {
    return { refused: String(error.code ?? error.message), ...(error.text_key && { text_key: error.text_key }), ...(error.details?.reason && { reason: error.details.reason }) };
  }`;
  const plugin = await (await codePackageServices(t)).start(servicesCode({
    write: attempt("await services.database.transaction(tx => input.map(s => tx.run(s.sql, s.parameters)))"),
    all: attempt("services.database.all(...input)"),
    get: attempt("services.database.get(...input)"),
  }), { database: database(mine) }, { plugin_id: mine.id, install_id: installId(mine), installation_generation: record.installation_generation, project_id: DEMO_PROJECT_ID });
  t.after(() => plugin.unload());
  const call = async (operation: "write" | "all" | "get", input: unknown) => await plugin.call(operation, input,
    { definition: serviceAction(operation, { operation: operation === "write" ? "command" : "query" }) }) as { value?: string; refused?: string; text_key?: string; reason?: string };
  return { ...running, call };
}

test("PLIB-10 S-46 an installed code package reaches its own tables through the Host's client, under the same check as in the Host's process; a refused transaction writes none of its statements", { timeout: 60_000 }, async t => {
  // The plugin's code runs in the ExtensionHost's confined process; its database crosses as the Host's own client, statement by statement.
  const { call, count, other } = await bridged(t);
  const insert = (text: string) => ({ sql: "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", parameters: [DEMO_PROJECT_ID, text] });
  assert.deepEqual(await call("write", [insert("沙箱写的"), { sql: "UPDATE libprobe_notes SET text = text || ? WHERE text = ?", parameters: ["！", "沙箱写的"] }]),
    { value: JSON.stringify([{ changes: 1, lastInsertRowid: 1 }, { changes: 1, lastInsertRowid: 1 }]) });
  assert.deepEqual(await call("all", ["SELECT text FROM libprobe_notes ORDER BY id", []]), { value: JSON.stringify([{ text: "沙箱写的！" }]) });
  assert.deepEqual(await call("get", ["SELECT count(*) AS n FROM libprobe_notes WHERE project_id = ?", [DEMO_PROJECT_ID]]), { value: JSON.stringify({ n: 1 }) });
  // The Host's check: another plugin's table, platform technical tables, a pragma written as a table.
  for (const sql of ["SELECT * FROM libother_items", "SELECT * FROM events", "SELECT * FROM molis_storage_space", "SELECT name FROM pragma_table_list"]) {
    const res = await call("all", [sql, []]);
    assert.ok(isBridgedRefused(res), `${sql}: ${JSON.stringify(res)}`);
  }
  assert.deepEqual(await call("all", ["DELETE FROM libprobe_notes", []]),
    { refused: "actions.forbidden", text_key: "common.error.forbidden", reason: "read_statement_required" }, "a read is SELECT or WITH");
  // One statement refused, none written: the transaction is the Host's, and whole.
  for (const statements of [[insert("不该留下"), { sql: "DELETE FROM events", parameters: [] }], [insert("不该留下"), { sql: "DROP TABLE libprobe_tags", parameters: [] }],
    [insert("不该留下"), insert(null as never)]]) {
    const { value, refused } = await call("write", statements);
    assert.ok(value === undefined && refused, `${JSON.stringify(statements)} is refused: ${refused}`);
  }
  assert.equal(count("libprobe_notes"), 1, "nothing of a refused transaction stays");
  assert.equal(count("libother_items", other), 0);
});

test("S-59 RAC-202 a recursive query never starts, with the RECURSIVE keyword or without it, in a read, a get or a write", { timeout: 60_000 }, async t => {
  const { call, mineDb, count } = await bridged(t);
  const forever = (keyword: string) => `WITH ${keyword} r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT count(*) AS n FROM r`;
  for (const keyword of ["RECURSIVE", ""]) {
    assert.ok(isBridgedRefused(await call("all", [forever(keyword), []])), `all, ${keyword || "no keyword"}`);
    assert.ok(isBridgedRefused(await call("get", [forever(keyword), []])), `get, ${keyword || "no keyword"}`);
  }
  assert.ok(isBridgedRefused(await call("write", [{ sql: "INSERT INTO libprobe_notes (project_id, text) WITH r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT ?, 'y' FROM r", parameters: [DEMO_PROJECT_ID] }])),
    "a write");
  assert.ok(isBridgedRefused(await call("all", ["SELECT n FROM (SELECT 1 AS n) WHERE n IN (WITH r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT x FROM r)", []])),
    "inside a subquery");
  assert.equal(count("libprobe_notes"), 0);
  // The same check is the Host's for a plugin in its own process.
  const boundary = nativeSqliteOwnerBoundary(mineDb, new Set(["libprobe_notes", "libprobe_tags"]), new Map());
  assert.throws(() => boundary(forever("RECURSIVE"), [], "read", () => mineDb.prepare(forever("RECURSIVE")).all()), isRefused);
  // A CTE that does not read itself is not one.
  assert.deepEqual(await call("all", ["WITH rows_(n) AS (SELECT count(*) FROM libprobe_notes) SELECT n FROM rows_", []]), { value: JSON.stringify([{ n: 0 }]) });
});

test("S-59 RAC-200 RAC-201 the platform puts no row or byte cap on a plugin's own read (decision 70): 1500 rows and a result over 512 KiB come back whole", { timeout: 60_000 }, async t => {
  const { call, mineDb } = await bridged(t);
  const insert = mineDb.prepare("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)");
  mineDb.exec("BEGIN");
  for (let n = 0; n < 1500; n++) insert.run(DEMO_PROJECT_ID, "x".repeat(8));
  for (let n = 0; n < 6; n++) insert.run(DEMO_PROJECT_ID, "y".repeat(100 * 1024));
  mineDb.exec("COMMIT");
  assert.equal(JSON.parse((await call("all", ["SELECT id FROM libprobe_notes WHERE text = ?", ["x".repeat(8)]])).value ?? "[]").length, 1500);
  const large = await call("all", ["SELECT text FROM libprobe_notes WHERE length(text) > 8", []]);
  assert.equal(JSON.parse(large.value ?? "[]").length, 6, "six rows of 100 KiB cross whole");
  assert.equal(JSON.parse((await call("get", ["SELECT group_concat(text, '') AS text FROM libprobe_notes WHERE length(text) > 8", []])).value ?? "{}").text.length, 6 * 100 * 1024);
});
