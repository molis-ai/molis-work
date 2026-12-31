import { isDeepStrictEqual } from "node:util";
import type {
  AgentReviewBatchInput,
  AgentReviewBatchResult,
  AgentReviewDecisionInput,
  AgentReviewReceipt,
  AgentReviewRecoveryInput,
  AgentReviewRecoveryView,
  AgentReviewRequest,
  ReviewDecisionRecord,
  ReviewDecisionSource,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { agentErrors } from "./errors.js";
import type { ReviewDecisionControl, ReviewDecisionEntry, ReviewDecisionSave, ReviewDecisionStore, StoredReviewDecision } from "./review-decisions.js";
import {
  assertAdmissibleReview,
  executeRespondOne,
  failedEffect,
  projectDecisionReceipt,
  returnedChoice,
  reviewNotice,
  type DecisionBoundary,
  type DecisionClaim,
  type HistoricalDecision,
  type QueueNotice,
  type RecoveryObserver,
  type ReviewAuthority,
  type ReviewRow,
} from "./review-helpers.js";
import {
  getReviewReceipt,
  getReviewRequest,
  keptReviewRequest,
  notifyWaitingListeners,
  pendingReviewRow,
  releaseReview,
  reviewDecisionProjection,
  waitingPlace,
  type ReviewQueueState,
} from "./review-queries.js";

function notifySettlement(state: ReviewQueueState, row: ReviewRow): void {
  for (const listener of state.settlements) {
    try { listener(structuredClone(row.request), structuredClone(row.receipt), state.authorities.get(row.request.review_id)); }
    catch { /* A projection failure cannot turn a committed Effect into an execution failure. */ }
  }
}

export function awaitReviewPerson(state: ReviewQueueState, reviewId: string): void {
  const row = state.rows.get(reviewId);
  if (row?.receipt.status !== "pending" || row.receipt.decision_save_error) return;
  const place = waitingPlace(row.request), waiting = state.waiting.get(place) ?? new Set<string>();
  if (waiting.has(reviewId)) return;
  state.waiting.set(place, waiting.add(reviewId));
  if (waiting.size === 1) notifyWaitingListeners(state, row.request, true);
}

export function admitReview(state: ReviewQueueState, request: AgentReviewRequest, authority?: ReviewAuthority, cancelPendingEffect?: () => void): AgentReviewRequest {
  if (state.closed) throw agentErrors.capability_unavailable("Review queue is closed", { key: "common.error.invalid" });
  assertAdmissibleReview(request, authority);
  const stored = keptReviewRequest(request);
  const existing = state.rows.get(request.review_id);
  if (existing) {
    if (!isDeepStrictEqual(existing.request, stored)) {
      throw agentErrors.review_already_decided("Review reference already identifies a different proposal", { key: "workbench.agent-review.error.content-changed" });
    }
    return structuredClone(existing.request);
  }
  state.rows.set(stored.review_id, {
    request: stored,
    receipt: {
      review_id: stored.review_id,
      status: "pending",
      decided_by: null,
      decided_at: null,
      note: null,
      effect_settled: false,
      effect_error: null,
    },
  });
  if (authority) state.authorities.set(stored.review_id, authority);
  const signal = authority?.signal;
  if (signal) {
    const withdraw = () => {
      cancelReview(state, stored.review_id, null);
      cancelPendingEffect?.();
    };
    state.stopWatching.set(stored.review_id, () => signal.removeEventListener("abort", withdraw));
    signal.addEventListener("abort", withdraw, { once: true });
    if (signal.aborted) withdraw();
  }
  for (const listener of state.listeners) listener(structuredClone(stored));
  return structuredClone(stored);
}

export function projectStoredDecision(state: ReviewQueueState, record: ReviewDecisionRecord): void {
  const row = state.rows.get(record.reference.id);
  if (!row || !isDeepStrictEqual(row.request.reference, record.reference)) throw agentErrors.review_version_changed("Stored decision belongs to another proposal", { key: "workbench.agent-review.error.decision-mismatch" });
  projectDecisionReceipt(row, record);
  releaseReview(state, record.reference.id, record.decision === "approve");
}

function projectHistoricalDecision(state: ReviewQueueState, request: AgentReviewRequest, decision: HistoricalDecision | null): void {
  if (decision && !["approved", "rejected", "cancelled"].includes(decision.status)) throw new Error("Invalid historical review decision");
  const row = state.rows.get(request.review_id)!;
  row.request = keptReviewRequest(request);
  if (!decision) return;
  const { status, decided_by, decided_at, note } = decision;
  row.receipt = { ...row.receipt, status, decided_by, decided_at, note };
  releaseReview(state, request.review_id);
  // This authority has already been handed to the execution owner. Restoring
  // it only permits receipt projection, never consuming or dispatching again.
  if (decision.status === "approved") state.consumed.add(request.review_id);
}

/**
 * Restore only the Host decision, or a pending review when none was recorded. Runtime receipts are independently queried
 * afterwards. The installation that asked belongs to an earlier process, so a plugin's operation brought back is never approved.
 */
export function restoreReviewDecision(state: ReviewQueueState, request: AgentReviewRequest, decision: HistoricalDecision | null): void {
  if (state.rows.has(request.review_id)) return;
  admitReview(state, request);
  projectHistoricalDecision(state, request, decision);
  awaitReviewPerson(state, request.review_id);
}

/** Recovery projects the atomic fact even over a stale in-process cancellation; it never restores delivery authority. */
export function restoreRecordedReviewDecision(state: ReviewQueueState, saved: StoredReviewDecision): void {
  if (!state.rows.has(saved.request.review_id)) admitReview(state, saved.request);
  projectStoredDecision(state, saved.record);
  const row = state.rows.get(saved.request.review_id)!;
  row.request = keptReviewRequest(saved.request);
  if (!row.receipt.effect_settled && !row.receipt.effect_error) row.receipt.delivery_error = reviewNotice({ code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.checking-delivery" });
  state.claims.delete(saved.request.review_id);
  if (saved.record.decision === "approve") state.consumed.add(saved.request.review_id);
}

/** An unreadable decision is never an undecided operation. Keep it visible and retry the original key on refresh. */
export function restoreUnreadableReviewDecision(state: ReviewQueueState, request: AgentReviewRequest, restoreMissing?: DecisionClaim["restoreMissing"]): void {
  if (state.rows.has(request.review_id)) return;
  admitReview(state, request);
  state.rows.get(request.review_id)!.receipt.decision_save_error = reviewNotice({ code: "agent.review_unreadable", text_key: "workbench.agent-review.error.decision-unreadable" });
  state.claims.set(request.review_id, { unknown: true, cancelled: true, responding: false, restoreMissing });
}

async function refreshUnknownDecision(state: ReviewQueueState, request: AgentReviewRequest, claim: DecisionClaim): Promise<void> {
  try {
    const saved = await state.decisionStore!.read(request.reference);
    if (state.claims.get(request.review_id) !== claim) return;
    if (saved) { restoreRecordedReviewDecision(state, saved); return; }
    const historical = await claim.restoreMissing?.();
    if (state.claims.get(request.review_id) !== claim) return;
    if (historical) {
      if (!isDeepStrictEqual(historical.request.reference, request.reference)) throw agentErrors.review_version_changed("Historical decision does not match the request", { key: "workbench.agent-review.error.decision-mismatch" });
      projectHistoricalDecision(state, historical.request, historical.decision);
    }
    state.claims.delete(request.review_id); delete state.rows.get(request.review_id)!.receipt.decision_save_error;
  } catch { /* This row stays blocked; other original operations can still be read. */ }
}

export async function refreshReviews(state: ReviewQueueState, projectId: string, onIncomplete?: () => void): Promise<void> {
  for (const [id, claim] of state.claims) {
    const request = getReviewRequest(state, id);
    if (!claim.unknown || !request || request.project_id !== projectId || !state.decisionStore) continue;
    claim.refreshing ??= refreshUnknownDecision(state, request, claim).finally(() => { delete claim.refreshing; });
    await claim.refreshing;
  }
  const scan = state.alone ??= bringBackAlone(state);
  let complete = false;
  try { complete = await scan; }
  finally { if (!complete && state.alone === scan) state.alone = undefined; }
  if (!complete) onIncomplete?.();
  await Promise.all([...state.refreshers].map(handler => handler(projectId)));
}

/** What the Host itself asked and was answered before this process: no execution owner has it, so the queue reads it back once. What was let then is long over. */
async function bringBackAlone(state: ReviewQueueState): Promise<boolean> {
  const store = state.decisionStore;
  if (!store) return true;
  const history = await store.alone();
  if (state.closed || state.decisionStore !== store) return false;
  let complete = !history.incomplete;
  for (const saved of history.decisions) {
    const { review_id } = saved.request;
    if (state.rows.has(review_id)) continue;
    // One that cannot be shown any more keeps no other space from its approvals.
    try {
      restoreRecordedReviewDecision(state, saved);
      if (saved.record.decision === "approve") settleReview(state, review_id, { ok: true }, false); else confirmReviewDecisionClosed(state, review_id);
    } catch (error) { complete = false; hostLog.warn("agent-host", "decision_not_shown", error, { review_id }); }
  }
  return complete;
}

export async function inspectReviewRecovery(state: ReviewQueueState, reviewId: string, observe: RecoveryObserver): Promise<AgentReviewRecoveryView> {
  const request = getReviewRequest(state, reviewId), handler = state.recoverers.get(reviewId);
  if (!request || !handler) throw agentErrors.capability_unavailable("No reconciliation handler for this operation", { key: "workbench.agent-review.reconcile-unavailable" });
  return handler.inspect(() => observe(request));
}

export async function recoverReview(state: ReviewQueueState, input: AgentReviewRecoveryInput, observe: RecoveryObserver, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView> {
  const request = getReviewRequest(state, input.review_id), handler = state.recoverers.get(input.review_id);
  if (!request || !handler) throw agentErrors.capability_unavailable("No reconciliation handler for this operation", { key: "workbench.agent-review.reconcile-unavailable" });
  return handler.resolve(input, () => observe(request), control);
}

export function recordReviewReconciliation(state: ReviewQueueState, reviewId: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>): void {
  const row = state.rows.get(reviewId);
  if (!row || row.receipt.effect_uncertain || !row.receipt.effect_error && !row.receipt.effect_settled) return;
  row.receipt.reconciliation = structuredClone(value);
}

export function markDeliveryFailed(state: ReviewQueueState, reviewId: string, message: QueueNotice): AgentReviewReceipt {
  const row = state.rows.get(reviewId);
  if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
  if (row.receipt.status === "approved") state.consumed.add(reviewId);
  if (!row.receipt.effect_settled && row.receipt.effect_error === null) row.receipt.delivery_error = reviewNotice(message);
  return structuredClone(row.receipt);
}

export function markRememberFailed(state: ReviewQueueState, reviewId: string, message: QueueNotice): void {
  const row = state.rows.get(reviewId);
  if (row) row.receipt.remember_error = reviewNotice(message);
}

export function confirmReviewDecisionClosed(state: ReviewQueueState, reviewId: string): void {
  const row = state.rows.get(reviewId);
  if (row) { delete row.receipt.delivery_error; delete row.receipt.effect_uncertain; delete row.receipt.holds_session; }
}

/** One stale pending must not withdraw unrelated operations in the same run. */
export function cancelReview(state: ReviewQueueState, reviewId: string, reason: QueueNotice | null): void {
  const row = state.rows.get(reviewId);
  if (!row || row.receipt.status !== "pending") return;
  const claim = state.claims.get(reviewId); if (claim) claim.cancelled = true;
  row.receipt = { ...row.receipt, status: "cancelled", decided_at: state.now().toISOString(), note: reason && reviewNotice(reason) };
  releaseReview(state, reviewId);
}

/** Withdraw everything still pending for one run, e.g. when the user stops it. */
export function cancelPendingReviews(state: ReviewQueueState, runId: string, reason: QueueNotice): number {
  let cancelled = 0;
  for (const row of state.rows.values()) {
    if (row.request.run?.run_id !== runId || row.receipt.status !== "pending") continue;
    cancelReview(state, row.request.review_id, reason);
    cancelled += 1;
  }
  return cancelled;
}

function respondOneReview(state: ReviewQueueState, input: AgentReviewDecisionInput, source: ReviewDecisionSource, store: ReviewDecisionStore,
  save: (entry: ReviewDecisionEntry) => Promise<ReviewDecisionSave>, boundary?: DecisionBoundary) {
  return executeRespondOne({
    input, source, store, save, boundary,
    permissions: () => state.permissions, isClosed: () => state.closed, now: state.now,
    claims: state.claims, deciders: state.deciders, authorities: state.authorities, consumed: state.consumed,
    pending: id => pendingReviewRow(state, id), decisions: async id => (await reviewDecisionProjection(state, id))(),
    projectDecision: record => projectStoredDecision(state, record), restoreRecordedDecision: saved => restoreRecordedReviewDecision(state, saved),
    deliveryFailed: (id, message) => markDeliveryFailed(state, id, message), rememberFailed: (id, message) => markRememberFailed(state, id, message),
    receipt: id => getReviewReceipt(state, id),
  });
}

async function respondReviewBatch(state: ReviewQueueState, inputs: readonly AgentReviewDecisionInput[], source: ReviewDecisionSource, boundary?: DecisionBoundary, submissionId?: string) {
  const store = state.decisionStore;
  if (!store) throw agentErrors.capability_unavailable("Decision store is not ready", { key: "workbench.agent-review.error.store-unavailable" });
  const entries: ReviewDecisionEntry[] = [];
  let remaining = inputs.length, release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const saved = ready.then(() => entries.length ? store.saveMany(entries, submissionId) : []);
  return Promise.allSettled(inputs.map(input => {
    // Each owner either reaches commit or leaves before it. Delivery must never be part of the wait for persistence.
    let waiting = true;
    const arrive = () => {
      if (!waiting) return;
      waiting = false;
      if (--remaining === 0) release();
    };
    return respondOneReview(state, input, source, store, async entry => {
      if (!waiting) throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
      const index = entries.push(entry) - 1;
      arrive();
      return (await saved)[index]!;
    }, boundary).finally(arrive);
  }));
}

export async function respondReview(state: ReviewQueueState, input: AgentReviewDecisionInput, source: ReviewDecisionSource, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
  const [result] = await respondReviewBatch(state, [input], source, boundary, boundary?.submissionId);
  if (result.status === "rejected") throw result.reason;
  if ("error" in result.value) throw result.value.error;
  return result.value.receipt;
}

export async function respondManyReviews(state: ReviewQueueState, { items, actor_id, submission_id }: AgentReviewBatchInput, boundary?: DecisionBoundary): Promise<AgentReviewBatchResult[]> {
  if (!submission_id || !items.length || new Set(items.map(item => item.review_id)).size !== items.length) {
    throw agentErrors.answer_invalid("A submission needs a key and distinct review ids", { key: "common.error.invalid" });
  }
  // A batch is one round, even when its answers are a subset or one version has changed.
  if (items.length > 1) {
    const first = state.rows.get(items[0]!.review_id)?.request;
    if (!first?.run || items.some(item => {
      const request = state.rows.get(item.review_id)?.request;
      return !request?.run || request.project_id !== first.project_id ||
        request.run.session_id !== first.run!.session_id || request.run.run_id !== first.run!.run_id;
    })) throw agentErrors.answer_invalid("All submitted reviews must belong to the same round", { key: "common.error.invalid" });
  }
  const inputs = items.map(({ review_id, version, decision, note, lifespan, remember, folder, later }) =>
    ({ review_id, version, decision, actor_id, ...(note ? { note } : {}), ...(lifespan ? { lifespan } : {}), ...(remember ? { remember } : {}), ...(folder ? { folder } : {}), ...(later ? { later } : {}) }));
  const handoff = boundary?.withdrawForHandoff && items.every(item => item.decision === "reject");
  const results = await respondReviewBatch(state, inputs, { kind: "person", actor_id, ...(handoff ? { handoff: true } : {}) }, boundary, submission_id);
  return results.map((result, index) => {
    const { review_id } = inputs[index]!;
    return result.status === "fulfilled" ? { review_id, receipt: result.value.receipt } : returnedChoice(review_id, result.reason);
  });
}

/**
 * One-time authority to perform exactly the approved effect. Calling it twice
 * fails: a replayed approval must never authorize a second write.
 */
export function consumeReviewApproval(state: ReviewQueueState, reviewId: string): AgentReviewRequest {
  const row = state.rows.get(reviewId);
  if (!row) {
    throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
  }
  if (row.receipt.status !== "approved" || state.consumed.has(reviewId)) {
    throw agentErrors.review_not_approved("No unconsumed approval for this operation", { key: "workbench.agent-review.error.approval-required" });
  }
  state.consumed.add(reviewId);
  return structuredClone(row.request);
}

export function settleReview(state: ReviewQueueState, reviewId: string, outcome: { ok: boolean; error?: QueueNotice }, notify: boolean): AgentReviewReceipt {
  const row = state.rows.get(reviewId);
  if (!row) {
    throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
  }
  if (!state.consumed.has(reviewId)) {
    throw agentErrors.review_not_approved("Cannot settle an operation before consuming approval", { key: "common.error.invalid" });
  }
  const effectError = outcome.ok ? null : reviewNotice(outcome.error ?? failedEffect);
  if (row.receipt.effect_settled || row.receipt.effect_error !== null) {
    if (row.receipt.effect_settled !== outcome.ok || !isDeepStrictEqual(row.receipt.effect_error, effectError)) {
      throw agentErrors.review_already_decided("Recorded outcome cannot be replaced", { key: "workbench.agent-review.error.result-final" });
    }
    return structuredClone(row.receipt);
  }
  delete row.receipt.delivery_error;
  delete row.receipt.effect_uncertain;
  delete row.receipt.holds_session;
  delete row.receipt.acknowledged;
  row.receipt = {
    ...row.receipt,
    effect_settled: outcome.ok,
    effect_error: effectError,
  };
  try { if (notify) notifySettlement(state, row); }
  finally { releaseReview(state, reviewId); }
  return structuredClone(row.receipt);
}

export function markReviewUncertain(state: ReviewQueueState, reviewId: string, reason: QueueNotice, options?: { restored?: boolean; holds?: string }): void {
  const row = state.rows.get(reviewId);
  if (!row || row.receipt.effect_settled || row.receipt.effect_error !== null) return;
  // Compared in the shape it is kept in: a repeat (every refresh asks again) changes nothing and tells no one.
  const notice = reviewNotice(reason);
  if (isDeepStrictEqual(row.receipt.effect_uncertain, notice) && row.receipt.holds_session === options?.holds) return;
  row.receipt.effect_uncertain = notice;
  if (options?.holds) row.receipt.holds_session = options.holds;
  if (!options?.restored) notifySettlement(state, row);
}

/** A person looked at how the place stands and goes on: the outcome stays unknown, and only the hold on the folder ends. */
export function acknowledgeReview(state: ReviewQueueState, reviewId: string, value: NonNullable<AgentReviewReceipt["acknowledged"]>, options?: { restored?: boolean }): void {
  const row = state.rows.get(reviewId);
  if (!row?.receipt.effect_uncertain || row.receipt.acknowledged) return;
  row.receipt.acknowledged = structuredClone(value);
  if (!options?.restored) notifySettlement(state, row);
}

/** SUP-04: undo a manual not-happened closure, returning the review to uncertain state without replaying the effect. */
export function reopenReviewReconciliation(state: ReviewQueueState, reviewId: string, reason: QueueNotice, options?: { restored?: boolean }): void {
  const row = state.rows.get(reviewId);
  if (!row || row.receipt.status !== "approved" || row.receipt.effect_settled || !row.receipt.reconciliation) return;
  delete row.receipt.reconciliation;
  row.receipt.effect_error = null;
  row.receipt.effect_uncertain = reviewNotice(reason);
  if (!options?.restored) notifySettlement(state, row);
}
