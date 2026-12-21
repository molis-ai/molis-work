import { originalInputOf } from "./prologue-original-inputs.js";
import { projectPeerNotice } from "./prologue-peer-notices.js";
import { projectReminder, withoutQueuedReminders } from "./prologue-execution-reminders.js";
import { readSdkRunEvents } from "./prologue-run-events.js";
import type { QueuedInput, Runtime } from "@prologue/sdk";
import type { AgentRecoveryReport, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentQueuedInput } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { PrologueRestoredSession, PrologueRuntimePort } from "./prologue.js";
import type { PrologueAdapterPorts } from "./prologue-ports.js";
import { recordRecoveredRun } from "./prologue-run-observation.js";
import type { createPrologueCheckpoints } from "./prologue-checkpoints.js";
import type { RoundState } from "./prologue-node-kit.js";
import { claimsRun, type SessionIndex, type SessionIndexStore } from "./prologue-session-index.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";

/**
 * What a session needs checked after an interruption, and its runs read back for the page (W4-06 split this out of the
 * Node composition). Nothing here re-runs anything: an operation without a known outcome stays to be checked.
 */
interface RecoveryDeps {
  readonly runtime: Runtime;
  readonly index: SessionIndexStore;
  readonly state: Pick<RoundState, "sessions">;
  readonly checkpoints: ReturnType<typeof createPrologueCheckpoints> | undefined;
  /** The work records of the session's rounds (`PrologueAdapterPorts.observeRun`). */
  readonly observeRun?: PrologueAdapterPorts["observeRun"];
}

type OpenWork = Awaited<ReturnType<Runtime["listOpenWork"]>>;

/** A run or open item of the session that no start claims: the only thing a start without a reference could have made. */
const unclaimedWork = (index: SessionIndex, terminal: readonly { id: string }[], open: OpenWork) =>
  terminal.some(ref => !claimsRun(index, ref.id))
  || open.items.some(item => item.origin.session === index.ref.id && !index.attempts.some(attempt => attempt.run_id === item.origin.run || attempt.run_id === item.id));

/** A supplement still waiting in the session, in the Host's words; the runtime's record stays its only owner. */
export const queuedInput = (input: QueuedInput): AgentQueuedInput => ({ input_id: input.inputId, text: input.text,
  ...(input.original ? { original: { ...input.original } } : {}),
  ...(input.acceptedAtMs === undefined ? {} : { accepted_at_ms: input.acceptedAtMs }),
  source: input.source === "app" ? "host" : input.source, ...(input.key ? { key: input.key } : {}), ...(input.about ? { about: input.about } : {}),
  ...(input.from ? { left_by: { run_id: input.from.run, applied: input.from.applied } } : {}) });

