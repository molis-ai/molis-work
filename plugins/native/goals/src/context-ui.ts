import type { GoalRecord, GoalInputBindingRecord } from "./contract/goals.js";
import type { GoalsTreeItem, GoalsTreeView } from "./tree-ui.js";
import { t as uiText, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { findGoalTreeItem as findGoalView, goalWorkSatisfied, partOfChildViews, displayedPassedCriterionIds } from "./tree-ui.js";
import { sortGoalTreeItems as sortGoals } from "./tree-ui.js";

export interface GoalsContextItem extends GoalsTreeItem {
  goal: GoalsTreeItem["goal"] & Pick<GoalRecord, "outcome" | "why" | "business_logic" | "priority" | "definition_state" | "decomposition_state" | "in_scope" | "out_of_scope" | "constraints" | "required_inputs" | "promised_outputs" | "acceptance_criteria" | "decomposition_review">;
  input_bindings: Array<Pick<GoalInputBindingRecord, "input_name" | "source_ref" | "state" | "reason" | "snapshot_digest">>;
}
export type GoalsContextView = GoalsTreeView<GoalsContextItem>;
export interface GoalsContextUiPrimitives {
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  currentLocale(): string;
  icon(name: "check" | "chevron-down" | "chevron-right" | "completed" | "x" | "plus" | "risk" | "arrow" | "impact" | "settings" | "book"): string;
  subsectionHeading(iconName: "clipboard" | "link" | "check" | "folder", title: string, description?: string): string;
  explainWorkState(state: GoalsTreeItem["status"]): { label: string; meaning: string; nextAction: string };
  explainParentCompletion(goal: Pick<GoalRecord, "definition_state" | "decomposition_state" | "decomposition_review" | "fulfillment_state">, completedChildren: number, totalChildren: number): { label: string; meaning: string; tone: "progress" };
}

export function createGoalContextCoverageRenderer(primitives: GoalsContextUiPrimitives) {
  const { escapeHtml, icon, subsectionHeading, explainWorkState, explainParentCompletion } = primitives;
function renderChildProgress(item: GoalsContextItem, view: GoalsContextView): string {
  const children = sortGoals(partOfChildViews(item.goal.goal_id, view));
  if (!children.length) return "";
  const done = children.filter(goalWorkSatisfied).length;
  const completion = explainParentCompletion(item.goal, done, children.length);
  return `<div class="child-progress child-progress--${completion.tone}"><header><div><h3>${uiText("goals.context-coverage-ui.child-goal-progress")}</h3><p class="child-progress-rule"><strong>${escapeHtml(completion.label)}</strong><span>${escapeHtml(completion.meaning)}</span></p></div><strong>${done}/${children.length}</strong></header><ul>${children.map((child) => {
    const explanation = explainWorkState(child.status);
    return `<li><a href="/goals/${encodeURIComponent(child.goal.goal_id)}"><span><strong>${escapeHtml(child.goal.title)}</strong><small>${escapeHtml(explanation.nextAction)}</small></span><em>${escapeHtml(explanation.label)}</em>${icon("chevron-right")}</a></li>`;
  }).join("")}</ul></div>`;
}

function renderContractCoverage(item: GoalsContextItem, view: GoalsContextView): string {
  const goal = item.goal;
  const satisfaction = goalWorkSatisfied(item)
    ? `<p class="contract-scope-status">${renderStateRing({ state: "done" })}<strong>${uiText("goals.context-coverage-ui.goal-has-closed-against-its-own-current-agreement")}</strong><span>${uiText("goals.context-coverage-ui.only-means-current-goal-s-own-agreement-satisfied")}</span></p>`
    : "";
  const ownCoverage = goal.decomposition_state !== "closed_compound"
    ? ""
    : goal.decomposition_review?.contract_coverage == null
      ? `<p class="empty-row">${uiText("goals.context-coverage-ui.no-parent-child-contract-coverage-was-recorded-historical")}</p>`
      : `<div class="contract-coverage-group"><h4>${uiText("goals.context-coverage-ui.historical-parent-child-contract-coverage")}</h4>${[
          ...goal.decomposition_review.contract_coverage.promised_outputs.map((entry) =>
            `<article><strong>${escapeHtml(entry.parent_promised_output)}</strong><small>${escapeHtml(uiText.text(entry.status === "complete" ? "goals.context-coverage-ui.fully-covered" : entry.status === "partial" ? "goals.context-coverage-ui.partially-covered" : entry.status === "integration_required" ? "goals.context-coverage-ui.parent-integration-required" : "goals.context-coverage-ui.uncovered"))}</small><p>${escapeHtml(entry.reason)}</p><ul>${entry.child_outputs.map((reference) => `<li><button type="button" data-select-goal="${escapeHtml(reference.goal_id)}">${escapeHtml(reference.promised_output)}</button></li>`).join("")}</ul></article>`,
          ),
          ...goal.decomposition_review.contract_coverage.acceptance_criteria.map((entry) =>
            `<article><strong>${escapeHtml(entry.parent_criterion_id)}</strong><small>${escapeHtml(uiText.text(entry.status === "complete" ? "goals.context-coverage-ui.fully-covered" : entry.status === "partial" ? "goals.context-coverage-ui.partially-covered" : entry.status === "integration_required" ? "goals.context-coverage-ui.parent-integration-required" : "goals.context-coverage-ui.uncovered"))}</small><p>${escapeHtml(entry.reason)}</p><ul>${entry.child_criteria.map((reference) => `<li><button type="button" data-select-goal="${escapeHtml(reference.goal_id)}">${escapeHtml(reference.criterion_id)}</button></li>`).join("")}</ul></article>`,
          ),
        ].join("")}</div>`;
  const parents = view.snapshot.relations
    .filter((relation) => relation.state === "active" && relation.type === "part_of" && relation.from_goal_id === goal.goal_id)
    .map((relation) => findGoalView(view, relation.to_goal_id))
    .filter((parent): parent is GoalsContextItem => parent != null);
  const parentContributions = parents.length === 0
    ? ""
    : `<div class="contract-coverage-group"><h4>${uiText("goals.context-coverage-ui.historical-contribution-parent-goal")}</h4>${parents.map((parent) => {
        const coverage = parent.goal.decomposition_review?.contract_coverage;
        if (!coverage) {
          return `<article><strong>${escapeHtml(parent.goal.title)}</strong><p>${uiText("goals.context-coverage-ui.historical-parent-goal-has-no-recorded-contract-coverage")}</p></article>`;
        }
        const outputs = coverage.promised_outputs.filter((entry) =>
          entry.child_outputs.some((reference) => reference.goal_id === goal.goal_id),
        );
        const criteria = coverage.acceptance_criteria.filter((entry) =>
          entry.child_criteria.some((reference) => reference.goal_id === goal.goal_id),
        );
        return `<article><strong><button type="button" data-select-goal="${escapeHtml(parent.goal.goal_id)}">${escapeHtml(parent.goal.title)}</button></strong><ul>${[
          ...outputs.map((entry) => `<li>${escapeHtml(entry.parent_promised_output)} · ${escapeHtml(uiText.text(entry.status === "complete" ? "goals.context-coverage-ui.fully-covered" : "goals.context-coverage-ui.gaps-remain"))}</li>`),
          ...criteria.map((entry) => `<li>${escapeHtml(entry.parent_criterion_id)} · ${escapeHtml(uiText.text(entry.status === "complete" ? "goals.context-coverage-ui.fully-covered" : "goals.context-coverage-ui.gaps-remain"))}</li>`),
        ].join("")}</ul></article>`;
      }).join("")}</div>`;
  if (!satisfaction && !ownCoverage && !parentContributions) return "";
  return `<div class="document-subsection contract-coverage-summary">${subsectionHeading("link", "goals.context-coverage-ui.historical-contract-coverage", "goals.context-coverage-ui.historical-contract-coverage-hint")}${satisfaction}${ownCoverage}${parentContributions}</div>`;
}


  return { renderChildProgress, renderContractCoverage };
}

export function createGoalContextRecordsRenderer(primitives: GoalsContextUiPrimitives) {
  const { escapeHtml } = primitives;
  function renderAcceptanceSummary(item: GoalsContextItem): string {
    if (!item.goal.acceptance_criteria.length) {
      return `<p class="empty-row empty-row--warning">${uiText("goals.context-records-ui.definition-done-missing-add-criteria-that-can-be")}</p>`;
    }
    const passedCriteria = new Set(displayedPassedCriterionIds(item));
    return `<ul class="check-list check-list--human">${item.goal.acceptance_criteria.map((criterion) => {
      const passed = passedCriteria.has(criterion.criterion_id);
      return `<li><span>${renderStateRing({ state: passed ? "done" : "idle" })}</span><span><strong>${escapeHtml(criterion.statement)}</strong><small>${uiText("goals.context-records-ui.passes-when", { condition: criterion.pass_condition })}</small></span></li>`;
    }).join("")}</ul>`;
  }
  return { renderAcceptanceSummary };
}

export function createContextRenderer(primitives: GoalsContextUiPrimitives) {
  const { renderAcceptanceSummary } = createGoalContextRecordsRenderer(primitives);
  const { renderChildProgress, renderContractCoverage } = createGoalContextCoverageRenderer(primitives);
  return { renderAcceptanceSummary, renderChildProgress, renderContractCoverage };
}
