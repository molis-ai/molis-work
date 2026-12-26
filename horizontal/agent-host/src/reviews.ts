import { agentErrors } from "./errors.js";
import { isDeepStrictEqual } from "node:util";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { compareCodeUnits, isReviewDocumentReadable } from "@molis-ai/molis-work-plugin-sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf, type PermissionScope, type PermissionSubject, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type {
  AgentReviewDecisionInput,
  AgentDelegationActionChoice,
  AgentReviewDecisions,
  AgentReviewQueueApi,
  AgentReviewBatchInput,
  AgentReviewBatchResult,
  AgentReviewReceipt,
  AgentReviewRecoveryInput,
  AgentReviewRecoveryView,
  AgentReviewRequest,
  AgentReviewRow,
  AgentReviewStatus,
  AgentSessionOwner,
  ReviewDecisionSource,
  ReviewDecisionRecord,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ReviewDecisionControl, ReviewDecisionEntry, ReviewDecisionSave, ReviewDecisionStore, StoredReviewDecision } from "./review-decisions.js";
import type { ReviewPermission } from "./review-decisions.js";
import {
  assertAdmissibleReview,
  assertRuleCurrent,
  checkRequestForPolicy,
  deciderRow,
  executeRespondOne,
  failedEffect,
  matchDesktopAppGrant,
  matchRuleGrant,
  personPermissionCaller,
  pluginOperation,
  policyHoldTarget,
  projectDecisionReceipt,
  projectReviewDecisions,
  returnedChoice,
  rememberRuleGrant,
  reviewNotice,
  subjectCheckCaller,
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
  type ReviewRow,
  type ReviewSettlementListener,
  type RunHold,
} from "./review-helpers.js";

/** Where a review waits: its conversation, the external session whose tool asks, or itself when neither asked for it. */
export const waitingPlace = ({ run, operation, review_id }: AgentReviewRequest): string => run?.session_id ?? ((operation?.kind === "external-session" && operation.session_id) || review_id);

/** Host-owned approval queue. Only a recorded decision releases an effect via `consumeApproval`. */
export class AgentReviewQueue implements AgentReviewQueueApi {
  #permissions: UnifiedPermissionService;
  #offRevoked?: () => void;
  readonly #runHolds = new Map<string, RunHold>();
  readonly #claims = new Map<string, DecisionClaim>();
  #decisionStore?: ReviewDecisionStore;
  #alone?: Promise<void> | undefined;
  readonly #rows = new Map<string, ReviewRow>();
  readonly #consumed = new Set<string>();
  readonly #settlements = new Set<ReviewSettlementListener>();
  readonly #listeners = new Set<(request: AgentReviewRequest) => void>();
  readonly #waitListeners = new Set<(request: AgentReviewRequest, waiting: boolean) => void>();
  /** What waits for the person's own answer, by where it waits: a conversation with everything it asks, or one operation with no round. */
  readonly #waiting = new Map<string, Set<string>>();
  readonly #deciders = new Map<string, DecisionOwner & { respond: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt> }>();
  readonly #refreshers = new Set<(projectId: string) => Promise<void>>();
  readonly #recoverers = new Map<string, RecoveryHandler>();
  /** Only for a plugin's operation asked for in this process; a restored one has none, so it can never be approved. */
  readonly #authorities = new Map<string, ReviewAuthority>();
  readonly #stopWatching = new Map<string, () => void>();
  readonly #now: () => Date;
  #closed = false;

  constructor(options: { now?: () => Date; decisions?: ReviewDecisionStore; permissions: UnifiedPermissionService }) {
    if (!options?.permissions) throw agentErrors.review_not_permitted("Review queue requires the permission service", { key: "common.error.forbidden" });
    this.#now = options.now ?? (() => new Date());
    this.#decisionStore = options.decisions;
    this.#permissions = options.permissions;
    this.#subscribeRevocations();
  }

  /** The bound UnifiedPermissionService backing lasting grants, once grants, and C-09 revocations. */
  get permissions(): UnifiedPermissionService { return this.#permissions; }

  /** Bound by the one Home execution owner; a queue without durable storage cannot accept decisions. */
  bindDecisionStore(store: ReviewDecisionStore): void { this.#decisionStore = store; this.#alone = undefined; }

  /** Binds the Host's one UnifiedPermissionService so lasting command/desktop grants and C-09 revocations share one store. */
  bindPermissions(service: UnifiedPermissionService): void {
    if (this.#permissions === service) return;
    this.#offRevoked?.();
    this.#permissions = service;
    this.#subscribeRevocations();
  }

  #subscribeRevocations(): void {
    this.#offRevoked = this.#permissions.onRevoked(event => {
      for (const [holdKey, hold] of this.#runHolds) {
        const matched = (hold.grantId !== undefined && hold.grantId === event.grantId)
          || (hold.scopeKey === event.scopeKey && hold.subjectKeys.includes(event.subjectKey) && (hold.capability === event.capability || event.capability === "*"));
        if (!matched) continue;
        hold.stopped = true;
        for (const [runId, use] of [...hold.stops]) {
          hold.stops.delete(runId);
          void use.stop().catch(() => undefined);
        }
        this.#runHolds.delete(holdKey);
      }
    });
  }

