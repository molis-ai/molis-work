import { goalErrors } from "./errors.js";
import { type GoalEventAgreementResult, type GoalRecord, type SetGoalEventAgreementInput, GOAL_CONCERN_CITED_SUBJECT_LIMIT, type GoalAcceptanceReading, type ApplyGoalConcernInput, type GoalCitedSubject, type GoalEventAppliedDecisionView, type GoalEventConcernResult, type GoalEventConcernStatus, type GoalEventScope, type CiteGoalDecisionInput, type GoalEventStateApi, type GoalEventProgressResult, type GoalProgressArtifactSource, type GoalEventSystemPayload, type GoalEventTrustedDecisionRecord, type GoalEventWorkStateView, type GoalSystemWorkEventRecord, type RecordGoalProgressSummaryInput, type RecordGoalUserDecisionInput, type RequestGoalDecisionInput, type RecordGoalNoteInput, type ResumeGoalEventWorkInput, type SubmitGoalEventClosureInput } from "../contract/goals.js";
import { requestHash, GoalsCommandContext } from "./command-support.js";
import { agreementChangeEquals, compactChange, isEmptyChange, isProtectedAgreementChange, normalizeAgreementChange, toWireChange, type CanonicalAgreementChange } from "./event-facts-validation.js";
import { agreementChangeCommitmentCurrent, laterComparableDecision, decisionCoversConcern, decisionHasEffect, currentEffectiveDecisions } from "./event-state-authorization.js";
import type { GoalEventStateCore, GoalEventStateHost } from "./event-state-authorization.js";
import { GoalEventStateRepository } from "./event-state-records.js";
import { agreementView } from "./event-state-records.js";
import { randomUUID } from "node:crypto";
import { requiredText } from "./event-facts-validation.js";
import type { GoalEventFactsRepository } from "./event-facts-records.js";
import { emptyScope, scopeIsSubset, normalizeScope } from "./event-state-authorization.js";
import { parseGoalProgressSource } from "./event-system-payload.js";
import { GoalEventStateEffects } from "./event-state-effects.js";
import { type GoalEventStateWriteDeps, mutateGoalEventState, requireOwnedWritableGoal } from "./event-state-authorization.js";
import { insertGoalSystemEvent } from "./event-system-payload.js";

