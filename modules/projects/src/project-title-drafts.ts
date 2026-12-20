import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectsSqliteDatabase } from "./sqlite.js";

/** A draft refers to a project event and disappears when its outgoing change is acknowledged. */
export function createTeamProjectTitleDraftSchema(db: Pick<ProjectsSqliteDatabase, "exec">): void {
  db.exec(`CREATE TABLE IF NOT EXISTS team_project_title_drafts (
    change_seq INTEGER PRIMARY KEY REFERENCES project_catalog_replica_changes(seq) ON DELETE CASCADE,
    event_id TEXT NOT NULL UNIQUE REFERENCES project_events(event_id) ON DELETE CASCADE
  )`);
}

export function markTeamProjectTitleDraft(db: Pick<ProjectsSqliteDatabase, "prepare">, projectId: string, eventId: string): void {
  const result = db.prepare(`INSERT INTO team_project_title_drafts (change_seq,event_id)
    SELECT seq, ? FROM project_catalog_replica_changes WHERE key=? ORDER BY seq DESC LIMIT 1`).run(eventId, projectId);
  if (!result.changes) throw new ActionError("projects.team_draft_queue_missing", "TEAM_DRAFT_QUEUE_MISSING", { kind: "internal", text_key: "common.error.internal" });
}

interface PendingTeamProjectTitle {
  project_id: string;
  revision: number;
  previous: string;
  title: string;
}

export function pendingTeamProjectTitleRevisions(db: Pick<ProjectsSqliteDatabase, "prepare">): PendingTeamProjectTitle[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_project_title_drafts'").get()) return [];
  return db.prepare(`SELECT event.project_id, draft.change_seq AS revision,
      CASE event.type WHEN 'project.created' THEN '' ELSE json_extract(event.payload_json, '$.previous_display_name') END AS previous,
      json_extract(event.payload_json, '$.display_name') AS title
    FROM team_project_title_drafts draft
    JOIN project_events event ON event.event_id=draft.event_id AND event.type IN ('project.created','project.renamed')
    JOIN project_catalog_replica_changes queue ON queue.seq=draft.change_seq AND queue.key=event.project_id
    ORDER BY draft.change_seq`).all() as PendingTeamProjectTitle[];
}
