import { randomUUID } from "node:crypto";
import type {
  CiteGoalDecisionInput,
  GoalAcceptanceReading,
  GoalEventAppliedDecisionView,
  GoalEventDecisionCommitment,
  GoalEventDecisionOption,
  GoalEventDecisionRequestResult,
  GoalEventDecisionResult,
  GoalEventScope,
  GoalEventTrustedDecisionRecord,
  GoalRecord,
  RecordGoalUserDecisionInput,
  RequestGoalDecisionInput,
} from "../contract/goals.js";
import { requestHash, type GoalsCommandContext } from "./command-support.js";
import { goalErrors } from "./errors.js";
import {
  compactChange,
  isEmptyChange,
  normalizeAgreementChange,
  requiredText,
  toWireChange,
  type GoalRequirementTerm,
} from "./event-facts-validation.js";
import {
  agreementChangeCommitmentCurrent,
  emptyScope,
  laterComparableDecision,
  reopenCompletion,
  resolveRecordedDecision,
  scopeIsSubset,
  scopedRequirementCommitmentsMatch,
  snapshotAgreementChangeCommitment,
  snapshotCommitment,
  type GoalEventStateCore,
  type GoalEventStateHost,
} from "./event-state-authorization.js";
import type { GoalEventStateRepository } from "./event-state-records.js";

export interface GoalEventEffectDeps {
  readonly context: GoalsCommandContext;
  readonly records: GoalEventStateRepository;
  readonly host: GoalEventStateHost;
  readonly core: GoalEventStateCore;
}

