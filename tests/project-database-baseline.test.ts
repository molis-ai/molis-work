import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { applySqliteBaseline, bindDatabaseSpace, describeSqliteSchema, ensureStorageSpace, readDatabaseSpace, isSqliteVersionRefusal, runSqliteUpgrade } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalProjectDatabase, pluginSyncDatabaseDeclaration, PROJECT_DATABASE_BASELINE } from "@molis-ai/molis-work-app-local-host";
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { BUILTIN_PLUGIN_CATALOG } from "@molis-ai/molis-work-app-workbench";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

const shape = (sql: string) => { const db = new DatabaseSync(":memory:"); try { db.exec(sql); return describeSqliteSchema(db); } finally { db.close(); } };
const shapeOf = (path: string) => { const db = new DatabaseSync(path, { readOnly: true }); try { return describeSqliteSchema(db); } finally { db.close(); } };

test("PCSYNC-12 a project database at a newer version refuses before WAL or ownership writes and keeps every original byte", t => {
  for (const ahead of [PROJECT_DATABASE_BASELINE.version + 1, 8, 15]) {
    const directory = mkdtempSync(join(tmpdir(), `project-v${ahead}-refusal-`)); t.after(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "old.db"), db = new DatabaseSync(path);
    db.exec(`${PROJECT_DATABASE_BASELINE.schema}; PRAGMA user_version = ${ahead};`); db.close();
    const before = readFileSync(path);
    assert.throws(() => new LocalProjectDatabase(path), { code: "storage.store_too_new" });
    assert.deepEqual(readFileSync(path), before);
  }
});

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const ledgerOf = (path: string) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare("SELECT plugin_id, publisher_signature, store_name, version, tables_json FROM plugin_project_databases ORDER BY plugin_id").all().map(row => ({ ...row })); } finally { db.close(); } };
/** The built-in project plugins that declare tables in the library, as the Host reads them from the one catalog. */
const declaring = BUILTIN_PLUGIN_CATALOG.filter(entry => entry.manifest.databases?.project).map(entry => entry.manifest);
/** What a library is once the Host has opened it: the baseline, then each declaring plugin's own statements. */
const opened = shape([PROJECT_DATABASE_BASELINE.schema, ...declaring.map(manifest => pluginSyncDatabaseDeclaration(manifest, manifest.databases!.project!).schema)].join("\n"));
/**
 * The tables whose rows belong to the project and point at its root row (PLIB-09): the baseline's own; since batch 44 the project's guidance
 * and acceptance subjects too. Since batch 109 (109-1) no plugin table does: a partition's library holds one project, so the plugins'
 * tables (Goals' board, Coding, Feed, Inbox, Risk) carry no `project_id` and point at nothing of the platform's.
 */
const ROOTED = ["acceptance_subjects", "attention_dispositions", "attention_entries", "events", "guidance_entries", "guidance_revisions", "idempotency_records", "library_artifacts", "process_items",
  "project_approval_rules", "project_review_decisions"];

// A project's database (repository-anti-corruption §4.1) has one current schema, made of the platform's and the Modules'
// creation statements; the plugins' own tables, Goals' among them (S8), are theirs (PG-020) and come with their declarations.
test("RAC-2360 APR-19 V7 the project database baseline is version 1 and includes approvals, runtime settings, guidance and acceptance", () => {
  assert.equal(PROJECT_DATABASE_BASELINE.version, 1);
  assert.deepEqual(PROJECT_DATABASE_BASELINE.upgrades ?? [], []);
  const tables = shape(PROJECT_DATABASE_BASELINE.schema).tables;
  for (const required of [
    "project_root",
    "library_artifacts",
    "process_items",
    "project_approval_rules",
    "project_review_decisions",
    "project_runtime_settings",
    "project_runtime_setting_receipts",
    "guidance_entries",
    "guidance_revisions",
    "acceptance_subjects",
    "surface_corrections",
  ]) {
    assert.ok(required in tables, `baseline must include ${required}`);
  }
});

