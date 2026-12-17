import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { syncSectionsTracking } from '@molis-ai/molis-work-plugin-sdk';
import { sectionsPlatformPrelude, sectionsPlatformSchema } from './plugin-sync-sections.js';
import { createHash } from 'node:crypto';
import type { PluginManifest, PluginDatabaseDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin';
import { CONTEXT_LEDGER_SCHEMA } from '@molis-ai/molis-work-module-context-ledger';
import { type PluginProjectDatabaseRecord } from '@molis-ai/molis-work-plugin-runtime';
import { assertPluginSyncDeclarations } from '@molis-ai/molis-work-module-sync-replication';
import { FIXED_VERSIONS_SCHEMA_SQL, FIXED_VERSIONS_TABLE, PLUGIN_JOURNAL_SCHEMA_SQL, describeSqliteBaseline, sqliteBaselineTriggers, assertSqliteBaselineTriggers } from '@molis-ai/molis-work-storage';
import { replicaMarkSql, replicaSchemaSql, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { compileSyncTrackingSql, compileAggregateTrackingSql } from '@molis-ai/molis-work-module-sync-replication';
import { PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL } from './project-review-commit.js';

/** Stable across activations, isolated by plugin UUID and collection: the same identity as the cloud namespace. */
export function pluginSyncNamespace(manifest: PluginManifest, collectionId: string): string {
  if (!manifest.sync?.collections.some(row => row.id === collectionId)) throw new Error('SYNC_COLLECTION_NOT_DECLARED');
  return journalNamespace(manifest, collectionId);
}

function journalNamespace(manifest: PluginManifest, collectionId: string): string {
  return 'sync_' + createHash('sha256').update(JSON.stringify([manifest.plugin_uuid, collectionId])).digest('hex').slice(0, 28);
}

// Plugin collection ids must start with a letter. Only the Host can bind this namespace, even for an owner without business sync.
export const fixedVersionsCollection = { id: '@fixed_versions', title: '固定版本', schema_version: 1, requires: [] } as const;
export const fixedVersionsNamespace = (manifest: PluginManifest) => journalNamespace(manifest, fixedVersionsCollection.id);
export const keepsFixedVersions = (manifest: PluginManifest) =>
  !!manifest.databases?.partition && !!manifest.artifacts?.produces?.length;

/** A collection is admitted against the declared partition library. */
export function pluginSyncLibraryManifest(manifest: PluginManifest, declaration: PluginDatabaseDeclaration): PluginManifest {
  const partition = manifest.databases?.partition;
  const matches = partition !== undefined && (partition === declaration || (partition.version === declaration.version && partition.schema === declaration.schema));
  if (!matches) throw new Error('SYNC_LIBRARY_NOT_DECLARED');
  if (manifest.sync?.collections.some(row => row.id === fixedVersionsCollection.id))
    throw new ActionError('actions.forbidden', 'The fixed version sync collection is reserved for the platform', { text_key: 'common.error.forbidden' });
  const collections = (manifest.sync?.collections ?? []).filter(collection =>
    !collection.private_document && !collection.owner_document);
  return {...manifest, ...(manifest.sync ? {sync: {...manifest.sync, collections}} : {})};
}

/** Platform technical tables are part of the whole current library baseline, never created by an adapter. */
export function pluginSyncDatabaseDeclaration<T extends PluginDatabaseDeclaration>(manifest: PluginManifest, declaration: T): T {
  manifest = pluginSyncLibraryManifest(manifest, declaration);
  assertPluginSyncDeclarations(manifest, pluginSyncBusinessTables(declaration));
  const businessObjects = Object.entries(businessShape(declaration).tables).flatMap(([table, shape]) => [table, ...shape.indexes.map(index => index.name)]);
  businessObjects.push(...sqliteBaselineTriggers(declaration.schema).keys());
  const isPartition = manifest.databases?.partition !== undefined
    && (manifest.databases.partition === declaration || (manifest.databases.partition.version === declaration.version && manifest.databases.partition.schema === declaration.schema));
  const needsConsumedDecisions = isPartition && (
    (manifest.actions ?? []).some(entry => entry.action.requires_trusted_decision === true)
    || (manifest.sync?.collections ?? []).some(collection => Boolean(collection.approval_outcomes?.length))
  );
  const checkNamespace = (namespace: string) => {
    if (businessObjects.some(name => name.toLowerCase().startsWith(namespace + '_'))) throw new Error('SYNC_TECHNICAL_NAME_RESERVED');
    return namespace;
  };
  const platformTables = [
    ...(isPartition ? [PLUGIN_JOURNAL_SCHEMA_SQL, CONTEXT_LEDGER_SCHEMA.replace(/CREATE (TABLE|INDEX) /g, "CREATE $1 IF NOT EXISTS ")] : []),
    ...(needsConsumedDecisions ? [PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL] : []),
    ...(keepsFixedVersions(manifest) ? [FIXED_VERSIONS_SCHEMA_SQL, fixedVersionsJournal(checkNamespace(fixedVersionsNamespace(manifest)))] : []),
  ];
  const technical = [...platformTables, ...(manifest.sync?.collections ?? []).map(collection => {
    const namespace = checkNamespace(pluginSyncNamespace(manifest, collection.id));
    return pluginSyncJournalSchema(namespace) + '\n' + compileSyncTrackingSql(collection.tracking ?? (collection.sections ? syncSectionsTracking(collection.sections) : []), namespace) + '\n' + compileAggregateTrackingSql(collection.aggregates ?? [], namespace) + '\n' + sectionsPlatformSchema(manifest, collection.id, namespace);
  })].join('\n');
  const base = declaration.schema.trimEnd();
  return technical ? { ...declaration, schema: base + (base.endsWith(';') ? '\n' : ';\n') + technical } : declaration;
}

// The runtime prefixes every key with the verified partition. A withdrawal is an update of the same immutable version;
// a deletion is the version leaving with its object, which another partition then records.
function fixedVersionsJournal(namespace: string): string {
  const mark = replicaMarkSql('NEW.version_uuid', '1=1', namespace), gone = replicaMarkSql('OLD.version_uuid', '1=1', namespace);
  return pluginSyncJournalSchema(namespace) + `
CREATE TRIGGER ${namespace}_fix AFTER INSERT ON ${FIXED_VERSIONS_TABLE} BEGIN ${mark} END;
CREATE TRIGGER ${namespace}_change AFTER UPDATE ON ${FIXED_VERSIONS_TABLE}
  WHEN OLD.ordinal IS NOT NEW.ordinal OR OLD.withdrawn_at IS NOT NEW.withdrawn_at BEGIN ${mark} END;
CREATE TRIGGER ${namespace}_gone AFTER DELETE ON ${FIXED_VERSIONS_TABLE} BEGIN ${gone} END;`;
}

function pluginSyncJournalSchema(namespace: string): string {
  return replicaSchemaSql(namespace) + `
CREATE TABLE IF NOT EXISTS ${namespace}_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ${namespace}_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT OR IGNORE INTO ${namespace}_context(id,project_id) VALUES(1,NULL);
INSERT OR IGNORE INTO ${namespace}_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));`;
}


const shapes = new Map<string, ReturnType<typeof describeSqliteBaseline>>();
function businessShape(declaration: PluginDatabaseDeclaration) {
  const cacheKey = createHash('sha256').update(declaration.schema).digest('hex');
  let shape = shapes.get(cacheKey);
  if (!shape) { shape = describeSqliteBaseline(declaration); shapes.set(cacheKey, shape); }
  return shape;
}
let platformTables: ReadonlySet<string> | undefined;
export function pluginSyncBusinessTables(declaration: PluginDatabaseDeclaration): ReadonlyMap<string, ReadonlySet<string>> {
  const shape = businessShape(declaration);
  // R8 C-11: an author's DDL cannot turn the platform's journal, ledger or approval records into portable business rows.
  platformTables ??= new Set(Object.keys(describeSqliteBaseline({version: declaration.version,
    schema: [PLUGIN_JOURNAL_SCHEMA_SQL, CONTEXT_LEDGER_SCHEMA, PLUGIN_CONSUMED_DECISIONS_SCHEMA_SQL, FIXED_VERSIONS_SCHEMA_SQL].join('\n')}).tables));
  if (Object.keys(shape.tables).some(name => platformTables!.has(name.toLowerCase())))
    throw new ActionError('actions.forbidden', 'A plugin sync collection cannot own platform tables', { text_key: 'common.error.forbidden' });
  // C-11: names remapped by the replica connection cannot also be portable business tables.
  return new Map(Object.entries(shape.tables).filter(([name]) => name !== 'molis_storage_space' && !name.startsWith('replica_') && name !== 'aggregate_editor_versions' && name !== 'sync_context')
    .map(([name, table]) => [name, new Set(table.columns.map(column => column.name))]));
}

/** Normal plugin SQL never receives the technical tables, including through a guessed name. */
export function pluginSyncBusinessRecord(manifest: PluginManifest, declaration: PluginDatabaseDeclaration): PluginProjectDatabaseRecord {
  return { plugin_id: manifest.plugin_uuid, version: declaration.version, created_at: '', objects: [...pluginSyncBusinessTables(declaration).keys()] };
}

export function pluginSyncDatabase(db: ReplicaDatabase, namespace: string): ReplicaDatabase {
  const sql = (value: string) => value.replace(/\breplica_/gu, namespace + '_replica_')
    .replace(/\baggregate_editor_versions\b/gu, namespace + '_aggregate_editor_versions')
    .replace(/\bsync_context\b/gu, namespace + '_context');
  return { exec: text => db.exec(sql(text)), prepare: text => db.prepare(sql(text)) };
}

/** Compare compiled triggers to the actual baseline before registering their narrowly scoped SQL effects. */
export function pluginSyncTriggers(db: ReplicaDatabase, declaration: PluginDatabaseDeclaration, manifest: PluginManifest, businessSchema: string): ReadonlyMap<string, string> {
  const business = sqliteBaselineTriggers(businessSchema);
  const triggers = new Map([...sqliteBaselineTriggers(declaration.schema, sectionsPlatformPrelude(manifest))].filter(([name]) => !business.has(name)));
  assertSqliteBaselineTriggers(db, triggers);
  return triggers;
}

/** The project belongs to the open library, never to a plugin argument or incoming envelope. */
export function bindPluginSyncProject(db: ReplicaDatabase, manifest: PluginManifest, projectId?: string): void {
  const namespaces = (manifest.sync?.collections ?? []).map(collection => pluginSyncNamespace(manifest, collection.id));
  if (keepsFixedVersions(manifest)) namespaces.push(fixedVersionsNamespace(manifest));
  for (const namespace of namespaces) {
    const row = db.prepare(`SELECT project_id FROM ${namespace}_context WHERE id=1`).get();
    if (!row) throw new Error('SYNC_LIBRARY_CONTEXT_MISSING');
    if (row.project_id !== null && row.project_id !== (projectId ?? null)) throw new Error('SYNC_LIBRARY_PROJECT_MISMATCH');
    if (projectId && row.project_id === null) db.prepare(`UPDATE ${namespace}_context SET project_id=? WHERE id=1 AND project_id IS NULL`).run(projectId);
    if (!db.prepare(`SELECT device FROM ${namespace}_replica_state WHERE id=1`).get()) throw new Error('SYNC_LIBRARY_STATE_MISSING');
  }
}
