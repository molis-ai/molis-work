import type { HomeStoreDeclaration, HomeTables, SqliteBaseline } from "@molis-ai/molis-work-storage";
import { judgmentConfigJournal } from './replication.js';

/** judgments.project_id: '' = 不属于任何分区 (made outside every partition); the personal space is "personal", like any partition. */
const FUNCTIONS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS functions (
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
  CREATE TABLE IF NOT EXISTS function_judgments (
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
  CREATE INDEX IF NOT EXISTS function_judgments_subject_idx
    ON function_judgments(subject_kind, subject_id, project_id, created_at);
  CREATE TABLE IF NOT EXISTS function_scene_bindings (
    scene_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    action_binding_json TEXT NOT NULL,
    binding_revision TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scene_id, project_id)
  );
` + judgmentConfigJournal.schema;

/** Judgment rules, scene bindings, judgments, and config sync journal in `home/home.db` (`SLIM-05`). */
export const FUNCTIONS_STORE_BASELINE: SqliteBaseline = { version: 1, schema: FUNCTIONS_SCHEMA };

export const FUNCTIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "modules/judgment-rules",
  schema: FUNCTIONS_SCHEMA,
  forgetProject: {
    id: "functions",
    label: { key: "workbench.project-deletion.judgment-rules" },
    forget(db, projectId) {
      db.prepare("DELETE FROM function_scene_bindings WHERE project_id = ?").run(projectId);
      db.prepare("DELETE FROM function_judgments WHERE project_id = ?").run(projectId);
    },
  },
};

export const FUNCTIONS_HOME_STORE: HomeStoreDeclaration = { path: "home", library: { baseline: FUNCTIONS_STORE_BASELINE } };
