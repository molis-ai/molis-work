import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
/** The agent-host contract (`services/agent-host`): a runtime's capabilities, descriptor and health, session and run references and phases, and the adapter a runtime implements. */
import type { AgentMemoryExecutionControl, AgentMemoryCapability } from "./agent-host-memory.js";
import type { AgentRecoveryCapability, AgentScheduleCapability, AgentCheckpointsCapability, AgentMcpLibrary, AgentSubagentsCapability } from "./agent-host-ports.js";
import type { AgentCreateSessionRequest, AgentSessionOwner, AgentStartExecution, AgentStartRequest } from "./agent-host-start.js";
import type { AgentSessionView, AgentSessionStatus, AgentRunHandle, AgentRunView, AgentRunControl, AgentCommandOutputRef, AgentCommandOutput, AgentWriteCheckResult } from "./agent-host-run-view.js";
import type { AgentProjectBoardCapability, AgentSessionMessagesCapability, AgentBackgroundCapability } from "./agent-host-session.js";
import type { AgentCollaborationPort } from "./agent-collaboration.js";
import type { AgentOriginalInput, AgentOriginalInputRef } from "./agent-inputs.js";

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
] as const;
export type AgentStopCategory = (typeof AGENT_STOP_CATEGORIES)[number];

export const AGENT_RUNTIME_CAPABILITIES = [
  "session.create",
  "session.read",
  "session.resume",
  /**
   * Can carry a letter between two of its own sessions on a person's behalf (send it, then deliver, accept or settle it).
   *
   * The Host reports it from what the adapter really wired (`messages.sendForPeople` and `messages.act`), the same two
   * entry points its letter actions refuse without, so a caller such as a delegation checks it before making anything.
   */
  "session.message",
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

/** The round has stopped progressing, including when a previous effect still needs a decision. */
export function isTerminalOrReconcilingAgentPhase(phase: string): boolean {
  return isTerminalAgentPhase(phase) || phase === "reconcile-required";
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
  observeWrites?(sessions: readonly AgentSessionRef[]): AgentSessionWriteObservation;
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
  /** The conversation is deleted: it ends, and its board goes with its cell on the project board. */
  remove(session: AgentSessionRef): Promise<AgentConversationEnded>;
  /**
   * A project is deleted: every conversation it holds ends and goes for good, with its sub-tasks and what it stored for
   * reading later (command receipts, large tool outputs, reviews), then the project board. Running it again is fine. A
   * conversation whose record cannot be read fails the call rather than staying behind unnoticed.
   */
  removeProject(projectId: string): Promise<void>;
}

/** What ending a conversation stopped: the cells it cancelled (none when nothing was unfinished). */
export interface AgentConversationEnded { cancelled: Array<{ cell: string; title: string }> }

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
  readonly conversationBoard?: import("./agent-host-conversation-board.js").AgentConversationBoardCapability;
  /** Each conversation's goal, step pause and sessions (agent-conversations); absent where the runtime keeps none. */
  readonly conversation?: import("./agent-conversations.js").AgentConversationCapability;
  start(request: AgentStartRequest, execution?: AgentStartExecution): Promise<AgentRunHandle>;
  read(run: AgentRunRef): Promise<AgentRunView>;
  observe(run: AgentRunRef, listener: (view: AgentRunView) => void): () => void;
  control(run: AgentRunRef, control: AgentRunControl, fromParent?: AgentParentAnswer): Promise<void>;
  /** Verified checks of the requested writes in this round. An unreadable receipt is omitted. */
  readWriteChecks?(session: AgentSessionRef, runId: string, writeIds: string[]): Promise<AgentWriteCheckResult[]>;
  readCommandOutput(
    session: AgentSessionRef,
    ref: AgentCommandOutputRef,
  ): Promise<AgentCommandOutput>;
  readonly checkpoints?: AgentCheckpointsCapability;
  readonly mcpLibrary?: AgentMcpLibrary;
  readonly subagents?: AgentSubagentsCapability;
}
