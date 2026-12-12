import { syncError } from './sync-errors.js';
import type { PluginSyncCollectionDefinition, PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { TODO_PLUGIN_ID, TODO_STATUSES } from "./contract.js";
import { removeTodoOverview, writeTodoOverview } from "./overview.js";
import { fromRow, isTodoMarks, itemRows } from "./store-support.js";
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
      for (const row of itemRows([db.prepare("SELECT * FROM todo_items WHERE id=?").get(id)])) writeTodoOverview(overview, fromRow(row));
    },
  };
 }
 };
}

function validate(value: unknown, id: string, spaceId: string): { item: Row; changes: Row[]; requests: Row[] } {
  const wire = object(value);
  exact(wire, ["format", "spaceId", "item", "changes", "requests"]);
  if (wire.format !== 1 || wire.spaceId !== spaceId) invalid("todo.error.sync_space_mismatch", "scope");
  const item = object(wire.item) as Row;
  exact(item, itemColumns);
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
  const waiting = item.waiting_json === null ? null : parse(item.waiting_json);
  if (waiting !== null && (!waiting || typeof waiting !== "object" || Array.isArray(waiting))) invalid();
  for (const field of ["sources_json", "links_json", "edited_fields_json"] as const) {
    if (!Array.isArray(parse(item[field]))) invalid();
  }
  if (!isTodoMarks(parse(item.notes_marks_json))) invalid();
  if (!Array.isArray(wire.changes) || !Array.isArray(wire.requests)) invalid();
  const changes = wire.changes.map(row => object(row) as Row);
  const requests = wire.requests.map(row => object(row) as Row);
  const seenChanges = new Set<string>(), seenRequests = new Set<string>();
  for (const change of changes) {
    exact(change, changeColumns);
    if (typeof change.change_id !== "string" || !change.change_id || change.change_id.length > 100 ||
      seenChanges.has(change.change_id) || change.item_id !== id ||
      !["create", "update", "status", "archive", "unarchive", "link", "source", "revert"].includes(String(change.kind)) ||
      !["user", "assistant", "other"].includes(String(change.actor)) || !stamp(change.at) ||
      !Number.isSafeInteger(change.revision_after) || Number(change.revision_after) < 1 ||
      Number(change.revision_after) > Number(item.revision) ||
      (change.batch_id !== null && typeof change.batch_id !== "string") ||
      (change.reverted_by !== null && typeof change.reverted_by !== "string") ||
      (change.before_json !== null && !plain(parse(change.before_json))) ||
      !plain(parse(change.after_json))) invalid();
    seenChanges.add(change.change_id);
  }
  for (const request of requests) {
    exact(request, requestColumns);
    if (typeof request.request_id !== "string" || !request.request_id ||
      request.request_id.length > 500 || seenRequests.has(request.request_id) ||
      request.item_id !== id || !stamp(request.created_at)) invalid();
    seenRequests.add(request.request_id);
  }
  return { item, changes, requests };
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
function object(value: unknown): Record<string, unknown> {
  if (!plain(value)) invalid();
  return value as Record<string, unknown>;
}
function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function exact(row: Record<string, unknown>, columns: readonly string[]): void {
  if (Object.keys(row).length !== columns.length || columns.some(column => !Object.hasOwn(row, column))) invalid();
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
