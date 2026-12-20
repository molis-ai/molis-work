import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

import {
  foldSearchText, homeSqlitePath, normalizeSearchText, openSearchStoreDatabase, prepareFtsStatement, relatedQueryPlan, relatedTerms, searchQueryPlan,
  searchTokens, TEXT_SEARCH_STORE, type Normalized, type Run,
} from "@molis-ai/molis-work-storage";
import type { DatabaseSync } from "node:sqlite";
import type {
  SearchHitField,
  SearchIndexDocument,
  SearchIndexCatalogPage,
  SearchIndexMatch,
  SearchIndexPort,
  SearchIndexQuery,
  SearchIndexSourceRecord,
} from "@molis-ai/molis-work-contracts/services/search";

/**
 * Local full-text index for the system search (specs/archive/system-search §7). A technical cache: it holds only what a
 * source allowed to persist, can be deleted at any time, and is rebuilt from the owners.
 * Text is folded and split by the shared Home search store (`@molis-ai/molis-work-storage`).
 */
const SCHEMA_VERSION = "1";
const SNIPPET_BEFORE = 36;
const SNIPPET_LENGTH = 160;

type Row = Record<string, unknown>;
const str = (value: unknown): string => value == null ? "" : String(value);
const nullable = (value: unknown): string | null => value == null ? null : String(value);

function occurrences(field: Normalized, needles: readonly string[]): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  for (const needle of needles) {
    let from = 0;
    for (;;) {
      const at = field.text.indexOf(needle, from);
      if (at < 0) break;
      found.push([field.map[at]!, field.map[at + needle.length]!]);
      from = at + Math.max(1, needle.length);
    }
  }
  return found.sort((a, b) => a[0] - b[0]);
}

function snippetOf(original: string, around: number | null, ranges: Array<[number, number]>): { snippet: string; highlights: Array<[number, number]> } {
  if (!original) return { snippet: "", highlights: [] };
  let start = around === null ? 0 : Math.max(0, around - SNIPPET_BEFORE);
  // Start at a character boundary a reader recognizes when one is close.
  if (start > 0) {
    const boundary = original.slice(start, around ?? start).search(/[\s，。；：、,.;:!?！？]/u);
    if (boundary >= 0 && boundary < 12) start += boundary + 1;
  }
  const end = Math.min(original.length, start + SNIPPET_LENGTH);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < original.length ? "…" : "";
  const body = original.slice(start, end).replace(/\s+/gu, " ");
  // Whitespace folding keeps length only for single spaces; recompute offsets on the folded text.
  const raw = original.slice(start, end);
  const shift = (offset: number) => prefix.length + raw.slice(0, offset).replace(/\s+/gu, " ").length;
  const highlights = ranges.filter(([a, b]) => a >= start && b <= end).map(([a, b]) => [shift(a - start), shift(b - start)] as [number, number]);
  return { snippet: prefix + body + suffix, highlights };
}

/** How many of the best related documents get a snippet: about as many as one search can show. */
const RELATED_SNIPPETS = 30;
const MAX_SNIPPET_MARKS = 400;

/**
 * Where in a text most of the question's terms meet: the text around the occurrence that has the most different terms within
 * one snippet after it. Empty when none occurs in the text itself.
 */
