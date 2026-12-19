/**
 * A conversation's task board as a person may read it (91-2T, specs/conversation-execution-ui §conversation-board). It is the
 * board the AI works on (Prologue's, opened under `molis-conversation:<session>`), seen through the Host: nothing here is
 * kept anywhere else, and only a task's title is the AI's own words. Everything else is what the Host observed: who holds a
 * task, where it stands, which session or command is doing it, when it began and ended. A field the Host could not observe is
 * absent, never guessed; the AI is never asked to fill one in.
 */

/**
 * Where a task stands, for the person. `waiting` is only what a person can unblock (a question or approval in its round, a
 * step the board stopped for a person, a step a person holds); a task waiting on another task is `queued`. `held`: its round
 * was stopped and nothing goes on until someone continues it. `checking`: its outcome is not known (the line dropped while it
 * was doing something outside); it is checked, never done again. `skipped` is a person's skip or a cancelled step.
 */
export type AgentBoardTaskState = "queued" | "running" | "waiting" | "held" | "checking" | "failed" | "skipped" | "done";

/**
 * Who holds a task. A session is this conversation's own (`self`), one of its subtasks (`subtask`), or another conversation it
 * was handed to (`conversation`, with that conversation's plugin, so a page can say which Agent has it). A role holds a task no
 * session has taken up yet; a person holds one they took on themselves.
 */
export type AgentBoardHolder =
  | { readonly kind: "session"; readonly relation: "self"; readonly session_id: string }
  | { readonly kind: "session"; readonly relation: "subtask"; readonly session_id: string; readonly subagent_id: string; readonly title: string }
  | { readonly kind: "session"; readonly relation: "conversation"; readonly session_id: string; readonly plugin_id?: string }
  | { readonly kind: "role"; readonly character_id: string }
  | { readonly kind: "person"; readonly actor_id: string };

/**
 * The current attempt at a task: the session and round doing it, and what that round did for it, in order, as the runtime's own
 * receipts record it (never what a model reported). A page shows the round, or the command when that is what is running.
 */
export interface AgentBoardAttempt {
  readonly session_id: string;
  readonly run_id?: string;
  /** The commands it ran, each by the id the runtime's background reader knows it by. */
  readonly commands: readonly string[];
  /** The files it wrote, each by the checkpoint the write was recorded under: the round's `turn_changes` name each file and its digest. */
  readonly checkpoints: readonly string[];
}

export interface AgentBoardTask {
  /** The task's id on its board; with `generation` it names one handling of it (a retry, a hand-over or a cancel starts the next). */
  readonly id: string;
  readonly generation: number;
  /** The one sentence the task was opened with. `ai`: a model wrote it in a reply; `host`: the Host put it there (a confirmed plan, a person's request). */
  readonly title: string;
  readonly title_from: "ai" | "host";
  readonly state: AgentBoardTaskState;
  /** The task it sits under. */
  readonly parent?: string;
  /** Tasks that must end before it starts. */
  readonly after?: readonly string[];
  readonly holder?: AgentBoardHolder;
  readonly attempt?: AgentBoardAttempt;
  /** A child handed an unfinished step back to this session. Its own record
   * stays reachable while its authority still identifies this generation.
   * This is not a current attempt and does not make the child the holder. */
  readonly returned_by?: { readonly subagent_id: string; readonly session_id: string };
  /** Where it was handed from: a task on another conversation's board. */
  readonly handed_from?: { readonly session_id: string; readonly task_id: string };
  readonly started_at_ms?: number;
  readonly ended_at_ms?: number;
}

/** A conversation's whole board at one version. Tasks are in the board's order; a parent comes before what it holds. */
export interface AgentConversationBoardView {
  readonly session_id: string;
  readonly version: number;
  readonly tasks: readonly AgentBoardTask[];
}

/**
 * One frame of a followed board. Each `view` is the whole board at its version; a page keeps the newest and drops any older
 * one that arrives late. `unreadable`: the board could not be read just now (the work goes on regardless); the page says so,
 * keeps what it had marked as from then, and may read again. A stream that stops was cut (access, account, connection): the
 * page says the board is offline and follows again.
 */
export type AgentConversationBoardFrame =
  | { readonly type: "view"; readonly view: AgentConversationBoardView }
  | { readonly type: "unreadable" };

/**
 * A runtime's conversation boards, read by the conversation's session. `observe` calls back with the whole board each time it,
 * or anything a task's state is read from (the round doing a task), changes; the first call is the board as it is now.
 */
export interface AgentConversationBoardCapability {
  read(session: { readonly runtime_id: string; readonly session_id: string }): Promise<AgentConversationBoardView>;
  observe(session: { readonly runtime_id: string; readonly session_id: string }, listener: (view: AgentConversationBoardView) => void,
    failed: (error: unknown) => void): () => void;
}
