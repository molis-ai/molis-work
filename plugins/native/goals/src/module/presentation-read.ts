import type { GoalEventWorkStatus } from "../contract/goals.js";
import { sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { knownLibraryPartition } from "./command-support.js";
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

export interface GoalSearchSummaryRow {
  goal_id: string;
  can_record: boolean;
  work_status: GoalEventWorkStatus;
  has_pending_decision: boolean;
  has_blocking_concern: boolean;
  progress_summary: string | null;
}

export interface GoalCollectionStateRow {
  goal_id: string;
  is_current: boolean;
  has_owner: boolean;
  owner_adopted_by: string | null;
  work_status: GoalEventWorkStatus;
  pending_decision_question: string | null;
  blocking_concern_title: string | null;
  latest_closure_result: string | null;
  agreement_outcome: string | null;
  has_progress: boolean;
  progress_summary: string | null;
  progress_next_step: string | null;
  progress_next_actor: string | null;
  has_report: boolean;
}

export interface GoalsPresentationBatchReader {
  readValues(projectId: string, goalIds: readonly string[], includeSummary: boolean): ReadonlyMap<string, GoalPresentationRow>;
  readWorkStatuses(projectId: string): ReadonlyMap<string, GoalEventWorkStatus>;
  readSearchSummaries(projectId: string, goalIds: readonly string[]): ReadonlyMap<string, GoalSearchSummaryRow>;
  readCollectionStates(projectId: string, goalIds: readonly string[]): ReadonlyMap<string, GoalCollectionStateRow>;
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
        const placeholders = sqlPlaceholders(chunk.length);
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

    readSearchSummaries(projectId, goalIds) {
      const result = new Map<string, GoalSearchSummaryRow>();
      if (knownLibraryPartition(db) !== projectId) return result;
      const unique = [...new Set(goalIds)];
      if (!unique.length) return result;
      for (let index = 0; index < unique.length; index += SQL_CHUNK_SIZE) {
        const chunk = unique.slice(index, index + SQL_CHUNK_SIZE);
        const placeholders = sqlPlaceholders(chunk.length);
        const rows = db.prepare(`
          SELECT
            g.goal_id,
            COALESCE(ws.work_status, 'open') AS work_status,
            EXISTS(SELECT 1 FROM goal_event_decision_requests dr WHERE dr.goal_id = g.goal_id AND dr.status = 'pending') AS has_pending_decision,
            g.archived_at IS NULL AND g.trashed_at IS NULL AND EXISTS(SELECT 1 FROM goal_event_state_owners o WHERE o.goal_id = g.goal_id) AS can_record,
            EXISTS(SELECT 1 FROM goal_event_concerns c WHERE c.goal_id = g.goal_id AND c.status = 'open' AND c.blocks_closure = 1) AS has_blocking_concern,
            (
              SELECT s.summary_text
              FROM goal_event_progress_summaries s
              JOIN goal_work_events e ON e.event_id = s.event_id AND e.goal_id = s.goal_id
              WHERE s.goal_id = g.goal_id
              ORDER BY e.journal_seq DESC
              LIMIT 1
            ) AS progress_summary
          FROM goals g
          LEFT JOIN goal_event_work_status ws ON ws.goal_id = g.goal_id
          WHERE g.goal_id IN (${placeholders})
        `).all(...chunk) as Row[];
        for (const row of rows) {
          const goalId = rowText(row.goal_id);
          result.set(goalId, {
            goal_id: goalId,
            work_status: rowText(row.work_status) as GoalEventWorkStatus,
            has_pending_decision: Number(row.has_pending_decision) === 1,
            can_record: Number(row.can_record) === 1,
            has_blocking_concern: Number(row.has_blocking_concern) === 1,
            progress_summary: row.progress_summary == null ? null : rowText(row.progress_summary),
          });
        }
      }
      return result;
    },

    readCollectionStates(projectId, goalIds) {
      const result = new Map<string, GoalCollectionStateRow>();
      if (knownLibraryPartition(db) !== projectId) return result;
      const unique = [...new Set(goalIds)];
      if (!unique.length) return result;
      for (let index = 0; index < unique.length; index += SQL_CHUNK_SIZE) {
        const chunk = unique.slice(index, index + SQL_CHUNK_SIZE);
        const placeholders = sqlPlaceholders(chunk.length);
        const rows = db.prepare(`
          SELECT
            base.goal_id,
            base.is_current,
            base.has_owner,
            base.owner_adopted_by,
            base.work_status,
            base.pending_decision_question,
            base.blocking_concern_title,
            base.latest_closure_result,
            base.agreement_outcome,
            CASE WHEN lp.summary_id IS NOT NULL THEN 1 ELSE 0 END AS has_progress,
            lp.summary_text AS progress_summary,
            lp.next_step AS progress_next_step,
            lp.next_actor AS progress_next_actor,
            base.has_report
          FROM (
            SELECT
              g.goal_id,
              CASE WHEN g.trashed_at IS NULL AND g.archived_at IS NULL THEN 1 ELSE 0 END AS is_current,
              CASE WHEN o.goal_id IS NOT NULL THEN 1 ELSE 0 END AS has_owner,
              o.adopted_by AS owner_adopted_by,
              COALESCE(ws.work_status, 'open') AS work_status,
              (
                SELECT dr.question
                FROM goal_event_decision_requests dr
                WHERE dr.goal_id = g.goal_id AND dr.status = 'pending'
                ORDER BY dr.created_at ASC, dr.request_id ASC
                LIMIT 1
              ) AS pending_decision_question,
              (
                SELECT c.title
                FROM goal_event_concerns c
                WHERE c.goal_id = g.goal_id AND c.status = 'open' AND c.blocks_closure = 1
                ORDER BY c.created_at ASC, c.concern_id ASC
                LIMIT 1
              ) AS blocking_concern_title,
              (
                SELECT cl.result
                FROM goal_event_closures cl
                JOIN goal_work_events e ON e.event_id = cl.event_id AND e.goal_id = cl.goal_id
                WHERE cl.goal_id = g.goal_id
                ORDER BY e.journal_seq DESC
                LIMIT 1
              ) AS latest_closure_result,
              (
                SELECT a.outcome
                FROM goal_event_agreements a
                WHERE a.goal_id = g.goal_id
                ORDER BY a.version DESC
                LIMIT 1
              ) AS agreement_outcome,
              (
                SELECT s.summary_id
                FROM goal_event_progress_summaries s
                JOIN goal_work_events e ON e.event_id = s.event_id AND e.goal_id = s.goal_id
                WHERE s.goal_id = g.goal_id
                ORDER BY e.journal_seq DESC
                LIMIT 1
              ) AS latest_summary_id,
              EXISTS(SELECT 1 FROM goal_work_events e WHERE e.goal_id = g.goal_id AND e.kind = 'report') AS has_report
            FROM goals g
            LEFT JOIN goal_event_state_owners o ON o.goal_id = g.goal_id
            LEFT JOIN goal_event_work_status ws ON ws.goal_id = g.goal_id
            WHERE g.goal_id IN (${placeholders})
          ) base
          LEFT JOIN goal_event_progress_summaries lp ON lp.summary_id = base.latest_summary_id
        `).all(...chunk) as Row[];
        for (const row of rows) {
          const goalId = rowText(row.goal_id);
          result.set(goalId, {
            goal_id: goalId,
            is_current: Number(row.is_current) === 1,
            has_owner: Number(row.has_owner) === 1,
            owner_adopted_by: row.owner_adopted_by == null ? null : rowText(row.owner_adopted_by),
            work_status: rowText(row.work_status) as GoalEventWorkStatus,
            pending_decision_question: row.pending_decision_question == null ? null : rowText(row.pending_decision_question),
            blocking_concern_title: row.blocking_concern_title == null ? null : rowText(row.blocking_concern_title),
            latest_closure_result: row.latest_closure_result == null ? null : rowText(row.latest_closure_result),
            agreement_outcome: row.agreement_outcome == null ? null : rowText(row.agreement_outcome),
            has_progress: Number(row.has_progress) === 1,
            progress_summary: row.progress_summary == null ? null : rowText(row.progress_summary),
            progress_next_step: row.progress_next_step == null ? null : rowText(row.progress_next_step),
            progress_next_actor: row.progress_next_actor == null ? null : rowText(row.progress_next_actor),
            has_report: Number(row.has_report) === 1,
          });
        }
      }
      return result;
    },
  };
}