export function createGoalEventStateAgreement(context: GoalsCommandContext, records: GoalEventStateRepository, host: GoalEventStateHost, core: GoalEventStateCore) {
  function assertProtectedChangeAuthorized(goal: GoalRecord, input: SetGoalEventAgreementInput, actorKind: "user" | "runtime" | null, change: CanonicalAgreementChange, currentOutcome: string): void {
    if (actorKind === "user") return;
    const citedId = input.cited_decision_id?.trim();
    if (!citedId) {
      throw goalErrors["goals.event_agreement.unauthorized_change"]("Replacing an outcome requires authorization for this change", { key: "goals.error.event-agreement.unauthorized-change" });
    }
    const existing = records.decisions.getAppliedDecision(goal.goal_id, citedId)
      ?? records.decisions.getAppliedDecisionByGovernanceId(goal.goal_id, citedId);
    if (!existing) {
      throw goalErrors["goals.event_decision.not_found"]("Stored decision not found on goal", { key: "goals.error.event-decision.not-found" });
    }
    if (!existing.effects.some((effect) => effect.kind === "authorize_agreement_change") || !existing.authorized_change) {
      throw goalErrors["goals.event_agreement.unauthorized_change"]("Decision does not authorize this agreement change", { key: "goals.error.event-agreement.unauthorized-change" });
    }
    if (!agreementChangeEquals(existing.authorized_change, change)) {
      throw goalErrors["goals.event_agreement.change_mismatch"]("Decision authorizes a different agreement change", { key: "goals.error.event-agreement.change-mismatch" });
    }
    if (!agreementChangeCommitmentCurrent(existing.commitment, currentOutcome)) {
      throw goalErrors["goals.event_decision.stale_commitment"]("Agreement or affected requirements changed since approval", { key: "goals.error.event-decision.stale-commitment" });
    }
    const later = laterComparableDecision(records.decisions.listAppliedDecisions(goal.goal_id), existing);
    if (later) {
      throw goalErrors["goals.event_decision.superseded"]("Authorization superseded by a later decision", { key: "goals.error.event-decision.superseded" });
    }
  }
  return {
    setAgreement(input: SetGoalEventAgreementInput): GoalEventAgreementResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      expected_config_version: input.expected_config_version,
      expected_agreement_version: input.expected_agreement_version,
      outcome: input.outcome ?? null,
      cited_decision_id: input.cited_decision_id ?? null,
    });
    return core.mutate(input, "set_goal_event_agreement", hash, (goal, actorKind) => {
      // D6: version fields are optional observation baselines only; local agreement saves use LWW and return previous_agreement for undo.
      const currentConfig = host.configVersion(goal.goal_id);
      const current = records.owner.latestAgreement(goal.goal_id);
      const requirementCount = host.requirementLinks(goal.goal_id).length;
      const previousAgreement = agreementView(current, requirementCount, goal.outcome);
      const currentOutcome = current?.outcome?.trim() || goal.outcome.trim();
      const change = compactChange(normalizeAgreementChange(input.outcome != null ? { outcome: input.outcome } : {}), currentOutcome);
      if (isEmptyChange(change, currentOutcome)) {
        throw goalErrors["goals.event_agreement.no_changes"]("Agreement change has no new outcome", { key: "goals.error.event-agreement.no-changes" });
      }
      if (isProtectedAgreementChange(change, currentOutcome)) {
        assertProtectedChangeAuthorized(goal, input, actorKind, change, currentOutcome);
      }
      const nextOutcome = change.outcome ?? currentOutcome;
      const nextVersion = (current?.version ?? 0) + 1;
      const event = core.insertSystem(goal, input.actor_id, actorKind, {
        operation: "agreement_set",
        outcome: nextOutcome,
        version: nextVersion,
        config_version: currentConfig,
        change: toWireChange(change),
      });
      records.owner.insertAgreement({
        projectId: goal.project_id,
        goalId: goal.goal_id,
        version: nextVersion,
        outcome: nextOutcome,
        actorId: input.actor_id,
        at: event.received_at,
        eventId: event.event_id,
      });
      if (nextOutcome) {
        context.repository.db.prepare("UPDATE goals SET outcome = ?, updated_at = ? WHERE goal_id = ?")
          .run(nextOutcome, event.received_at, goal.goal_id);
      }
      // A completed Goal stays completed: its requirements did not change with the outcome; the requirement column says the outcome
      // changed after the acceptance (§10.9 question 3).
      const refreshed = context.requireGoal(goal.project_id, goal.goal_id);
      return {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
        agreement: agreementView(
          records.owner.latestAgreement(goal.goal_id),
          requirementCount,
          refreshed.outcome,
        ),
        previous_agreement: previousAgreement,
      };
    });
  },
  };
}
export type GoalEventStateAgreement = ReturnType<typeof createGoalEventStateAgreement>;

