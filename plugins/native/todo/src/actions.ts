import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pageFields, pageOutput } from "./pagination.js";
import { deleteTopics, notifyingWrites } from "./refresh.js";
import { createActionDefinition, nullableSchema as nullable, objectSchema as object, arraySchema, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { FRAGMENT_ANY_OBJECT, PERSONAL_SPACE_PROJECT_ID, defineFragmentOffersAction, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type FragmentActionOffer, type FragmentOffersInput, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { TODO_SUBJECT_KIND, type TodoChange, type TodoItem, type TodoStatus, type TodoView } from "./contract.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isTodoDate, localDate } from "./dates.js";
import type { TodoAccess, TodoBatchChange, TodoCreateInput, TodoFields, TodoLinkInput, TodoStores } from "./store.js";
import { todoFlags, type TodoFlag } from "./views.js";
import { createTodoSearchHandlers, todoSearchActions } from "./search.js";
import { createTodoWorkEventsHandler, todoWorkEventsAction } from "./work-events.js";
import { createTodoOrganizeHandlers, todoOrganizeActions } from "./organize-actions.js";
import { createTodoDateHandlers, todoDateActions } from "./date-actions.js";
import { TodoOrganizer } from "./organize.js";
import { TODO_BATCH_SUBJECT_KIND } from "./batch-kind.js";
import { todoOnboardingActions } from "./onboarding-drafts.js";
import { todoErrors } from "./error.js";
import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";

const TODO_READ = ["todo:read"] as const;
const TODO_WRITE = ["todo:read", "todo:write"] as const;

const text = { type: "string" };
const id = { ...text, minLength: 1, maxLength: 200 };
const array = (items: unknown, extra: Record<string, unknown> = {}) => ({ ...arraySchema(items), ...extra });
const date = { ...text, pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const time = { ...text, pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" };
const instant = { ...text, minLength: 10, maxLength: 40 };
const revision = { type: "integer", minimum: 1 };
/** A choice each value of which has the name a person reads (cards show the name and send the value). */
const choices = (entries: readonly (readonly [string, string])[], title?: string) => ({ oneOf: entries.map(([value, name]) => ({ const: value, title: name })), ...(title ? { title } : {}) });
const status = choices([["open", "待处理"], ["doing", "进行中"], ["waiting", "等待他人"], ["done", "已完成"], ["cancelled", "已取消"]], "状态");
const view = choices([["today", "今天"], ["waiting", "等待中"], ["unscheduled", "未安排"], ["upcoming", "即将到期"], ["all", "全部进行中"], ["closed", "已完成或已取消"], ["search", "全部未归档待办"]], "视图");
const subject = object({ kind: { ...id, maxLength: 80 }, id });
const open = object({ surface: { ...text, pattern: "^[a-z0-9_-]{1,40}$" }, id });
const waiting = object({ who: text, what: text, follow_up_on: nullable(date) });
const sourceKind = choices([["manual", "手动"], ["material", "材料"], ["assistant", "助理"], ["onboarding", "开始使用时"], ["inbox", "Inbox"], ["lingguang", "灵光"]], "来源种类");
const source = object({ source_id: id, kind: sourceKind, title: text, excerpt: text, reason: text, subject: nullable(subject), open: nullable(open), added_at: text });
const linkKind = choices([["goal", "Goal"], ["material", "材料"], ["todo", "另一件待办"], ["outcome", "产出"], ["work", "助理工作"]], "关联的种类");
const relation = choices([["blocked_by", "要等它先完成"], ["blocks", "它在等这件"], ["split_from", "拆分自"], ["merged", "合并自"], ["related", "相关"]], "关系");
const outcome = choices([["draft", "草稿"], ["done", "已完成的动作"]], "产出状态");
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

/** Editable fields as an agent, a workflow or the page may send them; `important` stays the person's own. */
const fieldInput = {
  title: { ...text, minLength: 1, title: "要做什么" },
  notes: { ...text, title: "说明" },
  // The standard formats let a card offer a date or a date-and-time picker; the page already sends these exact forms.
  due_date: { ...nullable({ ...date, format: "date" }), title: "截止日期（YYYY-MM-DD）" },
  due_time: { ...nullable(time), title: "截止时间（HH:MM）" },
  planned_date: { ...nullable({ ...date, format: "date" }), title: "计划处理日期（YYYY-MM-DD）" },
  remind_at: { ...nullable({ ...instant, format: "date-time" }), title: "提醒时间（带时区）" },
  important: { type: "boolean", title: "重要（只能由本人设置）" },
  waiting: { ...nullable(waiting), title: "在等谁、等什么、何时跟进" },
};
const sourceInput = object({ kind: sourceKind, title: text, excerpt: text, reason: text,
  subject: nullable(subject), open: nullable(open) }, ["kind", "title"]);
const linkInput = object({ kind: linkKind, subject, title: text, relation: nullable(relation), outcome: nullable(outcome), open: nullable(open) }, ["kind", "subject", "title"]);
const batchChange = {
  oneOf: [
    object({ status }), object({ planned_date: nullable(date) }), object({ due_date: nullable(date) }),
    object({ shift_days: { type: "integer", minimum: -366, maximum: 366 } }), object({ archive: { type: "boolean" } }),
  ],
};

export interface TodoListItem extends TodoItem { readonly flags: TodoFlag[] }
export interface TodoListResult extends Page<TodoListItem> {
  readonly total: number;
  readonly today: string;
  readonly counts: Record<TodoView, number>;
}
type ListInput = PageRequest & { view?: TodoView | "search"; query?: string; archived?: boolean; today?: string };
type Identity = { id: string };
/** What the caller read before editing: title and notes written from an older reading merge with what changed since (roadmap item 75). */
type UpdateIdentity = Identity & { read_revision?: number; read_title?: string; read_notes?: string };

function define<I, O>(name: string, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema,
  extra: Partial<ActionDefinition["action"]> = {}): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`todo.${name}`, operation, { title, description, scope: "project",
    audiences: ["user", "agent", "workflow", "mcp"], permissions: [...(operation === "query" ? TODO_READ : TODO_WRITE)], subject_kinds: [TODO_SUBJECT_KIND],
    input_schema: input, output_schema: output, ...extra });
}
const resultSubject = { id: "item.id", revision: "item.revision" };
/** Where a save names its target and the revision it read (roadmap item 75): what an evaluation checks the write against. */
const readSubject = { id: "id", expected_revision: "read_revision" };
/** How a change is taken back: the revert command, fed from this change's own output (D08: runs when asked, then 撤销). */
const undoChange = { capability_id: "todo.changes.revert", input: { change_id: "change_id" } };

/**
 * 「记成待办」 for what the person has in hand (context-program §3.3, quick-create §7): a creation entry on `todo.items.create`.
 * The offers query below computes its whole input from the selection without a model; it shows nothing on the bar by itself.
 */
const TODO_INTAKE = { intake_id: "todo", item_kind: TODO_SUBJECT_KIND, title: "待办", verb: "记成待办", material_field: "notes",
  describe: "一件要推进的事：有人去做，可能有日期或在等谁；不是一个想法，也不是要留存的资料",
  examples: ["下周三前把方案发给 Lee", "跟进报销进度", "约设计评审"], prepare: { capability_id: "todo.fragment.offers" } } as const;

/** Placement can carry a batch or a todo and can be replayed. Its writer supplies the affected subjects after commit. */
function onCommit<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: [] } };
}