export function createPrologueRecovery(deps: RecoveryDeps) {
  const { runtime, index: sessionIndex } = deps;
  /** Subtasks of this session left without a known outcome, as the runtime projects them after a restart. */
  const childrenToReconcile = (sessionId: string) => runtime.subagents.list()
    .filter(child => child.parentSession.id === sessionId && child.state === "reconcile-required");

  /**
   * What waits for the next round, without the platform's reminders (taken back here, where every page reads the queue); a session
   * that cannot be opened leaves it unknown (undefined), never empty.
   */
  const queued = async (index: SessionIndex) => {
    const session = await runtime.sessions.open(index.ref);
    return session ? (await withoutQueuedReminders(index, session)).map(queuedInput) : undefined;
  };

  const inspect = async (sessionId: string): Promise<AgentRecoveryReport> => {
    const index = await sessionIndex.read(sessionId);
    if (!index) throw agentErrors.session_unknown("Session run index unavailable", { key: "workbench.prologue.error.session-missing" });
    const report = await runtime.sessions.inspectRecovery(index.ref);
    const open = await runtime.listOpenWork();
    const blockers: string[] = [];
    // Same rule as restoring the session: a start refused before its run existed, or one that provably made no run.
    if (index.attempts.some(attempt => !attempt.run_id && !attempt.refused)) {
      const opened = await runtime.sessions.open(index.ref);
      // Unreadable runs or open work leave the start unexplained; only a full, claimed picture rules it out.
      if (!opened || open.unavailable.length || unclaimedWork(index, await opened.terminalRuns(), open)) blockers.push(tryUiText("workbench.agent-host.recovery.unclaimed-start") ?? "A start did not save a complete reference, so its operations cannot be confirmed yet.");
    }
    if (report.runs.some(run => !index.attempts.some(attempt => attempt.run_id === run.ref.id))) blockers.push(tryUiText("workbench.agent-host.recovery.unlinked-turn") ?? "A turn is not linked to this session's start records and needs review.");
    if (open.unavailable.length) blockers.push(tryUiText("workbench.agent-host.recovery.storage-unreadable") ?? "Some execution records could not be read. Restore storage access and check again.");
    if (open.items.some(item => item.origin.session === sessionId && !report.runs.some(run => run.ref.id === item.origin.run || run.ref.id === item.id))) blockers.push(tryUiText("workbench.agent-host.recovery.unlinked-open-work") ?? "A pending wait or operation is not linked to an interrupted turn, so it cannot safely continue yet.");
    type RecoveredRun = Awaited<ReturnType<typeof runtime.sessions.inspectRecovery>>["runs"][number];
    const view = (run: RecoveredRun, subagent?: { subagent_id: string }) => {
      const reasons: string[] = [];
      if (run.live) reasons.push(tryUiText("workbench.agent-host.recovery.live-run") ?? "This session still has an active execution. Stop it from the execution controls.");
      if (run.operations.some(operation => operation.outcome === "unknown")) reasons.push(tryUiText("workbench.agent-host.recovery.unknown-operation") ?? "An operation has no verifiable result; it will not be replayed automatically or marked succeeded.");
      if (run.blockers.length && !reasons.length) reasons.push(tryUiText("workbench.agent-host.recovery.unverified-records") ?? "Execution or operation records are not yet verified. Check again later.");
      return { run_id: run.ref.id, version: run.version, live: run.live, waiting: run.waiting,
        operations: run.operations.map(({ effect_id, kind, summary, outcome }) => ({ effect_id, kind, summary, outcome })), blockers: reasons,
        can_close: run.canClose && blockers.length === 0, ...(run.canAnswer && blockers.length === 0 ? { can_answer: true as const } : {}),
        ...(run.questions.length ? { questions: run.questions.map(question => ({ pending_id: question.ref.id, pending_revision: question.ref.revision, kind: question.kind,
          prompt: question.prompt, ...(question.answered ? { answered: true as const } : {}) })) } : {}),
        ...(subagent ? { subagent } : {}) };
    };
    // A subtask cut off by a restart blocks every new round of its parent until its own interrupted run is closed.
    const children = [];
    for (const child of childrenToReconcile(sessionId)) {
      const own = await runtime.sessions.inspectRecovery(child.session).catch(() => undefined);
      if (!own) { blockers.push(tryUiText("workbench.agent-host.recovery.child-unreadable") ?? "A delegated task's interrupted record could not be read, so it cannot safely continue yet."); continue; }
      if (!own.runs.length) blockers.push(tryUiText("workbench.agent-host.recovery.child-missing-turn") ?? "A delegated task's result needs review, but no interrupted turn was found to close.");
      children.push(...own.runs.map(run => view(run, { subagent_id: child.ref.id })));
    }
    const queue = await queued(index);
    return { session_id: sessionId, blockers, ...(queue ? { inputs: queue } : {}),
      runs: [...report.runs.map(run => view(run)), ...children] };
  };

  /** Why a restored session needs checking before a new round, if it does, and which runs are cleanly parked on a pure Q&A question. */
  const restoreReasons = async (id: string, index: SessionIndex, terminal: readonly { id: string }[], open: OpenWork): Promise<{ reasons: string[]; parkedRuns: Array<{ ref: { id: string }; pendingId: string }> }> => {
    const reasons: string[] = [];
    if (open.unavailable.length) reasons.push(tryUiText("workbench.agent-host.recovery.open-work-unreadable") ?? "Unfinished work could not be inspected, so it cannot safely continue yet");
    const mine = open.items.filter(item => item.origin.session === id);
    // A round parked at a normal shutdown on a question that can still be answered waits for the person, not for checking.
    const parked = mine.length ? (await runtime.sessions.inspectRecovery(index.ref).catch(() => undefined))?.runs.filter(run => run.canAnswer && run.parked) ?? [] : [];
    const parkedRuns = parked.map(run => ({ ref: run.ref, pendingId: run.parked!.pending.id }));
    if (mine.length && mine.every(item => parked.some(run => item.id === run.ref.id || item.id === run.parked!.pending.id))) reasons.push(tryUiText("workbench.agent-host.recovery.parked-question") ?? "The previous turn stopped at a question waiting for your answer: answer to continue, or close that turn");
    else if (mine.length) reasons.push(tryUiText("workbench.agent-host.recovery.open-items") ?? "This session still has interrupted execution, waits, or operations with unknown results that need review");
    for (const child of childrenToReconcile(id)) {
      // An intentional park on one open factual question carries no unverified effect. Only the direct
      // parent that dispatched it may resume its own turn. An orphan or an unknown write still blocks.
      const own = await runtime.sessions.inspectRecovery(child.session).catch(() => undefined);
      const turn = own?.runs.length === 1 ? own.runs[0] : undefined;
      if (turn?.ref.id === child.run.id && turn.canAnswer && turn.parked && !turn.blockers.length
        && !turn.operations.some(item => item.outcome === "unknown")
        && runtime.effects.pendings.openOf(child.session.id).some(item => item.ref.id === turn.parked!.pending.id
          && item.origin?.run === child.run.id && (item.kind === "text" || item.kind === "questionnaire")
          && item.purpose === "information" && item.questionParent?.session === id)) continue;
      reasons.push(tryUiText("workbench.agent-host.recovery.children-pending") ?? "A delegated task was interrupted with results awaiting review: review and close its interrupted turn before starting a new turn");
      break;
    }
    if (terminal.some(ref => !claimsRun(index, ref.id))) reasons.push(tryUiText("workbench.agent-host.recovery.unindexed-run") ?? "An execution record is missing its start index and needs review");
    return { reasons, parkedRuns };
  };

  // Both paths inspect every start and all SDK recovery facts; only transcript replay is selective.
  const restore = async (id: string, statusOnly = false): Promise<(PrologueRestoredSession & { planned?: AgentRunRef }) | undefined> => {
    const index = await sessionIndex.read(id);
    if (!index) return undefined;
    const session = await runtime.sessions.open(index.ref);
    if (!session) throw agentErrors.session_unknown("Cannot reopen the original SDK session", { key: "workbench.prologue.error.session-missing" });
    if (index.attempts.some(attempt => attempt.root_ref !== undefined)) await deps.checkpoints?.restore(id);
    const terminal = await session.terminalRuns();
    const open = await runtime.listOpenWork();
    const uncertainRuns = new Set(runtime.effects.openEffects().filter(effect => effect.proposal.origin?.session === id)
      .map(effect => effect.proposal.origin?.run));
    const { reasons, parkedRuns } = await restoreReasons(id, index, terminal, open);
    const runs: PrologueRestoredSession["runs"] = [];
    const reverse = [...index.attempts].reverse();
    const last = reverse.find(attempt => attempt.run_id);
    const planned = reverse.find(attempt => attempt.run_id && attempt.frozen.execution_plan);
    const unclaimed = open.unavailable.length > 0 || unclaimedWork(index, terminal, open);
    const desktopTargets = [...new Set(index.attempts.flatMap(item => item.desktop_target ? [item.desktop_target] : []))];
    for (const attempt of index.attempts) {
      // A start the runtime refused never created a run; one with no reference is only unknown while some run or
      // open item of this session is claimed by no start, because that is the only run it could have made.
      if (!attempt.run_id) { if (!attempt.refused && unclaimed) reasons.push(tryUiText("workbench.agent-host.recovery.incomplete-start") ?? "A start did not save a complete execution reference, so whether operations ran cannot be determined"); continue; }
      const ref = terminal.find(ref => ref.id === attempt.run_id);
      const pendingQuestions = !ref && (!statusOnly || attempt === last) ? (await runtime.effects.pendings.readByOrigin({ session: id, run: attempt.run_id })).filter(pending => pending.state !== "settled" && ["text", "questionnaire"].includes(pending.kind)) : [];
      if (!ref) reasons.push(tryUiText("workbench.agent-host.recovery.partial-turn") ?? "The interrupted turn only has saved progress; its end state and operations need review and will not be replayed automatically");
      if (statusOnly && attempt !== last) continue;
      const parkedRun = !ref && !uncertainRuns.has(attempt.run_id) ? parkedRuns.find(run => run.ref.id === attempt.run_id) : undefined;
      const parkedOnly = Boolean(parkedRun && pendingQuestions.some(pending => pending.ref.id === parkedRun.pendingId)
        && open.items.filter(item => item.origin.session === id && (!item.origin.run || item.origin.run === attempt.run_id || item.id === attempt.run_id))
          .every(item => item.id === parkedRun.ref.id || item.id === parkedRun.pendingId));
      runs.push({ ref: { run_id: attempt.run_id, session_id: id }, frozen: attempt.frozen,
        started_at: attempt.started_at, task: attempt.task, task_opening: attempt.paged_task?.opening,
        original_input: originalInputOf(index, attempt.original_input?.ref ?? attempt.original_input_ref),
        ...(attempt.memory_context ? { memory_context: attempt.memory_context } : {}),
        ...(attempt.stop_intent ? { stop_intent: attempt.stop_intent } : {}),
        ...(attempt.stop_reason ? { stop_reason: attempt.stop_reason } : {}),
        ...(attempt.stop_category ? { stop_category: attempt.stop_category } : {}),
        ...(attempt.timing ? { timing: attempt.timing } : {}),
        ...(attempt.skill_read_pages ? { skill_read_pages: attempt.skill_read_pages } : {}),
        ...(attempt.desktop_target ? { desktop_target: attempt.desktop_target } : {}),
        ...(desktopTargets.length ? { desktop_targets: desktopTargets } : {}),
        ...(ref ? { terminal: true } : {}),
        ...(uncertainRuns.has(attempt.run_id) ? { uncertain_effect: true as const } : {}),
        ...(parkedOnly ? { parked: true as const } : {}),
        ...(!ref ? { original_questions: pendingQuestions.filter(pending => pending.origin?.run === attempt.run_id).map(pending => ({ pending_id: pending.ref.id, pending_revision: pending.ref.revision, kind: pending.kind, why: pending.why })) } : {}),
        events: (await readSdkRunEvents(session, attempt.run_id, terminal))
          .map(event => projectReminder(sessionIndex, id, projectPeerNotice(runtime, session.ref, event))) });
    }
    deps.state.sessions.set(id, index.ref);
    return { title: index.title, owner: index.owner, runs, ...(index.continues ? { continues: index.continues } : {}), ...(index.forked_from ? { forked_from: index.forked_from } : {}),
      ...(planned ? { planned: { session_id: id, run_id: planned.run_id! } } : {}),
      ...(reasons.length ? { recovery: { required: true as const, reason: [...new Set(reasons)].join(tryUiText("workbench.agent-host.recovery.joiner") ?? "; ") } } : {}) };
  };

  /** The recovery port: inspect, and close an interrupted round once nothing about it is left unknown. */
  const port: NonNullable<PrologueRuntimePort["recovery"]> = {
    inspect: session => inspect(session.session_id),
    close: async (session, runId, expectedVersion) => {
      const index = await sessionIndex.read(session.session_id);
      // The session's own round, or the interrupted round of one of its subtasks: that one closes in the child's session.
      const child = childrenToReconcile(session.session_id).find(entry => entry.run.id === runId);
      if (!index?.attempts.some(attempt => attempt.run_id === runId) && !child) throw agentErrors.run_unknown("Run does not belong to this session", { key: "common.error.invalid" });
      const before = await inspect(session.session_id);
      if (before.blockers.length || before.runs.some(run => run.run_id === runId && !run.can_close)) throw agentErrors.session_busy("Cannot close an interrupted run with unresolved effects", { key: "workbench.prologue.error.unverified" });
      const owned = child ? child.session : index!.ref;
      await runtime.sessions.recoverRun(owned, { kind: "run", id: runId, revision: 1 }, expectedVersion);
      try {
        const recorder = index && deps.observeRun?.({ owner: index.owner }), closed = recorder && await runtime.sessions.open(owned);
        if (recorder && closed) recordRecoveredRun(recorder, { run_id: runId, session_id: owned.id }, await readSdkRunEvents(closed, runId));
      } catch { /* The round is closed; only its record of that is missing, and its earlier records show no end. */ }
      return inspect(session.session_id);
    },
  };
  /** The session's waiting supplements, read on their own: no recovery check (specs/ai-input-receipts D31). */
  const queuedOf = async (sessionId: string) => { const index = await sessionIndex.read(sessionId); return index ? queued(index) : undefined; };
  return { inspect, restore, port, queued: queuedOf };
}
