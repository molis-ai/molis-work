import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
import { followSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { excerpt, noteName } from "../ui.js";
import { blankNote, call, isConflict, readPages, type Failure, type JellyHost, type JellyNote, type JellyRestoreReceipt, type JellyState, type NoteEditor, type NoteSummary } from "./util.js";
import { noteMarks, period } from "./views.js";

const uiText = globalThis.t;
const SAVE_AFTER = 800;
const NOTE_BOXES = { day: "[data-jelly-day-note]", note: "[data-jelly-notes-editor]" } as const;
type Where = "day" | "note";

export const noteSummaryOf = (note: JellyNote): NoteSummary => ({
  id: note.id, name: noteName(note), title: note.title, day: note.day,
  revision: note.revision, updated_at: note.updated_at, excerpt: excerpt(note.body),
});

export interface NotesDeps {
  host: JellyHost;
  view: HTMLElement;
  state: JellyState;
  composing: WeakSet<EventTarget>;
  paint(keepTyped?: boolean): void;
  fail(error: unknown): void;
  toast(message: string, undo?: () => void): void;
  undo(restore: JellyRestoreReceipt): Promise<void>;
}

interface NotesCtx extends NotesDeps {
  deferredMerge: WeakSet<NoteEditor>;
  saves: WeakMap<NoteEditor, Promise<void>>;
  lines: Map<Where, { editor: NoteEditor; line: HTMLElement; save: ReturnType<typeof followSave> }>;
  noteDays: Set<string>;
  noteDaysSeq: number;
  notesSeq: number;
  dayNoteSeq: number;
  openSeq: number;
  loadedNotesQuery: string | undefined;
}

const lineOf = (ctx: NotesCtx, editor: NoteEditor) => [...ctx.lines.values()].find(entry => entry.editor === editor)?.save;
const unfollow = (ctx: NotesCtx, where: Where): void => { ctx.lines.get(where)?.save?.dispose(); ctx.lines.delete(where); };
const resetEditor = (state: JellyState, editor: NoteEditor): void => {
  clearTimeout(editor.timer);
  delete editor.title;
  delete editor.base;
  Object.assign(editor, blankNote(editor === state.dayNote ? state.selected : null));
};

function followNoteLine(ctx: NotesCtx, where: Where, editor: NoteEditor | null, line: HTMLElement | null): void {
  const now = ctx.lines.get(where);
  if (now && now.editor === editor && now.line === line) return;
  unfollow(ctx, where);
  if (!line) return;
  line.removeAttribute("data-mw-state");
  line.replaceChildren();
  // A note that met a newer version waits for the person: its alert says so, and nothing is saved until then.
  if (!editor || editor.conflict) return;
  const save = followSave(line, {
    words: { unsaved: uiText.text("jelly.note.editing"), saving: uiText.text("jelly.note.saving"), saved: uiText.text("jelly.note.saved"),
      failed: uiText.text("jelly.note.failed"), retry: uiText.text("jelly.note.retry") },
    save: () => ctx.saves.get(editor) ?? saveNote(ctx, editor),
    retry: () => void saveNote(ctx, editor).then(() => paintNoteStatus(ctx), ctx.fail),
  });
  ctx.lines.set(where, { editor, line, save });
  if (editor.dirty) save?.markDirty();
}

function queueNoteSave(ctx: NotesCtx, editor: NoteEditor): void {
  editor.dirty = true;
  if (editor.failed) { editor.failed = false; paintNoteStatus(ctx); }
  lineOf(ctx, editor)?.markDirty();
  clearTimeout(editor.timer);
  editor.timer = window.setTimeout(() => { void saveNote(ctx, editor).then(() => paintNoteStatus(ctx), ctx.fail); }, SAVE_AFTER);
}

/** The text, the save line and the other writer's marks of each note on screen, filled in without redrawing the field being written in. */
function paintNoteStatus(ctx: NotesCtx): void {
  for (const where of ["day", "note"] as const) {
    const box = ctx.view.querySelector<HTMLElement>(NOTE_BOXES[where]), editor = where === "day" ? ctx.state.dayNote : ctx.state.note;
    const ready = where === "note" || editor.day === ctx.state.selected;
    const area = box?.querySelector<HTMLTextAreaElement>("[data-jelly-note-body]");
    if (area) {
      area.readOnly = !ready;
      area.toggleAttribute("data-draft-kept", !editor.failed);
      const text = ready ? editor.body : "";
      if (!ctx.composing.has(area) && area.value !== text) { area.value = text; window.molisFit?.(area); }
    }
    const title = box?.querySelector<HTMLTextAreaElement>("[data-jelly-note-title]");
    const value = editor.title ?? editor.note?.title ?? "";
    title?.toggleAttribute("data-draft-kept", !editor.failed);
    if (title && !ctx.composing.has(title) && title.value !== value) {
      title.value = value;
      window.molisFit?.(title);
    }
    followNoteLine(ctx, where, ready ? editor : null, box?.querySelector<HTMLElement>("[data-jelly-note-status]") ?? null);
    const marks = box?.querySelector<HTMLElement>("[data-jelly-note-marks]");
    if (marks) setHtmlIfChanged(marks, ready ? noteMarks(editor) : "");
  }
}

/** Put a merged text into the open editor in place, keeping the caret where it was as far as the text allows. */
function paintNoteText(ctx: NotesCtx, editor: NoteEditor): void {
  for (const area of ctx.view.querySelectorAll<HTMLTextAreaElement>("[data-jelly-note-body]")) {
    if ((area.closest("[data-jelly-day-note]") ? ctx.state.dayNote : ctx.state.note) !== editor) continue;
    if (ctx.composing.has(area)) { ctx.deferredMerge.add(editor); continue; }
    const { selectionStart, selectionEnd } = area;
    area.value = editor.body;
    area.setSelectionRange(Math.min(selectionStart, editor.body.length), Math.min(selectionEnd, editor.body.length));
    window.molisFit?.(area);
  }
}

async function refreshNoteDays(ctx: NotesCtx, signal = ctx.host.scope.signal): Promise<void> {
  if (ctx.state.tab !== "calendar" || ctx.state.mode !== "month") return;
  const range = period(ctx.state), seq = ++ctx.noteDaysSeq;
  const current = () => !signal.aborted && seq === ctx.noteDaysSeq && ctx.state.tab === "calendar" && ctx.state.mode === "month";
  try {
    const days = await readPages(cursor => call<Page<string>>(ctx.host, "jelly.note.days", { ...range, cursor }), current);
    if (days && current()) ctx.noteDays = new Set(days.items);
  } catch (error) {
    if (!current()) return;
    ctx.noteDays.clear();
    throw error;
  }
}

async function loadDayNote(ctx: NotesCtx, signal = ctx.host.scope.signal, reload = false): Promise<void> {
  const { state, host } = ctx;
  const day = state.selected, editor = state.dayNote, original = editor.note, seq = ++ctx.dayNoteSeq;
  const body = editor.body, area = ctx.view.querySelector("[data-jelly-day-note] [data-jelly-note-body]");
  const current = () => !signal.aborted && seq === ctx.dayNoteSeq && state.tab === "calendar" && state.selected === day &&
    state.dayNote === editor && original === editor.note && !(area && ctx.composing.has(area)) &&
    (reload ? editor.body === body && !editor.saving : !(editor.day === day && (editor.dirty || editor.saving || editor.conflict)));
  if (!current()) return;
  const { items } = await call<Page<NoteSummary>>(host, "jelly.note.list", { day, page_size: 1 });
  if (!current()) return;
  const first = items[0];
  if (!reload && first && original?.id === first.id && original.revision === first.revision && editor.day === day) return;
  const note = first ? (await call<{ note: JellyNote }>(host, "jelly.note.get", { id: first.id })).note : null;
  if (current()) state.dayNote = { ...blankNote(day), note, body: note?.body ?? "" };
}

async function loadNotes(ctx: NotesCtx, append = false, signal = ctx.host.scope.signal, keepDepth = false): Promise<void> {
  const { state, host } = ctx;
  const query = state.noteQuery, cursor = append ? state.notesCursor : null;
  if (append && (query !== ctx.loadedNotesQuery || cursor === null)) return;
  const seq = ++ctx.notesSeq, previous = state.notes;
  const current = () => !signal.aborted && seq === ctx.notesSeq && query === state.noteQuery;
  const minimum = keepDepth && query === ctx.loadedNotesQuery ? Math.max(1, state.notes.length) : 1;
  const page = await readPages(next => call<Page<NoteSummary>>(host, "jelly.note.list", { query, cursor: next }), current, cursor, minimum);
  if (!page || !current()) return;
  if (state.notes !== previous) return loadNotes(ctx, append, signal, keepDepth);
  const rows = new Map((append ? state.notes : []).map(row => [row.id, row]));
  for (const row of page.items) rows.set(row.id, row);
  state.notes = [...rows.values()];
  state.notesCursor = page.next_cursor;
  state.notesRead = true;
  ctx.loadedNotesQuery = query;
}

async function refreshOpenNote(ctx: NotesCtx, signal: AbortSignal, reload = false): Promise<void> {
  const { state, host } = ctx;
  const editor = state.note, original = editor.note, body = editor.body, day = editor.day;
  // A writing session keeps the revision it was based on until the person explicitly reloads.
  const current = () => !signal.aborted && state.tab === "notes" && state.note === editor &&
    editor.note === original && !editor.saving && (reload ? editor.body === body && editor.day === day : state.noteRead && !editor.dirty && !editor.conflict);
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

async function writeNote(ctx: NotesCtx, editor: NoteEditor): Promise<void> {
  const { state, host } = ctx;
  editor.saving = true;
  editor.dirty = false;
  editor.failed = false;
  const { body, title, day, dayEdited } = editor, previousDay = editor.note?.day ?? null;
  const read = editor.base ?? (editor.note ? { revision: editor.note.revision, body: editor.note.body, title: editor.note.title } : null);
  try {
    const { note } = await call<{ note: JellyNote }>(
      host, "jelly.note.save",
      { body, ...(dayEdited || !editor.note ? { day } : {}), ...(editor.note ? { id: editor.note.id, read_revision: read!.revision, read_body: read!.body } : {}),
        ...(title === undefined ? {} : { title, ...(read ? { read_title: read.title } : {}) }) },
    );
    editor.note = note;
    // A choice made during the save still counts even if it matches the date we had read.
    if (editor === state.note && editor.dayEdited === dayEdited && editor.day === day) {
      editor.day = note.day;
      editor.dayEdited = false;
    }
    // A body-only change must not clear another writer's title or its conflict marker.
    if (editor.title === title) delete editor.title;
    if (editor.body === body && editor.title === undefined) {
      editor.base = undefined;
      if (note.body !== body) { editor.body = note.body; paintNoteText(ctx, editor); }
    } else {
      editor.dirty = true;
      const sentTitle = title ?? read?.title ?? "";
      editor.base = note.body === body && (editor.title === undefined || note.title === sentTitle)
        ? undefined : { revision: read?.revision ?? 0, body, title: sentTitle };
    }
    const other = editor === state.dayNote ? state.note : state.dayNote;
    if (other.note?.id === note.id && !other.dirty && !other.saving) {
      if (other === state.dayNote && note.day !== state.selected) resetEditor(state, other);
      else Object.assign(other, { note, body: note.body, base: undefined, day: other === state.dayNote ? state.selected : note.day });
    }
    if (note.day) ctx.noteDays.add(note.day);
    if (previousDay !== note.day) await refreshNoteDays(ctx).catch(ctx.fail);
    const needle = state.noteQuery.trim().toLowerCase();
    const matches = !needle || note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle);
    state.notes = matches ? [noteSummaryOf(note), ...state.notes.filter(row => row.id !== note.id)] : state.notes.filter(row => row.id !== note.id);
    ctx.paint(true);
  } catch (error) {
    editor.dirty = true;
    if (isConflict(error)) { editor.conflict = true; ctx.paint(); }
    else { editor.failed = true; paintNoteStatus(ctx); throw error; }
  } finally {
    editor.saving = false;
  }
  refreshMovedDay(ctx, editor);
}

function refreshMovedDay(ctx: NotesCtx, editor: NoteEditor): void {
  if (editor !== ctx.state.dayNote || !editor.note || editor.note.day === editor.day || editor.dirty || editor.saving) return;
  void loadDayNote(ctx).then(() => {
    if (ctx.state.dayNote !== editor && !ctx.host.scope.signal.aborted) ctx.paint(true);
  }, ctx.fail);
}

async function saveNote(ctx: NotesCtx, editor: NoteEditor): Promise<void> {
  while (editor.dirty || ctx.saves.has(editor)) {
    if (editor.conflict) return;
    let pending = ctx.saves.get(editor);
    if (!pending) {
      clearTimeout(editor.timer);
      if (!editor.note && !editor.body.trim() && !editor.title?.trim()) {
        editor.dirty = false;
        for (const [where, entry] of ctx.lines) if (entry.editor === editor) unfollow(ctx, where);
        return;
      }
      pending = writeNote(ctx, editor).finally(() => ctx.saves.delete(editor));
      ctx.saves.set(editor, pending);
      void lineOf(ctx, editor)?.flush();
    }
    await pending;
  }
}

async function openNote(ctx: NotesCtx, id: string, selected?: () => boolean): Promise<boolean> {
  const { state, host } = ctx;
  const request = ++ctx.openSeq, previous = state.note, tab = state.tab;
  const current = () => !host.scope.signal.aborted && request === ctx.openSeq && previous === state.note && state.tab === tab && selected?.() !== false;
  await saveNote(ctx, previous);
  if (!current() || previous.conflict || previous.dirty || previous.saving) return false;
  const before = previous.body, title = previous.title, day = previous.day;
  const { note } = await call<{ note: JellyNote }>(host, "jelly.note.get", { id });
  if (!current() || previous.body !== before || previous.title !== title || previous.day !== day || previous.dirty || previous.saving || previous.conflict) return false;
  state.note = { ...blankNote(note.day), note, body: note.body };
  state.noteRead = Boolean(note.body.trim());
  return true;
}

async function deleteNote(ctx: NotesCtx, editor: NoteEditor): Promise<void> {
  if (!editor.note) return;
  const { state, host } = ctx;
  const id = editor.note.id;
  await saveNote(ctx, editor);
  if (editor.note?.id !== id || editor.conflict || editor.dirty || editor.saving) return;
  const note = editor.note;
  const { restore } = await call<{ restore: JellyRestoreReceipt }>(host, "jelly.note.delete", { id: note.id });
  state.notes = state.notes.filter((row) => row.id !== note.id);
  // New edits made while the deletion was in flight stay visible as a conflict.
  for (const draft of new Set([editor, state.note, state.dayNote])) {
    if (draft.note?.id !== note.id) continue;
    if (draft.dirty || draft.saving) draft.conflict = true;
    else resetEditor(state, draft);
  }
  if (note.day) await refreshNoteDays(ctx).catch(() => { ctx.noteDays.delete(note.day!); });
  ctx.toast(uiText.text("jelly.note.deleted", { title: noteName(note) || uiText.text("jelly.note.untitled") }), () => { void ctx.undo(restore); });
}

/** Manages the day-rail and notes-tab editors: loading, debounced autosave, IME-safe merging and deletion. */
export function createNotesController(deps: NotesDeps) {
  const ctx: NotesCtx = {
    ...deps, deferredMerge: new WeakSet(), saves: new WeakMap(), lines: new Map(),
    noteDays: new Set(), noteDaysSeq: 0, notesSeq: 0, dayNoteSeq: 0, openSeq: 0, loadedNotesQuery: undefined,
  };
  deps.host.scope.own(() => { unfollow(ctx, "day"); unfollow(ctx, "note"); });
  return {
    getNoteDays: (): ReadonlySet<string> => ctx.noteDays,
    loadDayNote: (signal?: AbortSignal) => loadDayNote(ctx, signal),
    loadNotes: (append?: boolean, signal?: AbortSignal, keepDepth?: boolean) => loadNotes(ctx, append, signal, keepDepth),
    refreshOpenNote: (signal: AbortSignal) => refreshOpenNote(ctx, signal),
    reloadNote: (editor: NoteEditor) => editor === ctx.state.dayNote
      ? loadDayNote(ctx, ctx.host.scope.signal, true) : refreshOpenNote(ctx, ctx.host.scope.signal, true),
    refreshNoteDays: (signal?: AbortSignal) => refreshNoteDays(ctx, signal),
    paintStatus: () => paintNoteStatus(ctx),
    onNoteCompositionEnd(editor: NoteEditor, area: HTMLTextAreaElement, startValue: string): void {
      if (area.matches("[data-jelly-note-title]")) {
        if (area.value !== startValue) { editor.title = area.value; queueNoteSave(ctx, editor); }
        else paintNoteStatus(ctx);
      } else if (ctx.deferredMerge.delete(editor) && area.value === startValue) paintNoteText(ctx, editor);
      else if (area.value !== editor.body) { editor.body = area.value; queueNoteSave(ctx, editor); }
      refreshMovedDay(ctx, editor);
    },
    queueSave: (editor: NoteEditor) => queueNoteSave(ctx, editor),
    saveNote: (editor: NoteEditor) => saveNote(ctx, editor),
    openNote: (id: string, selected?: () => boolean) => openNote(ctx, id, selected),
    deleteNote: (editor: NoteEditor) => deleteNote(ctx, editor),
  };
}