export function createGoalEventConcerns(facts: GoalEventFactsRepository, records: GoalEventStateRepository, core: GoalEventStateCore, reuseDecision: (goal: GoalRecord, decision: GoalEventAppliedDecisionView, reading: GoalAcceptanceReading | undefined) => void) {
  function openConcern(goal: GoalRecord, input: ApplyGoalConcernInput, actorKind: "user" | "runtime" | null): Omit<GoalEventConcernResult, "replayed"> {
    const title = requiredText(input.title, "goals.event_concern.title_required", "Missing concern title", { key: "goals.error.event-concern.title-required" });
    const statement = requiredText(input.statement, "goals.event_concern.statement_required", "Missing concern statement", { key: "goals.error.event-concern.statement-required" });
    const scope = core.requireLocalScope(goal, input.scope, input.acceptance);
    if (emptyScope(scope)) {
      throw goalErrors["goals.event_concern.scope_required"]("Concern has no affected requirements, events or action", { key: "goals.error.event-concern.scope-required" });
    }
    const citedSubjects = citedSubjectsOf(input.cited_subjects);
    const concernId = `gcon-${randomUUID()}`;
    const event = core.insertSystem(goal, input.actor_id, actorKind, {
      operation: "concern_opened",
      concern_id: concernId,
      title,
      statement,
      scope,
      blocks_closure: input.blocks_closure === true,
      cited_subjects: citedSubjects,
    });
    records.concerns.insertConcern({
      concernId,
      projectId: goal.project_id,
      goalId: goal.goal_id,
      eventId: event.event_id,
      title,
      statement,
      scope,
      blocksClosure: input.blocks_closure === true,
      citedSubjects,
      at: event.received_at,
    });
    return {
      event_id: event.event_id,
      observed_event_cursor: event.journal_seq,
      recorded: true as const,
      concern: records.concerns.getConcern(goal.goal_id, concernId)!,
    };
  }
  function concludeConcern(goal: GoalRecord, input: ApplyGoalConcernInput, actorKind: "user" | "runtime" | null): Omit<GoalEventConcernResult, "replayed"> {
    const concernId = requiredText(input.concern_id, "goals.event_concern.id_required", "Missing concern ID", { key: "goals.error.event-concern.id-required" });
    const concern = records.concerns.getConcern(goal.goal_id, concernId);
    if (!concern) throw goalErrors["goals.event_concern.not_found"]("Concern not found on goal", { key: "goals.error.event-concern.not-found" });
    // The reason is optional (BP goals concern reason optional); the cited sources below are still checked.
    const reason = input.reason?.trim() ?? "";
    const status: GoalEventConcernStatus = input.action === "resolve"
      ? "resolved"
      : input.action === "accept"
        ? "accepted"
        : "overturned";
    const citedDecisionId = input.cited_decision_id?.trim() || null;
    const supporting = unique(input.supporting_event_ids ?? []);
    assertCitedSources(goal, concern, status, supporting, citedDecisionId, input.acceptance, actorKind);
    const operation = status === "resolved" ? "concern_resolved" : status === "accepted" ? "concern_accepted" : "concern_overturned";
    const event = core.insertSystem(goal, input.actor_id, actorKind, {
      operation,
      concern_id: concernId,
      status,
      reason,
      supporting_event_ids: supporting,
      cited_decision_id: citedDecisionId,
      previous_status: concern.status,
    });
    records.concerns.updateConcern({
      concernId,
      status,
      previousStatus: concern.status,
      reason,
      resolutionEventId: event.event_id,
      citedDecisionId,
      at: event.received_at,
    });
    return {
      event_id: event.event_id,
      observed_event_cursor: event.journal_seq,
      recorded: true as const,
      concern: records.concerns.getConcern(goal.goal_id, concernId)!,
    };
  }
  function assertCitedSources(goal: GoalRecord, concern: { concern_id: string; event_id: string; scope: GoalEventScope }, status: GoalEventConcernStatus, supporting: string[], citedDecisionId: string | null, reading: GoalAcceptanceReading | undefined, actorKind: "user" | "runtime" | null): void {
    const cited = citedDecisionId
      ? records.decisions.getAppliedDecision(goal.goal_id, citedDecisionId)
        ?? records.decisions.getAppliedDecisionByGovernanceId(goal.goal_id, citedDecisionId)
      : null;
    if (citedDecisionId && !cited) {
      throw goalErrors["goals.event_decision.not_found"]("Decision not found on goal", { key: "goals.error.event-decision.not-found" });
    }
    if (cited && emptyScope(cited.scope)) {
      throw goalErrors["goals.event_decision.scope_expanded"]("An unscoped decision cannot grant authority", { key: "goals.error.event-decision.scope-expanded" });
    }
    if (status === "accepted") {
      if (!cited) {
        throw goalErrors["goals.event_concern.accept_requires_user_decision"]("Risk acceptance requires a user decision", { key: "goals.error.event-concern.accept-requires-user-decision" });
      }
      if (!decisionHasEffect(cited, "accept_concerns") || !decisionCoversConcern(cited, concern)) {
        throw goalErrors["goals.event_concern.accept_requires_user_decision"]("Decision does not accept this concern", { key: "goals.error.event-concern.accept-requires-user-decision" });
      }
      reuseDecision(goal, cited, reading);
      return;
    }
    const opened = facts.workEvents.getWorkEvent(goal.goal_id, concern.event_id);
    if (cited) {
      if (!decisionCoversConcern(cited, concern) && !scopeIsSubset(concern.scope, cited.scope)) {
        throw goalErrors["goals.event_decision.scope_expanded"]("Concern is outside the decision scope", { key: "goals.error.event-decision.scope-expanded" });
      }
      if (
        decisionHasEffect(cited, "reject_concerns")
        || decisionHasEffect(cited, "deny_action")
      ) {
        throw goalErrors["goals.event_decision.invalid_effect"]("A rejection cannot resolve or overturn a concern", { key: "goals.error.event-decision.invalid-effect" });
      }
      reuseDecision(goal, cited, reading);
      const citedEventId = records.decisions.getAppliedDecisionEventId(goal.goal_id, cited.decision_id);
      const citedEvent = citedEventId ? facts.workEvents.getWorkEvent(goal.goal_id, citedEventId) : null;
      if (opened && (!citedEvent || citedEvent.journal_seq <= opened.journal_seq)) {
        throw goalErrors["goals.event_concern.evidence_not_subsequent"]("Decision must follow the concern", { key: "goals.error.event-concern.evidence-not-subsequent" });
      }
    } else if (supporting.length === 0 && actorKind !== "user") {
      throw goalErrors["goals.event_concern.evidence_required"]("Concern resolution lacks evidence or a decision", { key: "goals.error.event-concern.evidence-required" });
    }
    for (const eventId of supporting) {
      const event = facts.workEvents.getWorkEvent(goal.goal_id, eventId);
      if (!event) throw goalErrors["goals.event_concern.cross_goal_reference"]("Referenced event does not belong to goal", { key: "goals.error.event-concern.cross-goal-reference" });
      if (opened && event.journal_seq <= opened.journal_seq) {
        throw goalErrors["goals.event_concern.evidence_not_subsequent"]("Evidence must follow the concern", { key: "goals.error.event-concern.evidence-not-subsequent" });
      }
    }
  }
  return {
    applyConcern(input: ApplyGoalConcernInput): GoalEventConcernResult {
    const action = input.action;
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      action,
      concern_id: input.concern_id ?? null,
      title: input.title ?? null,
      statement: input.statement ?? null,
      scope: input.scope ?? null,
      blocks_closure: input.blocks_closure ?? null,
      reason: input.reason ?? null,
      supporting_event_ids: input.supporting_event_ids ?? [],
      cited_decision_id: input.cited_decision_id ?? null,
      cited_subjects: input.cited_subjects ?? [],
    });
    return core.mutate(input, "apply_goal_concern", hash, (goal, actorKind) => {
      if (action === "open") return openConcern(goal, { ...input, action }, actorKind);
      return concludeConcern(goal, { ...input, action }, actorKind);
    });
  },
  };
}
export type GoalEventConcerns = ReturnType<typeof createGoalEventConcerns>;

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * The objects a new concern cites, as their owners name them; Goals checks only the shape and reads none of them. A concern that
 * resolves, accepts or overturns cites nothing new: its sources are events and decisions, not objects.
 */
