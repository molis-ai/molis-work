import { ActionError, defineErrorCodes, pluginMayNameTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export const codingErrors = defineErrorCodes("coding", { invalid: "invalid", cooperation_ended: "invalid" });
export const codingText = t.text;
export type CodingText = typeof codingText;

/** Some successful replies include a refusal (for example, an accepted answer whose next round could not start). */
export function codingRefusalText(error: unknown, fallback: string): string {
  if (error instanceof ActionError && error.text_key && pluginMayNameTextKey(error.text_key, "coding")) {
    const words = tryUiText(error.text_key, error.text_args);
    if (words) return words;
  }
  return tryUiText(fallback) ?? (error instanceof ActionError ? error.code : "actions.execution_failed");
}
