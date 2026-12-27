import type { GoalsCommandContext } from "./command-support.js";
import { type GoalEventDecisionRequestView, type GoalEventUnmetReason, type GoalEventWorkStatus, type GoalRecord, type GoalEventScope, type GoalAcceptanceReading, type GoalRequirementLink, type GoalEventSystemPayload, type GoalSystemWorkEventRecord, goalEventClosureKinds, goalEventDecisionEffectKinds, type GoalEventAgreementChange, type GoalEventAppliedDecisionView, type GoalEventClosureKind, type GoalEventDecisionCommitment, type GoalEventDecisionEffect, type GoalEventRequirementCommitment, type RecordGoalUserDecisionInput } from "../contract/goals.js";
import type { GoalRequirementTerm } from "./event-facts-validation.js";
import { agreementView } from "./event-state-records.js";
import type { GoalEventStateRepository } from "./event-state-records.js";
import type { AppliedDecisionWithRound } from "./event-state-records.js";
import type { GoalEventWrite } from "../contract/goal-event-state.js";
import { goalErrors, type GoalErrorCode } from "./errors.js";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { canonicalJsonValue as canonicalizeValue } from "@molis-ai/molis-work-plugin-sdk";

export interface GoalEventCompletionContext {
  open_dependencies: Array<{ goal_id: string; title: string }>;
  human_approval_required: boolean;
}

export function completionUnmetReasons(input: {
  goal: GoalRecord;
  result: string | null;
  /** The Goal's requirements as the platform had them when the closure was submitted (§10.3). */
  requirements: GoalRequirementTerm[];
  agreement: ReturnType<typeof agreementView>;
  blockingConcerns: Array<{ concern_id: string; title: string }>;
  pendingDecisions: GoalEventDecisionRequestView[];
  /** Every trusted decision of the Goal; `in_current_round` marks the ones recorded since it was last reopened or resumed. */
  appliedDecisions: AppliedDecisionWithRound[];
  context: GoalEventCompletionContext;
}): GoalEventUnmetReason[] {
  const reasons: GoalEventUnmetReason[] = [];
  if (!input.agreement.has_minimum_result_agreement) {
    reasons.push({
      code: "goals.event_closure.missing_agreement",
      missing: [...input.agreement.missing],
    });
  }
  if (!input.result) {
    reasons.push({
      code: "goals.event_closure.missing_result",
    });
  }
  // Whether each requirement is met is the platform's acceptance (contract-design §10.3): checked by the platform, or accepted by the person.
  for (const requirement of input.requirements) {
    if (requirement.satisfied) continue;
    if (requirement.returned) {
      reasons.push({
        code: "goals.event_closure.requirement_rejected",
        words: requirement.statement,
        requirement_id: requirement.requirement_id,
      });
      continue;
    }
    if (requirement.human_decision_required) {
      reasons.push({
        code: "goals.event_closure.human_decision_required",
        words: requirement.statement,
        requirement_id: requirement.requirement_id,
      });
      continue;
    }
    reasons.push({
      code: "goals.event_closure.requirement_unsupported",
      words: requirement.statement,
      requirement_id: requirement.requirement_id,
    });
  }
  for (const concern of input.blockingConcerns) {
    reasons.push({
      code: "goals.event_closure.blocking_concern",
      words: concern.title,
      concern_id: concern.concern_id,
    });
  }
  for (const dependency of input.context.open_dependencies) {
    reasons.push({
      code: "goals.event_closure.open_dependency",
      words: dependency.title,
      goal_id: dependency.goal_id,
    });
  }
  if (
    input.context.human_approval_required
    && !hasCurrentHumanApproval(input.requirements, input.agreement.outcome, input.appliedDecisions)
  ) {
    reasons.push({
      code: "goals.event_closure.human_approval_required",
    });
  }
  for (const pending of input.pendingDecisions) {
    if (!pendingBlocksCompletion(pending)) continue;
    reasons.push({
      code: "goals.event_closure.pending_decision",
      words: pending.question,
      request_id: pending.request_id,
    });
  }
  const currentComplete = currentActionDecision(input.appliedDecisions, "complete");
  if (currentComplete && decisionHasEffect(currentComplete, "deny_action", "complete")) {
    reasons.push({
      code: "goals.event_closure.denied_action",
    });
  }
  return reasons;
}

