import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, type OverviewTaskRow, type PartitionPluginDatabaseDeclaration, type PluginInvalidateTarget, type PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ObjectChanges, OFFSET_TIMESTAMP_FORMAT, clockInstant, overviewRows, type OtherEditMark, type OverviewRowsWriter } from "@molis-ai/molis-work-plugin-sdk";
import { storedTextRefOf } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isTodoDate, isTodoInstant, isTodoTime, todoErrors, type TodoCreateInput, type TodoFields, type TodoLinkInput } from "./action-schema.js";
import { TODO_PLUGIN_ID, TODO_SUBJECT_KIND, todoSourceRef, type TodoActorKind, type TodoChange, type TodoEditableField, type TodoItem, type TodoLink, type TodoRepeat, type TodoSource, type TodoStatus, type TodoWaiting } from "./contract.js";
import { showsText } from "./shared.js";
import type { TodoStores } from "./store.js";
import { normalizeWaiting } from "./waiting.js";

/**
 * The Todo library's one current schema (repository-anti-corruption §4.1), the organizer's tables included: new stores are created from it,
 * existing ones must already be at its version. Each partition (the personal space or a project) has its own copy
 * (`<partition>/libraries/<plugin_uuid>.db`, specs/unified-partition-plugins §4.2, batch 108).
 */
export const TODO_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "todo.project-deletion.data" }, order: 60 },
  version: 1, read_permission: "todo:read", write_permission: "todo:write", schema: `
  CREATE TABLE todo_items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    due_date TEXT,
    due_time TEXT,
    planned_date TEXT,
    remind_at TEXT,
    important INTEGER NOT NULL DEFAULT 0,
    waiting_json TEXT,
    repeat_json TEXT,
    sources_json TEXT NOT NULL DEFAULT '[]',
    links_json TEXT NOT NULL DEFAULT '[]',
    edited_fields_json TEXT NOT NULL DEFAULT '[]',
    archived_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL,
    reminder_acknowledged_at TEXT,
    other_title TEXT,
    notes_marks_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE todo_editor_versions(id TEXT PRIMARY KEY,revision INTEGER NOT NULL);
  CREATE TABLE todo_changes (
    change_id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    batch_id TEXT,
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    at TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT NOT NULL,
    revision_after INTEGER NOT NULL,
    reverted_by TEXT
  );
  CREATE INDEX todo_changes_item ON todo_changes (item_id);
  CREATE INDEX todo_changes_batch ON todo_changes (batch_id) WHERE batch_id IS NOT NULL;
  -- A deleted to-do with its history, kept a while so the person can put it back.
  CREATE TABLE todo_removals (
    removal_id TEXT PRIMARY KEY, item_id TEXT NOT NULL, item_json TEXT NOT NULL, changes_json TEXT NOT NULL, requests_json TEXT NOT NULL, at TEXT NOT NULL
  );
  CREATE TABLE todo_requests (
    request_id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- The organizer's review batches and what it remembers about sources (organize.ts).
  CREATE TABLE todo_batches (
    batch_id TEXT PRIMARY KEY, origin TEXT NOT NULL, method TEXT NOT NULL, title TEXT NOT NULL,
    body_json TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL,
    request_id TEXT UNIQUE
  );
  CREATE TABLE todo_source_memory (
    source_key TEXT NOT NULL, fingerprint TEXT NOT NULL, decision TEXT NOT NULL, item_id TEXT, reason TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (source_key, fingerprint)
  );

  -- The platform's overview table (specs/unified-partition-plugins §6.1): one task row per open todo.
  ${OVERVIEW_TABLE_SQL}
` };

/** Who is asking. The library is one partition's, so every todo in it is the caller's to see. */
export interface TodoAccess {
  readonly actor: TodoActorKind;
  readonly actorId: string;
}

/** What a caller read before editing a todo (roadmap item 75): the revision, and the title and notes as they were then. */
export interface TodoRead {
  readonly revision: number;
  readonly title?: string;
  readonly notes?: string;
}

