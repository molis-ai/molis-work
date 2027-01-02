import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalTreeProposalRecord } from "./contract/governance-collaboration.js";
import { goalRelationLabel } from "./view-models.js";

type ReadTitle = (id: string) => string | undefined;

export function proposalGoalName(value: unknown, proposal: GoalTreeProposalRecord | undefined, readTitle: ReadTitle): string {
  const goalId = String(value ?? "");
  if (!goalId) return uiText.text("goals.proposal-presentation.unspecified-goal");
  const proposed = proposal?.items.find(item => item.kind === "goal" && item.payload.goal_id === goalId);
  return proposed?.payload.title ? String(proposed.payload.title) : readTitle(goalId) ?? goalId;
}

/** Use the same endpoints and direction on the proposal page and the approval card. */
export function proposalRelationChange(
  item: GoalTreeProposalRecord["items"][number], proposal: GoalTreeProposalRecord, readTitle: ReadTitle, subjectGoalId?: string,
): string {
  const relation = item.payload;
  // A missing relationship can still be returned for revision. Only its ID is known in that case.
  if (item.operation === "deactivate" && relation.relation_id && !relation.from_goal_id) {
    return uiText.text("common.punctuation.label-value", { label: uiText.text("goals.relation-ui.remove"), value: String(relation.relation_id) });
  }
  const fromGoalId = String(relation.from_goal_id ?? "");
  const from = proposalGoalName(fromGoalId, proposal, readTitle);
  const to = proposalGoalName(relation.to_goal_id, proposal, readTitle);
  const type = String(relation.type ?? "");
  if (item.operation === "deactivate") {
    if (type === "part_of") return uiText.text("goals.proposal-ui.remove-parent", { child: from, parent: to });
    if (type === "depends_on") return uiText.text("goals.proposal-ui.remove-dependency", { goal: from, dependency: to });
    return uiText.text("goals.proposal-ui.remove-relationship", { from, to });
  }
  if (type === "part_of") {
    if (subjectGoalId && fromGoalId === subjectGoalId) {
      return uiText.text("goals.proposal-ui.becomes-child-parent", { parent: to });
    }
    return uiText.text("goals.proposal-ui.goal-child-becomes-child-parent", { child: from, parent: to });
  }
  if (type === "depends_on") {
    if (subjectGoalId && fromGoalId === subjectGoalId) {
      return uiText.text("goals.proposal-ui.waits-dependency-finish-first", { dependency: to });
    }
    return uiText.text("goals.proposal-ui.goal-goal-waits-dependency-finish-first", { goal: from, dependency: to });
  }
  const relationLabel = goalRelationLabel(type, "out") ?? uiText.text("goals.proposal-ui.create-relation");
  return uiText.text("goals.proposal-ui.goal-get-relation-relationship", { from, to, relation: relationLabel });
}
