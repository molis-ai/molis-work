import type { PartitionPluginDatabaseDeclaration, PluginModelResult, PluginModelRetry, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PRESENTATION_VALUES_INPUT_SCHEMA, definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { PresentationDeclaration, PresentationOverview, PresentationValues, PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { PagesSql, PagesSqlValue } from "./store.js";
import { PAGE_REQUEST_PROPERTIES, pageSize as contractPageSize } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { InvalidateTopic, Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPagesSync, finishMappedPage, pageOutputSchema, parseJsonTupleCursor, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { MAX_BODY_CHARS, generationErrors, generationWords, pagesErrors } from "./document.js";
import type { GenerationFailure } from "./document.js";
import { randomUUID } from "node:crypto";
import type { PagesBody, PagesCommentAnchor, PagesCommentMessage, PagesCommentThread, PagesGenerationRecord, PagesRecord } from "./contract.js";
import type { AppendPagesComment, NewDocument } from "./action-schema.js";
import { readPagesText } from "./schema-attrs.js";

/** The Pages baseline defines the schema for new stores and the expected version and column order for existing stores. */
const PAGES_SCHEMA = `
 CREATE TABLE pages_editor_versions(id TEXT PRIMARY KEY,version INTEGER NOT NULL);
  CREATE TABLE pages (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body_json TEXT NOT NULL,
    -- When each top-level block was added and last changed ({[block id]: {added_at_version, changed_at_version}}): what a save made on an older read merges by.
    block_stamps_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL,
    folder_id TEXT NOT NULL DEFAULT '',
    starred INTEGER NOT NULL DEFAULT 0,
    goal_id TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE page_comments (page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, thread_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(page_id,thread_id));
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE page_generations (request_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, record_json TEXT NOT NULL);
  CREATE INDEX pages_directory_order ON pages(-starred, -unixepoch(updated_at), lower(title), id);
  CREATE INDEX pages_folder_order ON folders(lower(title), id);
  CREATE INDEX pages_comment_order ON page_comments(page_id, created_at, thread_id);
  CREATE INDEX pages_generation_order ON page_generations(updated_at, request_id);
  -- What an edit by an agent or a workflow replaced, kept a while so the person can take that edit back (single use) and see what it did.
  CREATE TABLE page_changes (change_id TEXT PRIMARY KEY, page_id TEXT NOT NULL, to_version INTEGER NOT NULL, before_json TEXT NOT NULL, before_text TEXT NOT NULL, after_text TEXT NOT NULL, created_at TEXT NOT NULL);
  -- One-time creation tokens for pages.discard (C-08, Decision 88 / Ruling 28 D1): binds discard to the exact creation call and version.
  CREATE TABLE page_creations (token TEXT PRIMARY KEY, page_id TEXT NOT NULL, created_version INTEGER NOT NULL, created_at TEXT NOT NULL);
  -- A deleted document with its comments, kept a while so the person can put it back (single use).
  CREATE TABLE page_removals (removal_id TEXT PRIMARY KEY, page_id TEXT NOT NULL, row_json TEXT NOT NULL, comments_json TEXT NOT NULL, template_key TEXT, created_at TEXT NOT NULL);
  -- The documents kept as templates. A row comes and goes in the same transaction as a write of its document, which is what sync follows.
  CREATE TABLE page_templates (page_id TEXT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE, template_key TEXT NOT NULL);
  -- The pictures documents hold, each kept once by its bytes; a body only refers to them (pictures.ts). unused_since: when no document was found to show it.
  CREATE TABLE page_pictures (sha256 TEXT PRIMARY KEY, media_type TEXT NOT NULL, bytes BLOB NOT NULL, unused_since TEXT);
`;
/**
 * Pages' library in each partition it is enabled in (`databases.partition`, U2): `<partition root>/libraries/<plugin_uuid>.db`, given to that
 * partition's instance as `services.database`. Deleting the partition deletes the file. A document's fixed versions are kept through
 * `services.fixedVersions` (`artifact:write`), in the platform's own table of this library; the document's row never records them.
 */
export const PAGES_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "pages.project-deletion.data" }, order: 10 }, version: 1,
  read_permission: "pages:read", write_permission: "pages:write", schema: PAGES_SCHEMA };

export const PAGES_SUBJECT_KIND = "pages_document";
export const PAGES_FOLDER_KIND = "pages_folder";

