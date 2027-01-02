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
 * `keptStart` and `keptEnd` cut a text where no key is: a cut that would split one goes back, or on, word by word until it does not. A key may run over several words
 * (a private key, `Bearer …`), so the nearest space alone is not enough.
 */
export function keptStart(text: string, characters: number): string {
  let kept = cutCharacters(text, characters);
  while (kept && splitsKey(text, kept.length)) kept = kept.replace(/\S+\s*$|\s+$/u, "");
  return kept;
}

/** The opening line of a private key that is never closed. Nothing says where such a one ends, so the copy takes all that follows for the key. */
const OPENED = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?![\s\S]*-----END [A-Z0-9 ]*PRIVATE KEY-----)/gu;
/** A run of a key's letters, a capital and a digit among them, which a hash, a path or a name of that length seldom has. */
const RUN = String.raw`(?:(?=[A-Za-z+/]{0,59}[0-9])(?=[a-z0-9+/]{0,59}[A-Z])[A-Za-z0-9+/]{60}|(?=[A-Za-z+]{0,23}[0-9])(?=[a-z0-9+]{0,23}[A-Z])[A-Za-z0-9+]{24})`;
/** The key itself where one follows that line: every line with such a run, a few others at most before each (its headers, a log's own), and as many after the last, for the short one it ends with is among them. */
const KEY_LINES = new RegExp(String.raw`^(?:(?:[^\n]*\n){0,4}?[^\n]*${RUN}[^\n]*(?:\n|$))+(?:[^\n]*\n){0,3}[^\n]*`, "u");

/** The end of `text`, marked as cut. Of a private key that is never closed only its own lines are left out: an output that merely names the first of them is still read to its end. */
export function keptEnd(text: string, limit: number): string {
  const at = text.length - limit, from = Math.max(0, at - AROUND), opened = [...text.slice(from).matchAll(OPENED)].filter(({ index }) => from + index < at).at(-1);
  const rest = opened ? text.slice(from + opened.index + opened[0].length).replace(KEY_LINES, "") : text;
  let kept = cutTail(rest, limit);
  while (kept && splitsKey(rest, rest.length - kept.length)) kept = kept.replace(/^\s*\S+|^\s+/u, "");
  return `… ${kept.trimStart()}`;
}
