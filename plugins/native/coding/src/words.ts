import { ActionError, defineErrorCodes, pluginMayNameTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export const codingErrors = defineErrorCodes("coding", { invalid: "invalid", cooperation_ended: "invalid" });
export const codingText = t.text;
export type CodingText = typeof codingText;

/** A finished round can lack a child receipt. Only the live timeline knows when to show work in progress. */
export function childStepLabel(step: { state: string; error_code?: string }): string {
  return t.text(step.state === "completed" ? "coding.delegation-state.completed"
    : step.state !== "failed" ? "coding.timeline.no-result"
    : step.error_code === "CANCELLED" ? "coding.state.cancelled" : "coding.timeline.failed");
}

/** Some successful replies include a refusal (for example, an accepted answer whose next round could not start). */
export function codingRefusalText(error: unknown, fallback: string): string {
  if (error instanceof ActionError && error.text_key && pluginMayNameTextKey(error.text_key, "coding")) {
    const words = tryUiText(error.text_key, error.text_args);
    if (words) return words;
  }
  return tryUiText(fallback) ?? (error instanceof ActionError ? error.code : "actions.execution_failed");
}
