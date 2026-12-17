import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { SESSION_HANDOFF, PLAN_UPDATE } from "../coordination-prompts.js";
import { createHash } from "node:crypto";
import type { Runtime } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { createConversationBoards, type ConversationBoards } from "./prologue-conversation-board.js";
import { prepareInferenceCredential, type PrologueCredentialBridge } from "./prologue-credentials.js";
import { createPrologueInference, type TrackTextRun } from "./prologue-inference.js";
import { withDispatchControl } from "./prologue-dispatch.js";
import { createSessionMessages } from "./prologue-messages.js";
import { applyUnknownCommandOutcomes, createConfirmedPlanBoards, mergeStepFacts, shape, type PlanPlace, type StepFactLog } from "./prologue-confirmed-plan.js";
import { restorePrologueRun } from "./prologue-restored-session.js";
import { readSdkRunEvents } from "./prologue-run-events.js";
import { createPrologueWaits } from "./prologue-waits.js";
import { unexecutedApprovalCallOf, type DispatchGuards, type NodeHost, type PrologueNodeAdapterOptions, type RoundState } from "./prologue-node-kit.js";
import type { SessionIndexStore } from "./prologue-session-index.js";
import { commandEndOf } from "./prologue-command-end.js";
import { matchCommandReceipts, readCommandReceipt } from "./prologue-command-receipts.js";

/**
 * The coordination parts of the Node composition (W4-06): the conversations' and projects' boards, messages between
 * sessions, parked sessions and background commands, the rounds' plans, and the inference client with its builder agents.
 */

/** Every conversation's board and every project's board; what each conversation's round covers is kept beside them. */
export function createNodeConversationBoards(options: PrologueNodeAdapterOptions, host: NodeHost, runtime: Runtime, index: SessionIndexStore, state: RoundState): ConversationBoards {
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
export function createNodeCoordination(runtime: Runtime, index: SessionIndexStore, state: RoundState, boards: ConversationBoards) {
  /** Tell a session's main round that is running now; false when it has none. */
  const steerSession = async (sessionId: string, text: string) => {
    const run = state.liveSessions.get(sessionId), active = run ? state.activeRuns.get(run) : undefined;
    if (!active?.live()) return false;
    await active.steer(text, SESSION_HANDOFF);
    return true;
  };
  const messages = createSessionMessages(runtime, {
    async owner(sessionId) {
      const saved = await index.read(sessionId).catch(() => undefined);
      if (saved) return { project: saved.owner.project_id, ref: saved.ref, subtask: Boolean(saved.parent_run) };
      // A subtask with nothing for the Host to review keeps no index of its own: it is its parent's.
      const child = runtime.subagents.list().find(one => one.session.id === sessionId);
      const parent = child && await index.read(child.parentSession.id).catch(() => undefined);
      return parent ? { project: parent.owner.project_id, ref: child!.session, subtask: true } : undefined;
    },
    async title(_project, sessionId) {
      return (await index.read(sessionId).catch(() => undefined))?.title ?? sessionId;
    },
    steer: (sessionId, text) => steerSession(sessionId, text),
    async overlapping(sessionId) {
      // The files this session's round under way names or wrote, against the other work under way in its directory.
      const saved = await index.read(sessionId).catch(() => undefined);
      if (!saved) return [];
      const project = saved.owner.project_id, mine = (await boards.project.read(project)).items.find(item => item.session_id === sessionId && item.state === "running");
      if (!mine) return [];
      const seen = await boards.project.read(project, { session_id: sessionId, directory: mine.directory, paths: mine.paths });
      return [...new Set(seen.overlaps.map(overlap => overlap.conversation.session_id))];
    },
    async load(sessionId) { await index.read(sessionId).catch(() => undefined); },
    selectPrompt: runId => state.activeRuns.get(runId)?.selectPrompt,
    assertAuthority(runId) {
      const active = state.activeRuns.get(runId);
      if (active) active.assertAuthority();
      else if (state.sessionRuns.has(runId)) throw agentErrors.message_closed("Cannot send session messages after the round ended", { key: "workbench.prologue.error.round-ended" });
    },
  });
  /** The project's waits and continuations, and background commands (the SDK hands a wait that is over to a live round). */
  const waitsPort = createPrologueWaits(runtime, {
    project: async sessionId => (await index.read(sessionId).catch(() => undefined))?.owner.project_id,
    title: async sessionId => (await index.read(sessionId).catch(() => undefined))?.title ?? sessionId,
    async projectTitle(boardId, sessionId) {
      const owner = boards.owner(boardId);
      return owner?.kind === "project" ? boards.project.title(owner.project, sessionId) : undefined;
    },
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
  }, (run, entry) => index.update(run.session_id, saved => {
    const attempt = saved.attempts.find(item => item.run_id === run.run_id);
    if (!attempt) throw agentErrors.run_unknown("Plan run not found", { key: "workbench.prologue.error.run-missing" });
    const { stepId, fact } = entry();
    ((attempt.step_facts ??= {})[stepId] ??= []).push(fact);
  }), async (run, text) => {
    // Only a round still running hears about changes; a settled one reads the graph when it next starts.
    const active = state.activeRuns.get(run.run_id);
    if (!active?.live()) return false;
    await active.steer(text, PLAN_UPDATE);
    return true;
  }, sessionId => state.liveSessions.has(sessionId), (place, sessionId) => readPlanUnknownStepIds(runtime, index, state, place, sessionId));
  return { messages, waitsPort, stepBoards };
}

async function readPlanUnknownStepIds(
  runtime: Runtime,
  index: SessionIndexStore,
  state: RoundState,
  place: PlanPlace,
  sessionId: string,
): Promise<ReadonlySet<string>> {
  const saved = await index.read(sessionId).catch(() => undefined);
  const attempts = saved?.attempts.filter(item => item.plan_revision === place.revision && item.run_id) ?? [];
  if (!saved || !attempts.length) return new Set();
  const facts = mergeStepFacts(attempts.map(item => item.step_facts));
  let projected = shape(runtime, runtime.boards.get(place.ref), place, sessionId, id => state.liveSessions.has(id), facts);
  const sdkSession = await runtime.sessions.open(saved.ref).catch(() => undefined);
  if (!sdkSession) return new Set(projected.nodes.filter(node => node.unknown_outcome).map(node => node.id));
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
    const commands = stream.activity.filter(item => (item.name === "start-command" || item.name === "run-command") && item.state === "completed");
    const receipts = await matchCommandReceipts({ runtime, index, state }, sessionId, attempt.run_id!, new Set(commands.map(item => item.call_id))).catch(() => undefined);
    for (const item of commands) {
      const match = receipts?.get(item.call_id);
      if (!match) continue;
      const receipt = await readCommandReceipt(runtime, attempt.run_id!, match).catch(() => undefined);
      if (receipt) item.command_end = commandEndOf(receipt);
    }
    projected = applyUnknownCommandOutcomes({ phase: stream.phase, activity: stream.activity }, projected);
  }
  return new Set(projected.nodes.filter(node => node.unknown_outcome).map(node => node.id));
}

/** The inference client (closed with the runtime). */
export function createNodeInference(runtime: Runtime, credentials: PrologueCredentialBridge, dispatchGuards: DispatchGuards, trackTextRun: TrackTextRun, budgets?: AssistantBudgets, modelIdleMinutes?: () => number | undefined) {
  const inference = createPrologueInference(runtime, prepareInferenceCredential(credentials), (guard, operation) => withDispatchControl(dispatchGuards, guard, operation),
    trackTextRun, budgets, modelIdleMinutes);
  return { inference, close: () => inference.close() };
}
