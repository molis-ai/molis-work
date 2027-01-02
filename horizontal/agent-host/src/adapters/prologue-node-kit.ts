import { DEFAULT_ASSISTANT_BUDGETS, type AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AsyncLocalStorage } from "node:async_hooks";
import { CODING_TOOLS, SYSTEM_TOOL_NAMES, type DynamicTool, type Effect, type ExactRef, type ModelDispatchAttempt, type ModelEvent, type ModelRequestObserved, type PolicySnapshot, type Runtime } from "@prologue/sdk";
import type { createNodeHost } from "@prologue/sdk/node";
import type { McpDispatch, RoundMcp } from "./prologue-mcp-dispatch.js";
import type { AgentStartExecution, AgentWriteChecks, AgentImageMaterial, AgentRoundSkill, AgentSessionOwner, AgentTextMaterial, AgentRuntimeAdapter, AgentRecalledMemory, AgentMemoryUseReceipt, AgentMcpLibrary, AgentMcpToolRef, AgentMcpSourceRef, AgentCommandOutput, AgentCommandOutputRef, AgentCreateSessionRequest, AgentRunControl, AgentRunRef, AgentSubagentView, AgentRunView, AgentRuntimeCapabilityMatrix, AgentSessionView, AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ActionView, ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentErrors } from "../errors.js";
import type { HostMcpConnection, SaveMcpConnection } from "./prologue-mcp-dispatch.js";
import type { PrologueSurfacePorts, RoundSight } from "./prologue-surfaces.js";
import type { AgentReviewQueue } from "../reviews.js";
import { LaterSteps } from "./prologue-later-steps.js";
import type { ReplyScope } from "./prologue-reply-ids.js";
import type { SourceLinks } from "./prologue-source-links.js";
import { agentTool } from "../tool-catalog.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import type { InstructionPart } from "@molis-ai/molis-work-service-prompts";
import type { ObservationRecorder } from "@molis-ai/molis-work-contracts/services/observation";
import type { ModelThinking } from "@molis-ai/molis-work-contracts/services/models";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { McpProgramFolders } from "./mcp-client.js";
import type { SupplementaryLocation } from "./prologue-model-switch.js";
import type { RoundInputs, SessionQueue } from "./prologue-inputs.js";
import type { PrologueApprovalBridge } from "./prologue-approvals.js";
import type { RoundDesk, PrologueControlState, PrologueEvent } from "./prologue-stream.js";

/**
 * What the parts of the Node composition share (W4-06 split `initializePrologueNodeAdapter` into them): the adapter's
 * options, what the rounds keep beside the SDK in memory, and the few helpers every part uses.
 */

export type CredentialChannel = "model" | "mcp";

