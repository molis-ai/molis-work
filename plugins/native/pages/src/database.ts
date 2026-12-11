import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** The Pages baseline defines the schema for new stores and the expected version and column order for existing stores. */
const PAGES_SCHEMA = `
 CREATE TABLE pages_editor_versions(id TEXT PRIMARY KEY,version INTEGER NOT NULL);
  CREATE TABLE pages (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    body_json TEXT NOT NULL,
    -- When each top-level block was added and last changed ({[block id]: {added_at_version, changed_at_version}}): what a save made on an older read merges by.
    block_stamps_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL,
    folder_id TEXT NOT NULL DEFAULT '',
    starred INTEGER NOT NULL DEFAULT 0,
    goal_id TEXT NOT NULL DEFAULT '',
    artifact_id TEXT NOT NULL DEFAULT '',
    artifact_version INTEGER NOT NULL DEFAULT 0,
    publication_pending_json TEXT
  );
  CREATE TABLE page_comments (page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE, thread_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(page_id,thread_id));
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE page_generations (request_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, record_json TEXT NOT NULL);
  CREATE INDEX pages_directory_order ON pages(-starred, -unixepoch(updated_at), lower(title), id);
  CREATE INDEX pages_folder_order ON folders(lower(title), id);
  CREATE INDEX pages_comment_order ON page_comments(page_id, created_at, thread_id);
  CREATE INDEX pages_generation_order ON page_generations(updated_at, request_id);
  -- What an edit by an agent or a workflow replaced, kept a while so the person can take that edit back (single use).
  CREATE TABLE page_changes (change_id TEXT PRIMARY KEY, page_id TEXT NOT NULL, to_version INTEGER NOT NULL, before_json TEXT NOT NULL, created_at TEXT NOT NULL);
  -- One-time creation tokens for pages.discard (C-08, Decision 88 / Ruling 28 D1): binds discard to the exact creation call and version.
  CREATE TABLE page_creations (token TEXT PRIMARY KEY, page_id TEXT NOT NULL, created_version INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE page_imports (request_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, document_ids_json TEXT NOT NULL, created_at TEXT NOT NULL);
`;
/**
 * Pages' library in each partition it is enabled in (`databases.partition`, U2): `<partition root>/libraries/<plugin_uuid>.db`, given to that
 * partition's instance as `services.database`. Deleting the partition deletes the file. A document's pinned 成果 version is published
 * through `services.artifacts` (`artifacts:write`) and recorded on its row.
 */
export const PAGES_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "pages.project-deletion.data" }, order: 10 }, version: 1,
  read_permission: "pages:read", write_permission: "pages:write", schema: PAGES_SCHEMA };
