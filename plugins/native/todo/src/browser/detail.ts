import { createImeGuard, isAbort, parseClockTime, setHtmlIfChanged, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { liveMarks } from "@molis-ai/molis-work-plugin-sdk/merge";
import { renderNote } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TodoItem } from "../contract.js";
import { isMailAddress, showsText } from "../shared.js";
import { STATUS_RINGS, dateOf, installWorks, paintDraft, renderHistory, renderLinks, renderSources, renderWorks, sourceTitleOf, todayOf } from "./detail-panels.js";
import { arrive, civil, completedNote, fitArea, fromLocalInput, isoDay, make, monthDay, showAfterChange, toLocalInput, undoOf, weekday, type DetailPayload, type ItemPayload, type ListPayload, type TodoPage } from "./page.js";

const uiText = globalThis.t;

const DATE_NAMES: Record<string, string> = { due: "todo.prop.due", planned: "todo.prop.planned", remind: "todo.prop.remind", follow: "todo.field.follow-up", since: "todo.field.since" };
const plus = (date: string, days: number) => { const at = new Date(`${date}T12:00:00`); at.setDate(at.getDate() + days); return isoDay(at); };
const nextWeekday = (date: string, day: number, after = false) => plus(date, ((day - new Date(`${date}T12:00:00`).getDay() + 7) % 7) || (after ? 7 : 0));
const parseClock = parseClockTime;

function writePopDate(page: TodoPage, name: string, date: string, time: string): void {
  const set = (field: string, value: string) => { const node = page.field(field); if (node.value !== value) { node.value = value; page.queueSave(field); } };
  if (name === "due") { set("due_date", date); set("due_time", date ? time : ""); }
  else if (name === "planned") set("planned_date", date);
  else if (name === "follow") set("waiting.follow_up_on", date);
  else if (name === "since") { if (date) set("waiting.since", date); }
  else set("remind_at", date ? `${date}T${time || "09:00"}` : "");
  page.paintDraft();
}

function paintPopCalendar(page: TodoPage, calendar: HTMLElement, month: { year: number; month: number }, selected: string): void {
  const today = todayOf(page), first = new Date(month.year, month.month, 1, 12);
  const firstDay = Number(calendar.dataset.firstDay) || 1;
  const offset = (first.getDay() - (firstDay % 7) + 7) % 7, days = new Date(month.year, month.month + 1, 0).getDate();
  page.$("[data-calendar-title]").textContent = uiText.text("todo.date.year-month", { y: month.year, m: month.month + 1 });
  const body = calendar.querySelector("tbody")!;
  body.replaceChildren();
  for (let row = 0; row < Math.ceil((offset + days) / 7); row++) {
    const line = make("tr");
    for (let column = 0; column < 7; column++) {
      const at = new Date(month.year, month.month, 1 - offset + row * 7 + column, 12), key = isoDay(at);
      const cell = make("td", `${at.getMonth() !== month.month ? "mw-calendar__outside" : ""}${key === selected ? " is-selected" : ""}`);
      cell.dataset.date = key;
      if (key === today) cell.setAttribute("aria-current", "date");
      const day = make("button", "mw-calendar__day", String(at.getDate()));
      day.type = "button";
      day.setAttribute("aria-label", `${monthDay(key)} ${weekday(key)}`);
      day.setAttribute("aria-pressed", String(key === selected));
      cell.append(day);
      line.append(cell);
    }
    body.append(line);
  }
}

