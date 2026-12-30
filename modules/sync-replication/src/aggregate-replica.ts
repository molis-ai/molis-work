import { ActionError, PERSONAL_SPACE_PROJECT_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import type { AggregateReplicaContext } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { SyncAggregateDeclaration, SyncAggregateDefinition as AggregateDefinition, SyncAggregateRecords as AggregateRecords, SyncPortableRow as PortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { ProjectCopyAsset, ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import { portableCell, readFields, readRow, splitFields, sqlPlaceholders } from '@molis-ai/molis-work-plugin-sdk';
import { readDatabaseSpace } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, hasReplicaHistory, hasReplicaStateRow, initializeReplica, readReplicaExtras, replicaDeletionSchemaSql, replicaMarkSql, replicaSchemaSql, replicaTransaction, seedReplicaStateSql, syncError, writeReplicaExtras, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { putProperty } from './replica-primitives.js';

export type { SyncPortableRow as PortableRow, SyncAggregateRecords as AggregateRecords, SyncAggregateDefinition as AggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
export type { AggregateReplicaContext } from '@molis-ai/molis-work-contracts/platform/plugin-registration';

const identifier = (value: string): string => {
  if (!/^[a-z][a-z0-9_]*$/u.test(value)) throw new ActionError('sync.invalid_aggregate_identifier', 'Invalid aggregate tracking identifier', { kind: 'internal', text_key: 'common.error.internal' });
  return value;
};
const prefix = (namespace?: string) => namespace ? `${identifier(namespace)}_` : '';
/**
 * A root row names its project in a library shared by every project. A partition's own library (`databases.partition`) is that
 * partition's alone: its rows name none, and the key's project is the one the platform bound the library to.
 */
const aggregateNamesProject = (d: Pick<SyncAggregateDeclaration, 'columns'>): boolean => d.columns.includes('project_id');
/** SQL subquery selecting the bound project id from a collection's context row (defaulting to the namespaced view `sync_context`). */
export function collectionContextProjectSql(namespace?: string): string {
  return `(SELECT project_id FROM ${namespace ? `${identifier(namespace)}_` : 'sync_'}context WHERE id=1)`;
}

const projectOf = (d: SyncAggregateDeclaration, row: string | undefined, namespace?: string) => {
  if (aggregateNamesProject(d)) return row ? `${row}.project_id` : 'project_id';
  if (!namespace) throw new ActionError('sync.invalid_aggregate_scope', 'Aggregate tracking needs a partition namespace', { kind: 'internal', text_key: 'common.error.internal' });
  return collectionContextProjectSql(namespace);
};

/**
 * The technical tables one synced collection keeps in its owner's library, made with that library's own tables: the change journal and its
 * deletions, the editor versions the triggers below raise, and the row that names the partition the library is bound to. An open library
 * calls the last two `aggregate_editor_versions` and `sync_context`.
 */
export function collectionJournalSchemaSql(namespace: string): string {
  const safeNamespace = identifier(namespace);
  return replicaSchemaSql(safeNamespace) + replicaDeletionSchemaSql(safeNamespace) + `
CREATE TABLE IF NOT EXISTS ${safeNamespace}_aggregate_editor_versions (key TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ${safeNamespace}_context (id INTEGER PRIMARY KEY CHECK(id=1), project_id TEXT);
INSERT OR IGNORE INTO ${safeNamespace}_context(id,project_id) VALUES(1,NULL);
${seedReplicaStateSql(safeNamespace)}`;
}

/** Bind one collection's context row to its owning project and confirm its replica state row exists. */
export function bindSyncCollectionProject(db: ReplicaDatabase, namespace: string, projectId?: string): void {
  const safeNamespace = identifier(namespace);
  const row = db.prepare(`SELECT project_id FROM ${safeNamespace}_context WHERE id=1`).get();
  if (!row) throw new Error('SYNC_LIBRARY_CONTEXT_MISSING');
  if (row.project_id !== null && row.project_id !== (projectId ?? null)) throw new Error('SYNC_LIBRARY_PROJECT_MISMATCH');
  if (projectId && row.project_id === null) db.prepare(`UPDATE ${safeNamespace}_context SET project_id=? WHERE id=1 AND project_id IS NULL`).run(projectId);
  if (!hasReplicaStateRow(db, safeNamespace)) throw new Error('SYNC_LIBRARY_STATE_MISSING');
}

/** Compile the aggregate journal alongside the complete library baseline, before a plugin can run. */
export function compileAggregateTrackingSql(definitions: readonly SyncAggregateDeclaration[], namespace?: string): string {
  const p = prefix(namespace), statements: string[] = [];
  for (const d of definitions) {
    for (const name of [d.kind, d.table, ...d.columns, ...d.children.flatMap(c => [c.table, c.parent, ...c.columns]), ...d.versionColumn ? [d.versionColumn] : []]) identifier(name);
    const key = (row: string) => `json_array(${projectOf(d, row, namespace)},'${d.kind}',${row}.id)`;
    const mark = (value: string, condition = '1=1') => replicaMarkSql(value, condition, namespace);
    for (const [event, row] of [['INSERT', 'NEW'], ['DELETE', 'OLD'], ['UPDATE', 'NEW']]) {
      statements.push(`CREATE TRIGGER ${p}${d.table}_aggregate_${event.toLowerCase()} AFTER ${event} ON ${d.table} BEGIN ${mark(key(row))}
      ${d.versionColumn ? `INSERT INTO ${p}aggregate_editor_versions VALUES (${key(row)},${row}.${d.versionColumn}) ON CONFLICT(key) DO UPDATE SET version=MAX(version,excluded.version);` : ''}
      ${event === 'UPDATE' && aggregateNamesProject(d) ? mark(key('OLD'), 'OLD.project_id<>NEW.project_id') : ''} END;`);
    }
    for (const c of d.children) {
      const markChild = (row: string) => `INSERT INTO ${p}replica_changes(key) SELECT json_array(${projectOf(d, undefined, namespace)},'${d.kind}',id) FROM ${d.table} WHERE id=${row}.${c.parent} AND (SELECT applying FROM ${p}replica_state WHERE id=1)=0;`;
      for (const [event, row] of [['INSERT', 'NEW'], ['DELETE', 'OLD'], ['UPDATE', 'NEW']]) statements.push(`CREATE TRIGGER ${p}${c.table}_aggregate_${event.toLowerCase()} AFTER ${event} ON ${c.table} BEGIN ${markChild(row)} ${event === 'UPDATE' ? markChild('OLD') : ''} END;`);
    }
  }
  return statements.join('\n');
}

export function aggregateTrackingSeedSql(definitions: readonly SyncAggregateDeclaration[], namespace?: string): string {
  const p = prefix(namespace);
  return definitions.map(d => {
    identifier(d.kind);
    identifier(d.table);
    if (d.versionColumn) identifier(d.versionColumn);
    return `${d.versionColumn ? `INSERT INTO ${p}aggregate_editor_versions(key,version) SELECT json_array(${projectOf(d, undefined, namespace)},'${d.kind}',id),${d.versionColumn} FROM ${d.table} WHERE 1 ON CONFLICT(key) DO UPDATE SET version=MAX(version,excluded.version);` : ''}
    INSERT INTO ${p}replica_changes(key) SELECT json_array(${projectOf(d, undefined, namespace)},'${d.kind}',id) FROM ${d.table} ORDER BY id;`;
  }).join('\n');
}

/** Owner-declared aggregate journal. This is not a database export/discovery API. */
export function initializeAggregateReplication(db: ReplicaDatabase, definitions: readonly AggregateDefinition[]): void {
  const binding = db.prepare('SELECT descriptor FROM molis_storage_space WHERE singleton=1').get();
  if (!binding || JSON.parse(String(binding.descriptor)).kind !== 'personal') return;
  replicaTransaction(db, () => {
    initializeReplica(db);
    db.prepare('SELECT key,version FROM aggregate_editor_versions LIMIT 0').all();
    const missing = definitions.filter(d => !db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(`${d.table}_aggregate_insert`));
    if (missing.length) {
      db.exec(aggregateTrackingSeedSql(missing));
      db.exec(compileAggregateTrackingSql(missing));
    }
  });
}

// Team workbench projections read the current aggregate only. They cannot apply
// received records or use the personal replication channel to mutate the library.
export function createWorkbenchExport(db: ReplicaDatabase, definitions: readonly AggregateDefinition[], context: AggregateReplicaContext): SyncReplicaAdapter {
  const space = readDatabaseSpace(db);
  const denied = (): never => { throw syncError('scope', 'sync.space_mismatch'); };
  context.authorize();
  if (space?.kind !== 'team' || space.spaceId !== context.spaceId ||
      db.prepare('SELECT project_id FROM sync_context WHERE id=1').get()?.project_id !== PERSONAL_SPACE_PROJECT_ID) denied();
  const owner = createAggregatePortableOwner(db, definitions, context);
  const source = createSqliteReplica(db, {...owner, apply: denied});
  return {...source, receive: denied, resolve: denied, restoreRecovery: denied};
}

export function createAggregateReplica(db: ReplicaDatabase, definitions: readonly AggregateDefinition[], context: AggregateReplicaContext): SyncReplicaAdapter {
  const binding = db.prepare('SELECT space_id,descriptor FROM molis_storage_space WHERE singleton=1').get();
  if (!binding || JSON.parse(String(binding.descriptor)).kind !== 'personal' || binding.space_id !== context.spaceId) throw syncError('scope', 'sync.space_mismatch');
  return createSqliteReplica(db, createAggregatePortableOwner(db, definitions, context, { keepsUnknown: true }));
}

/**
 * What a copy carried that this version does not name, kept by key (decision 105): the envelope's, the project's and the record's
 * other fields, child tables this version does not declare, and each declared child row's other fields by its identity.
 */
interface AggregateExtras { envelope?: Record<string, unknown>; project?: Record<string, unknown>; record?: Record<string, unknown>; tables?: Record<string, unknown>; rows?: Record<string, Record<string, Record<string, unknown>>> }
type AggregateEnvelope = { format: 1; spaceId: string; project: { id: string; title: string } } & AggregateRecords;

const invalidAsset = (): never => { throw syncError('invalid', 'sync.asset_format_invalid'); };
const identityOf = (c: AggregateDefinition['children'][number], row: Record<string, unknown>) => JSON.stringify((c.identityColumns ?? ['id']).map(k => row[k]));
function present(fields: Partial<Record<string, unknown>>): PortableRow {
  for (const value of Object.values(fields)) if (!portableCell(value)) invalidAsset();
  return fields as PortableRow;
}

/**
 * Owner-declared portable facts; local-copy readers do not acquire personal sync permission or technical journals. With `keepsUnknown`
 * (the sync journal's owner) what another version's copy carries beyond the declaration is kept by key and sent again with this row.
 */
function createAggregatePortableOwner(db: ReplicaDatabase, definitions: readonly AggregateDefinition[], context: AggregateReplicaContext, options: { keepsUnknown?: boolean } = {}) {
  const binding = readDatabaseSpace(db);
  context.authorize();
  if (!binding || binding.spaceId !== context.spaceId) throw syncError('scope', 'sync.content_space_mismatch');
  // A partition's own library holds one partition: the platform bound it (`sync_context` is the collection's own context row).
  const partition = () => {
    const row = db.prepare('SELECT project_id FROM sync_context WHERE id=1').get();
    if (typeof row?.project_id !== 'string' || !row.project_id) throw syncError('scope', 'sync.partition_unbound');
    return row.project_id;
  };
  const decode = (key: string) => {
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== 3 || !parts.every(v => typeof v === 'string' && v.length > 0 && v.length <= 80)) invalidAsset();
    const [projectId, kind, id] = parts as string[];
    const definition = definitions.find(d => d.kind === kind);
    if (!definition) invalidAsset();
    if (!aggregateNamesProject(definition!) && projectId !== partition()) throw syncError('scope', 'sync.asset_partition_mismatch');
    return { projectId: projectId!, id: id!, definition: definition! };
  };
  const local = (d: AggregateDefinition, id: string, projectId: string) => {
    const row = db.prepare(`SELECT * FROM ${d.table} WHERE id=?`).get(id);
    if (row && aggregateNamesProject(d) && row.project_id !== projectId) throw syncError('scope', 'sync.asset_project_mismatch');
    // C-11: neither a snapshot nor a cascading remove can include another partition's child with the same parent key.
    for (const child of d.children) {
      if (child.columns.includes('project_id') && db.prepare(`SELECT 1 FROM ${child.table} WHERE ${child.parent}=? AND project_id IS NOT ? LIMIT 1`).get(id, projectId)) {
        throw syncError('scope', 'sync.child_asset_mismatch');
      }
    }
    if (row && d.busyColumn && row[d.busyColumn]) throw syncError('busy', 'sync.publication_pending');
    return row;
  };
  const records = (d: AggregateDefinition, id: string, row: Record<string, unknown>): AggregateRecords => ({
    record: readRow(row, d.columns, invalidAsset),
    children: Object.fromEntries(d.children.map(c => [c.table, db.prepare(`SELECT ${c.columns.join(',')} FROM ${c.table} WHERE ${c.parent}=? ORDER BY ${c.orderBy}`).all(id).map(r => readRow(r, c.columns, invalidAsset))])),
  });
  const received = (key: string, value: unknown) => {
    const { projectId, id, definition: d } = decode(key);
    const wire = splitFields(value, ['format', 'spaceId', 'project', 'record', 'children'], invalidAsset), envelope = wire.fields;
    const project = splitFields(envelope.project, ['id', 'title'], invalidAsset), named = project.fields;
    if (envelope.format !== 1 || envelope.spaceId !== context.spaceId || named.id !== projectId || typeof named.title !== 'string' || !named.title.trim()) invalidAsset();
    const recordSplit = splitFields(envelope.record, d.columns, invalidAsset), record = present(recordSplit.fields);
    if (record.id !== id || aggregateNamesProject(d) && record.project_id !== projectId) invalidAsset();
    const tables = splitFields(envelope.children, d.children.map(c => c.table), invalidAsset);
    const parsed: AggregateRecords = { record, children: {} }, rows: NonNullable<AggregateExtras['rows']> = {};
    for (const c of d.children) {
      if (!Object.hasOwn(tables.fields, c.table)) continue;
      const given = tables.fields[c.table];
      if (!Array.isArray(given)) invalidAsset();
      const seen = new Set<string>(), kept: Record<string, Record<string, unknown>> = {};
      parsed.children[c.table] = (given as unknown[]).map(input => {
        const split = splitFields(input, c.columns, invalidAsset), result = present(split.fields);
        const values = (c.identityColumns ?? ['id']).map(k => result[k]), identity = JSON.stringify(values);
        if (result[c.parent] !== id || (c.columns.includes('project_id') && result.project_id !== projectId) || values.some(v => typeof v !== 'string' || !v || v.length > 200) || seen.has(identity)) invalidAsset();
        seen.add(identity);
        if (Object.keys(split.rest).length) putProperty(kept, identity, split.rest);
        return result;
      });
      if (Object.keys(kept).length) putProperty(rows, c.table, kept);
    }
    const extras: AggregateExtras = {};
    if (Object.keys(wire.rest).length) extras.envelope = wire.rest;
    if (Object.keys(project.rest).length) extras.project = project.rest;
    if (Object.keys(recordSplit.rest).length) extras.record = recordSplit.rest;
    if (Object.keys(tables.rest).length) extras.tables = tables.rest;
    if (Object.keys(rows).length) extras.rows = rows;
    return { project: { id: projectId, title: named.title as string }, parsed, extras: Object.keys(extras).length ? extras : undefined };
  };
  const withExtras = (d: AggregateDefinition, envelope: AggregateEnvelope, extras: AggregateExtras | undefined) => {
    if (!extras) return envelope;
    const children: Record<string, unknown> = { ...extras.tables };
    for (const c of d.children) {
      if (!Object.hasOwn(envelope.children, c.table)) continue;
      const kept = extras.rows && Object.hasOwn(extras.rows, c.table) ? extras.rows[c.table]! : undefined;
      putProperty(children, c.table, envelope.children[c.table]!.map(row => {
        const identity = identityOf(c, row);
        return kept && Object.hasOwn(kept, identity) ? { ...kept[identity], ...row } : row;
      }));
    }
    return { ...extras.envelope, format: envelope.format, spaceId: envelope.spaceId, project: { ...extras.project, ...envelope.project }, record: { ...extras.record, ...envelope.record }, children };
  };
  const extrasOf = (key: string) => options.keepsUnknown ? readReplicaExtras(db, key) as AggregateExtras | undefined : undefined;
  return {
    authorize: context.authorize,
    authorizeKey(key: string) { context.authorize(); context.project(decode(key).projectId); context.authorize(); },
    belongsToProject: (key: string, projectId: string) => decode(key).projectId === projectId,
    conflictState: context.conflictState,
    canUpload: (key: string) => context.canUploadProject(decode(key).projectId),
    readReceived: (key: string, value: unknown) => { const { project, parsed, extras } = received(key, value); return withExtras(decode(key).definition, { format: 1, spaceId: context.spaceId, project, ...parsed }, extras); },
    read(key: string) {
      const { projectId, id, definition: d } = decode(key), project = context.project(projectId), row = local(d, id, projectId);
      if (!row) return null;
      const value = records(d, id, row);
      d.validate(value);
      return withExtras(d, { format: 1, spaceId: context.spaceId, project: { id: projectId, title: project.title }, ...value }, extrasOf(key));
    },
    apply(key: string, value: unknown) {
      const { projectId, id, definition: d } = decode(key);
      context.project(projectId);
      const current = local(d, id, projectId);
      if (value === null) {
        for (const c of [...d.children].reverse()) db.prepare(`DELETE FROM ${c.table} WHERE ${c.parent}=?`).run(id);
        if (aggregateNamesProject(d)) db.prepare(`DELETE FROM ${d.table} WHERE id=? AND project_id=?`).run(id, projectId);
        else db.prepare(`DELETE FROM ${d.table} WHERE id=?`).run(id);
        if (options.keepsUnknown) writeReplicaExtras(db, key, undefined);
        return;
      }
      const { parsed, extras } = received(key, value), record = parsed.record;
      for (const c of d.children) {
        const identity = c.identityColumns ?? ['id'];
        // `received` already tied every row to this parent, so an identity that names the parent cannot be another one's.
        if (identity.includes(c.parent) || !parsed.children[c.table]?.length) continue;
        const holder = db.prepare(`SELECT ${c.parent} FROM ${c.table} WHERE ${identity.map(k => `${k}=?`).join(' AND ')}`);
        for (const result of parsed.children[c.table]!) {
          const existing = holder.get(...identity.map(k => result[k]!));
          if (existing && existing[c.parent] !== id) throw syncError('scope', 'sync.child_asset_mismatch');
        }
      }
      if (d.timestampVersionColumn) {
        const col = d.timestampVersionColumn;
        record[col] = new Date(Math.max(Date.now(), Object.hasOwn(record, col) ? Date.parse(String(record[col])) : 0, current ? Date.parse(String(current[col])) + 1 : 0)).toISOString();
      }
      // Only the columns the copy carries are written: an existing row keeps its other values, a new one takes the table's DEFAULT or
      // NULL, and a NOT NULL column with no default refuses it (held as a conflict, both copies kept).
      const columns = d.columns.filter(k => Object.hasOwn(record, k)), values = columns.map(k => record[k]!);
      if (d.versionColumn) {
        columns.push(d.versionColumn);
        values.push(Math.max(Number(current?.[d.versionColumn] ?? 0), Number(db.prepare('SELECT version FROM aggregate_editor_versions WHERE key=?').get(key)?.version ?? 0)) + 1);
      }
      // Target editor versions advance independently of remote revisions, invalidating stale forms.
      // SQLite checks NOT NULL on an upsert's insert row before its conflict clause, so an existing row is updated in place.
      const update = columns.filter(k => k !== 'id');
      if (!current) db.prepare(`INSERT INTO ${d.table} (${columns.join(',')}) VALUES (${sqlPlaceholders(columns.length)})`).run(...values);
      else if (update.length) db.prepare(`UPDATE ${d.table} SET ${update.map(k => `${k}=?`).join(',')} WHERE id=?`).run(...update.map(k => values[columns.indexOf(k)]!), id);
      const given = d.children.filter(c => Object.hasOwn(parsed.children, c.table));
      // A table's rows can be many and one of them changed: only what differs is taken out and put in. Rows kept in the order they were
      // written (by `rowid`) are all written again, in the order the copy has them.
      const changes = given.map(c => {
        const before = new Map(db.prepare(`SELECT * FROM ${c.table} WHERE ${c.parent}=?`).all(id).map(row => [identityOf(c, row), row] as const)), staying = new Set<string>(), byRowid = /\browid\b/iu.test(c.orderBy);
        const written = parsed.children[c.table]!.flatMap(row => {
          const key = identityOf(c, row), kept = before.get(key), cols = c.columns.filter(k => Object.hasOwn(row, k) || kept !== undefined && Object.hasOwn(kept, k));
          if (kept && !byRowid && cols.every(k => !Object.hasOwn(row, k) || row[k] === kept[k])) { staying.add(key); return []; }
          return [{ cols, values: cols.map(k => Object.hasOwn(row, k) ? row[k]! : kept![k]!) }];
        });
        return { child: c, removed: [...before].filter(([key]) => !staying.has(key)).map(([, row]) => row), written };
      });
      for (const { child: c, removed } of [...changes].reverse()) {
        const identity = c.identityColumns ?? ['id'], remove = db.prepare(`DELETE FROM ${c.table} WHERE ${[c.parent, ...identity].map(k => `${k}=?`).join(' AND ')}`);
        for (const row of removed) remove.run(id, ...identity.map(k => row[k]!));
      }
      for (const { child: c, written } of changes) {
        const inserts = new Map<string, ReturnType<typeof db.prepare>>();
        for (const { cols, values } of written) {
          const names = cols.join(','), insert = inserts.get(names) ?? db.prepare(`INSERT INTO ${c.table} (${names}) VALUES (${sqlPlaceholders(cols.length)})`);
          inserts.set(names, insert);
          insert.run(...values);
        }
      }
      // The owner checks the aggregate as it now stands, whole; a refusal rolls the apply back and the copy is held.
      const completed = records(d, id, local(d, id, projectId)!);
      d.validate(completed);
      d.dependencies?.(completed, context, projectId);
      if (options.keepsUnknown) writeReplicaExtras(db, key, extras as Record<string, unknown> | undefined);
    },
  };
}

export interface AggregateCopyContext extends AggregateReplicaContext { direction: 'source' | 'target' }

/** Capture immutable scope while preserving class/private-field based authority and project readers. */
function scopeAggregateCopyContext(context: AggregateCopyContext): AggregateCopyContext {
  if (context.direction !== 'source' && context.direction !== 'target') throw syncError('invalid', 'sync.copy_direction_invalid');
  return Object.freeze({ spaceId: context.spaceId, direction: context.direction, authorize: context.authorize.bind(context), project: context.project.bind(context), canUploadProject: context.canUploadProject.bind(context), hasArtifact: context.hasArtifact.bind(context), conflictState: context.conflictState, ...(context.hasReference ? { hasReference: context.hasReference.bind(context) } : {}) });
}

/** Reuses declared owner projections, without opening sync journals for local-space reads. */
export function createAggregateCopy(db: ReplicaDatabase, definitions: readonly AggregateDefinition[], context: AggregateCopyContext): ProjectCopyOwner {
  context = scopeAggregateCopyContext(context);
  const binding = readDatabaseSpace(db);
  if (!binding || binding.spaceId !== context.spaceId || context.direction === 'target' && binding.kind !== 'personal') throw syncError('scope', 'sync.copy_space_mismatch');
  const owner = createAggregatePortableOwner(db, definitions, context);
  const parse = (asset: ProjectCopyAsset) => {
    context.authorize();
    const key: unknown = JSON.parse(asset.key);
    if (!Array.isArray(key) || key.length !== 3 || key.some(part => typeof part !== 'string' || !part || part.length > 80)) throw syncError('invalid', 'sync.copy_asset_id_invalid');
    const definition = definitions.find(d => d.kind === key[1]);
    if (!definition?.copy) throw syncError('unsupported', 'sync.copy_unsupported');
    const mismatch = (): never => { throw syncError('scope', 'sync.copy_asset_mismatch'); };
    const value = readFields(asset.value, ['format', 'spaceId', 'project', 'record', 'children'], mismatch), project = readFields(value.project, ['id', 'title'], mismatch), given = readFields(value.children, definition.children.map(c => c.table), mismatch);
    const record = readRow(value.record, definition.columns, invalidAsset), children: Record<string, PortableRow[]> = {};
    if (value.format !== 1 || value.spaceId !== context.spaceId || project.id !== key[0] || typeof project.title !== 'string' || record.id !== key[2] || aggregateNamesProject(definition) && record.project_id !== key[0]) mismatch();
    for (const child of definition.children) {
      const rows = given[child.table];
      if (!Array.isArray(rows)) throw syncError('invalid', 'sync.copy_children_invalid');
      const seen = new Set<string>();
      children[child.table] = rows.map(input => {
        const row = readRow(input, child.columns, invalidAsset), ids = (child.identityColumns ?? ['id']).map(column => row[column]);
        if (row[child.parent] !== key[2] || child.columns.includes('project_id') && row.project_id !== key[0] || ids.some(id => typeof id !== 'string' || !id || id.length > 200) || seen.has(JSON.stringify(ids))) throw syncError('invalid', 'sync.copy_child_mismatch');
        seen.add(JSON.stringify(ids));
        return row;
      });
    }
    const records = { record, children };
    definition.validate(records);
    return { definition, records, projectId: String(key[0]), id: String(key[2]) };
  };
  const comparable = (records: AggregateRecords, definition: AggregateDefinition) =>
    JSON.stringify({
      record: definition.columns.filter(column => column !== definition.timestampVersionColumn).map(column => [column, records.record[column]]),
      children: definition.children.map(child => {
        const rows = records.children[child.table]!.map(row => JSON.stringify(child.columns.map(column => [column, row[column]])));
        return [child.table, child.orderBy === 'rowid' ? rows : rows.sort()];
      }),
    });
  return {
    read(reference) {
      context.authorize();
      const definition = definitions.find(d => d.copy?.kind === reference.kind);
      if (!definition || typeof reference.projectId !== 'string' || !reference.id || reference.id.length > 80) throw syncError('scope', 'sync.copy_reference_mismatch');
      context.project(reference.projectId);
      const key = JSON.stringify([reference.projectId, definition.kind, reference.id]), value = owner.read(key);
      context.authorize();
      return value === null ? null : { key, value };
    },
    kinds: definitions.filter(d => d.copy).map(d => d.copy!.kind),
    snapshot(projectId) {
      context.authorize();
      return replicaTransaction(db, () => {
        context.authorize();
        context.project(projectId);
        const result: ProjectCopyAsset[] = [];
        for (const d of definitions) {
          const rows = aggregateNamesProject(d)
            ? db.prepare(`SELECT id FROM ${d.table} WHERE project_id=? ORDER BY id`).all(projectId)
            : db.prepare('SELECT project_id FROM sync_context WHERE id=1').get()?.project_id === projectId
              ? db.prepare(`SELECT id FROM ${d.table} ORDER BY id`).all()
              : [];
          if (rows.length && !d.copy) throw syncError('unsupported', 'sync.project_copy_unsupported');
          for (const row of rows) {
            const key = JSON.stringify([projectId, d.kind, row.id]), value = owner.read(key);
            if (value !== null) result.push({ key, value });
          }
        }
        context.authorize();
        return result;
      });
    },
    references(asset) { const { definition, records, projectId } = parse(asset); return definition.copy!.references?.(records, projectId) ?? []; },
    fork(asset, identity) {
      if (context.direction !== 'source') throw syncError('scope', 'sync.copy_source_required');
      const { definition, records, projectId, id } = parse(asset);
      if (identity.sourceSpaceId !== context.spaceId || identity.sourceProjectId !== projectId || identity.targetSpaceId === identity.sourceSpaceId || identity.targetProjectId === identity.sourceProjectId || !identity.targetSpaceId || typeof identity.targetProjectId !== 'string' || !identity.targetProjectId || identity.targetProjectId.length > 80 || !identity.targetTitle?.trim()) throw syncError('scope', 'sync.copy_mapping_mismatch');
      if (identity.project(projectId) !== identity.targetProjectId) throw syncError('scope', 'sync.copy_project_changed');
      const next = structuredClone(records), targetId = identity.id(definition.copy!.kind, id);
      if (typeof targetId !== 'string' || !targetId || targetId.length > 80 || targetId === id) throw syncError('invalid', 'sync.copy_identity_reused');
      next.record.id = targetId;
      if (aggregateNamesProject(definition)) next.record.project_id = identity.targetProjectId;
      for (const child of definition.children) for (const row of next.children[child.table]!) {
        row[child.parent] = targetId;
        if (child.columns.includes('project_id')) row.project_id = identity.targetProjectId;
        if ((child.identityColumns ?? ['id']).includes('id')) row.id = identity.id(definition.copy!.kind + '.' + child.table, String(row.id));
      }
      definition.copy!.rebase?.(next, identity);
      definition.validate(next);
      context.authorize();
      return { key: JSON.stringify([identity.targetProjectId, definition.kind, targetId]), value: { format: 1, spaceId: identity.targetSpaceId, project: { id: identity.targetProjectId, title: identity.targetTitle }, ...next } };
    },
    apply(asset) {
      context.authorize();
      replicaTransaction(db, () => {
        context.authorize();
        if (context.direction !== 'target' || binding.kind !== 'personal') throw syncError('scope', 'sync.copy_target_personal');
        const { definition, records, projectId } = parse(asset);
        context.project(projectId);
        const current = owner.read(asset.key);
        if (current !== null) {
          const old = parse({ key: asset.key, value: current }).records;
          if (comparable(old, definition) !== comparable(records, definition)) throw syncError('conflict', 'sync.copy_target_changed');
          context.authorize();
          return;
        }
        if (hasReplicaHistory(db, asset.key)) throw syncError('conflict', 'sync.copy_target_history');
        owner.apply(asset.key, asset.value);
        context.authorize();
      });
    },
  };
}
