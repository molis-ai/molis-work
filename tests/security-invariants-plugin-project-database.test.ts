import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { PluginDatabase, PluginDatabaseDeclaration, PluginDefinition, PluginHostServices, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSyncDatabaseDeclaration, pluginSyncNamespace, createPluginPlatform, DEMO_PROJECT_ID, LocalProjectDatabase, openPluginProjectLibrary, seedDemoBoard, registerHostCode } from "@molis-ai/molis-work-app-local-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { LocalSqliteStorage, sqliteErrorName } from "@molis-ai/molis-work-storage";
import { PLUGIN_STATEMENT_SQLITE_VERSION, pluginStatementGuard, type PluginProjectDatabaseRecord } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginActions } from "./fixtures/plugin-actions.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { codePackageServices, serviceAction, servicesCode } from "./fixtures/code-package-services.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// S-46, the per-statement half (PLIB-06, PLIB-08; specs/archive/plugin-project-database §2.4): a plugin given `services.project_database`
// reaches its own tables in the project's library and nothing else. Every statement is read through `EXPLAIN` before it runs and
// refused for a step that makes or drops anything, a pragma, a b-tree that is not the plugin's own (the project's root row
// excepted, which it may read), a database other than the library, a write in a read, or a virtual table other than the JSON
// functions. The library is a real file under a temporary directory; nothing here opens a Home.

const REFUSED = { code: "plugin.project_database.statement_refused" } as const;

interface Probe { readonly id: string; readonly declaration: PluginDatabaseDeclaration; readonly definition: PluginDefinition; services(): PluginHostServices }

/** A plugin that exists only for the test: it declares its tables in the project's library and keeps the services it started with. */
function probe(name: string, schema: string): Probe {
  const id = testPluginUuid(`com.example.${name}`);
  const declaration: PluginDatabaseDeclaration = { store_name: name, version: 1, read_permission: `${name}:read`, write_permission: `${name}:write`, schema };
  const manifest: PluginManifest = { plugin_uuid: id, version: "1.0.0", name: id, kind: "app",
    publisher: { publisher_id: "molis", signature: `probe-${name}` }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", declaration.read_permission, declaration.write_permission].map(permission => ({ permission, reason: "读写自己的表" })),
    capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [],
    databases: { project: declaration }, upgrade_compatibility: { compatible_from_versions: ["1.0.0"], migratable_from_versions: [] } };
  let services: PluginHostServices | undefined;
  return { id, declaration, services: () => services ?? assert.fail(`${name} has not started`),
    definition: { manifest, async start(context) { services = context.services; return { kind: "app", views: [], actions: [] }; } } };
}

const notes = () => probe("libprobe", `
  CREATE TABLE libprobe_notes (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE, text TEXT NOT NULL);
  CREATE INDEX libprobe_notes_text ON libprobe_notes(text);
  CREATE TABLE libprobe_tags (id INTEGER PRIMARY KEY, note_id INTEGER NOT NULL REFERENCES libprobe_notes(id) ON DELETE CASCADE, tag TEXT NOT NULL);`);
const items = () => probe("libother", "CREATE TABLE libother_items (id INTEGER PRIMARY KEY, text TEXT NOT NULL);");

