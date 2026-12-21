import type { GoalTreeProposalRecord } from "./contract/governance-collaboration.js";
import type { GoalRelationRecord } from "./contract/goals.js";
import type { GoalDisplayStatus, GoalPresentationState } from "./tree-ui.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export interface GoalsDecisionEvent {
  seq: number;
  event_id: string;
  actor_id: string;
  type: string;
  object_type: string;
  object_id: string;
  reason: string;
  payload: unknown;
  at: string;
}
/** A closure counts as completion only when it applied; a saved report with unmet requirements did not. */
export function isAppliedGoalCompletion(event: Pick<GoalsDecisionEvent, "type"> & { payload?: unknown }): boolean {
  if (event.type !== "goal.event_state.closure_submitted") return false;
  const payload = event.payload;
  return typeof payload === "object" && payload !== null && (payload as { completion_applied?: unknown }).completion_applied === true;
}
/** The smallest shape of an item in a decision list: its goal, presentation state and, when it has one, display status. */
export interface GoalsDecisionItem {
  goal: { goal_id: string; title: string; archived_at: string | null; trashed_at?: string | null; priority: number; created_at: string };
  status: GoalPresentationState;
  display_status?: GoalDisplayStatus;
}
export interface GoalsDecisionView<T extends GoalsDecisionItem = GoalsDecisionItem> {
  goals: T[];
  archived_goals: T[];
  events: GoalsDecisionEvent[];
  snapshot: {
    goal_tree_proposals: GoalTreeProposalRecord[];
    relations: GoalRelationRecord[];
  };
}
export interface GoalsDecisionGroup<T extends GoalsDecisionItem = GoalsDecisionItem> {
  ownerGoalId: string | null;
  item: T | null;
  goalTreeProposals: GoalTreeProposalRecord[];
}

export function goalTreeProposalNeedsDecision(proposal: GoalTreeProposalRecord): boolean {
  return (proposal.state === "pending" || proposal.state === "partially_applied") &&
    proposal.items.some((item) => item.state === "pending" || item.state === "conflict");
}

export function goalTreeProposalAttentionGoalId(
  proposal: GoalTreeProposalRecord,
  goalExists: (goalId: string) => boolean,
): string | null {
  if (proposal.root_goal_id && goalExists(proposal.root_goal_id)) return proposal.root_goal_id;
  for (const proposalItem of proposal.items) {
    const owner = [
      proposalItem.payload.goal_id,
      proposalItem.payload.from_goal_id,
      proposalItem.payload.to_goal_id,
    ].find((goalId) => goalExists(String(goalId ?? "")));
    if (owner) return String(owner);
  }
  return null;
}

export function goalTreeProposalOwnerGoalId<T extends GoalsDecisionItem>(proposal: GoalTreeProposalRecord, view: GoalsDecisionView<T>): string | null {
  return goalTreeProposalAttentionGoalId(
    proposal,
    (goalId) => Boolean(findGoalView(view, goalId)),
  );
}

export function buildDecisionGroups<T extends GoalsDecisionItem>(view: GoalsDecisionView<T>): GoalsDecisionGroup<T>[] {
  const groups = new Map<string, GoalsDecisionGroup<T>>();
  const ensure = (goalId: string | null): GoalsDecisionGroup<T> => {
    const key = goalId ?? "$board";
    const existing = groups.get(key);
    if (existing) return existing;
    const created: GoalsDecisionGroup<T> = {
      ownerGoalId: goalId,
      item: findGoalView(view, goalId),
      goalTreeProposals: [],
    };
    groups.set(key, created);
    return created;
  };
  view.snapshot.goal_tree_proposals
    .filter((proposal) => goalTreeProposalNeedsDecision(proposal))
    .forEach((proposal) => ensure(goalTreeProposalOwnerGoalId(proposal, view)).goalTreeProposals.push(proposal));
  return [...groups.values()]
    .filter((group) => group.goalTreeProposals.length > 0)
    .sort((left, right) => right.goalTreeProposals.length - left.goalTreeProposals.length);
}

export function pendingDecisionCount<T extends GoalsDecisionItem>(view: GoalsDecisionView<T>): number {
  return view.snapshot.goal_tree_proposals.filter((item) => goalTreeProposalNeedsDecision(item)).length;
}

