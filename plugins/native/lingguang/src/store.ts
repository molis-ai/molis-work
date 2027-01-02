import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, collectPagesSync, defineErrorCodes, finishMappedPage, isRecord, ObjectChanges, pageWindow, parseJson, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { mergeWritten } from "@molis-ai/molis-work-plugin-sdk/merge";
import { firstSparkLine } from "./first-line.js";
import { sameCarriedRecord, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  LINGGUANG_SUMMARY_CHARS,
  sparkSummaryText,
  type LingguangConversation,
  type LingguangMessage,
  type LingguangMessageRole,
  type LingguangSource,
  type LingguangSpark,
  type LingguangSparkDetail,
  type LingguangSparkSummary,
  type LingguangStatus,
} from "./contract.js";

/**
 * The 灵光 store's one current schema (repository-anti-corruption §4.1): new stores are created from it, existing ones
 * must already be at its version. Each partition (the personal space or a project) has its own copy (`<partition>/libraries/<plugin_uuid>.db`),
 * so no row names its project; deleting a project takes its whole library with every brainstorm in it.
 */
export const LINGGUANG_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "lingguang.project-deletion.data" }, order: 80 }, version: 1, read_permission: "lingguang:read", write_permission: "lingguang:write", schema: `
  CREATE TABLE sparks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    source_json TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    spark_key TEXT NOT NULL UNIQUE,
    spark_ids_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE spark_requests (
    request_id TEXT PRIMARY KEY,
    spark_id TEXT NOT NULL
  );
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    body TEXT NOT NULL,
    truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated = 0 OR (truncated = 1 AND role = 'assistant')),
    created_at TEXT NOT NULL
  );
` };

/**
 * Lingguang's own error codes, every one `lingguang.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Lingguang keeps no status table of its own. Every status is the one Lingguang's own route answered before.
 */
export const lingguangErrors = defineErrorCodes("lingguang", {
  invalid: "invalid",
  not_found: "not_found",
  /** The spark changed since the caller read it. */
  conflict: "conflict",
  /** A request id was already used for another spark. */
  request_conflict: "conflict",
  /** The model answered with nothing; the input is kept and the person can try again. */
  empty_reply: "invalid",
}, { empty_reply: "retry" });

interface SparkRow {
  id: string;
  title: string;
  body: string;
  source_kind: string;
  source_json?: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

interface ConversationRow {
  id: string;
  spark_key: string;
  spark_ids_json: string;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: string;
  body: string;
  truncated: number;
  created_at: string;
}

type ConversationMessage = Omit<LingguangMessage, "conversation_id">;

export interface LingguangListInput {
  cursor?: string | null;
  page_size?: number;
}

export interface LingguangCreateInput {
  title?: string;
  body?: string;
  source?: LingguangSource;
  request_id?: string;
}

export interface LingguangUpdateInput {
  id: string;
  title?: string;
  /** A merge undo removes this particular title. A later title stays. */
  undo_title_from?: string;
  body?: string;
  /** The text the writer started from: what was saved since is merged in instead of overwritten (D6). */
  read?: { readonly body: string };
}

export interface LingguangConversationState {
  readonly conversation: LingguangConversation;
  readonly sparks: LingguangSpark[];
  readonly messages: LingguangMessage[];
}

/** The same SQL on the Runtime's read/transaction port, or a connection owned by a test or maintenance operation. */
interface LingguangSql {
  get(sql: string, parameters?: readonly LingguangSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly LingguangSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly LingguangSqlValue[]): { changes: number | bigint };
}
type LingguangSqlValue = string | number | null;

// SQLite's default ltrim handles only U+0020. Skip the same leading whitespace as String.trimStart before taking the bounded preview.
const LEADING_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

export interface LingguangStores {
  read<T>(run: (store: LingguangStore) => T): T;
  write<T>(run: (store: LingguangStore) => T): Promise<T>;
}

/** One partition's sparks: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class LingguangStore {
  constructor(private readonly db: LingguangSql, readonly partition: string, private readonly transaction: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {}

  /** What this write did to the sparks, for whoever waits for one of them: a discarded one is no longer there to be read or worked on. */
  readonly changes = new ObjectChanges();
  close(): void {
    this.release();
  }

