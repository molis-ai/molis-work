import { GOALS_PRESENTATION_STATES, type GoalsInputBinding } from "./document-view.js";
import type { GoalPresentationState } from "./tree-order.js";
import type { GoalsDocumentReadPorts } from "./document-read-ports.js";
import { createGoalDocumentIndex } from "./document-index.js";
import { projectGoalDocument } from "./document-projection.js";
import type { BoardSnapshot } from "./goal-entry-contract.js";
import type { CaptureGoalPresentationStatus } from "./presentation.js";
import { collectAncestorGoalIds } from "./module/repository.js";
import { resolveGoalPolicy } from "./module/query.js";

/**
 * Which list each of the project's Goals is in, read from the snapshot and the trash before any Goal is projected: the collection
 * projects from it, and a stage read selects from it first.
 */
export function readGoalsMembership(ports: GoalsDocumentReadPorts, projectId: string) {
  const snapshot = ports.snapshot(projectId);
  // Trash is intentionally absent from both the ordinary Tree and the
  // completed-only archive. The dedicated trash view selects it through the
  // shared coordinator read service instead of leaking it into normal work.
  const trashedGoalIds = new Set(
    ports.goals.listTrashedGoals(projectId).map((goal) => goal.goal_id),
  );
  return { snapshot, trashedGoalIds, ...placeGoals(snapshot.goals.map((goal) => ({ goal })), snapshot, trashedGoalIds) };
}

export type GoalsMembership = ReturnType<typeof readGoalsMembership>;

function placeGoals<T extends { goal: BoardSnapshot["goals"][number] }>(allGoals: readonly T[], snapshot: BoardSnapshot, trashedGoalIds: ReadonlySet<string>) {
  const goals = allGoals.filter((item) => !item.goal.archived_at && !item.goal.trashed_at);
  const archivedGoals = allGoals.filter((item) => Boolean(item.goal.archived_at) && !item.goal.trashed_at);
  const trashedGoals = allGoals.filter((item) => trashedGoalIds.has(item.goal.goal_id));
  const activeGoalId = goals.some((item) => item.goal.goal_id === snapshot.board.active_goal_id)
    ? snapshot.board.active_goal_id
    : null;
  return { active_goal_id: activeGoalId, goals, archived_goals: archivedGoals, trashed_goals: trashedGoals };
}

export function buildGoalsDocumentCollection(ports: GoalsDocumentReadPorts, projectId: string, membership = readGoalsMembership(ports, projectId),
  capturePresentation?: CaptureGoalPresentationStatus) {
  const { snapshot } = membership;
  const inputBindings = ports.inputs.list()
    .map(({ project_id: _projectId, ...binding }): GoalsInputBinding => binding);
  const events = ports.events(projectId);
  const index = createGoalDocumentIndex(snapshot, inputBindings, events, ports.goals.listWorkEventGoalLinks());
  const batchStates = ports.batchReader?.readCollectionStates(projectId, snapshot.goals.map(goal => goal.goal_id));
  const policyBindings = ports.listActivePolicyBindings?.(projectId);
  const activePartOf = policyBindings
    ? snapshot.relations.filter((relation) => relation.state === "active" && relation.type === "part_of")
    : null;
  const allGoals = snapshot.goals.map(goal => {
    const resolvedPolicy = policyBindings && activePartOf
      ? (() => {
          const ancestors = collectAncestorGoalIds(activePartOf, goal.goal_id);
          return resolveGoalPolicy(policyBindings.filter((binding) =>
            binding.goal_id == null
            || binding.goal_id === goal.goal_id
            || (binding.scope === "ancestor_minimum" && ancestors.has(binding.goal_id))
          ));
        })()
      : undefined;
    return projectGoalDocument(goal, {
      projectId, snapshot, ports, index, capturePresentation,
      batchState: batchStates?.get(goal.goal_id),
      resolvedPolicy,
    });
  });
  const { active_goal_id, goals, archived_goals, trashed_goals } = placeGoals(allGoals, snapshot, membership.trashedGoalIds);
  const counts = Object.fromEntries(GOALS_PRESENTATION_STATES.map((status) => [status, 0])) as Record<GoalPresentationState, number>;
  for (const goal of goals) counts[goal.status]++;
  return {
    snapshot, active_goal_id,
    goals, archived_goals, trashed_goals,
    counts, input_bindings: inputBindings, events,
  };
}

export type GoalsDocumentCollectionView = ReturnType<typeof buildGoalsDocumentCollection>;

/**
 * What a project reads as when it has no Goals (the agreement that keeps Goals in every project was taken back, RAC-400): no board
 * activity, no Goals, nothing to count. The Host draws the project's page from it rather than refusing the page.
 */
export function emptyGoalsDocumentCollection(projectId: string): GoalsDocumentCollectionView {
  const at = new Date(0).toISOString();
  return {
    snapshot: { cursor: 0, board: { project_id: projectId, active_goal_id: null, created_at: at, updated_at: at }, goals: [], relations: [],
      goal_tree_proposals: [] },
    active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [],
    counts: Object.fromEntries(GOALS_PRESENTATION_STATES.map(status => [status, 0])) as Record<GoalPresentationState, number>,
    input_bindings: [], events: [],
  };
}
