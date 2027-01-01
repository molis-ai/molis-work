import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import type { DatabaseSync } from "node:sqlite";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { type KnowledgeCardsRequest, type KnowledgeCardMatch, type KnowledgeCardRecord, type KnowledgeCardStorePort, type KnowledgeReadReceipt } from "@molis-ai/molis-work-contracts/services/knowledge";
import {
  normalizeSearchText, openSearchStoreDatabase, prepareFtsStatement, relatedQueryPlan, searchQueryPlan, searchTokens, sqlPlaceholders,
  withHomeDatabase, withHomeTransaction, homeTransaction, type HomeDatabaseResult, type HomeTables,
} from "@molis-ai/molis-work-storage";

/**
 * Project knowledge's own records (specs/project-knowledge §4.3): one card per piece, with what organizing wrote and what the
 * person edited, how much organizing each project used per day, and who read which piece's original text (receipts, kept until
 * project deletion). No piece's text is kept. The records are the Home's facts, in `home.db` (113-4 ②); the cards' own words are indexed beside
 * the system search in the rebuildable `search.db`, with the same tokenizing (113-5 ⑥, `D2-04`: one full-text store, no `knowledge.db`).
 */
export const KNOWLEDGE_HOME_TABLES: HomeTables = { block: "home", owner: "horizontal/knowledge", schema: `
CREATE TABLE IF NOT EXISTS knowledge_cards (
  card_id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL, body TEXT NOT NULL,
  UNIQUE (project_id, kind, object_id)
);
CREATE INDEX IF NOT EXISTS knowledge_cards_excluded ON knowledge_cards (project_id) WHERE json_extract(body, '$.excluded') = 1;
CREATE TABLE IF NOT EXISTS knowledge_usage (
  project_id TEXT NOT NULL, day TEXT NOT NULL, pieces INTEGER NOT NULL, chars INTEGER NOT NULL, extra_pieces INTEGER NOT NULL, extra_chars INTEGER NOT NULL,
  PRIMARY KEY (project_id, day)
);
CREATE TABLE IF NOT EXISTS knowledge_receipts (
  receipt_id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_receipts_project ON knowledge_receipts (project_id, receipt_id);
CREATE INDEX IF NOT EXISTS knowledge_receipts_subject ON knowledge_receipts (project_id, kind, object_id, receipt_id);
`,
  // A deleted project's cards, its organizing usage and its read receipts; the cards' index rows go with the next open or the running Host.
  forgetProject: { id: "knowledge", label: { key: "workbench.project-deletion.knowledge" }, forget: (db, projectId) => { forgetCards(db, projectId); } } };

/**
 * The cards' words in `search.db`: a cache of `knowledge_cards`, keyed by its `card_id`, holding the title and the card's own text
 * (brief, keywords, section notes) and the hash of the card body they were made from, nothing else. Deleted with the file like
 * everything there, and filled again from `home.db`.
 */
const CARD_INDEX_SCHEMA = `
CREATE TABLE IF NOT EXISTS knowledge_card_index (
  card_id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL,
  body_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_card_index_project ON knowledge_card_index (project_id);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_card_fts USING fts5(title, body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 0', prefix='2 3');
`;

type Row = Record<string, unknown>;
type IndexTx = <T>(run: () => T) => T;
const cardText = (record: KnowledgeCardRecord) => [record.brief, record.keywords.join(" "), ...record.outline.map(note => `${note.title} ${note.summary}`)].join("\n");
const parseBody = <T>(row: Row): T => JSON.parse(String(row.body)) as T;

