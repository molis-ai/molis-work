import { ActionError, isPlatformTextKey, ACTION_ERROR_TEXT_KEYS, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { savedRefusal, type SavedRefusal } from "./prologue-refusals.js";
import type { Effect, Runtime, ExactRef, PolicyRule } from "@prologue/sdk";
import type { AgentReviewObservation, AgentReviewReceipt, AgentReviewRecoveryView, AgentReviewRequest, AgentPluginOperation, AgentPluginReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentReviewQueue } from "../reviews.js";
import { reviewRefresh, isPluginOperationReview, pluginOperationOf, type ReviewAuthority, type ReviewDecisionCommit } from "../review-helpers.js";
import type { ReviewDecisionControl, ReviewDecisionStore, ReviewPermission } from "../review-decisions.js";
import { agentErrors } from "../errors.js";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { prologueReviewReference } from "./prologue-review-decisions.js";
import { inspectReviewEffect } from "./prologue-checkpoints.js";

/** What recovering one plugin operation needs from the reviews that own it: their live and recovering sets, and how a result is settled. */
interface PluginRecoveryState {
  runtime: Runtime;
  queue: AgentReviewQueue;
  saveReconciliation(key: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>, control: ReviewDecisionControl): Promise<void>;
  undoReconciliation(key: string, value: { actor_id: string; at: string }, control: ReviewDecisionControl): Promise<void>;
  saveAcknowledgement(key: string, value: NonNullable<AgentReviewReceipt["acknowledged"]>, control: ReviewDecisionControl): Promise<void>;
  live: ReadonlySet<string>;
  recovering: Set<string>;
  track<T>(pending: Promise<T>): Promise<T>;
  closed(): boolean;
  settle(effect: Effect, request: AgentReviewRequest): Promise<void>;
}

/**
 * Let the person check a plugin operation whose result is unknown, against what the declared kind's reconcile action reads now: refresh
 * from the execution record, mark it did not happen in one step (optional reason, still verifying observation revision per C-08), go on with
 * the folder while the outcome stays unknown (`acknowledge`: nothing is settled or run again), or undo a manual not-happened closure (SUP-04). What the plugin's read shows is evidence for the person, never proof by itself.
 */
export function bindPluginRecovery({ runtime, queue, saveReconciliation, undoReconciliation, saveAcknowledgement, live, recovering, track, closed, settle }: PluginRecoveryState, effect: Effect, request: AgentReviewRequest) {
  if (!pluginOperationOf(request)?.reconcile_action) return;
  const isUncertain = (current: Effect | undefined, dispatch: { state: string }, receipt: AgentReviewReceipt) =>
    (current?.state === "reconcile-required" && dispatch.state === "unknown")
    || (current?.state === "failed" && dispatch.state === "not-dispatched" && Boolean(receipt.effect_uncertain));
  const inspect = async (observe: () => Promise<AgentReviewObservation>): Promise<AgentReviewRecoveryView> => {
    const current = runtime.effects.get(effect.ref), dispatch = await runtime.effects.inspectDispatch(effect.ref);
    let observation: AgentReviewObservation | null = null;
    let message: AgentReviewRecoveryView["message"] = { owner: "workbench", key: "workbench.agent-review.recovery-manual-evidence" };
    try { observation = await observe(); }
    catch (error) {
      const failure = savedRefusal(error);
      const key = failure.text_key;
      if (key) {
        const owner = isPlatformTextKey(key) ? "workbench" : request.plugin_id;
        message = { owner, key, ...(failure.text_args ? { args: textArgs(failure.text_args) } : {}) };
      } else message = { owner: "workbench", key: "workbench.agent-review.recovery-unreadable" };
    }
    const receipt = queue.receipt(request.review_id)!;
    const idle = !live.has(effect.ref.id) && !closed();
    const uncertain = isUncertain(current, dispatch, receipt);
    if (!idle) message = { owner: "workbench", key: "workbench.agent-review.recovery-still-busy" };
    else if (!uncertain) message = { owner: "workbench", key: "workbench.agent-review.recovery-settled" };
    else if (observation?.matches_after) message = { owner: "workbench", key: "workbench.agent-review.recovery-matches-after" };
    else if (observation && !observation.matches_before) message = { owner: "workbench", key: "workbench.agent-review.recovery-different" };
    else if (observation) message = { owner: "workbench", key: "workbench.agent-review.recovery-matches-before" };
    return { review_id: request.review_id, receipt, observation,
      can_confirm_not_happened: receipt.status === "approved" && !receipt.decision_save_error
        && idle && uncertain && observation?.matches_before === true && observation.matches_after === false,
      can_confirm_happened: false,
      can_acknowledge: receipt.status === "approved" && !receipt.decision_save_error && idle && uncertain && observation !== null && !receipt.acknowledged, message };
  };
  const resolve: Parameters<AgentReviewQueue["registerRecoveryHandler"]>[1]["resolve"] = async (input, observe, control) => {
    if (closed() || live.has(effect.ref.id) || recovering.has(effect.ref.id)) throw agentErrors.review_decision_pending("Original operation is still running", { key: "workbench.agent-review.recovery-still-busy" });
    if (input.action !== "refresh" && input.action !== "not-happened" && input.action !== "acknowledge" && input.action !== "undo") throw agentErrors.recovery_refused("Invalid recovery action", { key: "workbench.agent-review.bad-recovery-action" });
    control.assertCurrent();
    recovering.add(effect.ref.id);
    try {
      const report = await runtime.effects.readRecovery();
      if (report.unavailable.length) throw agentErrors.review_unreadable("Cannot read the original operation record", { key: "workbench.agent-review.owner-unreadable" });
      const current = runtime.effects.get(effect.ref), dispatch = await runtime.effects.inspectDispatch(effect.ref);
      if (!current) throw agentErrors.review_unreadable("Cannot read the original operation record", { key: "workbench.agent-review.owner-unreadable" });
      if (input.action === "refresh") {
        control.assertCurrent();
        if (current.state === "reconcile-required" && dispatch.state !== "unknown") {
          if (dispatch.state === "not-dispatched") await runtime.effects.reconcile(effect.ref, { kind: "known-not-happened", why: "Host dispatch record confirms the original operation was not dispatched." });
          else if (dispatch.receiptId) await runtime.effects.reconcile(effect.ref, { kind: "host-receipt", receiptId: dispatch.receiptId });
        }
        await settle(effect, request);
      } else if (input.action === "undo") {
        const receipt = queue.receipt(request.review_id);
        if (current.state !== "failed" || dispatch.state !== "not-dispatched" || !receipt?.reconciliation || receipt.effect_uncertain) {
          throw agentErrors.recovery_refused("No confirmed non-execution to undo", { key: "workbench.prologue.error.nothing-to-undo" });
        }
        if (!input.actor_id.trim()) throw new ActionError("actions.input_invalid", "Missing actor for reconciliation undo", { text_key: "common.error.invalid" });
        await undoReconciliation(effect.proposal.inputFingerprint, { actor_id: input.actor_id, at: new Date().toISOString() }, control);
        queue.reopenReconciliation(request.review_id, { code: "actions.outcome_unknown", text_key: "workbench.prologue.error.recheck-operation" });
      } else if (input.action === "acknowledge") {
        if (!input.actor_id.trim()) throw new ActionError("actions.input_invalid", "Missing actor for acknowledgement", { text_key: "common.error.invalid" });
        const view = await inspect(observe);
        // Only over what the person was shown: a place that moved since is looked at again.
        if (!view.can_acknowledge || !input.revision || view.observation?.revision !== input.revision) throw agentErrors.recovery_refused("The place changed since the person looked, or the operation is settled", { key: "workbench.agent-review.acknowledge-changed" });
        const value = { actor_id: input.actor_id, at: new Date().toISOString() };
        control.assertCurrent();
        await saveAcknowledgement(effect.proposal.inputFingerprint, value, control);
        queue.acknowledge(request.review_id, value);
        return { ...view, receipt: queue.receipt(request.review_id)!, can_acknowledge: false };
      } else {
        const receipt = queue.receipt(request.review_id);
        if (!receipt || !isUncertain(current, dispatch, receipt)) throw agentErrors.recovery_refused("Operation outcome already settled", { key: "workbench.agent-review.recovery-settled" });
        // SUP-04: reason is optional (AGENTS 不强迫填原因), while observation revision remains enforced (C-08).
        const reason = (input.reason ?? "").trim();
        if (!input.actor_id.trim()) throw new ActionError("actions.input_invalid", "Missing actor for non-execution confirmation", { text_key: "common.error.invalid" });
        const view = await inspect(observe);
        if (!view.can_confirm_not_happened || !input.revision || view.observation?.revision !== input.revision) throw agentErrors.recovery_refused("Reconciliation evidence changed or cannot prove non-execution", { key: "workbench.prologue.error.evidence-changed" });
        const value = { actor_id: input.actor_id, at: new Date().toISOString(), reason };
        // Re-observe and re-verify caller authority before writing reconciliation or settling the SDK effect (AP-P1-04).
        const latest = await observe();
        if (latest.revision !== input.revision || !latest.matches_before || latest.matches_after) throw agentErrors.recovery_refused("Evidence changed during reconciliation", { key: "workbench.prologue.error.evidence-unsaved" });
        control.assertCurrent();
        // The actual provenance commit checks the original caller. Only a saved finding can settle its original dispatch.
        await saveReconciliation(effect.proposal.inputFingerprint, value, control);
        control.assertCurrent();
        if (current.state === "reconcile-required") {
          await runtime.effects.reconcile(effect.ref, { kind: "known-not-happened", why: JSON.stringify({ ...value, revision: latest.revision }) });
        }
        await settle(effect, request);
      }
      return inspect(observe);
    } finally { recovering.delete(effect.ref.id); }
  };
  queue.registerRecoveryHandler(request.review_id, { async inspect(observe) {
    if (closed()) throw agentErrors.runtime_closed("Cannot reconcile during shutdown", { key: "common.error.service-stopping" });
    return track(inspect(observe));
  }, resolve(input, observe, control) {
    return track(resolve(input, observe, control));
  } });
}

/**
 * One person-reviewed operation a plugin asks for (`services.reviews`, batch 109-2): its declared kind and where it runs, as the platform
 * resolved them from the asking installation's own Manifest and the project's directories, and the plugin's document in one of the two
 * platform shapes. The platform knows no kind by name.
 */
interface PluginOperationIntent {
  project_id: string;
  proposal_fingerprint: string;
  operation: AgentPluginOperation;
  document: AgentPluginReviewDocument;
}

/** Who asked is stored, never inferred from the operation: a record without it is not read (no fallback for older ones). */
type StoredReview = PluginOperationIntent & { kind: "molis-plugin-operation-review"; requested_at: string; plugin_id: string; install_id: string };

type Decision = Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note" | "reconciliation" | "acknowledged"> & {
  failure?: SavedRefusal;
  reconciliation_undone?: { actor_id: string; at: string };
};

