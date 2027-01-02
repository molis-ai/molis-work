import { redactText } from "@prologue/sdk";
import { cutCharacters, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** How much on the other side of a cut is looked at: more than the longest private key. */
const AROUND = 16_384;

/**
 * Half a key reads as none, so it would leave with the copy of a conversation another device reads, where keys are taken out of what was cut before (C-02).
 * `keptStart` and `keptEnd` cut a text where that reading still finds in the part what it finds in the whole: a cut that hides a key from it goes back, or
 * on, word by word until it does not. A key may run over several words (a private key, `Bearer …`), so the nearest space alone is not enough.
 */
export function keptStart(text: string, characters: number): string {
  let kept = cutCharacters(text, characters);
  if (kept.length === text.length) return text;
  const whole = redactText(text.slice(0, kept.length + AROUND));
  while (!whole.startsWith(redactText(kept))) kept = withoutLastWord(kept);
  return kept;
}
/** Looked for from the end: a pattern would try every place of a long run without spaces. */
function withoutLastWord(text: string): string {
  let end = text.trimEnd().length;
  while (end > 0 && !/\s/u.test(text[end - 1]!)) end--;
  return text.slice(0, end);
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
  const whole = redactText(rest.slice(-kept.length - AROUND));
  while (!whole.endsWith(redactText(kept))) kept = kept.replace(/^\s*\S+|^\s+/u, "");
  return `… ${kept.trimStart()}`;
}

/** What stands between a key and its surroundings, or a run of what a key is written with. */
const LAST_RUN = /[A-Za-z0-9._~+/=:@%-]+$|[^A-Za-z0-9._~+/=:@%-]+$/u;
/** A key takes a few such runs at most: what is no key after as many is none. */
const RUNS = 16;

/**
 * Where a page that ends at `end` may end, so that no key is split with the next one: each page is read alone when keys are taken out of it. `end` itself,
 * where the page holds nothing but the key.
 */
export function pageEnd(text: string, from: number, end: number): number {
  const before = text.slice(Math.max(from, end - AROUND), end), after = text.slice(end, end + AROUND);
  const opened = [...before.matchAll(OPENED)].at(-1);
  // A private key that is closed further on goes to the next page whole. A line that only names one is none.
  if (opened && /-----END [A-Z0-9 ]*PRIVATE KEY-----/u.test(after)) { const at = end - before.length + opened.index; return at > from ? at : end; }
  let kept = opened ? before.slice(opened.index + opened[0].length) : before;
  const near = kept + after, whole = redactText(near), start = end - kept.length;
  for (let left = RUNS; left > 0 && kept; left--) {
    if (redactText(kept) + redactText(near.slice(kept.length)) === whole) return start + kept.length > from ? start + kept.length : end;
    kept = kept.replace(LAST_RUN, "");
  }
  return end;
}