function paintPopDate(page: TodoPage, datePop: HTMLElement, calendar: HTMLElement, timeInput: HTMLInputElement, month: { year: number; month: number }, name: string): void {
  const today = todayOf(page), { date, time } = dateOf(page, name), due = dateOf(page, "due").date;
  datePop.setAttribute("aria-label", uiText.text(DATE_NAMES[name]!));
  const quick = page.$("[data-todo-date-quick]");
  quick.replaceChildren();
  const choice = (label: string, day: string, at = "") => {
    const button = make("button", "mw-menu__item");
    button.type = "button";
    button.dataset.todoDateQuick = day;
    if (at) button.dataset.time = at;
    const text = make("span", "", label);
    text.dataset.slot = "menu-item-label";
    button.append(text, make("small", "", at ? "" : Math.abs(page.dayDiff(day)) < 2 ? weekday(day) : monthDay(day)));
    quick.append(button);
  };
  if (name === "remind") {
    if (Date.parse(`${today}T20:00`) > Date.now()) choice(uiText.text("todo.date.tonight"), today, "20:00");
    choice(uiText.text("todo.date.tomorrow-morning"), plus(today, 1), "09:00");
    if (due && Date.parse(`${due}T09:00`) > Date.now()) choice(uiText.text("todo.date.due-day-morning"), due, "09:00");
  } else if (name === "since") {
    choice(uiText.text("todo.date.today"), today);
    choice(uiText.text("todo.date.yesterday"), plus(today, -1));
  } else {
    if (name !== "follow") choice(uiText.text("todo.date.today"), today);
    choice(uiText.text("todo.date.tomorrow"), plus(today, 1));
    const weekdayNow = civil(today).getDay();
    if (weekdayNow >= 1 && weekdayNow <= 3) choice(uiText.text("todo.date.this-friday"), nextWeekday(today, 5));
    if (weekdayNow !== 0) choice(uiText.text("todo.date.next-monday"), nextWeekday(today, 1, true));
  }
  paintPopCalendar(page, calendar, month, date);
  page.$("[data-todo-time]").hidden = name !== "due" && name !== "remind";
  page.$("[data-todo-time-help]").hidden = name !== "due";
  timeInput.value = time;
  datePop.querySelectorAll<HTMLElement>("[data-todo-time-choice]").forEach(button => {
    const on = button.dataset.todoTimeChoice === time;
    button.classList.toggle("is-current", on);
    button.setAttribute("aria-pressed", String(on));
  });
  page.$("[data-todo-remind-hint]").hidden = name !== "remind";
  page.$("[data-todo-date-clear]").hidden = !date || name === "since";
}

function paintPopLinks(page: TodoPage, linkSearch: HTMLInputElement, nextLinkPage: string | null, loadMore: (cursor: string) => void): void {
  const item = page.state.selected, box = page.$("[data-todo-link-list]"), query = linkSearch.value.trim().toLowerCase();
  box.replaceChildren();
  if (!item) return;
  const linked = new Set(item.links.map(link => link.subject.id));
  const pool = page.state.linkPool.filter(other => other.id !== item.id && !linked.has(other.id) && (!query || other.title.toLowerCase().includes(query)));
  for (const other of pool) {
    const button = make("button", "mw-menu__item"), ring = make("span", "todo-menu-ring"), text = make("span", "", other.title);
    button.type = "button";
    button.dataset.todoLinkPick = other.id;
    button.setAttribute("role", "option");
    ring.dataset.mwState = STATUS_RINGS[other.status] ?? "idle";
    ring.setAttribute("aria-hidden", "true");
    text.dataset.slot = "menu-item-label";
    text.title = other.title;
    button.append(ring, text, make("small", "", page.statusName(other.status)));
    box.append(button);
  }
  if (nextLinkPage) {
    const more = make("button", "mw-menu__item", uiText.text("todo.action.load-more"));
    more.type = "button";
    more.addEventListener("click", () => loadMore(nextLinkPage));
    box.append(more);
  } else if (!pool.length) box.append(make("p", "todo-none", uiText.text(query ? "todo.link.no-match" : "todo.link.nothing-to-link")));
}

function paintRelation(page: TodoPage): void {
  page.el.workspace.querySelectorAll<HTMLElement>("[data-todo-link-relation]").forEach(button => {
    const on = button.dataset.todoLinkRelation === page.state.linkRelation;
    button.classList.toggle("is-current", on);
    button.setAttribute("aria-checked", String(on));
  });
}

