import { treeErrors } from "./goal-tree-errors.js";
import type { GoalsQueryApi, GoalsPlanningApi, PlanningGraphIssue } from "./contract/goals.js";
import type { GoalTreeProposalRecord, GoalTreeProposalItemRecord, GoalTreeProposalDecideInput, GoalTreeProposalDecisionAuthority } from "./contract/governance-collaboration.js";
import type { GoalTreeQueryApplication } from "./goal-tree-query.js";
import type { GoalTreeInputReader } from "./goal-tree-inputs.js";
import type { GoalTreeDecisionNormalizer } from "./goal-tree-decision-inputs.js";
import type { GoalTreeMaterializationConflicts } from "./goal-tree-materialization-conflicts.js";

/** Validate the exact user decision against current owner facts before any materialization. */
export class GoalTreeDecisionPlan {
  constructor(private readonly ports: {
    goals: { query: Pick<GoalsQueryApi, "getGoal" | "snapshot">; planning: Pick<GoalsPlanningApi, "proposalGraphIssues"> };
    query: GoalTreeQueryApplication; inputs: GoalTreeInputReader; normalizer: GoalTreeDecisionNormalizer;
    conflicts: GoalTreeMaterializationConflicts;
  }) {}
  abortWholeConfirmation(
    item: GoalTreeProposalItemRecord,
    conflict: Record<string, unknown>,
  ): never {
    throw treeErrors["goals.goal_tree_proposal.whole_confirmation_conflict"](`Cannot apply proposal item ${item.item_id} during whole confirmation`, { key: "goals.error.proposal-conflict" }, {
        item_id: item.item_id,
        original_code: conflict.code ?? null,
        conflict,
        next_action: "check_and_revise",
      });
  }

  prepare(input: GoalTreeProposalDecideInput, proposal: GoalTreeProposalRecord, authority: GoalTreeProposalDecisionAuthority) {
    const wholeConfirmation = input.confirm_all_pending === true;
    let decisions = this.ports.normalizer.normalizeDecisions(input.decisions, input.reason);
    if (wholeConfirmation) {
      if (decisions.length > 0) {
        throw treeErrors["goals.goal_tree_proposal.whole_confirmation_mixed"]("Whole proposal confirmation includes item decisions", { key: "goals.error.proposal-confirmation-mixed" });
      }
      if (proposal.state !== "pending") {
        throw treeErrors["goals.goal_tree_proposal.whole_confirmation_requires_pristine_proposal"]("Whole confirmation requires a pending proposal", { key: "goals.error.proposal-partly-applied" }, {
            proposal_id: proposal.proposal_id,
            state: proposal.state,
            next_action: "create_revision_from_current_tree",
          });
      }
      if (
        authority.whole_confirmation_prompted !== true ||
        (authority.authority_source === "runtime_dialogue" &&
          authority.prompted_proposal_id !== proposal.proposal_id)
      ) {
        throw treeErrors["goals.goal_tree_proposal.whole_confirmation_ambiguous"]("Whole confirmation is not bound to the prompted proposal", { key: "goals.error.proposal-confirmation-ambiguous" }, {
            proposal_id: proposal.proposal_id,
            whole_confirmation_prompted: authority.whole_confirmation_prompted === true,
            prompted_proposal_id: authority.prompted_proposal_id ?? null,
            next_action: "bind_confirmation_to_exact_proposal_or_decide_items",
          });
      }
      const existingConflict = proposal.items.find((item) => item.state === "conflict");
      if (existingConflict) {
        this.abortWholeConfirmation(existingConflict, existingConflict.conflict ?? {
          code: "goals.goal_tree_proposal.item_conflict",
          message: "Proposal item conflicts with current facts",
        });
      }
      const sharedReason = (input.reason ?? "").trim();
      decisions = proposal.items
        .filter((item) => item.state === "pending")
        .map((item) => ({ item_id: item.item_id, decision: "confirm" as const, reason: sharedReason, revised_item: null }));
    }
    if (decisions.length === 0) {
      throw treeErrors["goals.goal_tree_proposal.decisions_required"]("No proposal items selected for decision", { key: "goals.error.proposal-decision-required" });
    }

    const itemsById = new Map(proposal.items.map((item) => [item.item_id, item]));
    for (const decision of decisions) {
      const item = itemsById.get(decision.item_id);
      if (!item) {
        throw treeErrors["goals.goal_tree_proposal.decision_item_not_found"]("Decision item not found in proposal", { key: "goals.error.proposal-item-missing" });
      }
      if (item.state !== "pending" && item.state !== "conflict") {
        throw treeErrors["goals.goal_tree_proposal.decision_item_closed"]("Proposal item already decided", { key: "goals.error.proposal-item-closed" });
      }
    }

    const planningIssues = this.ports.goals.planning.proposalGraphIssues(
      input.project_id,
      decisions
        .filter((decision) => decision.decision === "confirm")
        .map((decision) => itemsById.get(decision.item_id)!),
    );
    const planningConflicts = new Map<string, PlanningGraphIssue>();
    for (const issue of planningIssues) {
      for (const item of itemsById.values()) {
        if (issue.relation_ids.some((relationId) => relationId.startsWith(`proposal:${item.item_id}:`))) {
          planningConflicts.set(item.item_id, issue);
        }
      }
    }

    return { decisions, itemsById, planningConflicts };
  }
}
