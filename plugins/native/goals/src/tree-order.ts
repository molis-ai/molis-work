import type { GoalRelationRecord } from "./contract/goals.js";
import type { GoalsTreeItem } from "./tree-ui-model.js";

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
