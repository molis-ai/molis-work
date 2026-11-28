import type { OwnedTextRef, TextArg } from "@molis-ai/molis-work-contracts/platform/ui";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** Git's own words on a review card: a key in Git's language files, drawn by the platform in the person's language. */
export const GIT_TEXT_OWNER = "io.molis.work.git";
export const gitText = (key: string, args?: readonly TextArg[]): OwnedTextRef => ({ owner: GIT_TEXT_OWNER, key, ...(args?.length ? { args } : {}) });
/** Text that is data (a path, a branch, a commit message the person wrote), shown as it is. */
export const literal = (text: string): OwnedTextRef => ({ literal: cutWithEllipsis(text, 2000) });
/** A card field whose label is still the pre-109 sentence the Host wrote (Chinese only): carried as it was, a literal. */
export const field = (label: string, value: string) => ({ label_text: literal(label), value });
