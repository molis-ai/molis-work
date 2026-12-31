import { savedRefusal } from "./prologue-refusals.js";
import { agentErrors } from "../errors.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentReviewDocument, AgentReviewKind, AgentReviewLaterAnswer, AgentReviewLaterStep, AgentReviewReceipt, AgentReviewRequest, AgentRunRef, AgentReviewDecisionInput, ReviewReference, AgentActionReviewControl, ReviewDecisionSource, AgentMcpOperationControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MANAGED_CREDENTIAL_REF } from "@molis-ai/molis-work-contracts/services/models";
import { AgentReviewQueue } from "../reviews.js";
import type { DecisionBoundary, ReviewDecisionCommit } from "../review-helpers.js";
import type { ReviewPermission } from "../review-decisions.js";
import type { GivenAnswer } from "./prologue-later-steps.js";
import type { CommandDispatchContext, CommandDispatchGuard } from "@prologue/sdk/node";
import type { DispatchControl, DispatchGuards, CredentialChannel, PrologueNodeAdapterOptions } from "./prologue-node-kit.js";
import type { PrologueCredentialInput } from "../inference.js";
import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import type { ExactRef } from "@prologue/sdk";

/**
 * Bridges Prologue's pending effect approvals to the Host Review queue.
 *
 * Prologue stops and waits; the user decides in the Host's own review surface;
 * only then does this bridge answer Prologue. Nothing else may release an
 * effect, and the answer Prologue gives back — not our own record — decides
 * whether the effect was really authorized.
 */

export interface ProloguePendingRef { kind: "pending"; id: string; revision: number }

export type ProloguePendingState = "open" | "settled" | "expired" | "cancelled";

/** The slice of Prologue's pending ledger this bridge uses. */
export interface ProloguePending {
  ref: ProloguePendingRef;
  kind: string;
  state: ProloguePendingState;
  /** Safe explanation prepared by Prologue. Never contains secrets. */
  why: string;
  effectRef?: { kind: "effect"; id: string; revision: number };
  origin?: { session?: string; run?: string; character?: string };
  /** When the runtime prepared the proposal (wall clock); the review's request time, the same before and after a restart. */
  preparedAtMs: number;
}

export interface ProloguePendingPort {
  read(ref: ProloguePendingRef): Promise<ProloguePending | undefined>;
  /** Whether it is about something that is not to run any more: its wait is over by the time this answers, and nobody is asked. */
  withdrawn?(pending: ProloguePending): Promise<boolean>;
  /** Read the immutable review published by the effect owner; fail if unavailable. */
  document(pending: ProloguePending): Promise<AgentReviewDocument>;
  /** Synchronous tail: preserve refusal-only summaries, never publish stale live details after an await. */
  finalPresentation?(pending: ProloguePending, document: AgentReviewDocument): AgentReviewDocument;
  /** The steps further on in the same reply that do the same to something else, for the person to answer on this one's card (decision 143 ③). */
  later?(pending: ProloguePending, permission: ReviewPermission | undefined): Promise<readonly AgentReviewLaterStep[]>;
  /** What the person answered to this one on the card of an earlier step, while it is still exactly what that card listed. */
  answered?(pending: ProloguePending): GivenAnswer | undefined;
  keepAnswers?(pending: ProloguePending, answers: readonly AgentReviewLaterAnswer[], actor_id: string, boundary?: DecisionBoundary): void;
  dropAnswers?(pending: ProloguePending, answers?: readonly AgentReviewLaterAnswer[]): void;
  reference(pending: ProloguePending): Promise<ReviewReference>;
  /** Persistent original-owner authority, independent of the completed start request. */
  approvalAuthority(pending: ProloguePending, owner: MirrorPendingInput["owner"]): Promise<PrologueApprovalControl>;
  /** An open persisted pending without a live SDK waiter cannot resume execution. */
  canAnswer(ref: ProloguePendingRef): boolean;
  answer(
    ref: ProloguePendingRef,
    answer: { kind: "effect-approval"; answer: "allow" | "deny" | "later" },
    assertBeforeAnswer: () => void,
  ): Promise<{ authorized: boolean }>;
}