export interface ProloguePluginOperationPort {
  /** `authority` is the installation that asks; it must hold `review:<kind>` before anything is written and again before it runs. */
  prepare(intent: PluginOperationIntent, execution: {
    authority: ReviewAuthority;
    check(): Promise<void>;
    execute(assertCurrent: () => void): Promise<void>;
    isPluginRaised?(error: unknown): boolean;
    /** What the person may let the asking AI do for good with their yes. */
    permission?: ReviewPermission;
    /** Whoever prepares it looks for an answer that needs no one first, and says when only the person is left (`awaitPerson`). */
    answered_first?: true;
  }): Promise<AgentReviewRequest>;
  close(): Promise<void>;
}

interface Ports {
  runtime: Runtime;
  queue: AgentReviewQueue;
  decisionStore: ReviewDecisionStore;
  publish(value: unknown): Promise<ExactRef<"resource">>;
  read(ref: ExactRef<"resource">): Promise<unknown>;
  saveDecision(key: string, value: Decision): Promise<void>;
  saveFailure(key: string, failure: SavedRefusal): Promise<void>;
  saveReconciliation(key: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>, decision: Decision): Promise<void>;
  undoReconciliation(key: string, value: { actor_id: string; at: string }, decision: Decision): Promise<void>;
  saveAcknowledgement(key: string, value: NonNullable<AgentReviewReceipt["acknowledged"]>, decision: Decision): Promise<void>;
  readDecision(key: string): Promise<Decision | undefined>;
}

