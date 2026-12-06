import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalTreeProposalRecord } from "./contract/governance-collaboration.js";
import { goalRelationLabel } from "./relation-presentation.js";
import { findGoalView, type GoalsProposalView, type GoalsProposalUiPrimitives } from "./proposal-ui-model.js";

export function createGoalsProposalPresentation(readText: GoalsProposalUiPrimitives["translate"]) {
function proposedGoalName(
  value: unknown,
  view: GoalsProposalView,
  proposal?: GoalTreeProposalRecord,
): string {
  const goalId = String(value ?? "");
  if (!goalId) return uiText.text("goals.proposal-presentation.unspecified-goal");
  const proposed = proposal?.items
    .filter((item) => item.kind === "goal")
    .map((item) => item.payload)
    .find((goal) => String(goal.goal_id ?? "") === goalId);
  if (proposed?.title) return String(proposed.title);
  return findGoalView(view, goalId)?.goal.title ?? goalId;
}

function goalTreeRelationPayloads(payload: Record<string, unknown>): Record<string, unknown>[] {
  // A stored relation item may carry several relations; new items carry one.
  const nested = payload.relations ?? payload.relation;
  const values = Array.isArray(nested) ? nested : nested == null ? [payload] : [nested];
  const proposedGoal = payload;
  const goalId = String(proposedGoal.goal_id ?? "").trim();
  return values
    .filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value))
    .map((relation) => ({
      ...relation,
      from_goal_id: relation.from_goal_id === "$new_goal" ? goalId : relation.from_goal_id,
      to_goal_id: relation.to_goal_id === "$new_goal" ? goalId : relation.to_goal_id,
    }));
}

function goalTreeProposalItemCopy(
  item: GoalTreeProposalRecord["items"][number],
  view: GoalsProposalView,
  proposal: GoalTreeProposalRecord,
): { title: string; detail: string; facts: string[] } {
  const payload = item.payload;
  // What the assistant left out is said, not hidden (BP goals proposal provenance).
  const unstated = [
    ...(item.reason.trim() ? [] : [uiText.text("goals.proposal-presentation.no-reason")]),
    ...(item.source_refs.length ? [] : [uiText.text("goals.proposal-presentation.no-source")]),
  ];
  const operation = item.operation === "create" ? uiText.text("goals.proposal-presentation.add") : uiText.text("goals.proposal-presentation.stop-using");
  if (item.kind === "goal") {
    const goal = payload;
    const title = String(goal.title ?? proposedGoalName(goal.goal_id, view));
    const outcome = String(goal.outcome ?? "").trim();
    const why = String(goal.why ?? "").trim();
    return {
      title: readText("goals.proposal-presentation.operation-goal-title", { operation, title }),
      detail: outcome || item.reason,
      facts: [
        ...(why ? [uiText.text("goals.proposal-presentation.why-why", { why })] : []),
        ...(outcome ? [uiText.text("goals.proposal-presentation.outcome-outcome", { outcome })] : []),
        ...unstated,
      ],
    };
  }
  const relations = goalTreeRelationPayloads(payload);
  const facts = relations.map((relation) => {
    const from = proposedGoalName(relation.from_goal_id, view, proposal);
    const to = proposedGoalName(relation.to_goal_id, view, proposal);
    const relationLabel = goalRelationLabel(String(relation.type ?? ""), "out") ?? uiText.text("goals.proposal-presentation.create-relation");
    return readText("goals.proposal-presentation.from-relation-to", { from, relation: relationLabel, to });
  });
  return {
    title: uiText.text("goals.proposal-presentation.operation-count-goal-relationships", { operation, count: facts.length || 1 }),
    detail: item.reason,
    facts: [...facts, ...unstated],
  };
}
return { proposedGoalName, goalTreeRelationPayloads, goalTreeProposalItemCopy };
}
