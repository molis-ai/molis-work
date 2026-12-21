import type { ProjectDeletionReceipt, ProjectDeletionStep } from "@molis-ai/molis-work-contracts/modules/projects";
import { nullableText, numeric, text, type ProjectsSqliteDatabase, type Row } from "./sqlite.js";

export interface StoredProjectDeletion extends ProjectDeletionReceipt {
  idempotency_key: string;
  request_fingerprint: string;
  staged_directory: string;
}

export interface ProjectDeletionSteps {
  /** Records one pending step for each owner, in the order they run. */
  begin(deletionId: string, ownerIds: readonly string[]): void;
  settle(deletionId: string, ownerId: string, input: { state: ProjectDeletionStep["state"]; error: string | null }): void;
  list(deletionId: string): ProjectDeletionStep[];
}

/** One row for each owner of project data in the Home that must clear it after a deletion committed. */
export function createDeletionStepsSchema(db: ProjectsSqliteDatabase): void {
  db.exec(`CREATE TABLE IF NOT EXISTS project_deletion_steps (
    deletion_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'complete')),
    error TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (deletion_id, owner_id)
  );`);
}

function mapStoredProjectDeletion(row: Row): StoredProjectDeletion {
  return {
    deletion_id: text(row.deletion_id), actor_id: text(row.actor_id),
    idempotency_key: text(row.idempotency_key), request_fingerprint: text(row.request_fingerprint),
    project_id: text(row.project_id), display_name: text(row.display_name),
    staged_directory: text(row.staged_directory), deleted_binding_count: numeric(row.deleted_binding_count),
    cleanup_state: text(row.cleanup_state) as StoredProjectDeletion["cleanup_state"],
    cleanup_error: nullableText(row.cleanup_error), deleted_at: text(row.deleted_at), cleaned_at: nullableText(row.cleaned_at),
  };
}

export function deletionRecord(record: StoredProjectDeletion): ProjectDeletionReceipt {
  return {
    deletion_id: record.deletion_id, project_id: record.project_id, display_name: record.display_name,
    actor_id: record.actor_id, deleted_binding_count: record.deleted_binding_count,
    cleanup_state: record.cleanup_state, cleanup_error: record.cleanup_error,
    deleted_at: record.deleted_at, cleaned_at: record.cleaned_at,
  };
}

/** The deletion receipts stored in `project_deletions`. */
export function createProjectDeletionsStore(db: ProjectsSqliteDatabase) {
  const findRow = (sql: string, ...params: unknown[]) => {
    const row = db.prepare(sql).get(...params) as Row | undefined;
    return row ? mapStoredProjectDeletion(row) : null;
  };
  return {
    findDeletion: (actorId: string, idempotencyKey: string) =>
      findRow("SELECT * FROM project_deletions WHERE actor_id = ? AND idempotency_key = ?", actorId, idempotencyKey),
    getDeletion: (deletionId: string) =>
      findRow("SELECT * FROM project_deletions WHERE deletion_id = ?", deletionId),
    listProjectDeletions: (): ProjectDeletionReceipt[] =>
      (db.prepare("SELECT * FROM project_deletions ORDER BY deleted_at DESC, deletion_id DESC").all() as Row[])
        .map(row => deletionRecord(mapStoredProjectDeletion(row))),
    insertDeletion(record: StoredProjectDeletion): void {
      db.prepare(`INSERT INTO project_deletions (
        deletion_id, actor_id, idempotency_key, request_fingerprint,
        project_id, display_name, staged_directory, deleted_binding_count,
        cleanup_state, cleanup_error, deleted_at, cleaned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        record.deletion_id, record.actor_id, record.idempotency_key, record.request_fingerprint,
        record.project_id, record.display_name, record.staged_directory, record.deleted_binding_count,
        record.cleanup_state, record.cleanup_error, record.deleted_at, record.cleaned_at,
      );
    },
    updateDeletionCleanup(deletionId: string, input: { state: "complete" | "pending"; error: string | null; cleaned_at: string | null }): void {
      db.prepare("UPDATE project_deletions SET cleanup_state = ?, cleanup_error = ?, cleaned_at = ? WHERE deletion_id = ?")
        .run(input.state, input.error, input.cleaned_at, deletionId);
    },
  };
}

/** Tracks each data owner's clean-up step after a project deletion committed so failed steps retry from the receipt. */
export function createDeletionSteps(db: ProjectsSqliteDatabase, now: () => string): ProjectDeletionSteps {
  return {
    begin(deletionId, ownerIds) {
      const insert = db.prepare(
        "INSERT INTO project_deletion_steps (deletion_id, owner_id, position, state, error, updated_at) VALUES (?, ?, ?, 'pending', NULL, ?)",
      );
      const at = now();
      ownerIds.forEach((ownerId, position) => insert.run(deletionId, ownerId, position, at));
    },
    settle(deletionId, ownerId, input) {
      db.prepare("UPDATE project_deletion_steps SET state = ?, error = ?, updated_at = ? WHERE deletion_id = ? AND owner_id = ?")
        .run(input.state, input.error, now(), deletionId, ownerId);
    },
    list(deletionId) {
      return (db.prepare("SELECT owner_id, state, error, updated_at FROM project_deletion_steps WHERE deletion_id = ? ORDER BY position, owner_id")
        .all(deletionId) as Row[]).map(row => ({
        owner_id: text(row.owner_id), state: text(row.state) as ProjectDeletionStep["state"],
        error: nullableText(row.error), updated_at: text(row.updated_at),
      }));
    },
  };
}
