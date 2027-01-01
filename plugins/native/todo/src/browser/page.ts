import { formatLocalDate as isoDay } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiClientTranslate as Translate, UiFailureSteps, UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { afterPress, collectPages, createElement, isAbort, pluginRequest, requiredQuery, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
// The workbench's page helpers on `window` (molisFit …): types only.
import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { TODO_PLUGIN_ID, type TodoBatch, type TodoCandidate, type TodoChange, type TodoItem, type TodoWaitingPerson } from "../contract.js";
import type { TodoQuickRead } from "../shared.js";
import type { SideDraw } from "./side.js";

export type { Translate };
export type TodoClientHost = Pick<UiPluginClientHost<HTMLElement, HTMLDialogElement>,
  "root" | "route" | "pluginRoute" | "pluginId" | "projectId" | "projectTitle" | "readRefusal" | "confirmBox" | "surfaceFor" | "invokeAction" | "actionAvailability" | "returns" | "letter" | "scope" | "onRefresh" | "onOpenRecord">;
export type TodoRequest = <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;
export type TodoFlag = "overdue" | "due_today" | "planned_past" | "planned_today" | "stale";
export interface TodoRow extends TodoItem { readonly flags: readonly TodoFlag[]; readonly person: string | null }
export interface ListPayload extends Page<TodoRow> { readonly total: number; readonly today: string; readonly counts: Record<string, number>; readonly people: readonly TodoWaitingPerson[] }
export interface ItemPayload { readonly item: TodoItem; readonly change_id?: string | null; readonly next?: TodoItem | null }
export interface DetailPayload { readonly item: TodoItem; readonly history: Page<TodoChange>; readonly backlinks: Backlink[]; readonly related: Pick<TodoItem, "id" | "status">[] }
interface Backlink { readonly item_id: string; readonly title: string; readonly relation: string | null }
export interface ReminderEntry { readonly item: TodoItem; readonly late: boolean }
export interface RevertPayload { readonly items: TodoItem[]; readonly removed_ids: string[] }
export interface AssistantWork {
  readonly work_id: string; readonly title: string; readonly state: string;
  readonly results?: readonly { readonly title: string; readonly state?: string; readonly open?: { readonly surface: string; readonly id: string } | null; readonly moved_to?: { readonly title?: string } | null }[];
}
export type UndoTarget = { change_id: string } | { batch_id: string };
interface NoteView { readonly key: string; readonly id: string }
export interface NoteOptions { refresh?: boolean; failure?: { error: unknown; steps?: UiFailureSteps }; undo?: UndoTarget | null; view?: NoteView }
export interface CandidateChoice { picked: boolean; editing: boolean; submitting?: boolean; edits: Record<string, string | null | undefined>; accept: Set<string> }
export interface CandidateDecision { candidate_id: string; action: string; edits?: Record<string, string | null | undefined>; accept_protected?: string[] }
export interface ApplyPayload { readonly batch: TodoBatch; readonly change_batch_id: string; readonly results: readonly { readonly item_id: string | null }[] }

export interface TodoElements {
  readonly bench: HTMLElement; readonly list: HTMLElement; readonly rowsEl: HTMLElement; readonly empty: HTMLElement; readonly loading: HTMLElement;
  readonly summary: HTMLElement; readonly remindersBox: HTMLElement; readonly note: HTMLElement; readonly noteText: HTMLElement;
  readonly undoButton: HTMLButtonElement; readonly viewButton: HTMLButtonElement; readonly quick: HTMLFormElement; readonly quickInput: HTMLInputElement;
  readonly quickParts: HTMLElement; readonly quickSubmit: HTMLButtonElement; readonly search: HTMLInputElement; readonly batchBar: HTMLElement;
  readonly workspace: HTMLElement; readonly heading: HTMLElement; readonly saveStatus: HTMLElement; readonly detailNote: HTMLElement;
  readonly confirmBox: HTMLDialogElement; readonly reviewEl: HTMLElement; readonly reviewToggle: HTMLButtonElement;
}

export interface TodoState {
  view: string; query: string; items: TodoRow[]; people: Map<string, TodoWaitingPerson>; closed: { items: readonly TodoRow[]; more: boolean } | null; counts: Record<string, number>; today: string; listSeq: number; listCursor: string | null; listTotal: number;
  selected: TodoItem | null; works: AssistantWork[]; worksError: unknown; history: Page<TodoChange>; backlinks: Backlink[]; linkPool: TodoRow[]; related: DetailPayload["related"];
  picked: Set<string>; pendingNote?: symbol; undo: UndoTarget | null; noteView: NoteView | null; noteTimer: number; saveTimer: number; saving: Promise<void> | null; dirtyKeys: Set<string>;
  read: { revision: number; title: string; notes: string } | null; busy: boolean;
  dropped: Set<string>; quickRead: { text: string; read: TodoQuickRead } | null; detailTicket: number; reminders: ReminderEntry[];
  reminderSeq: number; batchSeq: number; batches: TodoBatch[]; focusBatch: string; closingBatches: Set<string>; choices: Map<string, CandidateChoice>; linkRelation: string;
}

export interface TodoPage {
  readonly host: TodoClientHost; readonly readText: Translate; readonly el: TodoElements; readonly state: TodoState; readonly request: TodoRequest;
  $<T extends Element = HTMLElement>(selector: string): T;
  field(name: string): HTMLInputElement | HTMLTextAreaElement;
  projectId(): string; statusName(status: string): string; dayDiff(date: string): number; dayLabel(date: string): string; timeLabel(iso: string): string;
  showFailure(error: unknown, fallback?: string, steps?: UiFailureSteps): void;
  showNote(text: string, options?: NoteOptions): void;
  detailHint(text: string): void; detailFailure(error: unknown, reload?: boolean): void;
  ask(message: string, okLabel: string, run?: () => Promise<unknown>, tone?: "primary" | "danger"): Promise<boolean>;
  tellAssistant(purpose: string, item: TodoItem, extra?: Record<string, unknown>): void;
  publishContext(): void; load(): Promise<void>; loadList(signal?: AbortSignal, more?: boolean): Promise<void>;
  /** A row wherever it is drawn: in the list, or among what is done. */
  rowOf(id: string): TodoRow | undefined; showClosed(open: boolean): Promise<void>;
  /** Runs what draws the lists, or needs what was just drawn in them, once no press is on them: what is drawn again or moves under a press takes the click with it. */
  settled(draw: () => void): void;
  renderList(): void; paintListChrome(): void; paintPicks(): void; completeRow(id: string): Promise<void>;
  renderBatch(): void; renderReminders(): void; loadReminders(signal?: AbortSignal): Promise<void>;
  loadBatches(signal?: AbortSignal): Promise<void>; renderReview(): void;
  openDetail(id: string, keepEdits?: boolean): Promise<void>; reloadDetail(id: string): Promise<boolean>;
  refreshDetail(signal: AbortSignal): Promise<void>; refreshLinkPool(signal?: AbortSignal): Promise<void>;
  moreHistory(): Promise<void>; closeDetail(): Promise<boolean>; flush(): Promise<void>; setStatus(id: string, status: string): Promise<void>;
  /** The column at the right (`side.ts`). `back` finds what opened it, to take the focus back. */
  openSide(name: string, options: { readonly title: string; readonly back: string }, draw: SideDraw): void; closeSide(focusBack?: boolean): void;
  openRepeat(item: TodoItem, back: string): Promise<void>; openNudge(person: TodoWaitingPerson): Promise<void>;
  setBusy(value: boolean): void; renderQuick(): void; paintSave(): void; loadWorks(item: TodoItem, signal?: AbortSignal): Promise<boolean>;
  post<T = ItemPayload>(item: TodoItem, tail: string, body?: Record<string, unknown>): Promise<T>;
  candidateOf(control: Element, id: string): { batch: TodoBatch; candidate: TodoCandidate } | null;
  queueSave(name: string): void; paintOtherEdits(): void; material(item: TodoItem): { title: string; text: string };
  paintDraft(): void; closePop(focusBack?: boolean): void; popClick(target: Element): boolean;
}

const uiText = globalThis.t;
const DAY_MS = 86_400_000;
const STATUS_KEYS: Record<string, string> = {
  open: "todo.status.open", doing: "todo.status.doing", waiting: "todo.status.waiting", done: "todo.status.done", cancelled: "todo.status.cancelled",
};
const WEEKDAY_KEYS = ["todo.week.sun", "todo.week.mon", "todo.week.tue", "todo.week.wed", "todo.week.thu", "todo.week.fri", "todo.week.sat"] as const;

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  return createElement(tag, className, text);
}
export const iconSvg = (name: string) => svgIcon(name);
export function arrive(node: HTMLElement | null): void {
  window.molisCraft?.land(node);
}
export function fitArea(area: HTMLInputElement | HTMLTextAreaElement): void {
  if (area instanceof HTMLTextAreaElement) window.molisFit?.(area);
}
export const pad = (value: number) => String(value).padStart(2, "0");
export { isoDay };
export const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const at = new Date(iso);
  return `${isoDay(at)}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
export const fromLocalInput = (value: string) => (value ? new Date(value).toISOString() : null);
export const targetElement = (event: Event): Element | null => (event.target instanceof Element ? event.target : null);
export function closeMenu(button: Element): void {
  const details = button.closest("details");
  if (details) details.open = false;
}
export const civil = (date: string) => new Date(`${date}T00:00:00`);
export const weekday = (date: string) => uiText.text(WEEKDAY_KEYS[civil(date).getDay()]!);
export const monthDay = (date: string) => {
  const at = civil(date);
  return uiText.text(at.getFullYear() === new Date().getFullYear() ? "todo.date.month-day" : "todo.date.year-month-day", { y: at.getFullYear(), m: at.getMonth() + 1, d: at.getDate() });
};
/** What completing a todo says: a repeating one also says when the next is. */
export const completedNote = ({ item, next }: ItemPayload): string => {
  const day = next?.due_date ?? next?.planned_date;
  return day ? uiText.text("todo.note.completed-next", { title: item.title, date: dateArg(day, "weekday-month-day") }) : uiText.text("todo.note.completed", { title: item.title });
};
export const undoOf = (payload: ItemPayload): UndoTarget | null => (payload.change_id ? { change_id: payload.change_id } : null);

/** The write is already confirmed. A read failure can change its message, never its result or its undo target. */
export async function showAfterChange(page: TodoPage, result: string, options: {
  ids?: readonly string[]; removed?: readonly string[]; undo?: UndoTarget | null;
  /** For actions whose normal result is visible in place, notify only if that view did not refresh. */
  refreshQuietly?: () => Promise<unknown>;
  current?: () => boolean;
  refreshFailure?: string;
} = {}): Promise<void> {
  const { state, host } = page;
  if (!host.scope.alive) return;
  const note = Symbol(), selected = state.selected?.id, ticket = state.detailTicket;
  state.pendingNote = note;
  let failed = false;
  try {
    if (options.refreshQuietly) { await options.refreshQuietly(); return; }
    await page.load();
  } catch (error) { if (isAbort(error)) return; failed = true; }
  if (!host.scope.alive) return;
  if (selected && state.selected?.id === selected && state.detailTicket === ticket) {
    try {
      if (options.removed?.includes(selected)) await page.closeDetail();
      else if (options.ids?.includes(selected)) await page.refreshDetail(host.scope.signal);
    } catch (error) { if (isAbort(error)) return; failed = true; }
  }
  if (host.scope.alive && state.pendingNote === note && options.current?.() !== false) {
    page.showNote(failed ? options.refreshFailure ?? uiText.text("todo.note.changed-refresh-failed", { result }) : result, { undo: options.undo ?? null, refresh: failed });
  }
}

/** Requests to Todo's routes. Every write that answers with todos tells `changed` about each of them. */
function todoRequest(host: TodoClientHost, changed: (item: TodoItem) => void): TodoRequest {
  const request = pluginRequest(host, { readRefusal: true, scope: host.scope, fallback: () => uiText.text("todo.error.request") });
  return async <T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>, signal?: AbortSignal) => {
    const payload = await request<T>(method, path, body, signal);
    if (method === "POST") {
      const answer = payload as { item?: TodoItem; items?: TodoItem[] } | null;
      (answer?.item ? [answer.item] : answer?.items ?? []).filter(item => item && item.id).forEach(changed);
    }
    return payload;
  };
}

/** Follow the owner's cursor across every page for surfaces that need all matches. */
export async function readTodoPages<T>(request: TodoRequest, path: string, signal?: AbortSignal): Promise<T[]> {
  return collectPages(
    cursor => request<Page<T>>("GET", cursor === null ? path : path + (path.includes("?") ? "&" : "?") + new URLSearchParams({ cursor }), undefined, signal),
    { signal },
  );
}

const requireTodoElement = requiredQuery(selector => `Todo page is missing ${selector}`);

function collectElements(bench: HTMLElement): { $: TodoPage["$"]; el: TodoElements } {
  const $ = <T extends Element = HTMLElement>(selector: string): T => requireTodoElement<T>(bench, selector);
  return { $, el: {
    bench, list: $("[data-todo=directory]"), rowsEl: $("[data-todo-rows]"), empty: $("[data-todo-empty]"), loading: $("[data-todo-loading]"),
    summary: $("[data-todo-summary]"), remindersBox: $("[data-todo-reminders]"), note: $("[data-todo-note]"), noteText: $("[data-todo-note-text]"),
    undoButton: $("[data-todo-undo]"), viewButton: $("[data-todo-note-view]"), quick: $("[data-todo-quick]"), quickInput: $("[data-todo-quick-input]"),
    quickParts: $("[data-todo-quick-parts]"), quickSubmit: $("[data-todo-quick-submit]"),
    search: $("[data-todo-search]"), batchBar: $("[data-todo-batch]"), workspace: $("[data-todo-stage-workspace]"),
    heading: $("[data-todo-editor-heading]"), saveStatus: $("[data-todo-save-status]"), detailNote: $("[data-todo-detail-note]"),
    confirmBox: $("[data-todo-confirm]"), reviewEl: $("[data-todo-review]"), reviewToggle: $('[data-todo-view="review"]'),
  } };
}

/** The page the parts share; each part installs its own operations on it at startup. */
export function todoPage(host: TodoClientHost, bench: HTMLElement): TodoPage {
  const { $, el } = collectElements(bench);
  const state: TodoState = {
    view: "all", query: "", items: [], people: new Map(), closed: null, counts: {}, today: "", listSeq: 0, listCursor: null, listTotal: 0, selected: null, works: [], worksError: null,
    history: { items: [], next_cursor: null }, backlinks: [], related: [], linkPool: [], picked: new Set(), undo: null, noteView: null, noteTimer: 0, saveTimer: 0,
    saving: null, dirtyKeys: new Set(), read: null, busy: false, dropped: new Set(), quickRead: null, detailTicket: 0, reminders: [],
    reminderSeq: 0, batchSeq: 0, batches: [], focusBatch: "", closingBatches: new Set(), choices: new Map(), linkRelation: "blocked_by",
  };
  const projectId = () => String(host.projectId() || "");
  const dayDiff = (date: string) => Math.round((civil(date).getTime() - civil(state.today || isoDay(new Date())).getTime()) / DAY_MS);
  const dayLabel = (date: string) => {
    if (!date) return "";
    const diff = dayDiff(date);
    if (diff === 0) return uiText.text("todo.date.today");
    if (diff === 1) return uiText.text("todo.date.tomorrow");
    if (diff === -1) return uiText.text("todo.date.yesterday");
    return `${monthDay(date)} ${weekday(date)}`;
  };
  const timeLabel = (iso: string) => { const at = new Date(iso); return `${dayLabel(isoDay(at))} ${pad(at.getHours())}:${pad(at.getMinutes())}`; };
  const showNote = (text: string, options: NoteOptions = {}) => {
    if (options.failure && isAbort(options.failure.error)) return;
    delete state.pendingNote;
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
    if (text && !options.failure && !options.refresh) {
      state.noteTimer = window.setTimeout(() => { state.noteTimer = 0; el.note.hidden = true; state.undo = null; state.noteView = null; }, options.undo ? 12000 : 4000);
    }
  };
  host.scope.own(() => { clearTimeout(state.noteTimer); state.noteTimer = 0; clearTimeout(state.saveTimer); state.saveTimer = 0; });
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
    molisWorkRequest.show($("[data-todo-detail-note-text]"), error, reload ? uiText.text("todo.error.conflict") : uiText.text("todo.error.request"));
  };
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
  const tellAssistant = (purpose: string, item: TodoItem, extra?: Record<string, unknown>) => {
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
      message_id: crypto.randomUUID(), purpose, source: { surface: TODO_PLUGIN_ID, title: uiText.text("todo.page.title") },
      object: { kind: "todo_item", id: item.id, title: item.title, version: item.revision }, ...(extra || {}),
    } }));
  };
  const publishContext = () => {
    const context: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: uiText.text("todo.page.title") };
    if (state.selected) {
      context.object = { kind: "todo_item", id: state.selected.id, version: state.selected.revision, title: page.field("title").value || state.selected.title };
      if (state.dirtyKeys.size || state.saveTimer) context.unsaved = true;
    } else if (state.view === "review" && state.focusBatch) context.object = { kind: "todo_batch", id: `batch:${state.focusBatch}` };
    bench.setAttribute("data-assistant-context", JSON.stringify(context));
  };
  const request = todoRequest(host, (item) => page.tellAssistant("change", item));
  const candidateOf: TodoPage["candidateOf"] = (control, id) => {
    const batchId = control.closest<HTMLElement>("[data-todo-batch-review]")?.dataset.todoBatchReview;
    const batch = state.batches.find(entry => entry.batch_id === batchId);
    const candidate = batch?.candidates.find(entry => entry.candidate_id === id);
    return batch && candidate ? { batch, candidate } : null;
  };
  const page = {
    settled: afterPress(target => [el.rowsEl, el.remindersBox, el.reviewEl].some(part => part.contains(target)), host.scope.signal),
    host, readText: uiText.text, el, state, request, $, projectId, dayDiff, dayLabel, timeLabel, showNote, detailHint, detailFailure, ask,
    showFailure(error, fallback = uiText.text("todo.error.request"), steps) { if (!isAbort(error)) page.showNote(fallback, { failure: { error, steps } }); },
    tellAssistant, publishContext, post: <T,>(item: TodoItem, tail: string, body?: Record<string, unknown>) => request<T>("POST", `/items/${encodeURIComponent(item.id)}${tail}`, { ...body }),
    candidateOf, statusName: (status: string) => STATUS_KEYS[status] ? uiText.text(STATUS_KEYS[status]!) : status,
    field: (name: string) => $<HTMLInputElement | HTMLTextAreaElement>(`[data-todo-field="${name}"]`),
  } as TodoPage;
  return page;
}
