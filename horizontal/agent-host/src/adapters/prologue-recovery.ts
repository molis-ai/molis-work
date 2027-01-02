import { attemptPictures, forgetKept } from "./prologue-pictures.js";
import { type EnvelopeAttachment, type ExactRef, type Runtime, type QueuedInput, buildExport, isPrologueError, isTerminalEventType, readExport, redactText, type SessionExport, type ModelEvent, type PurgePreview, type Effect, type UnknownForHandoff } from "@prologue/sdk";
import { applyRunEvent, emptyPrologueStreamState, normalizeWritePath, type PrologueEvent, turnChangeFacts } from "./prologue-stream.js";
import { agentToolActivityKind } from "../tool-catalog.js";
import { originalInputOf } from "./prologue-model-switch.js";
import { queuedForLater } from "./prologue-execution-reminders.js";
import { projectHostInput, shownHostInput } from "./prologue-inputs.js";
import { takenUpAnswer } from "./prologue-questions.js";
import { readSdkRunEvents, savedRefusal } from "./prologue-refusals.js";
import { AGENT_CHECK_MOMENTS, AGENT_CHECK_REASONS, AGENT_CHECK_STATES, AGENT_STOP_CATEGORIES, type AgentCheckReason, type AgentRoundChecks, type AgentBoardDoneWhen, type AgentCapabilityWords, type AgentRecoveryReport, type AgentRunRef, type AgentStepOutcome, type AgentSavedHistoryRun, type AgentSavedHistoryView, type AgentHandoffWrite, type AgentSessionRef, type AgentStopCategory, type AgentToolActivity, type CommandStand, type WorkBefore } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentExecutionReminderFacts, AgentUnsettledItem } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import type { AgentQueuedInput } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { PrologueRestoredSession, PrologueRuntimePort } from "./prologue.js";
import type { PrologueAdapterPorts, RoundState, SettledStep } from "./prologue-node-kit.js";
import { recordRecoveredRun } from "./prologue-effects.js";
import { restorePrologueRun, type CommandEnd } from "./prologue-run-store.js";
import { applyToolFailures, nameCapabilitySteps, replaceActivity, type ToolFailureRecords } from "./prologue-stream-helpers.js";
import { type createPrologueCheckpoints, inspectReviewEffect } from "./prologue-checkpoints.js";
import { claimsRun, readAsItStands, startedIn, type SessionIndex, type SessionIndexStore, latestPlan, SESSION_INDEX_SCHEMA, validRunTiming } from "./prologue-session-index.js";
import { activeUiIntlLocale, format, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { createHash } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentConversationCapability, AgentForkOrigin } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { boardGoal, goalObjective, goalOf, wholeGoalNote } from "./prologue-goal.js";
import { WHOLE_GOAL } from "../run-prompts.js";
import { toldBefore } from "./prologue-openings.js";
import type { RunDeps } from "./prologue-node-port.js";
import { answersTo } from "./prologue-network.js";
import { confirmedSteps, saidOfRuns, settledOnBoard } from "./prologue-unknown-writes.js";

const same = (left: ExactRef<string>, right: ExactRef<string>) => left.kind === right.kind && left.id === right.id && left.revision === right.revision;

const matches = (attachment: EnvelopeAttachment | undefined, ref: ExactRef<string>) => attachment?.id === ref.id && attachment.version === ref.revision;

const CHILD_FACTS = new Set(["subagent-parent-run", "subagent-message", "subagent-child", "subagent-result", "subagent-input"]);

/** Display only: the original SDK ledger and model protocol remain with their owners. */
export function projectPeerNotice(runtime: Runtime, recipient: ExactRef<"session">, event: PrologueEvent): PrologueEvent {
  if (event.type !== "prompt" || event.role !== "user" || event.source !== "peer") return event;
  const { reportedChild: _unverified, reportedRun: _unverifiedRun, selfUpdate: _own, ...prompt } = event as Extract<PrologueEvent, { type: "prompt" }>;
  const unknown = { ...prompt, text: "", notice: "peer-update" as const };
  if (!prompt.injection) return unknown;
  try {
    const envelope = runtime.delivery.get(prompt.injection);
    if (!same(envelope.ref, prompt.injection) || !same(envelope.to, recipient) || envelope.kind !== "inject"
      || envelope.audience !== "agents" || envelope.body !== prompt.text) return unknown;
    if (same(envelope.from, recipient)) return { ...unknown, selfUpdate: true };
    const children = runtime.subagents.list().filter(child => same(child.session, envelope.from));
    const attachments = envelope.attachments;
    if (!children.length && !attachments.some(one => CHILD_FACTS.has(one.kind))) return { ...prompt, text: envelope.body };
    const one = (kind: string) => { const found = attachments.filter(one => one.kind === kind); return found.length === 1 ? found[0] : undefined; };
    const childRef = one("subagent-child"), parent = one("subagent-parent-run");
    const child = children.find(child => matches(childRef, child.ref));
    if (!child || children.length !== 1 || !same(child.parentSession, recipient) || !matches(parent, child.parentRun)) return unknown;
    const contents = attachments.filter(one => one.kind === "subagent-result" || one.kind === "subagent-input");
    const content = contents.length === 1 ? contents[0] : undefined;
    if (!content || !(child.attempts ?? [child.run]).some(run => matches(content, run))) return unknown;
    if (content.kind === "subagent-input") return { ...prompt, text: "", notice: "subagent-input" };
    return content.summary?.trim() ? { ...prompt, text: content.summary, reportedChild: child.ref.id, reportedRun: content.id }
      : { ...unknown, reportedRun: content.id };
  } catch { return unknown; }
}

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

const effectRef = (id: string): ExactRef<"effect"> => ({ kind: "effect", id, revision: 1 });

type OpenWork = Awaited<ReturnType<Runtime["listOpenWork"]>>;

/**
 * What of a session is still open and holds its next round back, each item with the run it belongs to (the runtime names an effect's only on
 * the effect). A write of a run that has ended is not among them, though nobody knows whether it happened: the runtime itself lets nothing in
 * the conversation's whole tree write or be handed out until that is settled, and a round that looks and answers goes on.
 */
function openItems(runtime: Pick<Runtime, "effects">, open: OpenWork, session: string, ended: ReadonlySet<string>) {
  return open.items.filter(item => item.origin.session === session)
    .map(item => ({ kind: item.kind, id: item.id, run: item.origin.run ?? (item.kind === "effect" ? runtime.effects.get(effectRef(item.id))?.proposal.origin?.run : undefined) }))
    .filter(item => !(item.kind === "effect" && item.run !== undefined && ended.has(item.run)));
}
type OpenItem = ReturnType<typeof openItems>[number];
const idsOf = (refs: readonly { id: string }[]): ReadonlySet<string> => new Set(refs.map(ref => ref.id));

/** A run or open item of the session that no start claims: the only thing a start without a reference could have made. */
const unclaimedWork = (index: SessionIndex, terminal: readonly { id: string }[], items: readonly OpenItem[]) =>
  terminal.some(ref => !claimsRun(index, ref.id))
  || items.some(item => !index.attempts.some(attempt => attempt.run_id === item.run || attempt.run_id === item.id));

const answerOr = ({ inputId, key, text }: QueuedInput): string => { const answer = takenUpAnswer({ key, steerId: inputId, text }); return answer === undefined ? text : answer ?? ""; };
/**
 * A supplement still waiting in the session, as the round that takes it will show it; the runtime's record stays its only owner.
 * Another session's update has no text here: only the round that takes it can check whose report it is. Nor has an answer that was not the person's.
 */