const SUBJECT = "molis.plugin.operation";

/** Runtime policy rule letting a plugin's reviewed operations enter awaiting-approval (never auto-allowed). */
export const PLUGIN_OPERATION_REVIEW_RULE: PolicyRule = { source: "runtime", effect: "ask", match: { what: "tool", name: SUBJECT } };

const assertHolds = (authority: ReviewAuthority, intent: PluginOperationIntent) => {
  if (authority.kind !== intent.operation.kind || !authority.holds()) throw agentErrors.review_not_permitted("Plugin lacks the requested review grant", { key: "workbench.prologue.error.operation-forbidden" });
};

/** One original operation per installation: two plugins, or two installations, may pick the same operation id. */
const fingerprint = (input: PluginOperationIntent, owner: { plugin_id: string; install_id: string }) =>
  sha256Json([input.project_id, owner.plugin_id, owner.install_id, input.operation.kind, input.operation.operation_id]);

function requestOf(effect: Effect, saved: StoredReview): AgentReviewRequest {
  if (!effect.pending) throw agentErrors.review_unreadable("Missing original plugin operation pending", { key: "common.error.unavailable" });
  const reviewId = `prologue-plugin:${effect.pending.ref.id}`;
  return { review_id: reviewId, reference: prologueReviewReference(saved, reviewId, effect, { workspace_id: saved.operation.workspace_id, operation_id: saved.operation.operation_id, kind: saved.operation.kind, proposal_fingerprint: saved.proposal_fingerprint }), run: null,
    operation: structuredClone(saved.operation), project_id: saved.project_id, plugin_id: saved.plugin_id, kind: saved.document.kind, document: saved.document,
    requested_at: saved.requested_at };
}

