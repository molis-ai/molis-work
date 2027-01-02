import type { AgentBoardStepWork, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderRecordPath, renderRecordTabs, renderStepWork, stepWorkRead, type RecordTab, type StepWorkRead } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindReadingChanges, putRecord } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { el } from "./stage.js";
import type { AssistantTaskPage, createSubtaskEntry } from "./subtask-entry.js";
import type { Api, Host, ReadText, Session } from "./types.js";
import { boardOf, childOf, childTitle, childWho, verified, type Child } from "./work-stream.js";

export const BOARD = "board";
/** The person's terminal in the conversation's place, where there is no room beside it. */
const TERMINAL = "terminal";
const TALK = "";
const taskKeyOf = (task: AgentBoardTask) => JSON.stringify(["task", task.id]);
const taskBinding = (task: AgentBoardTask) => JSON.stringify([task.generation, task.holder?.kind === "session" ? task.holder.session_id : task.holder,
  task.attempt?.session_id, task.attempt?.run_id]);

interface RecordLink {
  key: string; title: string; id?: string; binding?: string; child?: Child; origin?: HTMLElement; top?: number;
}

export interface TaskRecordOptions {
  openOnItsPage: AssistantTaskPage["openSession"];
  session: Session; host: Host; api: Api; workKind: string; island: HTMLElement; panel: HTMLElement; thread: HTMLElement;
  say: ReadText; signal: AbortSignal; subtasks: ReturnType<typeof createSubtaskEntry>;
  jump(target: HTMLElement): void; release(): void; paint(): void; show(): void; earlier(): Promise<void>; endTerminal(): void;
}

interface RecordSyncState {
  placeHtml: string; selected: string; context: string; drawn: string; target: string; loading?: string;
}

function bindRecordEvents(
  island: HTMLElement, tabs: HTMLElement, path: HTMLElement, signal: AbortSignal,
  links: Map<string, RecordLink>, activeTab: () => HTMLElement | null,
  getSelected: () => string, select: (key: string) => void, close: (key: string) => void, openTask: (id: string) => void, endTerminal: () => void,
): void {
  // Closing the terminal's tab ends it; Escape only goes back to the conversation.
  const shut = (key: string) => { if (key === TERMINAL) endTerminal(); else close(key); };
  tabs.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (button?.dataset.recordTab !== undefined) select(button.dataset.recordTab);
    else if (button?.dataset.recordClose) shut(button.dataset.recordClose);
  }, { signal });
  tabs.addEventListener("keydown", event => {
    const selected = getSelected(), choices = [TALK, ...links.keys()], at = choices.indexOf(selected);
    const index = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
      : event.key === "ArrowRight" ? (at + 1) % choices.length : event.key === "ArrowLeft" ? (at + choices.length - 1) % choices.length : -1;
    if (index >= 0) { event.preventDefault(); select(choices[index]!); activeTab()?.focus({ preventScroll: true }); }
    if (event.key === "Delete" && selected) { event.preventDefault(); shut(selected); }
  }, { signal });
  path.addEventListener("click", event => {
    const link = (event.target as Element).closest<HTMLElement>("button");
    if (link?.hasAttribute("data-record-home")) select(TALK);
    else if (link?.dataset.recordParent) openTask(link.dataset.recordParent);
  }, { signal });
  island.addEventListener("keydown", event => {
    const selected = getSelected();
    if (selected && event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !document.querySelector("dialog[open], [popover]:popover-open:not(.mw-transfer-stage)")) {
      event.preventDefault(); if (selected === TERMINAL) select(TALK); else close(selected);
    }
  }, { signal });
}

