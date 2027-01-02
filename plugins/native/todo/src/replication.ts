import type { PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBusinessDatabase, PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { assertJsonMatches, definePluginSyncErrors, isIsoTimestamp, isRecord, mergeOwnFields, mergeRowExtras, setOwnProperty, splitRequiredFields, recurrenceProblem, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { storedTextRefOf } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isTodoDate, isTodoInstant, isTodoTime, linkKind, outcome, relation, repeat as repeatSchema, todoErrors, waiting as waitingSchema } from "./action-schema.js";
import { TODO_PLUGIN_ID, TODO_STATUSES, TODO_SUBJECT_KIND, type TodoChange, type TodoItem, type TodoRepeat, type TodoWaiting } from "./contract.js";
import { noteFollowUp, type FollowUpChanges } from "./reminders.js";
import { EDITABLE, changeFromRow, findTodo, fromRow, isTodoMarks, removeTodoOverview, text, toRow, writeTodoOverview, type ChangeRow, type ItemRow } from "./store-support.js";

const syncError = definePluginSyncErrors("todo", {
  "todo.error.sync_key_scope": "todo.error.sync-key-scope",
  "todo.error.sync_record_invalid": "todo.error.sync-record-invalid",
  "todo.error.sync_revision_limit": "todo.error.sync-revision-limit",
  "todo.error.sync_space_mismatch": "todo.error.sync-space-mismatch",
} as const);

type Row = Record<string, string | number | null>;
const itemColumns = [
  "id", "title", "notes", "status", "due_date", "due_time",
  "planned_date", "remind_at", "important", "waiting_json", "repeat_json", "sources_json", "links_json",
  "edited_fields_json", "archived_at", "completed_at", "created_at", "updated_at", "revision",
  "reminder_acknowledged_at", "other_title", "notes_marks_json",
] as const;
const carryItemColumns = itemColumns.slice(1) as readonly (Exclude<typeof itemColumns[number], "id">)[];
const changeColumns = [
  "change_id", "item_id", "batch_id", "kind", "actor", "at", "before_json",
  "after_json", "revision_after", "reverted_by",
] as const;
const requestColumns = ["request_id", "item_id", "created_at"] as const;
const CHANGE_KINDS = ["create", "update", "status", "archive", "unarchive", "link", "source", "revert"];

const record = isRecord;
const named = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const validSubject = (value: unknown) => record(value) && text(value.kind, 80) && text(value.id, 200);
const destination = (value: unknown) => value === null || (record(value) && typeof value.surface === "string"
  && /^[a-z0-9_-]{1,40}$/u.test(value.surface) && text(value.id, 200));
/** Whether a value has the shape a stored field has; the pattern of a date does not say that the day exists. */
function shaped<T>(schema: object, value: unknown): value is T {
  class Mismatch extends Error {}
  try { assertJsonMatches(schema as JsonSchema, value, () => { throw new Mismatch(); }); return true; }
  catch (error) { if (error instanceof Mismatch) return false; throw error; }
}
const validWaiting = (value: unknown) => value === null || (shaped<TodoWaiting>(waitingSchema, value) && isTodoDate(value.since)
  && (value.follow_up_on === null || isTodoDate(value.follow_up_on)) && (value.nudged_at === null || isTodoInstant(value.nudged_at)));
export const validRepeat = (value: unknown): value is TodoRepeat | null => value === null || (shaped<TodoRepeat>(repeatSchema, value) && isTodoDate(value.start) && isTodoDate(value.on)
  && recurrenceProblem(value.rule, value.start) === null);
const optional = (value: unknown, check: (value: unknown) => boolean) => value === null || check(value);
const stamp = isIsoTimestamp;

function validSource(value: unknown) {
  if (!record(value) || !named(value.source_id) || !named(value.plugin_id)) return false;
  const ref = storedTextRefOf(value.label_ref, value.plugin_id);
  const builtinSource = value.plugin_id === TODO_PLUGIN_ID && ref !== null && "key" in ref
    && (ref.key === "todo.source.manual" || ref.key === "todo.source.assistant");
  return !!ref && typeof value.manually_entered === "boolean" && (named(value.title) || (builtinSource && typeof value.title === "string"))
    && typeof value.excerpt === "string" && typeof value.reason === "string"
    && (value.subject === null || validSubject(value.subject)) && destination(value.open) && isTodoInstant(value.added_at);
}

function validLink(value: unknown) {
  return record(value) && named(value.link_id) && linkKind.oneOf.some(option => option.const === value.kind)
    && validSubject(value.subject) && named(value.title) && destination(value.open) && isTodoInstant(value.added_at)
    && (value.kind === "todo" ? record(value.subject) && value.subject.kind === TODO_SUBJECT_KIND
      && relation.oneOf.some(option => option.const === value.relation) : value.relation === null)
    && (value.kind === "outcome" ? outcome.oneOf.some(option => option.const === value.outcome) : value.outcome === null);
}

/** Undo can restore a removed link or spread a patch onto the current row. Accept only fields written by Todo's change log. */
function validTodoPatch(patch: unknown): boolean {
  return record(patch) && Object.entries(patch).every(([field, value]) => {
    switch (field) {
      case "title": return named(value);
      case "notes": return typeof value === "string";
      case "other_title": return value === null || typeof value === "string";
      case "notes_marks": return isTodoMarks(value);
      case "status": return TODO_STATUSES.some(status => status === value);
      case "due_date": case "planned_date": return optional(value, isTodoDate);
      case "due_time": return optional(value, isTodoTime);
      case "remind_at": case "archived_at": case "completed_at": return optional(value, isTodoInstant);
      case "important": return typeof value === "boolean";
      case "waiting": return validWaiting(value);
      case "repeat": return validRepeat(value);
      case "next_id": return named(value);
      case "source_added": return validSource(value);
      case "link_added": return validLink(value);
      case "source_removed": return value === null;
      case "link_removed": return value === null || named(value);
      default: return false;
    }
  });
}

/** Only the sync and placement boundaries accept rows from outside this store. */
function incomingTodo(row: ItemRow, reject: () => never, strictTimestamps: boolean): TodoItem {
  const timeOk = strictTimestamps ? isTodoInstant : stamp;
  if (typeof row.title !== "string" || !row.title.trim() || typeof row.notes !== "string"
    || !TODO_STATUSES.includes(row.status as TodoItem["status"]) || ![0, 1].includes(row.important)
    || !Number.isSafeInteger(row.revision) || row.revision < 1
    || !optional(row.due_date, isTodoDate) || !optional(row.planned_date, isTodoDate)
    || !optional(row.due_time, isTodoTime) || (row.due_time !== null && row.due_date === null)
    || !optional(row.remind_at, isTodoInstant) || !optional(row.reminder_acknowledged_at, isTodoInstant)
    || !optional(row.archived_at, isTodoInstant) || !optional(row.completed_at, isTodoInstant)
    || !timeOk(row.created_at) || !timeOk(row.updated_at)
    || (row.other_title !== null && typeof row.other_title !== "string")
    || (row.waiting_json !== null && !named(row.waiting_json)) || (row.repeat_json !== null && !named(row.repeat_json)) || typeof row.sources_json !== "string"
    || typeof row.links_json !== "string" || typeof row.edited_fields_json !== "string"
    || typeof row.notes_marks_json !== "string") return reject();
  let item: TodoItem;
  try { item = fromRow(row); } catch { return reject(); }
  if (!validWaiting(item.waiting) || !validRepeat(item.repeat) || !Array.isArray(item.sources) || !item.sources.every(validSource)
    || !Array.isArray(item.links) || !item.links.every(validLink) || !Array.isArray(item.edited_fields)
    || !item.edited_fields.every(field => EDITABLE.includes(field)) || !isTodoMarks(item.notes_marks)) return reject();
  return item;
}

function validChangeMeta(change: Record<string, unknown>, maxRevision: number): boolean {
  return typeof change.change_id === "string" && !!change.change_id && change.change_id.length <= 100
    && CHANGE_KINDS.includes(String(change.kind)) && ["user", "assistant", "other"].includes(String(change.actor))
    && Number.isSafeInteger(change.revision_after) && Number(change.revision_after) >= 1 && Number(change.revision_after) <= maxRevision
    && (change.batch_id === null || typeof change.batch_id === "string")
    && (change.reverted_by === null || typeof change.reverted_by === "string");
}

/** A todo as placement carries it between partitions: the row without its id, and its history as JSON text. */
export function todoRecord(item: TodoItem, changes: readonly TodoChange[]): PlacementRecord {
  const [, ...values] = toRow(item);
  const out: Record<string, unknown> = Object.fromEntries(carryItemColumns.map((column, index) => [column, values[index] ?? null]));
  out.changes_json = JSON.stringify(changes.map(({ change_id, batch_id, kind, actor, at, before, after, revision_after, reverted_by }) =>
    ({ change_id, batch_id, kind, actor, at, before, after, revision_after, reverted_by })));
  return out;
}

/** The todo a carried record makes here. Links to another todo stay behind, along with the changes that added them. */
export function carriedTodo(recordValue: PlacementRecord, id: string | null): { item: TodoItem; changes: TodoChange[] } {
  function invalidCarry(): never { throw todoErrors.invalid("Invalid to-do placement record", { key: "common.error.invalid" }); }
  const keys = Object.keys(recordValue).sort(), expected = [...carryItemColumns, "changes_json"].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) return invalidCarry();
  const row = { id: id ?? "carried", ...Object.fromEntries(carryItemColumns.map(column => [column, recordValue[column]])) } as ItemRow;
  let item = incomingTodo(row, invalidCarry, true);
  const droppedLinks = new Set(item.links.filter(link => link.kind === "todo").map(link => link.link_id));
  item = { ...item, links: item.links.filter(link => !droppedLinks.has(link.link_id)) };
  let history: unknown;
  try { history = JSON.parse(String(recordValue.changes_json)); } catch { return invalidCarry(); }
  if (!Array.isArray(history) || history.length > 10_000) return invalidCarry();
  const changes = history.map(entry => {
    const change = entry as Record<string, unknown>;
    if (!change || typeof change !== "object" || !validChangeMeta(change, item.revision) || typeof change.at !== "string"
      || (change.before !== null && !validTodoPatch(change.before)) || !validTodoPatch(change.after)) return invalidCarry();
    return changeFromRow({ change_id: change.change_id as string, item_id: item.id, batch_id: change.batch_id as string | null, kind: String(change.kind),
      actor: String(change.actor), at: change.at as string, before_json: change.before == null ? null : JSON.stringify(change.before),
      after_json: JSON.stringify(change.after), revision_after: Number(change.revision_after), reverted_by: change.reverted_by as string | null } satisfies ChangeRow);
  }).filter(change => !(change.kind === "link" && droppedLinks.has(String((change.after as { link_added?: { link_id?: string } }).link_added?.link_id))));
  return { item, changes };
}

