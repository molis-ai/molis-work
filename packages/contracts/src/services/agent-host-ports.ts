import type { AgentAnswerControl, AgentPendingQuestion, AgentQuestionProblem } from "./agent-interaction.js";
/** The agent-host contract (`services/agent-host`): a runtime's checkpoints, Skills, MCP, subagents, schedule and recovery. */
import type { AgentWorkingDirectory, AgentMcpToolRef, AgentMcpSourceRef } from "./agent-host-start.js";
import type { AgentSessionRef, AgentRunRef, AgentRunPhase } from "./agent-host-runtime.js";
import type { AgentReviewRequest } from "./agent-host-reviews.js";
import type { AgentToolActivity, AgentRunUsage, AgentTurnView } from "./agent-host-run-view.js";
import type { AgentStartExecution } from "./agent-host-start.js";
import type { McpWaits } from "../platform/mcp-connection.js";

export interface AgentCheckpoint {
  checkpoint_id: string;
  origin_run_id?: string;
  paths?: string[];
  directory?: AgentWorkingDirectory;
  session_id: string;
  label: string;
  created_at: string;
  /** When a reviewed rewind to this checkpoint last took effect, if one has; the files may have changed since. */
  rewound_at?: string;
}

export interface AgentCheckpointsCapability {
  busy?(session: AgentSessionRef): boolean;
  list(session: AgentSessionRef): Promise<AgentCheckpoint[]>;
  prepareRewind(session: AgentSessionRef, checkpointId: string): Promise<AgentReviewRequest>;
}

/** The project and plugin a runtime library (today its MCP servers) belongs to. */
export interface AgentSkillOwner { project_id: string; plugin_id: string }

export interface AgentMcpServerInput extends McpWaits {
  id?: string;
  expected_version: number;
  label: string;
  enabled: boolean;
  transport: "stdio" | "http";
  directory?: AgentWorkingDirectory;
  executable?: string;
  argv?: string[];
  endpoint?: string;
  auth?: { kind: "none" | "keep-existing" | "replace-secret" | "connection"; secret?: string; connection_id?: string };
}

export interface AgentMcpServerView extends McpWaits {
  id: string; version: number; label: string; enabled: boolean;
  /** Opaque target and source, independent of token freshness and display settings. */
  connection_identity: string;
  transport: "stdio" | "http";
  directory?: AgentWorkingDirectory; executable?: string; argv?: string[];
  /** The address as entered by the person, with surrounding whitespace trimmed. */
  endpoint?: string;
  credential: "none" | "present";
  auth_connection_id?: string;
  health: "connected" | "disconnected" | "unavailable" | "not-reattached";
  busy?: string; error?: string;
  tools: Array<AgentMcpToolRef & { description: string }>;
  resources: string[];
}

export interface AgentMcpOperationControl {
  signal?: AbortSignal;
  beforeDispatch?(): void | Promise<void>;
  assertCurrent?(): void;
}

export interface AgentMcpLibrary {
  /** Host management only: configuration provenance and safe views across projects; this grants no invocation authority. */
  catalog?(): Promise<Array<{ owner: AgentSkillOwner; server: AgentMcpServerView }>>;
  list(owner: AgentSkillOwner): Promise<AgentMcpServerView[]>;
  save(owner: AgentSkillOwner, input: AgentMcpServerInput, options?: AgentMcpOperationControl): Promise<AgentMcpServerView>;
  control(owner: AgentSkillOwner, id: string, action: "connect" | "refresh" | "disconnect" | "cancel" | "remove", options?: AgentMcpOperationControl & { expected_version?: number }): Promise<void>;
  validateSources(owner: AgentSkillOwner, selected: readonly AgentMcpSourceRef[]): Promise<AgentMcpSourceRef[]>;
  /** A credential refresh during validation carries the caller's original lifetime in `options`. */
  validate(owner: AgentSkillOwner, selected: readonly AgentMcpToolRef[], options?: AgentMcpOperationControl): Promise<AgentValidatedMcpTool[]>;
  /** Connected tools with the input shape the server declared, for the shared action directory. */
  tools?(owner: AgentSkillOwner): Promise<AgentMcpToolDescriptor[]>;
  /** Whether this exact tool version is callable right now (connected, same configuration and shape). Synchronous. */
  live?(ref: AgentMcpToolRef): boolean;
  /** One call outside an Agent run. Recheck Host authority after asynchronous preparation and at the runtime's dispatch gate. */
  call?(owner: AgentSkillOwner, ref: AgentMcpToolRef, args: Readonly<Record<string, unknown>>, options?: AgentMcpOperationControl & {
    /** When called via the directory the live dispatch must still match its registration. */
    trusted_read?: boolean;
    connection_identity?: string;
    /** Host observation only, after preparation and the business dispatch guard; never grants authority. */
    onBusinessDispatch?(): void;
    onBusinessResult?(outcome: "succeeded" | "failed" | "unknown"): void;
  }): Promise<AgentMcpCallResult>;
}

