export const CHARACTER_ROLE_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS character_origins (
  character_id TEXT PRIMARY KEY, owner_actor_id TEXT NOT NULL, origin TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS character_members (
  member_id TEXT PRIMARY KEY, owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, character_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled', 'removed')),
  sections TEXT NOT NULL, origin TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS character_members_live ON character_members (owner_actor_id, project_id, character_id) WHERE state != 'removed';
CREATE TABLE IF NOT EXISTS character_defaults (
  owner_actor_id TEXT NOT NULL, project_id TEXT NOT NULL, selection TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, project_id)
);
-- As in character_defaults.project_id, the empty key belongs to the person and every partition uses its id.
CREATE TABLE IF NOT EXISTS character_adoptions (
  owner_actor_id TEXT NOT NULL, scope TEXT NOT NULL, request_id TEXT NOT NULL, request_digest TEXT NOT NULL, receipt TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (owner_actor_id, scope, request_id)
);`;
