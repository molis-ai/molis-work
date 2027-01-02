import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { withLibraryPartition } from "./fixtures/governance-sqlite.js";
import { GoalInputBindings } from "./fixtures/goals-modules.js";
import { GOALS_DATABASE } from "@molis-ai/molis-work-plugin-goals";
import type { GoalInputBindingRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { PROJECT_ROOT_SCHEMA_SQL, writeProjectRoot } from "@molis-ai/molis-work-module-projects";

/** A library this test made, with its partition bound as the Goals plugin binds it at start (batch 109-1). */
const bound = (db: SqliteDatabase) => withLibraryPartition(db, db);

// The tables are the ones Goals declares for a project's library; the rows only fill their required columns. The board is keyed to the
// project's root row, which the platform's baseline makes (PLIB-13), so a project's root goes in before its board.
function createLibrary(db: SqliteDatabase): void {
  db.exec(PROJECT_ROOT_SCHEMA_SQL);
  db.exec(GOALS_DATABASE.schema);
}

function insertBoard(db: SqliteDatabase, projectId: string): void {
  writeProjectRoot(db, projectId, "2026-09-01T00:00:00Z");
  db.prepare("INSERT INTO boards (id, created_at, updated_at) VALUES (1, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')").run();
}

/** A Goal of the library's one partition (batch 109-1: Goals' tables carry no project column). */
function insertGoal(db: SqliteDatabase, goalId: string): void {
  db.prepare(`INSERT INTO goals (goal_id, title, outcome, why, business_logic, definition_state, decomposition_state,
    validity_state, fulfillment_state, created_at, updated_at) VALUES (?, 'Goal', 'Outcome', 'Why', 'Logic', 'draft', 'abstract',
    'valid', 'unmet', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z')`).run(goalId);
}

// Since batch 109-1 a library holds one partition, so another Project's receipts are in another library: a receipt for a Goal this
// library does not hold is refused.
test("Goal input receipts retain opaque locators and snapshots, refuse a Goal of another library, and share rollback", () => {
  const db = bound(openTestSqlite(":memory:"));
  db.pragma("foreign_keys = ON");
  createLibrary(db);
  insertBoard(db, "project-a");
  insertGoal(db, "goal-a");
  try {
    const inputs = new GoalInputBindings(db, () => undefined);
    const record: GoalInputBindingRecord = { binding_id: "binding-a", project_id: "project-a", goal_id: "goal-a",
      input_name: "Product requirements", source_type: "url", source_ref: "https://example.com/requirements",
      snapshot_digest: "sha256:existing-snapshot", state: "confirmed", reason: "User chose this source",
      created_by: "user-a", created_at: "2026-09-05T00:00:00Z" };
    inputs.register(record);
    assert.deepEqual(inputs.list(), [record]);
    assert.throws(() => inputs.register({ ...record, binding_id: "wrong-project", project_id: "project-b", goal_id: "goal-of-project-b" }),
      { code: "goals.not_found", text_key: "goals.error.not-found" });
    assert.throws(() => inputs.register({ ...record, binding_id: "same-goal-id", project_id: "project-b" }),
      { code: "goals.not_found", text_key: "goals.error.not-found" });
    assert.deepEqual(inputs.list(), [record]);
    assert.throws(() => db.transaction(() => {
      insertGoal(db, "goal-new");
      inputs.register({ ...record, binding_id: "rolled-back", goal_id: "goal-new" });
      throw new Error("later action failed");
    }).immediate(), /later action failed/);
    assert.equal(db.prepare("SELECT goal_id FROM goals WHERE goal_id = 'goal-new'").get(), undefined);
    assert.deepEqual(inputs.list(), [record]);
  } finally { db.close(); }
});

test("a proposed input becomes the accepter's once, and one taken off is never accepted", () => {
  const db = bound(openTestSqlite(":memory:"));
  createLibrary(db);
  insertBoard(db, "project-a");
  insertGoal(db, "goal-a");
  try {
    const inputs = new GoalInputBindings(db, () => undefined);
    const proposed: GoalInputBindingRecord = { binding_id: "binding-a", project_id: "project-a", goal_id: "goal-a", input_name: "A message",
      source_type: "plugin_object", source_ref: "message:item-a", snapshot_digest: null, state: "proposed", reason: "Proposed", created_by: "runtime-a", created_at: "2026-09-01T10:00:00Z" };
    inputs.register(proposed);
    inputs.register({ ...proposed, binding_id: "binding-b", created_at: "2026-09-01T11:00:00Z" });
    assert.deepEqual([inputs.accept("binding-a", "user-a"), inputs.accept("binding-a", "user-b")], [true, false]);
    assert.deepEqual([inputs.deactivate("binding-b"), inputs.accept("binding-b", "user-a")], [true, false]);
    assert.deepEqual(inputs.list().map(row => [row.binding_id, row.state, row.created_by]), [["binding-a", "confirmed", "user-a"], ["binding-b", "inactive", "runtime-a"]]);
  } finally { db.close(); }
});