/** The popovers of the open todo: status menu, date/time picker, and link picker. */
function installPops(page: TodoPage): void {
  const { el, state } = page, host = el.workspace;
  const scrim = page.$("[data-todo-pop-scrim]"), datePop = page.$('[data-todo-pop="date"]'), calendar = page.$("[data-todo-calendar]");
  const timeInput = page.$<HTMLInputElement>("[data-todo-time-input]"), linkSearch = page.$<HTMLInputElement>("[data-todo-link-search]");
  let open: { pop: HTMLElement; anchor: HTMLElement; name: string } | null = null;
  let month = { year: 0, month: 0 }, nextLinkPage: string | null = null, poolRead = 0;

  const place = () => {
    if (!open) return;
    const { pop, anchor } = open, frame = host.getBoundingClientRect(), from = anchor.getBoundingClientRect();
    const width = pop.offsetWidth, height = pop.offsetHeight;
    const left = from.left - frame.left, right = from.right - frame.left, toRight = (left + right) / 2 > frame.width / 2;
    const below = from.bottom - frame.top + 6, above = from.top - frame.top - height - 6;
    const up = below + height > frame.height - 8 && above >= 8;
    pop.toggleAttribute("data-up", up);
    pop.style.left = `${Math.max(8, Math.min(frame.width - width - 8, toRight ? right - width : left))}px`;
    pop.style.top = `${up ? above : Math.max(8, Math.min(below, frame.height - height - 8))}px`;
    pop.style.setProperty("--todo-pop-origin", toRight ? "100%" : "0%");
  };
  page.closePop = (focusBack) => {
    if (!open) return;
    const { pop, anchor } = open;
    open = null;
    pop.hidden = scrim.hidden = true;
    anchor.setAttribute("aria-expanded", "false");
    if (focusBack) anchor.focus();
  };
  const linkError = page.$("[data-todo-link-error]");
  const readPool = async (signal?: AbortSignal, cursor?: string, fromPicker = false) => {
    const selected = state.selected, ticket = ++poolRead;
    if (!selected) return;
    const query = new URLSearchParams({ view: "all", q: linkSearch.value.trim() });
    if (cursor) query.set("cursor", cursor);
    const current = () => !page.host.scope.signal.aborted && !signal?.aborted && ticket === poolRead && state.selected?.id === selected.id && open?.name === "link";
    linkError.hidden = true;
    let data: ListPayload;
    try { data = await page.request<ListPayload>("GET", "/items?" + query, undefined, signal); }
    catch (error) {
      if (!current() || isAbort(error)) return;
      linkError.hidden = false;
      molisWorkRequest.show(linkError, error, uiText.text("todo.result.unavailable"), { retry: () => { if (current()) loadChoices(cursor); } });
      place();
      if (!fromPicker) throw error;
      return;
    }
    if (!current()) return;
    state.linkPool = cursor ? state.linkPool.concat(data.items) : [...data.items];
    nextLinkPage = data.next_cursor;
    paintPopLinks(page, linkSearch, nextLinkPage, loadChoices);
    place();
  };
  const loadChoices = (cursor?: string) => { void readPool(page.host.scope.signal, cursor, true); };
  page.refreshLinkPool = async signal => { if (open?.name === "link") await readPool(signal); };
  const show = (anchor: HTMLElement) => {
    const name = anchor.dataset.todoPopOpen ?? "", again = open?.anchor === anchor;
    page.closePop();
    if (again || !state.selected) return;
    const pop = page.$(`[data-todo-pop="${CSS.escape(name in DATE_NAMES ? "date" : name)}"]`);
    if (name in DATE_NAMES) { const at = civil(dateOf(page, name).date || todayOf(page)); month = { year: at.getFullYear(), month: at.getMonth() }; paintPopDate(page, datePop, calendar, timeInput, month, name); }
    else if (name === "link") { paintRelation(page); linkSearch.value = ""; state.linkPool = []; nextLinkPage = null; page.$("[data-todo-link-list]").replaceChildren(); loadChoices(); }
    open = { pop, anchor, name };
    pop.hidden = scrim.hidden = false;
    anchor.setAttribute("aria-expanded", "true");
    place();
    const first = name === "link" ? linkSearch : pop.querySelector<HTMLElement>('[aria-checked="true"], td.is-selected .mw-calendar__day, [aria-current="date"] .mw-calendar__day') ?? pop.querySelector<HTMLElement>("button");
    first?.focus({ preventScroll: true });
  };
  page.popClick = (target) => {
    const opener = target.closest<HTMLElement>("[data-todo-pop-open]");
    if (opener) { show(opener); return true; }
    if (target.closest("[data-todo-pop-close]") || target === scrim) { page.closePop(true); return true; }
    if (!open) return false;
    if (!open.pop.contains(target)) { page.closePop(); return false; }
    const { name } = open;
    const relation = target.closest<HTMLElement>("[data-todo-link-relation]");
    if (relation) { state.linkRelation = relation.dataset.todoLinkRelation ?? "related"; paintRelation(page); return true; }
    if (!(name in DATE_NAMES)) return false;
    const { date, time } = dateOf(page, name);
    const quick = target.closest<HTMLElement>("[data-todo-date-quick]");
    if (quick) { writePopDate(page, name, quick.dataset.todoDateQuick ?? "", quick.dataset.time ?? time); page.closePop(true); return true; }
    const step = target.closest<HTMLElement>("[data-calendar-step]");
    if (step) { const to = new Date(month.year, month.month + Number(step.dataset.calendarStep), 1, 12); month = { year: to.getFullYear(), month: to.getMonth() }; paintPopCalendar(page, calendar, month, date); return true; }
    const day = target.closest(".mw-calendar__day")?.closest<HTMLElement>("[data-date]");
    if (day) {
      writePopDate(page, name, day.dataset.date ?? "", time);
      if (name === "planned" || name === "follow" || name === "since") page.closePop(true);
      else { paintPopDate(page, datePop, calendar, timeInput, month, name); place(); calendar.querySelector<HTMLElement>("td.is-selected .mw-calendar__day")?.focus({ preventScroll: true }); }
      return true;
    }
    const at = target.closest<HTMLElement>("[data-todo-time-choice]");
    if (at) { const picked = at.dataset.todoTimeChoice ?? ""; writePopDate(page, name, date || todayOf(page), name === "due" && picked === time ? "" : picked); paintPopDate(page, datePop, calendar, timeInput, month, name); return true; }
    if (target.closest("[data-todo-date-clear]")) { writePopDate(page, name, "", ""); page.closePop(true); }
    return true;
  };
  const signal = page.host?.scope?.signal, listenerOptions = signal ? { signal } : undefined;
  timeInput.addEventListener("change", () => {
    if (!open || !(open.name in DATE_NAMES)) return;
    const { date, time } = dateOf(page, open.name), typed = timeInput.value.trim() ? parseClock(timeInput.value) : "";
    if (typed === null || (!typed && open.name === "remind")) { timeInput.value = time; return; }
    writePopDate(page, open.name, typed ? date || todayOf(page) : date, typed);
    paintPopDate(page, datePop, calendar, timeInput, month, open.name);
  }, listenerOptions);
  const popIme = createImeGuard();
  popIme.bind(host, signal);
  timeInput.addEventListener("keydown", (event) => { if (event.key === "Enter" && !popIme.isActive(event)) { event.preventDefault(); timeInput.blur(); page.closePop(true); } }, listenerOptions);
  linkSearch.addEventListener("input", () => { state.linkPool = []; nextLinkPage = null; page.$("[data-todo-link-list]").replaceChildren(); loadChoices(); }, listenerOptions);
  host.addEventListener("keydown", (event) => { if (event.key === "Escape" && open && !popIme.isActive(event)) { event.stopPropagation(); page.closePop(true); } }, listenerOptions);
  host.addEventListener("focusin", (event) => { if (open && event.target instanceof Node && !open.pop.contains(event.target) && !open.anchor.contains(event.target)) page.closePop(); }, listenerOptions);
  page.$("[data-todo-scroll]").addEventListener("scroll", place, signal ? { passive: true, signal } : { passive: true });
  window.addEventListener("resize", place, listenerOptions);
}

