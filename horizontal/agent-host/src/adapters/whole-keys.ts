import { redactText } from "@prologue/sdk";
import { cutCharacters, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** How much on either side of a cut is looked at: more than the longest private key. */
const AROUND = 16_384;

/** Whether a cut at `at` leaves part of a key, or of a path of this computer, on either side: what is taken out of the two is not what is taken out of the whole. */
function splitsKey(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - AROUND), at), after = text.slice(at, at + AROUND);
  return redactText(before) + redactText(after) !== redactText(before + after);
}

/**
 * Half a key reads as none, so it would leave with the copy of a conversation another device reads, where keys are taken out of what was cut before (C-02).
 * These two cut a text where no key is: a cut that would split one goes back, or on, word by word until it does not. A key may run over several words
 * (a private key, `Bearer …`), so the nearest space alone is not enough.
 */
export function keptStart(text: string, characters: number): string {
  let kept = cutCharacters(text, characters);
  while (kept && splitsKey(text, kept.length)) kept = kept.replace(/\S+\s*$|\s+$/u, "");
  return kept;
}

export function keptEnd(text: string, limit: number): string {
  let kept = cutTail(text, limit);
  while (kept && splitsKey(text, text.length - kept.length)) kept = kept.replace(/^\s*\S+|^\s+/u, "");
  return kept;
}