/** MCP ToolAnnotations. These are server claims only, never grants or replay instructions. */
export interface McpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/** D-22. Only an uncontradicted, explicitly trusted read can leave the write path. */
export function mcpToolEffect(hints: McpToolAnnotations | undefined, trusted: boolean) {
  if (trusted && hints?.readOnlyHint === true && hints.destructiveHint !== true && hints.openWorldHint !== true) return "read";
  if (hints?.destructiveHint !== false) return "destructive";
  return hints.openWorldHint === false ? "local_write" : "external_send";
}

export interface AgentValidatedMcpTool extends AgentMcpToolRef {
  /** Derived from live UPS and server facts, never accepted from the selection. */
  readonly trusted_read: boolean;
  readonly connection_identity: string;
}

export interface AgentMcpToolDescriptor extends AgentValidatedMcpTool {
  server_label: string;
  description: string;
  input_schema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

/** Host facts pinned to the original tool proposal, independent of the text shown on a review card. */
export interface AgentMcpToolFacts {
  readonly server: string;
  readonly tool: string;
  readonly connection_identity: string;
  readonly input_schema: Record<string, unknown>;
  readonly annotations?: McpToolAnnotations;
  readonly scope: import("../platform/permissions.js").PermissionScope;
}

/** What the external tool returned; untrusted data, never instructions. */
export interface AgentMcpCallResult { text: string; truncated: boolean }

export type AgentSubagentState = "running" | "completed" | "failed" | "cancelled" | "reconcile-required";

export type AgentSubagentRetrySource = "check-failed" | "model-error" | "user-requested";

export interface AgentSubagentAttemptSummary {
  attempt: number;
  run_id: string;
  state: AgentSubagentState;
  source?: AgentSubagentRetrySource;
  reason?: string;
  usage?: AgentRunUsage;
  error?: string;
}

export interface AgentSubagentBudgetView {
  attempt: number;
  max_attempts: number;
  max_turns?: number;
  max_total_tokens?: number;
  /** Input plus output of the latest attempt; absent when the provider did not report both in full (never a 0 for unknown). */
  used_tokens?: number;
  exhausted?: true;
  retry_source?: AgentSubagentRetrySource;
  retry_reason?: string;
  prior_attempts?: AgentSubagentAttemptSummary[];
}

export interface AgentSubagentView {
  /** The real child exists, but no execution slot has been granted yet. */
  queued?: true;
  /** Recovery could not admit this exact unopened reservation. The person can still cancel it. */
  queue_unconfirmed?: true;
  child_run?: AgentRunRef;
  activity?: AgentToolActivity[];
  /** What the person's checks of the folder came to over what this attempt changed. */
  checks?: import("./agent-host-checks.js").AgentRoundChecks;
  /** When this attempt began and ended, where it changed or ran something. No end: it runs, or the Host was gone as it ended. */
  started_at?: string;
  ended_at?: string;
  /** The steps of its attempts before this one that changed or ran something, oldest first: gone on with, it still has that to answer for (`childWork`). */
  earlier?: readonly { readonly run_id: string; readonly activity: readonly AgentToolActivity[]; readonly checks?: import("./agent-host-checks.js").AgentRoundChecks; readonly started_at?: string; readonly ended_at?: string }[];
  usage?: AgentRunUsage;
  host_tools?: string[];
  error?: string;
  error_code?: string;
  stop_category?: import("./agent-host-runtime.js").AgentStopCategory;
  model_failure?: import("./models.js").ModelProviderCheckReason;
  subagent_id: string;
  parent_run: AgentRunRef;
  role_id: string;
  execution: import("./agent-host-start.js").AgentFrozenSubagentRole["execution"];
  /** Name frozen at dispatch, unaffected by later role edits. */
  role_name?: string;
  /** Verified original task description; empty when its original source cannot be attested. */
  task: string;
  /** Exact caller task owned by this child's creator, or explicitly unavailable. */
  continuation_task?: { status: "available"; text: string } | { status: "unavailable" };
  state: AgentSubagentState;
  result: string | null;
  workspace_path: string | null;
  node_id?: string;
  budget?: AgentSubagentBudgetView;
  /** It is done in another plugin, as a conversation of that plugin's: what the person opens it by (`UiPluginClientHost.surfaceFor(kind)`), and that plugin's name. */
  works_in?: { title: string; session: { kind: string; id: string } };
}

/** The original child's history, including prior attempts; never a second message store. */
export interface AgentSubagentConversation {
  child: AgentSubagentView;
  messages: Array<AgentTurnView & { run: AgentRunRef }>;
  phase: AgentRunPhase;
  questions: AgentPendingQuestion[];
  /** Original parked answer still in this child Session queue; no new answer is required. */
  queued_answer?: { pending_id: string; pending_revision: number };
  approvals: Array<{ pending_id: string; pending_revision?: number }>;
  /** A retained scope, recovery or attempt-budget refusal. Reads remain available. */
  input_unavailable?: string;
  /** The existing attempt budget may be extended for this exact authorized child Run. */
  extend_budget_available?: true;
}

/** A page freezes these references before awaiting anything. actor/authority are never payload fields. */
export type AgentSubagentCommand = {
  request_id: string;
  child_run: AgentRunRef;
} & (
  | { kind: "send" | "continue"; text: string }
  | (AgentAnswerControl & { pending_revision: number })
  | { kind: "resume-answer"; pending_id: string; pending_revision: number }
  | { kind: "retry"; source?: AgentSubagentRetrySource; reason?: string }
  | { kind: "stop" }
  | { kind: "extend-budget"; attempts: number }
);

export type AgentSubagentRequestResult =
  | { state: "applied"; run: AgentRunRef; input_id?: string; answer_delivery?: "delivered" | "queued" }
  | { state: "not-applied"; reason: string; problems?: readonly AgentQuestionProblem[]; recovery?: import("../platform/actions.js").ActionRecovery }
  | { state: "unknown" };

export interface AgentSubagentControl {
  /** Verified live origin for a factual answer. Never taken from a command body. */
  fromParent?: import("./agent-host-runtime.js").AgentParentAnswer;
  actor_id: string;
  /** The person made the call: a stop is theirs. Without it, it is that of the plugin's own code. Set by the Host, never read from the command. */
  by_person?: boolean;
  /** Verified by the protected user entry, never inferred from a model-supplied DTO. */
  original_text?: string;
  execution: AgentStartExecution;
}

export interface AgentSubagentsCapability {
  list(run: AgentRunRef): Promise<AgentSubagentView[]>;
  /** Children in the supplied parent order. Only parents with children need a full Run read. */
  listForRuns?(parents: readonly AgentRunRef[]): Promise<AgentSubagentView[]>;
  /** Host-only witness, scoped to the original parent and child. */
  admission?(parent: AgentRunRef, child: AgentRunRef): Promise<string | undefined>;
  /** Live or parked children under one session. The owner checks the original question and its scope. */
  questionCandidates?(parent: string): readonly { parent_run: AgentRunRef; subagent_id: string }[];
  /** Only registrations that demonstrably never crossed the SDK start barrier, scoped to the supplied parents. */
  queuedParents?(owner: import("./agent-host-start.js").AgentSessionOwner): Promise<ReadonlySet<string>>;
  queueCandidates?(parents: ReadonlySet<string>): readonly { parent_run: AgentRunRef; child_run: AgentRunRef; subagent_id: string; accepted_at: number; reservation: string }[];
  /** A rejected recovery changes only the projection of that exact unopened attempt. */
  queueUnconfirmed?(parent: AgentRunRef, id: string, attempt: AgentRunRef): void;
  resumeQueued?(parent: AgentRunRef, id: string, attempt: AgentRunRef, control: AgentSubagentControl): Promise<AgentRunRef>;
  /** Trusted Host lookup of settled attempt candidates for the caller's parent Sessions. Confirm each with the original Run view. */
  resultCandidates?(parentSessionIds: ReadonlySet<string>): readonly { parent_run: AgentRunRef; subagent_id: string; attempt_run_id: string }[];
  /** The session a child's session works for, when it is one. */
  parentSession?(childSession: string): string | undefined;
  conversation?(run: AgentRunRef, subagentId: string): Promise<AgentSubagentConversation>;
  /** Trusted synchronous effect fence against the original child attempt and retained ancestor authority. */
  assertCurrent?(run: AgentRunRef, subagentId: string, childRun: AgentRunRef, answered?: { pending_id: string; revision: number; by: string }): void;
  /** Ephemeral invalidation only; subscribe before reading original facts.
   * A delta only changes the open child's content, not the list of children. */
  subscribe?(run: AgentRunRef, changed: (kind?: "delta") => void): Promise<() => void>;
  command?(run: AgentRunRef, subagentId: string, input: AgentSubagentCommand, control: AgentSubagentControl): Promise<AgentSubagentRequestResult>;
  /** The sub-tasks of a conversation, by its sessions, that the person stopped while no round of it was at work and that were not gone on with since: told to its next round, once. */
  stoppedByPerson?(session_ids: readonly string[]): Promise<{ readonly subtasks: readonly { readonly subagent: string; readonly key: string }[]; told(): Promise<void> } | undefined>;
  /** Read the original request, including after its target attempt ended; never retries. */
  checkRequest?(run: AgentRunRef, subagentId: string, requestId: string, actorId: string): Promise<AgentSubagentRequestResult>;
}

/**
 * One Agent Runtime. An adapter reports facts and executes approved work; it
 * never owns approval, business meaning or durable product state.
 */
export interface AgentRecoveryReport {
  session_id: string; blockers: string[];
  inputs?: import("./agent-inputs.js").AgentQueuedInput[];
  runs: Array<{
    run_id: string;
    version: number;
    live: boolean;
    waiting: number;
    can_close: boolean;
    /** Parked at a normal shutdown on an open question that can be answered now (it can still be closed instead). Absent: not answerable. */
    can_answer?: true;
    /** The questions the round left open; `answered`: answered after the interruption, the answer waits for the next round. */
    questions?: Array<{ pending_id: string; pending_revision: number; kind: string; prompt: string; answered?: true }>;
    blockers: string[];
    operations: Array<{ effect_id: string; kind: string; summary: string; outcome: "completed" | "failed" | "not-dispatched" | "unknown" }>;
    /** The interrupted round belongs to this subtask of the session; closing it settles the subtask. `asks_parent`: it only waits for this session's answer, which holds nothing back. */
    subagent?: { subagent_id: string; asks_parent?: true };
  }>;
}

/** Inspect authoritative receipts; closing records an interruption and never replays work. */
/** Timed work the runtime keeps across restarts: the Host names what to do; its runner does it when due. */
export interface AgentScheduledTask {
  task_id: string;
  /** Idempotency: the same key scheduled twice is one task. */
  key: string;
  session_id: string;
  kind: string;
  payload: Record<string, unknown>;
  due_at: string;
  state: "queued" | "running" | "done" | "failed" | "reconcile-required" | "cancelled";
  attempts: number;
  runs: number;
  last_failure?: string;
}

/** The runtime's durable local queue (Prologue `LocalQueue`), not a timer of the Host's own. */
export interface AgentScheduleCapability {
  enqueue(input: { key: string; session_id: string; kind: string; payload: Record<string, unknown>; due_at: string; max_attempts?: number }, control?: { signal?: AbortSignal; beforeCommit?: () => Promise<void | (() => void)> }): Promise<AgentScheduledTask>;
  /** Cancels a task not yet started; null when there is none under that key. A running one cannot be cancelled. */
  cancel(key: string): Promise<AgentScheduledTask | null>;
  find(key: string): AgentScheduledTask | null;
  list(kind?: string): AgentScheduledTask[];
  /** The one runner for a kind. Tasks that fall due before it attaches wait for it (briefly), then count a failed attempt. */
  handle(kind: string, run: (task: AgentScheduledTask) => Promise<void>): () => void;
}

export interface AgentStepOutcome { call_id: string; outcome: "completed" | "failed" | "not-dispatched" | "unknown" }

export interface AgentRecoveryCapability {
  inspect(session: AgentSessionRef): Promise<AgentRecoveryReport>;
  /** What became of the steps of one round that ended without a known result, each by its own receipt. Reading only: nothing is sent again. */
  checkSteps(run: AgentRunRef): Promise<AgentStepOutcome[]>;
  close(session: AgentSessionRef, runId: string, expectedVersion: number): Promise<AgentRecoveryReport>;
}
