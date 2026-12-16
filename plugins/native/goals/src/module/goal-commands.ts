import type { DeactivateGoalRelationInput } from "../action-schema.js";
import { goalErrors, relationGraphError } from "./errors.js";
import { randomUUID } from "node:crypto";

import {
  goalDecisionMethods,
  goalDecompositionReviewStatuses,
  type AddGoalRelationInput,
  type CreateGoalInput,
  type GoalRecord,
  type GoalRelationRecord,
  type GoalsActorWrite,
} from "../contract/goals.js";

import { GoalsCommandContext, requestHash } from "./command-support.js";
import { insertInitialGoalContract } from "./goal-contract-records.js";

export interface GoalRelationGraphIssue {
  code: string;
  message: string;
}

export interface GoalsCommandLifecycleHooks {
  validateRelationGraph?(projectId: string, input: AddGoalRelationInput): GoalRelationGraphIssue | null;
}

export class GoalCommands {
  constructor(
    private readonly context: GoalsCommandContext,
    private readonly lifecycle: GoalsCommandLifecycleHooks,
  ) {}

  createGoal(
    projectId: string,
    input: CreateGoalInput,
    write: GoalsActorWrite,
  ): { goal: GoalRecord; replayed: boolean; observed_event_cursor: number } {
    this.validateGoalInput(input);
    const hash = requestHash({ project_id: projectId, goal: input });
    const repository = this.context.repository;
    return repository.immediate(() => {
      const replay = this.context.replay<{ goal: GoalRecord; observed_event_cursor: number }>(
        projectId,
        write.actor_id,
        "create_goal",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };

      this.context.requireGoalsLibrary(projectId);
      const goalId = input.goal_id?.trim() || `goal-${randomUUID()}`;
      if (repository.getGoal(goalId)) {
        throw goalErrors["goals.goal.exists"]("Goal already exists", { key: "goals.error.goal.exists" });
      }
      const at = this.context.now().toISOString();
      const definitionState = input.definition_state ?? "draft";
      const decompositionState = input.decomposition_state ?? "abstract";
      insertInitialGoalContract(this.context, {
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
      });
      const goal = repository.getGoal(goalId);
      if (!goal) throw new Error("Cannot read goal after insert");
      const outcome = { goal, observed_event_cursor: cursor };
      this.context.remember(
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
  }

  addRelation(
    projectId: string,
    input: AddGoalRelationInput,
    write: GoalsActorWrite,
  ): { relation_id: string; replayed: boolean; observed_event_cursor: number } {
    const hash = requestHash({ project_id: projectId, ...input });
    const repository = this.context.repository;
    return repository.immediate(() => {
      const replay = this.context.replay<{ relation_id: string; observed_event_cursor: number }>(
        projectId,
        write.actor_id,
        "add_relation",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };
      this.context.requireNonTrashedGoal(projectId, input.from_goal_id);
      this.context.requireNonTrashedGoal(projectId, input.to_goal_id);
      if (input.from_goal_id === input.to_goal_id) {
        throw goalErrors["goals.relation.self_reference"]("A goal cannot link to itself", { key: "goals.error.relation.self-reference" });
      }
      if ((input.state ?? "active") === "active" && ["part_of", "depends_on"].includes(input.type)) {
        const issue = this.lifecycle.validateRelationGraph?.(projectId, input);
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
      const at = this.context.now().toISOString();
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
      });
      const outcome = { relation_id: relationId, observed_event_cursor: cursor };
      this.context.remember(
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
  }

  deactivateRelation(
    projectId: string,
    input: DeactivateGoalRelationInput,
    write: GoalsActorWrite,
  ): { relation: GoalRelationRecord; replayed: boolean; observed_event_cursor: number } {
    // A reason is optional when removing a relation (BP goals relation reason optional).
    const reasonText = (input.reason ?? "").trim();
    const hash = requestHash({ project_id: projectId, relation_id: input.relation_id, reason: reasonText });
    const repository = this.context.repository;
    return repository.immediate(() => {
      const replay = this.context.replay<{
        relation: GoalRelationRecord;
        observed_event_cursor: number;
      }>(projectId, write.actor_id, "deactivate_relation", write.idempotency_key, hash);
      if (replay) return { ...replay, replayed: true };
      this.context.requireGoalsLibrary(projectId);
      const relation = repository.getRelation(projectId, input.relation_id);
      if (!relation) {
        throw goalErrors["goals.relation.not_found"]("Relation not found", { key: "goals.error.relation.not-found" });
      }
      if (relation.state !== "active") {
        throw goalErrors["goals.relation.not_active"]("Only active relations can be removed", { key: "goals.error.relation.not-active" });
      }
      const at = this.context.now().toISOString();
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
      });
      const updated = repository.getRelation(projectId, input.relation_id);
      if (!updated) throw new Error("Cannot read relation after deactivation");
      const outcome = { relation: updated, observed_event_cursor: cursor };
      this.context.remember(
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
  }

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
  }
}
