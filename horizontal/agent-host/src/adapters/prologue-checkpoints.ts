import { type DispatchProof, type DispatchReceipt, type Effect, type ExactRef, type Runtime, WORKSPACE_REWIND_KIND } from "@prologue/sdk";
import type { NodeHost, RoundState } from "./prologue-node-kit.js";
import { ACTION_TOOL_PREFIX } from "./prologue-action-tools.js";
import { isGatewayChange } from "./prologue-action-gateway.js";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createHash, randomUUID } from "node:crypto";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentCheckpoint, AgentCheckpointsCapability, AgentReviewDecisionInput, AgentReviewReceipt, AgentReviewRequest, AgentRewindReviewDocument, AgentWorkingDirectory } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentReviewQueue } from "../reviews.js";
import type { ReviewDecisionCommit } from "../review-helpers.js";
import type { ReviewDecisionStore } from "../review-decisions.js";
import { agentErrors } from "../errors.js";
import { prologueReviewReference } from "./prologue-review-decisions.js";
import { savedRefusal } from "./prologue-refusals.js";

type ReviewEffect = { effect: Effect | undefined; dispatch: DispatchReceipt | { state: "unknown" }; inspectionFailure?: unknown };

const committingReceipts = new WeakMap<Runtime, Map<string, Promise<ReviewEffect>>>();

/** Readers share the late-receipt fence without inspecting the dispatch or starting a reconciliation. */
export async function readReviewEffect(runtime: Runtime, ref: ExactRef<"effect">) {
  const committing = committingReceipts.get(runtime)?.get(ref.id);
  return committing ? (await committing).effect : runtime.effects.get(ref);
}

/** Reconcile only the original SDK dispatch evidence; never infer execution from business data or replay it. */
export async function inspectReviewEffect(runtime: Runtime, ref: ExactRef<"effect">): Promise<ReviewEffect> {
  const pending = () => committingReceipts.get(runtime)?.get(ref.id);
  try {
    const existing = pending();
    if (existing) return existing;
    const dispatch = await runtime.effects.inspectDispatch(ref);
    const receipt = pending();
    if (receipt) return receipt;
    let effect = runtime.effects.get(ref);
    if (effect?.state === "reconcile-required" && dispatch.state !== "unknown") {
      if (dispatch.state === "not-dispatched") await runtime.effects.reconcile(ref, { kind: "known-not-happened", why: "The original Host dispatch record confirms no dispatch." });
      else if (dispatch.receiptId) await runtime.effects.reconcile(ref, { kind: "host-receipt", receiptId: dispatch.receiptId });
      effect = runtime.effects.get(ref);
    }
    return { effect, dispatch };
  } catch (inspectionFailure) {
    // One unreadable receipt stays unknown without hiding unrelated reviews.
    return pending() ?? { effect: runtime.effects.get(ref), dispatch: { state: "unknown" }, inspectionFailure };
  }
}

