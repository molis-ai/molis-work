import type { GoalEventWorkStatus } from "../contract/goals.js";
import { knownLibraryPartition } from "./library-partition.js";
import { rowText, type GoalsSqliteDatabase } from "./repository.js";

type Row = Record<string, unknown>;

export interface GoalPresentationRow {
  goal_id: string;
  title: string;
  outcome: string;
  updated_at: string;
  goal_event_cursor: number;
  work_status: GoalEventWorkStatus;
  has_pending_decision: boolean;
  progress_summary: string | null;
}

export interface GoalsPresentationBatchReader {
  readValues(projectId: string, goalIds: readonly string[], includeSummary: boolean): ReadonlyMap<string, GoalPresentationRow>;
  readWorkStatuses(projectId: string): ReadonlyMap<string, GoalEventWorkStatus>;
}

const SQL_CHUNK_SIZE = 200;

/**
 * Batch SQLite reader for Goals presentation actions (`goals.presentation.values@1` and `goals.presentation.overview@1`).
 * Over ExtensionHost's synchronous SQL IPC, reading per-goal full `readState` issues ~20 round-trips per Goal (~200ms each);
 * consolidating the projection fields into one query per chunk keeps composed Home loads well under the 3s budget while
 * staying 100% identical to `GoalEventApplication.readState`.
 */
export function createGoalsPresentationBatchReader(db: GoalsSqliteDatabase): GoalsPresentationBatchReader {
  return {
    readValues(projectId, goalIds, includeSummary) {
      const result = new Map<string, GoalPresentationRow>();
      if (knownLibraryPartition(db) !== projectId) return result;
      const unique = [...new Set(goalIds)];
      if (!unique.length) return result;
      const summarySelect = includeSummary
        ? `, (
            SELECT s.summary_text
            FROM goal_event_progress_summaries s
            JOIN goal_work_events e ON e.event_id = s.event_id AND e.goal_id = s.goal_id
            WHERE s.goal_id = g.goal_id
            ORDER BY e.journal_seq DESC
            LIMIT 1
          ) AS progress_summary`
        : "";
      for (let index = 0; index < unique.length; index += SQL_CHUNK_SIZE) {
        const chunk = unique.slice(index, index + SQL_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        const rows = db.prepare(`
          SELECT
            g.goal_id,
            g.title,
            g.outcome,
            g.updated_at,
            g.archived_at,
            g.trashed_at,
            COALESCE(ws.work_status, 'open') AS work_status,
            COALESCE((SELECT MAX(e.journal_seq) FROM goal_work_events e WHERE e.goal_id = g.goal_id), 0) AS goal_event_cursor,
            EXISTS(SELECT 1 FROM goal_event_decision_requests dr WHERE dr.goal_id = g.goal_id AND dr.status = 'pending') AS has_pending_decision${summarySelect}
          FROM goals g
          LEFT JOIN goal_event_work_status ws ON ws.goal_id = g.goal_id
          WHERE g.goal_id IN (${placeholders})
        `).all(...chunk) as Row[];
        for (const row of rows) {
          if (row.archived_at || row.trashed_at) continue;
          const goalId = rowText(row.goal_id);
          result.set(goalId, {
            goal_id: goalId,
            title: rowText(row.title),
            outcome: rowText(row.outcome),
            updated_at: rowText(row.updated_at),
            goal_event_cursor: Number(row.goal_event_cursor ?? 0),
            work_status: rowText(row.work_status) as GoalEventWorkStatus,
            has_pending_decision: Number(row.has_pending_decision) === 1,
            progress_summary: row.progress_summary == null ? null : rowText(row.progress_summary),
          });
        }
      }
      return result;
    },

    readWorkStatuses(projectId) {
      const result = new Map<string, GoalEventWorkStatus>();
      if (knownLibraryPartition(db) !== projectId) return result;
      const rows = db.prepare("SELECT goal_id, work_status FROM goal_event_work_status").all() as Row[];
      for (const row of rows) {
        result.set(rowText(row.goal_id), rowText(row.work_status) as GoalEventWorkStatus);
      }
      return result;
    },
  };
}