export const queuedInput = (index: Pick<SessionIndex, "supplements">, input: QueuedInput): AgentQueuedInput => ({ input_id: input.inputId,
  text: input.source === "app" ? shownHostInput(input, identity => index.supplements?.[identity]).text : input.source === "peer" ? "" : answerOr(input),
  ...(input.original ? { original: { ...input.original } } : {}),
  ...(input.acceptedAtMs === undefined ? {} : { accepted_at_ms: input.acceptedAtMs }),
  source: input.source === "app" ? "host" : input.source, ...(input.key ? { key: input.key } : {}), ...(input.about ? { about: input.about } : {}),
  ...(input.from ? { left_by: { run_id: input.from.run, applied: input.from.applied } } : {}) });

/** Local recovery and a saved copy read the same confirmed answers. Only sessions that called on the board need its records. */
async function readSettlements(runtime: Runtime, index: SessionIndexStore, session: string) {
  const said = await saidOfRuns(runtime, index, session);
  let onBoard: ReturnType<typeof settledOnBoard> | undefined;
  return (run: string, events: readonly (ModelEvent | PrologueEvent)[]) => confirmedSteps(events, said.get(run) ?? [],
    async () => (await (onBoard ??= settledOnBoard(runtime, session))).get(run) ?? []);
}

