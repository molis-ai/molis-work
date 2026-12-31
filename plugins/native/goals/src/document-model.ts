import type { GoalInputBindingsApi, GoalPolicyBindingRecord, BoardSnapshot, GoalInputBindingRecord, GoalRecord, GoalRelationRecord, GoalPolicy } from "./contract/goals.js";
import type { GoalReadApplication } from "./goals-application.js";
import type { GoalsDecisionEvent } from "./view-models.js";
import type { GoalEventApplication } from "./goal-event-application.js";
import type { GoalsPresentationBatchReader, GoalCollectionStateRow } from "./module/presentation-read.js";
import type { GoalDisplayStatus, GoalPresentationState } from "./view-models.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { eventDirectoryPresentation, eventDirectoryPresentationFromBatch, goalWithoutEvents, createGoalEventDocumentView, type GoalEventDocumentView, type GoalEventDocumentPorts } from "./event-document-model.js";
import { goalPresentationStatus, type CaptureGoalPresentationStatus } from "./presentation.js";
import { collectAncestorGoalIds } from "./module/repository.js";
import { resolveGoalPolicy } from "./module/query.js";
import type { UiStageArtifactLink } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { bindPreparedGoalAction } from "./action-schema.js";
import { goalAction } from "./contract/goal-actions.js";
import { arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { text, identifier, count, object, boolean, enumeration, goalStateSchema, goalHistoryPageSchema, eventType } from "./contract/goal-actions.js";
import { goalRelationSchema } from "./contract/goal-actions.js";
import type { GoalHistoryQueryPorts } from "./stage-action.js";

export interface GoalsDocumentReadPorts {
  snapshot(projectId: string): BoardSnapshot;
  events(projectId: string): GoalsDecisionEvent[];
  goals: Pick<GoalReadApplication, "listWorkEventGoalLinks" | "getResolvedGoalPolicy" | "listTrashedGoals">;
  inputs: Pick<GoalInputBindingsApi, "list" | "register" | "deactivate" | "reactivate" | "accept">;
  eventWork: Pick<GoalEventApplication, "readState">;
  batchReader?: GoalsPresentationBatchReader;
  listActivePolicyBindings?(projectId: string): GoalPolicyBindingRecord[];
}

/** Read-only Goal presentation; facts and work states remain defined by their owners. */
export const GOALS_PRESENTATION_STATES: readonly GoalPresentationState[] = [
  "waiting_for_human",
  "executing",
  "execution_blocked",
  "execution_pending",
  "satisfied",
  "invalidated",
  "trashed",
  "archived",
];

export type GoalsInputBinding = Omit<GoalInputBindingRecord, "project_id">;

export interface GoalsDocumentView {
  goal: GoalRecord;
  status: GoalPresentationState;
  display_status: GoalDisplayStatus;
  status_label: string;
  main_action_label: string;
  action_summary: string;
  relations: GoalRelationRecord[];
  input_bindings: GoalsInputBinding[];
  events: GoalsDecisionEvent[];
  resolved_policy: GoalPolicy;
  event_work: boolean;
  created_by?: string | null;
  event_document?: import("./event-document-ui.js").GoalEventDocumentView | null;
  artifact_embed_html?: string;
  artifact_outputs?: number;
  artifact_proposed_outputs?: readonly UiStageArtifactLink[];
  artifact_inputs?: readonly UiStageArtifactLink[];
}

function groupByKey<T>(items: readonly T[], keyFor: (item: T) => string | null | undefined): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFor(item);
    if (!key) continue;
    const existing = grouped.get(key);
    if (existing) existing.push(item);
    else grouped.set(key, [item]);
  }
  return grouped;
}

function addGroupedValue<T>(grouped: Map<string, T[]>, key: unknown, value: T): void {
  const normalized = String(key ?? "").trim();
  if (!normalized) return;
  const existing = grouped.get(normalized);
  if (existing) existing.push(value);
  else grouped.set(normalized, [value]);
}

