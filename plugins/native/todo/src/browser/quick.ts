import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { TodoQuickRead } from "../quick-entry.js";
import { arrive, iconSvg, make } from "./dom.js";
import { undoOf } from "./page.js";
import type { ItemPayload, TodoPage, TodoRow } from "./types.js";
import { showsText } from "../visible-text.js";

const uiText = globalThis.t;

interface QuickState extends TodoQuickRead { readonly title: string }

/** How long typing rests before the line's dates are read: a pause, not every keystroke, asks the model. */
const READ_PAUSE_MS = 1000;

/** The page's wall clock as the date reading counts from it: "tomorrow" is the person's, wherever Todo runs. */
function wallNow(): string {
  const now = new Date(), pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** Which view a todo lands in, as the lists draw them. */
function viewKeyFor(page: TodoPage, item: TodoRow | ItemPayload["item"]): string {
  const { today } = page.state;
  if ((item.planned_date && item.planned_date <= today) || (item.due_date && item.due_date <= today)
    || item.status === "doing" || (item.status === "waiting" && item.waiting?.follow_up_on && item.waiting.follow_up_on <= today)) return "today";
  if (item.status === "waiting") return "waiting";
  if (!item.planned_date && !item.due_date) return "unscheduled";
  if (item.due_date && page.dayDiff(item.due_date) <= 7) return "upcoming";
  return "all";
}

/**
 * The quick entry: one line whose dates the model reads once typing pauses, shown as chips the person can drop, written down on
 * submit. Submitting never waits for the reading: a line saved before its dates came back is saved as written, without dates.
 */
export function installQuick(page: TodoPage): void {
  const { el, state } = page;
  let pause = 0, edit = 0;
  let reading: AbortController | null = null;
  const quickState = (): QuickState | null => {
    const text = el.quickInput.value.trim();
    if (!showsText(text)) return null;
    // Only dates read for exactly this line count. The line is the title as typed; a date only fills its own field.
    const read = state.quickRead?.text === text ? state.quickRead.read : null;
    const parts = (read?.parts ?? []).filter((part) => !state.dropped.has(part.phrase));
    return { ...read, title: text, parts };
  };
  const readDates = async () => {
    const text = el.quickInput.value.trim();
    if (!showsText(text) || state.quickRead?.text === text) return;
    const controller = reading = new AbortController();
    try {
      const read = await page.request<TodoQuickRead>("POST", "/dates/read", { text, now: wallNow() }, controller.signal);
      // A newer keystroke asked again (or the line was saved): this answer is for a line that is gone.
      if (controller.signal.aborted || el.quickInput.value.trim() !== text) return;
      state.quickRead = { text, read };
      page.renderQuick();
    } catch {
      // No model here, or it could not answer: the line is still saved as written, only without dates.
    } finally { if (reading === controller) reading = null; }
  };
  const stopReading = () => { window.clearTimeout(pause); pause = 0; reading?.abort(); reading = null; };
  page.host?.scope?.own?.(stopReading);

  page.setBusy = (value) => {
    state.busy = value;
    el.bench.setAttribute("aria-busy", String(value));
    el.quickSubmit.disabled = value || !showsText(el.quickInput.value);
  };
  page.renderQuick = () => {
    const current = quickState();
    el.quickSubmit.disabled = !current || state.busy;
    el.quickParts.replaceChildren();
    if (!current) return;
    if (current.raw_reply !== undefined) {
      const details = make("details", "todo-batch-raw");
      const notice = current.truncated ? uiText.text("common.model.answer-truncated") : uiText.text("todo.quick.raw-reply");
      details.append(make("summary", "", notice), make("pre", "", current.raw_reply));
      el.quickParts.append(details);
    }
    for (const part of current.parts) {
      const chip = make("span", `todo-chip todo-chip--${part.field}`);
      const date = page.dayLabel(part.date) + (part.time && part.field !== "planned_date" ? ` ${part.time}` : "");
      chip.append(make("span", "", uiText.text(part.field === "due_date" ? "todo.quick.due" : part.field === "planned_date" ? "todo.quick.planned" : "todo.quick.remind-at", { date })));
      chip.title = uiText.text("todo.quick.original", { phrase: part.phrase }) + (part.note ? `\n${part.note}` : "");
      const remove = make("button", "todo-chip-remove");
      remove.type = "button";
      remove.dataset.todoQuickDrop = part.phrase;
      remove.setAttribute("aria-label", uiText.text("todo.quick.drop-date"));
      remove.innerHTML = iconSvg("x");
      chip.append(remove);
      el.quickParts.append(chip);
    }
    if (current.parts.some((part) => part.field === "remind_at")) el.quickParts.append(make("span", "todo-quick-hint", uiText.text("todo.quick.remind-hint")));
  };

  const viewNameFor = (item: ItemPayload["item"]) => page.$(`[data-todo-view="${viewKeyFor(page, item)}"]`).dataset.todoViewLabel ?? "";
  const submitQuick = async () => {
    const current = quickState();
    if (!current || state.busy) return;
    const submitted = edit;
    const input: Record<string, unknown> = { title: current.title };
    for (const part of current.parts) {
      if (part.field === "due_date") { input.due_date = part.date; if (part.time) input.due_time = part.time; }
      if (part.field === "planned_date") input.planned_date = part.date;
      if (part.field === "remind_at") input.remind_at = new Date(`${part.date}T${part.time}:00`).toISOString();
    }
    const fingerprint = JSON.stringify(input);
    if (!state.quickAttempt || state.quickAttempt.fingerprint !== fingerprint) state.quickAttempt = { fingerprint, request_id: crypto.randomUUID() };
    stopReading();
    page.setBusy(true);
    try {
      try { await page.flush(); } catch { return; }
      const payload = await page.request<ItemPayload>("POST", "/items", { ...input, request_id: state.quickAttempt.request_id });
      state.quickAttempt = null;
      if (submitted === edit) {
        el.quickInput.value = "";
        state.dropped = new Set();
        state.quickRead = null;
        page.renderQuick();
      }
      await page.load();
      const shown = state.items.some((entry) => entry.id === payload.item.id);
      const title = payload.item.title;
      const message = shown ? uiText.text("todo.note.added", { title }) : uiText.text("todo.note.added-in-view", { title, view: viewNameFor(payload.item) });
      page.showNote(message, { undo: undoOf(payload), ...(shown ? {} : { view: { key: viewKeyFor(page, payload.item), id: payload.item.id } }) });
      arrive(el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(payload.item.id)}"]`));
    } catch (error) {
      page.showFailure(error, uiText.text("todo.note.not-added"));
    } finally { page.setBusy(false); el.quickInput.focus(); }
  };

  const signal = page.host?.scope?.signal;
  const listenerOptions = signal ? { signal } : undefined;
  el.quickInput.addEventListener("input", () => {
    edit++;
    state.dropped = new Set();
    stopReading();
    page.renderQuick();
    if (showsText(el.quickInput.value)) pause = window.setTimeout(() => void readDates(), READ_PAUSE_MS);
  }, listenerOptions);
  const quickIme = createImeGuard();
  quickIme.bind(el.quickInput, signal);
  el.quickInput.addEventListener("keydown", (event) => {
    // An Enter that confirms an IME composition must not submit.
    if (event.key === "Enter" && quickIme.isActive(event)) event.preventDefault();
  }, listenerOptions);
  el.quick.addEventListener("submit", (event) => { event.preventDefault(); void submitQuick(); }, listenerOptions);
}
