import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createFailureToast, createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { localDate, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import { JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND, noteName } from "../ui.js";
import { bindPageEvents } from "./events.js";
import { createNotesController, noteSummaryOf } from "./notes.js";
import { blankNote, call, clockLabel, homeZone, isConflict, isoWeekday, parseClock, readPages, type Draft, type Failure, type JellyCategory, type JellyHost, type JellyItem, type JellyOccurrence, type JellyRestoreReceipt, type JellySeries, type JellyState, type Rows } from "./util.js";
import { period, renderBody, renderCategories, renderDay, renderDayNote, renderFilters, renderHead, renderMain, renderNoteEditor, renderNoteRows, renderPanel, renderShell } from "./views.js";

const uiText = globalThis.t;
const FOCUS_KEYS = ["data-jelly-tab", "data-jelly-mode", "data-jelly-step", "data-jelly-act", "data-jelly-filter", "data-jelly-toggle", "data-jelly-open",
  "data-jelly-day", "data-jelly-note", "data-jelly-note-mode", "data-jelly-note-body", "data-jelly-note-day", "data-jelly-kind", "data-jelly-weekday",
  "data-jelly-draft-category", "data-jelly-all-day", "data-jelly-repeat", "data-jelly-category-name", "data-jelly-category-delete"];

/** What the person can write in the entry's form, as one text to compare. */
const written = (draft: Draft): string =>
  JSON.stringify([draft.title, draft.kind, draft.allDay, draft.start_date, draft.end_date, draft.start_time, draft.end_time,
    draft.reminder_minutes, draft.repeat, draft.weekdays, draft.until, draft.category_id, draft.notes, draft.scope]);

function buildDraft(entry: JellyOccurrence | null, day: string): Draft {
  const draft: Draft = {
    occurrence: entry, title: entry?.title ?? "", kind: entry?.kind ?? "event", allDay: entry ? entry.start_time === null : false,
    start_date: entry?.start_date ?? day, end_date: entry?.end_date ?? day,
    start_time: entry ? clockLabel(entry.start_time) || "09:00" : "09:00",
    end_time: entry ? clockLabel(entry.end_time) || "10:00" : "10:00",
    reminder_minutes: entry?.reminder_minutes == null ? "" : String(entry.reminder_minutes),
    repeat: Boolean(entry?.series_id), weekdays: entry ? [] : [isoWeekday(day)], until: "",
    category_id: entry?.category_id ?? "uncategorized", notes: entry?.notes ?? "", scope: "onlyThis",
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
  draft.title = value("title");
  draft.start_date = value("start_date") || draft.start_date;
  draft.end_date = value("end_date") || draft.end_date;
  draft.reminder_minutes = value("reminder_minutes");
  if (!draft.allDay) { draft.start_time = value("start_time") || draft.start_time; draft.end_time = value("end_time") || draft.end_time; }
  draft.until = form.elements.namedItem("until") ? value("until") : draft.until;
  draft.notes = value("notes");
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
  let saidNotice: unknown, saidLoadError: unknown, panelOf: Draft | null = null, saidPanelError: unknown;

  function draw(name: string, html: string, keepTyped = false): boolean {
    const box = part(name);
    if (!box || drawn.get(box) === html) return false;
    const active = document.activeElement;
    const back = active instanceof HTMLElement && box.contains(active) ? heldFocus(active, keepTyped) : null;
    const scrolled = box.querySelector("[data-jelly-scroll]")?.scrollTop;
    box.innerHTML = html;
    drawn.set(box, html);
    window.molisEnhanceDateInputs?.(box);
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
    if (object) root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: "180d8725-84a4-4575-b313-1b2bc156db5b", surface_title: "Jelly", object }));
    else if (contextBefore === null) root.removeAttribute("data-assistant-context");
    else root.setAttribute("data-assistant-context", contextBefore);
  }

  function paintPanel(): void {
    const draft = state.draft, box = part("panel");
    if (!draft) { panelOf = null; showSheet(sheets.panel, false); return; }
    if (box && draft !== panelOf) drawn.delete(box);
    const redrawn = draw("panel", renderPanel(state, draft));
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
    draw("filters", calendar ? renderFilters(state) : "", keepTyped);
    setField("[data-jelly-search]", state.query);
    const framed = draw("body", renderBody(state));
    if (calendar) {
      draw("main", renderMain(state, hooks.getNoteDays()));
      draw("day", renderDay(state));
      draw("day-note", renderDayNote(state));
    } else {
      setField("[data-jelly-note-search]", state.noteQuery);
      view.querySelector(".jelly-notes")?.toggleAttribute("data-open", Boolean(state.note.note || state.note.dirty || state.note.open));
      draw("rows", renderNoteRows(state));
      draw("note", renderNoteEditor(state));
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

  async function closePanel(ask = true): Promise<void> {
    readDraftForm(state.draft, view);
    const draft = state.draft;
    if (!draft || draft.busy) return;
    const box = view.querySelector<HTMLDialogElement>("[data-jelly-confirm]"), ok = box?.querySelector<HTMLElement>("[data-confirm-ok]");
    if (ask && written(draft) !== draft.opened && box && ok && !await host.confirmBox(box, ok)) return;
    if (state.draft !== draft) return;
    state.draft = null;
    paint();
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
  refuse: (draft: Draft, message: string, field?: string) => void;
  refresh: () => Promise<void>;
  toast: (message: string, undo?: () => void) => void;
  fail: (error: unknown) => void;
  failureToast: (error: unknown, fallback: string) => void;
  calendarSeq: number;
  adding: boolean;
  pendingToggles: number;
  toggling: Set<string>;
}

const landEntry = (view: HTMLElement, id: string): void => {
  if (!window.molisCraft) return;
  for (const node of view.querySelectorAll(`[data-jelly-open="${CSS.escape(id)}"]`)) window.molisCraft?.land(node);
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
    state.occurrences = [...new Map(calendar.items.map(entry => [entry.id, entry])).values()];
    state.loaded = range;
    state.load = "ready";
    state.error = null;
  } catch (error) {
    if (!current() || isAbort(error)) return;
    state.load = "failed";
    state.error = error;
  }
}

async function openEntry(ctx: EntryCtx, id: string): Promise<void> {
  const { state, host } = ctx;
  const entry = state.occurrences.find((occurrence) => occurrence.id === id);
  if (!entry) return;
  state.draft = buildDraft(entry, state.selected);
  if (entry.series_id) {
    const { series } = await call<{ series: JellySeries }>(host, "jelly.item.get", { id: entry.series_id });
    if (series && state.draft?.occurrence?.id === id) {
      const untouched = written(state.draft) === state.draft.opened;
      state.draft.weekdays = series.weekdays;
      state.draft.until = series.until ?? "";
      state.draft.originalRule = { weekdays: [...series.weekdays], until: state.draft.until };
      if (untouched) state.draft.opened = written(state.draft);
    }
  }
}

async function saveEntry(ctx: EntryCtx): Promise<void> {
  const { state, view, host } = ctx;
  readDraftForm(state.draft, view);
  const draft = state.draft!;
  if (draft.busy) return;
  if (!draft.title.trim()) return ctx.refuse(draft, uiText.text("jelly.error.title-required"), "title");
  const end = draft.end_date < draft.start_date ? draft.start_date : draft.end_date;
  const schedule = {
    start_date: draft.start_date, end_date: end,
    reminder_minutes: draft.reminder_minutes === "" ? null : Number(draft.reminder_minutes),
    start_time: draft.allDay ? null : parseClock(draft.start_time),
    end_time: draft.allDay ? null : parseClock(draft.end_time),
  };
  if (schedule.reminder_minutes !== null && (!Number.isInteger(schedule.reminder_minutes) || schedule.reminder_minutes < 0 || schedule.reminder_minutes > 10_080))
    return ctx.refuse(draft, uiText.text("jelly.error.reminder-range"), "reminder_minutes");
  if (!draft.allDay && (schedule.start_time === null || schedule.end_time === null || (end === draft.start_date && schedule.end_time <= schedule.start_time)))
    return ctx.refuse(draft, uiText.text("jelly.error.time-order"), "end_time");
  if (!draft.occurrence && draft.repeat && !draft.weekdays.length) return ctx.refuse(draft, uiText.text("jelly.error.weekdays"));
  const fields = { title: draft.title.trim(), kind: draft.kind, category_id: draft.category_id, notes: draft.notes, ...schedule };
  const rule = { weekdays: draft.weekdays, until: draft.until || null };
  draft.busy = true;
  draft.error = null;
  draft.invalid = undefined;
  ctx.paintPanel();
  try {
    const entry = draft.occurrence;
    let created: string | undefined;
    if (!entry) {
      if (draft.repeat) await call(host, "jelly.series.create", { series: { ...fields, ...rule, time_zone: homeZone() } });
      else created = (await call<{ item?: JellyItem }>(host, "jelly.item.create", { item: { ...fields, time_zone: homeZone() } })).item?.id;
    } else if (entry.series_id) {
      const patch = changedFields(entry, fields), originalRule = draft.originalRule;
      if (draft.scope !== "onlyThis" && originalRule) {
        if (draft.weekdays.join() !== originalRule.weekdays.join()) patch.weekdays = draft.weekdays;
        if (draft.until !== originalRule.until) patch.until = rule.until;
      }
      if (Object.keys(patch).length) await call(host, "jelly.series.update", { id: entry.series_id, original_date: entry.original_date, scope: draft.scope, patch });
    } else {
      const patch = changedFields(entry, fields);
      if (Object.keys(patch).length) await call(host, "jelly.item.update", { id: entry.id, patch });
    }
    state.draft = null;
    if (!state.dayNote.dirty && !state.dayNote.saving) state.selected = draft.start_date;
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

async function deleteEntry(ctx: EntryCtx, entry: JellyOccurrence, entryScope: Draft["scope"] = "onlyThis"): Promise<void> {
  const { restore } = entry.series_id
    ? await call<{ restore: JellyRestoreReceipt }>(ctx.host, "jelly.series.delete", { id: entry.series_id, original_date: entry.original_date, scope: entryScope })
    : await call<{ restore: JellyRestoreReceipt }>(ctx.host, "jelly.item.delete", { id: entry.id });
  ctx.state.draft = null;
  ctx.paint();
  await ctx.refresh();
  ctx.toast(uiText.text("jelly.item.deleted", { title: entry.title }), () => { void undoRows(ctx, restore); });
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
  const typed = input.value, title = typed.trim();
  if (!title || ctx.adding) return;
  ctx.adding = true;
  try {
    const { item } = await call<{ item?: JellyItem }>(ctx.host, "jelly.item.create", { item: { title, kind: "task", start_date: ctx.state.selected, time_zone: homeZone() } });
    if (input.value === typed) input.value = "";
    await ctx.refresh();
    if (item) landEntry(ctx.view, item.id);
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

function createEntryOps(deps: Omit<EntryCtx, "calendarSeq" | "adding" | "pendingToggles" | "toggling">) {
  const ctx: EntryCtx = { ...deps, calendarSeq: 0, adding: false, pendingToggles: 0, toggling: new Set() };
  return {
    loadCalendar: (signal: AbortSignal) => loadCalendar(ctx, signal),
    openEntry: (id: string) => openEntry(ctx, id),
    saveEntry: () => saveEntry(ctx),
    undo: (rows: JellyRestoreReceipt) => undoRows(ctx, rows),
    deleteEntry: (entry: JellyOccurrence, scope?: Draft["scope"]) => deleteEntry(ctx, entry, scope),
    toggleDone: (entry: JellyOccurrence) => toggleDone(ctx, entry),
    quickAdd: (input: HTMLInputElement) => quickAdd(ctx, input),
    saveCategory: (id: string, patch: { name?: string; color?: string }) => saveCategory(ctx, id, patch),
    deleteCategory: (id: string) => deleteCategory(ctx, id),
  };
}

function bindSelectItem(host: JellyHost, state: JellyState, today: string, deps: {
  run: (work: () => Promise<unknown> | unknown) => void;
  show: (change: () => void) => Promise<void>;
  paint: () => void;
  openNote: (id: string) => Promise<boolean>;
  loadNotes: () => Promise<void>;
  openEntry: (id: string) => Promise<void>;
}): void {
  const { root } = host;
  root.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | null>).detail;
    const id = detail?.itemId, quiet = detail?.quiet === true;
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    deps.run(async () => {
      // A refused read is said as the platform says it, never as gone (VUX-12).
      let refused = false, reason: unknown;
      const settle = (error: unknown): null => {
        const failure = error as Failure | null;
        reason = error;
        refused = Boolean(host.readRefusal(failure?.status ?? 0, failure?.code));
        if (refused || failure?.status === 404 || failure?.code === "jelly.not_found") return null;
        throw error;
      };
      try {
        if (!await deps.openNote(id)) return;
        state.noteQuery = "";
        await deps.loadNotes();
        const selected = state.note.note;
        if (selected && !state.notes.some(note => note.id === selected.id)) state.notes.unshift(noteSummaryOf(selected));
        state.tab = "notes";
        deps.paint();
        return;
      } catch (error) {
        settle(error); /* not a note: an entry */
      }
      const found = refused ? null : await call<{ item?: JellyItem; series?: JellySeries }>(host, "jelly.item.get", { id }).catch(settle);
      const entry = found?.item ?? found?.series;
      if (!entry) {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
        if (!quiet || refused) { state.notice = { error: reason }; deps.paint(); }
        return;
      }
      const day = found?.item ? entry.start_date : entry.start_date > today ? entry.start_date : today;
      await deps.show(() => { state.tab = "calendar"; state.anchor = day; state.selected = day; });
      if (found?.item) { await deps.openEntry(entry.id); deps.paint(); }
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
  mountPluginStage(root, { dataset: "jelly", label: "Jelly", body: `<div class="jelly-page" data-jelly-page></div>` });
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
    notes: [], notesCursor: null, noteQuery: "", noteRead: false, notesRead: false, categoriesOpen: false, notice: null,
  };
  const toast = (message: string, undo?: () => void) => host.showToast(message, undo ? { undo } : undefined);
  const failureToast = createFailureToast(root, scope);
  const fail = (error: unknown) => failureToast(error, uiText.text("jelly.error.action-failed"));
  const run = (task: () => Promise<unknown> | unknown) => { void Promise.resolve().then(task).catch(fail); };

  let notes!: ReturnType<typeof createNotesController>;
  let entries!: ReturnType<typeof createEntryOps>;
  const painter = createPainter(host, view, state, {
    getNoteDays: () => notes.getNoteDays(),
    paintStatus: () => notes.paintStatus(),
    refresh: () => refresh(),
    saveEntry: () => entries.saveEntry(),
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
        if (state.mode !== "list") reads.push(notes.loadDayNote(signal));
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

  entries = createEntryOps({ host, view, state, work, paint: painter.paint, paintPanel: painter.paintPanel, refuse: painter.refuse, refresh, toast, fail, failureToast });

  async function show(change: () => void): Promise<void> {
    const editor = state.tab === "notes" ? state.note : state.dayNote;
    await notes.saveNote(editor);
    if (editor.conflict) return;
    change();
    painter.paint();
    await refresh();
  }

  bindPageEvents({
    host, view, state, today, ime, composing, run, show, refresh,
    onNoteCompositionEnd: notes.onNoteCompositionEnd,
    paint: painter.paint, paintStatus: notes.paintStatus,
    loadNotes: notes.loadNotes, loadDayNote: notes.loadDayNote, queueSave: notes.queueSave,
    saveNote: notes.saveNote, openNote: notes.openNote, deleteNote: notes.deleteNote,
    draftFor: (entry, day = state.selected) => buildDraft(entry, day),
    openEntry: entries.openEntry, readForm: () => readDraftForm(state.draft, view),
    saveEntry: () => work.press(view.querySelector<HTMLButtonElement>("[data-jelly-save]"), entries.saveEntry),
    closePanel: painter.closePanel, deleteEntry: entries.deleteEntry, toggleDone: entries.toggleDone,
    quickAdd: entries.quickAdd, saveCategory: entries.saveCategory, deleteCategory: entries.deleteCategory,
  });
  bindSelectItem(host, state, today, { run, show, paint: painter.paint, openNote: notes.openNote, loadNotes: notes.loadNotes, openEntry: entries.openEntry });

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
