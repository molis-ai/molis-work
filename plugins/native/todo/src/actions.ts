import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { publishedTodo, todoPublication } from "./publication.js";
import { batchChange, choices, createInput, date, id, instant, linkChangeInput, linkKind, open, outcome, provenance, relation, revertInput,
  revision, status, subject, text, time, updateInput, waiting } from "./action-schema.js";
import type { TodoModelCall } from "./model-replies.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageFields, pageOutput } from "./pagination.js";
import { deleteTopics, notifyingWrites } from "./refresh.js";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { bindDirectoryListHandler, createActionDefinition, nullableSchema as nullable, objectSchema as object, arraySchema as array, type ActionShape, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, FRAGMENT_ANY_OBJECT, PERSONAL_SPACE_PROJECT_ID, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type FragmentActionOffer, type FragmentOffersInput, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_PLUGIN_ID, TODO_SUBJECT_KIND, todoSourceRef, type TodoChange, type TodoItem, type TodoView } from "./contract.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isTodoDate, localDate } from "./dates.js";
import type { TodoAccess, TodoStores } from "./store.js";
import { selectView, todoFlags, type TodoFlag } from "./views.js";
import { createTodoSearchHandlers, todoSearchActions } from "./search.js";
import { createTodoWorkEventsHandler, todoWorkEventsAction } from "./work-events.js";
import { createTodoOrganizeHandlers, todoOrganizeActions } from "./organize-actions.js";
import { createTodoDateHandlers, todoDateActions } from "./date-actions.js";
import { TodoOrganizer } from "./organize.js";
import { TODO_BATCH_SUBJECT_KIND } from "./batch-kind.js";
import { todoOnboardingActions } from "./onboarding-drafts.js";
import { todoErrors, todoModelRequired } from "./error.js";
import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";

const TODO_READ = ["todo:read"] as const;
const TODO_WRITE = ["todo:read", "todo:write"] as const;

const view = choices([["today", "今天"], ["waiting", "等待中"], ["unscheduled", "未安排"], ["upcoming", "即将到期"], ["all", "全部进行中"], ["closed", "已完成或已取消"], ["search", "全部未归档待办"]], "视图");
const source = object({ source_id: id, ...provenance, manually_entered: { type: "boolean" }, title: text, excerpt: text, reason: text, subject: nullable(subject), open: nullable(open), added_at: text });
const link = object({ link_id: id, kind: linkKind, subject, title: text, relation: nullable(relation), outcome: nullable(outcome), open: nullable(open), added_at: text });
const editable = { enum: ["title", "notes", "due_date", "due_time", "planned_date", "remind_at", "important", "waiting"] };
const itemFields = {
  id, title: text, notes: text, status, due_date: nullable(date), due_time: nullable(time), planned_date: nullable(date),
  remind_at: nullable(instant), reminder_acknowledged_at: nullable(text), important: { type: "boolean" }, waiting: nullable(waiting), sources: array(source), links: array(link),
  edited_fields: array(editable), archived_at: nullable(text), completed_at: nullable(text), created_at: text, updated_at: text, revision,
  other_title: nullable(text), notes_marks: array(object({ start: { type: "integer", minimum: 0 }, text })),
};
const item = object(itemFields);
const flag = { enum: ["overdue", "due_today", "planned_past", "planned_today", "stale"] };
const listed = object({ ...itemFields, flags: array(flag) });
const change = object({ change_id: id, item_id: id, batch_id: nullable(id), kind: { enum: ["create", "update", "status", "archive", "unarchive", "link", "source", "revert"] },
  actor: { enum: ["user", "assistant", "other"] }, at: text, before: nullable({ type: "object" }), after: { type: "object" }, revision_after: revision, reverted_by: nullable(id) });
const changed = object({ item, change_id: nullable(id) });

export interface TodoListItem extends TodoItem { readonly flags: TodoFlag[] }
export interface TodoListResult extends Page<TodoListItem> {
  readonly total: number;
  readonly today: string;
  readonly counts: Record<TodoView, number>;
}

const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema,
  extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`todo.${name}`, operation, { title, description, scope: "project",
    audiences: ["user", "agent", "workflow", "mcp"], permissions: [...(operation === "query" ? TODO_READ : TODO_WRITE)], subject_kinds: [TODO_SUBJECT_KIND],
    input_schema: input, output_schema: output, ...extra });
const resultSubject = { id: "item.id", revision: "item.revision" };
/** Where a save names its target and the revision it read (roadmap item 75): what an evaluation checks the write against. */
const readSubject = { id: "id", expected_revision: "read_revision" };
/** How a change is taken back: the revert command, fed from this change's own output (D08: runs when asked, then 撤销). */
const undoChange = { capability_id: "todo.changes.revert", input: { change_id: "change_id" } };