export function requestGoalDecision(
  { records, core }: GoalEventEffectDeps,
  input: RequestGoalDecisionInput,
): GoalEventDecisionRequestResult {
  const hash = requestHash({
    project_id: input.project_id,
    goal_id: input.goal_id,
    question: input.question,
    options: input.options,
    purpose: input.purpose,
    proposed_change: input.proposed_change ?? null,
    scope: input.scope ?? null,
  });
  return core.mutate(input, "request_goal_decision", hash, (goal, actorKind) => {
    const question = requiredText(input.question, "goals.event_decision.question_required", "Decision request lacks a question", { key: "goals.error.event-decision.question-required" });
    const options = normalizeOptions(input.options);
    const purpose = input.purpose;
    const currentOutcome = records.owner.latestAgreement(goal.goal_id)?.outcome || goal.outcome.trim();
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
    const scope = core.requireLocalScope(goal, requestedScope, input.acceptance);
    if (emptyScope(scope)) {
      throw goalErrors["goals.event_decision.scope_required"]("Decision request has no scope", { key: "goals.error.event-decision.scope-required" });
    }
    const requestId = `gdec-req-${randomUUID()}`;
    const event = core.insertSystem(goal, input.actor_id, actorKind, {
      operation: "decision_requested",
      request_id: requestId,
      question,
      options,
      scope,
      purpose,
      proposed_change: proposedChange,
    });
    records.decisions.insertDecisionRequest({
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

export function citeGoalDecision(
  deps: GoalEventEffectDeps,
  input: CiteGoalDecisionInput,
): GoalEventDecisionResult {
  const hash = requestHash({
    project_id: input.project_id,
    goal_id: input.goal_id,
    decision_id: input.decision_id,
    scope: input.scope ?? null,
  });
  return deps.core.mutate(input, "cite_goal_decision", hash, (goal, actorKind) => {
    const existing = deps.records.decisions.getAppliedDecision(goal.goal_id, input.decision_id)
      ?? deps.records.decisions.getAppliedDecisionByGovernanceId(goal.goal_id, input.decision_id);
    if (!existing) {
      throw goalErrors["goals.event_decision.not_found"]("Stored decision not found on goal", { key: "goals.error.event-decision.not-found" });
    }
    const requested = deps.core.requireLocalScope(goal, input.scope, input.acceptance);
    assertGoalDecisionReusable(deps, goal, existing, requested, input.acceptance);
    const scope = emptyScope(requested) ? existing.scope : requested;
    const event = deps.core.insertSystem(goal, input.actor_id, actorKind, {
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

export function recordTrustedGoalDecision(
  { context, records, host, core }: GoalEventEffectDeps,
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
  return context.repository.immediate(() => {
    const replay = context.replay<Omit<GoalEventDecisionResult, "replayed">>(
      input.project_id, input.authority.actor_id, "record_goal_user_decision", input.idempotency_key, hash,
    );
    if (replay) return { ...replay, replayed: true };
    const goal = core.requireOwnedWritable(input.project_id, input.goal_id);
    if (records.owner.workStatus(goal.goal_id) === "cancelled") {
      throw goalErrors["goals.event_closure.cancelled"]("Cannot record a decision on a cancelled goal", { key: "goals.error.event-closure.cancelled" });
    }
    const request = input.request_id
      ? records.decisions.getDecisionRequest(goal.goal_id, input.request_id)
      : null;
    if (input.request_id && !request) {
      throw goalErrors["goals.event_decision.request_not_found"]("Decision request not found on goal", { key: "goals.error.event-decision.request-not-found" });
    }
    const scope = core.requireLocalScope(goal, input.scope ?? request?.scope, input.acceptance);
    if (emptyScope(scope)) {
      throw goalErrors["goals.event_decision.scope_required"]("User decision has no scope", { key: "goals.error.event-decision.scope-required" });
    }
    const resolved = resolveRecordedDecision(input, request, scope);
    // What the decision commits to is read lazily: only a decision that names requirements, or completes, needs the platform's words.
    let terms: GoalRequirementTerm[] | null = null;
    const requirements = () => terms ??= host.requirementTerms(goal.goal_id, input.acceptance);
    const agreement = records.owner.latestAgreement(goal.goal_id);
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
      const existingRequest = records.decisions.getDecisionRequest(goal.goal_id, recorded.request_id);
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
    const configVersion = host.configVersion(goal.goal_id);
    const agreementVersion = agreement?.version ?? 0;
    const decisionId = `gdec-${randomUUID()}`;
    const event = core.insertSystem(goal, recorded.actor_id, "user", {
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
    records.decisions.insertAppliedDecision({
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
    if (recorded.request_id) records.decisions.markRequestDecided(recorded.request_id);
    if (records.owner.workStatus(goal.goal_id) === "completed") {
      const deniedComplete = resolved.effects.some((effect) => effect.kind === "deny_action" && effect.action === "complete");
      if (deniedComplete) {
        reopenCompletion(records, context, core, goal, recorded.actor_id, "user", resolved.scope.requirement_ids);
      }
    }
    const outcomeResult = {
      event_id: event.event_id,
      observed_event_cursor: event.journal_seq,
      recorded: true as const,
      decision: records.decisions.getAppliedDecision(goal.goal_id, decisionId)!,
    };
    context.remember(goal.project_id, input.authority.actor_id, "record_goal_user_decision", input.idempotency_key, hash, outcomeResult, event.received_at);
    return { ...outcomeResult, replayed: false };
  });
}

export function assertGoalDecisionReusable(
  { records, host }: Pick<GoalEventEffectDeps, "records" | "host">,
  goal: GoalRecord,
  decision: GoalEventAppliedDecisionView,
  requested: GoalEventScope,
  reading: GoalAcceptanceReading | undefined,
): void {
  if (emptyScope(decision.scope)) {
    throw goalErrors["goals.event_decision.scope_expanded"]("Cannot reuse an unscoped decision", { key: "goals.error.event-decision.scope-expanded" });
  }
  if (!emptyScope(requested) && !scopeIsSubset(requested, decision.scope)) {
    throw goalErrors["goals.event_decision.scope_expanded"]("Decision exceeds the original scope", { key: "goals.error.event-decision.scope-expanded" });
  }
  if (decision.scope.requirement_ids.length && !scopedRequirementCommitmentsMatch(decision, host.requirementTerms(goal.goal_id, reading))) {
    throw goalErrors["goals.event_decision.stale_commitment"]("Commitment changed since the decision", { key: "goals.error.event-decision.stale-commitment" });
  }
  const later = laterComparableDecision(records.decisions.listAppliedDecisions(goal.goal_id), decision);
  if (later) {
    throw goalErrors["goals.event_decision.superseded"]("Authorization superseded by a later decision", { key: "goals.error.event-decision.superseded" });
  }
}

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
