import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalRecord, GoalRelationRecord } from "./contract/goals.js";
import type { GoalTreeProposalRecord } from "./contract/governance-collaboration.js";
import { relationWord } from "./relation-words.js";

// ---- Tree & status view models ----

export type GoalDisplayStatus = "continue" | "in_progress" | "waiting_user" | "waiting" | "blocked" | "completed" | "cancelled";

export type GoalPresentationState =
  | "waiting_for_human"
  | "executing"
  | "execution_blocked"
  | "execution_pending"
  | "satisfied"
  | "invalidated"
  | "trashed"
  | "archived";

/** Goal Tree sibling order: work you can pick up, then in-flight, then blocked, then parked. */
export const GOAL_TREE_STATUS_ORDER: readonly GoalPresentationState[] = [
  "waiting_for_human",
  "execution_pending",
  "executing",
  "execution_blocked",
  "satisfied",
  "invalidated",
  "archived",
  "trashed",
];

const GOAL_TREE_DISPLAY_STATUS_ORDER: readonly GoalDisplayStatus[] = [
  "continue",
  "in_progress",
  "waiting_user",
  "blocked",
  "waiting",
  "completed",
  "cancelled",
];

function goalTreeStatusRank(status: string): number {
  const index = (GOAL_TREE_STATUS_ORDER as readonly string[]).indexOf(status);
  return index < 0 ? GOAL_TREE_STATUS_ORDER.length : index;
}

export function sortGoalTreeItems<T extends {
  status: GoalPresentationState;
  display_status?: GoalDisplayStatus;
  goal: { priority: number; created_at: string };
}>(items: T[]): T[] {
  const rank = (item: T): number => {
    if (item.display_status) {
      const index = GOAL_TREE_DISPLAY_STATUS_ORDER.indexOf(item.display_status);
      if (index >= 0) return index;
    }
    return goalTreeStatusRank(item.status);
  };
  return [...items].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      right.goal.priority - left.goal.priority ||
      left.goal.created_at.localeCompare(right.goal.created_at),
  );
}

/** The page and the flat directory visit the same siblings, even when a relation has no current parent. */
export function walkGoalTree<T extends Pick<GoalsTreeItem, "goal" | "status" | "display_status">>(
  items: readonly T[], relations: readonly GoalRelationRecord[],
  enter: (item: T, depth: number, children: readonly T[]) => void, leave?: (children: readonly T[]) => void,
): void {
  const byId = new Map(items.map(item => [item.goal.goal_id, item]));
  const children = new Map<string, T[]>(), parts = new Set<string>();
  for (const relation of relations) {
    if (relation.state !== "active" || relation.type !== "part_of" || !byId.has(relation.to_goal_id)) continue;
    const child = byId.get(relation.from_goal_id);
    if (!child) continue;
    parts.add(relation.from_goal_id);
    const siblings = children.get(relation.to_goal_id);
    if (siblings) siblings.push(child);
    else children.set(relation.to_goal_id, [child]);
  }
  const visited = new Set<string>();
  const visit = (item: T, depth: number) => {
    if (visited.has(item.goal.goal_id)) return;
    visited.add(item.goal.goal_id);
    const nested = sortGoalTreeItems(children.get(item.goal.goal_id) ?? []);
    enter(item, depth, nested);
    for (const child of nested) visit(child, depth + 1);
    leave?.(nested);
  };
  for (const root of sortGoalTreeItems(items.filter(item => !parts.has(item.goal.goal_id)))) visit(root, 0);
  // A cycle has no root. Show its members once, as in the page's tree.
  for (const rest of sortGoalTreeItems(items.filter(item => !visited.has(item.goal.goal_id)))) visit(rest, 0);
}

export interface GoalsTreeItem {
  goal: Pick<GoalRecord, "goal_id" | "title" | "priority" | "created_at" | "fulfillment_state" | "acceptance_criteria"> & Partial<Pick<GoalRecord, "accepted_by" | "updated_at">>;
  created_by?: string | null;
  status: GoalPresentationState;
  display_status: GoalDisplayStatus;
  presentation_status?: import("./presentation.js").GoalPresentationStatus;
  requirement_counts?: { satisfied: number; total: number };
  action_summary?: string;
  relations: GoalRelationRecord[];
}
export interface GoalsTreeView<T extends GoalsTreeItem = GoalsTreeItem> {
  goals: T[];
  archived_goals: T[];
  trashed_goals: T[];
  snapshot: { relations: GoalRelationRecord[] };
}
export type GoalVisibleStatus = GoalDisplayStatus | "archived" | "trashed";
export interface GoalsTreeUiPrimitives {
  presentationLocale?: () => string;
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: "link" | "chevron-down" | "chevron-right" | "target" | "list" | "workflow" | "search" | "filter" | "plus" | "tree" | "archive" | "trash" | "back"): string;
  renderStatus(status: GoalPresentationState): string;
  renderActionStatus(status: GoalDisplayStatus): string;
  renderVisibleGoalStatus(item: GoalsTreeItem & { status_label?: string }): string;
  displayStatuses: readonly GoalDisplayStatus[];
}