export const todoActions = {
  list: define<ListInput, TodoListResult>("items.list", "列出待办", "按视图读取这里（个人空间或这个项目）的待办：today 今天要做、waiting 在等别人、unscheduled 没安排、upcoming 7 天内截止、all 全部进行中、closed 已完成或已取消、search 同时查进行中与已关闭。按 next_cursor 继续读取", "query",
    object({ ...pageFields, view, query: text, archived: { type: "boolean" }, today: date }, []),
    object({ today: date, ...pageOutput(listed).properties, total: { type: "integer" }, counts: object(Object.fromEntries(["today", "waiting", "unscheduled", "upcoming", "all", "closed"].map(key => [key, { type: "integer", minimum: 0 }]))) })),
  get: define<Identity & PageRequest, { item: TodoItem; flags: TodoFlag[]; history: Page<TodoChange>; backlinks: { item_id: string; title: string; relation: string | null }[] }>("items.get", "读取待办", "读取一件待办的全部内容、提示标记、可翻页的修改记录，以及关联到它的其他待办", "query",
    object({ id, ...pageFields }, ["id"]), object({ item, flags: array(flag), history: object({ ...pageOutput(change).properties, total: { type: "integer" } }), backlinks: array(object({ item_id: id, title: text, relation: nullable(relation) })) })),
  create: define<TodoCreateInput & { status?: TodoStatus }, { item: TodoItem; change_id: string; replayed: boolean }>("items.create", "新建待办", "记下一件要推进的事。日期只写原文或用户明确给出的，不猜；request_id 用于同一次请求的恢复，重试不会重复创建", "local_write",
    object({ ...fieldInput, status: { ...status, title: "状态" }, sources: { ...array(sourceInput), maxItems: 20, title: "来源与形成原因" }, request_id: { ...id, title: "请求号" } }, ["title"]),
    object({ item, change_id: id, replayed: { type: "boolean" } }), { invalidates: [], result_subject: resultSubject, result_view: { summary: "已加入待办", title_pointer: "/item/title" }, undo: undoChange, intake: TODO_INTAKE }),
  update: define<TodoFields & UpdateIdentity, { item: TodoItem; change_id: string | null }>("items.update", "修改待办", "只改给出的字段，落在待办此刻的内容上；改错了可用 changes.revert 撤回。改已有内容时带上读到的 revision（read_revision）与当时的标题和备注（read_title、read_notes）。读过之后别处也改了时按行合并：只一边改的行取那一边；两边改的是同一处且改得不同，留你的，紧跟着放另一处改的那几行并在 notes_marks 标出；标题两边改得不同时留你的，另一处的放在 other_title，下次改标题时清掉。不带 read_notes 时以两边共有的行为准，别处删掉的行可能回来。不带 read_revision 视为有意整段替换，照写不合并。其他字段照给出的写", "local_write",
    object({ id, read_revision: revision, read_title: text, read_notes: text, ...fieldInput }, ["id"]), changed, { invalidates: [], result_subject: resultSubject, input_subject: readSubject, result_view: { summary: "已修改待办", title_pointer: "/item/title" }, undo: undoChange }),
  status: define<Identity & { status: TodoStatus }, { item: TodoItem; change_id: string | null }>("items.status", "改待办状态", "改为待处理、进行中、等待他人、已完成或已取消。只在用户明确要求改状态时调用：“推进”“跟进”“帮我做”不等于改状态，需要时先提议、由用户决定；只在用户确认这件事做完时才标为已完成", "local_write",
    object({ id, status }, ["id", "status"]), changed, { invalidates: [], result_subject: resultSubject, result_view: { summary: "已改状态", title_pointer: "/item/title" }, undo: undoChange }),
  archive: define<Identity & { archived: boolean }, { item: TodoItem; change_id: string | null }>("items.archive", "归档或取回待办", "把已完成或已取消的待办收起，或取回；不改变状态", "local_write",
    object({ id, archived: { type: "boolean" } }, ["id", "archived"]), changed, { invalidates: [], result_subject: resultSubject, undo: undoChange }),
  remove: define<Identity, { deleted: true; id: string }>("items.delete", "删除待办", "永久删除一件待办及其修改记录，不能撤销", "destructive",
    object({ id }, ["id"]), object({ deleted: { const: true }, id }), { invalidates: deleteTopics }),
  batch: define<{ ids: string[]; change: TodoBatchChange }, { items: TodoItem[]; changed_count: number; batch_id: string | null }>("items.batch", "批量处理待办", "对选中的几件待办做同一处理（改状态、改计划或截止日期、推后几天、归档），全部成功或全部不改；只统计实际改动，有改动才返回可一起撤销的 batch_id", "local_write",
    object({ ids: { ...array(id), minItems: 1, uniqueItems: true }, change: batchChange }, ["ids", "change"]),
    object({ items: array(item), changed_count: { type: "integer", minimum: 0 }, batch_id: nullable(id) }), { invalidates: [], undo: { capability_id: "todo.changes.revert", input: { batch_id: "batch_id" } } }),
  revert: define<{ change_id?: string; batch_id?: string }, { items: TodoItem[]; removed_ids: string[] }>("changes.revert", "撤销待办修改", "撤销一次修改或一整批修改；之后又被改过就拒绝。撤销新建会去掉那件待办", "local_write",
    { ...object({ change_id: id, batch_id: id }, []), oneOf: [{ required: ["change_id"] }, { required: ["batch_id"] }] }, object({ items: array(item), removed_ids: array(id) }), { invalidates: [] }),
  link: define<Identity & { add?: TodoLinkInput; remove_link_id?: string }, { item: TodoItem; change_id: string }>("items.link", "关联到待办", "给待办加上或去掉一项关联：Goal、材料、另一件待办（依赖、拆分、合并、相关）、成果（草稿或已完成的动作）、助理工作", "local_write",
    { ...object({ id, add: linkInput, remove_link_id: id }, ["id"]), oneOf: [{ required: ["add"] }, { required: ["remove_link_id"] }] }, object({ item, change_id: id }),
    { invalidates: [], result_subject: resultSubject, undo: undoChange }),
  dueReminders: define<PageRequest, Page<{ item: TodoItem; late: boolean }>>("reminders.due", "到了时间的提醒", "列出已到提醒时间、还没点“知道了”、事情还没做完的待办，多早以前到时的都在。late 表示是在没人看时错过的", "query",
    object(pageFields, []), pageOutput(object({ item, late: { type: "boolean" } }))),
  acknowledgeReminder: define<{ id: string; remind_at: string }, { item: TodoItem }>("reminders.acknowledge", "知道了", "这次提醒不再显示；不改变待办本身，也不改提醒时间", "local_write",
    object({ id, remind_at: { ...instant, format: "date-time" } }), object({ item }), { invalidates: [], result_subject: resultSubject }),
  /**
   * Where a todo lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a todo across (export
   * here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  // A todo, and an organizing batch (onboarding's drafts move with the new project, batch 108).
  placementExport: defineObjectExportAction("todo.placement.export", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_READ),
  placementPut: onCommit(defineObjectPutAction("todo.placement.put", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_WRITE)),
  placementRemove: onCommit(defineObjectRemoveAction("todo.placement.remove", [TODO_SUBJECT_KIND, TODO_BATCH_SUBJECT_KIND], "待办", TODO_WRITE)),
  workEvents: todoWorkEventsAction,
  searchEntries: todoSearchActions.entries,
  subject: todoSearchActions.subject,
  composerPick: todoSearchActions.pick,
  fragmentOffers: defineFragmentOffersAction("todo.fragment.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以记成待办", [...TODO_READ], []),
};
export const TODO_ACTIONS: readonly ActionDefinition[] = [...Object.values(todoActions), ...Object.values(todoOrganizeActions), ...Object.values(todoOnboardingActions), ...Object.values(todoDateActions)];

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
  const text = input.fragment.targets.map(target => target.text.trim()).filter(Boolean).join("\n");
  if (!text) return [];
  // The title is the whole first line, never a cut of it; the page shortens it for display only. The full text goes to the notes.
  const title = (text.split("\n")[0] ?? text).trim() || text;
  const { object } = input.fragment;
  // The todo is made where the call is (the partition the fragment's page is in): the library is that partition's.
  return [{ offer_id: "todo", title: "记成待办", action: { capability_id: "todo.items.create" }, input: {
    title, ...(text !== title ? { notes: text } : {}), request_id: cutHead(input.request_id, 160),
    sources: [{ kind: "material", title: object.title || "选中的内容", excerpt: text, reason: "从选中的内容记成待办",
      subject: { kind: object.kind, id: object.id }, open: null }] },
    // Only the offer's one-line summary is shortened; the input above carries the whole text, editable before saving.
    summary: `记一条待办：「${previewSnippet(title, 80)}」（记下它出自${object.title ? `「${object.title}」` : "选中的内容"}）`, editable: ["title", "notes", "due_date"] }];
}
export const TODO_ACTION_PERMISSIONS = [...new Set(TODO_ACTIONS.flatMap(definition => definition.action.permissions))];

export interface TodoActionPorts extends TodoStores {
  ui?: Pick<PluginUiClient, "invalidate">;
  /** Today in the person's time zone; tests pin it. */
  today?(): string;
  /** The current instant, for reminders; tests pin it. */
  now?(): Date;
  /** The Host's text model for organizing and reading quick-entry dates; absent when none is configured. */
  completeText?(prompt: InstructedPrompt, options: Pick<import("@molis-ai/molis-work-contracts/platform/plugin").PluginModelRequest, "signal" | "text_materials">): Promise<string>;
  modelAvailability?(): ActionAvailability;
}

