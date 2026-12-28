import { randomUUID } from "node:crypto";
import type {
  CiteGoalDecisionInput,
  GoalAcceptanceReading,
  GoalEventAppliedDecisionView,
  GoalEventClosureResult,
  GoalEventDecisionRequestResult,
  GoalEventDecisionResult,
  GoalEventResumeResult,
  GoalEventScope,
  GoalEventTrustedDecisionRecord,
  GoalRecord,
  RecordGoalUserDecisionInput,
  RequestGoalDecisionInput,
  ResumeGoalEventWorkInput,
  SubmitGoalEventClosureInput,
} from "../contract/goals.js";
import { requestHash, type GoalsCommandContext } from "./command-support.js";
import { goalErrors } from "./errors.js";
import {
  completionUnmetReasons,
  requiredClosureKind,
  syncClosedState,
  type GoalEventStateCore,
  type GoalEventStateHost,
} from "./event-state-authorization.js";
import {
  assertGoalDecisionReusable,
  citeGoalDecision,
  recordTrustedGoalDecision,
  requestGoalDecision,
  type GoalEventEffectDeps,
} from "./event-state-decisions.js";
import { agreementView, listDecisionsByRound, type GoalEventStateRepository } from "./event-state-records.js";

/** What still stops a person's own completion: their earlier refusal of it, and the project's rule asking for a separate approval. */
const PERSON_COMPLETION_BLOCKERS: ReadonlySet<string> = new Set(["goals.event_closure.denied_action", "goals.event_closure.human_approval_required"]);

interface ClosureMeta {
  readonly goal: GoalRecord;
  readonly status: ReturnType<GoalEventStateRepository["owner"]["workStatus"]>;
  readonly actorKind: "user" | "runtime" | null;
  readonly result: string | null;
  readonly reason: string;
  readonly expectedConfig: number;
  readonly expectedAgreement: number;
  readonly configVersion: number;
  readonly agreementVersion: number;
  readonly hash: string;
}

function recordCancelClosure(
  deps: GoalEventEffectDeps,
  input: SubmitGoalEventClosureInput,
  meta: ClosureMeta,
  closureOutcome: (goal: GoalRecord, eventId: string, cursor: number) => Omit<GoalEventClosureResult, "replayed">,
): GoalEventClosureResult {
  const { context, records, core } = deps;
  const { goal, status, actorKind, result, reason, expectedConfig, expectedAgreement, configVersion, agreementVersion, hash } = meta;
  if (status === "completed") {
    records.outcomes.supersedeAppliedClosures(goal.goal_id, "User cancelled; prior completion no longer applies");
  }
  const closureId = `gclo-${randomUUID()}`;
  const event = core.insertSystem(goal, input.actor_id, actorKind, {
    operation: "closure_submitted",
    kind: "cancel",
    result,
    reason,
    completion_applied: false,
    unmet_reasons: [],
    expected_config_version: expectedConfig,
    expected_agreement_version: expectedAgreement,
    config_version: configVersion,
    agreement_version: agreementVersion,
  });
  records.outcomes.insertClosure({
    closureId,
    projectId: goal.project_id,
    goalId: goal.goal_id,
    eventId: event.event_id,
    kind: "cancel",
    result,
    reason,
    completionApplied: false,
    expectedConfigVersion: expectedConfig,
    expectedAgreementVersion: expectedAgreement,
    configVersion,
    agreementVersion,
    unmetReasons: [],
    acceptanceRound: null,
    at: event.received_at,
  });
  context.repository.clearActiveGoalIfMatches(goal.goal_id, event.received_at);
  syncClosedState(records, goal, "cancelled", event.received_at);
  const outcome = { ...closureOutcome(goal, event.event_id, event.journal_seq), previous_work_status: status };
  context.remember(goal.project_id, input.actor_id, "submit_goal_event_closure", input.idempotency_key, hash, outcome, event.received_at);
  return { ...outcome, replayed: false };
}

