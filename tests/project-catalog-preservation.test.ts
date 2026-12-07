import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { acquireStorageOwner, sqliteErrorName } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import type { ProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import type { CatalogCommit } from "../apps/local-host/dist/catalog-commit.js";
import { GoalProjectApplication, boardSnapshot } from "./fixtures/goal-application.js";

async function withHome(run: (home: string) => Promise<void>) {
  const home = await fs.mkdtemp(join(tmpdir(), "molis-catalog-preservation-"));
  try { await run(home); } finally { await fs.rm(home, { recursive: true, force: true }); }
}
function snapshot(project: ProjectRecord) {
  const store = new LocalProjectDatabase(project.database_path);
  try { new GoalProjectApplication(store).projectOpened(project.project_id); return boardSnapshot(store, project.project_id); } finally { store.close(); } // S8b: Goals makes the board when the project is first opened
}
function mark(project: ProjectRecord) {
  const store = new LocalProjectDatabase(project.database_path);
  try {
    const application = new GoalProjectApplication(store);
    application.projectOpened(project.project_id);
    application.goals.commands.createGoal(project.project_id, {
      goal_id: "retained-content", title: "已保存的正文", outcome: "故障恢复后仍可读", why: "验证数据保留",
      business_logic: "使用真实项目写入", definition_state: "draft", decomposition_state: "abstract", acceptance_criteria: [],
    }, { actor_id: "user", idempotency_key: "retained-content" });
    return boardSnapshot(store, project.project_id);
  } finally { store.close(); }
}
function createdEvents(database: string, id: string) {
  const db = openTestSqlite(database, { readonly: true });
  try { return db.prepare<unknown[], { value: unknown }>("SELECT count(*) AS value FROM project_events WHERE project_id=? AND type='project.created'").get(id)?.value; }
  finally { db.close(); }
}

test("a stable project recovered during real lock waiting keeps the committed identity, body and single creation event", async () => {
  await withHome(async home => {
    const owner = acquireStorageOwner(join(home, "agent-runtime"));
    const a = await openMolisWorkProjectCatalog({ homeDirectory: home, storageOwner: owner });
    const b = await openMolisWorkProjectCatalog({ homeDirectory: home, storageOwner: owner });
    const writer = openTestSqlite(a.databasePath); writer.exec("BEGIN IMMEDIATE");
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { reached = resolve; });
    // Pause at the public authority hook after BEGIN really encountered the other writer.
    const files = (a as unknown as { projectFiles: { commit: CatalogCommit } }).projectFiles;
    let checks = 0;
    files.commit = operation => a.commit(operation, async () => {
      if (++checks === 2) { reached(); await gate; }
    });
    const id = `project-onboarding-${randomUUID()}`, input = { project_id: id, display_name: "同一个恢复项目", actor_id: "user" };
    const first = a.createProject(input).then(project => ({ project }), error => ({ error }));
    try {
      await Promise.race([entered, first.then(() => { throw new Error("fixture: project finished before the controlled lock wait"); })]);
      writer.exec("ROLLBACK");
      const adopted = await b.createProject(input), before = mark(adopted);
      release();
      assert.deepEqual(await first, { project: adopted });
      assert.deepEqual(a.getProject(id), adopted);
      assert.deepEqual(snapshot(adopted), before);
      assert.equal(createdEvents(a.databasePath, id), 1);
    } finally { release(); await first; if (writer.inTransaction) writer.exec("ROLLBACK"); writer.close(); a.close(); b.close(); owner.release(); }
  });
});

test("simultaneous stable project preparation adopts the winner without deleting its staging or body", async () => {
  await withHome(async home => {
    const owner = acquireStorageOwner(join(home, "agent-runtime"));
    const catalogs = await Promise.all([1, 2, 3].map(() => openMolisWorkProjectCatalog({ homeDirectory: home, storageOwner: owner })));
    try {
      const id = `project-onboarding-${randomUUID()}`;
      const records = await Promise.all(catalogs.map(c => c.createProject({ project_id: id, display_name: "共同身份", actor_id: "user" })));
      for (const record of records) assert.deepEqual(record, records[0]);
      assert.equal(snapshot(records[0]!).board.project_id, id);
      assert.equal(createdEvents(catalogs[0]!.databasePath, id), 1);
      assert.equal((await fs.readdir(join(home, "projects"))).some(name => name.startsWith(".staging-")), false);
    } finally { for (const c of catalogs) c.close(); owner.release(); }
  });
});

test("a stable project commit timeout retains the promoted database and a retry recovers it once", { timeout: 15_000 }, async () => {
  await withHome(async home => {
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
    const writer = openTestSqlite(catalog.databasePath); writer.exec("BEGIN IMMEDIATE");
    const id = `project-onboarding-${randomUUID()}`, input = { project_id: id, display_name: "超时后恢复", actor_id: "user" };
    try {
      await assert.rejects(catalog.createProject(input), error => sqliteErrorName(error) === "SQLITE_BUSY");
      assert.equal(catalog.listProjects().length, 0);
      assert.ok((await fs.stat(join(home, "projects", id, "molis-work.db"))).isFile());
      writer.exec("ROLLBACK");
      const record = await catalog.createProject(input), before = mark(record);
      assert.deepEqual(await catalog.createProject(input), record);
      assert.deepEqual(snapshot(record), before);
      assert.equal(createdEvents(catalog.databasePath, id), 1);
    } finally { if (writer.inTransaction) writer.exec("ROLLBACK"); writer.close(); catalog.close(); }
  });
});
