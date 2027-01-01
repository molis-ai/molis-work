import { goalErrors, relationGraphError } from "./errors.js";
import { randomUUID } from "node:crypto";
import { type GoalEventWorkStatus, type ConfirmedRelationBatch, type GoalsActorWrite as ActorWrite, goalDecisionMethods, goalDecompositionReviewStatuses, type AddGoalRelationInput, type CreateGoalInput, type GoalRecord, type GoalRelationRecord, type GoalsActorWrite } from "../contract/goals.js";
import { GoalsCommandContext, requestHash } from "./command-support.js";
import type { GoalRestore, InitializeBoardInput, SetActiveGoalInput, DeactivateGoalRelationInput } from "../action-schema.js";
import { insertInitialGoalContract } from "./command-support.js";

/** Relation facts for an already-authorized proposal batch. */
export function createConfirmedRelationCommands(context: GoalsCommandContext) {
  return {
    applyConfirmedRelations(input: ConfirmedRelationBatch): Array<{ relation_id: string }> {
    return context.repository.immediate(() => {
      const { project_id: projectId, actor_id: actorId, at } = input;
      const repository = context.repository;
      const materialized: Array<{ relation_id: string }> = [];
      for (const relation of input.relations) {
        const reason = relation.reason || input.reason;
        if (relation.action === "deactivate") {
          const current = (relation.relation_id
            ? repository.db.prepare(`SELECT relation_id, from_goal_id, to_goal_id FROM goal_relations WHERE relation_id = ? AND state = 'active'
                AND from_goal_id = ? AND to_goal_id = ? AND type = ?`).get(relation.relation_id, relation.from_goal_id, relation.to_goal_id, relation.type)
            : repository.db.prepare(`SELECT relation_id, from_goal_id, to_goal_id FROM goal_relations
                WHERE from_goal_id = ? AND to_goal_id = ? AND type = ? AND state = 'active'
                ORDER BY relation_id LIMIT 1`).get(relation.from_goal_id, relation.to_goal_id, relation.type)) as { relation_id: string; from_goal_id: string; to_goal_id: string } | undefined;
          if (!current) throw goalErrors["goals.goal_tree_proposal.relation_not_active"]("Relation to deactivate is missing or inactive", { key: "goals.error.goal-tree-proposal.relation-not-active" });
          const relationId = current.relation_id;
          repository.db.prepare("UPDATE goal_relations SET state = 'inactive', deactivated_at = ? WHERE relation_id = ?").run(at, relationId);
          repository.appendEvent({ eventId: randomUUID(), projectId, actorId, at, reason,
            type: "relation.deactivated_from_tree_proposal", objectType: "relation", objectId: relationId,
            payload: { proposal_item_id: input.source_item_id }, goals: { changed: [current.from_goal_id, current.to_goal_id] } });
          materialized.push({ relation_id: relationId });
          continue;
        }
        if (!relation.type) throw goalErrors["goals.goal_tree_proposal.relation_type_invalid"]("Missing or invalid relation type", { key: "goals.error.goal-tree-proposal.relation-type-invalid" });
        context.requireNonTrashedGoal(projectId, relation.from_goal_id);
        context.requireNonTrashedGoal(projectId, relation.to_goal_id);
        const relationId = `relation-${randomUUID()}`;
        repository.db.prepare(`INSERT INTO goal_relations (
          relation_id, from_goal_id, to_goal_id, type, state, reason, created_by, created_at, deactivated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, NULL)`).run(
          relationId, relation.from_goal_id, relation.to_goal_id, relation.type, reason, actorId, at);
        repository.appendEvent({ eventId: randomUUID(), projectId, actorId, at, reason,
          type: "relation.added_from_tree_proposal", objectType: "relation", objectId: relationId,
          payload: { proposal_item_id: input.source_item_id, from_goal_id: relation.from_goal_id,
            to_goal_id: relation.to_goal_id, type: relation.type }, goals: { changed: [relation.from_goal_id, relation.to_goal_id] } });
        materialized.push({ relation_id: relationId });
      }
      return materialized;
    });
  },
  };
}

