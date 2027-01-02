import { type GoalDisplayStatus, type GoalsTreeItem, type GoalsTreeView } from "./view-models.js";

export function compareGoal(left: GoalMomentumGoalInput, right: GoalMomentumGoalInput): number {
  return left.title.localeCompare(right.title) || left.goal_id.localeCompare(right.goal_id);
}

export function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

export function insertSorted(queue: string[], value: string, byId: ReadonlyMap<string, GoalMomentumGoalInput>): void {
  queue.push(value);
  queue.sort((left, right) => compareGoal(byId.get(left)!, byId.get(right)!));
}

export function assignDependencyRows(
  membersByLevel: Map<number, GoalMomentumGoalInput[]>,
  providers: ReadonlyMap<string, readonly string[]>,
  consumers: ReadonlyMap<string, readonly string[]>,
): Map<string, number> {
  const levels = [...membersByLevel.keys()].sort((left, right) => left - right);
  const rowCount = Math.max(1, ...[...membersByLevel.values()].map((members) => members.length));
  const rowByGoal = new Map<string, number>();
  for (const members of membersByLevel.values()) {
    const denominator = Math.max(1, members.length - 1);
    members.forEach((member, index) => {
      rowByGoal.set(
        member.goal_id,
        members.length === 1 ? 0 : Math.round(index / denominator * (rowCount - 1)),
      );
    });
  }
  if (levels.length < 2 || rowCount < 2) return rowByGoal;
  const memberIds = new Set(
    [...membersByLevel.values()].flatMap((members) => members.map((member) => member.goal_id)),
  );

  const nearestUniqueRows = (
    members: readonly GoalMomentumGoalInput[],
    targetFor: (goalId: string) => number,
  ): Map<string, number> => {
    const ordered = [...members].sort((left, right) =>
      targetFor(left.goal_id) - targetFor(right.goal_id) || compareGoal(left, right)
    );
    const memberCount = ordered.length;
    const costs: number[][] = Array.from({ length: memberCount }, () =>
      Array.from({ length: rowCount }, () => Number.POSITIVE_INFINITY)
    );
    const previous: number[][] = Array.from({ length: memberCount }, () =>
      Array.from({ length: rowCount }, () => -1)
    );
    for (let row = 0; row <= rowCount - memberCount; row += 1) {
      costs[0]![row] = Math.abs(row - targetFor(ordered[0]!.goal_id));
    }
    for (let index = 1; index < memberCount; index += 1) {
      let bestCost = Number.POSITIVE_INFINITY;
      let bestRow = -1;
      for (let row = index; row < rowCount; row += 1) {
        const candidateRow = row - 1;
        const candidateCost = costs[index - 1]![candidateRow]!;
        if (candidateCost < bestCost) {
          bestCost = candidateCost;
          bestRow = candidateRow;
        }
        if (row > rowCount - (memberCount - index)) continue;
        costs[index]![row] = bestCost + Math.abs(row - targetFor(ordered[index]!.goal_id));
        previous[index]![row] = bestRow;
      }
    }
    let finalRow = 0;
    let finalCost = Number.POSITIVE_INFINITY;
    for (let row = memberCount - 1; row < rowCount; row += 1) {
      if (costs[memberCount - 1]![row]! < finalCost) {
        finalCost = costs[memberCount - 1]![row]!;
        finalRow = row;
      }
    }
    const assigned = new Map<string, number>();
    for (let index = memberCount - 1; index >= 0; index -= 1) {
      assigned.set(ordered[index]!.goal_id, finalRow);
      finalRow = previous[index]![finalRow] ?? -1;
    }
    return assigned;
  };

  const reorder = (
    level: number,
    neighbors: ReadonlyMap<string, readonly string[]>,
  ) => {
    const members = membersByLevel.get(level);
    if (!members?.length) return;
    const barycenter = (goalId: string): number => {
      const positions = (neighbors.get(goalId) ?? [])
        .filter((neighborId) => memberIds.has(neighborId))
        .map((neighborId) => rowByGoal.get(neighborId))
        .filter((value): value is number => value !== undefined);
      if (!positions.length) return rowByGoal.get(goalId) ?? 0;
      return positions.reduce((sum, value) => sum + value, 0) / positions.length;
    };
    for (const [goalId, row] of nearestUniqueRows(members, barycenter)) rowByGoal.set(goalId, row);
  };

  // Alternating provider and consumer sweeps share one absolute row grid across
  // every level. Sparse levels keep intentional slots instead of being packed
  // back to row zero, so the row coordinate used by a node also describes the
  // dependency lines that enter and leave it.
  for (let pass = 0; pass < 6; pass += 1) {
    levels.slice(1).forEach((level) => reorder(level, providers));
    [...levels].reverse().slice(1).forEach((level) => reorder(level, consumers));
  }
  return rowByGoal;
}

