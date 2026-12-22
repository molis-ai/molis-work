import type { ArchiveGoalInput, TrashGoalInput } from "../action-schema.js";
import { goalErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import type { GoalArchiveResult, GoalRecord, GoalTrashResult, GoalsActorWrite, GoalsLifecycleApi } from "../contract/goals.js";
import { GoalsCommandContext, requestHash } from "./command-support.js";
import { rowText } from "./repository.js";
import type { GoalsCommandLifecycleHooks } from "./goal-commands.js";

type Row = Record<string, unknown>;

export function createGoalArchiveCommands(context: GoalsCommandContext, hooks: GoalsCommandLifecycleHooks = {}) {
  function restoreRelations(projectId: string, goalId: string, now: string) {
    const recoverableRelations = context.repository.db.prepare(`
      SELECT DISTINCT relation.relation_id, relation.from_goal_id, relation.to_goal_id
      FROM goal_relations relation
      JOIN goal_trash_relation_records record ON record.relation_id = relation.relation_id
      WHERE (relation.from_goal_id = ? OR relation.to_goal_id = ?)
        AND relation.state = 'inactive'
        AND record.prior_state = 'active'
        AND record.restored_at IS NULL
      ORDER BY relation.relation_id
    `).all(goalId, goalId) as Row[];
    const restoredRelationIds: string[] = [];
    const pendingRelationIds: string[] = [];
    for (const relation of recoverableRelations) {
      const relationId = rowText(relation.relation_id);
      const availableEndpoints = context.repository.db.prepare(`
        SELECT goal_id FROM goals
        WHERE goal_id IN (?, ?) AND trashed_at IS NULL
      `).all(rowText(relation.from_goal_id), rowText(relation.to_goal_id)) as Row[];
      if (availableEndpoints.length !== 2) {
        pendingRelationIds.push(relationId);
        continue;
      }
      const original = context.repository.getRelation(projectId, relationId)!;
      if (["part_of", "depends_on"].includes(original.type)) {
        const issue = hooks.validateRelationGraph?.(projectId, { ...original, state: "active" });
        if (issue) {
          pendingRelationIds.push(relationId);
          continue;
        }
      }
      context.repository.db
        .prepare("UPDATE goal_relations SET state = 'active', deactivated_at = NULL WHERE relation_id = ?")
        .run(relationId);
      context.repository.db
        .prepare("UPDATE goal_trash_relation_records SET restored_at = ? WHERE relation_id = ? AND restored_at IS NULL")
        .run(now, relationId);
      restoredRelationIds.push(relationId);
    }
    return { restoredRelationIds, pendingRelationIds };
  }
  return {
    setArchived(projectId: string, input: ArchiveGoalInput, write: GoalsActorWrite): GoalArchiveResult {
    const reasonText = input.reason?.trim() ?? "";
    const hash = requestHash({ project_id: projectId, ...input, reason: reasonText });
    return context.repository.immediate(() => {
      const replay = context.replay<Omit<GoalArchiveResult, "replayed">>(
        projectId,
        write.actor_id,
        "set_goal_archived",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };
      const goal = context.requireGoal(projectId, input.goal_id);
      if (goal.trashed_at) {
        throw goalErrors["goals.goal.trashed"]("Cannot archive a trashed goal", { key: "goals.error.goal.trashed" });
      }
      if (Boolean(goal.archived_at) === input.archived) {
        throw goalErrors["goals.goal.archive_state_unchanged"]("Goal archive state is unchanged", { key: "goals.error.goal.archive-state-unchanged" });
      }
      const now = context.now().toISOString();
      context.repository.db
        .prepare("UPDATE goals SET archived_at = ?, archived_by = ?, updated_at = ? WHERE goal_id = ?")
        .run(input.archived ? now : null, input.archived ? write.actor_id : null, now, input.goal_id);
      const activeGoalCleared = input.archived
        ? context.repository.clearActiveGoalIfMatches(input.goal_id, now)
        : false;
      const cursor = context.repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: input.archived ? "goal.archived" : "goal.restored",
        objectType: "goal",
        objectId: input.goal_id,
        reason: reasonText,
        payload: { active_goal_cleared: activeGoalCleared },
        at: now,
      });
      const outcome = {
        goal: context.requireGoal(projectId, input.goal_id),
        active_goal_cleared: activeGoalCleared,
        observed_event_cursor: cursor,
      };
      context.remember(
        projectId,
        write.actor_id,
        "set_goal_archived",
        write.idempotency_key,
        hash,
        outcome,
        now,
      );
      return { ...outcome, replayed: false };
    });
  },
    setTrashed(projectId: string, input: TrashGoalInput, write: GoalsActorWrite): GoalTrashResult & { replayed: boolean; observed_event_cursor: number } {
    // A reason is optional when moving to or restoring from trash (BP goals trash reason optional).
    const reasonText = input.reason?.trim() ?? "";
    const hash = requestHash({ project_id: projectId, ...input, reason: reasonText });
    return context.repository.immediate(() => {
      const replay = context.replay<GoalTrashResult & { observed_event_cursor: number }>(
        projectId,
        write.actor_id,
        "set_goal_trashed",
        write.idempotency_key,
        hash,
      );
      if (replay) return { ...replay, replayed: true };

      const goal = context.requireGoal(projectId, input.goal_id);
      const emptyResult = (status: GoalTrashResult["status"]): GoalTrashResult => ({
        status,
        goal,
        active_goal_cleared: false,
        deactivated_relation_ids: [],
        restored_relation_ids: [],
        pending_relation_ids: [],
      });
      if (input.trashed && goal.trashed_at) {
        const at = context.now().toISOString();
        const outcome = {
          ...emptyResult("already_trashed"),
          observed_event_cursor: context.repository.eventCursor(projectId),
        };
        context.remember(projectId, write.actor_id, "set_goal_trashed", write.idempotency_key, hash, outcome, at);
        return { ...outcome, replayed: false };
      }
      if (!input.trashed && !goal.trashed_at) {
        const at = context.now().toISOString();
        const outcome = {
          ...emptyResult("already_active"),
          observed_event_cursor: context.repository.eventCursor(projectId),
        };
        context.remember(projectId, write.actor_id, "set_goal_trashed", write.idempotency_key, hash, outcome, at);
        return { ...outcome, replayed: false };
      }

      const now = context.now().toISOString();
      if (input.trashed) {
        const activeRelations = context.repository.db.prepare(`
          SELECT relation_id FROM goal_relations
          WHERE state = 'active'
            AND (from_goal_id = ? OR to_goal_id = ?)
          ORDER BY relation_id
        `).all(input.goal_id, input.goal_id) as Row[];
        const trashRecordId = `trash-${randomUUID()}`;
        context.repository.db.prepare(`
          INSERT INTO goal_trash_records (
            trash_record_id, goal_id, trashed_at, trashed_by, trash_reason,
            restored_at, restored_by, restore_reason
          ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)
        `).run(trashRecordId, input.goal_id, now, write.actor_id, reasonText);
        context.repository.db.prepare(`
          UPDATE goals SET trashed_at = ?, trashed_by = ?, updated_at = ?
          WHERE goal_id = ?
        `).run(now, write.actor_id, now, input.goal_id);
        const deactivatedRelationIds: string[] = [];
        for (const relation of activeRelations) {
          const relationId = rowText(relation.relation_id);
          context.repository.db
            .prepare("UPDATE goal_relations SET state = 'inactive', deactivated_at = ? WHERE relation_id = ?")
            .run(now, relationId);
          context.repository.db.prepare(`
            INSERT INTO goal_trash_relation_records (
              trash_record_id, relation_id, prior_state, deactivated_at, restored_at
            ) VALUES (?, ?, 'active', ?, NULL)
          `).run(trashRecordId, relationId, now);
          deactivatedRelationIds.push(relationId);
        }
        const activeGoalCleared = context.repository.clearActiveGoalIfMatches(input.goal_id, now);
        const cursor = context.repository.appendEvent({
          eventId: randomUUID(),
          projectId,
          actorId: write.actor_id,
          type: "goal.trashed",
          objectType: "goal",
          objectId: input.goal_id,
          reason: reasonText,
          payload: {
            trash_record_id: trashRecordId,
            deactivated_relation_ids: deactivatedRelationIds,
            active_goal_cleared: activeGoalCleared,
          },
          at: now,
        });
        const outcome = {
          status: "trashed" as const,
          goal: context.requireGoal(projectId, input.goal_id),
          active_goal_cleared: activeGoalCleared,
          deactivated_relation_ids: deactivatedRelationIds,
          restored_relation_ids: [],
          pending_relation_ids: [],
          observed_event_cursor: cursor,
        };
        context.remember(projectId, write.actor_id, "set_goal_trashed", write.idempotency_key, hash, outcome, now);
        return { ...outcome, replayed: false };
      }

      const trashRecord = context.repository.db.prepare(`
        SELECT trash_record_id FROM goal_trash_records
        WHERE goal_id = ? AND restored_at IS NULL
        ORDER BY trashed_at DESC, trash_record_id DESC LIMIT 1
      `).get(input.goal_id) as Row | undefined;
      if (!trashRecord) {
        throw goalErrors["goals.goal.trash_record_missing"]("Trashed goal lacks a deletion record", { key: "common.error.invalid" });
      }
      context.repository.db.prepare(`
        UPDATE goals SET trashed_at = NULL, trashed_by = NULL, updated_at = ?
        WHERE goal_id = ?
      `).run(now, input.goal_id);
      context.repository.db.prepare(`
        UPDATE goal_trash_records
        SET restored_at = ?, restored_by = ?, restore_reason = ?
        WHERE trash_record_id = ?
      `).run(now, write.actor_id, reasonText, rowText(trashRecord.trash_record_id));
      const { restoredRelationIds, pendingRelationIds } = restoreRelations(projectId, input.goal_id, now);
      const cursor = context.repository.appendEvent({
        eventId: randomUUID(),
        projectId,
        actorId: write.actor_id,
        type: "goal.restored_from_trash",
        objectType: "goal",
        objectId: input.goal_id,
        reason: reasonText,
        payload: {
          trash_record_id: rowText(trashRecord.trash_record_id),
          restored_relation_ids: restoredRelationIds,
          pending_relation_ids: pendingRelationIds,
        },
        at: now,
      });
      const outcome = {
        status: "restored" as const,
        goal: context.requireGoal(projectId, input.goal_id),
        active_goal_cleared: false,
        deactivated_relation_ids: [],
        restored_relation_ids: restoredRelationIds,
        pending_relation_ids: pendingRelationIds,
        observed_event_cursor: cursor,
      };
      context.remember(projectId, write.actor_id, "set_goal_trashed", write.idempotency_key, hash, outcome, now);
      return { ...outcome, replayed: false };
    });
  },
    listTrashed(projectId: string): GoalRecord[] {
    context.requireGoalsLibrary(projectId);
    return context.repository.listGoals(projectId).filter((goal) => goal.trashed_at !== null);
  },
  };
}
export type GoalArchiveCommands = ReturnType<typeof createGoalArchiveCommands>;

export class GoalLifecycleCommands implements GoalsLifecycleApi {
  private readonly archive: GoalArchiveCommands;

  constructor(context: GoalsCommandContext, hooks: GoalsCommandLifecycleHooks = {}) {
    this.archive = createGoalArchiveCommands(context, hooks);
  }

  setArchived(
    projectId: string,
    input: ArchiveGoalInput,
    write: GoalsActorWrite,
  ): GoalArchiveResult {
    return this.archive.setArchived(projectId, input, write);
  }

  setTrashed(
    projectId: string,
    input: TrashGoalInput,
    write: GoalsActorWrite,
  ): GoalTrashResult & { replayed: boolean; observed_event_cursor: number } {
    return this.archive.setTrashed(projectId, input, write);
  }

  listTrashed(projectId: string): GoalRecord[] {
    return this.archive.listTrashed(projectId);
  }
}
