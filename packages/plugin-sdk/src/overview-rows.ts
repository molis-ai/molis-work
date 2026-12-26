import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertAttentionTransition, attentionErrors, isAttentionId, isAttentionName, type AttentionOwnedEntry, type AttentionStatus, type AttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ATTENTION_ENTRIES_TABLE, ATTENTION_ENTRY_COLUMNS, type PluginAttentionDeclaration, type PluginAttentionEntriesWriter, type PluginAttentionEntryInput, type PluginDatabaseTransaction, type PluginSqlValue, OVERVIEW_KINDS, OVERVIEW_NOTIFICATION_LEVELS, OVERVIEW_RUN_NEEDS, OVERVIEW_TABLE, OVERVIEW_TASK_STATUSES, type OverviewKind, type OverviewRowByKind, type PluginOverviewProjectionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { STATE_RING_FAMILIES } from "@molis-ai/molis-work-contracts/platform/ui";
import { isTimeZone } from "./card-values.js";

const STATUSES: readonly AttentionStatus[] = ["open", "in_progress", "done", "dismissed"];

/** Refused as in `strict-json`: a parsed `__proto__` or `constructor` key would reach whatever merges the detail into an object. */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

const COLUMNS = ATTENTION_ENTRY_COLUMNS;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function detailValueProblem(value: unknown): string | null {
  if (value === null || typeof value === "boolean" || typeof value === "string") return null;
  if (typeof value === "number") return Number.isFinite(value) ? null : "Invalid detail number";
  if (Array.isArray(value)) {
    for (const item of value) {
      const problem = detailValueProblem(item);
      if (problem) return problem;
    }
    return null;
  }
  if (isPlainRecord(value)) {
    for (const key of Object.keys(value)) {
      if (PROTOTYPE_KEYS.has(key)) return "Invalid detail key";
      const problem = detailValueProblem(value[key]);
      if (problem) return problem;
    }
    return null;
  }
  return "detail contains an unsupported value type";
}

/**
 * What is wrong with an entry's detail, or null: a JSON object. How large it is and what it names are the owner's (decision 70: no platform
 * business limits, no guessing intent from key names); keep it a small reference, never a copy of the object (`skills/molis-plugin-dev`).
 */
function attentionDetailProblem(detail: unknown): string | null {
  if (!isPlainRecord(detail)) return "detail must be a structured object";
  return detailValueProblem(detail);
}

function assertAttentionDetail(detail: unknown): asserts detail is Record<string, unknown> {
  const problem = attentionDetailProblem(detail);
  if (problem) throw attentionErrors.invalid_reference("Invalid attention entry detail", { key: "common.error.invalid" });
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
    if (Object.hasOwn(input, field)) throw new ActionError("actions.forbidden", "Attention entry owner and project cannot be supplied as input", { text_key: "common.error.forbidden" });
  }
}

export type AttentionEntryCheck = { readonly entry: AttentionOwnedEntry } | { readonly problem: string };

const instant = (value: unknown): value is string => typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));

/**
 * The one check of an owner's entry (batch 113 item 20): the SDK runs it on what the owner writes and on what a sync brings in, and the
 * platform runs it again on every row it reads from an owner's library, so a row written past the SDK, of a kind or reason the owner did
 * not declare, or one that is not readable, is left out with a diagnostic (the reader's `entry_dropped`) rather than shown.
 */
