import { reusableInput } from "./prologue-exact-permission.js";
import type { Effect, EffectOrigin, PolicySnapshot } from "@prologue/sdk";
import { refusalOf, type GatewayRefusalRecorder } from "./prologue-action-gateway.js";
import { actionReads } from "./prologue-gateway-declared.js";
import { ActionError, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { AgentMcpToolFacts, AgentActionClient, AgentActionReviewControl, AgentDelegationActionChoice, ReviewDecisionSource } from "@molis-ai/molis-work-contracts/services/agent-host";
import { extractActionDelegation, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "../errors.js";
import { reviewProposalVersion } from "../review-decisions.js";
import type { WorkDelegationPermission } from "../delegation-permissions.js";
import type { WorkDelegationStore } from "../delegations.js";

type AutomaticSource = Extract<ReviewDecisionSource, { kind: "delegation" | "policy" }>;
type OriginalActionOutcome = "completed" | "not-dispatched";

const unsentActions = new WeakMap<ActionError, AgentActionReviewControl>();

/** The original Host client can prove that it never called the ActionService. */
export function actionCancelledBeforeDispatch(_message: string, review?: AgentActionReviewControl): ActionError {
  const error = new ActionError("actions.cancelled", "Action cancelled before dispatch", { text_key: "common.error.cancelled" });
  if (review) unsentActions.set(error, review);
  return error;
}

interface HeldActionReview {
  readonly mcp_tool?: AgentMcpToolFacts & { confirmationRequired(): boolean };
  readonly tool: string;
  readonly args: string;
  readonly view: ActionView;
  readonly control: AgentActionReviewControl;
  readonly choice?: AgentDelegationActionChoice;
  readonly assertChoiceCurrent: () => void;
  keepLateResult?(result: Promise<unknown>): void;
  automatic(policy: PolicySnapshot): { source: AutomaticSource; assertCurrent(): void; activate(): void } | undefined;
}

function choiceFor(view: ActionView, input: unknown): AgentDelegationActionChoice | undefined {
  const action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  const result = extractActionDelegation(view.action, input);
  if (result.state === "resolved") return { kind: "objects", action, operations: result.operations.map(row => ({ key: row.key,
    targets: Object.entries(row.targets).map(([key, id]) => ({ key, ids: [id] })) })) };
  if (result.reason !== "undeclared" || !isRecord(input)) return undefined;
  if (!reusableInput(input)) return undefined;
  return { kind: "exact", action, input: structuredClone(input) };
}

/** One Run's original SDK tool calls. Neither a tool argument nor a later page can supply this identity. */
export class PrologueActionReviews {
  readonly #calls = new Map<string, HeldActionReview>();
  readonly #refusedQueries = new Set<string>();
  #end!: () => void;
  readonly #ended = new Promise<void>(resolve => { this.#end = resolve; });
  readonly #listeners = new Set<() => void>();
  #hasReconciledResult = false;
  #unverifiedResults = 0;
  #run?: string;
  #assertRunCurrent?: () => void;
  constructor(readonly session: string, assertRunCurrent: () => void,
    private readonly refused: GatewayRefusalRecorder, private readonly delegation?: { store: WorkDelegationStore; permission: WorkDelegationPermission },
    private readonly resume?: () => Promise<void>) { this.#assertRunCurrent = assertRunCurrent; }

  /** An approval releases its waiter before the next model dispatch. Re-enter at the executor, outside the decision lock. */
  beforeExecution(id?: string): Promise<void> | undefined {
    if (!this.resume || !id || !this.#calls.has(id)) return;
    this.#assertRun();
    return this.resume().then(() => this.#assertRun());
  }

  #assertRun(): void {
    if (!this.#assertRunCurrent) throw agentErrors.pending_not_open("The originating round has ended", { key: "workbench.agent-host.error.round-ended" });
    this.#assertRunCurrent();
  }

  async noteRefusedQuery(callId: string | undefined, reference: ExactActionReference, input: unknown, error: ActionError): Promise<void> {
    const account = error.details?.account;
    if (typeof account === "string") this.#refusedQueries.add(reviewProposalVersion([reference, input, account]));
    await this.refused(callId, refusalOf(error)).catch(() => undefined);
  }

  async prepare(origin: EffectOrigin | undefined, tool: string, args: unknown, view: ActionView, input: unknown, client: AgentActionClient, reversible = false): Promise<void> {
    if (!origin?.run || !origin.toolCall || origin.session !== this.session || this.#run && origin.run !== this.#run) throw agentErrors.review_unreadable("Review origin lacks a matching run or tool call", { key: "common.error.unavailable" });
    this.#run = origin.run;
    if (this.#calls.has(origin.toolCall)) throw agentErrors.review_version_changed("A proposal is already bound to this tool call", { key: "common.error.conflict" });
    this.#assertRun();
    if ((view.action.account || view.action.agent_scenario?.review) && !client.prepareReview) throw agentErrors.review_not_permitted("The original installation cannot prepare a review", { key: "workbench.agent-review.authority-ended" });
    const original = client.prepareReview
      ? await client.prepareReview(view, input, reversible ? "reversible" : undefined)
      : { assertCurrent() {}, async beforeEffect() {} };
    // A refusal only lets the same query reach the card. The Host resolves the account and holds its request anew.
    if (actionReads(view)) {
      const reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
      if (!original.accountSelection?.delivery || !original.reviewedAccount ||
        !this.#refusedQueries.delete(reviewProposalVersion([reference, input, original.accountSelection.account]))) {
        throw new ActionError("actions.gateway_mismatch", "Review does not match the gateway", { text_key: "common.error.invalid" });
      }
    }
    const assertCurrent = () => { this.#assertRun(); original.assertCurrent(); this.delegation?.permission.assertCurrent(); };
    const control = { assertCurrent, beforeEffect: async () => { assertCurrent(); await original.beforeEffect(); assertCurrent(); } };
    // Only the registered provider identifies the resolver. The original Host supplies the facts, never the model.
    const mcpProvider = view.provider.kind === "mcp" || view.provider.kind === "system" && view.provider.provider_id.startsWith(CONNECTOR_MCP_PROVIDER_PREFIX);
    const resolved = mcpProvider ? await original.resolveDelegation?.() : undefined;
    const automaticReview = mcpProvider || view.action.account || view.action.agent_scenario?.review ? undefined : reversible ? this.#reversible(view, client, control) : await this.#automatic(original, view, input, control);
    let usedAutomatic = false;
    const assertAutomatic = () => {
      if (!automaticReview) throw agentErrors.review_not_permitted("The action requires personal confirmation", { key: "workbench.authorization.candidate.confirmation-required" });
      automaticReview.assertCurrent();
    };
    const heldControl = {
      accountSelection: original.accountSelection, reviewedAccount: original.reviewedAccount,
      assertCurrent: () => { control.assertCurrent(); if (usedAutomatic) assertAutomatic(); },
      beforeEffect: async () => { await (usedAutomatic ? automaticReview!.beforeEffect() : control.beforeEffect()); if (usedAutomatic) assertAutomatic(); },
    };
    control.assertCurrent();
    if (this.#calls.has(origin.toolCall)) throw agentErrors.review_version_changed("A proposal is already bound to this tool call", { key: "common.error.conflict" });
    const choice = view.action.account || mcpProvider ? undefined : choiceFor(view, input);
    this.#calls.set(origin.toolCall, { tool, args: reviewProposalVersion(args), view: structuredClone(view), control: heldControl,
      ...(resolved && "mcp_tool" in resolved ? resolved : {}),
      ...(choice ? { choice } : {}), assertChoiceCurrent: original.assertCurrent,
      automatic: policy => automaticReview ? {
        source: automaticReview.source(policy), assertCurrent: assertAutomatic,
        activate: () => { assertAutomatic(); usedAutomatic = true; },
      } : undefined });
  }

  #reversible(view: ActionView, client: AgentActionClient, control: AgentActionReviewControl) {
    const assertCurrent = () => {
      control.assertCurrent();
      if (!client.direct?.(view)) throw agentErrors.review_not_permitted("The reversible action no longer qualifies for direct execution", { key: "workbench.authorization.candidate.confirmation-required" });
    };
    assertCurrent();
    return { source: (policy: PolicySnapshot): AutomaticSource => ({ kind: "policy", owner: "agent.assistant-reversible", id: policy.ref.id,
      revision: policy.ref.revision, set_by: "molis-work", set_at: new Date(policy.takenAtMs).toISOString() }),
    assertCurrent, beforeEffect: async () => { assertCurrent(); await control.beforeEffect(); assertCurrent(); } };
  }

  async #automatic(original: Awaited<ReturnType<NonNullable<AgentActionClient["prepareReview"]>>>, view: ActionView, input: unknown, control: AgentActionReviewControl) {
    const work = this.delegation;
    if (work?.permission.mode !== "automatic" || !work.permission.automatic || !original.resolveDelegation) return undefined;
    const facts = await original.resolveDelegation();
    if ("mcp_tool" in facts || facts.confirmationRequired()) return undefined;
    const decided = await work.store.actionDecision(work.permission.subject, {
      work_epoch: work.permission.work_epoch, view, input,
      confirmation_required: false, target_owners: facts.target_owners,
    }, control, work.permission);
    if (decided.decision.state !== "delegation") return undefined;
    const source = decided.decision.source;
    return { source: () => source, beforeEffect: decided.beforeEffect, assertCurrent: () => {
      decided.assertCurrent(); facts.assertProviderCurrent();
      if (facts.confirmationRequired()) throw agentErrors.review_not_permitted("The action now requires personal confirmation", { key: "workbench.authorization.candidate.confirmation-required" });
    } };
  }

  // The SDK gives broker executors a callId, without origin. This instance belongs to that Run's executor closure.
  forCall(id: string | undefined, tool: string, args: unknown): HeldActionReview {
    const held = id && this.#calls.get(id);
    if (!held || held.tool !== tool || held.args !== reviewProposalVersion(args)) throw agentErrors.review_version_changed("The tool call or its arguments changed after review", { key: "workbench.agent-host.error.review-changed" });
    return held;
  }

  forEffect(effect: Effect): HeldActionReview {
    const origin = effect.proposal.origin, subject = effect.proposal.subject;
    if (origin?.run !== this.#run || origin?.session !== this.session || subject.what !== "tool" || typeof subject.input !== "string") throw agentErrors.review_unreadable("Review origin does not match the tool execution", { key: "common.error.unavailable" });
    return this.forCall(origin.toolCall, subject.name, JSON.parse(subject.input));
  }

  /** A successful response or the original client's proof of no dispatch can settle the original effect. */
  bindReceipt(effect: Effect, settle: (outcome: OriginalActionOutcome) => Promise<boolean>): void {
    const held = this.forEffect(effect);
    held.keepLateResult = result => {
      delete held.keepLateResult;
      this.#unverifiedResults++;
      const save = async (outcome: OriginalActionOutcome) => {
        await this.#ended;
        if (!await settle(outcome)) return;
        this.#unverifiedResults--;
        this.#hasReconciledResult = true;
        for (const listener of this.#listeners) listener();
      };
      void result.then(() => save("completed"), error => {
        if (error instanceof ActionError && unsentActions.get(error) === held.control) return save("not-dispatched");
      }).catch(() => { /* An unverifiable receipt stays unknown. */ });
    };
  }

  get hasReconciledResult(): boolean { return this.#hasReconciledResult && this.#unverifiedResults === 0; }
  observeReconciliation(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  release(id: string | undefined): void { if (id) this.#calls.delete(id); }
  releaseEffect(effect: Effect | undefined) {
    const origin = effect?.proposal.origin;
    if (!origin?.toolCall || origin.run !== this.#run || origin.session !== this.session) return;
    const view = this.#calls.get(origin.toolCall)?.view;
    this.release(origin.toolCall);
    if (view) return { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  }
  releaseRun(id: string): boolean {
    if (this.#run !== undefined && this.#run !== id) return false;
    this.#calls.clear(); this.#refusedQueries.clear(); this.#assertRunCurrent = undefined; this.#end(); return true;
  }
}
