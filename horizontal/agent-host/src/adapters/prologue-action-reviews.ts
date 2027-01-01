import type { Effect, EffectOrigin, PolicySnapshot } from "@prologue/sdk";
import { refusalOf, type GatewayRefusalRecorder } from "./prologue-action-gateway.js";
import { actionReads } from "./prologue-action-invocation.js";
import { ActionError, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { AgentMcpToolFacts, AgentActionClient, AgentActionReviewControl, ReviewDecisionSource } from "@molis-ai/molis-work-contracts/services/agent-host";
import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { agentErrors } from "../errors.js";
import { reviewProposalVersion } from "../review-decisions.js";

type AutomaticSource = Extract<ReviewDecisionSource, { kind: "policy" }>;

interface HeldActionReview {
  readonly mcp_tool?: AgentMcpToolFacts & { confirmationRequired(): boolean };
  readonly tool: string;
  readonly args: string;
  /** What the action itself is asked to do, without what the tool takes beside it. */
  readonly input: unknown;
  readonly view: ActionView;
  readonly control: AgentActionReviewControl;
  automatic(policy: PolicySnapshot): { source: AutomaticSource; assertCurrent(): void; activate(): void } | undefined;
  /** The same action with another input, as a later step of this run would be held (the account it would use); nothing is bound by it. */
  ahead(step: string, input: unknown): Promise<Pick<AgentActionReviewControl, "accountSelection">>;
}

/** One Run's original SDK tool calls. Neither a tool argument nor a later page can supply this identity. */
export class PrologueActionReviews {
  readonly #calls = new Map<string, HeldActionReview>();
  readonly #refusedQueries = new Set<string>();
  #run?: string;
  #assertRunCurrent?: () => void;
  constructor(readonly session: string, assertRunCurrent: () => void,
    private readonly refused: GatewayRefusalRecorder, private readonly work?: { assertCurrent(): void }, private readonly resume?: () => Promise<void>) { this.#assertRunCurrent = assertRunCurrent; }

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
      ? await client.prepareReview(view, input, reversible ? "reversible" : undefined, { step: { call_id: origin.toolCall, run_id: origin.run }, assertCurrent: () => this.#assertRun() })
      : { assertCurrent() {}, async beforeEffect() {} };
    // A refusal only lets the same query reach the card. The Host resolves the account and holds its request anew.
    if (actionReads(view)) {
      const reference = actionReferenceOf(view);
      if (!original.accountSelection?.delivery || !original.reviewedAccount ||
        !this.#refusedQueries.delete(reviewProposalVersion([reference, input, original.accountSelection.account]))) {
        throw new ActionError("actions.gateway_mismatch", "Review does not match the gateway", { text_key: "common.error.invalid" });
      }
    }
    const assertCurrent = () => { this.#assertRun(); original.assertCurrent(); this.work?.assertCurrent(); };
    const control = { assertCurrent, beforeEffect: async () => { assertCurrent(); await original.beforeEffect(); assertCurrent(); } };
    // Only the registered provider identifies the resolver. The original Host supplies the facts, never the model.
    const mcpProvider = view.provider.kind === "mcp" || view.provider.kind === "system" && view.provider.provider_id.startsWith(CONNECTOR_MCP_PROVIDER_PREFIX);
    const mcpTool = mcpProvider ? await original.mcpTool?.() : undefined;
    const automaticReview = !reversible || mcpProvider || view.action.account || view.action.agent_scenario?.review ? undefined : this.#reversible(view, client, control);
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
    this.#calls.set(origin.toolCall, { tool, args: reviewProposalVersion(args), input: structuredClone(input), view: structuredClone(view), control: heldControl,
      ...(mcpTool ? { mcp_tool: mcpTool } : {}),
      ahead: async (step, other) => {
        this.#assertRun();
        await client.check?.(actionReferenceOf(view), other);
        return await client.prepareReview?.(view, other, undefined, { step: { call_id: step, run_id: origin.run! }, assertCurrent: () => this.#assertRun() }) ?? {};
      },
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
    return { source: (policy: PolicySnapshot): AutomaticSource => ({ kind: "policy", owner: "agent.reversible", id: policy.ref.id,
      revision: policy.ref.revision, set_by: "molis-work", set_at: new Date(policy.takenAtMs).toISOString() }),
    assertCurrent, beforeEffect: async () => { assertCurrent(); await control.beforeEffect(); assertCurrent(); } };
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

  release(id: string | undefined): void { if (id) this.#calls.delete(id); }
  releaseEffect(effect: Effect | undefined) {
    const origin = effect?.proposal.origin;
    if (!origin?.toolCall || origin.run !== this.#run || origin.session !== this.session) return;
    const view = this.#calls.get(origin.toolCall)?.view;
    this.release(origin.toolCall);
    if (view) return actionReferenceOf(view);
  }
  releaseRun(id: string): boolean {
    if (this.#run !== undefined && this.#run !== id) return false;
    this.#calls.clear(); this.#refusedQueries.clear(); this.#assertRunCurrent = undefined; return true;
  }
}