export function pagesDisplayTitle(subject: { id: string; title: string }, kind = PAGES_SUBJECT_KIND): string {
  const key = kind === PAGES_FOLDER_KIND ? "pages.folder.untitled" : "pages.doc.untitled";
  return subject.title || tryUiText(key) || subject.id;
}

/** The project home's part of Pages: the documents edited last, and `pages.create` as the place to start. */
export const pagesPresentationOverview = definePresentationOverviewAction("pages.presentation.overview", "文档首页概况", ["pages:read"]);
const PAGES_STARTS = [{ capability_id: "pages.create" }];

const DISPLAY_FIELDS = ["title", "updated_at"] as const;
export const pagesPresentation: PresentationDeclaration = {
  objects: [PAGES_SUBJECT_KIND, PAGES_FOLDER_KIND].map(kind => ({ kind,
    fields: [{ key: "title", role: "title" }, { key: "updated_at", role: "updated_at" }],
    forms: { chip: { fields: ["title"] }, row: { fields: DISPLAY_FIELDS }, card: { fields: DISPLAY_FIELDS } }, text: { lines: DISPLAY_FIELDS } })),
  overview: { capability_id: pagesPresentationOverview.capability_id, start: PAGES_STARTS },
};
const valuesReader = definePresentationValuesAction("pages.presentation.values",
  [PAGES_SUBJECT_KIND, PAGES_FOLDER_KIND], "文档与文件夹的名称和修改时间", ["pages:read"]);

// Pages grants metadata access for up to 50 targets in a single delegated read (S-pages-delegation).
export const pagesPresentationValues: typeof valuesReader = { ...valuesReader, action: { ...valuesReader.action,
  input_schema: { ...PRESENTATION_VALUES_INPUT_SCHEMA, properties: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties,
    subjects: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties.subjects, maxItems: 50 } } } } };

/** One bounded metadata read for both kinds. Never load document bodies just to name or date a document. */
export function readPagesPresentation(db: PagesSql, input: PresentationValuesInput): PresentationValues {
  const selects: string[] = [], parameters: PagesSqlValue[] = [];
  for (const [kind, table, revision] of [[PAGES_SUBJECT_KIND, "pages", "version"], [PAGES_FOLDER_KIND, "folders", "updated_at"]]) {
    const ids = [...new Set(input.subjects.filter(subject => subject.kind === kind).map(subject => subject.id))];
    if (!ids.length) continue;
    selects.push(`SELECT ? AS kind, id, title, updated_at, ${revision} AS revision FROM ${table} WHERE id IN (${sqlPlaceholders(ids.length)})`);
    parameters.push(kind, ...ids);
  }
  const rows = new Map((selects.length ? db.all(selects.join(" UNION ALL "), parameters) : []).map(row => [JSON.stringify([row.kind, row.id]), row]));
  return { items: input.subjects.map(subject => {
    if (subject.kind !== PAGES_SUBJECT_KIND && subject.kind !== PAGES_FOLDER_KIND) return { subject, revision: "0", state: "forbidden" };
    const row = rows.get(JSON.stringify([subject.kind, subject.id]));
    if (!row) return { subject, revision: "0", state: "deleted" };
    // `bindPresentationValuesHandler` keeps only the fields the caller asked for.
    return { subject, revision: String(row.revision), state: "ok",
      values: { title: pagesDisplayTitle({ id: subject.id, title: String(row.title) }, subject.kind), updated_at: String(row.updated_at) } };
  }) };
}

/**
 * The documents, the one edited last first, in the list's own order of time (its index answers this without a body). Templates are left out: the
 * Pages page and the workbench directory keep them in a group of their own, apart from the documents.
 */
export function readPagesOverview(db: PagesSql): PresentationOverview {
  const recent = db.all(`SELECT id FROM pages WHERE id NOT IN (SELECT page_id FROM page_templates)
    ORDER BY -unixepoch(updated_at), lower(title), id`);
  return { summary: { key: recent.length ? "pages.presentation.summary" : "pages.presentation.empty" },
    subjects: recent.map(row => ({ kind: PAGES_SUBJECT_KIND, id: String(row.id) })), start: PAGES_STARTS };
}

