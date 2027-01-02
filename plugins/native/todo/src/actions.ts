import { FRAGMENT_ANY_OBJECT, PERSONAL_SPACE_PROJECT_ID, assertWorkEventWindow, bindActionHandler, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, defineSearchEntriesAction, defineSubjectContextAction, defineWorkEventsAction, searchText, type ActionAvailability, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type FragmentActionOffer, type FragmentOffersInput, type InferActionInput, type SearchEntry, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { COMPOSER_PICK_INPUT_SCHEMA, COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_SCHEMA, COMPOSER_PICK_OUTPUT_TYPE, type ComposerPickInput, type ComposerPickItem, type ComposerPickOutput } from "@molis-ai/molis-work-contracts/platform/composer";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { arraySchema as array, bindDirectoryListHandler, clockInstant, bindSearchEntriesHandler, createActionDefinition, definePublishedKind, nullableSchema as nullable, objectSchema as object, subjectContextPage, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiIntlLocale, format, listArg, recurrenceText, tryUiText, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { batchChange, choices, createInput, date, id, idsInput, instant, isTodoDate, itemFields, itemSchema, linkChangeInput, localDate, pageFields, pageOutput, relation, revertInput, revision, statusInput, status, text, todoErrors, todoModelRequired, updateInput, waiting } from "./action-schema.js";
import { LIST_VIEWS, VIEW_KEYS, directoryView, todoQueryView, TODO_PLUGIN_ID, TODO_SUBJECT_KIND, todoSourceRef, type TodoChange, type TodoEditableField, type TodoItem, type TodoView, type TodoWaiting, type TodoWaitingPerson } from "./contract.js";
import { createTodoDateHandlers, todoDateActions, type TodoModelCall } from "./date-reading.js";
import { createTodoNudgeHandlers, todoNudgeActions } from "./nudge.js";
import { TodoOrganizer, createTodoOrganizeHandlers, todoOnboardingActions, todoOrganizeActions } from "./organize.js";
import { createTodoPresentationHandlers, todoPresentationActions } from "./presentation.js";
import { TODO_BATCH_SUBJECT_KIND } from "./shared.js";
import { deleteTopics, fromRow, notifyingWrites, typedRows, type ItemRow, type TodoAccess } from "./store-support.js";
import type { TodoStore, TodoStores } from "./store.js";
import { todoFlags, type TodoFlag } from "./views.js";

const TODO_READ = ["todo:read"] as const;
const TODO_WRITE = ["todo:read", "todo:write"] as const;

type PublishedTodo = Pick<TodoItem, "title" | "notes" | "status" | "important" | "repeat" | "planned_date" | "due_date" | "due_time"> & {
  readonly waiting: Pick<TodoWaiting, "who" | "what" | "since" | "follow_up_on"> | null;
};
export const todoPublication = definePublishedKind<PublishedTodo>({
  kind: TODO_SUBJECT_KIND, artifact_type_id: "todo.item", title: "待办", title_text: { key: "todo.item.artifact" }, read: ["todo:read"], write: ["todo:write"],
});
/** Fixed versions and saved copies keep the person's words. The contact field and last nudge stay with the original. */
const publishedTodo = ({ title, notes, status, important, waiting, repeat, planned_date, due_date, due_time }: PublishedTodo): PublishedTodo =>
  ({ title, notes, status, important,
    waiting: waiting && { who: waiting.who, what: waiting.what, since: waiting.since, follow_up_on: waiting.follow_up_on },
    repeat, planned_date, due_date, due_time });

const subjectReader = defineSubjectContextAction("todo.item.subject.read", TODO_SUBJECT_KIND, "task", ["todo:read"]);
const composerPick: ActionDefinition<InferActionInput<typeof COMPOSER_PICK_INPUT_SCHEMA>, ComposerPickOutput> = {
  capability_id: "todo.composer.pick", operation: "query",
  action: { title: "Pick to-dos", description: "Searches open to-dos by title to attach as context in the composer.", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: ["todo:read"],
    subject_kinds: [TODO_SUBJECT_KIND], input_type: COMPOSER_PICK_INPUT_TYPE, output_type: COMPOSER_PICK_OUTPUT_TYPE,
    input_schema: COMPOSER_PICK_INPUT_SCHEMA, output_schema: COMPOSER_PICK_OUTPUT_SCHEMA, composer_source: { title: "To-dos", title_text: { key: "todo.directory.name" }, layers: ["ai", "plain"] } },
};
const searchEntries = defineSearchEntriesAction("todo.search.entries", [{ kind: TODO_SUBJECT_KIND, title: "To-do", title_text: { key: "todo.item.artifact" }, surface: TODO_PLUGIN_ID, glyph: "check", watchable: true }], "tasks", ["todo:read"]);

export const todoSearchActions = {
  entries: { ...searchEntries, action: { ...searchEntries.action, description: "Lists the to-dos here in batches for search indexing. Read-only and doesn’t modify data.", search_source: { kinds: searchEntries.action.search_source!.kinds, refresh: { revalidate_on_visible: true } } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, description: "Reads a to-do’s current text, version, and links for accurate reference.", execution: { cost: "none" as const } } },
  pick: composerPick,
};

export const todoWorkEventsAction = defineWorkEventsAction("todo.events", [TODO_SUBJECT_KIND], "待办事件", ["todo:read"], ["todo-changed"]);

const STATUS_LABELS: Record<TodoItem["status"], [string, string]> = {
  open: ["todo.status.open", "Not started"], doing: ["todo.status.doing", "In progress"], waiting: ["todo.status.waiting", "Waiting on others"], done: ["todo.status.done", "Completed"], cancelled: ["todo.status.cancelled", "Canceled"],
};
const RELATION_LABELS: Record<NonNullable<TodoItem["links"][number]["relation"]>, [string, string]> = {
  blocked_by: ["todo.relation.blocked-by", "This to-do depends on the linked one"],
  blocks: ["todo.relation.blocks", "The linked to-do depends on this one"],
  split_from: ["todo.relation.split-from", "Split from"],
  merged: ["todo.relation.merged", "Merged from"],
  related: ["todo.relation.related", "Related"],
};
const fallbackList = (items: readonly string[]) => new Intl.ListFormat(activeUiIntlLocale()).format(items);
const FIELD_LABELS: Record<TodoEditableField, [string, string]> = {
  title: ["todo.field.what", "Title"], notes: ["todo.field.notes", "Notes"], due_date: ["todo.field.due-date", "Due date"], due_time: ["todo.field.due-time", "Due time"],
  planned_date: ["todo.field.planned-date-long", "Planned date"], remind_at: ["todo.quick.remind", "Reminder"], important: ["todo.field.important", "Important"], waiting: ["todo.field.waiting-who", "Waiting on"], repeat: ["todo.field.repeat", "Repeat"],
};

/** The facts a reader (search, the Assistant) needs, in plain words; the owner's revision says when it changed. */
export function todoText(item: Pick<TodoItem, keyof PublishedTodo | "archived_at" | "remind_at" | "edited_fields" | "sources" | "links">): string {
  const statusLabel = tryUiText(STATUS_LABELS[item.status][0]) ?? STATUS_LABELS[item.status][1];
  const waitingParts = item.waiting ? [item.waiting.contact ? `${item.waiting.who} <${item.waiting.contact.address}>`.trim() : item.waiting.who, item.waiting.what].filter(Boolean) : [];
  return [
    item.archived_at ? (tryUiText("todo.context.status-archived", { status: statusLabel }) ?? `Status: ${statusLabel} (archived)`) : (tryUiText("todo.context.status-line", { status: statusLabel }) ?? `Status: ${statusLabel}`),
    item.due_date ? (tryUiText("todo.context.due-line", { date: `${item.due_date}${item.due_time ? " " + item.due_time : ""}` }) ?? `Due: ${item.due_date}${item.due_time ? " " + item.due_time : ""}`) : "",
    item.planned_date ? (tryUiText("todo.context.planned-line", { date: item.planned_date }) ?? `Planned: ${item.planned_date}`) : "",
    item.remind_at ? (tryUiText("todo.context.remind-line", { at: item.remind_at }) ?? `Reminder: ${item.remind_at}`) : "",
    item.important ? (tryUiText("todo.context.important-line") ?? "Important: Yes (marked by you)") : "",
    item.status === "waiting" && item.waiting
      ? (item.waiting.follow_up_on ? (tryUiText("todo.context.waiting-followup-line", { details: listArg(waitingParts), date: item.waiting.follow_up_on }) ?? `Waiting on: ${fallbackList(waitingParts)}; follow up on ${item.waiting.follow_up_on}`)
        : (tryUiText("todo.context.waiting-line", { details: listArg(waitingParts) }) ?? `Waiting on: ${fallbackList(waitingParts)}`)) : "",
    item.status === "waiting" && item.waiting ? (tryUiText("todo.context.asked-line", { date: item.waiting.since }) ?? `Asked on: ${item.waiting.since}`) : "",
    item.status === "waiting" && item.waiting?.nudged_at ? (tryUiText("todo.context.nudged-line", { at: item.waiting.nudged_at }) ?? `Last followed up: ${item.waiting.nudged_at}`) : "",
    item.repeat ? (tryUiText("todo.context.repeat-line", { rule: recurrenceText(item.repeat.rule) }) ?? `Repeats: ${JSON.stringify(item.repeat.rule)}`) : "",
    item.notes ? (tryUiText("todo.context.notes-line", { notes: item.notes }) ?? `Notes:\n${item.notes}`) : "",
    ...item.sources.map(source => {
      const sourceTitle = source.title || (source.plugin_id === TODO_PLUGIN_ID && "key" in source.label_ref
        ? source.label_ref.key === "todo.source.assistant" ? (tryUiText("todo.source.created-by-assistant") ?? "Created by the Assistant at your request")
          : source.label_ref.key === "todo.source.manual" ? (tryUiText("todo.source.created-manually") ?? "Added manually") : source.label_ref.key : "");
      const reason = source.reason ? tryUiText("todo.source.reason", { reason: source.reason }) ?? ` (${source.reason})` : "";
      const evidence = source.excerpt ? tryUiText("todo.source.evidence", { text: source.excerpt }) ?? `Evidence: ${source.excerpt}` : "";
      return (tryUiText("todo.source.title-line", { title: sourceTitle }) ?? `Source: ${sourceTitle}`) + reason + (evidence ? "\n  " + evidence : "");
    }),
    ...item.links.map(link => {
      const relationText = link.relation ? (tryUiText(RELATION_LABELS[link.relation][0]) ?? RELATION_LABELS[link.relation][1]) : "";
      return link.relation ? (tryUiText("todo.context.link-relation-line", { title: link.title, relation: relationText }) ?? `Link: ${link.title} (${relationText})`)
        : link.outcome === "draft" ? (tryUiText("todo.context.link-draft-line", { title: link.title }) ?? `Link: ${link.title} (draft)`)
          : link.outcome === "done" ? (tryUiText("todo.context.link-done-line", { title: link.title }) ?? `Link: ${link.title} (completed action)`)
            : (tryUiText("todo.context.link-line", { title: link.title }) ?? `Link: ${link.title}`);
    }),
    item.edited_fields.length
      ? (tryUiText("todo.context.edited-fields-line", { fields: listArg(item.edited_fields.map(field => tryUiText(FIELD_LABELS[field][0]) ?? FIELD_LABELS[field][1])) })
        ?? `Edited manually by you: ${fallbackList(item.edited_fields.map(field => FIELD_LABELS[field][1]))}`) : "",
  ].filter(Boolean).join("\n");
}

const openRef = (itemId: string) => ({ surface: TODO_PLUGIN_ID, id: itemId });
const pickable = (item: TodoItem) => !item.archived_at && item.status !== "done" && item.status !== "cancelled";

/** The todos ＋ offers for what was typed: titles holding it (any case), due first, then latest changed. */
export function todoPicks(items: readonly TodoItem[], { query, limit }: ComposerPickInput): ComposerPickOutput {
  const words = query.trim().toLocaleLowerCase();
  const due = (item: TodoItem) => item.due_date ? item.due_date + (item.due_time ? " " + item.due_time : "") : "";
  const found = items.filter(item => pickable(item) && (!words || item.title.toLocaleLowerCase().includes(words)))
    .sort((a, b) => (due(a) || "\uffff").localeCompare(due(b) || "\uffff") || b.updated_at.localeCompare(a.updated_at));
  return { items: found.slice(0, limit).map((item): ComposerPickItem => ({
    ref: { subject: { kind: TODO_SUBJECT_KIND, id: item.id }, pin: { mode: "current", read_revision: String(item.revision) } },
    title: item.title, ...(due(item) ? { hint: due(item) } : {}) })) };
}

const AHEAD_WORDS = { follow: "todo.work-event.follow-up-on", planned: "todo.work-event.planned-on", due: "todo.work-event.due-on" } as const;
/** `until`: how far ahead the reader looks. What is due, planned or to be followed up on a later day before it comes after what is for today. */
export function todoWorkEvents(store: TodoStore, access: TodoAccess, now: Date, until = now.toISOString()): WorkEvent[] {
  const today = localDate(now), before = localDate(new Date(Date.parse(until) - 1)), last = before < today ? today : before, at = (day: string, time?: string | null) => clockInstant(day, time ?? "00:00", null), events: WorkEvent[] = [], seen = new Set<string>();
  const dueText = (d: string, t: string | null | undefined) => t ? format.date(d + "T" + t, "datetime") : format.date(d, "date");
  const push = (item: TodoItem, event: Omit<WorkEvent, "subject" | "category" | "title" | "content" | "facts" | "open">) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    const facts: Array<[string, string]> = [
      ...(item.due_date ? [[uiText.text("todo.work-event.fact-due"), dueText(item.due_date, item.due_time)] as [string, string]] : []),
      ...(item.planned_date ? [[uiText.text("todo.work-event.fact-planned"), format.date(item.planned_date, "date")] as [string, string]] : []),
    ];
    events.push({ ...event, event_kind: "todo-changed", subject: { kind: TODO_SUBJECT_KIND, id: item.id }, category: "personal", title: item.title,
      content: item.notes || uiText.text("todo.work-event.no-notes"), facts, open: { kind: "item", surface: TODO_PLUGIN_ID, id: item.id, title: item.title, label: uiText.text("todo.work-event.open") } });
  };
  let cursor: string | null = null;
  do {
    const reminders: Page<{ item: TodoItem; late: boolean }> = store.dueReminders(access, now, { cursor });
    for (const { item, late } of reminders.items) {
      push(item, { event_id: "todo-reminder:" + item.id + ":" + item.remind_at, occurred_at: item.remind_at!, placement: "today",
        summary: uiText.text(late ? "todo.work-event.reminder-missed" : "todo.work-event.reminder", { time: { kind: "date", at: item.remind_at!, style: "time" } }), needs_attention: true });
    }
    cursor = reminders.next_cursor;
  } while (cursor !== null);
  const active = typedRows<ItemRow>(store.database().all(`SELECT * FROM todo_items WHERE status IN ('open','doing','waiting') AND archived_at IS NULL
    AND (due_date <= ? OR planned_date BETWEEN ? AND ? OR (status = 'waiting' AND json_extract(waiting_json, '$.follow_up_on') <= ?))
    ORDER BY created_at`, [last, today, last, last])).map(fromRow);
  for (const item of active) {
    if (todoFlags(item, today).includes("overdue")) push(item, { event_id: "todo-overdue:" + item.id, occurred_at: item.created_at, scheduled_at: at(item.due_date!, item.due_time), placement: "today",
      summary: uiText.text("todo.work-event.overdue", { date: { kind: "date", at: item.due_date!, style: "date" } }), needs_attention: true });
  }
  for (const item of active) {
    const flags = todoFlags(item, today);
    if (flags.includes("due_today")) push(item, { event_id: "todo-due:" + item.id, occurred_at: item.created_at, scheduled_at: at(item.due_date!, item.due_time), placement: "today",
      summary: item.status !== "waiting" ? uiText.text("todo.flag.due-today")
        : item.waiting?.who ? uiText.text("todo.work-event.due-today-waiting-on", { who: item.waiting.who }) : uiText.text("todo.work-event.due-today-waiting"), needs_attention: false });
    else if (item.status === "waiting" && item.waiting?.follow_up_on && item.waiting.follow_up_on <= today) push(item, { event_id: "todo-follow:" + item.id,
      occurred_at: item.created_at, scheduled_at: at(item.waiting.follow_up_on), planned: true, placement: "today", needs_attention: false,
      summary: item.waiting.who ? uiText.text("todo.work-event.follow-up-with", { who: item.waiting.who }) : uiText.text("todo.work-event.follow-up") });
    else if (flags.includes("planned_today")) push(item, { event_id: "todo-planned:" + item.id, occurred_at: item.created_at, scheduled_at: at(today), planned: true, placement: "today",
      summary: uiText.text("todo.work-event.planned-today"), needs_attention: false });
    else {
      // The nearest of its days still ahead; `push` leaves out what is there for today already.
      const days = [[item.status === "waiting" ? item.waiting?.follow_up_on : null, "follow"], [item.planned_date, "planned"], [item.due_date, "due"]] as const;
      const next = days.flatMap(([day, what]) => day && day > today && day <= last ? [{ day, what }] : []).sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0)[0];
      if (next) push(item, { event_id: "todo-ahead:" + item.id, occurred_at: item.created_at, placement: "today", needs_attention: false,
        scheduled_at: at(next.day, next.day === item.due_date ? item.due_time : null), ...(next.day === item.due_date ? {} : { planned: true as const }), summary: uiText.text(AHEAD_WORDS[next.what], { date: { kind: "date", at: next.day, style: "date" } }) });
    }
  }
  return events;
}

