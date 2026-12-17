import { goalErrors } from "./errors.js";
import { randomUUID } from "node:crypto";
import type { ConfirmedRelationBatch } from "../contract/goals.js";
import type { GoalsCommandContext } from "./command-support.js";

/** Relation facts for an already-authorized proposal batch. */
export class ConfirmedRelationCommands {
  constructor(private readonly context: GoalsCommandContext) {}

  applyConfirmedRelations(input: ConfirmedRelationBatch): Array<{ relation_id: string }> {
    return this.context.repository.immediate(() => {
      const { project_id: projectId, actor_id: actorId, at } = input;
      const repository = this.context.repository;
      const materialized: Array<{ relation_id: string }> = [];
      for (const relation of input.relations) {
        const reason = relation.reason || input.reason;
        if (relation.action === "deactivate") {
          const current = (relation.relation_id
            ? repository.db.prepare("SELECT relation_id FROM goal_relations WHERE relation_id = ? AND state = 'active'").get(relation.relation_id)
            : repository.db.prepare(`SELECT relation_id FROM goal_relations
                WHERE from_goal_id = ? AND to_goal_id = ? AND type = ? AND state = 'active'
                ORDER BY relation_id LIMIT 1`).get(relation.from_goal_id, relation.to_goal_id, relation.type)) as { relation_id: string } | undefined;
          if (!current) throw goalErrors["goals.goal_tree_proposal.relation_not_active"]("Relation to deactivate is missing or inactive", { key: "goals.error.goal-tree-proposal.relation-not-active" });
          const relationId = current.relation_id;
          repository.db.prepare("UPDATE goal_relations SET state = 'inactive', deactivated_at = ? WHERE relation_id = ?").run(at, relationId);
          repository.appendEvent({ eventId: randomUUID(), projectId, actorId, at, reason,
            type: "relation.deactivated_from_tree_proposal", objectType: "relation", objectId: relationId,
            payload: { proposal_item_id: input.source_item_id } });
          materialized.push({ relation_id: relationId });
          continue;
        }
        if (!relation.type) throw goalErrors["goals.goal_tree_proposal.relation_type_invalid"]("Missing or invalid relation type", { key: "goals.error.goal-tree-proposal.relation-type-invalid" });
        this.context.requireNonTrashedGoal(projectId, relation.from_goal_id);
        this.context.requireNonTrashedGoal(projectId, relation.to_goal_id);
        const relationId = `relation-${randomUUID()}`;
        repository.db.prepare(`INSERT INTO goal_relations (
          relation_id, from_goal_id, to_goal_id, type, state, reason, created_by, created_at, deactivated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, NULL)`).run(
          relationId, relation.from_goal_id, relation.to_goal_id, relation.type, reason, actorId, at);
        repository.appendEvent({ eventId: randomUUID(), projectId, actorId, at, reason,
          type: "relation.added_from_tree_proposal", objectType: "relation", objectId: relationId,
          payload: { proposal_item_id: input.source_item_id, from_goal_id: relation.from_goal_id,
            to_goal_id: relation.to_goal_id, type: relation.type } });
        materialized.push({ relation_id: relationId });
      }
      return materialized;
    });
  }
}
