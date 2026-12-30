import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { homeTransaction } from "@molis-ai/molis-work-storage";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RelationSuggestRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { pairOf } from "./relations.js";

// What an assistant read in two matters and says of them (122-3 ⑥, specs/work-mainline/contract-design.md §13). It is told only as long as both
// still say what it read. The two sentences are not kept, only where they stood and how to know them again (MLN-12): whoever shows them reads them
// where they are. What the person answered is with the links.

export const SUGGESTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS mainline_suggestions (owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, relation_id TEXT NOT NULL, item_a TEXT NOT NULL, item_b TEXT NOT NULL,
  said TEXT NOT NULL, found_at TEXT NOT NULL, PRIMARY KEY (owner_actor_id, project_id, relation_id));
`;

const sha = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 40);
export const subjectKey = (subject: ActionSubject): string => JSON.stringify([subject.kind, subject.id]);
/** Line breaks and runs of spaces are how a sentence is set, not what it says. */
const plain = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** A sentence of a thing and the few words in it that matter, without either: where it stood, how long it is, and two sums of it. */
export interface Passage { readonly at: number; readonly length: number; readonly sum: number; readonly digest: string; readonly mark: readonly [at: number, length: number] }
export interface Quoted { readonly quote: string; readonly mark: string }

const BASE = 31, add = (sum: number, code: number): number => (Math.imul(sum, BASE) + code) >>> 0;
const sumOf = (text: string): number => { let sum = 0; for (let at = 0; at < text.length; at += 1) sum = add(sum, text.charCodeAt(at)); return sum; };
/** Undefined when the thing does not say it, or the words are not in the sentence. */
export function passageOf(content: string, quoted: Quoted): Passage | undefined {
  const quote = plain(quoted.quote), mark = plain(quoted.mark), at = quote ? plain(content).indexOf(quote) : -1, from = mark ? quote.indexOf(mark) : -1;
  return at < 0 || from < 0 ? undefined : { at, length: quote.length, sum: sumOf(quote), digest: sha(quote), mark: [from, mark.length] };
}
/** The sentence as it stands there now, wherever it has moved to; undefined when it no longer does. */
export function readPassage(content: string, { at, length, sum, digest, mark: [from, words] }: Passage): Quoted | undefined {
  const text = plain(content), is = (start: number): boolean => sha(text.slice(start, start + length)) === digest;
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

interface SuggestionScope { readonly db: DatabaseSync; readonly actorId: string; readonly projectId: string }
/** `project`: another one than this is kept in: the personal space keeps what was read in the projects joined to it. */
export interface SaidPart { readonly project?: string; readonly subject: ActionSubject; readonly passage: Passage }
/** `words`: the assistant's own, why the two bear on each other. */
interface Said { readonly kind: RelationSuggestRequest["kind"]; readonly words: string; readonly parts: readonly [SaidPart, SaidPart] }
export interface Suggestion extends Said { readonly relation_id: string; readonly a: string; readonly b: string; readonly found_at: string }
export const isAcross = ({ parts }: Pick<Suggestion, "parts">): boolean => parts.some(({ project }) => project !== undefined);
/** `quotes`: the two sentences, to tell whether another one says the same; they are not kept. */
export type NewSuggestion = Omit<Suggestion, "relation_id" | "found_at"> & { readonly quotes: readonly [string, string] };
export interface SuggestionRow { relation_id: string; item_a: string; item_b: string; said: string; found_at: string }
type Standing = Pick<Suggestion, "a" | "b" | "parts"> & Pick<NewSuggestion, "quotes">;

const COLUMNS = "relation_id, item_a, item_b, said, found_at", KEPT_MS = 90 * 24 * 3_600_000;

const suggestionId = ({ kind, a, b, parts }: Pick<Suggestion, "kind" | "a" | "b" | "parts">): string =>
  sha(JSON.stringify(["read", kind, a, b, ...parts.map(({ subject, passage }) => [subjectKey(subject), passage.digest])]));

/** The same two sentences, or as good as: read again, one of them may be copied a little longer or shorter. */
const sameSentences = (one: Standing, other: Standing): boolean => {
  if (pairOf(one) !== pairOf(other)) return false;
  const order = one.a === other.a ? [0, 1] as const : [1, 0] as const;
  return one.parts.every((part, at) => { const its = order[at]!, [mine, own] = [plain(one.quotes[at]!), plain(other.quotes[its])]; return subjectKey(part.subject) === subjectKey(other.parts[its].subject) && (mine.includes(own) || own.includes(mine)); });
};

const oldest = (now: string): string => new Date(Date.parse(now) - KEPT_MS).toISOString();
export const readSuggestions = ({ db, actorId, projectId }: SuggestionScope, now: string): Suggestion[] =>
  (db.prepare(`SELECT ${COLUMNS} FROM mainline_suggestions WHERE owner_actor_id = ? AND project_id = ? AND found_at >= ? ORDER BY found_at, rowid`).all(actorId, projectId, oldest(now)) as unknown as SuggestionRow[])
    .map(({ relation_id, item_a, item_b, said, found_at }) => ({ relation_id, a: item_a, b: item_b, found_at, ...JSON.parse(said) as Said }));

const drop = ({ db, actorId, projectId }: SuggestionScope, id: string): boolean =>
  Number(db.prepare("DELETE FROM mainline_suggestions WHERE owner_actor_id = ? AND project_id = ? AND relation_id = ?").run(actorId, projectId, id).changes) > 0;
const insert = ({ db, actorId, projectId }: SuggestionScope, row: SuggestionRow): void => {
  db.prepare(`INSERT INTO mainline_suggestions (owner_actor_id, project_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_actor_id, project_id, relation_id) DO UPDATE SET said = excluded.said, found_at = excluded.found_at`).run(actorId, projectId, row.relation_id, row.item_a, row.item_b, row.said, row.found_at);
};

export interface KeptSuggestion { readonly relation_id: string; readonly state: "open" | "settled"; readonly a: string; readonly b: string; readonly replaced: readonly string[] }
/**
 * Keeps them. One that says what the person has answered (`settled`) stays answered; one that says what an earlier one said takes its place, and of
 * those said at once the first stands. `quotesOf`: the sentences of an earlier one as they stand now, or `gone`; undefined where that could not be
 * seen. `open`: whether a matter is still there to be told of. Answers how each that was kept stands, and which earlier ones it took the place of.
 */
export function writeSuggestions(scope: SuggestionScope, said: readonly NewSuggestion[], settled: ReadonlySet<string>, quotesOf: (id: string) => readonly [string, string] | "gone" | undefined, open: (item: string) => boolean, now: string, changed: () => void): KeptSuggestion[] {
  return homeTransaction(scope.db, () => {
    const before: (Standing & { relation_id: string })[] = [], fresh = new Set<string>();
    scope.db.prepare("DELETE FROM mainline_suggestions WHERE owner_actor_id = ? AND project_id = ? AND found_at < ?").run(scope.actorId, scope.projectId, oldest(now));
    for (const one of readSuggestions(scope, now)) {
      const quotes = quotesOf(one.relation_id);
      if (quotes === "gone") drop(scope, one.relation_id); else if (quotes) before.push({ ...one, quotes });
    }
    const stands = said.flatMap((one): KeptSuggestion[] => {
      if (!open(one.a) || !open(one.b)) return [];
      const same = before.filter(other => sameSentences(one, other)), answered = same.find(other => settled.has(other.relation_id)), twice = same.find(other => fresh.has(other.relation_id));
      if (twice) return [];
      const relation_id = answered?.relation_id ?? suggestionId(one), { a, b, kind, words, parts } = one;
      // Read again, an answered one is kept as long again, and the answer with it.
      if (answered) scope.db.prepare("UPDATE mainline_suggestions SET found_at = ? WHERE owner_actor_id = ? AND project_id = ? AND relation_id = ?").run(now, scope.actorId, scope.projectId, relation_id);
      else {
        for (const other of same) if (other.relation_id !== relation_id) drop(scope, other.relation_id);
        insert(scope, { relation_id, item_a: a, item_b: b, said: JSON.stringify({ kind, words, parts } satisfies Said), found_at: now });
        before.push({ ...one, relation_id });
      }
      fresh.add(relation_id);
      return [{ relation_id, state: settled.has(relation_id) ? "settled" : "open", a, b, replaced: same.map(other => other.relation_id) }];
    });
    changed();
    return stands;
  });
}
export const dropSuggestion = (scope: SuggestionScope, id: string, changed: () => void): boolean => homeTransaction(scope.db, () => { const done = drop(scope, id); if (done) changed(); return done; });

/** A matter that is taken out takes them along, and brings them back with it. */
export function takeSuggestionsOf({ db, actorId, projectId }: SuggestionScope, itemId: string): SuggestionRow[] {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM mainline_suggestions WHERE owner_actor_id = ? AND project_id = ? AND ? IN (item_a, item_b) ORDER BY found_at, rowid`).all(actorId, projectId, itemId) as unknown as SuggestionRow[];
  db.prepare("DELETE FROM mainline_suggestions WHERE owner_actor_id = ? AND project_id = ? AND ? IN (item_a, item_b)").run(actorId, projectId, itemId);
  return rows.map(row => ({ ...row }));
}
export const putSuggestionsBack = (scope: SuggestionScope, rows: readonly SuggestionRow[]): void => { for (const row of rows) insert(scope, row); };