const viewSchema = choices([
  ["today", "Today", { key: "todo.date.today" }],
  ["waiting", "Waiting on others", { key: "todo.view.waiting" }],
  ["unscheduled", "Unscheduled", { key: "todo.view.unscheduled" }],
  ["upcoming", "Upcoming", { key: "todo.view.upcoming" }],
  ["all", "All active", { key: "todo.view.all" }],
  ["closed", "Closed", { key: "todo.view.closed" }],
  ["search", "All unarchived to-dos", { key: "todo.view.search" }],
], "View");
const flagSchema = { enum: ["overdue", "due_today", "planned_past", "planned_today", "stale"] };
const listedFields = { ...itemFields, flags: array(flagSchema), person: nullable(text) };
const listedSchema = object({ ...listedFields, wait_change_id: id }, Object.keys(listedFields));
const personSchema = object({ key: text, who: text, contact: waiting.properties.contact, total: { type: "integer", minimum: 1 }, since: nullable(date), nudged_at: nullable(text), follow_up_on: nullable(date) });
const changeSchema = object({ change_id: id, item_id: id, batch_id: nullable(id), kind: { enum: ["create", "update", "status", "archive", "unarchive", "link", "source", "revert"] },
  actor: { enum: ["user", "assistant", "other"] }, at: text, before: nullable({ type: "object" }), after: { type: "object" }, revision_after: revision, reverted_by: nullable(id) });
