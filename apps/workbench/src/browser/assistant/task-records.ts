import type { AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderRecordPath, renderRecordTabs, type RecordTab } from "@molis-ai/molis-work-plugin-sdk/ui";
import { boardOf, childOf, childTitle, verified, type Child } from "./board-lines.js";
import type { createSubtaskEntry } from "./subtask-entry.js";
import { el } from "./stage.js";
import type { Host, ReadText, Session } from "./types.js";

export const BOARD = "board";
const TALK = "";
const keyOf = (task: AgentBoardTask) => JSON.stringify(["task", task.id]);
const binding = (task: AgentBoardTask) => JSON.stringify([task.generation, task.holder?.kind === "session" ? task.holder.session_id : task.holder,
  task.attempt?.session_id, task.attempt?.run_id]);

interface RecordLink {
  key: string;
  title: string;
  id?: string;
  binding?: string;
  child?: Child;
  origin?: HTMLElement;
  top?: number;
}
interface Options {
  session: Session;
  host: Host;
  workKind: string;
  island: HTMLElement;
  panel: HTMLElement;
  thread: HTMLElement;
  say: ReadText;
  signal: AbortSignal;
  subtasks: ReturnType<typeof createSubtaskEntry>;
  jump(target: HTMLElement): void;
  release(): void;
  paint(): void;
  show(): void;
  earlier(): Promise<void>;
}

/** Keep only links and reading positions. The thread (including its question
 * and approval widgets) and the SDK child each have exactly one mount. */
