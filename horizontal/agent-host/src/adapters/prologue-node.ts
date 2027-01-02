import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { BOARD_CHANGED, SESSION_HANDOFF, PLAN_UPDATE, SECOND_LOOK_FOUND, UNSETTLED, hostNote } from "../run-prompts.js";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { NoteFacts } from "../material-instructions.js";
import { createBoardChanges } from "./prologue-board-changes.js";
import { createHash, randomUUID } from "node:crypto";
import { createPrologueError, isPrologueError, type Runtime, isSupportedProtocol, listBuiltInProtocols } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { createConversationBoards, type ConversationBoards, registerHandedOutPutDown, registerPlanKept, registerStepPause, registerStepResume } from "./prologue-conversation-board.js";
import { prepareInferenceCredential, PrologueCredentialBridge, withDispatchControl, createCommandDispatchGuard, prepareDispatchFence } from "./prologue-approvals.js";
import { createPrologueInference, type TrackTextRun } from "./prologue-inference.js";
import { createSessionMessages, sessionsReach } from "./prologue-messages.js";
import { applyUnknownCommandOutcomes, createConfirmedPlanBoards, mergeStepFacts, shape, type PlanPlace, type StepFact, type StepFactLog } from "./prologue-confirmed-plan.js";
import { restorePrologueRun, readCommandEnds } from "./prologue-run-store.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import { createPrologueWaits, createWorkGraphs, registerWorkSteps, roundsTogether } from "./prologue-work-graphs.js";
import { unexecutedApprovalCallOf, type DispatchGuards, type NodeHost, type PrologueNodeAdapterOptions, type RoundState, readResource, readResourceText, createRoundState } from "./prologue-node-kit.js";
import { type SessionIndex, claimsRun, type SessionIndexStore, createSessionIndexStore } from "./prologue-session-index.js";
import { acquirePrologueStorageOwner } from "./prologue-common.js";
import { TOOL_PROMPTS, toolReply, GATEWAY_FEEDBACK } from "../gateway-prompts.js";
import { unconstrainedTextQuestions, answerPending, questionReader } from "./prologue-questions.js";
import { createPrologueSavedHistory, type PrologueSavedHistoryPort, createPrologueRecovery } from "./prologue-recovery.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { errorMessage, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSecondLook } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { isAbsolute, join } from "node:path";
import { createNodeHost } from "@prologue/sdk/node";
import { billedFor } from "./prologue-billing-task.js";
import { gatewayAnswers, gatewayStreamErrors } from "./prologue-gateway-answers.js";
import { commandBoundary } from "./command-boundary.js";
import { registerFolderAlone } from "./prologue-folder-alone.js";
import { createRoundNetwork, followNetworkCommands, type RoundNetwork } from "./prologue-network.js";
import { createRoundChecks, type RoundChecks } from "./prologue-checks.js";
import { unsettledNow, type Unsettled } from "../checks/before-stopping.js";
import { secondLook, settledLook, toldFindings } from "../checks/second-look.js";
import { pieceFrom, type WorkPorts } from "../checks/work-rounds.js";
import { createWorkStandings } from "../checks/work-standing.js";
import { backgroundEndOf, backgroundEnds } from "./prologue-common.js";
import { createChecksDesk } from "../checks/desk.js";
import type { AgentRuntimeAdapter, AgentRuntimeDiagnostics, AgentChecksCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sanitizeRoundReply } from "./prologue-reply-ids.js";
import { actionToolRefs } from "./prologue-action-tools.js";
import { createPrologueConditionCheckers, createPrologueSchedule } from "./prologue-checkers.js";
import { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import { heldByGroup, holdDispatches, settleOnBoard } from "./prologue-unknown-writes.js";
import { prologueEffects } from "./prologue-effects.js";
import type { ProloguePluginOperationPort } from "./prologue-plugin-operations.js";
import type { PrologueInferenceClient } from "../inference.js";
import { createPrologueMcpLibrary } from "./prologue-mcp.js";
import { calledBy } from "../dispatch/parts.js";
import { createMcpRequestGuard } from "./prologue-mcp-dispatch.js";
import { createPrologueMemory } from "./prologue-memory.js";
import { createPrologueMemoryAuthority } from "./prologue-memory-authority.js";
import { goalVerifier, registerBlockedReports } from "./prologue-board-view.js";
import { stoppedByThem } from "./prologue-goal.js";
import { type ContinuationStarts, createContinuationStarts, lastStarted, roundsAlone, stoppedByPerson } from "./prologue-collaboration.js";
import { createRoundResourceExpiry } from "./prologue-round-setup.js";
import { createNodePluginOperations, createNodePort, createNodeRuntime, directoriesIdle, nodeMemoryConfig } from "./prologue-node-port.js";
import { createApprovals, createPendingPort, restoreReviewHistory } from "./prologue-review-documents.js";
import { registerChildDispatch } from "./prologue-round-children.js";
import { keepPicture, registerLooks } from "./prologue-pictures.js";
import { createPrologueReviewDecisions } from "./prologue-review-decisions.js";
import { createPrologueWorkLifetimes } from "./prologue-work-lifetimes.js";
import type { WorkLifetimes } from "../work-lifetimes.js";
import type { ChildPromptDispatch } from "../model-dispatch.js";
import { createPrologueSurfaces, type PrologueSurfaces } from "./prologue-surfaces.js";
import { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";
import { PrologueAgentAdapter } from "./prologue.js";

/**
 * The coordination parts of the Node composition (W4-06): the conversations' and projects' boards, messages between
 * sessions, parked sessions and background commands, the rounds' plans, and the inference client with its builder agents.
 */

/** Every conversation's board and every project's board; what each conversation's round covers is kept beside them. */
function createNodeConversationBoards(options: PrologueNodeAdapterOptions, host: NodeHost, runtime: Runtime, index: SessionIndexStore, state: RoundState): ConversationBoards {
  const workKind = `molis-conversation-scopes-${createHash("sha256").update(options.app.appId).digest("hex").slice(0, 24)}`;
  const workVersions = new Map<string, number>();
  return createConversationBoards(runtime, index, {
    async load(project) {
      const record = await host.storage.get({ kind: workKind, id: project });
      if (!record || record.tombstoned) return {};
      workVersions.set(project, record.version);
      const bytes = await host.storage.readSecure({ kind: workKind, id: project });
      try { return JSON.parse(new TextDecoder().decode(bytes)); } finally { bytes.fill(0); }
    },
    async save(project, scopes) {
      const bytes = new TextEncoder().encode(JSON.stringify(scopes));
      try {
        const record = await host.storage.commit({ kind: workKind, id: project, expectedVersion: workVersions.get(project) ?? 0, metadata: { schema: 1 }, secureBody: bytes });
        workVersions.set(project, record.version);
      } finally { bytes.fill(0); }
    },
  }, session => state.liveSessions.has(session));
}

/** Messages between sessions, waits and background commands, and the rounds' step boards. */
function createNodeCoordination(runtime: Runtime, index: SessionIndexStore, state: RoundState, boards: ConversationBoards, leavesOffline: RoundNetwork["leavesOffline"], starts: ContinuationStarts, unwoken: PrologueNodeAdapterOptions["unwoken"]) {
  /** Tell a session's main round that is running now; false when it has none. */
  const steer = async (sessionId: string, text: string, prompt: OwnedPrompt, facts: NoteFacts) => {
    const run = state.liveSessions.get(sessionId), active = run ? state.activeRuns.get(run) : undefined;
    if (!active?.live()) return false;
    await active.steer(text, prompt, facts);
    return true;
  };
  const messages = createSessionMessages(runtime, {
    async owner(sessionId) {
      const saved = await index.read(sessionId).catch(() => undefined);
      if (saved) return { project: saved.owner.project_id };
      // A subtask with nothing for the Host to review keeps no index of its own: it is its parent's.
      const child = runtime.subagents.list().find(one => one.session.id === sessionId);
      const parent = child && await index.read(child.parentSession.id).catch(() => undefined);
      return parent ? { project: parent.owner.project_id } : undefined;
    },
    // The conversation's latest round names it as its plugin does now; the session's own title is the one it was made with, and does
    // where the project's board cannot be read: a name holds up no message.
    async title(project, sessionId) {
      return await boards.project.title(project, sessionId).catch(() => undefined) || (await index.read(sessionId).catch(() => undefined))?.title || undefined;
    },
    steer: (sessionId, text, from) => steer(sessionId, text, SESSION_HANDOFF, { note: { notice: "session-message", ...(from ? { other_session: { title: from } } : {}) } }),
    async overlapping(sessionId) {
      // The files this session's round under way names or wrote, against the other work under way in its directory.
      const saved = await index.read(sessionId).catch(() => undefined);
      if (!saved) return [];
      const { mine, overlaps } = await boards.project.related(saved.owner.project_id, sessionId);
      return mine?.state === "running" ? overlaps.map(hit => hit.conversation.session_id) : [];
    },
    async load(sessionId) { await index.read(sessionId).catch(() => undefined); },
    selectPrompt: runId => state.activeRuns.get(runId)?.selectPrompt,
    leavesOffline,
    assertAuthority(runId) {
      const active = state.activeRuns.get(runId);
      if (active) active.assertAuthority();
      else if (state.sessionRuns.has(runId)) throw agentErrors.message_closed("Cannot send session messages after the round ended", { key: "workbench.prologue.error.round-ended" });
    },
  }, unwoken);
  /** The project's waits and continuations, and background commands (the SDK hands a wait that is over to a live round). */
  const waitsPort = createPrologueWaits(runtime, {
    project: async sessionId => (await index.read(sessionId).catch(() => undefined))?.owner.project_id,
    title: async sessionId => (await index.read(sessionId).catch(() => undefined))?.title ?? sessionId,
    toolOf: key => state.toldSessions.get(key)?.tool,
    async projectTitle(boardId, sessionId) {
      const owner = boards.owner(boardId);
      return owner?.kind === "project" ? boards.project.title(owner.project, sessionId) : undefined;
    },
    async handedBy(sessionId, node) {
      const handout = (await index.read(sessionId))?.handed_out?.find(({ node_id }) => node === node_id || node.startsWith(`${node_id}.`));
      return handout && calledBy(handout)?.run_id;
    },
    lastStarted: async (sessionId, upTo) => lastStarted((await index.read(sessionId))?.attempts ?? [], upTo),
    async givenUp(sessionId, at, let_go) {
      let last: Pick<SessionIndex["attempts"][number], "run_id" | "given_up" | "let_go"> | undefined;
      if (await index.read(sessionId)) await index.update(sessionId, saved => {
        const attempt = saved.attempts.filter(one => one.run_id && !one.refused).at(-1);
        if (attempt) { last = { ...attempt }; attempt.given_up = at; if (let_go) attempt.let_go = let_go; }
      });
      return async () => {
        if (last) await index.update(sessionId, saved => {
          const attempt = saved.attempts.find(one => one.run_id === last!.run_id);
          // Given up once more since: that stands.
          if (attempt?.given_up !== at) return;
          if (last!.given_up === undefined) delete attempt.given_up; else attempt.given_up = last!.given_up;
          if (last!.let_go === undefined) delete attempt.let_go; else attempt.let_go = last!.let_go;
        });
      };
    },
    endParts: async (...part) => await boards.endParts(...part) > 0,
  }, starts, roundsTogether(runtime, index.handouts));
  starts.reads(waitsPort.due, waitsPort.kinds);
  const recordFact = (run: { readonly session_id: string; readonly run_id: string }, entry: () => { stepId: string; fact: StepFact }) => index.update(run.session_id, saved => {
    const attempt = saved.attempts.find(item => item.run_id === run.run_id);
    if (!attempt) throw agentErrors.run_unknown("Plan run not found", { key: "workbench.prologue.error.run-missing" });
    const { stepId, fact } = entry();
    ((attempt.step_facts ??= {})[stepId] ??= []).push(fact);
  });
  const stepBoards = createConfirmedPlanBoards(runtime, boards, async run => {
    const saved = await index.read(run.session_id), attempt = saved?.attempts.find(item => item.run_id === run.run_id);
    if (!attempt || !saved) return undefined;
    const mergedFacts: StepFactLog | undefined = attempt.plan_revision !== undefined
      ? mergeStepFacts(saved.attempts.filter(item => item.plan_revision === attempt.plan_revision).map(item => item.step_facts))
      : attempt.step_facts;
    return {
      ...attempt,
      session: saved.ref,
      ...(mergedFacts && Object.keys(mergedFacts).length ? { step_facts: mergedFacts } : {}),
    };
  }, recordFact, async (run, text) => {
    // Only a round still running hears about changes; a settled one reads the graph when it next starts.
    const active = state.activeRuns.get(run.run_id);
    if (!active?.live()) return false;
    await active.steer(text, PLAN_UPDATE, { note: { notice: "plan-updated" } });
    return true;
  }, sessionId => state.liveSessions.has(sessionId), (place, sessionId) => projectPlan(runtime, index, state, place, sessionId));
  const changeBoard = createBoardChanges({ runtime, index, boards,
    async planAt(session, revision) {
      const run_id = [...(await index.read(session))?.attempts ?? []].reverse().find(item => item.plan_revision === revision && item.run_id)?.run_id;
      return run_id === undefined ? undefined : stepBoards.open({ session_id: session, run_id });
    },
    record: recordFact,
    tell: (session, text) => steer(session, text, BOARD_CHANGED, { note: { notice: "plan-updated" } }),
  });
  return { messages, waitsPort, stepBoards, changeBoard };
}

async function projectPlan(
  runtime: Runtime,
  index: SessionIndexStore,
  state: RoundState,
  place: PlanPlace,
  sessionId: string,
) {
  const saved = await index.read(sessionId).catch(() => undefined);
  const attempts = saved?.attempts.filter(item => item.plan_revision === place.revision && item.run_id) ?? [];
  if (!saved || !attempts.length) return;
  const facts = mergeStepFacts(attempts.map(item => item.step_facts));
  let projected = shape(runtime, runtime.boards.get(place.ref), place, sessionId, id => state.liveSessions.has(id), facts);
  const sdkSession = await runtime.sessions.open(saved.ref).catch(() => undefined);
  if (!sdkSession) return projected;
  const terminal = (await sdkSession.terminalRuns().catch(() => undefined)) ?? [];
  for (const attempt of attempts) {
    if (state.activeRuns.get(attempt.run_id!)?.live()) continue;
    const savedRun = terminal.find(run => run.id === attempt.run_id);
    const events = await readSdkRunEvents(sdkSession, attempt.run_id!, terminal).catch(() => undefined);
    if (!events) continue;
    const runRef = { session_id: sessionId, run_id: attempt.run_id! };
    const { state: stream } = restorePrologueRun({
      ref: runRef,
      frozen: attempt.frozen,
      started_at: attempt.started_at,
      task: attempt.task,
      events,
      ...(savedRun ? { terminal: true } : {}),
      ...(attempt.timing ? { timing: attempt.timing } : {}),
      ...(attempt.stop_intent ? { stop_intent: attempt.stop_intent } : {}),
      ...(attempt.stop_reason ? { stop_reason: attempt.stop_reason } : {}),
      ...(attempt.stop_category ? { stop_category: attempt.stop_category } : {}),
    }, waiting => unexecutedApprovalCallOf(runtime, runRef, waiting));
    const commands = stream.activity.filter(item => item.activity_kind === "command" && item.state === "completed");
    const ends = await readCommandEnds({ runtime, index, state }, runRef, new Set(commands.map(item => item.call_id)));
    for (const item of commands) if (Object.hasOwn(ends, item.call_id)) item.command_end = ends[item.call_id];
    projected = applyUnknownCommandOutcomes({ phase: stream.phase, activity: stream.activity }, projected);
  }
  return projected;
}

/** The inference client (closed with the runtime). */
function createNodeInference(runtime: Runtime, credentials: PrologueCredentialBridge, dispatchGuards: DispatchGuards, trackTextRun: TrackTextRun, budgets?: AssistantBudgets, modelIdleMinutes?: () => number | undefined) {
  const inference = createPrologueInference(runtime, prepareInferenceCredential(credentials), (guard, operation) => withDispatchControl(dispatchGuards, guard, operation),
    trackTextRun, budgets, modelIdleMinutes);
  return { inference, close: () => inference.close() };
}

export { PrologueCredentialBridge, type PrologueCredentialHost } from "./prologue-approvals.js";

export type { PrologueNodeAdapterOptions } from "./prologue-node-kit.js";

/**
 * The SDK-specific Node composition, with colocated SDK helpers.
 *
 * It adapts the SDK's shapes to the narrow port the adapter needs, so the
 * adapter's behavior stays testable without a model, a network or a disk.
 * Its parts are their own modules (W4-06): the runtime and its port
 * (prologue-node-port), a round's start (prologue-run), reviews
 * (prologue-review-documents), recovery (prologue-recovery), the session index
 * (prologue-session-index), timed work (prologue-schedule) and the
 * coordination parts (prologue-node-parts); this file only puts them together.
 *
 * The packed SDK is exercised with MiniMax by prologue-node-live.test.ts.
 * This verifies the execution boundary; product entry and recovery need their
 * own end-to-end verification.
 */

/**
 * What Prologue's own adapter table says: which protocol keys exist, and which
 * of them lets us set a cache breakpoint.
 *
 * Read from the SDK rather than copied into a list of our own, so a rename over
 * there reaches our tests instead of quietly diverging. SDK imports stay within the Node composition and its colocated helpers;
 * the runtime port and plugin remain independent of SDK implementation types.
 */
export function prologueProtocolFacts(): ReadonlyArray<{
  readonly protocol: string;
  readonly prompt_cache: boolean;
}> {
  return listBuiltInProtocols().map((descriptor) => ({
    protocol: descriptor.protocol,
    prompt_cache: descriptor.supportsPromptCache === true,
  }));
}

/** Whether Prologue accepts this protocol name. */
export function prologueAcceptsProtocol(protocol: string): boolean {
  return isSupportedProtocol(protocol);
}

/**
 * Build the Prologue Runtime on the Node host.
 *
 * Without a Host review owner it stays read-only. Attaching that owner enables
 * workspace writes with untrusted approval; each writing role must also pass
 * the capability matrix and its frozen tool allowlist.
 */
export function createPrologueNodeAdapter(
  options: PrologueNodeAdapterOptions,
): Promise<PrologueAgentAdapter & { inference: PrologueInferenceClient; savedHistory: PrologueSavedHistoryPort; pluginOperations?: ProloguePluginOperationPort; checks: AgentChecksCapability; workLifetimes: WorkLifetimes;
  bindChildPromptDispatch(dispatch: ChildPromptDispatch): void; secondLook(run: AgentRunRef): Promise<AgentSecondLook | undefined>;
  activeRunCount(): number; withEffect: NonNullable<AgentRuntimeAdapter["withEffect"]>; assertDirectoriesIdle(paths: readonly string[]): Promise<void>;
  setCommandSandboxConsent(approved: boolean): Promise<void> }> & { close(): Promise<void> } {
  let release: (() => void) | undefined, closeAdapter: (() => Promise<void>) | undefined, closing: Promise<void> | undefined;
  let storageCleanup: (() => Promise<void>) | undefined;
  const cleanup = new Set<() => Promise<void>>();
  const keep = (close: () => unknown, nodeStorage = false) => {
    const pending = async () => {
      if (!cleanup.has(pending)) return;
      await close();
      cleanup.delete(pending);
    };
    cleanup.add(pending);
    if (nodeStorage) storageCleanup = pending;
    return pending;
  };
  const closePending = async () => {
    const cleanupFailures: unknown[] = [];
    for (const close of [...cleanup].reverse()) {
      if (close === storageCleanup && [...cleanup].some(other => other !== storageCleanup)) continue;
      try { await close(); } catch (failure) { cleanupFailures.push(failure); }
    }
    return cleanupFailures;
  };
  const relinquish = () => { release?.(); release = undefined; };
  const initialized = (async () => {
    if (typeof options?.storageRoot !== "string" || !isAbsolute(options.storageRoot)) {
      throw agentErrors.storage_root_invalid("Agent storage root must be an absolute path", { key: "common.error.invalid" });
    }
    if (!options.permissions) {
      throw agentErrors.work_invalid("Agent startup requires UnifiedPermissionService", { key: "common.error.invalid" });
    }
    release = acquirePrologueStorageOwner(options.storageRoot, options.storageOwner);
    try {
      const adapter = await initializePrologueNodeAdapter(options, keep);
      closeAdapter = adapter.close.bind(adapter);
      adapter.close = close;
      return adapter;
    } catch (error) {
      const failures = await closePending();
      if (failures.length) throw new AggregateError([error, ...failures], "Agent initialization and cleanup failed, retaining storage ownership");
      relinquish(); throw error;
    }
  })();
  // Keep this handle even when initialization rejects: the rejection does not close outstanding resources.
  function close(): Promise<void> {
    return closing ??= (async () => {
      await initialized.catch(() => undefined);
      if (closeAdapter) await closeAdapter();
      const failures = await closePending();
      if (failures.length) throw new AggregateError(failures, "Agent cleanup failed, retaining storage ownership");
      relinquish();
    })().catch(error => { closing = undefined; throw error; });
  }
  return Object.assign(initialized, { close });
}

async function initializePrologueNodeAdapter(options: PrologueNodeAdapterOptions, onFailureClose: (close: () => unknown, nodeStorage?: boolean) => () => Promise<void>) {
  // Async context holds only a trusted denial guard, never serializes it in a Run.
  const dispatchGuards: DispatchGuards = new AsyncLocalStorage();
  // Bound once the session records exist; until then no command has a network.
  let network: RoundNetwork | undefined;
  // Bound with the session records too; no round runs before, so nothing is there to keep read-only.
  let folderChecks: RoundChecks | undefined;
  const node = createNodeHost({
    storageRoot: options.storageRoot,
    ...commandBoundary(options.storageRoot, { commandHosts: root => network?.commandHosts(root) ?? [], commandLocalPorts: root => network?.localPorts(root) === true,
      ...(options.privatePaths ? { privatePaths: options.privatePaths } : {}), readOnlyPaths: () => folderChecks?.readOnlyPaths() ?? [] }),
    // Only on a computer without a working system sandbox, and only after the person's informed consent (D-28).
    ...(options.commandSandboxConsent === true ? { sandboxUnavailable: "user-approved" as const } : {}),
    beforeNetworkDispatch: () => prepareDispatchFence(dispatchGuards.getStore()),
    // A round looks again at what it was told; a single call checks the target of each model send it makes (104-1).
    beforeModelDispatch: async attempt => {
      const control = dispatchGuards.getStore();
      await control?.recheckTold?.();
      if (attempt) await control?.approveModelAttempt?.(attempt);
    },
    beforeCommandDispatch: createCommandDispatchGuard(dispatchGuards, command => network?.starting(command, folderChecks?.startedFor(command.commandId))),
    // A model call that got no response at all (the connection dropped) is sent again under the retry policy, rather
    // than ending the round: the person's decision (2026-09-27), knowing a dropped request may be billed twice.
    retryUnansweredModelCalls: true,
  });
  const state = createRoundState();
  let runtime: Awaited<ReturnType<typeof createNodeRuntime>>;
  type ModelHandle = Awaited<ReturnType<NodeHost["prepareModelNetwork"]>>;
  /** How long each model call may go unanswered, where that is limited. */
  const modelCalls = new WeakMap<ModelHandle, number | undefined>(), gatewayCalls = new WeakSet<ModelHandle>();
  const networkCommands = followNetworkCommands(node, () => runtime.capabilities.sandbox === "present", state);
  const dispatchedHost: NodeHost = {
    ...node,
    ...networkCommands.host,
    runCommand: (request, onProgress) => folderChecks ? folderChecks.host.runCommand(request, onProgress) : networkCommands.host.runCommand(request, onProgress),
    cancelCommand: commandId => folderChecks ? folderChecks.host.cancelCommand(commandId) : node.cancelCommand(commandId),
    async prepareModelNetwork(asked) {
      if (asked.channel !== "model" || asked.imageDownloadOf) return node.prepareModelNetwork(asked);
      const request = asked.answerFields ? billedFor({
        ...asked, extraHeaders: { ...asked.extraHeaders, "X-Request-Id": randomUUID() },
      }) : asked;
      const idleTimeoutMs = request.idleTimeoutMs ?? (request.timeoutMs < MAX_TIMER_MS ? undefined : dispatchGuards.getStore()?.modelIdleMs);
      // The runtime counts silence from the moment the request is out, and its limit for a connection runs until the answer begins. So connecting may be silent for
      // as long again: a model that answers in time is never cut short by the way there.
      const handle = await node.prepareModelNetwork(idleTimeoutMs === undefined ? request : { ...request, idleTimeoutMs, connectTimeoutMs: request.connectTimeoutMs ?? 2 * idleTimeoutMs });
      modelCalls.set(handle, idleTimeoutMs);
      if (request.answerFields) gatewayCalls.add(handle);
      return handle;
    },
    async executeModelNetwork(request) {
      const idleMs = modelCalls.get(request.handle), notify = modelCalls.has(request.handle) ? dispatchGuards.getStore()?.bindModelDispatch?.(request.handle.id) : undefined;
      const streamErrors = gatewayCalls.has(request.handle) ? gatewayStreamErrors() : undefined;
      if (!notify && idleMs === undefined && !streamErrors) return node.executeModelNetwork(request);
      let recorded = false, answered = false, over = false;
      // Set before the runtime sets its own for the connection, so it is over whenever that one is.
      const limit = idleMs === undefined ? undefined : setTimeout(() => { over = true; }, Math.min(2 * idleMs, MAX_TIMER_MS)), recordSent = () => { if (!recorded) { recorded = true; notify?.(); } }, recordAnswer = () => { answered = true; recordSent(); };
      try {
        return await node.executeModelNetwork({
          ...request,
          onDispatched: () => { recordSent(); request.onDispatched?.(); },
          // Supplying an onResponse callback opts the SDK into raw HTTP errors. Preserve the caller's mode.
          ...(request.onResponse ? { onResponse: info => { recordAnswer(); request.onResponse!(info); } } : {}),
          onFrame: chunk => { recordAnswer(); streamErrors?.(chunk); request.onFrame(chunk); },
          ...(request.onBytes ? { onBytes: bytes => { recordAnswer(); request.onBytes!(bytes); } } : {}),
        });
      } catch (error) {
        // The runtime names no reason where the time ran out before any answer. To the person it is the same silence.
        if (!over || answered || !isPrologueError(error) || error.code !== "MODEL_NETWORK_FAILED" || error.reason) throw error;
        throw createPrologueError(error.code, error.safeMessage, { reason: "idle-timeout" });
      } finally { clearTimeout(limit); }
    },
    // A dropped call of the Molis gateway may have been billed: only its own refusal lets it be sent again (`gatewayAnswers`).
    async inspectModelNetwork(handle) {
      const seen = await node.inspectModelNetwork(handle);
      return gatewayCalls.has(handle) ? { ...seen, retryable: false } : seen;
    },
  };
  // The steps that were handed out are there once the runtime is, and nothing is sent before.
  let handedOut: Parameters<typeof heldByGroup>[1]["handedOut"] | undefined;
  const held: import("./prologue-node-port.js").RunDeps["heldByGroup"] = async (...round) => handedOut !== undefined && heldByGroup(runtime, { index, handedOut }, ...round);
  const host = holdDispatches(dispatchedHost, () => runtime, held, run => toolReply(GATEWAY_FEEDBACK.heldByGroup, selectPrompt(run)));
  onFailureClose(() => host.closeStorage(), true);
  const effects = prologueEffects(host);
  const closeEffects = onFailureClose(() => effects.close());
  const decisions = createPrologueReviewDecisions(effects, options.app.appId);
  const workLifetimes = createPrologueWorkLifetimes(effects, options.app.appId);
  const closeWorkLifetimes = onFailureClose(() => workLifetimes.close());
  options.reviewQueue?.bindDecisionStore(decisions);
  options.reviewQueue?.bindPermissions(options.permissions);
  const schedule = createPrologueSchedule();
  // Bound after the runtime exists; the redactor it is given reaches it only when a screenshot is taken.
  let surfaceHost: PrologueSurfaces | undefined;
  const index = createSessionIndexStore(effects.host, options.app.appId);
  const memoryAuthority = createPrologueMemoryAuthority(options.memory, index, effects);
  const closeMemoryAuthority = onFailureClose(() => memoryAuthority.close());
  let approvals: ReturnType<typeof createApprovals>;
  const roundChecks = folderChecks = createRoundChecks({ runtime: () => runtime, node: { runCommand: networkCommands.host.runCommand, cancelCommand: node.cancelCommand }, state, index, permissions: options.permissions,
    ports: options.checks, sandboxed: () => runtime.capabilities.sandbox === "present",
    mirror: async (pendingRef, session_id, run_id) => {
      const saved = await index.read(session_id);
      if (!approvals || !saved) throw agentErrors.capability_unavailable("No review owner for a check's command", { key: "common.error.unavailable" });
      return approvals.mirrorPending({ pendingRef, owner: saved.owner, run: { session_id, run_id } });
    },
    refuse: async pendingRef => {
      await runtime.effects.answer(pendingRef, { kind: "effect-approval", answer: "deny" });
      const review_id = `prologue:${pendingRef.id}`;
      if (options.reviewQueue?.get(review_id)) options.reviewQueue.cancel(review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" });
    },
    dispatch: (assertCurrent, work) => dispatchGuards.run({ assertCurrent, beforeEffect: async () => { assertCurrent(); } }, work) });
  const closeRoundChecks = onFailureClose(() => roundChecks.close());
  // Bound to the runtime once it exists; nothing is looked at before a wait is registered.
  const selectPrompt = (runId: string) => state.activeRuns.get(runId)?.selectPrompt;
  const checks = createPrologueConditionCheckers({ selectPrompt, runtime: () => runtime, online: id => network?.open(id) === true, ports: options.checks, project: async id => (await index.read(id).catch(() => undefined))?.owner.project_id,
    owner: async id => (await index.read(id).catch(() => undefined))?.owner, round: async (id, run) => (await index.read(id))?.attempts.find(attempt => attempt.run_id === run) });
  // Who starts a continuation that may go on by itself: the starter the composition root serves, asked per session owner.
  const starts = createContinuationStarts(async id => (await index.read(id))?.owner,
    async id => { const { attempts = [], picked } = await index.read(id) ?? {}; return { alone: roundsAlone(attempts), stopped: stoppedByPerson(attempts), picked: picked?.id, let_go: attempts.flatMap(one => one.let_go ? [one.let_go.wait_id] : []) }; },
    async (id, run) => { const saved = await index.read(id); return !!saved && claimsRun(saved, run); });
  const closeStarts = onFailureClose(() => starts.close());
  // The board rule needs the boards, and the boards need the runtime: the rule reads them once they exist, and refuses before.
  let checkGoal: ReturnType<typeof goalVerifier> | undefined;
  let boardRule: ((who: { session: import("@prologue/sdk").ExactRef<"session"> }, board: string, action: "read" | "write") => boolean) | undefined;
  runtime = await createNodeRuntime(options, effects, (task, signal) => dispatchGuards.exit(() => schedule.run(task, signal)), () => surfaceHost, {
    selectPrompt,
    forRun: runId => state.dispatchChecks.get(runId),
    beforeChildDispatch: async child => state.childSlots.get(child.session.id)?.enter(),
    onAdmitted: async request => {
      const { parentRunId, parentSessionId, childSessionId, node } = request;
      await state.childAdmissions.get(parentRunId)?.(request);
      await index.update(parentSessionId, saved => {
        const attempt = saved.attempts.find(item => item.run_id === parentRunId) ?? saved.attempts.at(-1);
        if (attempt) (attempt.subagent_nodes ??= {})[childSessionId] = node;
      });
    },
  }, checks.checkers, memoryAuthority, state.modelRequests, starts, (who, board, action) => boardRule?.(who, board, action) ?? false, sessionsReach(index), input => checkGoal!(input), gatewayAnswers(ref => credentials.isGateway(ref)));
  starts.bind(runtime);
  // Its round reads as over once nothing of it is unknown any more, whoever could say so in the end.
  runtime.effects.subscribeSettled(effect => state.settledRuns.settled(effect));
  registerChildDispatch({ runtime, state });
  registerLooks(runtime, () => surfaceHost);
  runtime.hooks.register({ id: "molis-question-input", event: "tool-before", blocking: true, handler: unconstrainedTextQuestions });
  // Unified local-tool authority hook (`C-09`, `ai-05`): every local SDK tool (`session-send`, `board-report`, workspace tools, etc.)
  // rechecks the live run's caller/plugin authority before executing, so a disabled plugin or revoked caller commits no further tool calls.
  runtime.hooks.register({ id: "molis-run-authority", event: "tool-before", blocking: true, handler: context => {
    const runId = context.origin?.run;
    if (!runId) return { kind: "allow" as const };
    const active = state.activeRuns.get(runId);
    if (!active) {
      return state.sessionRuns.has(runId) ? { kind: "deny" as const, why: GATEWAY_FEEDBACK.closed.body } : { kind: "allow" as const };
    }
    try {
      active.assertAuthority();
      return { kind: "allow" as const };
    } catch {
      return { kind: "deny" as const, why: toolReply(TOOL_PROMPTS.authorityLost, active.selectPrompt) };
    }
  } });
  const roundNetwork = network = createRoundNetwork({ permissions: options.permissions, index, state, commands: networkCommands, checkAt: rootId => roundChecks.rootFor(rootId), conversationOf: board => conversationBoards.conversationOf(board),
    sandboxed: () => runtime.capabilities.sandbox === "present", toolAttempt: options.toolAttempt });
  const closeNetwork = onFailureClose(() => roundNetwork.close());
  roundChecks.register(runtime);
  if (options.folderAlone) registerFolderAlone({ runtime, index, state, alone: options.folderAlone });
  runtime.hooks.register({ id: "molis-network", event: "tool-before", blocking: true, handler: context => roundNetwork.toolVerdict(context) });
  let runtimeClosing: Promise<unknown> | undefined;
  const surfaceFailures = new Set<unknown>();
  const closeRuntime = onFailureClose(() => runtimeClosing ??= runtime.shutdown().catch(error => {
    // The SDK rethrows this exact Surface failure only after closing storage. A stopped state alone is insufficient:
    // later run cancellation and subagent flushing may still fail, and their original owner must remain retryable.
    if (!surfaceFailures.has(error)) runtimeClosing = undefined;
    throw error;
  }));
  // Unsubscribed before the runtime closes, also when initialization fails, so a plugin change never reaches a closed runtime.
  const unwatchMemoryPolicy = options.memory?.watchPolicy?.(policy => runtime.replaceMemoryConfig(nodeMemoryConfig(policy)));
  const closeMemoryPolicy = unwatchMemoryPolicy && onFailureClose(unwatchMemoryPolicy);
  const closeChecks = onFailureClose(() => checks.close());
  checks.open();
  surfaceHost = options.surfaces ? createPrologueSurfaces(() => runtime, options.surfaces, ref => readResourceText(runtime, ref), roundNetwork.open,
    (session, shot, assertCurrent) => keepPicture({ runtime, state, index }, session, shot, assertCurrent),
    (run, waiting) => { for (const listen of state.surfaceWaits) listen(run, waiting); }) : undefined;
  const closeSurfaces = onFailureClose(async () => {
    try { await surfaceHost?.close(); }
    catch (error) { rememberSurfaceFailures(error, surfaceFailures); throw error; }
  });
  const credentials = new PrologueCredentialBridge({
    host: { writeCredential: (input, control) => control ? effects.guardStorage({
      beforeEffect: () => control.beforeDispatch?.(), assert_current: () => control.assertCurrent?.(),
    }, () => runtime.credentials.write(input)) : runtime.credentials.write(input) },
    resolve: options.resolveCredential,
  });
  const mcpLibrary = createPrologueMcpLibrary(runtime, {
    permissions: options.permissions,
    withStorageGuard: (control, operation) => effects.guardStorage({ beforeEffect: control.beforeEffect, assert_current: control.assertCurrent }, operation),
    withDispatchGuard: (guard, operation) => withDispatchControl(dispatchGuards, guard, operation),
    requestGuard: transport => createMcpRequestGuard(transport, dispatchGuards),
    directoryAuthorized: options.checks?.directoryAuthorized,
    holdDirectory: options.checks?.holdWorkspaceDirectory,
    resolveConnection: options.resolveMcpConnection && ((id, endpoint, control) => options.resolveMcpConnection!(id, endpoint, {
      signal: control?.signal, beforeDispatch: control?.beforeEffect, assertCurrent: control?.assertCurrent,
    })),
    saveConnection: options.saveMcpConnection,
    subscribeConnections: options.subscribeMcpConnections,
    ...(options.mcpProgramFolders ? { programFolders: options.mcpProgramFolders } : {}),
    credentialRefFor: (ref, control) => credentials.mcpRefFor(ref, { signal: control?.signal, beforeDispatch: control?.beforeEffect, assertCurrent: control?.assertCurrent }),
  });
  const closeMcp = onFailureClose(() => mcpLibrary.dispose());
  const surfaces = () => surfaceHost;
  const platformMemory = createPrologueMemory(runtime, effects, memoryAuthority.binding);
  const pluginOperations = createNodePluginOperations(options, effects.host, runtime, decisions);
  const closePluginOperations = onFailureClose(() => pluginOperations?.close());
  const conversationBoards: ConversationBoards = createNodeConversationBoards(options, effects.host, runtime, index, state);
  boardRule = conversationBoards.access(options.boardPermission);
  // Board events live only in the process: each conversation board is matched with its project cell again.
  const boardFailures = await conversationBoards.resync();
  // From here on each conversation board's changes carry its project cell along.
  const stopFollowing = conversationBoards.follow((board, error) => { boardFailures.push({ board, error: errorMessage(error) }); });
  const closeBoardFollowing = onFailureClose(async () => stopFollowing());
  if (options.reviewQueue) registerStepPause({ runtime, index, conversationBoards, state, queue: options.reviewQueue });
  registerStepResume({ runtime, index, conversationBoards, state });
  registerPlanKept({ runtime, state });
  registerHandedOutPutDown({ runtime, state });
  const workGraphs = createWorkGraphs(runtime, index, conversationBoards, starts.again, undefined, options.unwoken);
  handedOut = workGraphs.port;
  registerWorkSteps({ runtime, conversationBoards, state });
  // Recover the owner’s own steps now. Cross-session work waits for its owner to recheck the assignment (§6.0n).
  await workGraphs.reconcile();
  await settleOnBoard({ runtime, state }, workGraphs.port);
  const { messages, waitsPort, stepBoards, changeBoard } = createNodeCoordination(runtime, index, state, conversationBoards, roundNetwork.leavesOffline, starts, options.unwoken);
  const closeMessages = onFailureClose(() => messages.close());
  const closeStepBoards = onFailureClose(() => stepBoards.close());
  const reviews = { runtime, host, state, index, options, surfaces, conversationBoards, decisions, folderChecks: roundChecks };
  const pendings = createPendingPort(reviews);
  approvals = createApprovals(reviews, pendings);
  const closeReviewHistory = restoreReviewHistory(reviews, pendings);
  const closeReviews = onFailureClose(async () => { await Promise.all([approvals?.close(), closeReviewHistory?.()]); });
  const checkpoints = options.reviewQueue ? createPrologueCheckpoints({ runtime, queue: options.reviewQueue, decisionStore: decisions, readIndex: index.read, readResource: ref => readResource(runtime, ref),
    remember: (id, intent) => index.update(id, saved => { (saved.rewinds ??= []).push(intent); }),
  }) : undefined;
  const closeCheckpoints = onFailureClose(() => checkpoints?.close());
  const { assertDirectoriesIdle, trackTextRun } = directoriesIdle(runtime, index);
  const { inference, close: stopInference } = createNodeInference(runtime, credentials, dispatchGuards, trackTextRun, options.budgets, options.modelIdleMinutes);
  const closeInference = onFailureClose(stopInference);
  const roundResources = createRoundResourceExpiry(runtime);
  const closeRoundResources = onFailureClose(() => roundResources.close());
  const recovery = createPrologueRecovery({ runtime, index, state, checkpoints, observeRun: options.observeRun });
  const readQuestion = questionReader(runtime);
  const workRounds: WorkPorts = { rounds: async id => (await index.read(id))?.attempts ?? [], read: run => adapter.read(run), children: async run => await port.subagents?.list(run) ?? [],
    stopped: async run => (await index.read(run.session_id))?.attempts.find(one => one.run_id === run.run_id)?.stopped_by_person === true, ends: (run, calls) => readCommandEnds({ runtime, index, state }, run, calls),
    background: session => runtime.background.list({ session }).map(task => { const end = backgroundEndOf(task); return { id: task.id, run_id: task.run?.id, going: end === undefined, ...(end === undefined || end === "unknown" ? {} : { end }) }; }) };
  const workStandings = createWorkStandings(index, workRounds);
  const port: ReturnType<typeof createNodePort> = createNodePort({ runtime, workRounds, workStandings, starts, effects, memoryAuthority, host, options, state, index, dispatchGuards, surfaces, network: roundNetwork, folderChecks: roundChecks, heldByGroup: held, mcpLibrary, platformMemory, credentials, changeBoard, stepBoards, conversationBoards, workGraphs, workLifetimes,
    messages, waitsPort, checkpoints, approvals, schedule, recovery, readQuestion, roundResources, trackTextRun,
    shutdown: async () => {
      await closeMemoryPolicy?.();
      for (const controller of state.actionControllers.values()) controller.abort();
      for (const controller of state.childActionControllers.values()) controller.abort();
      state.childActionControllers.clear(); state.childRoles.clear(); state.childAdmissions.clear(); state.subagentListeners.clear();
      state.actionControllers.clear();
      await closeNodeResources(closeSurfaces, [closeMemoryAuthority, closeEffects, closeMcp, closeInference, closeStepBoards, closeBoardFollowing, closeMessages, closeChecks, closeRoundChecks, closeNetwork,
        closeReviews, closeCheckpoints, closePluginOperations, closeWorkLifetimes, closeStarts, closeRoundResources, closeRuntime]);
      for (const slot of state.childSlots.values()) slot.release();
      state.childSlots.clear();
    } });

  const adapter = new PrologueAgentAdapter({
    runtime: { ...port, startAgentRun: input => effects.start(input, () => checks.starting(input.session_id, async () => {
      const started = await port.startAgentRun(input);
      // What the waits this round registers are checked against, look after look.
      const client = input.actions?.client ?? input.action_gateway?.client;
      checks.remember(started.run.ref.id, { session_id: input.session_id, ...(input.beforeDispatch ? { beforeDispatch: async () => { const fence = await input.beforeDispatch!(); requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); } } : {}), ...(input.root_path ? { root_path: input.root_path } : {}),
        ...(client ? { actions: { client } } : {}), ...(input.action_gateway ? { gateway: true as const } : {}), tools: index.read(input.session_id).then(saved => {
          const attempt = saved?.attempts.find(item => item.run_id === started.run.ref.id);
          return actionToolRefs(attempt?.frozen.action_tools ?? []);
        }) }, started.run);
      return started;
    })) },
    modelConfiguration: options.modelConfiguration,
    ...(options.memoryUsage ? { memoryUsage: options.memoryUsage } : {}),
    ...(options.observeRun ? { observeRun: options.observeRun } : {}),
    sanitizeReply: (runId, sessionId, text) => sanitizeRoundReply(state, runId, sessionId, text),
    approvals,
    answerPending: answerPending({ runtime, host, state, readQuestion, index, options, effects }),
  });

  registerBlockedReports({ runtime, index, state, runtimeId: PROLOGUE_RUNTIME_ID, readBoard: session => conversationBoards.read(session), readView: session => port.conversationBoard!.read(session) });
  const attemptOf = (saved: SessionIndex | undefined, run: AgentRunRef) => saved?.attempts.find(one => one.run_id === run.run_id);
  /** The conversations whose work is being looked over right now. */
  const lookedOver = new Set<string>();
  /** Whether another AI found something in what this round's work changed that the round is to deal with first. A look that cannot be made leaves the round to end as it would have. */
  const lookOver = async (ref: AgentRunRef, active: NonNullable<ReturnType<typeof state.activeRuns.get>>, signal: AbortSignal): Promise<boolean> => {
    const ask = active.secondLook, project = (await index.read(ref.session_id))?.owner.project_id, queue = options.reviewQueue;
    if (!ask || !project || !queue) return false;
    lookedOver.add(ref.session_id);
    try {
      await queue.refresh(project);
      const found = await secondLook({ rounds: workRounds, now: () => new Date().toISOString(), kept: async run => attemptOf(await index.read(run.session_id), run)?.second_look,
        keep: async (run, look) => { await index.update(run.session_id, saved => { const attempt = attemptOf(saved, run); if (attempt) attempt.second_look = look; }); },
        written: runs => queue.list(project).flatMap(({ document, run, requested_at }) => document.kind === "text-edit" && run && runs.some(({ run_id }) => run_id === run.run_id) ? [{ path: document.workspace_path ? join(document.workspace_path, document.target_path) : document.target_path, before: document.before_text, at: Date.parse(requested_at) }] : []).sort((a, b) => a.at - b.at) }, ref, ask, signal);
      if (found === undefined || found === "waits") return found === "waits";
      const told = await active.steer(hostNote(SECOND_LOOK_FOUND, { source: "second-look", findings: toldFindings(found.findings) }), SECOND_LOOK_FOUND, { reminder: { kind: "second-look", findings: found.findings.length } }).then(() => true, () => false);
      if (!told) await found.untold();
      return told;
    } catch { return false; } finally { lookedOver.delete(ref.session_id); }
  };
  checkGoal = goalVerifier({ runtimeId: PROLOGUE_RUNTIME_ID, readBoard: session => conversationBoards.read(session), stopped: (board, session) => stoppedByThem(board, session, index), readView: session => port.conversationBoard!.read(session),
    readGoal: async session_id => (await port.conversation!.read({ runtime_id: PROLOGUE_RUNTIME_ID, session_id })).goal, check: run => state.activeRuns.get(run)?.checkGoal, held: run => state.heldSteps.has(run),
    subjectOf: effect => runtime.effects.get(effect)?.proposal.subject, ables: run => state.activeRuns.get(run)?.ables ?? [], asked: run => state.activeRuns.get(run)?.asked === true,
    async tellUnsettled(session_id, run_id, signal) {
      const active = state.activeRuns.get(run_id), able = active?.ables ?? [];
      if (!active?.live() || !active.selectPrompt || !able.length) return false;
      const told = await roundChecks.looked(run_id).catch(() => false);
      // A look that cannot be made leaves the round to end as it would have: what it did is worth more than the reminder.
      const found = await unsettledNow(workRounds, workStandings, { session_id, run_id }).catch((): Unsettled => ({ items: [] }));
      // One that runs no commands can still put right what a check of the person's found.
      const said = able.includes("commands") ? found : { items: found.items.filter(({ what }) => what === "check") };
      return said.items.length > 0 && await active.steer(hostNote(UNSETTLED, { source: "before-stopping", ...said }), UNSETTLED, { reminder: { kind: "unsettled", ...said } }).then(() => true, () => false) || told || await lookOver({ session_id, run_id }, active, signal);
    },
    async writtenBefore(session_id, run, since) {
      const written: string[] = [];
      // A goal taken on into a new session keeps what the conversation's earlier ones wrote for it.
      for (let at: string | undefined = session_id; at;) {
        const saved = await index.read(at);
        for (const { run_id } of saved?.attempts ?? []) if (run_id && run_id !== run) {
          const { turn_changes = [] } = await adapter.read({ session_id: at, run_id });
          for (const turn of turn_changes) if (turn.at !== null && turn.at >= since) written.push(...turn.files.map(file => file.path));
        }
        at = saved?.continues;
      }
      return written;
    } });

  return Object.assign(adapter, { /** What another AI found as it looked over the work that ended with this round. */ async secondLook(run: AgentRunRef): Promise<AgentSecondLook | undefined> {
    const attempts = (await index.read(run.session_id))?.attempts ?? [], at = attempts.findIndex(one => one.run_id === run.run_id), look = attempts[at]?.second_look;
    if (!look) return undefined;
    // It still goes on only while a round of the same piece of work does.
    const live = state.liveSessions.get(run.session_id), now = attempts.findIndex(one => one.run_id === live);
    return now >= 0 && pieceFrom(attempts, now) <= at && (look.state !== "looking" || lookedOver.has(run.session_id)) ? look : settledLook(look);
  }, inference, savedHistory: createPrologueSavedHistory(runtime, index, { failures: run => port.readToolFailures!(run), ends: (run, ids) => readCommandEnds({ runtime, index, state }, run, ids),
    before: (run, commands) => workStandings.before(run, commands), cutOff: (run, activity) => Object.entries(backgroundEnds(runtime, run, activity)).flatMap(([id, end]) => end === "unknown" ? [id] : []) }), pluginOperations, workLifetimes, checks: createChecksDesk({ checks: roundChecks, permissions: options.permissions, sandboxed: () => runtime.capabilities.sandbox === "present", ...(options.checks?.folderState ? { folderState: options.checks.folderState } : {}),
    roundOf: async run => { const { turn_changes, checks } = await adapter.read(run); return { files: [...new Set(turn_changes?.flatMap(turn => turn.files.map(file => file.path)) ?? [])], ...(checks ? { checks } : {}) }; } }), diagnostics: () => {
    const seen = runtimeDiagnostics(runtime);
    const ours = [...boardFailures.map(entry => ({ kind: "conversation-board-resync-failed", code: null, detail: `board ${entry.board}: ${entry.error}` })), ...workGraphs.failures()];
    return { ...seen, ledger_failures: [...seen.ledger_failures, ...ours.map((entry, at) => ({ ...entry, seq: seen.ledger_failures.length + at + 1 }))] };
  },
    bindChildPromptDispatch(dispatch: ChildPromptDispatch) { state.childPromptDispatch = dispatch; },
    // The Host's own report, read as the command reviews read it (prologue-review-documents): only `present` is a working sandbox.
    commandSandbox: () => runtime.capabilities.sandbox === "present",
    networkOpen: (session_id: string) => roundNetwork.open(session_id), onNetworkClosed: (heard: () => Promise<void>) => roundNetwork.onClosed(heard),
    setCommandSandboxConsent: (approved: boolean) => node.setSandboxUnavailableConsent(approved),
    /** Synchronous count of currently live AI runs in this runtime (for bounded `/health.active_work`). */
    activeRunCount: () => {
      let count = 0;
      for (const run of state.activeRuns.values()) if (run.live()) count += 1;
      return count;
    },
    assertDirectoriesIdle, withEffect: effects.call });
}

function rememberSurfaceFailures(error: unknown, causes: Set<unknown>): void {
  if (error instanceof AggregateError) for (const cause of error.errors) rememberSurfaceFailures(cause, causes);
  else causes.add(error);
}

/** Surface cleanup can fail after an unknown write; other owners must finish before the Runtime they depend on closes. */
async function closeNodeResources(closeSurfaces: () => Promise<void>, closers: readonly (() => Promise<void>)[]): Promise<void> {
  const closeFailures: unknown[] = [];
  try { await closeSurfaces(); } catch (error) { closeFailures.push(error); }
  try { for (const close of closers) await close(); }
  catch (error) { closeFailures.push(error); }
  if (closeFailures.length === 1) throw closeFailures[0];
  if (closeFailures.length) throw new AggregateError(closeFailures, "Agent shutdown incomplete, unresolved effects still require reconciliation");
}

/** The runtime's own receipts, as the developer diagnostics page shows them. */
export function runtimeDiagnostics(runtime: Pick<import("@prologue/sdk").Runtime, "identity" | "state" | "assembly" | "capabilityReport" | "ledgerFailures">): AgentRuntimeDiagnostics {
  const report = runtime.capabilityReport;
  return {
    app: { app_id: runtime.identity.app.appId, app_version: runtime.identity.app.appVersion },
    state: runtime.state,
    fingerprint: runtime.assembly.fingerprint,
    slots: Object.entries(runtime.assembly.slots).map(([slot, resolved]) => ({ slot, state: resolved.state, implementation: resolved.implementation ?? null,
      version: resolved.version ?? null, why: resolved.why ?? null, fallback: resolved.usedFallback })),
    host: { requested: [...report.requested], effective: [...report.effective],
      not_present: Object.entries(report.actual).filter(([, state]) => state !== "present").map(([capability, state]) => ({ capability, state })) },
    ledger_failures: runtime.ledgerFailures.map(entry => ({ kind: entry.kind, seq: entry.seq, code: entry.code ?? null, detail: entry.detail ?? null })),
  };
}