const changedSchema = object({ item: itemSchema, change_id: nullable(id) });
const statusChangedSchema = object({ ...changedSchema.properties, next: nullable(itemSchema) });

export interface TodoListItem extends TodoItem {
  readonly flags: TodoFlag[];
  /** Whose this is where people are waited on, in the waiting view and in `all` (a key of `people`); null for anything else. */
  readonly person: string | null;
  /** The last change to this wait, when listing the items for one person. */
  readonly wait_change_id?: string;
}
export interface TodoListResult extends Page<TodoListItem> {
  readonly total: number;
  readonly today: string;
  readonly counts: Record<TodoView, number>;
  /** The people this page's rows wait on, in order. */
  readonly people: TodoWaitingPerson[];
}

const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`todo.${name}`, operation, { title, description, scope: "project",
    audiences: ["user", "agent", "workflow", "mcp"], permissions: [...(operation === "query" ? TODO_READ : TODO_WRITE)], subject_kinds: [TODO_SUBJECT_KIND],
    input_schema: input, output_schema: output, ...extra });
const resultSubject = { id: "item.id", revision: "item.revision", state: "item.status" } as const;
const undoChange = { capability_id: "todo.changes.revert", input: { change_id: "change_id" } };
const TODO_INTAKE = { intake_id: "todo", item_kind: TODO_SUBJECT_KIND, title: "待办", title_text: { key: "todo.directory.name" }, verb: "添加为待办", verb_text: { key: "todo.intake.todo.verb" }, material_field: "notes",
  describe: "Work for someone to do or follow up on, possibly with a date or a dependency on another person. Exclude ideas and material kept only for reference.",
  examples: ["Send Lee the proposal by next Wednesday", "Follow up on reimbursement", "Schedule a design review"], prepare: { capability_id: "todo.fragment.offers" }, multiple: true,
  accepts: [{ kind: "text" }, { kind: "file", hint: "以文件或文件夹名称作为标题新建待办，不读取文件内容", hint_text: { key: "todo.intake.file.hint" }, prepare: { capability_id: "todo.fragment.offers" }, name_only: true }],
  needs: [{ field: "title", title: "待办内容", title_text: { key: "todo.intake.need.title" } },
    { field: "due_date", title: "截止日期", title_text: { key: "todo.intake.need.due" }, blank: "留空表示不设截止日期", blank_text: { key: "todo.intake.need.due-blank" } }] } as const;
