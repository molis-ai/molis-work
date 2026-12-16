import { createHash } from "node:crypto";
import type { Effect, ExactRef, PolicyRule, Runtime } from "@prologue/sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentPluginOperation, AgentPluginReviewDocument, AgentReviewReceipt, AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import type { AgentReviewQueue, ReviewAuthority, ReviewDecisionCommit } from "../reviews.js";
import type { ReviewDecisionStore } from "../review-decisions.js";
import { isPluginOperationReview, pluginOperationOf } from "../reviews.js";
import { prologueReviewReference } from "./prologue-review-decisions.js";
import { inspectReviewEffect } from "./prologue-review-effects.js";
import { bindPluginRecovery } from "./prologue-plugin-recovery.js";

/**
 * One person-reviewed operation a plugin asks for (`services.reviews`, batch 109-2): its declared kind and where it runs, as the platform
 * resolved them from the asking installation's own Manifest and the project's directories, and the plugin's document in one of the two
 * platform shapes. The platform knows no kind by name.
 */
export interface PluginOperationIntent {
  project_id: string;
  proposal_fingerprint: string;
  operation: AgentPluginOperation;
  document: AgentPluginReviewDocument;
}
/** Who asked is stored, never inferred from the operation: a record without it is not read (no fallback for older ones). */
type StoredReview = PluginOperationIntent & { kind: "molis-plugin-operation-review"; requested_at: string; plugin_id: string; install_id: string };
type Decision = Pick<AgentReviewReceipt, "status" | "decided_by" | "decided_at" | "note" | "reconciliation"> & {
  failure_reason?: string;
  reconciliation_undone?: { actor_id: string; at: string };
};
export interface ProloguePluginOperationPort {
  /** `authority` is the installation that asks; it must hold `review:<kind>` before anything is written and again before it runs. */
  prepare(intent: PluginOperationIntent, execution: { authority: ReviewAuthority; check(): Promise<void>; execute(assertCurrent: () => void): Promise<void> }): Promise<AgentReviewRequest>;
  close(): Promise<void>;
}
interface Ports {
  runtime: Runtime;
  queue: AgentReviewQueue;
  decisionStore: ReviewDecisionStore;
  publish(value: unknown): Promise<ExactRef<"resource">>;
  read(ref: ExactRef<"resource">): Promise<unknown>;
  saveDecision(key: string, value: Decision): Promise<void>;
  saveFailure(key: string, reason: string): Promise<void>;
  saveReconciliation(key: string, value: NonNullable<AgentReviewReceipt["reconciliation"]>, decision: Decision): Promise<void>;
  undoReconciliation(key: string, value: { actor_id: string; at: string }, decision: Decision): Promise<void>;
  readDecision(key: string): Promise<Decision | undefined>;
}
const SUBJECT = "molis.plugin.operation";
/** Runtime policy rule letting a plugin's reviewed operations enter awaiting-approval (never auto-allowed). */
export const PLUGIN_OPERATION_REVIEW_RULE: PolicyRule = { source: "runtime", effect: "ask", match: { what: "tool", name: SUBJECT } };
const assertHolds = (authority: ReviewAuthority, intent: PluginOperationIntent) => {
  if (authority.kind !== intent.operation.kind || !authority.holds()) throw agentErrors.review_not_permitted(`插件 ${authority.plugin_id} 没有声明、没有获得或已不再持有 review:${intent.operation.kind}，这项操作不能发起，也不会执行`);
};
/** One original operation per installation: two plugins, or two installations, may pick the same operation id. */
const fingerprint = (input: PluginOperationIntent, owner: { plugin_id: string; install_id: string }) =>
  createHash("sha256").update(JSON.stringify([input.project_id, owner.plugin_id, owner.install_id, input.operation.kind, input.operation.operation_id])).digest("hex");

