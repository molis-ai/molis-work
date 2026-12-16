import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { assistantErrors } from "./assistant-errors.js";
import { localizeActionErrorResponse, readWorkbenchText } from "../ui-error-words.js";

/**
 * Existing Assistant presentation failures; foreign owner codes and diagnostic details remain intact. The Host's own reasons
 * are said in the page's language (QA-001); structured `action_kind` picks the page control while `action` stays for compatibility.
 */
export function assistantFailure(error: unknown): ActionError {
    const code = (error as { code?: string })?.code ?? "";
    if (code === "agent.model_not_configured") {
      return assistantErrors.model_missing(
        uiText.text("workbench.assistant-error.no-usable-model-configured-yet-so-assistant-can"),
        undefined, { action: readWorkbenchText("workbench.assistant-error.open-model-settings"), action_kind: "open_model_settings" },
      );
    }
    if (code === "agent.session_busy") return assistantErrors.busy(readWorkbenchText("workbench.assistant-error.session-busy"));
    if (code === "agent.storage_busy") {
      return assistantErrors.runtime_busy(
        uiText.text("workbench.assistant-error.agent-service-use-another-process-try-again-shortly"),
        undefined, { action: readWorkbenchText("workbench.assistant-error.close-other-service") },
      );
    }
    const failure = localizeActionErrorResponse(error).body;
    return new ActionError(failure.code, failure.error, { kind: actionErrorKind(error), details: failure.details, cause: error,
      ...(failure.recovery ? { recovery: failure.recovery } : {}) });
}
