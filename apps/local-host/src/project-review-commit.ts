import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { projectApprovalRules, projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { sqliteErrorName, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import type { ProjectReviewCommit } from "./project-review-effect.js";

/**
 * Own-library one-time decision consumption table (`S-17`, s-own-library-decisions-1206 #3 Option A):
 * lives inside a partition plugin's own WAL library (`molis_consumed_decisions`), hidden from plugin SQL by
 * `nativeSqliteOwnerBoundary`, and commits atomically with the plugin's business write so a decision can never be reused.
 */
export const PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS molis_consumed_decisions (
    decision_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL UNIQUE,
    consumed_at TEXT NOT NULL
  );
`;

/** Both writers join the immutable platform record to the transaction applying the owner's change. */
export function commitProjectReview(db: SqliteDatabase, held: ProjectReviewCommit, check: () => void): ProjectTrustedDecision {
  const { project_id } = held.command.reference.owner;
  const { actor_id, entry } = held;
  if (projectApprovalRules(db, project_id).read(false).revision !== held.rulesRevision) {
    throw new ActionError("actions.conflict", "Project approval rules changed", { text_key: "workbench.project.error.rules-changed" });
  }
  const { record, replayed } = projectReviewDecisions(db, project_id).commit(held.command, { actor_id,
    source: { kind: "person", actor_id, entry } }, held.frozenChoice, held.review, new Date().toISOString(), check, held.decisionId);
  if (replayed) throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.project.error.decided" });
  return record;
}

/** Validates a person's reviewed decision against the project's approval rules and decision ledger before consuming it in a partition library's WAL transaction. */
export function prepareProjectReview(projectDb: SqliteDatabase, held: ProjectReviewCommit, check: () => void): ProjectTrustedDecision {
  const { project_id } = held.command.reference.owner;
  const { actor_id, entry } = held;
  if (projectApprovalRules(projectDb, project_id).read(false).revision !== held.rulesRevision) {
    throw new ActionError("actions.conflict", "Project approval rules changed", { text_key: "workbench.project.error.rules-changed" });
  }
  return projectReviewDecisions(projectDb, project_id).prepare(held.command, { actor_id,
    source: { kind: "person", actor_id, entry } }, held.frozenChoice, held.review, new Date().toISOString(), check, held.decisionId);
}

/** Records one-time decision consumption inside the plugin's own WAL transaction; duplicate decision/request/request_key throws `actions.conflict`. */
export function recordConsumedDecision(pluginDb: { prepare(sql: string): { run(...params: unknown[]): unknown } }, record: ProjectTrustedDecision): void {
  try {
    pluginDb.prepare(`INSERT INTO molis_consumed_decisions (decision_id, request_id, request_key, consumed_at) VALUES (?, ?, ?, ?)`)
      .run(record.decision_id, record.reference.id, record.request_key, record.decided_at);
  } catch (error) {
    if (sqliteErrorName(error) === "SQLITE_CONSTRAINT") throw new ActionError("actions.conflict", "Decision already committed", { text_key: "workbench.project.error.decided" });
    throw error;
  }
}

/** Persists the immutable platform decision record (with frozen outcome digest, when declared) into `molis-work.db` once the plugin's WAL transaction has committed. */
export function persistProjectReview(projectDb: SqliteDatabase, record: ProjectTrustedDecision): void {
  projectReviewDecisions(projectDb, record.reference.owner.project_id).persist(record);
}