export interface GoalMomentumEventInput {
  type: string;
  at: string;
  /** Journal payload; completion is read from it, so a closure that did not apply is not counted. */
  payload?: unknown;
}

export interface GoalMomentumGoalInput {
  goal_id: string;
  title: string;
  status: string;
  work_state: string;
  display_status: GoalDisplayStatus;
  priority: number;
  created_at: string;
  updated_at: string;
  completed: boolean;
  reasons: Array<{ code: string }>;
  events: GoalMomentumEventInput[];
}

export interface GoalMomentumRelationInput {
  relation_id: string;
  from_goal_id: string;
  to_goal_id: string;
  type: string;
  state: string;
  reason: string;
}

export interface GoalMomentumEdge {
  relation_id: string;
  provider_goal_id: string;
  consumer_goal_id: string;
  reason: string;
}

export interface GoalMomentumNode extends GoalMomentumGoalInput {
  level: number;
  row: number;
  group_id: string;
  provider_goal_ids: string[];
  consumer_goal_ids: string[];
  blocked: boolean;
}

export interface GoalMomentumGroup {
  group_id: string;
  title: string;
  root_goal_id: string | null;
  goal_count: number;
  level_start: number;
  level_end: number;
  row_start: number;
  row_end: number;
}

export interface GoalMomentumIntegrity {
  dangling_relation_ids: string[];
  dependency_cycle_goal_ids: string[];
  multi_parent_goal_ids: string[];
  part_of_cycle_goal_ids: string[];
}

export interface GoalMomentumGraph {
  selected_goal_id: string;
  level_count: number;
  grid_rows: number;
  nodes: GoalMomentumNode[];
  edges: GoalMomentumEdge[];
  groups: GoalMomentumGroup[];
  integrity: GoalMomentumIntegrity;
}

export interface GoalsMomentumItem extends GoalsTreeItem {
  goal: GoalsTreeItem["goal"] & { updated_at: string; outcome?: string; decomposition_state?: string };
  work_state?: string;
  event_work?: boolean;
  reasons?: Array<{ code: string; severity: string; message: string }>;
  events: Array<{ type: string; at: string; payload?: unknown }>;
}
export type GoalsMomentumBoardView = GoalsTreeView<GoalsMomentumItem>;
export interface GoalsMomentumUiPrimitives {
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  currentLocale(): string;
  icon(name: "info" | "arrow" | "risk" | "workflow" | "maximize" | "frame"): string;
  renderVisibleGoalStatus(item: Pick<GoalsMomentumItem, "status" | "display_status">): string;
}

