import type { DatabaseSync } from 'node:sqlite';
import { namespacedReplicaDatabase, personalConfigJournal, personalConfigReplica, readReplicaExtras, writeReplicaExtras } from '@molis-ai/molis-work-sync-journal';
import { functionsErrors } from './keys.js';
import { buildRecord, insert, readRuleDefinition, readRuleDefinitionWithExtras } from './record-rows.js';

const namespace = 'personal_judgment_rules';
export const judgmentConfigJournal = personalConfigJournal(namespace, 'functions', row => `${row}.id`, row => `${row}.id NOT LIKE 'declared:%'`);
const invalid = () => functionsErrors.invalid('Invalid synced judgment rule', { key: 'common.error.invalid' });
const validId = (value: string) => /^[A-Za-z0-9_.-]{1,160}$/u.test(value);
const COLUMNS = `name,function_key,primitive,model,instructions,criteria_json,scene_id,scene_version,scene_provider_id,
  subject_kinds_json,scene_map_json,action_map_json,created_at`;

function parseJsonField(value: unknown): unknown {
  try { return JSON.parse(String(value)); } catch { throw invalid(); }
}

function rowToDefinition(row: Record<string, unknown>) {
  const { criteria_json, subject_kinds_json, scene_map_json, action_map_json, ...values } = row;
  return readRuleDefinition({ ...values, criteria: parseJsonField(criteria_json), subject_kinds: parseJsonField(subject_kinds_json),
    scene_map: parseJsonField(scene_map_json), action_map: parseJsonField(action_map_json) });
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
      const row = db.prepare('SELECT updated_at,config_hash,last_preview_json FROM functions WHERE id=?').get(id) as Record<string, unknown> | undefined;
      if (data === null) {
        db.prepare('DELETE FROM functions WHERE id=?').run(id);
        writeReplicaExtras(replicaDb, id, undefined);
        return;
      }
      const { definition: incoming, extras } = readRuleDefinitionWithExtras(data);
      const keyOwner = db.prepare('SELECT id FROM functions WHERE function_key=? AND id<>?').get(incoming.function_key, id);
      if (keyOwner) throw functionsErrors.key_conflict('Function key already in use', { key: 'common.error.invalid' });
      const record = buildRecord({ ...incoming, id,
        updated_at: new Date(Math.max(Date.now(), Date.parse(String(row?.updated_at ?? incoming.created_at)) + 1)).toISOString(),
        last_preview: null, samples: [], });
      if (!row) {
        insert(db, record);
      } else {
        db.prepare(`UPDATE functions SET name=?,function_key=?,primitive=?,model=?,instructions=?,criteria_json=?,
          scene_id=?,scene_version=?,scene_provider_id=?,subject_kinds_json=?,scene_map_json=?,action_map_json=?,
          config_hash=?,last_preview_json=?,created_at=?,updated_at=? WHERE id=?`).run(
            record.name, record.function_key, record.primitive, record.model, record.instructions,
            JSON.stringify(record.criteria), record.scene_id, record.scene_version ?? null, record.scene_provider_id ?? null,
            JSON.stringify(record.subject_kinds), JSON.stringify(record.scene_map), JSON.stringify(record.action_map),
            record.config_hash, record.config_hash === row.config_hash && typeof row.last_preview_json === 'string' ? row.last_preview_json : null,
            record.created_at, record.updated_at, id);
      }
      writeReplicaExtras(replicaDb, id, Object.keys(extras).length > 0 ? extras : undefined);
    },
  });
}