/**
 * 「记成待办」 for what the person has in hand (context-program §3.3, quick-create §7): a creation entry on `todo.items.create`.
 * The offers query below computes its whole input from the selection without a model; it shows nothing on the bar by itself.
 */
const TODO_INTAKE = { intake_id: "todo", item_kind: TODO_SUBJECT_KIND, title: "待办", verb: "记成待办", verb_text: { key: "todo.intake.todo.verb" }, material_field: "notes",
  describe: "Work for someone to do or follow up on, possibly with a date or a dependency on another person. Exclude ideas and material kept only for reference.",
  examples: ["Send Lee the proposal by next Wednesday", "Follow up on reimbursement", "Schedule a design review"], prepare: { capability_id: "todo.fragment.offers" } } as const;

/** Placement can carry a batch or a todo and can be replayed. Its writer supplies the affected subjects after commit. */
function onCommit<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: [] } };
}

/** Contract helpers supply shared schemas and UI titles. Keep Todo’s model description independent of the display language. */
function described<I, O>(definition: ActionDefinition<I, O>, description: string): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, description } };
}

export const todoActions = {
  list: define<TodoListResult>()("items.list", "列出待办", "List to-dos in this personal space or project. Use today for today’s work, waiting for work pending others, unscheduled for unplanned items, upcoming for deadlines within seven days, all for active items, closed for done or cancelled items, and search across active and closed items. Continue with next_cursor.", "query",
    object({ ...pageFields, view, query: text, archived: { type: "boolean" }, today: date }, []),
    object({ today: date, ...pageOutput(listed).properties, total: { type: "integer" }, counts: object(Object.fromEntries(["today", "waiting", "unscheduled", "upcoming", "all", "closed"].map(key => [key, { type: "integer", minimum: 0 }]))) })),
  get: define<{ item: TodoItem; flags: TodoFlag[]; history: Page<TodoChange>; related: Pick<TodoItem, "id" | "status">[]; backlinks: { item_id: string; title: string; relation: string | null }[] }>()("items.get", "读取待办", "Read a to-do with its reminder markers, linked items and their status, backlinks, and a page of its change history.", "query",
    object({ id, ...pageFields }, ["id"]), object({ item, flags: array(flag), history: object({ ...pageOutput(change).properties, total: { type: "integer" } }), related: array(object({ id, status })), backlinks: array(object({ item_id: id, title: text, relation: nullable(relation) })) })),
  create: define<{ item: TodoItem; change_id: string; replayed: boolean }>()("items.create", "新建待办", "Create a to-do. Set dates only when explicitly given in the source or by the person. Reuse request_id when retrying the same request to avoid duplicates.", "local_write",
    createInput,
    object({ item, change_id: id, replayed: { type: "boolean" } }), { invalidates: [], result_subject: resultSubject, result_view: { summary: "已加入待办", title_pointer: "/item/title" }, undo: undoChange, intake: TODO_INTAKE }),
  update: define<{ item: TodoItem; change_id: string | null }>()("items.update", "修改待办", "Update only the supplied fields. Include read_revision, read_title and read_notes from the original read. Concurrent notes merge by line. Conflicts keep your lines followed by the other edits, marked in notes_marks. A conflicting title goes in other_title until the next title edit. Omitting read_notes may restore deleted lines. Omitting read_revision intentionally replaces the supplied text without merging. Other fields take the supplied values. Undo with todo.changes.revert.", "local_write",
    updateInput, changed, { invalidates: [], result_subject: resultSubject, input_subject: readSubject, result_view: { summary: "已修改待办", title_pointer: "/item/title" }, undo: undoChange }),
  status: define<{ item: TodoItem; change_id: string | null }>()("items.status", "改待办状态", "Set a to-do to open, doing, waiting, done or cancelled only when explicitly asked to change status. Requests to advance, follow up or do the work do not imply a status change. Propose a change if needed and let the person decide. Mark done only when the person confirms completion.", "local_write",
    object({ id, status }, ["id", "status"]), changed, { invalidates: [], result_subject: resultSubject, result_view: { summary: "已改状态", title_pointer: "/item/title" }, undo: undoChange }),
  archive: define<{ item: TodoItem; change_id: string | null }>()("items.archive", "归档或取回待办", "Archives a completed or canceled to-do, or brings an archived one back without changing its status.", "local_write",
    object({ id, archived: { type: "boolean" } }, ["id", "archived"]), changed, { invalidates: [], result_subject: resultSubject, undo: undoChange }),
  remove: define<{ deleted: true; id: string }>()("items.delete", "删除待办", "Permanently deletes a to-do and its change history. This can’t be undone.", "destructive",
    object({ id }, ["id"]), object({ deleted: { const: true }, id }), { invalidates: deleteTopics }),
  batch: define<{ items: TodoItem[]; changed_count: number; batch_id: string | null }>()("items.batch", "批量处理待办", "Apply one change to selected to-dos atomically. Change status, planned date or deadline, defer by days, or archive. Count only actual changes. A batch_id for undo is returned only if something changed.", "local_write",
    object({ ids: { ...array(id), minItems: 1, uniqueItems: true }, change: batchChange }, ["ids", "change"]),
    object({ items: array(item), changed_count: { type: "integer", minimum: 0 }, batch_id: nullable(id) }), { invalidates: [], undo: { capability_id: "todo.changes.revert", input: { batch_id: "batch_id" } } }),
  revert: define<{ items: TodoItem[]; removed_ids: string[] }>()("changes.revert", "撤销待办修改", "Undoes a single or batch change if nothing newer modified the item. Undoing a new item removes it.", "local_write",
    revertInput, object({ items: array(item), removed_ids: array(id) }), { invalidates: [] }),
  link: define<{ item: TodoItem; change_id: string }>()("items.link", "关联到待办", "Add or remove a link to a goal, material, another to-do (dependency, split, merge or related work), an outcome (draft or completed action), or assistant work.", "local_write",
    linkChangeInput, object({ item, change_id: id }),
    { invalidates: [], result_subject: resultSubject, undo: undoChange }),
  dueReminders: define<Page<{ item: TodoItem; late: boolean }>>()("reminders.due", "到了时间的提醒", "List unfinished to-dos with unacknowledged reminders that have fallen due, however long ago. The late flag identifies reminders missed while nobody was watching.", "query",
    object(pageFields, []), pageOutput(object({ item, late: { type: "boolean" } }))),
  acknowledgeReminder: define<{ item: TodoItem }>()("reminders.acknowledge", "知道了", "Dismisses the current due reminder without changing the to-do or its reminder time.", "local_write",
    object({ id, remind_at: { ...instant, format: "date-time" } }), object({ item }), { invalidates: [], result_subject: resultSubject }),
  /**
   * Where a todo lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a todo across (export
   * here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  // A todo, and an organizing batch (onboarding's drafts move with the new project, batch 108).
  placementExport: described(defineObjectExportAction("todo.placement.export", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_READ),
    "Read a to-do with its history or a review batch for transfer to another personal space or project."),
  placementPut: described(onCommit(defineObjectPutAction("todo.placement.put", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_WRITE)),
    "Place a transferred to-do or review batch here. A move preserves its identity and a copy creates a new one."),
  placementRemove: described(onCommit(defineObjectRemoveAction("todo.placement.remove", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_WRITE)),
    "Remove a to-do or review batch after a move only if its revision still matches the transferred version."),
  workEvents: described(todoWorkEventsAction,
    "Reads notable to-do activity and links for the current window to show on Home and in briefs, without running any actions."),
  searchEntries: todoSearchActions.entries,
  directoryList: defineDirectoryListAction("todo.directory.list", TODO_READ),
  subject: todoSearchActions.subject,
  composerPick: todoSearchActions.pick,
  fragmentOffers: described(defineFragmentOffersAction("todo.fragment.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以记成待办", [...TODO_READ], []),
    "Prepares ready-to-run to-do actions from your selected snippet without creating anything yet."),
};
export const TODO_ACTIONS: readonly ActionDefinition[] = [...Object.values(todoActions), ...Object.values(todoOrganizeActions), ...Object.values(todoOnboardingActions), ...Object.values(todoDateActions), ...todoPublication.actions];

/**
 * The complete `todo.items.create` input for a fragment of anything (specs/archive/contextual-interaction §10 P2); pure over the fragment and the caller's project. The
 * todo remembers where it came from (the object and the words), and the same request creates it once.
 */
const readText = (key: string, values: Record<string, string | number>, fallback: string): string => tryUiText(key, values) ?? fallback;

function previewSnippet(value: string, maxChars: number): string {
  const chars = [...value];
  if (chars.length <= maxChars) return value;
  const kept = chars.slice(0, maxChars).join("");
  const count = chars.length - maxChars;
  return readText("todo.preview.truncated-chars", { text: kept, count }, `${kept}…（还有 ${count} 字）`);
}

function prepareTodoFragmentOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const text = input.fragment.targets.map(target => target.text).join("\n").trim();
  if (!text) return [];
  // The title is the whole first line, never a cut of it; the page shortens it for display only. The full text goes to the notes.
  const title = (text.split("\n")[0] ?? text).trim() || text;
  const { object } = input.fragment;
  // Written on a space's own page (「记一句」), not taken from anything: the person noted it by hand, and the store says so when no source comes.
  const written = object.kind === "project";
  // The todo is made where the call is (the partition the fragment's page is in): the library is that partition's.
  const offerTitle = readText("todo.intake.todo.verb", {}, "记成待办");
  const selectedContent = readText("todo.offer.selected-content", {}, "选中的内容");
  const reason = readText("todo.offer.from-selection-reason", {}, "从选中的内容记成待办");
  // R8 one-line offer preview snippet only; full `title`/`notes`/`excerpt` pass untouched in `input`.
  const snippet = previewSnippet(title, 80);
  const summary = object.title
    ? readText("todo.offer.summary-from-object", { title: snippet, source: object.title }, `记一条待办：「${snippet}」（记下它出自「${object.title}」）`)
    : readText("todo.offer.summary-from-selection", { title: snippet }, `记一条待办：「${snippet}」（记下它出自选中的内容）`);
  return [{ offer_id: "todo", title: offerTitle, action: { capability_id: "todo.items.create" }, input: {
    title, ...(text !== title ? { notes: text } : {}), request_id: input.request_id,
    ...(written ? {} : { sources: [{ ...todoSourceRef("todo.source.material"), title: object.title || selectedContent, excerpt: text, reason,
      subject: { kind: object.kind, id: object.id }, open: null }] }) },
    // Only the offer's one-line summary is shortened; the input above carries the whole text, editable before saving.
    ...(written ? {} : { summary }), editable: ["title", "notes", "due_date"] }];
}
export const TODO_ACTION_PERMISSIONS = [...new Set(TODO_ACTIONS.flatMap(definition => definition.action.permissions))];