type PrologueApprovalControl = AgentActionReviewControl & {
  beforeAnswer?(): void;
  /** What a decision here allows, from the original proposal (105-1a). */
  readonly permission?: ReviewPermission;
  /** The person does not allow this at all (`AgentReviewQueue.refusal`): it is answered no without them. */
  readonly refused?: Extract<ReviewDecisionSource, { kind: "policy" }>;
  readonly automatic?: { source: Extract<ReviewDecisionSource, { kind: "policy" }>; beforeEffect?(): void | Promise<void>; assertCurrent(): void; activate(): void; /** It did not answer: what is left is the person's to answer. */ toPerson?(): void };
};

interface PrologueApprovalBridgeOptions {
  queue: AgentReviewQueue;
  pendings: ProloguePendingPort;
  /** Persist the Host's decision before waking SDK execution; not an effect receipt. */
  recordDecision?(pending: ProloguePending, receipt: AgentReviewReceipt): Promise<void>;
  /** The person permanently allowed acting in the approved ordinary desktop app in UPS (Decision 70). */
  rememberDesktopApp?(pending: ProloguePending, request: AgentReviewRequest, receipt: AgentReviewReceipt): Promise<void> | void;
  useRule?(request: AgentReviewRequest, source: Extract<ReviewDecisionSource, { kind: "policy" }>, permission: ReviewPermission | undefined): { assertCurrent(): void; activate(): void; release(): void };
}

interface MirrorPendingInput {
  pending: ProloguePending;
  owner: { project_id: string; plugin_id: string };
  run: AgentRunRef;
  kind: AgentReviewKind;
  document: AgentReviewDocument;
  reference: ReviewReference;
  approval: PrologueApprovalControl;
  later?: readonly AgentReviewLaterStep[];
  /** The person answered it already: their answer is given to it, and it is put to nobody. */
  answered?: boolean;
}

export class PrologueApprovalBridge {
  readonly #queue: AgentReviewQueue;
  readonly #pendings: ProloguePendingPort;
  readonly #recordDecision: PrologueApprovalBridgeOptions["recordDecision"];
  readonly #rememberDesktopApp: PrologueApprovalBridgeOptions["rememberDesktopApp"];
  readonly #useRule: PrologueApprovalBridgeOptions["useRule"];
  readonly #pendingByReview = new Map<string, ProloguePendingRef>();
  readonly #answered = new Set<(run: AgentRunRef, pendingId: string) => void>();
  readonly #working = new Set<Promise<unknown>>();
  #closed = false;

  #assertOpen(): void { if (this.#closed) throw agentErrors.pending_not_open("The approval bridge is closing", { key: "common.error.service-stopping" }); }