function todoMaterial(page: TodoPage, item: TodoItem) {
  const field = (key: string, value: string) => uiText.text("common.punctuation.label-value", { label: uiText.text(key), value });
  return {
    title: uiText.text("todo.material.title", { title: item.title }),
    text: [
      field("todo.field.what", item.title), field("todo.field.status", page.statusName(item.status)),
      item.due_date ? field("todo.field.due-date", item.due_date + (item.due_time ? ` ${item.due_time}` : "")) : "",
      item.planned_date ? field("todo.field.planned-date-long", item.planned_date) : "",
      item.waiting ? field("todo.field.waiting-who", item.waiting.what ? uiText.text("todo.material.waiting", { who: item.waiting.who, what: item.waiting.what }) : item.waiting.who) : "",
      item.notes ? field("todo.field.notes", item.notes) : "",
      ...item.sources.filter(source => !source.manually_entered).map(source =>
        field("todo.source.title", sourceTitleOf(source) + (source.reason ? uiText.text("common.punctuation.in-parens", { value: source.reason }) : ""))
        + (source.excerpt ? `\n${uiText.text("common.punctuation.quoted", { value: source.excerpt })}` : "")),
      ...item.links.map(link => field("todo.link.title", link.title)),
    ].filter(Boolean).join("\n"),
  };
}