  /** The kept sparks, newest first, each with its first line instead of its body: a list never reads whole bodies. */
  list(signal?: AbortSignal): LingguangSparkSummary[] {
    return collectPagesSync(cursor => this.listPage({ cursor: cursor ?? null }), signal ? { signal } : undefined);
  }

  listPage(page: LingguangListInput): Page<LingguangSparkSummary> {
    const { size, after } = pageWindow(page, 50, ["string", "integer"] as const, reason => {
      if (reason === "cursor") throw lingguangErrors.invalid("Spark page cursor is not valid", { key: "common.error.invalid" });
      throw new ActionError("actions.input_invalid", "Invalid page_size", { text_key: "common.error.invalid" });
    });
    const rows = this.db.all(`SELECT id, rowid AS position, title, substr(ltrim(body, ?), 1, ${LINGGUANG_SUMMARY_CHARS}) AS body, source_kind, source_json, status, created_at, updated_at
      FROM sparks WHERE status = 'inbox' ${after ? "AND (created_at, rowid) < (?, ?)" : ""}
      ORDER BY created_at DESC, rowid DESC LIMIT ?`, [LEADING_SPACE, ...after ?? [], size + 1]) as unknown as (SparkRow & { position: number })[];
    return finishMappedPage(rows, size, row => [row.created_at, row.position], row => {
      const { body, ...spark } = fromSparkRow(row, this.partition);
      return { ...spark, summary: sparkSummaryText(body) };
    });
  }

  get(id: string): LingguangSpark {
    const row = this.db.get("SELECT * FROM sparks WHERE id = ?", [id]) as unknown as SparkRow | undefined;
    if (!row) throw lingguangErrors.not_found("Spark not found", { key: "lingguang.error.gone" });
    return fromSparkRow(row, this.partition);
  }

  /**
   * A request id names one save. Repeating it with the same input (a retried workflow delivery) returns the spark it
   * created in this partition, or reports it missing after a move. Another input under the same id is refused.
   */
  create(input: LingguangCreateInput): LingguangSpark {
    const body = input.body ?? "";
    const title = normalizeTitle(input.title ?? "", body);
    const source = normalizeSource(input.source);
    if (!input.request_id) return this.insertSpark(title, body, source);
    return this.once(input.request_id, sha256Json(["create", title, body, source ? JSON.stringify(source) : ""]), () => this.insertSpark(title, body, source));
  }