function drawRecordTabs(
  tabs: HTMLElement, head: HTMLElement, links: Map<string, RecordLink>,
  state: RecordSyncState, say: ReadText, activeTab: () => HTMLElement | null,
): void {
  const items: RecordTab[] = links.size ? [{ id: TALK, label: say("workbench.assistant-board.talk") },
    ...[...links.values()].map(link => ({ id: link.key, label: link.title,
      close: { label: link.key === TERMINAL ? say("workbench.assistant-terminal.end") : say("workbench.assistant-board.close", { task: link.title }), attrs: { "data-record-close": link.key } } }))] : [];
  const html = items.length ? renderRecordTabs({ label: say("workbench.assistant-board.tabs"),
    tabs: items.map(item => ({ ...item, current: item.id === state.selected, attrs: { tabindex: item.id === state.selected ? 0 : -1 } })) }) : "";
  if (html === state.drawn) return;
  const focused = tabs.contains(document.activeElement);
  state.drawn = html; tabs.innerHTML = html;
  head.toggleAttribute("data-record-tabs", !!html);
  const active = activeTab();
  if (focused) active?.focus({ preventScroll: true });
  active?.closest(".mw-record-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** What was done at the step whose record is on show: read as it opens, and again as the step or, while it is under way, its board moves on. */
function createStepWorkDrawer(
  done: HTMLElement,
  { session, host, api, say, signal }: Pick<TaskRecordOptions, "session" | "host" | "api" | "say" | "signal">,
  onReady: () => void,
) {
  let current: StepWorkRead | null = null;
  return (task: AgentBoardTask | undefined) => {
    const board = session.board, id = session.curId;
    if (!task || !id || board?.kind !== "board") { done.hidden = true; return; }
    const latest = session.view?.rounds.at(-1), next = stepWorkRead(current, id, board.view, task, `${latest?.run_id ?? ""}:${latest?.phase ?? ""}`);
    if (current !== next) {
      current = next;
      void api<AgentBoardStepWork>("/works/" + encodeURIComponent(id) + "/steps/" + encodeURIComponent(task.id))
        .then(read => { next.work = read; }, () => { next.failed = true; })
        .finally(() => { if (current === next && !signal.aborted) onReady(); });
    }
    const child = session.view && childOf(task, session.view), who = task.holder;
    // A sub-task that cannot be found any more is called one: its own words are the step's, not a name.
    const name = who?.kind === "person" ? say("workbench.assistant-board.you") : child ? childWho(child, session.view) ?? say("workbench.common.assistant")
      : who?.kind === "session" && who.relation === "subtask" ? say("workbench.assistant-island.sub-task")
      : who?.kind === "session" && who.relation === "conversation" && who.plugin_id && host.pluginTitle?.(who.plugin_id) || session.view?.work.character?.title || say("workbench.common.assistant");
    // The way to that plugin's page stands right under this, with the part itself. One taken back has none.
    const part = child && !child[2] ? session.view?.delegated?.find(one => one.work_id === child[0] && !one.taken_back) : undefined;
    const { work, failed } = next;
    const html = work || failed ? renderStepWork({ title: task.title, who: name, ...(part?.by?.plugin ? { there: { plugin: part.by.title } } : {}), ...(work ? { work } : {}), ...(failed ? { failure: globalThis.t.text("common.board.work.failed") } : {}) }) : "";
    if (done.dataset.drawn !== html) {
      done.dataset.drawn = html; putRecord(done, html, next.step);
      done.querySelector("[data-step-work-again]")?.addEventListener("click", () => { delete current?.revision; onReady(); });
    }
    done.hidden = !html;
  };
}

interface RecordDomTargets {
  readonly placed: HTMLElement;
  readonly path: HTMLElement;
  readonly message: HTMLElement;
  readonly links: Map<string, RecordLink>;
  readonly state: RecordSyncState;
  tasks(): readonly AgentBoardTask[];
  find(id?: string): AgentBoardTask | undefined;
  drawTabs(): void;
  drawStepWork(task: AgentBoardTask | undefined): void;
  readEarlier(run: string): Promise<void>;
}

function syncRecordView(
  options: TaskRecordOptions,
  dom: RecordDomTargets,
  entering: boolean,
  attempted: boolean,
): void {
  const { session, host, workKind, island, panel, thread, say, subtasks, jump } = options;
  const { placed, path, message, links, state, tasks, find } = dom;
  const link = links.get(state.selected), task = find(link?.id);
  const missing = Boolean(link?.id && !task);
  const owner = task && session.view && childOf(task, session.view);
  // Opened before this page had heard who does it: once it has, the record is that one's.
  if (link && owner && !link.child) link.child = owner;
  const same = link?.child && owner && JSON.stringify(owner) === JSON.stringify(link.child);
  const stale = Boolean(task && (link?.child ? !same : link?.binding !== taskBinding(task)));
  const blocked = !!link?.id && !verified(session.board);
  const record = state.selected !== BOARD && state.selected !== TERMINAL && !!link, child = record && !missing && !stale && link.child;
  const run = record && !child && !stale && task?.attempt?.session_id === session.view?.work.session_id ? task?.attempt?.run_id : undefined;
  const turn = run && session.view?.rounds.find(one => one.run_id === run);
  const next = !record ? link ? state.selected : "" : child ? "child" : turn ? "turn" : "missing";
  if (panel.dataset.record !== next) panel.dataset.record = next;
  dom.drawStepWork(record && !missing && !stale ? task : undefined);
  island.toggleAttribute("data-child-record", Boolean(child));
  island.toggleAttribute("data-record-blocked", blocked);
  for (const node of island.querySelectorAll<HTMLElement>(".assistant-task-record,.assistant-task-input")) node.inert = blocked;
  thread.inert = !!turn && blocked;
  if (entering || !child || blocked) island.toggleAttribute("data-focus-request", !!child && entering && task?.state === "waiting" && !blocked);
  for (const row of thread.querySelectorAll<HTMLElement>("[data-placed-task]")) {
    row.hidden = !!session.view && tasks().some(item => childOf(item, session.view!)?.[0] === row.dataset.placedTask);
  }
  const work = !blocked && child && !child[1] && session.view?.delegated?.find(item => !item.taken_back && item.work_id === child[0]);
  const place = work && host.linePlaced ? host.linePlaced({ subject: { kind: workKind, id: work.work_id }, title: work.title, serves: work.serves ?? [], own: !!work.line_event }) : "";
  if (work) placed.dataset.placedTask = work.work_id; else delete placed.dataset.placedTask;
  if (state.placeHtml !== place) { state.placeHtml = place; placed.innerHTML = place; }
  placed.hidden = !place;
  const nextTarget = child ? JSON.stringify(child) : "";
  if (state.target !== nextTarget) { if (state.target) subtasks.hideSubtask(); state.target = nextTarget; if (child) void subtasks.openSubtask(...child); }
  dom.drawTabs();
  const steps: Array<{ label: string; attrs?: Record<string, string> }> = [{ label: say("workbench.assistant-board.talk"), attrs: { "data-record-home": "" } }];
  if (record) {
    const ancestors: AgentBoardTask[] = [];
    for (let ancestor = find(task?.parent); ancestor && !ancestors.includes(ancestor); ancestor = find(ancestor.parent)) ancestors.unshift(ancestor);
    for (const node of ancestors) steps.push({ label: node.title, ...(node.attempt ? { attrs: { "data-record-parent": node.id } } : {}) });
    steps.push({ label: link.title });
  }
  const html = record ? renderRecordPath({ label: say("workbench.assistant-board.path"), steps }) : "";
  if (state.context !== html) { state.context = html; path.innerHTML = html; }
  const pending = !turn && run && session.view?.earlier_rounds && !attempted && (entering || state.loading === run);
  const text = next !== "missing" ? "" : stale ? say("workbench.assistant-board.stale")
    : pending ? say("common.conversation.loading") : say("workbench.assistant-board.unavailable");
  if (message.textContent !== text) message.textContent = text;
  if (pending && entering) void dom.readEarlier(run);
  if (turn || thread.hasAttribute("data-record-filter")) {
    const reviews = new Set(session.view?.reviews.filter(one => one.run_id === run).map(one => one.review_id));
    thread.toggleAttribute("data-record-filter", !!turn);
    for (const element of thread.children as HTMLCollectionOf<HTMLElement>) {
      element.toggleAttribute("data-record-item", !!turn && (element.dataset.round === run || !!element.dataset.review && reviews.has(element.dataset.review)));
    }
  }
  if (entering && turn) {
    const question = turn.awaiting_input.find(item => item.answerable !== false)?.pending_id;
    const review = session.view?.reviews.find(item => item.run_id === run);
    const card = question ? [...thread.querySelectorAll<HTMLElement>("[data-question]")].find(node => node.dataset.question === question)
      : review && [...thread.querySelectorAll<HTMLElement>("[data-review]")].find(node => node.dataset.review === review.review_id);
    if (task?.state === "waiting" && card && !blocked) jump(card);
    else thread.scrollTop = link?.top ?? 0;
  }
}

/** Keep only links and reading positions. The thread and SDK child each have exactly one mount. */
export function taskRecords(options: TaskRecordOptions) {
  const { session, host, workKind, island, panel, thread, say, signal, subtasks, release, paint, show, earlier, endTerminal } = options;
  const tabs = el("div", "assistant-records"), path = el("div", "assistant-record-path"), message = el("p", "assistant-record-message");
  const head = panel.querySelector<HTMLElement>("[data-assistant-head]")!;
  head.prepend(tabs);
  const placed = el("div", "assistant-placed"), done = el("div", "assistant-step-work");
  const outputs = bindReadingChanges(done);
  signal.addEventListener("abort", () => outputs.dispose(), { once: true });
  thread.before(path, done, placed, message);
  placed.addEventListener("click", event => {
    const id = placed.dataset.placedTask;
    if (id && (event.target as Element).closest("[data-place-change]") && verified(session.board)) host.linePlace?.({ kind: workKind, id });
  }, { signal });
  const links = new Map<string, RecordLink>();
  const state: RecordSyncState = { placeHtml: "", selected: TALK, context: "", drawn: "", target: "" };
  let mainTop = 0;
  const tasks = () => boardOf(session.board)?.tasks ?? [];
  const find = (id?: string) => id ? tasks().find(task => task.id === id) : undefined;
  const activeTab = () => tabs.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
  const origin = (link?: RecordLink) => {
    const from = link?.origin;
    const entry = from?.isConnected ? from : from?.id ? document.getElementById(from.id) : null;
    const row = link?.id && [...panel.querySelectorAll<HTMLElement>(".mw-task-line")].find(node => node.dataset.task === link.id);
    return (entry && entry.getClientRects().length ? entry : row && row.getClientRects().length ? row : activeTab() ?? panel.querySelector<HTMLElement>("[data-board-open], [data-assistant-head-title]"));
  };
  const drawTabs = () => drawRecordTabs(tabs, head, links, state, say, activeTab);
  const readEarlier = async (run: string) => {
    if (state.loading === run) return;
    const key = state.selected;
    state.loading = run;
    try {
      while (state.selected === key && state.loading === run && session.view?.earlier_rounds && !session.view.rounds.some(one => one.run_id === run)) {
        const cursor = session.view.earlier_rounds;
        await earlier();
        if (cursor === session.view?.earlier_rounds) break;
      }
    } finally {
      if (state.loading === run) { state.loading = undefined; if (state.selected === key) render(true, true); }
    }
  };
  const drawStepWork = createStepWorkDrawer(done, options, () => render());
  const dom: RecordDomTargets = { placed, path, message, links, state, tasks, find, drawTabs, drawStepWork, readEarlier };
  const render = (entering = false, attempted = false) => syncRecordView(options, dom, entering, attempted);
  const select = (key: string, adding?: RecordLink) => {
    if (!adding && key && !links.has(key)) return;
    const change = state.selected !== key;
    if (change) {
      release();
      const prev = links.get(state.selected);
      if (!state.selected) mainTop = thread.scrollTop;
      else if (prev && panel.dataset.record === "turn") prev.top = thread.scrollTop;
      state.loading = undefined;
    }
    if (adding) links.set(key, adding);
    state.selected = key; show();
    if (change) activeTab()?.blur();
    render(true); paint();
    if (!key && change) thread.scrollTop = mainTop;
    if (key && !thread.contains(document.activeElement)) activeTab()?.focus({ preventScroll: true });
  };
  const close = (key: string) => {
    const previous = links.get(key);
    if (!previous) return;
    links.delete(key);
    if (key === state.selected) { select(key !== BOARD && links.has(BOARD) ? BOARD : TALK); origin(previous)?.focus({ preventScroll: true }); }
    else drawTabs();
  };
  const openTask = (id: string, from?: HTMLElement) => {
    const task = find(id), view = session.view;
    if (!task || !view || !verified(session.board)) return;
    const elsewhere = task.holder?.kind === "external" || task.holder?.kind === "job" ? task.holder.open : undefined;
    if (elsewhere && view.work.scope.project_id !== session.project?.id) {
      options.openOnItsPage(elsewhere, task.title, view.work.scope.project_id);
      return;
    }
    if (elsewhere && host.openItem) { host.openItem(elsewhere.surface, elsewhere.id, task.title); return; }
    const key = taskKeyOf(task);
    select(key, { ...links.get(key), key, id, title: task.title, binding: taskBinding(task), child: childOf(task, view), origin: from });
  };
  const openChild = async (...child: Child) => {
    const view = session.view, from = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const related = view && tasks().filter(task => JSON.stringify(childOf(task, view)) === JSON.stringify(child));
    if (related?.length === 1) { openTask(related[0]!.id, from); return; }
    const key = JSON.stringify(["child", ...child]);
    const title = childTitle(child, view) || session.works.find(one => one.work_id === child[0])?.title || say("workbench.assistant-island.sub-task");
    select(key, { key, title, child, origin: from });
  };
  const openBoard = (from?: HTMLElement) => select(BOARD, { key: BOARD, title: say("workbench.assistant-board.tasks"), origin: from });
  /** Keep the terminal among the tabs while it has no room beside the conversation, and put it in front or behind. */
  const terminal = (shown: boolean, front = false) => {
    if (!shown) { if (links.delete(TERMINAL)) { if (state.selected === TERMINAL) select(TALK); else drawTabs(); } return; }
    if (!links.has(TERMINAL)) { links.set(TERMINAL, { key: TERMINAL, title: say("workbench.assistant-terminal.title") }); drawTabs(); }
    if (front !== (state.selected === TERMINAL)) select(front ? TERMINAL : TALK);
  };
  bindRecordEvents(island, tabs, path, signal, links, activeTab, () => state.selected, select, close, openTask, endTerminal);
  const reset = () => {
    const restore = !!state.selected;
    links.clear(); state.selected = TALK; state.loading = undefined; render();
    if (restore) thread.scrollTop = mainTop;
    subtasks.closeSubtask();
  };
  return { render, reset, openTask, openChild, openBoard, closeBoard: () => close(BOARD),
    back: () => select(TALK), close: () => close(state.selected), current: () => links.get(state.selected)?.id, onBoard: () => state.selected === BOARD, terminal, onTerminal: () => state.selected === TERMINAL };
}