function fulfillmentForWorkStatus(status: GoalEventWorkStatus): "unmet" | "satisfied" {
  return status === "completed" ? "satisfied" : "unmet";
}

export function syncClosedState(
  records: GoalEventStateRepository,
  goal: GoalRecord,
  status: GoalEventWorkStatus,
  at: string,
): void {
  records.owner.setWorkStatus(goal.goal_id, status, at);
  records.outcomes.setFulfillment(goal.goal_id, fulfillmentForWorkStatus(status), at);
}

/**
 * Whether the person has given the nod the project's approval rule asks for: the latest trusted decision about completing, when it
 * authorizes completing. It is good for the agreement they were shown and the round of work they were told about, no longer: it
 * counts only if it was recorded since the Goal was last reopened or resumed and its commitment is the agreement as it stands, word
 * for word. Any change to the agreement, or a new round, asks for it again. Accepting a requirement only says that requirement is met
 * and never stands in for this nod (user decision 2026-11-05: accepting requirements and approving completion are separate), and
 * whoever clicks complete is not it either: the closure itself is no decision.
 */
function hasCurrentHumanApproval(
  requirements: GoalRequirementTerm[],
  outcome: string,
  decisions: AppliedDecisionWithRound[],
): boolean {
  const inRound = decisions.filter((item) => item.in_current_round);
  // What a decision does decides it, not the action its scope names: one that names complete but only accepts a requirement is an
  // acceptance, and an acceptance is not an approval to complete.
  const latest = currentActionDecision(inRound, "complete");
  return Boolean(
    latest
    && decisionHasEffect(latest, "authorize_action", "complete")
    && decisionCommitsToCurrentAgreement(latest, requirements, outcome),
  );
}


export function reopenCompletion(
  records: GoalEventStateRepository,
  context: GoalsCommandContext,
  core: GoalEventStateCore,
  goal: GoalRecord,
  actorId: string,
  actorKind: "user" | "runtime" | null,
  requirementIds: string[],
): void {
  const previous = records.owner.workStatus(goal.goal_id);
  const at = context.now().toISOString();
  // Why is the cause, put into words when read (`goals.event-reason.decision-rejected`); no sentence of Goals' own is stored (plugins-10).
  records.outcomes.supersedeAppliedClosures(goal.goal_id, null);
  syncClosedState(records, goal, "open", at);
  core.insertSystem(goal, actorId, actorKind, {
    operation: "completion_reopened",
    cause: "decision_rejected",
    requirement_ids: requirementIds,
    reason: "",
    previous_work_status: previous,
  });
}

import { EMPTY_SCOPE } from "./event-state-records.js";

export function normalizeScope(raw?: Partial<GoalEventScope> | null): GoalEventScope {
  return {
    requirement_ids: uniqueStrings(raw?.requirement_ids),
    event_ids: uniqueStrings(raw?.event_ids),
    concern_ids: uniqueStrings(raw?.concern_ids),
    action: raw?.action?.trim() ? raw.action.trim() : null,
  };
}

export function scopeIsSubset(inner: GoalEventScope, outer: GoalEventScope): boolean {
  const outerRequirements = new Set(outer.requirement_ids);
  const outerEvents = new Set(outer.event_ids);
  const outerConcerns = new Set(outer.concern_ids);
  if (inner.requirement_ids.some((id) => !outerRequirements.has(id))) return false;
  if (inner.event_ids.some((id) => !outerEvents.has(id))) return false;
  if (inner.concern_ids.some((id) => !outerConcerns.has(id))) return false;
  if (inner.action && outer.action && inner.action !== outer.action) return false;
  if (inner.action && !outer.action && (outer.requirement_ids.length > 0 || outer.event_ids.length > 0 || outer.concern_ids.length > 0)) {
    return false;
  }
  return true;
}

