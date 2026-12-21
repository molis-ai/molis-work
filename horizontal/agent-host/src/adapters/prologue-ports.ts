import type { InstructionPart } from "@molis-ai/molis-work-service-prompts";
import type { AgentImageMaterial, AgentRoundSkill, AgentSessionOwner, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import type { ModelThinking } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type {
  AgentRuntimeAdapter,
  AgentRecalledMemory,
  AgentMemoryUseReceipt,
  AgentMcpLibrary,
  AgentMcpToolRef,
  AgentMcpSourceRef,
  AgentCommandOutput,
  AgentWriteCheckResult,
  AgentCommandOutputRef,
  AgentCreateSessionRequest,
  AgentRunControl,
  AgentRunRef,
  AgentSubagentView,
  AgentRunView,
  AgentRuntimeCapabilityMatrix,
  AgentSessionView,
  AgentStartRequest,
  AgentStartExecution,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SupplementaryLocation } from "./prologue-original-inputs.js";
import type { RoundInputs, SessionQueue } from "./prologue-inputs.js";
import type { PrologueApprovalBridge } from "./prologue-approvals.js";
import type { RoundDesk, PrologueControlState, PrologueEvent } from "./prologue-stream.js";

/**
 * The ports the Prologue adapter (prologue.ts) needs, not a mirror of the SDK: the SDK's own shapes stay in the
 * composition file, so the adapter is testable without a model, a network or a disk.
 */

/** What the Host must supply before a Run can start. The adapter reads, never stores. */
export interface PrologueModelConfiguration {
  protocol: string;
  endpoint: string;
  model: string;
  /** Opaque credential reference. The adapter never sees the secret itself. */
  credential_ref: string;
  /** The model's configured context window. Absent means unknown; the runtime default then applies. */
  context_tokens?: number;
  /** Optional per-model output token ceiling configured by the person. Absent leaves output sizing to the provider/protocol default. */
  max_output_tokens?: number;
  /** The person's compaction rate for this model, a percentage of its window. Absent: the Agent's own line applies. */
  compact_at_percent?: number;
  /**
   * Prompt cache mode for this Run. Absent is `off`, and `off` must behave
   * exactly as if caching did not exist — no field is sent at all.
   */
  prompt_cache?: "off" | "best-effort" | "required";
  /** The model thinks before answering: adaptive, or within a budget. Absent means off, and no thinking field is sent. */
  thinking?: ModelThinking;
  /** The person marked this model as taking a reasoning effort; only then may a round choose one. */
  reasoning_effort?: true;
  /** What the model settings say about seeing images. Absent means unknown — never guessed. */
  vision?: boolean;
}

/** Runs a tool attempt inside the Host's record of it; it adds nothing to what the attempt does, waits for or returns. */
export type RunToolAttempt = <T>(attempt: { readonly run_id: string; readonly tool_call_id: string }, run: () => Promise<T>) => Promise<T>;

export interface PrologueAdapterPorts {
  /** The current model configuration, or null when the user has not set one. */
  modelConfiguration(selection?: AgentStartRequest["model_selection"]): Promise<PrologueModelConfiguration | null>;
  /** Sanitizes leaked internal identifiers inline on a person-facing reply of a round that acts through actions (`D-61` / `D18`, never denies/rewrites). */
  sanitizeReply?(runId: string, sessionId: string, text: string): string;
  /** Project actual SDK Context receipts into the App's existing memory ledger. Never a model tool. */
  memoryUsage?(receipt: AgentMemoryUseReceipt): void | Promise<void>;
  /**
   * The work records' recorder for one round, bound when it starts to the session's owner and the call that started it
   * (observation-collection contract-design §4). Absent, or undefined for a round: that round is not recorded.
   */
  observeRun?(start: { owner: AgentSessionOwner; call_id?: string }): ObservationRecorder | undefined;
  /**
   * Run one tool attempt so that the actions it calls, and what their owners report meanwhile, are recorded under it (63-1). The run and the
   * call number are the runtime's own stamp on the call, never an argument. Absent: the attempt runs the same and its actions are not joined.
   */
  toolAttempt?: RunToolAttempt;
}

export interface PrologueRunPort {
  ref: { id: string };
  subscribe(listener: (event: PrologueEvent) => void): () => void;
  cancel(): Promise<void>;
}

/** The Host stopped a round itself (`watchRoundLifecycle`): which kind of stop, for the person's words, and a diagnostic for developers. */
export interface PrologueHostStop {
  readonly category: Extract<import("@molis-ai/molis-work-contracts/services/agent-host").AgentStopCategory,
    "question-unreadable" | "suggestion-unreadable" | "supplement-unavailable">;
  readonly reason: string;
}

export interface PrologueControlPort extends RoundInputs {
  state: PrologueControlState;
  stop(reason: "stopped" | "cancelled", replyOnly?: true): void | Promise<void>;
  /** Why the Host itself stopped this round: its category and a diagnostic; absent when the person or the runtime stopped it. */ readonly hostStop?: PrologueHostStop;
  pause(): void;
  resume(): void;
  /** Revalidate the original invocation after model-selection waits. */ beforeModelSwitch?(): Promise<void>;
  /** Later model calls of this Run go to this target, from its next model boundary. Absent where the runtime cannot. */
  switchModel?(target: Pick<PrologueModelConfiguration, "protocol" | "endpoint" | "model" | "credential_ref">, beforeAccept: () => void): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export interface PrologueStartInput {
  /** Recheck original activation immediately before dispatch; never persisted. */
  beforeStart?: AgentStartExecution["beforeStart"];
  assertBeforeStart?: AgentStartExecution["assertBeforeStart"];
  beforeDispatch?: AgentStartExecution["beforeDispatch"];
  childSlot?: AgentStartExecution["childSlot"];
  informChild?: AgentStartExecution["informChild"];
  selectPrompt?: import("../model-dispatch.js").SelectPrompt;
  materialDispatch?: import("../model-dispatch.js").MaterialDispatch;
  onModelDispatch?: import("../model-dispatch.js").Sent;
  assertBeforeDispatch?: AgentStartExecution["assertBeforeDispatch"];
  revocationSignal?: AgentStartExecution["revocationSignal"];
  delegation?: AgentStartExecution["delegation"];
  disposeDispatch?: AgentStartExecution["disposeDispatch"];
  subagentGateway?: AgentStartExecution["subagentGateway"];
  actions?: NonNullable<AgentStartRequest["role"]>["actions"];
  action_gateway?: NonNullable<AgentStartRequest["role"]>["action_gateway"];
  subagent_workspaces?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSubagentWorkspace[];
  subagents?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentFrozenSubagentRole[];
  /** Host provenance, persisted before execution; never credentials or event history. */
  original_input?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput;
  provenance: { frozen: AgentRunView["frozen"]; started_at: string;
    /** Exact SDK caller slot for a task delivered by range. Its original stays in the same encrypted attempt. */
    paged_task?: { id: string; opening: string; use?: import("@molis-ai/molis-work-contracts/platform/model-prompts").PromptUse };
    task_spans?: readonly import("../model-dispatch.js").MaterialSpan[] };
  session_id: string;
  root_path?: string;
  model: PrologueModelConfiguration;
  model_selection?: AgentStartRequest["model_selection"];
  /** The Host trusted the project: the runtime may give the round the repository's instruction files. Never from the request. */
  project_trusted?: true;
  /** Character frozen from the Plugin's own role declaration. */
  character: {
    id: string;
    name: string;
    role: string;
    /** Composed prompt bodies. The composition stages them as a resource. */
    instructions: readonly InstructionPart[];
    tools: string[];
    result_schema?: NonNullable<AgentStartRequest["role"]>["result_schema"];
  };
  /**
   * The round's own words to the model, in order: they go to the tail of the round's dynamic system part, never into the
   * character's instructions, so those stay byte for byte the same from round to round (KV-cache prefix, decision 92 ⑤).
   */
  round_tail?: readonly InstructionPart[];
  /** The plugin's own check of the conversation's goal, for this round (prologue-goals.ts). */
  goal_check?: import("./prologue-goals.js").GoalCheck;
  compaction?: { prompt: string; above_tokens: number };
  task: string;
  /** Memories the Host chose for this run; the runtime re-reads each and injects it as data. */
  memory?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory;
  text_materials?: readonly AgentTextMaterial[];
  /** Images shown to the model in this Run: the caller's attachments, taken in by the runtime for this Run. */
  image_materials?: ReadonlyArray<AgentImageMaterial & { resource: { id: string; revision: number } }>;
  skills?: readonly AgentRoundSkill[];
  mcp_tools?: readonly AgentMcpToolRef[];
  mcp_sources?: readonly AgentMcpSourceRef[];
  /** Read-only work never asks to write; the Host decides this, not the model. */
  mode: "plan" | "build";
  /** `digest`: the task carries earlier rounds; do not replay the session's verbatim history. */
  history?: "digest";
  /** The wait this round was queued behind; it takes that wait's cell over. */
  queued_wait_id?: string;
  background_wait_id?: string;
  /** The supplements waiting in the session that this round takes (agent-inputs). */ queued?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInputs;
  /** The session's name as the person sees it. */
  session_title?: string;
  /** The Host's trusted caller gave the round the project's side panel (`AgentFrozenRole.side_panel`). */
  side_panel?: true;
}

/** Host observation times only; the SDK ledger owns content and execution state. */
export interface PrologueRunTiming {
  turns: Array<{ turn_id: string; at: string | null }>;
  activity: Array<{ call_id: string; at: string | null }>;
  ended_at: string | null;
}

export interface PrologueRuntimePort {
  budgets?: import("@molis-ai/molis-work-contracts/services/assistant-budgets").AssistantBudgets;
  actionTools?: boolean;
  /** The window the runtime packs against when a model states none; a configured window is capped by it. */
  defaultContextWindowTokens?: number;
  readStepBoard?(run: AgentRunRef): Promise<AgentRunView["step_board"]>;
  subagents?: Omit<import("@molis-ai/molis-work-contracts/services/agent-host").AgentSubagentsCapability, "listForRuns"> & {
    listForRuns?(parents: readonly AgentRunRef[], readParent: (run: AgentRunRef) => Promise<unknown>): Promise<AgentSubagentView[]>;
    sessionOf(run: AgentRunRef, subagentId: string): string;
  };
  projectBoard?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentProjectBoardCapability;
  messages?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionMessagesCapability;
  collaboration?: import("./prologue-confirmed-plan.js").PlanCollaborationPort;
  /** The session's queue for the next round; absent where the runtime keeps none. */ queue?: SessionQueue;
  background?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentBackgroundCapability;
  /** Each conversation's task board as a person reads it (91-2T), by session; the adapter adds what the rounds on it are asking. */
  conversationBoard?: import("./prologue-board-view.js").ConversationBoardPort;
  conversation?: import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentConversationCapability;
  recovery?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecoveryCapability;
  /** The runtime's durable local queue for timed work. */
  schedule?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentScheduleCapability;
  /** Prologue Memory, scope by scope. */
  memory?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryCapability;
  /**
   * Takes a picture in for one Run (PNG, JPEG, GIF or WebP, recognised by its bytes), and lets it go when the Run is over. The
   * picture's own copy is the caller's conversation attachment; the runtime only holds it while a Run shows it to the model.
   */
  images?: {
    intake(input: { bytes: Uint8Array; name: string }): Promise<{ resource: { id: string; revision: number }; media_type: string }>;
    release(resource: { id: string; revision: number }): Promise<void>;
  };
  checkpoints?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentCheckpointsCapability;
  mcpLibrary?: AgentMcpLibrary;
  saveRunTiming?(run: AgentRunRef, timing: PrologueRunTiming, stopCategory?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStopCategory): Promise<void>;
  /** This runtime prepares selected bounded text methods through SDK public APIs. */
  inlineMethods?: boolean;
  /** Node composition actually supplies a cancellable SDK ContextCompactor. */
  compaction?: boolean;
  /** null only when the original owner confirms the question was answered. */
  readPendingQuestion?(run: AgentRunRef, pendingId: string, revision: number): Promise<AgentPendingQuestion | null>;
  /** Current original SDK approval facts, observed without answering or dispatching anything. */
  unexecutedApprovalCall?(run: AgentRunRef, waiting: import("./prologue-stream.js").PrologueApprovalWaiting): string | undefined;
  /** Hear each model request a round sends, as the runtime handed it to the Host; returns how to stop hearing. */
  /** Each model request the runtime settles, with the runs above it when a subagent sent it (nearest first; empty for a round of ours). */
  listenModelRequests?(listen: (request: import("@prologue/sdk").ModelRequestObserved, lineage: () => readonly string[]) => void): () => void;
  readWriteChecks?(sessionId: string, runId: string, writeIds: string[]): Promise<AgentWriteCheckResult[]>;
  readCommandOutput?(sessionId: string, ref: AgentCommandOutputRef): Promise<AgentCommandOutput>;
  /** The Host's original gateway refusals (label and code) and SDK approval decisions, addressed by this run and its call ids. */
  readToolFailures?(run: AgentRunRef): Promise<import("./prologue-stream.js").ToolFailureRecords>;
  sessions: {
    lifecycle?: AgentRuntimeAdapter["sessionLifecycle"];
    create(input: AgentCreateSessionRequest, execution?: AgentStartExecution): Promise<{ ref: { id: string } }>;
    stageSupplement?(sessionId: string, identity: string, facts: import("../supplement-context.js").SupplementContext, check?: () => void): Promise<void>;
    originalInput?(sessionId: string, input: Pick<AgentStartRequest, "original_input" | "continued_from">): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput | undefined>;
    readOriginalInput?: AgentRuntimeAdapter["readOriginalInput"];
    inputIdByKey?(sessionId: string, key: string): Promise<string | undefined>;
    notify?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentInputsPort["notify"];
    locateInput?(sessionId: string, inputId: string): Promise<SupplementaryLocation | undefined>;
    restore?(sessionId: string): Promise<PrologueRestoredSession | undefined>;
    /** Same owner/recovery checks as restore, without restoring historical controls or retaining transcripts. */
    readStatus?(sessionId: string): Promise<{
      owner: AgentSessionView["owner"];
      recovery?: AgentSessionView["recovery"];
      latest?: PrologueRestoredSession["runs"][number];
      planned?: AgentRunRef;
    } | undefined>;
    /** Supplements waiting for the next round; undefined when unreadable. */ queued?(sessionId: string): Promise<import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInput[] | undefined>;
  };
  startAgentRun(input: PrologueStartInput): Promise<{
    run: PrologueRunPort;
    control: PrologueControlPort;
    /** The instruction files this round was given, as recorded in its index (`frozen.instructions`); absent when not recorded. */
    instructions?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunInstructions;
    /** Which languages the round can understand, as recorded in its index (`frozen.code_intelligence`); absent when it has none. */
    code_intelligence?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunCodeIntelligence;
    memory?: import("@prologue/sdk").AgentMemoryControl;
  } & RoundDesk>;
  shutdown(): Promise<unknown>;
}

export interface PrologueRestoredSession {
  title: string;
  /** The session this one took its conversation over from, by id. */
  continues?: string;
  forked_from?: { session: string; run?: string };
  owner: AgentSessionView["owner"];
  recovery?: AgentSessionView["recovery"];
  runs: Array<{
    ref: AgentRunRef;
    frozen: AgentRunView["frozen"];
    started_at: string;
    task: string;
    task_opening?: string;
    original_input?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput;
    memory_context?: Pick<AgentRecalledMemory, "consumer" | "usage"> & Partial<Pick<AgentRecalledMemory, "class_restrictions" | "current_scene">>;
    stop_intent?: "stopped" | "cancelled";
    /** Why the Host stopped this run itself, when it did. */ stop_reason?: string;
    stop_category?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStopCategory;
    /** The runtime holds this run as finished (sealed), whatever its saved progress shows. */
    terminal?: boolean;
    /** The original SDK effect still has no verified result. */
    uncertain_effect?: true;
    /** Parked at a normal shutdown on an answerable pure Q&A question with no uncertain effects. */
    parked?: true;
    timing?: PrologueRunTiming;
    original_questions?: Array<{ pending_id: string; pending_revision: number; kind: string; why: string }>;
    /** May be a durable incomplete prefix. Only an actual terminal event proves an ended Run. */
    events?: readonly PrologueEvent[];
  } & RoundDesk>;
}

export interface PrologueAdapterOptions extends PrologueAdapterPorts {
  runtime: PrologueRuntimePort;
  providerVersion?: string;
  /**
   * The bridge that puts this Runtime's pending effects in front of the user.
   *
   * Attaching it is what makes writes and commands honestly supported: with it,
   * every effect stops at the Host's review queue and waits for a decision.
   * Without it those capabilities stay `unsupported`, because a Run could
   * otherwise write with no recorded approval.
   */
  approvals?: PrologueApprovalBridge;
  /** Delivers an answer to one pending question the Run is stopped on; `queued` when the Run was parked and the answer waits for the session's next round. */
  answerPending?(run: AgentRunRef, answer: Extract<AgentRunControl, { kind: "answer" }>, fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer): Promise<"delivered" | "queued">;
  /**
   * Narrows the matrix further. Writes and commands stay off until the
   * approval bridge is attached for this Runtime.
   */
  capabilities?: Partial<AgentRuntimeCapabilityMatrix>;
  now?: () => Date;
}