export const PAGES_GENERATION_KIND = "pages_generation";
const destinations = {
  document: { kind: PAGES_SUBJECT_KIND, topics: ["self", "search", "home"] },
  made: { kind: PAGES_SUBJECT_KIND, topics: ["self", "search", "home"], objects: "made" },
  gone: { kind: PAGES_SUBJECT_KIND, topics: ["self", "search", "home"], objects: "gone" },
  // A pin is kept beside the document, which stays as it was.
  pin: { kind: PAGES_SUBJECT_KIND, topics: ["self", "search", "home"], objects: "same" },
  folder: { kind: PAGES_FOLDER_KIND, topics: ["view:directory"] },
  // Kept beside it too: what is said about a document is not the document.
  comments: { kind: PAGES_SUBJECT_KIND, topics: ["view:comments"], objects: "same" },
  generation: { kind: PAGES_GENERATION_KIND, topics: ["self"] },
} as const satisfies Record<string, { kind: string; topics: readonly InvalidateTopic[]; objects?: "made" | "gone" | "same" }>;
type Change = keyof typeof destinations;
export type RecordChange = (change: Change, id: string) => void;

/** One collector per transaction. A rejected write discards it, including changes recorded before a later failure. */
export function createPagesChanges() {
  const changed = new Map<Change, Set<string>>();
  const record: RecordChange = (change, id) => {
    const ids = changed.get(change) ?? new Set<string>();
    ids.add(id);
    changed.set(change, ids);
  };
  const publish = (ui: Pick<PluginUiClient, "invalidate"> | undefined): void => {
    for (const [change, ids] of changed) {
      const { kind, ...said } = destinations[change];
      try { ui?.invalidate({ ...said, subjects: Array.from(ids, id => ({ kind, id })) }); }
      catch { return; } // The call or the activation can end after commit. Keep the successful write's receipt.
    }
  };
  return { record, publish };
}

export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageOutput = (item: object) => pageOutputSchema(item);

export function pageSize(input: PageRequest): number {
  return contractPageSize(input.page_size, 50);
}

type Row = Readonly<Record<string, unknown>>;
type Key = string | number;

/** Each order expression comes from the store. The cursor contains its SQLite values, never its SQL or a row offset. */
export function readPage<T>(db: PagesSql, request: PageRequest, table: string, order: readonly string[], item: (row: Row) => T,
  options: { descending?: boolean; filter?: { column: string; value: string } } = {}): Page<T> {
  const size = pageSize(request), { filter, descending } = options;
  const predicates: string[] = [], values: PagesSqlValue[] = [];
  if (filter) { predicates.push(filter.column + " = ?"); values.push(filter.value); }
  const key = parseJsonTupleCursor(
    request.cursor,
    raw => (Array.isArray(raw) && raw.length === order.length && raw.every((part): part is Key => typeof part === "string" || Number.isFinite(part)) ? raw : null),
    () => { throw pagesErrors.invalid("Invalid page cursor", { key: "common.error.invalid" }); },
  );
  if (key) {
    predicates.push(`(${order.join(", ")}) ${descending ? "<" : ">"} (${sqlPlaceholders(order.length)})`);
    values.push(...key);
  }
  const columns = order.map((column, i) => `${column} AS key${i}`);
  const ordering = order.map(column => column + (descending ? " DESC" : " ASC"));
  const where = predicates.length ? " WHERE " + predicates.join(" AND ") : "";
  const rows = db.all(`SELECT *, ${columns.join(", ")} FROM ${table}${where} ORDER BY ${ordering.join(", ")} LIMIT ?`, [...values, size + 1]);
  return finishMappedPage(rows, size, row => order.map((_, i) => row[`key${i}`]), item);
}

/** Search, file entries and artifact backlinks have whole-collection contracts. */
export function allItems<T>(read: (request: PageRequest) => Page<T>, signal?: AbortSignal): T[] {
  return collectPagesSync(cursor => read({ cursor: cursor ?? null }), signal ? { signal } : undefined);
}

type StoredThread = Omit<PagesCommentThread, "detached">;

/** Reads the current document's marks; there is no text-search reattachment. */
export function pageAnnotations(body: PagesRecord["body"]): Map<string, { text: string; excerpt: string }> {
  const marks = new Map<string, { text: string; excerpt: string }>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const node = value as { text?: string; marks?: Array<{ type: string; attrs?: { id?: string; text?: string } }>; content?: unknown[] };
    for (const mark of node.marks ?? []) if (mark.type === "comment" && mark.attrs?.id) {
      const previous = marks.get(mark.attrs.id);
      marks.set(mark.attrs.id, { text: String(mark.attrs.text ?? ""), excerpt: (previous?.excerpt ?? "") + (node.text ?? "") });
    }
    node.content?.forEach(visit);
  };
  visit(body);
  return marks;
}