function requestOf(effect: Effect, saved: StoredReview): AgentReviewRequest {
  if (!effect.pending) throw agentErrors.review_unreadable("插件操作缺少原审查等待");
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
    || !isPluginOperationReview({ run: null, operation: value.operation, kind: value.document?.kind, document: value.document })) throw agentErrors.review_unreadable("插件操作的审查归属不可读，不能猜测执行结果");
  return value;
}
/** Carry an effect's settled outcome onto its review; an outcome not yet known stays uncertain and is never retried. */
async function settleReview(ports: Ports, effect: Effect, request: AgentReviewRequest, error?: unknown, restored = false) {
  const { runtime, queue } = ports;
  const { effect: inspected, dispatch, inspectionFailure } = await inspectReviewEffect(runtime, effect.ref);
  let current = inspected;
  const receipt = queue.receipt(request.review_id);
  if ((restored || receipt?.delivery_error) && current && ["prepared", "awaiting-approval", "authorized"].includes(current.state) && dispatch.state === "not-dispatched") {
    try { await runtime.effects.cancel(effect.ref); } catch (failure) { error ??= failure; }
    current = runtime.effects.get(effect.ref);
  }
  const guidance = "这项操作的结果尚未确定，请按审查列出的内容核对；不会自动重复执行";
  const readProjection = () => ports.readDecision(effect.proposal.inputFingerprint);
  if (!current || dispatch.state === "unknown" || !["completed", "failed", "denied", "cancelled"].includes(current.state)) {
    const saved = receipt?.status === "approved" ? await readProjection().catch(() => undefined) : undefined;
    const reason = inspectionFailure instanceof Error ? inspectionFailure.message
      : error instanceof Error ? error.message : saved?.failure_reason ?? receipt?.effect_uncertain;
    queue.uncertain(request.review_id, reason ?? guidance, { restored });
    return;
  }
  if (receipt?.status === "approved") {
    // Automatic and manual refresh both need the original reconciliation or its undo. An unreadable
    // record keeps just this operation unresolved. Other outcomes use the projection for diagnostics only.
    const mayHaveReconciliation = current.state === "failed" && dispatch.state === "not-dispatched";
    let saved: Decision | undefined;
    try { saved = await readProjection(); }
    catch {
      if (mayHaveReconciliation) {
        queue.uncertain(request.review_id, receipt.effect_uncertain ?? guidance, { restored });
        return;
      }
    }
    if (mayHaveReconciliation && saved?.reconciliation_undone && !saved?.reconciliation) {
      queue.uncertain(request.review_id, "已撤销未发生收口，请重新核对原操作；不会自动重复执行", { restored });
      return;
    }
    const reconciled = mayHaveReconciliation ? saved?.reconciliation : undefined;
    const outcome = current.state === "completed" && dispatch.state === "dispatched" && dispatch.ok === true
      ? { ok: true } : { ok: false, error: reconciled ? "经核对，原操作未发生；不会自动重试"
        : error instanceof Error ? error.message : saved?.failure_reason ?? "这次操作没有完成；需要时重新预览，不会自动重试" };
    if (dispatch.state === "not-dispatched" && !reconciled) queue.settleNotDispatched(request.review_id, `确认未执行。${outcome.error ?? "原操作没有派出"}`);
    else queue.settle(request.review_id, outcome, { restored });
    if (reconciled) queue.recordReconciliation(request.review_id, reconciled);
  } else if (["cancelled", "denied", "failed"].includes(current.state)) {
    queue.cancel(request.review_id, "原操作未执行，已撤回"); queue.confirmDecisionClosed(request.review_id);
  }
}

