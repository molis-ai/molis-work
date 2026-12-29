import { ActionError, type ActionCallContext, type ActionHandlerBinding, type ActionUserAction, bindActionHandler, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalEventTrustedAuthoritySources, type GoalAcceptanceReading, type GoalEventTrustedAuthority, type GoalEventDecisionRequestView, type GoalEventStateView } from "./contract/goals.js";
import { bindPreparedGoalAction, isDirectGoalHuman } from "./action-schema.js";
import { goalEntryActions, type treeDecideInputSchema } from "./contract/goal-actions.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import { createHash } from "node:crypto";
import type { TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { ReviewTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { proposalRelationChange } from "./proposal-words.js";
import type { GoalTreeProposalRecord } from "./contract/governance-collaboration.js";

export const goalDecisionAction = goalEntryActions.decide;

const notTheirAct = () => new ActionError("goals.event_decision.runtime_dialogue_not_user", "A model conversation cannot authorize a decision", { text_key: "goals.error.decision-person-only" });
/** Whether the decision is open to this caller. A management entry reads the request, which asks this as well, and decides nothing (`authority`). */
function requirePersonAct(caller: ActionCallContext): ActionUserAction {
  const provenance = caller.user_action;
  if (!isDirectGoalHuman(caller) || !caller.actor_id.trim()
    || !provenance?.conversation_ref.trim() || !provenance.message_ref.trim()) {
    throw new ActionError("goals.event_decision.untrusted_actor", "Decision lacks a verified user or action source", { text_key: "goals.error.decision-person-only" });
  }
  if (!["web", "management"].includes(provenance.source)) throw notTheirAct();
  return provenance;
}

function authority(caller: ActionCallContext): GoalEventTrustedAuthority {
  const provenance = requirePersonAct(caller), source = goalEventTrustedAuthoritySources.find(value => value === provenance.source);
  if (!source) throw notTheirAct();
  return { actor_id: caller.actor_id, actor_kind: "user", authority_source: source,
    conversation_ref: provenance.conversation_ref, message_ref: provenance.message_ref };
}

export function createGoalDecisionActionHandler(events: GoalEventApplication, projectId: string): ActionHandlerBinding {
  return { ...bindPreparedGoalAction(goalDecisionAction, (input, caller, acceptance?: GoalAcceptanceReading) =>
    events.recordTrustedDecision({ ...input, project_id: projectId, authority: authority(caller), acceptance })),
    availability(caller) {
      try { requirePersonAct(caller); return { available: true }; }
      catch (error) { if (error instanceof ActionError) return { available: false, code: error.code, reason: error.message, text_key: error.text_key, text_args: error.text_args }; throw error; }
    },
  };
}

type TreeDraft = InferActionInput<typeof treeDecideInputSchema>;
type Request = InferActionInput<typeof import("@molis-ai/molis-work-contracts/services/project-approvals").TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA>;
type Owner = ReviewTarget["owner"];
type Choice = TrustedReviewOffer["request"]["choices"][number];
const missing = () => new ActionError("actions.missing", "Original goal or pending proposal not found in this project", { text_key: "goals.error.review-missing" });
const stale = () => new ActionError("actions.conflict", "The goal or proposal changed since review", { text_key: "goals.error.review-stale" });
const version = (facts: unknown) => createHash("sha256").update(canonicalJsonText(facts, "null")).digest("hex");

export function eventDecisionVersion(state: GoalEventStateView): string {
  return version([state.goal_id, state.goal_event_cursor, state.intent.title, state.config.version,
    state.agreement, state.work_status, state.can_record, state.pending_decisions,
    state.requirements.map(row => [row.requirement_id, row.bound_type_ids]),
    state.concerns.map(row => [row.concern_id, row.title, row.statement, row.status])]);
}

export function treeDecisionVersion(proposal: GoalTreeProposalRecord): string {
  return version([proposal.proposal_id, proposal.version, proposal.state, proposal.summary, proposal.narrative, proposal.items]);
}

function option(id: string, label: Choice["label"], available: boolean, accepts: readonly string[] = [], returns: readonly string[] = []): Choice {
  return { id, label, accepts, returns, availability: available ? { available: true }
    : { available: false, code: "actions.conflict", reason: { key: "goals.error.decision-unavailable" } } };
}

/**
 * A Goal decision accepts or returns no requirement: that is the platform's own review card (`acceptance.decide@1`, contract-design §10.3),
 * so Goals' card lists none. A scope's requirement ids are still checked for shape.
 */
function draftReview(request: GoalEventDecisionRequestView | null, command: NonNullable<Request["draft"]>) {
  const scope = command.scope || undefined;
  if (scope !== undefined && !isRecord(scope)) throw missing();
  const ids = scope?.requirement_ids ?? request?.scope.requirement_ids ?? [];
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) throw missing();
  return { requirements: [], accepts: [], returns: [] };
}

function eventOffer(input: Request, readState: (id: string) => GoalEventStateView, goalForRequest: (id: string) => string | null): TrustedReviewOffer {
  const draft = input.draft;
  const goalId = draft?.goal_id ?? goalForRequest(input.request_id);
  if (typeof goalId !== "string" || !goalId.trim()) throw missing();
  const state = readState(goalId);
  const canDecide = state.can_record && state.work_status !== "cancelled";
  const target = { subject: { kind: "goal", id: state.goal_id }, version: eventDecisionVersion(state) };
  const request = state.pending_decisions.find(row => row.request_id === (draft?.request_id ?? input.request_id)) ?? null;
  if (draft) {
    if (draft.observed_version !== undefined && draft.observed_version !== target.version) throw stale();
    if (input.request_id !== (draft.request_id ?? draft.idempotency_key)) throw missing();
    const { observed_version: _, ...command } = draft;
    const label = request?.options.find(row => row.option_id === command.selected_option_id)?.label ?? command.conclusion;
    if (typeof label !== "string" || !label.trim()) throw new ActionError("actions.input_invalid", "Decision conclusion is missing", { text_key: "goals.error.event-decision.conclusion-required" });
    const { requirements, accepts, returns } = draftReview(request, command);
    return { target, request: { summary: request?.question ?? state.intent.title, requirements, approver: { kind: "person" },
      choices: [option("apply", { literal: label }, canDecide && (!!request || !draft.request_id), accepts, returns)], expires_at: null },
    commands: { apply: command } };
  }
  if (!request) throw missing();
  const select = request.purpose === "agreement_change" ? [
    { id: "authorize", labelText: { key: "goals.decision.authorize-agreement" } as Choice["label"], conclusion: tryUiText("goals.decision.authorize-agreement") ?? "Approve agreement change", effects: [{ kind: "authorize_agreement_change" }] },
    { id: "deny", labelText: { key: "goals.decision.deny-agreement" } as Choice["label"], conclusion: tryUiText("goals.decision.deny-agreement") ?? "Deny agreement change", effects: [{ kind: "deny_action", action: request.scope.action ?? "set_agreement" }] },
  ] : request.options.map(row => ({ id: row.option_id, labelText: { literal: row.label } as Choice["label"], conclusion: row.label, effects: undefined }));
  // Business options carry words and impact. Only this owner's explicit agreement-change alternatives define their effect.
  const explicitEffects = request.purpose === "agreement_change" || !request.scope.requirement_ids.length && !request.scope.concern_ids.length && !request.scope.action;
  const choices = select.map(row => {
    const choice = option(row.id, row.labelText, canDecide && explicitEffects);
    return !canDecide || explicitEffects ? choice : { ...choice, availability: { available: false as const, code: "actions.input_invalid",
      reason: { key: "goals.error.decision-scope-and-effect" } } };
  });
  return { target, request: { summary: request.question, requirements: [], approver: { kind: "person" }, choices, expires_at: null },
    commands: explicitEffects ? Object.fromEntries(select.map(row => [row.id, { goal_id: goalId, request_id: request.request_id,
      ...(row.effects ? { effects: row.effects } : { selected_option_id: row.id }),
      conclusion: row.conclusion, idempotency_key: request.request_id, scope: request.scope }])) : {} };
}

type ReadTitle = (id: string) => string | undefined;

/** A proposal may omit its reason. Describe the operation on the card without supplying a reason in the decision. */
function reviewStatement(item: GoalTreeProposalRecord["items"][number], proposal: GoalTreeProposalRecord, readTitle: ReadTitle): string {
  if (item.reason.trim()) return item.reason;
  const change = item.kind === "goal"
    ? t.text("goals.proposal-ui.goal-title-added", { title: String(item.payload.title) })
    : proposalRelationChange(item, proposal, readTitle);
  return change + " " + t.text("goals.proposal-presentation.no-reason");
}

function treeOffer(input: Request, readProposal: (id: string) => GoalTreeProposalRecord, owner: Owner, readTitle: ReadTitle): TrustedReviewOffer {
  const draft = input.draft as (TreeDraft & { observed_version?: string }) | undefined;
  const proposalId = draft?.proposal_id ?? input.request_id;
  if (typeof proposalId !== "string" || !proposalId.trim()) throw missing();
  const proposal = readProposal(proposalId);
  const target = { subject: { kind: "goal-tree-proposal", id: proposal.proposal_id }, version: treeDecisionVersion(proposal) };
  const pending = proposal.items.filter(row => row.state === "pending");
  const undecided = proposal.items.filter(row => row.state === "pending" || row.state === "conflict");
  const canDecide = ["pending", "partially_applied"].includes(proposal.state) && undecided.length > 0;
  const requirements = undecided.map(item => ({
    id: item.item_id, version: version(item),
    target: { owner, subject: { kind: "goal-tree-item", id: item.item_id }, version: version(item) },
    statement: reviewStatement(item, proposal, readTitle), requires_person: true, evidence: [],
  }));
  if (draft) {
    if (draft.observed_version !== undefined && draft.observed_version !== target.version) throw stale();
    if (input.request_id !== draft.idempotency_key) throw missing();
    const { observed_version: _, ...command } = draft;
    const whole = command.confirm_all_pending === true;
    const items = Array.isArray(command.decisions) ? command.decisions : [];
    const accepted = whole ? pending.map(item => item.item_id) : items.filter(row => row?.decision === "confirm").map(row => row.item_id);
    const returned = items.filter(row => row?.decision === "reject" || row?.decision === "revise").map(row => row.item_id);
    return { target, request: { summary: proposal.summary, requirements, approver: { kind: "person" },
      choices: [option("apply", whole ? { key: "goals.decision.confirm-whole-proposal" } : { key: "goals.decision.submit-item-decisions" },
        canDecide && (!whole || pending.length === proposal.items.length), accepted, returned)], expires_at: null },
    commands: { apply: command }, ...(whole ? { whole_choices: ["apply"] } : {}) };
  }
  return { target, round_id: target.version, request: { summary: proposal.summary, requirements, approver: { kind: "person" },
    choices: [option("confirm", { key: "goals.decision.confirm-whole-proposal" }, canDecide && pending.length === proposal.items.length, pending.map(item => item.item_id)),
      option("return", { key: "goals.decision.return-undecided-items" }, canDecide, [], undecided.map(item => item.item_id))], expires_at: null },
  commands: {
    confirm: { proposal_id: proposalId, confirm_all_pending: true, reason: tryUiText("goals.decision.confirm-whole-reason") ?? "Confirmed whole proposal", idempotency_key: target.version },
    return: { proposal_id: proposalId, decisions: undecided.map(item => ({ item_id: item.item_id, decision: "reject", reason: tryUiText("goals.decision.return-item-reason") ?? "Returned item" })),
      idempotency_key: target.version },
  }, whole_choices: ["confirm"] };
}

export function goalsDecisionOfferHandlers(readState: (id: string) => GoalEventStateView,
  readProposal: (id: string) => GoalTreeProposalRecord, goalForRequest: (id: string) => string | null, owner: Owner, readTitle: ReadTitle): ActionHandlerBinding[] {
  return [
    bindActionHandler(goalEntryActions.eventReview, input => eventOffer(input, readState, goalForRequest)),
    bindActionHandler(goalEntryActions.treeReview, input => treeOffer(input, readProposal, owner, readTitle)),
  ];
}
