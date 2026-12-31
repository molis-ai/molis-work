import { defineErrorCodes, isCodedFailure } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginMayNameTextKey, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

export const WORKFLOWS_PLUGIN_ID = "738c293f-f4f6-4752-9526-2580d65c2ae4";

/** Workflows' own error codes, every one `workflows.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status. */
export const workflowsErrors = defineErrorCodes("workflows", {
  invalid: "invalid",
  not_found: "not_found",
  /** The workflow or the run moved on since the caller read it. */
  conflict: "conflict",
  /** A step's action is not registered, not granted or not available right now. */
  unavailable: "invalid",
  /** A step is not finished: a blank to fill, a rule to pick, a result whose step is gone. */
  not_ready: "invalid",
  /** What a step sent or changed is not known; the person looks at the other plugin before it is done again. */
  uncertain: "invalid",
}, { uncertain: "check_result" });

/** The run is not where whoever asked saw it any more. */
export const movedOn = (): never => { throw workflowsErrors.conflict("Workflow run moved on", { key: "workflows.error.run-changed" }); };

/** What is to be taken back was changed after it. */
export const changedSince = () => workflowsErrors.conflict("Workflow changed since", { key: "workflows.error.undo-changed" });

export type CodedError = Pick<ActionError, "code" | "kind" | "text_key" | "text_args" | "recovery"> & { readonly message: string };

/** Read an ActionError-shaped failure across realms/bundles without relying on `instanceof`. */
export function asCodedError(error: unknown): CodedError | undefined {
  return isCodedFailure(error) ? error as CodedError : undefined;
}

/** Words for the person: never a diagnostic, nor another plugin's private words. */
export function refusalReason(error: Pick<ActionError, "text_key" | "text_args"> | undefined, fallback: string): string {
  if (typeof error?.text_key === "string" && pluginMayNameTextKey(error.text_key, "workflows")) {
    const said = tryUiText(error.text_key, error.text_args);
    if (said) return said;
  }
  return tryUiText(fallback) ?? "";
}