const onCommit = <I, O>(def: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...def, action: { ...def.action, invalidates: [] } });
const described = <I, O>(def: ActionDefinition<I, O>, description: string): ActionDefinition<I, O> => ({ ...def, action: { ...def.action, description } });

export const todoActions = {
  list: withResultItems(define<TodoListResult>()("items.list", "列出待办", "List to-dos in this personal space or project. Use today for today’s work, waiting for work pending others, unscheduled for unplanned items, upcoming for deadlines within seven days, all for active items, closed for done or cancelled items, and search across active and closed items. Continue with next_cursor.", "query",
    object({ ...pageFields, view: viewSchema, query: text, archived: { type: "boolean" }, today: date,
      person: { ...text, description: "Only what this person is waited on for: a key from people. Lists the waiting view when no view is given." } }, []),
    object({ today: date, ...pageOutput(listedSchema).properties, total: { type: "integer" }, people: array(personSchema), counts: object(Object.fromEntries(["today", "waiting", "unscheduled", "upcoming", "all", "closed"].map(key => [key, { type: "integer", minimum: 0 }]))) })), { list: "items", id: "id", title: "title" }),
  get: define<{ item: TodoItem; flags: TodoFlag[]; history: Page<TodoChange>; related: Pick<TodoItem, "id" | "status">[]; backlinks: { item_id: string; title: string; relation: string | null }[] }>()("items.get", "读取待办", "Read a to-do with its reminder markers, linked items and their status, backlinks, and a page of its change history.", "query",
    object({ id, ...pageFields }, ["id"]), object({ item: itemSchema, flags: array(flagSchema), history: object({ ...pageOutput(changeSchema).properties, total: { type: "integer" } }), related: array(object({ id, status })), backlinks: array(object({ item_id: id, title: text, relation: nullable(relation) })) })),
  create: define<{ item: TodoItem; change_id: string; replayed: boolean }>()("items.create", "新建待办", "Create a to-do. Set dates only when explicitly given in the source or by the person. Reuse request_id when retrying the same request to avoid duplicates.", "local_write",
    createInput, object({ item: itemSchema, change_id: id, replayed: { type: "boolean" } }), { invalidates: [], result_subject: resultSubject, result_view: { summary: "Added to to-dos", summary_text: { owner: "workbench", key: "common.presentation.done" }, title_pointer: "/item/title" }, undo: undoChange, intake: TODO_INTAKE }),
  update: define<{ item: TodoItem; change_id: string | null }>()("items.update", "修改待办", "Update only the supplied fields. Include read_revision, read_title and read_notes from the original read. Concurrent notes merge by line. Conflicts keep your lines followed by the other edits, marked in notes_marks. A conflicting title goes in other_title until the next title edit. Omitting read_notes may restore deleted lines. Omitting read_revision intentionally replaces the supplied text without merging. Other fields take the supplied values. Undo with todo.changes.revert.", "local_write",
    updateInput, changedSchema, { invalidates: [], result_subject: resultSubject, input_subject: { id: "id", expected_revision: "read_revision" }, result_view: { summary: "Updated to-do", summary_text: { owner: "workbench", key: "common.presentation.done" }, title_pointer: "/item/title" }, undo: undoChange }),
  status: define<{ item: TodoItem; change_id: string | null; next: TodoItem | null }>()("items.status", "更改待办状态", "Set a to-do to open, doing, waiting, done or cancelled only when explicitly asked to change status. Requests to advance, follow up or do the work do not imply a status change. Propose a change if needed and let the person decide. Mark done only when the person confirms completion. Completing a repeating to-do makes the next one, returned as next.", "local_write",
    object({ id, status: statusInput }, ["id", "status"]), statusChangedSchema, { invalidates: [], result_subject: resultSubject, result_view: { summary: "Updated to-do status", summary_text: { owner: "workbench", key: "common.presentation.done" }, title_pointer: "/item/title" }, undo: undoChange }),
  archive: define<{ item: TodoItem; change_id: string | null }>()("items.archive", "归档或取消归档待办", "Archives a completed or canceled to-do, or brings an archived one back without changing its status.", "local_write",
    object({ id, archived: { type: "boolean", title: "Archived", title_text: { key: "todo.field.archived" } } }, ["id", "archived"]), changedSchema, { invalidates: [], result_subject: resultSubject, undo: undoChange }),
  remove: define<{ deleted: true; id: string; removal_id: string; title: string }>()("items.delete", "删除待办", "Delete a to-do with its change history. todo.items.restore puts it back within 30 days. Set read_revision to the item.revision the person confirmed. If the to-do changed, read it again and ask for confirmation before retrying.", "local_write",
    object({ id, read_revision: { ...revision, title: "Version confirmed for deletion", title_text: { key: "todo.field.delete-revision" } } }, ["id"]),
    object({ deleted: { const: true }, id, removal_id: id, title: text }), { invalidates: deleteTopics, input_subject: { id: "id", expected_revision: "read_revision" }, removes_subject: true, deletes: true, undo: { capability_id: "todo.items.restore", input: { removal_id: "removal_id" } } }),
  restore: define<{ item: TodoItem }>()("items.restore", "恢复删除的待办", "Put back a deleted to-do as it was, with its change history, by the removal_id of its deletion.", "local_write",
    object({ removal_id: { ...id, title: "Deletion to undo", title_text: { key: "todo.field.removal-id" } } }), object({ item: itemSchema }), { invalidates: [], result_subject: { ...resultSubject, made: true } }),
  batch: define<{ items: TodoItem[]; changed_count: number; batch_id: string | null }>()("items.batch", "批量更新待办", "Apply one change to selected to-dos atomically. Change status, planned date or deadline, defer by days, or archive. Count only actual changes. A batch_id for undo is returned only if something changed.", "local_write",
    object({ ids: idsInput, change: batchChange }, ["ids", "change"]),
    object({ items: array(itemSchema), changed_count: { type: "integer", minimum: 0 }, batch_id: nullable(id) }), { invalidates: [], result_subject: false, undo: { capability_id: "todo.changes.revert", input: { batch_id: "batch_id" } } }),
  revert: define<{ items: TodoItem[]; removed_ids: string[] }>()("changes.revert", "撤销待办修改", "Undoes a single or batch change if nothing newer modified the item. Undoing a new item removes it.", "local_write",
    revertInput, object({ items: array(itemSchema), removed_ids: array(id) }), { invalidates: [], result_subject: false }),
  link: define<{ item: TodoItem; change_id: string }>()("items.link", "管理待办关联", "Add or remove a link to a goal, material, another to-do (dependency, split, merge or related work), an outcome (draft or completed action), or assistant work.", "local_write",
    linkChangeInput, object({ item: itemSchema, change_id: id }), { invalidates: [], result_subject: resultSubject, undo: undoChange }),
  dueReminders: define<Page<{ item: TodoItem; late: boolean }>>()("reminders.due", "列出到期提醒", "List unfinished to-dos with unacknowledged reminders that have fallen due, however long ago. The late flag identifies reminders missed while nobody was watching.", "query",
    object(pageFields, []), pageOutput(object({ item: itemSchema, late: { type: "boolean" } }))),
  acknowledgeReminder: define<{ item: TodoItem }>()("reminders.acknowledge", "确认提醒", "Dismisses the current due reminder without changing the to-do or its reminder time.", "local_write",
    object({ id, remind_at: { ...instant, format: "date-time" } }), object({ item: itemSchema }), { invalidates: [], result_subject: { id: resultSubject.id }, nothing_to_undo: true }),
  placementExport: described(defineObjectExportAction("todo.placement.export", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_READ),
    "Read a to-do with its history or a review batch for transfer to another personal space or project."),
  placementPut: described(onCommit(defineObjectPutAction("todo.placement.put", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_WRITE)),
    "Place a transferred to-do or review batch here. A move preserves its identity and a copy creates a new one."),
  placementRemove: described(onCommit(defineObjectRemoveAction("todo.placement.remove", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_WRITE)),
    "Remove a to-do or review batch after a move only if its revision still matches the transferred version."),
  workEvents: described(todoWorkEventsAction, "Reads notable to-do activity and links for the current window to show on Home and in briefs, without running any actions."),
  searchEntries: todoSearchActions.entries,
  directoryList: defineDirectoryListAction("todo.directory.list", TODO_READ),
  subject: todoSearchActions.subject,
  composerPick: todoSearchActions.pick,
  fragmentOffers: described(defineFragmentOffersAction("todo.fragment.offers", [FRAGMENT_ANY_OBJECT], "准备将选中内容添加为待办", [...TODO_READ], []),
    "Prepares ready-to-run to-do actions from your selected snippet without creating anything yet."),
};

