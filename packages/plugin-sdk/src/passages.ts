import { createHash } from "node:crypto";

// Where a sentence stands in a thing and how to know it again, without keeping what it says. Whoever tells of something an AI read there checks the
// sentence with it first, and reads it again when it is shown: a quote that was made up, or that is no longer there, is told of nowhere.

const sha = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 40);
/** Line breaks and runs of spaces are how a sentence is set, not what it says. */
export const plainText = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** A sentence of a thing and the few words in it that matter, without either: where it stood, how long it is, and two sums of it. */
export interface Passage { readonly at: number; readonly length: number; readonly sum: number; readonly digest: string; readonly mark: readonly [at: number, length: number] }
export interface Quoted { readonly quote: string; readonly mark: string }

const BASE = 31, add = (sum: number, code: number): number => (Math.imul(sum, BASE) + code) >>> 0;
const sumOf = (text: string): number => { let sum = 0; for (let at = 0; at < text.length; at += 1) sum = add(sum, text.charCodeAt(at)); return sum; };
/** Undefined when the thing does not say it, or the words are not in the sentence. */
export function passageOf(content: string, quoted: Quoted): Passage | undefined {
  const quote = plainText(quoted.quote), mark = plainText(quoted.mark), at = quote ? plainText(content).indexOf(quote) : -1, from = mark ? quote.indexOf(mark) : -1;
  return at < 0 || from < 0 ? undefined : { at, length: quote.length, sum: sumOf(quote), digest: sha(quote), mark: [from, mark.length] };
}
/** The sentence as it stands there now, wherever it has moved to; undefined when it no longer does. */
export function readPassage(content: string, { at, length, sum, digest, mark: [from, words] }: Passage): Quoted | undefined {
  const text = plainText(content), is = (start: number): boolean => sha(text.slice(start, start + length)) === digest;
  const said = (start: number): Quoted => { const quote = text.slice(start, start + length); return { quote, mark: quote.slice(from, from + words) }; };
  if (length > text.length) return undefined;
  if (is(at)) return said(at);
  // The sum of each stretch follows from the one before it, so a long thing is gone through once.
  let first = 1, now = sumOf(text.slice(0, length));
  for (let count = 1; count < length; count += 1) first = Math.imul(first, BASE) >>> 0;
  for (let start = 0; ; start += 1) {
    if (now === sum && is(start)) return said(start);
    if (start + length >= text.length) return undefined;
    now = add((now - Math.imul(text.charCodeAt(start), first)) >>> 0, text.charCodeAt(start + length));
  }
}