// Read-only presentation: canvas layout never authorizes Claim/Run or updates facts.
export function buildGoalMomentumGraph(
  goals: readonly GoalMomentumGoalInput[],
  relations: readonly GoalMomentumRelationInput[],
  selectedGoalId?: string,
  standaloneTitle = "",
): GoalMomentumGraph {
  const orderedGoals = [...goals].sort(compareGoal);
  const byId = new Map(orderedGoals.map((goal) => [goal.goal_id, goal]));
  const goalIds = new Set(byId.keys());
  const selectedGoalIdResolved = goalIds.has(selectedGoalId ?? "")
    ? selectedGoalId!
    : orderedGoals[0]?.goal_id ?? "";
  const activeRelations = relations
    .filter((relation) => relation.state === "active")
    .sort((left, right) =>
      left.type.localeCompare(right.type) ||
      left.from_goal_id.localeCompare(right.from_goal_id) ||
      left.to_goal_id.localeCompare(right.to_goal_id) ||
      left.relation_id.localeCompare(right.relation_id)
    );
  const relevantRelations = activeRelations.filter((relation) =>
    relation.type === "depends_on" || relation.type === "part_of"
  );
  const danglingRelationIds = relevantRelations
    .filter((relation) => !goalIds.has(relation.from_goal_id) || !goalIds.has(relation.to_goal_id))
    .map((relation) => relation.relation_id);
  const validRelations = relevantRelations.filter((relation) =>
    goalIds.has(relation.from_goal_id) && goalIds.has(relation.to_goal_id)
  );

  const dependencyEdges: GoalMomentumEdge[] = validRelations
    .filter((relation) => relation.type === "depends_on")
    .map((relation) => ({
      relation_id: relation.relation_id,
      provider_goal_id: relation.to_goal_id,
      consumer_goal_id: relation.from_goal_id,
      reason: relation.reason,
    }))
    .sort((left, right) =>
      left.provider_goal_id.localeCompare(right.provider_goal_id) ||
      left.consumer_goal_id.localeCompare(right.consumer_goal_id) ||
      left.relation_id.localeCompare(right.relation_id)
    );
  const providers = new Map<string, string[]>();
  const consumers = new Map<string, string[]>();
  for (const goalId of goalIds) {
    providers.set(goalId, []);
    consumers.set(goalId, []);
  }
  for (const edge of dependencyEdges) {
    providers.set(edge.consumer_goal_id, uniqueSorted([...(providers.get(edge.consumer_goal_id) ?? []), edge.provider_goal_id]));
    consumers.set(edge.provider_goal_id, uniqueSorted([...(consumers.get(edge.provider_goal_id) ?? []), edge.consumer_goal_id]));
  }

  const indegree = new Map([...goalIds].map((goalId) => [goalId, providers.get(goalId)?.length ?? 0]));
  const levels = new Map([...goalIds].map((goalId) => [goalId, 0]));
  const queue = orderedGoals.filter((goal) => indegree.get(goal.goal_id) === 0).map((goal) => goal.goal_id);
  const processed = new Set<string>();
  while (queue.length) {
    const providerId = queue.shift()!;
    processed.add(providerId);
    for (const consumerId of consumers.get(providerId) ?? []) {
      levels.set(consumerId, Math.max(levels.get(consumerId) ?? 0, (levels.get(providerId) ?? 0) + 1));
      const remaining = (indegree.get(consumerId) ?? 0) - 1;
      indegree.set(consumerId, remaining);
      if (remaining === 0) insertSorted(queue, consumerId, byId);
    }
  }
  const cycleGoalIds = orderedGoals.filter((goal) => !processed.has(goal.goal_id)).map((goal) => goal.goal_id);
  if (cycleGoalIds.length) {
    const fallbackLevel = Math.max(0, ...levels.values()) + (processed.size ? 1 : 0);
    for (const goalId of cycleGoalIds) levels.set(goalId, fallbackLevel);
  }

  const parentCandidates = new Map<string, string[]>();
  for (const relation of validRelations) {
    if (relation.type !== "part_of") continue;
    parentCandidates.set(
      relation.from_goal_id,
      uniqueSorted([...(parentCandidates.get(relation.from_goal_id) ?? []), relation.to_goal_id]),
    );
  }
  const multiParentGoalIds = [...parentCandidates]
    .filter(([, candidates]) => candidates.length > 1)
    .map(([goalId]) => goalId)
    .sort();
  const parent = new Map([...parentCandidates].map(([goalId, candidates]) => [goalId, candidates[0]!]));
  const parentGoalIds = new Set(parent.values());
  const partOfCycleGoalIds = new Set<string>();
  const groupRootFor = (goalId: string): string | null => {
    let current = goalId;
    const path: string[] = [];
    while (parent.has(current)) {
      if (path.includes(current)) {
        path.slice(path.indexOf(current)).forEach((id) => partOfCycleGoalIds.add(id));
        return [...path.slice(path.indexOf(current))].sort()[0] ?? current;
      }
      path.push(current);
      current = parent.get(current)!;
    }
    if (current !== goalId || parentGoalIds.has(goalId)) return current;
    return null;
  };
  const groupIdByGoal = new Map<string, string>();
  for (const goal of orderedGoals) groupIdByGoal.set(goal.goal_id, groupRootFor(goal.goal_id) ?? "__standalone__");
  const groupedGoals = new Map<string, GoalMomentumGoalInput[]>();
  for (const goal of orderedGoals) {
    const groupId = groupIdByGoal.get(goal.goal_id)!;
    groupedGoals.set(groupId, [...(groupedGoals.get(groupId) ?? []), goal]);
  }
  const orderedGroupIds = [...groupedGoals.keys()].sort((left, right) => {
    if (left === "__standalone__") return -1;
    if (right === "__standalone__") return 1;
    return compareGoal(byId.get(left)!, byId.get(right)!);
  });

  const rowByGoal = new Map<string, number>();
  const groups: GoalMomentumGroup[] = [];
  let rowCursor = 1;
  for (const groupId of orderedGroupIds) {
    const members = groupedGoals.get(groupId) ?? [];
    const membersByLevel = new Map<number, GoalMomentumGoalInput[]>();
    for (const member of members) {
      const level = levels.get(member.goal_id) ?? 0;
      membersByLevel.set(level, [...(membersByLevel.get(level) ?? []), member]);
    }
    for (const levelMembers of membersByLevel.values()) levelMembers.sort(compareGoal);
    const rowCount = Math.max(1, ...[...membersByLevel.values()].map((levelMembers) => levelMembers.length));
    const alignedRows = assignDependencyRows(membersByLevel, providers, consumers);
    for (const member of members) {
      rowByGoal.set(member.goal_id, rowCursor + (alignedRows.get(member.goal_id) ?? 0));
    }
    const memberLevels = members.map((member) => levels.get(member.goal_id) ?? 0);
    groups.push({
      group_id: groupId,
      title: groupId === "__standalone__" ? standaloneTitle : byId.get(groupId)?.title ?? groupId,
      root_goal_id: groupId === "__standalone__" ? null : groupId,
      goal_count: members.length,
      level_start: memberLevels.length ? Math.min(...memberLevels) : 0,
      level_end: Math.max(0, ...memberLevels),
      row_start: rowCursor,
      row_end: rowCursor + rowCount - 1,
    });
    rowCursor += rowCount + 1;
  }

  const nodes = orderedGoals.map((goal): GoalMomentumNode => ({
    ...goal,
    level: levels.get(goal.goal_id) ?? 0,
    row: rowByGoal.get(goal.goal_id) ?? 1,
    group_id: groupIdByGoal.get(goal.goal_id) ?? "__standalone__",
    provider_goal_ids: providers.get(goal.goal_id) ?? [],
    consumer_goal_ids: consumers.get(goal.goal_id) ?? [],
    blocked: goal.display_status === "blocked",
  }));
  return {
    selected_goal_id: selectedGoalIdResolved,
    level_count: Math.max(0, ...levels.values()) + (orderedGoals.length ? 1 : 0),
    grid_rows: Math.max(0, rowCursor - 1),
    nodes,
    edges: dependencyEdges,
    groups,
    integrity: {
      dangling_relation_ids: danglingRelationIds,
      dependency_cycle_goal_ids: cycleGoalIds,
      multi_parent_goal_ids: multiParentGoalIds,
      part_of_cycle_goal_ids: [...partOfCycleGoalIds].sort(),
    },
  };
}

/** The facts momentum reads from one Goal of the document collection. */
export function goalMomentumInput(item: GoalsMomentumItem): GoalMomentumGoalInput {
  return {
    goal_id: item.goal.goal_id,
    title: item.goal.title,
    status: item.status,
    work_state: item.work_state ?? item.status,
    display_status: item.display_status,
    priority: item.goal.priority,
    created_at: item.goal.created_at,
    updated_at: item.goal.updated_at,
    completed: item.goal.fulfillment_state === "satisfied" || item.status === "archived" || item.work_state === "archived",
    reasons: (item.reasons ?? []).map((reason) => ({ code: reason.code })),
    events: item.events.map((event) => ({ type: event.type, at: event.at, payload: event.payload })),
  };
}
