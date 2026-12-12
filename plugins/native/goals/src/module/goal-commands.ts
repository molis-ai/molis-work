import type { DeactivateGoalRelationInput } from "../action-schema.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalErrors } from "./errors.js";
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
        throw goalErrors["goals.goal.exists"](`Goal 已存在: ${goalId}`);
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
      if (!goal) throw new Error("Goal 写入后无法读取");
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
        throw goalErrors["goals.relation.self_reference"]("Goal 不能关联到自身");
      }
      if ((input.state ?? "active") === "active" && ["part_of", "depends_on"].includes(input.type)) {
        const issue = this.lifecycle.validateRelationGraph?.(projectId, input);
        if (issue) throw new ActionError(issue.code, issue.message);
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
        throw goalErrors["goals.relation.already_exists"](input.state === "proposed" ? "这条待确认关系已经存在" : "这条关系已经生效");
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
        throw goalErrors["goals.relation.not_found"](`找不到关系: ${input.relation_id}`);
      }
      if (relation.state !== "active") {
        throw goalErrors["goals.relation.not_active"]("只有正在生效的关系可以解除");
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
      if (!updated) throw new Error("关系停用后无法读取");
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
      throw goalErrors["goals.goal.title_required"]("Goal 必须有名称");
    }
    const reviewStatus = input.decomposition_review?.status;
    if (reviewStatus != null && !(goalDecompositionReviewStatuses as readonly string[]).includes(reviewStatus)) {
      throw goalErrors["goals.goal.decomposition_review_invalid"](`拆分评审的状态只能是 ${goalDecompositionReviewStatuses.join("、")} 之一，收到「${String(reviewStatus)}」`);
    }
    for (const criterion of input.acceptance_criteria) {
      if (!criterion.statement.trim() || !criterion.pass_condition.trim()) {
        throw goalErrors["goals.goal.acceptance_invalid"]("每条验收条件都要说明检查什么和怎样算通过");
      }
      if (!(goalDecisionMethods as readonly string[]).includes(criterion.decision_method)) {
        throw goalErrors["goals.goal.acceptance_invalid"](`验收条件的判断方式只能是 ${goalDecisionMethods.join("、")} 之一，收到「${String(criterion.decision_method)}」`);
      }
    }
  }
}
