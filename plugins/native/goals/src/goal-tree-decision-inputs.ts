import { treeErrors, type TreeErrorCode } from "./goal-tree-errors.js";
import type { GoalTreeProposalDecisionAuthority, GoalTreeProposalItemDecisionInput, GovernanceProvenanceApi } from "./contract/governance-collaboration.js";
import { GoalTreeProposalNormalizer, type NormalizedGoalTreeProposalItem } from "./proposal-normalizer.js";

export interface NormalizedGoalTreeProposalDecision {
  item_id: string;
  decision: GoalTreeProposalItemDecisionInput["decision"];
  reason: string;
  revised_item: NormalizedGoalTreeProposalItem | null;
}

/** Trusted decision wire validation; no decision or owner facts are written. */
export class GoalTreeDecisionNormalizer {
  private readonly items: GoalTreeProposalNormalizer;
  constructor(provenance: GovernanceProvenanceApi) {
    this.items = new GoalTreeProposalNormalizer(provenance);
  }
  private requiredText(value: string, code: TreeErrorCode, message: string): string {
    const text = value.trim();
    if (!text) throw treeErrors[code](message, { key: "common.error.invalid" });
    return text;
  }
  normalizeAuthority(
    authority: GoalTreeProposalDecisionAuthority,
  ): GoalTreeProposalDecisionAuthority {
    if (!authority || authority.actor_kind !== "user") {
      throw treeErrors["goals.goal_tree_proposal.user_authority_required"]("Decision lacks verified user authority", { key: "goals.error.decision-person-only" });
    }
    if (![
      "runtime_dialogue",
      "web",
      "management",
    ].includes(authority.authority_source)) {
      throw treeErrors["goals.goal_tree_proposal.authority_source_invalid"]("Unrecognized proposal decision source", { key: "common.error.invalid" });
    }
    return {
      actor_id: this.requiredText(
        authority.actor_id,
        "goals.goal_tree_proposal.user_actor_required",
        "Missing user ID for proposal decision",
      ),
      actor_kind: "user",
      authority_source: authority.authority_source,
      conversation_ref: this.requiredText(
        authority.conversation_ref,
        "goals.goal_tree_proposal.conversation_ref_required",
        "Missing conversation reference for proposal decision",
      ),
      message_ref: this.requiredText(
        authority.message_ref,
        "goals.goal_tree_proposal.message_ref_required",
        "Missing message reference for proposal decision",
      ),
      whole_confirmation_prompted: authority.whole_confirmation_prompted === true,
      prompted_proposal_id: authority.prompted_proposal_id == null
        ? undefined
        : this.requiredText(
          authority.prompted_proposal_id,
          "goals.goal_tree_proposal.prompted_proposal_id_required",
          "Missing prompted proposal ID for whole confirmation",
        ),
    };
  }

  normalizeDecisions(
    decisions: GoalTreeProposalItemDecisionInput[] | undefined,
    fallbackReason: string | undefined,
  ): NormalizedGoalTreeProposalDecision[] {
    const ids = new Set<string>();
    return (decisions ?? []).map((decision, index) => {
      const itemId = this.requiredText(
        decision.item_id,
        "goals.goal_tree_proposal.decision_item_required",
        `Decision ${index + 1} lacks an item ID`,
      );
      if (ids.has(itemId)) {
        throw treeErrors["goals.goal_tree_proposal.decision_item_duplicate"]("Repeated decision on the same proposal item", { key: "goals.error.decision-item-duplicate" });
      }
      ids.add(itemId);
      // A reason is optional on each item decision (BP goals proposal decision reason optional).
      const reasonText = (decision.reason || fallbackReason || "").trim();
      const revisedItem = decision.revised_item
        ? this.items
          .normalizeGoalTreeProposalItems([decision.revised_item])[0] ?? null
        : null;
      if (decision.decision === "revise" && !revisedItem) {
        throw treeErrors["goals.goal_tree_proposal.revision_item_required"]("Revision lacks the replacement item", { key: "goals.error.revision-item-required" });
      }
      if (decision.decision !== "revise" && revisedItem) {
        throw treeErrors["goals.goal_tree_proposal.revision_item_unexpected"]("Only revision decisions accept a replacement item", { key: "goals.error.revision-item-unexpected" });
      }
      return {
        item_id: itemId,
        decision: decision.decision,
        reason: reasonText,
        revised_item: revisedItem,
      };
    });
  }
}
