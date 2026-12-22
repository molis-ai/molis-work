import { treeErrors } from "./goal-tree-submission.js";
import type { GoalsCommandApi, GoalsQueryApi, CreateGoalIntentInput, CreateGoalIntentResult, GoalsPlanningApi } from "./contract/goals.js";
import type { GoalTreeProposalItemRecord, ProposalAffectedObject, GovernanceDecisionApi } from "./contract/governance-collaboration.js";
import { GoalTreeInputReader } from "./goal-tree-submission.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { sentTextOwner, textArgs, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import { goalTreeMaterializationGroups } from "./goal-tree-submission.js";

/** Convert confirmed proposal payloads; Goals retains rules, events and persistence. */
export function createGoalTreeFactMaterializer(goals: { commands: Pick<GoalsCommandApi, "applyConfirmedRelations">; query: Pick<GoalsQueryApi, "getGoal"> }, inputs: GoalTreeInputReader, createIntent: (input: CreateGoalIntentInput, options?: { hangRequirements?: boolean }) => CreateGoalIntentResult) {
  return {
    materializeGoalTreeRelations(projectId: string, item: GoalTreeProposalItemRecord, actorId: string, reasonText: string, at: string): ProposalAffectedObject[] {
    return goals.commands.applyConfirmedRelations({
      project_id: projectId, actor_id: actorId, reason: reasonText, at, source_item_id: item.item_id,
      relations: inputs.goalTreeRelationEntries(item).map(raw => inputs.normalizeGoalTreeRelation(item, raw)),
    }).map(relation => ({ object_type: "relation", object_id: relation.relation_id }));
  },
    materializeGoalTreeGoal(projectId: string, item: GoalTreeProposalItemRecord, actorId: string, _reasonText: string, _at: string, options?: { preview?: boolean }): ProposalAffectedObject {
    if (item.kind !== "goal" || item.operation !== "create") {
      throw treeErrors["goals.goal_tree_proposal.item_operation_invalid"]("A proposal may only create new goals", { key: "goals.error.proposal-new-goals-only" });
    }
    const goal = inputs.goalTreeGoalInput(item);
    const goalId = inputs.goalTreeTargetGoalId(item, goal);
    const payload = inputs.goalTreePayloadRecord(item.payload, "Goal item");
    const requirements = Array.isArray(payload.requirements)
      ? payload.requirements.map((requirement) => {
          const value = inputs.goalTreePayloadRecord(requirement, "Goal requirement");
          return {
            requirement_id: value.requirement_id == null ? undefined : String(value.requirement_id),
            statement: String(value.statement ?? ""),
            human_decision_required: value.human_decision_required === true,
          };
        })
      : undefined;
    createIntent({
      project_id: projectId,
      goal_id: goalId,
      title: String(payload.title ?? goal.title),
      outcome: payload.outcome == null ? undefined : String(payload.outcome),
      why: payload.why == null ? undefined : String(payload.why),
      business_logic: payload.business_logic == null ? undefined : String(payload.business_logic),
      priority: typeof payload.priority === "number" ? payload.priority : undefined,
      requirements,
      actor_id: actorId,
      idempotency_key: `tree-goal:${item.item_id}`,
      source_kind: "tree",
    }, { hangRequirements: !options?.preview });
    return { object_type: "goal", object_id: goalId };
  },
  };
}
export type GoalTreeFactMaterializer = ReturnType<typeof createGoalTreeFactMaterializer>;

const owner = sentTextOwner(GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX)!;
/** A preview or decision can be reopened in another language. Keep just the refusal and its owned words. */
export function goalTreeConflict(code: string, key: string, args?: ActionError["text_args"]) {
  return { code, message_text: tryOwnedTextRef({ key, ...(args ? { args: textArgs(args) } : {}) }, owner) };
}