/** What makes two requests one: who asked and the id they chose. */
export function todoRequestKey(access: Pick<TodoAccess, "actorId">, requestId: string | undefined): string | null {
  const id = requestId?.trim();
  return id ? JSON.stringify([access.actorId, id]) : null;
}

/** The SQL the store runs: reads are SELECT; writes are INSERT, UPDATE and DELETE. */
export interface TodoSql {
  get(sql: string, parameters?: readonly TodoSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly TodoSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly TodoSqlValue[]): { changes: number | bigint };
}
export type TodoSqlValue = string | number | null;

export const EDITABLE: readonly TodoEditableField[] = ["title", "notes", "due_date", "due_time", "planned_date", "remind_at", "important", "waiting", "repeat"];

export type ItemRow = {
  id: string; title: string; notes: string; status: string;
  due_date: string | null; due_time: string | null; planned_date: string | null; remind_at: string | null;
  important: number; reminder_acknowledged_at: string | null; waiting_json: string | null; repeat_json: string | null; sources_json: string; links_json: string; edited_fields_json: string;
  archived_at: string | null; completed_at: string | null; created_at: string; updated_at: string; revision: number;
  other_title: string | null; notes_marks_json: string;
};
export type ChangeRow = {
  change_id: string; item_id: string; batch_id: string | null; kind: string; actor: string; at: string;
  before_json: string | null; after_json: string; revision_after: number; reverted_by: string | null;
};

/** Marks of lines another writer put in the notes (`TodoItem.notes_marks`), as sync and placement carry them. */
export const isTodoMarks = (value: unknown): value is OtherEditMark[] => Array.isArray(value)
  && value.every(mark => !!mark && typeof mark === "object" && Number.isSafeInteger((mark as OtherEditMark).start) && (mark as OtherEditMark).start >= 0
    && typeof (mark as OtherEditMark).text === "string" && Object.keys(mark).length === 2);

export const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max;

/** The SQL layer hands back untyped rows; filter out empty slots and type them as the schema shapes. */
export const typedRows = <T>(rows: readonly (Readonly<Record<string, unknown>> | undefined)[]): T[] => rows.filter(Boolean) as unknown as T[];

/** Changing importance is the person's own decision, including when restoring an earlier value. */
function checkImportance(current: TodoItem | null, important: boolean, access: TodoAccess): void {
  if (access.actor !== "user" && important !== (current?.important ?? false)) throw todoErrors.forbidden("Only the user can change importance", { key: "todo.error.importance-user-only" });
}

/** Put back the fields a change touched, as they were before it. */
export function restore(current: TodoItem, change: TodoChange, at: string, access: TodoAccess): TodoItem {
  const before = (change.before ?? {}) as Record<string, unknown>;
  if (change.kind === "source") {
    const added = (change.after as { source_added?: TodoSource }).source_added;
    return { ...current, sources: added ? current.sources.filter(source => source.source_id !== added.source_id) : current.sources, updated_at: at, revision: current.revision + 1 };
  }
  if (change.kind === "link") {
    const added = (change.after as { link_added?: TodoLink }).link_added;
    const removed = before.link_added as TodoLink | undefined;
    const links = added ? current.links.filter(link => link.link_id !== added.link_id) : removed ? [...current.links, removed] : current.links;
    return { ...current, links, updated_at: at, revision: current.revision + 1 };
  }
  const restored = { ...current, ...(before as Partial<TodoItem>), updated_at: at, revision: current.revision + 1 };
  checkImportance(current, restored.important, access);
  return "remind_at" in before ? { ...restored, reminder_acknowledged_at: null } : restored;
}