const todoTracking: PluginSyncCollectionDefinition["tracking"] = [{ table: "todo_items", key: [{ scope: "projectId" }, { literal: "todo" }, { column: "id" }],
  revision: { table: "todo_editor_versions", key: [{ column: "id", rowColumn: "id" }], column: "revision", rowColumn: "revision" } }];

/** Todo's one collection in one partition (batch 108); every key names `[partition, "todo", id]`. `followUps` takes what the received rows did to follow-ups. */
export function todoCollection(projectId: string, followUps: FollowUpChanges = new Map()): PluginSyncCollectionDefinition {
  return {
    statusScope: "library",
    tracking: todoTracking,
    workProduct(value) {
      const item = (value as { item?: Row })?.item;
      // Linked sources and their auto-filled text must be resolved under the reader's own permissions.
      if (!item || typeof item.title !== "string" || typeof item.sources_json !== "string") return null;
      const sources: unknown = JSON.parse(item.sources_json);
      if (!Array.isArray(sources) || !sources.every(source => source.manually_entered === true &&
        !source.subject && !source.open && !source.excerpt)) return null;
      return { kind: "task", title: item.title, content: String(item.notes ?? "") };
    },
    create(db, context) {
      const decode = (key: string): string => {
        let parts: unknown;
        try { parts = JSON.parse(key); } catch { return invalid(); }
        if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string" || parts[1] !== "todo"
          || typeof parts[2] !== "string" || !parts[2] || parts[2].length > 100) invalid();
        if (parts[0] !== projectId) throw syncError("scope", "todo.error.sync_key_scope");
        return parts[2] as string;
      };
      const overview = {
        get: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).get(...parameters),
        run: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).run(...parameters),
      };
      return {
        authorizeKey(key) { decode(key); context.authorize(); context.project(projectId); },
        belongsToProject: (key, target) => { decode(key); return target === projectId; },
        canUpload: key => { decode(key); return context.canUploadProject(projectId) !== false; },
        read(key) {
          const id = decode(key);
          const item = db.prepare("SELECT * FROM todo_items WHERE id=?").get(id) as Row | undefined;
          if (!item) return null;
          const changes = db.prepare("SELECT * FROM todo_changes WHERE item_id=? ORDER BY revision_after,at,change_id").all(id) as Row[];
          const requests = db.prepare("SELECT * FROM todo_requests WHERE item_id=? ORDER BY request_id").all(id) as Row[];
          const value = { format: 1, spaceId: context.spaceId, item, changes, requests };
          validate(value, id, context.spaceId);
          return value;
        },
        readReceived(key, value) {
          const { item, changes, requests, extras } = validate(value, decode(key), context.spaceId);
          return withExtras({ format: 1, spaceId: context.spaceId, item, changes, requests }, extras);
        },
        extractExtras: (key, value) => validate(value, decode(key), context.spaceId).extras as Record<string, unknown> | undefined,
        mergeExtras: (_key, value, extras) => withExtras(value as SyncWireValue, extras as TodoExtras),
        apply(key, value) {
          const id = decode(key), before = findTodo(overview, id);
          if (value === null) {
            db.prepare("DELETE FROM todo_changes WHERE item_id=?").run(id);
            db.prepare("DELETE FROM todo_requests WHERE item_id=?").run(id);
            db.prepare("DELETE FROM todo_items WHERE id=?").run(id);
            removeTodoOverview(overview, id);
            if (before) noteFollowUp(followUps, before, null);
            return;
          }
          const wire = validate(value, id, context.spaceId);
          const high = db.prepare("SELECT revision FROM todo_editor_versions WHERE id=?").get(id) as { revision: number } | undefined;
          const sourceRevision = Number(wire.item.revision);
          const revision = Math.max(sourceRevision, before?.revision ?? 0, high?.revision ?? 0) + 1;
          if (!Number.isSafeInteger(revision)) invalid("todo.error.sync_revision_limit");
          const offset = revision - sourceRevision;
          db.prepare("DELETE FROM todo_changes WHERE item_id=?").run(id);
          db.prepare("DELETE FROM todo_requests WHERE item_id=?").run(id);
          upsert(db, "todo_items", itemColumns, "id", { ...wire.item, revision });
          for (const change of wire.changes) insert(db, "todo_changes", changeColumns, { ...change, revision_after: Number(change.revision_after) + offset });
          const insertRequest = db.prepare("INSERT OR IGNORE INTO todo_requests (" + requestColumns.join(",") + ") VALUES (" + sqlPlaceholders(requestColumns.length) + ")");
          for (const request of wire.requests) insertRequest.run(...requestColumns.map(column => request[column] as string | number | null));
          const after = { ...wire.decoded, revision };
          writeTodoOverview(overview, before, after, new Date());
          noteFollowUp(followUps, before, after);
        },
      };
    },
  };
}

