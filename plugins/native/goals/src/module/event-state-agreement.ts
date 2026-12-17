import { goalErrors } from "./errors.js";
import type {
  GoalEventAgreementResult,
  GoalRecord,
  SetGoalEventAgreementInput,
} from "../contract/goals.js";
import { requestHash, type GoalsCommandContext } from "./command-support.js";
import {
  agreementChangeEquals,
  compactChange,
  isEmptyChange,
  isProtectedAgreementChange,
  normalizeAgreementChange,
  toWireChange,
  type CanonicalAgreementChange,
} from "./event-agreement-change.js";
import {
  agreementChangeCommitmentCurrent,
  laterComparableDecision,
} from "./event-state-authorization.js";
import type { GoalEventStateCore, GoalEventStateHost } from "./event-state-host.js";
import type { GoalEventStateRepository } from "./event-state-repository.js";
import { agreementView } from "./event-state-owner-records.js";

export class GoalEventStateAgreement {
  constructor(
    private readonly context: GoalsCommandContext,
    private readonly records: GoalEventStateRepository,
    private readonly host: GoalEventStateHost,
    private readonly core: GoalEventStateCore,
  ) {}

  setAgreement(input: SetGoalEventAgreementInput): GoalEventAgreementResult {
    const hash = requestHash({
      project_id: input.project_id,
      goal_id: input.goal_id,
      expected_config_version: input.expected_config_version,
      expected_agreement_version: input.expected_agreement_version,
      outcome: input.outcome ?? null,
      cited_decision_id: input.cited_decision_id ?? null,
    });
    return this.core.mutate(input, "set_goal_event_agreement", hash, (goal, actorKind) => {
      // D6: version fields are optional observation baselines only; local agreement saves use LWW and return previous_agreement for undo.
      const currentConfig = this.host.configVersion(goal.goal_id);
      const current = this.records.owner.latestAgreement(goal.goal_id);
      const requirementCount = this.host.requirementLinks(goal.goal_id).length;
      const previousAgreement = agreementView(current, requirementCount, goal.outcome);
      const currentOutcome = current?.outcome?.trim() || goal.outcome.trim();
      const change = compactChange(normalizeAgreementChange(input.outcome != null ? { outcome: input.outcome } : {}), currentOutcome);
      if (isEmptyChange(change, currentOutcome)) {
        throw goalErrors["goals.event_agreement.no_changes"]("Agreement change has no new outcome", { key: "goals.error.event-agreement.no-changes" });
      }
      if (isProtectedAgreementChange(change, currentOutcome)) {
        this.assertProtectedChangeAuthorized(goal, input, actorKind, change, currentOutcome);
      }
      const nextOutcome = change.outcome ?? currentOutcome;
      const nextVersion = (current?.version ?? 0) + 1;
      const event = this.core.insertSystem(goal, input.actor_id, actorKind, {
        operation: "agreement_set",
        outcome: nextOutcome,
        version: nextVersion,
        config_version: currentConfig,
        change: toWireChange(change),
      });
      this.records.owner.insertAgreement({
        projectId: goal.project_id,
        goalId: goal.goal_id,
        version: nextVersion,
        outcome: nextOutcome,
        actorId: input.actor_id,
        at: event.received_at,
        eventId: event.event_id,
      });
      if (nextOutcome) {
        this.context.repository.db.prepare("UPDATE goals SET outcome = ?, updated_at = ? WHERE goal_id = ?")
          .run(nextOutcome, event.received_at, goal.goal_id);
      }
      // A completed Goal stays completed: its requirements did not change with the outcome; the requirement column says the outcome
      // changed after the acceptance (§10.9 question 3).
      const refreshed = this.context.requireGoal(goal.project_id, goal.goal_id);
      return {
        event_id: event.event_id,
        observed_event_cursor: event.journal_seq,
        recorded: true as const,
        agreement: agreementView(
          this.records.owner.latestAgreement(goal.goal_id),
          requirementCount,
          refreshed.outcome,
        ),
        previous_agreement: previousAgreement,
      };
    });
  }

  private assertProtectedChangeAuthorized(
    goal: GoalRecord,
    input: SetGoalEventAgreementInput,
    actorKind: "user" | "runtime" | null,
    change: CanonicalAgreementChange,
    currentOutcome: string,
  ): void {
    if (actorKind === "user") return;
    const citedId = input.cited_decision_id?.trim();
    if (!citedId) {
      throw goalErrors["goals.event_agreement.unauthorized_change"]("Replacing an outcome requires authorization for this change", { key: "goals.error.event-agreement.unauthorized-change" });
    }
    const existing = this.records.decisions.getAppliedDecision(goal.goal_id, citedId)
      ?? this.records.decisions.getAppliedDecisionByGovernanceId(goal.goal_id, citedId);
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
    const later = laterComparableDecision(this.records.decisions.listAppliedDecisions(goal.goal_id), existing);
    if (later) {
      throw goalErrors["goals.event_decision.superseded"]("Authorization superseded by a later decision", { key: "goals.error.event-decision.superseded" });
    }
  }
}
