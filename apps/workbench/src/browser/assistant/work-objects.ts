import type { AgentBoardChangeResult, AgentBoardTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantRelatedWork, AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { installAnchoredMenu } from "@molis-ai/molis-work-design-system/browser";
import { boardGoesOn, boardHand, carryFit, escapeHtml, keepHand, renderButton, renderRecordTabs, type BoardHand } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, moveFocusByArrow, placer, subjectKey } from "./stage.js";
import type { createLayout } from "./strip.js";
import type { taskRecords } from "./task-records.js";
import type { TerminalPane } from "./terminal.js";
import type { Api, Host, ReadText, Session, Subject, View } from "./types.js";
import { boardOf, boardWords, presentBoard, verified } from "./work-stream.js";

export { BOARD, taskRecords } from "./task-records.js";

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

interface TaskBoardOptions {
  island: HTMLElement; panel: HTMLElement; thread: HTMLElement; side: HTMLElement; host: Host; session: Session;
  layout: ReturnType<typeof createLayout>; records: ReturnType<typeof taskRecords>; api: Api; say: ReadText; retry(): void; signal: AbortSignal; terminal: TerminalPane;
  /** To what counts as done, in 信息. */ openDoneWhen(): void;
  /** Brings the line of what a step waits for into view, in the conversation. */ showWait(task: string): void;
  /** The words a step was added on, and the way to them. */ source(task: AgentBoardTask): { readonly text: string; open(): void } | undefined;
}

