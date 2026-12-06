import { pluginActions } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase, MolisWorkLocalHost, runLocalPluginDevelopment, isProjectPluginDatabaseRefusal, molisWorkHostProjectReference, openPartitionPluginLibrary, openProjectPluginDatabases, partitionPluginScope, pluginSyncDatabaseDeclaration, releaseProjectPlugins, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_ACTIONS, CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { FEED_ITEM_ACTIONS, FEED_PLUGIN_ID, FEED_SOURCE_ACTIONS } from "@molis-ai/molis-work-plugin-feed";
import { GOALS_DATABASE, GOALS_PLUGIN_ID, goalsActions, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import type { PluginProjectDatabaseRecord, PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { SCHEDULE_ACTIONS, SCHEDULE_PLUGIN_ID } from "@molis-ai/molis-work-plugin-schedule";
import { ensureStorageSpace, personalStorageSpace, describeSqliteSchema } from "@molis-ai/molis-work-storage";
import { CODING_OPENED, CODING_UNAVAILABLE, codingView } from "./fixtures/coding-view.js";

/**
 * PLIB-14 (S8; specs/archive/plugin-project-database/spec.md §2.3 and §2.4): Goals' tables in a project's library are Goals' own, declared in
 * its Manifest and opened by the platform like Feed's and Schedule's (Coding keeps its own partition library). When they no longer match Goals' ledger row (another
 * publisher, another version, a changed shape), Goals alone is refused: its actions are not in the project's directory and a call to one
 * is refused, the refusal the platform recorded is the one the library keeps, and the library itself opens, with the other plugins
 * working as usual. Nothing in it is repaired, recreated or recorded anew. Each case changes Goals' row or table in a one-off Home,
 * the way a different build or a hand edit would.
 */
const OTHERS = [CODING_PLUGIN_ID, FEED_PLUGIN_ID, SCHEDULE_PLUGIN_ID];
/** The others that declare tables in the project's library; Coding's are in its own library and the project's never opens them. */
const LIBRARY_OTHERS = [FEED_PLUGIN_ID, SCHEDULE_PLUGIN_ID];
/** The directory lists only what the caller may call, so the person asking holds what these plugins' actions need. */
const PERMISSIONS = [...new Set([...CODING_ACTIONS, ...FEED_ITEM_ACTIONS, ...FEED_SOURCE_ACTIONS, ...SCHEDULE_ACTIONS].flatMap(definition => definition.action.permissions)), "goals:read", "goals:write"];

async function scratch(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "molis-goals-database-refusal-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function withDatabase<T>(path: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try { return run(db); } finally { db.close(); }
}

const goalsLibraryPath = (home: string, projectId: string) =>
  partitionPluginScope(home, projectId, GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}-refusal`).libraryPath();

/** What a refusal must leave as it was: the project root, Goals' own library objects/shape, and every row of board/goals/events. */
const library = (mainPath: string, goalsPath: string) => ({
  root: withDatabase(mainPath, db => db.prepare("SELECT * FROM project_root").all().map(row => JSON.stringify(row))),
  master: withDatabase(goalsPath, db => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all().map(row => JSON.stringify(row))),
  shape: withDatabase(goalsPath, db => describeSqliteSchema(db)),
  rows: withDatabase(goalsPath, db => ["boards", "goals", "events"].map(table => db.prepare(`SELECT * FROM ${table}`).all().map(row => JSON.stringify(row)))),
});

/** A Home with one project, made by this build: opens Goals' own partition library so tampering tests hit real persisted tables. */
async function project(directory: string, personal = false) {
  const home = join(directory, "home");
  if(personal)ensureStorageSpace(home,personalStorageSpace("https://auth.example.test","work","tester"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const made = await catalog.createProject({ display_name: "拒绝只停 Goals", actor_id: "test-user" });
    if(personal)new LocalProjectDatabase(made.database_path).close();
    const scope = partitionPluginScope(home, made.project_id, GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}-init`);
    openPartitionPluginLibrary(scope, home, pluginSyncDatabaseDeclaration(goalsManifest, GOALS_DATABASE)).close();
    return { home, projectId: made.project_id, databasePath: made.database_path, goalsPath: scope.libraryPath() };
  } finally { catalog.close(); }
}

