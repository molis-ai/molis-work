import { format as uiFormat, t as uiText, presentationOwnerHue, renderListColumns, renderPresentationForm } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalObject } from "./goal-state-copy.js";
import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import type { GoalCollectionModel } from "./collection-model.js";
import {
  GOAL_TREE_STATUS_ORDER, activeOutgoingDependsOn, displayedPassedCriterionIds, findGoalTreeItem, findGoalView,
  firstBlockedDescendant, goalTreeCreatedLabel, goalTreeCreatedParts, goalTreeCreatorHue, goalTreeCreatorInitial,
  goalTreeReferenceLabel, goalTreeReferenceLabels, goalWorkSatisfied, isBlockedWorkStatus, partOfChildViews,
  sortGoalTreeItems, treeDependencySearchText, unsatisfiedOutgoingDependencies, visibleGoalStatus, walkGoalTree,
  type GoalDisplayStatus, type GoalPresentationState, type GoalVisibleStatus, type GoalsTreeItem,
  type GoalsTreeUiPrimitives, type GoalsTreeView,
} from "./view-models.js";

export {
  GOAL_TREE_STATUS_ORDER, activeOutgoingDependsOn, displayedPassedCriterionIds, findGoalTreeItem,
  firstBlockedDescendant, goalTreeCreatedLabel, goalTreeCreatedParts, goalTreeCreatorHue, goalTreeCreatorInitial,
  goalTreeReferenceLabel, goalTreeReferenceLabels, goalWorkSatisfied, isBlockedWorkStatus, partOfChildViews,
  sortGoalTreeItems, treeDependencySearchText, unsatisfiedOutgoingDependencies, visibleGoalStatus, walkGoalTree,
  type GoalDisplayStatus, type GoalPresentationState, type GoalVisibleStatus, type GoalsTreeItem,
  type GoalsTreeUiPrimitives, type GoalsTreeView,
};

/** Counts come from the same acceptance reading as the open Goal. No reading means no ratio. */
export function renderRequirementCount(item: GoalsTreeItem): string {
  const counts = item.requirement_counts;
  if (!counts?.total) return "";
  const label = uiText("goals.reading.met", { done: counts.satisfied, total: counts.total });
  return `<span class="goal-met mw-num" title="${label}" aria-label="${label}">${counts.satisfied} / ${counts.total}</span>`;
}

const treeObject = { ...goalObject, owner: GOALS_PLUGIN_ID, owner_prefix: GOALS_TEXT_PREFIX };
const treeHue = presentationOwnerHue(GOALS_PLUGIN_ID);