function citedSubjectsOf(subjects: readonly GoalCitedSubject[] | undefined): GoalCitedSubject[] {
  const cited: GoalCitedSubject[] = [];
  for (const subject of subjects ?? []) {
    const kind = subject.kind?.trim(), id = subject.id?.trim();
    if (!kind || !id) throw goalErrors["goals.event_concern.cited_subject_invalid"]("Cited subject lacks a kind or ID", { key: "common.error.invalid" });
    if (!cited.some((other) => other.kind === kind && other.id === id)) cited.push({ kind, id });
  }
  if (cited.length > GOAL_CONCERN_CITED_SUBJECT_LIMIT) {
    throw goalErrors["goals.event_concern.cited_subject_invalid"]("Too many subjects cited for a concern", { key: "goals.error.event-concern.cited-subject-invalid", args: { limit: GOAL_CONCERN_CITED_SUBJECT_LIMIT } });
  }
  return cited;
}

export type { GoalEventStateCore, GoalEventStateHost } from "./event-state-authorization.js";

export class GoalEventState implements GoalEventStateApi {
  private readonly effects: GoalEventStateEffects;
  private readonly concerns: GoalEventConcerns;
  private readonly agreement: GoalEventStateAgreement;
  private readonly writes: GoalEventStateWriteDeps;

