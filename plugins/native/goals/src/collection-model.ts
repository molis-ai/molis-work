import type { UiPageRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import type { GoalRecord } from "./contract/goals.js";
import type { GoalsTreeItem } from "./tree-ui.js";
import { visibleGoalStatus } from "./tree-ui.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalDocumentCollection } from "./document-routes.js";
import { workStateLabel } from "./goal-state-copy.js";

/** Public deep links. The frame reads changes through the stage data action. */
export const GOALS_PAGE_ROUTES: UiPageRouteDeclaration[] = [
  { route_id: "project-page", path: "/", params: { collection: "current" } },
  { route_id: "archive-page", path: "/archive", params: { collection: "archive" } },
  { route_id: "trash-page", path: "/trash", params: { collection: "trash" } },
  { route_id: "goal-page", path: "/goals/:goal_id", params: { collection: "current" } },
  { route_id: "archive-goal-page", path: "/archive/goals/:goal_id", params: { collection: "archive" } },
  { route_id: "trash-goal-page", path: "/trash/goals/:goal_id", params: { collection: "trash" } },
];

/** Presentation input, not a Goal fact store or an execution permission decision. */
export interface GoalsNavigationItem extends Pick<GoalsTreeItem, "status" | "display_status"> {
  goal: Pick<GoalRecord, "goal_id" | "title" | "decomposition_state"> & Partial<Pick<GoalRecord, "outcome">>;
  status_label: string;
  action_summary: string;
  main_action_label: string;
  event_work?: boolean;
}

export function buildGoalsNavigationItems(
  items: readonly GoalsNavigationItem[],
  childrenOf: (goalId: string) => readonly GoalsNavigationItem[],
  statusIcon: (item: Pick<GoalsTreeItem, "status" | "display_status">) => string,
) {
  return items.map(item => ({
    goal: { goal_id: item.goal.goal_id, title: item.goal.title, ...(item.goal.outcome !== undefined ? { outcome: item.goal.outcome } : {}) },
    status: visibleGoalStatus(item),
    status_label: item.status_label,
    status_meaning: item.action_summary,
    status_icon: statusIcon(item),
    is_waiting_parent: item.display_status === "waiting",
    is_compound_parent: item.goal.decomposition_state === "closed_compound" && !item.event_work,
    children: childrenOf(item.goal.goal_id).map(child => ({
      goal: { goal_id: child.goal.goal_id, title: child.goal.title },
      status: visibleGoalStatus(child),
      status_label: child.status_label,
      status_meaning: child.action_summary,
      next_action: child.main_action_label,
    })),
  }));
}

/** UI-only collection selection and labels; counts are supplied by the authoritative query. */
export interface GoalCollectionItem {
  goal: { goal_id: string; title: string };
}
export interface GoalCollectionView<T extends GoalCollectionItem> {
  goals: T[];
  archived_goals: T[];
  trashed_goals: T[];
  active_goal_id: string | null;
  counts: {
    executing: number; waiting_for_human: number; execution_pending: number;
    execution_blocked: number; invalidated: number;
  };
}
type Translate = (text: string, values?: Record<string, string | number>) => string;

export function goalPageTitle(selected: GoalCollectionItem | undefined, archiveView: boolean, trashView: boolean): string {
  return selected ? uiText.text("goals.collection-model.goal-molis-work", { title: selected.goal.title }) :
    trashView ? uiText.text("goals.collection-model.trash-molis-work") : archiveView ? uiText.text("goals.collection-model.archived-goals-molis-work")
      : uiText.text("goals.collection-model.molis-work");
}

export function goalStagePresentation(item: GoalCollectionItem | undefined, selection: GoalDocumentCollection, goalId?: string) {
  return {
    collection: selection,
    title: goalPageTitle(item, selection === "archive", selection === "trash"),
    open_stage: Boolean(goalId || selection !== "current"),
    ...(goalId && item ? { address_item: { item_id: item.goal.goal_id, title: item.goal.title,
      ...(selection !== "current" ? { view: "work" } : {}) } } : {}),
  };
}

export function buildGoalCollectionModel<T extends GoalCollectionItem>(
  view: GoalCollectionView<T>, requestedGoalId: string | undefined,
  archiveView: boolean, trashView: boolean, _readText: Translate,
) {
  const visibleGoals = trashView ? view.trashed_goals : archiveView ? view.archived_goals : view.goals;
  const collectionView = archiveView || trashView;
  const collectionTitle = trashView ? uiText.text("goals.collection-model.trash") : archiveView ? uiText.text("goals.collection-model.archived") : uiText.text("goals.collection-model.current");
  const collectionSuffix = trashView ? uiText.text("goals.collection-model.trash") : archiveView ? uiText.text("goals.collection-model.archive") : "";
  // Current Goals stay unselected until the user opens one or the Board has a real active Goal. Archive and trash open on their
  // whole list too: a Goal there is selected only when one is asked for.
  const selected =
    visibleGoals.find(item => item.goal.goal_id === requestedGoalId) ??
    (collectionView ? undefined : visibleGoals.find(item => item.goal.goal_id === view.active_goal_id));
  const selectedId = selected?.goal.goal_id ?? "";
  const title = goalPageTitle(selected, archiveView, trashView);
  const phaseSummary = [
    { label: workStateLabel("waiting_for_human"), count: view.counts.waiting_for_human },
    { label: workStateLabel("executing"), count: view.counts.executing },
    { label: workStateLabel("execution_pending"), count: view.counts.execution_pending },
    { label: workStateLabel("execution_blocked"), count: view.counts.execution_blocked },
    { label: workStateLabel("invalidated"), count: view.counts.invalidated },
  ].filter(item => item.count > 0).map(item => `${item.label} ${item.count}`).join(" · ");
  const footerStatus = phaseSummary || uiText.text("goals.collection-model.no-goal-progress");
  const collectionNote = trashView ? uiText.text("goals.collection-model.recoverable-history-relation-handling-stay") : archiveView ? uiText.text("goals.collection-model.can-be-restored-any-time") : footerStatus;
  return { visibleGoals, selected, selectedId, title, collectionView, collectionTitle, collectionSuffix,
    collectionNote, archiveView, trashView };
}

export type GoalCollectionModel<T extends GoalCollectionItem = GoalCollectionItem> = ReturnType<typeof buildGoalCollectionModel<T>>;
