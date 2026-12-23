import { lstatSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homeSqlitePath, openHomeSqliteDatabase } from "./sqlite-baseline.js";
import { sqliteErrorName } from "./sqlite-connection.js";
import { assertSafeSqlitePath, SQLITE_SIDECAR_SUFFIXES } from "./sqlite-owner-boundary.js";

/**
 * The Home's rebuildable `search/search.db` and the text folding its full-text tables share (specs/archive/system-search §7). The
 * indexes kept in it (system search, the overview index, the knowledge cards' words) live with their owners; this file holds only
 * the technical part they share.
 *
 * FTS5 trigram cannot find two-character queries (预算, Q4), so text is split here: every CJK character alone and as
 * adjacent pairs, other letters and digits as lower-cased words. Candidates are then checked against the original text,
 * which removes pair-matches that are not a real substring and gives the snippet and hit position.
 */
export const TEXT_SEARCH_STORE = "search";

const CJK = /[぀-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿가-힯\u{20000}-\u{2fa1f}]/u;
const WORD = /[\p{L}\p{N}]/u;

export interface Normalized { text: string; map: number[] }
/** NFKC + lower case, one code point at a time, remembering where each output unit came from. */
export function normalizeSearchText(value: string): Normalized {
  const map: number[] = [];
  return { text: foldSearchText(value, map), map };
}

export function foldSearchText(value: string, map?: number[]): string {
  let text = "";
  let offset = 0;
  for (const char of value) {
    const folded = char.normalize("NFKC").toLowerCase();
    if (map) for (let index = 0; index < folded.length; index += 1) map.push(offset);
    text += folded;
    offset += char.length;
  }
  map?.push(offset);
  return text;
}

export type Run = { kind: "cjk" | "word"; text: string };
function runs(normalized: string): Run[] {
  const found: Run[] = [];
  let current: Run | null = null;
  for (const char of normalized) {
    const kind = CJK.test(char) ? "cjk" : WORD.test(char) ? "word" : null;
    if (!kind) { current = null; continue; }
    if (current && current.kind === kind) current.text += char;
    else { current = { kind, text: char }; found.push(current); }
  }
  return found;
}

/** The tokens an FTS5 unicode61 column receives, space separated. */
export function searchTokens(value: string): string {
  const tokens: string[] = [];
  for (const run of runs(foldSearchText(value))) {
    if (run.kind === "word") { tokens.push(run.text); continue; }
    const chars = [...run.text];
    for (const char of chars) tokens.push(char);
    for (let index = 1; index < chars.length; index += 1) tokens.push(chars[index - 1]! + chars[index]!);
  }
  return tokens.join(" ");
}

export interface QueryPlan { expression: string; runs: string[] }
/** Every term must match: CJK runs by their characters or pairs, words by prefix. Quoted tokens cannot carry operators. */
export function searchQueryPlan(query: string): QueryPlan | null {
  const clauses: string[] = [];
  const checks: string[] = [];
  for (const run of runs(foldSearchText(query))) {
    checks.push(run.text);
    if (run.kind === "word") { clauses.push(`"${run.text}"*`); continue; }
    const chars = [...run.text];
    if (chars.length === 1) clauses.push(`"${chars[0]}"`);
    else for (let index = 1; index < chars.length; index += 1) clauses.push(`"${chars[index - 1]}${chars[index]}"`);
  }
  if (!clauses.length) return null;
  return { expression: [...new Set(clauses)].join(" AND "), runs: [...new Set(checks)] };
}

/**
 * Some of the terms, ranked: CJK adjacent pairs (a single character says too little) and words by prefix, joined with OR so
 * bm25 ranks by how many and how rare. Pairs are tokens of adjacent characters already, so there is nothing to check again.
 */
export function relatedQueryPlan(query: string): string | null {
  const terms = relatedTerms(query);
  return terms.length ? terms.map(term => term.kind === "word" ? `"${term.text}"*` : `"${term.text}"`).join(" OR ") : null;
}

