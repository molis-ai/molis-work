import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * A project-journal row's reason in Feed's words (`feed.journal.*`): the reader's language when a call has one; a pull on a timer has
 * no reader, so there the reason is the sentence's key with its arguments, which names the same sentence in every language.
 */
export function journalReason(key: string, args?: TextArgs): string {
  return tryUiText(key, args) ?? (args ? `${key} ${JSON.stringify(args)}` : key);
}
