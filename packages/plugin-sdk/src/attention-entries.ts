import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ATTENTION_STATUS_TRANSITIONS, attentionErrors, isAttentionName,
  type AttentionOwnedEntry, type AttentionStatus, type AttentionSubjectType,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import {
  ATTENTION_ENTRIES_TABLE, ATTENTION_SYNC_COLLECTION, ATTENTION_SYNC_COLLECTION_ID,
  type PartitionSyncContext, type PluginAttentionDeclaration, type PluginAttentionEntriesWriter, type PluginAttentionEntryInput,
  type PluginDatabaseTransaction, type PluginSqlValue, type PluginSyncBinding,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBusinessDatabase, PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { createSyncJsonContent } from "./sync-content.js";
import { syncError } from "./sync-errors.js";

export const ATTENTION_ID_MAX_LENGTH = 500;
export const ATTENTION_DETAIL_MAX_BYTES = 4096;

const STATUSES: readonly AttentionStatus[] = ["open", "in_progress", "done", "dismissed"];
const DETAIL_MAX_KEYS = 32;
const DETAIL_MAX_ARRAY_LENGTH = 32;
const DETAIL_MAX_STRING_LENGTH = 500;
const DETAIL_MAX_DEPTH = 3;
const DETAIL_MAX_NODES = 128;
const DETAIL_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/u;
const DANGEROUS_DETAIL_KEYS = new Set(["__proto__", "constructor", "prototype"]);
/** An entry is a reference and a reason, never a copy of the object: detail keys that would carry its content are refused. */
const FORBIDDEN_DETAIL_TOKENS = ["title", "summary", "body", "message", "content", "credential", "cursor"] as const;
const COLUMNS = ["entry_id", "subject_type", "subject_id", "reason", "status", "detail_json", "revision", "created_at", "updated_at", "completed_at"] as const;
const utf8 = new TextEncoder();

export function isAttentionId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= ATTENTION_ID_MAX_LENGTH;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function detailValueProblem(value: unknown, depth: number, budget: { nodes: number }): string | null {
  budget.nodes += 1;
  if (budget.nodes > DETAIL_MAX_NODES) return "detail 结构过大";
  if (value === null || typeof value === "boolean") return null;
  if (typeof value === "number") return Number.isFinite(value) ? null : "detail 数值无效";
  if (typeof value === "string") return value.length > DETAIL_MAX_STRING_LENGTH ? "detail 字段过长" : null;
  if (Array.isArray(value)) {
    if (depth >= DETAIL_MAX_DEPTH) return "detail 嵌套过深";
    if (value.length > DETAIL_MAX_ARRAY_LENGTH) return "detail 数组过长";
    for (const item of value) {
      const problem = detailValueProblem(item, depth + 1, budget);
      if (problem) return problem;
    }
    return null;
  }
  if (isPlainRecord(value)) {
    if (depth >= DETAIL_MAX_DEPTH) return "detail 嵌套过深";
    const keys = Object.keys(value);
    if (keys.length > DETAIL_MAX_KEYS) return "detail 字段过多";
    for (const key of keys) {
      if (DANGEROUS_DETAIL_KEYS.has(key) || !DETAIL_KEY_PATTERN.test(key)) return `detail 键名无效: ${key}`;
      const lowered = key.toLowerCase();
      if (FORBIDDEN_DETAIL_TOKENS.some(token => lowered.includes(token))) return `detail 不能复制 ${key}`;
      const problem = detailValueProblem(value[key], depth + 1, budget);
      if (problem) return problem;
    }
    return null;
  }
  return "detail 包含不支持的值类型";
}

/** What is wrong with an entry's detail, or null: a small structured value that refers, never the object's content. */
export function attentionDetailProblem(detail: unknown): string | null {
  if (!isPlainRecord(detail)) return "detail 必须是结构化对象";
  const problem = detailValueProblem(detail, 0, { nodes: 0 });
  if (problem) return problem;
  let serialized: string;
  try { serialized = JSON.stringify(detail); } catch { return "detail 无法序列化"; }
  return utf8.encode(serialized).byteLength > ATTENTION_DETAIL_MAX_BYTES ? "detail 超过大小上限" : null;
}

export function assertAttentionDetail(detail: unknown): asserts detail is Record<string, unknown> {
  const problem = attentionDetailProblem(detail);
  if (problem) throw attentionErrors.invalid_reference(`Inbox Entry ${problem}`);
}

/** Whether `subjectType` and `reason` are among what the owner declared (`attention.subjects`). */
export function attentionDeclares(declaration: PluginAttentionDeclaration | undefined, subjectType: unknown, reason?: unknown): boolean {
  const subject = declaration?.subjects.find(item => item.type === subjectType);
  return subject !== undefined && (reason === undefined || subject.reasons.some(item => item.id === reason));
}

/** One entry read back from an owner's table, checked against the format and the owner's declaration: the entry, or what is wrong with it. */
export type AttentionEntryCheck = { readonly entry: AttentionOwnedEntry } | { readonly problem: string };

const instant = (value: unknown): value is string => typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));