  private insertSpark(title: string, body: string, source?: LingguangSource): LingguangSpark {
    const now = new Date().toISOString();
    const record: LingguangSpark = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      title,
      body,
      source_kind: "manual",
      ...(source ? { source } : {}),
      status: "inbox",
      created_at: now,
      updated_at: now,
    };
    insertSparkRow(this.db, record);
    this.changes.made("lingguang_spark", record.id);
    return record;
  }

  /**
   * Run `make` once for a request id in this partition. The stored key is the id plus a fingerprint of the input: the table
   * has no column for one, and its schema version is not raised for it (an existing store would be refused). A repeat with
   * the same fingerprint looks up the earlier spark in this partition even when a move left only the receipt here.
   */
  private once(requestId: string, inputFingerprint: string, make: () => LingguangSpark): LingguangSpark {
    return this.transaction(() => {
      const sameId = (this.db.all("SELECT request_id, spark_id FROM spark_requests WHERE request_id >= ? AND request_id < ?", [requestId + "#", requestId + "$"]) as { request_id: string; spark_id: string }[])
        .filter(row => row.request_id.length === requestId.length + 1 + FINGERPRINT_LENGTH);
      const key = requestId + "#" + inputFingerprint;
      const prior = sameId.find(row => row.request_id === key);
      if (prior) return this.get(prior.spark_id);
      if (sameId.length) throw lingguangErrors.request_conflict("Spark request ID was reused with different content", { key: "common.error.conflict" });
      const created = make();
      this.db.run("INSERT INTO spark_requests (request_id, spark_id) VALUES (?, ?)", [key, created.id]);
      return created;
    });
  }

  update(id: string, patch: Omit<LingguangUpdateInput, "id">): LingguangSpark {
    return this.transaction(() => {
      const current = this.get(id);
      if (current.status !== "inbox") throw lingguangErrors.invalid("A discarded spark cannot be edited", { key: "lingguang.error.discarded-edit" });
      const body = patch.body === undefined ? current.body : patch.read ? mergeWritten({ base: patch.read.body, mine: patch.body, theirs: current.body }) : patch.body;
      const renamed = patch.undo_title_from !== undefined && patch.undo_title_from !== current.title;
      const title = patch.title !== undefined && !renamed ? normalizeTitle(patch.title, body) : current.title;
      if (patch.undo_title_from !== undefined && title === current.title && body === current.body) return current;
      const next: LingguangSpark = { ...current, title, body, updated_at: nextTimestamp(current.updated_at) };
      this.db.run("UPDATE sparks SET title = ?, body = ?, updated_at = ? WHERE id = ?", [next.title, next.body, next.updated_at, id]);
      return next;
    });
  }

  /**
   * One spark as the record placement carries to another partition (`placement.export`), with a brainstorm that only discussed it. One
   * shared with other sparks would lose part of its context, so such a spark can be copied but not moved.
   */
  exportRecord(id: string): PlacementExport {
    const current = this.get(id);
    const { talks, shared } = sparkConversations(this.db, id);
    const conversations = talks.map(row => JSON.stringify({ id: row.id, created_at: row.created_at, updated_at: row.updated_at,
      messages: this.listMessages(row.id).map(({ conversation_id: _conversation, ...message }) => message) }));
    const { title, body, source, status, created_at, updated_at } = current;
    // A move must include child writes which do not advance the parent's edit version.
    const record = { title, body, ...(source ? { source_json: JSON.stringify(source) } : {}), status, created_at, updated_at, shared, conversations };
    return { subject: { kind: "lingguang_spark", id }, revision: sha256Json(record), record };
  }

  /**
   * Writes a carried spark here (`placement.put`). With `targetId` (a move) it keeps its id, time and its own brainstorm, replacing what an
   * earlier attempt of the same move put; without (a copy) it is an independent spark of the same words (without its brainstorms), and the
   * same request makes the same one.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): LingguangSpark {
    const carried = carriedSpark(record);
    if (targetId === undefined) {
      return this.once(
        "copy:" + requestId,
        sha256Json(["copy", carried.title, carried.body, carried.source ? JSON.stringify(carried.source) : ""]),
        () => this.insertSpark(carried.title, carried.body, carried.source),
      );
    }
    if (carried.shared) throw lingguangErrors.invalid("A spark in a shared brainstorm cannot be moved", { key: "lingguang.error.shared-move" });
    return this.transaction(() => {
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM sparks WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        if (sameCarriedRecord(this.exportRecord(targetId).record, { ...record, title: carried.title, body: carried.body },
          { json: ["source_json"], rows: { conversations: [] } })) return this.get(targetId);
        throw lingguangErrors.conflict("The destination has a different version of this spark or its conversation", { key: "lingguang.error.move-target-conflict" });
      }
      // Only a conversation an earlier attempt left for this spark goes; one of another spark's is never touched (its insert below refuses).
      for (const talk of carried.conversations) {
        if (this.db.get("SELECT 1 FROM conversations WHERE id = ? AND spark_key = ?", [talk.id, targetId])) deleteConversation(this.db, talk.id);
      }
      insertSparkRow(this.db, { id: targetId, title: carried.title, body: carried.body, source: carried.source,
        status: carried.status, created_at: carried.created_at, updated_at: carried.updated_at });
      this.changes.made("lingguang_spark", targetId);
      for (const talk of carried.conversations) {
        this.db.run("INSERT INTO conversations (id, spark_key, spark_ids_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          [talk.id, targetId, JSON.stringify([targetId]), talk.created_at, talk.updated_at]);
        for (const message of talk.messages) insertMessage(this.db, talk.id, message);
      }
      return this.get(targetId);
    });
  }

  /** Lets a spark that went to another partition go from here (`placement.remove`) with its own brainstorm, only while it is still the one carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.transaction(() => {
      const row = this.db.get("SELECT updated_at, status FROM sparks WHERE id = ?", [id]);
      if (!row) return false;
      if (this.exportRecord(id).revision !== revision) throw lingguangErrors.conflict("Spark revision changed during the move", { key: "lingguang.error.changed-before-move" });
      const { talks, shared } = sparkConversations(this.db, id);
      if (shared) throw lingguangErrors.invalid("A spark in a shared brainstorm cannot be moved", { key: "lingguang.error.shared-move" });
      for (const talk of talks) deleteConversation(this.db, talk.id);
      return this.db.run("DELETE FROM sparks WHERE id = ? AND updated_at = ?", [id, String(row.updated_at)]).changes === 1;
    });
  }

  /**
   * Move sparks out of the list, keeping their data. `expected_updated_at` is, per spark, the copy
   * the caller decided on. A spark that has changed since (words written elsewhere) is not discarded, and nothing in the batch is.
   * Answers with the ones it discarded, each with its new time.
   */
  discard(ids: readonly string[], expected?: Readonly<Record<string, string>>): Record<string, string> {
    const unique = uniqueSparkIds(ids);
    if (!unique.length) throw lingguangErrors.invalid("No sparks selected for discard", { key: "lingguang.error.select-one" });
    if (Object.keys(expected ?? {}).some(id => !unique.includes(id))) throw lingguangErrors.invalid("expected_updated_at names an unselected spark", { key: "common.error.invalid" });
    return this.transaction(() => {
      const records = unique.map(id => this.get(id)), discarded: Record<string, string> = {};
      const changed = records.find(current => current.status !== "discarded" && expected?.[current.id] !== undefined && expected[current.id] !== current.updated_at);
      if (changed) throw lingguangErrors.conflict("A spark changed before discard", { key: "lingguang.error.changed-before-discard" });
      for (const current of records) {
        if (current.status === "discarded") continue;
        this.db.run("UPDATE sparks SET status = ?, updated_at = ? WHERE id = ?", ["discarded", discarded[current.id] = nextTimestamp(current.updated_at), current.id]);
        this.changes.gone("lingguang_spark", current.id);
      }
      return discarded;
    });
  }

  /** Puts discarded sparks back in the list, all of them or none: each as the discard left it (`discarded` is its answer). */
  restore(discarded: Readonly<Record<string, string>>): void {
    this.transaction(() => {
      for (const [id, updatedAt] of Object.entries(discarded)) {
        if (this.get(id).status !== "discarded") throw changedSince();
        this.rewrite(id, updatedAt, { status: "inbox" });
      }
    });
  }

  /** Gives a spark the words it had before an edit, while that edit is the last thing that happened to it. */
  revertUpdate({ id, title, body }: Pick<LingguangSpark, "id" | "title" | "body">, updatedAt: string): LingguangSpark {
    return this.transaction(() => {
      this.rewrite(id, updatedAt, { title, body });
      return this.get(id);
    });
  }

  private rewrite(id: string, expected: string, next: Partial<Pick<LingguangSpark, "title" | "body" | "status">>): void {
    const { title, body, status, updated_at } = { ...this.get(id), ...next };
    if (updated_at !== expected) throw changedSince();
    this.db.run("UPDATE sparks SET title = ?, body = ?, status = ?, updated_at = ? WHERE id = ?", [title, body, status, nextTimestamp(updated_at), id]);
    this.changes[next.status ? "made" : "changed"]("lingguang_spark", id);
  }

  detail(id: string): LingguangSparkDetail {
    const spark = this.get(id);
    // The key of a one-spark conversation is the spark id. Do not open one just to display a count.
    const row = this.db.get(`SELECT c.id, c.updated_at, COUNT(m.id) AS replies FROM conversations c
      LEFT JOIN messages m ON m.conversation_id = c.id WHERE c.spark_key = ? GROUP BY c.id`, [spark.id]);
    return row ? { spark, discussion: { id: String(row.id), updated_at: String(row.updated_at), count: Number(row.replies) } } : { spark };
  }

  openConversation(sparkIds: readonly string[]): LingguangConversationState {
    return this.transaction(() => {
      const sparks = uniqueSparkIds(sparkIds).map(id => this.get(id));
      if (!sparks.length) throw lingguangErrors.invalid("No sparks selected for the conversation", { key: "lingguang.error.select-one" });
      if (sparks.some(spark => spark.status !== "inbox")) {
        throw lingguangErrors.invalid("The selection includes a discarded spark", { key: "lingguang.error.discarded-chat" });
      }
      const spark_ids = sparks.map(spark => spark.id).sort();
      const spark_key = spark_ids.join(",");
      const existing = this.db.get("SELECT * FROM conversations WHERE spark_key = ?", [spark_key]) as unknown as ConversationRow | undefined;
      const conversation = existing
        ? fromConversationRow(existing, this.partition)
        : insertConversation(this.db, this.partition, spark_key, spark_ids);
      return { conversation, sparks, messages: this.listMessages(conversation.id) };
    });
  }

  conversation(conversationId: string): LingguangConversationState {
    const row = this.db.get("SELECT * FROM conversations WHERE id = ?", [conversationId]) as unknown as ConversationRow | undefined;
    if (!row) throw conversationNotFound();
    const conversation = fromConversationRow(row, this.partition);
    return { conversation, sparks: conversation.spark_ids.map(id => this.get(id)), messages: this.listMessages(conversationId) };
  }

  /**
   * Commit a completed turn atomically. A reply that came back is kept even when the sparks or the conversation changed while
   * it was written (an edit, a discard, another message): it goes after what is there now (decision 70). Only a conversation
   * that is gone leaves nothing to write to.
   */
  addReply(conversationId: string, body: string, reply: string, truncated?: true): LingguangConversationState {
    if (!reply.trim()) throw lingguangErrors.invalid("Cannot store an empty reply", { key: "common.error.invalid" });
    return this.transaction(() => {
      const row = this.db.get("SELECT updated_at FROM conversations WHERE id = ?", [conversationId]);
      if (!row) throw conversationNotFound();
      const now = nextTimestamp(String(row.updated_at));
      insertMessage(this.db, conversationId, { id: crypto.randomUUID(), role: "user", body: body.trim(), created_at: now });
      insertMessage(this.db, conversationId, { id: crypto.randomUUID(), role: "assistant", body: reply, truncated, created_at: now });
      this.db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", [now, conversationId]);
      return this.conversation(conversationId);
    });
  }

  private listMessages(conversationId: string): LingguangMessage[] {
    const rows = this.db.all("SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid ASC", [conversationId]) as unknown as MessageRow[];
    return rows.map(row => ({
      id: row.id,
      conversation_id: row.conversation_id,
      role: row.role as LingguangMessageRole,
      body: row.body,
      ...(row.truncated === 1 ? { truncated: true as const } : {}),
      created_at: row.created_at,
    }));
  }
}

