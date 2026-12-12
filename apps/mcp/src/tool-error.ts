import { actionErrorBody } from "@molis-ai/molis-work-plugin-sdk";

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