/** Own Board creation and the current Goal pointer alongside Goal lifecycle facts. */
export function createMolisWorkCommands(context: GoalsCommandContext, workStatus: (goalId: string) => GoalEventWorkStatus) {
  return {
    initializeBoard(input: InitializeBoardInput): { project_id: string; replayed: boolean; observed_event_cursor: number } {
    if (!input.project_id.trim()) {
      throw goalErrors["goals.request.invalid"]("Missing project ID for goal board", { key: "common.error.invalid" });
    }
    // The receipt is already keyed by the project and the request carries nothing else, so it hashes the empty request.
    const hash = requestHash({});
    return context.repository.immediate(() => {
      const replay = context.replay<{ project_id: string; observed_event_cursor: number }>(
        input.project_id,
        input.actor_id,
        "initialize_board",
        input.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };

      const exists = context.repository.boardExists();
      if (exists) throw goalErrors["goals.board.exists"]("Goal board already exists for project", { key: "goals.error.board.exists" });

      const at = context.now().toISOString();
      context.repository.createBoard(at);
      let cursor = context.repository.appendEvent({
        eventId: randomUUID(),
        projectId: input.project_id,
        actorId: input.actor_id,
        type: "board.created",
        objectType: "board",
        objectId: input.project_id,
        // A journal reason is someone's own words; Goals' own records leave it empty and are named by their type when read (plugins-10).
        reason: "",
        payload: {},
        at,
        goals: {},
      });
      const outcome = { project_id: input.project_id, observed_event_cursor: cursor };
      context.remember(
        input.project_id,
        input.actor_id,
        "initialize_board",
        input.idempotency_key,
        hash,
        outcome,
        at,
      );
      return { ...outcome, replayed: false };
    });
  },
    setActiveGoal(projectId: string, input: SetActiveGoalInput, write: ActorWrite): { active_goal_id: string; replayed: boolean; observed_event_cursor: number; restore?: GoalRestore } {
    const reasonText = input.reason?.trim() ?? "";
    const hash = requestHash({ project_id: projectId, ...input, reason: reasonText });
    return context.repository.immediate(() => {
      const replay = context.replay<{ active_goal_id: string; observed_event_cursor: number; restore?: GoalRestore }>(
        projectId,
        write.actor_id,
        "set_active_goal",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };
      const goal = context.requireGoal(projectId, input.goal_id);
      if (goal.trashed_at) {
        throw goalErrors["goals.goal.trashed"]("A trashed goal cannot be current", { key: "goals.error.goal.trashed" });
      }
      if (goal.archived_at) {
        throw goalErrors["goals.goal.archived"]("An archived goal cannot be current", { key: "goals.error.goal.archived" });
      }
      if (goal.fulfillment_state === "satisfied") {
        throw goalErrors["goals.goal.already_satisfied"]("A completed goal cannot be current", { key: "goals.error.goal.already-satisfied" });
      }
      const now = context.now().toISOString();
      if (workStatus(goal.goal_id) === "cancelled") {
        throw goalErrors["goals.event_closure.cancelled"]("A cancelled goal cannot be current", { key: "goals.error.event-closure.cancelled" });
      }
      const previous = context.repository.getBoard(projectId)!.active_goal_id;
      context.repository.setActiveGoal(input.goal_id, now);
      const cursor = context.repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: "board.active_goal_changed",
        objectType: "goal",
        objectId: input.goal_id,
        reason: reasonText,
        payload: {},
        at: now,
        // Which goal the project points at is the board's; the goal is as it was.
        goals: {},
      });
      const outcome = { active_goal_id: input.goal_id, observed_event_cursor: cursor,
        ...(previous === input.goal_id ? {} : { restore: { kind: "active" as const, goal_id: input.goal_id, previous_goal_id: previous } }) };
      context.remember(projectId, write.actor_id, "set_active_goal", write.idempotency_key, hash, outcome, now);
      return { ...outcome, replayed: false };
    });
  },
  };
}

export interface GoalRelationGraphIssue {
  code: string;
  message: string;
}

