import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { GoalRecord, GoalRelationRecord } from "./contract/goals.js";

/** A relation only identifies the other end. The project resolves a published peer or shows it as unavailable. */
export function goalLinks(id: string, relations: GoalRelationRecord[]) {
  return relations.filter(edge => edge.state === "active").map(edge =>
    ({ kind: "goal", id: edge.from_goal_id === id ? edge.to_goal_id : edge.from_goal_id }));
}

/** Keep the definition and the words of each requirement. Bindings, decisions and evidence belong to the original. */
export function publishedGoal(goal: GoalRecord, acceptance: AcceptanceView, relations: GoalRelationRecord[]) {
  const { title, outcome, why, business_logic, priority, in_scope, out_of_scope, constraints, required_inputs, promised_outputs } = goal;
  return { title, outcome, why, business_logic, priority,
    definition: { in_scope, out_of_scope, constraints, required_inputs, promised_outputs,
      acceptance_criteria: goal.acceptance_criteria.map(({ statement, decision_method, pass_condition, required_evidence }) =>
        ({ statement, decision_method, pass_condition, required_evidence })) },
    requirements: acceptance.requirements.map(({ statement, requires_person }) => ({ statement, human_decision_required: requires_person })),
    links: goalLinks(goal.goal_id, relations) };
}

export const goalPublication = definePublishedKind<ReturnType<typeof publishedGoal>>({
  kind: "goal", artifact_type_id: "goals.goal", title: "目标", title_text: { key: "goals.goal.artifact" },
  read: ["goals:read"], write: ["goals:write"],
});
