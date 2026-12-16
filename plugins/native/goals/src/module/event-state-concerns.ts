import { goalErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import { GOAL_CONCERN_CITED_SUBJECT_LIMIT } from "../contract/goals.js";
import type {
  GoalAcceptanceReading,
  ApplyGoalConcernInput,
  GoalCitedSubject,
  GoalEventAppliedDecisionView,
  GoalEventConcernResult,
  GoalEventConcernStatus,
  GoalEventScope,
  GoalRecord,
} from "../contract/goals.js";
import { requestHash } from "./command-support.js";
import { requiredText } from "./event-facts-validation.js";
import type { GoalEventFactsRepository } from "./event-facts-repository.js";
import {
  decisionCoversConcern,
  decisionHasEffect,
} from "./event-state-authorization.js";
import type { GoalEventStateCore } from "./event-state-host.js";
import type { GoalEventStateRepository } from "./event-state-repository.js";
import { emptyScope, scopeIsSubset } from "./event-state-scope.js";

export class GoalEventConcerns {
  constructor(
    private readonly facts: GoalEventFactsRepository,
    private readonly records: GoalEventStateRepository,
    private readonly core: GoalEventStateCore,
    private readonly reuseDecision: (goal: GoalRecord, decision: GoalEventAppliedDecisionView, reading: GoalAcceptanceReading | undefined) => void,
  ) {}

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
    return this.core.mutate(input, "apply_goal_concern", hash, (goal, actorKind) => {
      if (action === "open") return this.openConcern(goal, { ...input, action }, actorKind);
      return this.concludeConcern(goal, { ...input, action }, actorKind);
    });
  }

  private openConcern(
    goal: GoalRecord,
    input: ApplyGoalConcernInput,
    actorKind: "user" | "runtime" | null,
  ): Omit<GoalEventConcernResult, "replayed"> {
    const title = requiredText(input.title, "goals.event_concern.title_required", "Missing concern title", { key: "goals.error.event-concern.title-required" });
    const statement = requiredText(input.statement, "goals.event_concern.statement_required", "Missing concern statement", { key: "goals.error.event-concern.statement-required" });
    const scope = this.core.requireLocalScope(goal, input.scope, input.acceptance);
    if (emptyScope(scope)) {
      throw goalErrors["goals.event_concern.scope_required"]("Concern has no affected requirements, events or action", { key: "goals.error.event-concern.scope-required" });
    }
    const citedSubjects = citedSubjectsOf(input.cited_subjects);
    const concernId = `gcon-${randomUUID()}`;
    const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
      operation: "concern_opened",
      concern_id: concernId,
      title,
      statement,
      scope,
      blocks_closure: input.blocks_closure === true,
      cited_subjects: citedSubjects,
    });
    this.records.concerns.insertConcern({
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
      concern: this.records.concerns.getConcern(goal.goal_id, concernId)!,
    };
  }

  private concludeConcern(
    goal: GoalRecord,
    input: ApplyGoalConcernInput,
    actorKind: "user" | "runtime" | null,
  ): Omit<GoalEventConcernResult, "replayed"> {
    const concernId = requiredText(input.concern_id, "goals.event_concern.id_required", "Missing concern ID", { key: "goals.error.event-concern.id-required" });
    const concern = this.records.concerns.getConcern(goal.goal_id, concernId);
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
    this.assertCitedSources(goal, concern, status, supporting, citedDecisionId, input.acceptance, actorKind);
    const operation = status === "resolved" ? "concern_resolved" : status === "accepted" ? "concern_accepted" : "concern_overturned";
    const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
      operation,
      concern_id: concernId,
      status,
      reason,
      supporting_event_ids: supporting,
      cited_decision_id: citedDecisionId,
      previous_status: concern.status,
    });
    this.records.concerns.updateConcern({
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
      concern: this.records.concerns.getConcern(goal.goal_id, concernId)!,
    };
  }

  private assertCitedSources(
    goal: GoalRecord,
    concern: { concern_id: string; event_id: string; scope: GoalEventScope },
    status: GoalEventConcernStatus,
    supporting: string[],
    citedDecisionId: string | null,
    reading: GoalAcceptanceReading | undefined,
    actorKind: "user" | "runtime" | null,
  ): void {
    const cited = citedDecisionId
      ? this.records.decisions.getAppliedDecision(goal.goal_id, citedDecisionId)
        ?? this.records.decisions.getAppliedDecisionByGovernanceId(goal.goal_id, citedDecisionId)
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
      this.reuseDecision(goal, cited, reading);
      return;
    }
    const opened = this.facts.workEvents.getWorkEvent(goal.goal_id, concern.event_id);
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
      this.reuseDecision(goal, cited, reading);
      const citedEventId = this.records.decisions.getAppliedDecisionEventId(goal.goal_id, cited.decision_id);
      const citedEvent = citedEventId ? this.facts.workEvents.getWorkEvent(goal.goal_id, citedEventId) : null;
      if (opened && (!citedEvent || citedEvent.journal_seq <= opened.journal_seq)) {
        throw goalErrors["goals.event_concern.evidence_not_subsequent"]("Decision must follow the concern", { key: "goals.error.event-concern.evidence-not-subsequent" });
      }
    } else if (supporting.length === 0 && actorKind !== "user") {
      throw goalErrors["goals.event_concern.evidence_required"]("Concern resolution lacks evidence or a decision", { key: "goals.error.event-concern.evidence-required" });
    }
    for (const eventId of supporting) {
      const event = this.facts.workEvents.getWorkEvent(goal.goal_id, eventId);
      if (!event) throw goalErrors["goals.event_concern.cross_goal_reference"]("Referenced event does not belong to goal", { key: "goals.error.event-concern.cross-goal-reference" });
      if (opened && event.journal_seq <= opened.journal_seq) {
        throw goalErrors["goals.event_concern.evidence_not_subsequent"]("Evidence must follow the concern", { key: "goals.error.event-concern.evidence-not-subsequent" });
      }
    }
  }
}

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