export function emptyScope(scope: GoalEventScope): boolean {
  return scope.requirement_ids.length === 0
    && scope.event_ids.length === 0
    && scope.concern_ids.length === 0
    && !scope.action;
}

function uniqueStrings(values?: string[]): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

export interface GoalEventStateHost {
  requireWritableGoal(projectId: string, goalId: string): GoalRecord;
  actorKind(kind: "user" | "runtime" | undefined): "user" | "runtime" | null;
  configVersion(goalId: string): number;
  /** The requirements Goals hung on the Goal (its own record). */
  requirementLinks(goalId: string): GoalRequirementLink[];
  /** The Goal's requirements as the platform had them in `reading`, with Goals' bindings; refused without a reading. */
  requirementTerms(goalId: string, reading: GoalAcceptanceReading | undefined): GoalRequirementTerm[];
  readCompletionContext(projectId: string, goalId: string): GoalEventCompletionContext;
}

export interface GoalEventStateCore {
  mutate<T extends { event_id: string; observed_event_cursor: number; recorded: true }>(
    input: GoalEventWrite,
    operation: string,
    hash: string,
    write: (goal: GoalRecord, actorKind: "user" | "runtime" | null) => T,
  ): T & { replayed: boolean };
  insertSystem(
    goal: GoalRecord,
    actorId: string,
    actorKind: "user" | "runtime" | null,
    payload: GoalEventSystemPayload,
  ): GoalSystemWorkEventRecord;
  requireOwnedWritable(projectId: string, goalId: string): GoalRecord;
  /** The scope as named, each event, concern and requirement checked to be this Goal's; a requirement by the platform's `reading`. */
  requireLocalScope(goal: GoalRecord, raw: Partial<GoalEventScope> | undefined, reading: GoalAcceptanceReading | undefined): GoalEventScope;
}

/** What the write path needs from the event-state class: the command context, the state records and two host checks. */
export interface GoalEventStateWriteDeps {
  readonly context: GoalsCommandContext;
  readonly records: GoalEventStateRepository;
  readonly host: Pick<GoalEventStateHost, "requireWritableGoal" | "actorKind">;
}

/** Ordinary records a cancelled goal still takes. Anything else needs the goal to be resumed first. */
const ORDINARY_RECORD_OPERATIONS: ReadonlySet<string> = new Set(["record_goal_note", "record_goal_progress", "acknowledge_goal_event"]);

/** The kind a write names for its actor: `user`, `runtime`, or none. Anything else is refused. */
export function eventActorKind(kind: "user" | "runtime" | undefined): "user" | "runtime" | null {
  if (kind == null) return null;
  if (kind !== "user" && kind !== "runtime") throw goalErrors["goals.event_report.invalid_actor_kind"]("Invalid goal event actor kind", { key: "common.error.invalid" });
  return kind;
}

/** Resuming is the one explicit way out of "cancelled", so a cancelled goal takes it too. */
function cancelledGoalTakes(operation: string): boolean {
  return ORDINARY_RECORD_OPERATIONS.has(operation) || operation === "resume_goal_event_work";
}

/** The goal a state write may land on: writable, and already owned by the event state. */
export function requireOwnedWritableGoal(deps: GoalEventStateWriteDeps, projectId: string, goalId: string): GoalRecord {
  const goal = deps.host.requireWritableGoal(projectId, goalId);
  if (!deps.records.owner.isOwner(goalId)) {
    throw goalErrors["goals.event_state.not_owner"]("Goal has no event state owner", { key: "goals.error.event-state.not-owner" });
  }
  return goal;
}

