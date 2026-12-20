import { proposalErrors, decisionErrors, proposalIssueText } from "./errors.js";
import type {
  GovernanceProvenanceApi,
  GoalEventTrustedAuthority,
  GoalTreeProposalItemProvenanceInput, GoalTreeProposalItemRecord,
} from "../contract/governance-collaboration.js";

/** Confirmation provenance belongs to Governance; a locator is not automatically a Ledger edge. */
export class GovernanceProvenance implements GovernanceProvenanceApi {
  normalizeProposalSource(input: Pick<GoalTreeProposalItemProvenanceInput, "source_refs" | "reason" | "confidence" | "requires_user_confirmation">,
    index: number): Pick<GoalTreeProposalItemRecord, "source_refs" | "reason" | "confidence"> & { requires_user_confirmation: true } {
    const path = `items[${index}]`;
    const issues: Array<{ code: keyof typeof proposalErrors; path: string; message: string; expected: string }> = [];
    const add = (field: string, code: keyof typeof proposalErrors, message: string, expected: string) =>
      issues.push({ code, path: `${path}.${field}`, message, expected });
    const references = input.source_refs;
    const validReferences = Array.isArray(references) && references.every(ref => typeof ref === "string");
    const sourceRefs = validReferences ? [...new Set(references.map(ref => ref.trim()).filter(Boolean))].sort() : [];
    // An item without a source or a reason is still taken: asking the assistant to try again would pay for the answer twice. The empty
    // field is the mark; the proposal shows it as "未给来源" / "未给理由" next to the item (BP goals proposal provenance).
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
      add("confidence", "goals.goal_tree_proposal.confidence_invalid", `Item ${index + 1} confidence must be between 0 and 1`, "number between 0 and 1");
    }
    if (input.requires_user_confirmation !== undefined && input.requires_user_confirmation !== true) {
      add("requires_user_confirmation", "goals.goal_tree_proposal.user_confirmation_required",
        "Every Goal Tree proposal item must wait for user confirmation and cannot be materialized early", "omit or true");
    }
    if (issues.length) {
      const first = issues[0]!;
      throw proposalErrors[first.code](`Invalid proposal provenance at ${first.path}`, proposalIssueText(first.code, index), {
        path: first.path, issues,
        recovery: "Fix the listed fields and retry goals.tree.submit; a failed call does not create a proposal.",
      });
    }
    return { source_refs: sourceRefs, reason, confidence: input.confidence, requires_user_confirmation: true };
  }

  validateEventDecisionAuthority(authority: GoalEventTrustedAuthority): GoalEventTrustedAuthority {
    if (!authority || typeof authority !== "object") {
      throw decisionErrors.untrusted_actor("Decision lacks verified user authority", { key: "goals.error.decision-person-only" });
    }
    if (authority.actor_kind !== "user") {
      throw decisionErrors.untrusted_actor("Decision actor is not a user", { key: "goals.error.decision-person-only" });
    }
    if (authority.authority_source !== "web" && authority.authority_source !== "management") {
      throw decisionErrors.runtime_dialogue_not_user("A runtime transcript cannot authorize a decision", { key: "goals.error.decision-person-only" });
    }
    const actorId = authority.actor_id?.trim();
    const conversationRef = authority.conversation_ref?.trim();
    const messageRef = authority.message_ref?.trim();
    if (!actorId || !conversationRef || !messageRef) {
      throw decisionErrors.untrusted_actor("Decision lacks actor, conversation or message provenance", { key: "goals.error.decision-person-only" });
    }
    return {
      actor_id: actorId,
      actor_kind: "user",
      authority_source: authority.authority_source,
      conversation_ref: conversationRef,
      message_ref: messageRef,
    };
  }
}
