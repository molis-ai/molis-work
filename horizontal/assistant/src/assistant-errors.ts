import type { DelegationRefusal } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, type ActionErrorText, defineErrorCodes, ACTION_ERROR_TEXT_KEYS, type ActionAvailability, isPlatformTextKey, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { MODEL_FAILURE_TEXT_KEYS, modelProviderCheckErrors } from "@molis-ai/molis-work-contracts/services/models";
import { copyPluginRefusalOrigin, isPluginRaised, refusingActivation, refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorBody, actionErrorKind, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { localizeActionErrorResponse, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantSavedText } from "@molis-ai/molis-work-contracts/services/assistant";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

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

/** What an outside service is waited for with is refused in the words of its own actions. */
export const serviceErrors = defineErrorCodes("service", { reauth_required: "forbidden", rate_limited: "rate_limited", upstream: "upstream" });

export const reaskBusy = () => assistantErrors.state("An input or round is in progress", { key: "workbench.assistant.error.reask-later" });

/** The control was handed to the owner. Only the original receipt can settle the request. */
export function pendingSubtaskReceipt(cause: unknown, message = "Check the original subtask request before continuing."): ActionError {
  const failure = assistantErrors.pending_request(message, { key: "common.conversation.unknown" });
  failure.cause = cause;
  return failure;
}

/** Only a refusal from the question or execution owner frees a submitted request for another attempt. */
export function controlRefused(error: unknown): boolean {
  if (!(error instanceof ActionError)) return false;
  if (error.code === "agent.answer_invalid" || error.code === "agent.pending_not_open" || error.code === "agent.message_closed") return true;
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

/** Keep the owner's refusal intact. Only the Assistant's own session and setup cases need a different code. */
export function assistantFailure(error: unknown): ActionError {
  const owned = isPluginRaised(error);
  const code = errorCode(error);
  if (!owned) {
    if (code === "agent.model_not_configured") {
      return new ActionError("actions.model_required", "No text model configured for the assistant", { text_key: "common.error.model-required" });
    }
    // The conversation does not fit the model's window: the same reason and words a round stopped for it gets.
    if (code === "CONTEXT_BUDGET_EXCEEDED") {
      return modelProviderCheckErrors.context_overflow("The conversation does not fit the model's context window", { key: MODEL_FAILURE_TEXT_KEYS.context_overflow });
    }
    if (code === "agent.session_busy") return assistantErrors.busy("Assistant session is busy", { key: "workbench.assistant-error.session-busy" });
    if (code === "agent.storage_busy") {
      return assistantErrors.runtime_busy("Agent storage is busy in another process",
        { key: "workbench.assistant-error.agent-service-use-another-process-try-again-shortly" },
        { action: readWorkbenchText("workbench.assistant-error.close-other-service") });
    }
  }
  if (error instanceof ActionError && (error.text_key || refusingActivation(error))) return error;
  const failure = actionErrorBody(error), kind = actionErrorKind(error);
  const rebuilt = new ActionError(failure.code, "Assistant operation failed", { kind, details: failure.details, cause: error,
    text_key: failure.text_key ?? ACTION_ERROR_TEXT_KEYS[kind], text_args: failure.text_args, recovery: failure.recovery });
  return copyPluginRefusalOrigin(error, rebuilt);
}

/** Only a view needs a sentence. */
export const assistantFailureWords = (error: unknown) => localizeActionErrorResponse(assistantFailure(error)).body.error;

export const unavailableWords = (state: ActionAvailability) =>
  state.available ? "" : assistantFailureWords(refusalFromAvailability(state));

type AssistantWords = Extract<AssistantSavedText, { readonly key: string }>;

/** Only the Assistant's producers call this: its owner is never supplied by the notice or a plugin. */
export function assistantWords(key: `workbench.assistant-${string}`, args?: TextArgs): AssistantWords {
  return { owner: "workbench", key, ...(args ? { args: textArgs(args) } : {}) };
}

/** Resolve this with the viewer's locale. The recorded task and label are independent, verbatim inputs. */
export const scheduledMessage = ({ label, text }: { label: string; text: string }) =>
  assistantWords("workbench.assistant-followup.scheduled-message", { label, text });

export const reportedTask = ({ title, outcome, origin }: Pick<import("./assistant-task-reports.js").ReportFact, "title" | "outcome" | "origin">) =>
  assistantWords(outcome === "done" ? "workbench.assistant-notice.task-report-done" : "workbench.assistant-notice.task-report-failed", { title, from: origin });

/**
 * Persist only the words the workbench can resolve later, never a diagnostic or a plugin's private key. It is a plain text reference: the
 * reader refuses any field a reference does not have, so nothing else rides on it.
 */
export function savedFailure(error: unknown): AssistantWords {
  const failure = assistantFailure(error), { text_key } = failure;
  const own = text_key !== undefined && (isSharedRefusalTextKey(text_key)
    || !isPluginRaised(error) && !isPluginRaised(failure) && !refusingActivation(error) && !refusingActivation(failure) && isPlatformTextKey(text_key));
  return own ? { owner: "workbench", key: failure.text_key!, ...(failure.text_args ? { args: textArgs(failure.text_args) } : {}) }
    : { owner: "workbench", key: ACTION_ERROR_TEXT_KEYS[actionErrorKind(failure)] };
}

export type SavedFailure = ReturnType<typeof savedFailure>;

/** `waited`: it went on from something it waited for, and from no part that was handed back. */
export const handoffBlocked = (title: string, failure: SavedFailure, waited?: boolean) =>
  ({ ...assistantWords(waited ? "workbench.assistant-notice.waited-blocked" : "workbench.assistant-notice.handoff-blocked", { title }), failure });
/** The person took back what something it waited for was to be read with. */
export const waitTakenBack = (title: string) => assistantWords("workbench.assistant-notice.waited-revoked", { title });
/** What it waited for is not the conversation's to know of any more: no longer followed, out of the project, or not to be read by AI. */
export const waitOutOfReach = (title: string) => assistantWords("workbench.assistant-notice.waited-out-of-reach", { title });
/** What it waits for in that service is not heard of, or not shown, until the person connects the account again or grants what it lacks. The wait stands. */
export const waitCutOff = (title: string, service: string) => assistantWords("workbench.assistant-notice.waited-cut-off", { title, service });
/** What it waited for is here, and the person has said something since that nobody has read: that may be just what changes it. */
export const unreadFirst = (title: string) => assistantWords("workbench.assistant-notice.waited-unread", { title });

export const roundLimit = (count: number) => assistantWords("workbench.assistant-notice.handoff-auto-limit", { count });