/** The stored review behind a plugin operation's effect; null for an effect that is not one, an error for one whose owner cannot be read. */
async function savedOf(ports: Ports, effect: Effect): Promise<StoredReview | null> {
  if (effect.proposal.subject.what !== "tool" || effect.proposal.subject.name !== SUBJECT || !effect.proposal.reviewRef) return null;
  const value = await ports.read(effect.proposal.reviewRef) as StoredReview;
  if (value?.kind !== "molis-plugin-operation-review" || !value.project_id || typeof value.plugin_id !== "string" || !value.plugin_id || typeof value.install_id !== "string" || !value.install_id
    || !isPluginOperationReview({ run: null, operation: value.operation, kind: value.document?.kind, document: value.document })) throw agentErrors.review_unreadable("Plugin operation review ownership is unreadable", { key: "common.error.unavailable" });
  return value;
}

/**
 * Keep the executor's specific refusal (every raise names its words), even across a restart. A failure with nothing specific to say keeps
 * no words: no key, only its kind's sentence (what every error from a plugin's process carries when it named none), or the plugin's own key
 * that cannot be read here. The record then says what it knows in its own sentence (not run, failed, or unconfirmed and never retried),
 * never a kind's generic "try again", which would be wrong advice for an outcome that may have happened.
 */
function operationFailure(error: Error, isPluginRaised?: (error: unknown) => boolean): SavedRefusal {
  const failure = savedRefusal(error);
  if (!failure.text_key || KIND_SENTENCES.has(failure.text_key)) return withoutWords(failure);
  if (isPlatformTextKey(failure.text_key)) {
    return !isPluginRaised?.(error) || isSharedRefusalTextKey(failure.text_key) ? failure : withoutWords(failure);
  }
  const words = tryUiText(failure.text_key, failure.text_args);
  return words ? { ...failure, words } : withoutWords(failure);
}

const KIND_SENTENCES: ReadonlySet<string> = new Set(Object.values(ACTION_ERROR_TEXT_KEYS));

const withoutWords = ({ text_key: _key, text_args: _args, ...failure }: SavedRefusal): SavedRefusal => failure;

