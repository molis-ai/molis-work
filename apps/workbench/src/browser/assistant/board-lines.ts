import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  conversationTaskLines, conversationTaskProgress, foldTaskLines, renderButton, renderTaskBoard, renderTaskGlance,
  renderTaskMark, type ConversationBoardState, type TaskLine, type TaskWorker,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Host, ReadText, Session, View } from "./types.js";

export type Child = [work: string, parent?: string, subagent?: string];

/** Name, title and position are deliberately absent from all joins. A delegated
 * work can have several steps. Only its current step may accept new input. */
export function childOf(task: AgentBoardTask, view: View): Child | undefined {
  const who = task.holder;
  if (who?.kind !== "session" || task.attempt && task.attempt.session_id !== who.session_id) return;
  const previous = who.relation === "subtask" ? who : task.returned_by;
  if (previous) {
    const child = view.sdk_subtasks?.children?.find(one => one.subagent_id === previous.subagent_id && one.child_run?.session_id === previous.session_id);
    if (child) return [view.work.work_id, child.parent_run.run_id, child.subagent_id];
  }
  if (who.relation === "conversation") {
    const work = view.delegated?.find(one => one.steps?.some(step => step.task_id === task.id && step.session_id === who.session_id));
    if (work) return [work.work_id];
  }
}

export function represented({ board, view }: Session, ...child: Child) {
  if (!view) return false;
  const key = JSON.stringify(child);
  return boardOf(board)?.tasks.some(task => JSON.stringify(childOf(task, view)) === key) ?? false;
}

export function childTitle([work, parent, id]: Child, view: View | null) {
  if (id) {
    const child = view?.work.work_id === work && view.sdk_subtasks?.children?.find(one => one.subagent_id === id && one.parent_run.run_id === parent);
    return child && (child.role_name || child.role_id);
  }
  return view?.delegated?.find(child => child.work_id === work)?.title;
}

const worker = (holder: AgentBoardHolder): TaskWorker => {
  if (holder.kind === "person") return { icon: "user", tone: "blue" };
  if (holder.kind === "role") return { icon: "user", tone: "purple" };
  if (holder.relation === "self") return { icon: "sparkles" };
  return holder.relation === "subtask" ? { icon: "user", tone: "purple" } : { icon: "workflow" };
};

const alerts: readonly AgentBoardTaskState[] = ["waiting", "failed", "checking", "held"];
const states: readonly AgentBoardTaskState[] = [...alerts, "running", "queued", "done", "skipped"];
export const boardWords = (say: ReadText) => ({
  states: {
    waiting: say("workbench.assistant-board.waiting"), failed: say("workbench.assistant-board.failed"),
    checking: say("workbench.assistant-board.checking"), held: say("workbench.assistant-board.held"),
    running: say("workbench.assistant-board.running"), queued: say("workbench.assistant-board.queued"),
    done: say("workbench.assistant-board.done"), skipped: say("workbench.assistant-board.skipped"),
  },
  elapsed(ms: number) {
    const seconds = Math.floor(ms / 1000), minutes = Math.floor(seconds / 60);
    if (minutes >= 60) return say("workbench.assistant-board.hours", { n: Math.floor(minutes / 60) });
    if (minutes) return say("workbench.assistant-board.minutes", { n: minutes });
    return say("workbench.assistant-board.seconds", { n: seconds });
  },
});

export const boardOf = (state?: ConversationBoardState) => state && state.kind !== "loading" ? state.view : undefined;
export const verified = (state?: ConversationBoardState) => state?.kind === "board" && !state.offline;
const walk = (lines: readonly TaskLine[]): TaskLine[] => lines.flatMap(line => [line, ...walk(line.children ?? [])]);

/** Only fold preferences live here. All numbers, operations and marks are
 * recalculated together from the same version, including during reconnects. */
