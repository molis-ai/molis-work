import type { AgentBoardChangeResult, AgentBoardStepWork, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantWorkObject, AssistantRelatedWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { boardGoesOn, boardHand, carryFit, escapeHtml, keepHand, renderButton, renderRecordPath, renderRecordTabs, renderStepWork, type BoardHand, type RecordTab } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, moveFocusByArrow, placer, subjectKey } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { createSubtaskEntry } from "./subtask-entry.js";
import type { TerminalPane } from "./terminal.js";
import type { Api, Host, ReadText, Session, Subject, View } from "./types.js";
import { boardOf, boardWords, childOf, childTitle, childWho, presentBoard, verified, type Child } from "./work-stream.js";

export const createWorkObjects = ({
  api, joined, open, current, repaint, signal,
}: { signal: AbortSignal; api: Api; joined: Set<string>; open(): boolean; current(): View | null; repaint(): void }) => {
  const objectKey = (object: Subject) => subjectKey(object);
  const belongsToWork = (object: Subject) => { const view = current(); return Boolean(view && (view.objects || []).some((item) => item.subject.kind === object.kind && item.subject.id === object.id)); };
  const holds = (object: Subject) => belongsToWork(object) || joined.has(objectKey(object));
  type Related = { key: string; request: AbortController; works: AssistantRelatedWork[]; failed: boolean; denied?: boolean };
  let related: Related | undefined;
  const forgetRelated = (object?: Subject) => {
    if (!related || object && related.key !== objectKey(object)) return;
    related.request.abort();
    related = undefined;
  };
  signal.addEventListener("abort", () => forgetRelated(), { once: true });
  const relatedWorks = (object: Subject) => {
    const key = objectKey(object);
    if (related?.key === key) return related;
    forgetRelated();
    const entry: Related = { key, request: new AbortController(), works: [], failed: false };
    related = entry;
    if (!signal.aborted) void api<{ works: AssistantRelatedWork[] }>("/related?kind=" + encodeURIComponent(object.kind) + "&id=" + encodeURIComponent(object.id),
      "GET", undefined, undefined, entry.request.signal).then(result => {
        if (entry !== related) return;
        entry.works = result.works;
        repaint();
      }, error => {
        if (entry !== related) return;
        entry.failed = true;
        entry.denied = error?.status === 403;
        repaint();
      });
    return entry;
  };
  document.addEventListener("molis:assistant-card-target", (event) => {
    const detail = (event as CustomEvent<{ object: Subject; reply(id: string): void }>).detail, object = detail && detail.object, view = current();
    if (!detail || typeof detail.reply !== "function" || !object || typeof object.kind !== "string" || typeof object.id !== "string") return;
    if (open() && view && view.work.executor?.kind !== "plugin" && holds(object)) detail.reply(view.work.work_id);
  }, { signal });
  let picked: HTMLElement | null = null;
  const say = (node: HTMLElement, focus: object | null) => node.dispatchEvent(new CustomEvent("molis:surface-focus", { bubbles: true, detail: focus }));
  const drop = () => { if (picked) { picked.removeAttribute("aria-current"); say(picked, null); picked = null; } };
  const pick = (node: HTMLElement, object: AssistantWorkObject, title: string) => {
    if (picked !== node) { drop(); picked = node; node.setAttribute("aria-current", "true"); }
    const ref = { ...object.subject, title };
    say(node, { context_id: "pick:" + crypto.randomUUID(), plugin_id: "assistant", activity: "selecting", granularity: "object", object: ref,
      targets: [{ kind: "object", role: "object", ref, text: title }], screen: { rect: node.getBoundingClientRect().toJSON(), placement: "below" } });
  };
  document.addEventListener("pointerdown", (event) => { if (picked && !picked.contains(event.target as Node) && !(event.target as Element).closest<HTMLElement>(".mw-ctx, .mw-ctx-menu, .mw-ctx-panel")) drop(); }, { signal });
  const pickable = (node: HTMLElement, object: AssistantWorkObject, title: string) => {
    if (object.state !== "current" && object.state !== "changed") return node;
    node.tabIndex = 0; node.setAttribute("role", "group"); node.setAttribute("aria-label", globalThis.t.text("workbench.assistant-work-objects.pick-up-named", { title }));
    node.addEventListener("click", (event) => {
      const selection = getSelection();
      if ((event.target as Element).closest("button, a") || (selection && !selection.isCollapsed && node.contains(selection.anchorNode))) return;
      pick(node, object, title);
    });
    node.addEventListener("keydown", (event) => {
      if (event.target !== node) return;
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(node, object, title); }
      else if (event.key === "Escape" && picked === node) { event.preventDefault(); event.stopPropagation(); drop(); }
    });
    return node;
  };
  return { objectKey, belongsToWork, holds, relatedWorks, pickable, forgetRelated };
};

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
interface TaskRecordOptions {
  session: Session; host: Host; api: Api; workKind: string; island: HTMLElement; panel: HTMLElement; thread: HTMLElement;
  say: ReadText; signal: AbortSignal; subtasks: ReturnType<typeof createSubtaskEntry>;
  jump(target: HTMLElement): void; release(): void; paint(): void; show(): void; earlier(): Promise<void>; endTerminal(): void;
}

