import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits, isReviewDocumentReadable } from "@molis-ai/molis-work-plugin-sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type {
  AgentDelegationActionChoice,
  AgentReviewDecisionInput,
  AgentReviewDecisions,
  AgentReviewReceipt,
  AgentReviewRequest,
  AgentReviewRow,
  AgentReviewStatus,
  AgentSessionOwner,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import type { ReviewDecisionStore, ReviewPermission } from "./review-decisions.js";
import {
  assertRuleCurrent,
  checkRequestForPolicy,
  personPermissionCaller,
  policyHoldTarget,
  projectReviewDecisions,
  rememberRuleGrant,
  reviewNotice,
  subjectCheckCaller,
  type DecisionClaim,
  type DecisionOwner,
  type PolicySource,
  type RecoveryHandler,
  type ReviewAuthority,
  type ReviewDecisionCommit,
  type ReviewRow,
  type ReviewSettlementListener,
  type RunHold,
} from "./review-helpers.js";

/** Where a review waits: its conversation, or itself when no round asked for it. */
export const waitingPlace = ({ run, operation, review_id }: AgentReviewRequest): string => run?.session_id ?? ((operation?.kind === "external-session" && operation.session_id) || review_id);

export type RegisteredDecider = DecisionOwner & {
  respond: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt>;
};

export interface ReviewQueueState {
  permissions: UnifiedPermissionService;
  offRevoked?: () => void;
  readonly runHolds: Map<string, RunHold>;
  readonly claims: Map<string, DecisionClaim>;
  decisionStore?: ReviewDecisionStore;
  /** Once, what the Host itself asked and was answered before this process is read back. */
  alone?: Promise<boolean> | undefined;
  readonly rows: Map<string, ReviewRow>;
  readonly consumed: Set<string>;
  readonly settlements: Set<ReviewSettlementListener>;
  readonly listeners: Set<(request: AgentReviewRequest) => void>;
  readonly waitListeners: Set<(request: AgentReviewRequest, waiting: boolean) => void>;
  /** What waits for the person's own answer, by where it waits: a conversation with everything it asks, or one operation with no round. */
  readonly waiting: Map<string, Set<string>>;
  readonly deciders: Map<string, RegisteredDecider>;
  readonly refreshers: Set<(projectId: string) => Promise<void>>;
  readonly recoverers: Map<string, RecoveryHandler>;
  /** Only for a plugin's operation asked for in this process; a restored one has none, so it can never be approved. */
  readonly authorities: Map<string, ReviewAuthority>;
  readonly stopWatching: Map<string, () => void>;
  // Queue requests are immutable snapshots. Keep only whether the document can be read, scoped to this exact request.
  readonly readableDocuments: WeakMap<AgentReviewRequest, boolean>;
  readonly now: () => Date;
  closed: boolean;
}

export function subscribeQueueRevocations(state: ReviewQueueState): void {
  state.offRevoked = state.permissions.onRevoked(event => {
    for (const [holdKey, hold] of state.runHolds) {
      const matched = (hold.grantId !== undefined && hold.grantId === event.grantId)
        || (hold.scopeKey === event.scopeKey && hold.subjectKeys.includes(event.subjectKey) && (hold.capability === event.capability || event.capability === "*"));
      if (!matched) continue;
      hold.stopped = true;
      for (const [runId, use] of [...hold.stops]) {
        hold.stops.delete(runId);
        void use.stop().catch(() => undefined);
      }
      state.runHolds.delete(holdKey);
    }
  });
}

export function notifyWaitingListeners(state: ReviewQueueState, request: AgentReviewRequest, waiting: boolean): void {
  for (const listener of state.waitListeners) {
    try { listener(structuredClone(request), waiting); }
    catch { /* Telling the person is a projection: it cannot fail the approval itself. */ }
  }
}