/** The Node Host may still receive the result of a business action after the Run stops waiting. */
export function actionDispatchReceipts(host: NodeHost, state: Pick<RoundState, "actionReviews">, currentRuntime: () => Runtime | undefined) {
  const active = new Set<Promise<ReviewEffect>>();
  let closed = false;
  const bridged: NodeHost = { ...host, async openDispatch(input) {
    const runtime = currentRuntime();
    const effect = runtime?.effects.get({ kind: "effect", id: input.policyReceipt, revision: 1 });
    const permit = await host.openDispatch(input);
    const origin = effect?.proposal.origin, subject = effect?.proposal.subject;
    if (runtime && effect?.state === "dispatching" && origin?.session && origin.toolCall && subject?.what === "tool"
      && (isGatewayChange(subject.name) || subject.name.startsWith(ACTION_TOOL_PREFIX)) && `${runtime.identity.app.appId}~${effect.proposal.inputFingerprint}` === permit.fingerprint) {
      state.actionReviews.get(origin.session)?.bindReceipt(effect, async outcome => {
        if (closed) return false;
        const unresolved = runtime.effects.get(effect.ref);
        if (unresolved?.state !== "reconcile-required") return false;
        let receipts = committingReceipts.get(runtime);
        if (!receipts) { receipts = new Map(); committingReceipts.set(runtime, receipts); }
        const unknown: ReviewEffect = { effect: unresolved, dispatch: { state: "unknown" } };
        // Install the fence before any await. Readers must not observe the SDK's provisional in-memory state.
        const commit = Promise.resolve().then(async (): Promise<ReviewEffect> => {
          let proof: DispatchProof = { kind: "known-not-happened", why: "The original Assistant client cancelled before invoking the ActionService." };
          if (outcome === "completed") {
            const receipt = await host.closeDispatch({ permit, ok: true });
            if (receipt.fingerprint !== permit.fingerprint || receipt.ok !== true || !receipt.receiptId) return unknown;
            proof = { kind: "host-receipt", receiptId: receipt.receiptId };
          }
          const saved = await runtime.effects.reconcile(effect.ref, proof);
          if (saved.state !== (outcome === "completed" ? "completed" : "failed")) return unknown;
          return { effect: saved, dispatch: await runtime.effects.inspectDispatch(effect.ref) };
        }).catch(() => unknown);
        receipts.set(effect.ref.id, commit);
        active.add(commit);
        const verified = (await commit).dispatch.state !== "unknown";
        active.delete(commit);
        // Keep a conservative projection after an unconfirmed commit. The next Runtime rehydrates from the durable ledger.
        if (verified) receipts.delete(effect.ref.id);
        return verified;
      });
    }
    return permit;
  } };
  return { host: bridged, async close() { closed = true; await Promise.all(active); } };
}

/** Host-owned provenance only. Execution and content remain in SDK Effects/Resources. */
export interface PrologueRewindIntent {
  operation_id: string;
  checkpoint_id: string;
  directory: AgentWorkingDirectory;
  root_ref: ExactRef<"authorized-root">;
  requested_at: string;
}

interface CheckpointIndex {
  owner: { project_id: string; plugin_id: string; install_id: string };
  attempts: Array<{ frozen: { directory?: AgentWorkingDirectory }; run_id?: string }>;
  rewinds?: PrologueRewindIntent[];
}

interface Ports {
  runtime: Runtime;
  queue: AgentReviewQueue;
  decisionStore: ReviewDecisionStore;
  readIndex(id: string): Promise<CheckpointIndex | undefined>;
  remember(id: string, intent: PrologueRewindIntent): Promise<void>;
  readResource(ref: ExactRef<"resource">): Promise<unknown>;
}

const sameRef = (a: unknown, b: ExactRef<"authorized-root">) => {
  const value = a as Partial<ExactRef<"authorized-root">> | undefined;
  return value?.kind === b.kind && value.id === b.id && value.revision === b.revision;
};

const safePath = (path: unknown): path is string => typeof path === "string" && path.length > 0
  && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some(part => part === ".." || part === "." || !part);

