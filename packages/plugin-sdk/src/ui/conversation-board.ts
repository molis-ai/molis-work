// A conversation's task board as the Host gives it (91-2T): the lines the shared board draws, and following it as it changes.
// Everything here comes from the board's own facts; only a task's name is the AI's words, and a fact the board does not have is
// left out, never filled in.
import type { UiBoardFollower } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type TaskLine, type TaskWorker, taskIsLive } from "./task-board.js";

export type ConversationBoardWords = {
  /** Each state in words. Beside a name only these are written: 等你、没成、停着、在核对、跳过. */
  readonly states: Readonly<Record<AgentBoardTaskState, string>>;
  /** How long a task has run, short: “2 分”. */
  readonly elapsed: (ms: number) => string;
};

const SPOKEN: ReadonlySet<AgentBoardTaskState> = new Set(["waiting", "failed", "held", "checking", "skipped"]);

/**
 * The board's lines, in the board's order with each task under its parent. A part that nobody but this conversation holds is a
 * stage: while something in it is under way it says how many of its tasks are done out of those still to be done (a skipped
 * one is neither), and only there. A task under way says how long it has run; one that waits, failed, is held, is being
 * checked or was skipped says so in one word; any other says nothing. A task with no attempt has nothing to open, except one
 * that waits for the person, which leads to the question itself. `current` is the task whose record is open.
 */
export function conversationTaskLines(view: AgentConversationBoardView, options: {
  readonly words: ConversationBoardWords;
  readonly worker: (holder: AgentBoardHolder) => TaskWorker | undefined;
  readonly now: number;
  readonly current?: string;
}): TaskLine[] {
  const below = new Map<string | undefined, AgentBoardTask[]>();
  const known = new Set(view.tasks.map(task => task.id));
  for (const task of view.tasks) {
    const parent = task.parent !== undefined && known.has(task.parent) ? task.parent : undefined;
    below.set(parent, [...below.get(parent) ?? [], task]);
  }
  const leaves = (id: string): AgentBoardTask[] => (below.get(id) ?? []).flatMap(child => below.has(child.id) ? leaves(child.id) : [child]);
  const lineOf = (task: AgentBoardTask): TaskLine => {
    const children = (below.get(task.id) ?? []).map(lineOf);
    const stage = children.length > 0 && (!task.holder || (task.holder.kind === "session" && task.holder.relation === "self"));
    const worker = task.holder ? options.worker(task.holder) : undefined;
    let note: string | undefined;
    if (stage) {
      const counted = leaves(task.id).filter(leaf => leaf.state !== "skipped");
      if (counted.length && children.some(taskIsLive)) note = `${counted.filter(leaf => leaf.state === "done").length}/${counted.length}`;
    } else if (task.state === "running" && task.started_at_ms !== undefined) note = options.words.elapsed(Math.max(0, options.now - task.started_at_ms));
    else if (SPOKEN.has(task.state)) note = options.words.states[task.state];
    return {
      id: task.id, name: task.title, state: task.state, stateLabel: options.words.states[task.state],
      ...(worker ? { worker } : {}), ...(note ? { note } : {}), ...(stage ? { phase: true } : {}),
      ...(task.id === options.current ? { current: true } : {}),
      opens: !stage && (task.attempt !== undefined || task.state === "waiting"),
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
  const follow = () => {
    unfollow?.();
    clearTimeout(timer);
    const mine = boards.follow(session,
      view => { attempt = 0; last = { view, at: now() }; show({ kind: "board", ...last }); },
      () => show({ kind: "unreadable", ...last }),
      () => {
        if (stopped || unfollow !== mine) return;
        show(last ? { kind: "board", ...last, offline: true } : { kind: "loading" });
        timer = setTimeout(follow, retryMs(attempt++));
      });
    unfollow = mine;
  };
  show({ kind: "loading" });
  follow();
  return {
    readAgain() { if (!stopped) { attempt = 0; follow(); } },
    stop() { stopped = true; clearTimeout(timer); unfollow?.(); },
  };
}