export interface PrologueNodeAdapterOptions extends PrologueAdapterPorts {
  /**
   * The Host's one unified permission service (batch 113 P3b / P1-05): required; every answer an AI is asked for is its
   * (`check` / `recordActionGrant` / `revocationSignal`) with zero parallel ledger or in-memory fallback.
   */
  permissions: import("@molis-ai/molis-work-contracts/platform/permissions").UnifiedPermissionService;
  /**
   * The Host's answer to the runtime's board rule: may a conversation read or write a board of this project. The Host
   * answers it with its unified permission check (prologue-conversation-board.ts `access`).
   */
  boardPermission: import("./prologue-conversation-board.js").BoardPermission;
  /** Whether another AI tool on this computer has that folder of a project to itself now (`dispatch/outside.ts`). */
  folderAlone?(workspace_id: string): boolean;
  /** SDK configuration is fixed when the Home starts its runtime. */
  budgets?: AssistantBudgets;
  /**
   * The Host's one price lookup (75-A, decision 99 ⑥, M-05), read for each request whose provider sent no cost, by the request's protocol,
   * model and origin. Absent, or no price for that model: only a provider's own cost is kept, never a guess.
   */
  modelPrice?(target: { readonly protocol: string; readonly model: string; readonly origin: string }): import("@molis-ai/molis-work-contracts/services/models").ModelPrice | undefined;
  /** What an approval card calls a platform action whose contract names no words of its own. Absent, or none known: the title it is registered with, which is for the model. */
  actionTitle?(view: Omit<import("@molis-ai/molis-work-contracts/platform/actions").ActionView, "availability">): import("@molis-ai/molis-work-contracts/platform/ui").TextRef | undefined;
  /** Reads the personal model-stream idle setting when a round starts. */
  modelIdleMinutes?(): number | undefined;
  /**
   * Which execution reminders rounds are given and from what size on (62-4B-1f), read when each round starts. Absent: all, at the platform's own measure.
   */
  executionReminders?(): import("@molis-ai/molis-work-contracts/services/agent-execution-reminders").AgentExecutionReminders | undefined;
  /** App taxonomy and live memory authority; absent means memory is unavailable. */
  memory?: import("./prologue-memory-authority.js").PrologueMemoryOptions;
  /** Host-owned surface; absence keeps all writes unavailable. */
  reviewQueue?: AgentReviewQueue;
  questionTypes?: readonly import("@molis-ai/molis-work-contracts/services/agent-interaction").AgentQuestionType[]; // typed types every interface showing questions renders; absent or empty: the plain question
  /** The kinds a reference question may ask for, each with its owner's name (T2); offered only with the "reference" type. */
  referenceKinds?: ReadonlyArray<{ kind: string; title: string }>;
  /** Each round's own kinds, from its project's installed plugins (BL-152); absent or empty: the Runtime's `referenceKinds`. */
  referenceKindsFor?: import("./prologue-model-switch.js").ReferenceKindsFor;
  /** Reads each object a person picked for a reference question again from its owner before the answer goes on, for its label (S-26); absent: refused. */
  readReferences?: import("./prologue-questions.js").ReferenceReader;
  /**
   * The side panel's browser pages (specs/archive/side-panel): attached to a round the Host gave the panel (`side_panel`) in their project, looked at and
   * driven only through Prologue's interface control. Absent: no round gets the surface tools.
   */
  surfaces?: PrologueSurfacePorts;
  /** What the Host answers when a step's wait on a file is looked at (prologue-checkers.ts). Absent: such a wait is refused. */
  checks?: import("./prologue-checkers.js").PrologueCheckPorts;
  /**
   * Language servers the person configured, for the official coding pack's `coding.find-symbol`. Absent or empty: a
   * round that asks for the tool is told no server is configured for that file type; nothing is downloaded.
   */
  codeIntelligence?: {
    readonly servers: readonly import("@molis-ai/molis-work-service-code-intelligence").LanguageServerSpec[];
    /** Finds a server's program, and npm for a download, on this machine (the Host's `resolveLocalExecutable`, C-06). */
    readonly findProgram: import("@molis-ai/molis-work-service-code-intelligence").FindProgram;
    /** Q5: the person's download switch, the registry, and this Home's isolated tools root. */
    readonly downloadsAllowed?: boolean;
    readonly registry?: string;
    readonly toolsRoot?: string;
    /** The optional configuration file could not be read/validated; the symbol tool reports it instead of starting. */
    readonly problem?: string;
  };
  /** Told of each round that did what it was asked, whoever's conversation it is, while its caller was still current. */
  roundCompleted?(run: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef): void;
  /** Told when a write that lets another conversation or step go on did not go through: without it a wait that never ends has no trace. */
  unwoken?: import("./prologue-wakes.js").UnwokenReport;
  /** App identity Prologue records against this Runtime's work. */
  app: { readonly appId: string; readonly appVersion: string };
  /** Where the Node host keeps its own storage. A Host fact, never surfaced to Plugins. */
  storageRoot: string;
  /** Where the App keeps its own credentials, asked for every command and file operation: neither gets in there, though a command reads most of the disk (C-02). */
  privatePaths?: () => readonly string[];
  /** The folders kept for the programs of the projects' MCP servers. */
  mcpProgramFolders?: McpProgramFolders;
  /** The person's stored consent to run commands without a working system sandbox when the Runtime starts (D-28); changed later through `setCommandSandboxConsent`. */
  commandSandboxConsent?: boolean;
  /** A genuine live parent for this exact storage root; only the Host composition can pass it. */
  storageOwner?: import("@molis-ai/molis-work-storage").StorageOwner;
  /**
   * Turns a Molis Work credential reference into the actual key.
   *
   * Work uses its original reference to look up the current key for the calling
   * channel. Prologue receives a separate handle for each channel and reference.
   */
  resolveCredential?: (credentialRef: string, channel: CredentialChannel, control?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMcpOperationControl) => string | null | Promise<string | null>;
  resolveMcpConnection?: (connectionId: string, endpoint: string, control?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMcpOperationControl) => HostMcpConnection | Promise<HostMcpConnection>;
  saveMcpConnection?: SaveMcpConnection;
  subscribeMcpConnections?: (listener: (connectionId: string) => void) => () => void;
}

export type NodeHost = ReturnType<typeof createNodeHost>;

export type DispatchGuard = NonNullable<AgentStartExecution["beforeDispatch"]>;