/** The Pages-owned discussion log is independent of document versions, so replies cannot overwrite edits. */
export class PagesComments {
  constructor(private readonly db: PagesSql, private readonly atomically: <T>(run: () => T) => T,
    private readonly page: (id: string) => PagesRecord, private readonly changed?: RecordChange) {}

  list(pageId: string, request: PageRequest = {}): Page<PagesCommentThread> {
    const page = this.page(pageId);
    const marks = pageAnnotations(page.body);
    return readPage(this.db, request, "page_comments", ["created_at", "thread_id"],
      row => this.present(JSON.parse(String(row.body)) as StoredThread, marks), { filter: { column: "page_id", value: pageId } });
  }

  get(pageId: string, threadId: string): PagesCommentThread {
    const page = this.page(pageId);
    const row = this.db.get("SELECT body FROM page_comments WHERE page_id=? AND thread_id=?", [pageId, threadId]);
    if (!row) throw pagesErrors.not_found("Comment thread not found", { key: "pages.error.comment-not-found" });
    return this.present(JSON.parse(String(row.body)) as StoredThread, pageAnnotations(page.body));
  }

  append(input: AppendPagesComment): PagesCommentThread {
    return this.atomically(() => {
      const page = this.page(input.page_id);
      let thread = this.read(input.page_id, input.thread_id);
      const body = input.body.trim();
      if (!body) throw pagesErrors.invalid("Empty comment body", { key: "pages.error.comment-empty" });
      const prior = thread?.messages.find(message => message.author === "user" && message.request_id === input.request_id);
      if (prior) {
        if (prior.body !== body || prior.reply_to !== input.reply_to) throw pagesErrors.invalid("Comment or reply target changed on replay", { key: "pages.error.comment-changed" });
        return this.present(thread!, pageAnnotations(page.body));
      }
      if (!thread) {
        const asked = input.anchor ?? { kind: "document" };
        // Anchored on the body as it is now. A paragraph gone meanwhile keeps the comment, shown as 「原文已不在」 (`detached`).
        const mark = asked.kind === "text" ? pageAnnotations(page.body).get(asked.mark_id ?? "") : null;
        const picked = asked.kind === "text" ? asked.excerpt?.trim() ?? "" : "";
        const anchor: PagesCommentAnchor = { kind: asked.kind, excerpt: mark?.excerpt || picked || page.title,
          ...(asked.kind === "text" ? { mark_id: asked.mark_id } : {}) };
        thread = { thread_id: input.thread_id, page_id: page.id, revision: 0, anchor, messages: [] };
        // An explicit reply starts a discussion about an existing annotation; its text remains in the document.
        if (mark?.text) thread = { ...thread, messages: [{ message_id: `annotation-${asked.mark_id}`, author: "annotation",
          body: mark.text, created_at: page.updated_at, request_id: `annotation-${asked.mark_id}` }] };
      }
      if (input.reply_to && !thread.messages.some(message => message.message_id === input.reply_to)) throw pagesErrors.invalid("Reply target is missing from this thread", { key: "pages.error.reply-target-missing" });
      const next: StoredThread = { ...thread, revision: thread.revision + 1, messages: [...thread.messages, {
        message_id: randomUUID(), author: "user", body, request_id: input.request_id, created_at: new Date().toISOString(),
        ...(input.reply_to ? { reply_to: input.reply_to } : {}),
      }] };
      this.save(next);
      return this.present(next, pageAnnotations(page.body));
    });
  }

  reply(pageId: string, threadId: string, message: PagesCommentMessage): PagesCommentThread {
    return this.atomically(() => {
      const page = this.page(pageId);
      const thread = this.read(pageId, threadId);
      if (!thread) throw pagesErrors.not_found("Original comment thread not found", { key: "pages.error.comment-not-found" });
      const prior = thread.messages.find(item => item.author === "assistant" && item.request_id === message.request_id && item.run_id === message.run_id);
      if (prior) return this.present(thread, pageAnnotations(page.body));
      if (!message.body.trim() || !message.run_id || !message.work_id || !thread.messages.some(item => item.message_id === message.reply_to)) throw pagesErrors.invalid("Invalid assistant reply, source run or target message", { key: "common.error.invalid" });
      const next = { ...thread, revision: thread.revision + 1, messages: [...thread.messages, message] };
      this.save(next);
      return this.present(next, pageAnnotations(page.body));
    });
  }