/** The full preview a person approves a rewind on, read back from the SDK's review resource and checked against the intent. */
async function rewindDocument(readResource: Ports["readResource"], effect: Effect, intent: PrologueRewindIntent, sessionId: string): Promise<AgentRewindReviewDocument> {
  if (!effect.proposal.reviewRef || effect.proposal.origin?.session !== sessionId || effect.proposal.origin.run !== undefined) throw new Error("Rewind effect does not belong to this session");
  const value = await readResource(effect.proposal.reviewRef) as Record<string, unknown>;
  if (!value || value.kind !== WORKSPACE_REWIND_KIND || value.version !== 1 || value.operationKey !== intent.operation_id
    || value.checkpointId !== intent.checkpoint_id || value.sessionId !== sessionId || !sameRef(value.rootRef, intent.root_ref)
    || typeof value.previewFingerprint !== "string" || !Array.isArray(value.files) || value.files.length === 0) throw agentErrors.review_unreadable("Full checkpoint preview is unavailable", { key: "workbench.agent-review.change-unavailable" });
  const files = value.files.map((item: unknown) => {
    const file = item as { path?: unknown; current?: { exists?: unknown; text?: unknown }; restored?: { exists?: unknown; text?: unknown } };
    if (!safePath(file?.path) || typeof file.current?.exists !== "boolean" || typeof file.current.text !== "string"
      || typeof file.restored?.exists !== "boolean" || typeof file.restored.text !== "string") throw agentErrors.review_unreadable("Rewind preview is missing file contents", { key: "workbench.agent-review.change-unavailable" });
    return { path: file.path, change: !file.restored.exists ? "delete" as const : !file.current.exists ? "create" as const : "restore" as const,
      before_text: file.current.exists ? file.current.text : null, after_text: file.restored.exists ? file.restored.text : null };
  });
  return { kind: "rewind", checkpoint_id: intent.checkpoint_id, files };
}

/** What the review queue says once the SDK's effect has an outcome; a session whose outcome cannot be proven is held uncertain. */
async function settleRewind(runtime: Runtime, queue: AgentReviewQueue, uncertain: Set<string>, effectRef: ExactRef<"effect">, reviewId: string, options: { failure?: unknown; restored?: boolean } = {}): Promise<void> {
  let { effect, dispatch } = await inspectReviewEffect(runtime, effectRef);
  const receipt = queue.receipt(reviewId);
  let failure = options.failure;
  if ((options.restored || receipt?.delivery_error) && effect && ["prepared", "awaiting-approval", "authorized"].includes(effect.state) && dispatch.state === "not-dispatched") {
    try { await runtime.effects.cancel(effectRef); } catch (error) { failure ??= error; }
    effect = runtime.effects.get(effectRef);
  }
  const sessionId = effect?.proposal.origin?.session;
  if (!effect || dispatch.state === "unknown" || effect?.state === "reconcile-required" || effect?.state === "dispatching") {
    if (sessionId) uncertain.add(sessionId);
    queue.uncertain(reviewId, { code: "actions.outcome_unknown", text_key: "workbench.agent-host.error.rewind-unknown" });
  } else if (receipt?.status === "approved") {
    if (effect?.state === "completed" && dispatch.state === "dispatched" && dispatch.ok === true) queue.settle(reviewId, { ok: true });
    else if (["failed", "denied", "cancelled"].includes(effect?.state ?? "")) {
      const cause = savedRefusal(failure);
      const error = { ...cause, text_key: cause.code === "CHECKPOINT_STALE" ? "workbench.agent-host.error.rewind-stale"
        : cause.text_key ?? "workbench.agent-host.error.rewind-failed" };
      if (dispatch.state === "not-dispatched") queue.settleNotDispatched(reviewId, error);
      else queue.settle(reviewId, { ok: false, error });
    }
    else { if (sessionId) uncertain.add(sessionId); queue.uncertain(reviewId, { code: "actions.outcome_unknown", text_key: "workbench.agent-host.error.rewind-unknown" }); }
  } else if (["cancelled", "denied", "failed"].includes(effect?.state ?? "")) {
    if (receipt?.status === "pending") queue.cancel(reviewId, { code: "agent.review_not_approved", text_key: "workbench.agent-host.error.rewind-ended" });
    queue.confirmDecisionClosed(reviewId);
  }
  const request = queue.get(reviewId);
  if (sessionId && request && !queue.list(request.project_id).some(item => item.operation?.session_id === sessionId && queue.receipt(item.review_id)?.effect_uncertain)) uncertain.delete(sessionId);
}