// A textarea exposes CRLF as LF. A date or address edit must not rename the person or rewrite the wait.
function waitingText(page: TodoPage, name: "who" | "what"): string {
  const saved = page.state.selected?.waiting?.[name] ?? "", value = page.field("waiting." + name).value;
  return value === saved.replaceAll("\r\n", "\n").replaceAll("\r", "\n") ? saved : value.trim();
}

// Only editing the address makes it part of the change. A new name cannot inherit the previous person's address.
const addressPatch = (address: string) => ({ contact: address ? { channel: "email", address } : null });

function patchFromEditor(page: TodoPage): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const name of page.state.dirtyKeys) {
    if (name.startsWith("waiting.")) patch.waiting ??= { who: waitingText(page, "who"), what: waitingText(page, "what"), follow_up_on: page.field("waiting.follow_up_on").value || null,
      ...(page.state.dirtyKeys.has("waiting.address") ? addressPatch(page.field("waiting.address").value.trim()) : {}), ...(page.field("waiting.since").value ? { since: page.field("waiting.since").value } : {}) };
    else if (name === "important") patch.important = (page.field("important") as HTMLInputElement).checked;
    else if (name === "remind_at") patch.remind_at = fromLocalInput(page.field("remind_at").value);
    else if (name === "title" || name === "notes") patch[name] = page.field(name).value;
    else patch[name] = page.field(name).value || null;
  }
  return patch;
}

function paintOtherEdits(page: TodoPage): void {
  const item = page.state.selected;
  const title = item?.other_title ? [uiText.text("todo.detail.other-title", { title: item.other_title })] : [];
  const notes = item ? liveMarks(page.field("notes").value, item.notes_marks).map(mark => uiText.text("todo.detail.other-edit", { line: mark.start + 1, text: mark.text.trim() })) : [];
  for (const [box, lines] of [[page.$("[data-todo-title-other]"), title], [page.$("[data-todo-notes-marks]"), notes]] as const) {
    setHtmlIfChanged(box, lines.map(text => renderNote({ text })).join(""));
  }
}

