import { goalErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import type {
  CiteGoalDecisionInput,
  GoalAcceptanceReading,
  GoalEventAppliedDecisionView,
  GoalEventClosureResult,
  GoalEventDecisionCommitment,
  GoalEventDecisionOption,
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
import { requestHash } from "./command-support.js";
import {
  compactChange,
  isEmptyChange,
  normalizeAgreementChange,
  toWireChange,
} from "./event-agreement-change.js";
import { requiredText } from "./event-facts-validation.js";
import type { GoalEventStateRepository } from "./event-state-repository.js";
import { agreementView } from "./event-state-owner-records.js";
import { emptyScope, scopeIsSubset } from "./event-state-scope.js";
import { listDecisionsByRound } from "./event-state-decision-records.js";
import type { GoalEventStateCore, GoalEventStateHost } from "./event-state-host.js";
import type { GoalsCommandContext } from "./command-support.js";
import {
  agreementChangeCommitmentCurrent,
  laterComparableDecision,
  requiredClosureKind,
  resolveRecordedDecision,
  scopedRequirementCommitmentsMatch,
  snapshotAgreementChangeCommitment,
  snapshotCommitment,
} from "./event-state-authorization.js";
import { completionUnmetReasons, reopenCompletion, syncClosedState } from "./event-state-completion.js";
import type { GoalRequirementTerm } from "./event-facts-requirements.js";

export class GoalEventStateEffects {
  constructor(
    private readonly context: GoalsCommandContext,
    private readonly records: GoalEventStateRepository,
    private readonly host: GoalEventStateHost,
    private readonly core: GoalEventStateCore,
  ) {}

  requestDecision(input: RequestGoalDecisionInput): GoalEventDecisionRequestResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      question: input.question,
      options: input.options,
      purpose: input.purpose,
      proposed_change: input.proposed_change ?? null,
      scope: input.scope ?? null,
    });
    return this.core.mutate(input, "request_goal_decision", hash, (goal, actorKind) => {
      const question = requiredText(input.question, "goals.event_decision.question_required", "Decision request lacks a question", { key: "goals.error.event-decision.question-required" });
      const options = normalizeOptions(input.options);
      const purpose = input.purpose;
      const currentOutcome = this.records.owner.latestAgreement(goal.goal_id)?.outcome || goal.outcome.trim();
      let proposedChange = input.proposed_change ? toWireChange(compactChange(normalizeAgreementChange(input.proposed_change), currentOutcome)) : null;
      let commitment: GoalEventDecisionCommitment | null = null;
      if (purpose === "agreement_change") {
        if (!proposedChange) {
          throw goalErrors["goals.event_decision.missing_proposed_change"]("Agreement change request lacks a proposed change", { key: "goals.error.event-decision.missing-proposed-change" });
        }
        const canonical = compactChange(normalizeAgreementChange(proposedChange), currentOutcome);
        if (isEmptyChange(canonical, currentOutcome)) {
          throw goalErrors["goals.event_agreement.no_changes"]("Agreement change has no new outcome", { key: "goals.error.event-agreement.no-changes" });
        }
        proposedChange = toWireChange(canonical);
        commitment = snapshotAgreementChangeCommitment(currentOutcome);
      } else if (input.proposed_change) {
        throw goalErrors["goals.event_decision.unexpected_proposed_change"]("Unexpected change on a decision request", { key: "goals.error.event-decision.unexpected-proposed-change" });
      }
      const requestedScope = input.scope ?? (purpose === "agreement_change" ? { action: "set_agreement" } : undefined);
      const scope = this.core.requireLocalScope(goal, requestedScope, input.acceptance);
      if (emptyScope(scope)) {
        throw goalErrors["goals.event_decision.scope_required"]("Decision request has no scope", { key: "goals.error.event-decision.scope-required" });
      }
      const requestId = `gdec-req-${randomUUID()}`;
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
        operation: "decision_requested",
        request_id: requestId,
        question,
        options,
        scope,
        purpose,
        proposed_change: proposedChange,
      });
      this.records.decisions.insertDecisionRequest({
        requestId,
        projectId: goal.project_id,
        goalId: goal.goal_id,
        eventId: event.event_id,
        question,
        options,
        scope,
        purpose,
        proposedChange,
        commitment,
        at: event.received_at,
      });
      return {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
        decision_request: {
          request_id: requestId,
          event_id: event.event_id,
          question,
          options,
          scope,
          purpose,
          proposed_change: proposedChange,
          commitment,
          status: "pending",
          created_at: event.received_at,
        },
      };
    });
  }

  citeDecision(input: CiteGoalDecisionInput): GoalEventDecisionResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      decision_id: input.decision_id,
      scope: input.scope ?? null,
    });
    return this.core.mutate(input, "cite_goal_decision", hash, (goal, actorKind) => {
      const existing = this.records.decisions.getAppliedDecision(goal.goal_id, input.decision_id)
        ?? this.records.decisions.getAppliedDecisionByGovernanceId(goal.goal_id, input.decision_id);
      if (!existing) {
        throw goalErrors["goals.event_decision.not_found"]("Stored decision not found on goal", { key: "goals.error.event-decision.not-found" });
      }
      const requested = this.core.requireLocalScope(goal, input.scope, input.acceptance);
      this.assertReusable(goal, existing, requested, input.acceptance);
      const scope = emptyScope(requested) ? existing.scope : requested;
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
        operation: "decision_cited",
        decision_id: existing.decision_id,
        scope,
      });
      return {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
        decision: existing,
      };
    });
  }

  recordTrustedDecision(
    input: RecordGoalUserDecisionInput,
    persistGovernance: (normalized: RecordGoalUserDecisionInput) => GoalEventTrustedDecisionRecord,
  ): GoalEventDecisionResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      request_id: input.request_id ?? null,
      selected_option_id: input.selected_option_id ?? null,
      conclusion: input.conclusion,
      accepts_requirements: input.accepts_requirements ?? null,
      effects: input.effects ?? null,
      authorized_change: input.authorized_change ?? null,
      scope: input.scope ?? null,
      authority_source: input.authority.authority_source,
      actor_id: input.authority.actor_id,
    });
    return this.context.repository.immediate(() => {
      const replay = this.context.replay<Omit<GoalEventDecisionResult, "replayed">>(
        input.project_id, input.authority.actor_id, "record_goal_user_decision", input.idempotency_key, hash,
      );
      if (replay) return { ...replay, replayed: true };
      const goal = this.core.requireOwnedWritable(input.project_id, input.goal_id);
      if (this.records.owner.workStatus(goal.goal_id) === "cancelled") {
        throw goalErrors["goals.event_closure.cancelled"]("Cannot record a decision on a cancelled goal", { key: "goals.error.event-closure.cancelled" });
      }
      const request = input.request_id
        ? this.records.decisions.getDecisionRequest(goal.goal_id, input.request_id)
        : null;
      if (input.request_id && !request) {
        throw goalErrors["goals.event_decision.request_not_found"]("Decision request not found on goal", { key: "goals.error.event-decision.request-not-found" });
      }
      const scope = this.core.requireLocalScope(goal, input.scope ?? request?.scope, input.acceptance);
      if (emptyScope(scope)) {
        throw goalErrors["goals.event_decision.scope_required"]("User decision has no scope", { key: "goals.error.event-decision.scope-required" });
      }
      const resolved = resolveRecordedDecision(input, request, scope);
      // What the decision commits to is read lazily: only a decision that names requirements, or completes, needs the platform's words.
      let terms: GoalRequirementTerm[] | null = null;
      const requirements = () => terms ??= this.host.requirementTerms(goal.goal_id, input.acceptance);
      const agreement = this.records.owner.latestAgreement(goal.goal_id);
      const outcome = agreement?.outcome || goal.outcome.trim();
      if (
        request?.purpose === "agreement_change"
        && resolved.effects.some((effect) => effect.kind === "authorize_agreement_change")
      ) {
        if (!agreementChangeCommitmentCurrent(request.commitment, outcome)) {
          throw goalErrors["goals.event_decision.stale_commitment"]("Agreement changed before approval", { key: "goals.error.event-decision.stale-commitment" });
        }
      }
      const recorded = persistGovernance({
        ...input,
        effects: resolved.effects,
        accepts_requirements: resolved.accepts_requirements,
        authorized_change: resolved.authorized_change ?? undefined,
        scope: resolved.scope,
      });
      if (recorded.project_id !== goal.project_id || recorded.goal_id !== goal.goal_id) {
        throw goalErrors["goals.event_decision.cross_goal_reference"]("Decision belongs to a different goal", { key: "goals.error.event-decision.cross-goal-reference" });
      }
      if (recorded.request_id) {
        const existingRequest = this.records.decisions.getDecisionRequest(goal.goal_id, recorded.request_id);
        if (!existingRequest) throw goalErrors["goals.event_decision.request_not_found"]("Decision request not found on goal", { key: "goals.error.event-decision.request-not-found" });
        if (recorded.selected_option_id && !existingRequest.options.some((option) => option.option_id === recorded.selected_option_id)) {
          throw goalErrors["goals.event_decision.option_not_found"]("Selected option is not in the request", { key: "goals.error.event-decision.option-not-found" });
        }
      }
      const conclusion = requiredText(recorded.conclusion, "goals.event_decision.conclusion_required", "Decision conclusion is missing", { key: "goals.error.event-decision.conclusion-required" });
      const commitment = request?.purpose === "agreement_change" && request.commitment
        ? request.commitment
        : resolved.authorized_change
          ? snapshotAgreementChangeCommitment(outcome)
          : snapshotCommitment(requirements(), outcome, resolved.scope);
      const configVersion = this.host.configVersion(goal.goal_id);
      const agreementVersion = agreement?.version ?? 0;
      const decisionId = `gdec-${randomUUID()}`;
      const event = this.core.insertSystem(goal, recorded.actor_id, "user", {
        operation: "user_decision",
        decision_id: decisionId,
        governance_decision_id: recorded.decision_id,
        request_id: recorded.request_id,
        selected_option_id: recorded.selected_option_id,
        conclusion,
        accepts_requirements: resolved.accepts_requirements,
        effects: resolved.effects,
        scope: resolved.scope,
        authorized_change: resolved.authorized_change,
        config_version: configVersion,
        agreement_version: agreementVersion,
      });
      this.records.decisions.insertAppliedDecision({
        decisionId,
        projectId: goal.project_id,
        goalId: goal.goal_id,
        governanceDecisionId: recorded.decision_id,
        requestId: recorded.request_id,
        eventId: event.event_id,
        selectedOptionId: recorded.selected_option_id,
        conclusion,
        acceptsRequirements: resolved.accepts_requirements,
        effects: resolved.effects,
        scope: resolved.scope,
        commitment,
        authorizedChange: resolved.authorized_change,
        configVersion,
        agreementVersion,
        actorId: recorded.actor_id,
        authoritySource: recorded.authority_source,
        at: event.received_at,
      });
      if (recorded.request_id) this.records.decisions.markRequestDecided(recorded.request_id);
      if (this.records.owner.workStatus(goal.goal_id) === "completed") {
        const deniedComplete = resolved.effects.some((effect) => effect.kind === "deny_action" && effect.action === "complete");
        if (deniedComplete) {
          reopenCompletion(this.records, this.context, this.core, goal, recorded.actor_id, "user", resolved.scope.requirement_ids);
        }
      }
      const outcomeResult = {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
        decision: this.records.decisions.getAppliedDecision(goal.goal_id, decisionId)!,
      };
      this.context.remember(goal.project_id, input.authority.actor_id, "record_goal_user_decision", input.idempotency_key, hash, outcomeResult, event.received_at);
      return { ...outcomeResult, replayed: false };
    });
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
      // The reason is optional (BP goals closure reason optional).
      const reason = input.reason?.trim() ?? "";
      const actorKind = this.host.actorKind(input.actor_kind);
      const result = input.result?.trim() || null;
      if (kind === "cancel") {
        if (status === "completed") {
          this.records.outcomes.supersedeAppliedClosures(goal.goal_id, "User cancelled; prior completion no longer applies");
        }
        const closureId = `gclo-${randomUUID()}`;
        const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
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
        this.records.outcomes.insertClosure({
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
        syncClosedState(this.records, goal, "cancelled", event.received_at);
        const outcome = { ...this.closureOutcome(goal, event.event_id, event.journal_seq), previous_work_status: status };
        this.context.remember(goal.project_id, input.actor_id, "submit_goal_event_closure", input.idempotency_key, hash, outcome, event.received_at);
        return { ...outcome, replayed: false };
      }
      const unmet = this.completionUnmet(goal, result, input.acceptance);
      // The person completing from a trusted entry decides: what is still unmet goes with the completion as a hint, and only their
      // own earlier refusal of this completion or the project's rule asking for a separate approval stops it (BP goals manual
      // completion). Any other caller (an agent, an automatic path) completes only when nothing is unmet.
      const blocking = input.person_entry === true ? unmet.filter((item) => PERSON_COMPLETION_BLOCKERS.has(item.code)) : unmet;
      const applied = blocking.length === 0;
      const closureId = `gclo-${randomUUID()}`;
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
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
      this.records.outcomes.insertClosure({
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
        this.context.repository.clearActiveGoalIfMatches(goal.goal_id, event.received_at);
        syncClosedState(this.records, goal, "completed", event.received_at);
      }
      const outcome = { ...this.closureOutcome(goal, event.event_id, event.journal_seq), previous_work_status: status };
      this.context.remember(goal.project_id, input.actor_id, "submit_goal_event_closure", input.idempotency_key, hash, outcome, event.received_at);
      return { ...outcome, replayed: false };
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
    if (emptyScope(decision.scope)) {
      throw goalErrors["goals.event_decision.scope_expanded"]("Cannot reuse an unscoped decision", { key: "goals.error.event-decision.scope-expanded" });
    }
    if (!emptyScope(requested) && !scopeIsSubset(requested, decision.scope)) {
      throw goalErrors["goals.event_decision.scope_expanded"]("Decision exceeds the original scope", { key: "goals.error.event-decision.scope-expanded" });
    }
    if (decision.scope.requirement_ids.length && !scopedRequirementCommitmentsMatch(decision, this.host.requirementTerms(goal.goal_id, reading))) {
      throw goalErrors["goals.event_decision.stale_commitment"]("Commitment changed since the decision", { key: "goals.error.event-decision.stale-commitment" });
    }
    const later = laterComparableDecision(this.records.decisions.listAppliedDecisions(goal.goal_id), decision);
    if (later) {
      throw goalErrors["goals.event_decision.superseded"]("Authorization superseded by a later decision", { key: "goals.error.event-decision.superseded" });
    }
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

/** What still stops a person's own completion: their earlier refusal of it, and the project's rule asking for a separate approval. */
const PERSON_COMPLETION_BLOCKERS: ReadonlySet<string> = new Set(["goals.event_closure.denied_action", "goals.event_closure.human_approval_required"]);

function normalizeOptions(
  options: RequestGoalDecisionInput["options"],
): GoalEventDecisionOption[] {
  const seen = new Set<string>();
  return options.map((option, index) => {
    const optionId = option.option_id?.trim();
    const label = option.label?.trim();
    const impact = option.impact?.trim();
    if (!optionId || !label || !impact) {
      throw goalErrors["goals.event_decision.invalid_options"]("Decision option lacks an ID, label or impact", { key: "goals.error.event-decision.invalid-options", args: { number: index + 1 } });
    }
    if (seen.has(optionId)) throw goalErrors["goals.event_decision.duplicate_option"]("Duplicate decision option ID", { key: "goals.error.event-decision.duplicate-option", args: { number: index + 1 } });
    seen.add(optionId);
    return { option_id: optionId, label, impact };
  });
}