export function stopWaitingReview(state: ReviewQueueState, reviewId: string): void {
  const request = state.rows.get(reviewId)?.request, place = request && waitingPlace(request), waiting = place && state.waiting.get(place);
  if (!waiting || !waiting.delete(reviewId) || waiting.size) return;
  state.waiting.delete(place);
  notifyWaitingListeners(state, request, false);
}

export function releaseReview(state: ReviewQueueState, reviewId: string, awaitingEffect = false): void {
  stopWaitingReview(state, reviewId);
  state.stopWatching.get(reviewId)?.();
  state.stopWatching.delete(reviewId);
  state.deciders.delete(reviewId);
  if (!awaitingEffect) state.authorities.delete(reviewId);
}

export function pendingReviewRow(state: ReviewQueueState, reviewId: string): ReviewRow {
  const row = state.rows.get(reviewId);
  if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
  if (row.receipt.status !== "pending") throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
  return row;
}

/** Records a permanent ordinary desktop-app allow in UnifiedPermissionService (Decision 70); refuses C-07 denied apps. */
export async function rememberDesktopAppGrant(state: ReviewQueueState, request: AgentReviewRequest, app: { id: string; label: string }, actor: string, at: string): Promise<void> {
  if (!request.run) throw agentErrors.review_not_permitted("Desktop approval has no originating run", { key: "common.error.forbidden" });
  const scope: PermissionScope = { kind: "home" }, subject: PermissionSubject = { kind: "desktop_app", bundleId: app.id };
  const current = state.permissions.check({ scope, subject, capability: capability.operateSurface, effect: "external_send", caller: subjectCheckCaller(request) });
  if (current.verdict === "deny") throw agentErrors.review_not_permitted("Blocked application cannot be allowed permanently", { key: "workbench.agent-review.error.app-blocked" });
  await state.permissions.recordGrant(personPermissionCaller(actor, null, request.review_id), {
    scope, subjectKey: subjectKeyOf(subject), capability: capability.operateSurface,
    origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: app.label },
    coverage: { kind: "desktop-app", label: app.label, set_by: actor, set_at: at },
  });
}

/** Keeps what the person said yes to for good, for an owner that has to have it kept before it goes on (`askPerson`). A yes that could not be kept is one for this time, and its card says so. */
export async function keepReviewRule(state: ReviewQueueState, request: AgentReviewRequest, permission: ReviewPermission, { decided_by, decided_at }: AgentReviewReceipt): Promise<true | undefined> {
  try { await rememberRuleGrant(state.permissions, permission, request, decided_by!, decided_at!); return true; }
  catch {
    const row = state.rows.get(request.review_id);
    if (row) row.receipt.remember_error = reviewNotice({ code: "agent.delegation_changed", text_key: "workbench.agent-review.error.remember-changed" });
    return undefined;
  }
}

/** Binds a live run's stop hook to a lasting UPS grant so C-09 revocation stops the run immediately. */
export function holdPolicyForRun(state: ReviewQueueState, source: PolicySource, request: AgentReviewRequest, permission: ReviewPermission | undefined, stop: () => Promise<void>) {
  const run = request.run;
  if (!run) throw agentErrors.review_not_permitted("Reused permission belongs to another run", { key: "common.error.forbidden" });
  const check = checkRequestForPolicy(state.permissions, source, request, permission);
  if (!check) throw agentErrors.review_not_permitted("Reused permission belongs to another run", { key: "common.error.forbidden" });
  assertRuleCurrent(state.permissions, source, check);
  const target = policyHoldTarget(source, check);
  let hold = state.runHolds.get(target.key);
  if (!hold || hold.stopped) {
    hold = { grantId: target.grantId, scopeKey: target.scopeKey, subjectKey: target.subjectKey, subjectKeys: target.subjectKeys, capability: target.capability, stopped: false, stops: new Map() };
    state.runHolds.set(target.key, hold);
  }
  const use = hold.stops.get(run.run_id) ?? { stop, claims: new Set<string>() };
  use.claims.add(request.review_id);
  hold.stops.set(run.run_id, use);
  const currentHold = hold;
  return {
    assertCurrent: () => {
      if (currentHold.stopped) throw agentErrors.review_not_permitted("Reused permission was revoked", { key: "workbench.agent-host.error.grant-revoked" });
      assertRuleCurrent(state.permissions, source, check);
    },
    release: () => {
      use.claims.delete(request.review_id);
      if (!currentHold.stopped && !use.claims.size && currentHold.stops.get(run.run_id) === use) {
        currentHold.stops.delete(run.run_id);
        if (!currentHold.stops.size && state.runHolds.get(target.key) === currentHold) state.runHolds.delete(target.key);
      }
    },
  };
}