function flushDetail(page: TodoPage, title: HTMLInputElement | HTMLTextAreaElement, notes: HTMLInputElement | HTMLTextAreaElement,
  titleError: (on: boolean) => void, readItem: (id: string, signal?: AbortSignal) => Promise<DetailPayload>): Promise<void> {
  const { el, state } = page;
  return (async () => {
    clearTimeout(state.saveTimer); state.saveTimer = 0;
    while (state.saving) await state.saving;
    const target = state.selected;
    if (!target || !state.dirtyKeys.size) return;
    if (state.dirtyKeys.has("title") && !showsText(title.value)) { titleError(true); throw new Error(uiText.text("todo.error.title-empty")); }
    titleError(false);
    if (state.dirtyKeys.has("waiting.address")) {
      const address = page.field("waiting.address") as HTMLInputElement;
      const invalid = !address.validity.valid || (!!address.value.trim() && !isMailAddress(address.value.trim()));
      address.setAttribute("aria-invalid", String(invalid));
      if (invalid) {
        const message = uiText.text("todo.error.contact-invalid");
        page.detailHint(message);
        throw new Error(message);
      }
    }
    const patch = patchFromEditor(page), read = state.read ?? { revision: target.revision, title: target.title, notes: target.notes }, sent = new Set(state.dirtyKeys);
    state.dirtyKeys = new Set();
    const run = async () => {
      let payload: ItemPayload;
      try { payload = await page.post(target, "", { ...patch, read_revision: read.revision, read_title: read.title, read_notes: read.notes }); }
      catch (error) {
        for (const name of sent) state.dirtyKeys.add(name);
        page.detailFailure(error, (error as { code?: string }).code === "todo.conflict");
        throw error;
      }
      if (!state.selected || state.selected.id !== target.id) return;
      const item = payload.item, next = { ...read };
      state.selected = item;
      for (const name of ["title", "notes"] as const) {
        if (state.dirtyKeys.has(name)) { if (typeof patch[name] === "string") next[name] = patch[name]; continue; }
        const area = name === "title" ? title : notes;
        if (area.value !== item[name]) {
          const start = area.selectionStart ?? 0, end = area.selectionEnd ?? start;
          area.value = item[name];
          area.setSelectionRange(Math.min(start, area.value.length), Math.min(end, area.value.length));
          fitArea(area);
        }
        next[name] = item[name];
      }
      const address = page.field("waiting.address") as HTMLInputElement;
      if (!state.dirtyKeys.has("waiting.address") && address.validity.valid) address.value = item.waiting?.contact?.address ?? "";
      if (!state.dirtyKeys.has("title") && !state.dirtyKeys.has("notes")) next.revision = item.revision;
      state.read = next; el.heading.textContent = item.title;
      paintOtherEdits(page); page.paintDraft(); page.detailHint("");
      void page.load().catch(() => undefined);
      try {
        const detail = await readItem(target.id);
        if (!state.selected || state.selected.id !== target.id) return;
        state.history = detail.history; state.related = detail.related; state.backlinks = detail.backlinks || [];
        renderHistory(page);
      } catch { /* Keep the confirmed save state; later refreshes reload history and backlinks. */ }
    };
    state.saving = run().finally(() => { state.saving = null; page.paintSave(); });
    page.paintSave();
    await state.saving;
  })();
}

