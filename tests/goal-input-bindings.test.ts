import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite, type SqliteDatabase } from "@molis-ai/molis-work-test-kit/sqlite";
import { withLibraryPartition } from "./fixtures/governance-sqlite.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoalInputBindings } from "./fixtures/goals-modules.js";
import { GOALS_DATABASE } from "@molis-ai/molis-work-plugin-goals";
import type { GoalInputBindingRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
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
    createContextLedgerSchema(db);
    const inputs = new GoalInputBindings(db, createContextLedger(db, { authorize: () => true }));
    const record: GoalInputBindingRecord = { binding_id: "binding-a", project_id: "project-a", goal_id: "goal-a",
      input_name: "Product requirements", source_type: "url", source_ref: "https://example.com/requirements",
      snapshot_digest: "sha256:existing-snapshot", state: "confirmed", reason: "User chose this source",
      created_by: "user-a", created_at: "2026-09-05T00:00:00Z" };
    inputs.register(record);
    assert.deepEqual(inputs.list(), [record]);
    assert.throws(() => inputs.register({ ...record, binding_id: "wrong-project", project_id: "project-b", goal_id: "goal-of-project-b" }),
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

const feedReceipt: GoalInputBindingRecord = {
  binding_id: "binding-feed", project_id: "project-a", goal_id: "goal-a", input_name: "Inbox input",
  source_type: "feed_item", source_ref: "feed-item:item-a", snapshot_digest: "old-confirmed-snapshot",
  state: "confirmed", reason: "Confirmed by user", created_by: "original-user", created_at: "2026-09-01T10:00:00Z",
};

function seedGoal(db: SqliteDatabase): void {
  createLibrary(db);
  insertBoard(db, "project-a");
  insertGoal(db, "goal-a");
}

test("Feed input provenance is recorded once and survives reopen independently of current Feed links", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-input-ledger-"));
  const path = join(directory, "test.db");
  let db = bound(openTestSqlite(path));
  try {
    seedGoal(db);
    createContextLedgerSchema(db);
    let ledger = createContextLedger(db, { authorize: () => true });
    let inputs = new GoalInputBindings(db, ledger);
    inputs.register(feedReceipt);
    const access = { actor_id: "reader", scope: { kind: "personal" as const, id: "project-a" } };
    // One library is one partition (batch 109-1): another Project's receipts are never in this library to be listed.
    assert.deepEqual(inputs.list(), [feedReceipt]);
    assert.deepEqual(db.prepare("SELECT source_ref, source_edge_key FROM input_bindings").get(), {
      source_ref: "", source_edge_key: "goal.input:binding-feed",
    });
    const edge = ledger.query.get(access, "goal.input:binding-feed")!;
    assert.equal(edge.actor_id, "original-user");
    assert.equal(edge.recorded_at, "2026-09-01T10:00:00Z");
    assert.deepEqual(edge.target, { module: "plugins", plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", object_type: "feed_item", id: "item-a", version: null, scope: access.scope }, "C6: a Feed item is a plugin object in the ledger");
    // A Feed item can move to another Goal or be deleted without changing the confirmed source receipt.
    ledger.commands.put(access, { key: "feed.goal:item-a", type: "feed.goal", source: edge.target,
      target: { ...edge.source, id: "goal-other" }, cause: "feed.link_goal" });
    ledger.commands.remove(access, "feed.goal:item-a", "feed.item_deleted");
    assert.deepEqual(inputs.list(), [feedReceipt]);
    db.close();
    db = bound(openTestSqlite(path));
    createContextLedgerSchema(db);
    ledger = createContextLedger(db, { authorize: () => true });
    inputs = new GoalInputBindings(db, ledger);
    assert.deepEqual(inputs.list(), [feedReceipt]);
    assert.equal(ledger.query.history(access, "goal.input:binding-feed").length, 1);
    ledger.commands.remove(access, "goal.input:binding-feed", "test.missing_source");
    assert.throws(() => inputs.list(), { code: "goals.goal.input_source_missing", text_key: "common.error.invalid" });
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Source registration rolls back ledger writes and receipt changes on failure", () => {
  const db = bound(openTestSqlite(":memory:"));
  try {
    seedGoal(db);
    createContextLedgerSchema(db);
    const ledger = createContextLedger(db, { authorize: () => true });
    const access = { actor_id: "reader", scope: { kind: "personal" as const, id: "project-a" } };
    let fail = true;
    const failingLedger = { query: ledger.query, commands: { ...ledger.commands,
      put: (...args: Parameters<typeof ledger.commands.put>) => {
        const result = ledger.commands.put(...args);
        if (fail) throw new Error("source write failed");
        return result;
      },
    } };
    const inputs = new GoalInputBindings(db, failingLedger);
    assert.throws(() => inputs.register(feedReceipt), /source write failed/);
    assert.deepEqual(ledger.query.list(access), []);
    assert.deepEqual(inputs.list(), []);
    fail = false;
    inputs.register(feedReceipt);
    fail = true;
    assert.throws(() => inputs.register({ ...feedReceipt, binding_id: "failed-new" }), /source write failed/);
    assert.deepEqual(ledger.query.history(access, "goal.input:failed-new"), []);
    assert.deepEqual(inputs.list(), [feedReceipt]);
    fail = false;
    inputs.register({ ...feedReceipt, binding_id: "new" });
    assert.equal(inputs.list().length, 2);
    assert.throws(() => inputs.register({ ...feedReceipt, source_ref: "feed-item:replacement" }), /UNIQUE constraint/);
    assert.equal(ledger.query.get(access, "goal.input:binding-feed")?.target.id, "item-a");
    assert.equal(ledger.query.history(access, "goal.input:binding-feed").length, 1);
    assert.equal(inputs.list()[0]?.source_ref, "feed-item:item-a");
  } finally { db.close(); }
});
