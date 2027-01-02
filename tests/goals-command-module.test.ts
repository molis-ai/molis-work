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
import { GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { main as runPublicCli } from "../apps/desktop/launchers/cli/main.js";
import { pluginLegalSql } from "./fixtures/plugin-legal-sql.js";
import { GoalProjectApplication, boardSnapshot, goalsQueryOf } from "./fixtures/goal-application.js";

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

function v1Fixture(start = "2026-08-15T00:00:00.000Z") {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-v1-"));
  let now = new Date(start);
  const store = new LocalProjectDatabase(join(directory, "molis-work.db"));
  const coordinator = new GoalProjectApplication(store, () => now);
  coordinator.initializeBoard({
    project_id: "board-1",
    actor_id: "user-1",
    idempotency_key: "board-create",
  });
  return {
    directory,
    store,
    coordinator,
    setNow(value: string) {
      now = new Date(value);
    },
    close() {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function createLeafGoal(coordinator: GoalProjectApplication, goalId: string, priority = 0) {
  return coordinator.goals.commands.createGoal(
    "board-1",
    {
      goal_id: goalId,
      title: `完成 ${goalId}`,
      outcome: `${goalId} 有可检查的完成结果`,
      why: "让下一步可以安全继续",
      business_logic: "先完成这一小段工作并证明结果，再允许依赖它的工作开始。",
      promised_outputs: [`${goalId} 有可检查的完成结果`],
      definition_state: "accepted",
      decomposition_state: "closed_leaf",
      priority,
      acceptance_criteria: [
        {
          criterion_id: `${goalId}-criterion`,
          statement: "目标结果存在",
          decision_method: "automated_check",
          pass_condition: "检查命令退出码为 0",
          required_evidence: ["test"],
        },
      ],
    },
    { actor_id: "user-1", idempotency_key: `create-${goalId}` },
  );
}

test("public CLI exposes install, service, uninstall, and Molis Work V1; the V3 import and demo command are gone", async () => {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  try {
    assert.equal(await runPublicCli(["--help"]), 0);
    assert.match(logs.join("\n"), /molis-work v1 <operation>/);
    assert.match(logs.join("\n"), /molis-work service/);
    assert.doesNotMatch(logs.join("\n"), /molis-work demo/);
    assert.match(logs.join("\n"), /molis-work uninstall/);
    assert.doesNotMatch(logs.join("\n"), /import-v3/);
    assert.doesNotMatch(logs.join("\n"), /profiles|strategy|coverage|handoff|replay/);
    assert.equal(await runPublicCli(["profiles"]), 1);
    assert.equal(await runPublicCli(["demo"]), 1);
    assert.match(errors.join("\n"), /可用：install, service <operation>, uninstall, plugin <operation>, home <snapshot\|restore\|originals>, server <operation>, v1 <operation>。/);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test("BP goals archive any state: an unfinished Goal archives too, and restoration preserves completion facts", () => {
  const fx = v1Fixture();
  const { store, coordinator, setNow } = fx;
  try {
    createLeafGoal(coordinator, "archive-target");
    createLeafGoal(coordinator, "archive-unfinished");
    const unfinished = coordinator.goals.lifecycle.setArchived(
      "board-1",
      { goal_id: "archive-unfinished", archived: true, reason: "先收起来" },
      { actor_id: "user-1", idempotency_key: "archive-unmet" },
    );
    assert.ok(unfinished.goal.archived_at);
    assert.notEqual(unfinished.goal.fulfillment_state, "satisfied");

    coordinator.setActiveGoal(
      "board-1",
      { goal_id: "archive-target", reason: "验证归档当前 Goal" },
      { actor_id: "user-1", idempotency_key: "archive-active" },
    );
    store.db
      .prepare("UPDATE goals SET fulfillment_state = 'satisfied' WHERE goal_id = ?")
      .run("archive-target");
    setNow("2026-08-15T01:00:00.000Z");
    const archived = coordinator.goals.lifecycle.setArchived(
      "board-1",
      { goal_id: "archive-target", archived: true, reason: "用户手动归档" },
      { actor_id: "user-1", idempotency_key: "archive-target" },
    );
    assert.equal(archived.goal.archived_at, "2026-08-15T01:00:00.000Z");
    assert.equal(archived.goal.archived_by, "user-1");
    assert.equal(archived.goal.fulfillment_state, "satisfied");
    assert.equal(archived.goal.acceptance_criteria.length, 1);
    assert.equal(archived.active_goal_cleared, true);
    assert.equal(boardSnapshot(store, "board-1").board.active_goal_id, null);
    assert.ok(goalsQueryOf(store).getGoal("board-1", "archive-target")?.archived_at);

    setNow("2026-08-15T02:00:00.000Z");
    const restored = coordinator.goals.lifecycle.setArchived(
      "board-1",
      { goal_id: "archive-target", archived: false, reason: "用户恢复归档" },
      { actor_id: "user-1", idempotency_key: "restore-target" },
    );
    assert.equal(restored.goal.archived_at, null);
    assert.equal(restored.goal.archived_by, null);
    assert.equal(restored.goal.fulfillment_state, "satisfied");
    const archiveEvents = store.db
      .prepare("SELECT type FROM events WHERE object_id = ? AND type IN (?, ?) ORDER BY seq")
      .all("archive-target", `${GOALS_PLUGIN_ID}:goal.archived`, `${GOALS_PLUGIN_ID}:goal.restored`) as Array<{ type: string }>;
    assert.deepEqual(archiveEvents.map((event) => event.type), [`${GOALS_PLUGIN_ID}:goal.archived`, `${GOALS_PLUGIN_ID}:goal.restored`]);
  } finally {
    fx.close();
  }
});

test("Goal trash preserves history, deactivates only active relations, and restores the same Goal", () => {
  const fx = v1Fixture();
  const { store, coordinator } = fx;
  try {
    createLeafGoal(coordinator, "trash-target");
    createLeafGoal(coordinator, "trash-peer");
    createLeafGoal(coordinator, "trash-inactive-peer");
    const activeRelation = coordinator.goals.commands.addRelation(
      "board-1",
      {
        from_goal_id: "trash-target",
        to_goal_id: "trash-peer",
        type: "extends",
        reason: "目标完成后会扩展关联能力",
      },
      { actor_id: "user-1", idempotency_key: "trash-active-relation" },
    ).relation_id;
    const inactiveRelation = coordinator.goals.commands.addRelation(
      "board-1",
      {
        from_goal_id: "trash-target",
        to_goal_id: "trash-inactive-peer",
        type: "mitigates",
        reason: "历史上曾用于缓解关联风险",
      },
      { actor_id: "user-1", idempotency_key: "trash-inactive-relation" },
    ).relation_id;
    coordinator.goals.commands.deactivateRelation(
      "board-1",
      { relation_id: inactiveRelation, reason: "该缓解关系此前已经不再适用" },
      { actor_id: "user-1", idempotency_key: "trash-inactive-relation-deactivate" },
    );

    coordinator.setActiveGoal(
      "board-1",
      { goal_id: "trash-target", reason: "验证回收站清除当前 Goal" },
      { actor_id: "user-1", idempotency_key: "trash-history-active-goal" },
    );

    const trashed = coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-target", trashed: true, reason: "用户暂时移入回收站" },
      { actor_id: "user-1", idempotency_key: "trash-target" },
    );
    assert.equal(trashed.status, "trashed");
    assert.equal(trashed.active_goal_cleared, true);
    assert.deepEqual(trashed.deactivated_relation_ids, [activeRelation]);
    assert.equal(trashed.goal.trashed_by, "user-1");
    assert.equal(boardSnapshot(store, "board-1").board.active_goal_id, null);
    assert.deepEqual(coordinator.listTrashedGoals("board-1").map((goal) => goal.goal_id), ["trash-target"]);

    const afterTrash = boardSnapshot(store, "board-1");
    assert.ok(afterTrash.goals.some((goal) => goal.goal_id === "trash-target" && goal.trashed_at));
    assert.equal(afterTrash.relations.find((item) => item.relation_id === activeRelation)?.state, "inactive");
    assert.equal(afterTrash.relations.find((item) => item.relation_id === inactiveRelation)?.state, "inactive");
    assert.ok(
      afterTrash.goals.find((goal) => goal.goal_id === "trash-target")?.acceptance_criteria.length,
    );
    assert.ok(goalsQueryOf(store).getGoal("board-1", "trash-target")?.trashed_at);
    assert.equal(coordinator.listTrashedGoals("board-1").some((item) => item.goal_id === "trash-target"), true);
    assert.throws(
      () =>
        coordinator.goals.commands.addRelation(
          "board-1",
          {
            from_goal_id: "trash-peer",
            to_goal_id: "trash-target",
            type: "extends",
            reason: "回收站 Goal 不得获得新的 active Relation",
          },
          { actor_id: "user-1", idempotency_key: "trash-new-relation-denied" },
        ),
      (error) => error instanceof ActionError && error.code === "goals.goal.trashed",
    );

    const repeatedTrash = coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-target", trashed: true, reason: "重复删除不产生副作用" },
      { actor_id: "user-1", idempotency_key: "trash-target-repeat" },
    );
    assert.equal(repeatedTrash.status, "already_trashed");
    const restored = coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-target", trashed: false, reason: "用户恢复原 Goal" },
      { actor_id: "user-1", idempotency_key: "restore-target" },
    );
    assert.equal(restored.status, "restored");
    assert.deepEqual(restored.restored_relation_ids, [activeRelation]);
    assert.deepEqual(restored.pending_relation_ids, []);
    assert.equal(restored.goal.trashed_at, null);
    const afterRestore = boardSnapshot(store, "board-1");
    assert.equal(afterRestore.relations.find((item) => item.relation_id === activeRelation)?.state, "active");
    assert.equal(afterRestore.relations.find((item) => item.relation_id === inactiveRelation)?.state, "inactive");
    assert.equal(coordinator.listTrashedGoals("board-1").length, 0);
    assert.deepEqual(
      (store.db
        .prepare("SELECT type FROM events WHERE object_id = ? AND type IN (?, ?) ORDER BY seq")
        .all("trash-target", `${GOALS_PLUGIN_ID}:goal.trashed`, `${GOALS_PLUGIN_ID}:goal.restored_from_trash`) as Array<{ type: string }>)
        .map((row) => row.type),
      [`${GOALS_PLUGIN_ID}:goal.trashed`, `${GOALS_PLUGIN_ID}:goal.restored_from_trash`],
    );
    assert.equal(
      coordinator.goals.lifecycle.setTrashed(
        "board-1",
        { goal_id: "trash-target", trashed: false, reason: "重复恢复不产生副作用" },
        { actor_id: "user-1", idempotency_key: "restore-target-repeat" },
      ).status,
      "already_active",
    );
  } finally {
    fx.close();
  }
});

test("a Relation waits safely until both independently trashed endpoints are restored", () => {
  const fx = v1Fixture();
  const { store, coordinator } = fx;
  try {
    createLeafGoal(coordinator, "trash-left");
    createLeafGoal(coordinator, "trash-right");
    const relationId = coordinator.goals.commands.addRelation(
      "board-1",
      {
        from_goal_id: "trash-left",
        to_goal_id: "trash-right",
        type: "extends",
        reason: "两个 Goal 恢复后才应恢复关系",
      },
      { actor_id: "user-1", idempotency_key: "trash-two-endpoints-relation" },
    ).relation_id;
    coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-left", trashed: true, reason: "先删除左侧 Goal" },
      { actor_id: "user-1", idempotency_key: "trash-left" },
    );
    coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-right", trashed: true, reason: "再删除右侧 Goal" },
      { actor_id: "user-1", idempotency_key: "trash-right" },
    );
    const leftRestored = coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-left", trashed: false, reason: "右侧仍在回收站，关系保持停用" },
      { actor_id: "user-1", idempotency_key: "restore-left" },
    );
    assert.deepEqual(leftRestored.restored_relation_ids, []);
    assert.deepEqual(leftRestored.pending_relation_ids, [relationId]);
    assert.equal(boardSnapshot(store, "board-1").relations.find((item) => item.relation_id === relationId)?.state, "inactive");
    const rightRestored = coordinator.goals.lifecycle.setTrashed(
      "board-1",
      { goal_id: "trash-right", trashed: false, reason: "两端都恢复后才恢复关系" },
      { actor_id: "user-1", idempotency_key: "restore-right" },
    );
    assert.deepEqual(rightRestored.restored_relation_ids, [relationId]);
    assert.equal(boardSnapshot(store, "board-1").relations.find((item) => item.relation_id === relationId)?.state, "active");
  } finally {
    fx.close();
  }
});