/** The session's manual rewinds as the Host's receipts tell them, for the next round's context; empty when there were none. */
function rewindContext(queue: AgentReviewQueue, projectId: string, sessionId: string): string {
  const operations = queue.list(projectId).filter(item => item.operation?.session_id === sessionId && item.kind === "rewind")
    .map(item => ({ operation_id: item.operation!.operation_id, at: item.requested_at, document: item.document,
      receipt: queue.receipt(item.review_id) }));
  if (!operations.length) return "";
  const recent = operations.slice(-8).map(item => ({ action: "manual-checkpoint-rewind", operation_id: item.operation_id, at: item.at,
    checkpoint: (item.document as AgentRewindReviewDocument).checkpoint_id,
    paths: (item.document as AgentRewindReviewDocument).files.map(file => file.path),
    result: item.receipt?.effect_settled ? "restored" : item.receipt?.effect_error ? "failed"
      : item.receipt?.effect_uncertain ? "unknown" : item.receipt?.status ?? "pending" }));
  const payload = { source: "manual-rewinds", total: operations.length, recent };
  const boundary = `REWIND_${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`;
  return fencedMaterials(payload, boundary);
}

/** The session's checkpoints in every directory its rounds worked in, newest first. */
async function sessionCheckpoints(runtime: Runtime, queue: AgentReviewQueue, index: CheckpointIndex, sessionId: string): Promise<AgentCheckpoint[]> {
  const directories = new Map(index.attempts.flatMap(attempt => attempt.frozen.directory
    ? [[attempt.frozen.directory.canonical_path, attempt.frozen.directory] as const] : []));
  // A checkpoint already rewound to says so, from the Host's own receipts, rather than looking untouched.
  const rewound = new Map<string, string>();
  for (const item of queue.list(index.owner.project_id)) {
    if (item.kind !== "rewind" || item.operation?.session_id !== sessionId) continue;
    const receipt = queue.receipt(item.review_id);
    if (!receipt?.effect_settled) continue;
    const id = (item.document as AgentRewindReviewDocument).checkpoint_id, at = receipt.decided_at ?? item.requested_at;
    const seen = rewound.get(id);
    if (seen === undefined || seen < at) rewound.set(id, at);
  }
  const result: AgentCheckpoint[] = [];
  for (const directory of directories.values()) {
    const root = await runtime.workspace.authorize({ path: directory.canonical_path });
    const mutator = runtime.createMutator({ rootRef: root.ref, mode: "plan", sessionId });
    for (const item of [...await mutator.checkpoints()].reverse()) {
      if (item.sessionId !== sessionId || !item.paths.every(safePath)) continue;
      result.push({ checkpoint_id: item.checkpointId, session_id: sessionId,
        ...(item.runId ? { origin_run_id: item.runId } : {}), paths: [...item.paths], directory: { canonical_path: directory.canonical_path, realpath_verified: directory.realpath_verified },
        label: item.paths.join("\n"), created_at: new Date(item.takenAtMs).toISOString(),
        ...(rewound.has(item.checkpointId) ? { rewound_at: rewound.get(item.checkpointId)! } : {}) });
    }
  }
  return result.sort((a, b) => compareCodeUnits(b.created_at, a.created_at));
}

/** Carries the person's decision to the SDK's pending approval: only while the round that asked still holds it and the effect still waits. */
async function answerRewind(ports: Ports, decision: AgentReviewDecisionInput, request: AgentReviewRequest, effect: Effect, currentPending: () => ReturnType<Runtime["effects"]["pendings"]["get"]>, commit: ReviewDecisionCommit): Promise<AgentReviewReceipt> {
  const { runtime, queue } = ports;
  const pending = currentPending();
  if (!pending) throw agentErrors.pending_not_open("The original rewind is no longer pending", { key: "workbench.agent-host.error.rewind-ended" });
  await commit();
  const assertCurrent = () => { commit.assertCurrent(); if (!currentPending()) throw agentErrors.pending_not_open("The rewind waiter has ended", { key: "workbench.agent-review.no-waiter" }); };
  try {
    assertCurrent();
    if (decision.decision === "approve") queue.consumeApproval(request.review_id);
    const answered = await commit.effect(async () => runtime.effects.answer(pending.ref,
      { kind: "effect-approval", answer: decision.decision === "approve" ? "allow" : "deny" }, { assertBeforeAnswer: assertCurrent }));
    if (!answered.authorized && decision.decision === "approve") throw agentErrors.review_not_approved("The rewind approval was not accepted", { key: "workbench.agent-host.error.rewind-not-approved" });
    return queue.receipt(request.review_id)!;
  } catch (error) {
    queue.deliveryFailed(request.review_id, { code: "actions.delivery_unknown", text_key: "workbench.prologue.error.decision-undelivered" });
    await runtime.effects.cancel(effect.ref).catch(() => {});
    throw error;
  }
}