export const TODO_ACTIONS: readonly ActionDefinition[] = [...Object.values(todoActions), ...Object.values(todoOrganizeActions), ...Object.values(todoOnboardingActions), ...Object.values(todoDateActions), ...Object.values(todoNudgeActions), ...Object.values(todoPresentationActions), ...todoPublication.actions];
export const TODO_ACTION_PERMISSIONS = [...new Set(TODO_ACTIONS.flatMap(definition => definition.action.permissions))];

const readText = (key: string, values: Record<string, string | number>, fallback: string): string => tryUiText(key, values) ?? fallback;

/** A file or a folder handed over: a to-do named after it, that keeps it as its source. Nothing in it is read (`name_only`). */
function prepareTodoFromFile({ fragment: { object: file }, request_id }: FragmentOffersInput): FragmentActionOffer[] {
  const title = file.title?.trim();
  if (!title) return [];
  return [{ offer_id: "todo", title: readText("todo.intake.todo.verb", {}, "Add as a to-do"), action: { capability_id: "todo.items.create" }, input: { title, request_id,
    sources: [{ ...todoSourceRef("todo.source.material"), title, reason: readText("todo.offer.from-file-reason", {}, "Added as a to-do from a file"), subject: { kind: file.kind, id: file.id }, open: null }] },
    editable: ["title", "notes", "due_date"] }];
}

function prepareTodoFragmentOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  if (input.fragment.file) return prepareTodoFromFile(input);
  const value = input.fragment.targets.map(target => target.text).join("\n").trim();
  if (!value) return [];
  const title = (value.split("\n")[0] ?? value).trim() || value;
  const { object: target } = input.fragment, written = target.kind === "project";
  const whole = input.fragment.granularity === "object" || input.fragment.granularity === "objects";
  const chars = [...title];
  const snippet = chars.length <= 80 ? title : readText("todo.preview.truncated-chars", { text: chars.slice(0, 80).join(""), count: chars.length - 80 }, `${chars.slice(0, 80).join("")}… (${chars.length - 80} more characters)`);
  // A whole Inbox item already supplies its title. Keep the full source on the to-do.
  const summary = target.title === title ? snippet
    : target.title ? readText("todo.offer.summary-from-object", { title: snippet, source: target.title }, `${snippet} · ${target.title}`)
    : readText("todo.offer.summary-from-selection", { title: snippet }, snippet);
  return [{ offer_id: "todo", title: readText("todo.intake.todo.verb", {}, "Add as a to-do"), action: { capability_id: "todo.items.create" }, input: {
    title, ...(value !== title ? { notes: value } : {}), request_id: input.request_id,
    ...(written ? {} : { sources: [{ ...todoSourceRef("todo.source.material"), title: target.title || readText("todo.offer.selected-content", {}, "Selected text"), excerpt: value,
      reason: whole ? "" : readText("todo.offer.from-selection-reason", {}, "Added as a to-do from selected text"), subject: { kind: target.kind, id: target.id }, open: null }] }) },
  ...(written ? {} : { summary }), editable: ["title", "notes", "due_date"] }];
}

