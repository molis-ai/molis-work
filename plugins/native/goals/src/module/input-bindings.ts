import { libraryPartition } from "./command-support.js";
import { goalErrors } from "./errors.js";
import type { GoalInputBindingRecord, GoalInputBindingsApi } from "../contract/goals.js";
import type { GoalsSqliteDatabase } from "./repository.js";

/** What each Goal takes as input, and who linked or accepted it. */
export class GoalInputBindings implements GoalInputBindingsApi {
  constructor(private readonly db: GoalsSqliteDatabase) {}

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
      .all(...params) as GoalInputBindingRecord[]).map((row) => ({
      binding_id: String(row.binding_id), project_id: libraryPartition(this.db), goal_id: String(row.goal_id),
      input_name: String(row.input_name), source_type: String(row.source_type), source_ref: String(row.source_ref),
      snapshot_digest: row.snapshot_digest == null ? null : String(row.snapshot_digest),
      state: row.state as GoalInputBindingRecord["state"], reason: String(row.reason),
      created_by: String(row.created_by), created_at: String(row.created_at),
    }));
  }

  register(input: GoalInputBindingRecord): void {
    if (input.project_id !== libraryPartition(this.db) || !this.db.prepare("SELECT 1 FROM goals WHERE goal_id = ?").get(input.goal_id)) {
      throw goalErrors["goals.not_found"]("Goal not found in project", { key: "goals.error.not-found" });
    }
    this.db.prepare(`INSERT INTO input_bindings (
      binding_id, goal_id, input_name, source_type, source_ref,
      snapshot_digest, state, reason, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(input.binding_id, input.goal_id, input.input_name, input.source_type,
        input.source_ref, input.snapshot_digest, input.state, input.reason, input.created_by, input.created_at);
  }

  deactivate(bindingId: string): boolean {
    const result = this.db.prepare("UPDATE input_bindings SET state = 'inactive' WHERE binding_id = ? AND state <> 'inactive'").run(bindingId);
    return Number(result.changes) > 0;
  }

  reactivate(bindingId: string, state: "proposed" | "confirmed"): boolean {
    return Number(this.db.prepare("UPDATE input_bindings SET state = ? WHERE binding_id = ? AND state = 'inactive'").run(state, bindingId).changes) > 0;
  }

  /** `by` answers for it from now on, as if they had linked it; `read` is the version they had read, when they linked it themselves. */
  accept(bindingId: string, by: string, read: string | null = null): boolean {
    const result = this.db.prepare("UPDATE input_bindings SET state = 'confirmed', created_by = ?, snapshot_digest = coalesce(?, snapshot_digest) WHERE binding_id = ? AND state = 'proposed'").run(by, read, bindingId);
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
}