  #track<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(agentErrors.pending_not_open("The approval bridge is closing", { key: "common.error.service-stopping" }));
    const work = operation(); this.#working.add(work);
    return work.finally(() => this.#working.delete(work));
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled(this.#working);
    this.#pendingByReview.clear(); this.#answered.clear();
  }

  /** Execution accepted a decision; this does not assert the effect happened. */
  subscribeAnswered(listener: (run: AgentRunRef, pendingId: string) => void): () => void {
    this.#answered.add(listener);
    return () => { this.#answered.delete(listener); };
  }

  constructor(options: PrologueApprovalBridgeOptions) {
    this.#queue = options.queue;
    this.#pendings = options.pendings;
    this.#recordDecision = options.recordDecision;
    this.#rememberDesktopApp = options.rememberDesktopApp;
    this.#useRule = options.useRule;
  }

  /**
   * Put one Prologue pending in front of the user. The document comes from the
   * execution layer, which is the only place that knows what the effect is.
   */
  mirror(input: MirrorPendingInput): AgentReviewRequest {
    this.#assertOpen();
    if (input.pending.state !== "open") {
      throw agentErrors.pending_not_open("The pending approval is closed", { key: "workbench.agent-review.cannot-decide" });
    }
    if (input.pending.kind !== "effect-approval" || input.pending.origin?.session !== input.run.session_id
      || input.pending.origin?.run !== input.run.run_id || !input.owner.project_id || !input.owner.plugin_id) {
      throw agentErrors.pending_unknown("Approval origin does not match the execution", { key: "common.error.invalid" });
    }
    const reviewId = `prologue:${input.pending.ref.id}`;
    const previousRef = this.#pendingByReview.get(reviewId);
    if (previousRef && (previousRef.kind !== input.pending.ref.kind || previousRef.revision !== input.pending.ref.revision)) {
      throw agentErrors.pending_unknown("Cannot rebind a review to another pending revision", { key: "common.error.invalid" });
    }
    // Announced once more it lists what it listed the first time.
    const known = this.#queue.get(reviewId), later = known ? known.later : input.later;
    const request = this.#queue.request({
      review_id: reviewId,
      reference: input.reference,
      run: { ...input.run },
      project_id: input.owner.project_id,
      plugin_id: input.owner.plugin_id,
      kind: input.kind,
      document: input.document,
      requested_at: new Date(input.pending.preparedAtMs).toISOString(),
      ...(later?.length ? { later } : {}),
    }, undefined, undefined, input.answered || (input.approval.automatic ?? input.approval.refused) !== undefined);
    if (!this.#pendingByReview.has(request.review_id)) {
      const pendingRef = { ...input.pending.ref };
      const { approval } = input;
      this.#queue.registerDecisionHandler(request.review_id, (decision, commit) => this.#track(() => this.#decide(decision, commit, approval)), { available: async () => {
        if (this.#closed) return () => false;
        const pending = await this.#pendings.read(pendingRef);
        return () => {
          if (this.#closed) return false;
          if (!pending || pending.kind !== "effect-approval" || pending.ref.kind !== pendingRef.kind || pending.ref.id !== pendingRef.id || pending.ref.revision !== pendingRef.revision
            || pending.origin?.session !== request.run?.session_id || pending.origin?.run !== request.run?.run_id) return false;
          if (pending.state === "open" && this.#pendings.canAnswer(pendingRef)) return true;
          this.#queue.cancel(request.review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" });
          return false;
        };
      }, assertApprovalCurrent: approval.assertCurrent, beforeApprovalEffect: approval.beforeEffect, permission: approval.permission });
      this.#pendingByReview.set(request.review_id, pendingRef);
    }
    return request;
  }

