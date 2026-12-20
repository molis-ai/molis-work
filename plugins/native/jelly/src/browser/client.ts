import { createFailureToast, createImeGuard, isAbort, setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { createPageWork, followSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { localDate, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND } from "../refresh.js";
import { call, isConflict, readPages } from "./api.js";
import { excerpt, noteName } from "../note-name.js";
import { blankNote, clockLabel, homeZone, isoWeekday, parseClock } from "./util.js";
import { bindPageEvents } from "./events.js";
import {
  noteMarks,
  period,
  renderBody,
  renderCategories,
  renderDay,
  renderDayNote,
  renderFilters,
  renderHead,
  renderMain,
  renderNoteEditor,
  renderNoteRows,
  renderPanel,
  renderShell,
} from "./views.js";
import type {
  Draft,
  Failure,
  JellyCategory,
  JellyHost,
  JellyItem,
  JellyNote,
  JellyOccurrence,
  JellySeries,
  JellyState,
  NoteEditor,
  NoteSummary,
  Rows,
  JellyRestoreReceipt,
} from "./types.js";

const uiText = globalThis.t;
const SAVE_AFTER = 800;

function summaryOf(note: JellyNote): NoteSummary {
  return {
    id: note.id,
    name: noteName(note),
    title: note.title,
    day: note.day,
    revision: note.revision,
    updated_at: note.updated_at,
    excerpt: excerpt(note.body),
  };
}

/** What the person can write in the entry's form, as one text to compare. */
const written = (draft: Draft): string =>
  JSON.stringify([draft.title, draft.kind, draft.allDay, draft.start_date, draft.end_date, draft.start_time, draft.end_time,
    draft.reminder_minutes, draft.repeat, draft.weekdays, draft.until, draft.category_id, draft.notes, draft.scope]);

function buildDraft(entry: JellyOccurrence | null, day: string): Draft {
  const draft = draftOf(entry, day);
  draft.opened = written(draft);
  return draft;
}
function draftOf(entry: JellyOccurrence | null, day: string): Draft {
  if (!entry) {
    return {
      occurrence: null,
      title: "",
      kind: "event",
      allDay: false,
      start_date: day,
      end_date: day,
      start_time: "09:00",
      end_time: "10:00",
      reminder_minutes: "",
      repeat: false,
      weekdays: [isoWeekday(day)],
      until: "",
      category_id: "uncategorized",
      notes: "",
      scope: "onlyThis",
      conflict: false,
      error: null,
      busy: false,
      opened: "",
    };
  }
  return {
    occurrence: entry,
    title: entry.title,
    kind: entry.kind,
    allDay: entry.start_time === null,
    start_date: entry.start_date,
    end_date: entry.end_date,
    start_time: clockLabel(entry.start_time) || "09:00",
    end_time: clockLabel(entry.end_time) || "10:00",
    reminder_minutes: entry.reminder_minutes == null ? "" : String(entry.reminder_minutes),
    repeat: Boolean(entry.series_id),
    weekdays: [],
    until: "",
    category_id: entry.category_id,
    notes: entry.notes,
    scope: "onlyThis",
    conflict: false,
    error: null,
    busy: false,
    opened: "",
  };
}

/** The form as the person left it, read into the draft so a repaint keeps it. */
function readDraftForm(draft: Draft | null, view: HTMLElement): void {
  const form = view.querySelector<HTMLFormElement>("[data-jelly-form]");
  if (!draft || !form) return;
  const value = (name: string) =>
    (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? "";
  draft.title = value("title");
  draft.start_date = value("start_date") || draft.start_date;
  draft.end_date = value("end_date") || draft.end_date;
  draft.reminder_minutes = value("reminder_minutes");
  if (!draft.allDay) {
    draft.start_time = value("start_time") || draft.start_time;
    draft.end_time = value("end_time") || draft.end_time;
  }
  draft.until = form.elements.namedItem("until") ? value("until") : draft.until;
  draft.notes = value("notes");
}

/** The draft's fields that differ from the entry as read; dates and times travel in pairs, so a moved range lands whole. */
function changedFields(entry: JellyOccurrence, fields: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([key, value]) => entry[key as keyof JellyOccurrence] !== value));
  if ("start_date" in patch || "end_date" in patch) {
    patch.start_date = fields.start_date;
    patch.end_date = fields.end_date;
  }
  if ("start_time" in patch || "end_time" in patch) {
    patch.start_time = fields.start_time;
    patch.end_time = fields.end_time;
  }
  return patch;
}

/**
 * The Jelly page (batch 112, plan B): the calendar with the chosen day beside it, and the notes. Every change is one of Jelly's own actions on one
 * row: a note or category is saved at the revision the page read, an entry sends only the fields changed here; a deletion is undone from the
 * workbench's toast, and a row changed or deleted elsewhere asks for that row alone.
 */
export function mountJelly(host: JellyHost): void {
  const { root, scope } = host;
  root.dataset.stageCustomLayout = "";
  mountPluginStage(root, {
    dataset: "jelly", label: "Jelly",
    body: `<div class="jelly-page" data-jelly-page></div>`,
  });
  const view = root.querySelector<HTMLElement>("[data-jelly-page]")!;
  view.innerHTML = renderShell();
  const ime = createImeGuard();
  ime.bind(view, scope.signal);
  const composing = new WeakSet<EventTarget>();
  const deferredMerge = new WeakSet<NoteEditor>();
  const work = createPageWork(root);
  const today = localDate();
  const state: JellyState = {
    tab: "calendar",
    mode: "month",
    anchor: today,
    selected: today,
    categories: [],
    occurrences: [],
    loaded: null,
    filter: new Set(),
    query: "",
    load: "loading",
    error: null,
    draft: null,
    dayNote: blankNote(),
    note: blankNote(),
    notes: [],
    notesCursor: null,
    noteQuery: "",
    noteRead: false,
    notesRead: false,
    categoriesOpen: false,
    notice: null,
  };
  let noteDays = new Set<string>();
  // While an entry or a note is open it is what this page shows: the workbench knows the record is open, and the Assistant reads that one.
  const contextBefore = root.getAttribute("data-assistant-context");
  const shareContext = (): void => {
    const entry = state.draft?.occurrence,
      note = state.tab === "notes" ? state.note.note : null;
    const object = entry
      ? { kind: "jelly_item", id: entry.series_id ?? entry.id, version: String(entry.revision), title: entry.title }
      : note
        ? { kind: "jelly_note", id: note.id, version: String(note.revision), title: noteName(note) }
        : null;
    if (object)
      root.setAttribute(
        "data-assistant-context",
        JSON.stringify({ plugin_id: "180d8725-84a4-4575-b313-1b2bc156db5b", surface_title: "Jelly", object }),
      );
    else if (contextBefore === null) root.removeAttribute("data-assistant-context");
    else root.setAttribute("data-assistant-context", contextBefore);
  };
  let calendarSeq = 0, noteDaysSeq = 0, notesSeq = 0, dayNoteSeq = 0, openSeq = 0;
  let loadedNotesQuery: string | undefined;
  const toast = (key: string, values?: Record<string, string>, undo?: () => void) =>
    host.showToast(uiText.text(key, values), undo ? { undo } : undefined);
  const failureToast = createFailureToast(root, scope);
  const fail = (error: unknown) => failureToast(error, uiText.text("jelly.error.action-failed"));

  /** The markup each part was last drawn from: a part that would come out the same is left alone, with what is typed and focused in it. */
  const drawn = new WeakMap<Element, string>();
  const part = (name: string) => view.querySelector<HTMLElement>(`[data-jelly-part="${name}"]`);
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
  /** Where the person was in a part about to be redrawn: the same control gets the focus back, and a text being typed its caret. */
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
  const FOCUS_KEYS = ["data-jelly-tab", "data-jelly-mode", "data-jelly-step", "data-jelly-act", "data-jelly-filter", "data-jelly-toggle", "data-jelly-open",
    "data-jelly-day", "data-jelly-note", "data-jelly-note-mode", "data-jelly-note-body", "data-jelly-note-day", "data-jelly-kind", "data-jelly-weekday",
    "data-jelly-draft-category", "data-jelly-all-day", "data-jelly-repeat", "data-jelly-category-name", "data-jelly-category-delete"];
  const focusKey = (element: HTMLElement): string | null => {
    const { jellyColour, jellyCategory } = element.dataset;
    if (jellyColour && jellyCategory) return `[data-jelly-colour="${CSS.escape(jellyColour)}"][data-jelly-category="${CSS.escape(jellyCategory)}"]`;
    const name = FOCUS_KEYS.find(key => element.hasAttribute(key));
    if (name) return `[${name}="${CSS.escape(element.getAttribute(name)!)}"]`;
    const field = element.getAttribute("name");
    return field && element.closest("[data-jelly-form]") ? `[name="${CSS.escape(field)}"]${element instanceof HTMLInputElement && element.type === "radio" ? `[value="${CSS.escape(element.value)}"]` : ""}` : null;
  };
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
      draw("main", renderMain(state, noteDays));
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
    if (loadError && (framed || saidLoadError !== state.error)) molisWorkRequest.show(loadError, state.error, uiText.text("jelly.load.failed-text"), { retry: () => void refresh().catch(fail) });
    saidLoadError = state.error;
    paintStatus();
    paintPanel();
    if (state.categoriesOpen) draw("categories", renderCategories(state), keepTyped);
    showSheet(sheets.categories, state.categoriesOpen);
    shareContext();
  }
  function paintPanel(): void {
    const draft = state.draft, box = part("panel");
    if (!draft) { panelOf = null; showSheet(sheets.panel, false); return; }
    // A form opened again starts from its own values, whatever was typed in the last one.
    if (box && draft !== panelOf) drawn.delete(box);
    const redrawn = draw("panel", renderPanel(state, draft));
    const line = view.querySelector<HTMLElement>(".jelly-form-error");
    if (line) {
      line.hidden = !draft.error;
      if (draft.error && (redrawn || saidPanelError !== draft.error)) {
        const retry = () => { if (state.draft === draft && !draft.busy) void saveEntry().catch(fail); };
        molisWorkRequest.show(line, draft.error, uiText.text("jelly.error.action-failed"), {
          retry, retry_save: retry, check_result: () => { readForm(); void refresh().catch(fail); },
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
  /** The entry's form cannot be saved as it is: the reason over the buttons, the caret in the field it is about. */
  function refuse(draft: Draft, key: string, field?: string): void {
    draft.error = new Error(uiText.text(key));
    draft.invalid = field;
    paintPanel();
    if (field) view.querySelector<HTMLElement>(`[data-jelly-form] [name="${field}"]`)?.focus();
  }
  async function closePanel(ask = true): Promise<void> {
    readForm();
    const draft = state.draft;
    if (!draft || draft.busy) return;
    const box = view.querySelector<HTMLDialogElement>("[data-jelly-confirm]"), ok = box?.querySelector<HTMLElement>("[data-confirm-ok]");
    if (ask && written(draft) !== draft.opened && box && ok && !await host.confirmBox(box, ok)) return;
    if (state.draft !== draft) return;
    state.draft = null;
    paint();
  }

  async function loadCalendar(signal: AbortSignal): Promise<void> {
    const range = period(state), seq = ++calendarSeq;
    const current = () => !signal.aborted && seq === calendarSeq && state.tab === "calendar";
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
  async function loadDayNote(signal = scope.signal): Promise<void> {
    const day = state.selected, editor = state.dayNote, original = editor.note, seq = ++dayNoteSeq;
    const current = () => !signal.aborted && seq === dayNoteSeq && state.tab === "calendar" && state.selected === day &&
      state.dayNote === editor && original === editor.note && !(editor.day === day && (editor.dirty || editor.saving || editor.conflict));
    if (!current()) return;
    const { items } = await call<Page<NoteSummary>>(host, "jelly.note.list", { day, page_size: 1 });
    if (!current()) return;
    const first = items[0];
    if (first && original?.id === first.id && original.revision === first.revision && editor.day === day) return;
    const note = first ? (await call<{ note: JellyNote }>(host, "jelly.note.get", { id: first.id })).note : null;
    if (current()) state.dayNote = { ...blankNote(day), note, body: note?.body ?? "" };
  }
  async function loadNotes(append = false, signal = scope.signal, keepDepth = false): Promise<void> {
    const query = state.noteQuery, cursor = append ? state.notesCursor : null;
    if (append && (query !== loadedNotesQuery || cursor === null)) return;
    const seq = ++notesSeq;
    const previous = state.notes;
    const current = () => !signal.aborted && seq === notesSeq && query === state.noteQuery;
    const minimum = keepDepth && query === loadedNotesQuery ? Math.max(1, state.notes.length) : 1;
    const page = await readPages(next => call<Page<NoteSummary>>(host, "jelly.note.list", { query, cursor: next }), current, cursor, minimum);
    if (!page || !current()) return;
    // A local save or deletion landed while this read was in flight. Reread from the current list before applying it.
    if (state.notes !== previous) return loadNotes(append, signal, keepDepth);
    const rows = new Map((append ? state.notes : []).map(row => [row.id, row]));
    for (const row of page.items) rows.set(row.id, row);
    state.notes = [...rows.values()];
    state.notesCursor = page.next_cursor;
    state.notesRead = true;
    loadedNotesQuery = query;
  }
  async function refreshOpenNote(signal: AbortSignal): Promise<void> {
    const editor = state.note, original = editor.note;
    // An active writing session keeps the revision its draft was based on, including before the first keystroke.
    const current = () => !signal.aborted && state.tab === "notes" && state.noteRead && state.note === editor &&
      editor.note === original && !editor.dirty && !editor.saving && !editor.conflict;
    if (!original || !current()) return;
    try {
      const { note } = await call<{ note: JellyNote }>(host, "jelly.note.get", { id: original.id });
      if (current()) state.note = { ...blankNote(note.day), note, body: note.body };
    } catch (error) {
      if (!current()) return;
      if ((error as Failure)?.code !== "jelly.not_found") throw error;
      state.note = blankNote();
    }
  }
  async function refresh(event?: RefreshEvent): Promise<void> {
    const signal = event?.signal ?? scope.signal, target = event?.target, tab = state.tab;
    const topics = target?.topics ?? ["self"];
    if (signal.aborted || !topics.some(topic => topic === "self" || topic === "view:jelly")) return;
    const subjects = target?.subjects;
    const affects = (kind: string) => !subjects?.length || subjects.some(subject => subject.kind === kind);
    const reads: Promise<void>[] = [];
    if (tab === "calendar") {
      if (affects(JELLY_ITEM_SUBJECT_KIND) || affects(JELLY_CATEGORY_SUBJECT_KIND)) reads.push(loadCalendar(signal));
      if (affects(JELLY_NOTE_SUBJECT_KIND)) {
        if (state.mode === "month") reads.push(refreshNoteDays(signal));
        if (state.mode !== "list") reads.push(loadDayNote(signal));
      }
    } else if (affects(JELLY_NOTE_SUBJECT_KIND)) {
      reads.push(loadNotes(false, signal, true));
      if (!subjects?.length || subjects.some(subject => subject.kind === JELLY_NOTE_SUBJECT_KIND && subject.id === state.note.note?.id))
        reads.push(refreshOpenNote(signal));
    }
    if (!reads.length) return;
    await Promise.all(reads.map(read => read.catch(error => { if (!signal.aborted) fail(error); })));
    if (!signal.aborted && state.tab === tab) paint(Boolean(event));
  }

  // ---- notes ----
  type Where = "day" | "note";
  const noteBoxes = { day: "[data-jelly-day-note]", note: "[data-jelly-notes-editor]" } as const;
  const saves = new WeakMap<NoteEditor, Promise<void>>();
  /** The save line of each note on screen, for the editor and the element it was made for. */
  const lines = new Map<Where, { editor: NoteEditor; line: HTMLElement; save: ReturnType<typeof followSave> }>();
  const lineOf = (editor: NoteEditor) => [...lines.values()].find(entry => entry.editor === editor)?.save;
  const unfollow = (where: Where): void => { lines.get(where)?.save?.dispose(); lines.delete(where); };
  scope.own(() => { unfollow("day"); unfollow("note"); });
  function followLine(where: Where, editor: NoteEditor | null, line: HTMLElement | null): void {
    const now = lines.get(where);
    if (now && now.editor === editor && now.line === line) return;
    unfollow(where);
    if (!line) return;
    line.removeAttribute("data-mw-state");
    line.replaceChildren();
    // A note that met a newer version waits for the person: its alert says so, and nothing is saved until then.
    if (!editor || editor.conflict) return;
    const save = followSave(line, {
      words: { unsaved: uiText.text("jelly.note.editing"), saving: uiText.text("jelly.note.saving"), saved: uiText.text("jelly.note.saved"),
        failed: uiText.text("jelly.note.failed"), retry: uiText.text("jelly.note.retry") },
      save: () => saves.get(editor) ?? saveNote(editor),
      retry: () => void saveNote(editor).then(paintStatus, fail),
    });
    lines.set(where, { editor, line, save });
    if (editor.dirty) save?.markDirty();
  }
  function queueSave(editor: NoteEditor): void {
    editor.dirty = true;
    if (editor.failed) {
      editor.failed = false;
      paintStatus();
    }
    lineOf(editor)?.markDirty();
    clearTimeout(editor.timer);
    editor.timer = window.setTimeout(() => {
      void saveNote(editor).then(paintStatus, fail);
    }, SAVE_AFTER);
  }
  /** The text, the save line and the other writer's marks of each note on screen, filled in without redrawing the field being written in. */
  function paintStatus(): void {
    for (const where of ["day", "note"] as const) {
      const box = view.querySelector<HTMLElement>(noteBoxes[where]), editor = where === "day" ? state.dayNote : state.note;
      // The chosen day's note is still being read: its box is there, empty and not yet to be written in.
      const ready = where === "note" || editor.day === state.selected;
      const area = box?.querySelector<HTMLTextAreaElement>("[data-jelly-note-body]");
      if (area) {
        area.readOnly = !ready;
        area.toggleAttribute("data-draft-kept", !editor.failed);
        const text = ready ? editor.body : "";
        if (!composing.has(area) && area.value !== text) { area.value = text; window.molisFit?.(area); }
      }
      followLine(where, ready ? editor : null, box?.querySelector<HTMLElement>("[data-jelly-note-status]") ?? null);
      const marks = box?.querySelector<HTMLElement>("[data-jelly-note-marks]");
      if (marks) setHtmlIfChanged(marks, ready ? noteMarks(editor) : "");
    }
  }
  /** Put a merged text into the open editor in place, keeping the caret where it was as far as the text allows. */
  function paintNoteText(editor: NoteEditor): void {
    for (const area of view.querySelectorAll<HTMLTextAreaElement>("[data-jelly-note-body]")) {
      if ((area.closest("[data-jelly-day-note]") ? state.dayNote : state.note) !== editor) continue;
      if (composing.has(area)) {
        deferredMerge.add(editor);
        continue;
      }
      const { selectionStart, selectionEnd } = area;
      area.value = editor.body;
      area.setSelectionRange(Math.min(selectionStart, editor.body.length), Math.min(selectionEnd, editor.body.length));
      window.molisFit?.(area);
    }
  }
  function onNoteCompositionEnd(editor: NoteEditor, area: HTMLTextAreaElement, startValue: string): void {
    if (deferredMerge.delete(editor) && area.value === startValue) paintNoteText(editor);
    else if (area.value !== editor.body) {
      editor.body = area.value;
      queueSave(editor);
    }
  }
  async function saveNote(editor: NoteEditor): Promise<void> {
    while (editor.dirty || saves.has(editor)) {
      if (editor.conflict) return;
      let pending = saves.get(editor);
      if (!pending) {
        clearTimeout(editor.timer);
        if (!editor.note && !editor.body.trim()) {
          // Nothing was written: there is nothing to save and nothing to say about it.
          editor.dirty = false;
          for (const [where, entry] of lines) if (entry.editor === editor) unfollow(where);
          return;
        }
        pending = writeNote(editor).finally(() => saves.delete(editor));
        saves.set(editor, pending);
        void lineOf(editor)?.flush();
      }
      await pending;
    }
  }
  async function refreshNoteDays(signal = scope.signal): Promise<void> {
    if (state.tab !== "calendar" || state.mode !== "month") return;
    const range = period(state), seq = ++noteDaysSeq;
    const current = () => !signal.aborted && seq === noteDaysSeq && state.tab === "calendar" && state.mode === "month";
    try {
      const days = await readPages(cursor => call<Page<string>>(host, "jelly.note.days", { ...range, cursor }), current);
      if (days && current()) noteDays = new Set(days.items);
    } catch (error) {
      if (!current()) return;
      noteDays.clear();
      throw error;
    }
  }
  async function writeNote(editor: NoteEditor): Promise<void> {
    editor.saving = true;
    editor.dirty = false;
    editor.failed = false;
    const body = editor.body;
    const previousDay = editor.note?.day ?? null;
    // The read the text stands on goes with the save, so a save on an older read merges by line instead of overwriting.
    const read = editor.base ?? (editor.note ? { revision: editor.note.revision, body: editor.note.body } : null);
    try {
      const { note } = await call<{ note: JellyNote }>(
        host,
        "jelly.note.save",
        editor.note
          ? { id: editor.note.id, body, day: editor.day, read_revision: read!.revision, read_body: read!.body }
          : { body, day: editor.day },
      );
      editor.note = note;
      if (editor.body === body) {
        editor.base = undefined;
        // Another writer's lines merged in: the editor takes the merged text.
        if (note.body !== body) {
          editor.body = note.body;
          paintNoteText(editor);
        }
      } else {
        editor.dirty = true;
        // Typed on meanwhile: the next save still stands on what this one sent, so it merges again if this one did.
        editor.base = note.body === body ? undefined : { revision: read?.revision ?? 0, body };
      }
      // The same note open in the other editor (the day rail and the notes tab) follows, unless it is being written there too.
      const other = editor === state.dayNote ? state.note : state.dayNote;
      if (other.note?.id === note.id && !other.dirty && !other.saving) {
        if (other === state.dayNote && note.day !== state.selected) Object.assign(other, blankNote(state.selected));
        else Object.assign(other, { note, body: note.body, base: undefined, day: other === state.dayNote ? state.selected : note.day });
      }
      if (note.day) noteDays.add(note.day);
      if (previousDay !== note.day) {
        await refreshNoteDays().catch(fail);
      }
      const needle = state.noteQuery.trim().toLowerCase();
      const matchesQuery = !needle || note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle);
      state.notes = matchesQuery
        ? [summaryOf(note), ...state.notes.filter(row => row.id !== note.id)]
        : state.notes.filter(row => row.id !== note.id);
      paint(true);
    } catch (error) {
      editor.dirty = true;
      if (isConflict(error)) {
        editor.conflict = true;
        paint();
      } else {
        editor.failed = true;
        paintStatus();
        throw error;
      }
    } finally {
      editor.saving = false;
    }
  }
  async function openNote(id: string): Promise<boolean> {
    const request = ++openSeq, previous = state.note, tab = state.tab;
    const current = () => !scope.signal.aborted && request === openSeq && previous === state.note && state.tab === tab;
    await saveNote(previous);
    if (!current() || previous.conflict || previous.dirty || previous.saving) return false;
    const before = previous.body;
    const { note } = await call<{ note: JellyNote }>(host, "jelly.note.get", { id });
    if (!current() || previous.body !== before) return false;
    state.note = { ...blankNote(note.day), note, body: note.body };
    state.noteRead = Boolean(note.body.trim());
    return true;
  }
  async function deleteNote(editor: NoteEditor): Promise<void> {
    if (!editor.note) return;
    clearTimeout(editor.timer);
    const note = editor.note;
    const { restore } = await call<{ restore: JellyRestoreReceipt }>(host, "jelly.note.delete", {
      id: note.id,
    });
    state.notes = state.notes.filter((row) => row.id !== note.id);
    Object.assign(editor, blankNote(editor === state.dayNote ? state.selected : null));
    const other = editor === state.dayNote ? state.note : state.dayNote;
    if (other.note?.id === note.id) {
      clearTimeout(other.timer);
      Object.assign(other, blankNote(other === state.dayNote ? state.selected : null));
    }
    if (note.day) {
      await refreshNoteDays().catch(() => {
        noteDays.delete(note.day!);
      });
    }
    toast("jelly.note.deleted", { title: noteName(note) || uiText.text("jelly.note.untitled") }, () => {
      void undo(restore);
    });
  }

  // ---- calendar entries ----
  const draftFor = (entry: JellyOccurrence | null, day = state.selected): Draft => buildDraft(entry, day);
  async function openEntry(id: string): Promise<void> {
    const entry = state.occurrences.find((occurrence) => occurrence.id === id);
    if (!entry) return;
    state.draft = draftFor(entry);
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
  const readForm = (): void => readDraftForm(state.draft, view!);
  async function saveEntry(): Promise<void> {
    readForm();
    const draft = state.draft!;
    if (draft.busy) return;
    if (!draft.title.trim()) return refuse(draft, "jelly.error.title-required", "title");
    const end = draft.end_date < draft.start_date ? draft.start_date : draft.end_date;
    const schedule = {
      start_date: draft.start_date,
      end_date: end,
      reminder_minutes: draft.reminder_minutes === "" ? null : Number(draft.reminder_minutes),
      start_time: draft.allDay ? null : parseClock(draft.start_time),
      end_time: draft.allDay ? null : parseClock(draft.end_time),
    };
    if (schedule.reminder_minutes !== null && (!Number.isInteger(schedule.reminder_minutes) || schedule.reminder_minutes < 0 || schedule.reminder_minutes > 10_080))
      return refuse(draft, "jelly.error.reminder-range", "reminder_minutes");
    if (
      !draft.allDay &&
      (schedule.start_time === null ||
        schedule.end_time === null ||
        (end === draft.start_date && schedule.end_time <= schedule.start_time))
    )
      return refuse(draft, "jelly.error.time-order", "end_time");
    if (!draft.occurrence && draft.repeat && !draft.weekdays.length) return refuse(draft, "jelly.error.weekdays");
    const fields = {
      title: draft.title.trim(),
      kind: draft.kind,
      category_id: draft.category_id,
      notes: draft.notes,
      ...schedule,
    };
    const rule = { weekdays: draft.weekdays, until: draft.until || null };
    draft.busy = true;
    draft.error = null;
    draft.invalid = undefined;
    paintPanel();
    try {
      const entry = draft.occurrence;
      let created: string | undefined;
      if (!entry) {
        if (draft.repeat) await call(host, "jelly.series.create", { series: { ...fields, ...rule, time_zone: homeZone() } });
        else created = (await call<{ item?: JellyItem }>(host, "jelly.item.create", { item: { ...fields, time_zone: homeZone() } })).item?.id;
      } else if (entry.series_id) {
        const patch = changedFields(entry, fields);
        const originalRule = draft.originalRule;
        if (draft.scope !== "onlyThis" && originalRule) {
          if (draft.weekdays.join() !== originalRule.weekdays.join()) patch.weekdays = draft.weekdays;
          if (draft.until !== originalRule.until) patch.until = rule.until;
        }
        if (Object.keys(patch).length) await call(host, "jelly.series.update", {
          id: entry.series_id,
          original_date: entry.original_date,
          scope: draft.scope,
          patch,
        });
      } else {
        // Only the fields changed here, so a field someone changed elsewhere meanwhile is not written back over.
        const patch = changedFields(entry, fields);
        if (Object.keys(patch).length) await call(host, "jelly.item.update", { id: entry.id, patch });
      }
      state.draft = null;
      if (!state.dayNote.dirty && !state.dayNote.saving) {
        state.selected = draft.start_date;
      }
      paint();
      await refresh();
      if (created) land(created);
    } catch (error) {
      draft.busy = false;
      if (isConflict(error)) draft.conflict = true;
      else if (!isAbort(error)) draft.error = error;
      paint();
    }
  }
  async function deleteEntry(entry: JellyOccurrence, scope: Draft["scope"] = "onlyThis"): Promise<void> {
    const { restore } = entry.series_id
      ? await call<{ restore: JellyRestoreReceipt }>(host, "jelly.series.delete", {
          id: entry.series_id,
          original_date: entry.original_date,
          scope,
        })
      : await call<{ restore: JellyRestoreReceipt }>(host, "jelly.item.delete", { id: entry.id });
    state.draft = null;
    paint();
    await refresh();
    toast("jelly.item.deleted", { title: entry.title }, () => {
      void undo(restore);
    });
  }
  /** A new entry settles into its place in the calendar and in the day's list. */
  const land = (id: string): void => {
    if (!window.molisCraft) return;
    for (const node of view.querySelectorAll(`[data-jelly-open="${CSS.escape(id)}"]`)) window.molisCraft?.land(node);
  };
  const toggling = new Set<string>();
  let pendingToggles = 0;
  /** Done shows at once and is written after; a write that fails takes the mark back and says why. */
  async function toggleDone(entry: JellyOccurrence): Promise<void> {
    if (toggling.has(entry.id)) return;
    toggling.add(entry.id);
    pendingToggles += 1;
    const completed = entry.completed_at === null;
    const mark = (completed_at: string | null): void => {
      state.occurrences = state.occurrences.map(row => row.id === entry.id ? { ...row, completed_at } : row);
      paint();
    };
    // A read still under way answers from before this: what it brings is not put back over the mark.
    calendarSeq += 1;
    mark(completed ? new Date().toISOString() : null);
    let failed: unknown = null;
    let didFail = false;
    try {
      await work.inTurn(async () => {
        try {
          if (entry.series_id) {
            await call(host, "jelly.series.update", {
              id: entry.series_id,
              original_date: entry.original_date,
              scope: "onlyThis",
              patch: { completed },
            });
          } else {
            await call(host, "jelly.item.update", { id: entry.id, patch: { completed } });
          }
        } catch (error) {
          didFail = true;
          failed = error;
          if (!scope.signal.aborted) mark(entry.completed_at);
        } finally {
          toggling.delete(entry.id);
          pendingToggles -= 1;
        }
        // Only refresh once the last queued toggle settles, inside the same turn so an earlier read cannot revert a later toggle.
        if (pendingToggles === 0 && !scope.signal.aborted) {
          if (didFail) void refresh().catch(() => {});
          else await refresh();
        }
      });
    } catch (error) {
      if (toggling.delete(entry.id)) pendingToggles -= 1;
      throw error;
    }
    if (didFail) throw failed;
  }
  let adding = false;
  async function quickAdd(input: HTMLInputElement): Promise<void> {
    const typed = input.value, title = typed.trim();
    if (!title || adding) return;
    adding = true;
    try {
      const { item } = await call<{ item?: JellyItem }>(host, "jelly.item.create", {
        item: { title, kind: "task", start_date: state.selected, time_zone: homeZone() },
      });
      // The line stays open for the next one; what was typed meanwhile stays in it.
      if (input.value === typed) input.value = "";
      await refresh();
      if (item) land(item.id);
    } finally {
      adding = false;
    }
  }
  async function undo(rows: JellyRestoreReceipt): Promise<void> {
    try {
      const { rows: restored, skipped } = await call<{ rows: Required<Rows>; skipped: string[] }>(host, "jelly.restore", { rows });
      await refresh();
      if (skipped.length) host.showToast(uiText.text("jelly.undo.partial", {
        restored: Object.values(restored).reduce((count, group) => count + group.length, 0), skipped: skipped.length,
      }));
    } catch (error) {
      if (isConflict(error)) failureToast(error, uiText.text("jelly.undo.changed"));
      else fail(error);
    }
  }

  // ---- categories ----
  async function saveCategory(id: string, patch: { name?: string; color?: string }): Promise<void> {
    const category = state.categories.find((entry) => entry.id === id);
    if (!category) return;
    try {
      await call(host, "jelly.category.save", { id, ...patch, read_revision: category.revision, read_name: category.name });
    } catch (error) {
      if (isConflict(error)) failureToast(error, uiText.text("jelly.conflict.category"));
      else fail(error);
    }
    await refresh();
  }
  async function deleteCategory(id: string): Promise<void> {
    const category = state.categories.find((entry) => entry.id === id);
    if (!category) return;
    const { restore } = await call<{ restore: JellyRestoreReceipt }>(host, "jelly.category.delete", {
      id,
    });
    state.filter.delete(id);
    await refresh();
    toast("jelly.category.deleted", { name: category.name }, () => {
      void undo(restore);
    });
  }

  // ---- moving around ----
  async function show(change: () => void): Promise<void> {
    const editor = state.tab === "notes" ? state.note : state.dayNote;
    await saveNote(editor);
    if (editor.conflict) return;
    change();
    paint();
    await refresh();
  }
  const run = (work: () => Promise<unknown> | unknown) => {
    void Promise.resolve().then(work).catch(fail);
  };

  bindPageEvents({
    host,
    view,
    state,
    today,
    ime,
    composing,
    onNoteCompositionEnd,
    paint,
    paintStatus,
    run,
    show,
    refresh,
    loadNotes,
    loadDayNote,
    queueSave,
    saveNote,
    openNote,
    deleteNote,
    draftFor,
    openEntry,
    readForm,
    saveEntry: () => work.press(view.querySelector<HTMLButtonElement>("[data-jelly-save]"), saveEntry),
    closePanel,
    deleteEntry,
    toggleDone,
    quickAdd,
    saveCategory,
    deleteCategory,
  });

  // Opened by id (search, the side panel, an Assistant result): show the entry or note where it lives.
  root.addEventListener("molis-work:select-item", (event) => {
    const detail = (event as CustomEvent<{ itemId?: unknown; quiet?: unknown } | null>).detail,
      id = detail?.itemId,
      quiet = detail?.quiet === true;
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    run(async () => {
      // A refused read is said as the platform says it, never as gone (VUX-12).
      // Only a refusal or a row that is not there counts as unreadable; any other failure (the Host restarting, a damaged row) is a failure.
      let refused = false, reason: unknown;
      const settle = (error: unknown): null => {
        const failure = error as Failure | null;
        reason = error;
        refused = Boolean(host.readRefusal(failure?.status ?? 0, failure?.code));
        if (refused || failure?.status === 404 || failure?.code === "jelly.not_found") return null;
        throw error;
      };
      try {
        if (!await openNote(id)) return;
        state.noteQuery = "";
        await loadNotes();
        const selected = state.note.note;
        if (selected && !state.notes.some(note => note.id === selected.id)) state.notes.unshift(summaryOf(selected));
        state.tab = "notes";
        paint();
        return;
      } catch (error) {
        settle(error); /* not a note: an entry */
      }
      const found = refused
        ? null
        : await call<{ item?: JellyItem; series?: JellySeries }>(host, "jelly.item.get", { id }).catch(settle);
      const entry = found?.item ?? found?.series;
      // Gone or refused: the workbench is told, and the page says so where it would have been (user decision 2026-10-21); a reopen nobody asked for stays quiet.
      if (!entry) {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
        if (!quiet || refused) {
          state.notice = { error: reason };
          paint();
        }
        return;
      }
      const day = found?.item ? entry.start_date : entry.start_date > today ? entry.start_date : today;
      await show(() => {
        state.tab = "calendar";
        state.anchor = day;
        state.selected = day;
      });
      if (found?.item) {
        await openEntry(entry.id);
        paint();
      }
    });
  });
  scope.own(host.onRefresh(refresh));
  scope.own(() => {
    clearTimeout(state.dayNote.timer);
    clearTimeout(state.note.timer);
  });
  // The notes save after a pause in typing: a reload (a language switch) saves them now, and waits for it.
  saveOnDraftFlush(document, () => Promise.all([saveNote(state.dayNote), saveNote(state.note)]), scope.signal);
  window.addEventListener("pagehide", () => {
    void saveNote(state.dayNote).catch(() => undefined);
    void saveNote(state.note).catch(() => undefined);
  }, { once: true });
  window.addEventListener(
    "beforeunload",
    (event) => {
      if (state.dayNote.dirty || state.note.dirty || state.dayNote.saving || state.note.saving) {
        event.preventDefault();
        event.returnValue = "";
      }
    },
    { signal: scope.signal },
  );

  paint();
  void refresh();
}
