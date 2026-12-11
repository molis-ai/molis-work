import { DatabaseSync } from "node:sqlite";
import { prepareFtsStatement } from "./fts-statement.js";
import { relatedQueryPlan, searchQueryPlan, searchTokens } from "./text-search-index.js";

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