/** Detaches C-09 active-run stop hooks when a run reaches a terminal state; never deletes lasting UPS grants. */
export function releaseRunHolds(state: ReviewQueueState, runId: string): void {
  for (const [holdKey, hold] of state.runHolds) {
    hold.stops.delete(runId);
    if (!hold.stops.size) state.runHolds.delete(holdKey);
  }
}

/** Use the original settled receipts. A saved but undelivered approval does not count as use. */
export function recentReviewAuthorizationUses(state: ReviewQueueState): Map<string, string> {
  const uses = new Map<string, string>();
  for (const { receipt } of state.rows.values()) {
    const { source, decided_at, effect_settled, status } = receipt;
    if (status !== "approved" || !effect_settled || !decided_at || !source) continue;
    const id = source.kind === "delegation" ? source.delegation.id : source.kind === "policy" ? source.id : undefined;
    if (id && decided_at > (uses.get(id) ?? "")) uses.set(id, decided_at);
  }
  return uses;
}

export function listReviews(state: ReviewQueueState, projectId: string, status?: AgentReviewStatus): AgentReviewRequest[] {
  return [...state.rows.values()]
    .filter((row) => row.request.project_id === projectId
      && (status === undefined || row.receipt.status === status))
    .map((row) => structuredClone(row.request))
    .sort((left, right) => compareCodeUnits(left.requested_at, right.requested_at));
}

/** Task providers only need IDs. Scan once without copying any of the proposals. */
export function pendingReviewIds(state: ReviewQueueState, owner: Pick<AgentSessionOwner, "project_id" | "plugin_id" | "install_id">, sessionIds: readonly string[]) {
  const sessions = new Set(sessionIds), matches = new Map<string, string[]>();
  for (const row of state.rows.values()) {
    const { run, reference, review_id } = row.request;
    if (!run || !sessions.has(run.session_id) || review_id.length > 200 || reference.owner.kind !== "agent-review"
      || reference.owner.project_id !== owner.project_id || reference.owner.plugin_id !== owner.plugin_id
      || reference.owner.install_id !== owner.install_id || row.receipt.status !== "pending") continue;
    const ids = matches.get(run.session_id) ?? [];
    ids.push(review_id);
    matches.set(run.session_id, ids);
  }
  return Array.from(matches, ([session_id, ids]) => ({ session_id, ids }));
}

export function getReviewRequest(state: ReviewQueueState, reviewId: string): AgentReviewRequest | null {
  const row = state.rows.get(reviewId);
  return row ? structuredClone(row.request) : null;
}

export function getReviewReceipt(state: ReviewQueueState, reviewId: string): AgentReviewReceipt | null {
  const row = state.rows.get(reviewId);
  return row ? structuredClone(row.receipt) : null;
}

