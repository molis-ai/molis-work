import { TEXT_REF_LIMITS, type OwnedTextRef, type TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * Git's own words on a review card or in a record: a key in Git's language files with its arguments, drawn in the person's language. A text
 * argument (a path, a remote's addresses) is data and is cut to what a reference holds.
 */
export const GIT_TEXT_OWNER = "io.molis.work.git";
export const gitText = (key: string, args?: TextArgs): OwnedTextRef => {
  const list = (args ? textArgs(args) : []).map(arg => arg.kind === "text" ? { ...arg, text: cutWithEllipsis(arg.text, TEXT_REF_LIMITS.arg_text) } : arg);
  return { owner: GIT_TEXT_OWNER, key, ...(list.length ? { args: list } : {}) };
};