type SyncWireValue = { format: number; spaceId: string; item: Record<string, unknown>; changes: Record<string, unknown>[]; requests: Record<string, unknown>[] };
type TodoExtras = { envelope?: Record<string, unknown>; item?: Record<string, unknown>; changes?: Record<string, Record<string, unknown>>; requests?: Record<string, Record<string, unknown>> };
function withExtras(value: SyncWireValue, extras: TodoExtras | undefined) {
  if (!extras) return value;
  return mergeOwnFields(extras.envelope, {
    format: value.format, spaceId: value.spaceId, item: mergeOwnFields(extras.item, value.item),
    changes: mergeRowExtras(value.changes, row => String(row.change_id), extras.changes),
    requests: mergeRowExtras(value.requests, row => String(row.request_id), extras.requests),
  });
}
function requiredSplit<F extends string>(value: unknown, columns: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  return splitRequiredFields(value, columns, () => invalid());
}
function validate(value: unknown, id: string, spaceId: string) {
  const wireSplit = requiredSplit(value, ["format", "spaceId", "item", "changes", "requests"]);
  const wire = wireSplit.fields;
  if (wire.format !== 1 || wire.spaceId !== spaceId) invalid("todo.error.sync_space_mismatch", "scope");
  const itemSplit = requiredSplit(wire.item, itemColumns);
  const item = itemSplit.fields as Row;
  if (item.id !== id) invalid();
  const decoded = incomingTodo(item as ItemRow, invalid, false);
  if (!Array.isArray(wire.changes) || !Array.isArray(wire.requests)) invalid();
  const seenChanges = new Set<string>(), seenRequests = new Set<string>();
  const changeExtras: Record<string, Record<string, unknown>> = {};
  const changes = wire.changes.map(entry => {
    const split = requiredSplit(entry, changeColumns);
    const change = split.fields as Row;
    if (!validChangeMeta(change, Number(item.revision)) || seenChanges.has(String(change.change_id)) || change.item_id !== id
      || !stamp(change.at) || (change.before_json !== null && !validTodoPatch(parse(change.before_json))) || !validTodoPatch(parse(change.after_json))) invalid();
    seenChanges.add(String(change.change_id));
    if (Object.keys(split.rest).length) setOwnProperty(changeExtras, String(change.change_id), split.rest);
    return change;
  });
  const requestExtras: Record<string, Record<string, unknown>> = {};
  const requests = wire.requests.map(entry => {
    const split = requiredSplit(entry, requestColumns);
    const request = split.fields as Row;
    if (typeof request.request_id !== "string" || !request.request_id || seenRequests.has(request.request_id) || request.item_id !== id || !stamp(request.created_at)) invalid();
    seenRequests.add(request.request_id);
    if (Object.keys(split.rest).length) setOwnProperty(requestExtras, request.request_id, split.rest);
    return request;
  });
  const extras: TodoExtras = {
    ...(Object.keys(wireSplit.rest).length ? { envelope: wireSplit.rest } : {}),
    ...(Object.keys(itemSplit.rest).length ? { item: itemSplit.rest } : {}),
    ...(Object.keys(changeExtras).length ? { changes: changeExtras } : {}),
    ...(Object.keys(requestExtras).length ? { requests: requestExtras } : {}),
  };
  return { item, decoded, changes, requests, extras: Object.keys(extras).length ? extras : undefined };
}
const insert = (db: PluginSyncBusinessDatabase, table: string, columns: readonly string[], row: Row) =>
  db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${sqlPlaceholders(columns.length)})`).run(...columns.map(column => row[column] as string | number | null));
const upsert = (db: PluginSyncBusinessDatabase, table: string, columns: readonly string[], identity: string, row: Row) =>
  db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${sqlPlaceholders(columns.length)}) ON CONFLICT(${identity}) DO UPDATE SET ${columns.filter(column => column !== identity).map(column => `${column}=excluded.${column}`).join(",")}`)
    .run(...columns.map(column => row[column] as string | number | null));
const parse = (value: unknown): unknown => { if (typeof value !== "string") return invalid(); try { return JSON.parse(value); } catch { return invalid(); } };
function invalid(reason: Parameters<typeof syncError>[1] = "todo.error.sync_record_invalid", code: Parameters<typeof syncError>[0] = "invalid"): never { throw syncError(code, reason); }

export const todoSync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "todo_items",
    adapter: { projection: "owner", conflict: "keep-both", location: { surface: TODO_PLUGIN_ID, project: true, record: 2 } },
    title: "待办与修改历史", schema_version: 1, requires: [], tracking: todoTracking,
    subjects: [{ kind: "todo_item", table: "todo_items", id: "id", revision: "revision", state: "status" }] }],
};
