import { dateArg, recurrenceText, renderAvatar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { REMINDER_LATE_MINUTES, VIEW_KEYS, todoQueryView, type TodoWaitingPerson } from "../contract.js";
import { STATUS_RINGS, sourceTitleOf } from "./detail-panels.js";
import { iconSvg, make, readTodoPages, type ListPayload, type ReminderEntry, type TodoFlag, type TodoPage, type TodoRow } from "./page.js";

const uiText = globalThis.t;

export interface Group {
  readonly key: string;
  readonly title: string;
  readonly items: readonly TodoRow[];
  readonly person?: TodoWaitingPerson;
  /** The part of the page this group begins, with how many the whole part holds. */
  readonly section?: { readonly title: string; readonly count: number; readonly hint?: string };
}

const EMPTY_TITLE: Record<string, string> = {
  today: "todo.empty.today-title", waiting: "todo.empty.waiting-title", unscheduled: "todo.empty.unscheduled-title",
  upcoming: "todo.empty.upcoming-title", all: "todo.empty.all-title", closed: "todo.empty.closed-title", archived: "todo.empty.archived-title", search: "todo.empty.search-title",
};
const EMPTY_TEXT: Record<string, string> = {
  today: "todo.empty.today-text", waiting: "todo.empty.waiting-text", unscheduled: "todo.empty.unscheduled-text",
  upcoming: "todo.empty.upcoming-text", all: "todo.empty.all-text", closed: "todo.empty.closed-text", archived: "todo.empty.archived-text", search: "todo.empty.search-text",
};

/** The summary over the list: what the view holds, in the person's terms. */
export function summaryText(page: TodoPage): string {
  const { items, view, query, today } = page.state;
  if (query) return uiText.text("todo.summary.found", { count: items.length });
  if (!items.length) return "";
  if (view === "today") {
    const overdue = items.filter(item => item.flags.includes("overdue")).length;
    const dueToday = items.filter(item => item.flags.includes("due_today"));
    const waitingDue = dueToday.filter(item => item.status === "waiting").length;
    const parts: string[] = [];
    if (overdue) parts.push(uiText.text("todo.summary.overdue", { count: overdue }));
    if (dueToday.length) parts.push(waitingDue ? uiText.text("todo.summary.due-today-waiting", { count: dueToday.length, waiting: waitingDue }) : uiText.text("todo.summary.due-today", { count: dueToday.length }));
    const rest = items.length - overdue - dueToday.length;
    if (rest > 0) parts.push(uiText.text("todo.summary.planned-or-doing", { count: rest }));
    return parts.join("\n");
  }
  if (view === "waiting") {
    const due = items.filter(item => item.waiting?.follow_up_on && item.waiting.follow_up_on <= today).length;
    return due ? uiText.text("todo.summary.waiting-follow-up", { count: items.length, due }) : "";
  }
  if (view === "unscheduled") return uiText.text("todo.summary.unscheduled", { count: items.length });
  if (view === "upcoming") return uiText.text("todo.summary.upcoming", { count: items.length });
  return "";
}

const personTitle = (person: TodoWaitingPerson | undefined) => person?.who ? uiText.text("todo.person.title", { who: person.who }) : uiText.text("todo.person.nobody");
const daysWaited = (page: TodoPage, since: string | null) => since === null ? null : Math.max(0, -page.dayDiff(since));

/** How a view sorts its todos into folds; a view with one list has a single untitled group. */
export function groupsFor(page: TodoPage): Group[] {
  const { items, view, query } = page.state;
  if ((view === "waiting" || view === "all") && !query) {
    const theirs = new Map<string, TodoRow[]>(), own = items.filter(item => item.person === null), { counts } = page.state;
    for (const item of items) if (item.person !== null) theirs.set(item.person, [...(theirs.get(item.person) ?? []), item]);
    const waiting = { title: uiText.text("todo.section.waiting"), count: counts.waiting ?? 0, hint: uiText.text("todo.summary.by-person") };
    return [...(own.length ? [{ key: "own", title: "", items: own, section: { title: uiText.text("todo.section.own"), count: (counts.all ?? 0) - (counts.waiting ?? 0) } }] : []),
      ...[...theirs].map(([key, rows], index) => { const person = page.state.people.get(key); return { key: "person:" + key, title: personTitle(person), items: rows, ...(person ? { person } : {}), ...(index ? {} : { section: waiting }) }; })];
  }
  if (query || view === "unscheduled" || view === "closed" || view === "archived") return [{ key: "all", title: "", items }];
  if (view === "today") {
    const overdue = items.filter(item => item.flags.includes("overdue"));
    const replan = items.filter(item => !item.flags.includes("overdue") && item.flags.includes("planned_past"));
    const rest = items.filter(item => !overdue.includes(item) && !replan.includes(item));
    return [{ key: "overdue", title: uiText.text("todo.flag.overdue"), items: overdue }, { key: "replan", title: uiText.text("todo.group.replan"), items: replan }, { key: "today", title: uiText.text("todo.date.today"), items: rest }].filter(group => group.items.length);
  }
  if (view === "upcoming") {
    const byDay = new Map<string, TodoRow[]>();
    for (const item of items) { const day = item.due_date ?? ""; const group = byDay.get(day); if (group) group.push(item); else byDay.set(day, [item]); }
    return [...byDay.entries()].map(([key, group]) => ({ key, title: page.dayLabel(key), items: group }));
  }
  return [{ key: "all", title: "", items }];
}

/** Whether the row stands under the person it waits on, who is then not named again on it. */
const byPerson = (page: TodoPage, item: TodoRow) => item.status === "waiting" && item.person !== null && !page.state.query;

function metaFor(page: TodoPage, item: TodoRow): [string, string][] {
  const { state } = page, meta: [string, string][] = [];
  if (item.due_date && state.view === "upcoming" && !state.query) { if (item.due_time) meta.push(["due", uiText.text("todo.quick.due", { date: item.due_time })]); }
  else if (item.due_date) meta.push(["due", uiText.text("todo.quick.due", { date: page.dayLabel(item.due_date) + (item.due_time ? ` ${item.due_time}` : "") })]);
  if (item.planned_date && state.view !== "upcoming") meta.push(["planned", uiText.text("todo.quick.planned", { date: page.dayLabel(item.planned_date) })]);
  if (byPerson(page, item)) {
    const source = item.sources.find(entry => !entry.manually_entered && entry.title);
    if (item.waiting) meta.push(["asked", uiText.text("todo.wait.asked", { date: dateArg(item.waiting.since, "month-day") })]);
    if (source) meta.push(["source", sourceTitleOf(source)]);
    if (item.waiting?.follow_up_on) meta.push(["follow", uiText.text("todo.wait.follow-up", { when: page.dayLabel(item.waiting.follow_up_on) })]);
  } else if (item.status === "waiting") {
    const waiting = item.waiting?.who ? uiText.text("todo.review.waiting-who", { who: item.waiting.who }) : uiText.text("todo.meta.waiting");
    meta.push(["waiting", item.waiting?.follow_up_on ? uiText.text("todo.meta.follow-up", { waiting, day: page.dayLabel(item.waiting.follow_up_on) }) : waiting]);
  }
  if (item.remind_at && item.status !== "done" && item.status !== "cancelled") meta.push(["remind", uiText.text("todo.quick.remind-at", { date: page.timeLabel(item.remind_at) })]);
  return meta;
}

function rowMark(item: TodoRow): HTMLElement {
  if (item.archived_at) {
    const mark = make("span", "todo-archived-mark");
    mark.innerHTML = iconSvg("archive");
    return mark;
  }
  const done = make("button", `todo-done${item.status === "done" ? " is-done" : ""}`);
  done.type = "button";
  done.tabIndex = -1;
  done.dataset.todoDone = item.id;
  done.setAttribute("aria-label", uiText.text(item.status === "done" ? "todo.row.reopen" : "todo.row.complete", { title: item.title }));
  done.innerHTML = iconSvg(item.status === "done" ? "check" : "circle");
  return done;
}

/** One todo as an option of the multi-select listbox. */
export function renderRow(page: TodoPage, item: TodoRow, group = ""): HTMLElement {
  const { state } = page, closed = item.status === "done" || item.status === "cancelled";
  const row = make("div", `mw-stage-item todo-row${state.selected?.id === item.id ? " is-current" : ""}`);
  row.dataset.todoRow = item.id;
  row.dataset.todoStatus = item.status;
  row.setAttribute("role", "option");
  row.tabIndex = -1;
  if (closed || item.archived_at) row.setAttribute("data-dimmed", "");
  const pick = make("input", "mw-check todo-pick");
  pick.type = "checkbox";
  pick.tabIndex = -1;
  pick.dataset.todoPick = item.id;
  pick.setAttribute("aria-hidden", "true");
  const entry = make("span", "mw-stage-entry directory-list-row todo-entry");
  entry.dataset.todoId = item.id;
  const title = make("strong", "todo-title", item.title);
  title.title = item.title;
  title.id = `todo-title-${item.id}`;
  const line = make("span", "todo-meta");
  line.id = `todo-meta-${item.id}`;
  for (const [kind, text] of metaFor(page, item)) line.append(make("span", `todo-meta-part todo-meta-part--${kind}`, text));
  const trail = make("span", "todo-trail");
  trail.id = `todo-trail-${item.id}`;
  row.setAttribute("aria-labelledby", `${title.id} ${line.id} ${trail.id}`);
  if (item.important) trail.append(make("span", "mw-status mw-status--quiet todo-mark--important", uiText.text("todo.field.important")));
  const flagNames: Partial<Record<TodoFlag, string>> = { overdue: uiText.text("todo.flag.overdue"), planned_past: uiText.text("todo.flag.planned-past"), stale: uiText.text("todo.flag.stale") };
  const saidByGroup: Partial<Record<string, TodoFlag>> = { overdue: "overdue", replan: "planned_past" };
  for (const flag of item.flags) {
    const name = flagNames[flag];
    if (!name || saidByGroup[group] === flag) continue;
    trail.append(make("span", `mw-status mw-status--${flag === "overdue" ? "blocked" : "quiet"}`, name));
  }
  if (item.archived_at || item.status === "doing" || item.status === "cancelled" || (item.status === "waiting" && !byPerson(page, item))) {
    const status = make("span", `mw-status mw-status--${item.status === "doing" ? "progress" : "quiet"}`, page.statusName(item.status));
    status.dataset.mwState = STATUS_RINGS[item.status] ?? "idle";
    trail.append(status);
  }
  const days = byPerson(page, item) ? daysWaited(page, item.waiting?.since ?? null) : null;
  if (item.repeat && !closed) {
    const repeat = make("button", "todo-repeat");
    repeat.type = "button";
    repeat.tabIndex = -1;
    repeat.title = uiText.text("todo.repeat.change");
    repeat.dataset.todoRepeatOpen = item.id;
    repeat.innerHTML = iconSvg("refresh");
    repeat.append(make("span", "", recurrenceText(item.repeat.rule)));
    trail.prepend(repeat);
  }
  entry.append(title, trail, line);
  if (days !== null) {
    const waited = make("span", "todo-days", days ? uiText.text("todo.wait.days", { count: days }) : uiText.text("todo.date.today"));
    waited.id = `todo-days-${item.id}`;
    row.setAttribute("aria-labelledby", `${row.getAttribute("aria-labelledby")} ${waited.id}`);
    entry.append(waited);
  }
  row.append(pick, rowMark(item), entry);
  return row;
}

/** Whom these are waited on from: how many, for how long, and the one letter that asks about all of them. */
function personHead(page: TodoPage, person: TodoWaitingPerson, head: HTMLElement): void {
  const days = daysWaited(page, person.since), facts = make("span", "todo-person-facts"), who = make("span", "todo-person-who");
  head.classList.add("todo-person");
  who.append(...head.childNodes, facts);
  head.insertAdjacentHTML("afterbegin", renderAvatar({ label: person.who || "?" }));
  // Two people may have one name: then the address is what tells them apart.
  const namesake = [...page.state.people.values()].some(other => other.key !== person.key && other.who === person.who);
  facts.append(...[person.contact ? namesake ? person.contact.address : uiText.text("todo.person.by-mail") : "", uiText.text("todo.person.count", { count: person.total }), days ? uiText.text("todo.person.longest", { count: days }) : ""]
    .filter(Boolean).map(text => make("span", "", text)));
  if (person.contact) facts.title = person.contact.address;
  head.append(who);
  if (!person.who) return;
  const ahead = person.follow_up_on !== null && page.dayDiff(person.follow_up_on) > 0 ? person.follow_up_on : null;
  if (person.nudged_at) head.append(make("span", "todo-person-nudged", ahead
    ? uiText.text("todo.person.nudged-until", { when: dateArg(person.nudged_at, "relative"), date: dateArg(ahead, "month-day") }) : uiText.text("todo.person.nudged", { when: dateArg(person.nudged_at, "relative") })));
  // Nudged and the day to look again not here yet: nothing to press.
  if (person.nudged_at && ahead) return;
  const nudge = make("button", "mw-btn mw-btn--secondary mw-btn--sm", uiText.text(person.nudged_at ? "todo.person.nudge-again" : person.total > 1 ? "todo.person.nudge-all" : "todo.person.nudge"));
  nudge.type = "button";
  nudge.dataset.todoNudge = person.key;
  head.append(nudge);
}

const markView = (page: TodoPage) => (button: HTMLElement) => {
  const on = button.dataset.todoView === (page.state.view === "archived" ? "closed" : page.state.view);
  button.classList.toggle("is-current", on);
  button.setAttribute("aria-pressed", String(on));
  const bar = button.parentElement;
  if (on && !button.hidden && bar) {
    const a = bar.getBoundingClientRect(), b = button.getBoundingClientRect();
    bar.scrollLeft += b.left < a.left ? b.left - a.left : Math.max(0, b.right - a.right);
  }
};

/** The list: the views, their groups and rows, the one-line summary, and reading it from the Host. */
export function installList(page: TodoPage): void {
  const { el, state } = page, mark = markView(page);
  page.paintListChrome = () => {
    page.$("[data-todo-more]").hidden = state.listCursor === null;
    el.summary.textContent = state.listCursor === null ? summaryText(page) : uiText.text("todo.summary.page", { shown: state.items.length, total: state.listTotal });
    el.summary.hidden = !el.summary.textContent;
    page.$("[data-todo-total]").textContent = state.counts.all ? String(state.counts.all) : "";
    el.bench.querySelectorAll<HTMLElement>(".todo-views [data-todo-view]").forEach(button => {
      const view = button.dataset.todoView ?? "";
      const label = VIEW_KEYS[view] ? uiText.text(VIEW_KEYS[view]!) : (button.dataset.todoViewLabel ?? "");
      button.dataset.todoViewLabel = label;
      const count = state.counts[view];
      if (view !== "review") button.textContent = label + (count && !["all", "closed"].includes(view) ? ` ${count}` : "");
      mark(button);
    });
  };
  /** What is done, folded under the rest of the page. It is read only once the person opens it. */
  const renderClosed = () => {
    const count = state.counts.closed ?? 0;
    if (state.view !== "all" || state.query || !count) return;
    const box = make("div", "todo-group"), fold = make("button", "todo-section-head todo-closed-fold");
    box.dataset.todoClosed = "";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", uiText.text("todo.view.closed"));
    fold.type = "button";
    fold.dataset.todoClosedFold = "";
    fold.setAttribute("aria-expanded", String(state.closed !== null));
    fold.insertAdjacentHTML("afterbegin", iconSvg("chevron-right"));
    fold.append(make("strong", "", uiText.text("todo.view.closed")), make("span", "mw-num", String(count)));
    box.append(fold);
    for (const item of state.closed?.items ?? []) box.append(renderRow(page, item));
    if (state.closed?.more) {
      const more = make("button", "mw-btn mw-btn--link todo-closed-more", uiText.text("todo.closed.see-all"));
      more.type = "button";
      more.dataset.todoView = "closed";
      box.append(more);
    }
    el.rowsEl.append(box);
  };
  const readClosed = async (signal?: AbortSignal) => {
    const read = await page.request<ListPayload>("GET", "/items?view=closed&page_size=20", undefined, signal);
    return { items: read.items, more: read.next_cursor !== null };
  };
  page.showClosed = async open => {
    state.closed = open ? await readClosed(page.host.scope.signal) : null;
    page.renderList();
    page.settled(() => el.rowsEl.querySelector<HTMLElement>("[data-todo-closed-fold]")?.focus({ preventScroll: true }));
  };
  page.rowOf = id => state.items.find(item => item.id === id) ?? state.closed?.items.find(item => item.id === id);
  const drawRows = () => {
    const top = el.list.scrollTop;
    const focused = document.activeElement instanceof HTMLElement && el.rowsEl.contains(document.activeElement) ? document.activeElement : null;
    const focusedRow = focused?.closest<HTMLElement>("[data-todo-row]");
    const focusedId = focusedRow?.dataset.todoRow ?? "";
    const focusedAt = focusedRow ? [...el.rowsEl.querySelectorAll("[data-todo-row]")].indexOf(focusedRow) : -1;
    const onDone = Boolean(focused?.matches("[data-todo-done]"));
    el.loading.hidden = true;
    el.rowsEl.replaceChildren();
    const emptyKey = state.query ? "search" : state.view;
    el.empty.hidden = state.items.length > 0;
    page.$("[data-todo-empty-title]").textContent = EMPTY_TITLE[emptyKey] ? uiText.text(EMPTY_TITLE[emptyKey]) : "";
    const hint = state.query && state.view === "archived" ? undefined : EMPTY_TEXT[emptyKey];
    page.$("[data-todo-empty-text]").textContent = hint ? uiText.text(hint) : "";
    page.$("[data-todo-search-clear]").hidden = !state.query;
    for (const [index, group] of groupsFor(page).entries()) {
      if (group.section) {
        const section = make("div", "todo-section-head");
        section.append(make("strong", "", group.section.title), make("span", "mw-num", String(group.section.count)));
        if (group.section.hint) section.append(make("span", "todo-section-hint", group.section.hint));
        el.rowsEl.append(section);
      }
      if (!group.title) { for (const item of group.items) el.rowsEl.append(renderRow(page, item)); continue; }
      const box = make("div", "todo-group"), head = make("div", "todo-group-head");
      box.setAttribute("role", "group");
      box.dataset.todoGroup = group.key;
      head.id = `todo-group-${index}`;
      head.append(make("strong", "", group.title));
      if (group.person) personHead(page, group.person, head);
      else head.append(make("span", "mw-num", String(group.items.length)));
      box.setAttribute("aria-labelledby", head.id);
      box.append(head);
      for (const item of group.items) box.append(renderRow(page, item, group.key));
      el.rowsEl.append(box);
    }
    renderClosed();
    page.paintListChrome();
    page.paintPicks();
    el.list.scrollTop = top;
    if (focusedRow) {
      const rows = [...el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]")];
      const row = rows.find(entry => entry.dataset.todoRow === focusedId) ?? rows[Math.min(focusedAt, rows.length - 1)];
      const target = row && onDone ? row.querySelector<HTMLElement>("[data-todo-done]") : row;
      (target ?? el.bench.querySelector<HTMLElement>('[data-todo-view][aria-pressed="true"]'))?.focus({ preventScroll: true });
    }
  };
  page.renderList = () => page.settled(drawRows);
  let lastQuery = "", loadedSize = 0, nextPage: Promise<void> | undefined;
  // A search or refresh can overtake a tab change. Use the requested tab, but keep actions tied to the rows on screen.
  let switching: string | undefined;
  const readList = async (target = switching, signal?: AbortSignal, more = false) => {
    const view = target ?? state.view, archived = view === "archived";
    const showView = () => {
      if (target !== undefined) state.picked.clear();
      state.view = view;
      const filter = page.$("[data-todo-archived-only]");
      filter.hidden = !archived && view !== "closed";
      filter.setAttribute("aria-pressed", String(archived));
      filter.classList.toggle("is-current", archived);
      el.reviewEl.hidden = view !== "review";
      el.rowsEl.hidden = view === "review";
    };
    if (view === "review") {
      ++state.listSeq;
      switching = undefined;
      showView();
      page.$("[data-todo-more]").hidden = true;
      el.empty.hidden = el.loading.hidden = el.summary.hidden = el.batchBar.hidden = true;
      el.bench.querySelectorAll<HTMLElement>(".todo-views [data-todo-view]").forEach(mark);
      lastQuery = "";
      return;
    }
    const params = new URLSearchParams(archived ? { archived: "1" } : { view: todoQueryView(view, state.query) });
    if (state.query) params.set("q", state.query);
    const query = params.toString(), sameView = query === lastQuery;
    if (more) { if (!sameView || state.listCursor === null) return; params.set("cursor", state.listCursor); }
    else if (sameView && loadedSize) params.set("page_size", String(loadedSize));
    const seq = ++state.listSeq;
    switching = target;
    const [payload, closed] = await Promise.all([
      page.request<ListPayload>("GET", `/items?${params}`, undefined, signal),
      state.closed && view === "all" && !state.query ? readClosed(signal) : null,
    ]).finally(() => { if (seq === state.listSeq) switching = undefined; });
    if (seq !== state.listSeq || signal?.aborted) return;
    const items = more ? [...new Map([...state.items, ...payload.items].map(item => [item.id, item])).values()] : [...payload.items];
    const people = new Map([...(more ? state.people : []), ...payload.people.map(person => [person.key, person] as const)]);
    const unchanged = sameView && JSON.stringify([...people]) === JSON.stringify([...state.people]) && JSON.stringify(closed) === JSON.stringify(state.closed) && payload.today === state.today && payload.next_cursor === state.listCursor && payload.total === state.listTotal
      && Object.entries(payload.counts).every(([view, count]) => state.counts[view] === count)
      && items.length === state.items.length && items.every((item, index) => {
        const prior = state.items[index]!;
        return item.id === prior.id && item.revision === prior.revision && item.reminder_acknowledged_at === prior.reminder_acknowledged_at;
      });
    showView();
    loadedSize = more ? items.length : sameView ? loadedSize : 0;
    lastQuery = query;
    state.listCursor = payload.next_cursor;
    state.listTotal = payload.total;
    state.items = items;
    state.people = people;
    state.closed = closed;
    state.counts = payload.counts;
    state.today = payload.today;
    if (!unchanged || !signal) page.renderList();
  };
  page.loadList = async (signal, more) => {
    if (more) { nextPage ??= readList(undefined, signal, true).finally(() => { nextPage = undefined; }); return nextPage; }
    if (signal && nextPage) await nextPage.catch(() => undefined);
    if (!signal?.aborted) await readList(undefined, signal);
  };
  page.load = async view => { await Promise.all([readList(view), page.loadBatches(), page.loadReminders()]); };
}

/** Resolve both relative intervals and local dates when the person clicks. */
export function laterOptions(now = new Date()): [string, string, Date][] {
  const at = (hour: number, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const tonight = at(20, 0);
  return [
    ["15m", uiText.text("todo.reminder.in-15-minutes"), new Date(now.getTime() + 15 * 60000)],
    ["1h", uiText.text("todo.reminder.in-1-hour"), new Date(now.getTime() + 60 * 60000)],
    ...(tonight.getTime() - now.getTime() > 30 * 60000 ? [["tonight", uiText.text("todo.reminder.tonight"), tonight] as [string, string, Date]] : []),
    ["tomorrow", uiText.text("todo.reminder.tomorrow-morning"), at(9, 1)],
  ];
}

/** The reminders that came due: done, later, acknowledged, switched off, and reading them from the Host. */
export function installReminders(page: TodoPage): void {
  const { el, state } = page;
  const button = (label: string, attrs: Record<string, string>) => {
    const node = make("button", "mw-btn mw-btn--ghost", label);
    node.type = "button";
    Object.assign(node.dataset, attrs);
    return node;
  };
  const drawReminders = () => {
    el.remindersBox.hidden = state.reminders.length === 0;
    const late = state.reminders.filter(entry => entry.late).length;
    page.$("[data-todo-reminders-title]").textContent = late === state.reminders.length && late > 1 ? uiText.text("todo.reminder.missed-title", { count: late, minutes: REMINDER_LATE_MINUTES }) : uiText.text("todo.reminder.due-title");
    const rows = document.createDocumentFragment();
    for (const { item, late: missed } of state.reminders) {
      const row = make("div", "todo-reminder"), text = make("div", "todo-reminder-text"), actions = make("div", "todo-reminder-actions");
      row.dataset.todoReminder = item.id;
      const title = make("button", "mw-btn mw-btn--link", item.title);
      title.type = "button";
      title.dataset.todoId = item.id;
      const time = item.remind_at ? page.timeLabel(item.remind_at) : "";
      text.append(title, make("small", "", missed ? uiText.text("todo.reminder.missed", { time }) : time));
      const later = make("details", "todo-reminder-later"), menu = make("div", "mw-menu");
      menu.setAttribute("role", "menu");
      for (const [key, label] of laterOptions()) { const option = button(label, { todoReminderLater: item.id, todoReminderAt: key }); option.className = "mw-menu__item"; menu.append(option); }
      later.append(make("summary", "mw-btn mw-btn--ghost", uiText.text("todo.reminder.later")), menu);
      actions.append(button(uiText.text("todo.action.complete"), { todoReminderDone: item.id }), later, button(uiText.text("todo.reminder.ack"), { todoReminderAck: item.id }), button(uiText.text("todo.reminder.close"), { todoReminderClose: item.id }));
      row.append(text, actions);
      rows.append(row);
    }
    page.$("[data-todo-reminder-rows]").replaceChildren(rows);
  };
  page.renderReminders = () => page.settled(drawReminders);
  page.loadReminders = async (signal) => {
    const seq = ++state.reminderSeq;
    const reminders = await readTodoPages<ReminderEntry>(page.request, "/reminders", signal);
    if (seq !== state.reminderSeq || signal?.aborted) return;
    if (signal && reminders.length === state.reminders.length && reminders.every(({ item, late }, i) => {
      const previous = state.reminders[i]!;
      return previous.item.id === item.id && previous.item.revision === item.revision && previous.late === late;
    })) return;
    state.reminders = reminders;
    page.renderReminders();
  };
}
