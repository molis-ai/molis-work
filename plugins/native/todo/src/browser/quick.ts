import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { showsText, type TodoQuickRead } from "../shared.js";
import { arrive, iconSvg, isoDay, make, pad, undoOf, type ItemPayload, type TodoPage, type TodoRow } from "./page.js";

const uiText = globalThis.t;

interface QuickState extends TodoQuickRead { readonly title: string }

/** How long typing rests before the line's dates are read: a pause, not every keystroke, asks the model. */
const READ_PAUSE_MS = 1000;
const wallNow = () => { const now = new Date(); return `${isoDay(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}`; };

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
 * submit. Submitting never waits for the reading.
 */
export function installQuick(page: TodoPage): void {
  const { el, state } = page;
  let pause = 0, edit = 0, reading: AbortController | null = null;
  const quickState = (): QuickState | null => {
    const text = el.quickInput.value.trim();
    if (!showsText(text)) return null;
    const read = state.quickRead?.text === text ? state.quickRead.read : null;
    return { ...read, title: text, parts: (read?.parts ?? []).filter(part => !state.dropped.has(part.field)) };
  };
  const readDates = async () => {
    const text = el.quickInput.value.trim();
    if (!showsText(text) || state.quickRead?.text === text) return;
    const controller = reading = new AbortController();
    try {
      const read = await page.request<TodoQuickRead>("POST", "/dates/read", { text, now: wallNow() }, controller.signal);
      if (controller.signal.aborted || el.quickInput.value.trim() !== text) return;
      state.quickRead = { text, read };
      page.renderQuick();
    } catch { /* Without a usable model the line is still saved as written, only without dates. */ }
    finally { if (reading === controller) reading = null; }
  };
  const stopReading = () => { window.clearTimeout(pause); pause = 0; reading?.abort(); reading = null; };
  page.host?.scope?.own?.(stopReading);
  page.setBusy = (value) => { state.busy = value; el.bench.setAttribute("aria-busy", String(value)); el.quickSubmit.disabled = value || !showsText(el.quickInput.value); };
  page.renderQuick = () => {
    const current = quickState();
    el.quickSubmit.disabled = !current || state.busy;
    el.quickParts.replaceChildren();
    if (!current) return;
    if (current.raw_reply !== undefined) {
      const details = make("details", "todo-batch-raw");
      details.append(make("summary", "", current.truncated ? uiText.text("common.model.answer-truncated") : uiText.text("todo.quick.raw-reply")), make("pre", "", current.raw_reply));
      el.quickParts.append(details);
    }
    for (const part of current.parts) {
      const chip = make("span", `todo-chip todo-chip--${part.field}`);
      const date = page.dayLabel(part.date) + (part.time && part.field !== "planned_date" ? ` ${part.time}` : "");
      chip.append(make("span", "", uiText.text(part.field === "due_date" ? "todo.quick.due" : part.field === "planned_date" ? "todo.quick.planned" : "todo.quick.remind-at", { date })));
      chip.title = uiText.text("todo.quick.original", { phrase: part.phrase }) + (part.note ? `\n${part.note}` : "");
      const remove = make("button", "todo-chip-remove");
      remove.type = "button";
      remove.dataset.todoQuickDrop = part.field;
      remove.setAttribute("aria-label", uiText.text("todo.quick.drop-date"));
      remove.innerHTML = iconSvg("x");
      chip.append(remove);
      el.quickParts.append(chip);
    }
    if (current.parts.some(part => part.field === "remind_at")) el.quickParts.append(make("span", "todo-quick-hint", uiText.text("todo.quick.remind-hint")));
  };
  // Each unconfirmed add keeps its own request id, even if another line is submitted in between.
  const pending = new Map<string, string>();
  const submitQuick = async () => {
    const current = quickState();
    if (!current || state.busy) return;
    const submitted = edit, input: Record<string, unknown> = { title: current.title };
    for (const part of current.parts) {
      if (part.field === "due_date") { input.due_date = part.date; if (part.time) input.due_time = part.time; }
      if (part.field === "planned_date") input.planned_date = part.date;
      if (part.field === "remind_at") input.remind_at = new Date(`${part.date}T${part.time}:00`).toISOString();
    }
    stopReading();
    page.setBusy(true);
    try {
      try { await page.flush(); } catch { return; }
      const key = JSON.stringify(input, Object.keys(input).sort());
      const request_id = pending.get(key) ?? crypto.randomUUID();
      pending.set(key, request_id);
      let payload: ItemPayload;
      try { payload = await page.request<ItemPayload>("POST", "/items", { ...input, request_id }); }
      catch (error) { page.showFailure(error, uiText.text("todo.note.not-added")); return; }
      pending.delete(key);
      if (submitted === edit) { el.quickInput.value = ""; state.dropped = new Set(); state.quickRead = null; page.renderQuick(); }
      const { title, id } = payload.item, viewKey = viewKeyFor(page, payload.item), undo = undoOf(payload), added = uiText.text("todo.note.added", { title });
      try { await page.load(); }
      catch (error) {
        if (page.host.scope.alive && !isAbort(error)) page.showNote(uiText.text("todo.note.changed-refresh-failed", { result: added }), { undo, refresh: true, view: { key: viewKey, id } });
        return;
      }
      if (!page.host.scope.alive) return;
      const shown = state.items.some(entry => entry.id === id);
      const viewName = page.$(`[data-todo-view="${viewKey}"]`).dataset.todoViewLabel ?? "";
      page.showNote(shown ? added : uiText.text("todo.note.added-in-view", { title, view: viewName }),
        { undo, ...(shown ? {} : { view: { key: viewKey, id } }) });
      page.settled(() => arrive(el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(id)}"]`)));
    } finally { page.setBusy(false); el.quickInput.focus(); }
  };
  const signal = page.host?.scope?.signal, listenerOptions = signal ? { signal } : undefined;
  // The platform's panel drafts from what is written here; once it made something from it, the line is empty again.
  const draft = page.$("[data-todo-quick-draft]");
  draft.addEventListener("click", () => { draft.dataset.contextText = el.quickInput.value; }, { capture: true, ...listenerOptions });
  draft.addEventListener("molis:context-made", () => {
    if (el.quickInput.value !== draft.dataset.contextText) return;
    edit++; el.quickInput.value = ""; state.dropped = new Set(); state.quickRead = null; stopReading(); page.renderQuick();
  }, listenerOptions);
  el.quickInput.addEventListener("input", () => {
    edit++; state.dropped = new Set(); stopReading(); page.renderQuick();
    if (showsText(el.quickInput.value)) pause = window.setTimeout(() => void readDates(), READ_PAUSE_MS);
  }, listenerOptions);
  const quickIme = createImeGuard();
  quickIme.bind(el.quickInput, signal);
  el.quickInput.addEventListener("keydown", (event) => { if (event.key === "Enter" && quickIme.isActive(event)) event.preventDefault(); }, listenerOptions);
  el.quick.addEventListener("submit", (event) => { event.preventDefault(); void submitQuick(); }, listenerOptions);
}
