import type { LingguangCreate, LingguangList, LingguangUpdate } from "./action-schema.js";
import { pageSize as validatePageSize, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPagesSync } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { sameCarriedRecord, type ActionExecutionContext, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  LINGGUANG_SUMMARY_CHARS,
  sparkSummaryText,
  type LingguangConversation,
  type LingguangMessage,
  type LingguangMessageRole,
  type LingguangSource,
  type LingguangSpark,
  type LingguangSparkSummary,
  type LingguangStatus,
} from "./contract.js";
import { lingguangErrors } from "./error.js";
import { LINGGUANG_DATABASE } from "./database.js";
export { LINGGUANG_DATABASE };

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

export interface LingguangStores {
  read<T>(run: (store: LingguangStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: LingguangStore) => T): Promise<T>;
}

export function ownLingguangStores(withStore: <T>(run: (store: LingguangStore) => T) => T): LingguangStores {
  return { read: withStore, async write(caller, run) { await caller.beforeEffect(); return withStore(run); } };
}

function sparkCursor(cursor: string): [string, number] {
  try {
    const value: unknown = JSON.parse(cursor);
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && Number.isSafeInteger(value[1])) return [value[0], value[1]];
  } catch { /* invalid cursor */ }
  throw lingguangErrors.invalid("Spark page cursor is not valid", { key: "common.error.invalid" });
}

