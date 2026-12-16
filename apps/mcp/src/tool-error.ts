import { ACTION_ERROR_TEXT_KEYS, ActionError, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorBody, actionErrorKind, responseWords } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Without the Host's provider directory only platform words can be attributed to their owner. */
export function mcpRefusalWords(error: unknown): string {
  // A refusal forwarded from the Host already carries the words its exit chose, with the refusing owner's dictionary this process lacks.
  const given = responseWords(error);
  if (given) return given;
  if (error instanceof ActionError && error.text_key && (error.text_key.startsWith("workbench.") || isSharedRefusalTextKey(error.text_key))) {
    const words = tryUiText(error.text_key, error.text_args);
    if (words) return words;
  }
  const key = ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)];
  return tryUiText(key) ?? key;
}

/**
 * One wire error for ordinary actions, context tools and management tools. The Host supplies a recorded diagnostic id and the words the
 * client reads in place of the developer's message (decision 97: the message is for debugging, `code` and `text_key` stay).
 */
export function formatMcpToolError(error: unknown, callId?: string, words?: string | null): string {
  const { details: original, ...body } = actionErrorBody(error);
  const details = { ...original };
  delete details.code;
  delete details.call_id;
  return JSON.stringify({ ...body, ...(words ? { error: words } : {}), ...(Object.keys(details).length ? { details } : {}), ...(callId ? { call_id: callId } : {}) });
}