export interface TodoActionPorts extends TodoStores {
  fixedVersions?: PluginFixedVersionsClient;
  ui?: Pick<PluginUiClient, "invalidate">;
  /** Today in the person's time zone; tests pin it. */
  today?(): string;
  /** The current instant, for reminders; tests pin it. */
  now?(): Date;
  /** The Host's text model for organizing and reading quick-entry dates; absent when none is configured. */
  complete?: TodoModelCall;
  modelAvailability?(): ActionAvailability;
}

/** Who is asking, as far as a todo is concerned: the person, the Assistant for them, or another caller. */
export function todoAccess(caller: Pick<ActionCallContext, "audience" | "actor_id">): TodoAccess {
  return { actor: caller.audience === "user" ? "user" : caller.audience === "agent" ? "assistant" : "other", actorId: caller.actor_id };
}

export function createTodoActionHandlers(ports: TodoActionPorts): ActionHandlerBinding[] {
  const today = (value?: string) => value && isTodoDate(value) ? value : ports.today?.() ?? localDate();
  const { read } = ports;
  const write = notifyingWrites(ports, ports.ui);
  const deleteItem = notifyingWrites(ports, ports.ui, deleteTopics);
  const modelAvailability = (): ActionAvailability => ports.modelAvailability?.() ?? (ports.complete ? { available: true } : todoModelRequired());
  const publication = todoPublication.bind(ports.fixedVersions!, {
    snapshot: (id, caller) => read(store => publishedTodo(store.get(id, todoAccess(caller)))),
    preview: todo => ({ media_type: "text/plain", text: [todo.title, todo.notes, todo.status, todo.important ? "★" : "", todo.due_date, todo.due_time,
      todo.planned_date, todo.waiting?.who, todo.waiting?.what, todo.waiting?.follow_up_on].filter(Boolean).join("\n") }),
    save: (snapshot, caller, copyId) => write(caller, store => {
      const { item } = store.create({ ...publishedTodo(snapshot), request_id: "publish:" + copyId }, todoAccess(caller));
      return { surface: TODO_PLUGIN_ID, id: item.id, title: item.title };
    }),
  });
  return [
    ...publication,
    bindDirectoryListHandler(todoActions.directoryList, caller => read(store => {
      // A waiting to-do is waiting on someone else.
      const items = selectView(store.list(todoAccess(caller)), "all", today());
      return [{ rows: items.map(item => ({ id: item.id, title: item.title, kind: TODO_SUBJECT_KIND, ...(item.status === "doing" ? { state: "running" as const } : {}) })) }];
    })),
    bindActionHandler(todoActions.list, (input, caller) => read(store => {
      const access = todoAccess(caller);
      const day = today(input.today);
      const page = store.listPage(access, input.archived ? "archived" : input.view ?? "today", input.query ?? "", day, input);
      return { ...page, today: day, items: page.items.map(entry => ({ ...entry, flags: todoFlags(entry, day) })) };
    })),
    bindActionHandler(todoActions.get, (input, caller) => read(store => {
      const access = todoAccess(caller);
      const entry = store.get(input.id, access);
      const backlinks = store.backlinks(input.id, access).map(({ item: other, link: back }) => ({ item_id: other.id, title: other.title, relation: back.relation }));
      const related = store.relatedStatuses([...entry.links.filter(link => link.kind === "todo").map(link => link.subject.id), ...backlinks.map(link => link.item_id)]);
      return { item: entry, flags: todoFlags(entry, today()), history: store.history(input.id, access, input), related, backlinks };
    })),
    bindActionHandler(todoActions.fragmentOffers, input => ({ offers: prepareTodoFragmentOffers(input) })),
    bindActionHandler(todoActions.create, (input, caller) => write(caller, store => store.create(input, todoAccess(caller)))),
    bindActionHandler(todoActions.update, (input, caller) => write(caller, store => {
      const { id: target, read_revision, read_title, read_notes, ...patch } = input;
      return store.update(target, patch, todoAccess(caller), null, read_revision === undefined ? undefined : { revision: read_revision, title: read_title, notes: read_notes });
    })),
    bindActionHandler(todoActions.status, (input, caller) => write(caller, store => store.setStatus(input.id, input.status, todoAccess(caller)))),
    bindActionHandler(todoActions.archive, (input, caller) => write(caller, store => store.setArchived(input.id, input.archived, todoAccess(caller)))),
    bindActionHandler(todoActions.remove, (input, caller) => deleteItem(caller, store => {
      store.delete(input.id, todoAccess(caller));
      return { deleted: true as const, id: input.id };
    })),
    bindActionHandler(todoActions.batch, (input, caller) => write(caller, store => store.batch(input.ids, input.change, todoAccess(caller)))),
    bindActionHandler(todoActions.revert, (input, caller) => write(caller, store => store.revert(input, todoAccess(caller)))),
    bindActionHandler(todoActions.link, (input, caller) => write(caller, store => store.link(input.id, { add: input.add, remove_link_id: input.remove_link_id }, todoAccess(caller)))),
    bindActionHandler(todoActions.dueReminders, (input, caller) => read(store => store.dueReminders(todoAccess(caller), ports.now?.(), input))),
    bindActionHandler(todoActions.acknowledgeReminder, (input, caller) => write(caller, store => ({ item: store.acknowledgeReminder(input.id, input.remind_at, todoAccess(caller)) }))),
    bindActionHandler(todoActions.placementExport, input => read(store => input.subject.kind === TODO_BATCH_SUBJECT_KIND
      ? new TodoOrganizer(store).exportBatch(input.subject.id) : store.exportRecord(input.subject.id))),
    bindActionHandler(todoActions.placementPut, (input, caller) => {
      if (input.kind !== TODO_SUBJECT_KIND && input.kind !== TODO_BATCH_SUBJECT_KIND) throw todoErrors.invalid("Unsupported to-do placement kind", { key: "common.error.invalid" });
      const project_id = caller.project_id ?? PERSONAL_SPACE_PROJECT_ID;
      return write(caller, store => {
        if (input.kind === TODO_BATCH_SUBJECT_KIND) {
          const batch = new TodoOrganizer(store).putBatch(input.record, input.request_id, input.target_id);
          return { subject: { kind: TODO_BATCH_SUBJECT_KIND, id: batch.batch_id }, project_id, revision: String(batch.revision) };
        }
        const item = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: TODO_SUBJECT_KIND, id: item.id }, project_id, revision: String(item.revision) };
      });
    }),
    bindActionHandler(todoActions.placementRemove, (input, caller) => write(caller, store => ({ subject: input.subject, removed: input.subject.kind === TODO_BATCH_SUBJECT_KIND
      ? new TodoOrganizer(store).removeCarriedBatch(input.subject.id, input.revision) : store.removeCarried(input.subject.id, input.revision) }))),
    createTodoWorkEventsHandler(read, ports.now),
    ...createTodoOrganizeHandlers({ read, write, today: ports.today, complete: ports.complete, access: todoAccess, modelAvailability }),
    ...createTodoDateHandlers({ complete: ports.complete, modelAvailability, now: ports.now }),
    ...createTodoSearchHandlers(read),
  ];
}
