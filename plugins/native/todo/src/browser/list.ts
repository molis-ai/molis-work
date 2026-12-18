import { make } from "./dom.js";
import { groupsFor, renderRow, summaryText } from "./list-rows.js";
import type { ListPayload, TodoPage } from "./types.js";

const uiText = globalThis.t;

/** Marks the view button the page is on, and keeps it in sight in the narrow strip of view tabs (sideways only: scrolling the list too would push an opened organize result off the screen). */
const markView = (page: TodoPage) => (button: HTMLElement) => {
  const on = button.dataset.todoView === page.state.view;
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
  const { el, state } = page;
  const mark = markView(page);
  const EMPTY_TITLE: Record<string, string> = {
    today: "todo.empty.today-title",
    waiting: "todo.empty.waiting-title",
    unscheduled: "todo.empty.unscheduled-title",
    upcoming: "todo.empty.upcoming-title",
    all: "todo.empty.all-title",
    closed: "todo.empty.closed-title",
    search: "todo.empty.search-title",
  };
  const EMPTY_TEXT: Record<string, string> = {
    today: "todo.empty.today-text",
    waiting: "todo.empty.waiting-text",
    unscheduled: "todo.empty.unscheduled-text",
    upcoming: "todo.empty.upcoming-text",
    all: "todo.empty.all-text",
    closed: "todo.empty.closed-text",
    search: "todo.empty.search-text",
  };
  const VIEW_KEYS: Record<string, string> = {
    today: "todo.date.today",
    waiting: "todo.view.waiting",
    unscheduled: "todo.view.unscheduled",
    upcoming: "todo.view.upcoming",
    all: "todo.view.all",
    closed: "todo.status.done",
    review: "todo.view.review",
  };

  /** The view buttons with their counts, the summary line and 「更多」: what says how much the list holds. */
  page.paintListChrome = () => {
    page.$("[data-todo-more]").hidden = state.listCursor === null;
    // A count covers what the list holds: with one page read, the line says how much of it is shown.
    el.summary.textContent = state.listCursor === null ? summaryText(page) : uiText.text("todo.summary.page", { shown: state.items.length, total: state.listTotal });
    el.summary.hidden = !el.summary.textContent;
    el.bench.querySelectorAll<HTMLElement>("[data-todo-view]").forEach((button) => {
      const view = button.dataset.todoView ?? "";
      const label = VIEW_KEYS[view] ? uiText.text(VIEW_KEYS[view]!) : (button.dataset.todoViewLabel ?? "");
      button.dataset.todoViewLabel = label;
      const count = state.counts[view];
      if (view !== "review") button.textContent = label + (count && !["all", "closed"].includes(view) ? ` ${count}` : "");
      mark(button);
    });
  };

  page.renderList = () => {
    const top = el.list.scrollTop;
    // Rows are drawn anew: the keyboard comes back to the same todo, or to the one now in its place.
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
    page.$("[data-todo-empty-text]").textContent = EMPTY_TEXT[emptyKey] ? uiText.text(EMPTY_TEXT[emptyKey]) : "";
    page.$("[data-todo-search-clear]").hidden = !state.query;
    for (const group of groupsFor(page)) {
      if (!group.title) { for (const item of group.items) el.rowsEl.append(renderRow(page, item)); continue; }
      // A heading inside the listbox names its rows; it is not a control, so one list keeps one tab stop and one selection.
      const box = make("div", "todo-group");
      box.setAttribute("role", "group");
      box.dataset.todoGroup = group.key;
      const head = make("div", "mw-collection-fold-head todo-group-head");
      head.id = `todo-group-${group.key}`;
      head.append(make("strong", "", group.title), make("span", "mw-num", String(group.items.length)));
      box.setAttribute("aria-labelledby", head.id);
      box.append(head);
      for (const item of group.items) box.append(renderRow(page, item, group.key));
      el.rowsEl.append(box);
    }
    page.paintListChrome();
    page.renderBatch();
    el.list.scrollTop = top;
    if (focusedRow) {
      const rows = [...el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]")];
      const row = rows.find(entry => entry.dataset.todoRow === focusedId) ?? rows[Math.min(focusedAt, rows.length - 1)];
      const target = row && onDone ? row.querySelector<HTMLElement>("[data-todo-done]") : row;
      (target ?? el.bench.querySelector<HTMLElement>('[data-todo-view][aria-pressed="true"]'))?.focus({ preventScroll: true });
    }
  };

  let lastQuery = "", loadedSize = 0;
  const readList: TodoPage["loadList"] = async (signal, more = false) => {
    const seq = ++state.listSeq;
    const reviewing = state.view === "review";
    el.reviewEl.hidden = !reviewing;
    el.rowsEl.hidden = reviewing;
    if (reviewing) {
      page.$("[data-todo-more]").hidden = true;
      el.empty.hidden = true;
      el.loading.hidden = true;
      el.summary.hidden = true;
      el.batchBar.hidden = true;
      el.bench.querySelectorAll<HTMLElement>("[data-todo-view]").forEach(mark);
      lastQuery = "";
      return;
    }
    const params = new URLSearchParams({ view: state.query ? "search" : state.view });
    if (state.query) params.set("q", state.query);
    const query = params.toString();
    const sameView = query === lastQuery;
    if (more) {
      if (!sameView || state.listCursor === null) return;
      params.set("cursor", state.listCursor);
    } else if (sameView && loadedSize) params.set("page_size", String(loadedSize));
    const payload = await page.request<ListPayload>("GET", `/items?${params}`, undefined, signal);
    if (seq !== state.listSeq || signal?.aborted) return;
    const items = more ? [...new Map([...state.items, ...payload.items].map(item => [item.id, item])).values()] : [...payload.items];
    const unchanged = sameView && payload.today === state.today && payload.next_cursor === state.listCursor && payload.total === state.listTotal
      && Object.entries(payload.counts).every(([view, count]) => state.counts[view] === count)
      && items.length === state.items.length && items.every((item, index) => {
        const prior = state.items[index]!;
        return item.id === prior.id && item.revision === prior.revision && item.reminder_acknowledged_at === prior.reminder_acknowledged_at;
      });
    loadedSize = more ? items.length : sameView ? loadedSize : 0;
    lastQuery = query;
    state.listCursor = payload.next_cursor;
    state.listTotal = payload.total;
    state.items = items;
    state.counts = payload.counts;
    state.today = payload.today;
    for (const id of state.picked) if (!items.some(item => item.id === id)) state.picked.delete(id);
    if (!unchanged || !signal) page.renderList();
  };
  // A refresh arriving during “Show more” rereads the expanded window once it is ready.
  let nextPage: Promise<void> | undefined;
  page.loadList = async (signal, more) => {
    if (more) {
      nextPage ??= readList(signal, true).finally(() => { nextPage = undefined; });
      return nextPage;
    }
    if (signal && nextPage) await nextPage.catch(() => undefined);
    if (!signal?.aborted) await readList(signal);
  };
  page.load = async () => {
    await Promise.all([page.loadList(), page.loadBatches(), page.loadReminders()]);
  };
}