/** The project platform the Host builds over a project's library file, with both probes started. */
async function platform(t: TestContext, trackNotes = false) {
  const directory = mkdtempSync(join(tmpdir(), "plugin-project-library-")), file = join(directory, "project.db");
  seedDemoBoard(file);
  const store = new LocalProjectDatabase(file);
  const ports = { db: store.db, appendEvent: (event: Parameters<LocalProjectDatabase["appendEvent"]>[0]) => store.appendEvent(event),
    eventCursor: (projectId: string) => store.eventCursor(projectId) };
  const running = createPluginPlatform({ actions: pluginActions(store, DEMO_PROJECT_ID), project_id: DEMO_PROJECT_ID, actor_id: "tester", db: store.db, journal: store,
    artifacts: new ArtifactsModule(ports), processItems: new ProcessItemsModule(ports), ui: new UiHost(),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }), home: null });
  t.after(async () => {
    try {
      await running.closeCoordination();
      for (const instance of running.runtime.list()) if (instance.state === "running") await running.runtime.stop(instance.install_id);
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  const mine = notes(), other = items();
  if (trackNotes) mine.definition.manifest.sync = { protocol_version: 1, collections: [{ id: "notes", title: "Notes", schema_version: 1, requires: [],
    tracking: [{ table:"libprobe_notes",key:[{column:"id"}] }] }] };
  assert.deepEqual((await running.start([{ definition: registerHostCode(mine.definition) }, { definition: registerHostCode(other.definition) }])).running.toSorted(), [mine.id, other.id].toSorted());
  const database = (plugin: Probe): PluginDatabase => plugin.services().project_database ?? assert.fail(`${plugin.id} was given no services.project_database`);
  const count = (table: string) => Number((store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
  const installId = (plugin: Probe) => running.runtime.list().find(record => record.plugin_id === plugin.id)!.install_id;
  return { store, file, running, mine, other, database, count, installId };
}

const write = (database: PluginDatabase, sql: string, parameters: Array<string | number | null> = []) =>
  database.transaction(async () => {}, tx => tx.run(sql, parameters));

test("S-46 trusted sync journals are atomic but confer no direct or transitive foreign-table access", async t => {
  const { store, mine, database, count } = await platform(t, true);
  const { installReplicaTrigger, sqliteBaselineTriggers } = await import("@molis-ai/molis-work-storage");
  const db = database(mine), manifest = mine.definition.manifest;
  const namespace = pluginSyncNamespace(manifest, "notes"), log = namespace + "_replica_changes", insert = namespace + "_track_0_insert";
  const baseline = pluginSyncDatabaseDeclaration(manifest,mine.declaration);
  const original = sqliteBaselineTriggers(baseline.schema).get(insert);
  assert.ok(original, "the Host compiled a journal trigger from the admitted declaration");
  await write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "journaled"]);
  assert.equal(count(log), 1);
  assert.throws(() => db.all("SELECT * FROM sqlite_sequence"), REFUSED);
  await assert.rejects(write(db, "UPDATE sqlite_sequence SET seq=0"), REFUSED);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,(SELECT name FROM sqlite_sequence LIMIT 1))", [DEMO_PROJECT_ID]), REFUSED);
  assert.throws(() => db.all(`SELECT * FROM ${log}`), REFUSED);
  await assert.rejects(write(db, `INSERT INTO ${log}(key) VALUES('forbidden')`), REFUSED);
  await assert.rejects(db.transaction(async () => {}, tx => {
    tx.run("INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "rolled back"]);
    throw new Error("revoke-before-commit");
  }), /revoke-before-commit/);
  assert.equal(count(log), 1);
  store.db.exec(`CREATE TRIGGER rogue_nested AFTER INSERT ON ${log} BEGIN INSERT INTO libother_items(text) VALUES('stolen'); END`);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "nested"]), REFUSED);
  assert.equal(count("libother_items"), 0);
  assert.equal(count(log), 1);
  store.db.exec("DROP TRIGGER rogue_nested");
  const late = "CREATE TRIGGER late_journal AFTER INSERT ON libprobe_notes BEGIN INSERT INTO libother_items(text) VALUES('late'); END";
  installReplicaTrigger(store.replicationDatabase, "late_journal", late);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "late"]), REFUSED);
  assert.equal(count(log), 1);
  assert.equal(count("libother_items"), 0, "registering a late trigger does not extend the live handle");
  store.db.exec(`DROP TRIGGER late_journal; DROP TRIGGER ${insert}`);
  store.db.exec(`CREATE TRIGGER ${insert} AFTER INSERT ON libprobe_notes BEGIN INSERT INTO libother_items(text) VALUES('replaced'); END`);
  assert.throws(() => installReplicaTrigger(store.replicationDatabase, insert, original), { code: "storage.replica_journal_invalid" });
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "replaced"]), REFUSED);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes(project_id,text) VALUES(?,?)", [DEMO_PROJECT_ID, "still replaced"]), REFUSED);
  assert.equal(count("libother_items"), 0);
});

