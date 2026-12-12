import type { TodoItem, TodoView } from "./contract.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { addDays, localDate } from "./dates.js";
import { cursorKey, finishPage, pageSize } from "./pagination.js";

/** Marks beside the status; none of them changes it. */
export type TodoFlag = "overdue" | "due_today" | "planned_past" | "planned_today" | "stale";

const ACTIVE = new Set(["open", "doing", "waiting"]);
const STALE_DAYS = 14;

export type ViewItem = Pick<TodoItem, "id" | "status" | "archived_at" | "important" | "due_date" | "planned_date" | "waiting" | "completed_at" | "updated_at" | "created_at">;
export type ListView = TodoView | "archived" | "search";
const isActive = (item: ViewItem) => ACTIVE.has(item.status) && item.archived_at === null;
const followUpDate = (item: ViewItem): string | null => item.status === "waiting" ? item.waiting?.follow_up_on ?? null : null;

export function todoFlags(item: TodoItem, today: string): TodoFlag[] {
  if (!isActive(item)) return [];
  const flags: TodoFlag[] = [];
  if (item.due_date !== null && item.due_date < today) flags.push("overdue");
  if (item.due_date === today) flags.push("due_today");
  if (item.planned_date !== null && item.planned_date < today) flags.push("planned_past");
  if (item.planned_date === today) flags.push("planned_today");
  if (localDate(new Date(item.updated_at)) < addDays(today, -STALE_DAYS)) flags.push("stale");
  return flags;
}

/** Whether an item answers the view's question. */
export function inView(item: ViewItem, view: ListView, today: string): boolean {
  switch (view) {
    case "archived": return item.archived_at !== null;
    case "search": return item.archived_at === null;
    case "today": {
      const followUp = followUpDate(item);
      return isActive(item) && (item.status === "doing"
        || (item.planned_date !== null && item.planned_date <= today)
        || (item.due_date !== null && item.due_date <= today)
        || (followUp !== null && followUp <= today));
    }
    case "waiting":
      return isActive(item) && item.status === "waiting";
    case "unscheduled":
      return isActive(item) && item.status === "open" && item.planned_date === null && item.due_date === null;
    case "upcoming":
      return isActive(item) && item.due_date !== null && item.due_date > today && item.due_date <= addDays(today, 7);
    case "all":
      return isActive(item);
    case "closed":
      return (item.status === "done" || item.status === "cancelled") && item.archived_at === null;
  }
}

const order = (value: string | null) => value ?? "9999-99-99";

/** The complete ordering travels in the cursor, so removing the last row read does not lose its successors. */
export function sortKey(view: ListView, item: ViewItem): string[] {
  if (view === "archived") return [item.archived_at!, item.created_at, item.id];
  if (view === "closed") return [item.completed_at ?? item.updated_at, item.created_at, item.id];
  if (view === "waiting") return [order(followUpDate(item)), item.updated_at, item.created_at, item.id];
  if (view === "search") return isActive(item) ? ["0", ...sortKey("all", item)] : ["1", ...sortKey("closed", item)];
  return [item.important ? "0" : "1", order(item.due_date), order(item.planned_date), order(followUpDate(item)), item.created_at, item.id];
}

function compareKeys(view: ListView, a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const newestFirst = (i === 0 && (view === "closed" || view === "archived")) || (i === 1 && view === "search" && a[0] === "1");
    const order = a[i]! < b[i]! ? -1 : 1;
    return newestFirst ? -order : order;
  }
  return 0;
}

export function selectView(items: readonly TodoItem[], view: TodoView, today: string): TodoItem[] {
  return items.filter(item => inView(item, view, today)).sort((a, b) => compareKeys(view, sortKey(view, a), sortKey(view, b)));
}

export function viewPage(items: readonly ViewItem[], view: ListView, today: string, request: PageRequest) {
  const cursor = cursorKey(request);
  const selected = items.filter(item => inView(item, view, today)).map(item => sortKey(view, item));
  const remaining = cursor ? selected.filter(key => compareKeys(view, key, cursor) > 0) : selected;
  remaining.sort((a, b) => compareKeys(view, a, b));
  return { ...finishPage(remaining, pageSize(request), key => key, key => key.at(-1)!), total: selected.length };
}

/** Counts behind the view list, so each view can say how much is in it. */
export function viewCounts(items: readonly ViewItem[], today: string): Record<TodoView, number> {
  const views: TodoView[] = ["today", "waiting", "unscheduled", "upcoming", "all", "closed"];
  return Object.fromEntries(views.map(view => [view, items.filter(item => inView(item, view, today)).length])) as Record<TodoView, number>;
}