/** Who is asking, as far as a todo is concerned: the person, the Assistant for them, or another caller. */
export function todoAccess(caller: Pick<ActionCallContext, "audience" | "actor_id">): TodoAccess {
  return { actor: caller.audience === "user" ? "user" : caller.audience === "agent" ? "assistant" : "other", actorId: caller.actor_id };
}

export function createTodoActionHandlers(ports: TodoActionPorts): ActionHandlerBinding[] {
  const today = (value?: string) => value && isTodoDate(value) ? value : ports.today?.() ?? localDate();
  const bind = <I, O>(definition: ActionDefinition<I, O>, handle: (input: I, caller: ActionExecutionContext) => O | Promise<O>): ActionHandlerBinding => ({
    capability_id: definition.capability_id, handle: (caller, input) => handle(input as I, caller),
  });
  const { read } = ports;
  const write = notifyingWrites(ports, ports.ui);
  const deleteItem = notifyingWrites(ports, ports.ui, deleteTopics);
  const modelAvailability = (): ActionAvailability => ports.modelAvailability?.() ?? (ports.completeText ? { available: true } : { available: false, code: "actions.connection_required", reason: "请先配置可用的文字模型" });
  return [
    bind(todoActions.list, (input, caller) => read(store => {
      const access = todoAccess(caller);
      const day = today(input.today);
      const page = store.listPage(access, input.archived ? "archived" : input.view ?? "today", input.query ?? "", day, input);
      return { ...page, today: day, items: page.items.map(entry => ({ ...entry, flags: todoFlags(entry, day) })) };
    })),
    bind(todoActions.get, (input, caller) => read(store => {
      const access = todoAccess(caller);
      const entry = store.get(input.id, access);
      return { item: entry, flags: todoFlags(entry, today()), history: store.history(input.id, access, input),
        backlinks: store.backlinks(input.id, access).map(({ item: other, link: back }) => ({ item_id: other.id, title: other.title, relation: back.relation })) };
    })),
    bind(todoActions.fragmentOffers, input => ({ offers: prepareTodoFragmentOffers(input) })),
    bind(todoActions.create, (input, caller) => write(caller, store => store.create(input, todoAccess(caller)))),
    bind(todoActions.update, (input, caller) => write(caller, store => {
      const { id: target, read_revision, read_title, read_notes, ...patch } = input;
      return store.update(target, patch, todoAccess(caller), null, read_revision === undefined ? undefined : { revision: read_revision, title: read_title, notes: read_notes });
    })),
    bind(todoActions.status, (input, caller) => write(caller, store => store.setStatus(input.id, input.status, todoAccess(caller)))),
    bind(todoActions.archive, (input, caller) => write(caller, store => store.setArchived(input.id, input.archived, todoAccess(caller)))),
    bind(todoActions.remove, (input, caller) => deleteItem(caller, store => {
      store.delete(input.id, todoAccess(caller));
      return { deleted: true as const, id: input.id };
    })),
    bind(todoActions.batch, (input, caller) => write(caller, store => store.batch(input.ids, input.change, todoAccess(caller)))),
    bind(todoActions.revert, (input, caller) => write(caller, store => store.revert(input, todoAccess(caller)))),
    bind(todoActions.link, (input, caller) => write(caller, store => store.link(input.id, { add: input.add, remove_link_id: input.remove_link_id }, todoAccess(caller)))),
    bind(todoActions.dueReminders, (input, caller) => read(store => store.dueReminders(todoAccess(caller), ports.now?.(), input))),
    bind(todoActions.acknowledgeReminder, (input, caller) => write(caller, store => ({ item: store.acknowledgeReminder(input.id, input.remind_at, todoAccess(caller)) }))),
    bind(todoActions.placementExport, input => read(store => input.subject.kind === TODO_BATCH_SUBJECT_KIND
      ? new TodoOrganizer(store).exportBatch(input.subject.id) : store.exportRecord(input.subject.id))),
    bind(todoActions.placementPut, (input, caller) => {
      if (input.kind !== TODO_SUBJECT_KIND && input.kind !== TODO_BATCH_SUBJECT_KIND) throw todoErrors.invalid("这里只能放待办");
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
    bind(todoActions.placementRemove, (input, caller) => write(caller, store => ({ subject: input.subject, removed: input.subject.kind === TODO_BATCH_SUBJECT_KIND
      ? new TodoOrganizer(store).removeCarriedBatch(input.subject.id, input.revision) : store.removeCarried(input.subject.id, input.revision) }))),
    createTodoWorkEventsHandler(read, ports.now),
    ...createTodoOrganizeHandlers({ read, write, today: ports.today, completeText: ports.completeText, access: todoAccess, modelAvailability }),
    ...createTodoDateHandlers({ completeText: ports.completeText, modelAvailability, now: ports.now }),
    ...createTodoSearchHandlers(read),
  ];
}
