import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What survives a restart. Never copy the diagnostic, stack or operation details into a receipt. */
export type SavedRefusal = Pick<ActionError, "code" | "text_key" | "text_args">;

export function savedRefusal(error: unknown): SavedRefusal {
  if (error instanceof ActionError) {
    return {
      code: error.code,
      ...(error.text_key ? { text_key: error.text_key } : {}),
      ...(error.text_args ? { text_args: error.text_args } : {}),
    };
  }
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return { code: typeof code === "string" ? code : "actions.execution_failed" };
}

/** Only for views whose public port returns a string. A headless runtime has no language context. */
export function refusalWords(key: string, args?: SavedRefusal["text_args"]): string {
  return tryUiText(key, args) ?? key;
}
