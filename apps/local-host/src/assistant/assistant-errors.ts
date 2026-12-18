import type { DelegationRefusal } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionErrorText, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

/** Assistant's existing business refusals; uncoded internal failures use the SDK's common internal error instead. */
export const assistantErrors = defineErrorCodes("assistant", {
  not_found: "not_found", expired: "not_found", scope: "forbidden", action_revoked: "forbidden",
  conflict: "conflict", pending_request: "conflict", busy: "conflict", stale: "conflict", state: "conflict", needs_check: "conflict",
  invalid: "invalid", authority: "invalid", empty_reply: "invalid", limit: "invalid", unsupported: "invalid", failed: "invalid",
  character_unavailable: "invalid", executor_unavailable: "invalid", runtime_busy: "invalid",
  setting_conflict: "conflict", setting_invalid: "invalid", cancelled: "cancelled",
}, {
  // A request that may already be accepted is checked before anything is sent again.
  pending_request: "check_result", needs_check: "check_result",
});

export const reaskBusy = () => assistantErrors.state("An input or round is in progress", { key: "workbench.assistant.error.reask-later" });

/** The control was handed to the owner. Only the original receipt can settle the request. */
export function pendingSubtaskReceipt(cause: unknown, message = "Check the original subtask request before continuing."): ActionError {
  const failure = assistantErrors.pending_request(message, { key: "workbench.subtask-conversation.unknown" });
  failure.cause = cause;
  return failure;
}

/** Only a refusal from the question or execution owner frees a submitted request for another attempt. */
export function controlRefused(error: unknown): boolean {
  if (!(error instanceof ActionError)) return false;
  if (error.code === "agent.answer_invalid" || error.code === "agent.pending_not_open") return true;
  const refused = error.details as { answer_accepted?: boolean; control_accepted?: boolean } | undefined;
  return error.code === "assistant.state" && (refused?.answer_accepted === false || refused?.control_accepted === false);
}

export const originalDecisionRequired = () => assistantErrors.scope(
  "A personal decision must be confirmed in the original project.",
  { key: "workbench.assistant.error.confirm-in-project" },
);

// Business callers retain the original error code. Only the reason and configured limit
// are needed to choose a registered explanation when a delegation tool is refused.
export function delegationError(code: keyof typeof assistantErrors, reason: DelegationRefusal, message: string, text: ActionErrorText, limit?: number) {
  return assistantErrors[code](message, text, { reason, ...(limit !== undefined ? { limit } : {}) });
}

/**
 * `read()`, or null when what it reads is not there (`assistant.not_found`: deleted, or never this person's). Any other failure,
 * such as a store that cannot be read, is thrown: it is not a deletion (BL-810).
 */
export function whenThere<T>(read: () => T): T | null {
  try { return read(); } catch (error) {
    if (error instanceof ActionError && error.code === "assistant.not_found") return null;
    throw error;
  }
}