/**
 * The one check of an owner's entry (batch 113 item 20): the SDK runs it on what the owner writes and on what a sync brings in, and the
 * platform runs it again on every row it reads from an owner's library, so a row written past the SDK, of a kind or reason the owner did
 * not declare, or one copying the object's content, is left out rather than shown.
 */
export function checkAttentionEntry(row: unknown, declaration: PluginAttentionDeclaration | undefined): AttentionEntryCheck {
  const fields: Readonly<Record<string, unknown>> = typeof row === "object" && row !== null ? { ...row } : {};
  if (!isAttentionId(fields.entry_id)) return { problem: "条目标识无效" };
  if (!isAttentionName(fields.subject_type) || !isAttentionId(fields.subject_id)) return { problem: "条目必须引用一个有效对象" };
  if (!isAttentionName(fields.reason)) return { problem: "条目原因无效" };
  if (!attentionDeclares(declaration, fields.subject_type, fields.reason)) return { problem: "条目的对象种类或原因不是主人声明过的" };
  if (!(STATUSES as readonly unknown[]).includes(fields.status)) return { problem: "条目状态无效" };
  const revision = Number(fields.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) return { problem: "条目修订号无效" };
  if (!instant(fields.created_at) || !instant(fields.updated_at)) return { problem: "条目时间无效" };
  const closed = fields.status === "done" || fields.status === "dismissed";
  if (closed ? !instant(fields.completed_at) : fields.completed_at !== null && fields.completed_at !== undefined) return { problem: "条目完成时间与状态不符" };
  if (typeof fields.detail_json !== "string" || utf8.encode(fields.detail_json).byteLength > ATTENTION_DETAIL_MAX_BYTES) return { problem: "detail 超过大小上限" };
  let detail: unknown;
  try { detail = JSON.parse(fields.detail_json); } catch { return { problem: "detail 不是 JSON" }; }
  const detailProblem = attentionDetailProblem(detail);
  if (detailProblem) return { problem: detailProblem };
  return { entry: {
    entry_id: fields.entry_id, subject_type: fields.subject_type, subject_id: fields.subject_id, reason: fields.reason,
    status: fields.status as AttentionStatus, detail: detail as Record<string, unknown>, revision,
    created_at: fields.created_at, updated_at: fields.updated_at, completed_at: closed ? fields.completed_at as string : null,
  } };
}

/** What `attentionEntries` writes through: the owner's write transaction, or a connection it writes its library with inside one. */
export interface AttentionEntriesWriter {
  get(sql: string, parameters?: readonly PluginSqlValue[]): unknown;
  run(sql: string, parameters?: readonly PluginSqlValue[]): unknown;
}

/**
 * The owner's own Attention entries (batch 113 item 20), in its own library (`ATTENTION_TABLE_SQL` in its schema), written in the same
 * transaction as the business change they are about. The platform reads the table read-only and knows the project and owner from where it
 * read it, so nothing here names either; what the person did with an entry is the platform's (`services.attention.setStatus`).
 *
 * ```ts
 * await services.database.transaction(caller.beforeEffect, tx => {
 *   tx.run("UPDATE reviews SET state = 'waiting' WHERE id = ?", [id]);
 *   attentionEntries(tx, manifest.attention).create({ subject_type: "review", subject_id: id, reason: "needs_decision" });
 * });
 * ```
 */