/** One partition's sparks: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class LingguangStore {
  constructor(private readonly db: LingguangSql, readonly partition: string, private readonly transaction: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {}

  close(): void {
    this.release();
  }

  /** The kept sparks, newest first, each with its first line instead of its body: a list never reads whole bodies. */
  list(signal?: AbortSignal): LingguangSparkSummary[] {
    return collectPagesSync(cursor => this.listPage({ cursor: cursor ?? null }), signal ? { signal } : undefined);
  }

  listPage(page: LingguangList): Page<LingguangSparkSummary> {
    const after = page.cursor == null ? null : sparkCursor(page.cursor);
    const size = Math.min(validatePageSize(page.page_size, 50), Number.MAX_SAFE_INTEGER - 1);
    const rows = this.db.all(`SELECT id, rowid AS position, title, substr(body, 1, ${LINGGUANG_SUMMARY_CHARS * 4}) AS body, source_kind, source_json, status, created_at, updated_at
      FROM sparks WHERE status = 'inbox' ${after ? "AND (created_at, rowid) < (?, ?)" : ""}
      ORDER BY created_at DESC, rowid DESC LIMIT ?`, [...after ?? [], size + 1]) as unknown as (SparkRow & { position: number })[];
    const items = rows.slice(0, size).map(row => {
      const { body, ...spark } = fromSparkRow(row, this.partition);
      return { ...spark, summary: sparkSummaryText(body) };
    });
    const last = rows[size - 1];
    return { items, next_cursor: rows.length > size && last ? JSON.stringify([last.created_at, last.position]) : null };
  }

  get(id: string): LingguangSpark {
    const row = this.db.get("SELECT * FROM sparks WHERE id = ?", [id]) as unknown as SparkRow | undefined;
    if (!row) throw lingguangErrors.not_found("Spark not found", { key: "lingguang.error.gone" });
    return fromSparkRow(row, this.partition);
  }

  /**
   * A request id names one save. Repeating it with the same input (a retried workflow delivery) returns the spark it
   * created the first time, wherever that spark lives now; another input under the same id is refused, so a save is
   * never silently dropped in favour of someone else's spark.
   */
  create(input: LingguangCreate): LingguangSpark {
    const body = input.body ?? "";
    const title = normalizeTitle(input.title ?? "", body);
    const source = normalizeSource(input.source);
    if (!input.request_id) return this.insertSpark(title, body, source);
    return this.once(input.request_id, fingerprint("create", title, body, source ? JSON.stringify(source) : ""), () => this.insertSpark(title, body, source));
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
    this.db.run(
      "INSERT INTO sparks (id, title, body, source_kind, source_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [record.id, record.title, record.body, record.source_kind, source ? JSON.stringify(source) : null, record.status, record.created_at, record.updated_at],
    );
    return record;
  }

  /**
   * Run `make` once for a request id in this partition. The stored key is the id plus a fingerprint of the input: the table
   * has no column for one, and its schema version is not raised for it (an existing store would be refused). A repeat with
   * the same fingerprint returns the earlier spark by its id alone, because the person may have moved it since.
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

  update(id: string, patch: Omit<LingguangUpdate, "id">): LingguangSpark {
    return this.transaction(() => {
      const current = this.get(id);
      if (current.status !== "inbox") throw lingguangErrors.invalid("A discarded spark cannot be edited", { key: "lingguang.error.discarded-edit" });
      const body = patch.body !== undefined ? patch.body : current.body;
      const title = patch.title !== undefined ? normalizeTitle(patch.title, body) : current.title;
      const next: LingguangSpark = {
        ...current,
        title,
        body,
        updated_at: new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString(),
      };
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
    const talks = this.db.all("SELECT id, spark_ids_json, created_at, updated_at FROM conversations ORDER BY id", [])
      .map(row => ({ id: String(row.id), spark_ids_json: String(row.spark_ids_json), created_at: String(row.created_at), updated_at: String(row.updated_at) }))
      .filter(row => (JSON.parse(row.spark_ids_json) as string[]).includes(id));
    const shared = talks.some(row => (JSON.parse(row.spark_ids_json) as string[]).length > 1);
    const conversations = talks.map(row => JSON.stringify({ id: row.id, created_at: row.created_at, updated_at: row.updated_at,
      messages: this.listMessages(row.id).map(({ conversation_id: _conversation, ...message }) => message) }));
    const { title, body, source, status, created_at, updated_at } = current;
    // A move must include child writes which do not advance the parent's edit version.
    const record = { title, body, ...(source ? { source_json: JSON.stringify(source) } : {}), status, created_at, updated_at, shared, conversations };
    const revision = createHash("sha256").update(JSON.stringify(record)).digest("hex");
    return { subject: { kind: "lingguang_spark", id }, revision, record };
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
        fingerprint("copy", carried.title, carried.body, carried.source ? JSON.stringify(carried.source) : ""),
        () => this.insertSpark(carried.title, carried.body, carried.source),
      );
    }
    if (carried.shared) throw lingguangErrors.invalid("A spark in a shared brainstorm cannot be moved", { key: "lingguang.error.shared-move" });
    return this.transaction(() => {
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM sparks WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        if (sameCarriedRecord(this.exportRecord(targetId).record, { ...record, title: carried.title, body: carried.body })) return this.get(targetId);
        throw lingguangErrors.conflict("The destination has a different version of this spark or its conversation", { key: "lingguang.error.move-target-conflict" });
      }
      // Only a conversation an earlier attempt left for this spark goes; one of another spark's is never touched (its insert below refuses).
      for (const talk of carried.conversations) {
        if (!this.db.get("SELECT 1 FROM conversations WHERE id = ? AND spark_key = ?", [talk.id, targetId])) continue;
        this.db.run("DELETE FROM messages WHERE conversation_id = ?", [talk.id]);
        this.db.run("DELETE FROM conversations WHERE id = ?", [talk.id]);
      }
      this.db.run("INSERT INTO sparks (id, title, body, source_kind, source_json, status, created_at, updated_at) VALUES (?, ?, ?, 'manual', ?, ?, ?, ?)",
        [targetId, carried.title, carried.body, carried.source ? JSON.stringify(carried.source) : null, carried.status, carried.created_at, carried.updated_at]);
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
      const talks = (this.db.all("SELECT id, spark_ids_json FROM conversations", []) as { id: string; spark_ids_json: string }[])
        .filter(talk => (JSON.parse(talk.spark_ids_json) as string[]).includes(id));
      if (talks.some(talk => (JSON.parse(talk.spark_ids_json) as string[]).length > 1)) throw lingguangErrors.invalid("A spark in a shared brainstorm cannot be moved", { key: "lingguang.error.shared-move" });
      for (const talk of talks) {
        this.db.run("DELETE FROM messages WHERE conversation_id = ?", [talk.id]);
        this.db.run("DELETE FROM conversations WHERE id = ?", [talk.id]);
      }
      return this.db.run("DELETE FROM sparks WHERE id = ? AND updated_at = ?", [id, String(row.updated_at)]).changes === 1;
    });
  }

  /**
   * Move sparks out of the list, keeping their data. `expected_updated_at` is, per spark, the copy
   * the caller decided on. A spark that has changed since (words written elsewhere) is not discarded, and nothing in the batch is.
   */
  discard(ids: readonly string[], expected?: Readonly<Record<string, string>>): void {
    const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (!unique.length) throw lingguangErrors.invalid("No sparks selected for discard", { key: "lingguang.error.select-one" });
    if (Object.keys(expected ?? {}).some(id => !unique.includes(id))) throw lingguangErrors.invalid("expected_updated_at names an unselected spark", { key: "common.error.invalid" });
    this.transaction(() => {
      const records = unique.map(id => this.get(id));
      const changed = records.find(current => current.status !== "discarded" && expected?.[current.id] !== undefined && expected[current.id] !== current.updated_at);
      if (changed) throw lingguangErrors.conflict("A spark changed before discard", { key: "lingguang.error.changed-before-discard" });
      for (const current of records) {
        if (current.status === "discarded") continue;
        const now = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString();
        this.db.run("UPDATE sparks SET status = ?, updated_at = ? WHERE id = ?", ["discarded", now, current.id]);
      }
    });
  }

  openConversation(sparkIds: readonly string[]): {
    conversation: LingguangConversation;
    sparks: LingguangSpark[];
    messages: LingguangMessage[];
  } {
    return this.transaction(() => {
      const sparks = uniqueSparkIds(sparkIds).map((id) => this.get(id));
      if (!sparks.length) throw lingguangErrors.invalid("No sparks selected for the conversation", { key: "lingguang.error.select-one" });
      if (sparks.some((spark) => spark.status !== "inbox")) {
        throw lingguangErrors.invalid("The selection includes a discarded spark", { key: "lingguang.error.discarded-chat" });
      }
      const spark_ids = sparks.map((spark) => spark.id).sort();
      const spark_key = spark_ids.join(",");
      const existing = this.db.get("SELECT * FROM conversations WHERE spark_key = ?", [spark_key]) as unknown as ConversationRow | undefined;
      const conversation = existing
        ? fromConversationRow(existing, this.partition)
        : insertConversation(this.db, this.partition, spark_key, spark_ids);
      return {
        conversation,
        sparks,
        messages: this.listMessages(conversation.id),
      };
    });
  }

  conversation(conversationId: string): LingguangConversationState {
    const row = this.db.get("SELECT * FROM conversations WHERE id = ?", [conversationId]) as unknown as ConversationRow | undefined;
    if (!row) throw lingguangErrors.not_found("Spark conversation not found", { key: "lingguang.error.conversation-not-found" });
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
      if (!row) throw lingguangErrors.not_found("Spark conversation not found", { key: "lingguang.error.conversation-not-found" });
      const now = new Date(Math.max(Date.now(), Date.parse(String(row.updated_at)) + 1)).toISOString();
      insertMessage(this.db, conversationId, { id: crypto.randomUUID(), role: "user", body: body.trim(), created_at: now });
      insertMessage(this.db, conversationId, { id: crypto.randomUUID(), role: "assistant", body: reply, truncated, created_at: now });
      this.db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", [now, conversationId]);
      return this.conversation(conversationId);
    });
  }

  private listMessages(conversationId: string): LingguangMessage[] {
    const rows = this.db.all("SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid ASC", [conversationId]) as unknown as MessageRow[];
    return rows.map((row) => ({
      id: row.id,
      conversation_id: row.conversation_id,
      role: row.role as LingguangMessageRole,
      body: row.body,
      ...(row.truncated === 1 ? { truncated: true as const } : {}),
      created_at: row.created_at,
    }));
  }
}


