import { iconSvg, make } from "./dom.js";
import type { TodoFlag, TodoPage, TodoRow } from "./types.js";

const uiText = globalThis.t;

export interface Group { readonly key: string; readonly title: string; readonly items: readonly TodoRow[] }

/** The summary over the list: what the view holds, in the person's terms. */
export function summaryText(page: TodoPage): string {
  const { state } = page;
  const { items, view, query, today } = state;
  if (query) return uiText.text("todo.summary.found", { count: items.length });
  if (!items.length) return "";
  if (view === "today") {
    const overdue = items.filter((item) => item.flags.includes("overdue")).length;
    const dueToday = items.filter((item) => item.flags.includes("due_today"));
    const waitingDue = dueToday.filter((item) => item.status === "waiting").length;
    const parts: string[] = [];
    if (overdue) parts.push(uiText.text("todo.summary.overdue", { count: overdue }));
    if (dueToday.length) parts.push(waitingDue ? uiText.text("todo.summary.due-today-waiting", { count: dueToday.length, waiting: waitingDue }) : uiText.text("todo.summary.due-today", { count: dueToday.length }));
    const rest = items.length - overdue - dueToday.length;
    if (rest > 0) parts.push(uiText.text("todo.summary.planned-or-doing", { count: rest }));
    return parts.join("\n");
  }
  if (view === "waiting") {
    const due = items.filter((item) => item.waiting && item.waiting.follow_up_on && item.waiting.follow_up_on <= today).length;
    return due ? uiText.text("todo.summary.waiting-follow-up", { count: items.length, due }) : uiText.text("todo.summary.waiting", { count: items.length });
  }
  if (view === "unscheduled") return uiText.text("todo.summary.unscheduled", { count: items.length });
  if (view === "upcoming") return uiText.text("todo.summary.upcoming", { count: items.length });
  return "";
}

/** How a view sorts its todos into folds; a view with one list has a single untitled group. */
export function groupsFor(page: TodoPage): Group[] {
  const { state } = page;
  const { items, view, query } = state;
  if (query || view === "waiting" || view === "unscheduled" || view === "closed" || view === "all") return [{ key: "all", title: "", items }];
  if (view === "today") {
    const overdue = items.filter((item) => item.flags.includes("overdue"));
    const replan = items.filter((item) => !item.flags.includes("overdue") && item.flags.includes("planned_past"));
    const rest = items.filter((item) => !overdue.includes(item) && !replan.includes(item));
    return [{ key: "overdue", title: uiText.text("todo.flag.overdue"), items: overdue }, { key: "replan", title: uiText.text("todo.group.replan"), items: replan }, { key: "today", title: uiText.text("todo.date.today"), items: rest }]
      .filter((group) => group.items.length);
  }
  if (view === "upcoming") {
    const byDay = new Map<string, TodoRow[]>();
    for (const item of items) {
      const day = item.due_date ?? "";
      const group = byDay.get(day);
      if (group) group.push(item); else byDay.set(day, [item]);
    }
    return [...byDay.entries()].map(([key, group]) => ({ key, title: page.dayLabel(key), items: group }));
  }
  return [{ key: "all", title: "", items }];
}

function metaFor(page: TodoPage, item: TodoRow): [string, string][] {
  const { state } = page;
  const meta: [string, string][] = [];
  // In 即将到期 the group heading already names the day, so the row keeps only the hour.
  if (item.due_date && state.view === "upcoming" && !state.query) {
    if (item.due_time) meta.push(["due", uiText.text("todo.quick.due", { date: item.due_time })]);
  } else if (item.due_date) meta.push(["due", uiText.text("todo.quick.due", { date: page.dayLabel(item.due_date) + (item.due_time ? ` ${item.due_time}` : "") })]);
  if (item.planned_date && state.view !== "upcoming") meta.push(["planned", uiText.text("todo.quick.planned", { date: page.dayLabel(item.planned_date) })]);
  if (item.status === "waiting") {
    const waiting = item.waiting?.who ? uiText.text("todo.review.waiting-who", { who: item.waiting.who }) : uiText.text("todo.meta.waiting");
    meta.push(["waiting", item.waiting?.follow_up_on ? uiText.text("todo.meta.follow-up", { waiting, day: page.dayLabel(item.waiting.follow_up_on) }) : waiting]);
  }
  if (item.remind_at && item.status !== "done" && item.status !== "cancelled") meta.push(["remind", uiText.text("todo.quick.remind-at", { date: page.timeLabel(item.remind_at) })]);
  return meta;
}