export function attentionEntries(tx: AttentionEntriesWriter | PluginDatabaseTransaction, declaration: PluginAttentionDeclaration | undefined): PluginAttentionEntriesWriter {
  const read = (entryId: string): AttentionOwnedEntry | null => {
    const row = tx.get(`SELECT ${COLUMNS.join(", ")} FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`, [entryId]);
    if (!row) return null;
    const checked = checkAttentionEntry(row, declaration);
    if ("problem" in checked) throw attentionErrors.invalid_reference(`Inbox Entry ${checked.problem}`);
    return checked.entry;
  };
  return Object.freeze<PluginAttentionEntriesWriter>({
    create(input: PluginAttentionEntryInput) {
      if (!isAttentionName(input.subject_type) || !isAttentionId(input.subject_id)) throw attentionErrors.invalid_reference("Inbox Entry 必须引用一个有效对象");
      if (!attentionDeclares(declaration, input.subject_type)) throw new ActionError("actions.forbidden", "插件没有在 Manifest 里声明这种对象");
      if (!attentionDeclares(declaration, input.subject_type, input.reason)) throw new ActionError("actions.forbidden", "插件没有为这种对象声明这个原因");
      const detail = input.detail ?? {};
      assertAttentionDetail(detail);
      const existing = tx.get(`SELECT entry_id FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ? AND reason = ?`,
        [input.subject_type, input.subject_id, input.reason]) as { entry_id: string } | undefined;
      if (existing) return { entry: read(existing.entry_id)!, created: false };
      if (input.entry_id !== undefined) {
        if (!isAttentionId(input.entry_id)) throw attentionErrors.invalid_reference("Inbox Entry 标识无效");
        if (tx.get(`SELECT 1 AS found FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`, [input.entry_id])) throw new ActionError("actions.forbidden", "条目 ID 已用于另一个对象");
      }
      const at = input.at ?? new Date().toISOString();
      const entry: AttentionOwnedEntry = {
        entry_id: input.entry_id ?? `inboxentry-${globalThis.crypto.randomUUID()}`, subject_type: input.subject_type, subject_id: input.subject_id,
        reason: input.reason, status: "open", detail, revision: 1, created_at: at, updated_at: at, completed_at: null,
      };
      tx.run(`INSERT INTO ${ATTENTION_ENTRIES_TABLE} (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`,
        [entry.entry_id, entry.subject_type, entry.subject_id, entry.reason, entry.status, JSON.stringify(detail), entry.revision, at, at, null]);
      return { entry, created: true };
    },
    // Always a new revision, the same status included: an owner that raises an item again is shown again over the person's earlier handling.
    setStatus(entryId: string, status: AttentionStatus, expectedRevision?: number) {
      const current = read(entryId);
      if (!current) throw attentionErrors.entry_not_found("找不到这个 Inbox Entry");
      if (expectedRevision != null && current.revision !== expectedRevision) throw attentionErrors.revision_conflict("这条 Inbox Entry 已经变化，请刷新后重试");
      assertAttentionTransition(current.status, status);
      const revision = current.revision + 1;
      if (!Number.isSafeInteger(revision)) throw attentionErrors.revision_conflict("Inbox Entry 修订号超出范围");
      const at = new Date().toISOString(), completedAt = status === "done" || status === "dismissed" ? at : null;
      tx.run(`UPDATE ${ATTENTION_ENTRIES_TABLE} SET status = ?, revision = ?, updated_at = ?, completed_at = ? WHERE entry_id = ?`, [status, revision, at, completedAt, entryId]);
      return { ...current, status, revision, updated_at: at, completed_at: completedAt };
    },
    deleteSubject(subjectType: AttentionSubjectType, subjectId: string) {
      const where = `FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ?`;
      const count = Number((tx.get(`SELECT count(*) AS total ${where}`, [subjectType, subjectId]) as { total: number }).total);
      if (count > 0) tx.run(`DELETE ${where}`, [subjectType, subjectId]);
      return count;
    },
  });
}

/** The status table both the owner's writes and the person's handling follow; staying put is always allowed. */
export function assertAttentionTransition(from: AttentionStatus, to: AttentionStatus): void {
  if (from !== to && !ATTENTION_STATUS_TRANSITIONS[from].includes(to)) throw attentionErrors.invalid_transition(`attention_invalid_transition:${from}:${to}`);
}

/**
 * The sync of an owner's entries between devices: the owner lists `ATTENTION_SYNC_COLLECTION` in its Manifest's `sync.collections` and
 * returns these bindings from its partition sync. A key is `[partition, "attention", entry_id]`; a received entry is checked as a written
 * one, and its revision never goes back: different content moves past the local revision, the same content keeps it.
 */
