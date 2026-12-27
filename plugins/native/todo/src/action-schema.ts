import type { DeepReadonly, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { recurrenceRuleSchema } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { OWNED_TEXT_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/ui";
import { OFFSET_TIMESTAMP_FORMAT, arraySchema as array, defineErrorCodes, finishMappedPage, isIsoTimestamp, nullableSchema as nullable, objectSchema as object, pageOutputSchema, parseJsonTupleCursor } from "@molis-ai/molis-work-plugin-sdk";

/**
 * Todo's own error codes, every one `todo.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Todo keeps no status table of its own.
 */
export const todoErrors = defineErrorCodes("todo", {
  not_found: "not_found",
  conflict: "conflict",
  forbidden: "forbidden",
  invalid: "invalid",
  /** The model answered, but not with a result Todo can use. */
  model_invalid: "invalid",
});

export const todoModelRequired = () => ({
  available: false, code: "actions.model_required", reason: "Todo needs a configured text model", text_key: "common.error.model-required",
} as const);

/** Calendar dates are YYYY-MM-DD in the person's own time zone (this computer's). */
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
const OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/u;

export function isTodoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isTodoTime(value: unknown): value is string {
  return typeof value === "string" && TIME.test(value);
}

/** An instant must carry its offset so "09:00" never silently means another zone's morning. */
export function isTodoInstant(value: unknown): value is string {
  return isIsoTimestamp(value) && OFFSET.test(value.trim());
}

/** Today's date and whole-day steps are the SDK's shared calendar helpers: `YYYY-MM-DD` in this computer's time zone. */
export { addLocalDays as addDays, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";

export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageOutput = (item: object) => pageOutputSchema(item);

/** Read a page plus one lookahead row. Fifty is Todo's default, not a collection limit. */
export function pageSize(request: PageRequest): number {
  return Math.min(request.page_size ?? 50, Number.MAX_SAFE_INTEGER - 1);
}

export function cursorKey(request: PageRequest, length?: number): string[] | null {
  return parseJsonTupleCursor(
    request.cursor,
    key => (Array.isArray(key) && key.length && (length === undefined || key.length === length) && key.every((part): part is string => typeof part === "string") ? key : null),
    () => { throw todoErrors.invalid("Invalid page cursor", { key: "common.error.invalid" }); },
  );
}

export function finishPage<R, T>(rows: readonly R[], size: number, key: (row: R) => readonly string[], item: (row: R) => T): Page<T> {
  return finishMappedPage(rows, size, key, item);
}

export const text = { type: "string" } as const;
// R8 identifier/timestamp protocol bounds.
export const id = { ...text, minLength: 1, maxLength: 200 } as const;
export const date = { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}$" } as const;
export const time = { ...text, pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" } as const;
export const instant = { ...text, minLength: 10, maxLength: 40 } as const;
export const revision = { type: "integer", minimum: 1 } as const;
/** A choice each value of which has the name a person reads (cards show the name and send the value), in Todo's own words where it is given one. */
export const choices = <const V extends string>(entries: readonly (readonly [V, string, title_text?: { readonly key: string }])[], title?: string) => ({ oneOf: entries.map(([value, name, title_text]) => ({ const: value, title: name, ...(title_text ? { title_text } : {}) })), ...(title ? { title } : {}) });
export const status = choices([["open", "Not started", { key: "todo.status.open" }], ["doing", "In progress", { key: "todo.status.doing" }], ["waiting", "Waiting on others", { key: "todo.status.waiting" }],
  ["done", "Completed", { key: "todo.status.done" }], ["cancelled", "Canceled", { key: "todo.status.cancelled" }]], "Status");
export const subject = object({ kind: { ...id, maxLength: 80 }, id });
export const open = object({ surface: { ...text, pattern: "^[a-z0-9_-]{1,40}$" }, id });
const contact = object({ channel: { const: "email" }, address: { ...text, minLength: 1 } });
export const waiting = object({ who: text, what: text, contact: nullable(contact), since: date, follow_up_on: nullable(date), nudged_at: nullable(text) });
export const repeat = object({ rule: recurrenceRuleSchema, start: date, on: date, remind: nullable(object({ days: { type: "integer" }, time })) });
/** What a caller may say about a wait. What it leaves out stays as it was while the name does; when they were nudged is Todo's own record. */
const waitingInput = object({ who: { ...text, title: "Waiting on", title_text: { key: "todo.field.waiting-who" }, description: "The person’s name as the source or the person gives it." }, what: { ...text, title: "Waiting for", title_text: { key: "todo.field.waiting-what" } },
  follow_up_on: { ...nullable(date), title: "Follow-up date", title_text: { key: "todo.field.follow-up" }, description: "The day to follow up. While it is still waiting then, the person is notified at nine that morning, apart from any remind_at." },
  contact: { ...nullable(contact), title: "Their email address", title_text: { key: "todo.field.address" }, description: "Their email address, only when the source states it. Never guess one." },
  since: { ...date, title: "Asked on", title_text: { key: "todo.field.since" }, description: "The day they were asked. Omit it when they are asked today." } }, ["who", "what", "follow_up_on"]);
export const provenance = { plugin_id: id, label_ref: OWNED_TEXT_REF_SCHEMA } as const;
export const linkKind = choices([["goal", "Goal", { key: "todo.link.kind-goal" }], ["material", "Material", { key: "todo.link.kind-material" }], ["todo", "Another to-do", { key: "todo.link.kind-todo" }],
  ["outcome", "Outcome", { key: "todo.link.kind-outcome" }], ["work", "Assistant work", { key: "todo.link.work" }]], "Link kind");
export const relation = choices([["blocked_by", "Blocked by", { key: "todo.relation.blocked-by" }], ["blocks", "Blocks", { key: "todo.relation.blocks" }], ["split_from", "Split from", { key: "todo.relation.split-from" }],
  ["merged", "Merged from", { key: "todo.relation.merged" }], ["related", "Related", { key: "todo.relation.related" }]], "Relation");
export const outcome = choices([["draft", "Draft", { key: "todo.link.outcome-draft" }], ["done", "Completed action", { key: "todo.link.outcome-done" }]], "Outcome status");

/** A todo as every action answers with it. */
const sourceSchema = object({ source_id: id, ...provenance, manually_entered: { type: "boolean" }, title: text, excerpt: text, reason: text, subject: nullable(subject), open: nullable(open), added_at: text });
const linkSchema = object({ link_id: id, kind: linkKind, subject, title: text, relation: nullable(relation), outcome: nullable(outcome), open: nullable(open), added_at: text });
export const itemFields = {
  id, title: text, notes: text, status, due_date: nullable(date), due_time: nullable(time), planned_date: nullable(date),
  remind_at: nullable(instant), reminder_acknowledged_at: nullable(text), important: { type: "boolean" }, waiting: nullable(waiting), repeat: nullable(repeat), sources: array(sourceSchema), links: array(linkSchema),
  edited_fields: array({ enum: ["title", "notes", "due_date", "due_time", "planned_date", "remind_at", "important", "waiting", "repeat"] }), archived_at: nullable(text), completed_at: nullable(text), created_at: text, updated_at: text, revision,
  other_title: nullable(text), notes_marks: array(object({ start: { type: "integer", minimum: 0 }, text })),
};
export const itemSchema = object(itemFields);

/**
 * Editable fields as an agent, a workflow or the page may send them; `important` stays the person's own.
 * `title_text` is what a card calls the field in the person's language; the model is given neither it nor `title`.
 */
const fieldInput = {
  title: { ...text, minLength: 1, title: "Title", title_text: { key: "todo.field.title-name" } },
  notes: { ...text, title: "Notes", title_text: { key: "todo.field.notes" } },
  // The standard formats let a card offer a date or a date-and-time picker; the page already sends these exact forms.
  due_date: { ...nullable({ ...date, format: "date" }), title: "Due date (YYYY-MM-DD)", title_text: { key: "todo.field.due-date" } },
  due_time: { ...nullable(time), title: "Due time (HH:MM)", title_text: { key: "todo.field.due-time" } },
  planned_date: { ...nullable({ ...date, format: "date" }), title: "Planned date (YYYY-MM-DD)", title_text: { key: "todo.field.planned-date" } },
  remind_at: { ...nullable({ ...instant, format: "date-time" }), title: "Reminder time (with offset)", title_text: { key: "todo.field.remind-at" }, description: `${OFFSET_TIMESTAMP_FORMAT}. Use the offset in this turn’s time zone at the target date and time.` },
  important: { type: "boolean", title: "Important (user only)", title_text: { key: "todo.field.important" }, description: "Only the person may set this field. Omit it when acting as an agent." },
  waiting: { ...nullable(waitingInput), title: "Waiting on (who, what, follow-up date)", title_text: { key: "todo.field.waiting" } },
  repeat: { ...nullable(recurrenceRuleSchema), title: "Repeats", title_text: { key: "todo.field.repeat" }, description: "Completing it then makes the next one. Without a due or planned date it is due on the first date the rule falls on. Set to null to stop repeating." },
} as const;
/** `status` as an input: a card names the field in the person's language. */
export const statusInput = { ...status, title_text: { key: "todo.field.status" } } as const;
const sourceInput = object({ ...provenance, title: text, excerpt: text, reason: text,
  subject: nullable(subject), open: nullable(open) }, ["plugin_id", "label_ref", "title"]);
const linkInput = object({ kind: { ...linkKind, title_text: { key: "todo.field.link-kind" } }, subject: { ...subject, title: "Linked to", title_text: { key: "todo.field.link-subject" } }, title: text,
  relation: { ...nullable(relation), title: "Relation", title_text: { key: "todo.field.link-relation" } }, outcome: { ...nullable(outcome), title: "Outcome status", title_text: { key: "todo.field.link-outcome" } }, open: { ...nullable(open), title: "Where it opens", title_text: { key: "todo.field.link-open" } } }, ["kind", "subject", "title"]);
/** The to-dos an action works on, by id. */
export const idsInput = { ...array(id), minItems: 1, uniqueItems: true, title: "To-dos", title_text: { key: "todo.field.items" } } as const;

export const batchChange = {
  oneOf: [
    object({ status: statusInput }), object({ planned_date: { ...nullable(date), title: "Planned date", title_text: { key: "todo.field.planned-date" } } }), object({ due_date: { ...nullable(date), title: "Due date", title_text: { key: "todo.field.due-date" } } }),
    object({ shift_days: { type: "integer", minimum: -366, maximum: 366, title: "Move by days", title_text: { key: "todo.field.shift-days" } } }), object({ archive: { type: "boolean", title: "Archive", title_text: { key: "todo.field.archive" } } }),
  ],
} as const;
export type TodoBatchChange = InferActionInput<typeof batchChange>;

export const createInput = object({ ...fieldInput, status: statusInput, sources: { ...array(sourceInput), title: "Sources and reason", title_text: { key: "todo.field.sources" } }, request_id: { ...text, minLength: 1, title: "Request ID", title_text: { key: "todo.field.request-id" } } }, ["title"]);
export type TodoCreateInput = DeepReadonly<InferActionInput<typeof createInput>>;
/** `read_*` is what the caller read before editing: title and notes written from an older reading merge with what changed since (roadmap item 75). */
export const updateInput = object({ id, read_revision: { ...revision, title: "Version you read", title_text: { key: "todo.field.read-revision" } }, read_title: { ...text, title: "Title you read", title_text: { key: "todo.field.read-title" } },
  read_notes: { ...text, title: "Notes you read", title_text: { key: "todo.field.read-notes" } }, ...fieldInput }, ["id"]);
export type TodoFields = DeepReadonly<Omit<InferActionInput<typeof updateInput>, "id" | "read_revision" | "read_title" | "read_notes">>;
export const revertInput = { ...object({ change_id: { ...id, title: "Change to undo", title_text: { key: "todo.field.change-id" } }, batch_id: { ...id, title: "Batch to undo", title_text: { key: "todo.field.batch-id" } } }, []), oneOf: [{ required: ["change_id"] }, { required: ["batch_id"] }] } as const;
export type TodoRevertInput = InferActionInput<typeof revertInput>;
export const linkChangeInput = { ...object({ id, add: linkInput, remove_link_id: { ...id, title: "Link to remove", title_text: { key: "todo.field.remove-link" } } }, ["id"]), oneOf: [{ required: ["add"] }, { required: ["remove_link_id"] }] } as const;
export type TodoLinkChange = Omit<InferActionInput<typeof linkChangeInput>, "id">;
export type TodoLinkInput = InferActionInput<typeof linkInput>;

export const materialInput = object({ title: { ...text, minLength: 1, title: "Material title (subject, filename)" }, text: { ...text, minLength: 1, title: "Material body" },
  // R8 metadata timestamp and short truncation-note bounds; full material `text` is unbounded.
  subject: nullable(subject), open: nullable(open), received_at: nullable({ ...text, maxLength: 40, title: "When the material was sent or received" }),
  read: { enum: ["read", "truncated", "failed"], title: "How much was read: full, partial, or failed" }, note: { ...text, maxLength: 200, title: "What is missing when read is incomplete" } }, ["title", "text"]);
/** What the person chose for one candidate in the review; `accept_protected` names the protected fields to take from the material anyway. */
export const decision = object({ candidate_id: id, action: choices([["add", "Add to to-dos"], ["merge", "Merge into existing"], ["update", "Update existing"], ["complete", "Mark existing done"], ["reopen", "Reopen existing"], ["ignore", "Ignore"]], "Action"),
  edits: object({ title: { ...text, minLength: 1 }, due_date: nullable(date), due_time: nullable(time), planned_date: nullable(date), notes: text }, []),
  accept_protected: array({ enum: ["title", "due_date", "due_time", "planned_date", "notes"] }), ignore_reason: text }, ["candidate_id", "action"]);
export type TodoMaterialInput = InferActionInput<typeof materialInput>;
export type TodoCandidateDecision = InferActionInput<typeof decision>;
