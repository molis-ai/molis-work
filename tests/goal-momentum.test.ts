import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGoalMomentumGraph,
  type GoalMomentumGoalInput,
  type GoalMomentumRelationInput,
  type GoalsMomentumItem,
} from "@molis-ai/molis-work-plugin-goals";
import { goalMomentumInput } from "@molis-ai/molis-work-plugin-goals/page";

function goal(
  goalId: string,
  overrides: Partial<GoalMomentumGoalInput> = {},
): GoalMomentumGoalInput {
  return {
    goal_id: goalId,
    title: goalId,
    status: "execution_pending",
    work_state: "execution_pending",
    display_status: "continue",
    priority: 0,
    created_at: "2026-07-01T00:00:00.000Z",
    updated_at: "2026-07-01T00:00:00.000Z",
    completed: false,
    reasons: [],
    events: [],
    ...overrides,
  };
}

function relation(
  relationId: string,
  fromGoalId: string,
  toGoalId: string,
  type: "depends_on" | "part_of" = "depends_on",
): GoalMomentumRelationInput {
  return {
    relation_id: relationId,
    from_goal_id: fromGoalId,
    to_goal_id: toGoalId,
    type,
    state: "active",
    reason: `${fromGoalId} ${type} ${toGoalId}`,
  };
}

test("momentum topology reverses stored depends_on into provider-to-consumer layers", () => {
  const view = buildGoalMomentumGraph(
    [goal("SHIP"), goal("API"), goal("SCHEMA"), goal("COPY")],
    [
      relation("ship-api", "SHIP", "API"),
      relation("api-schema", "API", "SCHEMA"),
      { ...relation("inactive", "COPY", "SCHEMA"), state: "inactive" },
      { ...relation("semantic", "COPY", "API"), type: "supports" },
    ],
    "SHIP",
  );
  assert.deepEqual(
    view.edges.map((edge) => [edge.provider_goal_id, edge.consumer_goal_id]),
    [["API", "SHIP"], ["SCHEMA", "API"]],
  );
  const nodes = new Map(view.nodes.map((node) => [node.goal_id, node]));
  assert.equal(nodes.get("SCHEMA")?.level, 0);
  assert.equal(nodes.get("API")?.level, 1);
  assert.equal(nodes.get("SHIP")?.level, 2);
  assert.equal(nodes.get("COPY")?.level, 0);
  assert.equal(view.selected_goal_id, "SHIP");
});

test("momentum topology keeps multi-provider DAG structure", () => {
  const view = buildGoalMomentumGraph(
    [goal("FOUNDATION"), goal("AUTH"), goal("API"), goal("APP"), goal("LAUNCH")],
    [
      relation("auth-foundation", "AUTH", "FOUNDATION"),
      relation("api-foundation", "API", "FOUNDATION"),
      relation("app-auth", "APP", "AUTH"),
      relation("app-api", "APP", "API"),
      relation("launch-app", "LAUNCH", "APP"),
    ],
  );
  const nodes = new Map(view.nodes.map((node) => [node.goal_id, node]));
  assert.deepEqual(nodes.get("APP")?.provider_goal_ids, ["API", "AUTH"]);
  assert.equal(nodes.get("APP")?.level, 2);
});

test("momentum topology aligns adjacent dependency rows instead of preserving crossing title order", () => {
  const goals = [goal("A"), goal("B"), goal("X"), goal("Y")];
  const relations = [
    relation("x-b", "X", "B"),
    relation("y-a", "Y", "A"),
  ];
  const first = buildGoalMomentumGraph(goals, relations);
  const second = buildGoalMomentumGraph(goals, relations);
  const rows = new Map(first.nodes.map((node) => [node.goal_id, node.row]));

  assert.ok(rows.get("A")! < rows.get("B")!);
  assert.ok(rows.get("Y")! < rows.get("X")!);
  assert.deepEqual(
    second.nodes.map((node) => [node.goal_id, node.row]),
    first.nodes.map((node) => [node.goal_id, node.row]),
  );
});

test("sparse levels share absolute rows with their dependency neighbors", () => {
  const view = buildGoalMomentumGraph(
    [goal("A"), goal("B"), goal("C"), goal("D"), goal("X")],
    [relation("x-c", "X", "C")],
  );
  const rows = new Map(view.nodes.map((node) => [node.goal_id, node.row]));

  assert.equal(rows.get("X"), rows.get("C"));
  assert.equal(new Set([rows.get("A"), rows.get("B"), rows.get("C"), rows.get("D")]).size, 4);
});

test("part_of becomes deterministic group bands rather than topology edges", () => {
  const view = buildGoalMomentumGraph(
    [goal("PROGRAM"), goal("WORK"), goal("LEAF"), goal("SOLO")],
    [
      relation("work-program", "WORK", "PROGRAM", "part_of"),
      relation("leaf-work", "LEAF", "WORK", "part_of"),
      relation("leaf-program-duplicate", "LEAF", "PROGRAM", "part_of"),
      relation("work-solo", "WORK", "SOLO", "depends_on"),
    ],
  );
  assert.deepEqual(view.edges.map((edge) => edge.relation_id), ["work-solo"]);
  assert.equal(view.nodes.find((node) => node.goal_id === "LEAF")?.group_id, "PROGRAM");
  assert.equal(view.nodes.find((node) => node.goal_id === "WORK")?.group_id, "PROGRAM");
  assert.equal(view.nodes.find((node) => node.goal_id === "SOLO")?.group_id, "__standalone__");
  assert.deepEqual(view.integrity.multi_parent_goal_ids, ["LEAF"]);
  assert.ok(view.groups.some((group) => group.root_goal_id === "PROGRAM" && group.goal_count === 3));
});

test("dependency cycles and dangling relations remain visible with integrity diagnostics", () => {
  const view = buildGoalMomentumGraph(
    [goal("A"), goal("B"), goal("C")],
    [
      relation("a-b", "A", "B"),
      relation("b-a", "B", "A"),
      relation("c-missing", "C", "MISSING"),
    ],
    "missing-selection",
  );
  assert.deepEqual(view.integrity.dependency_cycle_goal_ids, ["A", "B"]);
  assert.deepEqual(view.integrity.dangling_relation_ids, ["c-missing"]);
  assert.equal(view.nodes.length, 3);
  assert.equal(view.selected_goal_id, "A");
});

test("goalMomentumInput propagates satisfied and archived completion into buildGoalMomentumGraph", () => {
  const item = (goal_id: string, fulfillment_state: "unmet" | "satisfied", status: GoalsMomentumItem["status"] = "execution_pending"): GoalsMomentumItem => ({
    goal: { goal_id, title: goal_id, priority: 0, created_at: "2026-07-01T00:00:00.000Z", updated_at: "2026-07-01T00:00:00.000Z", fulfillment_state, acceptance_criteria: [] },
    status,
    work_state: status,
    display_status: fulfillment_state === "satisfied" ? "completed" : "continue",
    relations: [],
    reasons: [],
    events: [],
  });
  const graph = buildGoalMomentumGraph([
    goalMomentumInput(item("OPEN", "unmet")),
    goalMomentumInput(item("DONE", "satisfied", "satisfied")),
    goalMomentumInput(item("ARCHIVED", "unmet", "archived")),
  ], []);
  const byId = new Map(graph.nodes.map((node) => [node.goal_id, node]));
  assert.equal(byId.get("OPEN")?.completed, false);
  assert.equal(byId.get("DONE")?.completed, true);
  assert.equal(byId.get("ARCHIVED")?.completed, true);
});