/** The terms of the loose ranking, as normalized text: CJK adjacent pairs, and words (matched by prefix). */
export function relatedTerms(query: string): Run[] {
  const terms = new Map<string, Run>();
  const add = (term: Run) => { terms.set(term.text, term); };
  for (const run of runs(foldSearchText(query))) {
    if (run.kind === "word") { add(run); continue; }
    const chars = [...run.text];
    for (let index = 1; index < chars.length; index += 1) add({ kind: "cjk", text: `${chars[index - 1]}${chars[index]}` });
  }
  return [...terms.values()];
}


type Row = Record<string, unknown>;

const SEARCH_INDEX_INTEGRITY_ERROR = Symbol("searchIndexIntegrityError");

export function searchIndexIntegrityError(message: string): Error {
  const error = new Error(message);
  Object.defineProperty(error, SEARCH_INDEX_INTEGRITY_ERROR, { value: true });
  return error;
}

const REBUILDABLE_SQLITE_ERRORS = new Set(["SQLITE_CORRUPT", "SQLITE_NOTADB", "SQLITE_FORMAT"]);

/** Only unrecoverable SQLite corruption may trigger deleting and rebuilding the cache file; lock contention and foreign space ownership must propagate. */
export function isRebuildableSearchDbError(error: unknown): boolean {
  if (error && typeof error === "object" && SEARCH_INDEX_INTEGRITY_ERROR in error) return true;
  const name = sqliteErrorName(error);
  return typeof name === "string" && REBUILDABLE_SQLITE_ERRORS.has(name);
}

/**
 * A connection to the Home's rebuildable `search/search.db`, for the search index and the indexes kept beside it (the overview index,
 * the knowledge cards' words): a file that fails its integrity check or is not SQLite is deleted and made again empty, since everything
 * in it is rebuilt from its owners. Lock contention and foreign space ownership are thrown as they are.
 */
export function openSearchStoreDatabase(homeDirectory: string, what: string): DatabaseSync {
  const path = homeSqlitePath(homeDirectory, TEXT_SEARCH_STORE);
  const open = (): DatabaseSync => {
    const handle = openHomeSqliteDatabase(homeDirectory, TEXT_SEARCH_STORE, undefined, {
      busyTimeoutMs: 5000,
      journalMode: "wal",
      synchronous: "NORMAL",
    });
    try {
      const check = prepareFtsStatement(handle, "PRAGMA quick_check").all() as Row[];
      if (!check.every(row => Object.values(row).every(value => value === "ok"))) {
        throw searchIndexIntegrityError(`${what} failed integrity check`);
      }
      return handle;
    } catch (error) {
      try { handle.close(); } catch { /* closing failed handle */ }
      throw error;
    }
  };
  try {
    return open();
  } catch (error) {
    if (!isRebuildableSearchDbError(error)) throw error;
    assertSafeSqlitePath(homeDirectory, path);
    for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
      const target = path + suffix;
      const stat = lstatSync(target, { throwIfNoEntry: false });
      if (stat && stat.isFile()) rmSync(target, { force: true });
    }
    return open();
  }
}

/** FTS writes may leave a 64-bit internal rowid on the connection. Even UPDATE/DELETE run() returns it. */
export function prepareFtsStatement(db: DatabaseSync, sql: string) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}

/**
 * Rank an owner's supplied texts with the system search tokenizer and SQLite's FTS5 rank.
 * The caller gets the original zero-based positions of every match. A per-call index keeps
 * private memory and fetched paragraphs out of the persistent project search catalog.
 */
export function rankTextCandidates(query: string, candidates: readonly string[]): number[] {
  if (typeof query !== "string" || !Array.isArray(candidates) || !candidates.every(text => typeof text === "string")) {
    throw new TypeError("Full-text ranking requires a query and an array of texts");
  }
  const expression = relatedQueryPlan(query) ?? searchQueryPlan(query)?.expression;
  if (!expression || !candidates.length) return [];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE VIRTUAL TABLE candidates USING fts5(terms, content=''); BEGIN");
    const insert = prepareFtsStatement(db, "INSERT INTO candidates(rowid, terms) VALUES (?, ?)");
    for (const [position, candidate] of candidates.entries()) insert.run(position + 1, searchTokens(candidate));
    db.exec("COMMIT");
    const matches = db.prepare("SELECT rowid FROM candidates WHERE candidates MATCH ? ORDER BY rank, rowid").all(expression);
    return matches.map(row => Number(row.rowid) - 1);
  } finally {
    db.close();
  }
}
