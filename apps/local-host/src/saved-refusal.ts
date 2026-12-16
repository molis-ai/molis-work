import { ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorBody, actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";

/** A receipt keeps the cause and its words, never the diagnostic, stack or request details. */
export function savedRefusal(error: unknown, fallback?: { text_key: string }) {
  const body = actionErrorBody(error);
  return {
    code: body.code,
    text_key: body.text_key ?? fallback?.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)],
    ...(body.text_args ? { text_args: body.text_args } : {}),
  };
}
