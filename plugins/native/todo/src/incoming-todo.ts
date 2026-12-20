import { storedTextRefOf } from "@molis-ai/molis-work-plugin-sdk/ui";
import { linkKind, outcome, relation } from "./action-schema.js";
import { TODO_PLUGIN_ID, TODO_STATUSES, TODO_SUBJECT_KIND, type TodoItem } from "./contract.js";
import { isTodoDate, isTodoInstant, isTodoTime } from "./dates.js";
import { EDITABLE } from "./store-normalize.js";
import { fromRow, isTodoMarks, text, type ItemRow } from "./store-support.js";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const named = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const subject = (value: unknown) => record(value) && text(value.kind, 80) && text(value.id, 200);
const destination = (value: unknown) => value === null || (record(value) && typeof value.surface === "string"
  && /^[a-z0-9_-]{1,40}$/u.test(value.surface) && text(value.id, 200));
const waiting = (value: unknown) => value === null || (record(value) && typeof value.who === "string" && typeof value.what === "string"
  && (value.follow_up_on === null || isTodoDate(value.follow_up_on)));

function source(value: unknown) {
  if (!record(value) || !named(value.source_id) || !named(value.plugin_id)) return false;
  const ref = storedTextRefOf(value.label_ref, value.plugin_id);
  const builtinSource = value.plugin_id === TODO_PLUGIN_ID && ref !== null && "key" in ref
    && (ref.key === "todo.source.manual" || ref.key === "todo.source.assistant");
  return !!ref && typeof value.manually_entered === "boolean" && (named(value.title) || (builtinSource && typeof value.title === "string")) && typeof value.excerpt === "string" && typeof value.reason === "string"
    && (value.subject === null || subject(value.subject)) && destination(value.open) && isTodoInstant(value.added_at);
}

function link(value: unknown) {
  return record(value) && named(value.link_id) && linkKind.oneOf.some(option => option.const === value.kind)
    && subject(value.subject) && named(value.title) && destination(value.open) && isTodoInstant(value.added_at)
    && (value.kind === "todo" ? record(value.subject) && value.subject.kind === TODO_SUBJECT_KIND
      && relation.oneOf.some(option => option.const === value.relation) : value.relation === null)
    && (value.kind === "outcome" ? outcome.oneOf.some(option => option.const === value.outcome) : value.outcome === null);
}

/** Only the sync and placement boundaries accept rows from outside this store. */
export function incomingTodo(row: ItemRow, reject: () => never): TodoItem {
  if ((row.waiting_json !== null && !named(row.waiting_json)) || typeof row.sources_json !== "string" || typeof row.links_json !== "string"
    || typeof row.edited_fields_json !== "string" || typeof row.notes_marks_json !== "string") return reject();
  let item: TodoItem;
  try { item = fromRow(row); } catch { return reject(); }
  if (!waiting(item.waiting) || !Array.isArray(item.sources) || !item.sources.every(source)
    || !Array.isArray(item.links) || !item.links.every(link) || !Array.isArray(item.edited_fields)
    || !item.edited_fields.every(field => EDITABLE.includes(field)) || !isTodoMarks(item.notes_marks)) return reject();
  return item;
}

/** Undo can restore a removed link or spread a patch onto the current row. Accept only fields written by Todo's change log. */
export function validTodoPatch(patch: unknown): boolean {
  return record(patch) && Object.entries(patch).every(([field, value]) => {
    switch (field) {
      case "title": return named(value);
      case "notes": return typeof value === "string";
      case "other_title": return value === null || typeof value === "string";
      case "notes_marks": return isTodoMarks(value);
      case "status": return TODO_STATUSES.some(status => status === value);
      case "due_date": case "planned_date": return value === null || isTodoDate(value);
      case "due_time": return value === null || isTodoTime(value);
      case "remind_at": case "archived_at": case "completed_at": return value === null || isTodoInstant(value);
      case "important": return typeof value === "boolean";
      case "waiting": return waiting(value);
      case "source_added": return source(value);
      case "link_added": return link(value);
      case "source_removed": return value === null;
      case "link_removed": return value === null || named(value);
      default: return false;
    }
  });
}
