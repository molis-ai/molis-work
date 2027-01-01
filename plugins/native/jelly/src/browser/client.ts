import type { DirectoryPageQuery } from "@molis-ai/molis-work-plugin-sdk";
import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { accessLost, createFailureToast, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { recurrenceReadAction, type RecurrenceReading, type RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { mountRecurrenceEditor, type RecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { bindListboxSelection, dateArg, listArg, localDate, mountPluginStage, recurrenceTimingText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND, clockLabel, noteName } from "../ui.js";
import { bindPageEvents } from "./events.js";
import { createNotesController, noteSummaryOf } from "./notes.js";
import { blankNote, call, homeZone, isConflict, isoWeekday, parseClock, shortDate, readPages, repeatPreview, ruleChanged, type Draft, type Failure, type JellyCategory, type JellyHost, type JellyItem, type JellyOccurrence, type JellyRestoreReceipt, type JellySeries, type JellyState, type NoteEditor, type Rows, type Scope } from "./util.js";
import { period, renderAsk, renderBody, renderCategories, renderDay, renderDayNote, renderFilters, renderHead, renderMain, renderNoteEditor, renderNoteRows, renderPanel, renderPeriod, renderShell } from "./views.js";

const uiText = globalThis.t;
const FOCUS_KEYS = ["data-jelly-tab", "data-jelly-mode", "data-jelly-step", "data-jelly-act", "data-jelly-filter", "data-jelly-toggle", "data-jelly-open",
  "data-jelly-day", "data-jelly-note", "data-jelly-note-mode", "data-jelly-note-body", "data-jelly-note-day", "data-jelly-kind", "data-jelly-row",
  "data-jelly-note-step", "data-jelly-note-title", "data-jelly-all-day", "data-jelly-category-name", "data-jelly-category-delete"];

/** What the person can write in the entry's form, as one text to compare. */
const written = (draft: Draft): string =>
  JSON.stringify([draft.title, draft.kind, draft.allDay, draft.start_date, draft.end_date, draft.start_time, draft.end_time,
    draft.reminder_minutes, draft.rule, draft.zone, draft.category_id, draft.notes]);

function buildDraft(entry: JellyOccurrence | null, day: string): Draft {
  const draft: Draft = {
    occurrence: entry, title: entry?.title ?? "", kind: entry?.kind ?? "event", allDay: entry ? entry.start_time === null : false,
    start_date: entry?.start_date ?? day, end_date: entry?.end_date ?? day,
    start_time: entry ? clockLabel(entry.start_time) || "09:00" : "09:00",
    end_time: entry ? clockLabel(entry.end_time) || "10:00" : "10:00",
    reminder_minutes: entry?.reminder_minutes == null ? "" : String(entry.reminder_minutes),
    rule: null, zone: entry?.time_zone ?? null, editingRepeat: false,
    category_id: entry?.category_id ?? "uncategorized", notes: entry?.notes ?? "",
    conflict: false, error: null, busy: false, opened: "",
  };
  draft.opened = written(draft);
  return draft;
}

/** The form as the person left it, read into the draft so a repaint keeps it. */
function readDraftForm(draft: Draft | null, view: HTMLElement): void {
  const form = view.querySelector<HTMLFormElement>("[data-jelly-form]");
  if (!draft || !form) return;
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
  // Text inputs drop line breaks and textareas turn them into LF. Neither is an edit to the stored words.
  const entry = draft.occurrence, title = value("title"), notes = value("notes");
  draft.title = entry && title === entry.title.replaceAll("\r", "").replaceAll("\n", "") ? entry.title : title;
  draft.notes = entry && notes === entry.notes.replaceAll("\r\n", "\n").replaceAll("\r", "\n") ? entry.notes : notes;
  const start = value("start_date"), end = value("end_date");
  // Moving a single-day entry keeps its end with its start. An explicit end is never moved.
  if (start && start !== draft.start_date && end === draft.start_date) {
    const field = form.elements.namedItem("end_date") as HTMLInputElement;
    field.value = start;
  }
  draft.start_date = start;
  draft.end_date = value("end_date");
  draft.category_id = value("category_id") || draft.category_id;
  draft.reminder_minutes = value("reminder_minutes");
  if (!draft.allDay) { draft.start_time = value("start_time"); draft.end_time = value("end_time"); }
}

/** The draft's fields that differ from the entry as read; dates and times travel in pairs, so a moved range lands whole. */
function changedFields(entry: JellyOccurrence, fields: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([key, value]) => entry[key as keyof JellyOccurrence] !== value));
  for (const [a, b] of [["start_date", "end_date"], ["start_time", "end_time"]] as const) {
    if (a in patch || b in patch) { patch[a] = fields[a]; patch[b] = fields[b]; }
  }
  return patch;
}

const focusKey = (element: HTMLElement): string | null => {
  const { jellyColour, jellyCategory } = element.dataset;
  if (jellyColour && jellyCategory) return `[data-jelly-colour="${CSS.escape(jellyColour)}"][data-jelly-category="${CSS.escape(jellyCategory)}"]`;
  const name = FOCUS_KEYS.find(key => element.hasAttribute(key));
  if (name) return `[${name}="${CSS.escape(element.getAttribute(name)!)}"]`;
  const field = element.getAttribute("name");
  return field && element.closest("[data-jelly-form]") ? `[name="${CSS.escape(field)}"]${element instanceof HTMLInputElement && element.type === "radio" ? `[value="${CSS.escape(element.value)}"]` : ""}` : null;
};

function heldFocus(active: HTMLElement, keepTyped: boolean): ((box: HTMLElement) => void) | null {
  const key = focusKey(active);
  if (!key) return null;
  const typed = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
    ? { value: active.value, from: active.selectionStart, to: active.selectionEnd } : null;
  return box => {
    const again = box.querySelector<HTMLElement>(key);
    again?.focus({ preventScroll: true });
    if (!typed || !(again instanceof HTMLTextAreaElement || again instanceof HTMLInputElement)) return;
    if (keepTyped && again.value !== typed.value) again.value = typed.value;
    try { again.setSelectionRange(typed.from, typed.to); } catch { /* not every input keeps a selection */ }
  };
}

function createPainter(host: JellyHost, view: HTMLElement, state: JellyState, hooks: {
  getNoteDays: () => ReadonlySet<string>;
  paintStatus: () => void;
  refresh: () => Promise<void>;
  saveEntry: () => Promise<void>;
  /** The panel was drawn with the repeat editor's box in it, empty. */
  mountRepeat: (box: HTMLElement) => void;
  /** The list was drawn anew, or its rows were. */
  listDrawn: (list: HTMLElement | null, anew: boolean) => void;
  fail: (error: unknown) => void;
}) {
  const { root } = host;
  const contextBefore = root.getAttribute("data-assistant-context");
  const drawn = new WeakMap<Element, string>();
  const part = (name: string) => view.querySelector<HTMLElement>(`[data-jelly-part="${name}"]`);
  const sheets = { panel: view.querySelector<HTMLDialogElement>("[data-jelly-panel]"), categories: view.querySelector<HTMLDialogElement>("[data-jelly-categories]") };
  const showSheet = (sheet: HTMLDialogElement | null, open: boolean): void => {
    if (!sheet || sheet.open === open) return;
    if (open) sheet.showModal(); else sheet.close();
  };
  const setField = (selector: string, value: string): void => {
    const field = view.querySelector<HTMLInputElement>(selector);
    if (field && field.value !== value) field.value = value;
  };
  let quickDay: string | undefined;
  let saidNotice: unknown, saidLoadError: unknown, panelOf: Draft | null = null, saidPanelError: unknown;

  function draw(name: string, html: string, keepTyped = false): boolean {
    const box = part(name);
    if (!box || drawn.get(box) === html) return false;
    const active = document.activeElement;
    const back = active instanceof HTMLElement && box.contains(active) ? heldFocus(active, keepTyped) : null;
    const palette = box.querySelector<HTMLElement>("[data-jelly-palette][open]")?.dataset.jellyPalette;
    const scrolled = box.querySelector("[data-jelly-scroll]")?.scrollTop;
    box.innerHTML = html;
    drawn.set(box, html);
    window.molisEnhanceDateInputs?.(box);
    if (palette) box.querySelector(`[data-jelly-palette="${CSS.escape(palette)}"]`)?.setAttribute("open", "");
    const scroller = scrolled && box.querySelector("[data-jelly-scroll]");
    if (scroller) scroller.scrollTop = scrolled;
    back?.(box);
    return true;
  }

  function shareContext(): void {
    const entry = state.draft?.occurrence, note = state.tab === "notes" ? state.note.note : null;
    const object = entry
      ? { kind: "jelly_item", id: entry.series_id ?? entry.id, version: String(entry.revision), title: entry.title }
      : note ? { kind: "jelly_note", id: note.id, version: String(note.revision), title: noteName(note) } : null;
    const page = { plugin_id: "180d8725-84a4-4575-b313-1b2bc156db5b", surface_title: uiText.text("jelly.directory.name") };
    // Said also when nothing is open: a tab opened for one entry does not mean that it still is.
    root.setAttribute("data-assistant-context", object ? JSON.stringify({ ...page, object, ...(entry?.series_id ? { open_id: entry.id } : {}) }) : contextBefore ?? JSON.stringify(page));
  }

  function paintPanel(): void {
    const draft = state.draft, box = part("panel");
    if (!draft) { panelOf = null; showSheet(sheets.panel, false); return; }
    if (box && draft !== panelOf) drawn.delete(box);
    const redrawn = draw("panel", renderPanel(state, draft));
    const repeat = redrawn && view.querySelector<HTMLElement>("[data-jelly-recurrence]");
    if (repeat) hooks.mountRepeat(repeat);
    const line = view.querySelector<HTMLElement>(".jelly-form-error");
    if (line) {
      line.hidden = !draft.error;
      if (draft.error && (redrawn || saidPanelError !== draft.error)) {
        const retry = () => { if (state.draft === draft && !draft.busy) void hooks.saveEntry().catch(hooks.fail); };
        molisWorkRequest.show(line, draft.error, uiText.text("jelly.error.action-failed"), {
          retry, retry_save: retry, check_result: () => { readDraftForm(state.draft, view); void hooks.refresh().catch(hooks.fail); },
        });
      }
    }
    saidPanelError = draft.error;
    if (!draft.editingRepeat && box) {
      for (const input of box.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input, textarea, button:not([data-jelly-save])"))
        input.disabled = draft.busy;
    }
    for (const field of view.querySelectorAll<HTMLElement>("[data-jelly-form] [name]")) {
      if (field.getAttribute("name") === draft.invalid) field.setAttribute("aria-invalid", "true"); else field.removeAttribute("aria-invalid");
    }
    showSheet(sheets.panel, true);
    if (draft !== panelOf) view.querySelector<HTMLInputElement>("[data-jelly-form] [name=title]")?.focus();
    panelOf = draft;
  }

  /** `keepTyped`: something changed elsewhere, so a name half typed here is not taken back to what was read. */
  function paint(keepTyped = false): void {
    const notice = view.querySelector<HTMLElement>("[data-jelly-notice]");
    if (notice) {
      notice.hidden = !state.notice;
      if (state.notice && state.notice !== saidNotice) molisWorkRequest.show(notice, state.notice.error, uiText.text("jelly.sync.gone"));
      saidNotice = state.notice;
    }
    const calendar = state.tab === "calendar";
    draw("head", renderHead(state));
    setField("[data-jelly-search]", state.query);
    const framed = draw("body", renderBody(state));
    if (calendar) {
      draw("period", renderPeriod(state));
      draw("filters", renderFilters(state), keepTyped);
      const rows = draw("main", renderMain(state, hooks.getNoteDays()));
      if (framed || rows) hooks.listDrawn(view.querySelector<HTMLElement>("[data-jelly-list]"), framed);
      draw("day", renderDay(state));
      if (framed || quickDay !== state.selected) {
        quickDay = state.selected;
        setField("[data-jelly-quick]", state.quickDrafts.get(quickDay) ?? "");
      }
      draw("day-note", renderDayNote(state));
    } else {
      setField("[data-jelly-note-search]", state.noteQuery);
      view.querySelector(".jelly-notes")?.toggleAttribute("data-open", Boolean(state.note.note || state.note.dirty || state.note.open));
      draw("rows", renderNoteRows(state));
      draw("note", renderNoteEditor(state));
      setField("[data-jelly-note-day]", state.note.day ?? "");
      const day = view.querySelector<HTMLElement>("[data-jelly-date-label]");
      if (day) day.textContent = state.note.day
        ? uiText.text("common.generated.formatted", { value: dateArg(state.note.day, "date") })
        : uiText.text("jelly.note.pin-day");
      const jump = view.querySelector<HTMLElement>("[data-jelly-act=goto-day]");
      if (jump) jump.hidden = !state.note.day;
      const tools = view.querySelector<HTMLElement>("#jelly-note-menu-button");
      if (tools) tools.hidden = !state.note.note && !state.note.day;
      const remove = view.querySelector<HTMLElement>("[data-jelly-act=delete-note]");
      if (remove) remove.hidden = !state.note.note;
    }
    const loadError = view.querySelector<HTMLElement>("[data-jelly-load-error]");
    if (loadError && (framed || saidLoadError !== state.error))
      molisWorkRequest.show(loadError, state.error, uiText.text("jelly.load.failed-text"), { retry: () => void hooks.refresh().catch(hooks.fail) });
    saidLoadError = state.error;
    hooks.paintStatus();
    paintPanel();
    if (state.categoriesOpen) draw("categories", renderCategories(state), keepTyped);
    showSheet(sheets.categories, state.categoriesOpen);
    shareContext();
  }

  function refuse(draft: Draft, message: string, field?: string): void {
    draft.error = new Error(message);
    draft.invalid = field;
    paintPanel();
    if (field) view.querySelector<HTMLElement>(`[data-jelly-form] [name="${field}"]`)?.focus();
  }

  async function closePanel(ask = true): Promise<boolean> {
    readDraftForm(state.draft, view);
    const draft = state.draft;
    if (!draft) return true;
    if (draft.busy) return false;
    const box = view.querySelector<HTMLDialogElement>("[data-jelly-confirm]"), ok = box?.querySelector<HTMLElement>("[data-confirm-ok]");
    if (ask && written(draft) !== draft.opened && box && ok && !await host.confirmBox(box, ok)) return false;
    if (state.draft !== draft) return false;
    state.draft = null;
    paint();
    return true;
  }

  return { paint, paintPanel, refuse, closePanel };
}

interface EntryCtx {
  host: JellyHost;
  view: HTMLElement;
  state: JellyState;
  work: ReturnType<typeof createPageWork>;
  paint: () => void;
  paintPanel: () => void;
  closePanel: (ask?: boolean) => Promise<boolean>;
  refuse: (draft: Draft, message: string, field?: string) => void;
  refresh: () => Promise<void>;
  toast: (message: string, undo?: () => void) => void;
  fail: (error: unknown) => void;
  failureToast: ReturnType<typeof createFailureToast>;
  calendarSeq: number;
  adding: boolean;
  pendingToggles: number;
  toggling: Set<string>;
  /** Asks one question over the page; the answer's place among its options, or null when it was closed. */
  ask: (question: Parameters<typeof renderAsk>[0]) => Promise<number | null>;
}

const landEntry = (view: HTMLElement, id: string): void => {
  if (!window.molisCraft) return;
  for (const node of view.querySelectorAll(`[data-jelly-open="${CSS.escape(id)}"], [data-jelly-row="${CSS.escape(id)}"]`)) window.molisCraft?.land(node);
};

async function loadCalendar(ctx: EntryCtx, signal: AbortSignal): Promise<void> {
  const { state, host } = ctx;
  const range = period(state), seq = ++ctx.calendarSeq;
  const current = () => !signal.aborted && seq === ctx.calendarSeq && state.tab === "calendar";
  state.load = state.loaded ? state.load : "loading";
  try {
    let categories: JellyCategory[] = [];
    const calendar = await readPages<JellyOccurrence>(async cursor => {
      const page = await call<Page<JellyOccurrence> & { categories: JellyCategory[] }>(host, "jelly.calendar.list", { ...range, cursor });
      if (cursor === null) categories = page.categories;
      return page;
    }, current);
    if (!calendar || !current()) return;
    state.categories = categories;
    for (const id of state.filter) if (!categories.some(category => category.id === id)) state.filter.delete(id);
    state.occurrences = [...new Map(calendar.items.map(entry => [entry.id, entry])).values()];
    state.loaded = range;
    state.load = "ready";
    state.error = null;
  } catch (error) {
    if (!current() || isAbort(error)) return;
    if (accessLost(error)) { state.loaded = null; state.occurrences = []; }
    // The days on screen were read before: they stay, and the failure is said at the foot of the page.
    else if (state.loaded?.start === range.start && state.loaded.end === range.end) {
      state.load = "ready";
      ctx.failureToast(error, uiText.text("jelly.load.failed-text"), { retry: () => void ctx.refresh().catch(ctx.fail) });
      return;
    }
    state.load = "failed";
    state.error = error;
  }
}

export function createEntryOpener(state: Pick<JellyState, "occurrences" | "selected" | "draft" | "tab">,
  signal: AbortSignal, read: (id: string) => Promise<{ series?: JellySeries }>, closePanel: () => Promise<boolean>) {
  let opening = 0;
  async function openEntry(id: string, target?: { series: JellySeries | undefined; current(): boolean }): Promise<void> {
    const request = ++opening;
    const current = () => request === opening && !signal.aborted && state.tab === "calendar" && !state.draft && target?.current() !== false;
    if (state.draft?.occurrence?.id === id) return;
    if (state.draft && !await closePanel()) return;
    const entry = state.occurrences.find(occurrence => occurrence.id === id);
    if (!entry || !current()) return;
    const draft = buildDraft(entry, state.selected);
    if (entry.series_id) {
      // An empty rule on a saved series means the person chose to stop it. Never publish a draft while its rule is still unknown.
      const series = target?.series?.id === entry.series_id && target.series.revision === entry.revision
        ? target.series : (await read(entry.series_id)).series;
      if (!current()) return;
      if (!series) throw new Error(uiText.text("jelly.error.series-missing"));
      draft.series = series;
      draft.rule = series.rule;
      draft.zone = series.time_zone;
      draft.opened = written(draft);
    }
    state.draft = draft;
  }
  return { openEntry, draftFor: (entry: JellyOccurrence | null, day = state.selected) => { opening++; return buildDraft(entry, day); } };
}

function repeatRequest(draft: Draft): string {
  const value = written(draft);
  if (draft.repeatSave?.written !== value) draft.repeatSave = { written: value, request_id: crypto.randomUUID() };
  return draft.repeatSave.request_id;
}

async function saveEntry(ctx: EntryCtx): Promise<void> {
  const { state, view, host } = ctx;
  readDraftForm(state.draft, view);
  const draft = state.draft!;
  if (draft.busy) return;
  if (!draft.title.trim()) return ctx.refuse(draft, uiText.text("jelly.error.title-required"), "title");
  if (!draft.start_date || !draft.end_date)
    return ctx.refuse(draft, uiText.text("jelly.error.dates-required"), !draft.start_date ? "start_date" : "end_date");
  const end = draft.end_date;
  if (end < draft.start_date) return ctx.refuse(draft, uiText.text("jelly.error.end-before-start-date"), "end_date");
  const schedule = {
    start_date: draft.start_date, end_date: end,
    reminder_minutes: draft.reminder_minutes === "" ? null : Number(draft.reminder_minutes),
    start_time: draft.allDay ? null : parseClock(draft.start_time),
    end_time: draft.allDay ? null : parseClock(draft.end_time),
  };
  if (schedule.reminder_minutes !== null && (!Number.isInteger(schedule.reminder_minutes) || schedule.reminder_minutes < 0 || schedule.reminder_minutes > 10_080))
    return ctx.refuse(draft, uiText.text("jelly.error.reminder-range"), "reminder_minutes");
  if (!draft.allDay) {
    if (schedule.start_time === null || schedule.end_time === null)
      return ctx.refuse(draft, uiText.text("jelly.error.times-together"), schedule.start_time === null ? "start_time" : "end_time");
    if (end === draft.start_date && schedule.end_time <= schedule.start_time)
      return ctx.refuse(draft, uiText.text("jelly.error.time-order"), "end_time");
  }
  const fields = { title: draft.title.trim(), kind: draft.kind, category_id: draft.category_id, notes: draft.notes, ...schedule };
  const entry = draft.occurrence, before = draft.series;
  const newRule = ruleChanged(draft);
  const patch = entry ? changedFields(entry, fields) : {};
  let scope: Scope = "thisAndFuture";
  // A changed rule is for this one and later ones by what it is. Any other change to one of several asks which it is for.
  if (entry?.series_id && draft.rule && !newRule && Object.keys(patch).length) {
    const date = shortDate(entry.start_date), answer = await ctx.ask({
      title: uiText.text("jelly.scope.ask-change", { title: entry.title }), note: uiText.text("jelly.scope.ask-note", { rule: recurrenceTimingText({ rule: before!.rule }), date }),
      options: [{ label: uiText.text("jelly.scope.change-one"), hint: uiText.text("jelly.scope.change-one-hint", { date: shortDate(draft.start_date) }) },
        { label: uiText.text("jelly.scope.change-rest"), hint: uiText.text("jelly.scope.change-rest-hint", { date: shortDate(draft.start_date) }) }, { label: uiText.text("jelly.scope.change-none") }],
    });
    if (state.draft !== draft || draft.busy) return;
    if (answer === null || answer === 2) return;
    scope = answer === 0 ? "onlyThis" : "thisAndFuture";
  }
  draft.busy = true;
  draft.error = null;
  draft.invalid = undefined;
  ctx.paintPanel();
  try {
    let created: string | undefined;
    if (!entry) {
      if (draft.rule) await call(host, "jelly.series.create", { series: { ...fields, rule: draft.rule, time_zone: draft.zone } });
      else created = (await call<{ item?: JellyItem }>(host, "jelly.item.create", { item: { ...fields, time_zone: homeZone() } })).item?.id;
    } else if (entry.series_id && !draft.rule) {
      await stopRepeating(ctx, entry, patch, repeatRequest(draft));
    } else if (entry.series_id) {
      if (newRule) Object.assign(patch, { rule: draft.rule, time_zone: draft.zone });
      if (Object.keys(patch).length) await call(host, "jelly.series.update", { id: entry.series_id, original_date: entry.original_date, scope, patch });
    } else if (draft.rule) {
      await call(host, "jelly.item.repeat", { id: entry.id, patch, rule: draft.rule, request_id: repeatRequest(draft),
        ...(draft.zone === entry.time_zone ? {} : { time_zone: draft.zone }) });
    } else if (Object.keys(patch).length) await call(host, "jelly.item.update", { id: entry.id, patch });
    state.draft = null;
    if (!state.dayNote.dirty && !state.dayNote.saving && !state.dayNote.conflict) {
      const { start, end: last } = period(state);
      state.selected = draft.start_date;
      if (state.selected < start || state.selected > last) state.anchor = state.selected;
    }
    ctx.paint();
    await ctx.refresh();
    if (created) landEntry(view, created);
  } catch (error) {
    draft.busy = false;
    if (isConflict(error)) draft.conflict = true;
    else if (!isAbort(error)) draft.error = error;
    ctx.paint();
  }
}

/** "Do not repeat": this occurrence stays as an entry of its own, the ones before it stay as they are, and later ones go. Undo brings the series back. */
async function stopRepeating(ctx: EntryCtx, entry: JellyOccurrence, patch: Record<string, unknown>, request_id: string): Promise<void> {
  const { item, undo } = await call<{ item: JellyItem; undo?: unknown }>(ctx.host, "jelly.series.stop",
    { id: entry.series_id, original_date: entry.original_date, patch, request_id });
  const message = uiText.text("jelly.repeat.stopped", { date: shortDate(item.start_date) });
  if (!undo) { ctx.host.showToast(message); return; }
  ctx.toast(message, () => {
    void call(ctx.host, "jelly.series.resume", undo).then(() => ctx.refresh()).catch(ctx.fail);
  });
}

async function undoRows(ctx: EntryCtx, rows: JellyRestoreReceipt): Promise<void> {
  try {
    const { rows: restored, skipped } = await call<{ rows: Required<Rows>; skipped: string[] }>(ctx.host, "jelly.restore", { rows });
    await ctx.refresh();
    if (skipped.length) ctx.host.showToast(uiText.text("jelly.undo.partial", {
      restored: Object.values(restored).reduce((count, group) => count + group.length, 0), skipped: skipped.length,
    }));
  } catch (error) {
    if (isConflict(error)) ctx.failureToast(error, uiText.text("jelly.undo.changed"));
    else ctx.fail(error);
  }
}

async function deleteEntry(ctx: EntryCtx, entry: JellyOccurrence): Promise<void> {
  let scope: Scope = "onlyThis";
  if (entry.series_id) {
    const rule = ctx.state.draft?.series?.rule, date = shortDate(entry.start_date);
    const answer = await ctx.ask({ title: uiText.text("jelly.scope.ask-delete", { title: entry.title }), note: rule ? uiText.text("jelly.scope.ask-note", { rule: recurrenceTimingText({ rule }), date }) : "",
      options: [{ label: uiText.text("jelly.scope.delete-one", { date }) }, { label: uiText.text("jelly.scope.delete-rest") }, { label: uiText.text("jelly.scope.delete-none") }] });
    if (answer === null || answer === 2) return;
    scope = answer === 0 ? "onlyThis" : "thisAndFuture";
  }
  const { restore } = entry.series_id
    ? await call<{ restore: JellyRestoreReceipt }>(ctx.host, "jelly.series.delete", { id: entry.series_id, original_date: entry.original_date, scope })
    : await call<{ restore: JellyRestoreReceipt }>(ctx.host, "jelly.item.delete", { id: entry.id });
  ctx.state.draft = null;
  ctx.paint();
  await ctx.refresh();
  ctx.toast(uiText.text("jelly.item.deleted", { title: entry.title }), () => { void undoRows(ctx, restore); });
}

/** One change to every entry picked in the list. Among several, a repeating one deleted asks first which of its times go. */
async function changePicked(ctx: EntryCtx, change: "complete" | "delete" | "move", day?: string): Promise<void> {
  const { state } = ctx;
  let picked = state.occurrences.filter(entry => state.picked.has(entry.id));
  if (!picked.length) return;
  let scope: Scope = "onlyThis";
  const repeating = change === "delete" ? picked.filter(entry => entry.series_id) : [];
  if (repeating.length) {
    const others = picked.length - repeating.length;
    const answer = await ctx.ask({ title: uiText.text("jelly.batch.ask-title", { count: picked.length }), note: uiText.text("jelly.batch.ask-note", { titles: listArg([...new Set(repeating.map(entry => entry.title))]) }),
      options: [{ label: uiText.text("jelly.batch.ask-one") }, { label: uiText.text("jelly.batch.ask-rest") }, { label: uiText.text(others ? "jelly.batch.ask-others" : "jelly.scope.delete-none") }] });
    if (answer === null || (answer === 2 && !others)) return;
    if (answer === 2) picked = picked.filter(entry => !entry.series_id);
    scope = answer === 1 ? "thisAndFuture" : "onlyThis";
  }
  const entries = picked.map(entry => entry.id);
  const { changed, restore } = change === "delete"
    ? await call<{ changed: number; restore: JellyRestoreReceipt }>(ctx.host, "jelly.entries.delete", { entries, scope })
    : await call<{ changed: number; restore: JellyRestoreReceipt }>(ctx.host, "jelly.entries.change", { entries, change, ...(day ? { start_date: day } : {}) });
  state.picked.clear();
  await ctx.refresh();
  ctx.toast(change === "complete" ? uiText.text("jelly.batch.completed", { count: changed }) : change === "delete" ? uiText.text("jelly.batch.deleted", { count: changed })
    : uiText.text("jelly.batch.moved", { count: changed, date: dateArg(day!, "month-day") }), () => { void undoRows(ctx, restore); });
}

/** Done shows at once and is written after; a write that fails takes the mark back and says why. */
async function toggleDone(ctx: EntryCtx, entry: JellyOccurrence): Promise<void> {
  if (ctx.toggling.has(entry.id)) return;
  ctx.toggling.add(entry.id);
  ctx.pendingToggles += 1;
  const completed = entry.completed_at === null;
  const mark = (completed_at: string | null): void => {
    ctx.state.occurrences = ctx.state.occurrences.map(row => row.id === entry.id ? { ...row, completed_at } : row);
    ctx.paint();
  };
  ctx.calendarSeq += 1;
  mark(completed ? new Date().toISOString() : null);
  let failed: unknown = null, didFail = false;
  try {
    await ctx.work.inTurn(async () => {
      try {
        if (entry.series_id) await call(ctx.host, "jelly.series.update", { id: entry.series_id, original_date: entry.original_date, scope: "onlyThis", patch: { completed } });
        else await call(ctx.host, "jelly.item.update", { id: entry.id, patch: { completed } });
      } catch (error) {
        didFail = true;
        failed = error;
        if (!ctx.host.scope.signal.aborted) mark(entry.completed_at);
      } finally {
        ctx.toggling.delete(entry.id);
        ctx.pendingToggles -= 1;
      }
      if (ctx.pendingToggles === 0 && !ctx.host.scope.signal.aborted) {
        if (didFail) void ctx.refresh().catch(() => {});
        else await ctx.refresh();
      }
    });
  } catch (error) {
    if (ctx.toggling.delete(entry.id)) ctx.pendingToggles -= 1;
    throw error;
  }
  if (didFail) throw failed;
}

async function quickAdd(ctx: EntryCtx, input: HTMLInputElement): Promise<void> {
  const typed = input.value, title = typed.trim(), day = ctx.state.selected;
  if (!title || ctx.adding) return;
  ctx.adding = true;
  try {
    const { item } = await call<{ item?: JellyItem }>(ctx.host, "jelly.item.create", { item: { title, kind: "task", start_date: day, time_zone: homeZone() } });
    if (ctx.state.quickDrafts.get(day) === typed) ctx.state.quickDrafts.delete(day);
    if (day === ctx.state.selected) {
      const field = ctx.view.querySelector<HTMLInputElement>("[data-jelly-quick]") ?? input;
      if (field.value === typed) field.value = "";
    }
    await ctx.refresh();
    if (item && day === ctx.state.selected) landEntry(ctx.view, item.id);
  } finally {
    ctx.adding = false;
  }
}

async function saveCategory(ctx: EntryCtx, id: string, patch: { name?: string; color?: string }): Promise<void> {
  const category = ctx.state.categories.find((entry) => entry.id === id);
  if (!category) return;
  try {
    await call(ctx.host, "jelly.category.save", { id, ...patch, read_revision: category.revision, read_name: category.name });
  } catch (error) {
    if (isConflict(error)) ctx.failureToast(error, uiText.text("jelly.conflict.category"));
    else ctx.fail(error);
  }
  await ctx.refresh();
}

async function deleteCategory(ctx: EntryCtx, id: string): Promise<void> {
  const category = ctx.state.categories.find((entry) => entry.id === id);
  if (!category) return;
  const { restore } = await call<{ restore: JellyRestoreReceipt }>(ctx.host, "jelly.category.delete", { id });
  ctx.state.filter.delete(id);
  await ctx.refresh();
  ctx.toast(uiText.text("jelly.category.deleted", { name: category.name }), () => { void undoRows(ctx, restore); });
}

/** The question dialog: its answers are its buttons, or their numbers. */
function createAsk(view: HTMLElement): EntryCtx["ask"] {
  const dialog = view.querySelector<HTMLDialogElement>("[data-jelly-ask]")!, form = dialog.querySelector("form")!;
  return question => new Promise(resolve => {
    form.innerHTML = renderAsk(question);
    dialog.returnValue = "";
    const buttons = form.querySelectorAll<HTMLButtonElement>("button");
    const onKey = (event: KeyboardEvent) => {
      const button = /^[1-9]$/u.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey ? buttons[Number(event.key) - 1] : undefined;
      if (button) { event.preventDefault(); dialog.close(button.value); }
    };
    dialog.addEventListener("keydown", onKey);
    dialog.addEventListener("close", () => { dialog.removeEventListener("keydown", onKey); resolve(dialog.returnValue === "" ? null : Number(dialog.returnValue)); }, { once: true });
    dialog.showModal();
  });
}

/** The shared repeat editor over the entry's form. It is there while the panel shows its box, and goes with it. */
function createRepeatPanel(host: JellyHost, view: HTMLElement, state: JellyState, paint: () => void) {
  let editor: RecurrenceEditor | undefined, life: AbortController | undefined, readable: boolean | undefined;
  const reads = async (): Promise<boolean> => (await host.actionAvailability({ capability_id: recurrenceReadAction.capability_id })).available;
  return {
    open(refuse: EntryCtx["refuse"]): void {
      const draft = state.draft;
      if (!draft) return;
      // Whether a sentence can be read decides if its line is drawn, so it is known before the editor opens.
      void reads().catch(() => false).then(can => {
        if (state.draft !== draft || draft.busy) return;
        readDraftForm(draft, view);
        if (!draft.start_date) return refuse(draft, uiText.text("jelly.error.dates-required"), "start_date");
        readable = can;
        draft.editingRepeat = true;
        paint();
      });
    },
    mount(box: HTMLElement): void {
      const draft = state.draft!;
      life?.abort();
      life = new AbortController();
      const rule: RecurrenceRule = draft.rule ?? { unit: "week", every: 1, weekdays: [isoWeekday(draft.start_date)] };
      editor = mountRecurrenceEditor(box, {
        value: { rule, start: draft.start_date, time: draft.allDay ? null : draft.start_time, time_zone: draft.zone },
        signal: AbortSignal.any([host.scope.signal, life.signal]), timeElsewhere: true,
        preview: proposed => repeatPreview(draft, proposed),
        onChange: () => { const done = view.querySelector<HTMLButtonElement>('[data-jelly-act="repeat-done"]'); if (done) done.disabled = !editor?.usable(); },
        ...(readable ? { read: (text: string) => host.invokeAction<RecurrenceReading>({ capability_id: recurrenceReadAction.capability_id }, { text, start: draft.start_date }, { readOnly: true }) } : {}),
      });
    },
    close(outcome: "back" | "done" | "stop"): void {
      const draft = state.draft;
      if (!draft?.editingRepeat || (outcome === "done" && !editor?.usable())) return;
      if (outcome === "done") { const value = editor!.value(); draft.rule = value.rule; draft.zone = value.time_zone; }
      if (outcome === "stop") { draft.rule = null; draft.zone = draft.occurrence?.time_zone ?? null; }
      life?.abort();
      editor = undefined;
      draft.editingRepeat = false;
      paint();
      view.querySelector<HTMLElement>('[data-jelly-act="repeat"]')?.focus();
    },
  };
}

/** Picking several entries in the list, on the SDK's one way of doing it. The list is drawn anew with its tab, so it is bound again then. */
function createPicking(host: JellyHost, view: HTMLElement, state: JellyState, open: (id: string) => void) {
  let refresh: (() => void) | undefined, life: AbortController | undefined;
  return (list: HTMLElement | null, anew: boolean): void => {
    if (!list) { life?.abort(); life = undefined; refresh = undefined; state.picked.clear(); return; }
    if (anew || !refresh) {
      life?.abort();
      life = new AbortController();
      const bar = view.querySelector<HTMLElement>("[data-jelly-bar]");
      refresh = bindListboxSelection(list, {
        signal: AbortSignal.any([host.scope.signal, life.signal]), selected: state.picked, keyOf: row => row.dataset.jellyRow!, action: "[data-jelly-toggle]", checkbox: "[data-jelly-pick]", bar,
        open: id => {
          if (!list.hasAttribute("data-selecting")) return open(id);
          if (state.picked.has(id)) state.picked.delete(id); else state.picked.add(id);
          refresh?.();
        },
        onChange: rows => {
          if (!rows.length && list.hasAttribute("data-picking")) {
            list.removeAttribute("data-selecting");
            view.querySelector("[data-jelly-act=pick]")?.setAttribute("aria-pressed", "false");
          }
          list.toggleAttribute("data-picking", rows.length > 0);
          if (!bar) return;
          bar.hidden = rows.length === 0;
          const count = bar.querySelector<HTMLElement>("[data-selection-count]");
          if (count) count.textContent = rows.length ? uiText.text("jelly.batch.count", { count: rows.length }) : "";
        },
      });
    }
    refresh();
  };
}

function createEntryOps(deps: Omit<EntryCtx, "calendarSeq" | "adding" | "pendingToggles" | "toggling">) {
  const ctx: EntryCtx = { ...deps, calendarSeq: 0, adding: false, pendingToggles: 0, toggling: new Set() };
  return {
    loadCalendar: (signal: AbortSignal) => loadCalendar(ctx, signal),
    ...createEntryOpener(ctx.state, ctx.host.scope.signal, id => call(ctx.host, "jelly.item.get", { id }), ctx.closePanel),
    saveEntry: () => saveEntry(ctx),
    undo: (rows: JellyRestoreReceipt) => undoRows(ctx, rows),
    deleteEntry: (entry: JellyOccurrence) => deleteEntry(ctx, entry),
    changePicked: (change: "complete" | "delete" | "move", day?: string) => changePicked(ctx, change, day),
    toggleDone: (entry: JellyOccurrence) => toggleDone(ctx, entry),
    quickAdd: (input: HTMLInputElement) => quickAdd(ctx, input),
    saveCategory: (id: string, patch: { name?: string; color?: string }) => saveCategory(ctx, id, patch),
    deleteCategory: (id: string) => deleteCategory(ctx, id),
  };
}

export function bindSelectItem(host: JellyHost, state: JellyState, deps: {
  run: (work: () => Promise<unknown> | unknown) => void;
  show: (change: () => void) => Promise<void>;
  paint: () => void;
  leaveOverlays: () => Promise<boolean>;
  saveNote: (editor: NoteEditor) => Promise<void>;
  openNote: (id: string, selected?: () => boolean) => Promise<boolean>;
  loadNotes: () => Promise<void>;
  openEntry: ReturnType<typeof createEntryOpener>["openEntry"];
}): void {
  const { root } = host;
  let selection = 0;
  root.addEventListener("molis-work:select-item", (event) => {
    const request = ++selection, current = () => request === selection && !host.scope.signal.aborted;
    const detail = (event as CustomEvent<{ itemId?: unknown; view?: unknown; quiet?: unknown; directory?: DirectoryPageQuery } | null>).detail;
    if (detail?.directory) {
      event.preventDefault();
      const query = detail.directory.search ?? "";
      deps.run(async () => {
        if (!await deps.leaveOverlays() || !current()) return;
        await deps.show(() => {
          if (!current()) return;
          state.tab = "notes";
          state.note = blankNote();
          delete state.fromDay;
          state.noteQuery = query;
        });
      });
      return;
    }
    const id = detail?.itemId, quiet = detail?.quiet === true;
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    deps.run(async () => {
      if (detail?.view !== "notes" && state.draft?.occurrence && (state.draft.occurrence.id === id || state.draft.occurrence.series_id === id)) return;
      if (quiet && (state.draft || state.categoriesOpen)) return;
      if (!await deps.leaveOverlays() || !current()) return;
      const calendar = detail?.view === "calendar";
      if (!calendar && state.tab === "calendar") {
        await deps.saveNote(state.dayNote);
        if (!current() || state.dayNote.conflict) return;
      }
      // A refused read is said as the platform says it, never as gone (VUX-12).
      let refused = false, reason: unknown;
      const settle = (error: unknown): null => {
        if (!current()) return null;
        const failure = error as Failure | null;
        reason = error;
        refused = Boolean(host.readRefusal(failure?.status ?? 0, failure?.code));
        if (refused || failure?.status === 404 || failure?.code === "jelly.not_found") return null;
        throw error;
      };
      if (!calendar) {
        try {
          if (!await deps.openNote(id, current) || !current()) return;
          await deps.loadNotes();
          if (!current()) return;
          const selected = state.note.note;
          if (selected && !state.noteQuery && !state.notes.some(note => note.id === selected.id)) state.notes.unshift(noteSummaryOf(selected));
          delete state.fromDay;
          delete state.selection;
          state.noteOrder = state.notes.map(row => row.id);
          state.notice = null;
          state.tab = "notes";
          deps.paint();
          return;
        } catch (error) {
          if (!current()) return;
          settle(error); /* not a note: an entry */
        }
      }
      const found = refused || detail?.view === "notes" ? null : await call<{ item?: JellyItem; series?: JellySeries }>(host, "jelly.item.get", { id }).catch(settle);
      if (!current()) return;
      const unreadable = () => {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
        if (!quiet || refused) { state.notice = { error: reason }; deps.paint(); }
      };
      const entry = found?.item ?? found?.series;
      if (!entry) return unreadable();
      // The original day identifies an occurrence even after it moves. Never replace a deleted target with another day.
      const named = found?.series && id.split("@")[1], today = localDate();
      if (calendar && found?.series && (!named || found.series.exceptions[named]?.deleted)) return unreadable();
      const day = found?.item ? entry.start_date : named ? found.series!.exceptions[named]?.patch?.start_date ?? named : entry.start_date > today ? entry.start_date : today;
      let shown = false;
      await deps.show(() => {
        if (!current() || state.draft) return;
        shown = true;
        state.notice = null;
        state.tab = "calendar";
        state.anchor = state.selected = day;
      });
      const selected = () => current() && state.tab === "calendar" && state.selected === day;
      if (!shown || !selected() || state.load !== "ready" || state.draft || !(found?.item || named)) return;
      if (!state.occurrences.some(row => row.id === id)) return unreadable();
      await deps.openEntry(id, { series: found?.series, current: selected });
      if (selected()) deps.paint();
    });
  });
}

/**
 * The Jelly page (batch 112, plan B): the calendar with the chosen day beside it, and the notes. Every change is one of Jelly's own actions on one
 * row: a note or category is saved at the revision the page read, an entry sends only the fields changed here; a deletion is undone from the
 * workbench's toast, and a row changed or deleted elsewhere asks for that row alone.
 */
export function mountJelly(host: JellyHost): void {
  const { root, scope } = host;
  root.dataset.stageCustomLayout = "";
  mountPluginStage(root, { dataset: "jelly", label: uiText.text("jelly.directory.name"), body: `<div class="jelly-page" data-jelly-page></div>` });
  const view = root.querySelector<HTMLElement>("[data-jelly-page]")!;
  view.innerHTML = renderShell();
  const ime = createImeGuard();
  ime.bind(view, scope.signal);
  const composing = new WeakSet<EventTarget>();
  const work = createPageWork(root);
  const today = localDate();
  const state: JellyState = {
    tab: "calendar", mode: "month", anchor: today, selected: today, categories: [], occurrences: [], loaded: null,
    filter: new Set(), query: "", load: "loading", error: null, draft: null, dayNote: blankNote(), note: blankNote(),
    notes: [], notesCursor: null, noteQuery: "", noteRead: false, notesRead: false, categoriesOpen: false, picked: new Set(), quickDrafts: new Map(), notice: null,
  };
  const toast = (message: string, undo?: () => void) => host.showToast(message, undo ? { undo } : undefined);
  const failureToast = createFailureToast(root, scope);
  const fail = (error: unknown) => failureToast(error, uiText.text("jelly.error.action-failed"));
  const run = (task: () => Promise<unknown> | unknown) => { void Promise.resolve().then(task).catch(fail); };

  let notes!: ReturnType<typeof createNotesController>;
  let entries!: ReturnType<typeof createEntryOps>;
  const repeat = createRepeatPanel(host, view, state, () => painter.paint());
  const inspect = async (id: string): Promise<void> => {
    const row = state.occurrences.find(item => item.id === id);
    if (!row) return;
    if (row.start_date > state.selected || row.end_date < state.selected) {
      const selected = state.loaded && row.start_date < state.loaded.start ? state.loaded.start : row.start_date;
      await show(() => { state.selected = selected; });
      if (state.selected !== selected) return;
    }
    await entries.openEntry(id);
    painter.paint();
  };
  const picking = createPicking(host, view, state, id => run(() => inspect(id)));
  const painter = createPainter(host, view, state, {
    getNoteDays: () => notes.getNoteDays(),
    paintStatus: () => notes.paintStatus(),
    refresh: () => refresh(),
    saveEntry: () => entries.saveEntry(),
    mountRepeat: repeat.mount,
    listDrawn: picking,
    fail,
  });
  notes = createNotesController({ host, view, state, composing, paint: painter.paint, fail, toast, undo: rows => entries.undo(rows) });

  async function refresh(event?: RefreshEvent): Promise<void> {
    const signal = event?.signal ?? scope.signal, target = event?.target, tab = state.tab;
    const topics = target?.topics ?? ["self"];
    if (signal.aborted || !topics.some(topic => topic === "self" || topic === "view:jelly")) return;
    const subjects = target?.subjects;
    const affects = (kind: string) => !subjects?.length || subjects.some(subject => subject.kind === kind);
    const reads: Promise<void>[] = [];
    if (tab === "calendar") {
      if (affects(JELLY_ITEM_SUBJECT_KIND) || affects(JELLY_CATEGORY_SUBJECT_KIND)) reads.push(entries.loadCalendar(signal));
      if (affects(JELLY_NOTE_SUBJECT_KIND)) {
        if (state.mode === "month") reads.push(notes.refreshNoteDays(signal));
        reads.push(notes.loadDayNote(signal));
      }
    } else if (affects(JELLY_NOTE_SUBJECT_KIND)) {
      reads.push(notes.loadNotes(false, signal, true));
      if (!subjects?.length || subjects.some(subject => subject.kind === JELLY_NOTE_SUBJECT_KIND && subject.id === state.note.note?.id))
        reads.push(notes.refreshOpenNote(signal));
    }
    if (!reads.length) return;
    await Promise.all(reads.map(read => read.catch(error => { if (!signal.aborted) fail(error); })));
    if (!signal.aborted && state.tab === tab) painter.paint(Boolean(event));
  }

  entries = createEntryOps({ host, view, state, work, paint: painter.paint, paintPanel: painter.paintPanel, closePanel: painter.closePanel, refuse: painter.refuse, refresh, toast, fail, failureToast, ask: createAsk(view) });

  const leaveOverlays = async (): Promise<boolean> => {
    if (state.draft && !await painter.closePanel(true)) return false;
    if (state.categoriesOpen) { state.categoriesOpen = false; painter.paint(); }
    return true;
  };

  async function show(change: () => void): Promise<void> {
    const editor = state.tab === "notes" ? state.note : state.dayNote;
    await notes.saveNote(editor);
    if (editor.conflict || editor !== (state.tab === "notes" ? state.note : state.dayNote) || scope.signal.aborted) return;
    change();
    painter.paint();
    await refresh();
  }

  bindPageEvents({
    host, view, state, ime, composing, run, show, refresh,
    onNoteCompositionEnd: notes.onNoteCompositionEnd,
    paint: painter.paint, paintStatus: notes.paintStatus,
    loadNotes: notes.loadNotes, loadDayNote: notes.loadDayNote, reloadNote: notes.reloadNote, queueSave: notes.queueSave,
    saveNote: notes.saveNote, openNote: notes.openNote, deleteNote: notes.deleteNote,
    draftFor: entries.draftFor,
    openEntry: inspect, readForm: () => readDraftForm(state.draft, view),
    saveEntry: () => work.press(view.querySelector<HTMLButtonElement>("[data-jelly-save]"), entries.saveEntry),
    closePanel: painter.closePanel, openRepeat: () => repeat.open(painter.refuse), closeRepeat: repeat.close, changePicked: entries.changePicked, deleteEntry: entries.deleteEntry, toggleDone: entries.toggleDone,
    quickAdd: entries.quickAdd, saveCategory: entries.saveCategory, deleteCategory: entries.deleteCategory,
  });
  bindSelectItem(host, state, { run, show, paint: painter.paint, leaveOverlays, saveNote: notes.saveNote, openNote: notes.openNote, loadNotes: notes.loadNotes, openEntry: entries.openEntry });

  scope.own(host.onRefresh(refresh));
  scope.own(() => { clearTimeout(state.dayNote.timer); clearTimeout(state.note.timer); });
  saveOnDraftFlush(document, () => Promise.all([notes.saveNote(state.dayNote), notes.saveNote(state.note)]), scope.signal);
  window.addEventListener("pagehide", () => {
    void notes.saveNote(state.dayNote).catch(() => undefined);
    void notes.saveNote(state.note).catch(() => undefined);
  }, { once: true });
  window.addEventListener("beforeunload", (event) => {
    if (state.dayNote.dirty || state.note.dirty || state.dayNote.saving || state.note.saving) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, { signal: scope.signal });

  painter.paint();
  void refresh();
}