  constructor(
    private readonly context: GoalsCommandContext,
    private readonly facts: GoalEventFactsRepository,
    private readonly records: GoalEventStateRepository,
    private readonly host: GoalEventStateHost,
  ) {
    this.writes = { context, records, host };
    const core: GoalEventStateCore = {
      mutate: (input, operation, hash, write) => mutateGoalEventState(this.writes, input, operation, hash, write),
      insertSystem: this.insertSystem.bind(this),
      requireOwnedWritable: (projectId, goalId) => requireOwnedWritableGoal(this.writes, projectId, goalId),
      requireLocalScope: this.requireLocalScope.bind(this),
    };
    this.effects = new GoalEventStateEffects(context, records, host, core);
    this.concerns = createGoalEventConcerns(facts, records, core, (goal, cited, reading) => {
      this.effects.assertReusable(goal, cited, cited.scope, reading);
    });
    this.agreement = createGoalEventStateAgreement(context, records, host, core);
  }

  isEventStateOwner(goalId: string): boolean {
    return this.records.owner.isOwner(goalId);
  }

  readWorkStatus(projectId: string, goalId: string): GoalEventWorkStateView["work_status"] {
    this.context.requireGoal(projectId, goalId);
    return this.records.owner.workStatus(goalId);
  }

  readWorkState(projectId: string, goalId: string): GoalEventWorkStateView {
    const goal = this.context.requireGoal(projectId, goalId);
    const progress = this.records.outcomes.latestProgress(goalId);
    const progressEvent = progress ? this.facts.workEvents.getWorkEvent(goalId, progress.event_id) : null;
    const progressPayload = progressEvent?.payload as GoalEventSystemPayload | undefined;
    const source = progressPayload?.operation === "progress_summary" ? parseGoalProgressSource(progressPayload.source) : undefined;
    const laterCursor = progress
      ? this.facts.workEvents.maxGoalCursor(goalId, progress.event_id)
      : this.facts.workEvents.maxGoalCursor(goalId);
    const applied = this.records.decisions.listAppliedDecisions(goalId);
    return {
      owner: this.records.owner.readOwner(goalId),
      work_status: this.records.owner.workStatus(goalId),
      agreement: agreementView(this.records.owner.latestAgreement(goalId), this.host.requirementLinks(goalId).length, goal.outcome),
      progress_summary: progress
        ? {
            ...progress,
            ...(source ? { source } : {}),
            stale: laterCursor > progress.based_on_cursor,
            stale_because_cursor: laterCursor > progress.based_on_cursor ? laterCursor : null,
          }
        : null,
      concerns: this.records.concerns.listConcerns(goalId),
      pending_decisions: this.records.decisions.listDecisionRequests(goalId).filter((item) => item.status === "pending"),
      applied_decisions: applied,
      current_decisions: currentEffectiveDecisions(applied),
      closure: this.records.outcomes.latestClosure(goalId),
    };
  }