/**
 * One todo as an option of the list (a multi-select listbox): the pick mark and the done button sit inside it. The row itself
 * takes the keyboard (Enter opens, Space picks); the done button is reached with → from the row (select.ts).
 * `group` is the fold the row sits in: a fact its heading already says is not said again on the row.
 */
export function renderRow(page: TodoPage, item: TodoRow, group = ""): HTMLElement {
  const { state } = page;
  const closed = item.status === "done" || item.status === "cancelled";
  const picked = state.picked.has(item.id);
  const row = make("div", `mw-stage-item todo-row${state.selected && state.selected.id === item.id ? " is-selected" : ""}`);
  row.dataset.todoRow = item.id;
  row.dataset.todoId = item.id;
  row.dataset.todoStatus = item.status;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(picked));
  if (state.selected && state.selected.id === item.id) row.setAttribute("aria-current", "true");
  row.tabIndex = -1;
  // Done, cancelled and archived rows step back; their buttons keep full strength (DESIGN.md「Rows at rest」).
  if (closed || item.archived_at) row.setAttribute("data-dimmed", "");
  const pick = make("input", "mw-check todo-pick");
  pick.type = "checkbox";
  pick.tabIndex = -1;
  pick.dataset.todoPick = item.id;
  pick.checked = picked;
  // The row says whether it is picked (aria-selected); the box is its mouse target, so it is not read twice.
  pick.setAttribute("aria-hidden", "true");
  const done = make("button", `todo-done${item.status === "done" ? " is-done" : ""}`);
  done.type = "button";
  done.tabIndex = -1;
  done.dataset.todoDone = item.id;
  done.setAttribute("aria-label", uiText.text(item.status === "done" ? "todo.row.reopen" : "todo.row.complete", { title: item.title }));
  done.innerHTML = iconSvg(item.status === "done" ? "check" : "circle");
  const entry = make("span", "mw-stage-entry directory-list-row todo-entry");
  const title = make("strong", "todo-title", item.title);
  title.title = item.title;
  const line = make("span", "todo-meta");
  for (const [kind, text] of metaFor(page, item)) line.append(make("span", `todo-meta-part todo-meta-part--${kind}`, text));
  const trail = make("span", "todo-trail");
  // Marks are quiet words: red only for a missed due date; amber stays for what waits on the person (DESIGN.md「Palette」).
  if (item.important) trail.append(make("span", "mw-status mw-status--quiet todo-mark--important", uiText.text("todo.field.important")));
  const flagNames: Partial<Record<TodoFlag, string>> = {
    overdue: uiText.text("todo.flag.overdue"), planned_past: uiText.text("todo.flag.planned-past"), stale: uiText.text("todo.flag.stale"),
  };
  const saidByGroup: Partial<Record<string, TodoFlag>> = { overdue: "overdue", replan: "planned_past" };
  for (const flag of item.flags) {
    const name = flagNames[flag];
    if (!name || saidByGroup[group] === flag) continue;
    trail.append(make("span", `mw-status mw-status--${flag === "overdue" ? "blocked" : "quiet"}`, name));
  }
  if (item.status === "doing" || item.status === "cancelled" || (item.status === "waiting" && state.view !== "waiting")) {
    const status = make("span", `mw-status mw-status--${item.status === "doing" ? "progress" : "quiet"}`, page.statusName(item.status));
    status.dataset.mwState = item.status;
    trail.append(status);
  }
  entry.append(title, line, trail);
  row.append(pick, done, entry);
  return row;
}
