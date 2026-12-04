import type { HomeStoreDeclaration, SqliteBaseline } from "@molis-ai/molis-work-storage";
import { judgmentConfigJournal } from './replication.js';

/**
 * The Functions baseline registered as `FUNCTIONS_HOME_STORE` defines the schema for new stores and the expected
 * version and column order for existing stores.
 * Current schema (PG-032 P2, S-90): `function_judgments.install_id` names the plugin installation that recorded a judgment through
 * `services.judgments` and is empty for a judgment the Host recorded itself; a plugin reads and loses only its own.
 * A rule is one row, live once saved (batch 113 A, D-16). `function_deletions` keeps who deleted which rule id where, never its content: only
 * that caller, in that project, may save the same id back (undo); a caller's next deletion there replaces the row.
 */
export const FUNCTIONS_STORE_BASELINE: SqliteBaseline = { version: 1, schema: `
  CREATE TABLE functions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    function_key TEXT NOT NULL UNIQUE,
    primitive TEXT NOT NULL,
    model TEXT NOT NULL,
    instructions TEXT NOT NULL,
    criteria_json TEXT NOT NULL,
    config_hash TEXT NOT NULL,
    last_preview_json TEXT,
    samples_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    scene_id TEXT,
    subject_kinds_json TEXT NOT NULL DEFAULT '[]',
    scene_map_json TEXT NOT NULL DEFAULT '{}',
    scene_version INTEGER,
    scene_provider_id TEXT,
    action_map_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE function_judgments (
    judgment_id TEXT PRIMARY KEY,
    function_key TEXT NOT NULL,
    function_config_hash TEXT,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    scene_id TEXT,
    outcome TEXT NOT NULL,
    suggested_json TEXT NOT NULL,
    error_code TEXT,
    created_at TEXT NOT NULL,
    scene_provenance_json TEXT,
    recommended_actions_json TEXT,
    install_id TEXT
  );
  CREATE INDEX function_judgments_subject_idx
    ON function_judgments(subject_kind, subject_id, project_id, created_at);
  CREATE TABLE function_scene_bindings (
    scene_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    action_binding_json TEXT NOT NULL,
    binding_revision TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scene_id, project_id)
  );
  CREATE TABLE function_deletions (
    id TEXT PRIMARY KEY,
    function_key TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    deleted_at TEXT NOT NULL
  );
  CREATE INDEX function_deletions_actor_idx ON function_deletions(actor_id, project_id);
` + judgmentConfigJournal.schema };

export const FUNCTIONS_HOME_STORE: HomeStoreDeclaration = { path: "functions", library: { baseline: FUNCTIONS_STORE_BASELINE } };
