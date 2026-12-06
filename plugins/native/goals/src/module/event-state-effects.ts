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
  requiredDecisionPurpose,
  requiredVersion,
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
      const question = requiredText(input.question, "goals.event_decision.question_required", "决定请求需要具体问题");
      const options = normalizeOptions(input.options);
      const purpose = requiredDecisionPurpose(input.purpose);
      const currentOutcome = this.records.owner.latestAgreement(goal.goal_id)?.outcome || goal.outcome.trim();
      let proposedChange = input.proposed_change ? toWireChange(compactChange(normalizeAgreementChange(input.proposed_change), currentOutcome)) : null;
      let commitment: GoalEventDecisionCommitment | null = null;
      if (purpose === "agreement_change") {
        if (!proposedChange) {
          throw goalErrors["goals.event_decision.missing_proposed_change"]("约定变更请求必须带上可审阅的具体变化");
        }
        const canonical = compactChange(normalizeAgreementChange(proposedChange), currentOutcome);
        if (isEmptyChange(canonical, currentOutcome)) {
          throw goalErrors["goals.event_agreement.no_changes"]("需要写出新的结果说明；要求在平台的要求栏里改");
        }
        proposedChange = toWireChange(canonical);
        commitment = snapshotAgreementChangeCommitment(currentOutcome);
      } else if (input.proposed_change) {
        throw goalErrors["goals.event_decision.unexpected_proposed_change"]("只有约定变更请求才能附带具体变化");
      }
      const requestedScope = input.scope ?? (purpose === "agreement_change" ? { action: "set_agreement" } : undefined);
      const scope = this.core.requireLocalScope(goal, requestedScope, input.acceptance);
      if (emptyScope(scope)) {
        throw goalErrors["goals.event_decision.scope_required"]("决定请求需要明确的作用范围");
      }
      const requestId = `gdec-req-${randomUUID()}`;
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, `请求决定：${question}`, {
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
        throw goalErrors["goals.event_decision.not_found"]("只能引用当前 Goal 已持久化的可信决定");
      }
      const requested = this.core.requireLocalScope(goal, input.scope, input.acceptance);
      this.assertReusable(goal, existing, requested, input.acceptance);
      const scope = emptyScope(requested) ? existing.scope : requested;
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, "复用已有决定", {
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
        throw goalErrors["goals.event_closure.cancelled"]("已取消的 Goal 需要显式继续后才能记录新的用户决定");
      }
      const request = input.request_id
        ? this.records.decisions.getDecisionRequest(goal.goal_id, input.request_id)
        : null;
      if (input.request_id && !request) {
        throw goalErrors["goals.event_decision.request_not_found"]("决定请求不存在或不属于当前 Goal");
      }
      const scope = this.core.requireLocalScope(goal, input.scope ?? request?.scope, input.acceptance);
      if (emptyScope(scope)) {
        throw goalErrors["goals.event_decision.scope_required"]("可信决定需要明确的作用范围，空范围不能扩大权限");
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
          throw goalErrors["goals.event_decision.stale_commitment"]("原约定或受影响要求已经变化，不能批准这份过期请求");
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
        throw goalErrors["goals.event_decision.cross_goal_reference"]("可信决定不属于当前 Goal");
      }
      if (recorded.request_id) {
        const existingRequest = this.records.decisions.getDecisionRequest(goal.goal_id, recorded.request_id);
        if (!existingRequest) throw goalErrors["goals.event_decision.request_not_found"]("决定请求不存在或不属于当前 Goal");
        if (recorded.selected_option_id && !existingRequest.options.some((option) => option.option_id === recorded.selected_option_id)) {
          throw goalErrors["goals.event_decision.option_not_found"]("所选选项不在该决定请求中");
        }
      }
      const conclusion = requiredText(recorded.conclusion, "goals.event_decision.conclusion_required", "用户决定需要结论");
      const commitment = request?.purpose === "agreement_change" && request.commitment
        ? request.commitment
        : resolved.authorized_change
          ? snapshotAgreementChangeCommitment(outcome)
          : snapshotCommitment(requirements(), outcome, resolved.scope);
      const configVersion = this.host.configVersion(goal.goal_id);
      const agreementVersion = agreement?.version ?? 0;
      const decisionId = `gdec-${randomUUID()}`;
      const event = this.core.insertSystem(goal, recorded.actor_id, "user", "记录用户决定", {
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
          reopenCompletion(this.records, this.context, this.core, goal, recorded.actor_id, "user", resolved.scope.requirement_ids, "后续用户拒绝使当前完成不再成立");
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
      // Both versions are optional (BP goals closure versions optional): given, a stale one is refused; left out, the later write wins.
      const configVersion = this.host.configVersion(goal.goal_id);
      const expectedConfig = input.expected_config_version == null ? configVersion : requiredVersion(
        input.expected_config_version,
        "goals.event_closure.expected_config_version_required",
        "收尾的 expected_config_version 必须是非负整数",
      );
      const expectedAgreement = input.expected_agreement_version == null
        ? this.records.owner.latestAgreement(goal.goal_id)?.version ?? 0
        : requiredVersion(
          input.expected_agreement_version,
          "goals.event_closure.expected_agreement_version_required",
          "收尾的 expected_agreement_version 必须是非负整数",
        );
      this.core.assertConfigVersion(goal, expectedConfig);
      this.core.assertAgreementVersion(goal, expectedAgreement, "goals.event_closure.stale_version");
      const agreementVersion = expectedAgreement;
      const status = this.records.owner.workStatus(goal.goal_id);
      if (status === "cancelled") {
        throw goalErrors["goals.event_closure.cancelled"]("已取消的 Goal 需要显式继续后才能再收尾");
      }
      // The reason is optional (BP goals closure reason optional).
      const reason = input.reason?.trim() ?? "";
      const actorKind = this.host.actorKind(input.actor_kind);
      const result = input.result?.trim() || null;
      if (kind === "cancel") {
        if (status === "completed") {
          this.records.outcomes.supersedeAppliedClosures(goal.goal_id, "用户取消使已完成效果不再成立");
        }
        const closureId = `gclo-${randomUUID()}`;
        const event = this.core.insertSystem(goal, input.actor_id, actorKind, "取消当前 Goal", {
          operation: "closure_submitted",
          kind: "cancel",
          result,
          reason,
          completion_applied: false,
          unmet_reasons: [],
          expected_config_version: expectedConfig,
          expected_agreement_version: agreementVersion,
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
          expectedAgreementVersion: agreementVersion,
          configVersion,
          agreementVersion,
          unmetReasons: [],
          acceptanceRound: null,
          at: event.received_at,
        });
        syncClosedState(this.records, goal, "cancelled", event.received_at);
        const outcome = this.closureOutcome(goal, event.event_id, event.journal_seq);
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
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, applied ? "显式完成当前 Goal" : "记录完成报告但未生效", {
        operation: "closure_submitted",
        kind: "complete",
        result,
        reason,
        completion_applied: applied,
        unmet_reasons: unmet,
        expected_config_version: expectedConfig,
        expected_agreement_version: agreementVersion,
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
        expectedAgreementVersion: agreementVersion,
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
      const outcome = this.closureOutcome(goal, event.event_id, event.journal_seq);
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
        throw goalErrors["goals.event_resume.already_open"]("当前已在进行，无须重开");
      }
      if (previous !== "completed" && previous !== "cancelled") {
        throw goalErrors["goals.event_resume.not_resumable"]("只有已完成或已取消的 Goal 才能显式继续");
      }
      if (previous === "completed") {
        this.records.outcomes.supersedeAppliedClosures(goal.goal_id, reason);
      }
      const event = previous === "completed"
        ? this.core.insertSystem(goal, input.actor_id, actorKind, "明确继续已完成目标，开启新一轮工作", {
          operation: "completion_reopened",
          requirement_ids: [],
          reason,
          previous_work_status: previous,
        })
        : this.core.insertSystem(goal, input.actor_id, actorKind, "显式继续已取消的 Goal", {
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
      throw goalErrors["goals.event_decision.scope_expanded"]("空范围的决定不能被复用");
    }
    if (!emptyScope(requested) && !scopeIsSubset(requested, decision.scope)) {
      throw goalErrors["goals.event_decision.scope_expanded"]("不能把已有决定扩大到原范围之外");
    }
    if (decision.scope.requirement_ids.length && !scopedRequirementCommitmentsMatch(decision, this.host.requirementTerms(goal.goal_id, reading))) {
      throw goalErrors["goals.event_decision.stale_commitment"]("承诺已经变化，不能把旧决定静默套用到新约定");
    }
    const later = laterComparableDecision(this.records.decisions.listAppliedDecisions(goal.goal_id), decision);
    if (later) {
      throw goalErrors["goals.event_decision.superseded"]("已有更新的决定覆盖了这个授权，不能把旧决定当作当前有效结果");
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
  options: GoalEventDecisionOption[] | undefined,
): GoalEventDecisionOption[] {
  if (!Array.isArray(options) || options.length < 2) {
    throw goalErrors["goals.event_decision.invalid_options"]("决定请求至少需要两个可区分选项和影响");
  }
  const seen = new Set<string>();
  return options.map((option, index) => {
    const optionId = option.option_id?.trim();
    const label = option.label?.trim();
    const impact = option.impact?.trim();
    if (!optionId || !label || !impact) {
      throw goalErrors["goals.event_decision.invalid_options"](`第 ${index + 1} 个选项需要 option_id、label 和 impact`);
    }
    if (seen.has(optionId)) throw goalErrors["goals.event_decision.duplicate_option"](`选项重复: ${optionId}`);
    seen.add(optionId);
    return { option_id: optionId, label, impact };
  });
}
