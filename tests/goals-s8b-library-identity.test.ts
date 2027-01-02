import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MCP_TOOLS, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { createMolisWorkLocalHost, molisWorkHostProjectReference, partitionPluginScope, pluginSyncDatabaseDeclaration, PREINSTALLED_LIST, validateManagedProject } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_DATABASE, GOALS_PLUGIN_ID, goalsActions, goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { applySqliteBaseline, openPartitionLibrary } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { managementGoals } from "./goal-management-caller.js";
import { createStandaloneProject } from "./fixtures/standalone-project.js";

// PG-094 S8b (PG094-10, PG-021): a project's library is the project's, not Goals': it is made with the platform's root row alone, a
// library check reads only that row, and Goals makes its own board when the project is first opened.

async function scratch(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "molis-goals-s8b-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function rows(path: string, sql: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(path);
  try { return db.prepare(sql).all() as Array<Record<string, unknown>>; } finally { db.close(); }
}

function exec(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  try { db.exec(sql); } finally { db.close(); }
}

/** A Home with one project made by the catalog, which is how a person's new project is made. */
async function newProject(directory: string) {
  const home = join(directory, "home");
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  try {
    const made = await catalog.createProject({ display_name: "库的身份是项目", actor_id: "test-user" });
    return { home, projectId: made.project_id, databasePath: made.database_path };
  } finally { catalog.close(); }
}

