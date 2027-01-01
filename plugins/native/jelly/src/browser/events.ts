import type { ImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { addLocalDays, CATEGORY_COLORS, CATEGORY_COLOR_IDS, localDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { call, type Draft, type JellyHost, type JellyOccurrence, type JellyState } from "./util.js";
import { period } from "./views.js";

/** What the page's controls need from the page (`mountJelly`): its state, how it draws, and the changes it makes. */
export interface JellyPage {
  readonly host: JellyHost;
  readonly view: HTMLElement;
  readonly state: JellyState;
  readonly today: string;
  readonly ime: ImeGuard;
  paint(): void;
  run(work: () => Promise<unknown> | unknown): void;
  show(change: () => void): Promise<void>;
  refresh(): Promise<void>;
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

function applySearch(page: JellyPage, target: HTMLInputElement): void {
  page.state.query = target.value;
  page.paint();
}

function handleAction(page: JellyPage, act: string, openNew: (day?: string) => void, closeCategories: () => void): void {
  const { state, view, today, run, show, refresh, readForm, openEntry, closePanel, deleteEntry, toggleDone } = page;
  if (act === "find" || act === "end-find") {
    const input = view.querySelector<HTMLInputElement>(".jelly-search input");
    view.querySelector(".jelly-head")?.toggleAttribute("data-searching", act === "find");
    if (act === "find") input?.focus();
    else if (input) { input.value = ""; applySearch(page, input); view.querySelector<HTMLElement>("[data-jelly-act=find]")?.focus(); }
    return;
  }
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
}

function handleClick(page: JellyPage, target: HTMLElement, openNew: (day?: string) => void, closeCategories: () => void): void {
  const { state, run, show, paint, readForm, openEntry, closePanel, toggleDone, saveCategory, deleteCategory } = page;
  if (state.notice) { state.notice = null; paint(); }
  const at = <T extends HTMLElement = HTMLElement>(selector: string) => target.closest<T>(selector);
  if (target === at("dialog[data-jelly-panel]")) return run(() => closePanel());
  if (target === at("dialog[data-jelly-categories]")) return closeCategories();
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
  const colour = at("[data-jelly-colour]");
  if (colour) {
    const tone = CATEGORY_COLOR_IDS.find(id => id === colour.dataset.jellyColour);
    if (tone) return run(() => saveCategory(colour.dataset.jellyCategory!, { color: CATEGORY_COLORS[tone] }));
  }
  const removeCategory = at("[data-jelly-category-delete]");
  if (removeCategory) return run(() => deleteCategory(removeCategory.dataset.jellyCategoryDelete!));
  const act = at("[data-jelly-act]")?.dataset.jellyAct;
  if (act) handleAction(page, act, openNew, closeCategories);
}

function handleInput(page: JellyPage, event: Event): void {
  const { state, view, readForm } = page;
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
  if (target.matches("[data-jelly-search]") && !page.ime.isActive(event)) applySearch(page, target as HTMLInputElement);
}

function handleChange(page: JellyPage, event: Event): void {
  const { state, readForm, paint, run, saveCategory } = page;
  const target = event.target as HTMLInputElement;
  if (target.matches("[data-jelly-jump]") && target.value) {
    const selected = target.value;
    target.closest<HTMLElement>("[popover]")?.hidePopover();
    run(() => page.show(() => { state.selected = state.anchor = selected; }));
  } else if (state.draft && target.matches("[name=category_id]")) readForm();
  else if (state.draft && target.matches("[data-jelly-all-day]")) { readForm(); state.draft.allDay = target.checked; paint(); }
  else if (target.matches("[data-jelly-batch-move]")) { const day = target.value; if (day) run(() => page.changePicked("move", day)); }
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
  const { state, view, ime, run, show, quickAdd, closePanel } = page;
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
    if (view.querySelector(".jelly-head[data-searching]")) handleAction(page, "end-find", openNew, closeCategories);
    else if (view.querySelector("[data-jelly-list][data-selecting]")) handleAction(page, "pick", openNew, closeCategories);
  }
}

/** The page's own controls: clicks, typing, choices, forms and keys inside the Jelly view. */
export function bindPageEvents(page: JellyPage): void {
  const { view, state, run, closePanel, paint, draftFor } = page;
  const openNew = (day?: string): void => { state.draft = draftFor(null, day); paint(); };
  const closeCategories = (): void => { state.categoriesOpen = false; paint(); };
  // The platform's own way out of a dialog (a back gesture, for one) is the same as pressing Escape.
  for (const [selector, close] of [["[data-jelly-panel]", () => run(() => closePanel())], ["[data-jelly-categories]", closeCategories]] as const)
    view.querySelector(selector)?.addEventListener("cancel", (event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      close();
    });
  view.addEventListener("click", (event) => handleClick(page, event.target as HTMLElement, openNew, closeCategories));
  view.addEventListener("input", (event) => handleInput(page, event));
  view.addEventListener("change", (event) => handleChange(page, event));
  view.addEventListener("submit", (event) => handleSubmit(page, event));
  view.addEventListener("compositionend", ({ target }) => {
    if (target instanceof HTMLInputElement && target.matches("[data-jelly-search]")) applySearch(page, target);
  });
  view.addEventListener("keydown", (event) => handleKeydown(page, event, openNew, closeCategories));
}