export function createPrologueRecovery(deps: RecoveryDeps) {
  const { runtime, index: sessionIndex } = deps;
  /** Subtasks of this session left without a known outcome, as the runtime projects them after a restart. */
  const childrenToReconcile = (sessionId: string) => runtime.subagents.list()
    .filter(child => child.parentSession.id === sessionId && child.state === "reconcile-required");
  /** All that is left of an ended subtask is a write nobody knows the outcome of. */
  const onlyWriteLeft = (session: string, unended: readonly unknown[]) => !unended.length
    && runtime.effects.openEffects().some(effect => effect.state === "reconcile-required" && effect.proposal.origin?.session === session);

  type RecoveredRun = Awaited<ReturnType<typeof runtime.sessions.inspectRecovery>>["runs"][number];
  /**
   * An intentional park on one open factual question carries no unverified effect. Only the direct
   * parent that dispatched it may resume its own turn. An orphan or an unknown write still blocks.
   */
  const asksParent = (child: ReturnType<typeof childrenToReconcile>[number], runs: readonly RecoveredRun[], parent: string): boolean => {
    const turn = runs.length === 1 ? runs[0] : undefined;
    return turn?.ref.id === child.run.id && turn.canAnswer && turn.parked !== undefined && !turn.blockers.length
      && !turn.operations.some(item => item.outcome === "unknown")
      && runtime.effects.pendings.openOf(child.session.id).some(item => item.ref.id === turn.parked!.pending.id
        && item.origin?.run === child.run.id && (item.kind === "text" || item.kind === "questionnaire")
        && item.purpose === "information" && item.questionParent?.session === parent);
  };

  /**
   * What waits for the next round, without the platform's reminders (taken back here, where every page reads the queue); a session
   * that cannot be opened leaves it unknown (undefined), never empty.
   */
  const queued = (index: SessionIndex) => readAsItStands(async () => {
    const session = await runtime.sessions.open(index.ref);
    return session ? (await queuedForLater(index, session)).map(input => queuedInput(index, input)) : undefined;
  });

  const inspect = async (sessionId: string): Promise<AgentRecoveryReport> => {
    const index = await sessionIndex.read(sessionId);
    if (!index) throw agentErrors.session_unknown("Session run index unavailable", { key: "workbench.prologue.error.session-missing" });
    const report = await runtime.sessions.inspectRecovery(index.ref);
    const open = await runtime.listOpenWork();
    const opened = await runtime.sessions.open(index.ref), terminal = opened ? await opened.terminalRuns() : [];
    const items = openItems(runtime, open, sessionId, idsOf(terminal));
    const blockers: string[] = [];
    // Same rule as restoring the session: a start refused before its run existed, or one that provably made no run.
    if (index.attempts.some(attempt => !attempt.run_id && !attempt.refused)) {
      // Unreadable runs or open work leave the start unexplained; only a full, claimed picture rules it out.
      if (!opened || open.unavailable.length || unclaimedWork(index, terminal, items)) blockers.push(tryUiText("workbench.agent-host.recovery.unclaimed-start") ?? "A start did not save a complete reference, so its operations cannot be confirmed yet.");
    }
    if (report.runs.some(run => !index.attempts.some(attempt => attempt.run_id === run.ref.id))) blockers.push(tryUiText("workbench.agent-host.recovery.unlinked-turn") ?? "A turn is not linked to this session's start records and needs review.");
    if (open.unavailable.length) blockers.push(tryUiText("workbench.agent-host.recovery.storage-unreadable") ?? "Some execution records could not be read. Restore storage access and check again.");
    if (items.some(item => !report.runs.some(run => run.ref.id === item.run || run.ref.id === item.id))) blockers.push(tryUiText("workbench.agent-host.recovery.unlinked-open-work") ?? "A pending wait or operation is not linked to an interrupted turn, so it cannot safely continue yet.");
    const view = (run: RecoveredRun, subagent?: { subagent_id: string; asks_parent?: true }) => {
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
      if (onlyWriteLeft(child.session.id, own.runs)) continue;
      if (!own.runs.length) blockers.push(tryUiText("workbench.agent-host.recovery.child-missing-turn") ?? "A delegated task's result needs review, but no interrupted turn was found to close.");
      children.push(...own.runs.map(run => view(run, { subagent_id: child.ref.id, ...(asksParent(child, own.runs, sessionId) ? { asks_parent: true as const } : {}) })));
    }
    const queue = await queued(index);
    return { session_id: sessionId, blockers, ...(queue ? { inputs: queue } : {}),
      runs: [...report.runs.map(run => view(run)), ...children] };
  };

  /** Why a restored session needs checking before a new round, if it does, and which runs are cleanly parked on a pure Q&A question. */
  const restoreReasons = async (id: string, index: SessionIndex, terminal: readonly { id: string }[], open: OpenWork, mine: readonly OpenItem[]): Promise<{ reasons: string[]; parkedRuns: Array<{ ref: { id: string }; pendingId: string }> }> => {
    const reasons: string[] = [];
    if (open.unavailable.length) reasons.push(tryUiText("workbench.agent-host.recovery.open-work-unreadable") ?? "Unfinished work could not be inspected, so it cannot safely continue yet");
    // A round parked at a normal shutdown on a question that can still be answered waits for the person, not for checking.
    const parked = mine.length ? (await runtime.sessions.inspectRecovery(index.ref).catch(() => undefined))?.runs.filter(run => run.canAnswer && run.parked) ?? [] : [];
    const parkedRuns = parked.map(run => ({ ref: run.ref, pendingId: run.parked!.pending.id }));
    if (mine.length && mine.every(item => parked.some(run => item.id === run.ref.id || item.id === run.parked!.pending.id))) reasons.push(tryUiText("workbench.agent-host.recovery.parked-question") ?? "The previous turn stopped at a question waiting for your answer: answer to continue, or close that turn");
    else if (mine.length) reasons.push(tryUiText("workbench.agent-host.recovery.open-items") ?? "This session still has interrupted execution, waits, or operations with unknown results that need review");
    for (const child of childrenToReconcile(id)) {
      const own = await runtime.sessions.inspectRecovery(child.session).catch(() => undefined);
      if (own && (onlyWriteLeft(child.session.id, own.runs) || asksParent(child, own.runs, id))) continue;
      reasons.push(tryUiText("workbench.agent-host.recovery.children-pending") ?? "A delegated task was interrupted with results awaiting review: review and close its interrupted turn before starting a new turn");
      break;
    }
    if (terminal.some(ref => !claimsRun(index, ref.id))) reasons.push(tryUiText("workbench.agent-host.recovery.unindexed-run") ?? "An execution record is missing its start index and needs review");
    return { reasons, parkedRuns };
  };

  // Both paths inspect every start and all SDK recovery facts; only transcript replay is selective.
  const restore = async (id: string, statusOnly = false): Promise<(PrologueRestoredSession & { planned?: AgentRunRef; goes_on_runs: string[] }) | undefined> => {
    const index = await sessionIndex.read(id);
    if (!index) return undefined;
    const session = await runtime.sessions.open(index.ref);
    if (!session) throw agentErrors.session_unknown("Cannot reopen the original SDK session", { key: "workbench.prologue.error.session-missing" });
    if (index.attempts.some(attempt => attempt.root_ref !== undefined)) await deps.checkpoints?.restore(id);
    const terminal = await session.terminalRuns();
    const open = await runtime.listOpenWork(), items = openItems(runtime, open, id, idsOf(terminal));
    const uncertainRuns = new Set(runtime.effects.openEffects().filter(effect => effect.proposal.origin?.session === id)
      .map(effect => effect.proposal.origin?.run));
    const { reasons, parkedRuns } = await restoreReasons(id, index, terminal, open, items), settlements = await readSettlements(runtime, sessionIndex, id);
    const runs: PrologueRestoredSession["runs"] = [];
    const reverse = [...index.attempts].reverse();
    const last = reverse.find(attempt => attempt.run_id);
    const planned = reverse.find(attempt => attempt.run_id && attempt.frozen.execution_plan);
    const unclaimed = open.unavailable.length > 0 || unclaimedWork(index, terminal, items);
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
        && items.filter(item => !item.run || item.run === attempt.run_id || item.id === attempt.run_id)
          .every(item => item.id === parkedRun.ref.id || item.id === parkedRun.pendingId));
      const events = (await readSdkRunEvents(session, attempt.run_id, terminal)).map(event => projectHostInput(sessionIndex, id, projectPeerNotice(runtime, session.ref, event)));
      const settled = await settlements(attempt.run_id, events);
      runs.push({ ref: { run_id: attempt.run_id, session_id: id }, frozen: attempt.frozen,
        started_at: attempt.started_at, task: attempt.task, task_opening: attempt.paged_task?.opening,
        original_input: originalInputOf(index, attempt.original_input?.ref ?? attempt.original_input_ref),
        ...(attempt.memory_context ? { memory_context: attempt.memory_context } : {}),
        ...(attempt.stop_intent ? { stop_intent: attempt.stop_intent } : {}),
        ...(attempt.stop_reason ? { stop_reason: attempt.stop_reason } : {}),
        ...(attempt.stop_category ? { stop_category: attempt.stop_category } : {}),
        ...(attempt.timing ? { timing: attempt.timing } : {}),
        ...(attempt.tool_refusals ? { tool_refusals: attempt.tool_refusals } : {}),
        ...(attempt.skill_read_pages ? { skill_read_pages: attempt.skill_read_pages } : {}),
        ...(attempt.capability_words ? { capability_words: attempt.capability_words } : {}),
        ...(attempt.step_subjects ? { step_subjects: attempt.step_subjects } : {}),
        ...(attempt.step_looks ? { step_looks: attempt.step_looks } : {}),
        ...(index.heard_answers ? { heard_answers: index.heard_answers } : {}),
        ...(attempt.memories_answered ? { memories_answered: attempt.memories_answered } : {}),
        ...(attempt.no_browser ? { no_browser: attempt.no_browser } : {}),
        ...(attempt.pictures ? { pictures: attemptPictures(attempt.pictures) } : {}),
        ...(attempt.checks ? { checks: settledChecks(attempt.checks) } : {}),
        ...(attempt.switched_to ? { switched_to: attempt.switched_to } : {}),
        ...(attempt.desktop_target ? { desktop_target: attempt.desktop_target } : {}),
        ...(desktopTargets.length ? { desktop_targets: desktopTargets } : {}),
        ...(ref ? { terminal: true } : {}),
        ...(uncertainRuns.has(attempt.run_id) ? { uncertain_effect: true as const } : {}),
        ...(settled.length ? { settled_steps: settled } : {}),
        ...(parkedOnly ? { parked: true as const } : {}),
        ...(!ref ? { original_questions: pendingQuestions.filter(pending => pending.origin?.run === attempt.run_id).map(pending => ({ pending_id: pending.ref.id, pending_revision: pending.ref.revision, kind: pending.kind, why: pending.why })) } : {}),
        events });
    }
    deps.state.sessions.set(id, index.ref);
    return { title: index.title, owner: index.owner, runs, goes_on_runs: index.attempts.flatMap(({ run_id, frozen }) => run_id && frozen.goes_on ? [run_id] : []), ...(index.continues ? { continues: index.continues } : {}), ...(index.forked_from ? { forked_from: index.forked_from } : {}),
      ...(planned ? { planned: { session_id: id, run_id: planned.run_id! } } : {}),
      ...(reasons.length ? { recovery: { required: true as const, reason: activeUiIntlLocale() ? format.list.text([...new Set(reasons)]) : [...new Set(reasons)].join(", ") } } : {}) };
  };

  /** The recovery port: inspect, and close an interrupted round. A write of it that nobody can vouch for stays unknown, with its card. */
  const port: NonNullable<PrologueRuntimePort["recovery"]> = {
    inspect: session => inspect(session.session_id),
    checkSteps: async run => {
      const mine = (origin: { session?: string; run?: string; toolCall?: string } | undefined) => origin?.session === run.session_id && origin.run === run.run_id && origin.toolCall ? origin.toolCall : undefined;
      // One a person approved is still found by its approval once its receipt is in; one that ran without asking only while it is open.
      const effects = new Map(runtime.effects.openEffects().map(effect => [effect.ref.id, effect]));
      for (const pending of await runtime.effects.pendings.readByOrigin({ session: run.session_id, run: run.run_id })) {
        const effect = pending.effectRef && runtime.effects.get(pending.effectRef);
        if (effect) effects.set(effect.ref.id, effect);
      }
      const found = new Map<string, AgentStepOutcome | null>();
      for (const effect of effects.values()) {
        const call_id = mine(effect.proposal.origin);
        if (!call_id || effect.proposal.kind === "read" || !["reconcile-required", "completed", "failed"].includes(effect.state)) continue;
        const { effect: now, dispatch } = await inspectReviewEffect(runtime, effect.ref);
        const outcome = now?.state === "completed" || now?.state === "failed" ? now.state : dispatch.state === "not-dispatched" ? "not-dispatched" as const : "unknown" as const;
        // A call id the round used twice names neither step.
        found.set(call_id, found.has(call_id) ? null : { call_id, outcome });
      }
      return [...found.values()].filter(step => step !== null);
    },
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

interface SavedHistoryOwner {project_id:string;plugin_id:string;actor_id:string}

export interface PrologueSavedHistoryPort {read(sessionId:string,owner:SavedHistoryOwner,authorize:()=>void):Promise<string>}

/**
 * What this device's own record says of a round beside its events: whose words opened it, what it was sent with, and what the Host decided
 * while it ran. It travels with the events, so another device reads the round as this one does. No folder, setup, binding or grant is in it.
 */
type SavedRoundRecord = { request?: string; materials: AgentSavedHistoryRun["materials"][number][]; started_at: string; /** The round acted through actions: internal ids are kept out of its answer. */ acts?: true;
  /** Run-local ordinals in receipt order, only when export redaction would merge different files. */
  file_numbers?: number[];
  /** Run-local ordinals for `file-change` tool-calls in event order, paired with `file_numbers` when export redaction collides paths. */
  write_file_numbers?: number[];
  checks?: AgentRoundChecks;
  /** Per-call outcomes only. A saved copy never carries the local decision, effect handle or authority to act. */
  settled_steps?: readonly SettledStep[];
  /** What the round's events cannot say of its steps: who refused one and why, and how a command ended by its receipt. */
  failures?: ToolFailureRecords; ends?: Record<string, CommandEnd>;
  /** What the conversation's work had come to before the round, so whose a failure is reads there as it does here: its commands by their calls. */
  before?: { readonly changed?: true; readonly commands?: Readonly<Record<string, CommandStand>> };
  /** Commands it left in the background that were cut off: nothing more comes of them, there either. */
  cut_off?: string[];
  /** What the model was told of before the round ended, by the note that told it: whether the answer was written knowing of it is read from that. */
  told?: Readonly<Record<string, AgentExecutionReminderFacts>> } & Pick<SessionIndex["attempts"][number], "stop_intent" | "stop_reason" | "stop_category" | "capability_words" | "timing">;

/** The readings of a round's steps the Host does beside its events, as every view of the round gets them. */
interface SavedRoundReads { failures(run: AgentRunRef): Promise<ToolFailureRecords>; ends(run: AgentRunRef, ids: Set<string>): Promise<Record<string, CommandEnd>>;
  before(run: AgentRunRef, commands: readonly string[]): Promise<WorkBefore | undefined>; /** By their calls. */ cutOff(run: AgentRunRef, activity: readonly AgentToolActivity[]): readonly string[] }

type SavedHistory = Omit<SessionExport, "runs"> & { runs: Array<SessionExport["runs"][number] & { round: SavedRoundRecord }> };

/** Preserve equality only. Do not send the unredacted path or a fingerprint of it to another device. */
function fileNumbers(events: readonly ModelEvent[], root?: string): Pick<SavedRoundRecord, "file_numbers" | "write_file_numbers"> {
  const files = new Map<string, number>(), shown = new Set<string>(), numbers: number[] = [], writeNumbers: number[] = [], seenTurns = new Set<number>();
  const numberOf = (rawPath: string) => {
    const key = normalizeWritePath(rawPath, root);
    if (!key) return undefined;
    if (!files.has(key)) {
      files.set(key, files.size);
      shown.add(normalizeWritePath(redactText(rawPath), root));
    }
    return files.get(key)!;
  };
  for (const event of events) {
    if (isTerminalEventType(event.type)) break;
    if (event.type === "tool-call") {
      if (agentToolActivityKind(event.call.name) !== "file-change") continue;
      const input = event.call.input as Record<string, unknown> | undefined;
      const rawPath = input?.path ?? input?.file_path;
      const id = typeof rawPath === "string" ? numberOf(rawPath) : undefined;
      if (id !== undefined) writeNumbers.push(id);
      continue;
    }
    if (event.type !== "turn-changes") continue;
    if (!Number.isSafeInteger(event.turn) || !Array.isArray(event.changes) || !event.changes.length || seenTurns.has(event.turn)) continue;
    seenTurns.add(event.turn);
    for (const { path } of event.changes) {
      const id = numberOf(path);
      numbers.push(id ?? files.size);
    }
  }
  return shown.size < files.size ? { ...(numbers.length ? { file_numbers: numbers } : {}), ...(writeNumbers.length ? { write_file_numbers: writeNumbers } : {}) } : {};
}

async function savedRoundRecord(index: SessionIndex, attempt: SessionIndex["attempts"][number], events: readonly ModelEvent[], reads: SavedRoundReads, openings: Set<string>): Promise<SavedRoundRecord> {
  const run = { session_id: index.ref.id, run_id: attempt.run_id! }, failures = await reads.failures(run), ends = await reads.ends(run, new Set(events.flatMap(event => event.type === "command-receipt" ? [event.callId] : event.type === "tool-call" && event.call.name === "start-command" ? [event.call.id] : [])));
  const original = originalInputOf(index, attempt.original_input?.ref ?? attempt.original_input_ref), { stop_intent, stop_reason, stop_category, capability_words, timing, frozen } = attempt;
  // C-02: this copy leaves the device, so a key someone wrote is taken out of every text in it as the SDK takes it out of the events. The words here stay as written.
  const words = Object.fromEntries(Object.entries(capability_words ?? {}).map(([id, one]) => [id, { ...one, title: redactText(one.title), provider: { ...one.provider, title: redactText(one.provider.title) } }]));
  const refused = Object.fromEntries(Object.entries(failures).map(([id, one]) => [id, one.fields ? { ...one, fields: one.fields.map(({ path, rule }) => ({ path: redactText(path), rule })) } : one]));
  // What the person chose, by the same mark the page tells it by (a citation address or a reference); the rest was added for the model.
  const chosen = frozen.text_materials.flatMap(({ material_id, title, cite, material_ref, overflow_materials }) => overflow_materials ? overflow_materials.map(one => ({ material_id: one.material_id ?? "", title: one.title })) : cite || material_ref ? [{ material_id, title }] : []);
  // As in agentRoundMessages, a continuation keeps its answer but does not repeat the person's opening.
  const requested = original?.written_by === "person" && !openings.has(original.ref.input_id);
  if (requested) openings.add(original.ref.input_id);
  return { ...(requested ? { request: redactText(original.text) } : {}), started_at: attempt.started_at,
    materials: chosen.map(({ material_id, title }) => ({ material_id, ...(title ? { title: redactText(title) } : {}) })),
    ...(frozen.action_gateway || frozen.action_tools?.length ? { acts: true as const } : {}),
    ...(stop_intent ? { stop_intent } : {}), ...(stop_reason ? { stop_reason: redactText(stop_reason) } : {}), ...(stop_category ? { stop_category } : {}),
    ...(Object.keys(refused).length ? { failures: refused } : {}), ...(Object.keys(ends).length ? { ends } : {}), ...(capability_words ? { capability_words: words } : {}), ...(timing ? { timing } : {}), ...(attempt.checks ? { checks: checksToTake(attempt.checks) } : {}) };
}

/** The steps of a round as its events tell them. */
const stepsIn = (run: AgentRunRef, started_at: string, events: readonly ModelEvent[]) => restorePrologueRun({ ref: run, started_at, task: "", frozen: { skills: [], text_materials: [] }, events: events as PrologueEvent[] }).state.activity;

/** A note of the Host's to the model. Nobody is shown its wording, which quotes lines that were cut before any key was taken out of them: it stays here (C-02). */
const withoutWording = (event: ModelEvent): ModelEvent => event.type === "prompt" && event.role === "user" && event.source === "app" && takenUpAnswer(event) === undefined ? { ...event, text: "" } : event;

/**
 * What the model said or thought, each stretch of it in one piece: a key that streamed in several reads as none in any of them, and whoever opens the copy
 * puts them together again (C-02). A stretch is what the view takes for one, across whatever lies between its pieces (usage, an answer continued past
 * the output limit), so it is the view's own reading of the events that says where one ends.
 */
function joined(events: readonly ModelEvent[]): ModelEvent[] {
  const state = emptyPrologueStreamState(), all: ModelEvent[] = [], opened: { "text-delta"?: number; "reasoning-delta"?: number } = {};
  for (const event of events) {
    const streamed = event.type === "text-delta" || event.type === "reasoning-delta" ? event : undefined;
    const at = streamed && (streamed.type === "text-delta" ? state.streaming !== "" : state.reasoning_index !== undefined) ? opened[streamed.type] : undefined, first = at === undefined ? undefined : all[at];
    if (streamed && first?.type === streamed.type) all[at!] = { ...first, text: first.text + streamed.text };
    else { if (streamed) opened[streamed.type] = all.length; all.push(event); }
    if (saidWhileRunning(event)) applyRunEvent(state, event as PrologueEvent, null);
  }
  return all;
}

/**
 * Of those notes only that the model was told what was left goes along, with its facts. A command goes by the name its step has in the copy; one that has
 * no step there, a sub-task's or an earlier round's, is among those that were not named.
 */
function savedNotes(index: Pick<SessionIndexStore, "supplement">, run: AgentRunRef, started_at: string, events: readonly ModelEvent[], copied: readonly ModelEvent[]): Pick<SavedRoundRecord, "told"> {
  const notes = events.flatMap(event => {
    const { reminder } = event.type === "prompt" && event.role === "user" && event.source === "app" ? shownHostInput(event, identity => index.supplement(run.session_id, identity)) : {};
    return reminder?.kind === "unsettled" && event.type === "prompt" && event.steerId ? [[event.steerId, reminder] as const] : [];
  });
  if (!notes.length) return {};
  const there = stepsIn(run, started_at, copied), names = new Map(stepsIn(run, started_at, events).flatMap(({ activity_kind, target }, at) => activity_kind === "command" && there[at] ? [[target, there[at].target] as const] : []));
  return { told: Object.fromEntries(notes.map(([id, note]) => {
    const items = note.items.flatMap((item): AgentUnsettledItem[] => item.what === "command" ? names.has(item.command) ? [{ ...item, command: names.get(item.command)! }] : [] : [item.what === "check" ? { ...item, name: redactText(item.name) } : item]), more = (note.more ?? 0) + note.items.length - items.length;
    return [id, { kind: "unsettled" as const, items, ...(more ? { more } : {}) }];
  })) };
}
const isEnd = (end: unknown) => Number.isInteger(end) || end === "timed-out" || end === "signal";
const isNote = (facts: AgentExecutionReminderFacts | null) => facts?.kind === "unsettled" && optional(facts.more, Number.isSafeInteger) && Array.isArray(facts.items)
  && facts.items.every((item: AgentUnsettledItem | null) => item?.what === "command" ? text(item.command) && isEnd(item.end) : item?.what === "check" ? text(item.check_id) && text(item.name) && ["failed", "not-run", "stale"].includes(item.state) && optional(item.end, isEnd) : item?.what === "unchecked" && Number.isSafeInteger(item.files));

/** How the round's commands stood before it, and which of them were cut off. Read from its events as they were written: what they name is known here by its whole words. */
async function savedStandings(run: AgentRunRef, started_at: string, events: readonly ModelEvent[], reads: SavedRoundReads): Promise<Pick<SavedRoundRecord, "before" | "cut_off">> {
  const activity = stepsIn(run, started_at, events).filter(item => item.activity_kind === "command" && item.target);
  const { changed, commands = {} } = await reads.before(run, activity.map(item => item.target)) ?? {};
  const stood = activity.flatMap(({ call_id, target }) => Object.hasOwn(commands, target) ? [[redactText(call_id), commands[target]!] as const] : []), cut = reads.cutOff(run, activity).map(redactText);
  return { ...(changed || stood.length ? { before: { ...(changed ? { changed } : {}), ...(stood.length ? { commands: Object.fromEntries(stood) } : {}) } } : {}), ...(cut.length ? { cut_off: cut } : {}) };
}

/** A check still running when the Host stopped has no result, and will have none. */
const settledChecks = (checks: AgentRoundChecks): AgentRoundChecks => ({ ...checks, runs: checks.runs.map(run => run.state === "running" ? { ...run, state: "not-run", reason: "cancelled" } : run) });
/** As the copy that leaves the device carries them: what a check wrote stays here with its receipt (C-02), and so does what is only kept to check it later. */
const checksToTake = ({ by_commands: _files, ...checks }: AgentRoundChecks): AgentRoundChecks => ({ ...checks, runs: settledChecks(checks).runs.map(({ output: _output, ...run }) => ({ ...run, display_name: redactText(run.display_name), files: run.files.map(redactText), ...(run.changed ? { changed: run.changed.map(redactText) } : {}),
  ...(run.errors ? { errors: { ...run.errors, first: { ...run.errors.first, path: redactText(run.errors.first.path), text: redactText(run.errors.first.text) } } } : {}) })) });
const isRoundChecks = (checks: AgentRoundChecks) => Array.isArray(checks?.runs) && checks.runs.every(run => text(run?.run_id) && text(run.check_id) && text(run.display_name) && text(run.at) && AGENT_CHECK_MOMENTS.includes(run.when)
  && AGENT_CHECK_STATES.includes(run.state) && optional(run.reason, (reason: AgentCheckReason) => AGENT_CHECK_REASONS.includes(reason)) && Array.isArray(run.files) && run.files.every(text) && optional(run.exit_code, Number.isInteger));

const optional = (value: unknown, holds: (value: never) => boolean) => value === undefined || holds(value as never), text = (value: unknown): value is string => typeof value === "string";
/** A record of entries by call id, each as `holds` says. */
const entries = (holds: (value: never) => boolean) => (value: unknown) => isRecord(value) && Object.values(value).every(one => holds(one as never));
const isFailure = (one: ToolFailureRecords[string] | null) => typeof one === "object" && one !== null && (one.reason === null || optional(one.reason, text)) && optional(one.code, text) && optional(one.kind, text)
  && optional(one.fields, (fields: NonNullable<ToolFailureRecords[string]["fields"]>) => Array.isArray(fields) && fields.every(field => text(field?.path) && text(field.rule)));
const isSettledSteps = (steps: SettledStep[]) => Array.isArray(steps) && steps.every(step => text(step?.call_id) && text(step.settled?.at)
  && (step.settled.outcome === "completed" || step.settled.outcome === "failed") && (step.settled.by === undefined || step.settled.by === "board"))
  && new Set(steps.map(step => step.call_id)).size === steps.length;

const isSavedRoundRecord = (value: unknown): value is SavedRoundRecord => {
  const round = value as SavedRoundRecord | undefined;
  return typeof round === "object" && round !== null && text(round.started_at) && optional(round.request, text) && optional(round.acts, (acts: unknown) => acts === true)
    && optional(round.file_numbers, (ids: number[]) => Array.isArray(ids) && ids.every(id => Number.isSafeInteger(id) && id >= 0))
    && optional(round.write_file_numbers, (ids: number[]) => Array.isArray(ids) && ids.every(id => Number.isSafeInteger(id) && id >= 0))
    && optional(round.settled_steps, isSettledSteps)
    && optional(round.checks, isRoundChecks)
    && optional(round.stop_intent, (intent: string) => intent === "stopped" || intent === "cancelled") && optional(round.stop_reason, text) && optional(round.stop_category, (category: AgentStopCategory) => AGENT_STOP_CATEGORIES.includes(category))
    && optional(round.timing, validRunTiming) && optional(round.failures, entries(isFailure)) && optional(round.ends, entries((end: CommandEnd) => Number.isInteger(end) || ["cancelled", "timed-out", "signal"].includes(end as string)))
    && optional(round.before, (before: NonNullable<SavedRoundRecord["before"]> | null) => isRecord(before) && optional(before.changed, (changed: unknown) => changed === true) && optional(before.commands, entries((stand: CommandStand) => ["own", "before", "passed"].includes(stand))))
    && optional(round.cut_off, (ids: string[]) => Array.isArray(ids) && ids.every(text)) && optional(round.told, entries(isNote))
    && optional(round.capability_words, entries((one: AgentCapabilityWords | null) => text(one?.title) && text(one.provider?.title)))
    && Array.isArray(round.materials) && round.materials.every(item => typeof item?.material_id === "string" && (item.title === undefined || typeof item.title === "string"));
};

/** The SDK's canonical export reader (shape, one terminal event per run) is shared by source, SQL validation and passive display. */
export function readSavedAgentHistory(json:string):SavedHistory {
 if(typeof json!=='string')throw agentErrors.history_invalid("History payload must be a string", { key: "common.error.invalid" });
 try {const input:unknown=JSON.parse(json),value=readExport(input) as SavedHistory,ids=new Set<string>();
  for(const run of value.runs){if(typeof run.runId!=='string'||!run.runId||run.runId.length>500||ids.has(run.runId))throw agentErrors.history_invalid("Invalid or duplicate history run reference", { key: "common.error.invalid" });ids.add(run.runId);
   if(run.events.some(event=>!event||typeof event.type!=='string'))throw agentErrors.history_invalid("Invalid history event", { key: "common.error.invalid" });
   if(!isSavedRoundRecord(run.round))throw agentErrors.history_invalid("History lacks the original round record", { key: "common.error.invalid" });}
  if(JSON.stringify(value)!==json)throw agentErrors.history_invalid("Noncanonical history export", { key: "common.error.invalid" });return value;
 }catch {throw agentErrors.history_invalid("Corrupt or unsupported history export", { key: "workbench.prologue.error.history-damaged" });}
}

/** What was said during the round. The prompts it opened with are said by its record; another session's report has a sender only a live record can check. */
const saidWhileRunning = (event: ModelEvent) => event.type !== "prompt" || event.role === "user" && event.steerId !== undefined && event.source !== "peer";

export function savedAgentHistoryView(json:string):AgentSavedHistoryView {
  const value = readSavedAgentHistory(json);
  return { runs: value.runs.map(({ runId, events, round }) => {
    const { request, materials, started_at, acts, failures, ends, before, cut_off, told, file_numbers, write_file_numbers, ...record } = round, ref = { session_id: value.sessionId, run_id: runId };
    const { state, phase, endedAt } = restorePrologueRun({ ...record, ref, started_at, task: request ?? "", frozen: { skills: [], text_materials: [] }, events: events.filter(saidWhileRunning).map(event => event.type === "prompt" && event.steerId && told && Object.hasOwn(told, event.steerId) ? { ...event, text: "", shown: { text: "", notice: "execution-reminder", reminder: told[event.steerId] } } : event) as PrologueEvent[] }, undefined, acts);
    nameCapabilitySteps(state);
    if (file_numbers) {
      let at = 0;
      state.turn_changes = state.turn_changes.map(turn => ({ ...turn, files: turn.files.map(file => ({ ...file, file_number: file_numbers[at++]! })) }));
      if (at !== file_numbers.length) throw agentErrors.history_invalid("Incomplete file identities", { key: "workbench.prologue.error.history-damaged" });
    }
    if (write_file_numbers) {
      let at = 0;
      state.activity = state.activity.map(item => {
        if (item.activity_kind !== "file-change" || item.file_number === undefined) return item;
        const id = write_file_numbers[at++];
        if (id === undefined) throw agentErrors.history_invalid("Incomplete write file identities", { key: "workbench.prologue.error.history-damaged" });
        return { ...item, file_number: id };
      });
      if (at !== write_file_numbers.length) throw agentErrors.history_invalid("Incomplete write file identities", { key: "workbench.prologue.error.history-damaged" });
    } else if (file_numbers) {
      // Legacy saved export has pre-redaction `file_numbers` on `turn_changes` only; clear post-redaction activity numbers so colliding paths do not falsely merge.
      state.activity = state.activity.map(({ file_number: _postRedaction, ...item }) => item);
    }
    if (failures) applyToolFailures(state.activity, failures);
    for (const item of [...state.activity]) if (item.activity_kind === "command" && item.state === "completed" && ends && Object.hasOwn(ends, item.call_id)) replaceActivity(state.activity, item, { command_end: ends[item.call_id] });
    for (const item of [...state.activity]) if (cut_off?.includes(item.call_id) && item.command_end === undefined) replaceActivity(state.activity, item, { cut_off: true });
    const stood = state.activity.flatMap(({ call_id, target }) => before?.commands && Object.hasOwn(before.commands, call_id) ? [[target, before.commands[call_id]!] as const] : []);
    return { ref, phase, started_at, ended_at: endedAt, requested: request !== undefined, materials, ...(state.checks ? { checks: state.checks } : {}), ...(before ? { before: { ...(before.changed ? { changed: true as const } : {}), ...(stood.length ? { commands: Object.fromEntries(stood) } : {}) } } : {}), turns: state.turns, activity: state.activity,
      ...(state.error_code ? { error_code: state.error_code } : {}), ...(state.stop_reason ? { stop_reason: state.stop_reason } : {}), ...(state.stop_category ? { stop_category: state.stop_category } : {}),
      ...(state.model_failure ? { model_failure: state.model_failure } : {}), ...turnChangeFacts(state) };
  }) };
}

/** Reuses the existing Runtime owner; never imports a session, resumes work or reads a second SDK store. */
export function createPrologueSavedHistory(runtime:Runtime,index:SessionIndexStore,reads:SavedRoundReads):PrologueSavedHistoryPort {
 return {async read(sessionId,owner,authorize){
  authorize();const saved=await index.read(sessionId);authorize();
  if(!saved||Object.entries(owner).some(([key,value])=>saved.owner[key as keyof typeof owner]!==value))throw agentErrors.history_scope("Session history owner mismatch", { key: "common.error.forbidden" });
  const settled=async()=>{const work=await runtime.listOpenWork();authorize();if(work.unavailable.length||work.items.some(item=>item.origin.session===sessionId)||saved.attempts.some(attempt=>!attempt.run_id&&!attempt.refused))throw agentErrors.history_waiting("Session history upload deferred until settlement", { key: "workbench.prologue.error.history-waiting" }, {sync_waiting:true});};
  await settled();const session=await runtime.sessions.open(saved.ref);authorize();if(!session)throw agentErrors.history_invalid("Original SDK session unavailable", { key: "workbench.prologue.error.session-missing" });
  const exported=await session.exportPackage();authorize();const runs=[],started:SessionIndex[]=[];
  for(const run of exported.runs){
   // A round carried over when the conversation branched off has its start record with the one it was started in.
   const own=await startedIn(saved,index,run.runId);authorize();
   if(!own)throw agentErrors.history_invalid("History lacks the original start record", { key: "common.error.invalid" });
   started.push(own);
   const events=await session.replay({kind:'run',id:run.runId,revision:1});authorize();
   // Preserve non-enumerable Error facts before the SDK's own export redaction.
   // The SDK redacts its own errors by safeMessage. Reducing one to a refusal first loses that field and breaks the export.
   const kept=JSON.parse(JSON.stringify(events,(_key,value)=>value instanceof Error && !isPrologueError(value)?{name:value.name,...savedRefusal(value)}:value)) as ModelEvent[];
   runs.push({runId:run.runId,events:kept});
  }
  await settled();const current=await session.terminalRuns();authorize();if(JSON.stringify(current.map(ref=>ref.id))!==JSON.stringify(exported.runs.map(run=>run.runId)))throw agentErrors.history_waiting("Session history changed during export", { key: "workbench.prologue.error.history-changed" }, {sync_waiting:true});
  const portable=buildExport({sessionId:exported.sessionId,runs:runs.map(run=>({...run,events:joined(run.events.map(withoutWording))})),...(exported.entries?{entries:exported.entries}:{})});
  const settlementsOf = new Map<string, ReturnType<typeof readSettlements>>();
  const openings = new Set<string>();
  const rounds=[];for(const run of portable.runs){
   const own: SessionIndex = started[rounds.length]!, attempt = own.attempts.find(({ run_id }) => run_id===run.runId)!;
   const round=await savedRoundRecord(own,attempt,run.events,reads,openings);authorize();
   if (!settlementsOf.has(own.ref.id)) settlementsOf.set(own.ref.id, readSettlements(runtime, index, own.ref.id));
   const confirmed = await (await settlementsOf.get(own.ref.id)!)(run.runId, run.events); authorize();
   // A timeout can leave a call without a result. Match the call itself in the redacted export, and never guess between two.
   const settled_steps = confirmed.map(({ call_id, settled }) => ({ call_id: redactText(call_id), settled }))
     .filter(step => run.events.filter(event => event.type === "tool-call" && event.call.id === step.call_id).length === 1);
   rounds.push({...run,round:{...round,...await savedStandings({session_id:own.ref.id,run_id:run.runId},attempt.started_at,runs[rounds.length]!.events,reads),...savedNotes(index,{session_id:own.ref.id,run_id:run.runId},attempt.started_at,runs[rounds.length]!.events,run.events),...fileNumbers(runs[rounds.length]!.events, attempt.frozen.directory?.canonical_path),...(settled_steps.length ? { settled_steps } : {})}});
  }
  const result=JSON.stringify({...portable,runs:rounds});
  readSavedAgentHistory(result);authorize();return result;
 }};
}

type PurgeDeps = { readonly runtime: Pick<Runtime, "sessions" | "resources">; readonly index: Pick<SessionIndexStore, "read" | "update" | "remove"> };

type Target = { readonly holder: string; readonly ref: ExactRef<"session">; readonly own: boolean; preview?: PurgePreview };

/**
 * A project's conversations are deleted for good. The SDK's purge takes each session's runs and what they stored for
 * reading later (command receipts, large tool outputs, the review documents of its effects) off the disk. A sub-task that
 * keeps no index of its own (a read-only one in the main workspace) is known only from the parent's `child_openings`, so it
 * goes with that parent: its decision is kept in the parent's index under its session id.
 *
 * Every session still there gets a fresh decision in one disk scan (`previewPurgeMany`); every decision is kept in its index
 * before the SDK has any of them; then one batch purge (`purgeMany`) takes them all. A purge cut short leaves the sessions
 * purged but still cleaning, and only the same decisions finish it, so the next deletion hands back the kept ones. A kept
 * decision that names another session than the one it is kept under is refused before anything is handed over. The indexes
 * go last. Returns the ids of every session it purged.
 */
export async function purgeConversations(deps: PurgeDeps, indexes: readonly SessionIndex[]): Promise<string[]> {
  const targets: Target[] = [];
  const seen = new Set(indexes.map(index => index.ref.id));
  for (const index of indexes) {
    targets.push({ holder: index.ref.id, ref: index.ref, own: true, ...(index.purge_preview ? { preview: index.purge_preview } : {}) });
    for (const opening of index.attempts.flatMap(attempt => attempt.child_openings ?? [])) {
      if (seen.has(opening.session.id)) continue;
      seen.add(opening.session.id);
      if (await deps.index.read(opening.session.id)) continue;
      const kept = index.purge_previews?.[opening.session.id];
      targets.push({ holder: index.ref.id, ref: opening.session, own: false, ...(kept ? { preview: kept } : {}) });
    }
  }
  const fresh: Target[] = [];
  for (const target of targets) {
    const session = await deps.runtime.sessions.open(target.ref);
    if (session && session.state !== "purged") fresh.push(target);
  }
  if (fresh.length) {
    const previews = await deps.runtime.sessions.previewPurgeMany(fresh.map(target => target.ref));
    fresh.forEach((target, at) => { target.preview = previews[at]; });
    for (const holder of new Set(fresh.map(target => target.holder))) {
      await deps.index.update(holder, saved => {
        for (const target of fresh.filter(one => one.holder === holder)) {
          if (target.own) saved.purge_preview = target.preview;
          else (saved.purge_previews ??= {})[target.ref.id] = target.preview!;
        }
      });
    }
  }
  const handed = targets.filter(target => target.preview);
  const mismatched = handed.find(target => target.preview!.sessionRef.id !== target.ref.id);
  if (mismatched) throw agentErrors.history_invalid(`Stored purge decision belongs to another session: ${mismatched.ref.id}`, { key: "common.error.invalid" });
  if (handed.length) await deps.runtime.sessions.purgeMany(handed.map(target => target.preview!));
  for (const index of indexes) { await forgetKept(deps.runtime, index); await deps.index.remove(index.ref.id); }
  return targets.map(target => target.ref.id);
}

/** Conversations end parents first: a sub-task's own index comes after the conversation that opened it. */
export function parentsFirst(indexes: readonly SessionIndex[]): SessionIndex[] {
  const opened = new Set(indexes.flatMap(index => index.attempts.flatMap(attempt => attempt.child_openings ?? []).map(opening => opening.session.id)));
  return [...indexes.filter(index => !opened.has(index.ref.id)), ...indexes.filter(index => opened.has(index.ref.id))];
}

const stamp = (fingerprint: string) => createHash("sha256").update(fingerprint).digest("hex");

/** Only the SDK knows which writes are still open. Include original effects inherited through earlier handoffs. */
export async function handoffWrites(runtime: Runtime, session: string, inherited: readonly string[]): Promise<AgentHandoffWrite[]> {
  const children = new Map<string, string[]>();
  for (const child of runtime.subagents.list()) {
    const ids = children.get(child.parentSession.id) ?? [];
    ids.push(child.session.id);
    children.set(child.parentSession.id, ids);
  }
  const tree = new Set([session]);
  for (const parent of tree) for (const child of children.get(parent) ?? []) tree.add(child);
  const writes: AgentHandoffWrite[] = [];
  for (const { ref, proposal, state, pending } of runtime.effects.openEffects()) {
    const origin = proposal.origin;
    if (state !== "reconcile-required" || proposal.kind === "read" || !origin?.run || !origin.session ||
      !(tree.has(origin.session) || inherited.includes(ref.id))) continue;
    const dispatch = await runtime.effects.inspectDispatch(ref);
    if (dispatch.state !== "unknown") continue;
    writes.push({ effect_id: ref.id, run_id: origin.run, call_id: origin.toolCall, summary: proposal.summary,
      ...(pending && { review_id: "prologue:" + pending.ref.id }),
      revision: stamp(dispatch.fingerprint) });
  }
  return writes.sort((a, b) => a.effect_id.localeCompare(b.effect_id));
}

/** Re-read exactly the confirmed references. Never expand the set between confirmation and the SDK's atomic check. */
export async function acknowledgeWrites(runtime: Runtime, writes: readonly AgentHandoffWrite[]): Promise<UnknownForHandoff[]> {
  return Promise.all(writes.map(async write => {
    const effect = effectRef(write.effect_id);
    const { fingerprint } = await runtime.effects.inspectDispatch(effect);
    if (stamp(fingerprint) !== write.revision)
      throw new ActionError("actions.conflict", "Original dispatch changed", { text_key: "workbench.handoff.changed" });
    return { run: { kind: "run", id: write.run_id, revision: 1 }, effect, dispatchFingerprint: fingerprint };
  }));
}

function writeState(effect: Effect | undefined) {
  if (!effect) throw agentErrors.review_unreadable("Original write unavailable", { key: "common.error.unavailable" });
  return effect.state === "completed" || effect.state === "failed" ? effect.state : "pending" as const;
}

export async function readHandoffWrite(runtime: Runtime, effect_id: string) {
  return { effect_id, state: writeState(runtime.effects.get(effectRef(effect_id))) };
}

/** Use the same original receipt and in-flight settlement as the review queue. Never invoke the tool here. */
export async function checkHandoffWrite(runtime: Runtime, id: string) {
  const { effect, inspectionFailure } = await inspectReviewEffect(runtime, effectRef(id));
  if (inspectionFailure) throw agentErrors.review_unreadable("Cannot inspect the original dispatch", { key: "common.error.unavailable" });
  return writeState(effect);
}

/** Where a branched conversation came from, as a session view and the conversation's state say it. */
export const forkOrigin = (ref: AgentSessionRef, from: { session: string; run?: string }): AgentForkOrigin =>
  ({ session: { ...ref, session_id: from.session }, ...(from.run ? { run: { session_id: from.session, run_id: from.run } } : {}) });

/** A conversation's goal, its step pause and the sessions it runs in, on the records the runtime and the session index already keep. */
export function conversationPort(deps: Pick<RunDeps, "runtime" | "index" | "state" | "conversationBoards" | "effects" | "network">): Omit<AgentConversationCapability, "compact"> {
  const { runtime, index, state, conversationBoards: boards, effects } = deps;
  const open = async ({ session_id }: AgentSessionRef) => {
    const saved = await index.read(session_id), session = saved && await runtime.sessions.open(saved.ref);
    if (!saved || !session || session.state === "purged") throw agentErrors.session_unknown("Session missing or permanently closed", { key: "workbench.prologue.error.session-ended" });
    return { saved, session };
  };
  /** The page shows it with the board, and the round under way goes by it from here on. */
  const wholeGoalChanged = async (session: string, goal: AgentBoardDoneWhen | null) => {
    for (const notify of state.viewChanges) notify(session);
    const run = state.liveSessions.get(session), active = run ? state.activeRuns.get(run) : undefined;
    if (active?.live()) await active.steer(wholeGoalNote(goal), WHOLE_GOAL, { note: { notice: "plan-updated" } });
  };
  return {
    async read(ref) {
      const { saved, session } = await open(ref), goal = goalOf(await session.objective()), at = (session_id: string) => ({ ...ref, session_id });
      return { session: { ...ref }, step_pause_mode: saved.step_pause_mode ?? "auto", network: await deps.network.switchedOff(ref.session_id) ? "off" : "on", ...(goal ? { goal } : {}),
        ...(saved.continues ? { continues: at(saved.continues) } : {}), ...(saved.continued_by ? { continued_by: at(saved.continued_by) } : {}),
        ...(saved.forked_from ? { forked_from: forkOrigin(ref, saved.forked_from) } : {}) };
    },
    async setGoal(ref, goal, rules) {
      const { session } = await open(ref), board = await boards.read(ref.session_id);
      if (goal.task_id && !board.nodes.some(node => node.id === goal.task_id)) throw agentErrors.collaboration_unknown("The goal's task is not on the conversation board", { key: "workbench.agent-host.error.step-missing" });
      const objective = await session.setObjective(goalObjective(goal, board, ref.session_id, await session.objective(), rules));
      if (goal.with_open_steps) await wholeGoalChanged(ref.session_id, (await boardGoal(objective, board, ref.session_id, index))!);
    },
    async closeGoal(ref) {
      const { session } = await open(ref), whole = goalOf(await session.objective())?.with_open_steps;
      await session.closeObjective();
      if (whole) await wholeGoalChanged(ref.session_id, null);
    },
    async setStepPause(ref, mode) {
      await index.update(ref.session_id, saved => { if (mode === "auto") delete saved.step_pause_mode; else saved.step_pause_mode = mode; });
      // The question it stands at now is there because of the switch. Nobody is to be asked any more, so it goes, and no answer is written down as the person's.
      if (mode === "auto") state.stepLets.get(ref.session_id)?.();
    },
    async setNetwork(ref, network) {
      const { saved } = await open(ref);
      if (saved.parent_run || saved.handed_from && !saved.handed_from.taken_as) throw agentErrors.session_unknown("A sub-task follows its conversation's network switch", { key: "common.error.invalid" });
      await deps.network.setConversation(ref.session_id, network === "on");
      if (network === "on" && await deps.network.switchedOff(ref.session_id)) throw agentErrors.review_not_permitted("The conversation that handed this work out has the network off", { key: "workbench.agent-network.error.follows" });
    },
    async continue(ref, writes) {
      const { saved, session } = await open(ref);
      if (saved.continued_by) return { ...ref, session_id: saved.continued_by };
      const conversation = saved.conversation ?? saved.ref.id;
      // Unread platform execution reminders belong only to the round that emitted them; strip them before handoff so none
      // migrate into the successor's queue without `supplements` metadata to hide them.
      await queuedForLater(saved, session);
      // The board exists before the hand-over, so what this session holds on it moves with everything else it holds.
      await boards.open(saved.ref.id);
      // A session is handed over once, so its own id is the key: asked again after a crash, the runtime answers the same successor.
      const { sessionSuccessor: next, checkFirst } = await runtime.handoffSession({ from: saved.ref, idempotencyKey: `continue-${saved.ref.id}`, boards: "assigned",
        ...(session.state === "active" && writes && { acknowledgeUnknown: await acknowledgeWrites(runtime, writes) }) }).catch(error => {
        if (error?.code === "SESSION_HANDOFF_BUSY") throw agentErrors.session_busy("The session still has work or results to settle", { key: "workbench.handoff.busy" });
        if (error?.code === "RUNTIME_IDEMPOTENCY_CONFLICT") throw new ActionError("actions.conflict", "Session already handed off by another request", { text_key: "workbench.handoff.conflict" });
        throw error;
      });
      const ids = checkFirst.map(item => item.effect.id);
      // Serialize the transfer with network changes. In particular, deletion of a conversation we took work from
      // may have switched us off while the SDK was handing over. Publish the successor only with the latest switch.
      await index.update(saved.ref.id, async held => {
        if (!await index.read(next.id)) await index.save({ schema: SESSION_INDEX_SCHEMA, ref: next, title: held.title, owner: held.owner, attempts: [], conversation, continues: held.ref.id, ...(held.branch_of ? { branch_of: held.branch_of } : {}), ...(held.item_id === undefined ? {} : { item_id: held.item_id }),
          earlier_plan: latestPlan(held), ...(held.step_pause_mode ? { step_pause_mode: held.step_pause_mode } : {}), ...(held.network_off ? { network_off: true as const } : {}), ...(ids.length ? { handoff_effects: ids } : {}),
          ...(held.heard_answers ? { heard_answers: held.heard_answers } : {}), ...(held.handed_out ? { handed_out: held.handed_out } : {}), ...(held.handed_back ? { handed_back: held.handed_back } : {}), ...(held.handed_from ? { handed_from: held.handed_from } : {}) });
        await boards.moved(held.ref.id, next.id);
        held.continued_by = next.id;
      });
      state.sessions.set(next.id, next);
      return { ...ref, session_id: next.id };
    },
    async fork(ref, run_id) {
      const { saved, session } = await open(ref);
      const anchor = run_id === undefined ? undefined : (await session.terminalRuns()).find(run => run.id === run_id);
      if (run_id !== undefined && !anchor) throw agentErrors.session_unknown("Not a finished round of this conversation", { key: "common.error.invalid" });
      const { session: branch, receipt } = await session.fork(anchor ? { inheritance: "anchored", anchor } : { inheritance: "all" }).catch(error => {
        if (error?.code === "SESSION_NOT_ACTIVE") throw agentErrors.session_unknown("Conversation is not active", { key: "workbench.prologue.error.session-ended" });
        throw error;
      });
      try {
        const after = receipt.inherited.at(-1);
        await index.save({ schema: SESSION_INDEX_SCHEMA, ref: branch.ref, title: saved.title, owner: saved.owner, attempts: [], ...(await deps.network.switchedOff(saved.ref.id) ? { network_off: true as const } : {}),
          branch_of: answersTo(index, boards.conversationOf, saved.ref.id).flat(), forked_from: { session: saved.ref.id, ...(after ? { run: after.id } : {}), inherited: receipt.inherited.map(run => run.id), told: toldBefore(saved, receipt.inherited.map(run => run.id)).map(({ whole: _whole, ...told }) => told) } });
      } catch (error) {
        // A branch no owner record names is no one's: it goes again with the conversation it copied, as a new session would.
        try { if (!await index.read(branch.ref.id)) await effects.detach(async () => branch.purge(await branch.previewPurge())); }
        catch (cleanup) { throw new AggregateError([error, cleanup], "Branch rejected and cleanup incomplete"); }
        throw error;
      }
      state.sessions.set(branch.ref.id, branch.ref);
      return { ...ref, session_id: branch.ref.id };
    },
  };
}
