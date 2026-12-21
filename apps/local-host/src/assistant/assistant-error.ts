import { copyPluginRefusalOrigin, isPluginRaised, refusingActivation, refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { ACTION_ERROR_TEXT_KEYS, ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorBody, actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { assistantErrors } from "./assistant-errors.js";
import { localizeActionErrorResponse, readWorkbenchText } from "@molis-ai/molis-work-host-base";

/** Keep the owner's refusal intact. Only the Assistant's own session and setup cases need a different code. */
export function assistantFailure(error: unknown): ActionError {
  const owned = isPluginRaised(error);
  const code = (error as { code?: string })?.code;
  if (!owned) {
    if (code === "agent.model_not_configured") {
      return new ActionError("actions.model_required", "No text model configured for the assistant", { text_key: "common.error.model-required" });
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