export interface TodoActionPorts extends TodoStores {
  fixedVersions?: PluginFixedVersionsClient;
  ui?: Pick<PluginUiClient, "invalidate">;
  today?(): string;
  now?(): Date;
  complete?: TodoModelCall;
  modelAvailability?(): ActionAvailability;
}

/** Who is asking, as far as a todo is concerned: the person, the Assistant for them, or another caller. */
export const todoAccess = (caller: Pick<ActionCallContext, "audience" | "actor_id">): TodoAccess =>
  ({ actor: caller.audience === "user" ? "user" : caller.audience === "agent" ? "assistant" : "other", actorId: caller.actor_id });

export function createTodoActionHandlers(ports: TodoActionPorts): ActionHandlerBinding[] {
  const today = (value?: string) => value && isTodoDate(value) ? value : ports.today?.() ?? localDate();
  const { read } = ports, write = notifyingWrites(ports, ports.ui), deleteItem = notifyingWrites(ports, ports.ui, deleteTopics);
  const readerAccess = (caller: ActionCallContext): TodoAccess => ({ actor: "other", actorId: caller.actor_id });
  const modelAvailability = (): ActionAvailability => ports.modelAvailability?.() ?? (ports.complete ? { available: true } : todoModelRequired());
  const publication = todoPublication.bind(ports.fixedVersions!, {
    snapshot: (itemId, caller) => read(store => publishedTodo(store.get(itemId, todoAccess(caller)))),
    preview: todo => ({ media_type: "text/plain", text: [todo.title, todoText({ ...todo, archived_at: null, remind_at: null,
      waiting: todo.waiting && { ...todo.waiting, contact: null, nudged_at: null }, edited_fields: [], sources: [], links: [] })].join("\n") }),
    save: (snapshot, caller, copyId) => write(store => {
      const { repeat, ...input } = publishedTodo(snapshot);
      const { item } = store.create({ ...input, request_id: "publish:" + copyId }, todoAccess(caller), null, repeat);
      return { surface: TODO_PLUGIN_ID, id: item.id, title: item.title };
    }),
  });
  return [
    ...publication,
    bindDirectoryListHandler(todoActions.directoryList, (caller, input) => read(store => {
      const access = todoAccess(caller), day = today(), query = input.search?.trim() ?? "";
      const view = todoQueryView(directoryView(input.filters), query);
      const { items, total } = store.listPage(access, view, query, day, { page_size: input.limit });
      return { more: total - items.length, tools: { page: "all", search: { key: "todo.chrome.search" },
        filters: [{ id: "view", label: { key: "todo.chrome.views-label" }, choices: LIST_VIEWS.map(value => ({ value, label: { key: VIEW_KEYS[value]! } })) }],
        add: { label: { key: "todo.intake.todo.verb" }, target: "intake", id: "todo" } },
        sections: [{ rows: items.map(item => ({ id: item.id, title: item.title, kind: TODO_SUBJECT_KIND, ...(item.status === "doing" ? { state: "running" as const } : {}) })) }] };
    })),
    bindActionHandler(todoActions.list, (input, caller) => read(store => {
      const day = today(input.today), { persons, ...page } = store.listPage(todoAccess(caller), input.archived ? "archived" : input.view ?? (input.person === undefined ? "today" : "waiting"), input.query ?? "", day, input, input.person);
      return { ...page, today: day, items: page.items.map((entry, index) => ({ ...entry, flags: todoFlags(entry, day), person: persons[index]?.key ?? null })),
        people: [...new Map(persons.flatMap(person => person ? [[person.key, person] as const] : [])).values()] };
    })),
    bindActionHandler(todoActions.get, (input, caller) => read(store => {
      const access = todoAccess(caller), entry = store.get(input.id, access);
      const backlinks = store.backlinks(input.id, access).map(({ item: other, link: back }) => ({ item_id: other.id, title: other.title, relation: back.relation }));
      return { item: entry, flags: todoFlags(entry, today()), history: store.history(input.id, access, input),
        related: store.relatedStatuses([...entry.links.filter(link => link.kind === "todo").map(link => link.subject.id), ...backlinks.map(link => link.item_id)]), backlinks };
    })),
    bindActionHandler(todoActions.fragmentOffers, input => ({ offers: prepareTodoFragmentOffers(input) })),
    bindActionHandler(todoActions.create, (input, caller) => write(store => store.create(input, todoAccess(caller)))),
    bindActionHandler(todoActions.update, (input, caller) => write(store => {
      const { id: target, read_revision, read_title, read_notes, ...patch } = input;
      return store.update(target, patch, todoAccess(caller), null, read_revision === undefined ? undefined : { revision: read_revision, title: read_title, notes: read_notes });
    })),
    bindActionHandler(todoActions.status, (input, caller) => write(store => store.setStatus(input.id, input.status, todoAccess(caller)))),
    bindActionHandler(todoActions.archive, (input, caller) => write(store => store.setArchived(input.id, input.archived, todoAccess(caller)))),
    bindActionHandler(todoActions.remove, (input, caller) => deleteItem(store => { const { title } = store.get(input.id, todoAccess(caller)); return { deleted: true as const, id: input.id, removal_id: store.delete(input.id, todoAccess(caller), input.read_revision), title }; })),
    bindActionHandler(todoActions.restore, input => write(store => ({ item: store.restoreRemoved(input.removal_id) }))),
    bindActionHandler(todoActions.batch, (input, caller) => write(store => store.batch(input.ids, input.change, todoAccess(caller)))),
    bindActionHandler(todoActions.revert, (input, caller) => write(store => new TodoOrganizer(store).revert(input, todoAccess(caller)))),
    bindActionHandler(todoActions.link, (input, caller) => write(store => store.link(input.id, { add: input.add, remove_link_id: input.remove_link_id }, todoAccess(caller)))),
    bindActionHandler(todoActions.dueReminders, (input, caller) => read(store => store.dueReminders(todoAccess(caller), ports.now?.(), input))),
    bindActionHandler(todoActions.acknowledgeReminder, (input, caller) => write(store => ({ item: store.acknowledgeReminder(input.id, input.remind_at, todoAccess(caller)) }))),
    bindActionHandler(todoActions.placementExport, input => read(store => input.subject.kind === TODO_BATCH_SUBJECT_KIND ? new TodoOrganizer(store).exportBatch(input.subject.id) : store.exportRecord(input.subject.id))),
    bindActionHandler(todoActions.placementPut, (input, caller) => {
      if (input.kind !== TODO_SUBJECT_KIND && input.kind !== TODO_BATCH_SUBJECT_KIND) throw todoErrors.invalid("Unsupported to-do placement kind", { key: "common.error.invalid" });
      const project_id = caller.project_id ?? PERSONAL_SPACE_PROJECT_ID;
      return write(store => {
        if (input.kind === TODO_BATCH_SUBJECT_KIND) {
          const batch = new TodoOrganizer(store).putBatch(input.record, input.request_id, input.target_id);
          return { subject: { kind: TODO_BATCH_SUBJECT_KIND, id: batch.batch_id }, project_id, revision: String(batch.revision) };
        }
        const item = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: TODO_SUBJECT_KIND, id: item.id }, project_id, revision: String(item.revision) };
      });
    }),
    bindActionHandler(todoActions.placementRemove, (input) => write(store => ({ subject: input.subject, removed: input.subject.kind === TODO_BATCH_SUBJECT_KIND ? new TodoOrganizer(store).removeCarriedBatch(input.subject.id, input.revision) : store.removeCarried(input.subject.id, input.revision) }))),
    bindActionHandler(todoWorkEventsAction, (window, caller) => {
      assertWorkEventWindow(window);
      return { source: { surface: TODO_PLUGIN_ID, title: uiText.text("todo.page.title"), icon: "list" }, events: read(store => todoWorkEvents(store, readerAccess(caller), (ports.now ?? (() => new Date()))(), window.to)) };
    }),
    ...createTodoOrganizeHandlers({ read, write, today: ports.today, complete: ports.complete, access: todoAccess, modelAvailability }),
    ...createTodoDateHandlers({ complete: ports.complete, modelAvailability, now: ports.now }),
    ...createTodoNudgeHandlers({ read, write, complete: ports.complete, modelAvailability, access: todoAccess, today }),
    ...createTodoPresentationHandlers(read, today, {
      create: (input, caller) => write(store => { const { item, change_id } = store.create(input, todoAccess(caller)); return { id: item.id, change_id }; }),
      markDone: (target, done, caller) => write(store => done ? store.setStatus(target, "done", todoAccess(caller)).change_id : store.reopen(target, todoAccess(caller))),
    }),
    bindSearchEntriesHandler(todoSearchActions.entries, caller => read(store => store.list(readerAccess(caller)).filter(entry => !entry.archived_at).map((entry): SearchEntry => ({
      subject: { kind: TODO_SUBJECT_KIND, id: entry.id }, revision: String(entry.revision), title: entry.title, summary: searchText(entry.notes, 1000), updated_at: entry.updated_at, content: "context", open: openRef(entry.id),
    })))),
    bindActionHandler(composerPick, (input, caller) => read(store => todoPicks(store.list(readerAccess(caller)), input))),
    bindActionHandler(todoSearchActions.subject, (input, caller) => read(store => {
      const entry = store.get(input.subject_id, readerAccess(caller));
      if (entry.archived_at) throw todoErrors.not_found("To-do is archived", { key: "todo.error.archived" });
      return subjectContextPage({ subject: { kind: TODO_SUBJECT_KIND, id: entry.id }, revision: String(entry.revision), title: entry.title,
        content: todoText(entry), attached_to: entry.links.filter(link => link.kind === "goal").map(link => ({ kind: "goal", id: link.subject.id })), open: openRef(entry.id) }, input, caller);
    })),
  ];
}
