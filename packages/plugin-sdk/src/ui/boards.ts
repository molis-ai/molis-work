import { type AttrValue, cx, escapeHtml, renderAttrs, type PluginIconName } from "./html.js";
import { icon, renderButton, renderStateRing, type StateRingState } from "./state-ring.js";
import type { UiBoardFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { renderMenuItem } from "./feedback.js";
import { renderBoardSaid, renderStepChange, renderStepWords, saidUnder, type BoardHand } from "./board-hand.js";

/**
 * Where a task stands, as facts the host can observe. `queued` has no mark: what has not started is only quiet words.
 * `checking` is an outcome nobody knows yet (the connection dropped while it was sending); it is checked, never run again.
 * `unknown` is a session of another tool that cannot say whether it is running.
 */
export type TaskLineState = "done" | "running" | "waiting" | "failed" | "held" | "checking" | "skipped" | "queued" | "unknown";

/** Who holds a task. Only a person's or a role's mark has a colour; `tone` is one of the palette's hues. */
export type TaskWorker = { icon: PluginIconName; tone?: "ink" | "purple" | "mint" | "blue" | "pink" | "orange" };

export type TaskLine = {
  id: string;
  name: string;
  state: TaskLineState;
  /** The state in words, for a screen reader: “在办”, “等你”. */
  stateLabel: string;
  worker?: TaskWorker;
  /** The name of whoever it was given to, before that fact. None: whoever has the board does it. A running one then says the name alone, not how long. */
  by?: string;
  /** One short fact at the line's end: how long it has run, “11/18”, “等你”. A task at rest needs none. */
  note?: string;
  /** A stage of a long job: its name heads its tasks while one of them is under way. */
  phase?: boolean;
  /** Its record is the one open now. */
  current?: boolean;
  /** It waits for something that comes about without anybody at work on it: a still clock stands where the arc would turn. */
  awaits?: boolean;
  /** Whether the line opens something. What has not started opens nothing, so it is not a button. */
  opens?: boolean;
  /** What opens in place, drawn right under the line and as far in as it is (`board-hand.ts`). */
  below?: (depth: number) => string;
  /** Already drawn: what stands where the name stood while the line is written in (`renderStepWords`). The line is then no button. */
  words?: string;
  children?: readonly TaskLine[];
  attrs?: Record<string, AttrValue>;
};

const MOVING: ReadonlySet<TaskLineState> = /* @__PURE__ */ new Set(["running", "waiting", "failed", "held", "checking", "unknown"]);

/** Whether a task, or anything under it, is under way or needs someone. */
export const taskIsLive = (line: TaskLine): boolean => MOVING.has(line.state) || (line.children ?? []).some(taskIsLive);

/**
 * What of a long job is worth showing: a part with something under way stays open, every other part is one line, and a run of
 * more than two finished tasks at the head of an open part becomes one line that says how many. `opened` holds what the person
 * opened or closed by hand. For a finished run use the folded row's own id (normally the stage id with `+`).
 */
export function foldTaskLines(lines: readonly TaskLine[], options: {
  opened?: Readonly<Record<string, boolean>>;
  /** Keep the path to the focused control and the open record when work completes. */
  focused?: string;
  finished: (count: number) => string;
  finishedLabel: string;
  finishedAttrs?: (id: string) => Record<string, AttrValue>;
  /** A folded stage may still have questions, failures or outcomes to check. */
  collapsed?: (line: TaskLine, children: readonly TaskLine[]) => TaskLine;
}): TaskLine[] {
  const opened = (id: string) => options.opened && Object.hasOwn(options.opened, id) ? options.opened[id] : undefined;
  // One suffix unavailable to *any* real id. Distinct parents then have
  // distinct completion rows, independent of order and of which ones are open.
  let suffix = "+";
  const reserve = (line: TaskLine) => {
    while (line.id.endsWith(suffix)) suffix += "+";
    line.children?.forEach(reserve);
  };
  lines.forEach(reserve);
  const reading = (line: TaskLine): boolean => line.id === options.focused || !!line.current || !!line.children?.some(reading);
  const group = (line: TaskLine): TaskLine => {
    const { children, ...own } = line;
    if (!children?.length) return own;
    if (!(opened(line.id) ?? (taskIsLive(line) || children.some(reading)))) return options.collapsed?.(own, children) ?? own;
    const first = children.findIndex(child => child.state !== "done" || taskIsLive(child) || reading(child));
    const run = first < 0 ? children.length : first, key = line.id + suffix;
    const fold = run > 2 && taskIsLive(line) && !opened(key);
    const head: TaskLine[] = fold ? [{ id: key, name: options.finished(run), state: "done", stateLabel: options.finishedLabel, opens: true, attrs: { "aria-expanded": "false", ...options.finishedAttrs?.(key) } }] : [];
    return { ...own, children: [...head, ...(fold ? children.slice(run) : children).map(group)] };
  };
  return lines.map(group);
}

/**
 * The one mark of a line. Under way it is whoever holds the task, with a turning arc around them; everything else is lighter:
 * a tick, an amber dot for the person, a cross, a still ring. `still` is for a task whose own part is what is turning, `awaits` for
 * one nobody is at work on until what it waits for is here: a clock.
 */
export function renderTaskMark(options: { state: TaskLineState; label: string; worker?: TaskWorker; still?: boolean; awaits?: boolean; plain?: boolean }): string {
  const { state, worker } = options, held = state === "running" || state === "held";
  const glyph = options.awaits ? icon("clock") : state === "done" ? icon("check") : state === "failed" ? icon("x") : held && worker && !options.plain ? icon(worker.icon) : "";
  return `<span class="mw-task-mark" data-state="${state}"${worker?.tone ? ` data-tone="${worker.tone}"` : ""}${options.still ? " data-still" : ""}${options.awaits ? " data-awaits" : ""} role="img" aria-label="${escapeHtml(options.label)}">${glyph}</span>`;
}

function renderLine(line: TaskLine, depth: number): string {
  const children = line.children ?? [], inner = children.some(taskIsLive), headed = Boolean(line.phase && inner);
  const mark = headed ? "" : renderTaskMark({ state: line.state, label: line.stateLabel, ...(line.worker ? { worker: line.worker } : {}), still: inner, ...(line.awaits ? { awaits: true } : {}) });
  const by = line.by ? `<span class="mw-task-line__by">${escapeHtml(line.by)}</span>` : "";
  const note = line.note && !((by || inner && !line.phase) && line.state === "running") ? `<span class="mw-task-line__note mw-num">${escapeHtml(line.note)}</span>` : "";
  const attrs = renderAttrs({ "data-task": line.id, "data-state": line.state, "data-stage": line.phase, "data-phase": headed, style: depth ? `--depth:${depth}` : undefined, title: line.words === undefined ? line.name : undefined, ...line.attrs });
  const more = line.attrs && "data-step-change" in line.attrs ? `<span class="mw-task-line__more">${icon("more")}</span>` : "";
  const body = `${mark}${line.words ?? `<span class="mw-task-line__name">${escapeHtml(line.name)}</span>`}${more}${by}${note}`;
  const row = line.opens && line.words === undefined ? `<button type="button" class="mw-task-line"${line.current ? ' aria-current="true"' : ""}${attrs}>${body}</button>` : `<div class="mw-task-line"${attrs}>${body}</div>`;
  // A stage that heads its own tasks keeps them on its axis; any other parent indents what it holds.
  return row + (line.below?.(depth) ?? "") + children.map(child => renderLine(child, headed ? depth : depth + 1)).join("");
}

/**
 * The board. `notice` is one quiet line above it (“断线了，这是 14:32 的样子”) and `offline` stills every mark under it. A board
 * that could not be read is not an empty one: give `failure` with a way to read it again.
 */
export function renderTaskBoard(options: { label: string; lines: readonly TaskLine[]; /** Already drawn, after the last line. */ foot?: string; notice?: string; offline?: boolean; failure?: { text: string; action: string }; className?: string; attrs?: Record<string, AttrValue> }): string {
  const body = options.failure
    ? `<p class="mw-tasks__notice" role="status">${escapeHtml(options.failure.text)}</p><div>${options.failure.action}</div>`
    : `${options.notice ? `<p class="mw-tasks__notice" role="status">${escapeHtml(options.notice)}</p>` : ""}${options.lines.map(line => renderLine(line, 0)).join("")}${options.foot ?? ""}`;
  return `<div class="${cx("mw-tasks", options.className)}" data-slot="task-board" role="group" aria-label="${escapeHtml(options.label)}"${options.offline ? " data-offline" : ""}${renderAttrs(options.attrs)}>${body}</div>`;
}

/** Where the board has no room beside the conversation: one line at its end that says what is under way and opens the board. */
export function renderTaskGlance(options: { name: string; more?: string; state?: TaskLineState; stateLabel: string; worker?: TaskWorker; awaits?: boolean; attrs?: Record<string, AttrValue> }): string {
  return `<button type="button" class="mw-task-glance"${renderAttrs(options.attrs)}>${renderTaskMark({ state: options.state ?? "running", label: options.stateLabel, ...(options.worker ? { worker: options.worker } : {}), ...(options.awaits ? { awaits: true } : {}) })}<span>${escapeHtml(options.name)}</span>${options.more ? `<small>${escapeHtml(options.more)}</small>` : ""}${icon("chevron-right")}</button>`;
}

export type RecordTab = { id: string; label: string; current?: boolean; attrs?: Record<string, AttrValue>; /** Present on a tab that can be closed. */ close?: { label: string; attrs?: Record<string, AttrValue> } };

/** The tabs in a conversation's own head: the conversation first, then each record opened from its board. */
export function renderRecordTabs(options: { label: string; tabs: readonly RecordTab[]; className?: string }): string {
  return `<div class="${cx("mw-record-tabs", options.className)}" role="tablist" aria-label="${escapeHtml(options.label)}">${options.tabs.map(tab =>
    `<span class="mw-record-tab"${tab.current ? " data-current" : ""} role="presentation"><button type="button" role="tab" aria-selected="${tab.current ? "true" : "false"}" data-record-tab="${escapeHtml(tab.id)}" title="${escapeHtml(tab.label)}"${renderAttrs(tab.attrs)}>${escapeHtml(tab.label)}</button>${tab.close ? `<button type="button" class="mw-record-tab__close" aria-label="${escapeHtml(tab.close.label)}"${renderAttrs(tab.close.attrs)}>${icon("x")}</button>` : ""}</span>`).join("")}</div>`;
}

/**
 * From the conversation down to the record that is open. A step with `attrs` goes back there; a stage has no record of its own, so
 * it is only words. Words may be cut short, so they still take keyboard focus: the shared tip shows the whole name there.
 */
export function renderRecordPath(options: { label: string; steps: ReadonlyArray<{ label: string; attrs?: Record<string, AttrValue> }>; fact?: string; actions?: string; className?: string }): string {
  const last = options.steps.length - 1;
  const steps = options.steps.map((step, at) => `<li>${at === last ? `<span aria-current="page" tabindex="0">${escapeHtml(step.label)}</span>` : step.attrs ? `<button type="button"${renderAttrs(step.attrs)}>${escapeHtml(step.label)}</button>` : `<span tabindex="0">${escapeHtml(step.label)}</span>`}</li>`).join("");
  return `<div class="${cx("mw-record-path", options.className)}"><nav aria-label="${escapeHtml(options.label)}"><ol>${steps}</ol></nav>${options.fact ? `<span class="mw-record-path__fact mw-num">${escapeHtml(options.fact)}</span>` : ""}${options.actions ?? ""}</div>`;
}

/** What a task has done so far and is doing now, inside its record. */
export function renderRecordSteps(steps: ReadonlyArray<{ text: string; state: TaskLineState; stateLabel: string }>): string {
  return `<ul class="mw-record-steps">${steps.map(step => `<li data-state="${step.state}">${renderTaskMark({ state: step.state, label: step.stateLabel, plain: true })}<span>${escapeHtml(step.text)}</span></li>`).join("")}</ul>`;
}

/** A command's record: what was run, what it printed, and where it stands. */
export function renderCommandRecord(options: { command: string; lines: ReadonlyArray<string | { text: string; tone: "error" }>; state: TaskLineState; stateLabel: string; summary: string; attrs?: Record<string, AttrValue> }): string {
  const lines = options.lines.map(line => typeof line === "string" ? `<span>${escapeHtml(line)}</span>` : `<span data-tone="${line.tone}">${escapeHtml(line.text)}</span>`).join("\n");
  return `<div class="mw-command-record"${renderAttrs(options.attrs)}><pre tabindex="0"><code><b>${escapeHtml(options.command)}</b>\n${lines}</code></pre><p>${renderTaskMark({ state: options.state, label: options.stateLabel, plain: true })}<span class="mw-num">${escapeHtml(options.summary)}</span></p></div>`;
}

export type ConversationBoardWords = {
  /** Each state in words. Beside a name only these are written: 等你、没成、停着、在核对、跳过、看不出在不在跑. */
  readonly states: Readonly<Record<AgentBoardTaskState, string>>;
  /** How long a task has run, short: “2 分”. */
  readonly elapsed: (ms: number) => string;
  /** How many messages came to a session of another tool that the person has not seen: “新增 2 条”. */
  readonly fresh: (count: number) => string;
};

const SPOKEN: ReadonlySet<AgentBoardTaskState> = /* @__PURE__ */ new Set(["waiting", "failed", "held", "checking", "skipped", "unknown"]);

/** Count only the leaves still present in this snapshot. A new attempt replaces
 * its predecessor. Neither a holder nor a receipt is another task. */
export function conversationTaskProgress(tasks: readonly AgentBoardTask[]) {
  const parents = new Set(tasks.map(task => task.parent));
  const leaves = tasks.filter(task => !parents.has(task.id));
  const counts: Record<AgentBoardTaskState, number> = {
    queued: 0, running: 0, waiting: 0, held: 0, checking: 0, failed: 0, skipped: 0, done: 0, unknown: 0,
  };
  for (const task of leaves) counts[task.state]++;
  return { counts, leaves, total: leaves.length - counts.skipped };
}

/**
 * The steps the AI added to its list in the very reply that first read these words: the round that read them, and their receipt's
 * `read_by`. Nothing else is said to come of them. The model works on while it reads, so what it changed in the same reply is as often as
 * not what it was already doing (120-3, measured).
 */
export const stepsAddedOn = (run_id: string | undefined, read_by: string | undefined, tasks: readonly AgentBoardTask[]): readonly AgentBoardTask[] =>
  run_id && read_by ? tasks.filter(({ added_in }) => added_in?.run_id === run_id && added_in.model_call_id === read_by) : [];

/**
 * The board's lines, in the board's order with each task under its parent. A part that nobody but this conversation holds is a
 * stage: while something in it is under way it says how many of its tasks are done out of those still to be done (a skipped
 * one is neither), and only there; one left standing with nothing open in it says so. A task under way says how long it has run; one that waits, failed, is held, is being
 * checked or was skipped says so in one word; any other says nothing. A task with no attempt has nothing to open, except one
 * that waits for the person, which leads to the question itself, and a session of another tool, which leads to that session. One the
 * person may change (`hand`) opens its changes in place, and one of those that was begun and stopped its record as well. `current` is the task whose record is open.
 */
export function conversationTaskLines(view: AgentConversationBoardView, options: {
  readonly words: ConversationBoardWords;
  readonly worker: (holder: AgentBoardHolder) => TaskWorker | undefined;
  readonly now: number;
  readonly current?: string;
  /** The person's hand, where the page takes changes: a step nobody has begun then opens its changes under it. */
  readonly hand?: BoardHand;
  /** The words a step was added on, said whole (「来自补充『…』」), where the page has them: with the step's name, and under it while it is open. */
  readonly source?: (task: AgentBoardTask) => string | undefined;
}): TaskLine[] {
  const below = new Map<string | undefined, AgentBoardTask[]>();
  const known = new Set(view.tasks.map(task => task.id));
  for (const task of view.tasks) {
    const parent = task.parent !== undefined && known.has(task.parent) ? task.parent : undefined;
    below.set(parent, [...below.get(parent) ?? [], task]);
  }
  const descendants = (id: string): AgentBoardTask[] => (below.get(id) ?? []).flatMap(child => [child, ...descendants(child.id)]);
  const under = options.hand && saidUnder(options.hand, view.tasks);
  const lineOf = (task: AgentBoardTask): TaskLine => {
    const children = (below.get(task.id) ?? []).map(lineOf), changes = Boolean(options.hand && task.changeable), open = changes && options.hand!.at === task.id, said = under === task.id;
    // A heading whose steps were all taken off is a step like any other: its own changes open, and it folds nothing.
    const stage = children.length > 0 && !changes && (!task.holder || (task.holder.kind === "session" && task.holder.relation === "self"));
    const worker = task.holder ? options.worker(task.holder) : undefined;
    let note: string | undefined;
    if (stage) {
      const { counts, total } = conversationTaskProgress(descendants(task.id));
      if (total && children.some(taskIsLive)) note = `${counts.done}/${total}`;
      else if (task.state === "held") note = options.words.states.held;
    } else if (task.holder?.kind === "external" && task.holder.new_count) note = options.words.fresh(task.holder.new_count);
    else if (task.state === "running" && task.started_at_ms !== undefined) note = options.words.elapsed(Math.max(0, options.now - task.started_at_ms));
    else if (SPOKEN.has(task.state)) note = options.words.states[task.state];
    const source = options.source?.(task), current = task.id === options.current;
    const beneath = (depth: number) => (source && (open || current) ? `<button type="button" class="mw-task-source" data-task="${escapeHtml(task.id)}/source" data-task-source="${escapeHtml(task.id)}"${depth ? ` style="--depth:${depth}"` : ""} title="${escapeHtml(source)}"><span>${escapeHtml(source)}</span></button>` : "")
      + (open ? renderStepChange(task, view.tasks, depth, options.hand!) : "") + (said ? renderBoardSaid(options.hand!, view.tasks, depth) : "");
    // An open step is written in its own line: the line names the step its field belongs to and is nothing to press.
    const attrs = { ...(open ? { "data-step": task.id } : changes ? { "data-step-change": task.attempt || task.returned_by ? "also" : "", "aria-expanded": "false" } : {}), ...(source && !open ? { title: `${task.title}\n${source}` } : {}) };
    return {
      id: task.id, name: task.title, state: task.state, stateLabel: options.words.states[task.state],
      ...(worker ? { worker } : {}), ...(task.holder?.kind === "external" && task.holder.tool ? { by: task.holder.tool } : {}), ...(note ? { note } : {}), ...(stage ? { phase: true } : {}),
      ...(current ? { current: true } : {}), ...(open ? { words: renderStepWords(task, options.hand!.words) } : {}),
      ...(Object.keys(attrs).length ? { attrs } : {}), ...(open || said || current && source ? { below: beneath } : {}),
      opens: changes || !stage && (task.attempt !== undefined || task.returned_by !== undefined || task.state === "waiting" || task.holder?.kind === "external" || task.holder?.kind === "job" && task.holder.open !== undefined),
      ...(children.length ? { children } : {}),
    };
  };
  return (below.get(undefined) ?? []).map(lineOf);
}

/**
 * Where following a board stands. `loading`: nothing read yet. `board`: the board as last read; with `offline` the connection
 * dropped at that time and is being made again, so nothing on it should be acted on. `unreadable`: the board could not be read
 * (the work goes on); `view` is what was last read, if anything, and `readAgain` reads it again.
 */
export type ConversationBoardState =
  | { readonly kind: "loading" }
  | { readonly kind: "board"; readonly view: AgentConversationBoardView; readonly at: number; readonly offline?: true }
  | { readonly kind: "unreadable"; readonly view?: AgentConversationBoardView; readonly at?: number };

/**
 * Follow one conversation's board until `stop`. A dropped connection is made again by itself, sooner at first and then less
 * often; a board read again resets that. Every change of state is painted, and nothing after `stop`.
 */
export function followConversationBoard(boards: UiBoardFollower, session: { readonly runtime_id: string; readonly session_id: string },
  paint: (state: ConversationBoardState) => void, options: { readonly now?: () => number; readonly retryMs?: (attempt: number) => number } = {}) {
  const now = options.now ?? Date.now, retryMs = options.retryMs ?? (attempt => Math.min(30_000, 1_000 * 2 ** attempt));
  let last: { view: AgentConversationBoardView; at: number } | undefined, attempt = 0, stopped = false;
  let unfollow: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const show = (state: ConversationBoardState) => { if (!stopped) paint(state); };
  // Retire a connection before disposing it. Some transports can still deliver
  // a queued read or a final close synchronously while unsubscribing.
  let generation = 0;
  const follow = () => {
    const mine = ++generation, active = () => !stopped && generation === mine;
    unfollow?.();
    clearTimeout(timer);
    unfollow = boards.follow(session,
      view => { if (active()) { attempt = 0; last = { view, at: now() }; show({ kind: "board", ...last }); } },
      () => { if (active()) show({ kind: "unreadable", ...last }); },
      () => {
        if (!active()) return;
        generation++;
        show(last ? { kind: "board", ...last, offline: true } : { kind: "loading" });
        if (!stopped && generation === mine + 1) timer = setTimeout(follow, retryMs(attempt++));
      });
  };
  show({ kind: "loading" });
  follow();
  return {
    readAgain() { if (!stopped) { attempt = 0; follow(); } },
    stop() { stopped = true; clearTimeout(timer); unfollow?.(); },
  };
}

export type ListDetailStageOptions = {
  /** The accessible name of the list side. */
  label: string;
  list: string;
  detail: string;
  /** `focus` (default): one thing a page, the list is the page until an item is opened. `split`: list and item side by side. */
  mode?: "focus" | "split";
  /** The list side's width when it stands beside the item: 240px, or 280px for rows that carry a summary. */
  listWidth?: "standard" | "wide";
  /** Which side a narrow stage (and a `focus` stage) shows. */
  view?: "list" | "detail";
  /** `focus` only: the list is opened beside the item (wide stages only). */
  listOpen?: boolean;
  /** `split` only: the list is folded away. */
  collapsed?: boolean;
  className?: string;
  attrs?: Record<string, AttrValue>;
};

/**
 * The container a list and its open item share. It answers to its own width (960px and wider: side by side; 680–959px: a
 * narrower list; under 680px: one side at a time), so it lays out the same in a pane, a split pane and a side panel.
 * A plugin that draws it, or the selection bar, declares `ui.style_features: ["list-stage"]` for their rules.
 */
export function renderListDetailStage(options: ListDetailStageOptions): string {
  const mode = options.mode ?? "focus";
  return `<div class="${cx("mw-stage-list-detail", options.className)}" data-stage-list-detail data-detail-mode="${mode}" data-stage-view="${options.view ?? "list"}"${
    options.listWidth === "wide" ? ' data-list-width="wide"' : ""}${mode === "focus" && options.listOpen ? " data-list-open" : ""}${
    mode === "split" && options.collapsed ? " data-list-collapsed" : ""}${renderAttrs(options.attrs)}>
    <nav class="mw-stage-list-detail__list" aria-label="${escapeHtml(options.label)}">${options.list}</nav>
    <div class="mw-stage-list-detail__detail">${options.detail}</div>
  </div>`;
}

/**
 * The one-line bar at the head of an open item: the way back (drawn only when the list is not beside the item), the title,
 * then the actions. Give it at most one primary and one secondary action; everything else goes in a "more" menu.
 */
export function renderStageDetailBar(options: {
  title: string;
  backLabel: string;
  /** The buttons after the title, already drawn. */
  actions?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const back = escapeHtml(options.backLabel);
  return `<header class="${cx("plugin-stage-detail-bar", options.className)}"${renderAttrs(options.attrs)}><button class="plugin-stage-back" type="button" data-stage-back aria-label="${back}" title="${back}">${icon("chevron-right")}</button><h1>${escapeHtml(options.title)}</h1>${options.actions ?? ""}</header>`;
}

/**
 * What a multi-select list shows while rows are selected: how many (one translated sentence), what can be done to them all,
 * and the way out. Draw it `hidden` with nothing selected; it stays at the foot of the list it belongs to. Its rules come with
 * the `list-stage` style feature.
 */
export function renderSelectionBar(options: {
  /** The whole sentence, for example "已选 3 项". */
  count: string;
  /** The buttons that act on the selection, already drawn; in a 240px list give icon buttons. */
  actions: string;
  clearLabel: string;
  /** The accessible name of the bar. */
  label: string;
  hidden?: boolean;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<div class="mw-selection-bar" role="toolbar" aria-label="${escapeHtml(options.label)}" data-selection-bar${options.hidden ? " hidden" : ""}${renderAttrs(options.attrs)}>
    <span class="mw-selection-bar__count" data-selection-count aria-live="polite">${escapeHtml(options.count)}</span>
    <span class="mw-selection-bar__actions">${options.actions}</span>
    <span class="mw-selection-bar__clear">${renderButton({ label: options.clearLabel, icon: "x", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-selection-clear": "" } })}</span>
  </div>`;
}

/** One Skill a round used, as `SkillPick` (contracts `services/skills`) has it: the exact reference, its name, and who chose it. */
export interface SkillLinePick {
  ref: unknown;
  name: string;
  picked: "named" | "auto";
}

/** The line's own words, in the page's language: the page passes its texts, the line holds none. */
export interface SkillLineWords {
  /** Before the Skills: 「用了」. */
  used: string;
  /** After a Skill's name: 「自动选的」 and 「你点名的」. */
  auto: string;
  named: string;
  /** When the round used none: 「这一轮没用技能」, and the button to choose one for another round: 「选一个」. */
  none: string;
  choose: string;
}

/**
 * The Skills one round used, one line above its reply (specs/prologue-strategies/skill.md SKL-11): each Skill a button with its name
 * and who chose it; a round that used none says so and offers to choose one. The buttons carry `data-skill-pick` (the Skill's place
 * in `picks`, empty on 「选一个」) and the line `data-skill-round` (the page's own mark for the round); the page opens the shell's
 * 「依据」 panel from them (`molis:skill-pick-open`) and never draws that panel itself. Markup only: no words, no behaviour.
 */
export function renderSkillLine(options: { picks: readonly SkillLinePick[]; round: string; words: SkillLineWords; className?: string }): string {
  const { picks, words } = options;
  const open = (label: string, index: string, variant: "secondary" | "ghost") => renderButton({ label, variant, size: "sm", icon: "zap",
    attrs: { "data-skill-pick": index, "aria-haspopup": "dialog", "aria-expanded": "false" } });
  const body = picks.length
    ? `<span>${escapeHtml(words.used)}</span>` + picks.map((pick, index) => open(`${pick.name} · ${pick.picked === "auto" ? words.auto : words.named}`, String(index), "secondary")).join("")
    : `<span>${escapeHtml(words.none)}</span>` + open(words.choose, "", "ghost");
  return `<div class="${cx("mw-skill-line", options.className)}" data-slot="skill-line" data-skill-round="${escapeHtml(options.round)}" data-skill-picks="${escapeHtml(JSON.stringify(picks))}">${body}</div>`;
}

/** One thing the person can do from the 「依据」 panel: its words, and the id the panel's owner hears when it is pressed. */
export interface SkillWhyAction {
  id: string;
  label: string;
  detail?: string;
}

/**
 * The inside of the 「依据」 panel of one Skill a round used (SKL-11): its name, why it was used, the facts to judge that by, then
 * what the person can do — in groups (「这一轮」, 「以后」, or the other Skills to use instead). The shell owns the panel and its
 * behaviour (apps/workbench `browser/skill-picks.ts`); this is its markup, so the component board shows the same thing. Each action is
 * a menu item with `data-skill-why-action="<id>"`.
 */
export function renderSkillWhy(options: { title?: string; reason?: string; facts?: ReadonlyArray<readonly [label: string, text: string]>; note?: string;
  groups: ReadonlyArray<{ label?: string; actions: readonly SkillWhyAction[]; empty?: string }> }): string {
  const action = (item: SkillWhyAction) => renderMenuItem({ label: item.label, ...(item.detail ? { description: item.detail, id: "skill-why-" + item.id } : {}), attrs: { "data-skill-why-action": item.id } });
  return (options.title ? `<h4>${escapeHtml(options.title)}</h4>` : "")
    + (options.reason ? `<p class="mw-skill-why__reason">${escapeHtml(options.reason)}</p>` : "")
    + (options.facts?.length ? `<dl class="mw-skill-why__facts">${options.facts.map(([label, text]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(text)}</dd>`).join("")}</dl>` : "")
    + (options.note ? `<p class="mw-skill-why__empty">${escapeHtml(options.note)}</p>` : "")
    + options.groups.map(group => `<div class="mw-skill-why__group" role="menu"${group.label ? ` aria-label="${escapeHtml(group.label)}"` : ""}>`
      + (group.label ? `<p class="mw-skill-why__label">${escapeHtml(group.label)}</p>` : "") + group.actions.map(action).join("")
      + (!group.actions.length && group.empty ? `<p class="mw-skill-why__empty">${escapeHtml(group.empty)}</p>` : "") + `</div>`).join("");
}

/**
 * Where a layer of a "falls back to the layer above" setting stands: the one in use (`on`), one that is set but not in use (`under`:
 * covered by a nearer layer, or passed over when the setting falls past it to a farther one), an empty slot (`empty`) and a layer
 * that is set but switched off (`off`, struck through).
 */
export type MwSourceLayerState = "on" | "under" | "empty" | "off";

/** One layer of a source ladder: its name, the value it holds (or what it says when empty) and where it stands. */
export interface MwSourceLayer {
  readonly name: string;
  /**
   * What the layer holds, in words. Only the layer in use is announced as current; an empty or switched-off layer is drawn as such
   * but not announced, so its value must say it ("Not set", "… (turned off)").
   */
  readonly value: string;
  readonly state: MwSourceLayerState;
}

/**
 * The source ladder (docs/design/role-scope/README.md「组件板新增」): where a setting's value comes from, the layers from nearest
 * to farthest; the one in use is lifted, the ones it covers stay readable but quiet, empty layers are dashed slots and a switched-off
 * one is struck through. Any setting that falls back to a wider layer (roles, memory, runtimes, models) draws it the same way.
 * Each layer is a keyboard stop, so a name or value cut short can be read whole in the tooltip from the keyboard too (VUX-05).
 */
export function renderSourceLadder(options: { label: string; layers: readonly MwSourceLayer[]; className?: string; attrs?: Record<string, AttrValue> }): string {
  const items = options.layers.map(layer => `<li class="mw-source-ladder__layer is-${layer.state}" tabindex="0"${layer.state === "on" ? ' aria-current="true"' : ""}><span class="mw-source-ladder__name">${escapeHtml(layer.name)}</span><span class="mw-source-ladder__value">${escapeHtml(layer.value)}</span></li>`).join("");
  return `<ol class="${cx("mw-source-ladder", options.className)}" data-slot="source-ladder" aria-label="${escapeHtml(options.label)}"${renderAttrs(options.attrs)}>${items}</ol>`;
}

/** The selected B58 float's shared parts. Task facts, precise execution references and permissions belong to the source. */
export type MwSubtaskContent = { readonly text: string } | { readonly html: string };

export interface MwSubtaskLink { readonly target: string; readonly title: string; readonly unread?: boolean }

export interface MwSubtaskAction {
  readonly id: string;
  /** Opaque owner reference to this operation; never inferred from its label or the selected task. */
  readonly ref: string;
  readonly label: string;
  readonly title?: string;
  readonly disabled?: string;
  /** Owner proved this operation independent of the retained unknown request; it still checks original authority. */
  readonly pendingSafe?: boolean;
}

export interface MwSubtaskMessage {
  /** Stable identity from the owner's original history, including its attempt where needed. */
  readonly id: string;
  readonly role: "user" | "assistant" | "notice";
  readonly name?: string;
  /** Plain text by default; the HTML variant must already be sanitized by its trusted owner. Never raw model HTML. */
  readonly content: MwSubtaskContent;
  readonly receipt?: string;
}

export interface MwSubtaskDetail {
  readonly id: string;
  /** Omit for an inline card that already names itself. Titled details are collapsible. */
  readonly title?: string;
  /** Plain text or owner-sanitized rich text. Questions and approvals remain the owner's separate actions. */
  readonly content: MwSubtaskContent;
  readonly actions?: readonly MwSubtaskAction[];
  readonly expanded?: boolean;
}

export interface MwSubtaskConversationView {
  /** Stable logical key for navigation and drafts, not a write authority. */
  readonly target: string;
  /** Exact execution reference / expected generation, opaque to the component. The owner rejects stale writes. */
  readonly binding: string;
  readonly title: string;
  /** Whose sub-task it is. Absent for a conversation of its own: there is nothing above it to go back to. */
  readonly parent?: MwSubtaskLink;
  readonly status: { readonly state: StateRingState; readonly label: string };
  readonly summary?: string;
  readonly messages: readonly MwSubtaskMessage[];
  readonly details?: readonly MwSubtaskDetail[];
  readonly children?: readonly MwSubtaskLink[];
  readonly actions?: readonly MwSubtaskAction[];
  readonly running: boolean;
  /** Owner's reason sending is unavailable; does not hide accessible history. */
  readonly inputUnavailable?: string;
  /** Unresolved original request restored from its owner. A check reports that original outcome, not just that the query ran. */
  readonly pending?: { readonly blocking?: boolean; readonly kind: "input" | "action"; readonly requestId: string; readonly message: string; readonly check: MwSubtaskAction };
}

export interface MwSubtaskConversationLabels {
  readonly back: string;
  readonly close: string;
  readonly loading: string;
  readonly readFailed: string;
  readonly retry: string;
  readonly latest: string;
  readonly messages: string;
  readonly children: string;
  readonly unread: string;
  readonly working: string;
  readonly actionFailed: string;
  readonly unknown: string;
  readonly check: string;
}

export function subtaskAction(action: MwSubtaskAction): string {
  return renderButton({ label: action.label, variant: "secondary", size: "sm", disabled: Boolean(action.disabled),
    attrs: { "data-subtask-action": action.id, "data-subtask-action-ref": action.ref, title: action.disabled ?? action.title } });
}

export function subtaskHeader(view: MwSubtaskConversationView | undefined, labels: MwSubtaskConversationLabels): string {
  return (view && !view.parent ? "" : renderButton({ label: labels.back, icon: "chevron-left", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-subtask-back": true } }))
    + `<strong title="${escapeHtml(view?.title ?? labels.loading)}">${escapeHtml(view?.title ?? labels.loading)}</strong>`
    + renderButton({ label: labels.close, icon: "x", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-subtask-close": true } });
}

export function subtaskContext(view: MwSubtaskConversationView): string {
  return (view.parent ? `<span class="mw-subtask__parent">${renderButton({ label: view.parent.title, variant: "link", size: "sm", attrs: { "data-subtask-back": true, title: view.parent.title } })}</span>` : "")
    + `<span class="mw-subtask__controls">${(view.actions ?? []).map(subtaskAction).join("")}</span>`;
}

export function subtaskIntroduction(view: MwSubtaskConversationView): string {
  return `<h3>${escapeHtml(view.title)}</h3>${view.summary ? `<p>${escapeHtml(view.summary)}</p>` : ""}`
    + `<span class="mw-subtask__state">${renderStateRing({ state: view.status.state, label: view.status.label })}<span>${escapeHtml(view.status.label)}</span></span>`;
}

function body(content: MwSubtaskContent): string {
  return "text" in content ? `<p class="mw-subtask__plain">${escapeHtml(content.text)}</p>` : content.html;
}

export function subtaskMessage(message: MwSubtaskMessage): string {
  return `${message.name ? `<div class="mw-subtask__who">${escapeHtml(message.name)}</div>` : ""}<div class="mw-subtask__words" translate="no">${body(message.content)}</div>`
    + `${message.receipt ? `<p class="mw-subtask__receipt">${escapeHtml(message.receipt)}</p>` : ""}`;
}

export function subtaskDetails(view: MwSubtaskConversationView): string {
  return (view.details ?? []).map(detail => {
    const attrs = `class="mw-subtask__detail" data-subtask-detail="${escapeHtml(detail.id)}"`;
    const card = `<div class="mw-subtask__detail-body" translate="no">${body(detail.content)}</div>`
      + `<div class="mw-subtask__answers">${(detail.actions ?? []).map(subtaskAction).join("")}</div>`;
    return detail.title === undefined ? `<div ${attrs}>${card}</div>`
      : `<details ${attrs}${detail.expanded ? " open" : ""}><summary>${escapeHtml(detail.title)}</summary>${card}</details>`;
  }).join("");
}

export function subtaskChildren(view: MwSubtaskConversationView, labels: MwSubtaskConversationLabels): string {
  if (!view.children?.length) return "";
  return `<p>${escapeHtml(labels.children)}</p>${view.children.map(child => `<div class="mw-subtask__child">${renderButton({ label: child.title, variant: "ghost", size: "sm", icon: "chevron-right",
    attrs: { "data-subtask-open": child.target, title: child.title, ...(child.unread ? { "aria-description": labels.unread } : {}) } })}${child.unread ? renderStateRing({ state: "unread", label: labels.unread }) : ""}</div>`).join("")}`;
}

/** The inside of the existing task float. The caller owns the float and its position; the conversation in front is not touched. */
export function renderSubtaskConversation(options: { readonly labels: MwSubtaskConversationLabels; readonly view?: MwSubtaskConversationView; readonly composerHtml?: string }): string {
  const { labels, view } = options;
  return `<section class="mw-subtask" aria-label="${escapeHtml(view?.title ?? labels.messages)}">`
    + `<header class="mw-subtask__head" data-subtask-head>${subtaskHeader(view, labels)}</header>`
    + `<div class="mw-subtask__context" data-subtask-context>${view ? subtaskContext(view) : ""}</div>`
    + `<div class="mw-subtask__feedback" data-subtask-feedback role="status"></div>`
    + `<div class="mw-subtask__thread" data-subtask-thread tabindex="0" role="region" aria-label="${escapeHtml(labels.messages)}">`
    + `<div class="mw-subtask__intro" data-subtask-intro>${view ? subtaskIntroduction(view) : `<p>${escapeHtml(labels.loading)}</p>`}</div>`
    + `<div class="mw-subtask__messages" data-subtask-messages>${view?.messages.map(message => `<article class="mw-subtask__message" data-subtask-message="${escapeHtml(message.id)}" data-role="${message.role}">${subtaskMessage(message)}</article>`).join("") ?? ""}</div>`
    + `<div data-subtask-details>${view ? subtaskDetails(view) : ""}</div><div class="mw-subtask__children" data-subtask-children>${view ? subtaskChildren(view, labels) : ""}</div></div>`
    + `<div class="mw-subtask__latest" data-subtask-latest hidden>${renderButton({ label: labels.latest, variant: "ghost", size: "sm", icon: "chevron-down", attrs: { "data-subtask-follow": true } })}</div>`
    + `<div class="mw-subtask__composer" data-subtask-composer>${options.composerHtml ?? ""}</div></section>`;
}