test("PLIB-06 a plugin that declares databases.project gets services.project_database: its tables are made at start and recorded in the ledger, and it reads and writes them", async t => {
  const { store, mine, other, database, count } = await platform(t);
  for (const plugin of [mine, other]) {
    const row = store.db.prepare("SELECT publisher_signature FROM plugin_project_databases WHERE plugin_id = ?").get(plugin.id) as { publisher_signature: string } | undefined;
    assert.equal(row?.publisher_signature, `probe-${plugin.declaration.store_name}`, `${plugin.id}: recorded in the ledger at start`);
  }
  const db = database(mine);
  await write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "一行"]);
  await db.transaction(async () => {}, tx => {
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

test("PLIB-06 the project's root row may be read: by a foreign key inside a write, and by the plugin itself", async t => {
  const { mine, database, count } = await platform(t);
  const db = database(mine);
  await write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "有根"]);
  await assert.rejects(write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", ["no-such-project", "没根"]), /FOREIGN KEY/u,
    "the foreign key reads project_root inside the write");
  assert.equal(count("libprobe_notes"), 1);
  assert.deepEqual(db.all("SELECT project_id FROM project_root").map(row => row.project_id), [DEMO_PROJECT_ID]);
  assert.equal(db.get("SELECT n.text FROM libprobe_notes n JOIN project_root r ON r.project_id = n.project_id")!.text, "有根");
});

test("PLIB-06 a read method runs only SELECT or WITH", async t => {
  const { store, mine, database, count } = await platform(t);
  const db = database(mine);
  await write(db, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "留着"]);
  // SQLite applies a flag pragma and REINDEX while it prepares them, before any step: the keywords refuse them before anything
  // prepares them, `EXPLAIN` included.
  for (const sql of ["DELETE FROM libprobe_notes", "INSERT INTO libprobe_notes (project_id, text) VALUES ('x', 'y')", "PRAGMA table_info(libprobe_notes)",
    "PRAGMA foreign_keys = OFF", "REINDEX libprobe_notes", "ATTACH DATABASE ':memory:' AS spare", "BEGIN", "VACUUM", "/* SELECT */ PRAGMA foreign_keys = OFF"]) {
    assert.throws(() => db.get(sql), /读取仅接受 SELECT 或 WITH/u, sql);
    assert.throws(() => db.all(sql), /读取仅接受 SELECT 或 WITH/u, sql);
  }
  assert.equal(count("libprobe_notes"), 1);
  assert.deepEqual({ ...(store.db.prepare("PRAGMA foreign_keys").get() as object) }, { foreign_keys: 1 }, "the Host's connection keeps its foreign keys");
});