export function attentionSyncBindings(context: PartitionSyncContext, declaration: PluginAttentionDeclaration | undefined): PluginSyncBinding[] {
  const scope = context.sync;
  if (!scope || !declaration?.subjects.length) return [];
  const service = context.services?.sync;
  if (!service) throw new ActionError("actions.unredeemed", "个人空间同步服务未提供");
  return [{
    collection_id: ATTENTION_SYNC_COLLECTION_ID, replica: service.collection(ATTENTION_SYNC_COLLECTION_ID, attentionCollection(context.project_id!, declaration)),
    content: createSyncJsonContent({ spaceId: scope.spaceId, authorize: () => scope.assertActive() }),
  }];
}

function attentionCollection(projectId: string, declaration: PluginAttentionDeclaration): PluginSyncCollectionDefinition {
  return {
    tracking: ATTENTION_SYNC_COLLECTION.tracking!,
    create(db, context) {
      const decode = (key: string): string => {
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { return invalid(); }
        if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string" || parts[1] !== "attention" || !isAttentionId(parts[2])) invalid();
        if (parts[0] !== projectId) throw syncError("scope", "注意事项同步标识不属于这个位置");
        return parts[2] as string;
      };
      const row = (entryId: string) => db.prepare(`SELECT ${COLUMNS.join(", ")} FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).get(entryId);
      return {
        authorizeKey(key) { decode(key); context.authorize(); context.project(projectId); },
        belongsToProject: (key, target) => { decode(key); return target === projectId; },
        canUpload: key => { decode(key); return context.canUploadProject(projectId) !== false; },
        read(key) {
          const entry = row(decode(key));
          if (!entry) return null;
          const value = { format: 1, spaceId: context.spaceId, entry };
          wire(value, decode(key), context.spaceId, declaration);
          return value;
        },
        apply(key, value) {
          const entryId = decode(key);
          if (value === null) { db.prepare(`DELETE FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).run(entryId); return; }
          const entry = wire(value, entryId, context.spaceId, declaration);
          // One entry per subject and reason: when two devices each opened one, the lower id is kept on both.
          const twin = db.prepare(`SELECT entry_id FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ? AND reason = ? AND entry_id <> ?`)
            .get(entry.subject_type, entry.subject_id, entry.reason, entryId) as { entry_id: string } | undefined;
          if (twin && twin.entry_id < entryId) return;
          if (twin) db.prepare(`DELETE FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`).run(twin.entry_id);
          // A revision never goes back. Adopting different content moves past the local one, so an owner write that read the earlier
          // content cannot land over it; the same content coming back keeps its revision, so the person's handling of it still holds.
          const local = row(entryId) as Record<string, unknown> | undefined;
          const written = { ...entry, detail_json: JSON.stringify(entry.detail) } as Record<string, unknown>;
          const same = local !== undefined && COLUMNS.every(column => column === "revision" || local[column] === written[column]);
          upsert(db, entry, local === undefined ? entry.revision : Math.max(entry.revision, Number(local.revision) + (same ? 0 : 1)));
        },
      };
    },
  };
}

function wire(value: unknown, entryId: string, spaceId: string, declaration: PluginAttentionDeclaration): AttentionOwnedEntry {
  if (!isPlainRecord(value) || Object.keys(value).length !== 3 || value.format !== 1) invalid();
  if (value.spaceId !== spaceId) throw syncError("scope", "同步空间不匹配");
  if (!isPlainRecord(value.entry) || Object.keys(value.entry).length !== COLUMNS.length || COLUMNS.some(column => !Object.hasOwn(value.entry as object, column))) invalid();
  const checked = checkAttentionEntry(value.entry, declaration);
  if ("problem" in checked || checked.entry.entry_id !== entryId) invalid();
  return checked.entry;
}

function upsert(db: PluginSyncBusinessDatabase, entry: AttentionOwnedEntry, revision: number): void {
  if (!Number.isSafeInteger(revision)) invalid();
  db.prepare(`INSERT INTO ${ATTENTION_ENTRIES_TABLE} (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})
    ON CONFLICT (entry_id) DO UPDATE SET ${COLUMNS.filter(column => column !== "entry_id").map(column => `${column} = excluded.${column}`).join(", ")}`)
    .run(entry.entry_id, entry.subject_type, entry.subject_id, entry.reason, entry.status, JSON.stringify(entry.detail), revision,
      entry.created_at, entry.updated_at, entry.completed_at);
}

function invalid(): never {
  throw syncError("invalid", "注意事项同步数据不合法");
}