  /** Records a permanent ordinary desktop-app allow in UnifiedPermissionService (Decision 70); refuses C-07 denied apps. */
  async rememberDesktopApp(request: AgentReviewRequest, app: { id: string; label: string }, actor: string, at: string): Promise<void> {
    if (!request.run) throw agentErrors.review_not_permitted("Desktop approval has no originating run", { key: "common.error.forbidden" });
    const scope: PermissionScope = { kind: "home" }, subject: PermissionSubject = { kind: "desktop_app", bundleId: app.id };
    const current = this.#permissions.check({ scope, subject, capability: capability.operateSurface, effect: "external_send", caller: subjectCheckCaller(request) });
    if (current.verdict === "deny") throw agentErrors.review_not_permitted("Blocked application cannot be allowed permanently", { key: "workbench.agent-review.error.app-blocked" });
    await this.#permissions.recordGrant(personPermissionCaller(actor, null, request.review_id), {
      scope, subjectKey: subjectKeyOf(subject), capability: capability.operateSurface,
      origin: "explicit_grant", source: "approval_card", subjectLabel: { literal: app.label },
      coverage: { kind: "desktop-app", label: app.label, set_by: actor, set_at: at },
    });
  }

  /** Keeps what the person said yes to for good, for an owner that has to have it kept before it goes on (`askPerson`). A yes that could not be kept is one for this time, and its card says so. */
  async keepRule(request: AgentReviewRequest, permission: ReviewPermission, { decided_by, decided_at }: AgentReviewReceipt): Promise<true | undefined> {
    try { await rememberRuleGrant(this.#permissions, permission, request, decided_by!, decided_at!); return true; }
    catch { this.rememberFailed(request.review_id, { code: "agent.delegation_changed", text_key: "workbench.agent-review.error.remember-changed" }); return undefined; }
  }

  matchDesktopApp(projectId: string, pluginId: string, bundleId: string): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
    return matchDesktopAppGrant(this.#permissions, projectId, pluginId, bundleId);
  }

  /**
   * The one automatic answer a command, MCP tool or file write can have (105-1a): for a command, the person's lasting allow of exactly this plan
   * or of it with another file (115-2), or the project's efficient workspace tier while the command stays inside a working system sandbox
   * (`sandboxed`, the Host's own report), a dependency download from the package sources included;
   * for a write into the round's own read-write folder, that folder while it stays read-write (spec §5.9 item 38). Anything else is asked.
   */
  matchRule(permission: ReviewPermission, sandboxed: boolean): Promise<{ source: PolicySource; assertCurrent(): void } | undefined> {
    return matchRuleGrant(this.#permissions, permission, sandboxed, this.#now);
  }

  /** Binds a live run's stop hook to a lasting UPS grant so C-09 revocation stops the run immediately. */
  holdForRun(source: PolicySource, request: AgentReviewRequest, permission: ReviewPermission | undefined, stop: () => Promise<void>) {
    const run = request.run;
    if (!run) throw agentErrors.review_not_permitted("Reused permission belongs to another run", { key: "common.error.forbidden" });
    const check = checkRequestForPolicy(this.#permissions, source, request, permission);
    if (!check) throw agentErrors.review_not_permitted("Reused permission belongs to another run", { key: "common.error.forbidden" });
    assertRuleCurrent(this.#permissions, source, check);
    const target = policyHoldTarget(source, check);
    let hold = this.#runHolds.get(target.key);
    if (!hold || hold.stopped) {
      hold = { grantId: target.grantId, scopeKey: target.scopeKey, subjectKey: target.subjectKey, subjectKeys: target.subjectKeys, capability: target.capability, stopped: false, stops: new Map() };
      this.#runHolds.set(target.key, hold);
    }
    const use = hold.stops.get(run.run_id) ?? { stop, claims: new Set<string>() };
    use.claims.add(request.review_id);
    hold.stops.set(run.run_id, use);
    const currentHold = hold;
    return {
      assertCurrent: () => {
        if (currentHold.stopped) throw agentErrors.review_not_permitted("Reused permission was revoked", { key: "workbench.agent-host.error.grant-revoked" });
        assertRuleCurrent(this.#permissions, source, check);
      },
      release: () => {
        use.claims.delete(request.review_id);
        if (!currentHold.stopped && !use.claims.size && currentHold.stops.get(run.run_id) === use) {
          currentHold.stops.delete(run.run_id);
          if (!currentHold.stops.size && this.#runHolds.get(target.key) === currentHold) this.#runHolds.delete(target.key);
        }
      },
    };
  }

  /** Detaches C-09 active-run stop hooks when a run reaches a terminal state; never deletes lasting UPS grants. */
  releaseRun(runId: string): void {
    for (const [holdKey, hold] of this.#runHolds) {
      hold.stops.delete(runId);
      if (!hold.stops.size) this.#runHolds.delete(holdKey);
    }
  }

  /** Only the final Host shutdown closes a shared queue, after execution owners finish settling. */
  close(): void {
    this.#closed = true;
    // What waited goes on waiting after a restart, so nobody hears that it stopped.
    this.#waitListeners.clear();
    for (const row of this.#rows.values()) this.cancel(row.request.review_id, { code: "actions.host_closed", text_key: "workbench.agent-review.error.wait-closed" });
    this.#offRevoked?.();
    this.#offRevoked = undefined;
    this.#runHolds.clear();
    this.#deciders.clear();
    this.#authorities.clear();
    this.#recoverers.clear();
    this.#refreshers.clear();
    this.#listeners.clear();
    this.#waitListeners.clear();
    this.#waiting.clear();
    this.#settlements.clear();
    this.#claims.clear();
  }

  /** Query execution owners before presenting receipts; this never dispatches work. */
  registerRefresh(handler: (projectId: string) => Promise<void>): () => void {
    this.#refreshers.add(handler);
    return () => { this.#refreshers.delete(handler); };
  }

  async refresh(projectId: string): Promise<void> {
    for (const [id, claim] of this.#claims) {
      const request = this.get(id);
      if (!claim.unknown || !request || request.project_id !== projectId || !this.#decisionStore) continue;
      claim.refreshing ??= this.#refreshDecision(request, claim).finally(() => { delete claim.refreshing; });
      await claim.refreshing;
    }
    await (this.#alone ??= this.#bringBackAlone().catch(error => { this.#alone = undefined; throw error; }));
    await Promise.all([...this.#refreshers].map(handler => handler(projectId)));
  }

  /** What the Host itself asked and was answered before this process: no execution owner has it, so the queue reads it back once. What was let then is long over. */
  async #bringBackAlone(): Promise<void> {
    for (const saved of await this.#decisionStore?.alone() ?? []) {
      const { review_id } = saved.request;
      if (this.#rows.has(review_id)) continue;
      // One that cannot be shown any more keeps no other space from its approvals.
      try {
        this.restoreRecordedDecision(saved);
        if (saved.record.decision === "approve") this.settle(review_id, { ok: true }, { restored: true }); else this.confirmDecisionClosed(review_id);
      } catch (error) { hostLog.warn("agent-host", "decision_not_shown", error, { review_id }); }
    }
  }

  /** Use the original settled receipts. A saved but undelivered approval does not count as use. */
  recentAuthorizationUses() {
    const uses = new Map<string, string>();
    for (const { receipt } of this.#rows.values()) {
      const { source, decided_at, effect_settled, status } = receipt;
      if (status !== "approved" || !effect_settled || !decided_at || !source) continue;
      const id = source.kind === "delegation" ? source.delegation.id : source.kind === "policy" ? source.id : undefined;
      if (id && decided_at > (uses.get(id) ?? "")) uses.set(id, decided_at);
    }
    return uses;
  }

  async #refreshDecision(request: AgentReviewRequest, claim: DecisionClaim): Promise<void> {
    try {
      const saved = await this.#decisionStore!.read(request.reference);
      if (this.#claims.get(request.review_id) !== claim) return;
      if (saved) { this.restoreRecordedDecision(saved); return; }
      const historical = await claim.restoreMissing?.();
      if (this.#claims.get(request.review_id) !== claim) return;
      if (historical) {
        if (!isDeepStrictEqual(historical.request.reference, request.reference)) throw agentErrors.review_version_changed("Historical decision does not match the request", { key: "workbench.agent-review.error.decision-mismatch" });
        this.#projectHistoricalDecision(historical.request, historical.decision);
      }
      this.#claims.delete(request.review_id); delete this.#rows.get(request.review_id)!.receipt.decision_save_error;
    } catch { /* This row stays blocked; other original operations can still be read. */ }
  }

  /** Only a Host caller supplies current facts; Plugins receive no recovery capability. */
  registerRecoveryHandler(reviewId: string, handler: RecoveryHandler): void {
    this.#recoverers.set(reviewId, handler);
  }

  async inspectRecovery(reviewId: string, observe: RecoveryObserver): Promise<AgentReviewRecoveryView> {
    const request = this.get(reviewId), handler = this.#recoverers.get(reviewId);
    if (!request || !handler) throw agentErrors.capability_unavailable("No reconciliation handler for this operation", { key: "workbench.agent-review.reconcile-unavailable" });
    return handler.inspect(() => observe(request));
  }

  async recover(input: AgentReviewRecoveryInput, observe: RecoveryObserver, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView> {
    const request = this.get(input.review_id), handler = this.#recoverers.get(input.review_id);
    if (!request || !handler) throw agentErrors.capability_unavailable("No reconciliation handler for this operation", { key: "workbench.agent-review.reconcile-unavailable" });
    return handler.resolve(input, () => observe(request), control);
  }

  recordReconciliation(reviewId: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.effect_uncertain || !row.receipt.effect_error && !row.receipt.effect_settled) return;
    row.receipt.reconciliation = structuredClone(value);
  }

  /**
   * Restore only the Host decision, or a pending review when none was recorded. Runtime receipts are independently queried
   * afterwards. The installation that asked belongs to an earlier process, so a plugin's operation brought back is never approved.
   */
  restoreDecision(request: AgentReviewRequest, decision: HistoricalDecision | null): void {
    if (this.#rows.has(request.review_id)) return;
    this.#admit(request);
    this.#projectHistoricalDecision(request, decision);
    this.awaitPerson(request.review_id);
  }

  #projectHistoricalDecision(request: AgentReviewRequest, decision: HistoricalDecision | null): void {
    if (decision && !["approved", "rejected", "cancelled"].includes(decision.status)) throw new Error("Invalid historical review decision");
    const row = this.#rows.get(request.review_id)!;
    row.request = structuredClone(request);
    if (!decision) return;
    const { status, decided_by, decided_at, note } = decision;
    row.receipt = { ...row.receipt, status, decided_by, decided_at, note };
    this.#release(request.review_id);
    // This authority has already been handed to the execution owner. Restoring
    // it only permits receipt projection, never consuming or dispatching again.
    if (decision.status === "approved") this.#consumed.add(request.review_id);
  }

  /** Recovery projects the atomic fact even over a stale in-process cancellation; it never restores delivery authority. */
  restoreRecordedDecision(saved: StoredReviewDecision): void {
    if (!this.#rows.has(saved.request.review_id)) this.#admit(saved.request);
    this.#projectDecision(saved.record);
    const row = this.#rows.get(saved.request.review_id)!;
    row.request = structuredClone(saved.request);
    if (!row.receipt.effect_settled && !row.receipt.effect_error) row.receipt.delivery_error = reviewNotice({ code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.checking-delivery" });
    this.#claims.delete(saved.request.review_id);
    if (saved.record.decision === "approve") this.#consumed.add(saved.request.review_id);
  }

  /** An unreadable decision is never an undecided operation. Keep it visible and retry the original key on refresh. */
  restoreUnreadableDecision(request: AgentReviewRequest, restoreMissing?: DecisionClaim["restoreMissing"]): void {
    if (this.#rows.has(request.review_id)) return;
    this.#admit(request);
    this.#rows.get(request.review_id)!.receipt.decision_save_error = reviewNotice({ code: "agent.review_unreadable", text_key: "workbench.agent-review.error.decision-unreadable" });
    this.#claims.set(request.review_id, { unknown: true, cancelled: true, responding: false, restoreMissing });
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
    const stored = this.#admit(request, kind ? authority : undefined, cancelPendingEffect);
    if (!automatic) this.awaitPerson(stored.review_id);
    return stored;
  }

  /** No automatic answer came: only the person can answer this one now. */
  awaitPerson(reviewId: string): void {
    const row = this.#rows.get(reviewId);
    if (row?.receipt.status !== "pending" || row.receipt.decision_save_error) return;
    const place = waitingPlace(row.request), waiting = this.#waiting.get(place) ?? new Set<string>();
    if (waiting.has(reviewId)) return;
    this.#waiting.set(place, waiting.add(reviewId));
    if (waiting.size === 1) this.#notifyWaiting(row.request, true);
  }

  #stopWaiting(reviewId: string): void {
    const request = this.#rows.get(reviewId)?.request, place = request && waitingPlace(request), waiting = place && this.#waiting.get(place);
    if (!waiting || !waiting.delete(reviewId) || waiting.size) return;
    this.#waiting.delete(place);
    this.#notifyWaiting(request, false);
  }

  #notifyWaiting(request: AgentReviewRequest, waiting: boolean): void {
    for (const listener of this.#waitListeners) {
      try { listener(structuredClone(request), waiting); }
      catch { /* Telling the person is a projection: it cannot fail the approval itself. */ }
    }
  }

  /** What still waits for the person's own answer here, by its review. */
  awaitedAt(place: string): readonly string[] { return [...this.#waiting.get(place) ?? []]; }

  /** Hears when a conversation, or an operation with no round, starts and stops waiting for the person, however many answers it asks for. */
  observeWaiting(listener: (request: AgentReviewRequest, waiting: boolean) => void): () => void {
    this.#waitListeners.add(listener);
    return () => { this.#waitListeners.delete(listener); };
  }

  #admit(request: AgentReviewRequest, authority?: ReviewAuthority, cancelPendingEffect?: () => void): AgentReviewRequest {
    if (this.#closed) throw agentErrors.capability_unavailable("Review queue is closed", { key: "common.error.invalid" });
    assertAdmissibleReview(request, authority);
    const stored = structuredClone(request);
    const existing = this.#rows.get(request.review_id);
    if (existing) {
      if (!isDeepStrictEqual(existing.request, stored)) {
        throw agentErrors.review_already_decided("Review reference already identifies a different proposal", { key: "workbench.agent-review.error.content-changed" });
      }
      return structuredClone(existing.request);
    }
    this.#rows.set(stored.review_id, {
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
    if (authority) this.#authorities.set(stored.review_id, authority);
    const signal = authority?.signal;
    if (signal) {
      const withdraw = () => {
        this.cancel(stored.review_id, null);
        cancelPendingEffect?.();
      };
      this.#stopWatching.set(stored.review_id, () => signal.removeEventListener("abort", withdraw));
      signal.addEventListener("abort", withdraw, { once: true });
      if (signal.aborted) withdraw();
    }
    for (const listener of this.#listeners) listener(structuredClone(stored));
    return structuredClone(stored);
  }

  /**
   * Host-only dispatch to the execution owner; never exposed as a Plugin capability. An automatic answer (a standing rule, the
   * workspace tier, a work delegation) is the owner's to find from the original proposal, through `respondAutomatically`.
   */
  registerDecisionHandler(reviewId: string, handler: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt>, owner: DecisionOwner = {}): void {
    deciderRow(this.#rows.get(reviewId), this.#deciders.has(reviewId));
    this.#deciders.set(reviewId, { ...owner, respond: handler });
  }

  respond(input: AgentReviewDecisionInput, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
    return this.#respond(input, { kind: "person", actor_id: input.actor_id }, boundary);
  }

  async respondMany({ items, actor_id, submission_id }: AgentReviewBatchInput, boundary?: DecisionBoundary): Promise<AgentReviewBatchResult[]> {
    if (!submission_id || !items.length || new Set(items.map(item => item.review_id)).size !== items.length) {
      throw agentErrors.answer_invalid("A submission needs a key and distinct review ids", { key: "common.error.invalid" });
    }
    // A batch is one round, even when its answers are a subset or one version has changed.
    if (items.length > 1) {
      const first = this.#rows.get(items[0]!.review_id)?.request;
      if (!first?.run || items.some(item => {
        const request = this.#rows.get(item.review_id)?.request;
        return !request?.run || request.project_id !== first.project_id ||
          request.run.session_id !== first.run!.session_id || request.run.run_id !== first.run!.run_id;
      })) throw agentErrors.answer_invalid("All submitted reviews must belong to the same round", { key: "common.error.invalid" });
    }
    const inputs = items.map(({ review_id, version, decision, note, lifespan, remember, folder }) =>
      ({ review_id, version, decision, actor_id, ...(note ? { note } : {}), ...(lifespan ? { lifespan } : {}), ...(remember ? { remember } : {}), ...(folder ? { folder } : {}) }));
    const handoff = boundary?.withdrawForHandoff && items.every(item => item.decision === "reject");
    const results = await this.#respondBatch(inputs, { kind: "person", actor_id, ...(handoff ? { handoff: true } : {}) }, boundary, submission_id);
    return results.map((result, index) => {
      const { review_id } = inputs[index]!;
      return result.status === "fulfilled" ? { review_id, receipt: result.value.receipt } : returnedChoice(review_id, result.reason);
    });
  }

  /** Only the trusted execution owner may consume a matched permission for the exact original request. */
  respondAutomatically(request: AgentReviewRequest, source: Extract<ReviewDecisionSource, { kind: "delegation" | "policy" }>, assertCurrent: () => void,
    beforeEffect?: () => void | Promise<void>): Promise<AgentReviewReceipt> {
    return this.#respond({ review_id: request.review_id, version: request.reference.version, decision: "approve", actor_id: source.kind === "delegation" ? source.delegation.grantor_id : source.set_by },
      source, { assertCurrent, ...(beforeEffect ? { beforeEffect: async () => { await beforeEffect(); } } : {}) });
  }

  /** The original handler owns settlement until it returns; refresh must not race its final receipt. */
  isDeciding(reviewId: string): boolean { return this.#claims.get(reviewId)?.responding === true; }

  async #respond(input: AgentReviewDecisionInput, source: ReviewDecisionSource, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
    const [result] = await this.#respondBatch([input], source, boundary, boundary?.submissionId);
    if (result.status === "rejected") throw result.reason;
    if ("error" in result.value) throw result.value.error;
    return result.value.receipt;
  }

  async #respondBatch(inputs: readonly AgentReviewDecisionInput[], source: ReviewDecisionSource, boundary?: DecisionBoundary, submissionId?: string) {
    const store = this.#decisionStore;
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
      return this.#respondOne(input, source, store, async entry => {
        if (!waiting) throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
        const index = entries.push(entry) - 1;
        arrive();
        return (await saved)[index]!;
      }, boundary).finally(arrive);
    }));
  }

  #respondOne(input: AgentReviewDecisionInput, source: ReviewDecisionSource, store: ReviewDecisionStore,
    save: (entry: ReviewDecisionEntry) => Promise<ReviewDecisionSave>, boundary?: DecisionBoundary) {
    return executeRespondOne({
      input, source, store, save, boundary,
      permissions: () => this.#permissions, isClosed: () => this.#closed, now: this.#now,
      claims: this.#claims, deciders: this.#deciders, authorities: this.#authorities, consumed: this.#consumed,
      pending: id => this.#pending(id), decisions: id => this.decisions(id),
      projectDecision: record => this.#projectDecision(record), restoreRecordedDecision: saved => this.restoreRecordedDecision(saved),
      deliveryFailed: (id, message) => this.deliveryFailed(id, message), rememberFailed: (id, message) => this.rememberFailed(id, message),
      receipt: id => this.receipt(id),
    });
  }

  deliveryFailed(reviewId: string, message: QueueNotice): AgentReviewReceipt {
    const row = this.#rows.get(reviewId);
    if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    if (row.receipt.status === "approved") this.#consumed.add(reviewId);
    if (!row.receipt.effect_settled && row.receipt.effect_error === null) row.receipt.delivery_error = reviewNotice(message);
    return structuredClone(row.receipt);
  }

  rememberFailed(reviewId: string, message: QueueNotice): void {
    const row = this.#rows.get(reviewId);
    if (row) row.receipt.remember_error = reviewNotice(message);
  }

  /** Only an owner observing the original pending/dispatch may confirm that a saved decision is closed. */
  confirmDecisionClosed(reviewId: string): void {
    const row = this.#rows.get(reviewId);
    if (row) { delete row.receipt.delivery_error; delete row.receipt.effect_uncertain; delete row.receipt.holds_session; }
  }

  /** One stale pending must not withdraw unrelated operations in the same run. */
  cancel(reviewId: string, reason: QueueNotice | null): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.status !== "pending") return;
    const claim = this.#claims.get(reviewId); if (claim) claim.cancelled = true;
    row.receipt = { ...row.receipt, status: "cancelled", decided_at: this.#now().toISOString(), note: reason && reviewNotice(reason) };
    this.#release(reviewId);
  }

  list(projectId: string, status?: AgentReviewStatus): AgentReviewRequest[] {
    return [...this.#rows.values()]
      .filter((row) => row.request.project_id === projectId
        && (status === undefined || row.receipt.status === status))
      .map((row) => structuredClone(row.request))
      .sort((left, right) => compareCodeUnits(left.requested_at, right.requested_at));
  }

  /** Task providers only need IDs. Scan once without copying any of the proposals. */
  pendingIds(owner: Pick<AgentSessionOwner, "project_id" | "plugin_id" | "install_id">, sessionIds: readonly string[]) {
    const sessions = new Set(sessionIds), matches = new Map<string, string[]>();
    for (const row of this.#rows.values()) {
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

  get(reviewId: string): AgentReviewRequest | null {
    const row = this.#rows.get(reviewId);
    return row ? structuredClone(row.request) : null;
  }

  /** Used only after the original work owner checked the local person and the review's exact scope. */
  delegationChoice(reviewId: string, version: string): { choice: AgentDelegationActionChoice; assertPending(): void } | undefined {
    const row = this.#pending(reviewId), handler = this.#deciders.get(reviewId);
    if (row.request.reference.version !== version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
    if (!handler?.delegationChoice) return undefined;
    if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    requireSynchronous(handler.assertApprovalCurrent?.());
    const choice = handler.delegationChoice();
    return choice && { choice: structuredClone(choice), assertPending: () => {
      if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
      if (this.#pending(reviewId) !== row || this.#deciders.get(reviewId) !== handler || handler.delegationChoice?.() !== choice) {
        throw agentErrors.pending_not_open("Original approval request expired", { key: "workbench.agent-review.error.permission-stale" });
      }
    } };
  }

  canProposeDelegation(reviewId: string): boolean {
    return Boolean(this.#deciders.get(reviewId)?.delegationChoice);
  }

  /** A person can use the original pending operation as the candidate for a later round. */
  exactPermission(reviewId: string, version: string) {
    const row = this.#pending(reviewId), handler = this.#deciders.get(reviewId);
    if (row.request.reference.version !== version) throw agentErrors.review_version_changed("Review proposal version changed", { key: "workbench.agent-review.error.proposal-changed" });
    if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
    const held = handler?.exactPermission?.();
    if (!held) return undefined;
    return { title: held.title, scope: structuredClone(held.scope), subject: structuredClone(held.work.permission.subject),
      beforeEffect: held.control.beforeEffect, assertCurrent: held.control.assertCurrent, assertPending: () => {
      if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("Another decision is being saved", { key: "workbench.agent-review.decision-saving" });
      if (this.#pending(reviewId) !== row || this.#deciders.get(reviewId) !== handler || handler?.exactPermission?.() !== held) {
        throw agentErrors.pending_not_open("Original approval request expired", { key: "workbench.agent-review.error.permission-stale" });
      }
    } };
  }

  hasExactPermission(reviewId: string): boolean { return Boolean(this.#deciders.get(reviewId)?.exactPermission); }

  #projectDecision(record: ReviewDecisionRecord): void {
    const row = this.#rows.get(record.reference.id);
    if (!row || !isDeepStrictEqual(row.request.reference, record.reference)) throw agentErrors.review_version_changed("Stored decision belongs to another proposal", { key: "workbench.agent-review.error.decision-mismatch" });
    projectDecisionReceipt(row, record);
    this.#release(record.reference.id, record.decision === "approve");
  }

  receipt(reviewId: string): AgentReviewReceipt | null {
    const row = this.#rows.get(reviewId);
    if (!row) return null;
    return structuredClone(row.receipt);
  }

  // Queue requests are immutable snapshots. Keep only whether the document can be read, scoped to this exact request.
  readonly #readableDocuments = new WeakMap<AgentReviewRequest, boolean>();
  #canReadDocument(request: AgentReviewRequest): boolean {
    const known = this.#readableDocuments.get(request);
    if (known !== undefined) return known;
    const readable = isReviewDocumentReadable(request.document);
    this.#readableDocuments.set(request, readable);
    return readable;
  }

  async decisions(reviewId: string): Promise<AgentReviewDecisions> {
    return (await this.#decisionProjection(reviewId))();
  }

  /** Consult the original decision, never a handler. Another submission or actor cannot certify a lost reply. */
  async submitted(request: AgentReviewRequest, submissionId: string, actorId: string): Promise<AgentReviewReceipt | "not_saved" | undefined> {
    if (!this.#decisionStore) return undefined;
    const id = request.review_id, row = this.#rows.get(id);
    if (row?.receipt.status === "pending") {
      // A claim covers both an in-flight save and one whose outcome is still unknown. Absence
      // is conclusive only for the same open proposal with no claim and no decision of any kind.
      if (this.#claims.has(id) || row.receipt.decision_save_error || !isDeepStrictEqual(row.request.reference, request.reference)) return undefined;
      const decision = await this.#decisionStore.read(request.reference);
      return !decision && this.#rows.get(id) === row && row.receipt.status === "pending"
        && !this.#claims.has(id) && !row.receipt.decision_save_error ? "not_saved" : undefined;
    }
    const saved = await this.#decisionStore.read(request.reference, submissionId);
    if (saved?.record.source.kind !== "person" || saved.record.source.actor_id !== actorId) return undefined;
    const current = this.#rows.get(request.review_id);
    if (!current || !isDeepStrictEqual(current.request.reference, saved.record.reference) || current.receipt.status === "pending") return undefined;
    return this.receipt(request.review_id) ?? undefined;
  }

  /** Reuse owner reads, then project all rows together against current queue, handler and installation facts. */
  async readMany(reviewIds: readonly string[]): Promise<AgentReviewRow[]> {
    const projections = await Promise.all(reviewIds.map(id => this.#decisionProjection(id)));
    return reviewIds.flatMap((id, index) => {
      const request = this.get(id);
      const decision = this.#rows.get(id)?.decision;
      return request ? [{ request, decisions: projections[index]!(), receipt: this.receipt(id) ?? undefined,
        ...(decision ? { decision: structuredClone(decision) } : {}) }] : [];
    });
  }

  #decisionProjection(reviewId: string): Promise<() => AgentReviewDecisions> {
    return projectReviewDecisions(reviewId, this.#rows, this.#claims, this.#deciders, this.#authorities, req => this.#canReadDocument(req));
  }

  observe(listener: (request: AgentReviewRequest) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** UI invalidation after an execution owner records a new outcome; never replays history. */
  observeSettlement(listener: ReviewSettlementListener): () => void {
    this.#settlements.add(listener);
    return () => { this.#settlements.delete(listener); };
  }

  #notifySettlement(row: ReviewRow): void {
    for (const listener of this.#settlements) {
      try { listener(structuredClone(row.request), structuredClone(row.receipt), this.#authorities.get(row.request.review_id)); }
      catch { /* A projection failure cannot turn a committed Effect into an execution failure. */ }
    }
  }

  /**
   * One-time authority to perform exactly the approved effect. Calling it twice
   * fails: a replayed approval must never authorize a second write.
   */
  consumeApproval(reviewId: string): AgentReviewRequest {
    const row = this.#rows.get(reviewId);
    if (!row) {
      throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    }
    if (row.receipt.status !== "approved" || this.#consumed.has(reviewId)) {
      throw agentErrors.review_not_approved("No unconsumed approval for this operation", { key: "workbench.agent-review.error.approval-required" });
    }
    this.#consumed.add(reviewId);
    return structuredClone(row.request);
  }

  /** Record what really happened after an approved effect ran. */
  settle(reviewId: string, outcome: { ok: boolean; error?: QueueNotice }, options?: { restored?: boolean }): AgentReviewReceipt {
    return this.#settle(reviewId, outcome, !options?.restored);
  }

  /** The execution owner verified cancellation AND a not-dispatched receipt; no workspace change was possible. */
  settleNotDispatched(reviewId: string, error: QueueNotice): AgentReviewReceipt {
    if (this.#rows.get(reviewId)?.receipt.status === "approved") this.#consumed.add(reviewId);
    return this.#settle(reviewId, { ok: false, error }, false);
  }

  #settle(reviewId: string, outcome: { ok: boolean; error?: QueueNotice }, notify: boolean): AgentReviewReceipt {
    const row = this.#rows.get(reviewId);
    if (!row) {
      throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    }
    if (!this.#consumed.has(reviewId)) {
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
    try { if (notify) this.#notifySettlement(row); }
    finally { this.#release(reviewId); }
    return structuredClone(row.receipt);
  }

  uncertain(reviewId: string, reason: QueueNotice, options?: { restored?: boolean; /** `AgentReviewReceipt.holds_session`. */ holds?: string }): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.effect_settled || row.receipt.effect_error !== null) return;
    // Compared in the shape it is kept in: a repeat (every refresh asks again) changes nothing and tells no one.
    const notice = reviewNotice(reason);
    if (isDeepStrictEqual(row.receipt.effect_uncertain, notice) && row.receipt.holds_session === options?.holds) return;
    row.receipt.effect_uncertain = notice;
    if (options?.holds) row.receipt.holds_session = options.holds;
    if (!options?.restored) this.#notifySettlement(row);
  }

  /** A person looked at how the place stands and goes on: the outcome stays unknown, and only the hold on the folder ends. */
  acknowledge(reviewId: string, value: NonNullable<AgentReviewReceipt["acknowledged"]>, options?: { restored?: boolean }): void {
    const row = this.#rows.get(reviewId);
    if (!row?.receipt.effect_uncertain || row.receipt.acknowledged) return;
    row.receipt.acknowledged = structuredClone(value);
    if (!options?.restored) this.#notifySettlement(row);
  }

  /** SUP-04: undo a manual not-happened closure, returning the review to uncertain state without replaying the effect. */
  reopenReconciliation(reviewId: string, reason: QueueNotice, options?: { restored?: boolean }): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.status !== "approved" || row.receipt.effect_settled || !row.receipt.reconciliation) return;
    delete row.receipt.reconciliation;
    row.receipt.effect_error = null;
    row.receipt.effect_uncertain = reviewNotice(reason);
    if (!options?.restored) this.#notifySettlement(row);
  }

  /** Withdraw everything still pending for one run, e.g. when the user stops it. */
  cancelPending(runId: string, reason: QueueNotice = { code: "actions.cancelled", text_key: "common.workspaces.cancelled" }): number {
    let cancelled = 0;
    for (const row of this.#rows.values()) {
      if (row.request.run?.run_id !== runId || row.receipt.status !== "pending") continue;
      this.cancel(row.request.review_id, reason);
      cancelled += 1;
    }
    return cancelled;
  }

  #pending(reviewId: string): ReviewRow {
    const row = this.#rows.get(reviewId);
    if (!row) throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    if (row.receipt.status !== "pending") throw agentErrors.review_already_decided("Review already decided", { key: "workbench.agent-review.cannot-decide" });
    return row;
  }

  #release(reviewId: string, awaitingEffect = false): void {
    this.#stopWaiting(reviewId);
    this.#stopWatching.get(reviewId)?.();
    this.#stopWatching.delete(reviewId);
    this.#deciders.delete(reviewId);
    if (!awaitingEffect) this.#authorities.delete(reviewId);
  }
}