export function taskRecords({ session, host, workKind, island, panel, thread, say, signal, subtasks, jump, release, paint, show, earlier }: Options) {
  const tabs = el("div", "assistant-records"), path = el("div", "assistant-record-path"), message = el("p", "assistant-record-message");
  const head = panel.querySelector<HTMLElement>("[data-assistant-head]")!;
  head.prepend(tabs);
  const placed = el("div", "assistant-placed");
  thread.before(path, placed, message);
  placed.addEventListener("click", event => {
    const id = placed.dataset.placedTask;
    if (id && (event.target as Element).closest("[data-place-change]") && verified(session.board)) host.linePlace?.({ kind: workKind, id });
  }, { signal });
  let placeHtml = "";
  const links = new Map<string, RecordLink>();
  let selected = TALK, context = "", mainTop = 0, drawn = "", target = "", loading: string | undefined;
  const tasks = () => boardOf(session.board)?.tasks ?? [];
  const find = (id?: string) => id ? tasks().find(task => task.id === id) : undefined;
  const activeTab = () => tabs.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
  const origin = (link?: RecordLink) => {
    const from = link?.origin;
    const entry = from?.isConnected ? from : from?.id ? document.getElementById(from.id) : null;
    const row = link?.id && [...panel.querySelectorAll<HTMLElement>(".mw-task-line")].find(node => node.dataset.task === link.id);
    return (entry && entry.getClientRects().length ? entry : row && row.getClientRects().length ? row : activeTab() ?? panel.querySelector<HTMLElement>("[data-board-open], [data-assistant-head-title]"));
  };
  const drawTabs = () => {
    const items: RecordTab[] = links.size ? [{ id: TALK, label: say("workbench.assistant-board.talk") },
      ...[...links.values()].map(link => ({ id: link.key, label: link.title,
        close: { label: say("workbench.assistant-board.close", { task: link.title }), attrs: { "data-record-close": link.key } } }))] : [];
    const html = items.length ? renderRecordTabs({ label: say("workbench.assistant-board.tabs"),
      tabs: items.map(item => ({ ...item, current: item.id === selected, attrs: { tabindex: item.id === selected ? 0 : -1 } })) }) : "";
    if (html === drawn) return;
    const focused = tabs.contains(document.activeElement);
    drawn = html; tabs.innerHTML = html;
    head.toggleAttribute("data-record-tabs", !!html);
    const active = activeTab();
    if (focused) active?.focus({ preventScroll: true });
    // The close target belongs to this tab, including when the strip scrolls on a phone.
    active?.closest(".mw-record-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const readEarlier = async (run: string) => {
    if (loading === run) return;
    const key = selected;
    loading = run;
    try {
      while (selected === key && loading === run && session.view?.earlier_rounds && !session.view.rounds.some(one => one.run_id === run)) {
        const cursor = session.view.earlier_rounds;
        await earlier();
        if (cursor === session.view?.earlier_rounds) break;
      }
    } finally {
      if (loading === run) { loading = undefined; if (selected === key) render(true, true); }
    }
  };
  function render(entering = false, attempted = false) {
    const link = links.get(selected), task = find(link?.id);
    const missing = Boolean(link?.id && !task);
    // A child can continue at a later generation on the same board. Its SDK
    // page pins every operation to its original run. Keep the tab only if the
    // newly authorised board still names that exact child and parent.
    const owner = task && session.view && childOf(task, session.view);
    const same = link?.child && owner && JSON.stringify(owner) === JSON.stringify(link.child);
    const stale = Boolean(task && (link?.child ? !same : link?.binding !== binding(task)));
    const blocked = !!link?.id && !verified(session.board);
    const record = selected !== BOARD && !!link, child = record && !missing && !stale && link.child;
    const run = record && !child && !stale && task?.attempt?.session_id === session.view?.work.session_id ? task?.attempt?.run_id : undefined;
    const turn = run && session.view?.rounds.find(one => one.run_id === run);
    const next = !record ? selected === BOARD ? "board" : "" : child ? "child" : turn ? "turn" : "missing";
    if (panel.dataset.record !== next) panel.dataset.record = next;
    island.toggleAttribute("data-child-record", Boolean(child));
    island.toggleAttribute("data-record-blocked", blocked);
    for (const node of island.querySelectorAll<HTMLElement>(".assistant-task-record,.assistant-task-input")) node.inert = blocked;
    thread.inert = !!turn && blocked;
    if (entering || !child || blocked) island.toggleAttribute("data-focus-request", !!child && entering && task?.state === "waiting" && !blocked);
    // Keep the work line's original “change event” operation with its task.
    // A row not represented on this board stays where it was.
    for (const row of thread.querySelectorAll<HTMLElement>("[data-placed-task]")) {
      row.hidden = !!session.view && tasks().some(item => childOf(item, session.view!)?.[0] === row.dataset.placedTask);
    }
    const work = !blocked && child && !child[1] && session.view?.delegated?.find(work => !work.taken_back && work.work_id === child[0]);
    const place = work && host.linePlaced ? host.linePlaced({ subject: { kind: workKind, id: work.work_id }, title: work.title, serves: work.serves ?? [], own: !!work.line_event }) : "";
    if (work) placed.dataset.placedTask = work.work_id; else delete placed.dataset.placedTask;
    if (placeHtml !== place) { placeHtml = place; placed.innerHTML = place; }
    placed.hidden = !place;
    const nextTarget = child ? JSON.stringify(child) : "";
    if (target !== nextTarget) {
      if (target) subtasks.hideSubtask();
      target = nextTarget;
      if (child) void subtasks.openSubtask(...child);
    }
    drawTabs();
    const steps: Array<{ label: string; attrs?: Record<string, string> }> = [{ label: say("workbench.assistant-board.talk"), attrs: { "data-record-home": "" } }];
    if (record) {
      const ancestors: AgentBoardTask[] = [];
      for (let ancestor = find(task?.parent); ancestor && !ancestors.includes(ancestor); ancestor = find(ancestor.parent)) ancestors.unshift(ancestor);
      for (const node of ancestors) steps.push({ label: node.title, ...(node.attempt ? { attrs: { "data-record-parent": node.id } } : {}) });
      steps.push({ label: link.title });
    }
    const html = record ? renderRecordPath({ label: say("workbench.assistant-board.path"), steps }) : "";
    if (context !== html) { context = html; path.innerHTML = html; }
    const pending = !turn && run && session.view?.earlier_rounds && !attempted && (entering || loading === run);
    const text = next !== "missing" ? "" : stale ? say("workbench.assistant-board.stale")
      : pending ? say("workbench.subtask-conversation.loading") : say("workbench.assistant-board.unavailable");
    if (message.textContent !== text) message.textContent = text;
    if (pending && entering) void readEarlier(run);
    if (turn || thread.hasAttribute("data-record-filter")) {
      const reviews = new Set(session.view?.reviews.filter(one => one.run_id === run).map(one => one.review_id));
      thread.toggleAttribute("data-record-filter", !!turn);
      for (const element of thread.children as HTMLCollectionOf<HTMLElement>) {
        const match = !!turn && (element.dataset.round === run || !!element.dataset.review && reviews.has(element.dataset.review));
        element.toggleAttribute("data-record-item", match);
      }
    }
    if (entering && turn) {
      const question = turn.awaiting_input.find(item => item.answerable !== false)?.pending_id;
      const review = session.view?.reviews.find(item => item.run_id === run);
      const card = question ? [...thread.querySelectorAll<HTMLElement>("[data-question]")].find(el => el.dataset.question === question)
        : review && [...thread.querySelectorAll<HTMLElement>("[data-review]")].find(el => el.dataset.review === review.review_id);
      if (task?.state === "waiting" && card && !blocked) jump(card);
      else thread.scrollTop = link?.top ?? 0;
    }
  }

  const select = (key: string, adding?: RecordLink) => {
    if (!adding && key && !links.has(key)) return;
    const change = selected !== key;
    if (change) {
      release();
      const prev = links.get(selected);
      if (!selected) mainTop = thread.scrollTop;
      else if (prev && panel.dataset.record === "turn") prev.top = thread.scrollTop;
      loading = undefined;
    }
    if (adding) links.set(key, adding);
    selected = key;
    show();
    if (change) activeTab()?.blur();
    render(true); paint();
    if (!key && change) thread.scrollTop = mainTop;
    if (key && !thread.contains(document.activeElement)) activeTab()?.focus({ preventScroll: true });
  };
  const close = (key: string) => {
    const previous = links.get(key);
    if (!previous) return;
    links.delete(key);
    if (key === selected) {
      select(key !== BOARD && links.has(BOARD) ? BOARD : TALK);
      origin(previous)?.focus({ preventScroll: true });
    } else drawTabs();
  };
  const openTask = (id: string, from?: HTMLElement) => {
    const task = find(id), view = session.view;
    if (!task || !view || !verified(session.board)) return;
    const key = keyOf(task);
    select(key, { ...links.get(key), key, id, title: task.title, binding: binding(task), child: childOf(task, view), origin: from });
  };
  const openChild = async (...child: Child) => {
    const view = session.view;
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const related = view && tasks().filter(task => JSON.stringify(childOf(task, view)) === JSON.stringify(child));
    if (related?.length === 1) { openTask(related[0]!.id, from); return; }
    const key = JSON.stringify(["child", ...child]);
    const title = childTitle(child, view) || session.works.find(one => one.work_id === child[0])?.title || say("workbench.assistant-island.sub-task");
    select(key, { key, title, child, origin: from });
  };
  const openBoard = (from?: HTMLElement) => select(BOARD, { key: BOARD, title: say("workbench.assistant-board.tasks"), origin: from });
  tabs.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (button?.dataset.recordTab !== undefined) select(button.dataset.recordTab);
    else if (button?.dataset.recordClose) close(button.dataset.recordClose);
  }, { signal });
  tabs.addEventListener("keydown", event => {
    const choices = [TALK, ...links.keys()], at = choices.indexOf(selected);
    const index = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
      : event.key === "ArrowRight" ? (at + 1) % choices.length : event.key === "ArrowLeft" ? (at + choices.length - 1) % choices.length : -1;
    if (index >= 0) { event.preventDefault(); select(choices[index]!); activeTab()?.focus({ preventScroll: true }); }
    if (event.key === "Delete" && selected) { event.preventDefault(); close(selected); }
  }, { signal });
  path.addEventListener("click", event => {
    const link = (event.target as Element).closest<HTMLElement>("button");
    if (link?.hasAttribute("data-record-home")) select(TALK);
    else if (link?.dataset.recordParent) openTask(link.dataset.recordParent);
  }, { signal });
  island.addEventListener("keydown", event => {
    if (selected && event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !document.querySelector("dialog[open], [popover]:popover-open:not(.mw-transfer-stage)")) {
      event.preventDefault(); close(selected);
    }
  }, { signal });
  const reset = () => {
    const restore = !!selected;
    links.clear(); selected = TALK; loading = undefined; render();
    if (restore) thread.scrollTop = mainTop;
    subtasks.closeSubtask();
  };
  return { render, reset, openTask, openChild, openBoard, closeBoard: () => close(BOARD),
    back: () => select(TALK), close: () => close(selected), current: () => links.get(selected)?.id, onBoard: () => selected === BOARD };
}