function bindRecordEvents(
  island: HTMLElement, tabs: HTMLElement, path: HTMLElement, signal: AbortSignal,
  links: Map<string, RecordLink>, activeTab: () => HTMLElement | null,
  getSelected: () => string, select: (key: string) => void, close: (key: string) => void, openTask: (id: string) => void, endTerminal: () => void,
) {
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

function bindBoardEvents(
  column: HTMLElement, pane: HTMLElement, ring: HTMLElement, glance: HTMLElement, rows: HTMLElement,
  signal: AbortSignal, show: () => void, retry: () => void, pick: (tab: string) => void, terminal: TerminalPane,
  unfold: (node: HTMLElement, open: boolean) => void, openTask: (id: string, from: HTMLElement) => void, openSource: (id: string) => void,
) {
  const click = (event: Event) => {
    const node = (event.target as Element).closest<HTMLElement>("button");
    if (!node) return;
    if (node.hasAttribute("data-board-open")) { show(); return; }
    if (node.hasAttribute("data-board-retry")) { retry(); return; }
    if (node.hasAttribute("data-terminal-end")) { void terminal.end(); return; }
    if (node.hasAttribute("data-terminal-split")) { terminal.toSplit(); return; }
    if (node.dataset.recordTab && column.contains(node)) { pick(node.dataset.recordTab); if (node.dataset.recordTab === "terminal") void terminal.show(); else column.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(); return; }
    if (node.dataset.requestTask) { openTask(node.dataset.requestTask, node); return; }
    if (node.dataset.taskSource) { openSource(node.dataset.taskSource); return; }
    const id = node.dataset.task;
    if (!id || !rows.contains(node)) return;
    if (node.hasAttribute("data-board-group")) unfold(node, node.getAttribute("aria-expanded") !== "true");
    else openTask(id, node);
  };
  for (const hostNode of [column, pane, ring, glance]) hostNode.addEventListener("click", click, { signal });
  column.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = [...column.querySelectorAll<HTMLElement>("[data-record-tab]")], at = tabs.findIndex(tab => tab.getAttribute("aria-selected") === "true");
    const to = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (at + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
    event.preventDefault(); if (tabs[to]) pick(tabs[to].dataset.recordTab!);
    column.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, { signal });
  pane.addEventListener("keydown", event => {
    const buttons = [...pane.querySelectorAll<HTMLButtonElement>("button")], row = event.target as HTMLButtonElement;
    if (!buttons.includes(row)) return;
    if (row.hasAttribute("data-board-group") && (event.key === "ArrowRight" || event.key === "ArrowLeft")) { event.preventDefault(); unfold(row, event.key === "ArrowRight"); return; }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") && moveFocusByArrow(buttons, row, event.key, true)) event.preventDefault();
  }, { signal });
}

interface RecordSyncState {
  placeHtml: string; selected: string; context: string; drawn: string; target: string; loading?: string;
}

function drawRecordTabs(
  tabs: HTMLElement, head: HTMLElement, links: Map<string, RecordLink>,
  state: RecordSyncState, say: ReadText, activeTab: () => HTMLElement | null,
) {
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

/** Keep only links and reading positions. The thread and SDK child each have exactly one mount. */
export function taskRecords(options: TaskRecordOptions) {
  const { session, host, api, workKind, island, panel, thread, say, signal, subtasks, jump, release, paint, show, earlier, endTerminal } = options;
  const tabs = el("div", "assistant-records"), path = el("div", "assistant-record-path"), message = el("p", "assistant-record-message");
  const head = panel.querySelector<HTMLElement>("[data-assistant-head]")!;
  head.prepend(tabs);
  const placed = el("div", "assistant-placed"), done = el("div", "assistant-step-work");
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
  const syncRecordDom = (entering: boolean, attempted: boolean) => {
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
    drawStepWork(record && !missing && !stale ? task : undefined);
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
    drawTabs();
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
    if (pending && entering) void readEarlier(run);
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
  };
  let work: { key: string; read?: AgentBoardStepWork; failed?: boolean } | undefined;
  /** What was done at the step whose record is on show: read as it opens, and again as the step or, while it is under way, its board moves on. */
  const drawStepWork = (task: AgentBoardTask | undefined) => {
    const state = session.board, id = session.curId;
    if (!task || !id || state?.kind !== "board") { done.hidden = true; return; }
    const key = JSON.stringify([id, task.id, task.generation, task.state, task.state === "running" ? state.view.version : 0]);
    if (work?.key !== key) {
      const next: NonNullable<typeof work> = { ...(work && JSON.parse(work.key)[1] === task.id ? work : {}), key };
      work = next;
      void api<AgentBoardStepWork>("/works/" + encodeURIComponent(id) + "/steps/" + encodeURIComponent(task.id)).then(read => { next.read = read; delete next.failed; }, () => { next.failed = true; })
        .finally(() => { if (work === next && !signal.aborted) render(); });
    }
    const child = session.view && childOf(task, session.view), who = task.holder;
    // A sub-task that cannot be found any more is called one: its own words are the step's, not a name.
    const name = who?.kind === "person" ? say("workbench.assistant-board.you") : child ? childWho(child, session.view) ?? say("workbench.common.assistant")
      : who?.kind === "session" && who.relation === "subtask" ? say("workbench.assistant-island.sub-task")
      : who?.kind === "session" && who.relation === "conversation" && who.plugin_id && host.pluginTitle?.(who.plugin_id) || session.view?.work.character?.title || say("workbench.common.assistant");
    // The way to that plugin's page stands right under this, with the part itself. One taken back has none.
    const part = child && !child[2] ? session.view?.delegated?.find(one => one.work_id === child[0] && !one.taken_back) : undefined;
    const html = work!.read || work!.failed ? renderStepWork({ who: name, ...(part?.by?.plugin ? { there: { plugin: part.by.title } } : {}), ...(work!.read ? { work: work!.read } : {}), ...(work!.failed ? { failure: globalThis.t.text("common.board.work.failed") } : {}) }) : "";
    if (done.dataset.drawn !== html) {
      done.dataset.drawn = html; done.innerHTML = html;
      done.querySelector("[data-step-work-again]")?.addEventListener("click", () => { work = undefined; render(); });
    }
    done.hidden = !html;
  };
  const render = (entering = false, attempted = false) => syncRecordDom(entering, attempted);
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

interface TaskBoardOptions {
  island: HTMLElement; panel: HTMLElement; thread: HTMLElement; side: HTMLElement; host: Host; session: Session;
  layout: ReturnType<typeof createLayout>; records: ReturnType<typeof taskRecords>; api: Api; say: ReadText; retry(): void; signal: AbortSignal; terminal: TerminalPane;
  /** The words a step was added on, and the way to them. */ source(task: AgentBoardTask): { readonly text: string; open(): void } | undefined;
}

export function patchBoard(root: HTMLElement, html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = template.content.firstElementChild!, drawn = root.firstElementChild;
  if (!drawn) { root.append(next); return; }
  const sync = (node: Element, source: Element) => {
    for (const attr of node.getAttributeNames()) if (!source.hasAttribute(attr)) node.removeAttribute(attr);
    for (const attr of source.attributes) if (node.getAttribute(attr.name) !== attr.value) node.setAttribute(attr.name, attr.value);
  };
  sync(drawn, next);
  carryFit(drawn, next);
  const before = new Map([...drawn.children].map(node => [node.getAttribute("data-task"), node]));
  const put = placer(drawn);
  for (const item of [...next.children]) {
    const id = item.getAttribute("data-task"), existing = before.get(id);
    let row = item;
    if (existing?.tagName === item.tagName) {
      before.delete(id); row = existing;
      if (!existing.isEqualNode(item)) {
        sync(existing, item);
        if (!id) existing.textContent = item.textContent;
        else {
          const children = new Map([...existing.children].map(node => [node.className, node]));
          let at = existing.firstElementChild;
          for (const element of [...item.children]) {
            const old = children.get(element.className);
            if (old) children.delete(element.className);
            if (old && !old.isEqualNode(element)) {
              sync(old, element);
              if (old.innerHTML !== element.innerHTML) old.replaceChildren(...element.childNodes);
            }
            const live = old ?? element;
            if (live !== at) existing.insertBefore(live, at);
            at = live.nextElementSibling;
          }
          for (const stale of children.values()) stale.remove();
        }
      }
    }
    put(row);
  }
  for (const old of before.values()) old.remove();
}

/** Whether the conversation in front has tasks, or an event that is itself one. Undefined while its board is still being read. */
export function hasTasks({ board, view, curId, curEvent }: Session): boolean | undefined {
  if (curEvent) return true;
  if (!curId) return false;
  if (view?.work.work_id !== curId || board?.kind === "loading" || !board && view.work.session_id) return undefined;
  return board?.kind === "unreadable" || Boolean(board && boardOf(board)?.tasks.length);
}

/** What 「接着做」 sends: it goes on with the round before it, in the same project folder and with the same file tools. */
export function goOnRequest({ curId, view }: Pick<Session, "curId" | "view">, text = globalThis.t.text("common.board.go-on-words")) {
  const run = view?.rounds.at(-1)?.run_id;
  return { work_id: curId, request_id: crypto.randomUUID(), written_by: "page", board_go_on: true, ...(run ? { goes_on_run: run } : {}), text };
}

/** Its last round is over, however it ended, and nothing of it waits for the person or goes on by itself. */
export const atRest = (view: View): boolean => !view.work.archived && view.work.executor.kind === "assistant" && ["failed", "completed", "stopped"].includes(view.work.state) && !view.unsettled_writes?.length && !view.reviews.length
  && !view.unsettled?.some(one => one.state === "pending") && !view.rounds.some(round => round.awaiting_input.some(question => question.answerable !== false)) && !view.delegated?.some(part => !part.taken_back && OPEN.has(part.state));

const OPEN = new Set<string>(["queued", "running", "waiting-input", "waiting-review", "needs-check", "paused"]);
/**
 * The step the person has said the outcome of since the last round began, while nothing runs and nothing else waits: then 「接着做」 is offered
 * with it, for the AI does not go on by itself. One the person stopped has its own way on.
 */
export function answeredSince({ view }: Pick<Session, "view">) {
  const last = view?.rounds.at(-1);
  if (!view || !last || view.work.state === "stopped" || !atRest(view)) return undefined;
  return view.rounds.flatMap(({ run_id, activity }) => activity.flatMap(step => step.said_at && step.said_at > last.started_at ? [{ run_id, step }] : [])).sort((a, b) => a.step.said_at! < b.step.said_at! ? -1 : 1).at(-1);
}
/** The press there: the board's own words while it has steps for the AI, else that the result is known. */
export const goOnAfterAnswer = (session: Pick<Session, "curId" | "view" | "board">) =>
  goOnRequest(session, boardGoesOn(boardOf(session.board)?.tasks ?? []) ? undefined : globalThis.t.text("common.board.go-on-checked"));

export function taskBoard({ island, panel, thread, side, host, session, layout, records, api, say, retry, signal, terminal, source }: TaskBoardOptions) {
  const column = el("div", "assistant-board-tabs"), pane = el("section", "assistant-board"), rows = el("div");
  const retryBox = el("div", "assistant-board-retry"), glance = el("div", "assistant-board-glance");
  const line = island.closest<HTMLElement>("[data-work-line]"), own = line?.querySelector<HTMLElement>("[data-work-own]");
  const ring = el("button", own ? "work-stack-head assistant-board-ring" : "mw-capsule__state assistant-board-ring");
  // How this conversation stands is the first line of what the circle opens; what is under way elsewhere comes under it (decision 125 ④).
  // Outside a project there is no line and no circle: there the input's own place for it says how the conversation stands, and leads to its board.
  if (own) own.replaceChildren(ring, el("h3", "work-own-rest", say("workbench.work-line.elsewhere"))); else island.append(ring);
  ring.type = "button"; ring.dataset.boardOpen = ""; ring.hidden = true;
  pane.setAttribute("role", "tabpanel"); pane.id = "assistant-board"; pane.hidden = column.hidden = true;
  pane.append(rows, retryBox); side.prepend(column, pane, terminal.pane);
  const opened = new Map<string, boolean>();
  const cache = { tabs: "", body: "", retry: "", ring: "", glance: "" };
  let information = false, land = true, timer = 0, frame = 0;
  // The terminal's own word on whether it is in front, and what the tabs in the conversation's place last said of it.
  let told: boolean | undefined, shownAt = "", drawing = false, again = false;
  const clear = () => { clearTimeout(timer); cancelAnimationFrame(frame); timer = frame = 0; };
  const here = () => !document.hidden && !panel.hidden;
  /** On opening, what is under way comes to the middle, from the heading it stands under. Where all of that can be seen as it is, the list keeps its beginning. */
  const bring = (row: Element, from = row) => {
    const box = pane.getBoundingClientRect(), { top } = from.getBoundingClientRect();
    if (top < box.top || row.getBoundingClientRect().bottom > box.bottom) pane.scrollTop += top - box.top - pane.clientHeight / 2;
  };
  const focusTop = () => {
    const row = pane.querySelector<HTMLElement>('button[data-state=waiting],button[data-request-task]')
      ?? pane.querySelector<HTMLElement>('button[data-state=running]:not([data-stage]),button[data-state=checking],button[data-state=failed]')
      ?? pane.querySelector<HTMLElement>("button");
    if (row) row.focus({ preventScroll: true });
    if (row && land) bring(row, row.previousElementSibling?.hasAttribute("data-phase") ? row.previousElementSibling : row);
    land = false;
  };
  const show = () => {
    information = false; land = true; if (layout.spacious()) terminal.setFront(false);
    if (panel.hasAttribute("data-max")) {
      if (!layout.sideOpen()) layout.setSide(true);
      pane.querySelector<HTMLElement>(".assistant-block-head[aria-expanded=false]")?.click();
      draw();
    } else if (!layout.spacious()) records.openBoard(glance.querySelector("button") ?? line?.querySelector<HTMLElement>("[data-work-state]") ?? ring);
    else draw();
    focusTop();
  };
  const unfold = (node: HTMLElement, open: boolean) => {
    const before = node.previousElementSibling, held = node === document.activeElement;
    opened.set(node.dataset.task!, open);
    draw();
    if (held && !node.isConnected && document.activeElement === document.body) {
      const first = before?.nextElementSibling;
      const target = first instanceof HTMLButtonElement ? first : before;
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
  };
  const taskOf = (id: string) => boardOf(session.board)?.tasks.find(task => task.id === id);
  // The person's hand is on the board of one conversation: another one in front starts with none.
  let hand: BoardHand = {}, handOn = "";
  const works = (path: string) => "/works/" + encodeURIComponent(session.curId ?? "") + path;
  const changes = () => boardHand(rows, hand, { redraw: draw, explain: error => globalThis.molisWorkRequest.text(error),
    change: change => api<AgentBoardChangeResult>(works("/steps"), "POST", { change }),
    goOn: () => api("/send", "POST", goOnRequest(session)) });
  rows.addEventListener("click", event => { if (changes().click(event)) event.stopPropagation(); }, { signal });
  rows.addEventListener("change", event => changes().choose(event), { signal });
  rows.addEventListener("submit", event => changes().submit(event), { signal });
  rows.addEventListener("keydown", event => { if (changes().keydown(event)) event.stopPropagation(); }, { signal });
  bindBoardEvents(column, pane, ring, glance, rows, signal, show, retry, tab => { terminal.setFront(tab === "terminal"); if (tab !== "terminal") information = tab === "info"; draw(); }, terminal, unfold, records.openTask,
    id => { const task = taskOf(id), from = task && source(task); if (!from) return; records.back(); from.open(); });
  /** Where the terminal stands now: a tab beside the conversation, or one in its place. Its running screen only moves. */
  const placeTerminal = (shown: boolean) => {
    const beside = shown && layout.spacious();
    if (shown && !beside) {
      if (told === undefined || told !== terminal.front()) records.terminal(true, terminal.front()); else terminal.setFront(records.onTerminal());
      told = terminal.front();
      if (terminal.pane.parentElement !== thread.parentElement) thread.before(terminal.pane);
    } else {
      told = undefined; records.terminal(false);
      if (terminal.pane.parentElement !== side) pane.after(terminal.pane);
    }
    const front = shown && terminal.front();
    terminal.pane.hidden = !front;
    side.toggleAttribute("data-terminal-front", front && beside);
    panel.toggleAttribute("data-with-terminal", shown);
    const split = island.querySelector<HTMLElement>("[data-assistant-terminal-split]");
    if (split) split.hidden = !front || beside || !terminal.canSplit();
    // The column is as wide as what stands in it: laid out again once when that changes, and opened there if the terminal is to be seen.
    const stage = front && beside ? panel.hasAttribute("data-max") ? "maximized" : "beside" : "";
    if (stage !== shownAt) { shownAt = stage; if (stage && !layout.sideOpen()) layout.setSide(true); else layout.paintLayout(); }
    return front && beside;
  };
  const drawColumn = (tasks: boolean, front: boolean) => {
    const at = front ? "terminal" : tasks && !information ? "tasks" : "info";
    const tab = (id: string, label: string, controls: string) => ({ id, label, current: at === id, attrs: { "aria-controls": controls, tabindex: at === id ? 0 : -1 } });
    const html = renderRecordTabs({ label: say("workbench.work-line.info-column"), tabs: [
      ...(tasks ? [tab("tasks", say("workbench.assistant-board.tasks"), pane.id)] : []), tab("info", say("workbench.assistant-dock.information"), "info-pane"),
      ...(terminal.on() ? [{ ...tab("terminal", say("workbench.assistant-terminal.title"), terminal.pane.id), close: { label: say("workbench.assistant-terminal.end"), attrs: { "data-terminal-end": "" } } }] : []),
    ] }) + (front && terminal.canSplit() ? renderButton({ variant: "ghost", size: "sm", icon: "columns", iconOnly: true, label: say("workbench.assistant-terminal.split"), attrs: { "data-terminal-split": "" } }) : "");
    if (cache.tabs !== html) { cache.tabs = html; column.innerHTML = html; }
  };
  function draw() {
    clear();
    if (signal.aborted) return;
    // Moving the terminal selects a tab, and that asks for another drawing: it follows this one.
    if (drawing) { again = true; return; }
    drawing = true;
    try { do { again = false; terminal.sync(); const shell = terminal.on() && !panel.hidden; drawBoard(shell, placeTerminal(shell)); } while (again); } finally { drawing = false; }
  }
  function drawBoard(shell: boolean, front: boolean) {
    const projectList = side.dataset.info && side.dataset.info !== "info";
    const { board, view } = session, personal = Boolean(board && !projectList && !panel.hidden && island.dataset.receiver !== "page");
    const active = personal && board?.kind !== "loading" && (board?.kind === "unreadable" || !!boardOf(board)?.tasks.length);
    const before = panel.hasAttribute("data-with-board");
    if (handOn !== session.curId) { hand = {}; handOn = session.curId ?? ""; }
    const maximized = panel.hasAttribute("data-max"), inline = !maximized && !layout.spacious();
    // One way on in one view: where the conversation, or a round of it as a record, stands beside the list and its own line has the press, the list has none.
    const said = !inline && answeredSince(session) !== undefined && (!records.current() || [...thread.querySelectorAll("[data-word-go-on]")].some(key => key.checkVisibility()));
    // A round that is still to begin is another than the last one.
    const state = view?.work.state, round = state === "running" ? view!.rounds.at(-1)?.run_id ?? state : state === "queued" ? state : undefined;
    keepHand(rows, hand, board && verified(board) ? boardOf(board)?.tasks : undefined, round !== undefined ? { round } : said ? { goesOn: "there" } : view && atRest(view) ? { goesOn: "here" } : {});
    panel.toggleAttribute("data-personal-thread", personal || shell);
    panel.toggleAttribute("data-with-board", active);
    line?.toggleAttribute("data-thread-scope", active);
    if (own) own.hidden = !active;
    if (!personal || !active || !view || !board) {
      ring.hidden = pane.hidden = true; glance.remove(); side.removeAttribute("data-task-list");
      column.hidden = !shell || !layout.spacious(); if (!column.hidden) drawColumn(false, front);
      if (before) { records.closeBoard(); information = false; land = true; }
      if (!board || !view || !boardOf(board)?.tasks.length) {
        opened.clear(); rows.replaceChildren(); retryBox.replaceChildren(); ring.replaceChildren(); glance.replaceChildren();
        for (const key of ["title", "aria-label", "aria-controls", "data-state"]) ring.removeAttribute(key);
        cache.body = cache.retry = cache.ring = cache.glance = "";
      }
      return;
    }
    if (!inline) { const selected = records.onBoard(); records.closeBoard(); if (selected) return; }
    const inPlace = inline && records.onBoard();
    if (inPlace && pane.parentElement !== thread.parentElement) thread.before(pane);
    if (!inPlace && pane.parentElement !== side) column.after(pane);
    column.hidden = inline || maximized && !shell;
    pane.hidden = front || (inline ? !inPlace : !maximized && information);
    pane.setAttribute("role", maximized ? "region" : "tabpanel");
    side.toggleAttribute("data-task-list", !maximized && !inline && !information && !front);
    // Maximized, tasks and information share the column; the terminal is the one other thing it can show.
    drawColumn(!maximized, front);
    const focus = document.activeElement, focused = focus instanceof HTMLElement && rows.contains(focus) ? focus.dataset.task : undefined;
    const result = presentBoard(board, view, say, host, opened, records.current(), focused, view.work.executor?.kind !== "plugin" && !view.work.archived ? hand : undefined, task => source(task)?.text);
    if (cache.body !== result.body) { cache.body = result.body; patchBoard(rows, result.body); }
    if (cache.retry !== result.retry) { cache.retry = result.retry; retryBox.innerHTML = result.retry; }
    const standing = own ? `${result.ring}<strong>${escapeHtml(say("workbench.work-line.this-conversation", { now: result.own.now }))}</strong><small>${result.own.count}</small>` : result.ring;
    if (cache.ring !== standing) { cache.ring = standing; ring.innerHTML = standing; }
    ring.hidden = false;
    ring.title = result.title; ring.setAttribute("aria-label", result.title); ring.setAttribute("aria-controls", pane.id);
    ring.dataset.state = result.mark === "waiting" ? "wait" : result.mark === "running" ? "run" : "idle";
    if (inline) {
      if (cache.glance !== result.glance) {
        cache.glance = result.glance;
        const held = glance.contains(document.activeElement);
        glance.innerHTML = result.glance;
        if (held) glance.querySelector("button")?.focus({ preventScroll: true });
      }
      if (thread.lastElementChild !== glance) thread.append(glance);
    } else glance.remove();
    if (land && !pane.hidden && here()) frame = requestAnimationFrame(() => {
      frame = 0;
      const at = pane.querySelector<HTMLElement>('[data-state=waiting],[data-alert=waiting]') ?? pane.querySelector<HTMLElement>('[data-state=running]:not([data-stage])');
      if (at) bring(at);
      land = false;
    });
    if (here() && !pane.hidden && verified(board)) {
      const started = new Map(board.view?.tasks.map(task => [task.id, task.started_at_ms]));
      const clocks = [...rows.querySelectorAll<HTMLElement>('[data-state=running][data-task]:not([data-stage]) .mw-task-line__note')].flatMap(label => {
        const start = started.get(label.parentElement!.dataset.task!);
        return start === undefined ? [] : [{ label, start }];
      });
      const tick = () => {
        if (signal.aborted || !here() || pane.hidden || session.board !== board) return;
        const now = Date.now(), words = boardWords(say);
        for (const { label, start } of clocks) {
          const next = words.elapsed(Math.max(0, now - start));
          if (label.textContent !== next) label.textContent = next;
        }
        timer = window.setTimeout(tick, 1000);
      };
      if (clocks.length) timer = window.setTimeout(tick, 1000);
    }
  }
  document.addEventListener("visibilitychange", draw, { signal });
  signal.addEventListener("abort", () => { clear(); ring.remove(); if (own) { own.hidden = true; own.replaceChildren(); } line?.removeAttribute("data-thread-scope"); }, { once: true });
  /** A step a receipt names: its record where it has one, else its line on the board. */
  const openStep = (id: string) => {
    const task = taskOf(id);
    if (!task) return;
    if (task.attempt || task.returned_by || task.holder?.kind === "external" || task.holder?.kind === "job") { records.openTask(id); return; }
    show();
    const row = [...pane.querySelectorAll<HTMLElement>("[data-task]")].find(node => node.dataset.task === id);
    if (row) { row.focus({ preventScroll: true }); bring(row); }
  };
  return { draw, openStep };
}
