import type { AgentBoardHolder, AgentBoardTask, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { boardHand, carryFit, keepHand, conversationTaskLines, foldTaskLines, format, renderBoardFoot, renderButton, renderTaskBoard, renderTaskGlance, t, taskIsLive, type BoardHand, type BoardNow, type ConversationBoardState, type TaskLine, type TaskWorker } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The conversation's task board in Coding's words: the one the workbench's right column shows (side-board.ts) and the one a conversation
 * with no room beside it opens in a tab (main/board.ts). What it says is the Host's board alone (91-2T); no plan or round is read for it.
 */

const states = () => ({
  queued: t.text("coding.tasks.queued"), running: t.text("coding.tasks.running"), waiting: t.text("coding.tasks.waiting"), held: t.text("coding.tasks.held"),
  checking: t.text("coding.tasks.checking"), failed: t.text("coding.tasks.failed"), skipped: t.text("coding.tasks.skipped"), done: t.text("coding.tasks.done"), unknown: t.text("coding.tasks.unknown"),
});
export const stateWord = (state: AgentBoardTask["state"]): string => states()[state];
const elapsed = (ms: number) => ms < 60_000 ? t.text("coding.tasks.just-now") : t.text("coding.tasks.minutes", { count: Math.floor(ms / 60_000) });

function worker(holder: AgentBoardHolder): TaskWorker {
  if (holder.kind === "external") return { icon: "terminal" };
  if (holder.kind === "job") return { icon: "workflow" };
  if (holder.kind !== "session") return { icon: "user" };
  return holder.relation === "self" ? { icon: "code" } : holder.relation === "subtask" ? { icon: "git-branch", tone: "purple" } : { icon: "message", tone: "blue" };
}

/** What a folded stage still has to say: that something in it waits for the person or failed. */
function hidden(line: TaskLine): TaskLine | undefined {
  const inside = (line.children ?? []).flatMap(function all(child): TaskLine[] { return [child, ...(child.children ?? []).flatMap(all)]; });
  return inside.find(child => child.state === "waiting") ?? inside.find(child => child.state === "failed");
}

/** A stage opens and closes by its own line; a task opens its record. */
function folding(lines: readonly TaskLine[], opened: Readonly<Record<string, boolean>>): TaskLine[] {
  return lines.map(line => {
    if (!line.phase) return { ...line, ...(line.children ? { children: folding(line.children, opened) } : {}) };
    const open = opened[line.id] ?? taskIsLive(line), word = open ? undefined : hidden(line);
    return { ...line, opens: true, attrs: { "data-task-fold": "", "aria-expanded": String(open) }, ...(word ? { state: word.state, stateLabel: word.stateLabel, note: word.stateLabel } : {}),
      children: folding(line.children ?? [], opened) };
  });
}

/** What the person opened or closed on a board by hand, by a stage's id. */
export type OpenedStages = Record<string, boolean>;

/** The words of the person a step was added on, said whole, where the page has them. */
export type TaskSource = (task: AgentBoardTask) => string | undefined;

const lines = (view: AgentConversationBoardView, opened: OpenedStages, current: string | undefined, hand: BoardHand | undefined, source: TaskSource | undefined): TaskLine[] => {
  const all = conversationTaskLines(view, { words: { states: states(), elapsed, fresh: count => t.text("coding.tasks.fresh", { count }) }, worker, now: Date.now(), ...(current ? { current } : {}), ...(hand ? { hand } : {}), ...(source ? { source } : {}) });
  return foldTaskLines(folding(all, opened), { opened, finished: count => t.text("coding.tasks.finished", { count }), finishedLabel: states().done, finishedAttrs: () => ({ "data-task-fold": "" }) });
};

/** The board as markup, for each way it can stand: read, read before the connection dropped, not readable, or not read yet (nothing). Only one freshly read takes the person's `hand`. */
export function boardHtml(state: ConversationBoardState, opened: OpenedStages, current?: string, hand?: BoardHand, source?: TaskSource): string {
  if (state.kind === "loading") return "";
  const label = t.text("coding.tasks.label");
  if (state.kind === "unreadable") return renderTaskBoard({ label, lines: [], failure: { text: t.text("coding.tasks.unreadable"),
    action: renderButton({ label: t.text("coding.tasks.read-again"), variant: "secondary", attrs: { "data-tasks-read-again": "" } }) } });
  const notice = state.offline ? t.text("coding.tasks.offline", { time: format.date(new Date(state.at).toISOString(), "time") }) : state.view.tasks.length ? "" : t.text("coding.tasks.none");
  const taking = state.offline ? undefined : hand;
  return renderTaskBoard({ label, lines: lines(state.view, opened, current, taking, source), ...(taking ? { foot: renderBoardFoot(taking, state.view.tasks) } : {}), ...(notice ? { notice } : {}), ...(state.offline ? { offline: true } : {}) });
}

/** A sealed attempt can be handed back to the parent during recovery and still own the same child record. */
export const childIdOf = (task: AgentBoardTask): string | undefined =>
  task.holder?.kind === "session" && task.holder.relation === "subtask" ? task.holder.subagent_id : task.returned_by?.subagent_id;

const LIVE = new Set<AgentBoardTask["state"]>(["running", "waiting", "failed", "held", "checking", "unknown"]);
/** The tasks under way that hold no other still open: what is really being done now, the one that needs the person first. */
export function liveTasks(view: AgentConversationBoardView): AgentBoardTask[] {
  const parents = new Set(view.tasks.flatMap(task => LIVE.has(task.state) || task.state === "queued" ? [task.parent] : [])), rank = (task: AgentBoardTask) => task.state === "waiting" ? 0 : task.state === "failed" ? 1 : 2;
  // A planned step is also labelled queued. Only an actual subtask counts as work in progress here.
  return view.tasks.filter(task => (LIVE.has(task.state) || task.state === "queued" && childIdOf(task)) && !parents.has(task.id))
    .sort((a, b) => rank(a) - rank(b));
}

/**
 * The one line at the conversation's end that leads to its board: what is under way, or how many are done once nothing is. A board that
 * cannot be read says so there too, and one kept through a cut says it is from before. None while the conversation has no tasks.
 */
export function glanceHtml(state: Exclude<ConversationBoardState, { kind: "loading" }>): string {
  if (state.kind === "unreadable") return renderTaskGlance({ name: t.text("coding.tasks.unreadable"), state: "held", stateLabel: t.text("coding.tasks.unreadable"), attrs: { "data-tasks-glance": "" } });
  const { view } = state, stale = state.offline ? [t.text("coding.tasks.offline", { time: format.date(new Date(state.at).toISOString(), "time") })] : [];
  if (!view.tasks.length) return "";
  // Nothing taken up yet, and steps still to come: the next one stands there. That none is done says nothing.
  const live = liveTasks(view), first = live[0] ?? view.tasks.find(task => task.state === "queued" && !view.tasks.some(one => one.parent === task.id)), attrs = { "data-tasks-glance": "" }, parents = new Set(view.tasks.map(task => task.parent));
  if (!first) return renderTaskGlance({ name: t.text("coding.tasks.finished", { count: view.tasks.filter(task => task.state === "done" && !parents.has(task.id)).length }), state: "done", stateLabel: states().done, ...(stale.length ? { more: stale[0]! } : {}), attrs });
  const said = first.state === "running" ? [] : [states()[first.state]], more = live.length > 1 ? [t.text("coding.tasks.more", { count: live.length - 1 })] : [];
  return renderTaskGlance({ name: first.title, state: first.state, stateLabel: states()[first.state], ...(first.holder ? { worker: worker(first.holder) } : {}),
    ...(said.length || more.length || stale.length ? { more: [...said, ...more, ...stale].join(" · ") } : {}), attrs });
}

/**
 * Draws a board in place: each row and its inner mark stay the same DOM nodes across ticks, so its spinner keeps turning,
 * held pointer presses stay intact, and keyboard focus never drops. The first time the board has lines, the one under way
 * is brought into view.
 */
export function paintBoard(place: HTMLElement, html: string): void {
  if (place.dataset.drawn === html) return;
  place.dataset.drawn = html;
  const template = place.ownerDocument.createElement("template");
  template.innerHTML = html;
  if (place.hasAttribute("data-coding-tasks")) {
    // In the column the mark and the full step name share a line. The state stays beside elapsed time.
    for (const mark of template.content.querySelectorAll(".mw-task-line:not([data-stage]) > .mw-task-mark")) {
      const row = mark.parentElement!, label = mark.getAttribute("aria-label");
      if (!label) continue;
      const note = row.querySelector(".mw-task-line__note") ?? row.appendChild(place.ownerDocument.createElement("span"));
      note.classList.add("mw-task-line__note", "mw-num");
      if (note.textContent !== label) note.textContent = [label, note.textContent].filter(Boolean).join("  ");
      mark.setAttribute("aria-hidden", "true");
    }
  }
  const next = template.content.firstElementChild, drawn = place.firstElementChild, lined = (board: Element | null) => board?.querySelector(":scope > [data-task]");
  if (!next || !drawn || !lined(next) || !lined(drawn)) {
    place.replaceChildren(...next ? [next] : []);
    if (next) (place.querySelector('[data-state=waiting]') ?? place.querySelector('[data-state=running]:not([data-stage])'))?.scrollIntoView({ block: "nearest" });
    return;
  }
  const sync = (node: Element, source: Element) => {
    for (const attr of node.getAttributeNames()) if (!source.hasAttribute(attr)) node.removeAttribute(attr);
    for (const attr of source.attributes) if (node.getAttribute(attr.name) !== attr.value) node.setAttribute(attr.name, attr.value);
  };
  sync(drawn, next);
  carryFit(drawn, next);
  const focused = (place.ownerDocument.activeElement as HTMLElement | null)?.dataset?.task;
  const held = new Map([...drawn.children].map(row => [row.getAttribute("data-task"), row]));
  let at = drawn.firstElementChild;
  for (const row of [...next.children]) {
    const id = row.getAttribute("data-task"), old = held.get(id);
    let node = row;
    if (old?.tagName === row.tagName) {
      held.delete(id);
      node = old;
      if (!old.isEqualNode(row)) {
        sync(old, row);
        if (!id) old.textContent = row.textContent;
        else {
          const children = new Map([...old.children].map(child => [child.className, child]));
          let childAt = old.firstElementChild;
          for (const element of [...row.children]) {
            const kept = children.get(element.className);
            if (kept) children.delete(element.className);
            if (kept && !kept.isEqualNode(element)) {
              sync(kept, element);
              if (kept.innerHTML !== element.innerHTML) kept.replaceChildren(...element.childNodes);
            }
            const live = kept ?? element;
            if (live !== childAt) old.insertBefore(live, childAt);
            childAt = live.nextElementSibling;
          }
          for (const stale of children.values()) stale.remove();
        }
      }
    } else if (old) {
      held.delete(id);
      if (at === old) at = old.nextElementSibling;
      old.remove();
    }
    if (node === at) at = node.nextElementSibling; else drawn.insertBefore(node, at);
  }
  for (const gone of held.values()) gone.remove();
  if (focused && place.ownerDocument.activeElement === place.ownerDocument.body) drawn.querySelector<HTMLElement>(`[data-task="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/** Draws the board where the person changes it: what they are writing is seen to first (`keepHand`). `now`: how its conversation stands. */
export function drawTasks(place: HTMLElement, state: ConversationBoardState, opened: OpenedStages, hand: BoardHand, now: BoardNow, current?: string, source?: TaskSource): void {
  keepHand(place, hand, state.kind === "board" && !state.offline ? state.view.tasks : undefined, now);
  paintBoard(place, boardHtml(state, opened, current, hand, source));
}

/**
 * What a click or a key on the board asks for, for as long as `scope` lasts. Arrow keys walk its lines; a stage folds, a step nobody has
 * begun opens its changes under it, any other task is opened by the caller.
 */
export function boardActions(place: HTMLElement, scope: { readonly signal: AbortSignal }, opened: () => OpenedStages, hand: () => BoardHand, does: { open(task: string, from: HTMLElement): void; openSource(task: string): void; redraw(): void; readAgain(): void } & Omit<Parameters<typeof boardHand>[2], "redraw" | "explain">) {
  const changes = () => boardHand(place, hand(), { change: does.change, goOn: does.goOn, redraw: does.redraw, explain: error => molisWorkRequest.text(error) });
  const fold = (line: HTMLElement) => { opened()[line.dataset.task!] = line.getAttribute("aria-expanded") !== "true"; does.redraw(); };
  const listen = (name: string, heard: (event: Event) => void) => place.addEventListener(name, heard, { signal: scope.signal });
  listen("change", event => changes().choose(event));
  listen("submit", event => changes().submit(event));
  listen("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (changes().click(event) || !button || !place.contains(button)) return;
    if (button.hasAttribute("data-tasks-read-again")) does.readAgain();
    else if (button.hasAttribute("data-task-fold")) fold(button);
    else if (button.dataset.taskSource) does.openSource(button.dataset.taskSource);
    else if (button.dataset.task) does.open(button.dataset.task, button);
  });
  listen("keydown", event => {
    if (changes().keydown(event as KeyboardEvent)) return;
    const { key } = event as KeyboardEvent, rows = [...place.querySelectorAll<HTMLElement>("button[data-task]")], at = rows.indexOf(event.target as HTMLElement), row = rows[at];
    if (!row) return;
    const stage = row.hasAttribute("data-task-fold") && (key === "ArrowRight" || key === "ArrowLeft") ? key === "ArrowRight" : undefined;
    const to = key === "ArrowDown" ? at + 1 : key === "ArrowUp" ? at - 1 : key === "Home" ? 0 : key === "End" ? rows.length - 1 : undefined;
    if (stage === undefined && to === undefined) return;
    event.preventDefault();
    if (to !== undefined) rows[to]?.focus();
    else if (String(stage) !== row.getAttribute("aria-expanded")) fold(row);
  });
}