/** The plugins whose actions the project's directory lists, as the person's pages would ask for them, and what a call to a Goals action does. */
async function directory(home: string, projectId: string, databasePath: string): Promise<{ plugins: Set<string>; homeGoals: boolean; goalsCall: { code?: string } | "answered" }> {
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    const caller: ActionCallContext = { actor_id: "web-user", actor_kind: "user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: PERMISSIONS };
    const client = host.actionClient(molisWorkHostProjectReference({ projectId, databasePath }));
    const directory = await client.discover(caller);
    const providers = directory.filter(row => row.provider.plugin_id !== GOALS_PLUGIN_ID || row.action.scope === "project").map(row => row.provider.plugin_id ?? "");
    const homeGoals = directory.some(row => row.provider.plugin_id === GOALS_PLUGIN_ID && row.action.scope === "home");
    let goalsCall: { code?: string } | "answered" = "answered";
    try { await client.invoke(caller, goalsActions.snapshot, {}); } catch (error) { goalsCall = { code: (error as { code?: string }).code }; }
    return { plugins: new Set(providers.filter(id => id === GOALS_PLUGIN_ID || OTHERS.includes(id))), homeGoals, goalsCall };
  } finally { await host.close(); }
}

/** RAC-997 PLIB-14: the real developer entry owns its state; this sample calls `goals.snapshot.read` so refusing Goals refuses its poll. */
async function developmentState(t: TestContext) {
  const directory = await scratch(t), sample = join(directory, "sample");
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  await mkdir(sample);
  for (const name of ["index.mjs", "manifest.json", "package.json"]) await copyFile(join(root, "examples/plugin-sample", name), join(sample, name));
  await cp(join(root, "examples/plugin-sample/locales"), join(sample, "locales"), { recursive: true });
  await mkdir(join(sample, "node_modules/@molis-ai"), { recursive: true });
  await symlink(join(root, "packages/plugin-sdk"), join(sample, "node_modules/@molis-ai/molis-work-plugin-sdk"), "dir");
  const manifest = JSON.parse(await readFile(join(sample, "manifest.json"), "utf8")) as {
    permissions: Array<{ permission: string; reason: string }>;
  };
  manifest.permissions.push({ permission: "goals:read", reason: "Read Goals snapshot during development refusal test" });
  await writeFile(join(sample, "manifest.json"), JSON.stringify(manifest, null, 2));
  const sampleSource = await readFile(join(sample, "index.mjs"), "utf8");
  assert.ok(sampleSource.includes("async sync() {"), "sample sync hook found");
  await writeFile(join(sample, "index.mjs"), sampleSource.replace("async sync() {", 'async sync() {\n        await services.actions.invoke({ capability_id: "goals.snapshot.read", version: 1 }, {});'));
  const state = join(directory, "state");
  const run = () => runLocalPluginDevelopment({ directory: sample, state_directory: state,
    grants: manifest.permissions.map(value => value.permission) });
  assert.equal((await run()).poll.ok, true, "the real entry reaches current Goals initialize and runs the sample");
  const databasePath = join(state, "development.db");
  const goalsPath = goalsLibraryPath(join(state, "home"), "plugin-development");
  assert.equal(withDatabase(goalsPath, db => db.prepare("SELECT COUNT(*) AS count FROM boards").get()?.count), 1,
    "the actual owner initialized this development board");
  return { run, databasePath, goalsPath };
}