export interface GoalsCommandLifecycleHooks {
  validateRelationGraph?(projectId: string, input: AddGoalRelationInput): GoalRelationGraphIssue | null;
}

export function createGoalCommands(context: GoalsCommandContext, lifecycle: GoalsCommandLifecycleHooks) {
  const self = {
    createGoal(projectId: string, input: CreateGoalInput, write: GoalsActorWrite): { goal: GoalRecord; replayed: boolean; observed_event_cursor: number } {
    self.validateGoalInput(input);
    const hash = requestHash({ project_id: projectId, goal: input });
    const repository = context.repository;
    return repository.immediate(() => {
      const replay = context.replay<{ goal: GoalRecord; observed_event_cursor: number }>(
        projectId,
        write.actor_id,
        "create_goal",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };

      context.requireGoalsLibrary(projectId);
      const goalId = input.goal_id?.trim() || `goal-${randomUUID()}`;
      if (repository.getGoal(goalId)) {
        throw goalErrors["goals.goal.exists"]("Goal already exists", { key: "goals.error.goal.exists" });
      }
      const at = context.now().toISOString();
      const definitionState = input.definition_state ?? "draft";
      const decompositionState = input.decomposition_state ?? "abstract";
      insertInitialGoalContract(context, {
        project_id: projectId, goal_id: goalId, goal: input, actor_id: write.actor_id, at,
        source_proposal_id: null, revision_reason: "创建 Goal Contract revision 1",
      });
      const cursor = repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: "goal.created",
        objectType: "goal",
        objectId: goalId,
        // A journal reason is someone's own words; Goals' own records leave it empty and are named by their type when read (plugins-10).
        reason: write.reason ?? "",
        payload: { definition_state: definitionState, decomposition_state: decompositionState },
        at,
        goals: { made: [goalId] },
      });
      const goal = repository.getGoal(goalId);
      if (!goal) throw new Error("Cannot read goal after insert");
      const outcome = { goal, observed_event_cursor: cursor };
      context.remember(
        projectId,
        write.actor_id,
        "create_goal",
        write.idempotency_key,
        hash,
        outcome,
        at,
      );
      return { ...outcome, replayed: false };
    });
  },
    addRelation(projectId: string, input: AddGoalRelationInput, write: GoalsActorWrite): { relation_id: string; replayed: boolean; observed_event_cursor: number } {
    const hash = requestHash({ project_id: projectId, ...input });
    const repository = context.repository;
    return repository.immediate(() => {
      const replay = context.replay<{ relation_id: string; observed_event_cursor: number }>(
        projectId,
        write.actor_id,
        "add_relation",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };
      context.requireNonTrashedGoal(projectId, input.from_goal_id);
      context.requireNonTrashedGoal(projectId, input.to_goal_id);
      if (input.from_goal_id === input.to_goal_id) {
        throw goalErrors["goals.relation.self_reference"]("A goal cannot link to itself", { key: "goals.error.relation.self-reference" });
      }
      if ((input.state ?? "active") === "active" && ["part_of", "depends_on"].includes(input.type)) {
        const issue = lifecycle.validateRelationGraph?.(projectId, input);
        if (issue) throw relationGraphError(issue);
      }
      // A reason is optional when drawing a relation (BP goals relation reason optional).
      const relationReason = (input.reason ?? "").trim();
      const alreadyActive = repository.db.prepare(`
        SELECT relation_id FROM goal_relations
        WHERE from_goal_id = ? AND to_goal_id = ?
          AND type = ? AND state = ? LIMIT 1
      `).get(
        input.from_goal_id,
        input.to_goal_id,
        input.type,
        input.state ?? "active",
      );
      if (alreadyActive) {
        const proposed = input.state === "proposed";
        throw goalErrors["goals.relation.already_exists"](proposed ? "Relation already proposed" : "Relation already active",
          { key: proposed ? "goals.error.relation-already-proposed" : "goals.error.relation.already-exists" });
      }
      const relationId = `relation-${randomUUID()}`;
      const at = context.now().toISOString();
      repository.db.prepare(`
        INSERT INTO goal_relations (
          relation_id, from_goal_id, to_goal_id, type, state,
          reason, created_by, created_at, deactivated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `).run(
        relationId,
        input.from_goal_id,
        input.to_goal_id,
        input.type,
        input.state ?? "active",
        relationReason,
        write.actor_id,
        at,
      );
      const cursor = repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: "relation.added",
        objectType: "relation",
        objectId: relationId,
        reason: relationReason,
        payload: { ...input, reason: relationReason },
        at,
        goals: { changed: [input.from_goal_id, input.to_goal_id] },
      });
      const outcome = { relation_id: relationId, observed_event_cursor: cursor };
      context.remember(
        projectId,
        write.actor_id,
        "add_relation",
        write.idempotency_key,
        hash,
        outcome,
        at,
      );
      return { ...outcome, replayed: false };
    });
  },
    deactivateRelation(projectId: string, input: DeactivateGoalRelationInput, write: GoalsActorWrite): { relation: GoalRelationRecord; replayed: boolean; observed_event_cursor: number } {
    // A reason is optional when removing a relation (BP goals relation reason optional).
    const reasonText = (input.reason ?? "").trim();
    const hash = requestHash({ project_id: projectId, relation_id: input.relation_id, reason: reasonText });
    const repository = context.repository;
    return repository.immediate(() => {
      const replay = context.replay<{
        relation: GoalRelationRecord;
        observed_event_cursor: number;
      }>(projectId, write.actor_id, "deactivate_relation", write.idempotency_key, hash);
      if (replay) return { ...replay, replayed: true };
      context.requireGoalsLibrary(projectId);
      const relation = repository.getRelation(projectId, input.relation_id);
      if (!relation) {
        throw goalErrors["goals.relation.not_found"]("Relation not found", { key: "goals.error.relation.not-found" });
      }
      if (relation.state !== "active") {
        throw goalErrors["goals.relation.not_active"]("Only active relations can be removed", { key: "goals.error.relation.not-active" });
      }
      const at = context.now().toISOString();
      repository.db.prepare(`
        UPDATE goal_relations SET state = 'inactive', deactivated_at = ? WHERE relation_id = ?
      `).run(at, input.relation_id);
      const cursor = repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: "relation.deactivated",
        objectType: "relation",
        objectId: input.relation_id,
        reason: reasonText,
        payload: {
          from_goal_id: relation.from_goal_id,
          to_goal_id: relation.to_goal_id,
          type: relation.type,
        },
        at,
        goals: { changed: [relation.from_goal_id, relation.to_goal_id] },
      });
      const updated = repository.getRelation(projectId, input.relation_id);
      if (!updated) throw new Error("Cannot read relation after deactivation");
      const outcome = { relation: updated, observed_event_cursor: cursor };
      context.remember(
        projectId,
        write.actor_id,
        "deactivate_relation",
        write.idempotency_key,
        hash,
        outcome,
        at,
      );
      return { ...outcome, replayed: false };
    });
  },
    validateGoalInput(input: CreateGoalInput): void {
    if (!input.title?.trim()) {
      throw goalErrors["goals.goal.title_required"]("A goal needs a title", { key: "goals.error.goal.title-required" });
    }
    const reviewStatus = input.decomposition_review?.status;
    if (reviewStatus != null && !(goalDecompositionReviewStatuses as readonly string[]).includes(reviewStatus)) {
      throw goalErrors["goals.goal.decomposition_review_invalid"]("Invalid decomposition review status", { key: "common.error.invalid" });
    }
    for (const criterion of input.acceptance_criteria) {
      if (!criterion.statement.trim() || !criterion.pass_condition.trim()) {
        throw goalErrors["goals.goal.acceptance_invalid"]("Acceptance criterion lacks a statement or pass condition", { key: "goals.error.goal.acceptance-invalid" });
      }
      if (!(goalDecisionMethods as readonly string[]).includes(criterion.decision_method)) {
        throw goalErrors["goals.goal.acceptance_invalid"]("Invalid acceptance decision method", { key: "goals.error.acceptance-method-invalid" });
      }
    }
  },
  };
  return self;
}