export function countGoalDecisions<T extends GoalsDecisionItem>(view: GoalsDecisionView<T>, goalId: string): number {
  const group = buildDecisionGroups(view).find((item) => item.item?.goal.goal_id === goalId);
  return group?.goalTreeProposals.length ?? 0;
}

export type DecisionEventKind = "goalTree";

const HANDLED_DECISION_EVENT_TYPES: Record<DecisionEventKind, ReadonlySet<string>> = {
  goalTree: new Set(["goal_tree_proposal.decided"]),
};

export interface GoalsDecisionPresentationPrimitives {
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
}

/** Shared decision explanations and markup, with host-owned translation and escaping. */
export function createGoalsDecisionPresentation({ escapeHtml }: GoalsDecisionPresentationPrimitives) {
function renderNewDecisionBadge(
  createdAt: string,
  view: { events: Array<{ object_id: string; type: string; at: string }> },
  kind: DecisionEventKind,
  objectId: string,
): string {
  const handledTypes = HANDLED_DECISION_EVENT_TYPES[kind];
  const alreadyHandled = view.events.some(
    (event) => event.object_id === objectId && handledTypes.has(event.type) && event.at >= createdAt,
  );
  if (alreadyHandled) return "";
  const latestHandled = view.events.find((event) => handledTypes.has(event.type));
  return latestHandled && createdAt >= latestHandled.at
    ? `<span class="decision-new" title="${uiText("goals.decision-common-ui.item-was-created-after-most-recent-decision")}">${uiText("goals.decision-common-ui.new")}</span>`
    : "";
}

function renderDecisionGuidance(options: {
  whyNow: string;
  recommendation: string | null;
  recommendationBasis?: string;
  insufficient: string;
  consequences: Array<{ choice: string; effect: string }>;
}): string {
  return `<div class="decision-guidance">
    <section><h4>${uiText("goals.decision-common-ui.why-decide-now")}</h4><p>${escapeHtml(options.whyNow)}</p></section>
    <section class="decision-recommendation${options.recommendation ? " has-recommendation" : ""}"><h4>${uiText("goals.decision-common-ui.suggested")}</h4><strong>${escapeHtml(options.recommendation ?? uiText.text("goals.decision-common-ui.there-not-enough-evidence-reliable-recommendation"))}</strong><p>${escapeHtml(options.recommendation ? options.recommendationBasis ?? "" : options.insufficient)}</p></section>
    <section class="decision-consequences"><h4>${uiText("goals.decision-common-ui.what-happens-after-choose")}</h4><dl>${options.consequences.map((item) => `<div><dt>${escapeHtml(item.choice)}</dt><dd>${escapeHtml(item.effect)}</dd></div>`).join("")}</dl></section>
  </div>`;
}

function renderDecisionScenario(options: {
  title?: string;
  contextLabel?: string;
  contextEffect?: string;
  confirmLabel: string;
  confirmEffect: string;
  rejectLabel: string;
  rejectEffect: string;
}): string {
  const title = options.title ?? uiText.text("goals.decision-common-ui.proposal");
  const context = options.contextLabel && options.contextEffect
    ? `<div><dt>${escapeHtml(options.contextLabel)}</dt><dd>${escapeHtml(options.contextEffect)}</dd></div>`
    : "";
  return `<section class="decision-scenario" aria-label="${escapeHtml(title)}">
    <h4>${escapeHtml(title)}</h4>
    <dl>
      ${context}
      <div><dt>${escapeHtml(options.confirmLabel)}</dt><dd>${escapeHtml(options.confirmEffect)}</dd></div>
      <div><dt>${escapeHtml(options.rejectLabel)}</dt><dd>${escapeHtml(options.rejectEffect)}</dd></div>
    </dl>
  </section>`;
}

function proposedGoalNextStage(): string {
  return uiText.text("goals.decision-common-ui.can-then-record-progress-goal-its-agreed-requirements");
}

  return { renderNewDecisionBadge, renderDecisionGuidance, renderDecisionScenario, proposedGoalNextStage };
}

/** Active and archived Goal projections; trashed Goals are deliberately excluded. */
export function allGoalViews<T>(view: { goals: T[]; archived_goals: T[] }): T[] {
  return [...view.goals, ...view.archived_goals];
}

export function findGoalView<T extends { goal: { goal_id: string } }>(view: { goals: T[]; archived_goals: T[] }, goalId: string | null | undefined): T | null {
  return goalId ? allGoalViews(view).find((item) => item.goal.goal_id === goalId) ?? null : null;
}
