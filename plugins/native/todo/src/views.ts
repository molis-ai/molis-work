import type { TodoItem, TodoView, TodoWaitingPerson } from "./contract.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { addDays, cursorKey, finishPage, localDate, pageSize } from "./action-schema.js";
import { waitingPeople } from "./waiting.js";

/** Marks beside the status; none of them changes it. */
export type TodoFlag = "overdue" | "due_today" | "planned_past" | "planned_today" | "stale";

const ACTIVE = new Set(["open", "doing", "waiting"]);
const STALE_DAYS = 14;

export type ViewItem = Pick<TodoItem, "id" | "status" | "archived_at" | "important" | "due_date" | "planned_date" | "waiting" | "completed_at" | "updated_at" | "created_at">;
export type ListView = TodoView | "archived" | "search";
const isActive = (item: ViewItem) => ACTIVE.has(item.status) && item.archived_at === null;
const followUpDate = (item: ViewItem): string | null => item.status === "waiting" ? item.waiting?.follow_up_on ?? null : null;

export function todoFlags(item: ViewItem, today: string): TodoFlag[] {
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

/**
 * The complete ordering travels in the cursor, so removing the last row read does not lose its successors. This is the order of what the person
 * does themself; what they wait on comes after it in `all`, person by person, as in the waiting view (`waitingKeys`).
 */
export function sortKey(view: Exclude<ListView, "waiting">, item: ViewItem): string[] {
  if (view === "archived") return [item.archived_at!, item.created_at, item.id];
  if (view === "closed") return [item.completed_at ?? item.updated_at, item.created_at, item.id];
  if (view === "all") return ["0", item.important ? "0" : "1", order(item.due_date), order(item.planned_date), item.created_at, item.id];
  if (view === "search") return isActive(item) ? ["0", ...sortKey("all", item)] : ["1", ...sortKey("closed", item)];
  return [item.important ? "0" : "1", order(item.due_date), order(item.planned_date), order(followUpDate(item)), item.created_at, item.id];
}

export function compareKeys(view: ListView, a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const newestFirst = (i === 0 && (view === "closed" || view === "archived")) || (i === 1 && view === "search" && a[0] === "1");
    const order = a[i]! < b[i]! ? -1 : 1;
    return newestFirst ? -order : order;
  }
  return 0;
}

/** Each person's things together, whoever has been waited on longest first and their oldest first. */
export function waitingKeys(waiting: readonly ViewItem[]): (item: ViewItem) => { key: string[]; person: TodoWaitingPerson } {
  const people = waitingPeople(waiting);
  return item => {
    const person = people.personOf(item);
    return { key: ["1", order(person.since), person.key, order(item.waiting?.since ?? null), item.created_at, item.id], person };
  };
}

export function selectView(items: readonly TodoItem[], view: TodoView, today: string): TodoItem[] {
  const page = viewPage(items, view, today, { page_size: Math.max(1, items.length) }), byId = new Map(items.map(item => [item.id, item]));
  return page.items.map(id => byId.get(id)!);
}

/**
 * One page of a view. Where people are waited on (the waiting view, and the end of `all`) it also says whose each row is; `person` asks for one
 * of them only.
 */
export function viewPage(items: readonly ViewItem[], view: ListView, today: string, request: PageRequest, person?: string) {
  const cursor = cursorKey(request), found = items.filter(item => inView(item, view, today));
  const byPerson = view === "waiting" || view === "all" ? waitingKeys(found.filter(item => item.status === "waiting")) : null, of = new Map<string, TodoWaitingPerson>();
  const keyOf = (item: ViewItem): string[] => {
    if (view === "waiting" || (view === "all" && item.status === "waiting")) {
      const { key, person: who } = byPerson!(item);
      of.set(item.id, who);
      return key;
    }
    return sortKey(view, item);
  };
  let selected = found.map(keyOf);
  if (person !== undefined) selected = selected.filter(key => of.get(key.at(-1)!)?.key === person);
  const remaining = cursor ? selected.filter(key => compareKeys(view, key, cursor) > 0) : selected;
  remaining.sort((a, b) => compareKeys(view, a, b));
  const page = finishPage(remaining, pageSize(request), key => key, key => key.at(-1)!);
  return { ...page, total: selected.length, persons: page.items.map(id => of.get(id) ?? null) };
}

/**
 * The to-dos to put before a person who is not on this page: today's with the overdue first, as the page groups them, then what is due
 * within a week, then what has no date yet, each in its view's own order. The undated ones close the list so that a person who sets no
 * dates sees their to-dos too, and so that dating one does not make the others vanish. What none of these views holds stays off.
 */
export function homeItems(items: readonly ViewItem[], today: string, limit: number): string[] {
  const first = (rows: readonly ViewItem[], view: TodoView) => viewPage(rows, view, today, { page_size: limit }).items;
  const overdue = items.filter(item => todoFlags(item, today).includes("overdue"));
  return [...new Set([...first(overdue, "today"), ...first(items, "today"), ...first(items, "upcoming"), ...first(items, "unscheduled")])].slice(0, limit);
}

/** Counts behind the view list, so each view can say how much is in it. */
export function viewCounts(items: readonly ViewItem[], today: string): Record<TodoView, number> {
  const views: TodoView[] = ["today", "waiting", "unscheduled", "upcoming", "all", "closed"];
  return Object.fromEntries(views.map(view => [view, items.filter(item => inView(item, view, today)).length])) as Record<TodoView, number>;
}
