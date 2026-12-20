import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

/** An action supplies its own complete text_key, including for a third-party plugin. Resolve that reference with its
 * arguments in the page's language. An unkeyed refusal falls back to common.error.unavailable (Decision 97).
 * Shared with the judgment editor. */
export function actionRefusalText(availability: Extract<ActionAvailability, { available: false }>, translate: UiTextTool["text"]): string {
  return availability.text_key ? translate(availability.text_key, availability.text_args) : translate("common.error.unavailable");
}