export function checkAttentionEntry(row: unknown, declaration: PluginAttentionDeclaration | undefined): AttentionEntryCheck {
  const fields: Readonly<Record<string, unknown>> = typeof row === "object" && row !== null ? { ...row } : {};
  if (!isAttentionId(fields.entry_id)) return { problem: "Invalid item id" };
  if (!isAttentionName(fields.subject_type) || !isAttentionId(fields.subject_id)) return { problem: "An item must refer to a valid object" };
  if (!isAttentionName(fields.reason)) return { problem: "Invalid item reason" };
  if (!attentionDeclares(declaration, fields.subject_type, fields.reason)) return { problem: "The item's object kind or reason is not one the owner declared" };
  if (!(STATUSES as readonly unknown[]).includes(fields.status)) return { problem: "Invalid item state" };
  const revision = Number(fields.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) return { problem: "Invalid item revision" };
  if (!isAttentionId(fields.incarnation)) return { problem: "Invalid item creation number" };
  if (!instant(fields.created_at) || !instant(fields.updated_at)) return { problem: "Invalid item time" };
  const closed = fields.status === "done" || fields.status === "dismissed";
  if (closed ? !instant(fields.completed_at) : fields.completed_at !== null && fields.completed_at !== undefined) return { problem: "Item completion time does not match its state" };
  // A row read from a table carries `detail_json`; an entry in hand carries `detail`, checked as it is (a NaN would read back as null).
  let detail: unknown = fields.detail;
  if (!Object.hasOwn(fields, "detail")) {
    if (typeof fields.detail_json !== "string") return { problem: "detail is not JSON" };
    try { detail = JSON.parse(fields.detail_json); } catch { return { problem: "detail is not JSON" }; }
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
 * await services.database.transaction(tx => {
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
    if ("problem" in checked) throw attentionErrors.invalid_reference("Invalid attention entry readback", { key: "common.error.invalid" });
    return checked.entry;
  };
  return Object.freeze<PluginAttentionEntriesWriter>({
    create(input: PluginAttentionEntryInput) {
      assertAttentionEntryInput(input);
      if (!isAttentionName(input.subject_type) || !isAttentionId(input.subject_id)) throw attentionErrors.invalid_reference("Invalid attention subject", { key: "common.error.invalid" });
      if (!attentionDeclares(declaration, input.subject_type)) throw new ActionError("actions.forbidden", "Undeclared attention subject type", { text_key: "common.error.forbidden" });
      if (!attentionDeclares(declaration, input.subject_type, input.reason)) throw new ActionError("actions.forbidden", "Undeclared reason for this attention subject", { text_key: "common.error.forbidden" });
      const detail = input.detail ?? {};
      assertAttentionDetail(detail);
      const existing = tx.get(`SELECT entry_id FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ? AND reason = ?`,
        [input.subject_type, input.subject_id, input.reason]) as { entry_id: string } | undefined;
      if (existing) return { entry: read(existing.entry_id)!, created: false };
      if (input.entry_id !== undefined) {
        if (!isAttentionId(input.entry_id)) throw attentionErrors.invalid_reference("Invalid attention entry ID", { key: "common.error.invalid" });
        if (tx.get(`SELECT 1 AS found FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`, [input.entry_id])) throw new ActionError("actions.forbidden", "Attention entry ID is bound to another subject", { text_key: "common.error.forbidden" });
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
    // A local write, so the last one wins (Decision 88 / D6): no revision is compared.
    setStatus(entryId: string, status: AttentionStatus) {
      const current = read(entryId);
      if (!current) throw attentionErrors.entry_not_found("Attention entry not found", { key: "common.error.attention-entry-missing" });
      assertAttentionTransition(current.status, status);
      const revision = current.revision + 1;
      if (!Number.isSafeInteger(revision)) throw attentionErrors.revision_conflict("Attention revision exceeds the safe integer range", { key: "common.error.conflict" });
      const at = new Date().toISOString(), completedAt = status === "done" || status === "dismissed" ? at : null;
      tx.run(`UPDATE ${ATTENTION_ENTRIES_TABLE} SET status = ?, revision = ?, updated_at = ?, completed_at = ? WHERE entry_id = ?`, [status, revision, at, completedAt, entryId]);
      return { ...current, status, revision, updated_at: at, completed_at: completedAt };
    },
    deleteSubject(subjectType: AttentionSubjectType, subjectId: string) {
      if (!isAttentionName(subjectType) || !isAttentionId(subjectId)) throw attentionErrors.invalid_reference("Invalid attention subject", { key: "common.error.invalid" });
      if (!attentionDeclares(declaration, subjectType)) throw new ActionError("actions.forbidden", "Undeclared attention subject type", { text_key: "common.error.forbidden" });
      const where = `FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ?`;
      const count = Number((tx.get(`SELECT count(*) AS total ${where}`, [subjectType, subjectId]) as { total: number }).total);
      if (count > 0) tx.run(`DELETE ${where}`, [subjectType, subjectId]);
      return count;
    },
  });
}

const RING_STATES: ReadonlySet<string> = new Set(STATE_RING_FAMILIES.flatMap(family => [...family.states]));

const OPEN_PART = /^[A-Za-z0-9._:-]+$/u;

/**
 * Keeps the platform's overview table (`OVERVIEW_TABLE_SQL`, which the plugin writes into its partition library schema) in the same
 * transaction as the business write it sums up (specs/unified-partition-plugins §6.1). Every row is checked against the kind's format
 * before it is written. The platform reads the table read-only and stamps the partition and installation.
 *
 * ```ts
 * await services.database.transaction(tx => {
 *   tx.run("UPDATE todos SET done = 1 WHERE id = ?", [id]);
 *   overviewRows(tx).upsert("task", { row_id: id, title, status: "done", updated_at: now });
 * });
 * ```
 */
/**
 * What `overviewRows` writes through: a write transaction of the plugin's library (`services.database.transaction`), or any connection
 * the plugin writes the same library with inside one transaction (its sync apply, its own store in a test).
 */
export interface OverviewRowsWriter {
  get(sql: string, parameters?: readonly PluginSqlValue[]): unknown;
  run(sql: string, parameters?: readonly PluginSqlValue[]): unknown;
}

export function overviewRows(tx: OverviewRowsWriter | PluginDatabaseTransaction) {
  return {
    upsert<K extends OverviewKind>(kind: K, row: OverviewRowByKind[K]): void {
      const values = overviewColumns(kind, row);
      const columns = Object.keys(values);
      tx.run(`INSERT INTO ${OVERVIEW_TABLE} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})
        ON CONFLICT (kind, row_id) DO UPDATE SET ${columns.filter(column => column !== "kind" && column !== "row_id").map(column => `${column} = excluded.${column}`).join(", ")}`,
      Object.values(values));
    },
    remove(kind: OverviewKind, rowId: string): void {
      assertKind(kind);
      tx.run(`DELETE FROM ${OVERVIEW_TABLE} WHERE kind = ? AND row_id = ?`, [kind, rowId]);
    },
    /** Removes every row of a kind whose id starts with `prefix`: the occurrences of one recurring event before they are laid out again. */
    removePrefix(kind: OverviewKind, prefix: string): void {
      assertKind(kind);
      if (!prefix) throw overviewInvalid("Overview row prefix is empty");
      tx.run(`DELETE FROM ${OVERVIEW_TABLE} WHERE kind = ? AND instr(row_id, ?) = 1`, [kind, prefix]);
    },
  };
}

/** Exclusive end of the owner's declared projection window. Without a declaration the owner can publish events at any time. */
export function overviewEventWindowEnd(now: Date, projection: Pick<PluginOverviewProjectionDeclaration, "event_window_days">): Date | null {
  if (projection.event_window_days === undefined) return null;
  const end = new Date(now.getTime() + projection.event_window_days * 86_400_000);
  return Number.isNaN(end.getTime()) ? null : end;
}

function overviewInvalid(message: string): ActionError {
  return new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
}

function assertKind(kind: unknown): asserts kind is OverviewKind {
  if (!(OVERVIEW_KINDS as readonly unknown[]).includes(kind)) throw overviewInvalid("Unknown overview kind");
}

/** The columns of one row, checked against its kind's format (`checkOverviewRow`, which the platform runs again when it reads); a field the kind does not use is not written. */
export function overviewColumns<K extends OverviewKind>(kind: K, row: OverviewRowByKind[K]): Record<string, PluginSqlValue> {
  const checked = checkOverviewRow(kind, row);
  if ("problem" in checked) throw overviewInvalid(`Invalid ${kind} overview row`);
  return { ...checked.columns };
}

/** One overview row checked against its kind's format: the columns to write, or what is wrong with it, in words its author can act on. */
export type OverviewRowCheck = { readonly columns: Readonly<Record<string, PluginSqlValue>> } | { readonly problem: string };

const OVERVIEW_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;

/**
 * The one check of an overview row (specs/unified-partition-plugins §6.1): the SDK runs it before a plugin writes (`overviewRows`), and the
 * platform runs it again on every row it reads back, so a row written past the SDK is left out of the overview rather than breaking it.
 * A field the kind does not use is not in the columns.
 */
export function checkOverviewRow(kind: unknown, row: unknown): OverviewRowCheck {
  let problem: string | null = null;
  const fail = (message: string): null => {
    problem ??= message;
    return null;
  };
  if (!(OVERVIEW_KINDS as readonly unknown[]).includes(kind)) return { problem: `${String(kind)} is not a platform overview kind` };
  // Read as plain fields: a plugin written in JavaScript, or a row read back from a library, may hold anything.
  const fields: Readonly<Record<string, unknown>> = typeof row === "object" && row !== null ? { ...row } : {};
  const text = (value: unknown, field: string, required = false): string | null => {
    if (value === undefined || value === null) return required ? fail(`Overview row is missing ${field}`) : null;
    if (typeof value !== "string" || value.length === 0) return fail(`Overview row ${field} must be non-empty text`);
    return value;
  };
  const instant = (value: unknown, field: string, required = false): string | null => {
    if ((value === undefined || value === null) && !required) return null;
    if (typeof value !== "string" || !OVERVIEW_INSTANT.test(value) || Number.isNaN(Date.parse(value))
      || new Date(value.slice(0, 10) + "T00:00:00Z").toISOString().slice(0, 10) !== value.slice(0, 10)) return fail(`Overview row ${field} must be a time with a time zone (ISO 8601)`);
    return value;
  };
  const base: Record<string, PluginSqlValue> = {
    kind: kind as OverviewKind, row_id: text(fields.row_id, "row_id", true),
    title: text(fields.title, "title", true), updated_at: instant(fields.updated_at, "updated_at", true),
  };
  let columns: Record<string, PluginSqlValue>;
  if (kind === "task") {
    if (!(OVERVIEW_TASK_STATUSES as readonly unknown[]).includes(fields.status)) fail("Todo status can only be open, done or cancelled");
    const priority = fields.priority ?? null;
    if (priority !== null && !(Number.isInteger(priority) && (priority as number) >= 0 && (priority as number) <= 3)) fail("Todo priority is 0 to 3");
    const tags = fields.tags ?? [];
    const tagsValid = Array.isArray(tags) && tags.every(tag => typeof tag === "string" && tag.length > 0);
    if (!tagsValid) fail("Todo tags must be an array of non-empty text");
    columns = { ...base, status: fields.status as string, due_at: instant(fields.due_at, "due_at"), remind_at: instant(fields.remind_at, "remind_at"),
      priority: priority as number | null, tags_json: tagsValid && (tags as unknown[]).length ? JSON.stringify(tags) : null };
  } else if (kind === "event") {
    const startsAt = instant(fields.starts_at, "starts_at", true), endsAt = instant(fields.ends_at, "ends_at");
    if (startsAt !== null && endsAt !== null && Date.parse(endsAt) < Date.parse(startsAt)) fail("Calendar ends_at cannot be earlier than starts_at");
    if (fields.all_day !== undefined && typeof fields.all_day !== "boolean") fail("Calendar all_day can only be true or false");
    const timeZone = text(fields.time_zone, "time_zone");
    if (timeZone !== null && !isTimeZone(timeZone)) fail("Calendar time_zone must be a valid IANA time zone");
    columns = { ...base, starts_at: startsAt, ends_at: endsAt, all_day: fields.all_day === undefined ? null : fields.all_day ? 1 : 0,
      time_zone: timeZone, remind_at: instant(fields.remind_at, "remind_at") };
  } else if (kind === "notification") {
    if (!(OVERVIEW_NOTIFICATION_LEVELS as readonly unknown[]).includes(fields.level)) fail("Notification level can only be info, warning or urgent");
    columns = { ...base, level: fields.level as string, source: text(fields.source, "source"),
      occurred_at: instant(fields.occurred_at, "occurred_at", true) };
  } else if (kind === "background_task") {
    if (typeof fields.state !== "string" || !RING_STATES.has(fields.state)) fail("Background task state must be a value in the platform's state ring vocabulary");
    if (typeof fields.waiting !== "boolean") fail("Background task waiting can only be true or false");
    const reportsTo = fields.reports_to ?? null;
    if (reportsTo !== null && reportsTo !== "assistant") fail("Background task reports_to can only be assistant");
    columns = { ...base, state: fields.state as string, waiting: fields.waiting === true ? 1 : 0, started_at: instant(fields.started_at, "started_at"),
      reports_to: reportsTo as string | null, ...open(fields.open) };
  } else if (kind === "scheduled_run") {
    const needs = fields.needs ?? [];
    const needsValid = Array.isArray(needs) && needs.length <= OVERVIEW_RUN_NEEDS.length && new Set(needs).size === needs.length
      && needs.every(need => (OVERVIEW_RUN_NEEDS as readonly unknown[]).includes(need));
    if (!needsValid) fail("Scheduled run needs can only be network and model, without duplicates");
    const dueAt = instant(fields.due_at, "due_at", true), missedAt = instant(fields.missed_at, "missed_at");
    columns = { ...base, due_at: dueAt, missed_at: missedAt, needs_json: needsValid && (needs as unknown[]).length ? JSON.stringify(needs) : null, ...open(fields.open) };
  } else {
    columns = { ...base, summary: text(fields.summary, "summary") };
  }
  return problem === null ? { columns } : { problem };

  function open(value: unknown): { open_surface: string | null; open_id: string | null } {
    if (value === undefined || value === null) return { open_surface: null, open_id: null };
    const target = value as { surface?: unknown; id?: unknown };
    if (typeof value !== "object" || typeof target.surface !== "string" || typeof target.id !== "string" || !OPEN_PART.test(target.surface) || !OPEN_PART.test(target.id)) {
      fail("Overview row open must be { surface, id }, using only letters, digits or ._:-");
      return { open_surface: null, open_id: null };
    }
    return { open_surface: target.surface, open_id: target.id };
  }
}