  /**
   * Mirror a pending the Run announced, resolving it from the execution owner
   * first.
   *
   * The Run's event only carries a reference; what the effect actually is comes
   * from the pending itself, which is the execution owner's fact. A reference
   * that no longer resolves, or one already closed, raises rather than putting
   * a stale item in front of the user.
   */
  async mirrorPending(input: {
    pendingRef: ProloguePendingRef;
    owner: MirrorPendingInput["owner"];
    run: AgentRunRef;
  }): Promise<AgentReviewRequest | undefined> {
    return this.#track(async () => {
      const pending = await this.#pendings.read(input.pendingRef);
      if (!pending) {
        throw agentErrors.pending_unknown("The pending approval was not found", { key: "workbench.agent-review.review-missing" });
      }
      if (await this.#pendings.withdrawn?.(pending)) return undefined;
      const document = await this.#pendings.document(pending);
      const reference = await this.#pendings.reference(pending);
      let approval: PrologueApprovalControl;
      try { approval = await this.#pendings.approvalAuthority(pending, input.owner); }
      catch (error) { approval = { assertCurrent: () => { throw error; }, beforeEffect: () => { throw error; } }; }
      // What the person does not allow at all since then goes before what they said to it on that card.
      const given = this.#pendings.answered?.(pending), answered = approval.refused ? undefined : given;
      // Listing the others is a convenience: whatever keeps them from being read leaves this one to be asked about by itself.
      const later = answered || approval.refused || approval.automatic ? undefined : await this.#pendings.later?.(pending, approval.permission).catch(() => undefined);
      // Reading the document and its authority can outlive the original waiter. Do not recreate a pending card after
      // cancellation already removed it; the execution owner's synchronous check is immediately before publication.
      if (!this.#pendings.canAnswer(pending.ref)) {
        const reviewId = `prologue:${pending.ref.id}`;
        if (this.#queue.get(reviewId)) this.#queue.cancel(reviewId, { code: "agent.pending_not_open", text_key: "workbench.agent-review.no-waiter" });
        throw agentErrors.pending_not_open("The pending approval is closed", { key: "workbench.agent-review.cannot-decide" });
      }
      const request = this.mirror({
        pending,
        owner: input.owner,
        run: input.run,
        kind: document.kind,
        document: this.#pendings.finalPresentation?.(pending, document) ?? document,
        reference,
        approval,
        ...(later ? { later } : {}),
        ...(answered ? { answered: true } : {}),
    });
    if (answered) {
      const { decision, remember, actor_id, boundary } = answered;
      try { await this.#queue.respond({ review_id: request.review_id, version: request.reference.version, decision, actor_id, ...(remember ? { remember } : {}) }, boundary); }
      catch { this.#queue.awaitPerson(request.review_id); /* It could not be given: it is the person's to answer again. */ }
      return request;
    }
    if (approval.refused) {
      try { await this.#queue.respondAutomatically(request, approval.refused, () => {}, undefined, "reject"); return request; }
      catch { this.#queue.awaitPerson(request.review_id); /* The refusal could not be saved: what is left is the person's to answer. */ }
    } else if (approval.automatic) {
      try { await this.#queue.respondAutomatically(request, approval.automatic.source, approval.automatic.assertCurrent, approval.automatic.beforeEffect); }
      catch { approval.automatic.toPerson?.(); /* An uncommitted automatic decision leaves the original wait for the person. */ }
      this.#queue.awaitPerson(request.review_id);
    }
    return request;
    });
  }

  /**
   * Record the user's decision, then tell Prologue.
   *
   * On approve the Host's one-time authority is consumed first, so a replayed
   * decision cannot authorize a second effect. Whether the effect is actually
   * authorized is read back from Prologue: if it disagrees, the receipt says
   * the effect did not settle rather than claiming success.
   */
  decide(input: AgentReviewDecisionInput, commit?: ReviewDecisionCommit): Promise<AgentReviewReceipt> {
    return this.#track(() => this.#decide(input, commit));
  }

  async #decide(input: AgentReviewDecisionInput, commit?: ReviewDecisionCommit, approval?: PrologueApprovalControl): Promise<AgentReviewReceipt> {
    if (!commit) return this.#queue.respond(input);
    const pendingRef = this.#pendingByReview.get(input.review_id);
    if (!pendingRef) {
      throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
    }
    const pending = await this.#pendings.read(pendingRef);
    if (!pending) {
      throw agentErrors.pending_unknown("The pending approval was not found", { key: "workbench.agent-review.review-missing" });
    }

    const request = this.#queue.get(input.review_id);
    if (!request || !request.run || pending.ref.kind !== pendingRef.kind || pending.ref.revision !== pendingRef.revision || pending.ref.id !== pendingRef.id
      || pending.kind !== "effect-approval" || pending.origin?.session !== request?.run.session_id || pending.origin?.run !== request?.run.run_id) {
      throw agentErrors.pending_unknown("Returned approval does not match the original review", { key: "common.error.invalid" });
    }
    if (pending.state !== "open") {
      // The execution owner already closed it. Our queue must not pretend the
      // user can still decide, and must not invent an approval.
      this.#queue.cancel(input.review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-review.cannot-decide" });
      // The owner's refresh records cancellation; this late page request may already have lost its authority.
      throw agentErrors.pending_not_open("The pending approval is closed", { key: "workbench.agent-review.cannot-decide" });
    }
    if (!this.#pendings.canAnswer(pendingRef)) {
      this.#queue.cancel(input.review_id, { code: "agent.pending_not_open", text_key: "workbench.agent-host.error.review-interrupted" });
      throw agentErrors.pending_not_open("The original execution no longer waits for approval", { key: "workbench.agent-host.error.review-interrupted" });
    }
    // Whether a lasting allow may be kept was the queue's to refuse, from the same original permission target, before this handler ran.
    const source = commit.source;
    const standing = input.decision === "approve" && source?.kind === "policy" && ["agent.command-rule", "agent.mcp-tool", "agent.action-rule", "agent.mcp-trust", "agent.workspace-tier", "agent.folder-write", "agent.desktop-app", "agent.browser-site"].includes(source.owner);
    const hold = standing ? this.#useRule?.(request, source, approval?.permission) : undefined;
    if (standing && !hold) throw agentErrors.review_not_permitted("The round can no longer use the standing permission", { key: "workbench.agent-review.authority-ended" });
    let receipt: AgentReviewReceipt;
    try { receipt = await commit(() => { this.#assertOpen(); hold?.assertCurrent(); }); }
    catch (error) { hold?.release(); throw error; }
    let activated = false;
    let recorded = false;
    let keptLater = false;
    const assertCurrent = () => {
      this.#assertOpen();
      commit.assertCurrent(); hold?.assertCurrent();
      if (!this.#pendings.canAnswer(pendingRef)) throw agentErrors.pending_not_open("The original approval waiter has ended", { key: "workbench.agent-review.no-waiter" });
    };

    try {
      assertCurrent();
      await commit.effect(async () => { await this.#recordDecision?.(pending, receipt); }, assertCurrent);
      recorded = true;
      assertCurrent();
      if (input.decision === "approve") this.#queue.consumeApproval(input.review_id);
      const result = await commit.effect(() => this.#pendings.answer(pendingRef, {
        kind: "effect-approval", answer: input.decision === "approve" ? "allow" : "deny",
      }, () => {
        assertCurrent();
        if (input.decision === "approve") {
          requireSynchronous(approval?.beforeAnswer?.());
          if (hold) { hold.activate(); activated = true; }
          else if (receipt.source?.kind === "policy" && receipt.source.owner === "agent.reversible") {
            if (!approval?.automatic) throw agentErrors.review_not_permitted("The original automatic permission is unavailable", { key: "workbench.agent-review.authority-ended" });
            approval.automatic.activate();
          }
        }
        // Record later-step answers only at the final synchronous gate, bound to the caller's ongoing authority boundary (`S-answered-together`).
        if (input.later) {
          this.#pendings.keepAnswers?.(pending, input.later, input.actor_id, this.#queue.decisionBoundary(input.review_id));
          keptLater = true;
        }
      }));
      if (input.decision === "approve" && result.authorized && input.remember === "permanent" && request.document.kind === "tool-operation" && !approval?.permission?.mcp && !approval?.permission?.action && receipt.source?.kind === "person") {
        try {
          if (!approval || !this.#rememberDesktopApp) throw agentErrors.review_not_permitted("The original app permission is unavailable", { key: "workbench.agent-review.authority-ended" });
          this.#assertOpen(); commit.assertCurrent();
          await approval.beforeEffect();
          this.#assertOpen(); commit.assertCurrent();
          approval.assertCurrent();
          await this.#rememberDesktopApp(pending, request, receipt);
        }
        catch { this.#queue.rememberFailed(input.review_id, { code: "actions.execution_failed", text_key: "workbench.agent-host.error.app-permission-unsaved" }); }
      }
      for (const listener of this.#answered) {
        // A view observer cannot turn accepted delivery into a delivery error.
        try { listener(request.run, pendingRef.id); } catch { /* observation only */ }
      }
      if (input.decision === "approve" && !result.authorized) {
        if (keptLater && input.later) this.#pendings.dropAnswers?.(pending, input.later);
        return this.#queue.settle(input.review_id, { ok: false, error: { code: "agent.review_not_approved", text_key: "workbench.prologue.error.operation-unapproved" } });
      }
      // Authorization wakes execution. It is not a write or command receipt.
      // Only the execution owner may subsequently settle the queue from facts.
      return this.#queue.receipt(input.review_id) ?? receipt;
    } catch (error) {
      if (keptLater && input.later) this.#pendings.dropAnswers?.(pending, input.later);
      if (!recorded) {
        const failure = savedRefusal(error);
        return this.#queue.deliveryFailed(input.review_id, { ...failure, text_key: failure.text_key ?? "workbench.agent-host.error.decision-not-sent" });
      }
      // An interrupted answer may have committed. Do not label it not-executed
      // or retry it automatically; preserve the user's decision for recovery.
      return this.#queue.deliveryFailed(input.review_id, { code: "actions.delivery_unknown", text_key: "workbench.agent-review.error.delivery-unknown" });
    } finally { if (!activated) hold?.release(); }
  }

  /**
   * Leaving the surface changes no SDK state. SDK `later` closes the original
   * pending and creates a new exact reference, so it is not used as a UI defer.
   */
  async defer(reviewId: string): Promise<void> {
    return this.#track(async () => {
      const pendingRef = this.#pendingByReview.get(reviewId);
      if (!pendingRef) {
        throw agentErrors.review_unknown("Review not found", { key: "workbench.agent-review.review-missing" });
      }
      const pending = await this.#pendings.read(pendingRef);
      if (!pending || pending.state !== "open") throw agentErrors.pending_not_open("The pending approval is closed", { key: "workbench.agent-review.cannot-decide" });
    });
  }
}

/** Nested calls retain both original owners; a later check cannot replace the initiating Run's fence. */
export function withDispatchControl<T>(guards: DispatchGuards, control: DispatchControl, operation: () => Promise<T>): Promise<T> {
  const inherited = guards.getStore();
  const assertCurrent = () => {
    requireSynchronous(inherited?.assertCurrent());
    requireSynchronous(control.assertCurrent());
  };
  const prepareDispatch = async () => {
    const outer = await prepareDispatchFence(inherited);
    const inner = await prepareDispatchFence(control);
    return () => {
      requireSynchronous(outer?.());
      requireSynchronous(inner?.());
    };
  };
  return guards.run({
    assertCurrent,
    mcp: control.mcp ?? inherited?.mcp,
    modelIdleMs: control.modelIdleMs ?? inherited?.modelIdleMs,
    // A nested model request has its own prompts, even when both owners must authorize it.
    bindModelDispatch: control.bindModelDispatch,
    approveModelAttempt: control.approveModelAttempt,
    prepareDispatch,
    beforeEffect: async () => {
      const fence = await prepareDispatch();
      fence();
    },
  }, operation);
}

export async function prepareDispatchFence(control: DispatchControl | undefined) {
  if (!control) return;
  if (control.prepareDispatch) return control.prepareDispatch();
  await control.beforeEffect();
  return () => requireSynchronous(control.assertCurrent());
}

/** NodeHost `beforeCommandDispatch` port: gates foreground, background, and interactive spawns fail-closed with a final sync fence. */
export function createCommandDispatchGuard(guards: DispatchGuards, starting: (command: CommandDispatchContext) => void): CommandDispatchGuard {
  return async (context) => {
    if (context.kind === "run" && !context.commandId) {
      throw agentErrors.review_not_permitted("Command call identity is missing or already in use", { key: "common.error.forbidden" });
    }
    const control = guards.getStore();
    if (!control) {
      throw agentErrors.review_not_permitted("Dispatch lacks its original authorization check", { key: "common.error.forbidden" });
    }
    if (context.kind === "interactive") {
      const transport = control.mcp?.maintenance;
      if (transport?.kind === "stdio") {
        requireSynchronous(control.assertCurrent());
        requireSynchronous(transport.control.assertCurrent());
        return () => {
          requireSynchronous(control.assertCurrent());
          requireSynchronous(transport.control.assertCurrent());
        };
      }
    }
    requireSynchronous(control.assertCurrent());
    await control.beforeEffect();
    return () => { requireSynchronous(control.assertCurrent()); starting(context); };
  };
}

/** Prologue's own credential store, as much of it as this bridge needs. */
export interface PrologueCredentialHost {
  writeCredential(input: {
    label: string;
    secret: { plaintext: Uint8Array };
  }, control?: AgentMcpOperationControl): Promise<{ ref: ExactRef<"credential"> }>;
}

/**
 * Hands a key across from Molis Work's secret store to Prologue's.
 *
 * Each Run resolves the current secret so rotation and removal take effect.
 * Within one channel and Work reference, equal secrets share one in-flight exchange.
 * The bridge caches the handle and a digest of the secret.
 * The plaintext bytes are zeroed right after the handover — the string itself
 * cannot be scrubbed in JavaScript, but the buffer that reached Prologue can.
 */
export class PrologueCredentialBridge {
  readonly #host: PrologueCredentialHost;
  readonly #resolve: PrologueNodeAdapterOptions["resolveCredential"];
  readonly #exchanged = new Map<string, { digest: string; result: Promise<ExactRef<"credential">> }>();
  /** The handles of the signed-in account's own session: only the Molis gateway is reached with it. */
  readonly #gateway = new Set<string>();

  constructor(input: {
    host: PrologueCredentialHost;
    resolve: PrologueNodeAdapterOptions["resolveCredential"];
  }) {
    this.#host = input.host;
    this.#resolve = input.resolve;
  }

  /**
   * A model's key for the runtime, or none for a model reached without one (an empty reference: `auth_mode: "none"`, D-30). Without
   * a key the runtime itself reaches only a loopback address, so no key-less request leaves this machine.
   */
  async modelRefFor(credentialRef: string, resolve = this.#resolve, signal?: AbortSignal): Promise<ExactRef<"credential"> | undefined> {
    return credentialRef === "" ? undefined : this.prologueRefFor(credentialRef, resolve, signal);
  }

  /** Exchange a model credential when the caller requires a key. */
  async prologueRefFor(credentialRef: string, resolve = this.#resolve, signal?: AbortSignal): Promise<ExactRef<"credential">> {
    const ref = await this.#exchange("model", credentialRef, resolve, signal);
    if (credentialRef === MANAGED_CREDENTIAL_REF) this.#gateway.add(ref.id);
    return ref;
  }
  isGateway(ref: { readonly id: string }): boolean { return this.#gateway.has(ref.id); }

  mcpRefFor(credentialRef: string, control?: AgentMcpOperationControl): Promise<ExactRef<"credential">> {
    return this.#exchange("mcp", credentialRef, this.#resolve, control?.signal, control);
  }

  async #exchange(
    channel: CredentialChannel, credentialRef: string, resolve = this.#resolve, signal?: AbortSignal, control?: AgentMcpOperationControl,
  ): Promise<ExactRef<"credential">> {
    if (resolve === undefined) {
      throw agentErrors.model_credential_unavailable("Credential resolver is not configured", { key: "common.error.unavailable" });
    }
    const check = () => { signal?.throwIfAborted(); control?.assertCurrent?.(); };
    check();
    const plaintext = await resolve(credentialRef, channel, control);
    if (control) await control.beforeDispatch?.();
    check();
    if (credentialRef === "" || plaintext === null || plaintext.trim() === "") {
      const missing = agentErrors.model_credential_unavailable("Credential is unavailable", { key: "workbench.agent-host.error.credential-missing" });
      // The reference stays in the cause for local diagnostics: words and `details` both reach the caller (C-02).
      missing.cause = new Error(`No key for credential reference ${credentialRef}`);
      throw missing;
    }
    const digest = sha256Hex(plaintext);
    const label = `${channel}:${credentialRef}`;
    const cached = this.#exchanged.get(label);
    if (cached?.digest === digest) {
      const ref = await cached.result;
      check();
      if (await resolve(credentialRef, channel, control) !== plaintext) throw agentErrors.model_credential_changed("Credential changed during exchange", { key: "workbench.agent-host.error.credential-changed" });
      check();
      return ref;
    }
    const bytes = new TextEncoder().encode(plaintext);
    const result = this.#host.writeCredential({ label, secret: { plaintext: bytes } }, control)
      .then((snapshot) => snapshot.ref)
      .finally(() => bytes.fill(0));
    this.#exchanged.set(label, { digest, result });
    try {
      const ref = await result;
      check();
      if (await resolve(credentialRef, channel, control) !== plaintext) throw agentErrors.model_credential_changed("Credential changed during exchange", { key: "workbench.agent-host.error.credential-changed" });
      check();
      return ref;
    } catch (error) {
      if (this.#exchanged.get(label)?.result === result) this.#exchanged.delete(label);
      throw error;
    }
  }
}

/** One prepared credential and its rotation/cancellation check for a bounded inference. */
export function prepareInferenceCredential(credentials: PrologueCredentialBridge) {
  return async (input: PrologueCredentialInput, signal: AbortSignal) => {
    const normalize = (value: string | null) => value?.trim() ? value : null;
    signal.throwIfAborted();
    await input.beforeDispatch?.();
    // A model reached without a key (D-30): nothing to exchange, nothing to rotate.
    if (input.credential_ref === "") return { ref: undefined, assertCurrent: async () => signal.throwIfAborted() };
    const snapshot = normalize(await input.resolveCredential(input.credential_ref));
    signal.throwIfAborted();
    const assertCurrent = async () => {
      signal.throwIfAborted();
      if (normalize(await input.resolveCredential(input.credential_ref)) !== snapshot) throw agentErrors.model_credential_changed("Model credential or configuration changed", { key: "workbench.agent-host.error.credential-changed" });
      signal.throwIfAborted();
    };
    if (snapshot === null) throw agentErrors.model_credential_unavailable("Credential is unavailable", { key: "workbench.agent-host.error.credential-missing" });
    const ref = await credentials.prologueRefFor(input.credential_ref, async () => { await assertCurrent(); return snapshot; }, signal);
    return { ref, assertCurrent };
  };
}
