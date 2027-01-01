import { agentRoundOver, isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type {
  AgentCheckpointsCapability,
  AgentRecoveryCapability,
  AgentRunRef,
  AgentRunView,
  AgentRuntimeCapabilityMatrix,
  AgentRuntimeDescriptor,
  AgentSessionView,
  AgentSubagentRequestResult,
  AgentSubagentsCapability,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentConversationCapability, AgentConversationCompactResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { emptyCapabilityMatrix } from "../tool-catalog.js";
import { AGENT_RUNTIME } from "../tool-catalog.js";
import type { PrologueAdapterOptions, PrologueRuntimePort } from "./prologue-node-kit.js";
import type { PrologueRunStore } from "./prologue-run-store.js";

export const PROLOGUE_RUNTIME_ID = "prologue";

/** Writes require the Host approval owner; commands additionally require durable receipts. */
function currentCapabilities(approvalsAttached: boolean, receiptsAttached: boolean): AgentRuntimeCapabilityMatrix {
  const matrix = emptyCapabilityMatrix();
  if (approvalsAttached) matrix["text-edit"] = "supported";
  if (receiptsAttached) matrix["command.receipts"] = "supported";
  if (approvalsAttached && receiptsAttached) matrix.command = "supported";
  matrix["session.create"] = "supported";
  matrix["session.read"] = "supported";
  matrix["run.start"] = "supported";
  matrix["run.observe"] = "supported";
  matrix["run.control"] = "supported";
  // A compactor must be installed before advertising context compaction.
  matrix.compaction = "unsupported";
  matrix.usage = "supported";
  return matrix;
}

/** What this runtime says it supports: only what its composition really attached, narrowed further by the options. */
export function prologueDescriptor(options: PrologueAdapterOptions): AgentRuntimeDescriptor {
  const capabilities = currentCapabilities(options.approvals !== undefined, options.runtime.readCommandOutput !== undefined);
  if (options.runtime.mcpLibrary && options.approvals) capabilities.mcp = "partial";
  if (options.runtime.checkpoints) capabilities.checkpoint = "supported";
  if (options.runtime.compaction) capabilities.compaction = "supported";
  if (options.runtime.inlineMethods) capabilities.skills = "partial";
  if (options.runtime.subagents) capabilities.subagents = "partial";
  if (options.runtime.sessions.restore) capabilities["session.resume"] = "partial";
  const rank = { unsupported: 0, partial: 1, supported: 2 };
  for (const key of Object.keys(options.capabilities ?? {}) as Array<keyof AgentRuntimeCapabilityMatrix>) {
    const requested = options.capabilities![key];
    if (requested && rank[requested] < rank[capabilities[key]]) capabilities[key] = requested;
  }
  return {
    runtime_id: PROLOGUE_RUNTIME_ID,
    ...(options.runtime.actionTools ? { supports_action_tools: true } : {}), supports_character_limits: true,
    display_name: "Prologue",
    provider_version: options.providerVersion ?? AGENT_RUNTIME.version,
    capabilities,
  };
}

/** A round's children, read only after the round itself is read (and so held to its session). */
export function guardedSubagents(subagents: NonNullable<PrologueRuntimePort["subagents"]>, read: (run: AgentRunRef) => Promise<unknown>, store: PrologueRunStore): AgentSubagentsCapability {
  const hold = async <T>(sessionId: string, work: () => Promise<T>) => {
    if (store.startingSessions.has(sessionId)) throw agentErrors.session_busy("The subtask session is starting", { key: "workbench.agent-host.error.subtask-starting" });
    return store.withSessionHeld(sessionId, work);
  };
  const receipt = async (run: AgentRunRef, result: AgentSubagentRequestResult) => {
    if (result.state === "applied" && result.answer_delivery === "queued") await store.refreshRecovery(run.session_id);
    return result;
  };
  return {
    list: async run => { await read(run); return subagents.list(run); },
    ...(subagents.listForRuns ? { listForRuns: parents => subagents.listForRuns!(parents, read) } : {}),
    ...(subagents.admission ? { admission: async (parent, child) => { await read(parent); return subagents.admission!(parent, child); } } : {}),
    ...(subagents.questionCandidates ? { questionCandidates: session => subagents.questionCandidates!(session) } : {}),
    ...(subagents.stoppedByPerson ? { stoppedByPerson: sessions => subagents.stoppedByPerson!(sessions) } : {}),
    ...(subagents.queuedParents ? { queuedParents: owner => subagents.queuedParents!(owner) } : {}),
    ...(subagents.queueCandidates ? { queueCandidates: sessions => subagents.queueCandidates!(sessions) } : {}),
    ...(subagents.queueUnconfirmed ? { queueUnconfirmed: subagents.queueUnconfirmed } : {}),
    ...(subagents.resumeQueued ? { resumeQueued: async (parent, id, attempt, control) => {
      await read(parent);
      return hold(subagents.sessionOf(parent, id), () => subagents.resumeQueued!(parent, id, attempt, control));
    } } : {}),
    ...(subagents.resultCandidates ? { resultCandidates: sessions => subagents.resultCandidates!(sessions) } : {}),
    ...(subagents.parentSession ? { parentSession: child => subagents.parentSession!(child) } : {}),
    ...(subagents.subscribe ? { subscribe: async (run, changed) => { await read(run); return subagents.subscribe!(run, changed); } } : {}),
    ...(subagents.conversation ? { conversation: async (run, id) => { await read(run); return subagents.conversation!(run, id); } } : {}),
    ...(subagents.assertCurrent ? { assertCurrent: (...args) => subagents.assertCurrent!(...args) } : {}),
    ...(subagents.command ? { command: async (run, id, input, control) => {
      await read(run);
      if (input.kind === "resume-answer") await store.refreshRecovery(run.session_id);
      if (input.kind !== "continue" && input.kind !== "retry" && input.kind !== "resume-answer") return receipt(run, await subagents.command!(run, id, input, control));
      return hold(subagents.sessionOf(run, id), () => subagents.command!(run, id, input, control));
    } } : {}),
    ...(subagents.checkRequest ? { checkRequest: async (run, id, request, actor) => {
      await read(run);
      return receipt(run, await subagents.checkRequest!(run, id, request, actor));
    } } : {}),

  };
}

/** Closing an interrupted round: one of this session's (or a subtask's it lists), only while nothing else runs or rewinds in it. */
export function guardedRecovery(store: PrologueRunStore, runtime: PrologueRuntimePort, recovery: AgentRecoveryCapability): AgentRecoveryCapability {
  return {
    inspect: async session => { await store.loadSession(session.session_id); return recovery.inspect(session); },
    checkSteps: async run => {
      const held = await store.loadSession(run.session_id);
      if (!held.runs.some(one => one.run_id === run.run_id)) throw agentErrors.run_unknown("Run does not belong to this session", { key: "workbench.agent-host.error.round-wrong-session" });
      return recovery.checkSteps(run);
    },
    close: async (session, runId, expectedVersion) => {
      const held = await store.loadSession(session.session_id);
      // One of this session's rounds, or a subtask's interrupted round that this session's recovery lists as its own.
      if (!held.runs.some(run => run.run_id === runId)
        && !(await recovery.inspect(session)).runs.some(run => run.run_id === runId && run.subagent)) {
        throw agentErrors.run_unknown("Run does not belong to this session", { key: "workbench.agent-host.error.round-wrong-session" });
      }
      const latest = held.runs.at(-1);
      const phase = latest && store.requireRun(latest.run_id).view.phase;
      // A cleanly parked pure Q&A round restores as awaiting-input while session.recovery remains set (S2C-09); recovery.close still verifies can_close.
      const parked = Boolean(held.recovery && phase === "awaiting-input");
      if (store.startingSessions.has(session.session_id) || runtime.checkpoints?.busy?.(session)
        || phase && !isTerminalOrReconcilingAgentPhase(phase) && !parked) throw agentErrors.session_busy("Cannot close an interrupted run while the session is busy", { key: "workbench.agent-host.error.round-still-busy" });
      return store.withSessionHeld(session.session_id, async () => {
        const report = await recovery.close(session, runId, expectedVersion);
        await store.reloadSession(session.session_id, true);
        return report;
      });
    },
  };
}

/** Rewinding files: only while the session has no round running, no rewind under way and nothing left to check in any of its rounds. */
export function guardedCheckpoints(store: PrologueRunStore, checkpoints: AgentCheckpointsCapability): AgentCheckpointsCapability {
  return {
    busy: session => checkpoints.busy?.(session) ?? false,
    list: async session => { await store.loadSession(session.session_id); return checkpoints.list(session); },
    prepareRewind: async (session, checkpointId) => {
      const held = await store.loadSession(session.session_id);
      if (held.recovery || store.startingSessions.has(session.session_id) || checkpoints.busy?.(session)
        || held.runs.some(run => !isTerminalAgentPhase(store.requireRun(run.run_id).view.phase))) throw agentErrors.session_busy("Rewind blocked by an active or unreconciled operation", { key: "workbench.agent-host.error.rewind-busy" });
      return store.withSessionHeld(session.session_id, () => checkpoints.prepareRewind(session, checkpointId));
    },
  };
}

/**
 * Compacting because the person asked. A round on its way is let in first and then asked, as a running one is. A round that ends without
 * another model call never took the ask up, so the conversation is compacted right after it, under the same authority.
 */
export function guardedCompaction(store: PrologueRunStore, port: Pick<NonNullable<PrologueRuntimePort["conversation"]>, "compact" | "compactions">,
  observe: (run: AgentRunRef, listener: (view: AgentRunView) => void) => () => void) {
  const working = new Map<string, { work: Promise<AgentConversationCompactResult>; signal?: AbortSignal }>(), asked = new Set<string>();
  /** Conversations whose ask outlived its round, and the round after which one came to nothing. */
  const following = new Set<string>(), missed = new Map<string, string>();
  const taken = (view: AgentRunView) => view.activity.filter(item => item.name === "compaction").length;
  const compact: AgentConversationCapability["compact"] = async (session, compaction, execution = {}) => {
    const id = session.session_id;
    await store.released(id);
    const run = (await store.loadSession(id)).runs.at(-1), before = run && taken(store.current(store.requireRun(run.run_id)));
    execution.signal?.throwIfAborted();
    // Two asks for one idle conversation are one piece of work, unless the one who began it gives it up.
    const other = working.get(id);
    if (other) return other.work.catch(error => { if (other.signal?.aborted) return compact(session, compaction, execution); throw error; });
    const mine = { work: port.compact(session, compaction, execution, () => store.startingSessions.has(id)), signal: execution.signal };
    working.set(id, mine);
    try {
      const result = await mine.work;
      if (result.status === "compacted") missed.delete(id);
      if (result.status === "requested" && run) afterRound(run, before!, () => compact(session, compaction, { ...execution, signal: undefined }));
      return result;
    } finally { working.delete(id); }
  };
  const afterRound = (run: AgentRunRef, before: number, again: () => Promise<AgentConversationCompactResult>) => {
    if (asked.has(run.run_id)) return;
    asked.add(run.run_id);
    let settled = false, stop: (() => void) | undefined;
    const settle = () => { settled = true; asked.delete(run.run_id); stop?.(); };
    stop = observe(run, view => {
      if (settled) return;
      if (taken(view) > before) { settle(); return; }
      if (!agentRoundOver(view)) return;
      settle();
      // Nobody waits for this one: the conversation itself says it is under way, and what came of it.
      following.add(run.session_id);
      void again().then(({ status }) => status !== "nothing", () => false)
        .then(done => { if (!done) missed.set(run.session_id, run.run_id); following.delete(run.session_id); });
    });
    if (settled) stop();
  };
  return { compact,
    /** Where a conversation stands with it, for its session view. */
    standing(sessionId: string, latest: string | undefined): Pick<AgentSessionView, "compactions" | "compacting" | "compact_missed"> {
      const compactions = port.compactions(sessionId);
      return { ...(compactions ? { compactions } : {}), ...(working.has(sessionId) || following.has(sessionId) ? { compacting: true as const } : {}),
        ...(latest !== undefined && missed.get(sessionId) === latest ? { compact_missed: true as const } : {}) };
    } };
}
