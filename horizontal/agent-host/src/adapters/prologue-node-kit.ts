import { DEFAULT_ASSISTANT_BUDGETS, type AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AsyncLocalStorage } from "node:async_hooks";
import { CODING_TOOLS, SYSTEM_TOOL_NAMES, type ExactRef, type ModelDispatchAttempt, type ModelEvent, type ModelRequestObserved, type PolicySnapshot, type Runtime, type Skill } from "@prologue/sdk";
import type { createNodeHost } from "@prologue/sdk/node";
import type { McpDispatch } from "./prologue-mcp-dispatch.js";
import type { RoundMcp } from "./prologue-round-mcp.js";
import type { AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentWriteChecks } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PrologueAdapterPorts, PrologueStartInput } from "./prologue.js";
import { agentErrors } from "../errors.js";
import type { HostMcpConnection, SaveMcpConnection } from "./prologue-mcp.js";
import type { PrologueSurfacePorts } from "./prologue-surfaces.js";
import type { AgentReviewQueue } from "../reviews.js";
import type { ReplyScope } from "./prologue-reply-ids.js";
import { agentTool } from "../tool-catalog.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import type { PrologueWorkDelegation } from "./prologue-delegations.js";

/**
 * What the parts of the Node composition share (W4-06 split `initializePrologueNodeAdapter` into them): the adapter's
 * options, what the rounds keep beside the SDK in memory, and the few helpers every part uses.
 */

export type CredentialChannel = "model" | "mcp";