/** One state write in one immediate transaction: replay by idempotency key, check the goal, write, remember the outcome. */
export function mutateGoalEventState<T extends { event_id: string; observed_event_cursor: number; recorded: true }>(
  deps: GoalEventStateWriteDeps,
  input: GoalEventWrite,
  operation: string,
  hash: string,
  write: (goal: GoalRecord, actorKind: "user" | "runtime" | null) => T,
): T & { replayed: boolean } {
  const { context, records, host } = deps;
  return context.repository.immediate(() => {
    const replay = context.replay<T>(input.project_id, input.actor_id, operation, input.idempotency_key, hash);
    if (replay) return { ...replay, replayed: true };
    const goal = requireOwnedWritableGoal(deps, input.project_id, input.goal_id);
    const cancelled = records.owner.workStatus(goal.goal_id) === "cancelled";
    if (cancelled && !cancelledGoalTakes(operation)) {
      throw goalErrors["goals.event_closure.cancelled"]("Cannot record work on a cancelled goal", { key: "goals.error.event-closure.cancelled" });
    }
    const outcome = write(goal, host.actorKind(input.actor_kind));
    context.remember(goal.project_id, input.actor_id, operation, input.idempotency_key, hash, outcome, context.now().toISOString());
    return { ...outcome, replayed: false };
  });
}

function requiredEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  code: GoalErrorCode,
  message: string,
  text: ActionErrorText,
): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw goalErrors[code](message, text, { value });
  }
  return value as T;
}

export function requiredClosureKind(value: unknown): GoalEventClosureKind {
  return requiredEnum(
    value,
    goalEventClosureKinds,
    "goals.event_closure.invalid_kind",
    "Closure kind must be complete or cancel", { key: "goals.error.event-closure.invalid-kind" },
  );
}

type DecisionEffects = NonNullable<RecordGoalUserDecisionInput["effects"]>;

/**
 * Only an explicit yes or no can stand in for omitted effects. No boxes checked means no action, even when the
 * request names an action. The platform's per-item review handles requirements (contract-design §10.3).
 */
function normalizeTrustedDecision(
  input: Pick<RecordGoalUserDecisionInput, "accepts_requirements" | "effects">,
  scope: GoalEventScope,
): { effects: DecisionEffects; accepts_requirements: boolean } {
  let effects: DecisionEffects = [];
  if (input.effects !== undefined) {
    effects = normalizeEffects(input.effects);
    assertEffectsMatchScope(effects, scope);
    if (input.accepts_requirements !== undefined && (!effects.length || effects.some(({ kind }) =>
      (kind === "authorize_action" || kind === "authorize_agreement_change" || kind === "accept_concerns") !== input.accepts_requirements
    ))) {
      throw goalErrors["goals.event_decision.effect_conflict"]("Explicit effects disagree with the answer", { key: "goals.error.event-decision.effects-inconsistent" });
    }
  } else if (input.accepts_requirements === true) {
    if (scope.concern_ids.length) effects.push({ kind: "accept_concerns" });
    if (scope.action) effects.push({ kind: "authorize_action", action: scope.action });
  } else if (input.accepts_requirements === false) {
    if (scope.concern_ids.length) effects.push({ kind: "reject_concerns" });
    if (scope.action) effects.push({ kind: "deny_action", action: scope.action });
  }
  if (!effects.length && scope.requirement_ids.length && !scope.action && !scope.concern_ids.length && !scope.event_ids.length) {
    throw goalErrors["goals.event_decision.effect_scope_mismatch"]("Requirement review is outside goal decision scope", { key: "goals.error.review-requirements-separately" });
  }
  return { effects, accepts_requirements: input.accepts_requirements === true };
}

function comparableDecisionKey(scope: GoalEventScope): string {
  return JSON.stringify({
    action: scope.action,
    requirement_ids: [...scope.requirement_ids].sort(),
    concern_ids: [...scope.concern_ids].sort(),
    event_ids: [...scope.event_ids].sort(),
  });
}

export function currentActionDecision(
  decisions: GoalEventAppliedDecisionView[],
  action: string,
): GoalEventAppliedDecisionView | null {
  let current: GoalEventAppliedDecisionView | null = null;
  for (const decision of decisions) {
    if (decision.scope.action === action && (
      decisionHasEffect(decision, "authorize_action", action) || decisionHasEffect(decision, "deny_action", action)
    )) current = decision;
  }
  return current;
}

