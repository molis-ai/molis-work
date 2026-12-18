import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPrologueError, type PrologueErrorCode } from "@prologue/sdk";
import { agentErrors } from "../errors.js";

/**
 * The Agent codes a refused control reaches the caller with, for the SDK's own codes. Typed by the SDK's code union, so a code the
 * SDK renames or drops fails to compile here. Every SDK code not listed becomes `agent.control_failed`.
 */
const SDK_CONTROL_CODES: Partial<Record<PrologueErrorCode, () => ActionError>> = {
  // The question is no longer open: another answer settled it first, or it expired.
  PENDING_ALREADY_SETTLED: () => agentErrors.pending_not_open("The question has already been settled", { key: "common.agent.question.closed" }),
  PENDING_EXPIRED: () => agentErrors.pending_not_open("The question has expired", { key: "workbench.agent-host.error.question-expired" }),
  // A round parked at a restart (prologue#40): its session is being recovered, waits on that question, or could not be read back.
  SESSION_RECOVERY_BUSY: () => agentErrors.session_busy("Session recovery is in progress", { key: "workbench.agent-host.error.session-recovering" }),
  SESSION_RUN_PARKED: () => agentErrors.session_busy("The session is parked on a pending question", { key: "workbench.agent-host.error.session-awaiting-answer" }),
  SESSION_HISTORY_UNAVAILABLE: () => agentErrors.session_busy("Session history is unavailable", { key: "workbench.agent-host.error.session-history-unavailable" }),
};

/**
 * The one place a run control's failure is turned into what the caller sees (stop, cancel, pause, resume, switch-model, answer).
 * A Molis `ActionError` (`agent.*` and the platform's own) passes through unchanged; an SDK error takes its Agent code from the
 * table above, and anything else is `agent.control_failed` with the original as `cause`. A plain error's words are not for the person
 * (a Node or internal failure; Molis code that means to tell the person throws `agentErrors.*`), so it gets the generic sentence. `details.runtime_code` carries the SDK
 * code for diagnostics only: callers branch on `code` and `kind`, never on `runtime_code`.
 */
export function controlFailure(error: unknown): ActionError {
  if (error instanceof ActionError) return error;
  const runtimeCode = isPrologueError(error) ? error.code : undefined;
  const raised = (runtimeCode && SDK_CONTROL_CODES[runtimeCode]?.()) || agentErrors.control_failed("Run control failed", { key: "common.error.internal" });
  return new ActionError(raised.code, raised.message, { kind: raised.kind, text_key: raised.text_key ?? "common.error.internal", text_args: raised.text_args, cause: error, ...(runtimeCode ? { details: { runtime_code: runtimeCode } } : {}) });
}

/** Only before dispatch. A failure after stop was submitted cannot authorize a retry. */
export function stopNotSubmitted(error: unknown): ActionError {
  const failure = controlFailure(error);
  return new ActionError(failure.code, failure.message, {
    kind: failure.kind, text_key: failure.text_key ?? ACTION_ERROR_TEXT_KEYS[failure.kind ?? "internal"],
    text_args: failure.text_args, recovery: failure.recovery,
    details: { ...failure.details, control_accepted: false }, cause: failure.cause ?? failure,
  });
}
