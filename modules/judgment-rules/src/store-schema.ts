import type { DatabaseSync } from "node:sqlite";
import type { HomeTables, SqliteBaseline } from "@molis-ai/molis-work-storage";
import { namespacedReplicaDatabase, personalConfigJournal, personalConfigReplica, readReplicaExtras, writeReplicaExtras } from "@molis-ai/molis-work-sync-journal";
import { functionsErrors } from "./keys.js";
import { buildRecord, insertRuleRow, readRuleDefinitionWithExtras, updateRuleRow } from "./records.js";

const namespace = "personal_judgment_rules";
const judgmentConfigJournal = personalConfigJournal(namespace, "functions", row => `${row}.id`, row => `${row}.id NOT LIKE 'declared:%'`);
const invalid = () => functionsErrors.invalid("Invalid synced judgment rule", { key: "common.error.invalid" });
const validId = (value: string) => /^[A-Za-z0-9_.-]{1,160}$/u.test(value);
const COLUMNS = `name,function_key,primitive,model,instructions,criteria_json,scene_id,scene_version,scene_provider_id,
  subject_kinds_json,scene_map_json,action_map_json,created_at`;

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

function parseJsonField(value: unknown): unknown {
  try { return JSON.parse(String(value)); } catch { throw invalid(); }
}

function rowToDefinition(row: Record<string, unknown>) {
  const { criteria_json, subject_kinds_json, scene_map_json, action_map_json, ...values } = row;
  return readRuleDefinitionWithExtras({ ...values, criteria: parseJsonField(criteria_json), subject_kinds: parseJsonField(subject_kinds_json),
    scene_map: parseJsonField(scene_map_json), action_map: parseJsonField(action_map_json) }).definition;
}

export function judgmentConfigReplica(db: DatabaseSync, spaceId: string, authorize: () => void) {
  const replicaDb = namespacedReplicaDatabase(db, namespace);
  return personalConfigReplica(db, namespace, { spaceId, authorize }, {
    maximumBytes: 96 * 1024,
    key(id) { if (!validId(id)) throw invalid(); },
    read(id) {
      const row = db.prepare(`SELECT ${COLUMNS} FROM functions WHERE id=?`).get(id) as Record<string, unknown> | undefined;
      if (!row) return null;
      const definition = rowToDefinition(row);
      const extras = readReplicaExtras(replicaDb, id);
      return extras ? { ...extras, ...definition } : definition;
    },
    readReceived(_id, data) {
      const { definition, extras } = readRuleDefinitionWithExtras(data);
      return Object.keys(extras).length > 0 ? { ...extras, ...definition } : definition;
    },
    apply(id, data) {
      const row = db.prepare("SELECT updated_at,config_hash,last_preview_json FROM functions WHERE id=?").get(id) as Record<string, unknown> | undefined;
      if (data === null) {
        db.prepare("DELETE FROM functions WHERE id=?").run(id);
        writeReplicaExtras(replicaDb, id, undefined);
        return;
      }
      const { definition: incoming, extras } = readRuleDefinitionWithExtras(data);
      const keyOwner = db.prepare("SELECT id FROM functions WHERE function_key=? AND id<>?").get(incoming.function_key, id);
      if (keyOwner) throw functionsErrors.key_conflict("Function key already in use", { key: "common.error.invalid" });
      const record = buildRecord({ ...incoming, id,
        updated_at: new Date(Math.max(Date.now(), Date.parse(String(row?.updated_at ?? incoming.created_at)) + 1)).toISOString(),
        last_preview: null, samples: [] });
      if (!row) insertRuleRow(db, record);
      else updateRuleRow(db, record, record.config_hash === row.config_hash && typeof row.last_preview_json === "string" ? row.last_preview_json : null);
      writeReplicaExtras(replicaDb, id, Object.keys(extras).length > 0 ? extras : undefined);
    },
  });
}
