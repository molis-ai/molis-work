import type { ExactActionReference } from "../platform/actions.js";
import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
import type { AgentMemoryExecutionControl, AgentMemoryCapability } from "./agent-host-memory.js";
import type { AgentRecoveryCapability, AgentScheduleCapability, AgentCheckpointsCapability, AgentMcpLibrary, AgentSubagentsCapability } from "./agent-host-ports.js";
import type { AgentCreateSessionRequest, AgentSessionOwner, AgentStartExecution, AgentStartRequest } from "./agent-host-start.js";
import type { AgentToolActivity, AgentSessionView, AgentSessionStatus, AgentRunHandle, AgentRunView, AgentRunControl, AgentCommandOutputRef, AgentCommandOutput } from "./agent-host-run-view.js";
import type { AgentCollaborationPort } from "./agent-collaboration.js";
import type { AgentOriginalInput, AgentOriginalInputDraft, AgentOriginalInputRef } from "./agent-inputs.js";

// ── agent-host-conversation-board.ts ──

/**
 * A conversation's task board as a person may read it (91-2T, specs/conversation-execution-ui §conversation-board). It is the
 * board the AI works on (Prologue's, opened under `molis-conversation:<session>`), seen through the Host: nothing here is
 * kept anywhere else, and only a task's title is the AI's own words. Everything else is what the Host observed: who holds a
 * task, where it stands, which session or command is doing it, when it began and ended. A field the Host could not observe is
 * absent, never guessed; the AI is never asked to fill one in.
 */

/**
 * Where a task stands, for the person. `waiting` is only what a person can unblock (a question or approval in its round, a
 * step the board stopped for a person, a step a person holds and can begin); a task waiting on another task is `queued`. `held`: its round
 * or sub-task was stopped or is over, and nothing goes on until someone continues it. `checking`: its outcome is not known (the line dropped while it
 * was doing something outside); it is checked, never done again. `skipped` is a person's skip or a cancelled step. `unknown`: a
 * session of another tool that cannot say whether it is running.
 */
export type AgentBoardTaskState = "queued" | "running" | "waiting" | "held" | "checking" | "failed" | "skipped" | "done" | "unknown";

/**
 * Who holds a task. A session is this conversation's own (`self`), one of its subtasks (`subtask`), or another conversation it
 * was handed to (`conversation`, with that conversation's plugin, so a page can say which Agent has it). A role holds a task no
 * session has taken up yet; a person holds one they took on themselves. `external` is a session of another tool: one the person put
 * here, whose task only the Host writes and no round takes up, or the one a step of this conversation waits for.
 */
export type AgentBoardHolder =
  | { readonly kind: "session"; readonly relation: "self"; readonly session_id: string }
  | { readonly kind: "session"; readonly relation: "subtask"; readonly session_id: string; readonly subagent_id: string; readonly title: string }
  | { readonly kind: "session"; readonly relation: "conversation"; readonly session_id: string; readonly plugin_id?: string }
  | { readonly kind: "role"; readonly character_id: string }
  | { readonly kind: "person"; readonly actor_id: string }
  /** Background work of a plugin's action (`background_job`): the plugin does it, no session and no round. */
  | { readonly kind: "job"; readonly plugin_id: string; /** Where the person opens it, when its owner says so (`job_report`). */ readonly open?: { readonly surface: string; readonly id: string } }
  | ({ readonly kind: "external"; /** Where the session is shown; none while a part waits for its turn and there is no session yet. */ readonly open?: { readonly surface: string; readonly id: string } } & AgentFollowedSession & Partial<AgentFollowedNews>);

/** The current attempt at a task: the session and round doing it. What was done is read when a person opens the task (`AgentBoardStepWork`). */
export interface AgentBoardAttempt {
  readonly session_id: string;
  readonly run_id?: string;
}

export interface AgentBoardTask {
  /** The task's id on its board; with `generation` it names one handling of it (a retry, a hand-over or a cancel starts the next). */
  readonly id: string;
  readonly generation: number;
  /** The one sentence the task was opened with. `ai`: a model wrote it in a reply; `person`: the person added or reworded it; `host`: the Host put it there (a confirmed plan, a person's request). */
  readonly title: string;
  readonly title_from: "ai" | "person" | "host";
  readonly state: AgentBoardTaskState;
  /** The task it sits under. */
  readonly parent?: string;
  /** Tasks that must end before it starts. */
  readonly after?: readonly string[];
  /** The person may change it (`AgentBoardChange`): nobody has begun it, it holds no other task, and it is this conversation's own to do or theirs. */
  readonly changeable?: true;
  readonly holder?: AgentBoardHolder;
  /** The background job this task follows: its owner's status query and the input that asks for it. The Host reads how the job stands from there. */
  readonly job?: { readonly action: ExactActionReference; readonly input: unknown };
  readonly attempt?: AgentBoardAttempt;
  /** A child handed an unfinished step back to this session. Its own record
   * stays reachable while its authority still identifies this generation.
   * This is not a current attempt and does not make the child the holder. */
  readonly returned_by?: { readonly subagent_id: string; readonly session_id: string };
  /** Where it was handed from: a task on another conversation's board. */
  readonly handed_from?: { readonly session_id: string; readonly task_id: string };
  readonly started_at_ms?: number;
  readonly ended_at_ms?: number;
  /**
   * The AI added it to a list its round already had, and this is the reply that did (120-3): with an input's round and `read_by`, it says
   * which of the person's words the step was added on reading. The round's first list is not an addition, and neither is a step the person
   * or the Host put there. Only who added it is kept: who changed it last is overwritten by the next change.
   */
  readonly added_in?: { readonly run_id: string; readonly model_call_id: string };
}

