import { createFailureToast, isAbort, setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
import { localDate, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND } from "../refresh.js";
import { call, isConflict, readPages } from "./api.js";
import { noteName } from "../note-name.js";
import { blankNote, clockLabel, homeZone, isoWeekday, parseClock } from "./util.js";
import { bindPageEvents } from "./events.js";
import { noteMarks, period, renderCalendar, renderCategories, renderHeader, renderNotes, renderPanel } from "./views.js";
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
    title: note.title,
    day: note.day,
    revision: note.revision,
    updated_at: note.updated_at,
    excerpt: [...note.body.replace(/\s+/gu, " ").trim()].slice(0, 200).join(""),
  };
}

function buildDraft(entry: JellyOccurrence | null, day: string): Draft {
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
    body: `<div class="jelly-page" data-jelly-page aria-live="polite"></div>`,
  });
  const view = root.querySelector<HTMLElement>("[data-jelly-page]")!;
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

  function paint(preserveInputs = false): void {
    const scroll = view.querySelector(".jelly-nlist")?.scrollTop;
    const pendingInputs = preserveInputs ? [...view.querySelectorAll<HTMLInputElement>("[data-jelly-quick], [data-jelly-category-new] input, [data-jelly-category-name]:focus")]
      .map(input => [focusKey(input), input.value] as const) : [];
    const focused =
      document.activeElement instanceof HTMLElement && view.contains(document.activeElement)
        ? focusKey(document.activeElement)
        : null;
    const selection =
      document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement
        ? [document.activeElement.selectionStart, document.activeElement.selectionEnd]
        : null;
    const nextView = view.ownerDocument.createElement("template");
    nextView.innerHTML = `${renderHeader(state)}${state.notice ? `<p class="jelly-notice" role="status" data-jelly-notice></p>` : ""}${state.tab === "notes" ? renderNotes(state) : renderCalendar(state, noteDays)}${state.draft ? renderPanel(state, state.draft) : ""}${state.categoriesOpen ? renderCategories(state) : ""}`;
    // The failure view fills these after drawing: compare the page as it was drawn, so a failure on show does not redraw it (and the field
    // being typed in) on every paint. They are filled again below.
    for (const node of view.querySelectorAll("[data-jelly-notice], [data-jelly-load-error], .jelly-form-error")) node.textContent = "";
    if (view.innerHTML !== nextView.innerHTML) {
      const previous = view.firstElementChild, header = nextView.content.firstElementChild;
      if (previous && header && previous.isEqualNode(header)) {
        header.remove();
        while (previous.nextSibling) previous.nextSibling.remove();
        view.append(nextView.content);
      } else view.replaceChildren(nextView.content);
    }
    const notice = view.querySelector<HTMLElement>("[data-jelly-notice]");
    if (notice && state.notice) molisWorkRequest.show(notice, state.notice.error, uiText.text("jelly.sync.gone"));
    const loadError = view.querySelector<HTMLElement>("[data-jelly-load-error]");
    if (loadError) molisWorkRequest.show(loadError, state.error, uiText.text("jelly.load.failed-text"), { retry: () => void refresh().catch(fail) });
    const formError = view.querySelector<HTMLElement>(".jelly-form-error");
    if (formError && state.draft?.error) {
      const draft = state.draft;
      const retry = () => { if (state.draft === draft && !draft.busy) void saveEntry().catch(fail); };
      molisWorkRequest.show(formError, draft.error, uiText.text("jelly.error.action-failed"), {
        retry, retry_save: retry, check_result: () => { readForm(); void refresh().catch(fail); },
      });
    }
    for (const [selector, value] of pendingInputs) {
      const input = selector && view.querySelector<HTMLInputElement>(selector);
      if (input) input.value = value;
    }
    const list = view.querySelector(".jelly-nlist");
    if (list && scroll !== undefined) list.scrollTop = scroll;
    shareContext();
    if (focused) {
      const again = view.querySelector<HTMLElement>(focused);
      again?.focus();
      if (
        selection &&
        (again instanceof HTMLTextAreaElement || again instanceof HTMLInputElement) &&
        again.type !== "date"
      )
        try {
          again.setSelectionRange(selection[0], selection[1]);
        } catch {
          /* not every input keeps a selection */
        }
    }
  }
  const focusKey = (element: HTMLElement): string | null => {
    for (const name of ["data-jelly-search", "data-jelly-note-search", "data-jelly-note-body", "data-jelly-quick"])
      if (element.hasAttribute(name)) return `[${name}]`;
    if (element.dataset.jellyTab) return `[data-jelly-tab="${CSS.escape(element.dataset.jellyTab)}"]`;
    if (element.dataset.jellyMode) return `[data-jelly-mode="${CSS.escape(element.dataset.jellyMode)}"]`;
    if (element.dataset.jellyCategoryName) return `[data-jelly-category-name="${CSS.escape(element.dataset.jellyCategoryName)}"]`;
    if (element.matches("[data-jelly-category-new] input")) return "[data-jelly-category-new] input";
    if (element.closest("[data-jelly-form]") && element.getAttribute("name"))
      return `[data-jelly-form] [name="${CSS.escape(element.getAttribute("name")!)}"]`;
    return null;
  };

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
  function queueSave(editor: NoteEditor): void {
    editor.dirty = true;
    clearTimeout(editor.timer);
    editor.timer = window.setTimeout(() => {
      void saveNote(editor).then(paintStatus, fail);
    }, SAVE_AFTER);
    paintStatus();
  }
  function paintStatus(): void {
    for (const box of view.querySelectorAll<HTMLElement>("[data-jelly-note-status]")) {
      const editor = box.closest("[data-jelly-day-note]") ? state.dayNote : state.note;
      box.textContent = editor.saving
        ? uiText.text("jelly.note.saving")
        : editor.dirty
          ? uiText.text("jelly.note.editing")
          : editor.note
            ? uiText.text("jelly.note.saved")
            : "";
      box.dataset.mwState = editor.saving ? "saving" : editor.dirty ? "unsaved" : "saved";
    }
    for (const box of view.querySelectorAll<HTMLElement>("[data-jelly-note-marks]"))
      setHtmlIfChanged(box, noteMarks(box.closest("[data-jelly-day-note]") ? state.dayNote : state.note));
  }
  /** Put a merged text into the open editor in place, keeping the caret where it was as far as the text allows. */
  function paintNoteText(editor: NoteEditor): void {
    for (const area of view.querySelectorAll<HTMLTextAreaElement>("[data-jelly-note-body]")) {
      if ((area.closest("[data-jelly-day-note]") ? state.dayNote : state.note) !== editor) continue;
      const { selectionStart, selectionEnd } = area;
      area.value = editor.body;
      area.setSelectionRange(Math.min(selectionStart, editor.body.length), Math.min(selectionEnd, editor.body.length));
    }
  }
  const saves = new WeakMap<NoteEditor, Promise<void>>();
  async function saveNote(editor: NoteEditor): Promise<void> {
    while (editor.dirty || saves.has(editor)) {
      if (editor.conflict) return;
      let pending = saves.get(editor);
      if (!pending) {
        pending = writeNote(editor).finally(() => saves.delete(editor));
        saves.set(editor, pending);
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
    clearTimeout(editor.timer);
    if (!editor.note && !editor.body.trim()) {
      editor.dirty = false;
      return;
    }
    editor.saving = true;
    editor.dirty = false;
    paintStatus();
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
      if (state.tab === "notes") {
        const list = view.querySelector(".jelly-nlist");
        const present = Boolean(list?.querySelector(`[data-jelly-note="${CSS.escape(note.id)}"]`));
        if (list && present !== matchesQuery) paint();
      }
    } catch (error) {
      editor.dirty = true;
      if (isConflict(error)) {
        editor.conflict = true;
        paint();
      } else throw error;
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
        state.draft.weekdays = series.weekdays;
        state.draft.until = series.until ?? "";
        state.draft.originalRule = { weekdays: [...series.weekdays], until: state.draft.until };
      }
    }
  }
  const readForm = (): void => readDraftForm(state.draft, view!);
  async function saveEntry(): Promise<void> {
    readForm();
    const draft = state.draft!;
    if (!draft.title.trim()) {
      draft.error = new Error(uiText.text("jelly.error.title-required"));
      paint();
      return;
    }
    const end = draft.end_date < draft.start_date ? draft.start_date : draft.end_date;
    const schedule = {
      start_date: draft.start_date,
      end_date: end,
      reminder_minutes: draft.reminder_minutes === "" ? null : Number(draft.reminder_minutes),
      start_time: draft.allDay ? null : parseClock(draft.start_time),
      end_time: draft.allDay ? null : parseClock(draft.end_time),
    };
    if (schedule.reminder_minutes !== null && (!Number.isInteger(schedule.reminder_minutes) || schedule.reminder_minutes < 0 || schedule.reminder_minutes > 10_080)) {
      draft.error = new Error(uiText.text("jelly.error.reminder-range"));
      paint();
      return;
    }
    if (
      !draft.allDay &&
      (schedule.start_time === null ||
        schedule.end_time === null ||
        (end === draft.start_date && schedule.end_time <= schedule.start_time))
    ) {
      draft.error = new Error(uiText.text("jelly.error.time-order"));
      paint();
      return;
    }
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
    paint();
    try {
      const entry = draft.occurrence;
      if (!entry) {
        if (draft.repeat) {
          if (!draft.weekdays.length) throw new Error(uiText.text("jelly.error.weekdays"));
          await call(host, "jelly.series.create", { series: { ...fields, ...rule, time_zone: homeZone() } });
        } else await call(host, "jelly.item.create", { item: { ...fields, time_zone: homeZone() } });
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
      await refresh();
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
    await refresh();
    toast("jelly.item.deleted", { title: entry.title }, () => {
      void undo(restore);
    });
  }
  async function toggleDone(entry: JellyOccurrence): Promise<void> {
    const completed = entry.completed_at === null;
    if (entry.series_id)
      await call(host, "jelly.series.update", {
        id: entry.series_id,
        original_date: entry.original_date,
        scope: "onlyThis",
        patch: { completed },
      });
    else
      await call(host, "jelly.item.update", { id: entry.id, patch: { completed } });
    await refresh();
  }
  async function quickAdd(input: HTMLInputElement): Promise<void> {
    if (input.disabled) return;
    const title = input.value.trim();
    if (!title) return;
    input.disabled = true;
    try {
      await call(host, "jelly.item.create", {
        item: { title, kind: "task", start_date: state.selected, time_zone: homeZone() },
      });
      input.value = "";
      await refresh();
    } finally {
      input.disabled = false;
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
    saveEntry,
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
