import { acknowledgeWrites, checkHandoffWrite, handoffWrites, readHandoffWrite } from "./prologue-handoff.js";
import type { SavedRefusal } from "./prologue-refusals.js";
import { prepareToolClauses, type ActionLabels } from "./prologue-tool-clauses.js";
import { modelReceipts } from "./prologue-model-receipts.js";
import type { ChildPromptDispatch } from "../model-dispatch.js";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PRIORITY, hostNote } from "../coordination-prompts.js";
import { appliedSupplements, stageSupplement, steerNotice } from "./prologue-supplements.js";
import { CHILD_RETRY, PARKED_ANSWER, ROLE_POINTER } from "../run-prompts.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { DEFAULT_MODEL_IDLE_MINUTES, isModelIdleMinutes, MILLISECONDS_PER_MINUTE } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ModelPrice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { PriceEstimator } from "@prologue/sdk";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { matchCommandReceipts, readCommandReceipt } from "./prologue-command-receipts.js";
import { personalContinuationOpenings } from "./prologue-session-opening.js";
import { bindChildGateway } from "./prologue-child-setup.js";
import { rolePromptReader } from "./prologue-role-materials.js";
import { childPromptDelivery, childRoleRestorer, childTail } from "./prologue-child-setup.js";
import { stopSdkRun } from "./prologue-stop-run.js";
import { conversationBoardPort } from "./prologue-board-view.js";
import { conversationPort } from "./prologue-conversations.js";
import { GOAL_VERIFIER, type goalVerifier } from "./prologue-goals.js";
import { parentsFirst, purgeConversations } from "./prologue-session-purge.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { bindExistingWorkDelegation } from "./prologue-delegations.js";
import { SUBTASK_AUTHORITY_KEYS, subagentAuthorityProblem } from "./prologue-subagent-conversation.js";
import { answerPending, readPendingQuestion, childQuestionScope } from "./prologue-question-port.js";
import { readOriginalInput, resolveOriginalInput, originalInputIdByKey, sessionNotifier } from "./prologue-original-inputs.js";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isTerminalEventType, DEFAULT_CONTEXT_WINDOW_TOKENS, createRuntime, type ConditionCheckers, type ExactRef, type MemoryPolicyConfig, type ModelRequestObserved, type QueuedTask, type QueueWorkResult, type Runtime, type SessionOpeningReader, type SubagentHandle } from "@prologue/sdk";
import type { TrackTextRun } from "./prologue-inference.js";
import { type AgentReviewReceipt, type AgentRunRef, type AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
import { HOST_GOVERNED_TOOLS } from "./prologue-action-gateway.js";
import type { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import { createCollaborationHost, type ContinuationStarts, type DispatchChecks } from "./prologue-collaboration.js";
import { createPrologueImageIntake } from "./prologue-images.js";
import { createProloguePluginOperations, PLUGIN_OPERATION_REVIEW_RULE } from "./prologue-plugin-operations.js";
import { workPaths } from "./prologue-conversation-board.js";
import { queuedInput, type createPrologueRecovery } from "./prologue-recovery.js";
import { startPrologueRun, type RunDeps } from "./prologue-run.js";
import { watchReplyIds } from "./prologue-reply-ids.js";
import { assertJudgedRuntimeHost, type PrologueEffects } from "./prologue-effects.js";
import { runModelParams } from "./prologue-run-params.js";
import type { createPrologueSchedule } from "./prologue-schedule.js";
import { createPrologueSubagents, childGrant, runLineage, SUBAGENT_DEFAULT_MAX_ATTEMPTS, type PrologueSubagentHooks } from "./prologue-subagents.js";
import { surfaceRules, type PrologueSurfaces } from "./prologue-surfaces.js";
import { agentExecutionRules } from "./prologue-execution-rules.js";
import type { PrologueRuntimePort } from "./prologue.js";
import { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";
import { RUN_MATERIAL_BYTES } from "./prologue-frozen.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { QUESTIONNAIRE_OVERRIDES } from "./prologue-questions.js";
import { readResource, sameRef, stageTextResource, unexecutedApprovalCallOf, type DispatchControl, type DispatchGuard, type NodeHost, type PrologueNodeAdapterOptions, type RoundState } from "./prologue-node-kit.js";
import { SESSION_INDEX_SCHEMA, sameSessionOwner, type ChildAttemptOpening, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";
import type { createPrologueMemoryAuthority } from "./prologue-memory-authority.js";
import type { ReviewDecisionStore } from "../review-decisions.js";
import { withoutQueuedReminders } from "./prologue-execution-reminders.js";

/**
 * The runtime the Node composition makes, and the port it hands the adapter (W4-06 split these out of
 * `initializePrologueNodeAdapter`, which now only puts the parts together).
 */

/** The Prologue runtime on the Node host, with the Host's limits, posture and the rules every round runs under. */

/**
 * The person switched the runtime's repeat notices off (`agent.execution_reminders`, 62-4B-1f): the SDK's way to say "never" for each
 * kind. Its own note is the only one the model gets; the platform adds no second.
 */
const NO_REPEAT_NOTICES = { consecutiveErrors: Infinity, repeatedCalls: Infinity, repeatedText: Infinity } as const;

// Decision 88: retain the envelope TTL and the upper bound for explicitly timed waits.
const UNBOUNDED_WAIT_HORIZON_MS = 100 * 365 * 24 * 60 * 60 * 1000;

/** The runtime's memory layer from the App's policy, at start and each time the App hands over a new one. */
export function nodeMemoryConfig(policy: MemoryPolicyConfig) {
  return { ...policy, modelOrigin: "label" as const, formation: { timeoutMs: UNBOUNDED_WAIT_HORIZON_MS, ...policy.formation } };
}
/**
 * The Runtime is given the effects layer's own host and guard, never the Node host underneath: a refused start's board
 * write is judged in `runtimeHost`'s storage (S-18), so a Runtime on the bare host would let it through. That storage carries a
 * mark only `prologueEffects` sets, so wiring the bare host, or a host whose storage was swapped for the bare one, does not
 * compile. At runtime, `assertJudgedRuntimeHost` also checks identity in `prologueEffects`'s `WeakSet`, so a copy that keeps
 * the mark (`Object.assign`, spread) is rejected synchronously too.
 */
export function createNodeRuntime(options: PrologueNodeAdapterOptions, effects: Pick<PrologueEffects, "runtimeHost" | "storageGuard">, runScheduled: (task: QueuedTask, signal: AbortSignal) => Promise<void | QueueWorkResult>, surfaceHost: () => PrologueSurfaces | undefined, dispatchChecks: DispatchChecks, conditionCheckers: ConditionCheckers, memoryAccess: ReturnType<typeof createPrologueMemoryAuthority>, modelRequests: RoundState["modelRequests"], starts: ContinuationStarts,
  boardAccess: NonNullable<Parameters<typeof createRuntime>[0]["boardAccess"]>, sessionsReach: (from: ExactRef<"session">, to: ExactRef<"session">) => boolean,
  checkGoal: ReturnType<typeof goalVerifier>, repeatNotice = true) {
  assertJudgedRuntimeHost(effects?.runtimeHost);
  const budgets = options.budgets ?? DEFAULT_ASSISTANT_BUDGETS;
  return createRuntime({
    app: options.app,
    // The SDK's own model retry policy, stated so single calls use it too (104-1): a passing failure is sent again a bounded number
    // of times before a call gives up or the person's backup takes over. Agent rounds already followed it.
    defaults: { retry: { maxAttempts: 3, baseDelayMs: 500, maxDelayMs: 20_000 } },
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
    // Whether a conversation's goal is reached: its tasks on the board, then its plugin's own check (prologue-goals.ts).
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
      ...(memoryAccess.recaller ? { "memory-recaller": { implementation: memoryAccess.recaller.algorithm, version: "1.0.0", impl: memoryAccess.recaller } } : {}),
      ...(memoryAccess.extractor ? { "memory-extractor": { implementation: "molis-host-memory-extractor", version: "1.0.0", impl: memoryAccess.extractor } } : {}),
    },
    // The SDK requires numeric limits. Leave whole letters and original inputs within the JS string capacity.
    // Background commands belong to the session and keep running after its round (the person's decision).
    // Images from one folder use one intake batch. Prologue also reads this intake limit when mounting a run's text resources.
    // Decision 88 D8: remove the SDK's default 15-minute wall-clock kill across subagents, memory formation, and on-demand reading;
    // model streams are instead guarded by the user-configurable `modelIdleMinutes` idle watchdog.
    config: { orchestration: { board: { maxNodes: Number.MAX_SAFE_INTEGER } }, ...(options.memory ? { memory: nodeMemoryConfig(options.memory.policy) } : {}), delivery: { defaultTtlMs: UNBOUNDED_WAIT_HORIZON_MS, maxPeopleBodyChars: Number.MAX_SAFE_INTEGER }, session: { maxInputOriginalChars: Number.MAX_SAFE_INTEGER }, background: { outliveRun: true, maxPerSession: budgets.backgroundPerSession }, waits: { maxDeadlineMs: UNBOUNDED_WAIT_HORIZON_MS }, agent: { maxTurns: budgets.childTurns, maxWallClockMs: UNBOUNDED_WAIT_HORIZON_MS, ...(repeatNotice ? {} : { repeatNotice: NO_REPEAT_NOTICES }) }, skill: { maxBodyChars: Number.MAX_SAFE_INTEGER }, tool: { deferToolSchemasBeyond: budgets.eagerToolSchemas, maxTimeoutMs: Number.MAX_SAFE_INTEGER, observation: { maxLines: budgets.observationLines, maxBytes: budgets.observationBytes }, questionnaire: QUESTIONNAIRE_OVERRIDES, ...(options.questionTypes?.length ? { askUserQuestionTypes: options.questionTypes } : {}),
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
  const update = async (id: string, patch: { failure?: SavedRefusal; reconciliation?: NonNullable<AgentReviewReceipt["reconciliation"]> | undefined; reconciliation_undone?: { actor_id: string; at: string } | undefined },
    decided?: Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note">) => {
    const record = await host.storage.get({ kind, id });
    if (record?.tombstoned || !record && !decided) throw agentErrors.review_unreadable("Original plugin review record unavailable", { key: "common.error.unavailable" });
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
    saveReconciliation: (id, reconciliation, decided) => update(id, { reconciliation, reconciliation_undone: undefined }, decided),
    undoReconciliation: (id, reconciliation_undone, decided) => update(id, { reconciliation: undefined, reconciliation_undone }, decided),
    async readDecision(id) {
      const record = await host.storage.get({ kind, id });
      if (!record || record.tombstoned) return undefined;
      const bytes = await host.storage.readSecure({ kind, id });
      try { return JSON.parse(new TextDecoder().decode(bytes)); } finally { bytes.fill(0); }
    },
  });
}

interface PortDeps extends RunDeps {
  readonly host: NodeHost;
  readonly starts: ContinuationStarts;
  readonly schedule: ReturnType<typeof createPrologueSchedule>;
  readonly effects: PrologueEffects;
  readonly recovery: ReturnType<typeof createPrologueRecovery>;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  readonly readQuestion: (run: AgentRunRef, id: string, revision: number) => ReturnType<Runtime["effects"]["pendings"]["read"]> extends Promise<infer P> ? Promise<NonNullable<P>> : never;
  readonly shutdown: PrologueRuntimePort["shutdown"];
}

/** Marking a session as priority: only the caller's own other sessions working on the same files are asked to give them up for now (R8 rules 3, 4). */
function prioritize(deps: PortDeps): NonNullable<PrologueRuntimePort["messages"]>["prioritize"] {
  return async (project, sessionId, actorId) => {
    const { conversationBoards: boards, state } = deps;
    const index = await deps.index.read(sessionId).catch(() => undefined);
    if (!index || index.owner.project_id !== project) throw agentErrors.session_unknown("Session belongs to a different project", { key: "common.error.invalid" });
    // Its work under way (or waiting): the files it names, against the other work under way in its directory.
    const mine = (await boards.project.read(project)).items.find(item => item.session_id === sessionId && item.state !== "idle");
    if (!mine) return { notified: [], paths: [] };
    const seen = await boards.project.read(project, { session_id: sessionId, directory: mine.directory, paths: mine.paths });
    // Never expose overlapping paths or inject steers into sessions of another plugin, installation or person.
    const ownOverlaps = [];
    for (const overlap of seen.overlaps) {
      const other = await deps.index.read(overlap.conversation.session_id).catch(() => undefined);
      if (other && sameSessionOwner(other.owner, index.owner)) ownOverlaps.push(overlap);
    }
    const targets = [...new Set(ownOverlaps.map(overlap => overlap.conversation.session_id))];
    const paths = [...new Set(ownOverlaps.flatMap(overlap => overlap.paths))];
    if (!targets.length) return { notified: [], paths: [] };
    // The person's word, said by the Host to each round running now: it is not a letter between the sessions' agents.
    const text = hostNote(PRIORITY, { source: "session-priority", title: mine.title, paths, actor_id: actorId });
    const notified: string[] = [];
    for (const target of targets) {
      const run = state.liveSessions.get(target), active = run ? state.activeRuns.get(run) : undefined;
      if (!active?.live()) continue;
      await active.steer(text, PRIORITY).then(() => notified.push(target), () => undefined);
    }
    return { notified, paths };
  };
}

/** The project's board: read, a conversation's next round queued behind another conversation (its cell waits on that one's cell), released. */
function projectBoardPort(deps: PortDeps): NonNullable<PrologueRuntimePort["projectBoard"]> {
  const { conversationBoards: boards } = deps;
  return {
    read: (project, probe) => boards.project.read(project, probe && { ...(probe.session_id ? { session_id: probe.session_id } : {}), directory: probe.directory, paths: workPaths(probe.text) }),
    async queue(project, input, actorId) {
      const index = await deps.index.read(input.session.session_id);
      if (!index || index.owner.project_id !== project) throw agentErrors.session_unknown("Session belongs to a different project", { key: "common.error.invalid" });
      const queued = await boards.project.queueCell(index.ref.id, { after: input.after, task: input.task, directory: input.directory, paths: workPaths(input.task), person: actorId });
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
    release: (project, waitId, actorId, note) => boards.project.release(project, { wait_id: waitId }, actorId, note),
  };
}

export function commandReceipts(deps: Pick<RunDeps, "runtime" | "index" | "state">):
  Required<Pick<PrologueRuntimePort, "readCommandOutput" | "readWriteChecks">> {
  return {
    async readCommandOutput(sessionId, ref) {
      const match = (await matchCommandReceipts(deps, sessionId, ref.run_id, new Set([ref.call_id]))).get(ref.call_id);
      if (!match) throw match === null ? new Error("Command reference resolves to multiple runs") : agentErrors.command_receipt_unknown("No durable command receipt", { key: "workbench.prologue.error.command-unknown" });
      return readCommandReceipt(deps.runtime, ref.run_id, match);
    },
    async readWriteChecks(sessionId, runId, writeIds) {
      const found = await matchCommandReceipts(deps, sessionId, runId, new Set(writeIds.map(id => `${id}:diagnostics`)));
      const results = [];
      for (const call_id of writeIds) {
        const match = found.get(`${call_id}:diagnostics`);
        if (!match) continue;
        const receipt = await readCommandReceipt(deps.runtime, runId, match).catch(() => undefined);
        if (receipt) results.push({ call_id, checker: receipt.after_write_check?.display_name ?? null,
          version: receipt.after_write_check?.version ?? null, exit_code: receipt.exit_code,
          timed_out: receipt.timed_out === true || receipt.stop_reason === "timed-out",
          cancelled: receipt.cancelled === true || receipt.stop_reason === "cancelled" });
      }
      return results;
    },
  };
}

/** Sessions: created with their Host index, restored with their runs, read for their status only. */
function sessionsPort(deps: PortDeps): PrologueRuntimePort["sessions"] {
  const open = async (ref: AgentSessionRef) => {
    if (ref.runtime_id !== PROLOGUE_RUNTIME_ID) throw agentErrors.session_unknown("Execution session belongs to another runtime", { key: "common.error.invalid" });
    const index = await deps.index.read(ref.session_id);
    const session = index && await deps.runtime.sessions.open(index.ref);
    if (!index?.owner || !session || !["active", "archived"].includes(session.state)) throw agentErrors.session_unknown("Execution session missing or permanently closed", { key: "workbench.prologue.error.session-ended" });
    return { index, session };
  };
  const carried = async (ref: AgentSessionRef, owner: SessionIndex["owner"]) => {
    const { index } = await open(ref);
    if (!sameSessionOwner(index.owner, owner)) throw agentErrors.history_scope("Handoff belongs to another owner", { key: "common.error.forbidden" });
    return index.handoff_effects ?? [];
  };
  const read: NonNullable<PrologueRuntimePort["sessions"]["lifecycle"]>["read"] = async ref => {
    const { index, session } = await open(ref);
    if (session.state !== "active" && session.state !== "archived") throw agentErrors.session_unknown("Execution session permanently closed", { key: "workbench.prologue.error.session-ended" });
    return { owner: { ...index.owner }, view: { session: { ...ref }, state: session.state } };
  };
  /** This session and the earlier sessions it continued from (`Sk..S1`), stopping on any cycle or missing index. */
  const conversationChain = async (head: SessionIndex): Promise<SessionIndex[]> => {
    const chain: SessionIndex[] = [head], seen = new Set([head.ref.id]);
    let current: SessionIndex | undefined = head;
    while (current?.continues && !seen.has(current.continues)) {
      seen.add(current.continues);
      const prior = await deps.index.read(current.continues);
      if (!prior) break;
      chain.push(prior);
      current = prior;
    }
    return chain;
  };
  /** Every indexed session owned by this conversation (`S1..Sk` plus any indexed child sessions they opened). */
  const conversationTree = async (head: SessionIndex): Promise<SessionIndex[]> => {
    const queue = await conversationChain(head), found: SessionIndex[] = [], seen = new Set<string>();
    while (queue.length) {
      const entry = queue.shift()!;
      if (seen.has(entry.ref.id)) continue;
      seen.add(entry.ref.id);
      found.push(entry);
      for (const opening of entry.attempts.flatMap(attempt => attempt.child_openings ?? [])) {
        if (seen.has(opening.session.id)) continue;
        const child = await deps.index.read(opening.session.id);
        if (child && sameSessionOwner(child.owner, head.owner)) queue.push(child);
      }
    }
    return parentsFirst(found);
  };
  const SETTLED_WAIT_CODES: ReadonlySet<string> = new Set([
    "TASKBOARD_CONFLICT", "TASKBOARD_CONTINUATION_CONFLICT", "TASKBOARD_NOT_FOUND", "TASKBOARD_STALE_GENERATION",
  ]);
  /** Cancel every active wait across `S1..Sk` synchronously (both board-step and session-scoped waits). */
  const cancelConversationWaits = async (chain: readonly SessionIndex[]) => {
    for (const entry of chain) {
      for (const wait of deps.runtime.waits.list({ session: entry.ref.id, states: ["waiting"] })) {
        await deps.runtime.waits.cancel(wait.ref.id, "这段对话已结束").catch((error: unknown) => {
          const code = (error as { code?: string })?.code ?? "";
          if (SETTLED_WAIT_CODES.has(code) && deps.runtime.waits.get(wait.ref.id)?.state !== "waiting") return;
          throw error;
        });
      }
    }
  };
  /** The round running in the conversation stops first; only then are its cells and waits cancelled (the board never stops a run). */
  const end = async (ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionRef) => {
    const { index, session } = await open(ref);
    // A session the conversation went on from holds nothing any more: its board, goal and inputs are the later session's.
    if (index.continued_by) return { cancelled: [] };
    const chain = await conversationChain(index);
    const ended = await deps.conversationBoards.end(ref.session_id, async () => {
      const run = deps.state.liveSessions.get(ref.session_id), active = run ? deps.state.activeRuns.get(run) : undefined;
      if (active?.live()) await active.stop?.();
    });
    await cancelConversationWaits(chain);
    if (session.state === "active") await session.closeObjective();
    return ended;
  };
  return {
    lifecycle: {
      async handoffWrites(ref) {
        const { index } = await open(ref);
        return handoffWrites(deps.runtime, index.ref.id, index.handoff_effects ?? []);
      },
      async readHandoffWrites(ref, owner) {
        const ids = await carried(ref, owner);
        return Promise.all(ids.map(id => readHandoffWrite(deps.runtime, id)));
      },
      async checkHandoffWrite(ref, owner, id) {
        if (!(await carried(ref, owner)).includes(id)) throw agentErrors.history_scope("Write outside this handoff", { key: "common.error.forbidden" });
        return checkHandoffWrite(deps.runtime, id);
      },
      async handoff(ref, key, title, writes) {
        const { index, session } = await open(ref);
        // Strip unread platform execution reminders before handoff so none migrate into the successor's queue.
        await withoutQueuedReminders(index, session);
        // An archived source can only replay. The SDK verifies the key and returns the original list, including settled writes.
        const { sessionSuccessor: next, checkFirst } = await deps.runtime.handoffSession({ from: index.ref, idempotencyKey: key,
          boards: [], ...(session.state === "active" && writes && { acknowledgeUnknown: await acknowledgeWrites(deps.runtime, writes) }) })
          .catch(error => {
            if (error?.code === "RUNTIME_IDEMPOTENCY_CONFLICT")
              throw new ActionError("actions.conflict", "Session already handed off by another request", { text_key: "workbench.handoff.conflict" });
            throw error;
          });
        const saved = await deps.index.read(next.id);
        if (saved && !sameSessionOwner(index.owner, saved.owner)) throw agentErrors.session_unknown("Session successor owner changed", { key: "common.error.invalid" });
        const ids = checkFirst.map(item => item.effect.id);
        if (!saved) await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: next, title, owner: index.owner, attempts: [], handoff_effects: ids });
        deps.state.sessions.set(next.id, next);
        return { runtime_id: PROLOGUE_RUNTIME_ID, session_id: next.id, checkFirst: ids };
      },
      async readOwner(ref) {
        if (ref.runtime_id !== PROLOGUE_RUNTIME_ID || typeof ref.session_id !== "string" || !ref.session_id)
          throw agentErrors.session_unknown("Original session reference belongs to another runtime", { key: "common.error.invalid" });
        const saved = await deps.index.read(ref.session_id);
        if (!saved) return undefined;
        if (!saved.owner) throw agentErrors.session_unknown("Session index has no verifiable owner", { key: "common.error.invalid" });
        return { ...saved.owner };
      },
      observeWrites(refs) {
        if (refs.some(ref => ref.runtime_id !== PROLOGUE_RUNTIME_ID || typeof ref.session_id !== "string" || !ref.session_id))
          throw agentErrors.session_unknown("Source session reference belongs to another runtime", { key: "common.error.invalid" });
        return deps.effects.observeSessionWrites([...new Set(refs.map(ref => ref.session_id))]);
      },
      read,
      async archive(ref) {
        const { session } = await open(ref);
        await end(ref);
        if (session.state !== "archived") await session.archive();
        return (await read(ref)).view;
      },
      async unarchive(ref) {
        const { index, session } = await open(ref);
        if (index.continued_by) throw agentErrors.session_busy("Conversation continues in a later session", { key: "workbench.handoff.closed" });
        if (session.state !== "active") await session.restore();
        return (await read(ref)).view;
      },
      end,
      async remove(ref) {
        const { index } = await open(ref), ended = await end(ref);
        if (index.continued_by) return ended;
        const owned = await conversationTree(index);
        for (const entry of owned) {
          if (entry.ref.id === ref.session_id || entry.continued_by) continue;
          const childSession = await deps.runtime.sessions.open(entry.ref);
          if (!childSession || childSession.state === "purged") continue;
          await end({ runtime_id: PROLOGUE_RUNTIME_ID, session_id: entry.ref.id });
          await deps.conversationBoards.remove(entry.ref.id);
        }
        await deps.conversationBoards.remove(ref.session_id);
        for (const id of await purgeConversations(deps, owned)) deps.state.sessions.delete(id);
        return ended;
      },
      async removeProject(projectId) {
        const owned = parentsFirst(await deps.index.ownedBy(projectId));
        // Every conversation still open ends and loses its board first; then all are purged in one batch, each sub-task
        // without an index of its own along with the conversation that opened it.
        for (const index of owned) {
          const ref = { runtime_id: PROLOGUE_RUNTIME_ID, session_id: index.ref.id };
          const session = await deps.runtime.sessions.open(index.ref);
          if (!session || session.state === "purged") continue;
          await end(ref);
          if (!index.continued_by) await deps.conversationBoards.remove(index.ref.id);
        }
        for (const id of await purgeConversations(deps, owned)) deps.state.sessions.delete(id);
        await deps.conversationBoards.removeProject(projectId);
      },
    },
    create: (input, execution) => deps.effects.start(execution, async () => {
      const session = await deps.runtime.sessions.create();
      try { await deps.index.save({ schema: SESSION_INDEX_SCHEMA, ref: session.ref, title: input.title,
        owner: { project_id: input.project_id, plugin_id: input.plugin_id, install_id: input.install_id, actor_id: input.actor_id }, attempts: [] }); }
      catch (error) {
        try {
          // Only this unpublished Session is eligible: a durable owner index is the Session acceptance point.
          if (!await deps.index.read(session.ref.id)) await deps.effects.detach(async () => session.purge(await session.previewPurge()));
        } catch (cleanup) { throw new AggregateError([error, cleanup], "Session rejected and cleanup incomplete"); }
        throw error;
      }
      deps.state.sessions.set(session.ref.id, session.ref);
      return session;
    }),
    restore: id => deps.recovery.restore(id),
    stageSupplement: (id, identity, facts, check) => stageSupplement(deps.index, id, identity, facts, check),
    originalInput: (id, input) => resolveOriginalInput(deps.index, id, input),
    readOriginalInput: ref => readOriginalInput(deps.index, ref),
    notify: sessionNotifier(deps.runtime, deps.index, deps.effects),
    async inputIdByKey(sessionId, key) {
      const index = await deps.index.read(sessionId), session = index && await deps.runtime.sessions.open(index.ref);
      return index && session ? originalInputIdByKey(index, session, key) : undefined;
    },
    async locateInput(sessionId, inputId) {
      const index = await deps.index.read(sessionId);
      if (!index) return undefined;
      const session = await deps.runtime.sessions.open(index.ref);
      const found = await session?.locateInput(inputId);
      if (!found) return undefined;
      if (found.state === "queued") return { state: "queued", input: queuedInput(found.input) };
      return found.state === "withdrawn" ? { state: "withdrawn" }
        : { state: "run", run: { session_id: sessionId, run_id: found.run.id } };
    },
    queued: id => deps.recovery.queued(id),
    async readStatus(id) {
      const saved = await deps.recovery.restore(id, true);
      return saved ? { owner: saved.owner, recovery: saved.recovery, latest: saved.runs.at(-1), planned: saved.planned } : undefined;
    },
  };
}

/** The runtime's session behind one of ours, or the reason it cannot be read. */
async function openSessionOf(deps: PortDeps, sessionId: string) {
  const index = await deps.index.read(sessionId), session = index && await deps.runtime.sessions.open(index.ref);
  if (!session) throw agentErrors.session_unknown("Cannot open the session for queued input", { key: "workbench.prologue.error.queue-unavailable" });
  return session;
}

/** The SDK's retained worktree binding selects one frozen Host grant. Shared children inherit their original parent's directory. */
function continuationDirectory(child: SubagentHandle, parent: SessionIndex["attempts"][number]): string | undefined {
  if (!child.root) return undefined;
  const atDispatch = sameRef(child.attempts?.[0] ?? child.run, child.run);
  if (child.workspace) {
    const binding = child.workspace;
    const matches = parent.subagent_roots?.filter(root => root.id === binding.id && sameRef(root.rootRef, binding.rootRef));
    if (matches?.length === 1 && (!atDispatch || sameRef(child.root, binding.rootRef))) return matches[0]!.path;
  } else if (parent.root_ref && parent.frozen.directory?.realpath_verified && (!atDispatch || sameRef(child.root, parent.root_ref))) {
    return parent.frozen.directory.canonical_path;
  }
  throw agentErrors.directory_unauthorized("Cannot verify the subtask directory grant", { key: "workbench.prologue.error.subtask-folder" });
}

async function assertContinuationDirectory(deps: PortDeps, owner: SessionIndex["owner"], directory: string): Promise<void> {
  const authorized = deps.options.checks?.directoryAuthorized;
  if (await realpath(directory).catch(() => undefined) !== directory || (authorized && !await authorized(owner.project_id, directory))) {
    throw agentErrors.directory_unauthorized("Subtask directory changed or access expired", { key: "workbench.prologue.error.subtask-folder" });
  }
}

async function renewContinuationDirectory(deps: PortDeps, directory: string, posture: "workspace-write" | "read-only") {
  try {
    const grant = await deps.host.authorizeRoot({ path: directory, requireCanonical: true });
    return await deps.runtime.workspace.adopt(grant, { posture });
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ROOT_PATH_DENIED" || error.code === "ROOT_NOT_FOUND")) {
      throw agentErrors.directory_unauthorized("Subtask directory changed or access expired", { key: "workbench.prologue.error.subtask-folder" });
    }
    throw error;
  }
}

/** Rechecks the original child directory and MCP grants for every new dispatch. */
function continuationGrantGuard(deps: PortDeps, parentRun: AgentRunRef, owner: SessionIndex["owner"], parentAttempt: SessionIndex["attempts"][number], directory: string | undefined, directoryProof?: ReviewDecisionControl): DispatchGuard {
  return async () => {
    const latestParent = await deps.index.read(parentRun.session_id);
    if (!latestParent || !sameSessionOwner(latestParent.owner, owner)) throw agentErrors.session_unknown("Cannot continue a subtask without its parent session", { key: "workbench.prologue.error.parent-missing" });
    if (directoryProof) await directoryProof.beforeEffect();
    else if (directory) await assertContinuationDirectory(deps, owner, directory);
    await deps.mcpLibrary.validate(owner, parentAttempt.frozen.mcp_tools ?? []);
    await deps.mcpLibrary.validateSources(owner, parentAttempt.frozen.mcp_sources ?? []);
    return directoryProof?.assertCurrent;
  };
}

function continuationAuthority(deps: PortDeps, input: Pick<Parameters<NonNullable<PrologueSubagentHooks["continueChild"]>>[0], "parentRun" | "execution">,
  role: NonNullable<SessionIndex["attempts"][number]["subagent_roles"]>[number][1],
  work: Awaited<ReturnType<typeof bindExistingWorkDelegation>>, fallbackGuard: DispatchGuard) {
  const { runtime, state } = deps, { parentRun, execution } = input;
  let stopped = false;
  const policies = new Map<string, () => void>(), exact = new Map<string, { ref: ExactRef<"effect">; control: ReviewDecisionControl }>();
  const activeExact = () => {
    for (const [id, held] of exact) if (!["awaiting-approval", "authorized", "dispatching"].includes(runtime.effects.get(held.ref)?.state ?? "")) exact.delete(id);
    return exact.values();
  };
  const assertCurrent = () => {
    if (stopped) throw agentErrors.capability_unavailable("Original subtask run ended", { key: "workbench.prologue.error.round-ended" });
    work?.assertCurrent();
    for (const check of policies.values()) check();
    for (const held of activeExact()) held.control.assertCurrent();
    requireSynchronous(execution?.assertBeforeDispatch?.()); execution?.assertSubagent?.(role);
  };
  let releaseBinding!: () => void, refuseBinding!: (reason: unknown) => void;
  const bound = { promise: new Promise<void>((resolve, reject) => { releaseBinding = resolve; refuseBinding = reject; }),
    resolve: () => releaseBinding(), reject: (reason: unknown) => refuseBinding(reason) };
  void bound.promise.catch(() => undefined);
  const prepare = async () => {
    assertCurrent();
    const assertGrant = await fallbackGuard();
    for (const held of activeExact()) await held.control.beforeEffect();
    const original = await state.dispatchChecks.get(parentRun.run_id)?.();
    const current = await execution?.beforeDispatch?.();
    execution?.assertSubagent?.(role);
    return () => { original?.(); current?.(); assertGrant?.(); assertCurrent(); };
  };
  // The SDK recalls while preparing the attempt. Its actual run dispatch must also wait for the new run id to be bound.
  const guard = async () => { await bound.promise; return prepare(); };
  const control: DispatchControl = {
    assertCurrent,
    prepareDispatch: guard,
    beforeEffect: async () => { const fence = await guard(); requireSynchronous(fence?.()); assertCurrent(); },
  };
  return { assertCurrent, control, bound, prepare, stopping: () => stopped,
    finish: () => { stopped = true; work?.release(); },
    usePolicy: (id: string, check: () => void) => { policies.set(id, check); },
    useExact: (id: string, control: ReviewDecisionControl) => {
      const ref = state.reviewEffects.get(`prologue:${id}`);
      if (!ref) throw agentErrors.review_not_permitted("Original authorized operation unavailable", { key: "workbench.agent-review.owner-unreadable" });
      exact.set(id, { ref, control });
    },
  };
}

type ChildContinuation = Parameters<NonNullable<PrologueSubagentHooks["continueChild"]>>[0];

async function holdRenewalDirectory(deps: PortDeps, projectId: string, directory: string, worktreeId?: string): Promise<ReviewDecisionControl> {
  const refuse = () => agentErrors.directory_unauthorized("Subtask directory changed or access expired", { key: "workbench.prologue.error.subtask-folder" });
  const proof = await deps.options.checks?.holdWorkspaceDirectory?.(projectId, directory, worktreeId).catch(() => undefined);
  if (!proof) throw refuse();
  return {
    beforeEffect: async () => { try { await proof.beforeEffect(); } catch { throw refuse(); } },
    assertCurrent: () => { try { requireSynchronous(proof.assertCurrent()); } catch { throw refuse(); } },
  };
}

async function prepareContinuationWorkspace(deps: PortDeps, { child, parentRun, actorId }: ChildContinuation,
  parent: SessionIndex, attempt: SessionIndex["attempts"][number], role: NonNullable<SessionIndex["attempts"][number]["subagent_roles"]>[number][1]) {
  const childIndex = await deps.index.read(child.session.id);
  const baseFrozen = childIndex?.attempts[0]?.frozen;
  const directory = continuationDirectory(child, attempt);
  if (childIndex && (!sameRef(childIndex.ref, child.session) || !sameSessionOwner(childIndex.owner, parent.owner)
      || childIndex.parent_run?.session_id !== parentRun.session_id || childIndex.parent_run.run_id !== parentRun.run_id
      || directory !== baseFrozen?.directory?.canonical_path)) {
    throw agentErrors.directory_unauthorized("Cannot verify subtask ownership or workspace", { key: "common.error.invalid" });
  }
  const currentRoot = child.root && deps.runtime.workspace.get(child.root);
  const renew = child.root !== undefined && !sameRef(currentRoot?.ref, child.root);
  if (renew && (!directory || actorId !== parent.owner.actor_id)) throw agentErrors.directory_unauthorized("Caller cannot renew the subtask directory grant", { key: "workbench.prologue.error.folder-renewal" });
  const directoryProof = renew ? await holdRenewalDirectory(deps, parent.owner.project_id, directory!, child.workspace?.id) : undefined;
  if (directory && !directoryProof) await assertContinuationDirectory(deps, parent.owner, directory);
  const writes = role.execution === "operate" || role.execution === "text-edit";
  const canWrite = child.envelope?.sandbox === "workspace-write" || child.envelope?.sandbox === "danger-full-access";
  const renewed = renew ? await renewContinuationDirectory(deps, directory!, writes && canWrite ? "workspace-write" : "read-only") : undefined;
  return { childIndex, baseFrozen, directory, directoryProof, rootRef: renewed?.ref ?? currentRoot?.ref, renewedRoot: renewed ? { previous: child.root!, current: renewed.ref } : undefined };
}

function childAttempt({ queued, text, source, baseTask, attemptNumber, reason }: ChildContinuation,
  dispatch?: ReturnType<ChildPromptDispatch>): { opening: ChildAttemptOpening; directive?: string } {
  if (queued) {
    dispatch?.select(PARKED_ANSWER);
    return { opening: { kind: "resume-answer", text: "", source }, directive: PARKED_ANSWER.body };
  }
  if (text !== undefined) return { opening: { kind: "continue", text, source } };
  const feedback = reason?.trim();
  const evidence = fencedMaterialText({ source: "subagent-retry", cause: source, ...(feedback ? { reason: feedback } : {}) });
  const task = joinMaterialText(baseTask, "\n\n", evidence);
  dispatch?.select(CHILD_RETRY);
  const notice = dispatch?.select(MATERIALS_NOTICE);
  if (dispatch && notice) for (const at of task.material_notice_offsets ?? []) dispatch.tagMaterial(null, at, at + MATERIALS_NOTICE.body.length, notice);
  return {
    opening: { kind: "retry", text: task.text, source, ...(feedback ? { reason: feedback } : {}), task_spans: dispatch?.taskSpans },
    directive: fillPrompt(CHILD_RETRY.body, { attempt: attemptNumber }),
  };
}

function continuationOpening(child: SubagentHandle, baseTask: string, retryTasks: Readonly<Record<string, ChildAttemptOpening>> | undefined,
  dispatch?: ReturnType<ChildPromptDispatch>): SessionOpeningReader {
  const firstRunId = (child.attempts?.[0] ?? child.run).id;
  const original = { ...retryTasks };
  return async ({ sessionRef, runRef }) => {
    if (!sameRef(sessionRef, child.session) || runRef.kind !== "run" || runRef.revision !== 1) return { status: "unavailable" };
    if (runRef.id === firstRunId) return { status: "original", user: [baseTask] };
    const priorTask = original[runRef.id];
    if (typeof priorTask?.text !== "string") return { status: "unavailable" };
    dispatch?.replay(priorTask.task_spans);
    return { status: "original", user: priorTask.text ? [priorTask.text] : [] };
  };
}

async function continueSubagentAttempt(
  deps: PortDeps,
  input: ChildContinuation,
  restoreRole: ReturnType<typeof childRoleRestorer>,
): Promise<AgentRunRef> {
  const { parentRun, child, baseTask, requestKey, queued, execution } = input;
  const { runtime, state } = deps;
  const parentIndex = await deps.index.read(parentRun.session_id);
  const parentAttempt = parentIndex?.attempts.find(item => item.run_id === parentRun.run_id);
  if (!parentIndex || !parentAttempt) throw agentErrors.run_unknown("Missing parent run for subtask retry", { key: "workbench.prologue.error.parent-run-missing" });
  const role = childGrant(new Map(parentAttempt.subagent_roles), child.character);
  if (!role) throw agentErrors.role_not_declared("Cannot verify original subagent role", { key: "common.error.invalid" });
  const model = parentAttempt.model_selection
    ? await deps.options.modelConfiguration(parentAttempt.model_selection)
    : parentAttempt.frozen_model ?? await deps.options.modelConfiguration();
  if (!model) throw new ActionError("actions.model_required", "No model configured for subtask retry", { text_key: "common.error.model-required" });
  const credentialRef = await deps.credentials.modelRefFor(model.credential_ref);
  const { budget, reasoning_effort, model_context } = parentAttempt.frozen;
  const params = runModelParams(model, budget, reasoning_effort, model_context?.window_tokens);
  const cache = model.prompt_cache === undefined || model.prompt_cache === "off" ? {} : { promptCache: model.prompt_cache };
  await deps.effects.beforeEffect();
  deps.effects.assertCurrent();
  execution?.assertSubagent?.(role);
  const { childIndex, baseFrozen, directory, directoryProof, rootRef, renewedRoot } = await prepareContinuationWorkspace(deps, input, parentIndex, parentAttempt, role);
  // A child of a round that worked through the gateway continues through a gateway of its own.
  const gatewayParent = parentAttempt.frozen.action_gateway === true;
  const delivery = childPromptDelivery(role, parentAttempt.frozen.model_context?.window_tokens, deps.options.budgets);
  if (child.character) await restoreRole(child.character, role, child, gatewayParent, delivery);
  const dispatch = state.childPromptDispatch?.(parentIndex.owner.plugin_id, role);
  prepareToolClauses(child.tools ?? [], dispatch?.select);
  const labels = new Map<string, ActionLabels>();
  if (delivery.materials.length) dispatch?.select(ROLE_POINTER);
  const { opening, directive } = childAttempt(input, dispatch);
  const readOpening = continuationOpening(child, baseTask, parentAttempt.subagent_retry_tasks, dispatch);
  const work = await bindExistingWorkDelegation(deps.delegations, execution?.delegation, parentAttempt.frozen.role_id, parentIndex.owner);
  const authority = continuationAuthority(deps, { parentRun, execution }, role, work,
    continuationGrantGuard(deps, parentRun, parentIndex.owner, parentAttempt, directory, directoryProof));
  const { assertCurrent, control, bound } = authority;
  const reader = delivery.materials.length ? rolePromptReader(delivery.originals, child.session.id, assertCurrent,
    parentAttempt.frozen.model_context?.window_tokens, deps.options.budgets, dispatch?.deferInstructions(delivery.originals.keys()), dispatch?.select) : undefined;
  if (gatewayParent) {
    if (!execution?.subagentGateway || !execution.beforeDispatch) throw agentErrors.capability_unavailable("Subtask continuation lacks gateway authority", { key: "common.error.invalid" });
    const gateway = await execution.subagentGateway(role, { runtime_id: PROLOGUE_RUNTIME_ID, session_id: child.session.id }).catch(error => { work?.release(); throw error; });
    const effects = await bindChildGateway(deps, child.session, role, gateway, child.tools ?? [], { selectPrompt: dispatch?.select, assertCurrent, stopping: authority.stopping, work,
      ...(parentAttempt.frozen.model_context ? { windowTokens: parentAttempt.frozen.model_context.window_tokens } : {}) }, reader).catch(error => { work?.release(); throw error; });
    labels.set(child.session.id, effects);
    const scope = state.replyScopes.get(child.session.id);
    if (scope) scope.task = opening.text;
  } else if (reader) {
    await runtime.sessions.open(child.session, { tools: [reader] });
  }
  // A new child attempt has its own ongoing authority; the submitting call still controls the SDK acceptance write.
  const idleMinutes = parentAttempt.frozen.budget?.max_duration_ms === undefined
    ? deps.options.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined;
  if (idleMinutes !== undefined && !isModelIdleMinutes(idleMinutes)) throw new RangeError("Invalid modelIdleMinutes");
  const modelIdleMs = idleMinutes === undefined ? undefined : idleMinutes * MILLISECONDS_PER_MINUTE;
  const childCleanup = new AbortController();
  const resume = () => deps.dispatchGuards.run({ ...control, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), bindModelDispatch: modelReceipts(state, child.session.id, dispatch?.sent, undefined, labels, undefined, childCleanup.signal) }, () => runtime.subagents.continue({
    child: child.ref,
    expected: { parent: { session: child.parentSession, run: child.parentRun }, expectedRun: child.run },
    assertBeforeAccept: () => { requireSynchronous(execution?.assertBeforeStart?.()); execution?.assertSubagent?.(role); directoryProof?.assertCurrent(); },
    ...(renewedRoot ? { renewedRoot } : {}),
    history: "session",
    ...(queued ? { queued } : {}),
    readOpening,
    start: {
      protocol: model.protocol,
      endpoint: model.endpoint,
      model: model.model,
      credentialRef,
      ...(Object.keys(params).length ? { params } : {}),
      timeoutMs: parentAttempt.frozen.budget?.max_duration_ms ?? MAX_TIMER_MS,
      messages: [
        ...(directive ? [{ role: "system" as const, zone: "dynamic" as const, text: directive }] : []),
        ...childTail(role, child.character ? undefined : delivery.instructions), ...(opening.text ? [{ role: "user" as const, text: opening.text }] : []),
      ],
      ...cache,
    },
    agent: {
      idempotencyKey: requestKey,
      mode: child.envelope?.mode ?? "autonomous",
      toolNames: child.tools ? [...child.tools] : [],
      budget: {
        maxWallClockMs: parentAttempt.frozen.budget?.max_duration_ms ?? Infinity,
      },
    },
  }));
  const continued = await (!child.character && parentAttempt.memory_context
    ? deps.memoryAuthority.forAttempt(parentRun.session_id, parentIndex.attempts.indexOf(parentAttempt), resume, authority.prepare, undefined, child.session)
    : resume()).catch(error => { childCleanup.abort(); bound.reject(error); work?.release(); state.childActionControllers.get(child.session.id)?.abort(); state.childActionControllers.delete(child.session.id); throw error; });
  deps.effects.accept();
  try { work?.accept(continued.run); } catch (error) { childCleanup.abort(); bound.reject(error); continued.control.stop("cancelled"); work?.release(); throw error; }
  const newRunId = continued.run.ref.id;
  const childRun = { session_id: child.session.id, run_id: newRunId };
  state.sessionRuns.add(newRunId);
  state.activeRuns.set(newRunId, {
    selectPrompt: dispatch?.select, live: () => ["prepared", "running"].includes(continued.run.state), policy: continued.policy,
    stop: () => stopSdkRun(continued.run), usePolicy: authority.usePolicy,
    ...(work ? { work, workSelection: work.permission.mode !== "original", useExact: authority.useExact } : {}),
    assertAuthority: assertCurrent,
    steer: steerNotice(deps.index, parentRun.session_id, continued.control, assertCurrent),
  });
  state.liveSessions.set(child.session.id, newRunId);
  state.runSessions.set(newRunId, child.session.id); state.runRefs.set(newRunId, continued.run.ref);
  const childController = state.childActionControllers.get(child.session.id);
  if (childController) {
    state.childActionControllers.delete(child.session.id);
    state.actionControllers.set(newRunId, childController);
    watchReplyIds(state, continued.run);
  }
  if (rootRef) state.runRoots.set(newRunId, rootRef);
  const bridgeFailed = async () => {
    const failReason = "Host review or ownership record of the subtask failed; it was stopped";
    const errors = state.subagentBridgeErrors.get(parentRun.run_id) ?? {};
    errors[newRunId] = failReason;
    state.subagentBridgeErrors.set(parentRun.run_id, errors);
    continued.control.stop("cancelled");
    try {
      await deps.index.update(parentRun.session_id, saved => {
        const attempt = saved.attempts.find(item => item.run_id === parentRun.run_id);
        if (attempt) attempt.subagent_errors = { ...attempt.subagent_errors, [newRunId]: failReason };
      });
    } catch {
      errors[newRunId] = failReason + " (this record could not be saved)";
    }
  };
  let continuedDone = false;
  let unsubContinued: (() => void) | undefined;
  const observeSupplement = appliedSupplements(deps.index, parentRun.session_id, dispatch?.select, () => continued.control.stop("cancelled"));
  unsubContinued = continued.run.subscribe(event => {
    observeSupplement(event);
    for (const changed of state.subagentListeners) changed(parentRun.run_id, event.type === "text-delta" || event.type === "reasoning-delta" ? "delta" : undefined);
    if (isTerminalEventType(event.type)) {
      if (!continuedDone) {
        continuedDone = true;
        queueMicrotask(() => { unsubContinued?.(); });
      }
      authority.finish();
      if (state.liveSessions.get(child.session.id) === newRunId) state.liveSessions.delete(child.session.id);
      state.activeRuns.delete(newRunId);
      state.runRefs.delete(newRunId);
      state.runRoots.delete(newRunId);
      childController?.abort(); state.actionControllers.delete(newRunId);
      childCleanup.abort();
    }
    if (event.type === "command-receipt") {
      const events = state.commandEvents.get(newRunId) ?? [];
      if (!events.some(saved => sameRef(saved.receiptRef, event.receiptRef))) events.push(event);
      state.commandEvents.set(newRunId, events);
    }
    if (event.type === "awaiting-approval" && deps.approvals) {
      void deps.approvals.mirrorPending({ pendingRef: event.pendingRef, owner: parentIndex.owner, run: childRun })
        .catch(rootRef ? bridgeFailed : () => continued.control.stop("cancelled"));
    }
  });
  try {
    await deps.effects.start(execution, async () => {
    await deps.index.update(parentRun.session_id, saved => {
      const attempt = saved.attempts.find(item => item.run_id === parentRun.run_id);
      if (!attempt) return;
      (attempt.subagent_retry_tasks ??= {})[newRunId] = opening;
      if (opening.kind === "continue") (attempt.subagent_person_continuations ??= []).push(newRunId);
    });
    if (childIndex && baseFrozen && (rootRef || baseFrozen.action_gateway)) {
      await deps.index.update(child.session.id, saved => {
        saved.attempts.push({ started_at: new Date().toISOString(), task: opening.text, task_spans: opening.task_spans, run_id: newRunId, ...(rootRef ? { root_ref: rootRef } : {}), frozen: structuredClone(baseFrozen) });
      });
    }
    });
    bound.resolve();
  } catch (error) {
    bound.reject(error);
    continued.control.stop("cancelled");
    throw error;
  }
  return childRun;
}

function nodeSubagentsPort(deps: PortDeps): NonNullable<PrologueRuntimePort["subagents"]> {
  const restoreRole = childRoleRestorer(deps.runtime, deps.options.budgets);
  const port = createPrologueSubagents(deps.runtime, async run => {
      const index = await deps.index.read(run.session_id), attempts = index?.attempts.filter(attempt => attempt.run_id === run.run_id) ?? [], attempt = attempts[0];
      if (!attempt || !attempt.frozen.directory && !attempt.frozen.action_gateway) throw agentErrors.directory_unauthorized("Parent lacks a directory or action gateway", { key: "common.error.invalid" });
      return {
        child_openings: attempts.length === 1 && !attempt.refused ? attempt.child_openings : undefined,
        path: attempt.frozen.directory?.canonical_path ?? null,
        roles: attempt.subagent_roles ?? [],
        roots: attempt.subagent_roots,
        plan_revision: attempt.plan_revision,
        budgets: attempt.subagent_budgets,
        person_openings: personalContinuationOpenings(attempts),
        retry_openings: attempts.length === 1 && !attempt.refused ? attempt.subagent_retry_tasks : undefined,
        nodes: attempt.subagent_nodes,
        errors: { ...attempt.subagent_errors, ...deps.state.subagentBridgeErrors.get(run.run_id) },
      };
    }, {
      defaultMaxTurns: (deps.options.budgets ?? DEFAULT_ASSISTANT_BUDGETS).childTurns,
      readQuestion: async (parent, child, id, revision) => readPendingQuestion(deps, { session_id: child.session.id, run_id: child.run.id }, id, revision, await childQuestionScope(deps.index, parent, child)),
      answerQuestion: async (parent, child, answer) => (await answerPending(deps, await childQuestionScope(deps.index, parent, child))({ session_id: child.session.id, run_id: child.run.id }, answer)) as "delivered" | "queued",
      async extendBudget(parentRun, subagentId, addAttempts) {
        await deps.index.update(parentRun.session_id, saved => {
          const attempt = saved.attempts.find(item => item.run_id === parentRun.run_id);
          if (!attempt) throw agentErrors.run_unknown("Missing parent run for subtask budget change", { key: "workbench.prologue.error.parent-run-missing" });
          const budgets = attempt.subagent_budgets ??= {};
          const current = budgets[subagentId]?.max_attempts ?? SUBAGENT_DEFAULT_MAX_ATTEMPTS;
          budgets[subagentId] = { max_attempts: current + addAttempts };
        });
      },
      continueChild: input => continueSubagentAttempt(deps, input, restoreRole),
    });
  return {
    workspaces: true as const,
    ...port,
    async subscribe(run, changed) {
      const listen = (parentRunId: string, kind?: "delta") => { if (parentRunId === run.run_id) changed(kind); };
      deps.state.subagentListeners.add(listen);
      const stopSdk = deps.runtime.subagents.subscribe(event => {
        if (event.handle.parentRun.id === run.run_id) changed();
      });
      return () => { deps.state.subagentListeners.delete(listen); stopSdk(); };
    },
    command: async (run, id, input, control) => {
      const child = deps.runtime.subagents.list().find(one => one.ref.id === id && one.parentRun.id === run.run_id && one.parentSession.id === run.session_id);
      if (!child) throw agentErrors.collaboration_unknown("Subtask does not belong to this parent run", { key: "common.error.invalid" });
      const parent = await deps.index.read(run.session_id);
      const role = childGrant(new Map(parent?.attempts.find(one => one.run_id === run.run_id)?.subagent_roles), child.character);
      if (!role) throw agentErrors.role_not_declared("Cannot verify original subagent role", { key: "common.error.invalid" });
      const execution = { ...control.execution, assertBeforeStart: () => {
        control.execution.assertBeforeStart?.(); control.execution.assertSubagent?.(role);
        if (input.kind !== "answer") return;
        const current = deps.runtime.subagents.list().find(one => one.ref.id === id);
        if (!current || current.parentSession.id !== run.session_id || current.parentRun.id !== run.run_id
          || current.run.id !== input.child_run.run_id || current.session.id !== input.child_run.session_id) throw agentErrors.collaboration_conflict("Original subtask run changed", { key: "workbench.prologue.error.subtask-changed" });
        const problem = subagentAuthorityProblem(deps.runtime, current);
        if (problem) throw agentErrors.collaboration_conflict("Subtask authority changed", { key: SUBTASK_AUTHORITY_KEYS[problem] });
      } };
      try { return await deps.effects.start(execution, () => port.command!(run, id, input, { ...control, execution })); }
      finally { for (const changed of deps.state.subagentListeners) changed(run.run_id); }
    },
  };
}

/** The port the adapter drives: every capability the Node composition offers, each from its own part. */
export function createNodePort(deps: PortDeps): PrologueRuntimePort {
  const { runtime, state, stepBoards, messages, mcpLibrary } = deps;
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
    unexecutedApprovalCall(run, waiting) {
      return unexecutedApprovalCallOf(runtime, run, waiting);
    },
    async readToolFailures(run) {
      const saved = await deps.index.read(run.session_id);
      const attempt = saved?.attempts.find(item => item.run_id === run.run_id);
      const records: import("./prologue-stream.js").ToolFailureRecords = Object.assign(Object.create(null), attempt?.tool_refusals);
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
      sendForPeople: async (project, input, actorId) => {
        const from = await deps.index.read(input.from_session).catch(() => undefined);
        const to = await deps.index.read(input.to_session).catch(() => undefined);
        if (!from || !to || from.owner.project_id !== project || from.parent_run || to.parent_run || !sameSessionOwner(from.owner, to.owner)) {
          throw agentErrors.message_refused("Session messages require two sessions in the same project", { key: "workbench.prologue.error.message-project" });
        }
        if (input.in_reply_to) {
          const parent = readEnvelope(input.in_reply_to);
          const parentFrom = parent && await ownerOfSession(parent.from.id);
          const parentTo = parent && await ownerOfSession(parent.to.id);
          if (!parent || !parentFrom || !parentTo || !sameSessionOwner(from.owner, parentFrom) || !sameSessionOwner(from.owner, parentTo)) {
            throw agentErrors.session_unknown("Message owner does not match the session", { key: "common.error.invalid" });
          }
        }
        return messages.sendForPeople(project, input, actorId);
      },
      act: async (project, id, action, detail, actorId) => {
        await assertEnvelopeSameOwner(project, id);
        return messages.act(project, id, action, detail, actorId);
      },
      prioritize: prioritize(deps),
    },
    collaboration: { ...deps.waitsPort.collaboration, serveStarts: starter => deps.starts.serve(starter), revise: (run, amendment, actor, ledger) => stepBoards.amend(run, amendment, actor, ledger), boards: deps.workGraphs.port },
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
    conversationBoard: conversationBoardPort(runtime, deps.conversationBoards, deps.index),
    conversation: conversationPort(deps),
    images: createPrologueImageIntake(runtime, deps.options.storageRoot, RUN_MATERIAL_BYTES.item),
    memory: deps.platformMemory.capability,
    schedule: deps.schedule.port(runtime, deps.index, deps.effects),
    recovery: deps.recovery.port,
    ...(deps.options.reviewQueue ? { subagents: nodeSubagentsPort(deps) } : {}),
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

/** Before a workspace is merged: no unfinished run may still write to, wait on, or hold an unknown outcome in those directories. */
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
        // Read-only children in the main folder intentionally have no SessionIndex (prologue-run.ts:508-509);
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
      if (!attempts.length || attempts.some(attempt => attempt.frozen.execution !== "read-only" && attempt.frozen.directory && paths.includes(attempt.frozen.directory.canonical_path)
        || attempt.subagent_roots?.some(root => paths.includes(root.path)))) throw agentErrors.directory_busy("Directory still has pending writes or unverified effects", { key: "workbench.prologue.error.folder-busy", args: { title: saved.title } });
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
