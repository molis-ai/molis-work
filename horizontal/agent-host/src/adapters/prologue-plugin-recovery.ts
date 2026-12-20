import { ActionError, isPlatformTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { savedRefusal } from "./prologue-refusals.js";
import type { Effect, Runtime } from "@prologue/sdk";
import type { AgentReviewObservation, AgentReviewReceipt, AgentReviewRecoveryView, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pluginOperationOf, type AgentReviewQueue } from "../reviews.js";
import type { ReviewDecisionControl } from "../review-decisions.js";
import { agentErrors } from "../errors.js";

/** What recovering one plugin operation needs from the reviews that own it: their live and recovering sets, and how a result is settled. */
export interface PluginRecoveryState {
  runtime: Runtime;
  queue: AgentReviewQueue;
  saveReconciliation(key: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>, control: ReviewDecisionControl): Promise<void>;
  undoReconciliation(key: string, value: { actor_id: string; at: string }, control: ReviewDecisionControl): Promise<void>;
  live: ReadonlySet<string>;
  recovering: Set<string>;
  track<T>(pending: Promise<T>): Promise<T>;
  closed(): boolean;
  settle(effect: Effect, request: AgentReviewRequest): Promise<void>;
}

/**
 * Let the person check a plugin operation whose result is unknown, against what the declared kind's reconcile action reads now: refresh
 * from the execution record, mark it did not happen in one step (optional reason, still verifying observation revision per C-08), or
 * undo a manual not-happened closure (SUP-04). What the plugin's read shows is evidence for the person, never proof by itself.
 */
export function bindPluginRecovery({ runtime, queue, saveReconciliation, undoReconciliation, live, recovering, track, closed, settle }: PluginRecoveryState, effect: Effect, request: AgentReviewRequest) {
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
        && idle && uncertain && observation?.matches_before === true && observation.matches_after === false, message };
  };
  const resolve: Parameters<AgentReviewQueue["registerRecoveryHandler"]>[1]["resolve"] = async (input, observe, control) => {
    if (closed() || live.has(effect.ref.id) || recovering.has(effect.ref.id)) throw agentErrors.review_decision_pending("Original operation is still running", { key: "workbench.agent-review.recovery-still-busy" });
    if (input.action !== "refresh" && input.action !== "not-happened" && input.action !== "undo") throw agentErrors.recovery_refused("Invalid recovery action", { key: "workbench.agent-review.bad-recovery-action" });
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
