import type { ChildPromptDispatch } from "../model-dispatch.js";
import { childSetup } from "./prologue-round-children.js";
import { type Runtime, type PriceEstimator, DEFAULT_CONTEXT_WINDOW_TOKENS, createRuntime, type ConditionCheckers, type ExactRef, type MemoryPolicyConfig, type ModelAnswerReader, type ModelRequestObserved, type QueuedTask, type QueueWorkResult } from "@prologue/sdk";
import type { PrologueApprovalBridge, PrologueCredentialBridge } from "./prologue-approvals.js";
import type { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import { type PrologueEffects, assertJudgedRuntimeHost } from "./prologue-effects.js";
import type { createPrologueMcpLibrary } from "./prologue-mcp.js";
import type { createPrologueMemory } from "./prologue-memory.js";
import type { createSessionMessages } from "./prologue-messages.js";
import { type ConversationBoards, workPaths } from "./prologue-conversation-board.js";
import type { createWorkGraphs, createPrologueWaits } from "./prologue-work-graphs.js";
import type { createConfirmedPlanBoards } from "./prologue-confirmed-plan.js";
import { type PrologueSurfaces, surfaceRules } from "./prologue-surfaces.js";
import type { PrologueStartInput, PrologueRuntimePort } from "./prologue.js";
import { type DispatchGuards, type PrologueNodeAdapterOptions, type RoundState, type NodeHost, readResource, stageTextResource, unexecutedApprovalCallOf } from "./prologue-node-kit.js";
import { type SessionIndexStore, sameSessionOwner, type SessionIndex } from "./prologue-session-index.js";
import type { WorkLifetimes } from "../work-lifetimes.js";
import type { RoundResourceExpiry } from "./prologue-round-setup.js";
import { childWork, type AgentCommandOutputRef, type AgentRunRef, type AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type ContinuationStarts, createCollaborationHost, type DispatchChecks } from "./prologue-collaboration.js";
import { type createPrologueRecovery, conversationPort } from "./prologue-recovery.js";
import type { createPrologueSchedule } from "./prologue-checkers.js";
import { agentErrors } from "../errors.js";
import { awaitedFromBelow } from "../above.js";
import type { SavedRefusal } from "./prologue-refusals.js";
import { PRIORITY, hostNote } from "../run-prompts.js";
import { backgroundEnds } from "./prologue-common.js";
import { runLineage } from "./prologue-subagents.js";
import type { ModelPrice } from "@molis-ai/molis-work-contracts/services/models";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { matchCommandReceipts, readCommandReceipt } from "./prologue-run-store.js";
import { conversationBoardPort, type goalVerifier } from "./prologue-board-view.js";
import { GOAL_VERIFIER } from "./prologue-goal.js";
import type { ReviewDecisionStore } from "../review-decisions.js";
import { readPendingQuestion, QUESTIONNAIRE_OVERRIDES } from "./prologue-questions.js";
import { createHash } from "node:crypto";
import type { TrackTextRun } from "./prologue-inference.js";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { HOST_GOVERNED_TOOLS } from "./prologue-action-gateway.js";
import { createPrologueImageIntake } from "./prologue-images.js";
import { createProloguePluginOperations, PLUGIN_OPERATION_REVIEW_RULE } from "./prologue-plugin-operations.js";
import { compactConversation } from "./prologue-compact-session.js";
import { startPrologueRun } from "./prologue-run.js";
import { agentExecutionRules } from "./prologue-action-tools.js";
import { RUN_MATERIAL_BYTES } from "./prologue-frozen.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { createPrologueMemoryAuthority } from "./prologue-memory-authority.js";
import { nodeSubagentsPort } from "./prologue-subagent-continuation.js";
import { askHandout } from "./prologue-person-asks.js";
import { readPicture } from "./prologue-pictures.js";
import { sessionsPort } from "./prologue-sessions-port.js";

/** What every stage of a round is given: the runtime, the Host's ports and the live state, and the shapes the stages hand each other. */

export interface RunDeps {
  readonly runtime: Runtime;
  /** Per-invocation commit checks (prologue-effects): the SDK's writes in a call re-check the caller first. */
  readonly effects: PrologueEffects;
  readonly memoryAuthority: ReturnType<typeof import("./prologue-memory-authority.js").createPrologueMemoryAuthority>;
  readonly options: PrologueNodeAdapterOptions;
  readonly state: RoundState;
  readonly index: SessionIndexStore;
  readonly dispatchGuards: DispatchGuards;
  readonly surfaces: () => PrologueSurfaces | undefined;
  /** Whether a conversation's work may reach the network, and the conversation's own switch for it. */
  readonly network: import("./prologue-network.js").RoundNetwork;
  /** What a conversation's rounds did, as far as they bear on one another (checks/work-rounds.ts). */
  readonly workRounds: import("../checks/work-rounds.js").WorkPorts;
  /** How the commands of a conversation stand with what its work has changed (checks/work-standing.ts). */
  readonly workStandings: import("../checks/work-standing.js").WorkStandings;
  /** The person's checks of the folders rounds work in; none where no permission service or folder owner is given. */
  readonly folderChecks: import("./prologue-checks.js").RoundChecks | undefined;
  /** Whether a round may write nothing now because of a write of its group (`heldByGroup`). */
  readonly heldByGroup: (session: string, run: string | undefined, to?: import("./prologue-work-lifetimes.js").HandedTo) => Promise<boolean>;
  readonly mcpLibrary: ReturnType<typeof createPrologueMcpLibrary>;
  readonly platformMemory: ReturnType<typeof createPrologueMemory>;
  readonly credentials: PrologueCredentialBridge;
  readonly stepBoards: ReturnType<typeof createConfirmedPlanBoards>;
  readonly changeBoard: import("./prologue-board-changes.js").BoardChanges;
  readonly conversationBoards: ConversationBoards;
  readonly workGraphs: ReturnType<typeof createWorkGraphs>;
  readonly messages: ReturnType<typeof createSessionMessages>;
  readonly waitsPort: ReturnType<typeof createPrologueWaits>;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  readonly approvals: PrologueApprovalBridge | undefined;
  readonly workLifetimes: WorkLifetimes;
  /** A round's large tool outputs go back to the pool a while after the round ends. */
  readonly roundResources: RoundResourceExpiry;
  /** Tracks ephemeral compaction model runs so `assertDirectoriesIdle` never flags them as ownerless writes (P1-14). */
  readonly trackTextRun?: import("./prologue-inference.js").TrackTextRun;
}

export type Started = Awaited<ReturnType<Runtime["startAgentRun"]>>;

export type Session = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;

export type ChildRole = NonNullable<PrologueStartInput["subagents"]>[number];

export type ChildDispatches = {
  readonly prepared: Map<string, ReturnType<ChildPromptDispatch>>;
  readonly runs: Map<string, ReturnType<ChildPromptDispatch>["sent"]>;
};

export type ChildMaterials = Awaited<ReturnType<typeof childSetup>>["childMaterials"];

/** What the port's parts are given beside a round's own: the node host and the Home's long-lived services. */

export interface PortDeps extends RunDeps {
  readonly host: NodeHost;
  readonly starts: ContinuationStarts;
  readonly schedule: ReturnType<typeof createPrologueSchedule>;
  readonly effects: PrologueEffects;
  readonly recovery: ReturnType<typeof createPrologueRecovery>;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  readonly readQuestion: (run: AgentRunRef, id: string, revision: number) => ReturnType<Runtime["effects"]["pendings"]["read"]> extends Promise<infer P> ? Promise<NonNullable<P>> : never;
  readonly shutdown: PrologueRuntimePort["shutdown"];
}

/** The runtime's session behind one of ours, or the reason it cannot be read. */
async function openSessionOf(deps: PortDeps, sessionId: string) {
  const index = await deps.index.read(sessionId), session = index && await deps.runtime.sessions.open(index.ref);
  if (!session) throw agentErrors.session_unknown("Cannot open the session for queued input", { key: "workbench.prologue.error.queue-unavailable" });
  return session;
}

/**
 * The runtime the Node composition makes, and the port it hands the adapter (W4-06 split these out of
 * `initializePrologueNodeAdapter`, which now only puts the parts together).
 */

/** The Prologue runtime on the Node host, with the Host's limits, posture and the rules every round runs under. */

// Decision 88: retain the envelope TTL and the upper bound for explicitly timed waits.
const UNBOUNDED_WAIT_HORIZON_MS = 100 * 365 * 24 * 60 * 60 * 1000;
/** A wait on something outside is looked at this often at least: left to the SDK, a look comes ever later, up to an hour after the thing is there. A look only reads and asks no model. */
const LOOK_AT_LEAST_EVERY_MS = 60_000;

/** The runtime's memory layer from the App's policy, at start and each time the App hands over a new one. */
export function nodeMemoryConfig(policy: MemoryPolicyConfig) {
  return { ...policy, modelOrigin: "label" as const, formation: { timeoutMs: UNBOUNDED_WAIT_HORIZON_MS, ...policy.formation } };
}

/** Results that come back this close together wake their session once (AEG-03). */
const CONTINUE_TOGETHER_MS = 1_500;

/**
 * The Runtime is given the effects layer's own host and guard, never the Node host underneath: a refused start's board
 * write is judged in `runtimeHost`'s storage (S-18), so a Runtime on the bare host would let it through. That storage carries a
 * mark only `prologueEffects` sets, so wiring the bare host, or a host whose storage was swapped for the bare one, does not
 * compile. At runtime, `assertJudgedRuntimeHost` also checks identity in `prologueEffects`'s `WeakSet`, so a copy that keeps
 * the mark (`Object.assign`, spread) is rejected synchronously too.
 */
export function createNodeRuntime(options: PrologueNodeAdapterOptions, effects: Pick<PrologueEffects, "runtimeHost" | "storageGuard">, runScheduled: (task: QueuedTask, signal: AbortSignal) => Promise<void | QueueWorkResult>, surfaceHost: () => PrologueSurfaces | undefined, dispatchChecks: DispatchChecks, conditionCheckers: ConditionCheckers, memoryAccess: ReturnType<typeof createPrologueMemoryAuthority>, modelRequests: RoundState["modelRequests"], starts: ContinuationStarts,
  boardAccess: NonNullable<Parameters<typeof createRuntime>[0]["boardAccess"]>, sessionsReach: (from: ExactRef<"session">, to: ExactRef<"session">) => boolean,
  checkGoal: ReturnType<typeof goalVerifier>, modelAnswers: ModelAnswerReader) {
  assertJudgedRuntimeHost(effects?.runtimeHost);
  const budgets = options.budgets ?? DEFAULT_ASSISTANT_BUDGETS;
  return createRuntime({
    app: options.app,
    // The SDK's own model retry policy, stated so single calls use it too (104-1): a passing failure is sent again a bounded number
    // of times before a call gives up or the person's backup takes over. Agent rounds already followed it.
    defaults: { retry: { maxAttempts: 3, baseDelayMs: 500, maxDelayMs: 20_000 } },
    modelAnswers,
    host: effects.runtimeHost,
    storageGuard: effects.storageGuard,
    memoryAuthority: memoryAccess.authority,
    ...(memoryAccess.promotion ? { memoryPromotion: memoryAccess.promotion } : {}),
    ...(memoryAccess.sources ? { memorySources: memoryAccess.sources } : {}),
    // Before each child a round dispatches, the Host asks that round's own check again (specs/prologue-adoption §4.6.10); a
    // continuation that may go on by itself goes to the starter the composition root serves (specs/work-line, result return).
    collaborationHost: createCollaborationHost(dispatchChecks, starts),
    // Which boards a conversation's round may read or write: the conversation boards' rule, answered by the Host (prologue-conversation-board.ts).
    boardAccess,
    // Whether a conversation's goal is reached: its tasks on the board, then its plugin's own check (prologue-board-view.ts).
    objectiveVerifiers: { [GOAL_VERIFIER]: checkGoal },
    // Who a conversation's AI may write to outside its session tree: the Host's one criterion (prologue-messages.ts).
    sessionsReach,
    // What a step may wait on outside the runtime: the Host's checkers, each look checked again against the round (prologue-checkers.ts).
    conditionCheckers,
    // Screenshots leave only after the driver covered password, card and one-time-code fields (spec D10).
    ...(options.surfaces ? { surfaces: { screenshots: "redact" as const,
      redactScreenshot: (bytes: Uint8Array) => { const bound = surfaceHost(); return bound ? bound.redact(bytes) : Promise.reject(new Error("Surface control is not ready")); } } } : {}),
    preset: "local-agent",
    onQueuedWork: runScheduled,
    // Each request a round's loop sends, as the runtime handed it to the Host, for the round's work record (observation, batch 28).
    onModelRequest: request => { for (const listen of modelRequests) { try { listen(request); } catch { /* a listener's fault stays its own */ } } },
    slots: {
      // R8: the SDK slot contract requires a semantic version for this implementation.
      ...(memoryAccess.extractor ? { "memory-extractor": { implementation: "molis-host-memory-extractor", version: "1.0.0", impl: memoryAccess.extractor } } : {}),
    },
    // The SDK requires numeric limits. Leave whole letters and original inputs within the JS string capacity.
    // Background commands belong to the session and keep running after its round (the person's decision).
    // Images from one folder use one intake batch. Prologue also reads this intake limit when mounting a run's text resources.
    // Decision 88 D8: remove the SDK's default 15-minute wall-clock kill across subagents, memory formation, and on-demand reading;
    // model streams are instead guarded by the user-configurable `modelIdleMinutes` idle watchdog.
    config: { orchestration: { board: { maxNodes: Number.MAX_SAFE_INTEGER }, continuationCoalesceMs: CONTINUE_TOGETHER_MS }, ...(options.memory ? { memory: nodeMemoryConfig(options.memory.policy) } : {}), delivery: { defaultTtlMs: UNBOUNDED_WAIT_HORIZON_MS, maxPeopleBodyChars: Number.MAX_SAFE_INTEGER }, session: { maxInputOriginalChars: Number.MAX_SAFE_INTEGER }, background: { outliveRun: true, maxPerSession: budgets.backgroundPerSession }, waits: { maxDeadlineMs: UNBOUNDED_WAIT_HORIZON_MS, external: { maxIntervalMs: LOOK_AT_LEAST_EVERY_MS } }, agent: { maxTurns: budgets.childTurns, maxWallClockMs: UNBOUNDED_WAIT_HORIZON_MS }, skill: { maxBodyChars: Number.MAX_SAFE_INTEGER }, tool: { deferToolSchemasBeyond: budgets.eagerToolSchemas, maxTimeoutMs: Number.MAX_SAFE_INTEGER, observation: { maxLines: budgets.observationLines, maxBytes: budgets.observationBytes }, questionnaire: QUESTIONNAIRE_OVERRIDES, ...(options.questionTypes?.length ? { askUserQuestionTypes: options.questionTypes } : {}),
      ...(options.referenceKinds?.length && options.questionTypes?.includes("reference") ? { askUserReferenceKinds: options.referenceKinds } : {}) }, context: { maxInstructionChars: budgets.instructionChars, maxUntrustedChars: budgets.untrustedChars }, resource: { publish: { maxBytes: RUN_MATERIAL_BYTES.item, maxTotalBytes: 512 * 1024 * 1024 }, intake: { maxItemsPerBatch: Number.MAX_SAFE_INTEGER, maxItemBytes: RUN_MATERIAL_BYTES.item, maxBatchBytes: RUN_MATERIAL_BYTES.batch } }, model: { images: { maxResponseBytes: 40 * 1024 * 1024, maxImageBytes: 20 * 1024 * 1024, maxImages: budgets.imagesPerResponse }, ...(options.modelPrice ? { priceEstimator: runtimePrice(options.modelPrice) } : {}) } },
    network: { model: true, mcp: true, loopback: true },
    posture: { sandbox: options.reviewQueue ? "workspace-write" : "read-only" },
    // A step's wait only says what the step waits for and ends the run; what it rests on is checked when it is registered (prologue-checkers.ts).
    ...(options.reviewQueue ? { approvalPolicy: { tier: "ask-all" as const, allow: [{ what: "tool" as const, name: "board-report" }, { what: "tool" as const, name: "board-wait" }, { what: "tool" as const, name: "session-send" }] }, rules: [...agentExecutionRules,
      // A change through the business gateway always stops for the person's review of its exact input; its reads do not.
      { source: "runtime" as const, effect: "ask" as const, match: { what: "tool" as const, name: GATEWAY_TOOLS.change } },
      // A reversible change the person lets run without asking: the gateway itself refuses any other change on this tool.
      { source: "runtime" as const, effect: "ask" as const, match: { what: "tool" as const, name: GATEWAY_TOOLS.direct } },
      // A plugin's declared reviewed operations (`services.reviews`) always stop for explicit person approval.
      PLUGIN_OPERATION_REVIEW_RULE,
      // A suggestion, a delegated work, a memory: recorded under the Host's own rules and limits, as before, without asking.
      ...HOST_GOVERNED_TOOLS.map(name => ({ source: "runtime" as const, effect: "allow" as const, match: { what: "tool" as const, name } })),
      // The side panel's browser: looking is allowed, every action asks, the person's standing site decisions apply.
      ...(options.surfaces ? surfaceRules() : [])] } : {}),
    require: ["secrets", "network", "clock", "workspace.read", "storage"],
  });
}

/** Plugins' reviewed operations, their decisions kept encrypted in the Host's store. Only when the Host owns a review queue. */
export function createNodePluginOperations(options: PrologueNodeAdapterOptions, host: NodeHost, runtime: Runtime, decisions: ReviewDecisionStore) {
  if (!options.reviewQueue) return undefined;
  const kind = `molis-plugin-operation-${createHash("sha256").update(options.app.appId).digest("hex").slice(0, 24)}`;
  const update = async (id: string, patch: { failure?: SavedRefusal; reconciliation?: NonNullable<AgentReviewReceipt["reconciliation"]> | undefined; reconciliation_undone?: { actor_id: string; at: string } | undefined; acknowledged?: AgentReviewReceipt["acknowledged"] },
    decided?: Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note">) => {
    const record = await host.storage.get({ kind, id });
    if (record?.tombstoned || !record && !decided) throw agentErrors.review_unreadable("Original plugin review record unavailable", { key: "common.error.unavailable" });
    // Going on with an unknown outcome adds to what is stored: why it is unknown, and that a finding was undone, still count.
    if (patch.acknowledged && record) decided = undefined;
    // An explicit reconciliation uses the already restored decision, including
    // when the optional old projection never committed. No source is inferred here.
    const original = decided ? undefined : await host.storage.readSecure({ kind, id });
    let bytes: Uint8Array | undefined;
    try {
      const decision = decided ?? JSON.parse(new TextDecoder().decode(original));
      bytes = new TextEncoder().encode(JSON.stringify({ ...decision, ...patch }));
      await host.storage.commit({ kind, id, expectedVersion: record?.version ?? 0, metadata: { schema: 1 }, secureBody: bytes });
    } finally { original?.fill(0); bytes?.fill(0); }
  };
  return createProloguePluginOperations({ runtime, queue: options.reviewQueue, decisionStore: decisions,
    publish: value => stageTextResource(runtime, JSON.stringify(value), "plugin-operation-review"), read: ref => readResource(runtime, ref),
    async saveDecision(id, value) {
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      try { await host.storage.commit({ kind, id, expectedVersion: 0, metadata: { schema: 1 }, secureBody: bytes }); }
      finally { bytes.fill(0); }
    },
    async saveFailure(id, failure) {
      await update(id, { failure });
    },
    saveReconciliation: (id, reconciliation, decided) => update(id, { reconciliation, reconciliation_undone: undefined, acknowledged: undefined }, decided),
    undoReconciliation: (id, reconciliation_undone, decided) => update(id, { reconciliation: undefined, reconciliation_undone }, decided),
    saveAcknowledgement: (id, acknowledged, decided) => update(id, { acknowledged }, decided),
    async readDecision(id) {
      const record = await host.storage.get({ kind, id });
      if (!record || record.tombstoned) return undefined;
      const bytes = await host.storage.readSecure({ kind, id });
      try { return JSON.parse(new TextDecoder().decode(bytes)); } finally { bytes.fill(0); }
    },
  });
}

/** Marking a session as priority: only the caller's own other sessions working on the same files are asked to give them up for now (R8 rules 3, 4). */
function prioritize(deps: PortDeps): NonNullable<PrologueRuntimePort["messages"]>["prioritize"] {
  return async (project, sessionId, actorId) => {
    const { conversationBoards: boards, state } = deps;
    const index = await deps.index.read(sessionId).catch(() => undefined);
    if (!index || index.owner.project_id !== project) throw agentErrors.session_unknown("Session belongs to a different project", { key: "common.error.invalid" });
    // Its work under way (or waiting): the files it names, against the other work under way in its directory.
    const { mine, overlaps } = await boards.project.related(project, sessionId);
    if (!mine || mine.state === "idle") return { notified: [], paths: [] };
    // Never expose overlapping paths or inject steers into sessions of another plugin, installation or person.
    const ownOverlaps = [];
    for (const overlap of overlaps) {
      const other = await deps.index.read(overlap.conversation.session_id).catch(() => undefined);
      if (other && sameSessionOwner(other.owner, index.owner)) ownOverlaps.push(overlap);
    }
    const targets = ownOverlaps.map(overlap => overlap.conversation.session_id);
    const paths = [...new Set(ownOverlaps.flatMap(overlap => overlap.paths))];
    if (!targets.length) return { notified: [], paths: [] };
    // The person's word, said by the Host to each round running now: it is not a letter between the sessions' agents.
    const text = hostNote(PRIORITY, { source: "session-priority", title: mine.title, paths, actor_id: actorId });
    const notified: string[] = [];
    for (const target of targets) {
      const run = state.liveSessions.get(target), active = run ? state.activeRuns.get(run) : undefined;
      if (!active?.live()) continue;
      await active.steer(text, PRIORITY, { note: { notice: "session-priority", ...(mine.title ? { other_session: { title: mine.title } } : {}) } }).then(() => notified.push(target), () => undefined);
    }
    return { notified, paths };
  };
}

/** The project's board: read, a conversation's next round queued behind another conversation (its cell waits on that one's cell), released. */
function projectBoardPort(deps: PortDeps): NonNullable<PrologueRuntimePort["projectBoard"]> {
  const { conversationBoards: boards } = deps;
  return {
    inHand: project => boards.project.inHand(project),
    read: (project, probe) => boards.project.read(project, probe && { ...(probe.session_id ? { session_id: probe.session_id } : {}), directory: probe.directory, paths: workPaths(probe.text) }),
    queuedWords: async session => (await deps.index.read(session))?.queued_words,
    async queue(project, input, actorId, words) {
      const index = await deps.index.read(input.session.session_id);
      if (!index || index.owner.project_id !== project) throw agentErrors.session_unknown("Session belongs to a different project", { key: "common.error.invalid" });
      const queued = await boards.project.queueCell(index.ref.id, { after: input.after, task: input.task, directory: input.directory, paths: workPaths(input.task), person: actorId });
      // Before anything can start it.
      await deps.index.update(index.ref.id, saved => { if (words) saved.queued_words = words; else delete saved.queued_words; });
      const giveUp = (note: string) => boards.project.release(project, { session: index.ref.id, cell: queued.cell }, actorId, note).catch(() => undefined);
      let armed: { waitId: string; already: boolean };
      try {
        armed = await deps.waitsPort.queueBehind(index.ref, { board: queued.board.id, node: queued.cell }, { board: queued.target.board, node: queued.target.node },
          tryUiText("workbench.agent-host.board.wait-title", { title: queued.target.title }) ?? `Wait for "${queued.target.title}" to finish first`);
      } catch (error) {
        // That conversation is already waiting on this one: they would wait on each other for ever.
        await giveUp(tryUiText("workbench.agent-host.board.wait-cycle") ?? "Not queued: these conversations would wait on each other");
        if ((error as { code?: unknown }).code === "WAIT_CYCLE") throw agentErrors.collaboration_conflict("Waiting would create a session cycle", { key: "workbench.prologue.error.wait-cycle", args: { title: queued.target.title } });
        throw error;
      }
      if (armed.already) {
        await giveUp(tryUiText("workbench.agent-host.board.wait-already-done") ?? "The conversation to wait for has already finished");
        throw agentErrors.collaboration_conflict("The target conversation has finished", { key: "workbench.prologue.error.wait-done" });
      }
      const view = await boards.project.armed(index.ref.id, armed.waitId);
      if (!view) throw new Error("Queued wait was not recorded");
      return view;
    },
    async release(project, waitId, actorId, note) {
      if (!await boards.project.release(project, { wait_id: waitId }, actorId, note)) throw agentErrors.session_unknown("Wait not found in this project", { key: "workbench.agent-host.error.wait-missing" });
    },
  };
}

/**
 * Finding a receipt takes a pass through the whole round, and a read of a round asks for every command's at once: those asked for together
 * share one pass. Nothing is kept after it, so one asked for later finds what was written since. Each receipt is then read and checked by itself.
 */
export function commandReceipts(deps: Pick<RunDeps, "runtime" | "index" | "state">):
  Required<Pick<PrologueRuntimePort, "readCommandOutput">> {
  const gathering = new Map<string, { readonly ids: Set<string>; readonly found: ReturnType<typeof matchCommandReceipts> }>();
  const find = (sessionId: string, { run_id, call_id }: AgentCommandOutputRef) => {
    const key = JSON.stringify([sessionId, run_id]);
    let pass = gathering.get(key);
    if (!pass) {
      const ids = new Set<string>();
      // The pass begins once everyone asking now has asked, and takes no more from then on.
      pass = { ids, found: Promise.resolve().then(() => { gathering.delete(key); return matchCommandReceipts(deps, sessionId, run_id, ids); }) };
      gathering.set(key, pass);
    }
    pass.ids.add(call_id);
    return pass.found;
  };
  return {
    async readCommandOutput(sessionId, ref) {
      const match = (await find(sessionId, ref)).get(ref.call_id);
      if (!match) throw match === null ? new Error("Command reference resolves to multiple runs") : agentErrors.command_receipt_unknown("No durable command receipt", { key: "workbench.prologue.error.command-unknown" });
      return readCommandReceipt(deps.runtime, ref.run_id, match);
    },
  };
}

/** The port the adapter drives: every capability the Node composition offers, each from its own part. */
export function createNodePort(deps: PortDeps): PrologueRuntimePort {
  const { runtime, state, stepBoards, messages, mcpLibrary } = deps, queue = deps.options.reviewQueue, subagents = queue && nodeSubagentsPort(deps);
  const ownerOfSession = async (sessionId: string): Promise<SessionIndex["owner"] | undefined> => {
    const saved = await deps.index.read(sessionId).catch(() => undefined);
    if (saved) return saved.owner;
    const child = runtime.subagents.list().find(one => one.session.id === sessionId);
    const parent = child && await deps.index.read(child.parentSession.id).catch(() => undefined);
    return parent?.owner;
  };
  const readEnvelope = (id: string) => {
    try { return runtime.delivery.get({ kind: "envelope", id, revision: 1 } as ExactRef<"envelope">); }
    catch { return undefined; }
  };
  const assertEnvelopeSameOwner = async (project: string, id: string) => {
    const envelope = readEnvelope(id);
    if (!envelope) throw agentErrors.session_unknown("Message belongs to another project", { key: "common.error.invalid" });
    const from = await ownerOfSession(envelope.from.id);
    const to = await ownerOfSession(envelope.to.id);
    if (!from || !to || from.project_id !== project || !sameSessionOwner(from, to)) throw agentErrors.session_unknown("Message belongs to another project", { key: "common.error.invalid" });
  };
  return {
    budgets: deps.options.budgets,
    defaultContextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
    listenModelRequests(listen) {
      const heard = (request: ModelRequestObserved) => listen(request, () => runLineage(runtime, request.runId));
      state.modelRequests.add(heard); return () => { state.modelRequests.delete(heard); };
    },
    listenSettledRuns(listen) { state.settledRuns.any.add(listen); return () => { state.settledRuns.any.delete(listen); }; },
    listenPictures(listen) { state.pictureListeners.add(listen); return () => { state.pictureListeners.delete(listen); }; },
    listenSurfaceWaits(listen) { state.surfaceWaits.add(listen); return () => { state.surfaceWaits.delete(listen); }; },
    listenChecks(listen) { state.checkListeners.add(listen); return () => { state.checkListeners.delete(listen); }; },
    listenLooks(listen) { state.lookListeners.add(listen); return () => { state.lookListeners.delete(listen); }; },
    listenBackgroundEnds: listen => runtime.background.subscribe(({ type, task }) => { if (type === "ended" && task.run) listen(task.run.id); }),
    backgroundEnds: (run, activity) => backgroundEnds(runtime, run, activity),
    async workBefore({ ref, activity }) {
      const children = activity.some(item => item.name === "subagent") ? await subagents?.list(ref) ?? [] : [], commands = [activity, ...children.map(child => childWork(child).activity)].flat().flatMap(item => item.activity_kind === "command" && item.target ? [item.target] : []);
      return commands.length ? deps.workStandings.before(ref, commands) : undefined;
    },
    readPicture: (run, picture_id) => readPicture(deps, run, picture_id),
    listenPersonAsks(listen) { state.personAsks.add(listen); return () => { state.personAsks.delete(listen); }; },
    unexecutedApprovalCall(run, waiting) {
      return unexecutedApprovalCallOf(runtime, run, waiting);
    },
    async readToolFailures(run) {
      const saved = await deps.index.read(run.session_id);
      const attempt = saved?.attempts.find(item => item.run_id === run.run_id);
      const records: import("./prologue-stream-helpers.js").ToolFailureRecords = Object.assign(Object.create(null), attempt?.tool_refusals);
      const pendings = await runtime.effects.pendings.readByOrigin({ session: run.session_id, run: run.run_id });
      for (const pending of pendings) {
        const origin = pending.origin;
        if (pending.kind !== "effect-approval" || pending.state !== "settled" || !pending.effectRef
          || origin?.session !== run.session_id || origin.run !== run.run_id || !origin.toolCall) continue;
        const effect = runtime.effects.get(pending.effectRef);
        if (effect?.state === "denied" && effect.proposal.origin?.session === run.session_id
          && effect.proposal.origin.run === run.run_id && effect.proposal.origin.toolCall === origin.toolCall) records[origin.toolCall] = { ...records[origin.toolCall], reason: "declined" };
      }
      return records;
    },
    readStepBoard: run => stepBoards.read(run),
    messages: {
      read: async (project, sessionId) => {
        if (sessionId !== undefined) {
          const target = await ownerOfSession(sessionId);
          if (!target || target.project_id !== project) return [];
          return messages.read(project, sessionId, async id => {
            const other = await ownerOfSession(id);
            return Boolean(other && sameSessionOwner(other, target));
          });
        }
        const listed = await messages.read(project);
        const same = await Promise.all(listed.map(async letter => {
          const from = await ownerOfSession(letter.from_session);
          const to = await ownerOfSession(letter.to_session);
          return Boolean(from && to && from.project_id === project && sameSessionOwner(from, to));
        }));
        return listed.filter((_letter, index) => same[index]);
      },
      cancel: async (project, id) => {
        await assertEnvelopeSameOwner(project, id);
        return messages.cancel(project, id);
      },
      prioritize: prioritize(deps),
    },
    collaboration: { ...deps.waitsPort.collaboration,
      // What a wait is checked by goes on long after the press that gave it up or laid it down again, and so does what the others of its queue are checked by.
      control: (project, control, ...more) => { const change = () => deps.waitsPort.collaboration.control(project, control, ...more); return control.kind === "cancel-wait" || control.kind === "wait-again" ? deps.effects.untilDone(change) : change(); },
      ...(queue ? { async read(project, ...which) {
      const views = await deps.waitsPort.collaboration.read(project, ...which), awaited = await awaitedFromBelow({ subagents, boards: deps.workGraphs.port }, queue, project);
      return views.map(view => awaited.has(view.session_id) ? { ...view, asks_approval: true as const } : view);
    } } : {}), serveStarts: starter => deps.starts.serve(starter), ownerRuns: (owner, session) => deps.starts.ownerRuns(owner, session), revise: deps.changeBoard, boards: deps.workGraphs.port,
      ...(queue ? { askHandout: askHandout(deps.index, deps.state, queue) } : {}) },
    // A supplement that is to wait for the next round, or whose round has ended: the session keeps it, under its key, and gives it back while it still waits.
    queue: {
      add: async (sessionId, input) => (await openSessionOf(deps, sessionId)).queueInput(input),
      withdraw: async (sessionId, inputId) => (await openSessionOf(deps, sessionId)).withdrawQueuedInput(inputId),
    },
    background: {
      read: async (project, sessionId) => {
        if (sessionId !== undefined) {
          const target = await ownerOfSession(sessionId);
          if (!target || target.project_id !== project) return [];
          return deps.waitsPort.background.read(project, sessionId, async id => {
            const other = await ownerOfSession(id);
            return Boolean(other && sameSessionOwner(other, target));
          });
        }
        return deps.waitsPort.background.read(project);
      },
      stop: (project, taskId) => deps.waitsPort.background.stop(project, taskId),
    },
    projectBoard: projectBoardPort(deps),
    conversationBoard: conversationBoardPort(runtime, deps.conversationBoards, deps.index, deps.state, deps.workRounds, deps.workStandings),
    conversation: { ...conversationPort(deps), compact: (session, compaction, execution, starting) => compactConversation(deps, session, compaction, execution, starting), compactions: id => deps.index.peek(id)?.compactions },
    images: createPrologueImageIntake(runtime, deps.options.storageRoot, RUN_MATERIAL_BYTES.item),
    memory: deps.platformMemory.capability,
    schedule: deps.schedule.port(runtime, deps.index, deps.effects),
    recovery: deps.recovery.port,
    ...(subagents ? { subagents } : {}),
    inlineMethods: true,
    compaction: true,
    ...(deps.checkpoints ? { checkpoints: deps.checkpoints } : {}),
    async saveRunTiming(run, timing, stopCategory) {
      await deps.index.update(run.session_id, index => {
        const attempt = index.attempts.find(item => item.run_id === run.run_id);
        if (!attempt) throw new Error("Cannot save display time for an unindexed run");
        attempt.timing = structuredClone(timing);
        if (stopCategory === "model-idle") attempt.stop_category = stopCategory;
      });
    },
    actionTools: true,
    mcpLibrary,
    readPendingQuestion: (run, id, revision) => readPendingQuestion(deps, run, id, revision),
    ...commandReceipts(deps),
    sessions: sessionsPort(deps),
    startAgentRun: input => startPrologueRun(deps, input),
    shutdown: () => deps.shutdown(),
  };
}

/**
 * The round is stopped on a question to the person and has no change of its own under way: none waiting for approval, and none approved
 * that has not settled yet (such a change is no longer an open wait, and the SDK lists it only once its outcome is unknown).
 */
async function onlyAsksThePerson(runtime: Runtime, session: string, run: string): Promise<boolean> {
  // What it started in the background goes on while it asks.
  if (runtime.background.list({ session }).some(task => task.state === "running")) return false;
  const waits = await runtime.effects.pendings.readByOrigin({ session, run });
  const asks = (wait: typeof waits[number]) => wait.kind === "text" || wait.kind === "questionnaire";
  return waits.some(wait => wait.state === "open" && asks(wait)) && waits.every(wait => asks(wait) || wait.state !== "open"
    && !(wait.effectRef && ["authorized", "dispatching"].includes(runtime.effects.get(wait.effectRef)?.state ?? "")));
}

/**
 * Before a workspace is merged: no unfinished run may still write to, wait on, or hold an unknown outcome in those directories. A round that only
 * waits for the person's answer to a question, with no command of it running, does not hold the project's folder it works in: it writes nothing until
 * they answer, and the runtime has it read again a file that changed meanwhile. It does hold a worktree of its own, which may be removed with the merge.
 */
export function directoriesIdle(runtime: Runtime, index: SessionIndexStore) {
  // The SDK lists live runs before it finishes reading waits and effects. Keep the exact starts overlapping
  // each scan, including a text call that both starts and ends during it. Never wait for the model's reply.
  const live = new Map<string, Promise<string | undefined>>();
  const tracking = new Set([live]);
  const trackTextRun: TrackTextRun = (sessionId, runId) => {
    for (const runs of tracking) runs.set(sessionId, runId);
    return () => live.delete(sessionId);
  };
  const assertDirectoriesIdle = async (paths: readonly string[]) => {
    const textRuns = new Map(live);
    tracking.add(textRuns);
    const open = await runtime.listOpenWork().finally(() => tracking.delete(textRuns));
    if (open.unavailable.length) throw agentErrors.directory_busy("Open work could not be checked before consolidation", { key: "workbench.prologue.error.work-unreadable" });
    for (const item of open.items) {
      const session = item.origin.session;
      if (!session && item.kind !== "run" && !item.origin.run) continue; // Manual Git operations are guarded by the existing review queue.
      if (item.kind === "run" && session && textRuns.has(session) && await textRuns.get(session) === item.id) continue;
      let saved = session && await index.read(session);
      if (!saved && session) {
        // Read-only children in the main folder intentionally have no SessionIndex (prologue-round-children.ts);
        // trace back to their owning parent session via runtime.subagents.list() so project B cannot block project A (P1-14).
        const seen = new Set<string>([session]);
        let cursor: string | undefined = session;
        while (cursor && !saved) {
          const child = runtime.subagents.list().find(one => one.session.id === cursor);
          if (!child || seen.has(child.parentSession.id)) break;
          cursor = child.parentSession.id;
          seen.add(cursor);
          saved = await index.read(cursor);
        }
      }
      if (!saved) throw agentErrors.directory_busy("Open run lacks a directory owner", { key: "workbench.prologue.error.folder-unknown" });
      const attempts = saved.attempts.filter(attempt => !item.origin.run || attempt.run_id === item.origin.run || saved!.ref.id !== session);
      const run = item.kind === "run" ? item.id : item.kind === "pending" ? item.origin.run : undefined;
      if (run && session === saved.ref.id && attempts.find(attempt => attempt.run_id === run)?.frozen.directories?.execution.kind === "folder"
        && await onlyAsksThePerson(runtime, session, run)) continue;
      if (!attempts.length || attempts.some(attempt => attempt.frozen.execution !== "read-only" && attempt.frozen.directory && paths.includes(attempt.frozen.directory.canonical_path))) throw agentErrors.directory_busy("Directory still has pending writes or unverified effects", { key: "workbench.prologue.error.folder-busy", args: { title: saved.title } });
    }
  };
  return { assertDirectoriesIdle, trackTextRun };
}

/**
 * The Host's one price lookup as the Runtime's estimator (75-A, decision 99 ⑥): the Runtime asks it for each request whose provider sent no
 * cost, and keeps what it gives as an estimate. No answer leaves the cost unknown.
 */
function runtimePrice(modelPrice: NonNullable<PrologueNodeAdapterOptions["modelPrice"]>): PriceEstimator {
  return target => {
    const price: ModelPrice | undefined = modelPrice(target);
    return price && { currency: price.currency, input: price.input, output: price.output,
      ...(price.cache_read === undefined ? {} : { cacheRead: price.cache_read }), ...(price.cache_write === undefined ? {} : { cacheWrite: price.cache_write }) };
  };
}