/** The Coding panel of the project's page, from the library as the Host opens it. */
async function codingPanel(home: string, databasePath: string, projectId: string): Promise<string> {
  const store = new LocalProjectDatabase(databasePath);
  try {
    const panel = await codingView({ store, ...openProjectVersionStores(store), projectId, actions: pluginActions(store, projectId), actorId: "web-user", homeDirectory: home, membersWithoutCatalog: "every shipped plugin",
      escapeHtml: value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") });
    await releaseProjectPlugins(store, projectId);
    return panel;
  } finally { store.close(); }
}

test("PLIB-14: a library this build made opens Goals' own partition library from its declaration, and Goals' actions are in the directory with the others'", async t => {
  const { home, projectId, databasePath } = await project(await scratch(t));
  const open = await directory(home, projectId, databasePath);
  assert.deepEqual([...open.plugins].sort(), [GOALS_PLUGIN_ID, ...OTHERS].sort());
  assert.equal(open.goalsCall, "answered");
  // Actual entry success pins the current public initialize path; its version is no longer recorded through a Host injection.
  await developmentState(t);
});

const cases = [
  { change: "one of its tables gained a column", sql: "ALTER TABLE goals ADD COLUMN added_by_hand TEXT" },
  { change: "its board has the name column version 7 gave it", sql: "ALTER TABLE boards ADD COLUMN title TEXT" },
  // Goals' own reads would fail on this one, so nothing the Host does while it opens the project may read Goals' tables.
  { change: "one of its tables is gone", sql: "PRAGMA foreign_keys = OFF; DROP TABLE goal_tree_proposals" },
];

for(const personal of [false,true]) for (const { change, sql } of cases) {
  test(`PLIB-14 (personal: ${personal}): when ${change}, only Goals is refused, the library opens and the other plugins work`, async t => {
    const { home, projectId, databasePath, goalsPath } = await project(await scratch(t), personal);
    withDatabase(goalsPath, db => { db.exec(sql); });
    const before = library(databasePath, goalsPath);

    const store = new LocalProjectDatabase(databasePath);
    try {
      for (const other of LIBRARY_OTHERS) assert.ok("record" in store.pluginDatabases.get(other)!, `${other} was opened as usual`);
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM project_root").get()?.n, 1, "the library itself opens, the project's root in it");
    } finally { store.close(); }

    const open = await directory(home, projectId, databasePath);
    assert.equal(open.plugins.has(GOALS_PLUGIN_ID), false, "the refused project's Goals actions are not in the directory");
    assert.equal(open.homeGoals, false, "and Goals has no Home instance to answer in its place (batch 41: its Home half went with the method library)");
    assert.deepEqual([...open.plugins].sort(), [...OTHERS].sort(), "the other plugins' actions are");
    assert.deepEqual(open.goalsCall, { code: "actions.missing" }, "and a call to a Goals action is refused: there is nothing registered to answer it");
    const panel = await codingPanel(home, databasePath, projectId);
    assert.doesNotMatch(panel, CODING_UNAVAILABLE, "Coding opens while Goals is refused");
    assert.match(panel, CODING_OPENED, "and draws its page");
    const developer = await developmentState(t);
    withDatabase(developer.goalsPath, db => { db.exec(sql); });
    const developerBefore = library(developer.databasePath, developer.goalsPath);
    await assert.rejects(developer.run(), { code: "actions.dependency_missing" }, "the real development entry refuses the absent consumed Goals action");
    assert.deepEqual(library(developer.databasePath, developer.goalsPath), developerBefore, "the refused development entry repairs nothing and writes no half result");

    assert.deepEqual(library(databasePath, goalsPath), before, "the refusal repairs nothing, recreates nothing and records nothing");
  });
}

test("PLIB-14 SQLD-04: only the platform's own refusal stops one plugin; a temporary SQLite error surfaces instead of being recorded as a refusal, and it is told by SQLite's result code", () => {
  // As node:sqlite raises it: every failure is ERR_SQLITE_ERROR, and SQLite's own code (5, busy) is beside it.
  const busy = () => Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
  const db: PluginRuntimeDatabase = { exec: () => undefined, prepare: () => ({ get: () => undefined, all: () => [], run: () => undefined }) };
  const sharedManifest = { ...goalsManifest, databases: { project: { version: 1, schema: GOALS_DATABASE.schema, read_permission: "storage:private", write_permission: "storage:private" } } };
  const record: PluginProjectDatabaseRecord = { plugin_id: GOALS_PLUGIN_ID, version: 1, objects: [], created_at: "2026-10-23T00:00:00.000Z" };
  const refused = openProjectPluginDatabases(db, "/tmp/probe.db", [sharedManifest], () => { throw new ActionError("plugin.project_database.version_mismatch", "another version"); });
  const refusal = refused.get(GOALS_PLUGIN_ID);
  assert.ok(refusal && "error" in refusal, "the declaration's own refusal is recorded against that plugin only");
  assert.throws(() => openProjectPluginDatabases(db, "/tmp/probe.db", [sharedManifest], () => { throw busy(); }), /database is locked/, "a temporary SQLite error that stays is thrown, not turned into a plugin refusal");
  assert.throws(() => openProjectPluginDatabases(db, "/tmp/probe.db", [sharedManifest], () => { throw new TypeError("bad open"); }), /bad open/, "so is a programming error");
  let attempts = 0;
  const retried = openProjectPluginDatabases(db, "/tmp/probe.db", [sharedManifest], () => {
    attempts += 1;
    if (attempts < 3) throw busy();
    return record;
  }).get(GOALS_PLUGIN_ID);
  assert.ok(retried && "record" in retried, "a moment of SQLite contention is retried and the plugin opens, as the library would on the next attempt");
  assert.equal(attempts, 3, "two transient answers were tried again before the third opened it");
  attempts = 0;
  assert.throws(() => openProjectPluginDatabases(db, "/tmp/probe.db", [sharedManifest], () => { attempts += 1; throw new Error("SQLITE_BUSY: database is locked"); }), /SQLITE_BUSY/);
  assert.equal(attempts, 1, "an error that only says busy in its words is not SQLite's answer, and is not tried again");
  const opened = openProjectPluginDatabases(db, "/tmp/probe.db", [sharedManifest], () => record).get(GOALS_PLUGIN_ID);
  assert.ok(opened && "record" in opened, "an open plugin keeps its record");
  assert.equal(isProjectPluginDatabaseRefusal(new ActionError("plugin.project_database.version_mismatch", "x")), true, "the platform's refusal prefix is recognized");
  assert.equal(isProjectPluginDatabaseRefusal(busy()), false, "anything else is not");
});