/** Carry an effect's settled outcome onto its review; an outcome not yet known stays uncertain and is never retried. */
async function settleReview(ports: Ports, effect: Effect, request: AgentReviewRequest, error?: unknown, restored = false, isPluginRaised?: (error: unknown) => boolean) {
  const { runtime, queue } = ports;
  const { effect: inspected, dispatch, inspectionFailure } = await inspectReviewEffect(runtime, effect.ref);
  let current = inspected;
  const receipt = queue.receipt(request.review_id);
  if ((restored || receipt?.delivery_error) && current && ["prepared", "awaiting-approval", "authorized"].includes(current.state) && dispatch.state === "not-dispatched") {
    try { await runtime.effects.cancel(effect.ref); } catch (failure) { error ??= failure; }
    current = runtime.effects.get(effect.ref);
  }
  const readProjection = () => ports.readDecision(effect.proposal.inputFingerprint);
  if (!current || dispatch.state === "unknown" || !["completed", "failed", "denied", "cancelled"].includes(current.state)) {
    const saved = receipt?.status === "approved" ? await readProjection().catch(() => undefined) : undefined;
    const failure = inspectionFailure instanceof Error ? operationFailure(inspectionFailure)
      : error instanceof Error ? operationFailure(error, isPluginRaised) : saved?.failure;
    if (failure?.text_key) queue.uncertain(request.review_id, { ...failure, text_key: failure.text_key }, { restored });
    else if (!receipt?.effect_uncertain) queue.uncertain(request.review_id, { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" }, { restored });
    if (saved?.acknowledged) queue.acknowledge(request.review_id, saved.acknowledged, { restored: true });
    return;
  }
  if (receipt?.status === "approved") {
    // Automatic and manual refresh both need the original reconciliation or its undo: an unreadable record keeps just this operation
    // unresolved. Other outcomes use the projection only for what was learned afterwards (a failure reason).
    const mayHaveReconciliation = current.state === "failed" && dispatch.state === "not-dispatched";
    let saved: Decision | undefined;
    try { saved = await readProjection(); }
    catch {
      if (mayHaveReconciliation) {
        if (!receipt.effect_uncertain) queue.uncertain(request.review_id, { code: "actions.outcome_unknown", text_key: "workbench.assistant-card-view.status-unknown" }, { restored });
        return;
      }
    }
    if (mayHaveReconciliation && saved?.reconciliation_undone && !saved?.reconciliation) {
      queue.uncertain(request.review_id, { code: "actions.outcome_unknown", text_key: "workbench.prologue.error.recheck-operation" }, { restored });
      if (saved.acknowledged) queue.acknowledge(request.review_id, saved.acknowledged, { restored: true });
      return;
    }
    const reconciled = mayHaveReconciliation ? saved?.reconciliation : undefined;
    const failure = error instanceof Error ? operationFailure(error, isPluginRaised) : saved?.failure;
    const code = failure?.code ?? "actions.execution_failed";
    if (dispatch.state === "not-dispatched" && !reconciled) {
      queue.settleNotDispatched(request.review_id, failure?.text_key
        ? { code, text_key: "workbench.prologue.error.not-run-reason", reason: failure }
        : { code, text_key: "workbench.prologue.error.not-run" });
    } else {
      const outcome = current.state === "completed" && dispatch.state === "dispatched" && dispatch.ok === true
        ? { ok: true } : { ok: false, error: reconciled ? { code, text_key: "workbench.agent-review.not-happened" }
          : { ...failure, code, text_key: failure?.text_key ?? "workbench.prologue.error.operation-failed" } };
      queue.settle(request.review_id, outcome, { restored });
    }
    if (reconciled) queue.recordReconciliation(request.review_id, reconciled);
  } else if (["cancelled", "denied", "failed"].includes(current.state)) {
    queue.cancel(request.review_id, { code: "actions.cancelled", text_key: "workbench.prologue.error.withdrawn" }); queue.confirmDecisionClosed(request.review_id);
  }
}

/** SDK Effects owns dispatch/recovery. The Host retains review provenance and refusal codes, never execution state. */
export function createProloguePluginOperations(ports: Ports): ProloguePluginOperationPort {
  const { runtime, queue } = ports;
  const live = new Set<string>(), restored = new Set<string>(), working = new Map<string, Promise<AgentReviewRequest>>();
  const checking = new Map<string, { effect: Effect; restored: boolean }>();
  const refreshing = new Map<string, Promise<void>>();
  const settling = new Set<Promise<unknown>>();
  const busy = new Set<string>();
  const recovering = new Set<string>();
  let closed = false;
  const track = <T>(pending: Promise<T>): Promise<T> => {
    settling.add(pending);
    return pending.finally(() => settling.delete(pending));
  };
  const settle = (effect: Effect, request: AgentReviewRequest, error?: unknown, restored = false, isPluginRaised?: (error: unknown) => boolean) =>
    settleReview(ports, effect, request, error, restored, isPluginRaised);
  const bindRecovery = (effect: Effect, request: AgentReviewRequest): void => bindPluginRecovery({ runtime, queue, saveReconciliation: (key, value, control) => {
    const receipt = queue.receipt(request.review_id)!;
    return ports.decisionStore.withControl(control, () => ports.saveReconciliation(key, value,
      { status: receipt.status, decided_by: receipt.decided_by, decided_at: receipt.decided_at, note: receipt.note }));
  }, undoReconciliation: (key, value, control) => {
    const receipt = queue.receipt(request.review_id)!;
    return ports.decisionStore.withControl(control, () => ports.undoReconciliation(key, value,
      { status: receipt.status, decided_by: receipt.decided_by, decided_at: receipt.decided_at, note: receipt.note }));
  }, saveAcknowledgement: (key, value, control) => {
    const receipt = queue.receipt(request.review_id)!;
    return ports.decisionStore.withControl(control, () => ports.saveAcknowledgement(key, value,
      { status: receipt.status, decided_by: receipt.decided_by, decided_at: receipt.decided_at, note: receipt.note }));
  }, live, recovering, track, closed: () => closed, settle }, effect, request);
  // Plugin operations from before this process are brought back once per board; every later one is registered live here,
  // so rereading the whole execution ledger on each review refresh found nothing new and cost a disk read per record.
  const historyByProject = new Map<string, Promise<void>>();
  const loadHistory = async (projectId: string) => {
    const report = await runtime.effects.readRecovery();
    if (report.unavailable.length) throw agentErrors.review_unreadable("Cannot start a plugin operation with unreadable execution records", { key: "workbench.prologue.error.review-history" });
    for (const effect of report.effects) {
      if (live.has(effect.ref.id) || restored.has(effect.ref.id)) continue;
      const saved = await savedOf(ports, effect);
      if (!saved || saved.project_id !== projectId) continue;
      const request = requestOf(effect, saved);
      // The decision store is the only record of a decision (S-review-decision-provenance); the projection keeps outcomes, not votes.
      let recorded;
      try { recorded = await ports.decisionStore.read(request.reference); }
      catch {
        queue.restoreUnreadableDecision(request, async () => ({ request, decision: null }));
        checking.set(request.review_id, { effect, restored: true });
        bindRecovery(effect, request); restored.add(effect.ref.id); continue;
      }
      if (recorded) queue.restoreRecordedDecision(recorded);
      else queue.restoreDecision(request, null);
      await settle(effect, request, undefined, true);
      bindRecovery(effect, request);
      if (queue.receipt(request.review_id)?.effect_uncertain) checking.set(request.review_id, { effect, restored: true });
      restored.add(effect.ref.id);
    }
  };
  const restore = (projectId: string): Promise<void> => {
    const previous = historyByProject.get(projectId);
    if (previous) return previous;
    const read = loadHistory(projectId).catch(error => { historyByProject.delete(projectId); throw error; });
    historyByProject.set(projectId, read);
    return read;
  };
  const refresh = async (projectId: string) => {
    // History settles each newly loaded item once. Retry an unresolved read only on a later refresh.
    const previous = [...checking];
    await restore(projectId);
    for (const [reviewId, original] of previous) {
      if (checking.get(reviewId) !== original) continue;
      const effect = runtime.effects.get(original.effect.ref);
      if (!effect || recovering.has(effect.ref.id)) continue;
      const request = queue.get(reviewId);
      const receipt = queue.receipt(reviewId);
      if (!request || request.project_id !== projectId || queue.isDeciding(reviewId) || receipt?.decision_save_error || !original.restored && !receipt?.delivery_error && !receipt?.effect_uncertain) continue;
      recovering.add(effect.ref.id);
      try {
        await settle(effect, request, undefined, original.restored); live.delete(effect.ref.id); restored.add(effect.ref.id);
        if (!queue.receipt(reviewId)?.effect_uncertain && ["completed", "failed", "denied", "cancelled"].includes(runtime.effects.get(effect.ref)?.state ?? "")) checking.delete(reviewId);
      } finally { recovering.delete(effect.ref.id); }
    }
  };
  const detach = queue.registerRefresh(reviewRefresh(refreshing, () => closed, projectId => track(refresh(projectId))));
  return { async prepare(input, execution) {
    if (closed) throw new ActionError("actions.unavailable", "Plugin operations are closing", { text_key: "common.error.service-stopping" }); assertHolds(execution.authority, input);
    const intent = structuredClone(input), owner = { plugin_id: execution.authority.plugin_id, install_id: execution.authority.install_id }, key = fingerprint(intent, owner);
    if (!/^[a-f0-9]{64}$/.test(intent.proposal_fingerprint)) throw new ActionError("actions.input_invalid", "Plugin operation lacks a valid proposal fingerprint", { text_key: "common.error.invalid" });
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(intent.operation.operation_id)) throw new ActionError("actions.input_invalid", "Invalid plugin operation ID", { text_key: "common.error.invalid" });
    if (!isPluginOperationReview({ run: null, operation: intent.operation, kind: intent.document.kind, document: intent.document })) throw agentErrors.review_unknown("Invalid plugin operation review shape", { key: "common.error.invalid" });
    const pending = working.get(key); if (pending) return pending;
    const task = (async () => {
      await restore(intent.project_id);
      const existing = runtime.effects.find(key);
      if (existing) {
        const old = await savedOf(ports, existing);
        if (!old || JSON.stringify({ ...old, requested_at: undefined, kind: undefined }) !== JSON.stringify({ ...intent, ...owner })) throw new ActionError("actions.conflict", "Operation ID already bound to a different review", { text_key: "common.error.conflict" });
        const original = queue.list(intent.project_id).find(item => item.plugin_id === owner.plugin_id && item.reference.owner.install_id === owner.install_id
          && item.operation?.kind === intent.operation.kind && item.operation.operation_id === intent.operation.operation_id);
        if (!original) throw agentErrors.review_unreadable("Cannot redispatch an unreadable review", { key: "workbench.agent-review.owner-unreadable" });
        return original;
      }
      // One writer at a time in a folder: an operation that writes it waits for every other writing one there, and an installation's own
      // operations in one folder go one after another.
      const workspaceKey = JSON.stringify([intent.project_id, intent.operation.workspace_id]);
      if (busy.has(workspaceKey) || queue.list(intent.project_id).some(item => {
        const other = pluginOperationOf(item);
        if (!other || other.workspace_id !== intent.operation.workspace_id) return false;
        if (!(other.writes_workspace && intent.operation.writes_workspace) && !(item.plugin_id === owner.plugin_id && item.reference.owner.install_id === owner.install_id)) return false;
        const receipt = queue.receipt(item.review_id);
        // One whose outcome stays unknown stops holding the folder once a person looked at how it stands and went on.
        if (receipt?.acknowledged) return false;
        return receipt?.effect_uncertain || receipt?.status === "pending" || receipt?.status === "approved" && !receipt.effect_settled && !receipt.effect_error;
      })) throw new ActionError("actions.conflict", "Folder has a pending or unresolved operation", { text_key: "workbench.prologue.error.operation-busy" });
      busy.add(workspaceKey);
      try {
        await execution.check(); assertHolds(execution.authority, intent);
        const now = await runtime.readClock();
        const saved: StoredReview = { ...intent, ...owner, kind: "molis-plugin-operation-review", requested_at: new Date(now.wallTimeMs).toISOString() };
        const reviewRef = await ports.publish(saved);
        const effect = await runtime.effects.submit({ kind: "local_write", subject: { what: "tool", name: SUBJECT, input: key },
          summary: `${owner.plugin_id} · ${intent.operation.kind}`, inputFingerprint: key, reviewRef }, { restrict: "ask" });
        if (closed || effect.state !== "awaiting-approval" || !effect.pending) { await runtime.effects.cancel(effect.ref); throw new ActionError("actions.conflict", "Plugin operation did not reach approval", { text_key: "workbench.prologue.error.operation-unapproved" }); }
        const request = requestOf(effect, saved);
        live.add(effect.ref.id);
        checking.set(request.review_id, { effect, restored: false });
        const withdraw = () => {
          live.delete(effect.ref.id);
          restored.add(effect.ref.id);
          // A failed storage write is reconciled by refresh or after restart, with no execution authority.
          void track(runtime.effects.cancel(effect.ref)).then(() => checking.delete(request.review_id),
            () => checking.set(request.review_id, { effect, restored: true }));
        };
        try { queue.request(request, execution.authority, withdraw, execution.answered_first); }
        catch (error) {
          live.delete(effect.ref.id); checking.delete(request.review_id);
          await runtime.effects.cancel(effect.ref);
          throw error;
        }
        if (queue.receipt(request.review_id)?.status === "cancelled") return request;
        bindRecovery(effect, request);
        const answerable = () => !closed && live.has(effect.ref.id) && runtime.effects.get(effect.ref)?.state === "awaiting-approval"
          && runtime.effects.pendings.get(effect.pending!.ref)?.state === "open";
        const decide = async (decision: Parameters<AgentReviewQueue["respond"]>[0], commit: ReviewDecisionCommit) => {
          if (!answerable()) throw agentErrors.review_already_decided("Original approval wait ended before dispatch", { key: "workbench.agent-review.no-waiter" });
          const receipt = await commit();
          const assertCurrent = () => { commit.assertCurrent(); if (!answerable()) throw agentErrors.review_version_changed("Approval wait ended before delivery", { key: "workbench.prologue.error.decision-expired" }); };
          try {
            assertCurrent();
            const { status, decided_by, decided_at, note } = receipt;
            await commit.effect(() => ports.saveDecision(key, { status, decided_by, decided_at, note }), assertCurrent);
            assertCurrent();
            if (decision.decision === "approve") queue.consumeApproval(request.review_id);
            // Kept as they said it, whatever comes of this one time.
            if (decision.remember === "permanent" && execution.permission) await queue.keepRule(request, execution.permission, receipt);
            const answered = await commit.effect(async () => runtime.effects.answer(effect.pending!.ref, { kind: "effect-approval", answer: decision.decision === "approve" ? "allow" : "deny" }, { assertBeforeAnswer: assertCurrent }));
            if (decision.decision === "approve") {
              if (!answered.authorized) throw agentErrors.review_not_approved("Executor did not accept approval", { key: "workbench.prologue.error.operation-unapproved" });
              let changed: unknown;
              try { await runtime.effects.dispatch(effect.ref, { recheck: async () => { try { assertHolds(execution.authority, intent); await execution.check(); commit.assertCurrent(); return true; } catch (error) { changed = error; return false; } },
                run: async () => {
                  const assertExecutionCurrent = () => { commit.assertCurrent(); assertHolds(execution.authority, intent); };
                  assertExecutionCurrent(); await execution.execute(assertExecutionCurrent);
                } }); }
              catch (error) {
                const failure = changed ?? error;
                // The receipt keeps the real refusal either way; only a restart's reconciliation could miss its details if this save fails.
                if (failure instanceof Error) await commit.effect(() => ports.saveFailure(key, operationFailure(failure, execution.isPluginRaised))).catch(() => undefined);
                await settle(effect, request, failure, false, execution.isPluginRaised); return queue.receipt(request.review_id)!;
              }
            }
            await settle(effect, request); return queue.receipt(request.review_id)!;
          } catch (error) {
            queue.deliveryFailed(request.review_id, { code: "actions.delivery_unknown", text_key: "workbench.prologue.error.decision-undelivered" });
            try {
              if (["prepared", "awaiting-approval", "authorized"].includes(runtime.effects.get(effect.ref)?.state ?? "")) await runtime.effects.cancel(effect.ref);
            } finally { await settle(effect, request, error, false, execution.isPluginRaised); }
            throw error;
          } finally {
            live.delete(effect.ref.id); restored.add(effect.ref.id);
            const receipt = queue.receipt(request.review_id);
            if (!receipt?.effect_uncertain && !receipt?.delivery_error && ["completed", "failed", "denied", "cancelled"].includes(runtime.effects.get(effect.ref)?.state ?? "")) checking.delete(request.review_id);
          }
        };
        queue.registerDecisionHandler(request.review_id, (decision, commit) => track(decide(decision, commit)), { available: async () => answerable, ...(execution.permission ? { permission: execution.permission } : {}) });
        return request;
      } finally { busy.delete(workspaceKey); }
    })();
    working.set(key, task);
    try { return await task; } finally { working.delete(key); }
  }, async close() {
    closed = true; detach();
    await Promise.allSettled(working.values());
    const report = await runtime.effects.readRecovery();
    for (const effect of report.effects) if (live.has(effect.ref.id) && ["prepared", "awaiting-approval", "authorized"].includes(effect.state)) {
      await runtime.effects.cancel(effect.ref); if (effect.pending) queue.cancel(`prologue-plugin:${effect.pending.ref.id}`, { code: "actions.cancelled", text_key: "workbench.prologue.error.withdrawn" });
    }
    // Decisions and recovery already in progress own their final receipts; keep storage and notification origins until they settle.
    await Promise.allSettled(settling);
  } };
}