export type DispatchControl = ReviewDecisionControl & { readonly mcp?: McpDispatch; readonly modelIdleMs?: number; prepareDispatch?: DispatchGuard; bindModelDispatch?(callId: string): (() => void) | undefined;
  /** A single call's check of the exact target before each model send (104-1): a backup's binding is rechecked as the primary's is. */
  approveModelAttempt?(attempt: ModelDispatchAttempt): Promise<void>;
  /** A round's own look, before each of its model sends, at whether what it was told may still be sent. What it takes back is not in that send. */
  recheckTold?(): Promise<void> };

export type DispatchGuards = AsyncLocalStorage<DispatchControl>;

export type CommandEvent = Extract<ModelEvent, { type: "command-receipt" }>;

/** The step whose write the person settled, and what they said became of it. */
export interface SettledStep { readonly call_id: string; readonly settled: NonNullable<import("@molis-ai/molis-work-contracts/services/agent-host").AgentToolActivity["settled"]> }

/** What the rounds of this runtime keep beside the SDK, in memory, by session or by run. */
/** Runs one of whose writes a person settled: such a round reads as ended from then on, and who follows it hears of it. */
export class SettledRuns {
  readonly #runs = new Set<string>();
  readonly #listeners = new Map<string, Set<() => void>>();
  /** Hears of every such run: a round read back after a restart has no control of its own to tell it. */
  readonly any = new Set<(run: string, step?: SettledStep) => void>();
  /** Writes being settled by the word of the person or the board, who tell of them with that word: the runtime's own notice of it is not passed on besides. */
  readonly #answering = new Set<string>();
  async answered<T>(effect: string, settle: () => Promise<T>): Promise<T> {
    this.#answering.add(effect);
    try { return await settle(); } finally { this.#answering.delete(effect); }
  }
  /** The runtime settled one: by whoever sent it, who learned late how it ended, or by the Host's own record of it. */
  settled({ ref, proposal: { origin } }: Pick<Effect, "ref" | "proposal">): void { if (origin?.run && !this.#answering.has(ref.id)) this.add(origin.run); }
  has(run: string): boolean { return this.#runs.has(run); }
  add(run: string, step?: SettledStep): void {
    this.#runs.add(run);
    for (const listener of this.any) listener(run, step);
    for (const listener of [...this.#listeners.get(run) ?? []]) listener();
  }
  observe(run: string, listener: () => void): () => void {
    const held = this.#listeners.get(run) ?? new Set();
    this.#listeners.set(run, held.add(listener));
    return () => { if (held.delete(listener) && !held.size) this.#listeners.delete(run); };
  }
}

export interface RoundState {
  childPromptDispatch?: import("../model-dispatch.js").ChildPromptDispatch;
  readonly sessions: Map<string, ExactRef<"session">>;
  readonly actionToolSessions: Set<string>;
  /** The gateway a session's latest round runs with, for describing a held change to the person. */
  readonly gatewayRuns: Map<string, NonNullable<PrologueStartInput["action_gateway"]> & { meet?(view: ActionView): void; declare?(view: ActionView): void; drop?(reference: ExactActionReference): void }>;
  /** Per session, the capability ids the round now running has seen offered (its replies do not show them to the person). */
  readonly gatewayKnown: Map<string, Set<string>>;
  /** Per session, the exact identities its rounds have seen offered since the Host started (so one gone later reads as taken away). */
  readonly gatewayOffered: Map<string, Set<string>>;
  readonly gatewayHooks: Set<string>;
  readonly actionReviews: Map<string, PrologueActionReviews>;
  /** What the check before review found for a proposed write, by session, path and the exact text (prologue-write-checks.ts). */
  readonly writeChecks: Map<string, AgentWriteChecks>;
  /** Per session, the language server's look at what the round now running has written, once it is on disk (checks/landed-look.ts). */
  readonly landedLooks: Map<string, import("@molis-ai/molis-work-service-code-intelligence").CodeIntelligence["checkLanded"]>;
  /** Per session, whose words its round replies in; per run, the identifiers the Host issued to the model in it (prologue-reply-ids.ts). */
  readonly replyScopes: Map<string, ReplyScope>;
  readonly replyIds: Map<string, Set<string>>;
  /** Per session, the web addresses its model was given since the Host started (prologue-source-links.ts). */
  readonly sourceLinks: Map<string, SourceLinks>;
  /** Rounds whose next step the person did not let start: they take up no other, and their conversation's goal waits. */
  readonly heldSteps: Set<string>;
  readonly actionControllers: Map<string, AbortController>;
  readonly runRoots: Map<string, ExactRef<"authorized-root">>;
  readonly activeRuns: Map<string, { readonly selectPrompt?: import("../model-dispatch.js").SelectPrompt; live(): boolean; assertAuthority(): void;
    /** The Host's own note at the conversation's tail, as an app input, with what people see of it instead. Answers the id the round took it under. */
    steer(text: string, prompt: import("@molis-ai/molis-work-contracts/platform/model-prompts").OwnedPrompt, facts: import("../material-instructions.js").NoteFacts): Promise<string>;
    usePolicy?(id: string, assertCurrent: () => void): void;
    stop?(): Promise<void>; /** Compact before the round's next model call. */ compact?(): void; readonly policy?: PolicySnapshot; readonly mcp?: RoundMcp;
    readonly checkGoal?: import("./prologue-board-view.js").GoalCheck;
    readonly secondLook?: NonNullable<AgentStartExecution["secondLook"]>;
    /** What the round can do itself of what a goal may ask for besides its tasks (`goalAbles`). */
    readonly ables?: readonly import("./prologue-board-view.js").GoalAsk[];
    /** The person's own words opened it. */
    readonly asked?: boolean;
    /** A conversation's own round only: aborted once it is stopped, revoked or over. */
    readonly signal?: AbortSignal }>;
  /** Run ids started during this adapter process lifetime; historical restore only reads earlier processes. */
  readonly sessionRuns: Set<string>;
  /** Which session each run belongs to, and the run ref, so "allow in this app this round" binds to that run. */
  readonly runSessions: Map<string, string>;
  readonly runRefs: Map<string, ExactRef<"run">>;
  readonly reviewEffects: Map<string, ExactRef<"effect">>;
  readonly settledRuns: SettledRuns;
  /** Who hears of a picture a round took for the person (the run store, which shows it on its view). */
  readonly pictureListeners: Set<PictureListener>;
  /** Who hears what a round's look waits for, and that it no longer does (the run store, likewise). */
  readonly surfaceWaits: Set<SurfaceWaitListener>;
  /** Who hears what a round's checks came to (the run store, likewise). */
  readonly checkListeners: Set<CheckListener>;
  /** Who hears what a look at a round's work has come to (the run store, likewise). */
  readonly lookListeners: Set<import("./prologue-second-look.js").LookListener>;
  /** Steps a check of the person's wants them asked about, by run and tool call: no standing allow answers those. */
  readonly askedSteps: Set<string>;
  readonly laterSteps: LaterSteps;
  readonly commandEvents: Map<string, CommandEvent[]>;
  /** SDK handles are immutable. A retry or cancellation replaces the handle and cannot inherit this read failure. */
  readonly unconfirmedQueues: WeakSet<import("@prologue/sdk").SubagentHandle>;
  /** Sessions of other tools, by their key: what their service told of them since the runtime started. */
  readonly toldSessions: Map<string, import("@molis-ai/molis-work-contracts/services/agent-host").AgentFollowedSession & import("@molis-ai/molis-work-contracts/services/agent-host").AgentFollowedNews>;
  /** Told whose conversation's board reads differently though nothing was written on it: a queued sub-task, its goal, a round that ended. */
  readonly viewChanges: Set<(session: string) => void>;
  readonly subagentBridgeErrors: Map<string, Record<string, string>>;
  /** Each session's main round running now, for messages that should reach it at once. */
  readonly liveSessions: Map<string, string>;
  /** Each running round's own pre-dispatch check, asked again before every child it dispatches. */
  readonly dispatchChecks: Map<string, DispatchGuard>;
  /** Runs' first-dispatch bindings; invoked before the SDK freezes the child's first run. */
  readonly childSlots: Map<string, Awaited<ReturnType<NonNullable<AgentStartExecution["childSlot"]>>>>;
  /** Per conversation, whom its latest round may hand a small piece to: Characters by id, and the tools of a helper that has none. */
  readonly childRoles: Map<string, { readonly characters: readonly string[]; readonly helper?: readonly string[] }>;
  readonly childAdmissions: Map<string, NonNullable<import("./prologue-collaboration.js").DispatchChecks["onAdmitted"]>>;
  readonly subagentListeners: Set<(parentRunId: string, kind?: "delta") => void>;
  readonly childActionControllers: Map<string, AbortController>;
  /** Each sub-task's own text reader. The runtime hands a child its parent's round tools, and those come before what is bound to its session. */
  readonly childReaders: Map<string, DynamicTool>;
  /** Who hears each model request the runtime's rounds send (the run store, which records it against its round). */
  readonly modelRequests: Set<(request: ModelRequestObserved) => void>;
  /** Who hears that the Host puts a question of its own to the person for a round, and that it is over (the run store: the round waits for approval meanwhile). */
  readonly personAsks: Set<PersonAskListener>;
  /** By conversation, the question it stands at before its next step: called, the question is taken back unanswered and the step begins. */
  readonly stepLets: Map<string, () => void>;
}

export type SurfaceWaitListener = (run_id: string, waiting: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSurfaceWait | null) => void;
export type PictureListener = (run_id: string, picture: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunPicture) => void;
export type CheckListener = (run_id: string, checks: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRoundChecks) => void;
export type PersonAskListener = (run: AgentRunRef, review_id: string, asking: boolean, kind: string) => void;

export function createRoundState(): RoundState {
  return {
    sessions: new Map(), actionToolSessions: new Set(), gatewayRuns: new Map(), gatewayKnown: new Map(), gatewayOffered: new Map(),
    gatewayHooks: new Set(), actionReviews: new Map(), writeChecks: new Map(), landedLooks: new Map(),
    replyScopes: new Map(), replyIds: new Map(), sourceLinks: new Map(), heldSteps: new Set(), actionControllers: new Map(), runRoots: new Map(), activeRuns: new Map(), sessionRuns: new Set(), runSessions: new Map(),
    runRefs: new Map(), toldSessions: new Map(), reviewEffects: new Map(), settledRuns: new SettledRuns(), pictureListeners: new Set(), surfaceWaits: new Set(), checkListeners: new Set(), lookListeners: new Set(), askedSteps: new Set(), laterSteps: new LaterSteps(), commandEvents: new Map(), subagentBridgeErrors: new Map(), unconfirmedQueues: new WeakSet(), viewChanges: new Set(),
    liveSessions: new Map(), dispatchChecks: new Map(), childSlots: new Map(), childRoles: new Map(), childAdmissions: new Map(), subagentListeners: new Set(), childActionControllers: new Map(), childReaders: new Map(), modelRequests: new Set(), personAsks: new Set(), stepLets: new Map(),
  };
}

export const sameRef = (a: { kind?: unknown; id?: unknown; revision?: unknown } | undefined, b: { kind: string; id: string; revision: number }) =>
  a?.kind === b.kind && a.id === b.id && a.revision === b.revision;

export function unexecutedApprovalCallOf(
  runtime: Runtime,
  run: { readonly session_id: string; readonly run_id: string },
  waiting: import("./prologue-stream.js").PrologueApprovalWaiting,
): string | undefined {
  if (waiting.effect_revision === undefined || waiting.pending_revision === undefined) return undefined;
  const effectRef = { kind: "effect" as const, id: waiting.effect_id, revision: waiting.effect_revision };
  const effect = runtime.effects.get(effectRef), pending = effect?.pending, origin = effect?.proposal.origin;
  if (!effect || !pending || !sameRef(effect.ref, effectRef) || pending.kind !== "effect-approval"
    || pending.ref.id !== waiting.pending_id || pending.ref.revision !== waiting.pending_revision
    || !pending.effectRef || !sameRef(pending.effectRef, effectRef) || pending.state === "settled"
    || !["awaiting-approval", "cancelled", "denied"].includes(effect.state)
    || origin?.session !== run.session_id || origin.run !== run.run_id
    || pending.origin?.session !== run.session_id || pending.origin.run !== run.run_id
    || pending.origin?.toolCall !== origin.toolCall) return undefined;
  return origin.toolCall;
}

/** A text resource the person brought, read whole (bounded at 1 MiB). */
export async function readResourceText(runtime: Runtime, ref: ExactRef<"resource">): Promise<string> {
  const handle = runtime.resources.inspect(ref);
  if (!handle || handle.mediaKind !== "text" || !Number.isSafeInteger(handle.byteLength) || handle.byteLength < 0
    || handle.byteLength > 1024 * 1024) throw agentErrors.capability_unavailable("Text input resource is unreadable", { key: "workbench.prologue.error.text-unreadable" });
  const bytes = new Uint8Array(handle.byteLength);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const requested = Math.min(64 * 1024, bytes.byteLength - offset);
    const chunk = await runtime.resources.readChunk(ref, offset, requested);
    if (chunk.offset !== offset || !chunk.bytes.byteLength || chunk.bytes.byteLength > requested) throw agentErrors.capability_unavailable("Invalid text input chunk", { key: "workbench.prologue.error.text-unreadable" });
    bytes.set(chunk.bytes, offset); offset += chunk.bytes.byteLength;
    if (chunk.done !== (offset === bytes.byteLength)) throw agentErrors.capability_unavailable("Text input length mismatch", { key: "workbench.prologue.error.text-unreadable" });
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** An execution resource (a review, a receipt), read whole and exactly, as JSON; anything short or out of order is refused. */
export async function readResource(runtime: Runtime, ref: ExactRef<"resource">) {
  const handle = runtime.resources.inspect(ref);
  if (!handle || handle.byteLength > 8 * 1024 * 1024) throw new Error("Complete execution resource unavailable");
  return JSON.parse(new TextDecoder().decode(await readResourceBytes(runtime, handle)));
}

/** Every byte of a kept resource, in order. */
export async function readResourceBytes(runtime: Pick<Runtime, "resources">, { ref, byteLength }: { readonly ref: ExactRef<"resource">; readonly byteLength: number }): Promise<Uint8Array> {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const chunk = await runtime.resources.readChunk(ref, offset, Math.min(64 * 1024, bytes.byteLength - offset));
    if (chunk.offset !== offset || !chunk.bytes.byteLength || offset + chunk.bytes.byteLength > bytes.byteLength) throw new Error("Invalid execution resource chunk");
    bytes.set(chunk.bytes, offset); offset += chunk.bytes.byteLength;
    if (chunk.done && offset !== bytes.byteLength) throw new Error("Execution resource ended early");
  }
  return bytes;
}

/** Translate the Host vocabulary at the SDK boundary; unknown tools fail before a Run. */
/** The SDK's coding tools: a round binds them with Work's own runners, so they are not in the SDK's system closed set. */
const CODING_TOOL_NAMES: ReadonlySet<string> = new Set(Object.values(CODING_TOOLS).map(tool => tool.name));

export function prologueToolName(name: string): string {
  const translated = agentTool(name)?.runtime_name;
  const known = translated !== undefined && ((SYSTEM_TOOL_NAMES as readonly string[]).includes(translated) || CODING_TOOL_NAMES.has(translated));
  if (!translated || !known) {
    throw agentErrors.capability_unavailable("Unknown Prologue tool", { key: "common.error.invalid" });
  }
  return translated;
}

/** Publish the actual instructions before handing their exact reference to Character. */
export async function stageInstructions(
  sdk: Pick<Runtime, "resources">,
  instructions: string, maxChars = DEFAULT_ASSISTANT_BUDGETS.instructionChars,
): Promise<ExactRef<"resource"> | undefined> {
  if (instructions.length > maxChars) {
    throw agentErrors.capability_unavailable("Round instructions exceed the character limit", { key: "workbench.prologue.error.instruction-limit", args: { limit: maxChars } });
  }
  if (instructions.trim() === "") return undefined;
  return stageTextResource(sdk, instructions, "role-instructions");
}

export async function stageTextResource(sdk: Pick<Runtime, "resources">, text: string, label: string): Promise<ExactRef<"resource">> {
  const bytes = new TextEncoder().encode(text);
  const stage = sdk.resources.stage({
    mediaKind: "text",
    byteLength: bytes.byteLength,
    label,
  });
  try {
    stage.write(bytes);
    return (await stage.publishDurable()).ref;
  } catch (error) {
    stage.discard();
    throw error;
  }
}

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
  /** The model thinks before answering: adaptive, or within a budget. Absent means off. */
  thinking?: ModelThinking;
  /** Thinking is off and the person marked this model as taking an explicit "off". Absent: no thinking field is sent for off. */
  thinking_off?: true;
  /** The person marked this model as taking a reasoning effort; only then may a round choose one. */
  reasoning_effort?: true;
  /** What the model settings say about seeing images. Absent means unknown — never guessed. */
  vision?: boolean;
  /** What the catalog knows of how this service reads a request. Absent: nothing beyond the protocol. */
  wire?: import("../model-dispatch.js").ModelWireTraits;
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
  /** What this round's model may look at in the side panel (`RoundSight`): another model takes over what it was given. */
  readonly sight?: RoundSight;
  /** Later model calls of this Run go to this target, from its next model boundary. Absent where the runtime cannot. */
  switchModel?(target: Pick<PrologueModelConfiguration, "protocol" | "endpoint" | "model" | "credential_ref"> & { provider_id: string }, beforeAccept: () => void): Promise<void>;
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
  readHeldText?: AgentStartExecution["readHeldText"];
  goneSources?: AgentStartExecution["goneSources"];
  keptFromAi?: AgentStartExecution["keptFromAi"];
  delivered_questions?: AgentStartExecution["delivered_questions"];
  work?: AgentStartExecution["work"];
  disposeDispatch?: AgentStartExecution["disposeDispatch"];
  subagentGateway?: AgentStartExecution["subagentGateway"];
  actions?: NonNullable<AgentStartRequest["role"]>["actions"];
  action_gateway?: NonNullable<AgentStartRequest["role"]>["action_gateway"];
  memory_lookup?: NonNullable<AgentStartRequest["role"]>["memory_lookup"];
  subagents?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentFrozenSubagentRole[];
  /** Host provenance, persisted before execution; never credentials or event history. */
  original_input?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput;
  provenance: { frozen: AgentRunView["frozen"]; started_at: string;
    /** Whose work the round is: the Host's alone, so it stands beside what is frozen, which the round's plugin reads. */
    pieces_of_work?: AgentStartExecution["pieces_of_work"];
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
  /** The plugin's own check of the conversation's goal, for this round (prologue-board-view.ts). */
  goal_check?: import("./prologue-board-view.js").GoalCheck;
  second_look?: NonNullable<AgentStartExecution["secondLook"]>;
  refuse_result?: NonNullable<AgentStartExecution["refuseResult"]>;
  compaction?: { prompt: string; above_tokens: number; keep_ratio?: number };
  /** Replies in a row that moved nothing on before the round stops (`AgentFrozenRole.stuck_after`). */
  stuck_after?: number;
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
  /** The wait this round was queued behind; it takes that wait's cell over. */
  queued_wait_id?: string;
  /** The round whose question it brings the kept answer to. */
  answers?: string;
  background_wait_id?: string;
  /** The supplements waiting in the session that this round takes (agent-inputs). */ queued?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInputs;
  /** The session's name as the person sees it. */
  session_title?: string;
  /** What its plugin's page knows it by. */
  session_item?: string;
  /** The Host gave the round the side panel's browser and the computer, for as long as this says so (`AgentFrozenRole.side_panel`). */
  side_panel?: () => boolean;
  /** It would have, had the person not taken the plugin's permission for it back (`AgentFrozenRole.side_panel_off`). */
  side_panel_off?: true;
  /** Who starts the round (`AgentFrozenRole.started_by`). */
  started_by?: "person" | "job" | "telling";
  /** The pick of a role it was started with at hand (`AgentStartExecution.saw_pick`). */
  saw_pick?: string;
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
  collaboration?: import("@molis-ai/molis-work-contracts/services/agent-collaboration").AgentCollaborationPort;
  /** The session's queue for the next round; absent where the runtime keeps none. */ queue?: SessionQueue;
  background?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentBackgroundCapability;
  /** Each conversation's task board as a person reads it (91-2T), by session; the adapter adds what the rounds on it are asking. */
  conversationBoard?: import("./prologue-board-view.js").ConversationBoardPort;
  conversation?: Omit<import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentConversationCapability, "compact"> & {
    /** `starting`: whether a round of this session is on its way. It is asked just before the compaction takes hold. */
    compact(session: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionRef, compaction: import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentCompactionChoice,
      execution: import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentCompactionExecution, starting: () => boolean): Promise<import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentConversationCompactResult>;
    /** What compacting a session between its rounds came to, as its index has it. */
    compactions(sessionId: string): import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentConversationCompactions | undefined;
  };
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
  /** This runtime tells a round the Skills chosen for it. */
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
  /** Hear each question the Host puts to the person for a round (`askPerson`), and its end. */
  listenPersonAsks?(listen: PersonAskListener): () => void;
  /** Hears of each picture a round takes for the person, once it is kept. */
  listenPictures?(listen: PictureListener): () => void;
  /** Hears what a round waits for before it can look at the page or the computer; null once it goes on. */
  listenSurfaceWaits?(listen: SurfaceWaitListener): () => void;
  listenChecks?(listen: CheckListener): () => void;
  listenLooks?(listen: import("./prologue-second-look.js").LookListener): () => void;
  /** What a look that goes on with that round has come to so far. */
  lookNow?(run_id: string): import("@molis-ai/molis-work-contracts/services/agent-second-look").AgentSecondLook | undefined;
  /** Hears that a command a run left in the background ended. */
  listenBackgroundEnds?(listen: (run: string) => void): () => void;
  /** How the commands a run left in the background ended, by the calls that started them (`backgroundEnds`). */
  backgroundEnds?(run: AgentRunRef, activity: readonly import("@molis-ai/molis-work-contracts/services/agent-host").AgentToolActivity[]): Readonly<Record<string, import("@molis-ai/molis-work-contracts/services/agent-host").CommandEnd>>;
  /** One of a round's pictures, for the person. */
  readPicture?(run: AgentRunRef, picture_id: string): Promise<{ media_type: string; bytes: Uint8Array }>;
  /** Hears that the person said what became of a run's write nobody knew the outcome of. */
  listenSettledRuns?(listen: (run: string, step?: SettledStep) => void): () => void;

  /** What the conversation's work had come to before this round (`AgentRunView.before`). */
  workBefore?(run: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunView): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").WorkBefore | undefined>;
  readCommandOutput?(sessionId: string, ref: AgentCommandOutputRef): Promise<AgentCommandOutput>;
  /** The Host's original gateway refusals (label and code) and SDK approval decisions, addressed by this run and its call ids. */
  readToolFailures?(run: AgentRunRef): Promise<import("./prologue-stream-helpers.js").ToolFailureRecords>;
  sessions: {
    lifecycle?: AgentRuntimeAdapter["sessionLifecycle"];
    create(input: AgentCreateSessionRequest, execution?: AgentStartExecution): Promise<{ ref: { id: string } }>;
    stageSupplement?(sessionId: string, identity: string, facts: import("../material-instructions.js").SupplementContext, check?: () => void): Promise<void>;
    originalInput?(sessionId: string, input: Pick<AgentStartRequest, "original_input" | "continued_from">): Promise<import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput | undefined>;
    readOriginalInput?: AgentRuntimeAdapter["readOriginalInput"];
    inputIdByKey?(sessionId: string, key: string): Promise<string | undefined>;
    notify?: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentInputsPort["notify"];
    locateInput?(sessionId: string, inputId: string): Promise<SupplementaryLocation | undefined>;
    restore?(sessionId: string): Promise<PrologueRestoredSession | undefined>;
    /** The sessions of these owners' (`AgentRuntimeAdapter.sessionsOf`), and one of them. */
    listOf?: AgentRuntimeAdapter["sessionsOf"];
    listed?: AgentRuntimeAdapter["sessionOf"];
    conversationOf?: AgentRuntimeAdapter["conversationOf"];
    search?: AgentRuntimeAdapter["searchSession"];
    /** Same owner/recovery checks as restore, without restoring historical controls or retaining transcripts. */
    readStatus?(sessionId: string): Promise<{
      owner: AgentSessionView["owner"];
      recovery?: AgentSessionView["recovery"];
      latest?: PrologueRestoredSession["runs"][number];
      planned?: AgentRunRef;
      /** `AgentSessionStatus.goes_on_runs`. */ goes_on_runs: string[];
      forked_from?: PrologueRestoredSession["forked_from"];
    } | undefined>;
    /** `AgentSessionView.unsettled_write`; answered at once while no write is unknown. */ unsettledWrite?(sessionId: string): false | Promise<boolean>;
    /** `AgentRuntimeAdapter.unsettledBelow`. */ unsettledBelow?(sessionId: string): Promise<readonly string[]>;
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
    memory_context?: Pick<AgentRecalledMemory, "consumer" | "usage" | "spaces" | "current_scene"> & { carried?: string[] };
    stop_intent?: "stopped" | "cancelled";
    /** Why the Host stopped this run itself, when it did. */ stop_reason?: string;
    stop_category?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStopCategory;
    /** The runtime holds this run as finished (sealed), whatever its saved progress shows. */
    terminal?: boolean;
    /** The original SDK effect still has no verified result. */
    uncertain_effect?: true;
    /** What the person said since became of this run's writes nobody knew the outcome of. */
    settled_steps?: readonly SettledStep[];
    pictures?: AgentRunView["pictures"];
    checks?: AgentRunView["checks"];
    /** Parked at a normal shutdown on an answerable pure Q&A question with no uncertain effects. */
    parked?: true;
    timing?: PrologueRunTiming;
    original_questions?: Array<{ pending_id: string; pending_revision: number; kind: string; why: string }>;
    /** The Host's own refusals of this run's calls, by call id. */
    tool_refusals?: import("./prologue-stream-helpers.js").ToolFailureRecords;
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
  answerPending?(run: AgentRunRef, answer: Extract<AgentRunControl, { kind: "answer" }>, fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer,
    heard?: { readonly what: true | "written"; keep(add: (held: import("./prologue-questions.js").HeardAnswers | undefined) => import("./prologue-questions.js").HeardAnswers): void }): Promise<"delivered" | "queued">;
  /**
   * Narrows the matrix further. Writes and commands stay off until the
   * approval bridge is attached for this Runtime.
   */
  capabilities?: Partial<AgentRuntimeCapabilityMatrix>;
  now?: () => Date;
}
