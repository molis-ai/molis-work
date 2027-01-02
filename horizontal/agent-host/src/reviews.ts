import { subjectKeyOf, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type {
  AgentReviewBatchInput,
  AgentReviewBatchResult,
  AgentReviewDecisionInput,
  AgentReviewDecisions,
  AgentReviewQueueApi,
  AgentReviewReceipt,
  AgentReviewRecoveryInput,
  AgentReviewRecoveryView,
  AgentReviewRequest,
  AgentReviewRow,
  AgentReviewStatus,
  AgentSessionOwner,
  ReviewDecisionSource,
  AgentSend,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import { keptUnder, sendPermission, type ReviewDecisionControl, type ReviewDecisionStore, type ReviewPermission, type StoredReviewDecision } from "./review-decisions.js";
import {
  deciderRow,
  matchSurfaceGrant,
  matchRuleGrant,
  personPermissionCaller,
  refusedByRule,
  pluginOperation,
  type DecisionBoundary,
  type DecisionClaim,
  type DecisionOwner,
  type HistoricalDecision,
  type PolicySource,
  type QueueNotice,
  type RecoveryHandler,
  type RecoveryObserver,
  type ReviewAuthority,
  type ReviewDecisionCommit,
  type ReviewSettlementListener,
} from "./review-helpers.js";
import {
  getReviewReceipt,
  getReviewRequest,
  holdPolicyForRun,
  keepReviewRule,
  listReviews,
  pendingReviewIds,
  readManyReviews,
  readSubmittedDecision,
  recentReviewAuthorizationUses,
  releaseRunHolds,
  rememberDesktopAppGrant,
  reviewDecisionProjection,
  subscribeQueueRevocations,
  waitingPlace,
  type ReviewQueueState,
} from "./review-queries.js";
import {
  acknowledgeReview,
  admitReview,
  awaitReviewPerson,
  cancelPendingReviews,
  cancelReview,
  confirmReviewDecisionClosed,
  consumeReviewApproval,
  inspectReviewRecovery,
  markDeliveryFailed,
  markRememberFailed,
  markReviewUncertain,
  recordReviewReconciliation,
  recoverReview,
  refreshReviews,
  reopenReviewReconciliation,
  respondManyReviews,
  respondReview,
  restoreRecordedReviewDecision,
  restoreReviewDecision,
  restoreUnreadableReviewDecision,
  settleReview,
} from "./review-settlement.js";

export { waitingPlace };

/** Ongoing authority boundary for later steps answered on the same card (stripped of single-request submissionId and finished-action beforeEffect). */
const reusableBoundary = (given: DecisionBoundary | undefined): DecisionBoundary | undefined => {
  const boundary = given?.laterSteps ?? given;
  return boundary?.assertCurrent || boundary?.beforeSave
    ? { ...(boundary.assertCurrent ? { assertCurrent: boundary.assertCurrent } : {}), ...(boundary.beforeSave ? { beforeSave: boundary.beforeSave } : {}) }
    : undefined;
};

/** Host-owned approval queue. Only a recorded decision releases an effect via `consumeApproval`. */
export class AgentReviewQueue implements AgentReviewQueueApi {
  readonly #state: ReviewQueueState;
  readonly #boundaries = new Map<string, DecisionBoundary>();

  constructor(options: { now?: () => Date; decisions?: ReviewDecisionStore; permissions: UnifiedPermissionService }) {
    if (!options?.permissions) throw agentErrors.review_not_permitted("Review queue requires the permission service", { key: "common.error.forbidden" });
    this.#state = {
      permissions: options.permissions,
      runHolds: new Map(),
      claims: new Map(),
      decisionStore: options.decisions,
      rows: new Map(),
      consumed: new Set(),
      settlements: new Set(),
      listeners: new Set(),
      waitListeners: new Set(),
      waiting: new Map(),
      deciders: new Map(),
      refreshers: new Set(),
      recoverers: new Map(),
      authorities: new Map(),
      stopWatching: new Map(),
      readableDocuments: new WeakMap(),
      now: options.now ?? (() => new Date()),
      closed: false,
    };
    subscribeQueueRevocations(this.#state);
  }

  /** The bound UnifiedPermissionService backing lasting grants, once grants, and C-09 revocations. */
  get permissions(): UnifiedPermissionService { return this.#state.permissions; }

  /** Bound by the one Home execution owner; a queue without durable storage cannot accept decisions. */
  bindDecisionStore(store: ReviewDecisionStore): void { this.#state.decisionStore = store; this.#state.alone = undefined; }

  /** Binds the Host's one UnifiedPermissionService so lasting command/desktop grants and C-09 revocations share one store. */
  bindPermissions(service: UnifiedPermissionService): void {
    if (this.#state.permissions === service) return;
    this.#state.offRevoked?.();
    this.#state.permissions = service;
    subscribeQueueRevocations(this.#state);
  }

  /** Records a permanent ordinary desktop-app allow in UnifiedPermissionService (Decision 70); refuses C-07 denied apps. */
  rememberDesktopApp(request: AgentReviewRequest, app: { id: string; label: string }, actor: string, at: string): Promise<void> {
    return rememberDesktopAppGrant(this.#state, request, app, actor, at);
  }

  /** Keeps what the person said yes to for good, for an owner that has to have it kept before it goes on (`askPerson`). A yes that could not be kept is one for this time, and its card says so. */
  keepRule(request: AgentReviewRequest, permission: ReviewPermission, receipt: AgentReviewReceipt): Promise<true | undefined> {
    return keepReviewRule(this.#state, request, permission, receipt);
  }

  /** What a lasting yes said of the sends its card named: let, or left to be asked about each time. Either way it is answered, and not offered again. */
  async keepSends(request: AgentReviewRequest, sends: readonly AgentSend[], lets: boolean, receipt: AgentReviewReceipt): Promise<void> {
    for (const send of sends) {
      const permission = sendPermission(request.project_id, send);
      if (lets) await this.keepRule(request, permission, receipt);
      else await this.#state.permissions.setAnswer(personPermissionCaller(receipt.decided_by!, request.project_id, request.review_id),
        { scope: permission.scope, subjectKey: subjectKeyOf(permission.subject), capability: keptUnder(permission), answer: "ask" }).catch(() => undefined);
    }
  }

  matchSurface(projectId: string, pluginId: string, subject: Parameters<typeof matchSurfaceGrant>[3]): ReturnType<typeof matchSurfaceGrant> {
    return matchSurfaceGrant(this.#state.permissions, projectId, pluginId, subject);
  }

  /**
   * The one automatic answer a command, MCP tool or file write can have (105-1a): for a command, the person's lasting allow of exactly this plan
   * or of it with another file (115-2), or the project's efficient workspace tier while the command stays inside a working system sandbox
   * (`sandboxed`, the Host's own report), a dependency download from the package sources included;
   * for a write into the round's own read-write folder, that folder while it stays read-write (spec §5.9 item 38); for a step on a page served
   * from this computer, the same workspace tier (Decision 138). Anything else is asked.
   */
  matchRule(permission: ReviewPermission, sandboxed: boolean): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
    return matchRuleGrant(this.#state.permissions, permission, sandboxed, this.#state.now);
  }

  /** The person's own "don't allow" of this, which answers it without them (`refusedByRule`). */
  refusal(permission: ReviewPermission): PolicySource | undefined { return refusedByRule(this.#state.permissions, permission, this.#state.now); }

  /** Binds a live run's stop hook to a lasting UPS grant so C-09 revocation stops the run immediately. */
  holdForRun(source: PolicySource, request: AgentReviewRequest, permission: ReviewPermission | undefined, stop: () => Promise<void>) {
    return holdPolicyForRun(this.#state, source, request, permission, stop);
  }

  /** Detaches C-09 active-run stop hooks when a run reaches a terminal state; never deletes lasting UPS grants. */
  releaseRun(runId: string): void { releaseRunHolds(this.#state, runId); }

  /** Only the final Host shutdown closes a shared queue, after execution owners finish settling. */
  close(): void {
    this.#state.closed = true;
    // What waited goes on waiting after a restart, so nobody hears that it stopped.
    this.#state.waitListeners.clear();
    for (const row of this.#state.rows.values()) this.cancel(row.request.review_id, { code: "actions.host_closed", text_key: "workbench.agent-review.error.wait-closed" });
    this.#state.offRevoked?.();
    this.#state.offRevoked = undefined;
    this.#state.runHolds.clear();
    this.#state.deciders.clear();
    this.#state.authorities.clear();
    this.#state.recoverers.clear();
    this.#state.refreshers.clear();
    this.#state.listeners.clear();
    this.#state.waitListeners.clear();
    this.#state.waiting.clear();
    this.#state.settlements.clear();
    this.#state.claims.clear();
    this.#boundaries.clear();
  }

  /** Query execution owners before presenting receipts; this never dispatches work. */
  registerRefresh(handler: (projectId: string) => Promise<void>): () => void {
    this.#state.refreshers.add(handler);
    return () => { this.#state.refreshers.delete(handler); };
  }

  refresh(projectId: string, onIncomplete?: () => void): Promise<void> { return refreshReviews(this.#state, projectId, onIncomplete); }

  /** Use the original settled receipts. A saved but undelivered approval does not count as use. */
  recentAuthorizationUses() { return recentReviewAuthorizationUses(this.#state); }

  /** Only a Host caller supplies current facts; Plugins receive no recovery capability. */
  registerRecoveryHandler(reviewId: string, handler: RecoveryHandler): void { this.#state.recoverers.set(reviewId, handler); }

  inspectRecovery(reviewId: string, observe: RecoveryObserver): Promise<AgentReviewRecoveryView> {
    return inspectReviewRecovery(this.#state, reviewId, observe);
  }

  recover(input: AgentReviewRecoveryInput, observe: RecoveryObserver, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView> {
    return recoverReview(this.#state, input, observe, control);
  }

  recordReconciliation(reviewId: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>): void {
    recordReviewReconciliation(this.#state, reviewId, value);
  }

  restoreDecision(request: AgentReviewRequest, decision: HistoricalDecision | null): void {
    restoreReviewDecision(this.#state, request, decision);
  }

  restoreRecordedDecision(saved: StoredReviewDecision): void { restoreRecordedReviewDecision(this.#state, saved); }

  restoreUnreadableDecision(request: AgentReviewRequest, restoreMissing?: DecisionClaim["restoreMissing"]): void {
    restoreUnreadableReviewDecision(this.#state, request, restoreMissing);
  }

  /**
   * An adapter asks for permission. This never grants anything by itself. A plugin's Host operation names the installation
   * that started it, which must hold `review:<kind>` now and again when a person approves (PG-009). It waits for the person from now on,
   * unless its owner first tries an answer that needs no one (`automatic`) and says so afterwards with `awaitPerson`.
   */
  request(request: AgentReviewRequest, authority?: ReviewAuthority, cancelPendingEffect?: () => void, automatic = false): AgentReviewRequest {
    const kind = pluginOperation(request);
    if (kind && (!authority || authority.plugin_id !== request.plugin_id || authority.kind !== kind || !authority.holds())) {
      throw agentErrors.review_not_permitted(`Plugin ${request.plugin_id} does not hold review:${kind}`, { key: "workbench.agent-review.error.permission-missing" });
    }
    const stored = admitReview(this.#state, request, kind ? authority : undefined, cancelPendingEffect);
    if (!automatic) this.awaitPerson(stored.review_id);
    return stored;
  }

  /** No automatic answer came: only the person can answer this one now. */
  awaitPerson(reviewId: string): void { awaitReviewPerson(this.#state, reviewId); }

  /** What still waits for the person's own answer here, by its review. */
  awaitedAt(place: string): readonly string[] { return [...this.#state.waiting.get(place) ?? []]; }

  /** Hears when a conversation, or an operation with no round, starts and stops waiting for the person, however many answers it asks for. */
  observeWaiting(listener: (request: AgentReviewRequest, waiting: boolean) => void): () => void {
    this.#state.waitListeners.add(listener);
    return () => { this.#state.waitListeners.delete(listener); };
  }

  /**
   * Host-only dispatch to the execution owner; never exposed as a Plugin capability. An automatic answer (a standing rule, the
   * workspace tier) is the owner's to find from the original proposal, through `respondAutomatically`.
   */
  registerDecisionHandler(reviewId: string, handler: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt>, owner: DecisionOwner = {}): void {
    deciderRow(this.#state.rows.get(reviewId), this.#state.deciders.has(reviewId));
    this.#state.deciders.set(reviewId, { ...owner, respond: handler });
  }

  /** Caller authority boundary of a decision currently in flight, reused for later steps answered on the same card (`S-answered-together`). */
  decisionBoundary(reviewId: string): DecisionBoundary | undefined {
    return this.#boundaries.get(reviewId);
  }

  respond(input: AgentReviewDecisionInput, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
    const held = reusableBoundary(boundary);
    if (held) this.#boundaries.set(input.review_id, held);
    return respondReview(this.#state, input, { kind: "person", actor_id: input.actor_id }, boundary)
      .finally(() => { if (held && this.#boundaries.get(input.review_id) === held) this.#boundaries.delete(input.review_id); });
  }

  respondMany(batch: AgentReviewBatchInput, boundary?: DecisionBoundary): Promise<AgentReviewBatchResult[]> {
    const held = reusableBoundary(boundary);
    if (held) for (const item of batch.items) this.#boundaries.set(item.review_id, held);
    return respondManyReviews(this.#state, batch, boundary)
      .finally(() => { if (held) for (const item of batch.items) if (this.#boundaries.get(item.review_id) === held) this.#boundaries.delete(item.review_id); });
  }

  /** Only the trusted execution owner may consume a matched permission for the exact original request. */
  respondAutomatically(request: AgentReviewRequest, source: Extract<ReviewDecisionSource, { kind: "policy" }>, assertCurrent: () => void,
    beforeEffect?: () => void | Promise<void>, decision: AgentReviewDecisionInput["decision"] = "approve"): Promise<AgentReviewReceipt> {
    return respondReview(this.#state, { review_id: request.review_id, version: request.reference.version, decision, actor_id: source.set_by },
      source, { assertCurrent, ...(beforeEffect ? { beforeEffect: async () => { await beforeEffect(); } } : {}) });
  }

  /** The original handler owns settlement until it returns; refresh must not race its final receipt. */
  isDeciding(reviewId: string): boolean { return this.#state.claims.get(reviewId)?.responding === true; }

  deliveryFailed(reviewId: string, message: QueueNotice): AgentReviewReceipt { return markDeliveryFailed(this.#state, reviewId, message); }

  rememberFailed(reviewId: string, message: QueueNotice): void { markRememberFailed(this.#state, reviewId, message); }

  /** Only an owner observing the original pending/dispatch may confirm that a saved decision is closed. */
  confirmDecisionClosed(reviewId: string): void { confirmReviewDecisionClosed(this.#state, reviewId); }

  /** One stale pending must not withdraw unrelated operations in the same run. */
  cancel(reviewId: string, reason: QueueNotice | null): void { cancelReview(this.#state, reviewId, reason); }

  list(projectId: string, status?: AgentReviewStatus): AgentReviewRequest[] { return listReviews(this.#state, projectId, status); }

  /** Task providers only need IDs. Scan once without copying any of the proposals. */
  pendingIds(owner: Pick<AgentSessionOwner, "project_id" | "plugin_id" | "install_id">, sessionIds: readonly string[]) {
    return pendingReviewIds(this.#state, owner, sessionIds);
  }

  get(reviewId: string): AgentReviewRequest | null { return getReviewRequest(this.#state, reviewId); }

  receipt(reviewId: string): AgentReviewReceipt | null { return getReviewReceipt(this.#state, reviewId); }

  async decisions(reviewId: string): Promise<AgentReviewDecisions> { return (await reviewDecisionProjection(this.#state, reviewId))(); }

  /** Consult the original decision, never a handler. Another submission or actor cannot certify a lost reply. */
  submitted(request: AgentReviewRequest, submissionId: string, actorId: string): Promise<AgentReviewReceipt | "not_saved" | undefined> {
    return readSubmittedDecision(this.#state, request, submissionId, actorId);
  }

  /** Reuse owner reads, then project all rows together against current queue, handler and installation facts. */
  readMany(reviewIds: readonly string[]): Promise<AgentReviewRow[]> { return readManyReviews(this.#state, reviewIds); }

  observe(listener: (request: AgentReviewRequest) => void): () => void {
    this.#state.listeners.add(listener);
    return () => { this.#state.listeners.delete(listener); };
  }

  /** UI invalidation after an execution owner records a new outcome; never replays history. */
  observeSettlement(listener: ReviewSettlementListener): () => void {
    this.#state.settlements.add(listener);
    return () => { this.#state.settlements.delete(listener); };
  }

  consumeApproval(reviewId: string): AgentReviewRequest { return consumeReviewApproval(this.#state, reviewId); }

  /** Record what really happened after an approved effect ran. */
  settle(reviewId: string, outcome: { ok: boolean; error?: QueueNotice }, options?: { restored?: boolean }): AgentReviewReceipt {
    return settleReview(this.#state, reviewId, outcome, !options?.restored);
  }

  /** The execution owner verified cancellation AND a not-dispatched receipt; no workspace change was possible. */
  settleNotDispatched(reviewId: string, error: QueueNotice): AgentReviewReceipt {
    if (this.#state.rows.get(reviewId)?.receipt.status === "approved") this.#state.consumed.add(reviewId);
    return settleReview(this.#state, reviewId, { ok: false, error }, false);
  }

  uncertain(reviewId: string, reason: QueueNotice, options?: { restored?: boolean; /** `AgentReviewReceipt.holds_session`. */ holds?: string }): void {
    markReviewUncertain(this.#state, reviewId, reason, options);
  }

  /** A person looked at how the place stands and goes on: the outcome stays unknown, and only the hold on the folder ends. */
  acknowledge(reviewId: string, value: NonNullable<AgentReviewReceipt["acknowledged"]>, options?: { restored?: boolean }): void {
    acknowledgeReview(this.#state, reviewId, value, options);
  }

  /** SUP-04: undo a manual not-happened closure, returning the review to uncertain state without replaying the effect. */
  reopenReconciliation(reviewId: string, reason: QueueNotice, options?: { restored?: boolean }): void {
    reopenReviewReconciliation(this.#state, reviewId, reason, options);
  }

  /** Withdraw everything still pending for one run, e.g. when the user stops it. */
  cancelPending(runId: string, reason: QueueNotice = { code: "actions.cancelled", text_key: "common.workspaces.cancelled" }): number {
    return cancelPendingReviews(this.#state, runId, reason);
  }
}
