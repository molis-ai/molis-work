import { libraryPartition } from "./library-partition.js";
import { goalErrors } from "./errors.js";
import type { GoalInputBindingRecord, GoalInputBindingsApi } from "../contract/goals.js";
import type { ContextAccess, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { GoalsSqliteDatabase } from "./repository.js";
import { feedItemRef, goalRef, isFeedItemRef, isGoalRef } from "../ledger-refs.js";

type BindingRow = GoalInputBindingRecord & { source_edge_key: string | null };

/** Goals owns confirmation receipts; Ledger owns their cross-module source endpoints. */
export class GoalInputBindings implements GoalInputBindingsApi {
  constructor(private readonly db: GoalsSqliteDatabase, private readonly ledger: ContextLedgerApi) {}

  list(page?: Parameters<GoalInputBindingsApi["list"]>[0]): GoalInputBindingRecord[] {
    const conditions: string[] = [], params: (string | number)[] = [];
    if (page) {
      conditions.push("state != 'inactive'");
      if (page.goal_id) { conditions.push("goal_id = ?"); params.push(page.goal_id); }
      if (page.after) { conditions.push("(created_at, binding_id) > (?, ?)"); params.push(...page.after); }
    }
    const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
    if (page) params.push(page.limit);
    return (this.db.prepare("SELECT * FROM input_bindings" + where + " ORDER BY created_at, binding_id" + (page ? " LIMIT ?" : ""))
      .all(...params) as BindingRow[]).map((row) => ({
      binding_id: String(row.binding_id), project_id: libraryPartition(this.db), goal_id: String(row.goal_id),
      input_name: String(row.input_name), source_type: String(row.source_type), source_ref: this.sourceLocator(row),
      snapshot_digest: row.snapshot_digest == null ? null : String(row.snapshot_digest),
      state: row.state as GoalInputBindingRecord["state"], reason: String(row.reason),
      created_by: String(row.created_by), created_at: String(row.created_at),
    }));
  }

  register(input: GoalInputBindingRecord): void {
    if (!this.db.prepare("SELECT 1 FROM goals WHERE goal_id = ?").get(input.goal_id)) {
      throw goalErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    }
    this.db.transaction(() => {
      const edgeKey = this.recordSource(input);
      this.db.prepare(`INSERT INTO input_bindings (
      binding_id, goal_id, input_name, source_type, source_ref,
      snapshot_digest, state, reason, created_by, created_at, source_edge_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.binding_id, input.goal_id, input.input_name, input.source_type,
        edgeKey ? "" : input.source_ref, input.snapshot_digest, input.state, input.reason, input.created_by, input.created_at, edgeKey);
    }).immediate();
  }

  deactivate(bindingId: string): boolean {
    const result = this.db.prepare("UPDATE input_bindings SET state = 'inactive' WHERE binding_id = ? AND state <> 'inactive'").run(bindingId);
    return Number(result.changes) > 0;
  }

  accept(bindingId: string): boolean {
    const result = this.db.prepare("UPDATE input_bindings SET state = 'confirmed' WHERE binding_id = ? AND state = 'proposed'").run(bindingId);
    return Number(result.changes) > 0;
  }

  /** Writes the outcome only while the reviewed, confirmed version is still current. */
  acknowledgeSourceChange(bindingId: string, expectedOldDigest: string, nextDigest: string | null, reason: string): boolean {
    const result = this.db.prepare(`UPDATE input_bindings SET snapshot_digest = coalesce(?, snapshot_digest),
      state = CASE WHEN ? IS NULL THEN 'inactive' ELSE state END, reason = ?
      WHERE binding_id = ? AND state = 'confirmed' AND snapshot_digest = ?`)
      .run(nextDigest, nextDigest, reason, bindingId, expectedOldDigest);
    return Number(result.changes) === 1;
  }

  private access(projectId: string, actorId = "module:goals"): ContextAccess {
    return { actor_id: actorId, scope: { kind: "personal", id: projectId } };
  }

  private recordSource(input: GoalInputBindingRecord): string | null {
    if (input.source_type !== "feed_item" || !input.source_ref.startsWith("feed-item:")) return null;
    const id = input.source_ref.slice("feed-item:".length);
    if (!id.trim()) return null;
    const access = this.access(input.project_id, input.created_by);
    const key = `goal.input:${input.binding_id}`;
    this.ledger.commands.put(access, {
      key, type: "goal.input", source: goalRef(input.goal_id, access.scope), target: feedItemRef(id, access.scope),
      cause: "goals.input_source", recorded_at: input.created_at,
    });
    return key;
  }

  private sourceLocator(input: BindingRow): string {
    if (!input.source_edge_key) return input.source_ref;
    const edge = this.ledger.query.get(this.access(libraryPartition(this.db)), input.source_edge_key);
    if (!edge || edge.type !== "goal.input" || !isGoalRef(edge.source, input.goal_id) || !isFeedItemRef(edge.target)) {
      throw goalErrors["goals.goal.input_source_missing"]("Goal input has a missing or mismatched source edge", { key: "common.error.invalid" });
    }
    return `feed-item:${edge.target.id}`;
  }
}
