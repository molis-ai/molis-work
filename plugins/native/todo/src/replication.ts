import { splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { syncError } from './sync-errors.js';
import type { PluginSyncCollectionDefinition, PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { TODO_PLUGIN_ID, TODO_STATUSES } from "./contract.js";
import { removeTodoOverview, writeTodoOverview } from "./overview.js";
import type { ItemRow } from "./store-support.js";
import { incomingTodo, validTodoPatch } from "./incoming-todo.js";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isTodoDate, isTodoInstant, isTodoTime } from "./dates.js";



type Row = Record<string, string | number | null>;
const itemColumns = [
  "id", "title", "notes", "status", "due_date", "due_time",
  "planned_date", "remind_at", "important", "waiting_json", "sources_json", "links_json",
  "edited_fields_json", "archived_at", "completed_at", "created_at", "updated_at", "revision",
  "reminder_acknowledged_at", "other_title", "notes_marks_json",
] as const;
const changeColumns = [
  "change_id", "item_id", "batch_id", "kind", "actor", "at", "before_json",
  "after_json", "revision_after", "reverted_by",
] as const;
const requestColumns = ["request_id", "item_id", "created_at"] as const;

const todoTracking: PluginSyncCollectionDefinition["tracking"] = [{table:"todo_items",key:[{scope:"projectId"},{literal:"todo"},{column:"id"}],
  revision:{table:"todo_editor_versions",key:[{column:"id",rowColumn:"id"}],column:"revision",rowColumn:"revision"}}];

/**
 * Todo's one collection in one partition (batch 108). Every partition's Todo shares the plugin's sync namespace, so a key names the
 * partition its todo is in (`[partition, "todo", id]`, as Pages' do) and a key of another partition is refused here.
 */
export function todoCollection(projectId: string): PluginSyncCollectionDefinition {
 return {
 statusScope: "library",
  tracking:todoTracking,
 create(db,context){
  const decode = (key: string): string => {
    let parts: unknown;
    try { parts = JSON.parse(key); } catch { return invalid(); }
    if (!Array.isArray(parts) || parts.length !== 3 || typeof parts[0] !== "string" || parts[1] !== "todo" ||
      typeof parts[2] !== "string" || !parts[2] || parts[2].length > 100) invalid();
    if (parts[0] !== projectId) throw syncError("scope", "todo.error.sync_key_scope");
    return parts[2] as string;
  };
  // The overview row is written beside the todo, as the store writes it, so a synced reminder rings here too.
  const overview={get:(sql:string,parameters:readonly (string|number|null)[]=[])=>db.prepare(sql).get(...parameters),run:(sql:string,parameters:readonly (string|number|null)[]=[])=>db.prepare(sql).run(...parameters)};
  return {
    authorizeKey(key) {
      decode(key);
      context.authorize();
      context.project(projectId);
    },
    belongsToProject: (key, target) => {
      decode(key);
      return target === projectId;
    },
    canUpload: key => {
      decode(key);
      return context.canUploadProject(projectId) !== false;
    },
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
    extractExtras(key, value) {
      return validate(value, decode(key), context.spaceId).extras as Record<string, unknown> | undefined;
    },
    mergeExtras(_key, value, extras) {
      return withExtras(value as { format: number; spaceId: string; item: Record<string, unknown>; changes: Record<string, unknown>[]; requests: Record<string, unknown>[] }, extras as TodoExtras);
    },
    apply(key, value) {
      const id = decode(key);
      if (value === null) {
        db.prepare("DELETE FROM todo_changes WHERE item_id=?").run(id);
        db.prepare("DELETE FROM todo_requests WHERE item_id=?").run(id);
        db.prepare("DELETE FROM todo_items WHERE id=?").run(id);
        removeTodoOverview(overview, id);
        return;
      }
      const wire = validate(value, id, context.spaceId);
      const old = db.prepare("SELECT revision FROM todo_items WHERE id=?").get(id) as { revision: number } | undefined;
      const high = db.prepare("SELECT revision FROM todo_editor_versions WHERE id=?").get(id) as { revision: number } | undefined;
      const sourceRevision = Number(wire.item.revision);
      const revision = Math.max(sourceRevision, old?.revision ?? 0, high?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) invalid("todo.error.sync_revision_limit");
      // Rebase history with the item: preserve undo eligibility and gaps, while invalidating stale editors.
      const offset = revision - sourceRevision;
      db.prepare("DELETE FROM todo_changes WHERE item_id=?").run(id);
      db.prepare("DELETE FROM todo_requests WHERE item_id=?").run(id);
      upsert(db, "todo_items", itemColumns, "id", { ...wire.item, revision });
      for (const change of wire.changes) insert(db, "todo_changes", changeColumns, { ...change, revision_after: Number(change.revision_after) + offset });
      const insertRequest = db.prepare("INSERT OR IGNORE INTO todo_requests (" + requestColumns.join(",") + ") VALUES (" + requestColumns.map(() => "?").join(",") + ")");
      for (const request of wire.requests) insertRequest.run(...requestColumns.map(column => request[column] as string | number | null));
      writeTodoOverview(overview, { ...wire.decoded, revision });
    },
  };
 }
 };
}

type TodoExtras = {
  envelope?: Record<string, unknown>;
  item?: Record<string, unknown>;
  changes?: Record<string, Record<string, unknown>>;
  requests?: Record<string, Record<string, unknown>>;
};
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}
function mergeOwn(extras: Record<string, unknown> | undefined, known: Record<string, unknown>): Record<string, unknown> {
  if (!extras) return known;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extras)) put(out, key, value);
  for (const [key, value] of Object.entries(known)) put(out, key, value);
  return out;
}
function withExtras(
  value: { format: number; spaceId: string; item: Record<string, unknown>; changes: Record<string, unknown>[]; requests: Record<string, unknown>[] },
  extras: TodoExtras | undefined,
) {
  if (!extras) return value;
  const changes = value.changes.map(row => {
    const id = String(row.change_id);
    return mergeOwn(extras.changes && Object.hasOwn(extras.changes, id) ? extras.changes[id] : undefined, row);
  });
  const requests = value.requests.map(row => {
    const id = String(row.request_id);
    return mergeOwn(extras.requests && Object.hasOwn(extras.requests, id) ? extras.requests[id] : undefined, row);
  });
  return mergeOwn(extras.envelope, {
    format: value.format,
    spaceId: value.spaceId,
    item: mergeOwn(extras.item, value.item),
    changes,
    requests,
  });
}
function requiredSplit<F extends string>(value: unknown, columns: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const split = splitFields(value, columns, () => invalid());
  for (const column of columns) if (!Object.hasOwn(split.fields, column)) invalid();
  return split as { fields: Record<F, unknown>; rest: Record<string, unknown> };
}
function validate(value: unknown, id: string, spaceId: string) {
  const wireSplit = requiredSplit(value, ["format", "spaceId", "item", "changes", "requests"]);
  const wire = wireSplit.fields;
  if (wire.format !== 1 || wire.spaceId !== spaceId) invalid("todo.error.sync_space_mismatch", "scope");
  const itemSplit = requiredSplit(wire.item, itemColumns);
  const item = itemSplit.fields as Row;
  if (item.id !== id || typeof item.title !== "string" || !item.title.trim() ||
    typeof item.notes !== "string" || !TODO_STATUSES.includes(item.status as typeof TODO_STATUSES[number]) ||
    ![0, 1].includes(item.important as number) || !Number.isSafeInteger(item.revision) ||
    Number(item.revision) < 1 || !stamp(item.created_at) || !stamp(item.updated_at) ||
    !optionalDate(item.due_date) || !optionalDate(item.planned_date) ||
    !optionalTime(item.due_time) || !optionalInstant(item.remind_at) ||
    !optionalInstant(item.reminder_acknowledged_at) || !optionalInstant(item.archived_at) ||
    !optionalInstant(item.completed_at) ||
    (item.other_title !== null && typeof item.other_title !== "string")) invalid();
  if (item.due_time && !item.due_date) invalid();
  const decoded = incomingTodo(item as ItemRow, invalid);
  if (!Array.isArray(wire.changes) || !Array.isArray(wire.requests)) invalid();
  const seenChanges = new Set<string>(), seenRequests = new Set<string>();
  const changeExtras: Record<string, Record<string, unknown>> = {};
  const changes = wire.changes.map(entry => {
    const split = requiredSplit(entry, changeColumns);
    const change = split.fields as Row;
    if (typeof change.change_id !== "string" || !change.change_id || change.change_id.length > 100 ||
      seenChanges.has(change.change_id) || change.item_id !== id ||
      !["create", "update", "status", "archive", "unarchive", "link", "source", "revert"].includes(String(change.kind)) ||
      !["user", "assistant", "other"].includes(String(change.actor)) || !stamp(change.at) ||
      !Number.isSafeInteger(change.revision_after) || Number(change.revision_after) < 1 ||
      Number(change.revision_after) > Number(item.revision) ||
      (change.batch_id !== null && typeof change.batch_id !== "string") ||
      (change.reverted_by !== null && typeof change.reverted_by !== "string") ||
      (change.before_json !== null && !validTodoPatch(parse(change.before_json))) ||
      !validTodoPatch(parse(change.after_json))) invalid();
    seenChanges.add(change.change_id);
    if (Object.keys(split.rest).length) put(changeExtras, change.change_id, split.rest);
    return change;
  });
  const requestExtras: Record<string, Record<string, unknown>> = {};
  const requests = wire.requests.map(entry => {
    const split = requiredSplit(entry, requestColumns);
    const request = split.fields as Row;
    if (typeof request.request_id !== "string" || !request.request_id ||
      seenRequests.has(request.request_id) ||
      request.item_id !== id || !stamp(request.created_at)) invalid();
    seenRequests.add(request.request_id);
    if (Object.keys(split.rest).length) put(requestExtras, request.request_id, split.rest);
    return request;
  });
  const extras: TodoExtras = {};
  if (Object.keys(wireSplit.rest).length) extras.envelope = wireSplit.rest;
  if (Object.keys(itemSplit.rest).length) extras.item = itemSplit.rest;
  if (Object.keys(changeExtras).length) extras.changes = changeExtras;
  if (Object.keys(requestExtras).length) extras.requests = requestExtras;
  return { item, decoded, changes, requests, extras: Object.keys(extras).length ? extras : undefined };
}