export function presentBoard(state: Exclude<ConversationBoardState, { kind: "loading" }>, view: View, say: ReadText, host: Host,
  opened: ReadonlyMap<string, boolean>, current?: string, focused?: string) {
  const offline = !verified(state), label = say("workbench.assistant-board.tasks");
  const last = state.at === undefined ? "" : globalThis.format.date(new Date(state.at).toISOString(), "time");
  const failure = state.kind === "unreadable" ? say("workbench.assistant-board.unreadable") : "";
  const notice = failure ? [failure, ...(last ? [say("workbench.assistant-board.pending", { time: last })] : [])].join(" ")
    : offline ? say("workbench.assistant-board.offline", { time: last }) : "";
  const retry = failure ? renderButton({ label: say("workbench.assistant-board.retry"), size: "sm", variant: "link", attrs: { "data-board-retry": true } }) : "";
  const tasks = state.view?.tasks ?? [];
  const words = boardWords(say), now = offline ? state.at ?? 0 : Date.now();
  const raw = state.view ? conversationTaskLines(state.view, { words, worker, now, current }) : [];
  const models = new Map(tasks.map(task => [task.id, task]));
  const expansion = new Map(opened);
  for (const line of walk(raw)) {
    const task = models.get(line.id)!, who = task.holder, child = childOf(task, view);
    const name = child && childTitle(child, view) || (who?.kind === "session" && (who.relation === "self"
      ? view.work.character?.title || say("workbench.common.assistant") : who.relation === "subtask" ? who.title : who.plugin_id && host.pluginTitle?.(who.plugin_id)));
    if (name && name !== line.name) line.attrs = { title: say("workbench.assistant-board.owner", { task: line.name, who: name }) };
    if (line.children?.length && (line.phase || !line.opens)) {
      line.opens = true;
      line.attrs = { ...line.attrs, "data-board-group": "", "aria-expanded": "true" };
    } else {
      // A task that opens its own record has no separate disclosure control.
      if (line.children?.length) expansion.set(line.id, true);
      if (offline) line.opens = false;
      else if (child) line.opens = true;
    }
  }
  const lines = foldTaskLines(raw, {
    opened: Object.fromEntries(expansion), focused, finished: n => say("workbench.assistant-board.finished", { n }),
    finishedLabel: words.states.done, finishedAttrs: () => ({ "data-board-group": "" }),
    collapsed(line, children) {
      line.attrs = { ...line.attrs, "aria-expanded": "false" };
      const inside = walk(children);
      const flags = alerts.filter(flag => inside.some(row => row.state === flag));
      if (!flags.length) return line;
      const request = !offline && inside.find(row => row.state === "waiting" && row.opens);
      const note = globalThis.format.list.text(flags.map(flag => words.states[flag]));
      return { ...line, note, attrs: { ...line.attrs, "data-alert": flags[0], ...(request ? { "data-request-task": request.id } : {}) } };
    },
  });
  const body = renderTaskBoard({ label, lines, offline, notice });
  const { counts, leaves } = conversationTaskProgress(tasks);
  const primary = states.map(flag => leaves.find(row => row.state === flag)).find(Boolean);
  const summary = globalThis.format.list.text(states.filter(flag => counts[flag]).map(flag => say("workbench.assistant-board.count", { state: words.states[flag], n: counts[flag] })));
  const mark = offline ? "checking" : primary?.state ?? "queued";
  const title = notice || summary || label;
  // The leading dot alone cannot tell a person they are needed.
  const issues = alerts.filter(flag => counts[flag]);
  const more = issues.length ? globalThis.format.list.text(issues.map(flag => words.states[flag]))
    : counts.running > 1 ? say("workbench.assistant-board.more", { n: counts.running - 1 }) : undefined;
  return {
    body, retry, title, mark,
    ring: renderTaskMark({ state: mark, label: title, plain: true }),
    glance: renderTaskGlance({ name: notice || primary?.title || label, state: mark, stateLabel: words.states[mark],
      worker: primary?.holder ? worker(primary.holder) : undefined, more: offline ? undefined : more,
      attrs: { "data-board-open": "", title, "aria-label": title } }),
  };
}