export interface PrologueNodeAdapterOptions extends PrologueAdapterPorts {
  /**
   * The Host's one unified permission service (batch 113 P3b / P1-05): required; work delegations converge onto it
   * (`check` / `recordActionGrant` / `revocationSignal`) with zero parallel ledger or in-memory fallback.
   */
  permissions: import("@molis-ai/molis-work-contracts/platform/permissions").UnifiedPermissionService;
  /**
   * The Host's answer to the runtime's board rule: may a conversation read or write a board of this project. The Host
   * answers it with its unified permission check (prologue-conversation-board.ts `access`).
   */
  boardPermission: import("./prologue-conversation-board.js").BoardPermission;
  /** SDK configuration is fixed when the Home starts its runtime. */
  budgets?: AssistantBudgets;
  /**
   * The Host's one price lookup (75-A, decision 99 ⑥, M-05), read for each request whose provider sent no cost, by the request's protocol,
   * model and origin. Absent, or no price for that model: only a provider's own cost is kept, never a guess.
   */
  modelPrice?(target: { readonly protocol: string; readonly model: string; readonly origin: string }): import("@molis-ai/molis-work-contracts/modules/model-providers").ModelPrice | undefined;
  /** Reads the personal model-stream idle setting when a round starts. */
  modelIdleMinutes?(): number | undefined;
  /**
   * Reads the person's execution reminder switches (`agent.execution_reminders`, 62-4B-1f): once when the runtime is created, for the
   * runtime's own repeat notices, and once when each round starts, for the platform's reminders. Absent: every switch at its default.
   */
  executionReminders?(): import("@molis-ai/molis-work-contracts/services/agent-execution-reminders").AgentExecutionReminders | undefined;
  /** App taxonomy and live memory authority; absent means memory is unavailable. */
  memory?: import("./prologue-memory-authority.js").PrologueMemoryOptions;
  /** Optional cross-task source selection before a full snapshot, subject to the SDK's session and memory policy. */
  beforeCompaction?: import("@prologue/sdk").BeforeCompaction;
  /** Host-owned surface; absence keeps all writes unavailable. */
  reviewQueue?: AgentReviewQueue;
  questionTypes?: readonly import("@molis-ai/molis-work-contracts/services/agent-interaction").AgentQuestionType[]; // typed types every interface showing questions renders; absent or empty: the plain question
  /** The kinds a reference question may ask for, each with its owner's name (T2); offered only with the "reference" type. */
  referenceKinds?: ReadonlyArray<{ kind: string; title: string }>;
  /** Each round's own kinds, from its project's installed plugins (BL-152); absent or empty: the Runtime's `referenceKinds`. */
  referenceKindsFor?: import("./prologue-reference-kinds.js").ReferenceKindsFor;
  /** Reads each object a person picked for a reference question again from its owner before the answer goes on, for its label (S-26); absent: refused. */
  readReferences?: import("./prologue-questions.js").ReferenceReader;
  /**
   * The side panel's browser pages (specs/archive/side-panel): attached to a round its Host caller gave the panel (`side_panel`) in their project, looked at and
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
  /** App identity Prologue records against this Runtime's work. */
  app: { readonly appId: string; readonly appVersion: string };
  /** Where the Node host keeps its own storage. A Host fact, never surfaced to Plugins. */
  storageRoot: string;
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
export type DispatchControl = ReviewDecisionControl & { readonly mcp?: McpDispatch; readonly modelIdleMs?: number; prepareDispatch?: DispatchGuard; bindModelDispatch?(callId: string, idle: () => boolean): (() => void) | undefined;
  /** A single call's check of the exact target before each model send (104-1): a backup's binding is rechecked as the primary's is. */
  approveModelAttempt?(attempt: ModelDispatchAttempt): Promise<void> };
export type DispatchGuards = AsyncLocalStorage<DispatchControl>;
export type CommandEvent = Extract<ModelEvent, { type: "command-receipt" }>;

/** What the rounds of this runtime keep beside the SDK, in memory, by session or by run. */
export interface RoundState {
  childPromptDispatch?: import("../model-dispatch.js").ChildPromptDispatch;
  readonly registeredMethods: Map<string, Skill>;
  readonly sessions: Map<string, ExactRef<"session">>;
  readonly actionToolSessions: Set<string>;
  /** The gateway a session's latest round runs with, for describing a held change to the person. */
  readonly gatewayRuns: Map<string, NonNullable<PrologueStartInput["action_gateway"]> & { declare?(view: ActionView): void }>;
  /** Per session, the capability ids the round now running has seen offered (its replies do not show them to the person). */
  readonly gatewayKnown: Map<string, Set<string>>;
  /** Per session, the exact identities the round now running has seen offered (so one gone later reads as taken away). */
  readonly gatewayOffered: Map<string, Set<string>>;
  readonly gatewayHooks: Set<string>;
  readonly actionReviews: Map<string, PrologueActionReviews>;
  /** What the check before review found for a proposed write, by session, path and the exact text (prologue-write-checks.ts). */
  readonly writeChecks: Map<string, AgentWriteChecks>;
  /** Per session, whose words its round replies in; per run, the identifiers its results handed the model (prologue-reply-ids.ts). */
  readonly replyScopes: Map<string, ReplyScope>;
  readonly replyIds: Map<string, Set<string>>;
  /** Rounds whose next step the person did not let start: they take up no other, and their conversation's goal waits. */
  readonly heldSteps: Set<string>;
  readonly actionControllers: Map<string, AbortController>;
  readonly runRoots: Map<string, ExactRef<"authorized-root">>;
  readonly activeRuns: Map<string, { readonly selectPrompt?: import("../model-dispatch.js").SelectPrompt; live(): boolean; assertAuthority(): void;
    /** The Host's own note at the conversation's tail, as an app input; a platform reminder carries its facts. Answers the id the round took it under. */
    steer(text: string, prompt: import("@molis-ai/molis-work-contracts/platform/model-prompts").OwnedPrompt, reminder?: import("@molis-ai/molis-work-contracts/services/agent-execution-reminders").AgentExecutionReminderFacts): Promise<string>;
    usePolicy?(id: string, assertCurrent: () => void): void; useExact?(id: string, control: ReviewDecisionControl): void;
    stop?(): Promise<void>; readonly policy?: PolicySnapshot; readonly work?: PrologueWorkDelegation; readonly workSelection?: boolean; readonly mcp?: RoundMcp;
    readonly checkGoal?: import("./prologue-goals.js").GoalCheck;
    /** A conversation's own round only: aborted once it is stopped, revoked or over. */
    readonly signal?: AbortSignal }>;
  /** Run ids started during this adapter process lifetime; historical restore only reads earlier processes. */
  readonly sessionRuns: Set<string>;
  /** Which session each run belongs to, and the run ref, so "allow in this app this round" binds to that run. */
  readonly runSessions: Map<string, string>;
  readonly runRefs: Map<string, ExactRef<"run">>;
  readonly reviewEffects: Map<string, ExactRef<"effect">>;
  readonly commandEvents: Map<string, CommandEvent[]>;
  /** SDK handles are immutable. A retry or cancellation replaces the handle and cannot inherit this read failure. */
  readonly unconfirmedQueues: WeakSet<import("@prologue/sdk").SubagentHandle>;
  readonly queueChanges: Set<(session: string) => void>;
  readonly subagentBridgeErrors: Map<string, Record<string, string>>;
  /** Each session's main round running now, for messages that should reach it at once. */
  readonly liveSessions: Map<string, string>;
  /** Each running round's own pre-dispatch check, asked again before every child it dispatches. */
  readonly dispatchChecks: Map<string, DispatchGuard>;
  /** Runs' first-dispatch bindings; invoked before the SDK freezes the child's first run. */
  readonly childSlots: Map<string, Awaited<ReturnType<NonNullable<AgentStartExecution["childSlot"]>>>>;
  readonly childAdmissions: Map<string, NonNullable<import("./prologue-collaboration.js").DispatchChecks["onAdmitted"]>>;
  readonly subagentListeners: Set<(parentRunId: string, kind?: "delta") => void>;
  readonly childActionControllers: Map<string, AbortController>;
  /** Who hears each model request the runtime's rounds send (the run store, which records it against its round). */
  readonly modelRequests: Set<(request: ModelRequestObserved) => void>;
}

export function createRoundState(): RoundState {
  return {
    registeredMethods: new Map(), sessions: new Map(), actionToolSessions: new Set(), gatewayRuns: new Map(), gatewayKnown: new Map(), gatewayOffered: new Map(),
    gatewayHooks: new Set(), actionReviews: new Map(), writeChecks: new Map(),
    replyScopes: new Map(), replyIds: new Map(), heldSteps: new Set(), actionControllers: new Map(), runRoots: new Map(), activeRuns: new Map(), sessionRuns: new Set(), runSessions: new Map(),
    runRefs: new Map(), reviewEffects: new Map(), commandEvents: new Map(), subagentBridgeErrors: new Map(), unconfirmedQueues: new WeakSet(), queueChanges: new Set(),
    liveSessions: new Map(), dispatchChecks: new Map(), childSlots: new Map(), childAdmissions: new Map(), subagentListeners: new Set(), childActionControllers: new Map(), modelRequests: new Set(),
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
  const bytes = new Uint8Array(handle.byteLength);
  let offset = 0;
  while (offset < bytes.byteLength) {
    const chunk = await runtime.resources.readChunk(ref, offset, Math.min(64 * 1024, bytes.byteLength - offset));
    if (chunk.offset !== offset || !chunk.bytes.byteLength || offset + chunk.bytes.byteLength > bytes.byteLength) throw new Error("Invalid execution resource chunk");
    bytes.set(chunk.bytes, offset); offset += chunk.bytes.byteLength;
    if (chunk.done && offset !== bytes.byteLength) throw new Error("Execution resource ended early");
  }
  return JSON.parse(new TextDecoder().decode(bytes));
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
