import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { createProjectDeletionsStore } from "./deletions.js";
import { createDeletionStepsSchema } from "./deletions.js";
import type { createProjectRecordsStore } from "./project-service.js";
import { createProjectRecycleSchema } from "./recycle.js";
import { hasTable, withReadTransaction, withTransaction, type ProjectsSqliteDatabase } from "./sqlite.js";
import type { createWorkspaceStore } from "./workspace.js";

/** The catalog database's table families wired together under one transaction boundary. */
export interface ProjectsRepository {
  readonly db: ProjectsSqliteDatabase;
  readonly projects: ReturnType<typeof createProjectRecordsStore>;
  readonly workspaces: ReturnType<typeof createWorkspaceStore>;
  readonly deletions: ReturnType<typeof createProjectDeletionsStore>;
  transaction<T>(operation: () => T): T;
  readTransaction<T>(operation: () => T): T;
}

export function createRepositoryHandle(
  db: ProjectsSqliteDatabase,
  projects: ProjectsRepository["projects"],
  workspaces: ProjectsRepository["workspaces"],
  deletions: ProjectsRepository["deletions"],
): ProjectsRepository {
  return {
    db,
    projects,
    workspaces,
    deletions,
    transaction: (operation) => withTransaction(db, operation),
    readTransaction: (operation) => withReadTransaction(db, operation),
  };
}

const WORKSPACE_MEMBERSHIPS_SQL = `
    CREATE TABLE IF NOT EXISTS workspace_project_memberships (
      membership_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
      bound_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, project_id)
    );
    CREATE INDEX IF NOT EXISTS workspace_project_memberships_project_idx
      ON workspace_project_memberships(project_id, workspace_id);
    CREATE UNIQUE INDEX IF NOT EXISTS workspace_project_memberships_one_default_idx
      ON workspace_project_memberships(project_id) WHERE is_default = 1;
`;

const WORKSPACE_SOURCE_LINKS_SQL = `
    CREATE TABLE IF NOT EXISTS workspace_source_links (
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      source_workspace_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id) ON DELETE CASCADE,
      bound_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, source_workspace_id)
    );
    CREATE INDEX IF NOT EXISTS workspace_source_links_workspace_idx
      ON workspace_source_links(workspace_id);
`;

const PROJECT_INSTRUCTION_SETTINGS_SQL = `
    CREATE TABLE IF NOT EXISTS project_instruction_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
      off INTEGER NOT NULL CHECK (off IN (0, 1)),
      confirmed_workspace_id TEXT,
      updated_at TEXT NOT NULL
    );
`;

export function createProjectsSchema(db: ProjectsSqliteDatabase): void {
  createDeletionStepsSchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      project_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('created')),
      data_class TEXT NOT NULL CHECK (data_class IN ('user')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS projects_display_name_idx
      ON projects(display_name COLLATE NOCASE, project_id);
    CREATE TABLE IF NOT EXISTS partition_plugins (
      partition_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      enabled_at TEXT NOT NULL,
      enabled_by TEXT NOT NULL,
      disabled_at TEXT,
      disabled_by TEXT,
      CHECK ((disabled_at IS NULL) = (disabled_by IS NULL)),
      PRIMARY KEY (partition_id, plugin_id)
    );
    CREATE TABLE IF NOT EXISTS partition_enablement (
      partition_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      changed_at TEXT NOT NULL,
      PRIMARY KEY (partition_id, plugin_id)
    );
    CREATE TABLE IF NOT EXISTS project_events (
      event_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS project_events_project_idx
      ON project_events(project_id, created_at, event_id);
    CREATE TABLE IF NOT EXISTS workspaces (
      workspace_id TEXT PRIMARY KEY,
      canonical_path TEXT NOT NULL UNIQUE,
      realpath_verified INTEGER NOT NULL CHECK (realpath_verified IN (0, 1)),
      display_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_deletions (
      deletion_id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      project_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      staged_directory TEXT NOT NULL,
      deleted_binding_count INTEGER NOT NULL,
      cleanup_state TEXT NOT NULL CHECK (cleanup_state IN ('complete', 'pending')),
      cleanup_error TEXT,
      deleted_at TEXT NOT NULL,
      cleaned_at TEXT,
      UNIQUE(actor_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS project_deletions_project_idx
      ON project_deletions(project_id, deleted_at, deletion_id);
  `);
  db.exec(WORKSPACE_MEMBERSHIPS_SQL);
  db.exec(WORKSPACE_SOURCE_LINKS_SQL);
  db.exec(PROJECT_INSTRUCTION_SETTINGS_SQL);
  createProjectRecycleSchema(db);
}

// --- Team project title drafts (disappear when their outgoing replica change is acknowledged) ---

export function createTeamProjectTitleDraftSchema(db: Pick<ProjectsSqliteDatabase, "exec">): void {
  db.exec(`CREATE TABLE IF NOT EXISTS team_project_title_drafts (
    change_seq INTEGER PRIMARY KEY REFERENCES project_catalog_replica_changes(seq) ON DELETE CASCADE,
    event_id TEXT NOT NULL UNIQUE REFERENCES project_events(event_id) ON DELETE CASCADE
  )`);
}

export function markTeamProjectTitleDraft(db: Pick<ProjectsSqliteDatabase, "prepare">, projectId: string, eventId: string): void {
  const result = db.prepare(`INSERT INTO team_project_title_drafts (change_seq,event_id)
    SELECT seq, ? FROM project_catalog_replica_changes WHERE key=? ORDER BY seq DESC LIMIT 1`).run(eventId, projectId);
  if (!result.changes) {
    throw new ActionError("projects.team_draft_queue_missing", "TEAM_DRAFT_QUEUE_MISSING", { kind: "internal", text_key: "common.error.internal" });
  }
}

interface PendingTeamProjectTitle {
  project_id: string;
  revision: number;
  previous: string;
  title: string;
}

export function pendingTeamProjectTitleRevisions(db: Pick<ProjectsSqliteDatabase, "prepare">): PendingTeamProjectTitle[] {
  if (!hasTable(db, "team_project_title_drafts")) return [];
  return db.prepare(`SELECT event.project_id, draft.change_seq AS revision,
      CASE event.type WHEN 'project.created' THEN '' ELSE json_extract(event.payload_json, '$.previous_display_name') END AS previous,
      json_extract(event.payload_json, '$.display_name') AS title
    FROM team_project_title_drafts draft
    JOIN project_events event ON event.event_id=draft.event_id AND event.type IN ('project.created','project.renamed')
    JOIN project_catalog_replica_changes queue ON queue.seq=draft.change_seq AND queue.key=event.project_id
    ORDER BY draft.change_seq`).all() as PendingTeamProjectTitle[];
}
