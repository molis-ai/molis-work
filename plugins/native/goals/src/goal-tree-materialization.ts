import type { GoalsQueryApi } from "./contract/goals.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { GovernanceDecisionApi, GoalTreeProposalItemRecord, ProposalAffectedObject } from "./contract/governance-collaboration.js";
import { GoalTreeFactMaterializer } from "./goal-tree-fact-materializer.js";
import { goalTreeConflict, type GoalTreeMaterializationConflicts } from "./goal-tree-materialization-conflicts.js";
import { goalTreeMaterializationGroups } from "./goal-tree-materialization-order.js";

/** Preview and confirmation consume the same materializers; preview never commits their changes. */
export class GoalTreeMaterializationApplication {
  constructor(private readonly ports: {
    goals: Pick<GoalsQueryApi, "getGoal">;
    transactions: Pick<GovernanceDecisionApi, "previewMaterialization" | "previewMaterializationItem">;
    facts: GoalTreeFactMaterializer;
    conflicts: GoalTreeMaterializationConflicts;
  }) {}

  preflight(projectId: string, items: GoalTreeProposalItemRecord[], actorId: string, at: string): Map<string, Record<string, unknown>> {
    const conflicts = new Map<string, Record<string, unknown>>();
    const groups = goalTreeMaterializationGroups(items);
    return this.ports.transactions.previewMaterialization(() => {
      for (const group of groups) {
        for (const item of group) {
          try {
            this.ports.transactions.previewMaterializationItem(() => {
              const conflict = this.ports.conflicts.read(projectId, item);
              if (conflict) {
                conflicts.set(item.item_id, conflict);
                return { keep: false, value: undefined };
              }
              this.materialize(projectId, item, actorId, "Goal Tree 提案只读预检", at, { preview: true });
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
  }

  materialize(projectId: string, item: GoalTreeProposalItemRecord, actorId: string, reason: string, at: string, options?: { preview?: boolean }): ProposalAffectedObject[] {
    if (item.kind === "goal") return [this.ports.facts.materializeGoalTreeGoal(projectId, item, actorId, reason, at, options)];
    return this.ports.facts.materializeGoalTreeRelations(projectId, item, actorId, reason, at);
  }
}