/** D0234: selection and pagination happen before JSON bodies leave SQLite. */
function cardPage(db: DatabaseSync, projectId: string, query: KnowledgeCardsRequest) {
  const clauses = ["project_id = ?"], values: Array<string | number> = [projectId];
  if (query.subject) { clauses.push("kind = ? AND object_id = ?"); values.push(query.subject.kind, query.subject.id); }
  if (query.subjects) {
    clauses.push("(kind, object_id) IN (SELECT json_extract(value, '$.kind'), json_extract(value, '$.id') FROM json_each(?))");
    values.push(JSON.stringify(query.subjects));
  }
  if (query.states?.length) { clauses.push(`json_extract(body, '$.state') IN (${sqlPlaceholders(query.states.length)})`); values.push(...query.states); }
  const where = clauses.join(" AND ");
  const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM knowledge_cards WHERE ${where}`).get(...values) as Row).n);
  const rows = db.prepare(`SELECT body FROM knowledge_cards WHERE ${where} ORDER BY card_id LIMIT ? OFFSET ?`)
    .all(...values, Math.max(1, query.limit ?? 50), Math.max(0, query.offset ?? 0)) as Row[];
  return { cards: rows.map(row => parseBody<KnowledgeCardRecord>(row)), total };
}

/** Minimal excluded-card identity read from `home.db` without opening `search.db` or waking dormant partitions. */
export interface ExcludedKnowledgeCard { readonly kind: string; readonly id: string; readonly plugin_id: string }

/** Reads all AI-excluded cards in `projectId` directly from `home.db` (`knowledge_cards` table owner API). */
export function excludedKnowledgeCards(home: string, projectId: string): ExcludedKnowledgeCard[] {
  return withHomeDatabase(home, KNOWLEDGE_HOME_TABLES, library =>
    (library.reader.prepare("SELECT kind, object_id, json_extract(body, '$.plugin_id') AS plugin_id FROM knowledge_cards WHERE project_id = ? AND json_extract(body, '$.excluded') = 1")
      .all(projectId) as Row[])
      .map(row => ({ kind: String(row.kind), id: String(row.object_id), plugin_id: String(row.plugin_id ?? "") })));
}

/** The card store: its records through the Home's `home` block, its words in `search.db` on a connection of its own. */
export function openKnowledgeCards(options: { homeDirectory: string }): KnowledgeCardStorePort {
  const home = options.homeDirectory;
  const read = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>): T => withHomeDatabase<T>(home, KNOWLEDGE_HOME_TABLES, library => work(library.reader));
  const write = <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>): T => withHomeTransaction<T>(home, KNOWLEDGE_HOME_TABLES, work);
  const index = openSearchStoreDatabase(home, "knowledge card index");
  const indexTransaction = <T>(run: () => T): T => homeTransaction(index, run as () => HomeDatabaseResult<T>, "Knowledge card index");
  try {
    index.exec(CARD_INDEX_SCHEMA);
    fillIndexWhenBehind(index, read, indexTransaction);
  } catch (error) {
    try { index.close(); } catch { /* closing failed handle */ }
    throw error;
  }
  const idOf = (db: DatabaseSync, projectId: string, subject: ActionSubject) =>
    (db.prepare("SELECT card_id FROM knowledge_cards WHERE project_id = ? AND kind = ? AND object_id = ?").get(projectId, subject.kind, subject.id) as Row | undefined)?.card_id;
  return {
    page: (projectId, query) => read(db => cardPage(db, projectId, query)),
    get: (projectId, subject) => read(db => {
      const row = db.prepare("SELECT body FROM knowledge_cards WHERE project_id = ? AND kind = ? AND object_id = ?").get(projectId, subject.kind, subject.id) as Row | undefined;
      return row ? parseBody<KnowledgeCardRecord>(row) : null;
    }),
    excluded: projectId => read(db => (db.prepare("SELECT kind, object_id FROM knowledge_cards WHERE project_id = ? AND json_extract(body, '$.excluded') = 1").all(projectId) as Row[])
      .map(row => ({ kind: String(row.kind), id: String(row.object_id) }))),
    list: projectId => read(db => (db.prepare("SELECT body FROM knowledge_cards WHERE project_id = ? ORDER BY card_id").all(projectId) as Row[]).map(row => parseBody<KnowledgeCardRecord>(row))),
    put: record => {
      const body = JSON.stringify(record);
      const cardId = write(db => {
        const existing = idOf(db, record.project_id, record.subject);
        if (existing === undefined) {
          return Number(db.prepare("INSERT INTO knowledge_cards (project_id, kind, object_id, body) VALUES (?, ?, ?, ?)").run(record.project_id, record.subject.kind, record.subject.id, body).lastInsertRowid);
        }
        db.prepare("UPDATE knowledge_cards SET body = ? WHERE card_id = ?").run(body, Number(existing));
        return Number(existing);
      });
      indexTransaction(() => indexCard(index, cardId, body));
    },
    remove: (projectId, subject) => {
      const cardId = write(db => {
        const existing = idOf(db, projectId, subject);
        if (existing !== undefined) db.prepare("DELETE FROM knowledge_cards WHERE card_id = ?").run(Number(existing));
        return existing;
      });
      if (cardId !== undefined) indexTransaction(() => unindexCard(index, Number(cardId)));
    },
    removeProject: projectId => {
      const removed = write(db => forgetCards(db, projectId));
      indexTransaction(() => unindexProject(index, projectId));
      return removed;
    },
    search: (projectId, query, limit, only) => searchCards(index, projectId, query, limit, only),
    related: (projectId, query, limit, only) => relatedToCards(index, projectId, query, limit, only),
    usage: (projectId, day) => read(db => {
      const row = db.prepare("SELECT * FROM knowledge_usage WHERE project_id = ? AND day = ?").get(projectId, day) as Row | undefined;
      return { day, pieces: Number(row?.pieces ?? 0), chars: Number(row?.chars ?? 0), extra_pieces: Number(row?.extra_pieces ?? 0), extra_chars: Number(row?.extra_chars ?? 0) };
    }),
    addUsage: (projectId, day, delta) => write(db => {
      db.prepare(`INSERT INTO knowledge_usage (project_id, day, pieces, chars, extra_pieces, extra_chars) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, day) DO UPDATE SET pieces = pieces + excluded.pieces, chars = chars + excluded.chars,
        extra_pieces = extra_pieces + excluded.extra_pieces, extra_chars = extra_chars + excluded.extra_chars`)
        .run(projectId, day, delta.pieces ?? 0, delta.chars ?? 0, delta.extra_pieces ?? 0, delta.extra_chars ?? 0);
    }),
    addReceipt: receipt => write(db => addReceipt(db, receipt)),
    receipts: (projectId, options) => read(db => receiptsOf(db, projectId, options)),
    close: () => index.close(),
  };
}

/** One card's words, from the body exactly as `home.db` keeps it, with that body's hash. */
function indexCard(index: DatabaseSync, cardId: number, body: string): void {
  unindexCard(index, cardId);
  const record = JSON.parse(body) as KnowledgeCardRecord, text = cardText(record);
  index.prepare("INSERT INTO knowledge_card_index (card_id, project_id, kind, object_id, title, text, body_hash) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(cardId, record.project_id, record.subject.kind, record.subject.id, record.title, text, sha256Hex(body));
  prepareFtsStatement(index, "INSERT INTO knowledge_card_fts (rowid, title, body) VALUES (?, ?, ?)").run(cardId, searchTokens(record.title), searchTokens(text));
}

function unindexCard(index: DatabaseSync, cardId: number): void {
  prepareFtsStatement(index, "DELETE FROM knowledge_card_fts WHERE rowid = ?").run(cardId);
  index.prepare("DELETE FROM knowledge_card_index WHERE card_id = ?").run(cardId);
}

function unindexProject(index: DatabaseSync, projectId: string): void {
  const ids = index.prepare("SELECT card_id FROM knowledge_card_index WHERE project_id = ?").all(projectId) as Row[];
  for (const row of ids) unindexCard(index, Number(row.card_id));
}

/**
 * The index holds exactly the cards `home.db` holds, each made from the body it holds now, or it is filled again from them: after
 * `search.db` was deleted or rebuilt, after a Home restore, after another process forgot a deleted project in `home.db`
 * (`forgetProject`), or after a write to `home.db` whose index write then failed (`put`, `remove`, `removeProject` write `home.db`
 * first). The cards are read in one statement, so the comparison and the refill use one snapshot of `home.db`; each card is compared
 * by its id and the hash of its body. A card changed in `home.db` while the refill ran is found by the check that follows it.
 */
function fillIndexWhenBehind(index: DatabaseSync, read: <T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>) => T, indexTransaction: IndexTx): void {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cards = read<Row[]>(db => db.prepare("SELECT card_id, body FROM knowledge_cards ORDER BY card_id").all() as Row[]);
    const indexed = index.prepare("SELECT card_id, body_hash FROM knowledge_card_index ORDER BY card_id").all() as Row[];
    const same = cards.length === indexed.length
      && cards.every((card, at) => Number(card.card_id) === Number(indexed[at]!.card_id) && sha256Hex(String(card.body)) === indexed[at]!.body_hash);
    if (same) return;
    indexTransaction(() => {
      prepareFtsStatement(index, "INSERT INTO knowledge_card_fts (knowledge_card_fts) VALUES ('delete-all')").run();
      index.exec("DELETE FROM knowledge_card_index");
      for (const card of cards) indexCard(index, Number(card.card_id), String(card.body));
    });
  }
}

/** Keep receipts until the owning project is deleted. A new read does not expire earlier evidence. */
function addReceipt(db: DatabaseSync, receipt: KnowledgeReadReceipt): void {
  db.prepare("INSERT INTO knowledge_receipts (project_id, at, kind, object_id, body) VALUES (?, ?, ?, ?, ?)")
    .run(receipt.project_id, receipt.at, receipt.subject.kind, receipt.subject.id, JSON.stringify(receipt));
}

function receiptsOf(db: DatabaseSync, projectId: string, options: { subject?: ActionSubject; limit: number; offset: number }): { receipts: KnowledgeReadReceipt[]; total: number } {
  const where = options.subject ? "project_id = ? AND kind = ? AND object_id = ?" : "project_id = ?";
  const args = options.subject ? [projectId, options.subject.kind, options.subject.id] : [projectId];
  const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM knowledge_receipts WHERE ${where}`).get(...args) as Row).n);
  const rows = db.prepare(`SELECT body FROM knowledge_receipts WHERE ${where} ORDER BY receipt_id DESC LIMIT ? OFFSET ?`).all(...args, options.limit, options.offset) as Row[];
  return { receipts: rows.map(row => parseBody<KnowledgeReadReceipt>(row)), total };
}