/** Proposal reference checks combine owner queries; they do not write or simulate changes. */
export function createGoalTreeMaterializationConflicts(goals: {
    query: Pick<GoalsQueryApi, "hasGoalIdentity" | "getGoal" | "listRelations">;
    planning: Pick<GoalsPlanningApi, "wouldCreatePartOfCycle">;
  }, _governance: unknown, inputs: GoalTreeInputReader) {
  return {
    read(projectId: string, item: GoalTreeProposalItemRecord): Record<string, unknown> | null {
    const onBoard = (goalId: string) => goals.query.getGoal(projectId, goalId);
    if (item.kind === "goal") {
      const payload = inputs.goalTreePayloadRecord(item.payload, "Goal item");
      const goalId = String(payload.goal_id ?? "").trim();
      if (!goalId) return goalTreeConflict("goals.goal_tree_proposal.goal_id_required", "common.error.invalid");
      const existing = onBoard(goalId);
      if (existing) return { ...goalTreeConflict("goals.goal_tree_proposal.goal_exists", "goals.error.goal.exists"), objects: [{ object_type: "goal", object_id: goalId }] };
      if (goals.query.hasGoalIdentity(goalId)) {
        return { ...goalTreeConflict("goals.goal_tree_proposal.cross_board", "goals.error.goal.other-project"), objects: [{ object_type: "goal", object_id: goalId }] };
      }
      return null;
    }
    const relation = inputs.goalTreePayloadRecord(item.payload, "Relation item");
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
      if (!existing && goals.query.hasGoalIdentity(goalId)) {
        return { ...goalTreeConflict("goals.goal_tree_proposal.cross_board", "goals.error.goal.other-project"), objects: [{ object_type: "goal", object_id: goalId }] };
      }
    }
    const type = String(relation.type ?? "").trim();
    if (item.operation !== "deactivate" && type === "part_of" && fromId && toId && goals.planning.wouldCreatePartOfCycle(projectId, fromId, toId)) {
      return { ...goalTreeConflict("goals.goal_tree_proposal.part_of_cycle", "goals.error.hierarchy-cycle"), goal_ids: [fromId, toId] };
    }
    return null;
  },
  };
}
export type GoalTreeMaterializationConflicts = ReturnType<typeof createGoalTreeMaterializationConflicts>;

/** Preview and confirmation consume the same materializers; preview never commits their changes. */
export function createGoalTreeMaterializationApplication(ports: {
    goals: Pick<GoalsQueryApi, "getGoal">;
    transactions: Pick<GovernanceDecisionApi, "previewMaterialization" | "previewMaterializationItem">;
    facts: GoalTreeFactMaterializer;
    conflicts: GoalTreeMaterializationConflicts;
  }) {
  const self = {
    preflight(projectId: string, items: GoalTreeProposalItemRecord[], actorId: string, at: string): Map<string, Record<string, unknown>> {
    const conflicts = new Map<string, Record<string, unknown>>();
    const groups = goalTreeMaterializationGroups(items);
    return ports.transactions.previewMaterialization(() => {
      for (const group of groups) {
        for (const item of group) {
          try {
            ports.transactions.previewMaterializationItem(() => {
              const conflict = ports.conflicts.read(projectId, item);
              if (conflict) {
                conflicts.set(item.item_id, conflict);
                return { keep: false, value: undefined };
              }
              self.materialize(projectId, item, actorId, "Goal Tree 提案只读预检", at, { preview: true });
              return { keep: true, value: undefined };
            });
          } catch (error) {
            if (!(error instanceof ActionError)) throw error;
            conflicts.set(item.item_id, { ...error.details, ...goalTreeConflict(error.code, error.text_key ?? "common.error.invalid", error.text_args) });
          }
        }
      }
      return conflicts;
    });
  },
    materialize(projectId: string, item: GoalTreeProposalItemRecord, actorId: string, reason: string, at: string, options?: { preview?: boolean }): ProposalAffectedObject[] {
    if (item.kind === "goal") return [ports.facts.materializeGoalTreeGoal(projectId, item, actorId, reason, at, options)];
    return ports.facts.materializeGoalTreeRelations(projectId, item, actorId, reason, at);
  },
  };
  return self;
}
export type GoalTreeMaterializationApplication = ReturnType<typeof createGoalTreeMaterializationApplication>;
