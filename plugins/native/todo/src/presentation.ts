import { bindActionHandler, defineItemCompleteAction, defineItemCreateAction, WORK_ITEM_CREATE_OUTPUT_SCHEMA, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { PRESENTATION_VALUES_INPUT_SCHEMA, bindPresentationValuesHandler, definePresentationOverviewAction, definePresentationValuesAction, type PresentationDeclaration, type PresentationOverview } from "@molis-ai/molis-work-contracts/platform/presentation";
import { bindPresentationOverviewHandler } from "@molis-ai/molis-work-plugin-sdk";
import { TODO_SUBJECT_KIND } from "./contract.js";
import type { TodoStores } from "./store.js";
import { homeItems, todoFlags, viewCounts, type ViewItem } from "./views.js";

const reader = definePresentationValuesAction("todo.presentation.values", [TODO_SUBJECT_KIND], "待办显示字段", ["todo:read"]);
/** One read answers for at most 50 to-dos, which is what the platform asks for at a time. */
const values: typeof reader = { ...reader, action: { ...reader.action, input_schema: { ...PRESENTATION_VALUES_INPUT_SCHEMA, properties: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties,
  subjects: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties.subjects, maxItems: 50 } } } } };
const overview = definePresentationOverviewAction("todo.presentation.overview", "待办首页概况", ["todo:read"]);
/** 「建成待办」 and 「完成」 on the line of matters. Written rows announce themselves, so neither names a topic to refresh. */
/** Its answer names the change it made as well, by which it is undone; none where nothing changed. */
const undoable = <I, O>(made: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...made, action: { ...made.action, undo: { capability_id: "todo.changes.revert", input: { change_id: "change_id" } },
  output_schema: { ...WORK_ITEM_CREATE_OUTPUT_SCHEMA, properties: { ...WORK_ITEM_CREATE_OUTPUT_SCHEMA.properties, change_id: { type: ["string", "null"] } } } } });
const itemCreate = undoable(defineItemCreateAction("todo.work-item.create", { kind: TODO_SUBJECT_KIND, title: "创建待办", date: "optional", permissions: ["todo:write"],
  description: "Creates a to-do with this title for a work item, due on date when the person named a day. Retrying the same request creates no second to-do." }));
const itemComplete = undoable(defineItemCompleteAction("todo.work-item.complete", { kind: TODO_SUBJECT_KIND, title: "完成待办", permissions: ["todo:write"],
  description: "Marks a to-do done, or open again with completed false. Use only when the person says it is done." }));
export const todoPresentationActions = { presentation: values, overview, itemCreate, itemComplete };

const DISPLAY_FIELDS = ["title", "status", "due_at"] as const;
/**
 * How a to-do shows outside its own page, with the page's own rings and state words. When it last changed is not a field: a row draws that time
 * beside the title, where it would read as the time the to-do is due.
 */
export const todoPresentation = {
  objects: [{
    kind: TODO_SUBJECT_KIND,
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "due_at", role: "due_at" }],
    status: { field: "status", map: { open: { ring: "idle", label: { key: "todo.status.open" } }, doing: { ring: "running", label: { key: "todo.status.doing" } },
      waiting: { ring: "waiting", label: { key: "todo.status.waiting" } }, done: { ring: "done", label: { key: "todo.status.done" } },
      cancelled: { ring: "cancelled", label: { key: "todo.status.cancelled" } } } },
    forms: { chip: { fields: ["title"] }, row: { fields: DISPLAY_FIELDS }, card: { fields: DISPLAY_FIELDS } },
    text: { lines: DISPLAY_FIELDS },
    item: { create: itemCreate.capability_id, date: "optional", complete: itemComplete.capability_id },
  }],
  overview: { capability_id: overview.capability_id },
} as const satisfies PresentationDeclaration;

/** The counts are the page's own view counts, so the home and the page say the same numbers. */
function summaryOf(active: readonly ViewItem[], today: string): PresentationOverview["summary"] {
  const counts = viewCounts(active, today), number = (name: string, value: number) => ({ name, kind: "number" as const, number: value });
  if (counts.today || counts.upcoming) return { key: "todo.presentation.summary", args: [number("today", counts.today),
    number("overdue", active.filter(item => todoFlags(item, today).includes("overdue")).length), number("upcoming", counts.upcoming)] };
  return counts.unscheduled ? { key: "todo.summary.unscheduled", args: [number("count", counts.unscheduled)] } : { key: "todo.empty.today-title" };
}

/** What the line of matters may do to a to-do, through the store's own rules. */
export interface TodoWorkItemWrites {
  create(input: { title: string; request_id: string; due_date?: string }, caller: ActionExecutionContext): Promise<{ id: string; change_id: string }>;
  markDone(id: string, done: boolean, caller: ActionExecutionContext): Promise<string | null>;
}

export function createTodoPresentationHandlers(read: TodoStores["read"], today: () => string, writes: TodoWorkItemWrites): ActionHandlerBinding[] {
  return [
    bindActionHandler(itemCreate, async ({ name, request_id, date }, caller) => {
      const { id, change_id } = await writes.create({ title: name, request_id, ...(date ? { due_date: date } : {}) }, caller);
      return { subject: { kind: TODO_SUBJECT_KIND, id }, change_id };
    }),
    bindActionHandler(itemComplete, async ({ subject, completed }, caller) => ({ subject, change_id: await writes.markDone(subject.id, completed, caller) })),
    bindPresentationValuesHandler(values, input => read(store => {
      const rows = store.shown(input.subjects.filter(subject => subject.kind === TODO_SUBJECT_KIND).map(subject => subject.id));
      return { items: input.subjects.map(subject => {
        const row = subject.kind === TODO_SUBJECT_KIND ? rows.get(subject.id) : undefined;
        if (!row) return { subject, revision: "0", state: "deleted" };
        const { title, status, due_date, due_time } = row;
        return { subject, revision: String(row.revision), state: "ok",
          values: { title, status, ...(due_date ? { due_at: due_time ? `${due_date}T${due_time}` : due_date } : {}) } };
      }) };
    })),
    // Todo has nothing that starts from empty input: a new to-do needs its title.
    bindPresentationOverviewHandler(overview, 50, () => read(store => {
      const active = store.active(), day = today();
      return { summary: summaryOf(active, day), subjects: homeItems(active, day).map(id => ({ kind: TODO_SUBJECT_KIND, id })), start: [] };
    })),
  ];
}
