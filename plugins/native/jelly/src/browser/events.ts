import type { ImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { addLocalDays, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { call } from "./api.js";
import { blankNote, TONE_COLORS, toneOf, type Tone } from "./util.js";
import { period } from "./views.js";
import type { Draft, JellyHost, JellyOccurrence, JellyState, NoteEditor } from "./types.js";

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
  closePanel(ask?: boolean): Promise<void>;
  deleteEntry(entry: JellyOccurrence, scope?: Draft["scope"]): Promise<void>;
  toggleDone(entry: JellyOccurrence): Promise<void>;
  quickAdd(input: HTMLInputElement): Promise<void>;
  saveCategory(id: string, patch: { name?: string; color?: string }): Promise<void>;
  deleteCategory(id: string): Promise<void>;
}

/** The page's own controls: clicks, typing, choices, forms and keys inside the Jelly view. */
export function bindPageEvents(page: JellyPage): void {
  const {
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
  } = page;
  const { draftFor, openEntry, readForm, saveEntry, closePanel, deleteEntry, toggleDone, quickAdd, saveCategory, deleteCategory } =
    page;
  const openNew = (day?: string): void => {
    state.draft = draftFor(null, day);
    paint();
  };
  const closeCategories = (): void => {
    state.categoriesOpen = false;
    paint();
  };
  // The platform's own way out of a dialog (a back gesture, for one) is the same as pressing Escape.
  for (const [selector, close] of [["[data-jelly-panel]", () => run(() => closePanel())], ["[data-jelly-categories]", closeCategories]] as const)
    view.querySelector(selector)?.addEventListener("cancel", (event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      close();
    });
  view.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (state.notice) {
      state.notice = null;
      paint();
    }
    const at = <T extends HTMLElement = HTMLElement>(selector: string) => target.closest<T>(selector);
    // Beside a side sheet, not in it.
    if (target === at("dialog[data-jelly-panel]")) return run(() => closePanel());
    if (target === at("dialog[data-jelly-categories]")) return closeCategories();
    const tab = at("[data-jelly-tab]");
    if (tab) {
      const next = tab.dataset.jellyTab as JellyState["tab"];
      run(() =>
        show(() => {
          state.tab = next;
        }),
      );
      return;
    }
    const mode = at("[data-jelly-mode]");
    if (mode) {
      run(() =>
        show(() => {
          state.mode = mode.dataset.jellyMode as JellyState["mode"];
        }),
      );
      return;
    }
    const step = at("[data-jelly-step]");
    if (step) {
      const direction = Number(step.dataset.jellyStep);
      run(() =>
        show(() => {
          if (state.mode === "month") {
            const first = new Date(`${state.anchor.slice(0, 7)}-01T12:00:00`);
            first.setMonth(first.getMonth() + direction);
            state.anchor = localDate(first);
          } else state.anchor = addLocalDays(state.anchor, direction * (state.mode === "week" ? 7 : 14));
          const { start, end } = period(state);
          if (state.selected < start || state.selected > end)
            state.selected = state.mode === "month" ? state.anchor : start;
        }),
      );
      return;
    }
    const filter = at("[data-jelly-filter]");
    if (filter) {
      const id = filter.dataset.jellyFilter!;
      if (state.filter.has(id)) state.filter.delete(id);
      else state.filter.add(id);
      paint();
      return;
    }
    const toggle = at("[data-jelly-toggle]");
    if (toggle) {
      const entry = state.occurrences.find((occurrence) => occurrence.id === toggle.dataset.jellyToggle);
      if (entry) run(() => toggleDone(entry));
      return;
    }
    const open = at("[data-jelly-open]");
    if (open) {
      const id = open.dataset.jellyOpen!;
      run(async () => {
        readForm();
        await openEntry(id);
        paint();
      });
      return;
    }
    const day = at("[data-jelly-day]");
    if (day && !state.draft) {
      const key = day.dataset.jellyDay!;
      if (key !== state.selected)
        run(() =>
          show(() => {
            state.selected = key;
          }),
        );
      return;
    }
    const kind = at("[data-jelly-kind]");
    if (kind && state.draft) {
      readForm();
      state.draft.kind = kind.dataset.jellyKind as Draft["kind"];
      paint();
      return;
    }
    const weekday = at("[data-jelly-weekday]");
    if (weekday && state.draft) {
      readForm();
      const value = Number(weekday.dataset.jellyWeekday);
      state.draft.weekdays = state.draft.weekdays.includes(value)
        ? state.draft.weekdays.filter((day) => day !== value)
        : [...state.draft.weekdays, value].sort();
      paint();
      return;
    }
    const draftCategory = at("[data-jelly-draft-category]");
    if (draftCategory && state.draft) {
      readForm();
      state.draft.category_id = draftCategory.dataset.jellyDraftCategory!;
      paint();
      return;
    }
    const note = at("[data-jelly-note]");
    if (note) {
      run(async () => {
        await openNote(note.dataset.jellyNote!);
        paint();
      });
      return;
    }
    const noteMode = at("[data-jelly-note-mode]");
    if (noteMode) {
      state.noteRead = noteMode.dataset.jellyNoteMode === "read";
      run(async () => {
        await saveNote(state.note);
        paint();
      });
      return;
    }
    const colour = at("[data-jelly-colour]");
    if (colour) {
      run(() =>
        saveCategory(colour.dataset.jellyCategory!, {
          color: TONE_COLORS[colour.dataset.jellyColour as Tone] ?? TONE_COLORS[toneOf("")],
        }),
      );
      return;
    }
    const removeCategory = at("[data-jelly-category-delete]");
    if (removeCategory) {
      run(() => deleteCategory(removeCategory.dataset.jellyCategoryDelete!));
      return;
    }
    const act = at("[data-jelly-act]")?.dataset.jellyAct;
    if (!act) return;
    if (act === "today")
      run(() =>
        show(() => {
          state.anchor = today;
          state.selected = today;
        }),
      );
    else if (act === "new") openNew();
    else if (act === "close") run(() => closePanel());
    else if (act === "cancel") run(() => closePanel(false));
    else if (act === "delete-item" && state.draft?.occurrence) {
      readForm();
      const entry = state.draft.occurrence,
        scope = state.draft.scope;
      run(() => deleteEntry(entry, scope));
    } else if (act === "complete-item" && state.draft?.occurrence) {
      const entry = state.draft.occurrence;
      state.draft = null;
      paint();
      run(() => toggleDone(entry));
    } else if (act === "reload-item") {
      const id = state.draft?.occurrence?.id;
      state.draft = null;
      run(async () => {
        await refresh();
        if (id) {
          await openEntry(id);
          paint();
        }
      });
    } else if (act === "categories") {
      state.categoriesOpen = true;
      paint();
    } else if (act === "close-categories") closeCategories();
    else if (act === "more-notes") run(async () => { await loadNotes(true); paint(); });
    else if (act === "new-note")
      run(async () => {
        await saveNote(state.note);
        if (state.note.conflict) return;
        state.tab = "notes";
        state.note = { ...blankNote(), open: true };
        state.noteRead = false;
        paint();
        view.querySelector<HTMLTextAreaElement>("[data-jelly-note-body]")?.focus();
      });
    else if (act === "note-back")
      run(async () => {
        await saveNote(state.note);
        if (state.note.conflict) return;
        state.note = blankNote();
        paint();
      });
    else if (act === "delete-note")
      run(async () => {
        await deleteNote(state.note);
        paint();
      });
    else if (act === "reload-note") {
      const editor = target.closest("[data-jelly-day-note]") ? state.dayNote : state.note,
        id = editor.note?.id;
      run(async () => {
        if (editor === state.dayNote) {
          state.dayNote = blankNote(state.selected);
          await loadDayNote();
        } else if (id) {
          state.note = blankNote();
          await openNote(id).catch(() => {
            state.note = blankNote();
          });
        }
        paint();
      });
    }
  });
  view.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement | HTMLTextAreaElement;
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
    if (target.matches("[data-jelly-search]")) {
      if (composing.has(target) || (event as InputEvent).isComposing) return;
      state.query = target.value;
      paint();
      return;
    }
    if (target.matches("[data-jelly-note-search]")) {
      if (composing.has(target) || (event as InputEvent).isComposing) return;
      state.noteQuery = target.value;
      run(async () => {
        await loadNotes();
        paint();
      });
      return;
    }
    if (target.matches("[data-jelly-note-body]")) {
      if (composing.has(target) || (event as InputEvent).isComposing) return;
      const editor = target.closest("[data-jelly-day-note]") ? state.dayNote : state.note;
      editor.body = target.value;
      queueSave(editor);
    }
  });
  view.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement;
    if (target.matches("[data-jelly-all-day]") && state.draft) {
      readForm();
      state.draft.allDay = target.checked;
      paint();
    } else if (target.matches("[data-jelly-repeat]") && state.draft) {
      readForm();
      state.draft.repeat = target.checked;
      paint();
    } else if (target.matches("[data-jelly-scope]") && state.draft) {
      readForm();
      state.draft.scope = target.value as Draft["scope"];
      paint();
    } else if (target.matches("[data-jelly-note-day]")) {
      state.note.day = target.value || null;
      queueSave(state.note);
    } else if (target.matches("[data-jelly-category-name]")) {
      const name = target.value.trim();
      if (name) run(() => saveCategory(target.dataset.jellyCategoryName!, { name }));
    }
  });
  view.addEventListener("submit", (event) => {
    const form = event.target as HTMLFormElement;
    // The question about leaving a form is a dialog's own form: the platform answers it.
    if (form.matches("[data-jelly-confirm] form")) return;
    event.preventDefault();
    if (form.matches("[data-jelly-category-new]")) {
      const input = form.elements.namedItem("name") as HTMLInputElement,
        name = input.value.trim();
      if (name)
        run(async () => {
          await call(host, "jelly.category.save", {
            name,
            color:
              TONE_COLORS[(["blue", "green", "amber", "purple", "teal", "red"] as const)[state.categories.length % 6]!],
          });
          if (input.value.trim() === name) input.value = "";
          await refresh();
          input.focus();
        });
    } else if (form.matches("[data-jelly-form]")) run(saveEntry);
  });
  const composedStart = new WeakMap<EventTarget, string>();
  view.addEventListener("compositionstart", (event) => {
    if (event.target) composing.add(event.target);
    if (event.target instanceof HTMLTextAreaElement) composedStart.set(event.target, event.target.value);
  });
  view.addEventListener("compositionend", (event) => {
    if (event.target) composing.delete(event.target);
    const target = event.target as HTMLElement | null;
    if (target instanceof HTMLInputElement && target.matches("[data-jelly-search]")) {
      state.query = target.value;
      paint();
    } else if (target instanceof HTMLInputElement && target.matches("[data-jelly-note-search]")) {
      state.noteQuery = target.value;
      run(async () => {
        await loadNotes();
        paint();
      });
    } else if (target instanceof HTMLTextAreaElement && target.matches("[data-jelly-note-body]")) {
      const editor = target.closest("[data-jelly-day-note]") ? state.dayNote : state.note;
      onNoteCompositionEnd(editor, target, composedStart.get(target) ?? "");
      composedStart.delete(target);
    }
  });
  view.addEventListener("keydown", (event) => {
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
    } else if (day && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      openNew(day);
    } else if (event.key === "Enter" && !ime.isActive(event) && target.matches("[data-jelly-quick]")) {
      event.preventDefault();
      run(() => quickAdd(target as HTMLInputElement));
    } else if (event.key === "Escape" && !ime.isActive(event) && (state.draft || state.categoriesOpen) && !target.closest("[data-jelly-confirm]")) {
      event.preventDefault();
      if (state.draft) run(() => closePanel());
      else closeCategories();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      run(async () => {
        await saveNote(state.dayNote);
        await saveNote(state.note);
        paintStatus();
      });
    }
  });
  view.addEventListener("focusout", (event) => {
    const target = event.target as HTMLElement;
    if (target.matches("[data-jelly-note-body]")) {
      const editor = target.closest("[data-jelly-day-note]") ? state.dayNote : state.note;
      run(async () => {
        await saveNote(editor);
        paintStatus();
      });
    }
  });
}
