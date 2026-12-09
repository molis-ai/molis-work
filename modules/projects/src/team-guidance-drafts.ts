import type { DatabaseSync } from "node:sqlite";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SqliteDatabase } from "@molis-ai/molis-work-storage";

/** Only the local guidance command calls this. The verified upload receipt removes the exact queued prefix. */
export function recordTeamGuidanceRevision(db: SqliteDatabase, revisionId: string, projectId: string, actor: string) {
  if (actor !== LOCAL_PERSON_ACTOR_ID) return;
  db.exec(`CREATE TABLE IF NOT EXISTS team_guidance_drafts (
    change_seq INTEGER PRIMARY KEY REFERENCES project_guidance_replica_changes(seq) ON DELETE CASCADE,
    revision_id TEXT NOT NULL UNIQUE)`);
  const row = db.prepare(`SELECT max(seq) AS seq FROM project_guidance_replica_changes WHERE key=json_array(?,'project_guidance',?)`).get(projectId, projectId) as {seq: number|null};
  if (!row.seq) throw new Error("TEAM_DRAFT_QUEUE_MISSING");
  db.prepare("INSERT INTO team_guidance_drafts(change_seq,revision_id) VALUES (?,?)").run(row.seq, revisionId);
}

export function pendingTeamGuidanceRevisions(db: Pick<DatabaseSync, "prepare">) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_guidance_drafts'").get()) return [];
  return db.prepare(`SELECT r.project_id, r.guidance_id, r.revision, r.content, base.content AS previous, r.reason
    FROM team_guidance_drafts d JOIN project_guidance_replica_changes c ON c.seq=d.change_seq
    JOIN guidance_revisions r ON r.revision_id=d.revision_id
    LEFT JOIN guidance_revisions base ON base.guidance_id=r.guidance_id AND base.revision=r.revision-1
    WHERE r.changed_by=? ORDER BY d.change_seq`).all(LOCAL_PERSON_ACTOR_ID);
}