/** The open todo: its editor with saving, sources, works, links, popovers and history. */
export function installDetail(page: TodoPage): void {
  const { el, state } = page;
  installWorks(page);
  page.paintDraft = () => paintDraft(page);
  installPops(page);
  const title = page.field("title"), notes = page.field("notes");
  const titleError = (on: boolean) => { title.setAttribute("aria-invalid", String(on)); page.$("[data-todo-title-error]").hidden = !on; };
  page.paintSave = () => {
    const at = state.saving ? "saving" : state.dirtyKeys.size ? "unsaved" : "saved";
    const text = make("span", "", uiText.text(at === "saving" ? "todo.save.saving" : at === "unsaved" ? "todo.save.unsaved" : "todo.save.saved"));
    if (el.saveStatus.dataset.mwState !== at) { el.saveStatus.dataset.mwState = at; el.saveStatus.replaceChildren(text); }
    page.publishContext();
  };
  const toast = page.$("[data-todo-toast]"), listNote = page.showNote;
  let toastTimer = 0, opening = 0, historyDepth = 0;
  page.host?.scope?.own?.(() => { clearTimeout(toastTimer); toastTimer = 0; });
  page.showNote = (text, options = {}) => {
    if (options.failure && isAbort(options.failure.error)) return;
    listNote(text, options);
    clearTimeout(toastTimer);
    toastTimer = 0;
    toast.hidden = !text || el.workspace.hidden;
    const words = page.$("[data-todo-toast-text]");
    toast.firstElementChild?.classList.toggle("is-error", Boolean(options.failure));
    page.$("[data-todo-toast] [data-todo-undo]").hidden = !options.undo;
    if (options.failure) { if (!toast.hidden) molisWorkRequest.toast(words, options.failure.error, text, { ms: 8000, steps: options.failure.steps }); return; }
    words.textContent = text;
    if (options.refresh) {
      for (const node of [el.noteText, words]) {
        const refresh = document.createElement("button");
        refresh.type = "button"; refresh.className = "mw-btn mw-btn--link"; refresh.dataset.todoReadBack = "";
        refresh.textContent = uiText.text("common.directory-list.refresh");
        node.append(refresh);
      }
    }
    if (text && !options.refresh) toastTimer = window.setTimeout(() => { toastTimer = 0; toast.hidden = true; }, options.undo ? 12000 : 4000);
  };
  const fillEditor = (item: TodoItem) => {
    const switching = !state.selected || state.selected.id !== item.id, wasHidden = el.workspace.hidden;
    state.selected = item;
    state.read = { revision: item.revision, title: item.title, notes: item.notes };
    state.dirtyKeys = new Set();
    clearTimeout(state.saveTimer);
    state.saveTimer = 0;
    el.bench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    if (wasHidden) arrive(el.workspace);
    el.heading.textContent = title.value = item.title;
    notes.value = item.notes;
    page.field("due_date").value = item.due_date || "";
    page.field("due_time").value = item.due_time || "";
    page.field("planned_date").value = item.planned_date || "";
    page.field("remind_at").value = toLocalInput(item.remind_at);
    (page.field("important") as HTMLInputElement).checked = item.important;
    page.field("waiting.who").value = item.waiting?.who ?? "";
    page.field("waiting.what").value = item.waiting?.what ?? "";
    page.field("waiting.follow_up_on").value = item.waiting?.follow_up_on ?? "";
    page.field("waiting.since").value = item.waiting?.since ?? "";
    page.field("waiting.address").value = item.waiting?.contact?.address ?? "";
    page.field("waiting.address").removeAttribute("aria-invalid");
    titleError(false); fitArea(title); fitArea(notes);
    if (switching) { page.closePop(); page.$<HTMLDetailsElement>("[data-todo-history-fold]").open = false; page.$("[data-todo-scroll]").scrollTop = 0; toast.hidden = true; state.works = []; state.worksError = null; }
    renderSources(page, item); renderLinks(page, item); renderHistory(page); paintOtherEdits(page); renderWorks(page);
    if (item.status === "waiting") { fitArea(page.field("waiting.who")); fitArea(page.field("waiting.what")); }
    page.detailHint(""); page.paintSave();
    el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]").forEach(row => row.classList.toggle("is-current", row.dataset.todoRow === item.id));
  };
  const detailPath = (id: string) => `/items/${encodeURIComponent(id)}`;
  const readItem = (id: string, signal?: AbortSignal) => page.request<DetailPayload>("GET", detailPath(id) + (id === state.selected?.id && historyDepth ? `?page_size=${historyDepth}` : ""), undefined, signal);
  const adoptDetail = (payload: DetailPayload) => {
    if (state.selected?.id !== payload.item.id) historyDepth = 0;
    state.history = payload.history; state.related = payload.related; state.backlinks = payload.backlinks;
    return payload.item;
  };
  const readForOpen = async (id: string) => {
    const ticket = ++state.detailTicket;
    opening = ticket;
    try { const payload = await readItem(id); return ticket === state.detailTicket ? payload : undefined; }
    finally { if (opening === ticket) opening = 0; }
  };
  page.openDetail = async (id, keepEdits) => {
    const payload = await readForOpen(id);
    // An autosave can finish while this read of the same editor is still in flight.
    if (!payload || (state.selected?.id === id && payload.item.revision < state.selected.revision)) return;
    if (state.selected && (state.dirtyKeys.size || state.saving)) {
      if (keepEdits && state.selected.id === id) state.selected = adoptDetail(payload);
      page.paintSave();
      return;
    }
    fillEditor(adoptDetail(payload));
    await page.loadWorks(payload.item);
  };
  page.reloadDetail = async (id) => {
    const selected = state.selected, draft = state.dirtyKeys;
    if (selected?.id !== id) return false;
    const payload = await readForOpen(id);
    if (!payload || state.selected !== selected || state.dirtyKeys !== draft || state.saving) return false;
    fillEditor(adoptDetail(payload));
    await page.loadWorks(payload.item);
    return true;
  };
  page.moreHistory = async () => {
    const selected = state.selected, cursor = state.history.next_cursor, ticket = state.detailTicket;
    if (!selected || cursor === null) return;
    const payload = await page.request<DetailPayload>("GET", `${detailPath(selected.id)}?${new URLSearchParams({ cursor })}`);
    if (ticket !== state.detailTicket || state.selected?.id !== selected.id || state.history.next_cursor !== cursor) return;
    state.history = { ...payload.history, items: [...state.history.items, ...payload.history.items] };
    historyDepth = state.history.items.length;
    renderHistory(page);
  };
  const hideDetail = () => {
    state.detailTicket++; state.selected = null; page.closePop(); page.closeSide();
    el.bench.setAttribute("data-expanded", "false"); el.workspace.hidden = true;
    el.rowsEl.querySelectorAll(".is-current").forEach(row => row.classList.remove("is-current"));
    page.publishContext();
  };
  page.refreshDetail = async (signal) => {
    const selected = state.selected, ticket = state.detailTicket;
    if (!selected || opening || signal.aborted) return;
    const current = () => !signal.aborted && ticket === state.detailTicket && state.selected === selected;
    let payload: DetailPayload;
    try { payload = await readItem(selected.id, signal); }
    catch (error) {
      if (!current()) return;
      if (statusOf(error) !== 404 && statusOf(error) !== 403) throw error;
      if (state.dirtyKeys.size || state.saving) page.detailFailure(error); else hideDetail();
      return;
    }
    if (!current()) return;
    if (state.dirtyKeys.size || state.saving) { if (payload.item.revision !== selected.revision) page.detailHint(uiText.text("todo.note.changed-elsewhere")); }
    else if (payload.item.revision !== selected.revision || payload.item.reminder_acknowledged_at !== selected.reminder_acknowledged_at) fillEditor(adoptDetail(payload));
    else { state.related = payload.related; state.backlinks = payload.backlinks; renderLinks(page, selected); }
    await page.loadWorks(payload.item, signal);
  };
  page.flush = () => flushDetail(page, title, notes, titleError, readItem);
  page.queueSave = (name) => {
    state.dirtyKeys = new Set(state.dirtyKeys).add(name); page.paintSave(); clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(() => { state.saveTimer = 0; void page.flush().catch(() => undefined); }, name === "title" || name === "notes" || name.startsWith("waiting.") ? 600 : 50);
  };
  page.paintOtherEdits = () => paintOtherEdits(page);
  page.closeDetail = async () => {
    const ticket = ++state.detailTicket;
    // A person can keep typing while a save is in flight. Drain only this editor's changes.
    do {
      await page.flush();
      if (ticket !== state.detailTicket || page.host.scope.signal.aborted) return false;
    } while (state.selected && (state.dirtyKeys.size || state.saving));
    hideDetail();
    return true;
  };
  page.setStatus = async (id, status) => {
    const payload = await page.request<ItemPayload>("POST", `/items/${encodeURIComponent(id)}/status`, { status });
    const titleText = payload.item.title;
    const result = status === "done" ? completedNote(payload) : status === "open" ? uiText.text("todo.note.reopened", { title: titleText }) : uiText.text("todo.note.status-now", { title: titleText, status: page.statusName(status) });
    await showAfterChange(page, result, { ids: [id], undo: undoOf(payload) });
    if (!page.host.scope.alive) return;
    if (state.selected?.id === id) {
      if (status === "waiting") page.field("waiting.who").focus();
      if (status === "done") arrive(page.$<HTMLElement>('[data-todo-pop-open="status"]'));
    }
    if (status === "done") page.settled(() => {
      const row = el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(id)}"]`);
      if (row && typeof window.molisCraft?.celebrate === "function") window.molisCraft.celebrate(row);
    });
  };
  page.material = (item) => todoMaterial(page, item);
}
