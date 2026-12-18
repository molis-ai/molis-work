import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { TODO_PLUGIN_ID } from "../contract.js";
import type { TodoBatch, TodoCandidate, TodoItem } from "../contract.js";
import { isoDay, pad } from "./dom.js";
import { todoRequest } from "./request.js";
import type { ItemPayload, NoteOptions, TodoClientHost, TodoElements, TodoPage, TodoState, UndoTarget } from "./types.js";

const uiText = globalThis.t;

const DAY_MS = 86_400_000;

/** The undo a write's answer offers, when it names a change. */
export const undoOf = (payload: ItemPayload): UndoTarget | null => (payload.change_id ? { change_id: payload.change_id } : null);

function elements(bench: HTMLElement): TodoElements {
  const $ = <T extends Element = HTMLElement>(selector: string): T => {
    const node = bench.querySelector<T>(selector);
    if (!node) throw new Error(`Todo page is missing ${selector}`);
    return node;
  };
  return {
    bench, list: $("[data-todo=directory]"), rowsEl: $("[data-todo-rows]"), empty: $("[data-todo-empty]"), loading: $("[data-todo-loading]"),
    summary: $("[data-todo-summary]"), remindersBox: $("[data-todo-reminders]"), note: $("[data-todo-note]"), noteText: $("[data-todo-note-text]"),
    undoButton: $("[data-todo-undo]"), viewButton: $("[data-todo-note-view]"), quick: $("[data-todo-quick]"), quickInput: $("[data-todo-quick-input]"),
    quickParts: $("[data-todo-quick-parts]"), quickSubmit: $("[data-todo-quick-submit]"),
    search: $("[data-todo-search]"), batchBar: $("[data-todo-batch]"), workspace: $("[data-todo-stage-workspace]"),
    heading: $("[data-todo-editor-heading]"), saveStatus: $("[data-todo-save-status]"), detailNote: $("[data-todo-detail-note]"),
    confirmBox: $("[data-todo-confirm]"), reviewEl: $("[data-todo-review]"), reviewToggle: $('[data-todo-view="review"]'),
  };
}

function initialState(): TodoState {
  return {
    view: "today", query: "", items: [], counts: {}, today: "", listSeq: 0, listCursor: null, listTotal: 0, selected: null, works: [],
    history: { items: [], next_cursor: null }, backlinks: [], related: [], linkPool: [], picked: new Set(), undo: null, noteView: null, noteTimer: 0, saveTimer: 0,
    saving: null, dirtyKeys: new Set(), read: null, busy: false, quickAttempt: null, dropped: new Set(), quickRead: null, detailTicket: 0, reminders: [],
    reminderSeq: 0, batchSeq: 0, batches: [], focusBatch: "", choices: new Map(), linkRelation: "blocked_by",
  };
}

