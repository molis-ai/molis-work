import { composing as isComposingEvent, type ImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { addLocalDays, CATEGORY_COLORS, CATEGORY_COLOR_IDS, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blankNote, call, type Draft, type JellyHost, type JellyOccurrence, type JellyState, type NoteEditor } from "./util.js";
import { period } from "./views.js";

/** What the page's controls need from the page (`mountJelly`): its state, how it draws, and the changes it makes. */
export interface JellyPage {
  readonly host: JellyHost;
  readonly view: HTMLElement;
  readonly state: JellyState;
  readonly today: string;
  readonly ime: ImeGuard;
  readonly composing: WeakSet<EventTarget>;
  onNoteCompositionEnd(editor: NoteEditor, area: HTMLTextAreaElement, startValue: string): void;
  paint(): void;
  paintStatus(): void;
  run(work: () => Promise<unknown> | unknown): void;
  show(change: () => void): Promise<void>;
  refresh(): Promise<void>;
  loadNotes(append?: boolean): Promise<void>;
  loadDayNote(): Promise<void>;
  queueSave(editor: NoteEditor): void;
  saveNote(editor: NoteEditor): Promise<void>;
  openNote(id: string): Promise<boolean>;
  deleteNote(editor: NoteEditor): Promise<void>;
  draftFor(entry: JellyOccurrence | null, day?: string): Draft;
  openEntry(id: string): Promise<void>;
  readForm(): void;
  saveEntry(): Promise<void>;
  /** Closes the entry's form; unless told not to, asks first when something was written in it. */
  closePanel(ask?: boolean): Promise<boolean>;
  deleteEntry(entry: JellyOccurrence): Promise<void>;
  /** Opens the repeat editor over the form; "done" keeps what it holds, "stop" leaves the entry without a repeat. */
  openRepeat(): void;
  closeRepeat(outcome: "back" | "done" | "stop"): void;
  /** Changes every selected entry at once. */
  changePicked(change: "complete" | "delete" | "move", day?: string): Promise<void>;
  toggleDone(entry: JellyOccurrence): Promise<void>;
  quickAdd(input: HTMLInputElement): Promise<void>;
  saveCategory(id: string, patch: { name?: string; color?: string }): Promise<void>;
  deleteCategory(id: string): Promise<void>;
}

const editorOf = (state: JellyState, target: Element): NoteEditor =>
  target.closest("[data-jelly-day-note]") ? state.dayNote : state.note;

function applySearch(page: JellyPage, target: HTMLInputElement): boolean {
  if (target.matches("[data-jelly-search]")) {
    page.state.query = target.value;
    page.paint();
    return true;
  }
  if (target.matches("[data-jelly-note-search]")) {
    page.state.noteQuery = target.value;
    page.run(async () => { await page.loadNotes(); page.paint(); });
    return true;
  }
  return false;
}

async function leaveNote(page: JellyPage, goTo?: string): Promise<void> {
  const { state, view } = page;
  const origin = state.fromDay, id = state.note.note?.id;
  const back = () => {
    state.note = blankNote();
    delete state.fromDay;
    delete state.selection;
    if (origin || goTo) state.tab = "calendar";
    if (goTo) {
      state.selected = state.anchor = goTo;
      if (state.mode === "list") state.mode = "month";
    } else if (origin) {
      state.selected = origin.day;
    }
  };
  if (origin || goTo) {
    await page.show(back);
    if (!origin || goTo || state.tab !== "calendar") return;
    for (const key of ["body", "main", "rail"] as const) {
      const node = view.querySelector<HTMLElement>(`.jelly-${key}`);
      if (node) node.scrollTop = origin[key];
    }
    view.querySelector<HTMLElement>(".jelly-sec [data-jelly-act=expand]")?.focus({ preventScroll: true });
  } else {
    const current = state.note;
    await page.saveNote(current);
    if (state.note !== current || current.conflict) return;
    back();
    page.paint();
    if (id) view.querySelector<HTMLElement>(`[data-jelly-note="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }
}

async function expandDay(page: JellyPage): Promise<void> {
  const { view, state } = page, day = state.selected;
  if (state.dayNote.day !== day) await page.loadDayNote();
  const editor = state.dayNote;
  await page.saveNote(editor);
  if (state.tab !== "calendar" || editor !== state.dayNote || editor.conflict || editor.day !== day || day !== state.selected) return;
  const scroll = (key: string) => view.querySelector(`.jelly-${key}`)?.scrollTop ?? 0;
  state.fromDay = { day, body: scroll("body"), main: scroll("main"), rail: scroll("rail") };
  state.tab = "notes";
  state.note = { ...blankNote(editor.note ? editor.note.day : day), note: editor.note, body: editor.body, open: true };
  state.noteRead = false;
  delete state.selection;
  page.paint();
  view.querySelector<HTMLTextAreaElement>("[data-jelly-note-body]")?.focus({ preventScroll: true });
}

async function switchNoteMode(page: JellyPage, read: boolean): Promise<void> {
  const { view, state } = page, editor = state.note;
  if (state.noteRead === read) return;
  const area = view.querySelector<HTMLTextAreaElement>("[data-jelly-writing-focus]") ?? view.querySelector<HTMLTextAreaElement>("[data-jelly-note-body]");
  if (read && area) state.selection = { title: area.hasAttribute("data-jelly-note-title"), start: area.selectionStart, end: area.selectionEnd, direction: area.selectionDirection };
  await page.saveNote(editor);
  if (state.note !== editor || state.tab !== "notes" || editor.conflict) return;
  state.noteRead = read;
  page.paint();
  if (read) return;
  const pos = state.selection;
  const next = view.querySelector<HTMLTextAreaElement>(pos?.title ? "[data-jelly-note-title]" : "[data-jelly-note-body]");
  next?.focus({ preventScroll: true });
  if (pos) next?.setSelectionRange(pos.start, pos.end, pos.direction);
}

function handleAction(page: JellyPage, act: string, target: HTMLElement, openNew: (day?: string) => void, closeCategories: () => void): void {
  const { state, view, today, run, show, refresh, loadNotes, loadDayNote, saveNote, openNote, deleteNote, readForm, openEntry, closePanel, deleteEntry, toggleDone } = page;
  if (act === "find" || act === "end-find") {
    const input = view.querySelector<HTMLInputElement>(".jelly-search input");
    view.querySelector(".jelly-head")?.toggleAttribute("data-searching", act === "find");
    if (act === "find") input?.focus();
    else if (input) { input.value = ""; applySearch(page, input); view.querySelector<HTMLElement>("[data-jelly-act=find]")?.focus(); }
    return;
  }
  if (act === "expand") return run(() => expandDay(page));
  if (act === "goto-day" && state.note.day) return run(() => leaveNote(page, state.note.day ?? undefined));
  if (act === "quick") {
    const input = view.querySelector<HTMLInputElement>("[data-jelly-quick]");
    if (input) { input.focus(); run(() => page.quickAdd(input)); }
    return;
  }
  if (act === "pick") {
    const list = view.querySelector<HTMLElement>("[data-jelly-list]");
    const active = list?.toggleAttribute("data-selecting");
    view.querySelector("[data-jelly-act=pick]")?.setAttribute("aria-pressed", String(!!active));
    return;
  }
  if (act === "today") return run(() => show(() => { state.anchor = today; state.selected = today; }));
  if (act === "new") return openNew();
  if (act === "close") return run(() => closePanel());
  if (act === "cancel") return run(() => closePanel(false));
  if (act === "delete-item" && state.draft?.occurrence) {
    readForm();
    const { occurrence } = state.draft;
    return run(() => deleteEntry(occurrence));
  }
  if (act === "complete-item" && state.draft?.occurrence) {
    const entry = state.draft.occurrence;
    return run(async () => { if (await closePanel()) await toggleDone(entry); });
  }
  if (act === "reload-item") {
    const id = state.draft?.occurrence?.id;
    state.draft = null;
    return run(async () => { await refresh(); if (id) { await openEntry(id); page.paint(); } });
  }
  if (act === "repeat") return page.openRepeat();
  if (act === "repeat-back" || act === "repeat-done" || act === "repeat-stop") return page.closeRepeat(act === "repeat-back" ? "back" : act === "repeat-done" ? "done" : "stop");
  if (act === "categories") { state.categoriesOpen = true; page.paint(); return; }
  if (act === "close-categories") return closeCategories();
  if (act === "more-notes") return run(async () => { await loadNotes(true); page.paint(); });
  if (act === "new-note" || act === "dated") {
    return run(async () => {
      await saveNote(state.note);
      if (state.note.conflict) return;
      state.tab = "notes";
      delete state.fromDay;
      delete state.selection;
      state.noteOrder = [];
      state.note = { ...blankNote(act === "dated" ? state.selected : null), open: true };
      state.noteRead = false;
      page.paint();
      view.querySelector<HTMLTextAreaElement>("[data-jelly-note-title]")?.focus();
    });
  }
  if (act === "note-back") return run(() => leaveNote(page));
  if (act === "delete-note") return run(async () => {
    const current = state.note;
    await deleteNote(current);
    if (current === state.note) await leaveNote(page);
  });
  if (act === "reload-note") {
    const editor = editorOf(state, target), id = editor.note?.id;
    run(async () => {
      if (editor === state.dayNote) { state.dayNote = blankNote(state.selected); await loadDayNote(); }
      else if (id) { state.note = blankNote(); await openNote(id).catch(() => { state.note = blankNote(); }); }
      page.paint();
    });
  }
}

function handleClick(page: JellyPage, target: HTMLElement, openNew: (day?: string) => void, closeCategories: () => void): void {
  const { state, run, show, paint, readForm, openEntry, closePanel, toggleDone, openNote, saveCategory, deleteCategory } = page;
  if (state.notice) { state.notice = null; paint(); }
  const at = <T extends HTMLElement = HTMLElement>(selector: string) => target.closest<T>(selector);
  if (target === at("dialog[data-jelly-panel]")) return run(() => closePanel());
  if (target === at("dialog[data-jelly-categories]")) return closeCategories();
  const tab = at("[data-jelly-tab]");
  if (tab) return run(() => show(() => {
    const next = tab.dataset.jellyTab as JellyState["tab"];
    if (next === "calendar") delete state.fromDay;
    state.tab = next;
  }));
  const mode = at("[data-jelly-mode]");
  if (mode) return run(() => show(() => {
    if (mode.dataset.jellyMode !== state.mode) state.anchor = state.selected;
    state.mode = mode.dataset.jellyMode as JellyState["mode"];
  }));
  const step = at("[data-jelly-step]");
  if (step) {
    const direction = Number(step.dataset.jellyStep);
    return run(() => show(() => {
      if (state.mode === "month") {
        const next = new Date(`${state.anchor.slice(0, 7)}-01T12:00:00`);
        next.setMonth(next.getMonth() + direction + 1, 0);
        next.setDate(Math.min(next.getDate(), Number(state.selected.slice(8))));
        state.anchor = localDate(next);
        state.selected = state.anchor;
      } else {
        const step = direction * (state.mode === "week" ? 7 : 14);
        state.selected = addLocalDays(state.selected, step);
        state.anchor = addLocalDays(state.anchor, step);
      }
    }));
  }
  const filter = at("[data-jelly-filter]");
  if (filter) {
    const id = filter.dataset.jellyFilter!;
    if (!id) state.filter.clear();
    else if (state.filter.has(id)) state.filter.delete(id); else state.filter.add(id);
    paint();
    return;
  }
  const batch = at("[data-jelly-batch]");
  if (batch) return run(() => page.changePicked(batch.dataset.jellyBatch as "complete" | "delete"));
  const toggle = at("[data-jelly-toggle]");
  if (toggle) {
    const entry = state.occurrences.find((occurrence) => occurrence.id === toggle.dataset.jellyToggle);
    if (entry) run(() => toggleDone(entry));
    return;
  }
  const open = at("[data-jelly-open]");
  if (open) return run(async () => { readForm(); await openEntry(open.dataset.jellyOpen!); paint(); });
  const day = at("[data-jelly-day]");
  if (day && !state.draft) {
    const key = day.dataset.jellyDay!;
    if (key !== state.selected) run(() => show(() => { state.selected = key; }));
    return;
  }
  if (state.draft) {
    const kind = at("[data-jelly-kind]");
    if (kind) { readForm(); state.draft.kind = kind.dataset.jellyKind as Draft["kind"]; paint(); return; }
  }
  const note = at("[data-jelly-note]"), stepNote = at("[data-jelly-note-step]");
  if (note || stepNote) return run(async () => {
    const order = note ? state.notes.map(row => row.id) : state.noteOrder ?? [];
    const id = note?.dataset.jellyNote ?? order[order.indexOf(state.note.note?.id ?? "") + Number(stepNote?.dataset.jellyNoteStep)];
    if (!id || !await openNote(id)) return;
    state.noteOrder = order;
    delete state.fromDay;
    delete state.selection;
    paint();
    const writing = page.view.querySelector<HTMLElement>(".jelly-writing");
    if (writing) writing.scrollTop = 0;
  });
  const noteMode = at("[data-jelly-note-mode]");
  if (noteMode) return run(() => switchNoteMode(page, noteMode.dataset.jellyNoteMode === "read"));
  const colour = at("[data-jelly-colour]");
  if (colour) {
    const tone = CATEGORY_COLOR_IDS.find(id => id === colour.dataset.jellyColour);
    if (tone) return run(() => saveCategory(colour.dataset.jellyCategory!, { color: CATEGORY_COLORS[tone] }));
  }
  const removeCategory = at("[data-jelly-category-delete]");
  if (removeCategory) return run(() => deleteCategory(removeCategory.dataset.jellyCategoryDelete!));
  const act = at("[data-jelly-act]")?.dataset.jellyAct;
  if (act) handleAction(page, act, target, openNew, closeCategories);
}

function handleInput(page: JellyPage, event: Event): void {
  const { state, view, composing, readForm, queueSave } = page;
  const target = event.target as HTMLInputElement | HTMLTextAreaElement;
  if (target.matches("[data-jelly-quick]")) {
    if (target.value) state.quickDrafts.set(state.selected, target.value);
    else state.quickDrafts.delete(state.selected);
    return;
  }
  if (target.closest("[data-jelly-form]")) {
    readForm();
    if (state.draft?.error) {
      state.draft.error = null;
      state.draft.invalid = undefined;
      const line = view.querySelector<HTMLElement>(".jelly-form-error");
      if (line) line.hidden = true;
      target.removeAttribute("aria-invalid");
    }
    return;
  }
  if (composing.has(target) || isComposingEvent(event as InputEvent)) return;
  if (applySearch(page, target as HTMLInputElement)) return;
  if (target.matches("[data-jelly-note-body]") || target.matches("[data-jelly-note-title]")) {
    const editor = editorOf(state, target);
    if (target.matches("[data-jelly-note-title]")) editor.title = target.value;
    else editor.body = target.value;
    queueSave(editor);
  }
}

function handleChange(page: JellyPage, event: Event): void {
  const { state, readForm, paint, queueSave, run, saveCategory } = page;
  const target = event.target as HTMLInputElement;
  if (target.matches("[data-jelly-jump]") && target.value) {
    const selected = target.value;
    target.closest<HTMLElement>("[popover]")?.hidePopover();
    run(() => page.show(() => { state.selected = state.anchor = selected; }));
  } else if (state.draft && target.matches("[name=category_id]")) readForm();
  else if (state.draft && target.matches("[data-jelly-all-day]")) { readForm(); state.draft.allDay = target.checked; paint(); }
  else if (target.matches("[data-jelly-batch-move]")) { const day = target.value; if (day) run(() => page.changePicked("move", day)); }
  else if (target.matches("[data-jelly-note-day]")) {
    state.note.day = target.value || null;
    state.note.dayEdited = true;
    target.closest<HTMLElement>("[popover]")?.hidePopover();
    queueSave(state.note);
    paint();
  }
  else if (target.matches("[data-jelly-category-name]")) {
    const name = target.value.trim();
    if (name) run(() => saveCategory(target.dataset.jellyCategoryName!, { name }));
  }
}

function handleSubmit(page: JellyPage, event: Event): void {
  const form = event.target as HTMLFormElement;
  if (form.matches("[data-jelly-confirm] form, [data-jelly-ask] form")) return;
  event.preventDefault();
  if (form.matches("[data-jelly-category-new]")) {
    const input = form.elements.namedItem("name") as HTMLInputElement, name = input.value.trim();
    if (name) page.run(async () => {
      await call(page.host, "jelly.category.save", {
        name, color: CATEGORY_COLORS[CATEGORY_COLOR_IDS[Math.max(0, page.state.categories.length - 1) % CATEGORY_COLOR_IDS.length]!],
      });
      if (input.value.trim() === name) input.value = "";
      await page.refresh();
      input.focus();
    });
  } else if (form.matches("[data-jelly-form]")) page.run(page.saveEntry);
}

function handleKeydown(page: JellyPage, event: KeyboardEvent, openNew: (day?: string) => void, closeCategories: () => void): void {
  const { state, view, ime, run, show, quickAdd, closePanel, saveNote, paintStatus } = page;
  const target = event.target as HTMLElement;
  const day = target.matches("[role=gridcell][data-jelly-day]") ? target.dataset.jellyDay! : null;
  const days = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
  if (day && days && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    run(async () => {
      await show(() => {
        state.selected = addLocalDays(day, days);
        const { start, end } = period(state);
        if (state.selected < start || state.selected > end) state.anchor = state.selected;
      });
      view.querySelector<HTMLElement>(`[role=gridcell][data-jelly-day="${state.selected}"]`)?.focus();
    });
  } else if (day && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); openNew(day); }
  else if (event.key === "Enter" && !ime.isActive(event) && target.matches("[data-jelly-quick]")) { event.preventDefault(); run(() => quickAdd(target as HTMLInputElement)); }
  else if (event.key === "Escape" && !ime.isActive(event) && (state.draft || state.categoriesOpen) && !target.closest("[data-jelly-confirm], [data-jelly-ask]")) {
    event.preventDefault();
    if (state.draft?.editingRepeat) page.closeRepeat("back");
    else if (state.draft) run(() => closePanel()); else closeCategories();
  } else if (event.key === "Escape" && !ime.isActive(event) && !view.querySelector("[popover]:popover-open")) {
    if (view.querySelector(".jelly-head[data-searching]")) handleAction(page, "end-find", target, openNew, closeCategories);
    else if (state.tab === "notes" && target.closest("[data-jelly-notes-editor]")) run(() => leaveNote(page));
    else if (view.querySelector("[data-jelly-list][data-selecting]")) handleAction(page, "pick", target, openNew, closeCategories);
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    run(async () => { await saveNote(state.dayNote); await saveNote(state.note); paintStatus(); });
  }
}

/** The page's own controls: clicks, typing, choices, forms and keys inside the Jelly view. */
export function bindPageEvents(page: JellyPage): void {
  const { view, state, composing, onNoteCompositionEnd, run, closePanel, saveNote, paintStatus, paint, draftFor } = page;
  const openNew = (day?: string): void => { state.draft = draftFor(null, day); paint(); };
  const closeCategories = (): void => { state.categoriesOpen = false; paint(); };
  // The platform's own way out of a dialog (a back gesture, for one) is the same as pressing Escape.
  for (const [selector, close] of [["[data-jelly-panel]", () => run(() => closePanel())], ["[data-jelly-categories]", closeCategories]] as const)
    view.querySelector(selector)?.addEventListener("cancel", (event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      close();
    });
  const composedStart = new WeakMap<EventTarget, string>();
  view.addEventListener("click", (event) => handleClick(page, event.target as HTMLElement, openNew, closeCategories));
  view.addEventListener("input", (event) => handleInput(page, event));
  view.addEventListener("change", (event) => handleChange(page, event));
  view.addEventListener("submit", (event) => handleSubmit(page, event));
  view.addEventListener("compositionstart", (event) => {
    if (event.target) composing.add(event.target);
    if (event.target instanceof HTMLTextAreaElement) composedStart.set(event.target, event.target.value);
  });
  view.addEventListener("compositionend", (event) => {
    if (event.target) composing.delete(event.target);
    const target = event.target as HTMLElement | null;
    if (target instanceof HTMLInputElement && applySearch(page, target)) return;
    if (target instanceof HTMLTextAreaElement && (target.matches("[data-jelly-note-body]") || target.matches("[data-jelly-note-title]"))) {
      onNoteCompositionEnd(editorOf(state, target), target, composedStart.get(target) ?? "");
      composedStart.delete(target);
    }
  });
  view.addEventListener("keydown", (event) => handleKeydown(page, event, openNew, closeCategories));
  view.addEventListener("focusin", event => {
    const target = event.target as HTMLElement;
    if (!target.matches("[data-jelly-note-title], [data-jelly-note-body]")) return;
    view.querySelector("[data-jelly-writing-focus]")?.removeAttribute("data-jelly-writing-focus");
    target.setAttribute("data-jelly-writing-focus", "");
  });
  view.addEventListener("focusout", (event) => {
    const target = event.target as HTMLElement;
    if (target.matches("[data-jelly-note-body]") || target.matches("[data-jelly-note-title]"))
      run(async () => { await saveNote(editorOf(state, target)); paintStatus(); });
  });
}