/**
 * What the person wrote down as done for this conversation (`AgentGoalInput.with_open_steps`), as the board stands now. Each of the board's own
 * tasks is one thing, whatever stands under it. The person ending the last task themselves reaches it at once.
 */
export interface AgentBoardDoneWhen {
  readonly description: string;
  /**
   * `stalled`: a round stopped because nothing moved any more. `unchecked`: every task is over, and nobody has said yet that this is what the
   * person wrote: the round is still at it, or what others brought was not looked at.
   */
  readonly state: "open" | "unchecked" | "met" | "stalled";
  readonly done: number;
  readonly total: number;
  /** The tasks it still wants, in the board's order. */
  readonly open: readonly string[];
  /** Tasks the person stopped: it is reached without them. */
  readonly stopped: number;
}

/** A conversation's whole board at one version. Tasks are in the board's order; a parent comes before what it holds. */
export interface AgentConversationBoardView {
  readonly session_id: string;
  readonly version: number;
  readonly tasks: readonly AgentBoardTask[];
  readonly done_when?: AgentBoardDoneWhen;
}

/** What was done at one step, from the runtime's own receipts on it: every try at it, in order. Read when a person opens the step. */
export interface AgentBoardStepWork {
  /** Which handling of the step this is (`AgentBoardTask.generation`), and how it ended; absent while it has not. */
  readonly generation: number;
  readonly ended?: "succeeded" | "failed" | "cancelled";
  /** The round of this conversation that held it last. */
  readonly run_id?: string;
  /** What whoever did it last reported of it, in their own words: what they say, not what the receipts show. */
  readonly said?: string;
  /**
   * The files written, each once, with the lines the step as a whole added and removed. `helper`: a sub-task wrote it last; else `run_id`: the round of
   * this conversation that did, which a step taken up more than once has several of.
   */
  readonly files: readonly { readonly path: string; readonly added_lines: number; readonly removed_lines: number; readonly run_id?: string; readonly helper?: true }[];
  /**
   * The commands run, each line once by its newest run, in the order those ran. `end`: the exit code, or how it ended without one; absent while it runs,
   * and where it was left in the background and has gone since (`cut_off`). `output`: the end of what it printed, bounded. `helper`: a sub-task ran it.
   * `unpassed`: it did not pass, which the conversation's work had brought about by then (`CommandStand`), and it has not passed since.
   */
  readonly commands: readonly { readonly command: string; readonly end?: number | "cancelled" | "timed-out" | "signal"; readonly cut_off?: true; readonly output?: string; readonly helper?: true; readonly unpassed?: true }[];
  /** Receipts that can no longer be read: there was more than is listed. */
  readonly unreadable?: number;
  /** Some of it was done in a conversation of another owner's, such as a plugin it was handed to: what was done there is told there, not here. */
  readonly elsewhere?: true;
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

/** A session another tool keeps (an entry of the external tool registry), by the key Sessions knows it by. */
export interface AgentFollowedSession { readonly entry_id: string; readonly session_key: string }

/** What is told of a session beside where it stands: the tool it is in, and how many messages in it the person has not seen. */
export interface AgentFollowedNews { readonly tool: string; readonly new_count: number }

export type AgentFollowedState = Extract<AgentBoardTaskState, "running" | "waiting" | "held" | "unknown">;

/** The conversation whose board a followed session is on, or would be. */
export interface AgentFollowingConversation { readonly project_id: string; readonly plugin_id: string; readonly session_id: string; readonly title: string }

/**
 * Sessions of other tools the person follows on a conversation's board, one task each. The task is all that is kept of it: a
 * conversation that ends takes the task with it, and then the session is followed no more.
 */
export interface AgentFollowedSessionsCapability {
  list(): Promise<AgentFollowedSession[]>;
  find(session: AgentFollowedSession): Promise<AgentFollowingConversation | undefined>;
  /** The conversation that handed a part to a tool which is done in this session. */
  handedBy(session: AgentFollowedSession): Promise<AgentFollowingConversation | undefined>;
  /** Among these plugins' open conversations in the project, the one a round last started in. */
  latest(project_id: string, plugin_ids: readonly string[]): Promise<AgentFollowingConversation | undefined>;
  follow(session: AgentFollowedSession, on: { readonly session_id: string; readonly title: string; readonly state: AgentFollowedState }): Promise<void>;
  /** Where the session stands now; nothing happens to one that is not followed. */
  report(session: AgentFollowedSession, state: AgentFollowedState): Promise<void>;
  /** Said of the session wherever a board shows it, also where a step only waits for it. It is kept as long as the runtime runs, and is told again after that. */
  tell(session: AgentFollowedSession, news: AgentFollowedNews): void;
  unfollow(session: AgentFollowedSession): Promise<void>;
}

/**
 * A runtime's conversation boards, read by the conversation's session. `observe` calls back with the whole board each time it,
 * or anything a task's state is read from (the round doing a task), changes; the first call is the board as it is now.
 */
export interface AgentConversationBoardCapability {
  read(session: { readonly runtime_id: string; readonly session_id: string }): Promise<AgentConversationBoardView>;
  /** What was done at one step of the board. */
  step(session: { readonly runtime_id: string; readonly session_id: string }, id: string): Promise<AgentBoardStepWork>;
  observe(session: { readonly runtime_id: string; readonly session_id: string }, listener: (view: AgentConversationBoardView) => void,
    failed: (error: unknown) => void): () => void;
  readonly followed: AgentFollowedSessionsCapability;
}

// ── agent-host-runtime.ts ──

/**
 * What kind of end a Run's `stop_reason` describes. The Host sets it where it learned the end (an SDK code or event), so
 * no reader has to parse the reason's words to tell a guardrail from a timeout. A model call the provider failed is
 * `model-failed`, with the provider's reason in the run's `model_failure`: the same reason, words and next step a single
 * call gets. `model-error` is the runtime failing for a reason that is not the provider's.
 */
export const AGENT_STOP_CATEGORIES = [
  "memory-permission", "turn-limit", "budget", "time-limit", "model-idle", "model-failed", "interrupted", "compaction-failed",
  "compaction-cancelled", "guardrail", "guardrail-error", "cancelled", "stopped", "outcome-unknown", "path-protected",
  "storage-unavailable", "room-full", "model-error",
  // The Host stopped the round itself: a question or a suggestion for the person came malformed twice, or an instruction or method
  // a supplement named is gone.
  "question-unreadable", "suggestion-unreadable", "supplement-unavailable",
  // Several replies in a row moved nothing forward while steps of the AI's own, or a goal's, were still open.
  "no-progress",
] as const;
export type AgentStopCategory = (typeof AGENT_STOP_CATEGORIES)[number];

export const AGENT_RUNTIME_CAPABILITIES = [
  "session.create",
  "session.read",
  "session.resume",
  "run.start",
  "run.observe",
  "run.control",
  "text-edit",
  "command",
  /**
   * Can report what a command it already ran produced.
   *
   * Separate from `command` on purpose: a Runtime may be unable to execute a
   * command under Host approval while still being able to say what it did run.
   * Folding the two together forced a surface that shows receipts to gate on
   * execution, which is a different question.
   */
  "command.receipts",
  "checkpoint",
  "rewind",
  "skills",
  "mcp",
  "subagents",
  "compaction",
  "usage",
] as const;

export type AgentRuntimeCapability = (typeof AGENT_RUNTIME_CAPABILITIES)[number];

export type AgentCapabilitySupport = "supported" | "partial" | "unsupported";

/**
 * What a Runtime can actually do. The product degrades against this matrix and
 * shows an unsupported capability as truly unavailable; it never simulates one.
 */
export type AgentRuntimeCapabilityMatrix = Record<AgentRuntimeCapability, AgentCapabilitySupport>;

export interface AgentRuntimeDescriptor {
  supports_action_tools?: boolean;
  /** Has verified a Character's tool limits (its host tools and its actions) against the Runtime's own tool gates; a Runtime without this refuses a Character instead of running it unlimited. */
  supports_character_limits?: boolean;
  runtime_id: string;
  display_name: string;
  provider_version: string;
  capabilities: AgentRuntimeCapabilityMatrix;
}

export type AgentRuntimeHealthStatus = "ready" | "needs_setup";

/** A session can be made on this Runtime and a round can run in it: neither capability is declared unsupported. */
export const hostsAgentSessions = (runtime: AgentRuntimeDescriptor): boolean =>
  runtime.capabilities["session.create"] !== "unsupported" && runtime.capabilities["run.start"] !== "unsupported";

/** The Home default Runtime: the first one in the Runtime directory's order that hosts sessions, or none. A project that picks its own Runtime overrides it. */
export const defaultAgentRuntime = (runtimes: readonly AgentRuntimeDescriptor[]): AgentRuntimeDescriptor | null => runtimes.find(hostsAgentSessions) ?? null;

/** The Runtime a project's sessions run on: the one the person picked in the project's settings, else the Home default; with none, why. */
export type ProjectRuntimeResolution =
  | { readonly runtime: AgentRuntimeDescriptor; readonly picked: boolean }
  | { readonly runtime: null; readonly picked: boolean; readonly reason: string };

/** A pick the directory no longer offers, or that cannot host a session, resolves to none and says so: it is never replaced by another Runtime. */
export function resolveProjectRuntime(runtimes: readonly AgentRuntimeDescriptor[], pickedId: string | null): ProjectRuntimeResolution {
  if (pickedId === null) {
    const first = defaultAgentRuntime(runtimes);
    return first ? { runtime: first, picked: false } : { runtime: null, picked: false, reason: "No available execution engine is configured" };
  }
  const picked = runtimes.find(runtime => runtime.runtime_id === pickedId);
  if (picked && hostsAgentSessions(picked)) return { runtime: picked, picked: true };
  return { runtime: null, picked: true, reason: `The selected execution engine "${picked?.display_name ?? pickedId}" is currently unavailable. Choose another one in project settings or restore the default.` };
}

export interface AgentRuntimeHealth {
  ok: boolean;
  status: AgentRuntimeHealthStatus;
  message: string;
  /** One concrete next step for the user. Never a raw provider diagnostic. */
  action?: string;
}

export interface AgentSessionRef {
  session_id: string;
  runtime_id: string;
}

/** Only the Host resolving a delegated question supplies this, outside the person's input. */
export interface AgentParentAnswer { run: AgentRunRef; basis: string }

export interface AgentRunRef {
  run_id: string;
  session_id: string;
}

export type AgentRunPhase = keyof typeof STATE_VOCABULARIES.agentRun.states;

const TERMINAL_AGENT_PHASES: readonly AgentRunPhase[] = [
  "completed",
  "failed",
  "cancelled",
  "stopped",
];

/** `reconcile-required` is not terminal: an unsettled effect still needs a decision. */
export function isTerminalAgentPhase(phase: string): boolean {
  return TERMINAL_AGENT_PHASES.some(terminal => terminal === phase);
}

/** Whether a round is over by the person's own stop. Whatever else ended it early (the app closed, its start was taken back, the Host stopped it) cut it off: it did not get done. */
export function stoppedByPerson({ phase, stop_reason_code }: { readonly phase: string; readonly stop_reason_code?: "person" | "host" | undefined }): boolean {
  return phase === "stopped" && stop_reason_code !== "host";
}

/**
 * Whether a round ended on a write nobody knew the outcome of. The person is told of that as it ends, and says themselves what became of it: that it
 * reads as failed from then on is no news to them, whatever else ended it, such as its time limit.
 */
export function endedOnUnknownWrite({ stop_category, activity }: { readonly stop_category?: string | undefined; readonly activity?: readonly Pick<AgentToolActivity, "settled">[] | undefined }): boolean {
  return stop_category === "outcome-unknown" || activity?.some(({ settled }) => settled && settled.by !== "board") === true;
}

/** The round has stopped progressing, including when a previous effect still needs a decision. */
export function isTerminalOrReconcilingAgentPhase(phase: string): boolean {
  return isTerminalAgentPhase(phase) || phase === "reconcile-required";
}

/**
 * Whether the round itself has ended, so the next one may begin. One that ended on a write nobody knows the outcome of has: what is
 * left is that write, which stops every other write of the conversation's tree by itself until the person says what became of it.
 *
 * Whoever waits for a round, keeps something for it, would stop it or goes on after it asks this. That the person has not answered yet
 * keeps nobody: they can take days. `isTerminalAgentPhase` alone says that the round reads as it always will.
 */
export function agentRoundOver(round: { readonly phase: string; readonly ended_at: string | null }): boolean {
  return isTerminalAgentPhase(round.phase) || round.phase === "reconcile-required" && round.ended_at !== null;
}

/**
 * What a Runtime says about itself, for developers: how it was assembled, what the machine gives it, and what it could
 * not write down. Read from the Runtime's own receipts, never inferred; nothing here is a person's content.
 */
export interface AgentRuntimeDiagnostics {
  app: { app_id: string; app_version: string };
  state: "starting" | "ready" | "failed" | "stopped";
  /** The assembly every run froze: the same inputs resolve to the same fingerprint. */
  fingerprint: string;
  slots: Array<{ slot: string; state: "ready" | "disabled" | "unavailable"; implementation: string | null; version: string | null;
    /** Why a slot is not ready, in the Runtime's words. */
    why: string | null; fallback: boolean }>;
  /** What the app asked of the machine, what it really has, and every capability that is not simply present. */
  host: { requested: string[]; effective: string[]; not_present: Array<{ capability: string; state: string }> };
  /** Terminal records the Runtime could not keep: runs listed here would not replay after a restart. Empty is good news. */
  ledger_failures: Array<{ kind: string; seq: number; code: string | null; detail: string | null }>;
}

/** Current canonical lifecycle; the SDK remains its only writer. */
export interface AgentSessionLifecycleView {
  session: AgentSessionRef;
  state: "active" | "archived";
}

/** A Host-only denial proof for one live call; it carries neither lifecycle state nor authority. */
export interface AgentSessionWriteObservation {
  assert_current(): void;
  dispose(): void;
}

/** Host-only reference. The revision binds the preview to its dispatch without exposing tool input. */
export interface AgentHandoffWrite {
  effect_id: string;
  run_id: string;
  call_id?: string;
  review_id?: string;
  summary: string;
  revision: string;
}

type HandoffWriteState = "pending" | "completed" | "failed";

export interface AgentSessionLifecycleCapability {
  /** Host-only, same owner. The SDK archives the predecessor and replays the same key to the same successor. */
  handoffWrites?(session: AgentSessionRef): Promise<AgentHandoffWrite[]>;
  handoff?(session: AgentSessionRef, key: string, title: string, writes?: readonly AgentHandoffWrite[]): Promise<AgentSessionRef & { checkFirst: string[] }>;
  /** Read current outcomes in receipt order without inspecting or reconciling dispatches. */
  readHandoffWrites?(session: AgentSessionRef, owner: AgentSessionOwner): Promise<{ effect_id: string; state: HandoffWriteState }[]>;
  /** Inspect one original dispatch acknowledged for this successor. */
  checkHandoffWrite?(session: AgentSessionRef, owner: AgentSessionOwner, effectId: string): Promise<HandoffWriteState>;
  /**
   * Current until one of these Sessions is written. `goes_on`: only until one is archived, removed or handed over, for who draws on rounds that
   * have ended: a next round, a title or a goal changes nothing in them.
   */
  observeWrites?(sessions: readonly AgentSessionRef[], options?: { goes_on?: boolean }): AgentSessionWriteObservation;
  /** Original App owner only, including after SDK root removal. Missing is explicit; malformed index is an error.
   * This grants no read/write or model permission. Used only to reconcile an already accepted fixed deletion. */
  readOwner?(session: AgentSessionRef): Promise<AgentSessionView["owner"] | undefined>;
  read(session: AgentSessionRef): Promise<{ owner: AgentSessionView["owner"]; view: AgentSessionLifecycleView }>;
  /** Archiving ends the conversation first (`end`): its round stops and its unfinished cells are cancelled. */
  archive(session: AgentSessionRef): Promise<AgentSessionLifecycleView>;
  unarchive(session: AgentSessionRef): Promise<AgentSessionLifecycleView>;
  /**
   * The conversation ends (its last tab closed, archived): the round running in it stops first, then every unfinished cell
   * of its board is cancelled and its cell on the project board taken down. Opening it again goes on as usual.
   */
  end(session: AgentSessionRef): Promise<AgentConversationEnded>;
  /** The conversation is deleted: it ends, and its board goes with its cell on the project board. What it stored stays under its project. */
  remove(session: AgentSessionRef): Promise<AgentConversationEnded>;
  /**
   * One conversation goes for good, as its project's would (`removeProject`): it ends, and its rounds, its sub-tasks and what it stored for reading
   * later are erased. Refused for one that went on from or into another session. One already erased is fine, and one cut short is finished.
   */
  erase(session: AgentSessionRef): Promise<void>;
  /**
   * A project is deleted: every conversation it holds ends and goes for good, with its sub-tasks and what it stored for
   * reading later (command receipts, large tool outputs, reviews), then the project board. Running it again is fine. A
   * conversation whose record cannot be read fails the call rather than staying behind unnoticed.
   */
  removeProject(projectId: string): Promise<void>;
}

/** What ending a conversation stopped: the cells it cancelled (none when nothing was unfinished). */
export interface AgentConversationEnded { cancelled: Array<{ cell: string; title: string }> }

/** An input of a conversation, by the session it was sent in: a round that goes on in a later session still answers this one. */
export interface AgentSaidInput { session_id: string; kind: "original" | "supplement" | "answer"; input_id: string }

/** A conversation as its record has it (`AgentRuntimeAdapter.sessionsOf`). */
export interface AgentSessionRecord { owner: AgentSessionOwner; session_id: string; title: string; changed_at: string; archived?: true }

/** One message in a conversation that holds words looked for (`AgentRuntimeAdapter.searchSession`), whole. */
export interface AgentFoundPassage {
  /** The session these words were said in: an earlier one of the conversation's where it went on in a fresh session. */
  session_id: string;
  run_id: string;
  who: "person" | "ai";
  /** The input it is; for the AI's, every one its round answers: what began it and what was added to it. For an owner that keeps some of the person's back. */
  inputs: readonly AgentSaidInput[];
  /** When the person sent it; for the AI's, when its round began. */
  at: string;
  text: string;
}

export interface AgentRuntimeAdapter {
  /** Trusted Host commit scope through the runtime's asynchronous preparation; never an Agent payload. */
  withEffect?<T>(control: AgentMemoryExecutionControl, operation: () => Promise<T>): Promise<T>;
  /** The Runtime's own account of its assembly, for the developer diagnostics page; absent when it keeps none. */
  diagnostics?(): AgentRuntimeDiagnostics;
  /**
   * Whether this Runtime's commands run inside a working system sandbox, as its Host reports it: the same fact its command reviews read
   * before a space's efficient workspace tier may answer one by itself (105-1a). The settings page shows it; nobody probes for it.
   * Absent, commands have no sandbox to run in.
   */
  commandSandbox?(): boolean;
  /** Whether a conversation's work may reach the network now, by the person's switches for its project and for itself. Asked in the tick something would go out. Absent, nothing may that only this could keep in. */
  networkOpen?(session_id: string): boolean;
  /** Hear when the person turned the network off for a project or a conversation (`networkOpen` says for which). The switch waits for what is stopped for it. */
  onNetworkClosed?(heard: () => Promise<void>): () => void;
  /**
   * The person's informed decision to let commands run while this computer has no working system sandbox (D-28, 65-0), handed to the
   * Runtime's Host as it changes: it applies to the commands that follow, and withdrawing it stops the commands still running without
   * one. Where the sandbox works it changes nothing. The Host calls it only with the person's decision as stored at that moment.
   */
  setCommandSandboxConsent?(approved: boolean): Promise<void>;
  readonly sessionLifecycle?: AgentSessionLifecycleCapability;
  readonly recovery?: AgentRecoveryCapability;
  readonly schedule?: AgentScheduleCapability;
  readonly memory?: AgentMemoryCapability;
  readonly descriptor: AgentRuntimeDescriptor;
  health(): Promise<AgentRuntimeHealth>;
  createSession(input: AgentCreateSessionRequest, execution?: AgentStartExecution): Promise<AgentSessionRef>;
  readSession(session: AgentSessionRef): Promise<AgentSessionView>;
  /** First immutable original plus its latest accepted direct attempt (not a derived continuation); absence never falls back to a composed task. */
  readOriginalInput?(ref: AgentOriginalInputRef): Promise<{ original: AgentOriginalInput; accepted_run: AgentRunRef } | undefined>;
  /** The session's standing without copying its rounds; a Runtime without it is read through readSession. */
  readSessionStatus?(session: AgentSessionRef): Promise<{ owner: AgentSessionView["owner"]; status: AgentSessionStatus }>;
  /**
   * What holds a conversation that says nothing of it itself (`AgentSessionView.unsettled_below`): the conversations at the head of what works for it with a write in it nobody knows
   * the outcome of, as their cards name them (`AgentReviewReceipt.holds_session`).
   */
  unsettledBelow?(session: AgentSessionRef): Promise<readonly string[]>;
  /**
   * The conversations these installations began, each for its person in its project, newest change first, by the record kept of each and not by its rounds:
   * neither a sub-task's nor a part handed to a role nor a single call of the plugin's is among them. `damaged`: how many records could not be read well enough to say whose they are.
   */
  sessionsOf?(...owners: AgentSessionOwner[]): Promise<{ sessions: ReadonlyArray<AgentSessionRecord | { owner: AgentSessionOwner; session_id: string; changed_at: string; unreadable: unknown }>; damaged: number }>;
  /** One of them, by its own id, whoever's it is; none where it would not be among theirs. `sessions`: itself, those it went on from and what it branched off, back to the first still kept; null where the record of one of them cannot be read. */
  sessionOf?(session_id: string): Promise<Omit<AgentSessionRecord, "changed_at"> & { sessions: string[] | null } | undefined>;
  /**
   * The conversation a session belongs to, whoever's it is: `conversation`, the session it began in, stays the same as it goes on in fresh ones;
   * `session_id` is the one it is in now, and `title` what it is called now. None for a session without a record of its own.
   */
  conversationOf?(session_id: string): Promise<{ conversation: string; session_id: string; title: string; owner: AgentSessionOwner } | undefined>;
  /**
   * The words of one conversation of this owner's that hold `text`, letter case apart: what the person wrote there and what the AI answered.
   * Not what the platform or another AI put before the model, nor its thinking or its tools, nor what a branch carried over. Read-only. `stop` is
   * asked between rounds: true ends the search there, and it was not looked through. `unread`: some of it could not be read, which is not the same as holding nothing.
   */
  searchSession?(owner: AgentSessionOwner, search: { text: string; session_id: string; stop?: () => boolean }): Promise<{ passages: AgentFoundPassage[]; unread: boolean; stopped: boolean }>;
  /** True while the original start, recovery or publication still owns this session's transition. */
  sessionTransitionPending?(session: AgentSessionRef): boolean;
  /** The project's work under way, when this Runtime keeps it. */
  readonly projectBoard?: AgentProjectBoardCapability;
  /** Messages between the project's sessions, when this Runtime carries them. */
  readonly messages?: AgentSessionMessagesCapability;
  /** What the project's sessions wait for and how they go on, when this Runtime keeps a task graph. */
  readonly collaboration?: AgentCollaborationPort;
  /** Supplements to a round, with what became of each (agent-inputs). */ readonly inputs?: import("./agent-inputs.js").AgentInputsPort;
  /** Background commands of the project's sessions. */
  readonly background?: AgentBackgroundCapability;
  /** Each conversation's task board as a person reads it (91-2T); absent where the runtime keeps no boards. */
  readonly conversationBoard?: import("./agent-host-runtime.js").AgentConversationBoardCapability;
  /** Each conversation's goal, step pause and sessions (agent-conversations); absent where the runtime keeps none. */
  readonly conversation?: import("./agent-conversations.js").AgentConversationCapability;
  /** The person's checks and hooks by project folder (115-3); absent where the runtime runs none. */
  readonly checks?: import("./agent-host-checks.js").AgentChecksCapability;
  start(request: AgentStartRequest, execution?: AgentStartExecution): Promise<AgentRunHandle>;
  read(run: AgentRunRef): Promise<AgentRunView>;
  /** What the conversation's work had come to before a round (`AgentRunView.before`), for whoever shows what its commands came to. `read` leaves it out. */
  workBefore?(run: AgentRunView): Promise<AgentRunView["before"]>;
  /** What another AI found as it looked over the work that ended with a round (`AgentRunView.second_look`), as it stands now. `read` leaves it out. `piece`: also where it is kept with an earlier round that this one went on from. */
  secondLook?(run: AgentRunRef, piece?: true): Promise<AgentRunView["second_look"]>;
  /** Holds what a round that was asked to review hands in (`AgentRoleDeclaration.reviews`) to what is there: why it does not stand, in words for the model, or how it is kept with the round. */
  reviewed?(run: AgentRunRef, result: import("./agent-second-look.js").AgentReviewResult): Promise<string | { keep(): Promise<void> }>;
  /** Has another AI look over the work of a round that is over, as the person asks. Answers once it has begun; what it comes to is on the round's record. */
  lookOver?(run: AgentRunRef, looker: import("./agent-second-look.js").AgentLooker, wish: import("./agent-second-look.js").AgentLookWish, revoked?: AbortSignal): Promise<void>;
  /** Ends a look the person asked for. */
  stopLook?(run: AgentRunRef): Promise<void>;
  /** The person's word on one finding: to leave it as it is, or that it is to be put right after all. */
  settleFinding?(run: AgentRunRef, finding: string, waived: boolean): Promise<void>;
  observe(run: AgentRunRef, listener: (view: AgentRunView) => void): () => void;
  /**
   * `heard`: the Host heard this answer from the person themselves. What they wrote in it is then theirs, as what they type is (`AgentToolActivity.said`),
   * and what they picked their choice (`picked`). `written`: it heard only what they wrote, as on a plugin's card, whose picks the plugin passes on.
   */
  control(run: AgentRunRef, control: AgentRunControl, fromParent?: AgentParentAnswer, heard?: true | "written"): Promise<void>;
  readCommandOutput(
    session: AgentSessionRef,
    ref: AgentCommandOutputRef,
  ): Promise<AgentCommandOutput>;
  /**
   * One of a round's pictures (`AgentRunView.pictures`). Only a Host entry that acts for the person at their own page may call it: it is
   * no registered capability, so nothing can ask for it as an action.
   */
  readPicture?(run: AgentRunRef, picture_id: string): Promise<{ media_type: string; bytes: Uint8Array }>;
  readonly checkpoints?: AgentCheckpointsCapability;
  readonly mcpLibrary?: AgentMcpLibrary;
  readonly subagents?: AgentSubagentsCapability;
}

// ── agent-host-session.ts ──

/** Original SDK facts. A reported success is never a user acceptance. */
/**
 * One conversation on its project's board: the board carries one cell per conversation with work in hand there, kept
 * by the Host. `paths` is what its rounds named or wrote, used to find overlaps.
 */
export interface AgentProjectConversation {
  /** The runtime session (the conversation). */
  session_id: string;
  /** The session's title. */
  title: string;
  /** What its latest main round was asked to do, as the person asked it (whole; a list may show it shortened). */
  doing: string;
  /**
   * `running`: a main round runs now; `waiting-conversation`: its next round waits for another conversation (`waits_for`);
   * `waiting-person`: it has unfinished cells and no round running; `idle`: nothing in hand.
   */
  state: "running" | "waiting-person" | "waiting-conversation" | "idle";
  directory: string;
  paths: string[];
  /** The conversations (session ids) its next round waits for. */
  waits_for?: string[];
  updated_at_ms: number;
  /** While it waits for a conversation: the wait that starts its next round (agent-collaboration). */
  wait_id?: string;
}

/** Another conversation under way in the same directory whose files overlap a scope. */
export interface AgentProjectConversationOverlap {
  conversation: AgentProjectConversation;
  paths: string[];
}

export interface AgentProjectBoardCapability {
  /** The sessions whose conversation has something in hand here: unfinished steps, or a round that waits its turn. One read of the project's board. */
  inHand(project: string): Promise<string[]>;
  /** `probe`: a round about to start (its directory and task or plan text); overlaps are found against it. */
  read(project: string, probe?: { session_id?: string; directory: string; text: string }): Promise<{ items: AgentProjectConversation[]; overlaps: AgentProjectConversationOverlap[] }>;
  /**
   * Hold a conversation's next round until another conversation (`after`, its session id) has nothing in hand; the person
   * decides it, by their own action (a job or an Agent is refused). A cell on the waiting conversation's board waits on the other's cell on the project board. `words`: what they typed for
   * it, by the Host's own stamp; the round that takes the place up is started with it.
   */
  queue(project: string, input: { session: AgentSessionRef; directory: string; task: string; after: string; title?: string }, actorId: string, words?: AgentOriginalInputDraft): Promise<AgentProjectConversation>;
  /** What the person typed for the round queued last in this conversation (its session id). */
  queuedWords(session: string): Promise<AgentOriginalInputDraft | undefined>;
  /** Give up a wait (`wait_id` from `queue`); `note` says why. */
  release(project: string, waitId: string, actorId: string, note: string): Promise<void>;
}

/** A message one session of a project sent another (the SDK's envelope). Data for its recipient, never an approval. */
export interface AgentSessionMessage {
  message_id: string;
  from_session: string;
  to_session: string;
  from_title: string;
  to_title: string;
  kind: "request" | "notice" | "reply";
  body: string;
  state: "queued" | "delivered" | "accepted" | "rejected" | "completed" | "expired" | "cancelled";
  sent_at_ms: number;
  in_reply_to?: string;
  /** The sender waits for the answer before going on. */
  await_reply?: true;
  /** Every step it went through, oldest first. */
  history?: Array<{ event: string; state: AgentSessionMessage["state"]; at_ms: number; by?: string; note?: string; late?: true }>;
}

export interface AgentSessionMessagesCapability {
  read(project: string, sessionId?: string): Promise<AgentSessionMessage[]>;
  cancel(project: string, messageId: string): Promise<void>;
  /**
   * The person made a session the priority: the sessions whose work under way overlaps its own (at most five) are
   * told, on its behalf, to make way for those files. Nothing is paused; who stops is still the person's call.
   */
  prioritize?(project: string, sessionId: string, actorId: string): Promise<{ notified: string[]; paths: string[] }>;
}

/** A background command of a session: it keeps running after the round that started it, until it ends or is stopped. */
export interface AgentBackgroundTask {
  task_id: string;
  session_id: string;
  run_id?: string;
  summary: string;
  state: "running" | "succeeded" | "failed" | "stopped" | "interrupted";
  exit_code?: number;
  started_at_ms: number;
  ended_at_ms?: number;
}

export interface AgentBackgroundCapability {
  read(project: string, sessionId?: string): Promise<AgentBackgroundTask[]>;
  /** The person stops a running command. */
  stop(project: string, taskId: string): Promise<boolean>;
}

/** Who holds a step: only its holder reports on it. */
export interface AgentStepOwner {
  kind: "session" | "subtask" | "person" | "none" | "other";
  /** How the holder reads in the Host's words, for the round's model: 本会话, 子任务「…」, 用户, 没人认领. A page says `kind` in its own words. */
  label: string;
  /** A subtask's title: the key the coordinator gave it when dispatching it. */
  title?: string;
  /** The subtask holding it, as listed in the round's subagents. */
  subagent_id?: string;
  /** The person holding it. */
  actor_id?: string;
  /** A session holds it but has no round running and has not moved it for two hours: the person may reassign it. */
  expired?: true;
}

/** Who wrote a step's report. */
export interface AgentStepReportAuthor {
  /** `handover`: the report records the step passing from one holder to another. */
  kind: "session" | "subtask" | "person" | "handover" | "other";
  /** In the Host's words, for the round's model: 本会话, 子任务「…」, 用户, 改派. A page says `kind` in its own words. */
  label: string;
  /** A subtask's title: the key the coordinator gave it when dispatching it. */
  title?: string;
}

export interface AgentStepProgressSummary {
  /** Weighted completion percentage (0..100), clamped below 100 while any in-scope leaf is incomplete (CHO-33). Null when zero in-scope leaves carry story points. */
  weighted_percent: number | null;
  completed_points: number;
  total_points: number;
  estimated_leaves: number;
  unestimated_leaves: number;
  completed_unestimated_leaves: number;
  removed_scope_leaves: number;
  removed_scope_points: number;
}

/**
 * One round's plan as it stands on its conversation's board: the cells of plan `plan` on board `taskboard_id`. Rounds that
 * continue that plan read the same cells, so (`taskboard_id`, `plan`) is the plan's identity across rounds.
 */
export interface AgentStepBoard {
  /** The conversation board the plan's cells are on. */
  taskboard_id: string;
  /** Which of the conversation's plans this is, counted from 1 on that board. */
  plan: number;
  version: number;
  /** Every cell of this plan has ended (the board itself never ends). */
  terminal: boolean;
  progress_summary?: AgentStepProgressSummary;
  /** In execution order: dependencies first, the original plan order breaking ties. */
  nodes: Array<{
    id: string;
    state: "not-started" | "ready" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "blocked" | "needs-reconciliation";
    /** Who reported; a handover says so. */
    reports: Array<{
      note: string; at_ms: number; by?: AgentStepReportAuthor; handover?: true;
      /**
       * The person's decision this report records (a reconcile, or letting a blocked step go on), set by the Host from
       * its own record of the amendment. Note text never sets it: a note is for reading, and anyone holding the step can write one.
       */
      decision?: "confirm-done" | "rerun" | "unblock";
    }>;
    owner?: AgentStepOwner;
    /** The SDK node title; a person's inserted step carries its own. */
    title?: string;
    depends_on?: string[];
    parent_id?: string;
    /** Added by a person during the run, not part of the confirmed plan. */
    inserted?: { acceptance?: string; author: { kind: "person"; actor_id: string } };
    /** Positive story points (the plugin picks its own scale) or null when unestimated (CHO-29). */
    story_points?: import("./agent-host-start.js").AgentStoryPoints | null;
    estimate_source?: import("./agent-host-start.js").AgentEstimateSource;
    estimate_reason?: string;
    /** Leaf completion fraction 0..1; succeeded is 1, running/stopped preserve reported progress < 1 (CHO-31..33). */
    progress?: number;
    progress_basis?: string;
    /** Explicitly skipped by a person (remains in active denominator, unlike scope_removed) (CHO-32). */
    skipped?: true;
    /** Explicitly removed from scope (excluded from denominator, unlike unfinished stopped steps) (CHO-32). */
    scope_removed?: true;
    /** A command in this step ended with an unknown outcome; excluded from completion until a person checks it (BL-222). */
    unknown_outcome?: true;
  }>;
}

/**
 * What a person changes on their conversation's board (115-2A, `agent.collaboration.revise`). `node` and `after` are steps of that board,
 * a confirmed plan's (`plan-1.step-2`) and the AI's own alike. Only a step nobody has begun is changed; one under way or finished stays as
 * it is and the person adds a new one. Every change is a board operation reported as the person's; a confirmed plan's Artifact is never rewritten.
 */
export type AgentBoardChange =
  /** A new step for the AI to do, last on the list. */
  | { kind: "add"; title: string }
  /** Other words: the old step is taken off and a new one stands in its place, waiting for the same steps. */
  | { kind: "rename"; node: string; title: string }
  /** Taken off: nobody does it, and what waited for it waits for what it waited for. A failed one may be taken off too. */
  | { kind: "remove"; node: string; reason?: string }
  /** What comes first: it starts once `after` is done, or (`null`) waits for nothing. */
  | { kind: "order"; node: string; after: string | null }
  /** Who does it: the person themselves, or this conversation's AI. */
  | { kind: "assign"; node: string; to: "me" | "session" }
  /** The person's own result on a step they hold. */
  | { kind: "resolve"; node: string; state: "succeeded" | "failed"; note?: string }
  /** A blocked step may go on, as the person decided. */
  | { kind: "unblock"; node: string; note?: string }
  /** Not done, but still asked for (unlike `remove`, it stays in the plan's count); on a failed step, the work goes on past it. */
  | { kind: "skip"; node: string; reason?: string }
  /** Settle a step whose command outcome is unknown: it was done, or it runs again (BL-222). */
  | { kind: "reconcile"; node: string; action: "confirm-done" | "rerun"; note?: string }
  /** Set or clear a plan step's story points (CHO-29, CHO-35). */
  | { kind: "estimate"; node: string; story_points: import("./agent-host-start.js").AgentStoryPoints | null; reason?: string }
  /** Record partial progress (0..1) on a plan step, and what it is based on (CHO-32). */
  | { kind: "progress"; node: string; progress: number; basis?: string };

/** What became of a change: the step as the board has it now (the new one, when words were changed or a step added), and whether a running round was told. */
export interface AgentBoardChangeResult {
  readonly node: string;
  /** A round is running and reads of the change before its next model call. Otherwise the conversation reads its board when it next goes on. */
  readonly told: boolean;
}