/** The page the parts share. The parts that draw and load install their operations on it (`installList` and the others). */
export function todoPage(host: TodoClientHost, bench: HTMLElement): TodoPage {
  const readText = uiText.text;
  const el = elements(bench);
  const state = initialState();
  const $ = <T extends Element = HTMLElement>(selector: string): T => {
    const node = bench.querySelector<T>(selector);
    if (!node) throw new Error(`Todo page is missing ${selector}`);
    return node;
  };
  // The partition this page shows (batch 108: the personal space is one partition like any project).
  const projectId = () => String(host.projectId() || "");
  const STATUS_KEYS: Record<string, string> = {
    open: "todo.status.open", doing: "todo.status.doing", waiting: "todo.status.waiting", done: "todo.status.done", cancelled: "todo.status.cancelled",
  };
  const WEEKDAY_KEYS = ["todo.week.sun", "todo.week.mon", "todo.week.tue", "todo.week.wed", "todo.week.thu", "todo.week.fri", "todo.week.sat"] as const;
  const dayDiff = (date: string) => Math.round((new Date(`${date}T00:00:00`).getTime() - new Date(`${state.today || isoDay(new Date())}T00:00:00`).getTime()) / DAY_MS);
  const dayLabel = (date: string) => {
    if (!date) return "";
    const diff = dayDiff(date);
    if (diff === 0) return uiText.text("todo.date.today");
    if (diff === 1) return uiText.text("todo.date.tomorrow");
    if (diff === -1) return uiText.text("todo.date.yesterday");
    const at = new Date(`${date}T00:00:00`);
    const written = uiText.text(at.getFullYear() === new Date().getFullYear() ? "todo.date.month-day" : "todo.date.year-month-day", { y: at.getFullYear(), m: at.getMonth() + 1, d: at.getDate() });
    return `${written} ${uiText.text(WEEKDAY_KEYS[at.getDay()]!)}`;
  };
  const timeLabel = (iso: string) => {
    const at = new Date(iso);
    return `${dayLabel(isoDay(at))} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
  };

  const showNote = (text: string, options: NoteOptions = {}) => {
    if (options.failure && isAbort(options.failure.error)) return;
    clearTimeout(state.noteTimer);
    state.noteTimer = 0;
    el.note.hidden = !text;
    if (options.failure) molisWorkRequest.show(el.noteText, options.failure.error, text, options.failure.steps);
    else el.noteText.textContent = text;
    el.note.classList.toggle("is-error", Boolean(options.failure));
    state.undo = options.undo || null;
    el.undoButton.hidden = !state.undo;
    state.noteView = options.view || null;
    el.viewButton.hidden = !state.noteView;
    if (text && !options.failure) {
      state.noteTimer = window.setTimeout(() => { state.noteTimer = 0; el.note.hidden = true; state.undo = null; state.noteView = null; }, options.undo ? 12000 : 4000);
    }
  };
  host.scope.own(() => {
    clearTimeout(state.noteTimer);
    state.noteTimer = 0;
    clearTimeout(state.saveTimer);
    state.saveTimer = 0;
  });
  const detailHint = (text: string) => {
    el.detailNote.hidden = !text;
    $("[data-todo-detail-note-text]").textContent = text;
    el.detailNote.classList.remove("is-error");
    $("[data-todo-reload-here]").hidden = true;
  };
  const detailFailure = (error: unknown, reload = false) => {
    if (isAbort(error)) return;
    el.detailNote.hidden = false;
    el.detailNote.classList.add("is-error");
    $("[data-todo-reload-here]").hidden = !reload;
    molisWorkRequest.show($("[data-todo-detail-note-text]"), error,
      reload ? uiText.text("todo.error.conflict") : uiText.text("todo.error.request"));
  };
  // The shared box (host.confirmBox): with a run function the request goes out inside it and a refusal is said there.
  const ask = (message: string, okLabel: string, run?: () => Promise<unknown>, tone: "primary" | "danger" = "primary") => {
    const ok = el.confirmBox.querySelector<HTMLElement>("[data-confirm-ok]");
    const text = el.confirmBox.querySelector<HTMLElement>("[data-confirm-text]");
    if (!ok || !text) throw new Error("Todo page is missing its confirmation box");
    text.textContent = message;
    ok.textContent = okLabel;
    ok.classList.toggle("mw-btn--danger", tone === "danger");
    ok.classList.toggle("mw-btn--primary", tone !== "danger");
    return host.confirmBox(el.confirmBox, ok, run);
  };

  const todoObject = (item: TodoItem) => ({ kind: "todo_item", id: item.id, title: item.title, version: item.revision });
  const tellAssistant = (purpose: string, item: TodoItem, extra?: Record<string, unknown>) => {
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
      message_id: crypto.randomUUID(), purpose, source: { surface: TODO_PLUGIN_ID, title: uiText.text("todo.page.title") }, object: todoObject(item), ...(extra || {}),
    } }));
  };
  // What the Assistant sees when the person turns to it: the open todo, its revision and unsaved input.
  const publishContext = () => {
    const context: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: uiText.text("todo.page.title") };
    if (state.selected) {
      context.object = { kind: "todo_item", id: state.selected.id, version: state.selected.revision, title: page.field("title").value || state.selected.title };
      if (state.dirtyKeys.size || state.saveTimer) context.unsaved = true;
    } else if (state.view === "review" && state.focusBatch) {
      context.object = { kind: "todo_batch", id: `batch:${state.focusBatch}` };
    }
    bench.setAttribute("data-assistant-context", JSON.stringify(context));
  };

  const request = todoRequest(host, (item) => page.tellAssistant("change", item));
  const post = <T,>(item: TodoItem, tail: string, body?: Record<string, unknown>) =>
    request<T>("POST", `/items/${encodeURIComponent(item.id)}${tail}`, { ...body });
  const candidateOf = (id: string): { batch: TodoBatch; candidate: TodoCandidate } | null => {
    for (const batch of state.batches) {
      const candidate = batch.candidates.find((entry) => entry.candidate_id === id);
      if (candidate) return { batch, candidate };
    }
    return null;
  };

  const page = {
    host, readText, el, state, request, $, projectId, dayDiff, dayLabel, timeLabel, showNote, detailHint, detailFailure, ask,
    showFailure(error, fallback = uiText.text("todo.error.request"), steps) {
      if (isAbort(error)) return;
      page.showNote(fallback, { failure: { error, steps } });
    },
    tellAssistant, publishContext, post, candidateOf, statusName: (status: string) => STATUS_KEYS[status] ? uiText.text(STATUS_KEYS[status]!) : status,
    field: (name: string) => $<HTMLInputElement | HTMLTextAreaElement>(`[data-todo-field="${name}"]`),
  } as TodoPage;
  return page;
}
