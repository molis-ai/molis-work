import { assertWorkEventWindow, defineWorkEventsAction, type ActionCallContext, type ActionHandlerBinding, type WorkEvent, type WorkEventCollection, type WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_PROJECT_PLUGIN_ID, TODO_SUBJECT_KIND, type TodoItem } from "./contract.js";
import { localDate } from "./dates.js";
import type { TodoAccess, TodoStore } from "./store.js";
import { fromRow, itemRows } from "./store-support.js";
import { todoFlags } from "./views.js";

/**
 * What Todo contributes to the mainline: reminders that are due, what is overdue, due or planned today, and follow-ups due.
 * All of it is still to do today, so it sits on today; the time shown is the reminder's, or when the todo was written down.
 */
export const todoWorkEventsAction = defineWorkEventsAction("todo.events", [TODO_SUBJECT_KIND], "待办事件", ["todo:read"], ["todo-changed"]);

const open = (item: TodoItem) => ({ kind: "item" as const, surface: TODO_PROJECT_PLUGIN_ID, id: item.id, title: item.title, label: uiText.text("todo.work-event.open") });
/** A due date with its time when it has one: a local wall time, shown in the person's own language. */
const dueText = (date: string, time: string | null | undefined) => time ? format.date(date + "T" + time, "datetime") : format.date(date, "date");

export function todoWorkEvents(store: TodoStore, access: TodoAccess, now: Date): WorkEvent[] {
  const today = localDate(now);
  const events: WorkEvent[] = [];
  const seen = new Set<string>();
  const facts = (item: TodoItem): Array<[string, string]> => [
    ...(item.due_date ? [[uiText.text("todo.work-event.fact-due"), dueText(item.due_date, item.due_time)] as [string, string]] : []),
    ...(item.planned_date ? [[uiText.text("todo.work-event.fact-planned"), format.date(item.planned_date, "date")] as [string, string]] : []),
  ];
  const push = (item: TodoItem, event: Omit<WorkEvent, "subject" | "category" | "title" | "content" | "facts" | "open">) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    events.push({ ...event, event_kind: "todo-changed", subject: { kind: TODO_SUBJECT_KIND, id: item.id }, category: "personal", title: item.title,
      content: item.notes || uiText.text("todo.work-event.no-notes"), facts: facts(item), open: open(item) });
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
  const active = itemRows(store.database().all(`SELECT * FROM todo_items WHERE status IN ('open','doing','waiting') AND archived_at IS NULL
    AND (due_date <= ? OR planned_date = ? OR (status = 'waiting' AND json_extract(waiting_json, '$.follow_up_on') <= ?))
    ORDER BY created_at`, [today, today, today])).map(fromRow);
  for (const item of active) {
    const flags = todoFlags(item, today);
    if (flags.includes("overdue")) push(item, { event_id: "todo-overdue:" + item.id, occurred_at: item.created_at, placement: "today",
      summary: uiText.text("todo.work-event.overdue", { date: { kind: "date", at: item.due_date!, style: "date" } }), needs_attention: true });
  }
  for (const item of active) {
    const flags = todoFlags(item, today);
    if (flags.includes("due_today")) push(item, { event_id: "todo-due:" + item.id, occurred_at: item.created_at, placement: "today",
      summary: item.status !== "waiting" ? uiText.text("todo.flag.due-today")
        : item.waiting?.who ? uiText.text("todo.work-event.due-today-waiting-on", { who: item.waiting.who }) : uiText.text("todo.work-event.due-today-waiting"), needs_attention: false });
    else if (item.status === "waiting" && item.waiting?.follow_up_on && item.waiting.follow_up_on <= today) push(item, { event_id: "todo-follow:" + item.id,
      occurred_at: item.created_at, placement: "today", needs_attention: false,
      summary: item.waiting.who ? uiText.text("todo.work-event.follow-up-with", { who: item.waiting.who }) : uiText.text("todo.work-event.follow-up") });
    else if (flags.includes("planned_today")) push(item, { event_id: "todo-planned:" + item.id, occurred_at: item.created_at, placement: "today",
      summary: uiText.text("todo.work-event.planned-today"), needs_attention: false });
  }
  return events;
}

export function createTodoWorkEventsHandler(read: <T>(run: (store: TodoStore) => T) => T, now: () => Date = () => new Date()): ActionHandlerBinding {
  return { ...todoWorkEventsAction, handle: (caller: ActionCallContext, value: unknown): WorkEventCollection => {
    const window = value as WorkEventWindow;
    assertWorkEventWindow(window);
    const access: TodoAccess = { actor: "other", actorId: caller.actor_id };
    return { source: { surface: TODO_PROJECT_PLUGIN_ID, title: uiText.text("todo.page.title"), icon: "list" }, events: read(store => todoWorkEvents(store, access, now())) };
  } };
}
