import { agentErrors } from "./errors.js";
import { isDeepStrictEqual } from "node:util";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { BACKGROUND_TASK_MAX_HELD_REVIEWS } from "@molis-ai/molis-work-contracts/platform/actions";
import type {

  AgentReviewDecisionInput,
  AgentDelegationActionChoice,
  AgentReviewDecisions,
  AgentReviewQueueApi,
  AgentReviewReceipt,
  AgentReviewRequest,
  AgentReviewRow,
  AgentReviewStatus,
  AgentSessionOwner,
  AgentPluginOperation,
  AgentReviewObservation,
  AgentReviewRecoveryInput,
  AgentReviewRecoveryView,
  ReviewDecisionSource,
  ReviewDecisionRecord,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { clonePresentedReview } from "./review-presentation.js";
import { ReviewDeadlines } from "./review-deadlines.js";
import type { ReviewDecisionControl, ReviewDecisionStore, StoredReviewDecision } from "./review-decisions.js";
import { ReviewPermissionRules } from "./review-permission-rules.js";
import type { ExactPermission } from "./adapters/prologue-exact-permission.js";

/** The owner commits first, then uses the same caller control for its recovery projection and SDK answer. */
export interface ReviewDecisionCommit {
  (assertOwnerCurrent?: () => void): Promise<AgentReviewReceipt>;
  readonly source: ReviewDecisionSource;
  assertCurrent(): void;
  effect<T>(write: () => Promise<T>, assertOwnerCurrent?: () => void): Promise<T>;
}
interface DecisionBoundary {
  beforeEffect?(): Promise<void>;
  /** A source can check that it still offers the pending decision when it is about to be saved. */
  beforeSave?(): Promise<void>;
  assertCurrent?(request: AgentReviewRequest): void;
}

/**
 * The installation that started a plugin's person-reviewed Host operation (PG-009). It must declare and hold `review:<kind>`
 * when the operation is asked for, again when a person approves it and again right before it runs: one revoked, disabled,
 * stopped or replaced since no longer does, and the operation is refused, never run.
 */
export interface ReviewAuthority {
  readonly plugin_id: string;
  readonly install_id: string;
  /** The declared kind this authority was built for, from the installation's own Manifest (`reviews.kinds`). */
  readonly kind: string;
  holds(): boolean;
}

/**
 * `origin` is the authority of the installation that asked for a plugin operation, as recorded in this process; absent for
 * anything else, including a review restored from history. Its `holds()` says whether that very activation still runs.
 */
export type ReviewSettlementListener = (request: AgentReviewRequest, receipt: AgentReviewReceipt, origin?: ReviewAuthority) => void;

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const filled = (value: unknown): value is string => typeof value === "string" && value.length > 0;
/** A declared kind's name, as the Manifest reader takes it: lowercase words joined by hyphens. */
const DECLARED_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ownedText = (value: unknown) => record(value) && (filled(value.owner) && filled(value.key) || typeof value.literal === "string");
const fileMode = (value: unknown) => value === null || value === "100644" || value === "100755";

/**
 * A plugin's declared operation (`services.reviews`, batch 109-2): one of the asking plugin's declared kinds, the folder the platform resolved
 * for it, and a document in one of the two platform shapes with the kind's title. The platform reads no kind by name; it reads only this shape.
 */
export function isPluginOperationReview(request: { run: unknown; operation?: unknown; kind: unknown; document: unknown }): boolean {
  const { operation, document } = request;
  if (request.run !== null || !record(operation) || !record(document) || request.kind !== document.kind) return false;
  if (!filled(operation.operation_id) || !filled(operation.workspace_id) || typeof operation.kind !== "string" || !DECLARED_KIND.test(operation.kind) || operation.kind === "checkpoint-rewind"
    || operation.session_id !== undefined || typeof operation.writes_workspace !== "boolean" || !filled(operation.directory) || !ownedText(operation.plugin_text)
    || operation.quiet_directories !== undefined && !(Array.isArray(operation.quiet_directories) && operation.quiet_directories.every(filled))
    || operation.reconcile_action !== undefined && !(record(operation.reconcile_action) && filled(operation.reconcile_action.capability_id) && Number.isSafeInteger(operation.reconcile_action.version))
    || operation.source_run !== undefined && !(record(operation.source_run) && filled(operation.source_run.session_id) && filled(operation.source_run.run_id)
      && (operation.source_run.subagent_id === undefined || filled(operation.source_run.subagent_id)))) return false;
  if (!ownedText(document.title_text) || !ownedText(document.action_text) || document.boundary_text !== undefined && !ownedText(document.boundary_text)) return false;
  const fields = (value: unknown) => Array.isArray(value) && value.every(field => record(field) && ownedText(field.label_text)
    && (typeof field.value === "string" ? field.value_text === undefined : field.value === undefined && ownedText(field.value_text)));
  if (document.kind === "operation") return fields(document.fields);
  if (document.kind !== "file-changes") return false;
  return (document.fields === undefined || fields(document.fields))
    && [document.before_label_text, document.after_label_text].every(text => text === undefined || ownedText(text))
    && Array.isArray(document.files) && document.files.length > 0 && document.files.every(file => record(file) && filled(file.path)
      && (file.before_text === null ? file.before_mode === null : typeof file.before_text === "string" && fileMode(file.before_mode) && file.before_mode !== null)
      && (file.after_text === null ? file.after_mode === null : typeof file.after_text === "string" && fileMode(file.after_mode) && file.after_mode !== null));
}

/** The plugin operation a review is, or null for a round's review or a checkpoint rewind. */
export function pluginOperationOf(request: Pick<AgentReviewRequest, "operation">): AgentPluginOperation | null {
  const operation = request.operation;
  return operation && operation.kind !== "checkpoint-rewind" && operation.session_id === undefined && filled(operation.workspace_id) ? operation as AgentPluginOperation : null;
}

const pluginOperation = (request: AgentReviewRequest): string | null => pluginOperationOf(request)?.kind ?? null;

/**
 * S-50: the asking installation must still declare and hold `review:<kind>` for this very kind: refused with `agent.review_not_permitted`
 * when it is asked, before it is published, when a person approves and before it runs.
 */
export function assertPluginReviewHeld(authority: ReviewAuthority, kind: string): void {
  if (authority.kind !== kind || !authority.holds()) {
    throw agentErrors.review_not_permitted(`插件 ${authority.plugin_id} 没有声明、没有获得或已不再持有 review:${kind}，这项操作不能发起，也不会执行`);
  }
}

/** A review belongs to a real round, or to one named Host operation whose document is of that operation's kind. */
function assertOwned(request: AgentReviewRequest): void {
  const operation = request.operation;
  const manual = operation?.operation_id && (operation.kind === "checkpoint-rewind" && operation.session_id && request.kind === "rewind"
    || isPluginOperationReview(request));
  if ((request.run === null) !== Boolean(operation) || operation && !manual) {
    throw agentErrors.review_unknown("审查必须属于实际轮次或明确的宿主操作");
  }
}

/**
 * The identity of a command for a standing rule: same session, same plugin, same argv, directory,
 * environment and boundary. Anything outside the Host boundary, and anything that is not a command,
 * never qualifies — a file edit's content differs every time and must be read.
 */
function standingKey(request: AgentReviewRequest): string | null {
  const document = request.document;
  if (request.kind !== "command" || document.kind !== "command" || !request.run || document.escalate !== false) return null;
  // A command that names extra paths or the network is approved for exactly that, once: it is never a standing rule.
  if (document.grants !== undefined || document.session_rule_blocked) return null;
  // Running a command and leaving it running in the background are different approvals.
  return JSON.stringify([request.project_id, request.plugin_id, request.run.session_id, document.command, document.args,
    document.cwd, document.workspace_path ?? null, document.env_allowlist ?? null, document.timeout_ms, document.background === true, document.outlives_run === true]);
}

interface ReviewRow {
  request: AgentReviewRequest;
  receipt: AgentReviewReceipt;
  decision?: NonNullable<AgentReviewRow["decision"]>;
}
type HistoricalDecision = Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note">;
interface DecisionClaim {
  unknown: boolean;
  cancelled: boolean;
  responding: boolean;
  restoreMissing?: () => Promise<{ request: AgentReviewRequest; decision: HistoricalDecision | null }>;
  refreshing?: Promise<void>;
}

/** Asks the kind's reconcile action about the place an uncertain plugin operation was to change (`PluginReviewReconcileAnswer`). */
export type RecoveryObserver = (request: AgentReviewRequest) => Promise<AgentReviewObservation>;
interface RecoveryHandler {
  inspect(observe: () => Promise<AgentReviewObservation>): Promise<AgentReviewRecoveryView>;
  resolve(input: AgentReviewRecoveryInput, observe: () => Promise<AgentReviewObservation>, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView>;
}

function deciderRow(row: ReviewRow | undefined, hasDecider: boolean): ReviewRow {
  if (!row) throw agentErrors.review_unknown("找不到这条待审操作");
  if (hasDecider) throw agentErrors.review_already_decided("审查已有执行所有者，不能替换");
  if (row.receipt.status === "expired") throw agentErrors.review_expired("原审查已经过期");
  if (row.receipt.status !== "pending") throw agentErrors.review_already_decided("这条待审操作已经有结论了");
  return row;
}

/**
 * Host-owned approval queue.
 *
 * Only a recorded decision releases an effect: an adapter asks, the user
 * decides here, and the adapter may act only after `consumeApproval` hands it
 * the one-time authority. A rejected, expired or already-consumed review can
 * never be turned into permission by asking a second way.
 */
function projectDecisionReceipt(row: ReviewRow, record: ReviewDecisionRecord): void {
    row.decision = { reference: structuredClone(record.reference), decision_id: record.reference.id };
    row.receipt = {
      ...row.receipt,
      status: record.decision === "approve" ? "approved" : "rejected",
      decided_by: record.actor_id, decided_at: record.decided_at, note: record.note, source: structuredClone(record.source),
      ...(record.source.kind === "policy" && record.source.owner === "agent.session-rule" ? { standing_rule: { set_by: record.source.set_by, set_at: record.source.set_at } } : {}),
    };
    delete row.receipt.decision_save_error;
}

export class AgentReviewQueue implements AgentReviewQueueApi {
  readonly permissions = new ReviewPermissionRules();
  readonly #claims = new Map<string, DecisionClaim>();
  #decisionStore?: ReviewDecisionStore;
  readonly #rows = new Map<string, ReviewRow>();
  readonly #consumed = new Set<string>();
  readonly #settlements = new Set<ReviewSettlementListener>();
  readonly #listeners = new Set<(request: AgentReviewRequest) => void>();
  readonly #deciders = new Map<string, { respond: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt>; available?: () => Promise<() => boolean>; assertApprovalCurrent?: () => void; beforeApprovalEffect?: () => void | Promise<void>; delegationChoice?: () => AgentDelegationActionChoice | undefined; exactPermission?: () => ExactPermission | undefined }>();
  readonly #refreshers = new Set<(projectId: string) => Promise<void>>();
  readonly #recoverers = new Map<string, RecoveryHandler>();
  /** Only for a plugin's operation asked for in this process; a restored one has none, so it can never be approved. */
  readonly #authorities = new Map<string, ReviewAuthority>();
  readonly #now: () => Date;
  readonly #deadlines: ReviewDeadlines;
  #closed = false;

  constructor(options: { now?: () => Date; decisions?: ReviewDecisionStore } = {}) {
    this.#now = options.now ?? (() => new Date());
    this.#decisionStore = options.decisions;
    this.#deadlines = new ReviewDeadlines(this.#now, id => {
      const row = this.#rows.get(id);
      if (row) this.#status(row);
    });
  }

  /** Bound by the one Home execution owner; a queue without durable storage cannot accept decisions. */
  bindDecisionStore(store: ReviewDecisionStore): void { this.#decisionStore = store; }

  /** Only the final Host shutdown closes a shared queue, after execution owners finish settling. */
  close(): void {
    this.#closed = true;
    this.#deadlines.close();
    for (const row of this.#rows.values()) this.cancel(row.request.review_id, "宿主已关闭，原等待已结束");
    this.#deciders.clear();
    this.#authorities.clear();
    this.#recoverers.clear();
    this.#refreshers.clear();
    this.#listeners.clear();
    this.#settlements.clear();
    this.permissions.close();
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
    await Promise.all([...this.#refreshers].map(handler => handler(projectId)));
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
        if (!isDeepStrictEqual(historical.request.reference, request.reference)) throw agentErrors.review_version_changed("历史决定与原请求不一致");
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
    if (!request || !handler) throw agentErrors.capability_unavailable("此操作的核对入口尚不可用");
    return handler.inspect(() => observe(request));
  }

  async recover(input: AgentReviewRecoveryInput, observe: RecoveryObserver, control: ReviewDecisionControl): Promise<AgentReviewRecoveryView> {
    const request = this.get(input.review_id), handler = this.#recoverers.get(input.review_id);
    if (!request || !handler) throw agentErrors.capability_unavailable("此操作的核对入口尚不可用");
    return handler.resolve(input, () => observe(request), control);
  }

  recordReconciliation(reviewId: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.effect_uncertain || !row.receipt.effect_error) return;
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
  }

  #projectHistoricalDecision(request: AgentReviewRequest, decision: HistoricalDecision | null): void {
    if (decision && !["approved", "rejected", "cancelled", "expired"].includes(decision.status)) throw new Error("无效的历史审查决定");
    const row = this.#rows.get(request.review_id)!;
    row.request = clonePresentedReview(request);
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
    row.request = clonePresentedReview(saved.request);
    if (!row.receipt.effect_settled && !row.receipt.effect_error) row.receipt.delivery_error = "决定已保存，原执行方正在核对送达与执行结果；不会自动重试";
    this.#claims.delete(saved.request.review_id);
    if (saved.record.decision === "approve") this.#consumed.add(saved.request.review_id);
  }

  /** An unreadable decision is never an undecided operation. Keep it visible and retry the original key on refresh. */
  restoreUnreadableDecision(request: AgentReviewRequest, restoreMissing?: DecisionClaim["restoreMissing"]): void {
    if (this.#rows.has(request.review_id)) return;
    this.#admit(request);
    this.#rows.get(request.review_id)!.receipt.decision_save_error = "原决定暂不可读取，请刷新核对；不会重新批准或执行";
    this.#claims.set(request.review_id, { unknown: true, cancelled: true, responding: false, restoreMissing });
  }

  /**
   * An adapter asks for permission. This never grants anything by itself. A plugin's Host operation names the installation
   * that started it, which must hold `review:<kind>` now and again when a person approves (PG-009).
   */
  request(request: AgentReviewRequest, authority?: ReviewAuthority): AgentReviewRequest {
    const kind = pluginOperation(request);
    if (kind && (!authority || authority.plugin_id !== request.plugin_id || authority.kind !== kind || !authority.holds())) {
      throw agentErrors.review_not_permitted(`插件 ${request.plugin_id} 没有声明或没有获得 review:${kind}，不能发起这项需要人审查的操作`);
    }
    return this.#admit(request, kind ? authority : undefined);
  }

  #admit(request: AgentReviewRequest, authority?: ReviewAuthority): AgentReviewRequest {
    if (this.#closed) throw agentErrors.capability_unavailable("审查队列已关闭");
    assertOwned(request);
    if (request.reference?.id !== request.review_id || request.reference.owner.kind !== "agent-review"
      || request.reference.owner.project_id !== request.project_id || request.reference.owner.plugin_id !== request.plugin_id
      || !request.reference.owner.install_id || !request.reference.version
      || authority && request.reference.owner.install_id !== authority.install_id) throw agentErrors.review_unknown("审查缺少原执行归属或固定版本");
    const existing = this.#rows.get(request.review_id);
    if (existing) {
      if (!isDeepStrictEqual(existing.request, request)) {
        throw agentErrors.review_already_decided("审查引用已绑定另一份内容，不能替换用户看到的操作");
      }
      return structuredClone(existing.request);
    }
    const stored = clonePresentedReview(request);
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
    this.#deadlines.add(stored.review_id, stored.expires_at);
    for (const listener of this.#listeners) listener(structuredClone(stored));
    return structuredClone(stored);
  }

  /** Host-only dispatch to the execution owner; never exposed as a Plugin capability. */
  registerDecisionHandler(reviewId: string, handler: (input: AgentReviewDecisionInput, commit: ReviewDecisionCommit) => Promise<AgentReviewReceipt>, available?: () => Promise<() => boolean>, assertApprovalCurrent?: () => void, beforeApprovalEffect?: () => void | Promise<void>, useStanding = true, delegationChoice?: () => AgentDelegationActionChoice | undefined, exactPermission?: () => ExactPermission | undefined): void {
    const row = deciderRow(this.#rows.get(reviewId), this.#deciders.has(reviewId));
    if (this.#status(row) !== "pending") return;
    this.#deciders.set(reviewId, { respond: handler, available, assertApprovalCurrent, beforeApprovalEffect, delegationChoice, exactPermission });
    // An exact repeat of a command a person allowed for this session goes through the same decision path,
    // attributed to that person and marked as coming from their rule. If it cannot, it simply stays pending.
    const key = useStanding ? standingKey(row.request) : null, matched = key ? this.permissions.command(key) : undefined;
    if (!matched || this.#status(row) !== "pending") return;
    const rule = matched.source;
    queueMicrotask(() => {
      if (this.#status(row) !== "pending") return;
      void this.#respond({ review_id: reviewId, version: row.request.reference.version, decision: "approve", actor_id: rule.set_by,
        note: `按本会话规则批准：同一命令已由 ${rule.set_by} 于 ${rule.set_at} 允许本会话内不再询问` }, rule, { assertCurrent: matched.assertCurrent })
        .catch(() => { /* A failed or uncertain save never grants execution. */ });
    });
  }

  respond(input: AgentReviewDecisionInput, boundary?: DecisionBoundary): Promise<AgentReviewReceipt> {
    return this.#respond(input, { kind: "person", actor_id: input.actor_id }, boundary);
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
    const row = this.#pending(input.review_id), request = row.request, store = this.#decisionStore;
    if (input.version !== request.reference.version) throw agentErrors.review_version_changed("审查版本已变化，请查看当前提案后再决定");
    if (!store) throw agentErrors.capability_unavailable("决定存储尚未就绪，不能批准或拒绝");
    if (this.#claims.has(input.review_id)) throw agentErrors.review_decision_pending("原决定正在保存或等待核对，不能再次决定");
    const handler = this.#deciders.get(input.review_id);
    if (!handler) throw agentErrors.capability_unavailable("执行方未接通或已中断，不能只在页面记录一次假批准");
    const decision = (await this.decisions(input.review_id))[input.decision];
    if (!decision.available) {
      const refuse = agentErrors[decision.code.slice("agent.".length) as keyof typeof agentErrors];
      throw refuse("原操作目前不能接受这项决定，请刷新后按当前状态处理", { review_decision: decision });
    }
    const key = input.remember === "session" ? standingKey(request) : null;
    if (input.remember === "session" && (!key || input.decision !== "approve")) {
      throw agentErrors.capability_unavailable("只有在宿主执行边界内的命令可以设为本会话内不再询问");
    }
    if (source.kind !== "person" && input.remember) throw agentErrors.review_not_permitted("只有本人的明确决定可以新增记住规则");
    await boundary?.beforeEffect?.();
    const answerable = await handler.available?.();
    this.#pending(input.review_id);
    if (this.#claims.has(input.review_id)) throw agentErrors.review_decision_pending("另一项决定已经开始保存");
    const claim = { unknown: false, cancelled: false, responding: true }; this.#claims.set(input.review_id, claim);
    let committed = false;
    const assertCurrent = () => {
      requireSynchronous(boundary?.assertCurrent?.(request));
      if (!claim.responding) throw agentErrors.pending_not_open("原决定提交已结束");
      if (claim.cancelled) throw agentErrors.pending_not_open("原操作在决定保存期间被取消，决定不会送达");
      if (this.#closed || request.expires_at !== null && Date.parse(request.expires_at) <= this.#now().getTime()) throw agentErrors.review_expired("原审查已经结束或过期");
      if (input.decision === "approve") requireSynchronous(handler.assertApprovalCurrent?.());
      if (input.decision === "approve" && pluginOperation(request) && !this.#authorities.get(input.review_id)?.holds()) throw agentErrors.review_not_permitted("原安装的执行授权已结束");
    };
    const control = { beforeEffect: async () => { await boundary?.beforeEffect?.(); if (input.decision === "approve") await handler.beforeApprovalEffect?.(); }, assertCurrent };
    const commit: ReviewDecisionCommit = Object.assign(async (assertOwnerCurrent?: () => void) => {
      if (committed) throw agentErrors.review_already_decided("本次决定已经保存");
      const saved = await store.save({ reference: request.reference, decision: input.decision, actor_id: input.actor_id,
        decided_at: this.#now().toISOString(), note: input.note ?? null, source }, request, {
        beforeEffect: async () => {
          await control.beforeEffect();
          await boundary?.beforeSave?.();
        },
        assertCurrent: () => {
          assertCurrent();
          requireSynchronous(assertOwnerCurrent?.());
          this.#pending(input.review_id);
          if (this.#claims.get(input.review_id) !== claim || this.#deciders.get(input.review_id) !== handler || answerable && !answerable()) throw agentErrors.pending_not_open("原执行等待已经结束");
        },
      });
      if (saved.state === "not-saved") throw saved.error;
      if (saved.state === "unknown") {
        claim.unknown = true; row.receipt.decision_save_error = "决定保存待核对，不能再次批准或拒绝";
        throw agentErrors.review_decision_pending(row.receipt.decision_save_error);
      }
      if (saved.state === "conflict") {
        if (!isDeepStrictEqual(saved.record.reference, request.reference)) {
          claim.unknown = true; row.receipt.decision_save_error = "原操作的已存决定属于另一份提案，需核对原记录";
          throw agentErrors.review_version_changed(row.receipt.decision_save_error);
        }
        this.restoreRecordedDecision(saved); throw agentErrors.review_already_decided("原操作已有保存的决定，不会重复送达");
      }
      committed = true;
      this.#projectDecision(saved.record);
      try { assertCurrent(); }
      catch (error) { this.deliveryFailed(input.review_id, "决定已保存，送达情况待核对"); throw error; }
      return this.receipt(input.review_id)!;
    }, { source, assertCurrent, effect: <T>(write: () => Promise<T>, assertOwnerCurrent?: () => void) => store.withControl({ ...control,
      assertCurrent: () => { assertCurrent(); requireSynchronous(assertOwnerCurrent?.()); },
    }, write) });
    try {
      const receipt = await handler.respond(input, commit);
      if (committed && (receipt.delivery_error || receipt.effect_error !== null) && row.receipt.status === "approved") {
        this.#consumed.add(input.review_id);
      }
      if (key && committed && !receipt.delivery_error && !receipt.effect_error) {
        try { assertCurrent(); this.permissions.rememberCommand(key, request, input.actor_id, row.receipt.decided_at!); }
        catch { this.rememberFailed(input.review_id, "原操作已决定，后续授权范围已变化，请重新设置"); }
      }
      return this.receipt(input.review_id)!;
    } catch (error) {
      if (committed) this.#consumed.add(input.review_id);
      throw error;
    } finally { claim.responding = false; if (!claim.unknown && this.#claims.get(input.review_id) === claim) this.#claims.delete(input.review_id); }
  }

  deliveryFailed(reviewId: string, message: string): AgentReviewReceipt {
    const row = this.#rows.get(reviewId);
    if (!row) throw agentErrors.review_unknown("找不到这条待审操作");
    if (row.receipt.status === "approved") this.#consumed.add(reviewId);
    if (!row.receipt.effect_settled && row.receipt.effect_error === null) row.receipt.delivery_error = message;
    return structuredClone(row.receipt);
  }

  rememberFailed(reviewId: string, message: string): void {
    const row = this.#rows.get(reviewId);
    if (row) row.receipt.remember_error = message;
  }

  /** Only an owner observing the original pending/dispatch may confirm that a saved decision is closed. */
  confirmDecisionClosed(reviewId: string): void {
    const row = this.#rows.get(reviewId);
    if (row) { delete row.receipt.delivery_error; delete row.receipt.effect_uncertain; }
  }

  /** One stale pending must not withdraw unrelated operations in the same run. */
  cancel(reviewId: string, reason: string): void {
    const row = this.#rows.get(reviewId);
    if (!row || this.#status(row) !== "pending") return;
    const claim = this.#claims.get(reviewId); if (claim) claim.cancelled = true;
    row.receipt = { ...row.receipt, status: "cancelled", decided_at: this.#now().toISOString(), note: reason };
    this.#release(reviewId);
  }

  list(projectId: string, status?: AgentReviewStatus): AgentReviewRequest[] {
    return [...this.#rows.values()]
      .filter((row) => row.request.project_id === projectId
        && (status === undefined || this.#status(row) === status))
      .map((row) => clonePresentedReview(row.request))
      .sort((left, right) => compareCodeUnits(left.requested_at, right.requested_at));
  }

  /** Task providers only need IDs. Scan once without copying any of the proposals. */
  pendingIds(owner: Pick<AgentSessionOwner, "project_id" | "plugin_id" | "install_id">, sessionIds: readonly string[]) {
    const sessions = new Set(sessionIds), matches = new Map<string, string[]>();
    for (const row of this.#rows.values()) {
      const { run, reference, review_id } = row.request;
      if (!run || !sessions.has(run.session_id) || review_id.length > 200 || reference.owner.kind !== "agent-review"
        || reference.owner.project_id !== owner.project_id || reference.owner.plugin_id !== owner.plugin_id
        || reference.owner.install_id !== owner.install_id || this.#status(row) !== "pending") continue;
      const ids = matches.get(run.session_id) ?? [];
      if (ids.length < BACKGROUND_TASK_MAX_HELD_REVIEWS) ids.push(review_id);
      matches.set(run.session_id, ids);
    }
    return Array.from(matches, ([session_id, ids]) => ({ session_id, ids }));
  }

  get(reviewId: string): AgentReviewRequest | null {
    const row = this.#rows.get(reviewId);
    return row ? clonePresentedReview(row.request) : null;
  }

  /** Used only after the original work owner checked the local person and the review's exact scope. */
  delegationChoice(reviewId: string, version: string): { choice: AgentDelegationActionChoice; assertPending(): void } | undefined {
    const row = this.#pending(reviewId), handler = this.#deciders.get(reviewId);
    if (row.request.reference.version !== version) throw agentErrors.review_version_changed("原操作已变化，请重新查看");
    if (!handler?.delegationChoice) return undefined;
    if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("另一项决定已经开始保存");
    requireSynchronous(handler.assertApprovalCurrent?.());
    const choice = handler.delegationChoice();
    return choice && { choice: structuredClone(choice), assertPending: () => {
      if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("另一项决定已经开始保存");
      if (this.#pending(reviewId) !== row || this.#deciders.get(reviewId) !== handler || handler.delegationChoice?.() !== choice) {
        throw agentErrors.pending_not_open("原待批已结束，请重新查看权限范围");
      }
    } };
  }

  canProposeDelegation(reviewId: string): boolean {
    return Boolean(this.#deciders.get(reviewId)?.delegationChoice);
  }

  /** A person can use the original pending operation as the candidate for a later round. */
  exactPermission(reviewId: string, version: string) {
    const row = this.#pending(reviewId), handler = this.#deciders.get(reviewId);
    if (row.request.reference.version !== version) throw agentErrors.review_version_changed("原操作已变化，请重新查看");
    if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("另一项决定已经开始保存");
    const held = handler?.exactPermission?.();
    if (!held) return undefined;
    return { title: held.title, scope: structuredClone(held.scope), subject: structuredClone(held.work.permission.subject),
      beforeEffect: held.control.beforeEffect, assertCurrent: held.control.assertCurrent, assertPending: () => {
      if (this.#claims.has(reviewId)) throw agentErrors.review_decision_pending("另一项决定已经开始保存");
      if (this.#pending(reviewId) !== row || this.#deciders.get(reviewId) !== handler || handler?.exactPermission?.() !== held) {
        throw agentErrors.pending_not_open("原待批已结束，请重新查看权限范围");
      }
    } };
  }

  hasExactPermission(reviewId: string): boolean { return Boolean(this.#deciders.get(reviewId)?.exactPermission); }

  #projectDecision(record: ReviewDecisionRecord): void {
    const row = this.#rows.get(record.reference.id);
    if (!row || !isDeepStrictEqual(row.request.reference, record.reference)) throw agentErrors.review_version_changed("已保存的决定属于另一份提案，不能用于本次执行");
    projectDecisionReceipt(row, record);
    this.#release(record.reference.id, record.decision === "approve");
  }

  receipt(reviewId: string): AgentReviewReceipt | null {
    const row = this.#rows.get(reviewId);
    if (!row) return null;
    return structuredClone({ ...row.receipt, status: this.#status(row) });
  }

  async decisions(reviewId: string): Promise<AgentReviewDecisions> {
    return (await this.#decisionProjection(reviewId))();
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

  async #decisionProjection(reviewId: string): Promise<() => AgentReviewDecisions> {
    const unavailable = (code: string, key: string): AgentReviewDecisions => {
      const decision = { available: false as const, code, reason: { owner: "workbench", key } };
      return { approve: decision, reject: decision };
    };
    const row = this.#rows.get(reviewId);
    if (!row) return () => unavailable("agent.review_unknown", "workbench.agent-review.review-missing");
    const ended = () => unavailable(this.#status(row) === "expired" ? "agent.review_expired" : "agent.review_already_decided", "workbench.agent-review.cannot-decide");
    const handler = this.#deciders.get(reviewId);
    let answerable = () => true, readable = true;
    if (this.#status(row) === "pending" && handler?.available) {
      try { answerable = await handler.available(); } catch { readable = false; }
    }
    return () => {
      if (this.#status(row) !== "pending") return ended();
      if (this.#claims.has(reviewId)) return unavailable("agent.review_decision_pending", "workbench.agent-review.decision-saving");
      if (!handler || this.#deciders.get(reviewId) !== handler) return unavailable("agent.capability_unavailable", "workbench.agent-review.no-owner");
      if (!readable) return unavailable("agent.capability_unavailable", "workbench.agent-review.owner-unreadable");
      let current: boolean;
      try { current = answerable(); } catch { return unavailable("agent.capability_unavailable", "workbench.agent-review.owner-unreadable"); }
      if (this.#status(row) !== "pending") return ended();
      if (!current) return unavailable("agent.pending_not_open", "workbench.agent-review.no-waiter");
      const allowed = { available: true as const };
      try { requireSynchronous(handler.assertApprovalCurrent?.()); }
      catch { return { reject: allowed, approve: { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } } }; }
      return { reject: allowed, approve: pluginOperation(row.request) && !this.#authorities.get(reviewId)?.holds()
        ? { available: false, code: "agent.review_not_permitted", reason: { owner: "workbench", key: "workbench.agent-review.authority-ended" } } : allowed };
    };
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
      throw agentErrors.review_unknown("找不到这条待审操作");
    }
    if (this.#status(row) !== "approved" || this.#consumed.has(reviewId)) {
      throw agentErrors.review_not_approved("这条操作没有可用的批准；未经批准不得执行");
    }
    this.#consumed.add(reviewId);
    return structuredClone(row.request);
  }

  /** Record what really happened after an approved effect ran. */
  settle(reviewId: string, outcome: { ok: boolean; error?: string }, options?: { restored?: boolean }): AgentReviewReceipt {
    return this.#settle(reviewId, outcome, !options?.restored);
  }

  /** The execution owner verified cancellation AND a not-dispatched receipt; no workspace change was possible. */
  settleNotDispatched(reviewId: string, error: string): AgentReviewReceipt {
    if (this.#rows.get(reviewId)?.receipt.status === "approved") this.#consumed.add(reviewId);
    return this.#settle(reviewId, { ok: false, error }, false);
  }

  #settle(reviewId: string, outcome: { ok: boolean; error?: string }, notify: boolean): AgentReviewReceipt {
    const row = this.#rows.get(reviewId);
    if (!row) {
      throw agentErrors.review_unknown("找不到这条待审操作");
    }
    if (!this.#consumed.has(reviewId)) {
      throw agentErrors.review_not_approved("没有消费过批准的操作不能记录执行结果");
    }
    const effectError = outcome.ok ? null : outcome.error ?? "执行失败";
    if (row.receipt.effect_settled || row.receipt.effect_error !== null) {
      if (row.receipt.effect_settled !== outcome.ok || row.receipt.effect_error !== effectError) {
        throw agentErrors.review_already_decided("实际执行回执已经落定，不能用另一结果覆盖");
      }
      return structuredClone(row.receipt);
    }
    delete row.receipt.delivery_error;
    delete row.receipt.effect_uncertain;
    row.receipt = {
      ...row.receipt,
      effect_settled: outcome.ok,
      effect_error: effectError,
    };
    try { if (notify) this.#notifySettlement(row); }
    finally { this.#release(reviewId); }
    return structuredClone(row.receipt);
  }

  uncertain(reviewId: string, reason: string, options?: { restored?: boolean }): void {
    const row = this.#rows.get(reviewId);
    if (!row || row.receipt.effect_settled || row.receipt.effect_error !== null) return;
    if (row.receipt.effect_uncertain === reason) return;
    row.receipt.effect_uncertain = reason;
    if (!options?.restored) this.#notifySettlement(row);
  }

  /** Withdraw everything still pending for one run, e.g. when the user stops it. */
  cancelPending(runId: string, reason = "已取消"): number {
    let cancelled = 0;
    for (const row of this.#rows.values()) {
      if (row.request.run?.run_id !== runId || this.#status(row) !== "pending") continue;
      this.cancel(row.request.review_id, reason);
      cancelled += 1;
    }
    return cancelled;
  }

  #status(row: ReviewRow): AgentReviewStatus {
    if (row.receipt.status !== "pending") return row.receipt.status;
    const expires = row.request.expires_at;
    if (expires !== null && Date.parse(expires) <= this.#now().getTime()) {
      const claim = this.#claims.get(row.request.review_id); if (claim) claim.cancelled = true;
      row.receipt.status = "expired";
      this.#release(row.request.review_id);
    }
    return row.receipt.status;
  }

  #pending(reviewId: string): ReviewRow {
    const row = this.#rows.get(reviewId);
    if (!row) throw agentErrors.review_unknown("找不到这条待审操作");
    const status = this.#status(row);
    if (status === "expired") throw agentErrors.review_expired("这条待审操作已过期，请重新发起");
    if (status !== "pending") throw agentErrors.review_already_decided("这条待审操作已经有结论了");
    return row;
  }

  #release(reviewId: string, awaitingEffect = false): void {
    this.#deadlines.delete(reviewId);
    this.#deciders.delete(reviewId);
    if (!awaitingEffect) this.#authorities.delete(reviewId);
  }
}