function bindBoardEvents(
  column: HTMLElement, pane: HTMLElement, ring: HTMLElement, glance: HTMLElement, rows: HTMLElement,
  signal: AbortSignal, show: () => void, retry: () => void, pick: (tab: string) => void, terminal: TerminalPane,
  unfold: (node: HTMLElement, open: boolean) => void, openTask: (id: string, from: HTMLElement) => void, openSource: (id: string) => void, openDoneWhen: () => void,
) {
  const click = (event: Event) => {
    const node = (event.target as Element).closest<HTMLElement>("button");
    if (!node) return;
    if (node.hasAttribute("data-board-open")) { show(); return; }
    if (node.hasAttribute("data-board-retry")) { retry(); return; }
    if (node.hasAttribute("data-board-done-when")) { openDoneWhen(); return; }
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
const atRest = (view: View): boolean => !view.work.archived && view.work.executor.kind === "assistant" && ["failed", "completed", "stopped"].includes(view.work.state) && !view.unsettled_writes?.length && !view.reviews.length
  && !view.unsettled?.some(one => one.state === "pending") && !view.rounds.some(round => round.awaiting_input.some(question => question.answerable !== false)) && !view.delegated_questions?.length && !view.delegated?.some(part => !part.taken_back && OPEN.has(part.state));

export const canContinue = (view: View) => view.work.state !== "stopped" && atRest(view);

const OPEN = new Set<string>(["queued", "running", "waiting", "waiting-input", "waiting-review", "needs-check", "paused"]);
/**
 * The step the person has said the outcome of since the last round began, while nothing runs and nothing else waits: then 「接着做」 is offered
 * with it, for the AI does not go on by itself. One the person stopped has its own way on.
 */
export function answeredSince({ view }: Pick<Session, "view">) {
  const last = view?.rounds.at(-1);
  if (!view || !last || !canContinue(view)) return undefined;
  return view.rounds.flatMap(({ run_id, activity }) => activity.flatMap(step => step.said_at && step.said_at > last.started_at ? [{ run_id, step }] : [])).sort((a, b) => a.step.said_at! < b.step.said_at! ? -1 : 1).at(-1);
}
/** The press there: the board's own words while it has steps for the AI, else that the result is known. */
export const goOnAfterAnswer = (session: Pick<Session, "curId" | "view" | "board">) =>
  goOnRequest(session, boardGoesOn(boardOf(session.board)?.tasks ?? []) ? undefined : globalThis.t.text("common.board.go-on-checked"));

interface BoardDom {
  readonly column: HTMLElement;
  readonly pane: HTMLElement;
  readonly doneWhen: HTMLElement;
  readonly rows: HTMLElement;
  readonly retryBox: HTMLElement;
  readonly glance: HTMLElement;
  readonly ring: HTMLButtonElement;
  readonly line: HTMLElement | null;
  readonly own: HTMLElement | null | undefined;
}

interface BoardRuntimeState {
  readonly opened: Map<string, boolean>;
  readonly cache: { tabs: string; doneWhen: string; body: string; retry: string; ring: string; glance: string };
  information: boolean;
  land: boolean;
  timer: number;
  frame: number;
  told: boolean | undefined;
  shownAt: string;
  hand: BoardHand;
  handOn: string;
}

/** Where the terminal stands now: a tab beside the conversation, or one in its place. Its running screen only moves. */
function placeBoardTerminal(
  { island, panel, thread, side, layout, records, terminal }: Pick<TaskBoardOptions, "island" | "panel" | "thread" | "side" | "layout" | "records" | "terminal">,
  pane: HTMLElement,
  state: BoardRuntimeState,
  shown: boolean,
): boolean {
  const beside = shown && layout.spacious();
  if (shown && !beside) {
    if (state.told === undefined || state.told !== terminal.front()) records.terminal(true, terminal.front()); else terminal.setFront(records.onTerminal());
    state.told = terminal.front();
    if (terminal.pane.parentElement !== thread.parentElement) thread.before(terminal.pane);
  } else {
    state.told = undefined; records.terminal(false);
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
  if (stage !== state.shownAt) { state.shownAt = stage; if (stage && !layout.sideOpen()) layout.setSide(true); else layout.paintLayout(); }
  return front && beside;
}

function drawBoardColumn(
  { column, pane }: Pick<BoardDom, "column" | "pane">,
  state: BoardRuntimeState,
  say: ReadText,
  terminal: TerminalPane,
  tasks: boolean,
  front: boolean,
): void {
  const at = front ? "terminal" : tasks && !state.information ? "tasks" : "info";
  const tab = (id: string, label: string, controls: string) => ({ id, label, current: at === id, attrs: { "aria-controls": controls, tabindex: at === id ? 0 : -1 } });
  const html = renderRecordTabs({ label: say("workbench.work-line.info-column"), tabs: [
    ...(tasks ? [tab("tasks", say("workbench.assistant-board.tasks"), pane.id)] : []), tab("info", say("workbench.assistant-dock.information"), "info-pane"),
    ...(terminal.on() ? [{ ...tab("terminal", say("workbench.assistant-terminal.title"), terminal.pane.id), close: { label: say("workbench.assistant-terminal.end"), attrs: { "data-terminal-end": "" } } }] : []),
  ] }) + (front && terminal.canSplit() ? renderButton({ variant: "ghost", size: "sm", icon: "columns", iconOnly: true, label: say("workbench.assistant-terminal.split"), attrs: { "data-terminal-split": "" } }) : "");
  if (state.cache.tabs !== html) { state.cache.tabs = html; column.innerHTML = html; }
}

function paintBoardContent(
  options: TaskBoardOptions,
  dom: BoardDom,
  state: BoardRuntimeState,
  bring: (row: Element, from?: Element) => void,
  here: () => boolean,
  shell: boolean,
  front: boolean,
): void {
  const { island, panel, thread, side, host, session, layout, records, say, signal, terminal, source } = options;
  const { column, pane, doneWhen, rows, retryBox, glance, ring, line, own } = dom;
  const projectList = side.dataset.info && side.dataset.info !== "info";
  const { board, view } = session, personal = Boolean(board && !projectList && !panel.hidden && island.dataset.receiver !== "page");
  const active = personal && board?.kind !== "loading" && (board?.kind === "unreadable" || !!boardOf(board)?.tasks.length);
  const before = panel.hasAttribute("data-with-board");
  if (state.handOn !== session.curId) { state.hand = {}; state.handOn = session.curId ?? ""; }
  const maximized = panel.hasAttribute("data-max"), inline = !maximized && !layout.spacious();
  // One way on in one view: where the conversation, or a round of it as a record, stands beside the list and its own line has the press, the list has none.
  const said = !inline && answeredSince(session) !== undefined && (!records.current() || [...thread.querySelectorAll("[data-word-go-on]")].some(key => key.checkVisibility()));
  // A round that is still to begin is another than the last one.
  const workState = view?.work.state, round = workState === "running" ? view!.rounds.at(-1)?.run_id ?? workState : workState === "queued" ? workState : undefined;
  keepHand(rows, state.hand, board && verified(board) ? boardOf(board)?.tasks : undefined, round !== undefined ? { round } : said ? { goesOn: "there" } : view && atRest(view) ? { goesOn: "here" } : {});
  panel.toggleAttribute("data-personal-thread", personal || shell);
  panel.toggleAttribute("data-with-board", active);
  line?.toggleAttribute("data-thread-scope", active);
  if (own) own.hidden = !active;
  if (!personal || !active || !view || !board) {
    ring.hidden = pane.hidden = true; glance.remove(); side.removeAttribute("data-task-list");
    column.hidden = !shell || !layout.spacious(); if (!column.hidden) drawBoardColumn(dom, state, say, terminal, false, front);
    if (before) { records.closeBoard(); state.information = false; state.land = true; }
    if (!board || !view || !boardOf(board)?.tasks.length) {
      state.opened.clear(); doneWhen.replaceChildren(); rows.replaceChildren(); retryBox.replaceChildren(); ring.replaceChildren(); glance.replaceChildren();
      for (const key of ["title", "aria-label", "aria-controls", "data-state"]) ring.removeAttribute(key);
      state.cache.doneWhen = state.cache.body = state.cache.retry = state.cache.ring = state.cache.glance = "";
    }
    return;
  }
  if (!inline) { const selected = records.onBoard(); records.closeBoard(); if (selected) return; }
  const inPlace = inline && records.onBoard();
  if (inPlace && pane.parentElement !== thread.parentElement) thread.before(pane);
  if (!inPlace && pane.parentElement !== side) column.after(pane);
  column.hidden = inline || maximized && !shell;
  pane.hidden = front || (inline ? !inPlace : !maximized && state.information);
  pane.setAttribute("role", maximized ? "region" : "tabpanel");
  side.toggleAttribute("data-task-list", !maximized && !inline && !state.information && !front);
  // Maximized, tasks and information share the column; the terminal is the one other thing it can show.
  drawBoardColumn(dom, state, say, terminal, !maximized, front);
  const focus = document.activeElement, focused = focus instanceof HTMLElement && rows.contains(focus) ? focus.dataset.task : undefined;
  const result = presentBoard(board, view, say, host, state.opened, records.current(), focused, view.work.executor?.kind !== "plugin" && !view.work.archived ? state.hand : undefined, task => source(task)?.text);
  if (state.cache.doneWhen !== result.doneWhen) {
    const held = doneWhen.contains(document.activeElement);
    state.cache.doneWhen = result.doneWhen; doneWhen.innerHTML = result.doneWhen;
    if (held) doneWhen.querySelector("button")?.focus({ preventScroll: true });
  }
  if (state.cache.body !== result.body) { state.cache.body = result.body; patchBoard(rows, result.body); }
  if (state.cache.retry !== result.retry) { state.cache.retry = result.retry; retryBox.innerHTML = result.retry; }
  const standing = own ? `${result.ring}<strong>${escapeHtml(say("workbench.work-line.this-conversation", { now: result.own.now }))}</strong><small>${result.own.count}</small>` : result.ring;
  if (state.cache.ring !== standing) { state.cache.ring = standing; ring.innerHTML = standing; }
  ring.hidden = false;
  ring.title = result.title; ring.setAttribute("aria-label", result.title); ring.setAttribute("aria-controls", pane.id);
  ring.dataset.state = result.mark === "waiting" ? "wait" : result.mark === "running" ? "run" : "idle";
  if (inline) {
    if (state.cache.glance !== result.glance) {
      state.cache.glance = result.glance;
      const held = glance.contains(document.activeElement);
      glance.innerHTML = result.glance;
      if (held) glance.querySelector("button")?.focus({ preventScroll: true });
    }
    if (thread.lastElementChild !== glance) thread.append(glance);
  } else glance.remove();
  if (state.land && !pane.hidden && here()) state.frame = requestAnimationFrame(() => {
    state.frame = 0;
    const at = pane.querySelector<HTMLElement>('[data-state=waiting],[data-alert=waiting]') ?? pane.querySelector<HTMLElement>('[data-state=running]:not([data-stage])');
    if (at) bring(at);
    state.land = false;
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
      state.timer = window.setTimeout(tick, 1000);
    };
    if (clocks.length) state.timer = window.setTimeout(tick, 1000);
  }
}

export function taskBoard(options: TaskBoardOptions) {
  const { island, panel, side, session, layout, records, api, say, retry, signal, terminal, source } = options;
  const column = el("div", "assistant-board-tabs"), pane = el("section", "assistant-board"), doneWhen = el("div"), rows = el("div");
  const retryBox = el("div", "assistant-board-retry"), glance = el("div", "assistant-board-glance");
  const line = island.closest<HTMLElement>("[data-work-line]"), own = line?.querySelector<HTMLElement>("[data-work-own]");
  const ring = el("button", own ? "work-stack-head assistant-board-ring" : "mw-capsule__state assistant-board-ring");
  // How this conversation stands is the first line of what the circle opens; what is under way elsewhere comes under it (decision 125 ④).
  // Outside a project there is no line and no circle: there the input's own place for it says how the conversation stands, and leads to its board.
  if (own) own.replaceChildren(ring, el("h3", "work-own-rest", say("workbench.work-line.elsewhere"))); else island.append(ring);
  ring.type = "button"; ring.dataset.boardOpen = ""; ring.hidden = true;
  pane.setAttribute("role", "tabpanel"); pane.id = "assistant-board"; pane.hidden = column.hidden = true;
  pane.append(doneWhen, rows, retryBox); side.prepend(column, pane, terminal.pane);
  const dom: BoardDom = { column, pane, doneWhen, rows, retryBox, glance, ring, line, own };
  const state: BoardRuntimeState = {
    opened: new Map(), cache: { tabs: "", doneWhen: "", body: "", retry: "", ring: "", glance: "" },
    information: false, land: true, timer: 0, frame: 0, told: undefined, shownAt: "", hand: {}, handOn: "",
  };
  let drawing = false, again = false;
  const clear = () => { clearTimeout(state.timer); cancelAnimationFrame(state.frame); state.timer = state.frame = 0; };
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
    if (row && state.land) bring(row, row.previousElementSibling?.hasAttribute("data-phase") ? row.previousElementSibling : row);
    state.land = false;
  };
  const show = () => {
    state.information = false; state.land = true; if (layout.spacious()) terminal.setFront(false);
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
    state.opened.set(node.dataset.task!, open);
    draw();
    if (held && !node.isConnected && document.activeElement === document.body) {
      const first = before?.nextElementSibling;
      const target = first instanceof HTMLButtonElement ? first : before;
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
  };
  const taskOf = (id: string) => boardOf(session.board)?.tasks.find(task => task.id === id);
  const works = (path: string) => "/works/" + encodeURIComponent(session.curId ?? "") + path;
  const changes = () => boardHand(rows, state.hand, { redraw: draw, explain: error => globalThis.molisWorkRequest.text(error),
    change: change => api<AgentBoardChangeResult>(works("/steps"), "POST", { change }),
    goOn: () => api("/send", "POST", goOnRequest(session)) });
  // A step's choices are menus anchored under their words.
  installAnchoredMenu();
  rows.addEventListener("click", event => { if (changes().click(event)) event.stopPropagation(); }, { signal });
  rows.addEventListener("submit", event => changes().submit(event), { signal });
  rows.addEventListener("keydown", event => { if (changes().keydown(event)) event.stopPropagation(); }, { signal });
  bindBoardEvents(column, pane, ring, glance, rows, signal, show, retry, tab => { terminal.setFront(tab === "terminal"); if (tab !== "terminal") state.information = tab === "info"; draw(); }, terminal, unfold,
    (id, from) => { if (session.view?.waits?.some(({ node_id }) => node_id === id)) { records.back(); options.showWait(id); } else records.openTask(id, from); },
    id => { const task = taskOf(id), from = task && source(task); if (!from) return; records.back(); from.open(); },
    // 信息 takes the list's place beside a conversation of its own width; maximized, both are there.
    () => { if (!panel.hasAttribute("data-max") && layout.spacious()) { terminal.setFront(false); state.information = true; draw(); } options.openDoneWhen(); });
  function draw() {
    clear();
    if (signal.aborted) return;
    // Moving the terminal selects a tab, and that asks for another drawing: it follows this one.
    if (drawing) { again = true; return; }
    drawing = true;
    try { do { again = false; terminal.sync(); const shell = terminal.on() && !panel.hidden; paintBoardContent(options, dom, state, bring, here, shell, placeBoardTerminal(options, pane, state, shell)); } while (again); } finally { drawing = false; }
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