/** What the project library and Goals' own partition library hold of the project's identity and Goals' board. */
const identity = (home: string, projectId: string, databasePath: string) => {
  let goalsFile: string | null = null;
  try { goalsFile = partitionPluginScope(home, projectId, GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}-check`).libraryPath(); }
  catch (error) { if (!(error instanceof ActionError && error.code === "catalog.project_storage_invalid")) throw error; }
  const hasGoals = goalsFile !== null && existsSync(goalsFile);
  return {
    roots: rows(databasePath, "SELECT project_id FROM project_root").map(row => row.project_id),
    // Goals' board is its own partition library's one row (`id = 1`, no project column; 113-4).
    boards: hasGoals ? rows(goalsFile!, "SELECT id FROM boards").map(row => row.id) : [],
    created: hasGoals ? rows(goalsFile!, `SELECT actor_id FROM events WHERE type = '${GOALS_PLUGIN_ID}:board.created'`).map(row => row.actor_id) : [],
  };
};

/** The project opened by a Host of its own, as a page or a tool opens it; `initialize` is Goals' board action, as the management door calls it. */
async function openProject(home: string, projectId: string, databasePath: string, initializeKey?: string, readBoard = false): Promise<{ replayed: boolean } | undefined> {
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    const reference = molisWorkHostProjectReference({ projectId, databasePath });
    await host.withProject(reference, runtime => runtime.project_id);
    const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId,
      permissions: goalsActions.initialize.action.permissions,
      user_action: { source: "management", conversation_ref: `management:${projectId}`, message_ref: `management:${initializeKey}` } };
    if (readBoard) await host.actionClient(reference).invoke({ ...caller, permissions: ["goals:read"] }, goalsActions.snapshot, {});
    if (!initializeKey) return undefined;
    return await host.actionClient(reference).invoke(caller, goalsActions.initialize, { idempotency_key: initializeKey }) as { replayed: boolean };
  } finally { await host.close(); }
}

test("PG094-10 RAC-261 a new project's library holds its root row and no board; the library check reads the root alone", async t => {
  const { home, projectId, databasePath } = await newProject(await scratch(t));
  assert.deepEqual(identity(home, projectId, databasePath), { roots: [projectId], boards: [], created: [] }, "the project exists before Goals has run in it");
  validateManagedProject(databasePath, projectId);
  assert.throws(() => validateManagedProject(databasePath, "another-project"), { code: "catalog.database_invalid", message: /different project ID/ }, "the root belongs to one project");
  exec(databasePath, "DELETE FROM project_root");
  assert.throws(() => validateManagedProject(databasePath, projectId), { code: "catalog.database_invalid", message: /exactly one project root record/ }, "a library with no root row is not a project");
});

test("PG094-10 RAC-262 opening the project makes Goals' board once, as the creation used to; reopening and the board action add nothing", async t => {
  const { home, projectId, databasePath } = await newProject(await scratch(t));
  await openProject(home, projectId, databasePath, undefined, true);
  assert.deepEqual(identity(home, projectId, databasePath), { roots: [projectId], boards: [1], created: [LOCAL_PERSON_ACTOR_ID] }, "one board, made for the person on this machine");
  await openProject(home, projectId, databasePath, undefined, true);
  assert.deepEqual(identity(home, projectId, databasePath).created, [LOCAL_PERSON_ACTOR_ID], "reopening makes no second board event");
  const replay = await openProject(home, projectId, databasePath, `project-catalog-create-${projectId}`);
  assert.equal(replay?.replayed, true, "the board action replays the key creating the project has always given it");
  assert.deepEqual(identity(home, projectId, databasePath).created, [LOCAL_PERSON_ACTOR_ID]);
});

test("PG094-10 RAC-262 44B a bare library stays without a root or board, and no management entry makes them", async t => {
  const directory = await scratch(t), databasePath = join(directory, "bare.db"), projectId = "project/bare";
  await openProject(directory, projectId, databasePath);
  assert.deepEqual(identity(directory, projectId, databasePath), { roots: [], boards: [], created: [] }, "opening the bare library makes neither a root nor a board");
  // The CLI's `init` went with its Goals commands (PEQ-15), the management MCP's `initialize` with the plugins' management actions (44B):
  // a project is made by the project directory, never by an entry over a bare file.
  assert.equal(MCP_TOOLS.some(tool => tool.name === "molis_work_v1_initialize"), false);
});

test("PG094-10 RAC-263 when Goals' tables are refused the library check still passes and opening makes no board", async t => {
  const { home, projectId, databasePath } = await newProject(await scratch(t));
  const scope = partitionPluginScope(home, projectId, GOALS_PLUGIN_ID, `${GOALS_PLUGIN_ID}-corrupt`);
  const compiled = pluginSyncDatabaseDeclaration(goalsManifest, GOALS_DATABASE);
  openPartitionLibrary({
    homeDirectory: home,
    partitionRoot: scope.root,
    pluginUuid: scope.plugin_id,
    initialize: db => applySqliteBaseline(db, scope.libraryPath(), compiled),
  }).close();
  exec(scope.libraryPath(), "ALTER TABLE boards ADD COLUMN tampered_column TEXT");
  validateManagedProject(databasePath, projectId);
  await openProject(home, projectId, databasePath);
  assert.deepEqual(identity(home, projectId, databasePath), { roots: [projectId], boards: [], created: [] }, "a refused Goals is left as the platform found it");
});

test("PG094-CLI-02 PG094-CLI-03 a Home-free project runs Goals and creates no substitute Home", async t => {
  const root = await mkdtemp(join(tmpdir(), "cli-personal-unavailable-")), home = join(root, "unused-home"), database = join(root, "standalone", "project.db");
  const host = createMolisWorkLocalHost({ completeText: null }), projectId = "no-home-personal";
  t.after(async () => { await host.close(); await rm(root, { recursive: true, force: true }); });
  await createStandaloneProject(database, projectId);
  const reference = molisWorkHostProjectReference({ databasePath: database, projectId });
  const actions = managementGoals(host.actionClient(reference), projectId);
  await actions.invoke(goalsActions.initialize, { idempotency_key: "initialize" });
  await actions.invoke(goalsActions.create, { goal_id: "retained", title: "Keep this project fact", idempotency_key: "retained" });
  assert.ok((await actions.invoke(goalsActions.snapshot, {})).goals.some(goal => goal.goal_id === "retained"));
  await assert.rejects(stat(home), { code: "ENOENT" }, "no substitute Home was created");
  // 129-6 ②: the release's packages were installed into the library's own install table beside it, read from the application's folder.
  const installs = openTestSqlite(`${database}-plugin-installs`, { readonly: true });
  try {
    const rows = new Map(new SqlitePluginRuntimeRepository(installs).list().map(row => [row.plugin_id, row]));
    for (const entry of PREINSTALLED_LIST) assert.equal(rows.get(entry.plugin_uuid)?.package_digest, entry.package_digest, entry.plugin_uuid);
  } finally { installs.close(); }
});