function insert(db: PluginSyncBusinessDatabase, table: string, columns: readonly string[], row: Row): void {
  db.prepare("INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") + ")")
    .run(...columns.map(column => row[column] as string | number | null));
}
function upsert(db: PluginSyncBusinessDatabase, table: string, columns: readonly string[], identity: string, row: Row): void {
  db.prepare("INSERT INTO " + table + " (" + columns.join(",") + ") VALUES (" + columns.map(() => "?").join(",") +
    ") ON CONFLICT(" + identity + ") DO UPDATE SET " + columns.filter(column => column !== identity).map(column => column + "=excluded." + column).join(","))
    .run(...columns.map(column => row[column] as string | number | null));
}
function parse(value: unknown): unknown {
  if (typeof value !== "string") invalid();
  try { return JSON.parse(value); } catch { return invalid(); }
}
function stamp(value: unknown): boolean { return typeof value === "string" && Number.isFinite(Date.parse(value)); }
function optionalInstant(value: unknown): boolean { return value === null || typeof value === "string" && isTodoInstant(value); }
function optionalDate(value: unknown): boolean { return value === null || typeof value === "string" && isTodoDate(value); }
function optionalTime(value: unknown): boolean { return value === null || typeof value === "string" && isTodoTime(value); }
function invalid(reason: Parameters<typeof syncError>[1] = "todo.error.sync_record_invalid", code: Parameters<typeof syncError>[0] = "invalid"): never {
  throw syncError(code, reason);
}

export const todoSync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "todo_items",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: TODO_PLUGIN_ID, project: true, record: 2 } },
      title: "待办与修改历史", schema_version: 1, requires: [], tracking: todoTracking }],
};