  private read(pageId: string, threadId: string): StoredThread | null {
    const row = this.db.get("SELECT body FROM page_comments WHERE page_id=? AND thread_id=?", [pageId, threadId]);
    return row ? JSON.parse(String(row.body)) as StoredThread : null;
  }
  private save(thread: StoredThread): void {
    this.db.run("INSERT INTO page_comments(page_id,thread_id,body,created_at) VALUES (?,?,?,?) ON CONFLICT(page_id,thread_id) DO UPDATE SET body=excluded.body",
      [thread.page_id, thread.thread_id, JSON.stringify(thread), new Date().toISOString()]);
    this.changed?.("comments", thread.page_id);
  }
  private present(thread: StoredThread, marks: ReturnType<typeof pageAnnotations>): PagesCommentThread {
    return { ...thread, detached: thread.anchor.kind === "text" && !marks.has(thread.anchor.mark_id ?? "") };
  }
}

/** Duration a `running` generation row holds its lease before a crash recovery or retry may supersede it. */
export const GENERATION_LEASE_MS = 180_000;

const INTERRUPTED_GENERATION = { failure: "interrupted" as const, message: "Document generation was interrupted" };

type AnswerFlags = Pick<PluginModelResult, "json_invalid" | "truncated">;
type GenerationReceipt = PagesGenerationRecord & { failure?: GenerationFailure; answer?: AnswerFlags };

/** Only the fact that the model answered and its flags go on the receipt. The text and check belong to this activation. */
export interface PendingGenerationSave {
  request: PagesGenerationRecord;
  saving: boolean;
  readonly text: string;
  readonly flags: AnswerFlags;
  readonly retry: PluginModelRetry;
}

function receipt(row: Readonly<Record<string, unknown>>): GenerationReceipt {
  return JSON.parse(String(row.record_json)) as GenerationReceipt;
}

/** Pages keeps its own failure kind with the original diagnostic. The public action returns
 * a string in the reader's language. External messages remain literal, even when identical. */
function readGeneration({ failure, answer, ...stored }: GenerationReceipt): PagesGenerationRecord {
  // Only the flag the person needs to see leaves the receipt: the answer stopped at the model's output limit.
  const record = answer?.truncated ? { ...stored, truncated: true as const } : stored;
  if (!failure || !Object.hasOwn(generationWords, failure) || !record.error) return record;
  const args = failure === "too_large" ? { limit: MAX_BODY_CHARS } : undefined;
  return { ...record, error: readPagesText(generationWords[failure], record.error, args) };
}

/** Whether a `running` generation timestamp is still within its active lease window. */
export function isGenerationLeaseActive(updatedAt: string, nowMs = Date.now()): boolean {
  const updatedMs = Date.parse(updatedAt);
  return Number.isFinite(updatedMs) && nowMs - updatedMs < GENERATION_LEASE_MS;
}

/** What a generation attempt is remembered by: one request, in the state it was last written. */
const attemptKey = (record: Pick<PagesGenerationRecord, "request_id" | "updated_at">) => `${record.request_id}\u0000${record.updated_at}`;

/**
 * The generation receipts of a Pages store: one row per request, a lease while it runs, and the memory of which attempts this
 * instance started. `PagesStore` extends it, so the receipts and the documents they produce share one connection and one unit of work.
 */
export abstract class PagesGenerationStore {
  /** `attempts` is the memory of the generation calls one plugin instance (or one own-connection store family) started. */
  constructor(protected readonly db: PagesSql, protected readonly attempts: Map<string, boolean>, protected readonly atomically: <T>(run: () => T) => T,
    protected readonly changed?: RecordChange) {}

  abstract get(id: string): PagesRecord;
  abstract create(input: Pick<NewDocument, "title" | "body">): PagesRecord;

  /** Memory only: a refused call releases only this instance's attempt, including after reopening its Store. */
  releaseGenerationAttempt(record: Pick<PagesGenerationRecord, "request_id" | "updated_at">): void {
    const key = attemptKey(record);
    if (this.attempts.has(key)) this.attempts.set(key, false);
  }

  private storedGeneration(requestId: string): GenerationReceipt | null {
    const row = this.db.get("SELECT record_json FROM page_generations WHERE request_id = ?", [requestId]);
    return row ? receipt(row) : null;
  }

  generation(requestId: string): PagesGenerationRecord | null {
    const stored = this.storedGeneration(requestId);
    return stored && readGeneration(stored);
  }

  generations(request: PageRequest = {}): Page<PagesGenerationRecord> {
    return readPage(this.db, request, "page_generations", ["updated_at", "request_id"],
      row => readGeneration(receipt(row)), { descending: true });
  }