function recordCompleteClosure(
  deps: GoalEventEffectDeps,
  input: SubmitGoalEventClosureInput,
  meta: ClosureMeta,
  unmet: ReturnType<GoalEventStateEffects["completionUnmet"]>,
  closureOutcome: (goal: GoalRecord, eventId: string, cursor: number) => Omit<GoalEventClosureResult, "replayed">,
): GoalEventClosureResult {
  const { context, records, core } = deps;
  const { goal, status, actorKind, result, reason, expectedConfig, expectedAgreement, configVersion, agreementVersion, hash } = meta;
  // The person completing from a trusted entry decides: what is still unmet goes with the completion as a hint, and only their
  // own earlier refusal of this completion or the project's rule asking for a separate approval stops it (BP goals manual
  // completion). Any other caller (an agent, an automatic path) completes only when nothing is unmet.
  const blocking = input.person_entry === true ? unmet.filter((item) => PERSON_COMPLETION_BLOCKERS.has(item.code)) : unmet;
  const applied = blocking.length === 0;
  const closureId = `gclo-${randomUUID()}`;
  const event = core.insertSystem(goal, input.actor_id, actorKind, {
    operation: "closure_submitted",
    kind: "complete",
    result,
    reason,
    completion_applied: applied,
    unmet_reasons: unmet,
    expected_config_version: expectedConfig,
    expected_agreement_version: expectedAgreement,
    config_version: configVersion,
    agreement_version: agreementVersion,
  });
  records.outcomes.insertClosure({
    closureId,
    projectId: goal.project_id,
    goalId: goal.goal_id,
    eventId: event.event_id,
    kind: "complete",
    result,
    reason,
    completionApplied: applied,
    expectedConfigVersion: expectedConfig,
    expectedAgreementVersion: expectedAgreement,
    configVersion,
    agreementVersion,
    unmetReasons: unmet,
    // The delivery round of the platform's acceptance the completion stood on (§10.3).
    acceptanceRound: applied ? input.acceptance?.round ?? null : null,
    at: event.received_at,
  });
  if (applied) {
    context.repository.clearActiveGoalIfMatches(goal.goal_id, event.received_at);
    syncClosedState(records, goal, "completed", event.received_at);
  }
  const outcome = { ...closureOutcome(goal, event.event_id, event.journal_seq), previous_work_status: status };
  context.remember(goal.project_id, input.actor_id, "submit_goal_event_closure", input.idempotency_key, hash, outcome, event.received_at);
  return { ...outcome, replayed: false };
}

export class GoalEventStateEffects {
  private readonly deps: GoalEventEffectDeps;

  constructor(
    private readonly context: GoalsCommandContext,
    private readonly records: GoalEventStateRepository,
    private readonly host: GoalEventStateHost,
    private readonly core: GoalEventStateCore,
  ) {
    this.deps = { context, records, host, core };
  }

  requestDecision(input: RequestGoalDecisionInput): GoalEventDecisionRequestResult {
    return requestGoalDecision(this.deps, input);
  }

  citeDecision(input: CiteGoalDecisionInput): GoalEventDecisionResult {
    return citeGoalDecision(this.deps, input);
  }

  recordTrustedDecision(
    input: RecordGoalUserDecisionInput,
    persistGovernance: (normalized: RecordGoalUserDecisionInput) => GoalEventTrustedDecisionRecord,
  ): GoalEventDecisionResult {
    return recordTrustedGoalDecision(this.deps, input, persistGovernance);
  }