export function createPrologueCheckpoints(ports: Ports): AgentCheckpointsCapability & {
  restore(sessionId: string): Promise<void>;
  close(): Promise<void>;
  context(sessionId: string): Promise<string>;
} {
  const { runtime, queue } = ports;
  let closed = false;
  const active = new Map<string, { operationId: string; effect?: Effect; work?: Promise<void> }>();
  const restored = new Set<string>();
  const uncertain = new Set<string>();
  const checking = new Map<string, { effect: Effect; restored: boolean }>();
  const refreshing = new Map<string, Promise<void>>();
  const restoring = new Map<string, Promise<void>>();
  const deciding = new Map<string, Promise<AgentReviewReceipt>>();
  const requireIndex = async (id: string) => {
    const index = await ports.readIndex(id);
    if (!index) throw agentErrors.checkpoint_unknown("Checkpoint has no owning session", { key: "workbench.agent-host.error.checkpoint-missing" });
    return index;
  };
  const requestOf = async (sessionId: string, effect: Effect, intent: PrologueRewindIntent): Promise<AgentReviewRequest> => {
    const index = await requireIndex(sessionId);
    if (!effect.pending) throw new Error("Rewind effect lacks a pending reference");
    const reviewId = `prologue:${effect.pending.ref.id}`;
    return { review_id: reviewId, reference: prologueReviewReference(index.owner, reviewId, effect, {
      session_id: sessionId, operation_id: intent.operation_id, checkpoint_id: intent.checkpoint_id, root_ref: intent.root_ref, directory: intent.directory.canonical_path,
    }), run: null,
      operation: { operation_id: intent.operation_id, session_id: sessionId, kind: "checkpoint-rewind" },
      ...index.owner, kind: "rewind", document: await rewindDocument(ports.readResource, effect, intent, sessionId), requested_at: intent.requested_at };
  };
  // Rewinds from before this process are brought back once per session; every later one is live here, so rereading
  // the whole execution ledger on each refresh and each round's start found nothing new and cost a disk read per record.
  const settledSessions = new Set<string>(), settledBoards = new Set<string>();
  const restoreHistory = (sessionId: string): Promise<void> => {
    if (settledSessions.has(sessionId)) return Promise.resolve();
    const held = restoring.get(sessionId);
    if (held) return held;
    const work = (async () => {
      const index = await requireIndex(sessionId);
      if (!index.rewinds?.length) return;
      const recovery = await runtime.effects.readRecovery();
      if (recovery.unavailable.length) throw agentErrors.review_unreadable("Rewind history is unavailable", { key: "workbench.agent-host.error.rewind-unreadable" });
      for (const effect of recovery.effects) {
        if (effect.proposal.origin?.session !== sessionId || effect.proposal.origin.run !== undefined || !effect.pending || !effect.proposal.reviewRef) continue;
        const resource = await ports.readResource(effect.proposal.reviewRef) as { operationKey?: string };
        const intent = index.rewinds.find(item => item.operation_id === resource.operationKey);
        if (!intent || restored.has(intent.operation_id) || active.get(sessionId)?.operationId === intent.operation_id) continue;
        const request = queue.get(`prologue:${effect.pending.ref.id}`) ?? await requestOf(sessionId, effect, intent);
        let recorded;
        try { recorded = await ports.decisionStore.read(request.reference); }
        catch {
          // The decision is the store's alone: unreadable, it stays blocked until the store answers (S-review-decision-provenance).
          queue.restoreUnreadableDecision(request, async () => ({ request, decision: null }));
          checking.set(request.review_id, { effect, restored: true }); restored.add(intent.operation_id); continue;
        }
        if (recorded) queue.restoreRecordedDecision(recorded); else queue.request(request);
        await settleRewind(runtime, queue, uncertain, effect.ref, request.review_id, { restored: true });
        if (queue.receipt(request.review_id)?.effect_uncertain) checking.set(request.review_id, { effect, restored: true });
        restored.add(intent.operation_id);
      }
    })().then(() => { settledSessions.add(sessionId); }).finally(() => restoring.delete(sessionId));
    restoring.set(sessionId, work);
    return work;
  };
  const restore = (sessionId: string): Promise<void> => closed ? Promise.reject(agentErrors.runtime_closed("The runtime is closing", { key: "common.error.service-stopping" })) : restoreHistory(sessionId);
  const refresh = async (projectId: string) => {
    if (!settledBoards.has(projectId)) {
      const report = await runtime.effects.readRecovery();
      if (report.unavailable.length) throw agentErrors.review_unreadable("The execution ledger is unavailable", { key: "common.error.unavailable" });
      const sessions = new Set(report.effects.flatMap(effect => effect.proposal.origin?.session ? [effect.proposal.origin.session] : []));
      for (const id of sessions) if ((await ports.readIndex(id))?.owner.project_id === projectId) await restoreHistory(id);
      settledBoards.add(projectId);
    }
    for (const [id, { effect, restored: historical }] of checking) {
      const receipt = queue.receipt(id);
      if (queue.get(id)?.project_id !== projectId || queue.isDeciding(id) || receipt?.decision_save_error || !historical && !receipt?.delivery_error && !receipt?.effect_uncertain) continue;
      await settleRewind(runtime, queue, uncertain, effect.ref, id, { restored: historical });
      if (!queue.receipt(id)?.effect_uncertain && ["completed", "failed", "denied", "cancelled"].includes(runtime.effects.get(effect.ref)?.state ?? "")) checking.delete(id);
    }
  };
  const detach = queue.registerRefresh(projectId => {
    if (closed) return Promise.resolve();
    const previous = refreshing.get(projectId); if (previous) return previous;
    const pending = refresh(projectId).finally(() => refreshing.delete(projectId));
    refreshing.set(projectId, pending); return pending;
  });
  const capability: AgentCheckpointsCapability & { restore: typeof restore; close(): Promise<void>; context(sessionId: string): Promise<string> } = {
    busy: session => active.has(session.session_id) || uncertain.has(session.session_id) || [...checking.values()].some(item => item.effect.proposal.origin?.session === session.session_id),
    restore,
    async context(sessionId) {
      await restore(sessionId);
      return rewindContext(queue, (await requireIndex(sessionId)).owner.project_id, sessionId);
    },
    async list(session) {
      await restore(session.session_id);
      const index = await requireIndex(session.session_id);
      return sessionCheckpoints(runtime, queue, index, session.session_id);
    },
    async prepareRewind(session, checkpointId) {
      if (closed) throw agentErrors.runtime_closed("The runtime is closing", { key: "common.error.service-stopping" });
      if (capability.busy!(session)) throw agentErrors.session_busy("A rewind is already pending in this session", { key: "workbench.agent-host.error.rewind-pending" });
      const operationId = randomUUID();
      const held: { operationId: string; effect?: Effect; work?: Promise<void> } = { operationId };
      active.set(session.session_id, held);
      let resolve!: (value: AgentReviewRequest) => void, reject!: (error: unknown) => void;
      const ready = new Promise<AgentReviewRequest>((res, rej) => { resolve = res; reject = rej; });
      held.work = (async () => {
        let reviewId: string | undefined;
        try {
          const checkpoints = await capability.list(session);
          const item = checkpoints.find(entry => entry.checkpoint_id === checkpointId);
          if (!item?.directory) throw agentErrors.checkpoint_unknown("Checkpoint not found in this session", { key: "workbench.agent-host.error.checkpoint-missing" });
          const open = await runtime.listOpenWork();
          if (open.unavailable.length || open.items.some(work => work.origin.session === session.session_id)) throw agentErrors.session_busy("Rewind blocked by unfinished or unknown operations", { key: "workbench.agent-host.error.rewind-busy" });
          const root = await runtime.workspace.authorize({ path: item.directory.canonical_path });
          const now = await runtime.readClock();
          const intent: PrologueRewindIntent = { operation_id: operationId, checkpoint_id: checkpointId, directory: item.directory, root_ref: root.ref, requested_at: new Date(now.wallTimeMs).toISOString() };
          await ports.remember(session.session_id, intent);
          const mutator = runtime.createMutator({ rootRef: root.ref, mode: "build", sessionId: session.session_id });
          const receipt = await mutator.rewind(checkpointId, now, undefined, {
            restrict: "ask",
            awaitApproval: async (effect) => {
              held.effect = effect;
              if (closed) { await runtime.effects.cancel(effect.ref); throw agentErrors.runtime_closed("Rewind withdrawn during shutdown", { key: "workbench.agent-host.error.rewind-cancelled" }); }
              if (!effect.pending || effect.state !== "awaiting-approval") throw new Error("Rewind has no active approval waiter");
              const request = await requestOf(session.session_id, effect, intent);
              reviewId = request.review_id;
              queue.request(request);
              checking.set(reviewId, { effect, restored: false });
              const currentPending = () => {
                const pending = runtime.effects.pendings.get(effect.pending!.ref);
                return !closed && active.get(session.session_id) === held && runtime.effects.get(effect.ref)?.state === "awaiting-approval"
                  && pending?.state === "open" ? pending : undefined;
              };
              queue.registerDecisionHandler(reviewId, (decision, commit) => {
                const answering = answerRewind(ports, decision, request, effect, currentPending, commit);
                deciding.set(request.review_id, answering); return answering.finally(() => deciding.delete(request.review_id));
              }, { available: async () => () => Boolean(currentPending()) });
              resolve(request);
              return runtime.effects.waitForDecision(effect.ref);
            },
          }, operationId);
          if (reviewId) { await deciding.get(reviewId)?.catch(() => undefined); await settleRewind(runtime, queue, uncertain, receipt.effectRef, reviewId); }
        } catch (error) {
          if (held.effect && ["prepared", "awaiting-approval", "authorized"].includes(runtime.effects.get(held.effect.ref)?.state ?? "")) {
            try { await runtime.effects.cancel(held.effect.ref); } catch { uncertain.add(session.session_id); }
          }
          if (reviewId && held.effect) { await deciding.get(reviewId)?.catch(() => undefined); await settleRewind(runtime, queue, uncertain, held.effect.ref, reviewId, { failure: error }); }
          reject(error);
        } finally { restored.add(operationId); active.delete(session.session_id); if (reviewId && !queue.receipt(reviewId)?.effect_uncertain) checking.delete(reviewId); }
      })();
      // The returned promise represents preparation; the SDK owns subsequent execution.
      void held.work.catch(reject);
      return ready;
    },
    async close() {
      closed = true;detach();
      for (const held of active.values()) if (held.effect && ["prepared", "awaiting-approval", "authorized"].includes(runtime.effects.get(held.effect.ref)?.state ?? "")) await runtime.effects.cancel(held.effect.ref);
      await Promise.allSettled([...active.values()].map(item => item.work).concat([...restoring.values(), ...refreshing.values()]));
      await Promise.allSettled(deciding.values());
    },
  };
  return capability;
}