export interface GoalListContent { proposals?: string; empty?: string }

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
  const tally = renderRequirementCount(item);
  if (tally) return `<span class="tree-progress">${tally}</span>`;
  if (item.presentation_status && !children.length) return '<span class="tree-progress is-empty"></span>';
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
  const treeOwner = { name: uiText.text("goals.directory.name"), icon: "target", hue: treeHue } as const;
  walkGoalTree(items, view.snapshot.relations, (item, depth, nodeChildren) => {
    const hasChildren = nodeChildren.length > 0;
    const searchValue = `${item.goal.goal_id} ${item.goal.title} ${item.action_summary ?? ""} ${treeDependencySearchText(item, view)}`.toLowerCase();
    const selected = item.goal.goal_id === selectedGoalId;
    // Done, called-off, archived and trashed Goals step back (decision 63); their row still opens and keeps its status colour.
    const dimmed = ["completed", "cancelled", "archived", "trashed"].includes(visibleGoalStatus(item)) ? " data-dimmed" : "";
    const date = item.goal.updated_at || item.goal.created_at;
    const createdLabel = date ? uiFormat.date(date, item.goal.updated_at ? "month-day-time" : "month-day") : "";
    const creatorId = item.created_by?.trim() || item.goal.accepted_by?.trim() || "";
    const creatorInitial = creatorId ? goalTreeCreatorInitial(creatorId) : "";
    const avatar = creatorId
      ? `<span class="tree-avatar" title="${escapeHtml(creatorId)}" aria-label="${uiText("goals.tree-ui.creator")} ${escapeHtml(creatorId)}" style="--tree-avatar-hue:${goalTreeCreatorHue(creatorId)}">${escapeHtml(creatorInitial)}</span>`
      : `<span class="tree-avatar is-unknown" aria-hidden="true"></span>`;
    const created = createdLabel
      ? `<time class="tree-created" datetime="${escapeHtml(date)}" title="${escapeHtml(date)}">${createdLabel}</time>`
      : `<time class="tree-created is-empty" aria-hidden="true"></time>`;
    const title = escapeHtml(item.goal.title);
    const chip = item.presentation_status && renderPresentationForm(treeObject, "chip", { locale: primitives.presentationLocale?.() ?? null,
      ownerDisplay: treeOwner,
      read: { state: "ok", values: { title: item.goal.title, status: item.presentation_status } } });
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
            ${chip ? `<div class="tree-presentation-name" title="${title}"><div aria-hidden="true">${chip}</div>${item.action_summary && item.action_summary !== item.goal.title ? `<span class="goal-row-summary" title="${escapeHtml(item.action_summary)}">${escapeHtml(item.action_summary)}</span>` : ""}${choose(`<strong class="mw-sr-only">${title}</strong>`)}</div>`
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
  emptyMessage?: string,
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
  const body = items.length ? `${kind === "current" ? treeColumns() : ""}${tree}${filterEmpty}`
    : emptyMessage ? `<div class="goal-collection-empty">${emptyMessage}</div>`
    : `<p class="mw-collection-empty">${empty}</p>`;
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

function renderGoalList(view: GoalsTreeView, collection: GoalCollectionModel<GoalsTreeItem>, content: GoalListContent): string {
  const { selectedId, archiveView, trashView } = collection;
  const currentOpen = selectedInCollection(selectedId, view.goals) || (!archiveView && !trashView);
  const archiveOpen = archiveView || selectedOutsideCurrentTree(view, selectedId, view.archived_goals);
  const trashOpen = trashView || selectedOutsideCurrentTree(view, selectedId, view.trashed_goals);
  return [
    content.proposals ?? "",
    renderCollectionFold(view, selectedId, "current", view.goals, currentOpen),
    renderCollectionFold(view, selectedId, "archive", view.archived_goals, archiveOpen, archiveView ? content.empty : undefined),
    renderCollectionFold(view, selectedId, "trash", view.trashed_goals, trashOpen, trashView ? content.empty : undefined),
  ].join("");
}

function renderTreeChrome(view: GoalsTreeView): string {
  return `<header class="tree-chrome" data-tree-chrome data-directory-list-actions>
    <div class="tree-tools">
      <div class="tree-filter-control">
        <button class="mw-btn mw-btn--ghost tree-filter-trigger" type="button" data-tree-filter-trigger aria-expanded="false" aria-controls="tree-status-filter" aria-label="${uiText("goals.tree-ui.filter-goals")}" title="${uiText("goals.tree-ui.filter-goals")}">${icon("filter")}<span>${uiText("goals.reading.filter")}</span></button>
      </div>
      ${renderTreeStatusFilter(view.goals)}
    </div>
  </header>`;
}

function renderTreeFooter(collection: GoalCollectionModel<GoalsTreeItem>): string {
  const { collectionSuffix, collectionNote, visibleGoals } = collection;
  return `<footer class="tree-footer" data-tree-footer><span data-tree-filter-count data-tree-suffix="${escapeHtml(collectionSuffix)}">${uiText("goals.tree-ui.count-suffix-goals", { count: visibleGoals.length, suffix: collectionSuffix ? collectionSuffix + " " : "" })}</span><small>${collectionNote}</small></footer>`;
}

function renderGoalStageList(view: GoalsTreeView, collection: GoalCollectionModel<GoalsTreeItem>, content: GoalListContent = {}): string {
  return `<div class="goal-stage-list" data-goal-stage-list data-tree-scroll tabindex="0" aria-label="${uiText("goals.tree-ui.goal-list")}"><div class="goal-list-view" data-goal-list-view>${renderGoalList(view, collection, content)}</div></div>`;
}

function renderGoalRefreshDirectory(view: GoalsTreeView, collection: GoalCollectionModel<GoalsTreeItem>, content: GoalListContent = {}): string {
  return `<div data-refresh-tree-chrome hidden>${renderTreeChrome(view)}</div>
    <div data-tree-scroll>${renderGoalList(view, collection, content)}</div>
    ${renderTreeFooter(collection)}`;
}

  return { renderGoalTree, renderTreeChrome, renderGoalRefreshDirectory, renderGoalStageList };
}
/**
 * The list is a table read down its columns: the names stand once, over the rows, so no row has to explain its own cells.
 * Each cell already says what it is to a screen reader (status words, the progress label, the date), so the line is decoration there.
 */
function treeColumns(): string {
  const names = [uiText.text("goals.tree-ui.column-goal"), uiText.text("goals.tree-ui.status"), uiText.text("goals.tree-ui.column-progress"), uiText.text("goals.tree-ui.column-relations"), uiText.text("goals.document-ui.last-updated")];
  return renderListColumns(names, { className: "tree-columns", attrs: { "data-tree-columns": true } });
}