const changedSince = () => lingguangErrors.conflict("Spark changed since", { key: "lingguang.error.changed-since" });
const conversationNotFound = () => lingguangErrors.not_found("Spark conversation not found", { key: "lingguang.error.conversation-not-found" });
const nextTimestamp = (previous: string): string => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
/** Two hex digits per byte of SHA-256. */
const FINGERPRINT_LENGTH = 64;

function insertSparkRow(db: LingguangSql, record: Omit<LingguangSpark, "project_id" | "source_kind">): void {
  db.run(
    "INSERT INTO sparks (id, title, body, source_kind, source_json, status, created_at, updated_at) VALUES (?, ?, ?, 'manual', ?, ?, ?, ?)",
    [record.id, record.title, record.body, record.source ? JSON.stringify(record.source) : null, record.status, record.created_at, record.updated_at],
  );
}

function sparkConversations(db: LingguangSql, sparkId: string) {
  const talks = db.all("SELECT id, spark_ids_json, created_at, updated_at FROM conversations ORDER BY id", [])
    .map(row => ({ id: String(row.id), spark_ids: JSON.parse(String(row.spark_ids_json)) as string[], created_at: String(row.created_at), updated_at: String(row.updated_at) }))
    .filter(row => row.spark_ids.includes(sparkId));
  return { talks, shared: talks.some(row => row.spark_ids.length > 1) };
}