test("RAC-2360 an existing empty file initializes the complete current library at 1", () => {
  const directory = mkdtempSync(join(tmpdir(), "project-empty-file-")), file = join(directory, "project.db");
  try {
    writeFileSync(file, "");
    const current = new LocalProjectDatabase(file);
    try { assert.equal(current.db.pragma("user_version", { simple: true }), 1); } finally { current.close(); }
    assert.deepEqual(shapeOf(file), opened);
    assert.deepEqual(ledgerOf(file).map(row => [row.plugin_id, row.version]), declaring.map(manifest => [manifest.plugin_uuid, manifest.databases!.project!.version]).sort());
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// V7: the project library stays at v1 with zero upgrade steps; running runSqliteUpgrade on a v1 library is an idempotent no-op that preserves all rows.
test("M1-B2 V7 a v1 project library opens as it is and keeps its project, plugin and correction rows across runSqliteUpgrade", t => {
  const home = mkdtempSync(join(tmpdir(), "project-m1-b2-v1-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, "molis-work.db");
  new LocalProjectDatabase(file).close();
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, 1);
    db.prepare("INSERT INTO project_root (project_id, created_at) VALUES (?, ?)").run("proj-v1", "2026-11-21T00:00:00.000Z");
    const root = db.prepare("SELECT * FROM project_root").all();
    const plugins = db.prepare("SELECT * FROM plugin_project_databases ORDER BY plugin_id").all();
    db.prepare(`INSERT INTO surface_corrections(actor_id,slot_key,subject_kind,subject_id,correction,form,position,revision,recorded_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run("owner", '["home",null,null]', "goal", "kept", "pin", null, 2, 1, "2026-11-21T00:00:00.000Z");
    const before = db.prepare("SELECT * FROM surface_corrections").all();
    assert.equal(db.prepare("SELECT count(*) AS total FROM surface_corrections_replica_changes").get()!.total, 1, "the sync journal is part of the v1 structure");
    assert.deepEqual(runSqliteUpgrade(db, file, PROJECT_DATABASE_BASELINE), { from: 1, to: 1 });
    assert.deepEqual(db.prepare("SELECT * FROM project_root").all(), root);
    assert.deepEqual(db.prepare("SELECT * FROM plugin_project_databases ORDER BY plugin_id").all(), plugins);
    assert.deepEqual(db.prepare("SELECT * FROM surface_corrections").all(), before);
  } finally { db.close(); }
  const reopened = new LocalProjectDatabase(file, { existingOnly: true });
  reopened.close();
});
test("RAC-2361 ATTN-OWNER-07 a noncurrent project with legal namespace-shaped ids is refused without rewriting its schema or rows", () => {
  const home = mkdtempSync(join(tmpdir(), "attention-version-refusal-")), file = join(home, "project.db");
  try {
    const old = new DatabaseSync(file);
    old.exec(PROJECT_DATABASE_BASELINE.schema);
    const ahead = PROJECT_DATABASE_BASELINE.version + 1;
    old.exec(`PRAGMA user_version = ${ahead}`);
    old.prepare("INSERT INTO project_root (project_id, created_at) VALUES (?, ?)").run("p", "2026-10-24");
    old.prepare("INSERT INTO attention_entries (project_id, entry_id, owner_plugin_uuid, subject_type, subject_id, reason, status, incarnation, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("p", "7dbf91a7-59c1-407d-97e9-67ad0b76db20:entry", "7dbf91a7-59c1-407d-97e9-67ad0b76db20", "goal_decision", "7dbf91a7-59c1-407d-97e9-67ad0b76db20:goal", "goal_decision", "open", "incarnation-1", "2026-10-24", "2026-10-24");
    const before = { schema: describeSqliteSchema(old), rows: old.prepare("SELECT * FROM attention_entries").all() };
    old.close();
    const bytes = readFileSync(file);
    assert.throws(() => new LocalProjectDatabase(file), error => isSqliteVersionRefusal(error) && error.code === "storage.store_too_new" && error.details?.found === ahead && error.details?.expected === PROJECT_DATABASE_BASELINE.version);
    assert.deepEqual(readFileSync(file), bytes);
    const after = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(after.prepare("PRAGMA user_version").get()!.user_version, ahead);
      assert.deepEqual(describeSqliteSchema(after), before.schema);
      assert.deepEqual(after.prepare("SELECT * FROM attention_entries").all(), before.rows);
    } finally { after.close(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("PLIB-01, PLIB-13: the library's baseline imports no plugin package, so no plugin's tables, Goals' among them, can enter it", () => {
  const source = readFileSync(new URL("../apps/local-host/src/project-database-schema.ts", import.meta.url), "utf8");
  const imported = [...source.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g)].map(match => match[1] ?? match[2]!);
  assert.ok(imported.length > 0, "the baseline is still put together from its owners' statements");
  const plugins = new URL("../plugins/native/", import.meta.url);
  const pluginPackages = new Set(readdirSync(plugins, { withFileTypes: true }).filter(entry => entry.isDirectory() && existsSync(new URL(`${entry.name}/package.json`, plugins)))
    .map(entry => (JSON.parse(readFileSync(new URL(`${entry.name}/package.json`, plugins), "utf8")) as { name: string }).name));
  assert.ok(pluginPackages.has("@molis-ai/molis-work-plugin-coding"));
  assert.deepEqual(imported.filter(name => pluginPackages.has(name) || /plugins\/native\//.test(name)), []);
  for (const manifest of declaring) {
    for (const table of Object.keys(shape(manifest.databases!.project!.schema).tables)) {
      assert.equal(table in shape(PROJECT_DATABASE_BASELINE.schema).tables, false, `${manifest.plugin_uuid}'s ${table} is not in the baseline`);
    }
  }
});

test("RAC-2362 PLIB-02: every plugin's declared tables match the complete current business fixture", () => {
  assert.deepEqual(declaring.map(manifest => manifest.plugin_uuid).sort(), ["04e96c4f-993a-405f-8b01-d65d1b47ef51", "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", "4195638c-0ef3-4d89-9f95-e97baad5e8c8", "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", "4bf2ba62-9fbf-4992-afb8-a439d8224336", "a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe"]);
  const expected = shape(fixture("goal-event-history/approved.sql")).tables;
  for (const manifest of declaring) {
    // The business fixture does not activate Inbox's optional scene-binding store.
    if (manifest.plugin_uuid === "41df8c2c-f1c7-4cd6-8f20-e59848760bc1") continue;
    // Risk (batch 17) is newer than every Goal history the fixture holds, and a new project does not carry it.
    if (manifest.plugin_uuid === "a2be2d9f-0fd8-4326-bf3a-fe0b50d0c1fe") continue;
    for (const [table, now] of Object.entries(shape(manifest.databases!.project!.schema).tables)) {
      assert.ok(expected[table], `${table} is present in the independent current fixture`);
      assert.deepEqual(now, expected[table], table);
    }
  }
});

test("PLIB-09: the project is one root row; the platform's tables point at it and no plugin table does, Goals' board included", () => {
  const tables = opened.tables;
  assert.deepEqual(tables.project_root!.columns.map(column => column.name), ["project_id", "created_at"]);
  const pointing = (target: string) => Object.entries(tables).filter(([, table]) => table.foreign_keys.some(key => key.table === target)).map(([name]) => name).sort();
  assert.deepEqual(pointing("project_root"), [...ROOTED].sort());
  const pluginTables = declaring.flatMap(manifest => Object.keys(shape(manifest.databases!.project!.schema).tables));
  assert.deepEqual(pointing("project_root").filter(name => pluginTables.includes(name)), [], "no plugin table points at the root row (G3)");
  for (const name of pluginTables) assert.equal(tables[name]?.columns.some(column => column.name === "project_id"), false, `${name} carries no project_id (G3)`);
  const goals = declaring.find(manifest => manifest.plugin_uuid === GOALS_PLUGIN_ID)!;
  const declared = Object.keys(shape(goals.databases!.project!.schema).tables);
  assert.ok(declared.includes("boards"), "the board is a table Goals declares, no longer one of the baseline's");
  assert.equal("boards" in shape(PROJECT_DATABASE_BASELINE.schema).tables, false);
  // Since batch 109-1 the board is the library's one row (`id` 1) and Goals' other tables no longer carry a board column to point at it with.
  assert.match(tables.boards!.columns.map(column => column.name).join(","), /^id,/u);
  assert.deepEqual(pointing("boards"), [], "nothing hangs off the board: the library itself is the board's");
});

test("a new project database is made at the baseline, its plugins' tables made and recorded when the Host opens it, and starting the plugins adds nothing", async t => {
  const home = mkdtempSync(join(tmpdir(), "project-database-baseline-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const project = await catalog.createProject({ display_name: "基线", actor_id: "web-user" });
  for (const plugin_id of ["coding", "feed", "schedule"]) catalog.addProjectPlugin({ project_id: project.project_id, plugin_id, actor_id: "web-user" });
  catalog.close();
  const created = new DatabaseSync(project.database_path, { readOnly: true });
  try {
    assert.equal((created.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, PROJECT_DATABASE_BASELINE.version);
    assert.deepEqual(created.prepare("SELECT project_id FROM project_root").all().map(row => row.project_id), [project.project_id], "exactly one root row, the project's");
  } finally { created.close(); }
  assert.deepEqual(shapeOf(project.database_path), opened);
  const ledger = ledgerOf(project.database_path);
  assert.deepEqual(ledger.map(row => [row.plugin_id, row.publisher_signature, row.store_name, row.version]), declaring.map(manifest => [manifest.plugin_uuid, manifest.publisher.signature, manifest.databases!.project!.store_name, manifest.databases!.project!.version]).sort());

  // Opening the project's pages starts its plugins and their owners; none of them makes a table of its own any more.
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken: "project-database-baseline-token-123456789" });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}/projects/${project.project_id}`;
  for (const path of ["/", "/api/platform/shelf/project-results", "/feed", "/schedule", "/coding"]) await (await fetch(origin + path)).arrayBuffer();
  assert.deepEqual(shapeOf(project.database_path), opened);
  assert.deepEqual(ledgerOf(project.database_path), ledger, "and records nothing new");
});

test("a project database at another version, or with tables but no version, is refused and left as it is", () => {
  const directory = mkdtempSync(join(tmpdir(), "project-database-refused-"));
  try {
    const unversioned = join(directory, "unversioned.db"), later = join(directory, "later.db");
    const raw = new DatabaseSync(unversioned); raw.exec("CREATE TABLE boards (project_id TEXT PRIMARY KEY)"); raw.close();
    const ahead = new DatabaseSync(later); ahead.exec(PROJECT_DATABASE_BASELINE.schema); ahead.exec(`PRAGMA user_version = ${PROJECT_DATABASE_BASELINE.version + 1}`); ahead.close();
    for (const path of [unversioned, later]) {
      const before = shapeOf(path);
      assert.throws(() => new LocalProjectDatabase(path), (error: unknown) => isSqliteVersionRefusal(error) && error.code === (path === unversioned ? "storage.schema_version_mismatch" : "storage.store_too_new") && error.details?.path === basename(path) && !error.message.includes(directory));
      // J7A-01/J7A-02: recovery refuses the current owner code and preserves the database shape.
      assert.throws(() => new LocalProjectDatabase(path, { existingOnly: true }), { code: "catalog.project_recovery_unsupported_schema", message: "catalog.project_recovery_unsupported_schema", kind: "invalid" });
      assert.deepEqual(shapeOf(path), before, "nothing is upgraded in place");
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// A binding is not an old business schema; both the standalone and managed bootstrap remain valid.
test("S-142 PCSYNC-F2 same-Home space-only libraries initialize without changing their binding", t => {
  const home = mkdtempSync(join(tmpdir(), "project-bound-bootstrap-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const space = ensureStorageSpace(home), directory = join(home, "projects", "p");
  mkdirSync(directory, { recursive: true });
  const standalone = join(home, "standalone.db"), managed = join(directory, "molis-work.db");
  for (const file of [standalone, managed]) {
    const db = new DatabaseSync(file);
    try {
      bindDatabaseSpace(db, space);
      if (file === standalone) applySqliteBaseline(db, file, PROJECT_DATABASE_BASELINE);
    } finally { db.close(); }
  }
  const opened = new LocalProjectDatabase(managed);
  try { assert.deepEqual(readDatabaseSpace(opened.db), space); } finally { opened.close(); }
  for (const file of [standalone, managed]) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA user_version").get()!.user_version, PROJECT_DATABASE_BASELINE.version);
      assert.deepEqual(readDatabaseSpace(db), space);
    } finally { db.close(); }
  }
});

for (const version of [0, PROJECT_DATABASE_BASELINE.version]) test(`S-142 PCSYNC-F2 managed project refuses foreign space at version ${version} before any writable open`, t => {
  const home = mkdtempSync(join(tmpdir(), "project-foreign-space-")), other = mkdtempSync(join(tmpdir(), "project-foreign-owner-"));
  t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); });
  ensureStorageSpace(home);
  const directory = join(home, "projects", "p"); mkdirSync(directory, { recursive: true });
  const file = join(directory, "molis-work.db"), db = new DatabaseSync(file);
  try {
    bindDatabaseSpace(db, ensureStorageSpace(other));
    if (version) applySqliteBaseline(db, file, PROJECT_DATABASE_BASELINE);
  } finally { db.close(); }
  chmodSync(file, 0o644);
  const digest = () => createHash("sha256").update(readFileSync(file)).digest("hex");
  const before = digest(), mode = statSync(file).mode & 0o777, members = readdirSync(directory).sort();
  assert.throws(() => new LocalProjectDatabase(file), /SPACE_OWNERSHIP_MISMATCH/);
  assert.equal(digest(), before, "foreign database bytes are preserved");
  assert.equal(statSync(file).mode & 0o777, mode);
  assert.deepEqual(readdirSync(directory).sort(), members, "no journal sidecar is created");
});
