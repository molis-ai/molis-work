import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { goalsModuleExports as goalsPackage } from "./fixtures/goals-modules.js";
import {
  GoalsModule,
  validatePlanningProposalGraph,
} from "./fixtures/goals-modules.js";

import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { pluginLegalSql } from "./fixtures/plugin-legal-sql.js";
import { GoalProjectApplication } from "./fixtures/goal-application.js";

function acceptedGoal(goalId: string, title: string, outcome: string) {
  return {
    goal_id: goalId,
    title,
    outcome,
    why: "验证公开模块边界",
    business_logic: "当前写入只保留 Goal、关系和指导。",
    definition_state: "accepted" as const,
    decomposition_state: "closed_leaf" as const,
    acceptance_criteria: [{
      criterion_id: `${goalId}-result`,
      statement: "结果存在",
      decision_method: "inspection" as const,
      pass_condition: "可以检查",
    }],
  };
}

test("Goals public Command API owns Goal, relation, and Guidance writes", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-goals-module-"));
  const store = new LocalProjectDatabase(join(directory, "molis-work.sqlite"));
  try {
    new GoalProjectApplication(store).initializeBoard({
      project_id: "board-module",
      actor_id: "user-1",
      idempotency_key: "initialize",
    });
    const goals = new GoalsModule(pluginLegalSql(store).db, store, {});
    // W5-08-MOD-03/04: only public business services are available and own the writes below.
    assert.equal("GoalsRepository" in goalsPackage, false);
    assert.equal("repository" in goals, false);

    const parent = goals.commands.createGoal("board-module", acceptedGoal("goal-parent", "父 Goal", "父结果"), {
      actor_id: "user-1",
      idempotency_key: "create-parent",
    });
    assert.equal(parent.goal.goal_id, "goal-parent");

    goals.commands.createGoal("board-module", acceptedGoal("goal-child", "子 Goal", "子结果"), {
      actor_id: "user-1",
      idempotency_key: "create-child",
    });

    const relation = goals.commands.addRelation("board-module", {
      from_goal_id: "goal-child",
      to_goal_id: "goal-parent",
      type: "part_of",
      reason: "子 Goal 组成父结果",
    }, { actor_id: "user-1", idempotency_key: "add-relation" });
    assert.match(relation.relation_id, /^relation-/u);

    const replay = goals.commands.createGoal("board-module", acceptedGoal("goal-parent", "父 Goal", "父结果"), {
      actor_id: "user-1",
      idempotency_key: "create-parent",
    });
    assert.equal(replay.replayed, true);

    assert.throws(
      () => goals.commands.addRelation("board-module", {
        from_goal_id: "goal-child",
        to_goal_id: "goal-parent",
        type: "part_of",
        reason: "重复关系",
      }, { actor_id: "user-1", idempotency_key: "duplicate-relation" }),
      (error: unknown) => {
        // I3-01: the common error preserves the owner's rejection and HTTP classification.
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "goals.relation.already_exists");
        assert.equal(error.text_key, "goals.error.relation.already-exists");
        assert.equal(error.kind, "conflict");
        assert.equal(actionHttpStatus(error), 409);
        assert.equal(Object.hasOwn(error, "details"), false);
        return true;
      },
    );

    const eventsBeforeHook = (store.db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number } | undefined)?.count;
    const relationsBeforeHook = (store.db.prepare("SELECT COUNT(*) AS count FROM goal_relations").get() as { count: number } | undefined)?.count;
    const diagnostic = "Relation graph rejected the change";
    for (const [code, status, key] of [["actions.conflict", 409, "common.error.conflict"], ["actions.forbidden", 403, "common.error.forbidden"]] as const) {
      const guarded = new GoalsModule(pluginLegalSql(store).db, store, { validateRelationGraph: () => ({ code, message: diagnostic }) });
      // I3-02: a public graph hook still accepts platform codes without an owner-kind override.
      assert.throws(() => guarded.commands.addRelation("board-module", {
        from_goal_id: "goal-parent", to_goal_id: "goal-child", type: "part_of", reason: "被图校验拒绝",
      }, { actor_id: "user-1", idempotency_key: `hook-${code}` }), (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, code);
        assert.equal(error.message, diagnostic);
        assert.equal(error.text_key, key);
        assert.equal(actionHttpStatus(error), status);
        return true;
      });
    }
    assert.equal((store.db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number } | undefined)?.count, eventsBeforeHook);
    assert.equal((store.db.prepare("SELECT COUNT(*) AS count FROM goal_relations").get() as { count: number } | undefined)?.count, relationsBeforeHook);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Goals public Lifecycle API owns archive and trash", () => {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-goals-lifecycle-"));
  const store = new LocalProjectDatabase(join(directory, "molis-work.sqlite"));
  try {
    const goals = new GoalsModule(pluginLegalSql(store).db, store, {});
    const initialize = { project_id: "board-lifecycle", actor_id: "user-1", idempotency_key: "initialize" };
    writeProjectRoot(store.db, "board-lifecycle", "2026-10-20T00:00:00.000Z");
    store.db.exec(`CREATE TRIGGER reject_board_event BEFORE INSERT ON events
      WHEN NEW.type = 'board.created' BEGIN SELECT RAISE(ABORT, 'board event unavailable'); END`);
    assert.throws(() => goals.commands.initializeBoard(initialize), /board event unavailable/u);
    assert.equal(goals.query.getBoard("board-lifecycle"), null, "a failed event rolls back Board creation too");
    store.db.exec("DROP TRIGGER reject_board_event");
    const initialized = goals.commands.initializeBoard(initialize);
    assert.equal(initialized.replayed, false);
    assert.deepEqual(goals.commands.initializeBoard(initialize), { ...initialized, replayed: true });
    assert.equal(goals.query.getBoard("board-lifecycle")?.project_id, "board-lifecycle");
    assert.equal((store.db.prepare("SELECT COUNT(*) AS count FROM events WHERE project_id = ? AND type = 'board.created'")
      .get("board-lifecycle") as { count: number } | undefined)?.count, 1, "retry does not duplicate the Board event");
    goals.commands.createGoal("board-lifecycle", acceptedGoal("goal-lifecycle", "Lifecycle Goal", "生命周期迁移无损"), {
      actor_id: "user-1",
      idempotency_key: "create",
    });
    const active = goals.commands.setActiveGoal("board-lifecycle", { goal_id: "goal-lifecycle", reason: "验证当前目标归属" },
      { actor_id: "user-1", idempotency_key: "make-active" });
    assert.equal(active.active_goal_id, "goal-lifecycle");
    assert.equal(goals.query.getBoard("board-lifecycle")?.active_goal_id, "goal-lifecycle");
    store.db.prepare("UPDATE goals SET fulfillment_state = 'satisfied' WHERE goal_id = ?").run("goal-lifecycle");

    assert.equal(goals.lifecycle.setArchived("board-lifecycle", {
      goal_id: "goal-lifecycle",
      archived: true,
      reason: "验证归档",
    }, { actor_id: "user-1", idempotency_key: "archive" }).goal.archived_at != null, true);
    assert.equal(goals.query.getBoard("board-lifecycle")?.active_goal_id, null);
    assert.equal(goals.lifecycle.setArchived("board-lifecycle", {
      goal_id: "goal-lifecycle",
      archived: false,
      reason: "验证恢复",
    }, { actor_id: "user-1", idempotency_key: "unarchive" }).goal.archived_at, null);
    assert.equal(goals.lifecycle.setTrashed("board-lifecycle", {
      goal_id: "goal-lifecycle",
      trashed: true,
      reason: "验证回收站",
    }, { actor_id: "user-1", idempotency_key: "trash" }).status, "trashed");
    assert.equal(goals.lifecycle.setTrashed("board-lifecycle", {
      goal_id: "goal-lifecycle",
      trashed: false,
      reason: "验证原 Goal 恢复",
    }, { actor_id: "user-1", idempotency_key: "restore" }).status, "restored");
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("F-goals-05: validatePlanningProposalGraph applies both relation/deactivate payload shapes", () => {
  const currentGoals = [
    { goal_id: "A", trashed_at: null },
    { goal_id: "B", trashed_at: null },
  ];
  const currentRelations = [
    { relation_id: "rel-ab", from_goal_id: "A", to_goal_id: "B", type: "depends_on" as const, state: "active" as const },
  ];
  const reverseAdd = {
    item_id: "add-ba",
    kind: "relation" as const,
    operation: "create" as const,
    payload: { from_goal_id: "B", to_goal_id: "A", type: "depends_on", reason: "Reverse order" },
  };
  // Without deactivating A -> B, adding B -> A creates a cycle.
  assert.ok(validatePlanningProposalGraph(currentGoals, currentRelations, [reverseAdd]).length > 0);
  // Shape 1: { relation_id, reason } without from/to/type.
  assert.deepEqual(
    validatePlanningProposalGraph(currentGoals, currentRelations, [
      { item_id: "deact-by-id", kind: "relation", operation: "deactivate", payload: { relation_id: "rel-ab", reason: "Replace edge" } },
      reverseAdd,
    ]),
    [],
  );
  // Shape 2: { from_goal_id, to_goal_id, type } without relation_id.
  assert.deepEqual(
    validatePlanningProposalGraph(currentGoals, currentRelations, [
      { item_id: "deact-by-endpoints", kind: "relation", operation: "deactivate", payload: { from_goal_id: "A", to_goal_id: "B", type: "depends_on", reason: "Replace edge" } },
      reverseAdd,
    ]),
    [],
  );
});