/** Presentation only: consume recorded state, never resolve execution eligibility. */
export function findGoalTreeItem<T extends GoalsTreeItem>(view: GoalsTreeView<T>, goalId: string): T | null {
  return [...view.goals, ...view.archived_goals].find(item => item.goal.goal_id === goalId) ?? null;
}
export function visibleGoalStatus(item: Pick<GoalsTreeItem, "status" | "display_status" | "presentation_status">): GoalVisibleStatus {
  if (item.status === "archived" || item.status === "trashed") {
    return item.status;
  }
  return item.presentation_status === "pending_acceptance" ? "waiting_user" : item.display_status;
}

export function treeDependencySearchText(item: GoalsTreeItem, view: GoalsTreeView): string {
  return activeOutgoingDependsOn(item)
    .map((relation) => {
      const target = findGoalTreeItem(view, relation.to_goal_id);
      return `${relation.to_goal_id} ${target?.goal.title ?? ""} ${relation.reason}`;
    })
    .join(" ");
}

export function activeOutgoingDependsOn(item: GoalsTreeItem): GoalRelationRecord[] {
  return item.relations.filter(
    (relation) =>
      relation.type === "depends_on" &&
      relation.state === "active" &&
      relation.from_goal_id === item.goal.goal_id,
  );
}

export function goalWorkSatisfied(item: Pick<GoalsTreeItem, "goal" | "display_status">): boolean {
  return (
    item.display_status === "completed" ||
    item.goal.fulfillment_state === "satisfied"
  );
}

/** Presentation progress follows the authoritative Goal result: a satisfied Goal has met all its criteria. */
export function displayedPassedCriterionIds(item: GoalsTreeItem): string[] {
  return goalWorkSatisfied(item) ? item.goal.acceptance_criteria.map((criterion) => criterion.criterion_id) : [];
}

export function isBlockedWorkStatus(status: GoalPresentationState): boolean {
  return status.endsWith("_blocked") || status === "invalidated";
}

export function partOfChildViews<T extends GoalsTreeItem>(parentId: string, view: GoalsTreeView<T>): T[] {
  return view.snapshot.relations
    .filter(
      (relation) =>
        relation.type === "part_of" &&
        relation.state === "active" &&
        relation.to_goal_id === parentId,
    )
    .map((relation) => findGoalTreeItem(view, relation.from_goal_id))
    .filter((item): item is T => item != null);
}

export function firstBlockedDescendant<T extends GoalsTreeItem>(
  item: T,
  view: GoalsTreeView<T>,
  seen = new Set<string>(),
): T | null {
  if (seen.has(item.goal.goal_id)) return null;
  seen.add(item.goal.goal_id);
  const children = partOfChildViews(item.goal.goal_id, view);
  const blocked = children.find((child) => isBlockedWorkStatus(child.status));
  if (blocked) return blocked;
  for (const child of children) {
    const nested = firstBlockedDescendant(child, view, seen);
    if (nested) return nested;
  }
  return null;
}

export function unsatisfiedOutgoingDependencies<T extends GoalsTreeItem>(item: T, view: GoalsTreeView<T>): T[] {
  return activeOutgoingDependsOn(item)
    .map((relation) => findGoalTreeItem(view, relation.to_goal_id))
    .filter((target): target is T => target != null && !goalWorkSatisfied(target));
}

const GOAL_CREATED_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function goalTreeCreatedParts(iso: string): { month: number; day: number; monthName: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { month, day, monthName: GOAL_CREATED_MONTHS[month - 1] };
}

export function goalTreeCreatedLabel(iso: string): string {
  const parts = goalTreeCreatedParts(iso);
  return parts ? `${parts.monthName} ${parts.day}` : "";
}

export function goalTreeCreatorInitial(actorId: string): string {
  const compact = actorId.trim();
  if (!compact) return "";
  const source = compact.includes("@") ? compact.slice(0, compact.indexOf("@")) : compact;
  const token = source.split(/[-_./\s]+/).find((part) => part.length > 0) ?? source;
  return (Array.from(token)[0] || "?").toUpperCase();
}