  adoptOwner(input: {
    project_id: string;
    goal_id: string;
    actor_id: string;
    source: "intent" | "configuration" | "continue";
    outcome?: string;
  }): void {
    const at = this.context.now().toISOString();
    this.records.owner.adoptOwner({
      projectId: input.project_id,
      goalId: input.goal_id,
      actorId: input.actor_id,
      source: input.source,
      at,
    });
    const outcome = input.outcome?.trim();
    if (outcome && !this.records.owner.latestAgreement(input.goal_id)) {
      this.records.owner.insertAgreement({
        projectId: input.project_id,
        goalId: input.goal_id,
        version: 1,
        outcome,
        actorId: input.actor_id,
        at,
        eventId: "",
      });
    }
  }

  writeProgress(
    goal: GoalRecord,
    actorId: string,
    actorKind: "user" | "runtime" | null,
    input: { summary: string; based_on_cursor: number; next_step: string | null; next_actor: string | null; source?: GoalProgressArtifactSource },
  ): Omit<GoalEventProgressResult, "replayed"> {
    const event = this.insertSystem(goal, actorId, actorKind, {
      operation: "progress_summary",
      ...(input.source ? { source: input.source } : {}),
      summary: input.summary,
      based_on_cursor: input.based_on_cursor,
      next_step: input.next_step,
      next_actor: input.next_actor,
    });
    const summaryId = `gsum-${randomUUID()}`;
    this.records.outcomes.insertProgress({
      summaryId,
      projectId: goal.project_id,
      goalId: goal.goal_id,
      eventId: event.event_id,
      summary: input.summary,
      basedOnCursor: input.based_on_cursor,
      nextStep: input.next_step,
      nextActor: input.next_actor,
      actorId,
      at: event.received_at,
    });
    const latest = this.facts.workEvents.maxGoalCursor(goal.goal_id, event.event_id);
    return {
      event_id: event.event_id,
      observed_event_cursor: event.journal_seq,
      recorded: true as const,
      progress_summary: {
        ...(input.source ? { source: input.source } : {}),
        summary_id: summaryId,
        event_id: event.event_id,
        summary: input.summary,
        based_on_cursor: input.based_on_cursor,
        next_step: input.next_step,
        next_actor: input.next_actor,
        recorded_at: event.received_at,
        actor_id: actorId,
        stale: latest > input.based_on_cursor,
        stale_because_cursor: latest > input.based_on_cursor ? latest : null,
      },
    };
  }

  readProgressReceipt(projectId: string, goalId: string, actorId: string, key: string): GoalEventProgressResult | null {
    this.context.requireGoal(projectId, goalId);
    const receipt = this.context.repository.getIdempotency(projectId, actorId, "record_goal_progress", key);
    const result = receipt?.outcome as GoalEventProgressResult | undefined;
    if (!result || !this.facts.workEvents.getWorkEvent(goalId, result.event_id)) return null;
    return { ...result, replayed: true };
  }

