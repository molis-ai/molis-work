import type { GoalEventAgreementChange } from "../contract/goals.js";
import { assertAllowedKeys, requiredText } from "./event-facts-validation.js";

/*
 * A Goal's agreement is its outcome (contract-design §10.9 question 3): the requirements are the platform's,
 * so a change names a new outcome and nothing else.
 */

const CHANGE_KEYS = new Set(["outcome"]);

export interface CanonicalAgreementChange {
  outcome: string | null;
}

export function normalizeAgreementChange(raw: GoalEventAgreementChange | undefined): CanonicalAgreementChange {
  const input = raw ?? {};
  assertAllowedKeys(input, CHANGE_KEYS, "agreement change");
  return { outcome: input.outcome == null ? null : requiredText(input.outcome, "goals.event_agreement.outcome_required", "Agreement outcome is empty", { key: "goals.error.event-agreement.outcome-required" }).trim() };
}

export function toWireChange(change: CanonicalAgreementChange): GoalEventAgreementChange {
  return change.outcome != null ? { outcome: change.outcome } : {};
}

/** Whether a recorded change authorizes exactly this one: the same new outcome. */
export function agreementChangeEquals(recorded: GoalEventAgreementChange | null | undefined, change: CanonicalAgreementChange): boolean {
  if (recorded == null) return false;
  const outcome = recorded.outcome == null ? null : recorded.outcome.trim();
  return outcome === change.outcome;
}

export function isEmptyChange(change: CanonicalAgreementChange, currentOutcome: string): boolean {
  return change.outcome == null || change.outcome === currentOutcome;
}

export function compactChange(change: CanonicalAgreementChange, currentOutcome: string): CanonicalAgreementChange {
  return { outcome: change.outcome != null && change.outcome !== currentOutcome ? change.outcome : null };
}

/** Replacing an outcome that was already agreed needs the person (or their decision for this very change); writing the first one does not. */
export function isProtectedAgreementChange(change: CanonicalAgreementChange, currentOutcome: string): boolean {
  return change.outcome != null && Boolean(currentOutcome) && change.outcome !== currentOutcome;
}
