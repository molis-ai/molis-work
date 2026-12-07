import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalPolicy, GoalRecord } from "./contract/goals.js";
import type { BoardSnapshot } from "./goal-entry-contract.js";
import type { GoalsDocumentView } from "./document-view.js";
import type { GoalDisplayStatus, GoalPresentationState } from "./tree-order.js";
import type { GoalsDocumentReadPorts } from "./document-read-ports.js";
import type { createGoalDocumentIndex } from "./document-index.js";
import { eventDirectoryPresentation, eventDirectoryPresentationFromBatch } from "./event-document-model.js";
import { goalPresentationStatus, type CaptureGoalPresentationStatus } from "./presentation.js";
import type { GoalCollectionStateRow } from "./module/presentation-read.js";

function archiveOrTrashPresentation(goal: Pick<GoalRecord, "trashed_at" | "archived_at">): {
  status: GoalPresentationState;
  display_status: GoalDisplayStatus;
  status_label: string;
  main_action_label: string;
  action_summary: string;
} | null {
  if (goal.trashed_at) {
    return {
      status: "trashed",
      display_status: "blocked",
      status_label: uiText.text("goals.document-projection.trash"),
      main_action_label: uiText.text("goals.document-projection.restore"),
      action_summary: uiText.text("goals.document-projection.this-goal-is-in-the-trash-its"),
    };
  }
  if (goal.archived_at) {
    return {
      status: "archived",
      display_status: "completed",
      status_label: uiText.text("goals.document-projection.archived"),
      main_action_label: uiText.text("goals.document-projection.view-history"),
      action_summary: uiText.text("goals.document-projection.this-goal-is-archived-and-no-longer"),
    };
  }
  return null;
}

export function projectGoalDocument(goal: GoalRecord, input: {
  projectId: string; snapshot: BoardSnapshot; ports: GoalsDocumentReadPorts;
  index: ReturnType<typeof createGoalDocumentIndex>;
  capturePresentation?: CaptureGoalPresentationStatus;
  batchState?: GoalCollectionStateRow;
  resolvedPolicy?: GoalPolicy;
}): GoalsDocumentView {
  const { projectId, ports } = input;
  const {
    inputBindingsByGoal, eventsByObject, workEventsByGoal, relationsByGoal,
    goalTreeProposalsByGoal,
  } = input.index;
  let eventOwned: boolean;
  let createdBy: string | null;
  let directoryPresentation: ReturnType<typeof eventDirectoryPresentation>;
  if (input.batchState) {
    const batch = input.batchState;
    if (!goal.archived_at && !goal.trashed_at) {
      input.capturePresentation?.(goal.goal_id, batch.pending_decision_question !== null ? "pending_decision" : batch.work_status);
    }
    eventOwned = batch.has_owner;
    createdBy = batch.has_owner ? (batch.owner_adopted_by ?? goal.accepted_by) : goal.accepted_by;
    directoryPresentation = eventDirectoryPresentationFromBatch(batch, goal);
  } else {
    const event = ports.eventWork.readState(projectId, goal.goal_id);
    if (!goal.archived_at && !goal.trashed_at) input.capturePresentation?.(goal.goal_id, goalPresentationStatus(event));
    eventOwned = Boolean(event.owner);
    createdBy = event.owner?.adopted_by ?? goal.accepted_by;
    directoryPresentation = eventDirectoryPresentation(event, goal);
  }
  const current = archiveOrTrashPresentation(goal)
    ?? directoryPresentation
    ?? {
      status: "execution_pending" as const,
      display_status: "continue" as const,
      status_label: uiText.text("goals.document-projection.history"),
      main_action_label: uiText.text("goals.document-projection.read-history"),
      action_summary: uiText.text("goals.document-projection.this-goal-has-no-current-event-context"),
    };
  const resolvedPolicy = input.resolvedPolicy ?? ports.goals.getResolvedGoalPolicy({
    project_id: projectId,
    goal_id: goal.goal_id,
  });
  const relations = relationsByGoal.get(goal.goal_id) ?? [];
  const goalTreeProposals = goalTreeProposalsByGoal.get(goal.goal_id) ?? [];
  const goalTreeProposalIds = goalTreeProposals.map((item) => item.proposal_id);
  const goalTreeProposalItemIds = goalTreeProposals.flatMap((item) => item.items.map((child) => child.item_id));
  const relatedObjectIds = new Set<string>([
    goal.goal_id,
    ...relations.map((item) => item.relation_id),
    ...goalTreeProposalIds,
    ...goalTreeProposalItemIds,
  ]);
  const goalEvents = [
    ...[...relatedObjectIds].flatMap((objectId) => eventsByObject.get(objectId) ?? []),
    ...(workEventsByGoal.get(goal.goal_id) ?? []),
  ].sort((left, right) => right.seq - left.seq);
  return {
    goal,
    status: current.status,
    display_status: current.display_status,
    status_label: current.status_label,
    main_action_label: current.main_action_label,
    action_summary: current.action_summary,
    event_work: eventOwned,
    relations,
    input_bindings: inputBindingsByGoal.get(goal.goal_id) ?? [],
    events: goalEvents,
    resolved_policy: resolvedPolicy,
    created_by: createdBy,
  };
}