function deleteConversation(db: LingguangSql, conversationId: string): void {
  db.run("DELETE FROM messages WHERE conversation_id = ?", [conversationId]);
  db.run("DELETE FROM conversations WHERE id = ?", [conversationId]);
}

function insertConversation(db: LingguangSql, project_id: string, spark_key: string, spark_ids: readonly string[]): LingguangConversation {
  const now = new Date().toISOString();
  const record: LingguangConversation = { id: crypto.randomUUID(), project_id, spark_ids, created_at: now, updated_at: now };
  db.run("INSERT INTO conversations (id, spark_key, spark_ids_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [record.id, spark_key, JSON.stringify(record.spark_ids), record.created_at, record.updated_at]);
  return record;
}

function insertMessage(db: LingguangSql, conversationId: string, message: ConversationMessage): void {
  db.run("INSERT INTO messages (id, conversation_id, role, body, truncated, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [message.id, conversationId, message.role, message.body, message.truncated ? 1 : 0, message.created_at]);
}

function normalizeSource(value: LingguangSource | undefined): LingguangSource | undefined {
  if (!value) return undefined;
  const kind = value.kind.trim(), id = value.id.trim();
  if (!kind || !id) return undefined;
  const title = value.title?.trim();
  return { kind, id, ...(title ? { title } : {}) };
}

function parseSourceJson(raw: string | null | undefined): LingguangSource | undefined {
  if (!raw) return undefined;
  const parsed = parseJson<unknown>(raw, null);
  if (!isRecord(parsed) || typeof parsed.kind !== "string" || typeof parsed.id !== "string") return undefined;
  return normalizeSource({ kind: parsed.kind, id: parsed.id, ...(typeof parsed.title === "string" ? { title: parsed.title } : {}) });
}

function fromSparkRow(row: SparkRow, partition: string): LingguangSpark {
  const source = parseSourceJson(row.source_json);
  return {
    id: row.id,
    project_id: partition,
    title: row.title,
    body: row.body,
    source_kind: "manual",
    ...(source ? { source } : {}),
    status: row.status as LingguangStatus,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function fromConversationRow(row: ConversationRow, partition: string): LingguangConversation {
  return { id: row.id, project_id: partition, spark_ids: JSON.parse(row.spark_ids_json) as string[], created_at: row.created_at, updated_at: row.updated_at };
}

function uniqueSparkIds(value: readonly string[]): string[] {
  return [...new Set(value.map(id => id.trim()).filter(Boolean))];
}

function normalizeTitle(value: string, body: string): string {
  // A title left empty becomes the body's whole first line (decision 91); the page shortens it only in display.
  return value.trim() || firstSparkLine(body);
}

/** A carried spark's record, as `exportRecord` wrote it; anything else is refused before a row is written. */
function carriedSpark(record: PlacementRecord): { title: string; body: string; source?: LingguangSource; status: LingguangStatus; created_at: string; updated_at: string; shared: boolean;
  conversations: Array<{ id: string; created_at: string; updated_at: string; messages: ConversationMessage[] }> } {
  const { title, body, source_json, status, created_at, updated_at, shared, conversations } = record;
  const invalid = () => lingguangErrors.invalid("Carried spark record is not valid", { key: "common.error.invalid" });
  if (typeof title !== "string" || typeof body !== "string" || (source_json !== undefined && source_json !== null && typeof source_json !== "string")
    || (status !== "inbox" && status !== "discarded") || typeof created_at !== "string"
    || typeof updated_at !== "string" || typeof shared !== "boolean" || !Array.isArray(conversations) || conversations.some(row => typeof row !== "string")) throw invalid();
  const source = typeof source_json === "string" ? parseSourceJson(source_json) : undefined;
  if (typeof source_json === "string" && !source) throw invalid();
  const talks = (conversations as string[]).map(text => {
    let talk: { id?: unknown; created_at?: unknown; updated_at?: unknown; messages?: unknown };
    try { talk = JSON.parse(text) as typeof talk; } catch { throw invalid(); }
    if (!talk || typeof talk.id !== "string" || !talk.id || typeof talk.created_at !== "string" || typeof talk.updated_at !== "string" || !Array.isArray(talk.messages)) throw invalid();
    const messages = (talk.messages as Array<Record<string, unknown>>).map(message => {
      if (!message || typeof message.id !== "string" || (message.role !== "user" && message.role !== "assistant") || typeof message.body !== "string"
        || typeof message.created_at !== "string" || (message.truncated !== undefined && (message.truncated !== true || message.role !== "assistant"))) throw invalid();
      return { id: message.id, role: message.role as LingguangMessageRole, body: message.body,
        ...(message.truncated ? { truncated: true as const } : {}), created_at: message.created_at };
    });
    return { id: talk.id, created_at: talk.created_at, updated_at: talk.updated_at, messages };
  });
  return { title: normalizeTitle(title, body), body, ...(source ? { source } : {}), status, created_at, updated_at, shared, conversations: talks };
}