export function currentEffectiveDecisions(
  decisions: GoalEventAppliedDecisionView[],
): GoalEventAppliedDecisionView[] {
  const latest = new Map<string, GoalEventAppliedDecisionView>();
  for (const decision of decisions) {
    latest.set(comparableDecisionKey(decision.scope), decision);
  }
  const currentIds = new Set([...latest.values()].map((decision) => decision.decision_id));
  return decisions.filter((decision) => currentIds.has(decision.decision_id));
}

export function laterComparableDecision(
  decisions: GoalEventAppliedDecisionView[],
  cited: GoalEventAppliedDecisionView,
): GoalEventAppliedDecisionView | null {
  const key = comparableDecisionKey(cited.scope);
  let seenCited = false;
  let later: GoalEventAppliedDecisionView | null = null;
  for (const decision of decisions) {
    if (decision.decision_id === cited.decision_id) {
      seenCited = true;
      continue;
    }
    if (!seenCited) continue;
    if (comparableDecisionKey(decision.scope) === key) later = decision;
  }
  return later;
}

export function decisionHasEffect(
  decision: { effects: GoalEventDecisionEffect[] },
  kind: GoalEventDecisionEffect["kind"],
  action?: string | null,
): boolean {
  return decision.effects.some((effect) => {
    if (effect.kind !== kind) return false;
    if (action == null) return true;
    return (effect.action ?? null) === action;
  });
}

export function decisionCoversConcern(
  decision: GoalEventAppliedDecisionView,
  concern: { concern_id: string; scope: GoalEventScope },
): boolean {
  if (emptyScope(decision.scope)) return false;
  if (decision.scope.concern_ids.includes(concern.concern_id)) return true;
  const concernScope: GoalEventScope = {
    requirement_ids: concern.scope.requirement_ids,
    event_ids: [],
    concern_ids: [concern.concern_id],
    action: concern.scope.action,
  };
  return scopeIsSubset(concernScope, decision.scope);
}

export function snapshotCommitment(
  requirements: GoalRequirementTerm[],
  outcome: string,
  scope: GoalEventScope,
): GoalEventDecisionCommitment {
  const scoped = scopeAppliesToComplete(scope)
    ? requirements
    : scope.requirement_ids.length
      ? requirements.filter((item) => scope.requirement_ids.includes(item.requirement_id))
      : [];
  return {
    outcome,
    requirements: scoped.map(requirementCommitment),
  };
}

/** What approving an agreement change commits to: the outcome it replaces (an agreement is its outcome, §10.9 question 3). */
export function snapshotAgreementChangeCommitment(currentOutcome: string): GoalEventDecisionCommitment {
  return { outcome: currentOutcome, requirements: [] };
}

/** Whether what an agreement-change decision committed to still stands: the outcome it replaced is the current one. */
export function agreementChangeCommitmentCurrent(
  recorded: GoalEventDecisionCommitment | null | undefined,
  currentOutcome: string,
): boolean {
  return Boolean(recorded && recorded.outcome === currentOutcome);
}

function requirementCommitment(requirement: GoalRequirementTerm): GoalEventRequirementCommitment {
  return {
    requirement_id: requirement.requirement_id,
    statement: requirement.statement,
    human_decision_required: requirement.human_decision_required,
    bound_type_ids: [...requirement.bound_type_ids].sort(),
  };
}

function currentCommitment(
  requirements: GoalRequirementTerm[],
  outcome: string,
  requirementIds: string[],
): GoalEventDecisionCommitment {
  const wanted = new Set(requirementIds);
  return {
    outcome,
    requirements: requirements.filter((item) => wanted.has(item.requirement_id)).map(requirementCommitment),
  };
}