export function goalTreeCreatorHue(actorId: string): number {
  let hash = 0;
  for (const char of actorId) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

export function goalTreeReferenceLabel(goalId: string): string | null {
  const normalized = goalId.trim();
  const hierarchicalCode = normalized
    .split(/[-_.:/\s]+/)
    .find((segment) => /^g\d+[a-z]?$/i.test(segment));
  if (hierarchicalCode) return hierarchicalCode.toUpperCase();
  if (/^[a-z]{1,3}\d+[a-z]?$/i.test(normalized)) return normalized.toUpperCase();
  return null;
}

const GOAL_REFERENCE_GENERIC_SUFFIXES = new Set([
  "ai",
  "baseline",
  "goal",
  "kol",
  "list",
  "quality",
  "roster",
]);

function goalTreeReferenceSuffix(goalId: string, referenceLabel: string): { compact: string; full: string } {
  const segments = goalId.trim().split(/[-_.:/\s]+/).filter(Boolean);
  const referenceIndex = segments.findIndex((segment) => segment.toUpperCase() === referenceLabel);
  if (referenceIndex < 0) return { compact: "", full: "" };
  const suffix = segments.slice(referenceIndex + 1);
  return {
    compact: suffix.filter((segment) => !GOAL_REFERENCE_GENERIC_SUFFIXES.has(segment.toLowerCase())).join("-").toUpperCase(),
    full: suffix.join("-").toUpperCase(),
  };
}

export function goalTreeReferenceLabels(goalIds: readonly string[]): Map<string, string> {
  const labels = new Map<string, string>();
  const groups = new Map<string, string[]>();
  for (const goalId of goalIds) {
    const base = goalTreeReferenceLabel(goalId);
    if (!base) continue;
    groups.set(base, [...(groups.get(base) ?? []), goalId]);
  }
  for (const [base, groupedGoalIds] of groups) {
    if (groupedGoalIds.length === 1) {
      labels.set(groupedGoalIds[0]!, base);
      continue;
    }
    const suffixes = groupedGoalIds.map((goalId) => ({ goalId, ...goalTreeReferenceSuffix(goalId, base) }));
    const baseEntry = suffixes
      .filter((entry) => !entry.compact)
      .sort((left, right) => left.full.length - right.full.length || left.goalId.localeCompare(right.goalId))[0];
    if (baseEntry) labels.set(baseEntry.goalId, base);
    const usedDiscriminators = new Set<string>();
    const entriesToDisambiguate = suffixes
      .filter((entry) => entry.goalId !== baseEntry?.goalId)
      .map((entry) => ({ ...entry, source: entry.compact || entry.full || entry.goalId.toUpperCase() }))
      .sort((left, right) => left.source.length - right.source.length || left.source.localeCompare(right.source));
    for (const entry of entriesToDisambiguate) {
      let length = entry.source.length <= 3 ? entry.source.length : 1;
      let discriminator = entry.source.slice(0, length);
      while (usedDiscriminators.has(discriminator) && length < entry.source.length) {
        length += 1;
        discriminator = entry.source.slice(0, length);
      }
      if (usedDiscriminators.has(discriminator)) discriminator = entry.goalId.toUpperCase();
      usedDiscriminators.add(discriminator);
      labels.set(entry.goalId, `${base}/${discriminator}`);
    }
  }
  return labels;
}

// ---- Decision view models ----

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

/** Active and archived Goal projections; trashed Goals are deliberately excluded. */
export function allGoalViews<T>(view: { goals: T[]; archived_goals: T[] }): T[] {
  return [...view.goals, ...view.archived_goals];
}

export function findGoalView<T extends { goal: { goal_id: string } }>(view: { goals: T[]; archived_goals: T[] }, goalId: string | null | undefined): T | null {
  return goalId ? allGoalViews(view).find((item) => item.goal.goal_id === goalId) ?? null : null;
}

// ---- Relation view models ----

export interface GoalsRelationItem {
  goal: Pick<GoalRecord, "goal_id" | "title" | "archived_at" | "priority" | "created_at">;
  status: GoalPresentationState;
  display_status?: GoalDisplayStatus;
  relations: GoalRelationRecord[];
  events: Array<{ type: string; object_id: string; reason: string }>;
}
export interface GoalsRelationView { goals: GoalsRelationItem[]; archived_goals: GoalsRelationItem[]; }
export interface GoalsRelationUiPrimitives {
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  icon(name: "chevron-right" | "chevron-down" | "history" | "link" | "shield"): string;
}

export { relationWord };

export const GOALS_RELATION_LABELS: Record<string, { out: string; in: string }> = {
  part_of: { out: "属于", in: "包含" },
  depends_on: { out: "依赖", in: "被依赖" },
  conflicts_with: { out: "冲突于", in: "冲突于" },
  mitigates: { out: "缓解", in: "由此缓解" },
  extends: { out: "扩展", in: "由此扩展" },
  replaces: { out: "替代", in: "被替代" },
  corrects: { out: "修正", in: "被修正" },
  invalidates: { out: "使其失效", in: "被其失效" },
  migrates_from: { out: "迁移自", in: "迁移到" },
};

export function goalRelationLabel(type: string, part: "out" | "in"): string | undefined {
  if (Object.hasOwn(GOALS_RELATION_LABELS, type)) return relationWord(type, part, t.text);
}