test("PLIB-06 a write runs only INSERT, UPDATE or DELETE", async t => {
  const { mine, database, store } = await platform(t);
  const db = database(mine);
  for (const sql of ["CREATE TABLE libprobe_more (a)", "DROP TABLE libprobe_tags", "ALTER TABLE libprobe_notes ADD COLUMN extra TEXT", "PRAGMA foreign_keys = OFF",
    "REINDEX libprobe_notes", "SELECT * FROM libprobe_notes", "ATTACH DATABASE ':memory:' AS spare", "SAVEPOINT inside", "COMMIT"]) {
    await assert.rejects(write(db, sql), /事务写入仅接受 INSERT、UPDATE 或 DELETE/u, sql);
    assert.equal(store.db.inTransaction, false, `${sql}: rolled back`);
  }
  assert.ok(store.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'libprobe_tags'").get(), "nothing dropped");
  assert.deepEqual({ ...(store.db.prepare("PRAGMA foreign_keys").get() as object) }, { foreign_keys: 1 }, "the Host's connection keeps its foreign keys");
});

/** What the ledger records of the notes probe, for the check on its own. */
const notesRecord = (id: string, objects: readonly string[] = []): PluginProjectDatabaseRecord => ({ plugin_id: id, publisher_signature: "probe-libprobe",
  store_name: "libprobe", version: 1, objects: ["libprobe_notes", "libprobe_notes_text", "libprobe_tags", ...objects], created_at: new Date(0).toISOString() });

test("PLIB-06 a schema step or a pragma step is refused by the statement's own steps, behind the keywords", async t => {
  const { store, mine, database } = await platform(t);
  // The check on its own, with statements whose effect is in their steps (the keywords never let one through to it).
  const guard = pluginStatementGuard(store.db, notesRecord(mine.id));
  for (const sql of ["CREATE TABLE libprobe_more (a)", "CREATE INDEX libprobe_more_text ON libprobe_notes(text)", "DROP TABLE libprobe_tags",
    "DROP INDEX libprobe_notes_text", "ALTER TABLE libprobe_notes RENAME TO libprobe_renamed", "ALTER TABLE libprobe_notes ADD COLUMN extra TEXT",
    "PRAGMA journal_mode", "PRAGMA user_version = 9", "PRAGMA integrity_check", "VACUUM", "BEGIN", "SAVEPOINT inside"]) {
    assert.throws(() => guard(sql, [], "write"), REFUSED, sql);
    assert.throws(() => guard(sql, [], "read"), REFUSED, sql);
  }
  // Pragmas and other virtual tables written as table-valued functions pass the keywords and are refused for their cursor, under
  // any name: the JSON functions are told apart by the instance this connection has, not by what the statement calls them.
  const db = database(mine);
  for (const sql of ["SELECT * FROM pragma_table_info('libprobe_notes')", "SELECT * FROM pragma_table_info('libother_items') AS json_each",
    "SELECT name FROM pragma_database_list", "SELECT * FROM pragma_foreign_key_list('libprobe_notes')", "SELECT * FROM dbstat",
    "SELECT * FROM libprobe_notes WHERE text IN (SELECT name FROM pragma_table_list)"]) {
    assert.throws(() => db.all(sql), REFUSED, sql);
  }
  await assert.rejects(write(db, "INSERT INTO libprobe_notes (project_id, text) SELECT ?, name FROM pragma_table_list", [DEMO_PROJECT_ID]), REFUSED);
  assert.equal(store.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'libprobe_tags'").get() !== undefined, true, "nothing dropped");
});

test("PLIB-06 another plugin's tables are neither read nor written", async t => {
  const { mine, other, database, count } = await platform(t);
  await write(database(other), "INSERT INTO libother_items (text) VALUES (?)", ["别人的"]);
  const db = database(mine);
  for (const sql of ["SELECT * FROM libother_items", "SELECT count(*) FROM libother_items", "WITH x AS (SELECT text FROM libother_items) SELECT * FROM x",
    "SELECT text FROM libprobe_notes WHERE text IN (SELECT text FROM libother_items)", "SELECT * FROM libprobe_notes JOIN libother_items"]) {
    assert.throws(() => db.all(sql), REFUSED, sql);
  }
  for (const sql of ["INSERT INTO libother_items (text) VALUES ('mine')", "UPDATE libother_items SET text = 'mine'", "DELETE FROM libother_items",
    "INSERT INTO libprobe_notes (project_id, text) SELECT ?, text FROM libother_items"]) {
    await assert.rejects(write(db, sql, sql.includes("?") ? [DEMO_PROJECT_ID] : []), REFUSED, sql);
  }
  assert.deepEqual(database(other).all("SELECT text FROM libother_items").map(row => row.text), ["别人的"]);
  assert.equal(count("libprobe_notes"), 0);
});

test("PLIB-06 the platform's tables are neither read nor written: not the project's root row, not the library's baseline", async t => {
  const { mine, database, count } = await platform(t);
  // The library keeps no installation (batch 109: they are the Home's one install table); its own platform rows are the project's root, the
  // plugins' database ledger and the journal.
  const db = database(mine), roots = count("project_root"), ledger = count("plugin_project_databases"), events = count("events");
  for (const sql of ["DELETE FROM project_root", "UPDATE project_root SET project_id = 'moved'", "INSERT INTO project_root (project_id) VALUES ('other')",
    "DELETE FROM plugin_project_databases", "UPDATE plugin_project_databases SET publisher_signature = 'forged'", "DELETE FROM events", "DELETE FROM feed_out_rules"]) {
    await assert.rejects(write(db, sql), REFUSED, sql);
  }
  for (const sql of ["SELECT * FROM events", "SELECT * FROM plugin_project_databases", "SELECT * FROM sqlite_schema",
    "SELECT * FROM main.sqlite_master", "SELECT * FROM feed_out_rules"]) {
    assert.throws(() => db.all(sql), REFUSED, sql);
  }
  assert.equal(count("project_root"), roots);
  assert.equal(count("plugin_project_databases"), ledger);
  assert.equal(count("events"), events);
});

test("PLIB-06 only the library itself: not temp, not an attached database", async t => {
  const { mine, database } = await platform(t);
  const db = database(mine);
  for (const sql of ["SELECT * FROM temp.sqlite_schema", "SELECT * FROM sqlite_temp_master", "SELECT * FROM main.libprobe_notes JOIN temp.sqlite_schema"]) {
    assert.throws(() => db.all(sql), REFUSED, sql);
  }
  // `main.` is the library itself.
  assert.deepEqual(db.all("SELECT * FROM main.libprobe_notes"), []);
});

test("PLIB-06 a read method refuses a statement with a write step, and runs nothing of it", async t => {
  const { mine, database, count } = await platform(t);
  const db = database(mine);
  const sql = "WITH x AS (SELECT 1) INSERT INTO libprobe_notes (project_id, text) SELECT ?, 'through a read' FROM x RETURNING id";
  assert.throws(() => db.get(sql, [DEMO_PROJECT_ID]), REFUSED);
  assert.throws(() => db.all(sql, [DEMO_PROJECT_ID]), REFUSED);
  assert.throws(() => db.all("WITH x AS (SELECT 1) DELETE FROM libprobe_notes RETURNING id"), REFUSED);
  // The same statement through the transaction's read methods: still a read.
  await assert.rejects(db.transaction(async () => {}, tx => tx.get(sql, [DEMO_PROJECT_ID])), REFUSED);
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
  const { store, mine, database, count } = await platform(t);
  const db = database(mine);
  await assert.rejects(db.transaction(async () => {}, async tx => {
    tx.run("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "异步"]);
    await Promise.resolve();
  }), /必须同步完成/u);
  assert.equal(count("libprobe_notes"), 0, "rolled back");
  assert.equal(store.db.inTransaction, false);
  let kept: Parameters<Parameters<PluginDatabase["transaction"]>[1]>[0] | undefined;
  await db.transaction(async () => {}, tx => { kept = tx; });
  assert.throws(() => kept!.run("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "之后"]), { code: "actions.forbidden" });
  assert.throws(() => kept!.get("SELECT 1 FROM libprobe_notes"), { code: "actions.forbidden" });
  assert.equal(count("libprobe_notes"), 0);
});

test("PLIB-06 a stopped plugin's client is refused, the same after it starts again", async t => {
  const { running, mine, database, installId, count } = await platform(t);
  const old = database(mine);
  await running.runtime.stop(installId(mine));
  for (const phase of ["stopped", "restarted"] as const) {
    if (phase === "restarted") await running.runtime.start(installId(mine));
    // BL-411: outside every call the stopped activation's client is refused and does nothing: a read gives nothing, a write never settles.
    assert.equal(old.all("SELECT * FROM libprobe_notes"), undefined, phase);
    assert.equal(await within(write(old, "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, phase])), PENDING, phase);
  }
  assert.equal(count("libprobe_notes"), 0);
  await write(database(mine), "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "这一次的"]);
  assert.equal(count("libprobe_notes"), 1);
});

test("PLIB-06 the step list is read against one SQLite, the Host's", async t => {
  const { store } = await platform(t);
  assert.equal((store.db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v, PLUGIN_STATEMENT_SQLITE_VERSION,
    "a new SQLite with a new Node means reading the step list again (project-database-statements.ts), then this pin");
});

test("PLIB-06 SQLD-06 a Host on another SQLite than the step list was read against refuses every statement; what the Host says at start does not change that", () => {
  const record = notesRecord("af1a93b5-d527-4046-a3f9-30927003deae");
  for (const version of ["3.51.2", "3.53.4", "3.54.1", ""]) {
    // The guard asks the connection for its own version before it hands out a single check, so no statement of this plugin gets one.
    const other = { exec: () => undefined, prepare: (sql: string) => ({ get: () => sql.includes("sqlite_version()") ? { version } : undefined, all: () => [], run: () => undefined }) };
    assert.throws(() => pluginStatementGuard(other, record), { ...REFUSED, message: new RegExp(PLUGIN_STATEMENT_SQLITE_VERSION.replaceAll(".", "\\.")) }, `SQLite "${version}"`);
  }
});

test("PLIB-06 the check reads the library's tables again once the schema changes: a root page the plugin's was can be someone else's after", async t => {
  const { store, mine } = await platform(t);
  const guard = pluginStatementGuard(store.db, notesRecord(mine.id, ["libprobe_later"]));
  const page = (name: string) => Number((store.db.prepare("SELECT rootpage FROM sqlite_schema WHERE name = ?").get(name) as { rootpage: number }).rootpage);
  store.db.exec("CREATE TABLE libprobe_later (text TEXT)");
  const before = page("libprobe_later");
  guard("SELECT * FROM libprobe_later", [], "read");
  // The Host drops it and makes a table of its own, which SQLite puts on the page just freed.
  store.db.exec("DROP TABLE libprobe_later; CREATE TABLE stand_in (text TEXT);");
  assert.equal(page("stand_in"), before, "the freed root page is reused");
  assert.throws(() => guard("SELECT * FROM stand_in", [], "read"), REFUSED);
  store.db.exec("CREATE TABLE libprobe_later (text TEXT)");
  assert.notEqual(page("libprobe_later"), before);
  guard("SELECT * FROM libprobe_later", [], "read");
});

/** What another process gets from `BEGIN IMMEDIATE` on the file, right now: SQLite's result code, or 0 when it got the write lock. */
const writeLockFromOutside = (file: string) => Number(execFileSync(process.execPath, ["--input-type=module", "-e", `
  import { DatabaseSync } from "node:sqlite";
  const db = new DatabaseSync(process.argv[1], { timeout: 0 });
  try { db.exec("BEGIN IMMEDIATE; ROLLBACK"); process.stdout.write("0"); }
  catch (error) { process.stdout.write(String(error.errcode)); }
  finally { db.close(); }`, file], { encoding: "utf8" }));

test("PLIB-08 SQLD-05 one SQLite library per file: the reader is read-only and the Host's own kind, and opening and closing it does not let go of the Host's write lock", async t => {
  const { store, file, mine, database } = await platform(t);
  const openReader = () => openPluginProjectLibrary({ db: store.db, path: file }, mine.definition.manifest, () => {}, { install_id: "plib-08", installation_generation: "1" });
  const library = openReader();
  try {
    assert.equal(library.reader.constructor, store.db.constructor, "the reader is the same kind of connection as the Host's");
    assert.equal(Reflect.get(library.reader, "readonly"), true);
    assert.equal(Reflect.get(library.reader, "name"), file);
    assert.notEqual(library.reader, store.db);
    assert.throws(() => library.reader.prepare("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)").run(DEMO_PROJECT_ID, "经读连接"),
      error => sqliteErrorName(error) === "SQLITE_READONLY", "SQLite itself refuses a write through it: the option took effect");
  } finally { library.close(); }
  // Two SQLite libraries in one process drop each other's POSIX locks when either closes a connection on the file. The lock itself says.
  assert.equal(writeLockFromOutside(file), 0, "free before the Host writes");
  const second = openReader(); // Opening one starts with its own write transaction, so this one is opened first and closed under the Host's lock.
  store.db.exec("BEGIN IMMEDIATE");
  try {
    assert.equal(writeLockFromOutside(file), 5, "the Host's transaction holds it");
    assert.deepEqual(second.reader.prepare("SELECT count(*) AS n FROM libprobe_notes").get(), { n: 0 }, "the reader has touched the file");
    second.close();
    assert.equal(writeLockFromOutside(file), 5, "and still holds it after a reader closed");
    const third = new LocalSqliteStorage(file, { readonly: true });
    third.db.prepare("SELECT count(*) AS n FROM libprobe_notes").get();
    third.close();
    assert.equal(writeLockFromOutside(file), 5, "and after a reader opened and closed while it was held");
  } finally { store.db.exec("ROLLBACK"); }
  let inside: boolean | undefined;
  await database(mine).transaction(async () => {}, tx => {
    tx.run("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", [DEMO_PROJECT_ID, "经宿主连接"]);
    inside = store.db.inTransaction;
  });
  assert.equal(inside, true, "the write ran in a transaction on the Host's own connection");
  assert.throws(() => openPluginProjectLibrary({ db: store.db, path: ":memory:" }, mine.definition.manifest, () => {}, { install_id: "plib-08", installation_generation: "1" }), /不是文件/u);
});

/** The notes probe's library, given to a code package's `index.mjs` running in the ExtensionHost's confined process, where the database crosses as the Host's own client. */
async function bridged(t: TestContext) {
  const running = await platform(t);
  const { mine, database, installId } = running;
  const record = running.running.runtime.list().find(row => row.plugin_id === mine.id) ?? assert.fail("the probe is installed");
  const attempt = (body: string) => `try { return { value: JSON.stringify(${body}) }; } catch (error) { return { refused: String(error.code ?? error.message) }; }`;
  const plugin = await (await codePackageServices(t)).start(servicesCode({
    write: attempt("await services.project_database.transaction(async () => {}, tx => input.map(s => tx.run(s.sql, s.parameters)))"),
    all: attempt("services.project_database.all(...input)"),
    get: attempt("services.project_database.get(...input)"),
  }), { project_database: database(mine) }, { plugin_id: mine.id, install_id: installId(mine), installation_generation: record.installation_generation, project_id: DEMO_PROJECT_ID });
  t.after(() => plugin.unload());
  const call = async (operation: "write" | "all" | "get", input: unknown) => await plugin.call(operation, input,
    { definition: serviceAction(operation, { operation: operation === "write" ? "command" : "query" }) }) as { value?: string; refused?: string };
  return { ...running, call };
}

test("PLIB-10 S-46 an installed code package reaches its own tables through the Host's client, under the same check as in the Host's process; a refused transaction writes none of its statements", { timeout: 60_000 }, async t => {
  // The plugin's code runs in the ExtensionHost's confined process; its database crosses as the Host's own client, statement by statement.
  const { call, count } = await bridged(t);
  const insert = (text: string) => ({ sql: "INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)", parameters: [DEMO_PROJECT_ID, text] });
  assert.deepEqual(await call("write", [insert("沙箱写的"), { sql: "UPDATE libprobe_notes SET text = text || ? WHERE text = ?", parameters: ["！", "沙箱写的"] }]),
    { value: JSON.stringify([{ changes: 1, lastInsertRowid: 1 }, { changes: 1, lastInsertRowid: 1 }]) });
  assert.deepEqual(await call("all", ["SELECT text FROM libprobe_notes ORDER BY id", []]), { value: JSON.stringify([{ text: "沙箱写的！" }]) });
  assert.deepEqual(await call("get", ["SELECT count(*) AS n FROM libprobe_notes WHERE project_id = ?", [DEMO_PROJECT_ID]]), { value: JSON.stringify({ n: 1 }) });
  // The Host's check, with its code: another plugin's table, the platform's, a pragma written as a table.
  for (const sql of ["SELECT * FROM libother_items", "SELECT * FROM plugin_project_databases", "SELECT name FROM pragma_table_list"]) {
    assert.deepEqual(await call("all", [sql, []]), { refused: REFUSED.code }, sql);
  }
  assert.match((await call("all", ["DELETE FROM libprobe_notes", []])).refused ?? "", /SELECT 或 WITH/u, "a read is SELECT or WITH");
  // One statement refused, none written: the transaction is the Host's, and whole.
  for (const statements of [[insert("不该留下"), { sql: "DELETE FROM libother_items", parameters: [] }], [insert("不该留下"), { sql: "DROP TABLE libprobe_tags", parameters: [] }],
    [insert("不该留下"), insert(null as never)]]) {
    const { value, refused } = await call("write", statements);
    assert.ok(value === undefined && refused, `${JSON.stringify(statements)} is refused: ${refused}`);
  }
  assert.equal(count("libprobe_notes"), 1, "nothing of a refused transaction stays");
  assert.equal(count("libother_items"), 0);
});

test("S-59 RAC-202 a recursive query never starts, with the RECURSIVE keyword or without it, in a read, a get or a write", { timeout: 60_000 }, async t => {
  const { call, store, mine, count } = await bridged(t);
  const forever = (keyword: string) => `WITH ${keyword} r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT count(*) AS n FROM r`;
  for (const keyword of ["RECURSIVE", ""]) {
    assert.deepEqual(await call("all", [forever(keyword), []]), { refused: REFUSED.code }, `all, ${keyword || "no keyword"}`);
    assert.deepEqual(await call("get", [forever(keyword), []]), { refused: REFUSED.code }, `get, ${keyword || "no keyword"}`);
  }
  assert.deepEqual(await call("write", [{ sql: "INSERT INTO libprobe_notes (project_id, text) WITH r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT ?, 'y' FROM r", parameters: [DEMO_PROJECT_ID] }]),
    { refused: REFUSED.code }, "a write");
  assert.deepEqual(await call("all", ["SELECT n FROM (SELECT 1 AS n) WHERE n IN (WITH r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT x FROM r)", []]),
    { refused: REFUSED.code }, "inside a subquery");
  assert.equal(count("libprobe_notes"), 0);
  // The same check is the Host's for a plugin in its own process.
  assert.throws(() => pluginStatementGuard(store.db, notesRecord(mine.id))(forever("RECURSIVE"), [], "read"), REFUSED);
  // A CTE that does not read itself is not one.
  assert.deepEqual(await call("all", ["WITH rows_(n) AS (SELECT count(*) FROM libprobe_notes) SELECT n FROM rows_", []]), { value: JSON.stringify([{ n: 0 }]) });
});

test("S-59 RAC-200 RAC-201 the platform puts no row or byte cap on a plugin's own read (decision 70): 1500 rows and a result over 512 KiB come back whole", { timeout: 60_000 }, async t => {
  const { call, store } = await bridged(t);
  const insert = store.db.prepare("INSERT INTO libprobe_notes (project_id, text) VALUES (?, ?)");
  store.db.exec("BEGIN");
  for (let n = 0; n < 1500; n++) insert.run(DEMO_PROJECT_ID, "x".repeat(8));
  for (let n = 0; n < 6; n++) insert.run(DEMO_PROJECT_ID, "y".repeat(100 * 1024));
  store.db.exec("COMMIT");
  assert.equal(JSON.parse((await call("all", ["SELECT id FROM libprobe_notes WHERE text = ?", ["x".repeat(8)]])).value ?? "[]").length, 1500);
  const large = await call("all", ["SELECT text FROM libprobe_notes WHERE length(text) > 8", []]);
  assert.equal(JSON.parse(large.value ?? "[]").length, 6, "six rows of 100 KiB cross whole");
  assert.equal(JSON.parse((await call("get", ["SELECT group_concat(text, '') AS text FROM libprobe_notes WHERE length(text) > 8", []])).value ?? "{}").text.length, 6 * 100 * 1024);
});
