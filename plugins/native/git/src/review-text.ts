import { type OwnedTextRef, type TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Git's own words on a review card or in a record: a key in Git's language files with its arguments, drawn in the person's language. A text
 * argument (a path, a remote's addresses) is data and is cut to what a reference holds.
 */
export const GIT_TEXT_OWNER = "920e5488-c8d1-41dc-a336-5bcfd3581a69";
export const gitText = (key: string, args?: TextArgs): OwnedTextRef => {
  const list = args ? textArgs(args) : [];
  return { owner: GIT_TEXT_OWNER, key, ...(list.length ? { args: list } : {}) };
};

/** A sentence for a read result in the current language, or its key outside a reader's language scope. */
export const gitSays = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? key;