  recordProgress(input: RecordGoalProgressSummaryInput): GoalEventProgressResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      based_on_cursor: input.based_on_cursor,
      summary: input.summary,
      next_step: input.next_step ?? null,
      next_actor: input.next_actor ?? null,
      ...(input.source ? { source: input.source } : {}),
    });
    return mutateGoalEventState(this.writes, input, "record_goal_progress", hash, (goal, actorKind) => {
      const summary = requiredText(input.summary, "goals.event_progress.summary_required", "Progress summary is empty", { key: "goals.error.event-progress.summary-required" });
      const maxCursor = this.facts.workEvents.maxGoalCursor(goal.goal_id);
      if (input.source && !parseGoalProgressSource(input.source)) {
        throw goalErrors["goals.event_progress.invalid_source"]("Progress source lacks a fixed version or read target", { key: "goals.error.event-progress.invalid-source" });
      }
      if (input.based_on_cursor > maxCursor) {
        throw goalErrors["goals.event_progress.future_cursor"]("Progress cursor is in the future", { key: "goals.error.event-progress.future-cursor" });
      }
      if (!this.facts.workEvents.hasGoalCursor(goal.goal_id, input.based_on_cursor)) {
        throw goalErrors["goals.event_progress.cursor_not_on_goal"]("Progress cursor belongs to another goal", { key: "goals.error.event-progress.cursor-not-on-goal" });
      }
      return {
        ...this.writeProgress(goal, input.actor_id, actorKind, {
          summary,
          ...(input.source ? { source: structuredClone(input.source) } : {}),
          based_on_cursor: input.based_on_cursor,
          next_step: input.next_step?.trim() || null,
          next_actor: input.next_actor?.trim() || null,
        }),
        previous_cursor: maxCursor,
      };
    });
  }

  applyConcern(input: ApplyGoalConcernInput) {
    return this.concerns.applyConcern(input);
  }

  requestDecision(input: RequestGoalDecisionInput) {
    return this.effects.requestDecision(input);
  }

  citeDecision(input: CiteGoalDecisionInput) {
    return this.effects.citeDecision(input);
  }

  recordTrustedDecision(
    input: RecordGoalUserDecisionInput,
    persistGovernance: (normalized: RecordGoalUserDecisionInput) => GoalEventTrustedDecisionRecord,
  ) {
    return this.effects.recordTrustedDecision(input, persistGovernance);
  }

  setAgreement(input: SetGoalEventAgreementInput) {
    return this.agreement.setAgreement(input);
  }

  submitClosure(input: SubmitGoalEventClosureInput) {
    return this.effects.submitClosure(input);
  }

  resumeWork(input: ResumeGoalEventWorkInput) {
    return this.effects.resumeWork(input);
  }

  recordNote(input: RecordGoalNoteInput) {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      body: input.body,
    });
    return mutateGoalEventState(this.writes, input, "record_goal_note", hash, (goal, actorKind) => {
      const body = requiredText(input.body, "goals.event_note.body_required", "Goal note is empty", { key: "goals.error.event-note.body-required" });
      // The heading is the whole note (decision 91); a list shortens it only in display.
      const event = this.insertSystem(goal, input.actor_id, actorKind, {
        operation: "observation_note",
        body,
      });
      return {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
      };
    });
  }

  private requireLocalScope(goal: GoalRecord, raw: Partial<GoalEventScope> | undefined, reading: GoalAcceptanceReading | undefined): GoalEventScope {
    const scope = normalizeScope(raw);
    for (const eventId of scope.event_ids) {
      if (!this.facts.workEvents.getWorkEvent(goal.goal_id, eventId)) {
        throw goalErrors["goals.event_concern.cross_goal_reference"]("Referenced event does not belong to goal", { key: "goals.error.event-concern.cross-goal-reference" });
      }
    }
    // A scope names the Goal's requirements as the platform lists them (the ones Goals hung and the ones the person added in the
    // requirement column); naming one with no reading is refused, as nothing could tell it is this Goal's.
    const known = new Set(scope.requirement_ids.length ? this.host.requirementTerms(goal.goal_id, reading).map((item) => item.requirement_id) : []);
    for (const requirementId of scope.requirement_ids) {
      if (!known.has(requirementId)) {
        throw goalErrors["goals.event_report.cross_goal_reference"]("Requirement belongs to another goal", { key: "goals.error.event-config.cross-goal-requirement" });
      }
    }
    for (const concernId of scope.concern_ids) {
      if (!this.records.concerns.getConcern(goal.goal_id, concernId)) {
        throw goalErrors["goals.event_concern.cross_goal_reference"]("Concern belongs to another goal", { key: "goals.error.event-concern.cross-goal-reference" });
      }
    }
    return scope;
  }

  insertSystem(
    goal: GoalRecord,
    actorId: string,
    actorKind: "user" | "runtime" | null,
    payload: GoalEventSystemPayload,
  ): GoalSystemWorkEventRecord {
    return insertGoalSystemEvent(this.context, this.facts, goal, actorId, actorKind, payload);
  }
}
