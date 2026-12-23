import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TreeErrorCode } from "./goal-tree-submission.js";

/** Goals' own code for a Goal this project does not have: a read that answers it says the record is gone, a bare 404 (a route) does not. */
export const GOAL_NOT_FOUND = "goals.not_found" satisfies TreeErrorCode;

export type GoalDocumentCollection = "current" | "archive" | "trash";

export interface GoalsRouteError { status: 400 | 404; error: string; code?: typeof GOAL_NOT_FOUND }

export interface GoalsPageRoute { collection: GoalDocumentCollection; goal_id?: string }
export interface GoalsPageCollections<TItem extends { goal: { goal_id: string } } = { goal: { goal_id: string } }> {
  goals: readonly TItem[];
  archived_goals: readonly TItem[];
  trashed_goals: readonly TItem[];
}

export interface GoalsFragmentItem {
  goal: { goal_id: string; archived_at: string | null; trashed_at: string | null };
}
export function goalsReadCollection<TItem extends { goal: { goal_id: string } }>(
  view: GoalsPageCollections<TItem>, collection: GoalDocumentCollection,
): readonly TItem[] {
  return collection === "trash" ? view.trashed_goals : collection === "archive" ? view.archived_goals : view.goals;
}
export function findGoalsFragmentItem<TItem extends GoalsFragmentItem>(
  view: GoalsPageCollections<TItem>, goalId: string, collection: GoalDocumentCollection,
): TItem | null {
  const item = goalsReadCollection(view, collection).find(candidate => candidate.goal.goal_id === goalId);
  return item ?? null;
}

/** Keep a direct Goal URL readable after archive/trash; this is presentation selection, not authority. */
export function resolveGoalsPageCollection(route: GoalsPageRoute, view: GoalsPageCollections): { route: GoalsPageRoute } | GoalsRouteError {
  const goalId = route.goal_id;
  const requestedArchived = goalId ? view.archived_goals.some(item => item.goal.goal_id === goalId) : false;
  const requestedTrashed = goalId ? view.trashed_goals.some(item => item.goal.goal_id === goalId) : false;
  const trashView = route.collection === "trash" || requestedTrashed;
  const archiveView = !trashView && (route.collection === "archive" || requestedArchived);
  const collection = trashView ? view.trashed_goals : archiveView ? view.archived_goals : view.goals;
  if (goalId && !collection.some(item => item.goal.goal_id === goalId)) {
    return { status: 404, error: t.text("goals.error.not-found") };
  }
  return { route: { ...route, collection: trashView ? "trash" : archiveView ? "archive" : "current" } };
}
