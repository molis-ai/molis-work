import { isTerminalEventType } from "@prologue/sdk";
import { ROUND_TEXT_READER, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { RoundState } from "./prologue-node-kit.js";

/** An address as the model wrote it, and the one it was given that it differs from by a slip. */
export interface MiscopiedLink { readonly written: string; readonly read: string }

/** What an address holds in running text, Markdown or JSON: it ends at a space, a quote, a bracket, an escape or the first character outside ASCII.
 * No `i`: with `u` it folds ſ and K (both outside ASCII) into s and k, and an address would end at either letter. */
const ADDRESS = /https?:\/\/[^\s"'`<>()[\]{}|\\^\u0080-\u{10ffff}]+/gu;
/** A sentence's own punctuation, or Markdown emphasis, right after an address. */
const TRAILING = /[.,;:!?*]+$/u;
/** The most characters a slip changes: a date one day off changes up to three (11/30 for 12/01). */
const SLIP = 3;

interface Address { readonly text: string; readonly at: number; readonly end: number }
function addressesIn(text: string): Address[] {
  return [...text.matchAll(ADDRESS)].map(found => ({ text: found[0].replace(TRAILING, "").replaceAll("&amp;", "&"), at: found.index, end: found.index + found[0].length }));
}

/** Two spellings of one address share a key: the scheme, the case of the host, a last slash and the place on the page do not count. */
function keyOf(address: string): string {
  const [, host = "", rest = ""] = /^https?:\/\/([^/?#]*)([^#]*)/u.exec(address) ?? [];
  return host.toLowerCase() + rest.replace(/\/$/u, "");
}

/** One address leads into the other by whole parts (a site and its page, a page and its query): chosen, not a slip. */
const leadsInto = (a: string, b: string): boolean => {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.startsWith(short) && /[/?&]/u.test(long[short.length] ?? "");
};

/** How many characters one address changes to be the other (insert, drop or replace), or null past `most`. Only what lies within `most` of the diagonal can count. */
function changes(one: string, other: string, most: number): number | null {
  if (Math.abs(one.length - other.length) > most) return null;
  // Most addresses of one site part early on: what they share first needs no comparing.
  let from = 0;
  while (from < one.length && one[from] === other[from]) from++;
  const a = one.slice(from), b = other.slice(from);
  const past = most + 1, width = 2 * most + 1;
  // `row[d]`: the changes from the first `i` characters of `a` to the first `i + d - most` of `b`.
  let row = Array.from({ length: width }, (_, d) => d < most ? past : d - most);
  for (let i = 1; i <= a.length; i++) {
    const next = new Array<number>(width).fill(past);
    let least = past;
    for (let d = 0; d < width; d++) {
      const j = i + d - most;
      if (j < 0 || j > b.length) continue;
      const count = j === 0 ? i : Math.min((next[d - 1] ?? past) + 1, (row[d + 1] ?? past) + 1, row[d]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      next[d] = count;
      if (count < least) least = count;
    }
    if (least > most) return null;
    row = next;
  }
  const count = row[b.length - a.length + most]!;
  return count > most ? null : count;
}

/**
 * The web addresses a conversation gave its model, to compare with the ones it writes. A model copies an address by writing it again, and
 * now and then a digit slips; the page it then names is another one or none. Only that is looked for: an address close to nothing the
 * model was given is its own choice.
 */
export class SourceLinks {
  /** Each address as it was given, by its key. */
  readonly #given = new Map<string, string>();
  /** The addresses the model was asked about once: sent again, they are meant. */
  readonly #asked = new Set<string>();

  /** `cut`: which ends of the text are a page's edge, where an address may be only part of one. */
  give(text: string, cut: { readonly start?: boolean; readonly end?: boolean } = {}): void {
    for (const { text: address, at, end } of addressesIn(text)) {
      if (cut.start && at === 0 || cut.end && end === text.length) continue;
      const key = keyOf(address);
      if (!this.#given.has(key)) this.#given.set(key, address);
    }
  }

  /** The addresses in a call's input that look like slips, each reported once. */
  slips(input: unknown): MiscopiedLink[] {
    const found: MiscopiedLink[] = [];
    if (!this.#given.size) return found;
    for (const { text: written } of addressesIn(JSON.stringify(input) ?? "")) {
      const key = keyOf(written);
      if (this.#given.has(key) || this.#asked.has(key)) continue;
      let nearest: { read: string; count: number } | undefined;
      for (const [given, read] of this.#given) {
        const count = leadsInto(key, given) ? null : changes(key, given, nearest ? nearest.count - 1 : SLIP);
        if (count !== null) nearest = { read, count };
      }
      if (!nearest) continue;
      this.#asked.add(key);
      found.push({ written, read: nearest.read });
    }
    return found;
  }
}

/** The addresses a session's model was given since the Host started. A session with none yet has nothing to compare with. */
export function sourceLinksOf(state: Pick<RoundState, "sourceLinks">, session: string): SourceLinks {
  let links = state.sourceLinks.get(session);
  if (!links) state.sourceLinks.set(session, links = new SourceLinks());
  return links;
}

/** Keeps the addresses in what a round's model is told and in what its tools answer. A refused or failed call gave it none. */
export function watchSourceLinks(state: Pick<RoundState, "sourceLinks">, session: string,
  run: { subscribe(listener: (event: { type: string }) => void): () => void }): void {
  const links = sourceLinksOf(state, session);
  let unsubscribe: (() => void) | undefined;
  unsubscribe = run.subscribe(told => {
    const event = told as { type: string; name?: unknown; text?: unknown; outcome?: unknown };
    if (typeof event.text === "string" && (event.type === "prompt" || event.type === "tool-result" && event.outcome !== "failed")) {
      const page = event.name === ROUND_TEXT_READER ? pageOf(event.text) : undefined;
      if (page) links.give(page.text, { start: true, end: page.next !== null });
      else links.give(event.text);
    }
    if (isTerminalEventType(event.type)) queueMicrotask(() => unsubscribe?.());
  });
}

function pageOf(answer: string): TextRange | undefined {
  let page: unknown;
  try { page = JSON.parse(answer); } catch { return undefined; }
  return isRecord(page) && typeof page.text === "string" ? { text: page.text, next: typeof page.next === "number" ? page.next : null } : undefined;
}