export function fromRow(row: ItemRow): TodoItem {
  return {
    id: row.id, title: row.title, notes: row.notes, status: row.status as TodoStatus,
    due_date: row.due_date, due_time: row.due_time, planned_date: row.planned_date, remind_at: row.remind_at,
    reminder_acknowledged_at: row.reminder_acknowledged_at ?? null, important: row.important === 1,
    waiting: row.waiting_json ? JSON.parse(row.waiting_json) as TodoWaiting : null, repeat: row.repeat_json ? JSON.parse(row.repeat_json) as TodoRepeat : null,
    sources: JSON.parse(row.sources_json) as TodoSource[], links: JSON.parse(row.links_json) as TodoLink[],
    edited_fields: JSON.parse(row.edited_fields_json) as TodoEditableField[],
    archived_at: row.archived_at, completed_at: row.completed_at, created_at: row.created_at, updated_at: row.updated_at,
    revision: row.revision, other_title: row.other_title ?? null,
    notes_marks: JSON.parse(row.notes_marks_json) as OtherEditMark[],
  };
}

export function findTodo(db: Pick<TodoSql, "get">, id: string): TodoItem | null {
  const row = db.get("SELECT * FROM todo_items WHERE id = ?", [id]) as ItemRow | null | undefined;
  return row ? fromRow(row) : null;
}

export function toRow(item: TodoItem): (string | number | null)[] {
  return [item.id, item.title, item.notes, item.status, item.due_date, item.due_time, item.planned_date, item.remind_at,
    item.important ? 1 : 0, item.waiting ? JSON.stringify(item.waiting) : null, item.repeat ? JSON.stringify(item.repeat) : null, JSON.stringify(item.sources), JSON.stringify(item.links),
    JSON.stringify(item.edited_fields), item.archived_at, item.completed_at, item.created_at, item.updated_at, item.revision, item.reminder_acknowledged_at,
    item.other_title, JSON.stringify(item.notes_marks)];
}

export function changeFromRow(row: ChangeRow): TodoChange {
  return { change_id: row.change_id, item_id: row.item_id, batch_id: row.batch_id, kind: row.kind as TodoChange["kind"], actor: row.actor as TodoActorKind,
    at: row.at, before: row.before_json ? JSON.parse(row.before_json) : null, after: JSON.parse(row.after_json), revision_after: row.revision_after, reverted_by: row.reverted_by };
}

/** Everything a caller may set, checked. A repeat is not here: it moves the todo's date, so it starts once the other fields are known (`startRepeat`). */
export function normalizeFields(patch: TodoFields, current: TodoItem | null, access: TodoAccess, day: string): Partial<TodoItem> {
  const out: { -readonly [K in keyof TodoItem]?: TodoItem[K] } = {};
  if (patch.title !== undefined) {
    const title = String(patch.title).trim();
    if (!showsText(title)) throw todoErrors.invalid("A to-do needs a title", { key: "todo.error.title-empty" });
    out.title = title;
  }
  if (patch.notes !== undefined) out.notes = String(patch.notes);
  for (const field of ["due_date", "planned_date"] as const) {
    const value = patch[field];
    if (value === undefined) continue;
    if (value !== null && !isTodoDate(value)) throw field === "due_date"
      ? todoErrors.invalid("Invalid due date", { key: "todo.error.due-date-invalid" })
      : todoErrors.invalid("Invalid planned date", { key: "todo.error.planned-date-invalid" });
    out[field] = value;
  }
  if (patch.due_time !== undefined) {
    if (patch.due_time !== null && !isTodoTime(patch.due_time)) throw todoErrors.invalid("Invalid due time", { key: "todo.error.due-time-invalid" });
    out.due_time = patch.due_time;
  }
  if (patch.due_date === null && patch.due_time === undefined && current?.due_time) out.due_time = null;
  if (patch.remind_at !== undefined) {
    if (patch.remind_at !== null && !isTodoInstant(patch.remind_at)) throw todoErrors.invalid("Invalid reminder timestamp",
      { key: "todo.error.reminder-time-invalid", args: { format: OFFSET_TIMESTAMP_FORMAT } });
    out.remind_at = patch.remind_at === null ? null : new Date(patch.remind_at).toISOString();
  }
  if (patch.important !== undefined) {
    checkImportance(current, patch.important, access);
    out.important = patch.important;
  }
  if (patch.waiting !== undefined) out.waiting = patch.waiting === null ? null : normalizeWaiting(patch.waiting, current?.waiting ?? null, day, isTodoDate);
  return out;
}

