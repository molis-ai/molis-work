import assert from "node:assert/strict";
import { goalsRenderers, testGoalUi as test } from "./goals-page-mount.js";
import { type GoalsContextItem, type GoalsContextView } from "@molis-ai/molis-work-plugin-goals";
import type { GoalRelationRecord } from "@molis-ai/molis-work-plugin-goals/contract";
import { currentLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { createGoalStateExplainer } from "@molis-ai/molis-work-plugin-goals";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
const { explainWorkState, explainParentCompletion } = createGoalStateExplainer(t.text);

const escapeHtml = (v: unknown) => String(v ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const renderer = goalsRenderers.context({ translate: t.text, escapeHtml, icon, currentLocale, explainWorkState, explainParentCompletion,
  subsectionHeading: (_icon, title, description = "") => "<header>" + escapeHtml(t.text(title)) + escapeHtml(t.text(description)) + "</header>" });
const item = (id: string): GoalsContextItem => ({
  goal: { goal_id: id, title: '用户 "<title>', priority: 1, created_at: "2026-09-05", fulfillment_state: "unmet",
    definition_state: "draft", decomposition_state: "abstract", decomposition_review: null,
    outcome: "", why: "", business_logic: "", in_scope: [], out_of_scope: [], constraints: [], required_inputs: [], promised_outputs: [],
    acceptance_criteria: [] },
  status: "execution_pending", display_status: "continue", relations: [], input_bindings: [],
});
const relation = (id: string, type: GoalRelationRecord["type"], from: string, to: string): GoalRelationRecord => ({
  relation_id: id, project_id: "board", type, from_goal_id: from, to_goal_id: to, state: "active", reason: 'Reason "<x>',
  created_by: "user", created_at: "2026-09-05", deactivated_at: null });
const view = (goals: GoalsContextItem[], relations: GoalRelationRecord[] = []): GoalsContextView =>
  ({ goals, archived_goals: [], trashed_goals: [], snapshot: { relations } });

test("RING-07 HumanReview summary keeps statements and pass conditions without becoming a second completion owner", () => {
  const value = item("criteria");
  value.goal.acceptance_criteria = [
    { goal_id: "criteria", criterion_id: "c1", statement: 'Measured "<x>', decision_method: "measurement", pass_condition: "At least 90", target: { value: 90 }, required_evidence: ["report", "check"] },
    { goal_id: "criteria", criterion_id: "c2", statement: "Object target", decision_method: "inspection", pass_condition: "Verified", target: { min: 1, max: 3 }, required_evidence: [] },
  ];
  const summary = renderer.renderAcceptanceSummary(value);
  assert.equal((summary.match(/data-mw-state="done"/g) ?? []).length, 0, "an open Goal has met none of its criteria yet");
  assert.equal((summary.match(/data-mw-state="idle"/g) ?? []).length, 2);
  value.goal.fulfillment_state = "satisfied";
  assert.equal((renderer.renderAcceptanceSummary(value).match(/data-mw-state="done"/g) ?? []).length, 2, "a satisfied Goal has met all of them");
  assert.match(summary, /Measured &quot;&lt;x&gt;/);
  assert.match(summary, /通过条件：At least 90/);
  assert.doesNotMatch(summary, /criterion_id|decision_method|required_evidence|report、check/);
  assert.ok(renderer.renderAcceptanceSummary(item("empty")).includes(t("goals.context-records-ui.definition-done-missing-add-criteria-that-can-be")));
});

test("context distinguishes local satisfaction, historical parent coverage and child direction", () => {
  const parent = item("parent"), child = item("child");
  parent.goal.definition_state = "accepted"; parent.goal.decomposition_state = "closed_compound";
  child.goal.fulfillment_state = "satisfied"; child.display_status = "completed"; child.status = "satisfied";
  parent.goal.decomposition_review = { status: "complete", coverage: [], open_goal_ids: [], next_step: "",
    contract_coverage: { promised_outputs: [{ parent_promised_output: "Full product", status: "partial", child_outputs: [{ goal_id: "child", promised_output: "One slice" }], reason: "Integration remains" }], acceptance_criteria: [] } };
  const relations = [relation("part", "part_of", "child", "parent"), relation("dep", "depends_on", "parent", "missing")];
  parent.relations = relations; child.relations = relations;
  const model = view([parent, child], relations);
  const coverage = renderer.renderContractCoverage(parent, model);
  assert.match(coverage, /部分覆盖/);
  assert.ok(coverage.includes(t("goals.context-coverage-ui.historical-parent-child-contract-coverage")));
  const progress = renderer.renderChildProgress(parent, model);
  assert.ok(progress.includes(t.text("goals.goal-state-explanation.done-total-child-goals-complete-each-goal-closes", { done: 1, total: 1 })));
  assert.match(progress, /href="\/goals\/child"/);
  const childHtml = renderer.renderContractCoverage(child, model);
  assert.ok(childHtml.includes(t.text("goals.context-coverage-ui.only-means-current-goal-s-own-agreement-satisfied")));
  assert.match(childHtml, /Full product · 还有缺口/);
  parent.goal.decomposition_review = null;
  assert.ok(renderer.renderContractCoverage(parent, model).includes(t("goals.context-coverage-ui.no-parent-child-contract-coverage-was-recorded-historical")));
});
