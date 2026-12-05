import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  assertAttentionTransition, attentionErrors, isAttentionId, isAttentionName,
  type AttentionOwnedEntry, type AttentionStatus, type AttentionSubjectType,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import {
  ATTENTION_ENTRIES_TABLE, ATTENTION_ENTRY_COLUMNS,
  type PluginAttentionDeclaration, type PluginAttentionEntriesWriter, type PluginAttentionEntryInput, type PluginDatabaseTransaction, type PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";

const DETAIL_MAX_BYTES = 4096;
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
const COLUMNS = ATTENTION_ENTRY_COLUMNS;
const utf8 = new TextEncoder();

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
function attentionDetailProblem(detail: unknown): string | null {
  if (!isPlainRecord(detail)) return "detail 必须是结构化对象";
  const problem = detailValueProblem(detail, 0, { nodes: 0 });
  if (problem) return problem;
  let serialized: string;
  try { serialized = JSON.stringify(detail); } catch { return "detail 无法序列化"; }
  return utf8.encode(serialized).byteLength > DETAIL_MAX_BYTES ? "detail 超过大小上限" : null;
}

function assertAttentionDetail(detail: unknown): asserts detail is Record<string, unknown> {
  const problem = attentionDetailProblem(detail);
  if (problem) throw attentionErrors.invalid_reference(`Inbox Entry ${problem}`);
}

/** Whether `subjectType` and `reason` are among what the owner declared (`attention.subjects`). */
function attentionDeclares(declaration: PluginAttentionDeclaration | undefined, subjectType: unknown, reason?: unknown): boolean {
  const subject = declaration?.subjects.find(item => item.type === subjectType);
  return subject !== undefined && (reason === undefined || subject.reasons.some(item => item.id === reason));
}

/** One entry read back from an owner's table, checked against the format and the owner's declaration: the entry, or what is wrong with it. */
/**
 * Who owns an entry and which project it is in come from where it is written (the owner's own library, or the installation the platform
 * joins), never from what the writer passes: an input that names an owner or a project is refused before anything is written (S-68,
 * ATTN-OWNER-02), so a writer that tries to write as another owner learns it at once instead of finding the entry under its own name.
 */
export function assertAttentionEntryInput(input: object): void {
  for (const field of ["owner_plugin_uuid", "owner_plugin_id", "project_id"]) {
    if (Object.hasOwn(input, field)) throw new ActionError("actions.forbidden", "条目的主人和所在项目由写入的位置决定，不能写在输入里");
  }
}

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
  if (!isAttentionId(fields.incarnation)) return { problem: "条目创建号无效" };
  if (!instant(fields.created_at) || !instant(fields.updated_at)) return { problem: "条目时间无效" };
  const closed = fields.status === "done" || fields.status === "dismissed";
  if (closed ? !instant(fields.completed_at) : fields.completed_at !== null && fields.completed_at !== undefined) return { problem: "条目完成时间与状态不符" };
  // A row read from a table carries `detail_json`; an entry in hand carries `detail`, checked as it is (a NaN would read back as null).
  let detail: unknown = fields.detail;
  if (!Object.hasOwn(fields, "detail")) {
    if (typeof fields.detail_json !== "string" || utf8.encode(fields.detail_json).byteLength > DETAIL_MAX_BYTES) return { problem: "detail 超过大小上限" };
    try { detail = JSON.parse(fields.detail_json); } catch { return { problem: "detail 不是 JSON" }; }
  }
  const detailProblem = attentionDetailProblem(detail);
  if (detailProblem) return { problem: detailProblem };
  return { entry: {
    entry_id: fields.entry_id, subject_type: fields.subject_type, subject_id: fields.subject_id, reason: fields.reason,
    status: fields.status as AttentionStatus, detail: detail as Record<string, unknown>, revision, incarnation: fields.incarnation,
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
      assertAttentionEntryInput(input);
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
        reason: input.reason, status: "open", detail, revision: 1, incarnation: globalThis.crypto.randomUUID(), created_at: at, updated_at: at, completed_at: null,
      };
      tx.run(`INSERT INTO ${ATTENTION_ENTRIES_TABLE} (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`,
        [entry.entry_id, entry.subject_type, entry.subject_id, entry.reason, entry.status, JSON.stringify(detail), entry.revision, entry.incarnation, at, at, null]);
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
