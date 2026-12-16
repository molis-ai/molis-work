import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const decisionErrors = defineErrorCodes("goals.event_decision", {
  conclusion_required: "invalid",
  runtime_dialogue_not_user: "invalid",
  untrusted_actor: "invalid",
});

export const requestErrors = defineErrorCodes("goals.request", {
  idempotency_key_reused: "invalid",
});

export const treeErrors = defineErrorCodes("goals.goal_tree_proposal", {
  confidence_invalid: "invalid",
  not_found: "invalid",
  user_confirmation_required: "invalid",
});

export const governanceErrors = defineErrorCodes("goals.governance", {
  transition_invalid: "invalid",
});

export const proposalErrors = {
  "goals.goal_tree_proposal.confidence_invalid": treeErrors.confidence_invalid,
  "goals.goal_tree_proposal.user_confirmation_required": treeErrors.user_confirmation_required,
} as const;

/** Submission reports the first issue and keeps all the field paths in details. */
export function proposalIssueText(code: string, index: number) {
  if (code === "goals.goal_tree_proposal.confidence_invalid") return { key: "goals.error.proposal-confidence", args: { number: index + 1 } };
  if (code === "goals.goal_tree_proposal.user_confirmation_required") return { key: "goals.error.proposal-confirmation-required", args: { number: index + 1 } };
  return { key: "common.error.invalid" };
}