/** SDK Effects owns dispatch/recovery. The Host retains review provenance and diagnostic text, never execution state. */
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
  const settle = (effect: Effect, request: AgentReviewRequest, error?: unknown, restored = false) => settleReview(ports, effect, request, error, restored);
  const bindRecovery = (effect: Effect, request: AgentReviewRequest): void => bindPluginRecovery({ runtime, queue, saveReconciliation: (key, value, control) => {
    const receipt = queue.receipt(request.review_id)!;
    return ports.decisionStore.withControl(control, () => ports.saveReconciliation(key, value,
      { status: receipt.status, decided_by: receipt.decided_by, decided_at: receipt.decided_at, note: receipt.note }));
  }, undoReconciliation: (key, value, control) => {
    const receipt = queue.receipt(request.review_id)!;
    return ports.decisionStore.withControl(control, () => ports.undoReconciliation(key, value,
      { status: receipt.status, decided_by: receipt.decided_by, decided_at: receipt.decided_at, note: receipt.note }));
  }, live, recovering, track, closed: () => closed, settle }, effect, request);
  // Plugin operations from before this process are brought back once per board; every later one is registered live here,
  // so rereading the whole execution ledger on each review refresh found nothing new and cost a disk read per record.
  const historyByProject = new Map<string, Promise<void>>();
  const loadHistory = async (projectId: string) => {
    const report = await runtime.effects.readRecovery();
    if (report.unavailable.length) throw agentErrors.review_unreadable("执行记录暂不可读，不能发起新的插件操作");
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
  const detach = queue.registerRefresh(projectId => {
    if (closed) return Promise.resolve();
    const previous = refreshing.get(projectId); if (previous) return previous;
    const pending = track(refresh(projectId)).finally(() => refreshing.delete(projectId));
    refreshing.set(projectId, pending); return pending;
  });
  return { async prepare(input, execution) {
    if (closed) throw new ActionError("actions.unavailable", "应用正在关闭"); assertHolds(execution.authority, input);
    const intent = structuredClone(input), owner = { plugin_id: execution.authority.plugin_id, install_id: execution.authority.install_id }, key = fingerprint(intent, owner);
    if (!/^[a-f0-9]{64}$/.test(intent.proposal_fingerprint)) throw new ActionError("actions.input_invalid", "插件操作缺少执行主人固定的参数与目标版本");
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(intent.operation.operation_id)) throw new ActionError("actions.input_invalid", "插件操作标识无效");
    if (!isPluginOperationReview({ run: null, operation: intent.operation, kind: intent.document.kind, document: intent.document })) throw agentErrors.review_unknown("插件操作的种类、目录或文档形状不完整");
    const pending = working.get(key); if (pending) return pending;
    const task = (async () => {
      await restore(intent.project_id);
      const existing = runtime.effects.find(key);
      if (existing) {
        const old = await savedOf(ports, existing);
        if (!old || JSON.stringify({ ...old, requested_at: undefined, kind: undefined }) !== JSON.stringify({ ...intent, ...owner })) throw new ActionError("actions.conflict", "这次操作标识已对应另一份审查，不能替换");
        const original = queue.list(intent.project_id).find(item => item.plugin_id === owner.plugin_id && item.reference.owner.install_id === owner.install_id
          && item.operation?.kind === intent.operation.kind && item.operation.operation_id === intent.operation.operation_id);
        if (!original) throw agentErrors.review_unreadable("原审查记录尚不可读，不能重新派出");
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
        return receipt?.effect_uncertain || receipt?.status === "pending" || receipt?.status === "approved" && !receipt.effect_settled && !receipt.effect_error;
      })) throw new ActionError("actions.conflict", "这个文件夹已有待审、执行中或结果未知的操作，请先处理原操作");
      busy.add(workspaceKey);
      try {
        await execution.check(); assertHolds(execution.authority, intent);
        const now = await runtime.readClock();
        const saved: StoredReview = { ...intent, ...owner, kind: "molis-plugin-operation-review", requested_at: new Date(now.wallTimeMs).toISOString() };
        const reviewRef = await ports.publish(saved);
        const effect = await runtime.effects.submit({ kind: "local_write", subject: { what: "tool", name: SUBJECT, input: key },
          summary: `${owner.plugin_id} · ${intent.operation.kind}`, inputFingerprint: key, reviewRef }, { restrict: "ask" });
        if (closed || effect.state !== "awaiting-approval" || !effect.pending) { await runtime.effects.cancel(effect.ref); throw new ActionError("actions.conflict", "插件操作没有进入可批准状态，未执行"); }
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
        try { queue.request(request, execution.authority, withdraw); }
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
          if (!answerable()) throw agentErrors.review_already_decided("原操作的等待已经结束，不能重新派出");
          const receipt = await commit();
          const assertCurrent = () => { commit.assertCurrent(); if (!answerable()) throw agentErrors.review_version_changed("原等待已结束，决定不会送达"); };
          try {
            assertCurrent();
            const { status, decided_by, decided_at, note } = receipt;
            await commit.effect(() => ports.saveDecision(key, { status, decided_by, decided_at, note }), assertCurrent);
            assertCurrent();
            if (decision.decision === "approve") queue.consumeApproval(request.review_id);
            const answered = await commit.effect(async () => runtime.effects.answer(effect.pending!.ref, { kind: "effect-approval", answer: decision.decision === "approve" ? "allow" : "deny" }, { assertBeforeAnswer: assertCurrent }));
            if (decision.decision === "approve") {
              if (!answered.authorized) throw agentErrors.review_not_approved("原执行方未接受批准，操作未执行");
              let changed: unknown;
              try { await runtime.effects.dispatch(effect.ref, { recheck: async () => { try { assertHolds(execution.authority, intent); await execution.check(); commit.assertCurrent(); return true; } catch (error) { changed = error; return false; } },
                run: async () => {
                  const assertExecutionCurrent = () => { commit.assertCurrent(); assertHolds(execution.authority, intent); };
                  assertExecutionCurrent(); await execution.execute(assertExecutionCurrent);
                } }); }
              catch (error) {
                let failure = changed ?? error;
                if (failure instanceof Error) {
                  const message = failure.message;
                  try { await commit.effect(() => ports.saveFailure(key, message)); }
                  catch { failure = new Error(`${failure.message}（详细原因未能保存，重启后可能无法显示）`); }
                }
                await settle(effect, request, failure); return queue.receipt(request.review_id)!;
              }
            }
            await settle(effect, request); return queue.receipt(request.review_id)!;
          } catch (error) {
            const reason = error instanceof Error ? error.message : "决定未送达";
            queue.deliveryFailed(request.review_id, reason);
            try {
              if (["prepared", "awaiting-approval", "authorized"].includes(runtime.effects.get(effect.ref)?.state ?? "")) await runtime.effects.cancel(effect.ref);
            } finally { await settle(effect, request, error); }
            throw error;
          } finally {
            live.delete(effect.ref.id); restored.add(effect.ref.id);
            const receipt = queue.receipt(request.review_id);
            if (!receipt?.effect_uncertain && !receipt?.delivery_error && ["completed", "failed", "denied", "cancelled"].includes(runtime.effects.get(effect.ref)?.state ?? "")) checking.delete(request.review_id);
          }
        };
        queue.registerDecisionHandler(request.review_id, (decision, commit) => track(decide(decision, commit)), { available: async () => answerable });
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
      await runtime.effects.cancel(effect.ref); if (effect.pending) queue.cancel(`prologue-plugin:${effect.pending.ref.id}`, "应用关闭，待审操作已撤回");
    }
    // Decisions and recovery already in progress own their final receipts; keep storage and notification origins until they settle.
    await Promise.allSettled(settling);
  } };
}