function commitmentsMatch(left: GoalEventDecisionCommitment, right: GoalEventDecisionCommitment): boolean {
  if (left.outcome !== right.outcome) return false;
  if (left.requirements.length !== right.requirements.length) return false;
  const byId = new Map(right.requirements.map((item) => [item.requirement_id, item]));
  for (const item of left.requirements) {
    const other = byId.get(item.requirement_id);
    if (!other) return false;
    if (item.statement !== other.statement) return false;
    if (item.human_decision_required !== other.human_decision_required) return false;
    if (item.bound_type_ids.join("\0") !== other.bound_type_ids.join("\0")) return false;
  }
  return true;
}

/**
 * Whether the decision was given for the agreement as it stands: the same outcome and the same requirements, each with the same
 * text, user-acceptance flag and bound event types.
 */
export function decisionCommitsToCurrentAgreement(
  decision: GoalEventAppliedDecisionView,
  requirements: GoalRequirementTerm[],
  outcome: string,
): boolean {
  return commitmentsMatch(
    decision.commitment,
    currentCommitment(requirements, outcome, requirements.map((item) => item.requirement_id)),
  );
}

export function scopedRequirementCommitmentsMatch(
  decision: GoalEventAppliedDecisionView,
  requirements: GoalRequirementTerm[],
): boolean {
  const ids = decision.scope.requirement_ids;
  if (!ids.length) return true;
  const current = currentCommitment(requirements, "", ids).requirements;
  // A decision that commits to the whole agreement is reused on the requirements its scope names, not on the rest of it.
  const recorded = scopeAppliesToComplete(decision.scope)
    ? decision.commitment.requirements.filter((item) => ids.includes(item.requirement_id))
    : decision.commitment.requirements;
  if (!recorded.length) {
    return ids.every((id) => requirements.some((item) => item.requirement_id === id));
  }
  return commitmentsMatch({ outcome: "", requirements: recorded }, { outcome: "", requirements: current });
}

function scopeAppliesToComplete(scope: GoalEventScope): boolean {
  return scope.action === "complete";
}

/** Whether a waiting request holds completion back: one about completing does; whether the requirements are met is the platform's. */
export function pendingBlocksCompletion(pending: { purpose?: string; scope: GoalEventScope }): boolean {
  if (pending.purpose === "suggestion" || pending.purpose === "agreement_change") return false;
  return scopeAppliesToComplete(pending.scope);
}

function assertEffectsMatchScope(
  effects: GoalEventDecisionEffect[],
  scope: GoalEventScope,
): void {
  for (const effect of effects) {
    if (effect.kind === "accept_concerns" || effect.kind === "reject_concerns") {
      if (scope.concern_ids.length === 0) {
        throw goalErrors["goals.event_decision.effect_scope_mismatch"]("Concern effect has no concerns in scope", { key: "goals.error.event-decision.effect-scope-mismatch" });
      }
      continue;
    }
    if (effect.kind === "authorize_agreement_change") continue;
    if (!scope.action || effect.action !== scope.action) {
      throw goalErrors["goals.event_decision.effect_scope_mismatch"]("Action effect is outside the declared scope", { key: "goals.error.event-decision.effect-scope-mismatch" });
    }
  }
}