/** Used only after the original work owner checked the local person and the review's exact scope. */
export function delegationChoiceOf(state: ReviewQueueState, reviewId: string, version: string): { choice: AgentDelegationActionChoice; assertPending(): void } | undefined {
  const row = pendingReviewRow(state, reviewId), handler = state.deciders.get(reviewId);
  if (row.request.reference.version !== version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
  if (!handler?.delegationChoice) return undefined;
  if (state.claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
  requireSynchronous(handler.assertApprovalCurrent?.());
  const choice = handler.delegationChoice();
  return choice && { choice: structuredClone(choice), assertPending: () => {
    if (state.claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    if (pendingReviewRow(state, reviewId) !== row || state.deciders.get(reviewId) !== handler || handler.delegationChoice?.() !== choice) {
      throw agentErrors.pending_not_open("Original approval request expired", { key: "workbench.agent-review.error.permission-stale" });
    }
  } };
}

/** A person can use the original pending operation as the candidate for a later round. */
export function exactPermissionOf(state: ReviewQueueState, reviewId: string, version: string) {
  const row = pendingReviewRow(state, reviewId), handler = state.deciders.get(reviewId);
  if (row.request.reference.version !== version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
  if (state.claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
  const held = handler?.exactPermission?.();
  if (!held) return undefined;
  return { title: held.title, scope: structuredClone(held.scope), subject: structuredClone(held.work.permission.subject),
    beforeEffect: held.control.beforeEffect, assertCurrent: held.control.assertCurrent, assertPending: () => {
    if (state.claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    if (pendingReviewRow(state, reviewId) !== row || state.deciders.get(reviewId) !== handler || handler?.exactPermission?.() !== held) {
      throw agentErrors.pending_not_open("Original approval request expired", { key: "workbench.agent-review.error.permission-stale" });
    }
  } };
}

function canReadDocument(state: ReviewQueueState, request: AgentReviewRequest): boolean {
  const known = state.readableDocuments.get(request);
  if (known !== undefined) return known;
  const readable = isReviewDocumentReadable(request.document);
  state.readableDocuments.set(request, readable);
  return readable;
}

export function reviewDecisionProjection(state: ReviewQueueState, reviewId: string): Promise<() => AgentReviewDecisions> {
  return projectReviewDecisions(reviewId, state.rows, state.claims, state.deciders, state.authorities, req => canReadDocument(state, req));
}

/** Consult the original decision, never a handler. Another submission or actor cannot certify a lost reply. */
export async function readSubmittedDecision(state: ReviewQueueState, request: AgentReviewRequest, submissionId: string, actorId: string): Promise<AgentReviewReceipt | "not_saved" | undefined> {
  if (!state.decisionStore) return undefined;
  const id = request.review_id, row = state.rows.get(id);
  if (row?.receipt.status === "pending") {
    // A claim covers both an in-flight save and one whose outcome is still unknown. Absence
    // is conclusive only for the same open proposal with no claim and no decision of any kind.
    if (state.claims.has(id) || row.receipt.decision_save_error || !isDeepStrictEqual(row.request.reference, request.reference)) return undefined;
    const decision = await state.decisionStore.read(request.reference);
    return !decision && state.rows.get(id) === row && row.receipt.status === "pending"
      && !state.claims.has(id) && !row.receipt.decision_save_error ? "not_saved" : undefined;
  }
  const saved = await state.decisionStore.read(request.reference, submissionId);
  if (saved?.record.source.kind !== "person" || saved.record.source.actor_id !== actorId) return undefined;
  const current = state.rows.get(request.review_id);
  if (!current || !isDeepStrictEqual(current.request.reference, saved.record.reference) || current.receipt.status === "pending") return undefined;
  return getReviewReceipt(state, request.review_id) ?? undefined;
}

/** Reuse owner reads, then project all rows together against current queue, handler and installation facts. */
export async function readManyReviews(state: ReviewQueueState, reviewIds: readonly string[]): Promise<AgentReviewRow[]> {
  const projections = await Promise.all(reviewIds.map(id => reviewDecisionProjection(state, id)));
  return reviewIds.flatMap((id, index) => {
    const request = getReviewRequest(state, id);
    const decision = state.rows.get(id)?.decision;
    return request ? [{ request, decisions: projections[index]!(), receipt: getReviewReceipt(state, id) ?? undefined,
      ...(decision ? { decision: structuredClone(decision) } : {}) }] : [];
  });
}