/** The project's cards, usage and receipts in `home.db`; how many cards went. Inside the caller's transaction. */
function forgetCards(db: DatabaseSync, projectId: string): number {
  const removed = Number(db.prepare("DELETE FROM knowledge_cards WHERE project_id = ?").run(projectId).changes);
  db.prepare("DELETE FROM knowledge_usage WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM knowledge_receipts WHERE project_id = ?").run(projectId);
  return removed;
}

/** Every term must be in the card's own words; pair matches are checked against the text, as the system search does. */
function searchCards(index: DatabaseSync, projectId: string, query: string, limit: number, only?: (subject: ActionSubject) => boolean): KnowledgeCardMatch[] {
  const plan = searchQueryPlan(query);
  if (!plan || limit < 1) return [];
  const found: KnowledgeCardMatch[] = [];
  // One pass over the ranking: `only` can pass over most of it, and a page at a time would match and rank it all again for each page.
  // CROSS JOIN, here and below: the match is made once, not once for each card of the project.
  for (const row of prepareFtsStatement(index, `SELECT c.kind, c.object_id, c.title, c.text, bm25(knowledge_card_fts, 4.0, 1.0) AS rank FROM knowledge_card_fts
    CROSS JOIN knowledge_card_index c ON c.card_id = knowledge_card_fts.rowid WHERE knowledge_card_fts MATCH ? AND c.project_id = ? ORDER BY rank, c.card_id`)
    .iterate(plan.expression, projectId) as Iterable<Row>) {
    const subject = { kind: String(row.kind), id: String(row.object_id) };
    if (only && !only(subject)) continue;
    const title = normalizeSearchText(String(row.title)).text, rest = normalizeSearchText(String(row.text)).text;
    if (!plan.runs.every(run => title.includes(run) || rest.includes(run))) continue;
    if (found.push({ subject, field: plan.runs.every(run => title.includes(run)) ? "title" : "card" }) === limit) break;
  }
  return found;
}

/** Some of the terms are in the card's own words, ranked by how many and how rare. */
function relatedToCards(index: DatabaseSync, projectId: string, query: string, limit: number, only?: (subject: ActionSubject) => boolean): ActionSubject[] {
  const plan = relatedQueryPlan(query), found: ActionSubject[] = [];
  if (!plan || limit < 1) return found;
  for (const row of prepareFtsStatement(index, `SELECT c.kind, c.object_id FROM knowledge_card_fts CROSS JOIN knowledge_card_index c ON c.card_id = knowledge_card_fts.rowid
    WHERE knowledge_card_fts MATCH ? AND c.project_id = ? ORDER BY bm25(knowledge_card_fts, 4.0, 1.0), c.card_id`).iterate(plan, projectId) as Iterable<Row>) {
    const subject = { kind: String(row.kind), id: String(row.object_id) };
    if (only && !only(subject)) continue;
    if (found.push(subject) === limit) break;
  }
  return found;
}
