import { findGoalView } from "./decision-ui.js";
import type { GoalRelationRecord, GoalRecord } from "./contract/goals.js";
import { format as uiFormat, t as uiText, presentationOwnerHue, renderListColumns, renderPresentationForm } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalObject } from "./goal-state-copy.js";
import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import type { GoalCollectionModel } from "./collection-model.js";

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
}>(
  items: T[],
): T[] {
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
  goal: Pick<GoalRecord, "goal_id" | "title" | "priority" | "created_at" | "fulfillment_state" | "acceptance_criteria"> & Partial<Pick<GoalRecord, "accepted_by">>;
  created_by?: string | null;
  status: GoalPresentationState;
  display_status: GoalDisplayStatus;
  presentation_status?: import("./presentation.js").GoalPresentationStatus;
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
export function visibleGoalStatus(item: Pick<GoalsTreeItem, "status" | "display_status">): GoalVisibleStatus {
  if (item.status === "archived" || item.status === "trashed") {
    return item.status;
  }
  return item.display_status;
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

const treeObject = { ...goalObject, owner: GOALS_PLUGIN_ID, owner_prefix: GOALS_TEXT_PREFIX };
const treeOwner = { name: "Goals", icon: "target", hue: presentationOwnerHue(GOALS_PLUGIN_ID) } as const;

export function createTreeRenderer(primitives: GoalsTreeUiPrimitives) {
  const { escapeHtml, icon, renderStatus, renderActionStatus, renderVisibleGoalStatus, displayStatuses: GOAL_DISPLAY_STATUSES } = primitives;
function quotedGoalNames(names: string[]): string {
  return uiFormat.list.text(names.map((name) => uiText.text("common.punctuation.quoted", { value: name })));
}


function renderTreeDependencies(item: GoalsTreeItem, view: GoalsTreeView): string {
  const relations = activeOutgoingDependsOn(item);
  if (!relations.length) return `<span class="tree-relations is-empty" aria-hidden="true"></span>`;
  const targets = relations.map((relation) => ({
    relation,
    target: findGoalView(view, relation.to_goal_id),
  }));
  const waiting = targets.filter(({ target }) => !target || !goalWorkSatisfied(target));
  const blocked = waiting.filter(({ target }) => target && isBlockedWorkStatus(target.status));
  const tone = blocked.length ? "is-blocked" : waiting.length ? "is-waiting" : "is-ready";
  const health = blocked.length
    ? uiText.text("goals.tree-ui.count-blocked", { count: blocked.length })
    : waiting.length
      ? uiText.text("goals.tree-ui.count-incomplete", { count: waiting.length })
      : uiText.text("goals.tree-ui.ready");
  const countLabel = uiText.text("goals.tree-ui.count-count-2", { count: relations.length });
  const copy = waiting.length ? `${countLabel} · ${health}` : countLabel;
  return `<details class="tree-relations ${tone}" data-tree-relations>
    <summary aria-label="${uiText("goals.tree-ui.view-count-count", { count: relations.length })}">
      <span class="tree-relations-copy">${escapeHtml(copy)}</span>
    </summary>
    <div class="tree-deps">${targets
    .map(({ relation, target }) => {
      const title = target?.goal.title ?? relation.to_goal_id;
      const satisfied = target ? goalWorkSatisfied(target) : false;
      const blocked = Boolean(target && isBlockedWorkStatus(target.status));
      const waiters = target && !satisfied ? unsatisfiedOutgoingDependencies(target, view) : [];
      const state = satisfied ? "is-ready" : blocked ? "is-blocked" : "is-waiting";
      const statusLine = satisfied
        ? uiText.text("goals.tree-ui.done-no-longer-blocking")
        : waiters.length
          ? `${uiText.text("goals.tree-ui.still-waiting")} · ${uiText.text("goals.tree-ui.still-needs-names", { names: quotedGoalNames(waiters.map((waiter) => waiter.goal.title)) })}`
          : uiText.text("goals.tree-ui.still-waiting");
      return `<button class="tree-dep ${state}" type="button" data-select-goal="${escapeHtml(relation.to_goal_id)}" aria-label="${uiText("goals.tree-ui.open-dependency")} ${escapeHtml(title)}">
        <span class="tree-dep-mark" aria-hidden="true">${icon("link")}</span>
        <span class="tree-dep-copy"><strong>${escapeHtml(title)}</strong><small>${escapeHtml(relation.reason)}</small></span>
        <em>${escapeHtml(statusLine)}</em>
      </button>`;
    })
    .join("")}</div>
  </details>`;
}

function renderTreeProgress(item: GoalsTreeItem, children: readonly GoalsTreeItem[]): string {
  const units = children.length ? children : [item];
  const done = units.filter(goalWorkSatisfied).length;
  const blocked = units.filter((unit) => isBlockedWorkStatus(unit.status)).length;
  const progress = Math.round((done / units.length) * 100);
  const label = blocked
    ? uiText.text("goals.tree-ui.done-total-done-blocked-blocked", { done, total: units.length, blocked })
    : uiText.text("goals.tree-ui.done-total-done", { done, total: units.length });
  return `<span class="tree-progress${blocked ? " is-blocked" : ""}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
    <span>${done}/${units.length}</span><i aria-hidden="true"><b style="--tree-progress:${progress}%"></b></i>
  </span>`;
}

function renderGoalTree(
  view: GoalsTreeView,
  selectedGoalId: string,
  items: readonly GoalsTreeItem[] = view.goals,
  rootToken = "data-tree-root",
): string {
  const html: string[] = [];
  walkGoalTree(items, view.snapshot.relations, (item, depth, nodeChildren) => {
    const hasChildren = nodeChildren.length > 0;
    const searchValue = `${item.goal.goal_id} ${item.goal.title} ${treeDependencySearchText(item, view)}`.toLowerCase();
    const selected = item.goal.goal_id === selectedGoalId;
    // Done, called-off, archived and trashed Goals step back (decision 63); their row still opens and keeps its status colour.
    const dimmed = ["completed", "cancelled", "archived", "trashed"].includes(visibleGoalStatus(item)) ? " data-dimmed" : "";
    const createdLabel = item.goal.created_at ? uiFormat.date(item.goal.created_at, "month-day") : "";
    const creatorId = item.created_by?.trim() || item.goal.accepted_by?.trim() || "";
    const creatorInitial = creatorId ? goalTreeCreatorInitial(creatorId) : "";
    const avatar = creatorId
      ? `<span class="tree-avatar" title="${escapeHtml(creatorId)}" aria-label="${uiText("goals.tree-ui.creator")} ${escapeHtml(creatorId)}" style="--tree-avatar-hue:${goalTreeCreatorHue(creatorId)}">${escapeHtml(creatorInitial)}</span>`
      : `<span class="tree-avatar is-unknown" aria-hidden="true"></span>`;
    const created = createdLabel
      ? `<time class="tree-created" datetime="${escapeHtml(item.goal.created_at)}" title="${escapeHtml(item.goal.created_at)}">${createdLabel}</time>`
      : `<time class="tree-created is-empty" aria-hidden="true"></time>`;
    const title = escapeHtml(item.goal.title);
    const chip = item.presentation_status && renderPresentationForm(treeObject, "chip", { locale: primitives.presentationLocale?.() ?? null,
      ownerDisplay: treeOwner, read: { state: "ok", values: { title: item.goal.title, status: item.presentation_status } } });
    const choose = (label: string) => `<button class="tree-node${selected ? " is-selected" : ""}" type="button"${dimmed} draggable="true"
      data-frame-asset="goal" data-frame-asset-id="${escapeHtml(item.goal.goal_id)}" data-select-goal="${escapeHtml(item.goal.goal_id)}" aria-pressed="${selected}" data-craft-land="goal:${escapeHtml(item.goal.goal_id)}">${label}</button>`;
    html.push(`<li class="tree-item${depth > 0 ? "" : " tree-item--root"}" style="--tree-depth:${depth}" data-tree-item data-tree-depth="${depth}" data-goal-id="${escapeHtml(item.goal.goal_id)}" data-goal-search="${escapeHtml(searchValue)}" data-goal-status="${escapeHtml(visibleGoalStatus(item))}">
      <div class="tree-row">
        <div class="tree-entry directory-list-row${selected ? " is-selected" : ""}"${dimmed}>
          <div class="tree-leading">
            ${
              hasChildren
                ? `<button class="tree-toggle" type="button" data-tree-toggle aria-expanded="true" aria-label="${uiText("goals.tree-ui.toggle")} ${escapeHtml(item.goal.title)}">${icon("chevron-down")}</button>`
                : `<span class="tree-guide" aria-hidden="true"></span>`
            }
            ${chip ? `<div class="tree-presentation-name" title="${title}"><div aria-hidden="true">${chip}</div>${choose(`<strong class="mw-sr-only">${title}</strong>`)}</div>`
              : choose(`<span class="tree-copy"><span class="tree-title-line"><strong title="${title}">${title}</strong></span></span>`)}
          </div>
          <span class="directory-row-state">${renderVisibleGoalStatus(item.presentation_status === "changed_after_completion"
            ? { ...item, status_label: uiText.text("goals.tree-ui.requirements-changed-after-completion") } : item)}</span>
          ${renderTreeProgress(item, nodeChildren)}
          ${renderTreeDependencies(item, view)}
          <span class="tree-created-meta" data-select-goal="${escapeHtml(item.goal.goal_id)}">${created}${avatar}</span>
        </div>
      </div>
      ${hasChildren ? '<ul class="tree-children">' : ""}`);
  }, children => html.push(children.length ? "</ul></li>" : "</li>"));
  return `<ul class="mw-tree goal-tree" ${rootToken}>${html.join("")}</ul>`;
}

function renderTreeStatusFilter(items: readonly GoalsTreeItem[]): string {
  const counts = new Map<GoalVisibleStatus, number>();
  for (const item of items) {
    const status = visibleGoalStatus(item);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const options = [...GOAL_DISPLAY_STATUSES, "archived", "trashed"]
    .filter((status): status is GoalVisibleStatus => (counts.get(status as GoalVisibleStatus) ?? 0) > 0);
  return `<section class="tree-filter" id="tree-status-filter" data-tree-filter hidden aria-label="${uiText("goals.tree-ui.filter-status")}">
    <header><strong>${uiText("goals.tree-ui.filter-status")}</strong><button class="mw-btn mw-btn--link" type="button" data-clear-status-filter disabled>${uiText("goals.tree-ui.clear")}</button></header>
    <p>${uiText("goals.tree-ui.select-more-than-one-status")}</p>
    <div class="tree-filter-options" role="group" aria-label="${uiText("goals.tree-ui.goal-status")}">
      ${options.length ? options.map((status) => `<label class="tree-filter-option"><input type="checkbox" value="${status}" data-status-filter><span>${status === "archived" || status === "trashed" ? renderStatus(status) : renderActionStatus(status)}</span><small>${counts.get(status)}</small></label>`).join("") : `<p class="empty-row">${uiText("goals.tree-ui.there-no-goal-filter")}</p>`}
    </div>
    <p class="tree-filter-summary" data-tree-filter-summary aria-live="polite">${uiText("goals.tree-ui.showing-every-status")}</p>
  </section>`;
}

function renderCollectionFold(
  view: GoalsTreeView,
  selectedId: string,
  kind: "current" | "archive" | "trash",
  items: readonly GoalsTreeItem[],
  open: boolean,
): string {
  const title = kind === "current" ? uiText.text("goals.tree-ui.current") : kind === "archive" ? uiText.text("goals.tree-ui.archive") : uiText.text("goals.tree-ui.trash");
  const empty = kind === "current" ? uiText.text("goals.tree-ui.no-goals-yet") : kind === "archive" ? uiText.text("goals.tree-ui.no-archived-goals") : uiText.text("goals.tree-ui.trash-empty");
  const persist = kind === "current" ? "goal-collection-current" : kind === "archive" ? "goal-collection-archive" : "goal-collection-trash";
  const mark = kind === "current" ? "target" : kind === "archive" ? "archive" : "trash";
  const treeToken = kind === "current" ? "data-tree-root" : `data-collection-tree="${kind}"`;
  const tree = items.length ? renderGoalTree(view, selectedId, items, treeToken) : "";
  const filterEmpty = kind === "current"
    ? `<div class="tree-filter-empty" data-tree-filter-empty hidden><p>${uiText("goals.tree-ui.no-goal-matches-current-filters")}</p><button class="mw-btn mw-btn--link" type="button" data-clear-tree-filter>${uiText("goals.tree-ui.clear-all-filters")}</button></div>`
    : "";
  const body = items.length ? `${kind === "current" ? treeColumns() : ""}${tree}${filterEmpty}` : `<p class="mw-collection-empty">${empty}</p>`;
  return `<details class="mw-collection-fold" data-goal-collection-fold="${kind}" data-persist-open="${persist}"${open ? " open data-collection-open" : ""}>
    <summary>
      <span class="mw-collection-caret" aria-hidden="true">${icon("chevron-down")}</span>
      <span class="mw-collection-mark" aria-hidden="true">${icon(mark)}</span>
      <strong>${title}</strong>
      <small>${items.length}</small>
    </summary>
    ${body}
  </details>`;
}

function selectedInCollection(selectedId: string, items: readonly GoalsTreeItem[]): boolean {
  return Boolean(selectedId) && items.some((item) => item.goal.goal_id === selectedId);
}

function selectedOutsideCurrentTree(view: GoalsTreeView, selectedId: string, items: readonly GoalsTreeItem[]): boolean {
  return Boolean(selectedId)
    && !selectedInCollection(selectedId, view.goals)
    && selectedInCollection(selectedId, items);
}

function renderGoalList(view: GoalsTreeView, selectedId: string, archiveView: boolean, trashView: boolean): string {
  const currentOpen = selectedInCollection(selectedId, view.goals) || (!archiveView && !trashView);
  const archiveOpen = archiveView || selectedOutsideCurrentTree(view, selectedId, view.archived_goals);
  const trashOpen = trashView || selectedOutsideCurrentTree(view, selectedId, view.trashed_goals);
  return `${renderCollectionFold(view, selectedId, "current", view.goals, currentOpen)}${renderCollectionFold(view, selectedId, "archive", view.archived_goals, archiveOpen)}${renderCollectionFold(view, selectedId, "trash", view.trashed_goals, trashOpen)}`;
}

function renderTreeChrome(view: GoalsTreeView): string {
  return `<header class="tree-chrome" data-tree-chrome data-directory-list-actions>
    <div class="tree-tools">
      <button class="mw-btn mw-btn--primary tree-create" type="button" data-open-create>${icon("plus")}<span>${uiText("goals.tree-ui.new-goal")}</span></button>
      <div class="tree-filter-control">
        <button class="mw-btn mw-btn--ghost tree-filter-trigger" type="button" data-tree-filter-trigger aria-expanded="false" aria-controls="tree-status-filter" aria-label="${uiText("goals.tree-ui.filter-goals")}" title="${uiText("goals.tree-ui.filter-goals")}">${icon("filter")}<span>${uiText("goals.tree-ui.status")}</span></button>
      </div>
      ${renderTreeStatusFilter(view.goals)}
    </div>
  </header>`;
}

function renderTreeFooter(view: GoalsTreeView, collection: GoalCollectionModel<GoalsTreeItem>): string {
  const { collectionSuffix, collectionNote } = collection;
  return `<footer class="tree-footer" data-tree-footer><span data-tree-filter-count data-tree-suffix="${escapeHtml(collectionSuffix)}">${uiText("goals.tree-ui.count-suffix-goals", { count: view.goals.length, suffix: "" })}</span><small>${collectionNote}</small></footer>`;
}

function renderGoalStageList(view: GoalsTreeView, collection: GoalCollectionModel<GoalsTreeItem>, proposals = ""): string {
  const { selectedId, archiveView, trashView } = collection;
  return `<div class="goal-stage-list" data-goal-stage-list data-tree-scroll tabindex="0" aria-label="${uiText("goals.tree-ui.goal-list")}"><div class="goal-list-view" data-goal-list-view>${archiveView || trashView ? "" : proposals}${renderGoalList(view, selectedId, archiveView, trashView)}</div></div>`;
}

function renderGoalRefreshDirectory(view: GoalsTreeView, collection: GoalCollectionModel<GoalsTreeItem>, proposals = ""): string {
  const { selectedId, archiveView, trashView } = collection;
  return `<div data-refresh-tree-chrome hidden>${renderTreeChrome(view)}</div>
    <div data-tree-scroll>${archiveView || trashView ? "" : proposals}${renderGoalList(view, selectedId, archiveView, trashView)}</div>
    ${renderTreeFooter(view, collection)}`;
}

  return { renderGoalTree, renderTreeChrome, renderGoalRefreshDirectory, renderGoalStageList };
}
/**
 * The list is a table read down its columns: the names stand once, over the rows, so no row has to explain its own cells.
 * Each cell already says what it is to a screen reader (status words, the progress label, the date), so the line is decoration there.
 */
function treeColumns(): string {
  const names = [uiText.text("goals.tree-ui.column-goal"), uiText.text("goals.tree-ui.status"), uiText.text("goals.tree-ui.column-progress"), uiText.text("goals.tree-ui.column-relations"), uiText.text("goals.tree-ui.column-created")];
  return renderListColumns(names, { className: "tree-columns", attrs: { "data-tree-columns": true } });
}