function relatedSnippet(content: string, terms: readonly Run[]): string {
  const field = normalizeSearchText(content);
  const marks = occurrences(field, terms.map(term => term.text)).slice(0, MAX_SNIPPET_MARKS);
  if (!marks.length) return "";
  let best = marks[0]!, most = 0, right = 0;
  const counts = new Map<string, number>(), active = new Set<[number, number]>();
  const key = (mark: [number, number]) => content.slice(mark[0], mark[1]).toLowerCase();
  const ends = [...marks].sort((a, b) => a[1] - b[1]);
  for (let left = 0; left < marks.length;) {
    const mark = marks[left]!, position = mark[0];
    while (right < ends.length && ends[right]![1] <= position + SNIPPET_LENGTH - SNIPPET_BEFORE) {
      const entry = ends[right++]!;
      if (entry[0] < position) continue;
      active.add(entry); const value = key(entry); counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    if (counts.size > most) { most = counts.size; best = mark; }
    while (left < marks.length && marks[left]![0] === position) {
      const entry = marks[left++]!;
      if (!active.delete(entry)) continue;
      const value = key(entry), count = counts.get(value)! - 1;
      if (count) counts.set(value, count); else counts.delete(value);
    }
  }
  return snippetOf(content, best[0], marks).snippet;
}

/**
 * One project's documents holding some of the question's terms, best first (`SearchIndexPort.related`). With `snippets`, the
 * first ones carry the text around where most terms meet; a document whose owner shares only its summary carries none.
 */
function relatedDocuments(db: DatabaseSync, projectId: string, query: string, limit: number, snippets: boolean): Array<{ kind: string; object_id: string; snippet: string }> {
  const plan = relatedQueryPlan(query);
  if (!plan) return [];
  const rows = prepareFtsStatement(db, `SELECT d.doc_id, d.kind, d.object_id FROM search_fts JOIN search_documents d ON d.doc_id = search_fts.rowid
    WHERE search_fts MATCH ? AND d.project_id = ? ORDER BY bm25(search_fts, 8.0, 1.0) LIMIT ?`).all(plan, projectId, limit) as Row[];
  const terms = relatedTerms(query), texts = new Map<string, string>();
  const first = snippets ? rows.slice(0, RELATED_SNIPPETS).map(row => Number(row.doc_id)) : [];
  if (first.length) for (const row of prepareFtsStatement(db, `SELECT doc_id, content FROM search_documents WHERE content_policy = 'context' AND doc_id IN (${first.map(() => "?").join(",")})`).all(...first) as Row[]) {
    texts.set(str(row.doc_id), relatedSnippet(str(row.content), terms));
  }
  return rows.map(row => ({ kind: str(row.kind), object_id: str(row.object_id), snippet: texts.get(str(row.doc_id)) ?? "" }));
}

export interface TextSearchIndexOptions { homeDirectory: string }

function inTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const value = run(); db.exec("COMMIT"); return value; }
  catch (error) { try { db.exec("ROLLBACK"); } catch { /* already rolled back */ } throw error; }
}

