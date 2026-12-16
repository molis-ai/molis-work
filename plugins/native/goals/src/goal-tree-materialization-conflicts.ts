import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { sentTextOwner, textArgs, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import type { GoalsQueryApi, GoalsPlanningApi } from "./contract/goals.js";
import type { GoalTreeProposalItemRecord } from "./contract/governance-collaboration.js";
import { GoalTreeInputReader } from "./goal-tree-inputs.js";

const owner = sentTextOwner(GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX)!;
/** A preview or decision can be reopened in another language. Keep just the refusal and its owned words. */
export function goalTreeConflict(code: string, key: string, args?: ActionError["text_args"]) {
  return { code, message_text: tryOwnedTextRef({ key, ...(args ? { args: textArgs(args) } : {}) }, owner) };
}

/** Proposal reference checks combine owner queries; they do not write or simulate changes. */
export class GoalTreeMaterializationConflicts {
  constructor(private readonly goals: {
    query: Pick<GoalsQueryApi, "hasGoalIdentity" | "getGoal" | "listRelations">;
    planning: Pick<GoalsPlanningApi, "wouldCreatePartOfCycle">;
  }, _governance: unknown,
    private readonly inputs: GoalTreeInputReader) {}

  read(
    projectId: string,
    item: GoalTreeProposalItemRecord,
  ): Record<string, unknown> | null {
    const onBoard = (goalId: string) => this.goals.query.getGoal(projectId, goalId);
    if (item.kind === "goal") {
      const payload = this.inputs.goalTreePayloadRecord(item.payload, "Goal item");
      const goalId = String(payload.goal_id ?? "").trim();
      if (!goalId) return goalTreeConflict("goals.goal_tree_proposal.goal_id_required", "common.error.invalid");
      const existing = onBoard(goalId);
      if (existing) return { ...goalTreeConflict("goals.goal_tree_proposal.goal_exists", "goals.error.goal.exists"), objects: [{ object_type: "goal", object_id: goalId }] };
      if (this.goals.query.hasGoalIdentity(goalId)) {
        return { ...goalTreeConflict("goals.goal_tree_proposal.cross_board", "goals.error.goal.other-project"), objects: [{ object_type: "goal", object_id: goalId }] };
      }
      return null;
    }
    const relation = this.inputs.goalTreePayloadRecord(item.payload, "Relation item");
    const fromId = String(relation.from_goal_id ?? "").trim();
    const toId = String(relation.to_goal_id ?? "").trim();
    for (const goalId of [fromId, toId].filter(Boolean)) {
      const existing = onBoard(goalId);
      if (existing?.trashed_at) {
        return { ...goalTreeConflict("goals.goal_tree_proposal.goal_trashed", "goals.error.goal.trashed"), objects: [{ object_type: "goal", object_id: goalId }] };
      }
      if (existing?.archived_at) {
        return { ...goalTreeConflict("goals.goal_tree_proposal.goal_archived", "goals.error.goal.archived"), objects: [{ object_type: "goal", object_id: goalId }] };
      }
      if (!existing && this.goals.query.hasGoalIdentity(goalId)) {
        return { ...goalTreeConflict("goals.goal_tree_proposal.cross_board", "goals.error.goal.other-project"), objects: [{ object_type: "goal", object_id: goalId }] };
      }
    }
    const type = String(relation.type ?? "").trim();
    if (item.operation !== "deactivate" && type === "part_of" && fromId && toId && this.goals.planning.wouldCreatePartOfCycle(projectId, fromId, toId)) {
      return { ...goalTreeConflict("goals.goal_tree_proposal.part_of_cycle", "goals.error.hierarchy-cycle"), goal_ids: [fromId, toId] };
    }
    return null;
  }
}