function insertConversation(
  db: LingguangSql,
  project_id: string,
  spark_key: string,
  spark_ids: readonly string[],
): LingguangConversation {
  const now = new Date().toISOString();
  const record: LingguangConversation = {
    id: crypto.randomUUID(),
    project_id,
    spark_ids,
    created_at: now,
    updated_at: now,
  };
  db.run("INSERT INTO conversations (id, spark_key, spark_ids_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [record.id, spark_key, JSON.stringify(record.spark_ids), record.created_at, record.updated_at]);
  return record;
}

function insertMessage(db: LingguangSql, conversationId: string, message: ConversationMessage): void {
  db.run("INSERT INTO messages (id, conversation_id, role, body, truncated, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [message.id, conversationId, message.role, message.body, message.truncated ? 1 : 0, message.created_at]);
}

function normalizeSource(value: LingguangCreate["source"] | undefined): LingguangSource | undefined {
  if (!value) return undefined;
  const kind = value.kind.trim();
  const id = value.id.trim();
  if (!kind || !id) return undefined;
  const title = value.title?.trim();
  return { kind, id, ...(title ? { title } : {}) };
}

function parseSourceJson(raw: string | null | undefined): LingguangSource | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.kind !== "string" || typeof obj.id !== "string") return undefined;
    return normalizeSource({ kind: obj.kind, id: obj.id, ...(typeof obj.title === "string" ? { title: obj.title } : {}) });
  } catch {
    return undefined;
  }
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
  return {
    id: row.id,
    project_id: partition,
    spark_ids: JSON.parse(row.spark_ids_json) as string[],
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function uniqueSparkIds(value: readonly string[]): string[] {
  return [...new Set(value.map((id) => id.trim()).filter(Boolean))];
}

/** Two hex digits per byte of SHA-256. */
const FINGERPRINT_LENGTH = 64;
function fingerprint(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function normalizeTitle(value: string, body: string): string {
  // A title left empty becomes the body's whole first line (decision 91); the page shortens it only in display.
  return value.trim() || (body.trim().split(/\r?\n/u)[0]?.trim() ?? "");
}

/** A carried spark's record, as `exportRecord` wrote it; anything else is refused before a row is written. */
function carriedSpark(record: PlacementRecord): { title: string; body: string; source?: LingguangSource; status: LingguangStatus; created_at: string; updated_at: string; shared: boolean;
  conversations: Array<{ id: string; created_at: string; updated_at: string; messages: ConversationMessage[] }> } {
  const { title, body, source_json, status, created_at, updated_at, shared, conversations } = record;
  const invalid = () => lingguangErrors.invalid("Carried spark record is not valid", { key: "common.error.invalid" });
  if (typeof title !== "string" || typeof body !== "string" || (source_json !== undefined && source_json !== null && typeof source_json !== "string")
    || status !== "inbox" && status !== "discarded" || typeof created_at !== "string"
    || typeof updated_at !== "string" || typeof shared !== "boolean" || !Array.isArray(conversations) || conversations.some(row => typeof row !== "string")) throw invalid();
  const source = typeof source_json === "string" ? parseSourceJson(source_json) : undefined;
  if (typeof source_json === "string" && !source) throw invalid();
  const talks = (conversations as string[]).map(text => {
    let talk: { id?: unknown; created_at?: unknown; updated_at?: unknown; messages?: unknown };
    try { talk = JSON.parse(text) as typeof talk; } catch { throw invalid(); }
    if (!talk || typeof talk.id !== "string" || !talk.id || typeof talk.created_at !== "string" || typeof talk.updated_at !== "string" || !Array.isArray(talk.messages)) throw invalid();
    const messages = (talk.messages as Array<Record<string, unknown>>).map(message => {
      if (!message || typeof message.id !== "string" || !["user", "assistant", "stub"].includes(message.role as string) || typeof message.body !== "string"
        || typeof message.created_at !== "string" || (message.truncated !== undefined && (message.truncated !== true || message.role !== "assistant"))) throw invalid();
      return { id: message.id, role: message.role as LingguangMessageRole, body: message.body,
        ...(message.truncated ? { truncated: true as const } : {}), created_at: message.created_at };
    });
    return { id: talk.id, created_at: talk.created_at, updated_at: talk.updated_at, messages };
  });
  return { title: normalizeTitle(title, body), body, ...(source ? { source } : {}), status, created_at, updated_at, shared, conversations: talks };
}