/** Open (or create) the Home's search index. A missing, corrupt or outdated index is rebuilt empty. */
export function openTextSearchIndex(options: TextSearchIndexOptions): SearchIndexPort {
  const db = openSearchStoreDatabase(options.homeDirectory, "search index");
  // Page positions are bound to this index file, so a token from another Home's index is refused.
  const path = homeSqlitePath(options.homeDirectory, TEXT_SEARCH_STORE);
  try {
    inTransaction(db, () => {
      db.exec("CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      const version = (prepareFtsStatement(db, "SELECT value FROM search_meta WHERE key = 'schema'").get() as Row | undefined)?.value;
      if (version !== SCHEMA_VERSION) {
        db.exec("DROP TABLE IF EXISTS search_fts; DROP TABLE IF EXISTS search_documents; DROP TABLE IF EXISTS search_sources;");
        db.exec(`
      CREATE TABLE search_sources (
        source_key TEXT PRIMARY KEY, project_id TEXT, provider_id TEXT NOT NULL, capability_id TEXT NOT NULL,
        plugin_id TEXT NOT NULL, title TEXT NOT NULL, collection_revision TEXT, state TEXT NOT NULL, error TEXT, synced_at INTEGER, checked_at INTEGER
      );
      CREATE TABLE search_documents (
        doc_id INTEGER PRIMARY KEY, source_key TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL, project_id TEXT,
        revision TEXT NOT NULL, title TEXT NOT NULL, folded_title TEXT NOT NULL, folded_text TEXT NOT NULL, summary TEXT NOT NULL, content TEXT NOT NULL, updated_at TEXT, open_json TEXT, content_policy TEXT NOT NULL, content_truncated INTEGER NOT NULL,
        UNIQUE (source_key, kind, object_id)
      );
      CREATE INDEX search_documents_project ON search_documents (project_id);
      CREATE VIRTUAL TABLE search_fts USING fts5(title, body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 0', prefix='2 3');
    `);
        prepareFtsStatement(db, "INSERT OR REPLACE INTO search_meta (key, value) VALUES ('schema', ?)").run(SCHEMA_VERSION);
      }
    });
  } catch (error) {
    try { db.close(); } catch { /* closing failed handle */ }
    throw error;
  }

  const transaction = <T>(run: () => T): T => inTransaction(db, run);
  const fromSource = (row: Row): SearchIndexSourceRecord => ({ source_key: str(row.source_key), project_id: nullable(row.project_id), provider_id: str(row.provider_id),
    capability_id: str(row.capability_id), plugin_id: str(row.plugin_id), title: str(row.title),
    collection_revision: nullable(row.collection_revision), state: str(row.state) as SearchIndexSourceRecord["state"], error: nullable(row.error),
    synced_at: row.synced_at == null ? null : Number(row.synced_at), checked_at: row.checked_at == null ? null : Number(row.checked_at) });
  const openOf = (value: unknown) => { if (value == null) return null; try { return JSON.parse(String(value)) as SearchIndexDocument["open"]; } catch { return null; } };
  const fromDocument = (row: Row): SearchIndexDocument => ({ source_key: str(row.source_key), kind: str(row.kind), object_id: str(row.object_id), project_id: nullable(row.project_id),
    revision: str(row.revision), title: str(row.title), summary: str(row.summary), content: str(row.content), updated_at: nullable(row.updated_at), open: openOf(row.open_json),
    ...(row.content_truncated === 1 ? { content_truncated: true } : {}), content_policy: row.content_policy === "context" ? "context" : "summary" });

  const selectDocId = prepareFtsStatement(db, "SELECT doc_id FROM search_documents WHERE source_key = ? AND kind = ? AND object_id = ?");
  const insertDocument = prepareFtsStatement(db, `INSERT INTO search_documents (source_key, kind, object_id, project_id, revision, title, folded_title, folded_text, summary, content, updated_at, open_json, content_policy, content_truncated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateDocument = prepareFtsStatement(db, `UPDATE search_documents SET project_id = ?, revision = ?, title = ?, folded_title = ?, folded_text = ?, summary = ?, content = ?, updated_at = ?, open_json = ?, content_policy = ?, content_truncated = ? WHERE doc_id = ?`);
  const deleteFts = prepareFtsStatement(db, "DELETE FROM search_fts WHERE rowid = ?");
  const insertFts = prepareFtsStatement(db, "INSERT INTO search_fts (rowid, title, body) VALUES (?, ?, ?)");
  const deleteDocument = prepareFtsStatement(db, "DELETE FROM search_documents WHERE doc_id = ?");
  const dropDocuments = (where: string, value: string) => {
    const ids = prepareFtsStatement(db, `SELECT doc_id FROM search_documents WHERE ${where}`).all(value) as Row[];
    for (const row of ids) { deleteFts.run(Number(row.doc_id)); deleteDocument.run(Number(row.doc_id)); }
    return ids.length;
  };

  db.exec("CREATE INDEX IF NOT EXISTS search_sources_provider ON search_sources (provider_id, project_id); CREATE INDEX IF NOT EXISTS search_sources_project ON search_sources (project_id)");
  // FTS relevance is query-dependent. Rank compact keys once for each query and its readable sources;
  // a continuation seeks the ordering index and reads document bodies only as it advances. No cursor pins a DB handle.
  db.exec(`CREATE TEMP TABLE search_order (
    series INTEGER NOT NULL, rank REAL NOT NULL, stamp REAL NOT NULL, title TEXT NOT NULL, doc_id INTEGER NOT NULL,
    source_key TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL, revision TEXT NOT NULL, content_policy TEXT NOT NULL,
    PRIMARY KEY (series, rank, stamp, title, doc_id)
  ) WITHOUT ROWID`);
  const orders = new Map<string, number>();
  let sequence = 0;
  const dropOrder = prepareFtsStatement(db, "DELETE FROM temp.search_order WHERE series = ?");
  // Reclaim abandoned cursor scratch space using SQLite's configured page-cache budget. The current
  // query can always exceed that budget on disk and any reclaimed cursor can seek its keys again.
  const pageSize = Number(db.prepare("PRAGMA temp.page_size").get()!.page_size);
  const cache = Number(db.prepare("PRAGMA cache_size").get()!.cache_size);
  const cachePages = cache < 0 ? Math.ceil(-cache * 1024 / pageSize) : cache;
  const scratchPages = () => Number(db.prepare("PRAGMA temp.page_count").get()!.page_count) - Number(db.prepare("PRAGMA temp.freelist_count").get()!.freelist_count);

  return {
    sources: (filter = {}) => {
      const conditions: string[] = [], values: (string | null)[] = [];
      if (filter.project_id !== undefined) { conditions.push("project_id IS ?"); values.push(filter.project_id); }
      if (filter.provider_id !== undefined) { conditions.push("provider_id = ?"); values.push(filter.provider_id); }
      const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
      return (prepareFtsStatement(db, "SELECT * FROM search_sources" + where + " ORDER BY source_key").all(...values) as Row[]).map(fromSource);
    },
    source: key => { const row = prepareFtsStatement(db, "SELECT * FROM search_sources WHERE source_key = ?").get(key) as Row | undefined; return row ? fromSource(row) : null; },
    saveSource: record => {
      prepareFtsStatement(db, `INSERT INTO search_sources (source_key, project_id, provider_id, capability_id, plugin_id, title, collection_revision, state, error, synced_at, checked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_key) DO UPDATE SET plugin_id = excluded.plugin_id, title = excluded.title,
        collection_revision = excluded.collection_revision, state = excluded.state, error = excluded.error, synced_at = excluded.synced_at, checked_at = excluded.checked_at`)
        .run(record.source_key, record.project_id, record.provider_id, record.capability_id, record.plugin_id, record.title,
          record.collection_revision, record.state, record.error, record.synced_at, record.checked_at);
    },
    removeSource: key => transaction(() => { const removed = dropDocuments("source_key = ?", key); prepareFtsStatement(db, "DELETE FROM search_sources WHERE source_key = ?").run(key); return removed; }),
    removeProject: projectId => transaction(() => { const removed = dropDocuments("project_id = ?", projectId); prepareFtsStatement(db, "DELETE FROM search_sources WHERE project_id = ?").run(projectId); return removed; }),
    revisions: key => new Map((prepareFtsStatement(db, "SELECT kind, object_id, revision, content_policy FROM search_documents WHERE source_key = ?").all(key) as Row[])
      .map(row => [`${str(row.kind)}\u0000${str(row.object_id)}`, row.content_policy === "pending" ? null : str(row.revision)])),
    count: key => Number((prepareFtsStatement(db, "SELECT COUNT(*) AS n FROM search_documents WHERE source_key = ?").get(key) as Row).n),
    upsert: documents => transaction(() => {
      for (const document of documents) {
        const { title, summary, content } = document;
        const policy = document.context_pending ? "pending" : document.content_policy;
        const foldedTitle = foldSearchText(title);
        const foldedText = [foldedTitle, foldSearchText(summary), foldSearchText(content)].join("\n");
        const openJson = document.open ? JSON.stringify(document.open) : null;
        const existing = selectDocId.get(document.source_key, document.kind, document.object_id) as Row | undefined;
        let docId: number;
        if (existing) {
          docId = Number(existing.doc_id);
          updateDocument.run(document.project_id, document.revision, title, foldedTitle, foldedText, summary, content, document.updated_at, openJson, policy, Number(!!document.content_truncated), docId);
          deleteFts.run(docId);
        } else {
          docId = Number(insertDocument.run(document.source_key, document.kind, document.object_id, document.project_id, document.revision, title, foldedTitle, foldedText, summary, content,
            document.updated_at, openJson, policy, Number(!!document.content_truncated)).lastInsertRowid);
        }
        insertFts.run(docId, searchTokens(title), searchTokens(`${summary}\n${content}`));
      }
    }),
    remove: (key, keys) => transaction(() => {
      for (const item of keys) {
        const existing = selectDocId.get(key, item.kind, item.object_id) as Row | undefined;
        if (!existing) continue;
        deleteFts.run(Number(existing.doc_id)); deleteDocument.run(Number(existing.doc_id));
      }
    }),
    document: (key, kind, objectId) => {
      const row = prepareFtsStatement(db, "SELECT * FROM search_documents WHERE source_key = ? AND kind = ? AND object_id = ?").get(key, kind, objectId) as Row | undefined;
      return row ? fromDocument(row) : null;
    },
    catalog: (projectId, token, reader): SearchIndexCatalogPage => {
      const cursor = pageCursor(["integer"], reader ?? "search.index", ["search.catalog", path, projectId]);
      const after = cursor.decode(token)?.[0] ?? 0;
      const rows = prepareFtsStatement(db, `SELECT doc_id,source_key,kind,object_id,project_id,revision,title,summary,updated_at,open_json,content_policy,content_truncated,
        length(content) AS content_chars, length(trim(content, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) > 0 AS has_content
        FROM search_documents WHERE project_id = ? AND doc_id > ? ORDER BY doc_id LIMIT 201`).all(projectId, after) as Row[];
      const page = rows.slice(0, 200);
      return { entries: page.map(row => { const { content: _content, ...metadata } = fromDocument(row); return { ...metadata, content_chars: Number(row.content_chars), has_content: Boolean(row.has_content) }; }),
        next_cursor: rows.length > 200 ? cursor.encode(Number(page.at(-1)!.doc_id)) : null };
    },
    search: (input: SearchIndexQuery) => {
      const plan = searchQueryPlan(input.query);
      type Position = [number, number, string, number];
      const cursor = pageCursor(["number", "number", "text", "integer"], input.reader ?? "search.index", ["search.ranked", path, input.query, input.selection ?? input.sources, [...(input.kinds ?? [])].sort()]);
      // A search's page position is redone by searching again from the first page, so its refusal says so.
      const after = cursor.decode(input.cursor, () => new ActionError("actions.input_invalid", "Invalid search page cursor", { text_key: "workbench.search.error.cursor-stale" }));
      if (!plan || !input.sources.length) return { matches: [], next_cursor: null };
      const whole = foldSearchText(input.query.trim().replace(/\s+/gu, " "));
      const scope = JSON.stringify(input.sources), kinds = JSON.stringify(input.kinds ?? []);
      const orderKey = JSON.stringify([input.query, scope, kinds]);
      let series = orders.get(orderKey);
      orders.delete(orderKey);
      if (!after || series === undefined) {
        if (series !== undefined) dropOrder.run(series);
        while (orders.size && scratchPages() > cachePages) {
          const oldest = orders.entries().next().value!;
          dropOrder.run(oldest[1]);
          orders.delete(oldest[0]);
        }
        series = ++sequence;
        // Match source and kind permissions before ranking. A changed grant selects a different ordering.
        prepareFtsStatement(db, `INSERT INTO temp.search_order
            SELECT ?6, bm25(search_fts, 8.0, 1.0) - 6 * (instr(d.folded_title, ?1) > 0)
              - 2 * (instr(d.folded_title, ?1) = 1)
              - 2 * EXISTS (SELECT 1 FROM json_each(?2) WHERE instr(d.folded_title, value) > 0),
              -coalesce(julianday(d.updated_at), 0), d.title, d.doc_id, d.source_key, d.kind, d.object_id, d.revision, d.content_policy
            FROM search_fts JOIN search_documents d ON d.doc_id = search_fts.rowid
            WHERE search_fts MATCH ?3 AND EXISTS (SELECT 1 FROM json_each(?4) a
              WHERE d.source_key = json_extract(a.value, '$.source_key') AND (d.content_policy IN ('summary', 'pending')
                OR d.kind IN (SELECT value FROM json_each(a.value, '$.readable_kinds'))))
              AND (?5 = '[]' OR d.kind IN (SELECT value FROM json_each(?5)))
              AND NOT EXISTS (SELECT 1 FROM json_each(?2) WHERE instr(d.folded_text, value) = 0)`)
            .run({ "?1": whole, "?2": JSON.stringify(plan.runs), "?3": plan.expression, "?4": scope, "?5": kinds, "?6": series });
      }
      orders.set(orderKey, series);
      const position = "o.rank, o.stamp, o.title, o.doc_id";
      const rows = prepareFtsStatement(db, `SELECT d.doc_id, d.source_key, d.kind, d.object_id, d.project_id, d.revision, d.title, d.summary,
        d.content, d.content_policy, d.content_truncated, d.updated_at, d.open_json, o.rank, o.stamp FROM temp.search_order o
        CROSS JOIN search_documents d ON d.doc_id = o.doc_id AND d.source_key = o.source_key AND d.kind = o.kind
          AND d.object_id = o.object_id AND d.revision = o.revision AND d.content_policy = o.content_policy
        WHERE o.series = ?
          AND EXISTS (SELECT 1 FROM json_each(?) a
            WHERE d.source_key = json_extract(a.value, '$.source_key') AND (d.content_policy IN ('summary', 'pending')
              OR d.kind IN (SELECT value FROM json_each(a.value, '$.readable_kinds'))))
          ${after ? `AND (${position}) > (?, ?, ?, ?)` : ""} ORDER BY ${position}`).iterate(series, scope, ...(after ?? []));
      const matches: SearchIndexMatch[] = [];
      let last: Position | undefined;
      for (const row of rows) {
        if (matches.length === input.limit) return { matches, next_cursor: cursor.encode(...last!) };
        const document = fromDocument(row);
        const fields = { title: normalizeSearchText(document.title), summary: normalizeSearchText(document.summary), content: normalizeSearchText(document.content) };
        last = [Number(row.rank), Number(row.stamp), document.title, Number(row.doc_id)];
        // The whole query, when it appears as written, places and highlights the hit better than its parts.
        const needles = (field: Normalized) => whole && field.text.includes(whole) ? [whole] : plan.runs;
        const found = { title: occurrences(fields.title, needles(fields.title)), summary: occurrences(fields.summary, needles(fields.summary)),
          content: occurrences(fields.content, needles(fields.content)) };
        const field: SearchHitField = found.content.length ? "content" : found.summary.length ? "summary" : "title";
        const first = found[field][0] ?? [0, 0];
        const original = document[field];
        // A title-only hit shows where the body begins; a body hit shows the text around it.
        const view = field === "title" ? snippetOf(document.summary || document.content, null, []) : snippetOf(original, first[0], found[field]);
        matches.push({ source_key: document.source_key, kind: document.kind, object_id: document.object_id, project_id: document.project_id, revision: document.revision,
          title: document.title, updated_at: document.updated_at, open: document.open, score: -Number(row.rank), snippet: view.snippet, highlights: view.highlights,
          locator: { field, offset: first[0], length: first[1] - first[0], text: original.slice(first[0], first[1]) } });
      }
      orders.delete(orderKey);
      dropOrder.run(series);
      return { matches, next_cursor: null };
    },
    related: (projectId, query, limit, snippets = false) => relatedDocuments(db, projectId, query, limit, snippets),
    clear: () => transaction(() => {
      const removed = Number((prepareFtsStatement(db, "SELECT COUNT(*) AS n FROM search_documents").get() as Row).n);
      db.exec("INSERT INTO search_fts (search_fts) VALUES ('delete-all'); DELETE FROM search_documents; DELETE FROM search_sources;");
      return removed;
    }),
    close: () => db.close(),
  };
}