export function normalizeSources(input: TodoCreateInput["sources"], access: TodoAccess, at: string): TodoSource[] {
  if (!input?.length) {
    return [{ source_id: crypto.randomUUID(), ...todoSourceRef(access.actor === "assistant" ? "todo.source.assistant" : "todo.source.manual"),
      manually_entered: access.actor !== "assistant", title: "", excerpt: "", reason: "", subject: null, open: null, added_at: at }];
  }
  return input.map(source => {
    const { plugin_id } = source;
    const label_ref = storedTextRefOf(source.label_ref, plugin_id);
    if (!plugin_id?.trim() || !label_ref) throw todoErrors.invalid("Invalid source plugin or label reference", { key: "common.error.invalid" });
    const title = String(source.title ?? "").trim();
    const builtinSource = plugin_id === TODO_PLUGIN_ID && "key" in label_ref
      && (label_ref.key === "todo.source.manual" || label_ref.key === "todo.source.assistant");
    if (!title && !builtinSource) throw todoErrors.invalid("A source needs a title", { key: "todo.error.source-title-required" });
    const subject = source.subject ? { kind: String(source.subject.kind), id: String(source.subject.id) } : null;
    if (subject && (!text(subject.kind, 80) || !text(subject.id, 200))) throw todoErrors.invalid("Invalid source subject", { key: "common.error.invalid" });
    return { source_id: crypto.randomUUID(), plugin_id, label_ref, manually_entered: false, title, excerpt: String(source.excerpt ?? ""),
      reason: String(source.reason ?? ""), subject, open: normalizeOpen(source.open), added_at: at };
  });
}

export function normalizeOpen(value: TodoLinkInput["open"]): { surface: string; id: string } | null {
  if (!value) return null;
  if (!/^[a-z0-9_-]{1,40}$/u.test(String(value.surface)) || !text(value.id, 200)) throw todoErrors.invalid("Invalid open target", { key: "common.error.invalid" });
  return { surface: value.surface, id: value.id };
}

/**
 * The two times a todo rings: the person's own reminder until they have seen it, and nine on the day to follow up for as long as it waits.
 * Neither takes the other's place.
 */
export function ringTimes(item: TodoItem | null): { readonly own: string | null; readonly follow: string | null } {
  if (item === null || item.archived_at !== null || item.status === "done" || item.status === "cancelled") return { own: null, follow: null };
  const day = item.status === "waiting" ? item.waiting?.follow_up_on : null;
  return { own: item.reminder_acknowledged_at === null ? item.remind_at : null, follow: day ? clockInstant(day, "09:00", null) : null };
}

/** The time in the todo's overview row, which is the one the platform registered. */
export const overviewRemindAt = (db: Pick<TodoSql, "get">, id: string): string | null =>
  (db.get(`SELECT remind_at FROM ${OVERVIEW_TABLE} WHERE kind = 'task' AND row_id = ?`, [id])?.remind_at ?? null) as string | null;

/** One `task` row in the platform's overview table per todo still to do; done, cancelled, archived or deleted todos have none. */
function todoOverviewRow(item: TodoItem, remindAt: string | null): OverviewTaskRow | null {
  if (item.archived_at !== null || item.status === "done" || item.status === "cancelled") return null;
  return {
    row_id: item.id, title: item.title, status: "open", updated_at: item.updated_at,
    due_at: item.due_date ? new Date(`${item.due_date}T${item.due_time ?? "23:59"}:00`).toISOString() : null,
    remind_at: remindAt,
    priority: item.important ? 3 : null,
    tags: item.status === "open" ? [] : [item.status],
  };
}

/**
 * Writes (or removes) the overview row of `item` in the transaction `db` belongs to. A row has one reminder time: the person's own, else the
 * day to follow up. A follow-up already past goes in only if the row held it before: one that came beside the person's own reminder was told
 * by its own entry (`reminders.ts`), and would be told again.
 */
