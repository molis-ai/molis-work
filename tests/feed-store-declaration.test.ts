import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { LocalProjectDatabase, partitionPluginScope, PROJECT_DATABASE_BASELINE, pluginSyncDatabaseDeclaration } from "@molis-ai/molis-work-app-local-host/testing";
import { FEED_DATABASE, FEED_PLUGIN_ID, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { FeedModule, ListenerHost, SignalsModule, SourcesModule, type FeedSql } from "@molis-ai/molis-work-plugin-feed/store";
import { applySqliteBaseline, describeSqliteSchema, ensureStorageSpace, openPartitionLibrary } from "@molis-ai/molis-work-storage";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";

/**
 * FI-5 (specs/archive/repository-anti-corruption/slices/feed-inbox-store-into-feed.md): the Feed, Sources, Signals and Listener Host tables are
 * Feed's declaration's, and the code that reads them is Feed's own store, which reaches them only through `FeedSql`.
 */
const ROOT = new URL("..", import.meta.url).pathname;
const STORE = join(ROOT, "plugins", "native", "feed", "src", "store");

/** A `FeedSql` over a bare `node:sqlite` connection: the interface is the whole of what the store needs of a driver. It counts its calls. */
function sqlOver(db: DatabaseSync): FeedSql & { calls: number } {
  const counted = { calls: 0 };
  return {
    get calls() { return counted.calls; },
    get: <Row>(sql: string, ...params: unknown[]) => { counted.calls++; return db.prepare(sql).get(...params as never[]) as Row | undefined; },
    all: <Row>(sql: string, ...params: unknown[]) => { counted.calls++; return db.prepare(sql).all(...params as never[]) as Row[]; },
    run: (sql, ...params) => { counted.calls++; return { changes: Number(db.prepare(sql).run(...params as never[]).changes) }; },
    transaction: <T>(operation: () => T) => {
      counted.calls++;
      db.exec("BEGIN IMMEDIATE");
      try { const result = operation(); db.exec("COMMIT"); return result; } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
}

const objects = (db: DatabaseSync) => (db.prepare("SELECT type, name FROM sqlite_master").all() as { type: string; name: string }[]).map(row => `${row.type}:${row.name}`);

test("RAC-498 a Feed store Module is built over a database that has none of its tables without reading it, writing it or making a table", () => {
  const db = new DatabaseSync(":memory:"), sql = sqlOver(db);
  try {
    assert.deepEqual(objects(db), []);
    const signals = new SignalsModule(sql);
    new FeedModule(sql, {} as never, { ledger: {} as never });
    new SourcesModule(sql);
    new ListenerHost(sql, {} as never, signals.commands);
    assert.equal(sql.calls, 0, "no Module reads or writes in its constructor: they only keep the reference they are given");
    assert.deepEqual(objects(db), [], "and none makes a table: the tables are the declaration's, made by the platform");
    assert.throws(() => signals.query.list("project", "source"), /no such table/, "a path that needs a table finds there is none rather than making it");
    assert.deepEqual(objects(db), [], "that did not make one either");
  } finally { db.close(); }
});

/** The module specifiers a source file imports or re-exports from. */
const specifiersOf = (source: string) => [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1] ?? match[2] ?? match[3]!);

const filesUnder = (directory: string): string[] => readdirSync(directory, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? filesUnder(join(directory, entry.name)) : entry.name.endsWith(".ts") ? [join(directory, entry.name)] : []);

test("RAC-498 Feed's store does not import a database driver or the storage package's connection", () => {
  const files = filesUnder(STORE);
  assert.ok(files.length > 10, "the store's files are found");
  for (const file of files) {
    for (const specifier of specifiersOf(readFileSync(file, "utf8"))) {
      assert.doesNotMatch(specifier, /^(better-sqlite3|node:sqlite|@molis-ai\/molis-work-storage)(\/|$)/, `${file.slice(ROOT.length)} reaches a database only through FeedSql`);
    }
  }
});

test("RAC-498 the four packages that held the Feed, Sources, Signals and Listener Host tables are gone from the workspace", () => {
  for (const path of ["modules/feed", "modules/sources", "modules/signals", "horizontal/listener-host"]) {
    assert.equal(existsSync(join(ROOT, path, "package.json")), false, `${path} has no package`);
    assert.equal(WORKSPACE_PACKAGES.some((item: { path: string }) => item.path === path), false, `${path} is not a registered workspace package`);
  }
});

/** The current Feed-owned tables and indexes, independently fixed below and in the business fixture. */
const MOVED_TABLES = ["feed_item_events", "feed_items", "feed_materials", "feed_source_runs", "feed_sources", "listener_deliveries", "listener_instances",
  "signal_events", "signal_revisions", "signals", "source_events"];
const MOVED_INDEXES = ["feed_item_events_project_item_idx", "feed_items_project_signal_idx", "feed_items_project_source_external_idx", "feed_items_project_updated_idx",
  "feed_materials_project_item_idx", "feed_source_runs_project_source_idx", "feed_sources_project_updated_idx", "listener_deliveries_recovery_idx",
  "signal_events_project_source_idx", "signals_project_source_observed_idx", "source_events_project_source_idx"];

const statementsOf = (db: DatabaseSync) => Object.fromEntries((db.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL").all() as { name: string; sql: string }[]).map(row => [row.name, row.sql]));
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

test("RAC-2360 RAC-2362 RAC-496 Feed's partition declaration owns the complete current tables and indexes beside its out rules and attention tables", () => {
  const before = new DatabaseSync(":memory:"), declared = new DatabaseSync(":memory:"), baseline = new DatabaseSync(":memory:");
  try {
    before.exec(fixture("goal-event-history/approved.sql"));
    declared.exec(FEED_DATABASE.schema);
    baseline.exec(PROJECT_DATABASE_BASELINE.schema);
    const was = statementsOf(before), is = statementsOf(declared);
    for (const name of [...MOVED_TABLES, ...MOVED_INDEXES]) {
      assert.ok(was[name], `${name} is in the independent current fixture`);
      assert.ok(is[name], `${name} is declared by Feed`);
      assert.equal(name in statementsOf(baseline), false, `${name} is not the platform baseline's`);
    }
    const ownExtras = ["molis_attention_entries", "molis_attention_entries_status", "listener_deliveries_message_idx"];
    assert.deepEqual(Object.keys(is).sort(), [...MOVED_TABLES, ...MOVED_INDEXES, "feed_out_rules", "feed_out_rules_project_enabled_idx", "feed_judgments_waiting", "feed_new_mail", "feed_attachments", "feed_attachment_fetches", ...ownExtras].sort(),
      "and the declaration holds the out rules, what waits to be judged, what was told, the files messages came with, attention and nothing else");
    const shapeBefore = describeSqliteSchema(before as never), shapeDeclared = describeSqliteSchema(declared as never);
    // Sources may omit event times. Local observation, import and update times remain required.
    const optionalTimes = new Set(["feed_items.source_created_at", "feed_items.source_updated_at", "signals.occurred_at"]);
    for (const table of [...MOVED_TABLES, "feed_out_rules"]) {
      const current = shapeDeclared.tables[table]!;
      const historical = shapeBefore.tables[table]!;
      const expected = { ...historical, columns: historical.columns.map(column =>
        optionalTimes.has(`${table}.${column.name}`) ? { ...column, notnull: false } : column) };
      if (table === "feed_items") {
        const provider = current.columns.find(column => column.name === "provider");
        assert.ok(provider, "Feed stores the provider alongside the source label");
        // 91B-2: an ignored item keeps where it was, so undoing the ignoring puts it back (a column, its CHECK, and the table's CHECK).
        const ignored = current.columns.filter(column => column.name === "ignored_from" || column.name === "ignored_attention_json");
        assert.deepEqual(ignored.map(column => column.name), ["ignored_from", "ignored_attention_json"]);
        // 124-5: whether the source had a text too large for one read (a column and its CHECK).
        const omitted = current.columns.filter(column => column.name === "body_omitted");
        assert.equal(omitted.length, 1);
        assert.equal(current.checks.length, historical.checks.length + 4);
        assert.deepEqual({ ...current, columns: current.columns.filter(column => column !== provider && !ignored.includes(column) && !omitted.includes(column)),
          checks: current.checks.filter(check => historical.checks.includes(check)) }, expected);
      } else if (table === "listener_deliveries") {
        // The opaque check for an interrupted account pull stays in this local table only.
        const columns = expected.columns.map(column => column.name === "operation_id" ? { ...column, pk: 3 } : column);
        columns.splice(7, 0, ...["delivery_scope", "resolution"].map(name => ({ name, type: "TEXT", notnull: false, default: null, pk: 0 })));
        const indexes = [...expected.indexes];
        indexes[0] = { name: "auto:pk:source_id,raw_event_id,operation_id", unique: true, columns: ["source_id", "raw_event_id", "operation_id"], where: null };
        indexes.splice(1, 0, { name: "listener_deliveries_message_idx", unique: false, columns: ["source_id", "provider_dedupe_id"], where: null });
        assert.deepEqual(current, { ...expected, columns, indexes });
      } else assert.deepEqual(current, expected, `complete independent Feed schema for ${table}`);
    }
    assert.equal(FEED_DATABASE.version, 1);
  } finally { before.close(); declared.close(); baseline.close(); }
});

const scratchHome = (t: TestContext) => {
  const home = mkdtempSync(join(tmpdir(), "feed-store-declaration-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  ensureStorageSpace(home);
  return home;
};

test("RAC-2360 RAC-496 Feed opens its own WAL partition library with its declared tables and sync/journal/ledger schemas while molis-work.db holds none of Feed's tables", t => {
  const home = scratchHome(t);
  const projectFile = join(home, "project.db");
  const opened = new LocalProjectDatabase(projectFile);
  try {
    const mainObjects = statementsOf(opened.db as never);
    assert.deepEqual(MOVED_TABLES.filter(name => name in mainObjects), [], "molis-work.db has none of Feed's tables");
  } finally { opened.close(); }

  const scope = partitionPluginScope(home, "project-1", FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`);
  mkdirSync(scope.root, { recursive: true });
  const compiled = pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE);
  const lib = openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), compiled),
  });
  try {
    const mode = (lib.writer.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode;
    assert.equal(mode, "wal", "Feed's own partition DB runs in WAL mode");
    const actual = Object.keys(statementsOf(lib.writer as never)).filter(name => name !== "sqlite_sequence" && name !== "molis_storage_space").sort();
    const expected = new DatabaseSync(":memory:");
    try {
      expected.exec(compiled.schema);
      assert.deepEqual(actual, Object.keys(statementsOf(expected)).filter(name => name !== "sqlite_sequence").sort(),
        "Feed's partition library holds exactly its compiled business, attention, overview, journal, context-ledger and sync objects");
    } finally { expected.close(); }
  } finally { lib.close(); }
});

test("RAC-2361 RAC-496 SLIM-05: a library with a higher user_version opens idempotently without rewriting user_version", t => {
  const home = scratchHome(t), file = join(home, "project.db");
  const tooNew = PROJECT_DATABASE_BASELINE.version + 1;
  const old = new DatabaseSync(file); old.exec(PROJECT_DATABASE_BASELINE.schema); old.exec(`PRAGMA user_version = ${tooNew}`); old.close();
  const opened = new LocalProjectDatabase(file);
  try { assert.equal(opened.db.pragma("user_version", { simple: true }), tooNew, "user_version is preserved as it was"); } finally { opened.close(); }
});

test("RAC-497 SLIM-05: Feed's partition library opens idempotently and preserves a higher user_version", t => {
  const home = scratchHome(t);
  const scope = partitionPluginScope(home, "project-1", FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`);
  mkdirSync(scope.root, { recursive: true });
  const compiled = pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE);
  const openFeed = () => openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), compiled),
  });
  const first = openFeed();
  first.close();
  const edit = new DatabaseSync(scope.libraryPath());
  edit.exec("PRAGMA user_version = 99");
  edit.close();

  const reopened = openFeed();
  try {
    assert.equal((reopened.reader.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 99, "idempotent open keeps user_version");
  } finally { reopened.close(); }
});
