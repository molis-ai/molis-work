import { listArg, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, defineSearchEntriesAction, defineSubjectContextAction, searchText, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type InferActionInput, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { COMPOSER_PICK_INPUT_SCHEMA, COMPOSER_PICK_INPUT_TYPE, COMPOSER_PICK_OUTPUT_SCHEMA, COMPOSER_PICK_OUTPUT_TYPE, type ComposerPickInput, type ComposerPickItem, type ComposerPickOutput } from "@molis-ai/molis-work-contracts/platform/composer";
import { TODO_PLUGIN_ID, TODO_SUBJECT_KIND, type TodoEditableField, type TodoItem } from "./contract.js";
import type { TodoAccess, TodoStore } from "./store.js";
import { todoErrors } from "./error.js";

const subjectReader = defineSubjectContextAction("todo.item.subject.read", TODO_SUBJECT_KIND, "task", ["todo:read"]);
// The unified input's ＋ (unified-input-voice K5): a todo picked there goes with the words as a reference, read again by
// `todo.item.subject.read` when the target takes it. Only reads, and only what the caller's search would find.
const composerPick: ActionDefinition<InferActionInput<typeof COMPOSER_PICK_INPUT_SCHEMA>, ComposerPickOutput> = {
  capability_id: "todo.composer.pick", operation: "query",
  action: { title: "Pick to-dos", description: "Searches open to-dos by title to attach as context in the composer.", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: ["todo:read"],
    subject_kinds: [TODO_SUBJECT_KIND], input_type: COMPOSER_PICK_INPUT_TYPE, output_type: COMPOSER_PICK_OUTPUT_TYPE,
    input_schema: COMPOSER_PICK_INPUT_SCHEMA, output_schema: COMPOSER_PICK_OUTPUT_SCHEMA, composer_source: { title: "To-dos", title_text: { key: "todo.directory.name" }, layers: ["ai", "plain"] } },
};

const searchEntries = defineSearchEntriesAction("todo.search.entries", [{ kind: TODO_SUBJECT_KIND, title: "To-do", surface: TODO_PLUGIN_ID, glyph: "check" }], "tasks", ["todo:read"]);
/** The source and its refresh policy are declared on the listing action (`search_source`). */
const todoSearchSource = { kinds: searchEntries.action.search_source!.kinds, refresh: { revalidate_on_visible: true } };

/** Todo's part in the system search and in object reading (the Assistant's "this todo"). */
export const todoSearchActions = {
  // Indexed with the partition the library is in (the personal space or a project), so no other partition's index holds them.
  entries: { ...searchEntries, action: { ...searchEntries.action, description: "Lists the to-dos here in batches for search indexing. Read-only and doesn’t modify data.", search_source: todoSearchSource } },
  subject: { ...subjectReader, action: { ...subjectReader.action, description: "Reads a to-do’s current text, version, and links for accurate reference.", execution: { cost: "none" as const } } },
  pick: composerPick,
};

const STATUS_KEYS: Record<TodoItem["status"], string> = {
  open: "todo.status.open", doing: "todo.status.doing", waiting: "todo.status.waiting", done: "todo.status.done", cancelled: "todo.status.cancelled",
};
const STATUS_FALLBACK: Record<TodoItem["status"], string> = {
  open: "Open", doing: "In progress", waiting: "Waiting", done: "Done", cancelled: "Cancelled",
};
const FIELD_KEYS: Record<TodoEditableField, string> = {
  title: "todo.field.what", notes: "todo.field.notes", due_date: "todo.field.due-date", due_time: "todo.field.due-time",
  planned_date: "todo.field.planned-date-long", remind_at: "todo.quick.remind", important: "todo.field.important", waiting: "todo.field.waiting-who",
};
const FIELD_FALLBACK: Record<TodoEditableField, string> = {
  title: "Title", notes: "Notes", due_date: "Due date", due_time: "Due time",
  planned_date: "Planned date", remind_at: "Reminder", important: "Important", waiting: "Waiting on",
};

/** The facts a reader (search, the Assistant) needs, in plain words; the owner's revision says when it changed. */
export function todoText(item: TodoItem): string {
  const status = tryUiText(STATUS_KEYS[item.status]) ?? STATUS_FALLBACK[item.status];
  const waitingParts = item.waiting ? [item.waiting.who, item.waiting.what].filter(Boolean) : [];
  const lines = [
    item.archived_at
      ? (tryUiText("todo.context.status-archived", { status }) ?? `Status: ${status} (archived)`)
      : (tryUiText("todo.context.status-line", { status }) ?? `Status: ${status}`),
    item.due_date ? (tryUiText("todo.context.due-line", { date: `${item.due_date}${item.due_time ? " " + item.due_time : ""}` }) ?? `Due: ${item.due_date}${item.due_time ? " " + item.due_time : ""}`) : "",
    item.planned_date ? (tryUiText("todo.context.planned-line", { date: item.planned_date }) ?? `Planned: ${item.planned_date}`) : "",
    item.remind_at ? (tryUiText("todo.context.remind-line", { at: item.remind_at }) ?? `Reminder: ${item.remind_at}`) : "",
    item.important ? (tryUiText("todo.context.important-line") ?? "Important: Yes (marked by you)") : "",
    item.status === "waiting" && item.waiting
      ? (item.waiting.follow_up_on
        ? (tryUiText("todo.context.waiting-followup-line", { details: listArg(waitingParts), date: item.waiting.follow_up_on }) ?? `Waiting on: ${waitingParts.join(", ")}; follow up on ${item.waiting.follow_up_on}`)
        : (tryUiText("todo.context.waiting-line", { details: listArg(waitingParts) }) ?? `Waiting on: ${waitingParts.join(", ")}`))
      : "",
    item.notes ? (tryUiText("todo.context.notes-line", { notes: item.notes }) ?? `Notes:\n${item.notes}`) : "",
    ...item.sources.map(source => {
      const sourceTitle = source.title || (source.plugin_id === TODO_PLUGIN_ID && "key" in source.label_ref
        ? source.label_ref.key === "todo.source.assistant" ? (tryUiText("todo.source.created-by-assistant") ?? "Created by assistant")
          : source.label_ref.key === "todo.source.manual" ? (tryUiText("todo.source.created-manually") ?? "You added this manually")
          : source.label_ref.key
        : "");
      const reason = source.reason ? tryUiText("todo.source.reason", { reason: source.reason }) ?? ` (${source.reason})` : "";
      const evidence = source.excerpt ? tryUiText("todo.source.evidence", { text: source.excerpt }) ?? `Evidence: ${source.excerpt}` : "";
      const title = tryUiText("todo.source.title-line", { title: sourceTitle }) ?? `Source: ${sourceTitle}`;
      return title + reason + (evidence ? "\n  " + evidence : "");
    }),
    ...item.links.map(link => link.relation
      ? (tryUiText("todo.context.link-relation-line", { title: link.title, relation: link.relation }) ?? `Link: ${link.title} (${link.relation})`)
      : link.outcome === "draft"
        ? (tryUiText("todo.context.link-draft-line", { title: link.title }) ?? `Link: ${link.title} (draft)`)
        : link.outcome === "done"
          ? (tryUiText("todo.context.link-done-line", { title: link.title }) ?? `Link: ${link.title} (completed action)`)
          : (tryUiText("todo.context.link-line", { title: link.title }) ?? `Link: ${link.title}`)),
    item.edited_fields.length
      ? (tryUiText("todo.context.edited-fields-line", {
        fields: listArg(item.edited_fields.map(field => tryUiText(FIELD_KEYS[field]) ?? FIELD_FALLBACK[field] ?? field)),
      }) ?? `Edited by you: ${item.edited_fields.map(field => FIELD_FALLBACK[field] ?? field).join(", ")}`)
      : "",
  ];
  return lines.filter(Boolean).join("\n");
}

const open = (id: string) => ({ surface: TODO_PLUGIN_ID, id });
const entry = (item: TodoItem): SearchEntry => ({
  subject: { kind: TODO_SUBJECT_KIND, id: item.id }, revision: String(item.revision), title: item.title,
  summary: searchText(item.notes, 1000), updated_at: item.updated_at, content: "context", open: open(item.id),
});
const attached = (item: TodoItem) => item.links.filter(link => link.kind === "goal").map(link => ({ kind: "goal", id: link.subject.id }));

/** Still to do: what a person means to hand over as "this todo". Done, cancelled and archived ones are left to Todo's own page. */
const pickable = (item: TodoItem) => !item.archived_at && item.status !== "done" && item.status !== "cancelled";

/**
 * The todos ＋ offers for what was typed: titles holding it (any case), the ones due first, then the latest changed. The hint is
 * the due date as written (a date reads the same in every language); the reference pins the revision picked, read again on send.
 */
export function todoPicks(items: readonly TodoItem[], { query, limit }: ComposerPickInput): ComposerPickOutput {
  const words = query.trim().toLocaleLowerCase();
  const due = (item: TodoItem) => item.due_date ? item.due_date + (item.due_time ? " " + item.due_time : "") : "";
  const found = items.filter(item => pickable(item) && (!words || item.title.toLocaleLowerCase().includes(words)))
    .sort((a, b) => (due(a) || "\uffff").localeCompare(due(b) || "\uffff") || b.updated_at.localeCompare(a.updated_at));
  return { items: found.slice(0, limit).map((item): ComposerPickItem => ({
    ref: { subject: { kind: TODO_SUBJECT_KIND, id: item.id }, pin: { mode: "current", read_revision: String(item.revision) } },
    title: item.title, ...(due(item) ? { hint: due(item) } : {}) })) };
}

export function createTodoSearchHandlers(read: <T>(run: (store: TodoStore) => T) => T): ActionHandlerBinding[] {
  const access = (caller: ActionCallContext): TodoAccess => ({ actor: "other", actorId: caller.actor_id });
  return [
    bindSearchEntriesHandler(todoSearchActions.entries, caller => read(store => store.list(access(caller)).map(entry))),
    bindActionHandler(composerPick, (input, caller) => read(store => todoPicks(store.list(access(caller)), input))),
    bindActionHandler(todoSearchActions.subject, (input, caller) => read(store => {
      const item = store.get(input.subject_id, access(caller));
      // Readers treat an archived object as gone from use (the shared convention); Todo itself still lists it under 已归档.
      if (item.archived_at) throw todoErrors.not_found("To-do is archived", { key: "todo.error.archived" });
      return subjectContextPage({ subject: { kind: TODO_SUBJECT_KIND, id: item.id }, revision: String(item.revision), title: item.title,
        content: todoText(item), attached_to: attached(item), open: open(item.id) }, input, caller);
    })),
  ];
}