export function createGoalDocumentIndex(
  snapshot: BoardSnapshot, inputBindings: GoalsInputBinding[], events: GoalsDecisionEvent[],
  workEventLinks: ReturnType<GoalsDocumentReadPorts["goals"]["listWorkEventGoalLinks"]>,
) {
  const inputBindingsByGoal = groupByKey(inputBindings, (item) => item.goal_id);
  const eventsByObject = groupByKey(events, (item) => item.object_id);
  // Work events are journaled under their own id; Goals' work-event facts name the Goal each belongs to.
  const workEventGoalIds = new Map(workEventLinks.map((link) => [link.event_id, link.goal_id]));
  const workEventsByGoal = groupByKey(events, (item) =>
    item.object_type === "goal_work_event" ? workEventGoalIds.get(item.object_id) : null);
  const relationsByGoal = new Map<string, typeof snapshot.relations>();
  for (const relation of snapshot.relations) {
    addGroupedValue(relationsByGoal, relation.from_goal_id, relation);
    if (relation.to_goal_id !== relation.from_goal_id) {
      addGroupedValue(relationsByGoal, relation.to_goal_id, relation);
    }
  }
  const goalTreeProposalsByGoal = new Map<string, typeof snapshot.goal_tree_proposals>();
  for (const proposal of snapshot.goal_tree_proposals) {
    const touchedGoalIds = new Set<string>();
    if (proposal.root_goal_id) touchedGoalIds.add(proposal.root_goal_id);
    for (const item of proposal.items) {
      for (const object of [...item.affected_objects, ...item.materialized_objects]) {
        if (object.object_type === "goal" && object.object_id) touchedGoalIds.add(object.object_id);
      }
      for (const value of [
        item.payload.goal_id,
        item.payload.from_goal_id,
        item.payload.to_goal_id,
        ...(Array.isArray(item.payload.goal_ids) ? item.payload.goal_ids : []),
      ]) {
        const goalId = String(value ?? "").trim();
        if (goalId) touchedGoalIds.add(goalId);
      }
    }
    for (const goalId of touchedGoalIds) addGroupedValue(goalTreeProposalsByGoal, goalId, proposal);
  }
  return { inputBindingsByGoal, eventsByObject, workEventsByGoal, relationsByGoal, goalTreeProposalsByGoal };
}

function archiveOrTrashPresentation(goal: GoalRecord, display: GoalDisplayStatus | undefined): {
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
      display_status: display ?? (goal.fulfillment_state === "satisfied" ? "completed" : "continue"),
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
  const current = archiveOrTrashPresentation(goal, directoryPresentation?.display_status)
    ?? directoryPresentation
    ?? {
      ...goalWithoutEvents,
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

/**
 * Which list each of the project's Goals is in, read from the snapshot and the trash before any Goal is projected: the collection
 * projects from it, and a stage read selects from it first.
 */
export function readGoalsMembership(ports: GoalsDocumentReadPorts, projectId: string) {
  const snapshot = ports.snapshot(projectId);
  // Trash is absent from both the ordinary tree and the archive.
  // The dedicated trash view selects it through the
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
 * activity, no Goals, nothing to count. The project page can still open with this empty collection.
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

const strings = array(text);
const acceptance = nullable(object({ subject: object({ provider_id: text, subject: object({ kind: text, id: text }) }), round: count, complete: boolean,
  requirements: array(object({ id: text, statement: text, requires_person: boolean, person: enumeration(["accepted", "returned", "pending", "not_needed"]), satisfied: boolean })),
  counts: object({ total: count, verified: count, needs_person: count, accepted: count, satisfied: count }), unhung: strings,
  outcome_changed_after_acceptance: boolean, changed_after_completion: boolean }));
export const goalDocumentAction = goalAction<GoalEventDocumentView>()("goals.document.read", "读取目标正文",
  "Reads a goal’s status, initial history, original notes, and relationships, including archived and trashed goals. Read-only.", "query",
  object({ goal_id: identifier }), object({ state: goalStateSchema, timeline: goalHistoryPageSchema,
    description: object({ title: text, outcome: text, why: text, business_logic: text, in_scope: strings, out_of_scope: strings,
      constraints: strings, required_inputs: strings, promised_outputs: strings }),
    relations: array(goalRelationSchema),
    transfer: object({ available: boolean, kind: enumeration(["resume_cancelled", "reopen_event_completed", null]) }), types: array(eventType), acceptance }));

interface GoalDocumentPorts {
  goal(goalId: string): GoalRecord;
  events: GoalEventDocumentPorts;
  history: GoalHistoryQueryPorts;
}

/** The platform's acceptance views Goals read before the call's window opened, by Goal (the plugin's wrapper alone supplies them). */
export type GoalAcceptanceViews = ReadonlyMap<string, AcceptanceView>;

export function readGoalDocument(projectId: string, ports: GoalDocumentPorts, goalId: string, acceptanceViews?: GoalAcceptanceViews): GoalEventDocumentView {
    const goal = ports.goal(goalId);
    const snapshot = ports.history.snapshot();
    return createGoalEventDocumentView({ projectId, goal, ports: ports.events, snapshot,
      relations: snapshot.relations.filter(r => r.from_goal_id === goalId || r.to_goal_id === goalId),
      events: ports.history.journalEvents(), acceptance: acceptanceViews?.get(goalId) ?? null });
}

export function createGoalDocumentActionHandler(projectId: string, ports: GoalDocumentPorts): ActionHandlerBinding {
  return bindPreparedGoalAction(goalDocumentAction, (input, _caller, views?: GoalAcceptanceViews) => readGoalDocument(projectId, ports, input.goal_id, views));
}