  beginGeneration(record: PagesGenerationRecord): PagesGenerationRecord {
    const started = this.atomically((): { replayed: PagesGenerationRecord } | { prior: PagesGenerationRecord | null; next: PagesGenerationRecord } => {
      const stored = this.storedGeneration(record.request_id);
      const prior = stored && readGeneration(stored);
      if (prior && prior.request_hash !== record.request_hash) throw generationErrors.changed();
      if (prior?.status === "completed") return { replayed: prior };
      // Time is only a fallback for an unknown attempt after restart. A live model call owns its request until it ends.
      if (prior?.status === "running" && (this.attempts.get(attemptKey(prior)) ?? isGenerationLeaseActive(prior.updated_at))) {
        throw generationErrors.busy();
      }
      // An answer held for a save-only retry does not outlive the plugin's run: after a restart the person's retry asks again, and
      // the flags of the lost answer do not carry over.
      const { truncated: _lost, ...base } = prior ?? record;
      const next = { ...base, status: "running" as const, error: null, updated_at: new Date(Math.max(Date.now(), prior ? Date.parse(prior.updated_at) + 1 : 0)).toISOString() };
      this.saveGeneration(next);
      return { prior, next };
    });
    if ("replayed" in started) return started.replayed;
    if (started.prior) this.attempts.delete(attemptKey(started.prior));
    this.attempts.set(attemptKey(started.next), true);
    return started.next;
  }

  completeGeneration(record: PagesGenerationRecord, body: PagesBody, answer?: AnswerFlags, onReplay?: () => void): PagesRecord {
    const document = this.atomically(() => {
      const prior = this.storedGeneration(record.request_id);
      if (prior?.status === "completed" && prior.document_id) {
        onReplay?.();
        return this.get(prior.document_id);
      }
      const writable = prior?.status === "running" || (prior?.status === "failed" && !!prior.answer);
      if (!writable || prior.status !== record.status || prior.updated_at !== record.updated_at || prior.request_hash !== record.request_hash) {
        throw generationErrors.superseded();
      }
      const created = this.create({ title: record.title, body });
      this.saveGeneration({ ...record, answer, status: "completed", document_id: created.id, error: null, updated_at: new Date().toISOString() });
      return created;
    });
    this.attempts.delete(attemptKey(record));
    return document;
  }

  /** Running generations left behind past their lease after a crash are marked failed on startup so sync and retries recover cleanly. */
  recoverExpiredGenerations(nowMs = Date.now()): number {
    return this.atomically(() => {
      const rows = this.db.all("SELECT request_id, updated_at, record_json FROM page_generations WHERE json_extract(record_json, '$.status') = 'running'");
      let recovered = 0;
      for (const row of rows) {
        const record = receipt(row);
        if (this.attempts.get(attemptKey(record)) || isGenerationLeaseActive(record.updated_at, nowMs)) continue;
        this.failGeneration(record, INTERRUPTED_GENERATION, nowMs);
        recovered += 1;
      }
      return recovered;
    });
  }

  failGeneration(record: PagesGenerationRecord, reason: string | { failure?: GenerationFailure; message: string; answer?: AnswerFlags }, nowMs = Date.now()): PagesGenerationRecord | undefined {
    const { message, failure, answer } = typeof reason === "string" ? { message: reason } : reason;
    const priorMs = Date.parse(record.updated_at);
    const nextMs = Number.isFinite(priorMs) ? Math.max(nowMs, priorMs + 1) : nowMs;
    const next = { ...record, status: "failed" as const, error: [...message].slice(0, 500).join(""), updated_at: new Date(nextMs).toISOString() };
    const result = this.db.run("UPDATE page_generations SET updated_at = ?, record_json = ? WHERE request_id = ? AND updated_at = ? AND json_extract(record_json, '$.status') = 'running'",
      [next.updated_at, JSON.stringify({ ...next, failure, answer }), record.request_id, record.updated_at]);
    this.attempts.delete(attemptKey(record));
    if (!Number(result.changes)) return;
    this.changed?.("generation", record.request_id);
    return next;
  }

  private saveGeneration(record: GenerationReceipt): void {
    this.db.run("INSERT INTO page_generations (request_id, updated_at, record_json) VALUES (?, ?, ?) ON CONFLICT(request_id) DO UPDATE SET updated_at = excluded.updated_at, record_json = excluded.record_json",
      [record.request_id, record.updated_at, JSON.stringify(record)]);
    this.changed?.("generation", record.request_id);
  }
}