export function resolveRecordedDecision(
  input: Pick<RecordGoalUserDecisionInput, "accepts_requirements" | "effects" | "authorized_change" | "scope">,
  request: GoalEventDecisionRequestView | null,
  scope: GoalEventScope,
): { effects: DecisionEffects; accepts_requirements: boolean; authorized_change: GoalEventAgreementChange | null; scope: GoalEventScope } {
  if (request?.purpose === "agreement_change") {
    const proposed = request.proposed_change;
    if (!proposed) {
      throw goalErrors["goals.event_decision.missing_proposed_change"]("Agreement change request lacks a proposed change", { key: "goals.error.event-decision.missing-proposed-change" });
    }
    const callerEffects = input.effects ?? [];
    const denyAction = request.scope.action || "set_agreement";
    const authorize = callerEffects.some((effect) => effect.kind === "authorize_agreement_change");
    const deny = callerEffects.some((effect) => effect.kind === "deny_action" && effect.action === denyAction);
    const extra = callerEffects.filter((effect) => {
      if (effect.kind === "authorize_agreement_change") return false;
      if (effect.kind === "deny_action" && effect.action === denyAction) return false;
      return true;
    });
    if (extra.length) {
      throw goalErrors["goals.event_decision.effect_widened"]("Approval adds an effect or change outside the request", { key: "goals.error.event-decision.effect-widened" });
    }
    if (!authorize && !deny && (input.effects !== undefined || input.accepts_requirements === undefined)) {
      throw goalErrors["goals.event_decision.invalid_effect"]("Agreement change requires a choice", { key: "goals.event-forms-decision.must-choose-approve-reject-business-options-above-not" });
    }
    if ((authorize && (deny || input.accepts_requirements === false)) || (deny && input.accepts_requirements === true)) {
      throw goalErrors["goals.event_decision.effect_conflict"]("Agreement change both approved and denied", { key: "goals.error.event-decision.effect-conflict" });
    }
    if (input.scope && (input.scope.requirement_ids?.length || input.scope.event_ids?.length || input.scope.concern_ids?.length || input.scope.action)) {
      if (!scopeIsSubset(scope, request.scope) || !scopeIsSubset(request.scope, scope)) {
        throw goalErrors["goals.event_decision.scope_expanded"]("Approval changed the requested scope", { key: "goals.error.event-decision.scope-expanded" });
      }
    }
    if (input.accepts_requirements === true || authorize) {
      if (input.authorized_change) {
        const left = JSON.stringify(canonicalizeValue(input.authorized_change));
        const right = JSON.stringify(canonicalizeValue(proposed));
        if (left !== right) {
          throw goalErrors["goals.event_decision.change_mismatch"]("Approved change differs from requested change", { key: "goals.error.event-decision.change-mismatch" });
        }
      }
      return {
        effects: [{ kind: "authorize_agreement_change" }],
        accepts_requirements: false,
        authorized_change: proposed,
        scope: request.scope,
      };
    }
    return {
      effects: [{ kind: "deny_action", action: denyAction }],
      accepts_requirements: false,
      authorized_change: null,
      scope: request.scope,
    };
  }
  const normalized = normalizeTrustedDecision(input, scope);
  if (normalized.effects.some((effect) => effect.kind === "authorize_agreement_change")) {
    if (!input.authorized_change) {
      throw goalErrors["goals.event_decision.missing_proposed_change"]("Agreement change authorization lacks a proposed change", { key: "goals.error.event-decision.missing-proposed-change" });
    }
    return { ...normalized, authorized_change: input.authorized_change, scope };
  }
  return { ...normalized, authorized_change: null, scope };
}

function normalizeEffects(effects: DecisionEffects): DecisionEffects {
  const normalized: DecisionEffects = [];
  const seen = new Set<string>();
  for (const raw of effects) {
    const kind = requiredEnum(
      raw?.kind,
      goalEventDecisionEffectKinds,
      "goals.event_decision.invalid_effect",
      "Invalid goal decision effect", { key: "goals.error.event-decision.invalid-effect" },
    );
    const action = kind === "authorize_action" || kind === "deny_action" ? raw.action?.trim() : undefined;
    if ((kind === "authorize_action" || kind === "deny_action") && !action) {
      throw goalErrors["goals.event_decision.invalid_effect"]("Action authorization lacks a target action", { key: "goals.error.event-decision.invalid-effect" });
    }
    const opposite = kind === "accept_concerns" ? "reject_concerns"
      : kind === "reject_concerns" ? "accept_concerns"
      : kind === "authorize_action" ? "deny_action"
      : kind === "deny_action" ? "authorize_action" : null;
    if (opposite && seen.has(`${opposite}:${action ?? ""}`)) {
      throw goalErrors["goals.event_decision.effect_conflict"]("Conflicting decision effects on the same subject", { key: "goals.error.event-decision.effects-inconsistent" });
    }
    const key = `${kind}:${action ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(kind === "authorize_action" || kind === "deny_action" ? { kind, action } : { kind });
  }
  return normalized;
}

export { EMPTY_SCOPE };
