/**
 * Hold lifecycle timing shared by the gateway client and the AIBillingGuard DO.
 *
 * Billing accepts ±5,000ms clock tolerance on occurredAt, an optional expiresAt defaulting
 * to 180s, sequential renewals every ~60s via `{referenceId}.renew.{seq}` up to 15 renewals
 * or 900s from creation, and never resurrects an expired or closed hold.
 */

export const HOLD_TTL_MS = 180_000;
export const RENEW_INTERVAL_MS = 60_000;
export const HOLD_LIFETIME_MS = 900_000;
export const MAX_RENEWALS = 15;
export const CLOCK_TOLERANCE_MS = 5_000;
export const RENEW_ALERT_EVENT = 'ai.gateway.hold.renewal_limit';

export function initialHoldExpiresAt(occurredAt) {
  return occurredAt + HOLD_TTL_MS;
}

export function renewalIdempotencyKey(referenceId, sequence) {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > MAX_RENEWALS) {
    throw new RangeError(`renewal sequence must be 1..${MAX_RENEWALS}`);
  }
  return `${referenceId}.renew.${sequence}`;
}

export function renewalLifetimeEnd(createdAt) {
  return createdAt + HOLD_LIFETIME_MS;
}

/** Next renewal is due 60s after the previous hold window opened. */
export function nextRenewalDueAt(createdAt, renewSeq) {
  return createdAt + (renewSeq + 1) * RENEW_INTERVAL_MS;
}

/**
 * Mirrors Billing's occurredAt boundary: historical timestamps are accepted, while a
 * timestamp up to 5,000ms ahead of the local clock is tolerated as clock skew.
 */
export function acceptedClockTimestamp(timestamp, now, tolerance = CLOCK_TOLERANCE_MS) {
  return Number.isSafeInteger(timestamp)
    && timestamp >= 0
    && Number.isFinite(now)
    && timestamp <= now + tolerance;
}

/**
 * A hold is expired strictly at its expiresAt boundary. Clock tolerance is deliberately
 * not applied here: it must never extend an already expired hold or make it renewable.
 */
export function holdExpired({ expiresAt, now }) {
  return Number.isSafeInteger(expiresAt) && expiresAt > 0 && now >= expiresAt;
}

/**
 * Renewal may be sent at most 5,000ms before the scheduled 60s boundary to absorb clock
 * skew and alarm precision; it is never due earlier than that tolerance window.
 */
export function renewalDue({ createdAt, now, renewSeq = 0, tolerance = CLOCK_TOLERANCE_MS }) {
  return nextRenewalDueAt(createdAt, renewSeq) <= now + tolerance;
}

/**
 * The 900s lifetime cap stops renewals and starts the alert inside the same ±5s tolerance
 * window, so a skewed clock never renews past the lifetime boundary.
 */
export function renewalLimitReached({ createdAt, now, renewSeq = 0, tolerance = CLOCK_TOLERANCE_MS }) {
  return renewalLifetimeEnd(createdAt) <= now + tolerance || renewSeq >= MAX_RENEWALS;
}

export function renewalAlertEvent({ state, now }) {
  return {
    schema: 1,
    service: 'molis-work-ai',
    env: state.envName ?? 'unknown',
    event: RENEW_ALERT_EVENT,
    request_id: state.requestId ?? null,
    attempt_id: state.attemptId ?? null,
    billing_hold_id: state.holdId ?? null,
    renew_count: Number.isSafeInteger(state.renewSeq) ? state.renewSeq : 0,
    created_at: Number.isSafeInteger(state.createdAt) ? state.createdAt : null,
    occurred_at: now,
  };
}

/** Mark the first alert before the caller persists its own guard state. */
export function alertRenewalLimit(state, now) {
  if (state.holdLimitAlerted) return false;
  console.log(JSON.stringify(renewalAlertEvent({ state, now })));
  state.holdLimitAlerted = true;
  state.renewLimitAt = now;
  return true;
}
