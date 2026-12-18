// The task board of one conversation and what opens from it (91-2T; specimens on the component board, 「工作台骨架」). The board
// says how far the work has got and nothing else: one line for a task, words and a single column of marks. Read from the top it
// is the progress, so there is no total above it, no result, no next step and no button on it. What a task did, what it is doing
// and what can be done to it are on its own record, which opens in a tab of the same conversation with its path at the top left.
// Every word is the caller's. A framed plugin that draws these declares `ui.style_features: ["task-board"]` for their rules.
import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { icon } from "./icon.js";
import { type PluginIconName } from "./icon-names.js";

/**
 * Where a task stands, as facts the host can observe. `queued` has no mark: what has not started is only quiet words.
 * `checking` is an outcome nobody knows yet (the connection dropped while it was sending); it is checked, never run again.
 */
export type TaskLineState = "done" | "running" | "waiting" | "failed" | "held" | "checking" | "skipped" | "queued";

/** Who holds a task. Only a person's or a role's mark has a colour; `tone` is one of the palette's hues. */
export type TaskWorker = { icon: PluginIconName; tone?: "ink" | "purple" | "mint" | "blue" | "pink" | "orange" };

export type TaskLine = {
  id: string;
  name: string;
  state: TaskLineState;
  /** The state in words, for a screen reader: “在办”, “等你”. */
  stateLabel: string;
  worker?: TaskWorker;
  /** One short fact at the line's end: how long it has run, “11/18”, “等你”. A task at rest needs none. */
  note?: string;
  /** A stage of a long job: its name heads its tasks while one of them is under way. */
  phase?: boolean;
  /** Its record is the one open now. */
  current?: boolean;
  /** Whether the line opens something. What has not started opens nothing, so it is not a button. */
  opens?: boolean;
  children?: readonly TaskLine[];
  attrs?: Record<string, AttrValue>;
};

const MOVING: ReadonlySet<TaskLineState> = new Set(["running", "waiting", "failed", "held", "checking"]);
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
 * a tick, an amber dot for the person, a cross, a still ring. `still` is for a task whose own part is what is turning.
 */
export function renderTaskMark(options: { state: TaskLineState; label: string; worker?: TaskWorker; still?: boolean; plain?: boolean }): string {
  const { state, worker } = options, held = state === "running" || state === "held";
  const glyph = state === "done" ? icon("check") : state === "failed" ? icon("x") : held && worker && !options.plain ? icon(worker.icon) : "";
  return `<span class="mw-task-mark" data-state="${state}"${worker?.tone ? ` data-tone="${worker.tone}"` : ""}${options.still ? " data-still" : ""} role="img" aria-label="${escapeHtml(options.label)}">${glyph}</span>`;
}

function renderLine(line: TaskLine, depth: number): string {
  const children = line.children ?? [], inner = children.some(taskIsLive), headed = Boolean(line.phase && inner);
  const mark = headed ? "" : renderTaskMark({ state: line.state, label: line.stateLabel, ...(line.worker ? { worker: line.worker } : {}), still: inner });
  const note = line.note && !(inner && !line.phase && line.state === "running") ? `<span class="mw-task-line__note mw-num">${escapeHtml(line.note)}</span>` : "";
  const attrs = renderAttrs({ "data-task": line.id, "data-state": line.state, "data-stage": line.phase, "data-phase": headed, style: depth ? `--depth:${depth}` : undefined, title: line.name, ...line.attrs });
  const body = `${mark}<span class="mw-task-line__name">${escapeHtml(line.name)}</span>${note}`;
  const row = line.opens ? `<button type="button" class="mw-task-line"${line.current ? ' aria-current="true"' : ""}${attrs}>${body}</button>` : `<div class="mw-task-line"${attrs}>${body}</div>`;
  // A stage that heads its own tasks keeps them on its axis; any other parent indents what it holds.
  return row + children.map(child => renderLine(child, headed ? depth : depth + 1)).join("");
}

/**
 * The board. `notice` is one quiet line above it (“断线了，这是 14:32 的样子”) and `offline` stills every mark under it. A board
 * that could not be read is not an empty one: give `failure` with a way to read it again.
 */
export function renderTaskBoard(options: { label: string; lines: readonly TaskLine[]; notice?: string; offline?: boolean; failure?: { text: string; action: string }; className?: string; attrs?: Record<string, AttrValue> }): string {
  const body = options.failure
    ? `<p class="mw-tasks__notice" role="status">${escapeHtml(options.failure.text)}</p><div>${options.failure.action}</div>`
    : `${options.notice ? `<p class="mw-tasks__notice" role="status">${escapeHtml(options.notice)}</p>` : ""}${options.lines.map(line => renderLine(line, 0)).join("")}`;
  return `<div class="${cx("mw-tasks", options.className)}" data-slot="task-board" role="group" aria-label="${escapeHtml(options.label)}"${options.offline ? " data-offline" : ""}${renderAttrs(options.attrs)}>${body}</div>`;
}

/** Where the board has no room beside the conversation: one line at its end that says what is under way and opens the board. */
export function renderTaskGlance(options: { name: string; more?: string; state?: TaskLineState; stateLabel: string; worker?: TaskWorker; attrs?: Record<string, AttrValue> }): string {
  return `<button type="button" class="mw-task-glance"${renderAttrs(options.attrs)}>${renderTaskMark({ state: options.state ?? "running", label: options.stateLabel, ...(options.worker ? { worker: options.worker } : {}) })}<span>${escapeHtml(options.name)}</span>${options.more ? `<small>${escapeHtml(options.more)}</small>` : ""}${icon("chevron-right")}</button>`;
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