  submitClosure(input: SubmitGoalEventClosureInput): GoalEventClosureResult {
    const kind = requiredClosureKind(input.kind);
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      kind,
      result: input.result ?? null,
      reason: input.reason,
      expected_config_version: input.expected_config_version,
      expected_agreement_version: input.expected_agreement_version,
    });
    return this.context.repository.immediate(() => {
      const replay = this.context.replay<Omit<GoalEventClosureResult, "replayed">>(
        input.project_id, input.actor_id, "submit_goal_event_closure", input.idempotency_key, hash,
      );
      if (replay) return { ...replay, replayed: true };
      const goal = this.core.requireOwnedWritable(input.project_id, input.goal_id);
      // D6: version fields are optional observation baselines only; local closures apply against current versions and return previous_work_status for undo.
      const configVersion = this.host.configVersion(goal.goal_id);
      const expectedConfig = input.expected_config_version ?? configVersion;
      const agreementVersion = this.records.owner.latestAgreement(goal.goal_id)?.version ?? 0;
      const expectedAgreement = input.expected_agreement_version ?? agreementVersion;
      const status = this.records.owner.workStatus(goal.goal_id);
      if (status === "cancelled") {
        throw goalErrors["goals.event_closure.cancelled"]("Cannot close a cancelled goal", { key: "goals.error.event-closure.cancelled" });
      }
      const meta: ClosureMeta = {
        goal,
        status,
        actorKind: this.host.actorKind(input.actor_kind),
        result: input.result?.trim() || null,
        // The reason is optional (BP goals closure reason optional).
        reason: input.reason?.trim() ?? "",
        expectedConfig,
        expectedAgreement,
        configVersion,
        agreementVersion,
        hash,
      };
      const readOutcome = (target: GoalRecord, eventId: string, cursor: number) => this.closureOutcome(target, eventId, cursor);
      if (kind === "cancel") return recordCancelClosure(this.deps, input, meta, readOutcome);
      return recordCompleteClosure(this.deps, input, meta, this.completionUnmet(goal, meta.result, input.acceptance), readOutcome);
    });
  }

  resumeWork(input: ResumeGoalEventWorkInput): GoalEventResumeResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      reason: input.reason,
    });
    return this.core.mutate(input, "resume_goal_event_work", hash, (goal, actorKind) => {
      // The reason is optional (BP goals resume reason optional).
      const reason = input.reason?.trim() ?? "";
      const previous = this.records.owner.workStatus(goal.goal_id);
      if (previous === "open") {
        throw goalErrors["goals.event_resume.already_open"]("Goal is already open", { key: "goals.error.event-resume.already-open" });
      }
      if (previous !== "completed" && previous !== "cancelled") {
        throw goalErrors["goals.event_resume.not_resumable"]("Only completed or cancelled goals can resume", { key: "goals.error.event-resume.not-resumable" });
      }
      if (previous === "completed") {
        this.records.outcomes.supersedeAppliedClosures(goal.goal_id, reason);
      }
      const event = previous === "completed"
        ? this.core.insertSystem(goal, input.actor_id, actorKind, {
          operation: "completion_reopened",
          cause: "resumed",
          requirement_ids: [],
          reason,
          previous_work_status: previous,
        })
        : this.core.insertSystem(goal, input.actor_id, actorKind, {
          operation: "work_resumed",
          reason,
          previous_work_status: previous,
        });
      syncClosedState(this.records, goal, "open", event.received_at);
      return {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
        work_status: "open" as const,
      };
    });
  }

  assertReusable(goal: GoalRecord, decision: GoalEventAppliedDecisionView, requested: GoalEventScope, reading: GoalAcceptanceReading | undefined): void {
    assertGoalDecisionReusable(this.deps, goal, decision, requested, reading);
  }

  completionUnmet(goal: GoalRecord, result: string | null, reading: GoalAcceptanceReading | undefined) {
    const requirements = this.host.requirementTerms(goal.goal_id, reading);
    return completionUnmetReasons({
      goal,
      result,
      requirements,
      // The requirements the agreement needs at least one of are the platform's list: Goals' and the ones the person added there.
      agreement: agreementView(
        this.records.owner.latestAgreement(goal.goal_id),
        requirements.length,
        this.context.requireGoal(goal.project_id, goal.goal_id).outcome,
      ),
      blockingConcerns: this.records.concerns.openBlockingConcerns(goal.goal_id),
      pendingDecisions: this.records.decisions.listDecisionRequests(goal.goal_id).filter((item) => item.status === "pending"),
      appliedDecisions: listDecisionsByRound(this.context.repository.db, goal.goal_id),
      context: this.host.readCompletionContext(goal.project_id, goal.goal_id),
    });
  }

  closureOutcome(
    goal: GoalRecord,
    eventId: string,
    cursor: number,
  ): Omit<GoalEventClosureResult, "replayed"> {
    const closure = this.records.outcomes.closureByEventId(goal.goal_id, eventId)!;
    return {
      event_id: eventId,
      observed_event_cursor: cursor,
      recorded: true,
      completion_applied: closure.completion_applied,
      work_status: this.records.owner.workStatus(goal.goal_id),
      unmet_reasons: closure.unmet_reasons,
      closure,
    };
  }
}