export function writeTodoOverview(db: OverviewRowsWriter & Pick<TodoSql, "get">, before: TodoItem | null, item: TodoItem, now: Date): void {
  const { own, follow } = ringTimes(item), was = ringTimes(before);
  const stays = follow !== null && (Date.parse(follow) > now.getTime() || (was.own === null && was.follow === follow && overviewRemindAt(db, item.id) !== null));
  const rows = overviewRows(db), row = todoOverviewRow(item, own ?? (stays ? follow : null));
  if (row === null) rows.remove("task", item.id);
  else rows.upsert("task", row);
}

export function removeTodoOverview(db: OverviewRowsWriter, id: string): void {
  overviewRows(db).remove("task", id);
}

/** Every deleted todo disappears from its page and search. Its prior state determines the other projections. */
export const deleteTopics = ["self", "search"] as const;
/** `became`: that it is gone, or that only something beside it moved on (`PluginInvalidateTarget.objects`). */
export type RecordChange = (subject: ActionSubject, topics: readonly InvalidateTopic[], became?: PluginInvalidateTarget["objects"]) => void;

/** A batch may write several items, add a backlink, or only decide a suggestion. Notify once, after its transaction commits. */
export function notifyingWrites(stores: TodoStores, ui?: Pick<PluginUiClient, "invalidate">, declared: readonly InvalidateTopic[] = []): TodoStores["write"] {
  if (!ui) return stores.write;
  return async run => {
    const topics = new Set<InvalidateTopic>();
    const subjects = new Map<string, ActionSubject>(), changes = new ObjectChanges();
    const result = await stores.write(store => run(store.recordingChanges((subject, affected, became) => {
      // A batch of suggestions is no thing of its own that anybody waits for.
      if (subject.kind === TODO_SUBJECT_KIND && became !== "same") changes[became ?? "changed"](subject.kind, subject.id);
      const pending = subject.kind === TODO_SUBJECT_KIND ? affected.filter(topic => !declared.includes(topic)) : affected;
      if (!pending.length) return;
      subjects.set(JSON.stringify([subject.kind, subject.id]), subject);
      for (const topic of pending) topics.add(topic);
    })));
    // The pages first, all in one; then what became of each, for whoever waits for one of them.
    // Once the caller's access has ended the Host refuses the notice, and the committed write and its result stand.
    if (subjects.size) try { ui.invalidate({ topics: [...topics], subjects: [...subjects.values()], objects: "same" }); } catch { /* No notice for a caller whose access ended. */ }
    changes.tell(ui);
    return result;
  };
}

/** The index and the home follow the item revision. An acknowledgement changes the overview and due-event projection without changing that revision. */
export function itemWritten(record: RecordChange, before: TodoItem | null, after: TodoItem | null): void {
  const item = after ?? before!;
  const topics: InvalidateTopic[] = ["self"], edited = before?.revision !== after?.revision;
  if (edited) topics.push("search");
  const active = [before, after].filter((row): row is TodoItem => !!row && !row.archived_at && row.status !== "done" && row.status !== "cancelled");
  if (active.length) topics.push("overview");
  if (active.length && edited) topics.push("home");
  if (active.some(row => row.due_date || row.planned_date || (row.remind_at && !row.reminder_acknowledged_at) ||
    (row.status === "waiting" && row.waiting?.follow_up_on))) topics.push("mainline");
  record({ kind: TODO_SUBJECT_KIND, id: item.id }, topics, !after ? "gone" : edited ? undefined : "same");
  if (before?.links === after?.links) return;
  const linked = (row: TodoItem | null) => new Set(row?.links.filter(link => link.kind === "todo").map(link => link.subject.id));
  const old = linked(before), next = linked(after);
  for (const id of new Set([...old, ...next])) {
    if (old.has(id) !== next.has(id)) record({ kind: TODO_SUBJECT_KIND, id }, ["self"], "same");
  }
}
