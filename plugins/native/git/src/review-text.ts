import { TEXT_REF_LIMITS, type OwnedTextRef, type TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * Git's own words on a review card or in a record: a key in Git's language files with its arguments, drawn in the person's language. A text
 * argument (a path, a remote's addresses) is data and is cut to what a reference holds.
 */
export const GIT_TEXT_OWNER = "920e5488-c8d1-41dc-a336-5bcfd3581a69";
export const gitText = (key: string, args?: TextArgs): OwnedTextRef => {
  const list = (args ? textArgs(args) : []).map(arg => arg.kind === "text" ? { ...arg, text: cutWithEllipsis(arg.text, TEXT_REF_LIMITS.arg_text) } : arg);
  return { owner: GIT_TEXT_OWNER, key, ...(list.length ? { args: list } : {}) };
};

/**
 * One of Git's sentences in the current language, for an answer read now (a refusal, a read's message); what is kept is a `gitText`. Where no
 * language is in scope (a background call with no reader), the key itself: the Host shows a structured refusal by its kind instead
 * (`common.error.*`), and a page draws the key a refusal carries in `details.text`.
 */
export const gitSays = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? key;
