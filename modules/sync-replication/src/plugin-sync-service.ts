import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AggregateCopyContext, ReplicaDatabase } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { PluginSyncBusinessReader, PluginSyncCollectionCopy, PluginSyncCollectionDefinition, PluginSyncCollectionOwner, PluginSyncLibrary, SyncAggregateDefinition, SyncKeyPart, SyncSectionsDeclaration, SyncSectionsDefinition, SyncTrackedTable } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { ProjectCopyAsset, ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import { canonicalJsonText, syncAggregateDeclaration, syncSectionsDeclaration, syncSectionsTracking } from '@molis-ai/molis-work-plugin-sdk';
import { readDatabaseSpace } from '@molis-ai/molis-work-storage';
import { hasReplicaHistory, replicaMarkRowsSql, replicaTransaction, syncActionError, syncError } from '@molis-ai/molis-work-sync-journal';
import { isDeepStrictEqual } from 'node:util';

const IDENTIFIER = /^[a-z][a-z0-9_]*$/u;
const JOURNAL_TYPE_PATTERN = /^[a-z][a-z0-9_.]*%?$/u;
const RECEIPT_OPERATION_PATTERN = /^[a-z][a-z0-9_.]*$/u;

const isIdentifier = (value: unknown): value is string => typeof value === 'string' && IDENTIFIER.test(value);
const assertTableColumns = (tables: ReadonlyMap<string, ReadonlySet<string>>, table: string, names: readonly string[], deny: () => never) => {
  const allowed = tables.get(table);
  if (!IDENTIFIER.test(table) || !allowed || !Array.isArray(names) || names.some(name => !IDENTIFIER.test(name) || !allowed.has(name))) deny();
};

const quoteName = (value: string) => {
  if (!IDENTIFIER.test(value)) throw new ActionError('sync.invalid_sync_identifier', 'Invalid sync tracking identifier', { kind: 'internal', text_key: 'common.error.internal' });
  return `"${value}"`;
};
const sqlLiteral = (value: string | number | null): string => {
  if (value === null) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new ActionError('sync.invalid_sync_literal', 'Invalid sync tracking literal', { kind: 'internal', text_key: 'common.error.internal' });
    return String(value);
  }
  if (typeof value !== 'string') throw new ActionError('sync.invalid_sync_literal', 'Invalid sync tracking literal', { kind: 'internal', text_key: 'common.error.internal' });
  return "'" + value.replaceAll("'", "''") + "'";
};
/** The first of the columns that is not null (SQLite's COALESCE takes at least two). */
export const firstColumn = (columns: readonly string[], row?: string): string => {
  const named = columns.map(column => `${row ? `${row}.` : ''}${quoteName(column)}`);
  return named.length === 1 ? named[0]! : `COALESCE(${named.join(',')})`;
};
const sqlKey = (parts: readonly SyncKeyPart[], row: string, namespace: string) =>
  `json_array(${parts.map(part => 'first' in part ? firstColumn(part.first, row) : 'column' in part ? `${row}.${quoteName(part.column)}` : 'scope' in part ? `(SELECT project_id FROM ${quoteName(namespace + '_context')} WHERE id=1)` : sqlLiteral(part.literal)).join(',')})`;

function sqlCondition(spec: SyncTrackedTable, row: string): string {
  const filters = (spec.where ?? []).map(filter => `${row}.${quoteName(filter.column)} ${filter.op === 'eq' ? 'IS' : '>'} ${typeof filter.value === 'object' && filter.value !== null ? "json_extract((SELECT descriptor FROM molis_storage_space WHERE singleton=1),'$.ownerUserId')" : sqlLiteral(filter.value)}`).join(' AND ') || '1=1';
  // A relation with no match pairs asks only whether the table has a row: a library that holds one partition has no column to match on.
  const existence = spec.existsAny?.map(relation => `EXISTS (SELECT 1 FROM ${quoteName(relation.table)} AS sync_exists${relation.match.length ? ` WHERE ${relation.match.map(pair => `sync_exists.${quoteName(pair.column)}=${row}.${quoteName(pair.rowColumn)}`).join(' AND ')}` : ''})`).join(' OR ');
  return existence ? `(${filters}) AND (${existence})` : filters;
}

function sqlSelection(spec: SyncTrackedTable, row: string, namespace: string): string {
  if (!spec.lookup) return `SELECT ${sqlKey(spec.key, row, namespace)} AS key WHERE ${sqlCondition(spec, row)}`;
  const parent = 'sync_parent';
  return `SELECT ${sqlKey(spec.key, parent, namespace)} AS key FROM ${quoteName(spec.lookup.table)} AS ${parent} WHERE ${sqlCondition(spec, row)} AND ${spec.lookup.match.map(pair => `${parent}.${quoteName(pair.column)}=${row}.${quoteName(pair.rowColumn)}`).join(' AND ')}`;
}

function sqlUpdateCondition(spec: SyncTrackedTable): string {
  if (!spec.updateAny) return '';
  return ' WHEN ' + spec.updateAny.map(branch => '(' + branch.changed.map(column => `OLD.${quoteName(column)} IS NOT NEW.${quoteName(column)}`).join(' OR ') + ')' + (branch.where ?? []).map(filter => ' AND ' + (filter.op === 'not-null' ? `NEW.${quoteName(filter.column)} IS NOT NULL` : `NEW.${quoteName(filter.column)} IN (${filter.values!.map(sqlLiteral).join(',')})`)).join('')).map(branch => '(' + branch + ')').join(' OR ');
}

function sqlRevisionUpsert(spec: SyncTrackedTable, from: string, row: string): string {
  const revision = spec.revision;
  if (!revision) return '';
  return `INSERT INTO ${quoteName(revision.table)} (${[...revision.key.map(pair => quoteName(pair.column)), quoteName(revision.column)].join(',')}) SELECT ${[...revision.key.map(pair => `${row}.${quoteName(pair.rowColumn)}`), `${row}.${quoteName(revision.rowColumn)}`].join(',')}${from} WHERE ${sqlCondition(spec, row)} ON CONFLICT (${revision.key.map(pair => quoteName(pair.column)).join(',')}) DO UPDATE SET ${quoteName(revision.column)}=MAX(${quoteName(revision.column)},excluded.${quoteName(revision.column)});`;
}

/** Compile platform-owned triggers for the complete current library baseline. The Runtime checks table ownership first. */
export function compileSyncTrackingSql(tracking: readonly SyncTrackedTable[], namespace: string): string {
  quoteName(namespace);
  return tracking.flatMap((spec, index) => ['INSERT', 'UPDATE', 'DELETE'].map(event => {
    const row = event === 'DELETE' ? 'OLD' : 'NEW';
    let body = replicaMarkRowsSql(sqlSelection(spec, row, namespace), namespace);
    if (event === 'UPDATE') body += replicaMarkRowsSql(`${sqlSelection(spec, 'OLD', namespace)} EXCEPT ${sqlSelection(spec, 'NEW', namespace)}`, namespace);
    if (event !== 'DELETE') body += sqlRevisionUpsert(spec, '', row);
    return `CREATE TRIGGER ${quoteName(`${namespace}_track_${index}_${event.toLowerCase()}`)} AFTER ${event} ON ${quoteName(spec.table)}${event === 'UPDATE' ? sqlUpdateCondition(spec) : ''} BEGIN ${body} END;`;
  })).join('\n');
}

/** Existing business rows are seeded only when a new platform journal is first initialized. */
export function syncTrackingSeedSql(tracking: readonly SyncTrackedTable[], namespace: string): string {
  quoteName(namespace);
  return tracking.map(spec => {
    const row = 'sync_row', parent = 'sync_parent', from = `${quoteName(spec.table)} AS ${row}`;
    const select = spec.lookup
      ? `SELECT ${sqlKey(spec.key, parent, namespace)} FROM ${from} JOIN ${quoteName(spec.lookup.table)} AS ${parent} ON ${spec.lookup.match.map(pair => `${parent}.${quoteName(pair.column)}=${row}.${quoteName(pair.rowColumn)}`).join(' AND ')} WHERE ${sqlCondition(spec, row)}`
      : `SELECT ${sqlKey(spec.key, row, namespace)} FROM ${from} WHERE ${sqlCondition(spec, row)}`;
    return `INSERT INTO ${quoteName(`${namespace}_replica_changes`)}(key) ${select};${sqlRevisionUpsert(spec, ` FROM ${from}`, row)}`;
  }).join('\n');
}

function trackingDenied(): never { throw syncActionError('actions.input_invalid', 'sync.tracking_outside_plugin'); }
function sectionsDenied(): never { throw syncActionError('actions.input_invalid', 'sync.sections_outside_plugin'); }
function declarationDenied(): never { throw syncActionError('actions.input_invalid', 'sync.declaration_outside_plugin'); }

/** Validate and detach the declarative tracker before the platform compiles its own SQL. */
function validateSyncTracking(tracking: readonly SyncTrackedTable[], tables: ReadonlyMap<string, ReadonlySet<string>>): readonly SyncTrackedTable[] {
  if (!Array.isArray(tracking) || !tracking.length || tracking.length > 100) trackingDenied();
  const columns = (table: string, names: readonly string[]) => assertTableColumns(tables, table, names, trackingDenied);
  const copy = structuredClone([...tracking]);
  for (const row of copy) {
    if (!row || !Array.isArray(row.key) || !row.key.length || row.key.length > 10) trackingDenied();
    columns(row.table, []);
    const keyTable = row.lookup?.table ?? row.table;
    columns(keyTable, []);
    for (const part of row.key) {
      if ('first' in part) { if (!Array.isArray(part.first) || !part.first.length) trackingDenied(); columns(keyTable, part.first); Object.freeze(part.first); }
      else if ('column' in part) columns(keyTable, [part.column]);
      else if ('scope' in part) { if (part.scope !== 'projectId') trackingDenied(); }
      else if (!('literal' in part) || !(part.literal === null || typeof part.literal === 'string' && part.literal.length <= 200 || typeof part.literal === 'number' && Number.isFinite(part.literal))) trackingDenied();
      Object.freeze(part);
    }
    if (row.existsAny) {
      if (!Array.isArray(row.existsAny) || !row.existsAny.length || row.existsAny.length > 100) trackingDenied();
      for (const relation of row.existsAny) {
        if (!Array.isArray(relation.match)) trackingDenied();
        columns(relation.table, []);
        if (!relation.match.length && (tables.get(row.table)!.has('project_id') || tables.get(relation.table)!.has('project_id'))) trackingDenied();
        for (const pair of relation.match) { columns(relation.table, [pair.column]); columns(row.table, [pair.rowColumn]); Object.freeze(pair); }
        if (tables.get(row.table)!.has('project_id') && tables.get(relation.table)!.has('project_id') && !relation.match.some((pair: { column: string; rowColumn: string }) => pair.column === 'project_id' && pair.rowColumn === 'project_id')) trackingDenied();
        Object.freeze(relation.match);
        Object.freeze(relation);
      }
      Object.freeze(row.existsAny);
    }
    if (row.updateAny) {
      if (!Array.isArray(row.updateAny) || !row.updateAny.length || row.updateAny.length > 100) trackingDenied();
      for (const branch of row.updateAny) {
        if (!Array.isArray(branch.changed) || !branch.changed.length) trackingDenied();
        columns(row.table, branch.changed);
        for (const filter of branch.where ?? []) {
          columns(row.table, [filter.column]);
          if (filter.op === 'in') {
            if (!Array.isArray(filter.values) || !filter.values.length || filter.values.some((value: unknown) => typeof value !== 'string' || value.length > 200)) trackingDenied();
            Object.freeze(filter.values);
          } else if (filter.op !== 'not-null' || filter.values !== undefined) trackingDenied();
          Object.freeze(filter);
        }
        Object.freeze(branch.changed);
        if (branch.where) Object.freeze(branch.where);
        Object.freeze(branch);
      }
      Object.freeze(row.updateAny);
    }
    if (row.lookup) {
      if (!Array.isArray(row.lookup.match) || !row.lookup.match.length) trackingDenied();
      for (const pair of row.lookup.match) { columns(keyTable, [pair.column]); columns(row.table, [pair.rowColumn]); Object.freeze(pair); }
      // When both sides carry a partition, the join must bind it, even if ids happen to be unique today.
      if (tables.get(keyTable)!.has('project_id') && tables.get(row.table)!.has('project_id') && !row.lookup.match.some((pair: { column: string; rowColumn: string }) => pair.column === 'project_id' && pair.rowColumn === 'project_id')) trackingDenied();
      Object.freeze(row.lookup.match);
      Object.freeze(row.lookup);
    }
    for (const filter of row.where ?? []) {
      columns(row.table, [filter.column]);
      if (!['eq', 'gt'].includes(filter.op)) trackingDenied();
      if (!(filter.value === null || typeof filter.value === 'string' || typeof filter.value === 'number' && Number.isFinite(filter.value) || typeof filter.value === 'object' && filter.value.actorId === true && Object.keys(filter.value).length === 1)) trackingDenied();
      if (typeof filter.value === 'object' && filter.value) Object.freeze(filter.value);
      Object.freeze(filter);
    }
    if (row.revision) {
      if (!Array.isArray(row.revision.key) || !row.revision.key.length) trackingDenied();
      columns(row.revision.table, [row.revision.column, ...row.revision.key.map((pair: { column: string; rowColumn: string }) => pair.column)]);
      columns(row.table, [row.revision.rowColumn, ...row.revision.key.map((pair: { column: string; rowColumn: string }) => pair.rowColumn)]);
      for (const pair of row.revision.key) Object.freeze(pair);
      Object.freeze(row.revision.key);
      Object.freeze(row.revision);
    }
    Object.freeze(row.key);
    if (row.where) Object.freeze(row.where);
    Object.freeze(row);
  }
  return Object.freeze(copy);
}

/** The declaration is checked before opening a library, and the executable definition must match it on start. */
export function validateSyncSections(manifest: PluginManifest, value: SyncSectionsDeclaration, tables: ReadonlyMap<string, ReadonlySet<string>>): void {
  if (!value || !isIdentifier(value.kind) || typeof value.journal !== 'boolean' || !Array.isArray(value.business) || value.business.length > 100 || !Array.isArray(value.platform)) sectionsDenied();
  const allowed = (name: string, columns: readonly string[]) => { if (!columns.length) sectionsDenied(); assertTableColumns(tables, name, columns, sectionsDenied); };
  const seen = new Set<string>(), owned = new Set<string>();
  for (const section of value.business) {
    if (!isIdentifier(section.id) || seen.has(section.id) || !Array.isArray(section.tables) || !section.tables.length) sectionsDenied();
    seen.add(section.id);
    for (const table of section.tables) {
      allowed(table.name, [...table.columns, ...table.keys]);
      if (owned.has(table.name) || table.keys.some((k: string) => !table.columns.includes(k))) sectionsDenied();
      owned.add(table.name);
      const partitioned = (name: string, column?: string) => {
        if (column) allowed(name, [column]);
        // C-11: an alias cannot hide a real project_id from the partition predicate or payload.
        if (column && column !== 'project_id' && tables.get(name)?.has('project_id')) sectionsDenied();
      };
      partitioned(table.name, table.projectColumn);
      const column = table.projectColumn ?? 'project_id';
      if (tables.get(table.name)?.has(column) && !table.columns.includes(column)) sectionsDenied();
      if (table.parent) {
        allowed(table.name, [table.parent.column]);
        if (!table.columns.includes(table.parent.column)) sectionsDenied();
        allowed(table.parent.table, [table.parent.key]);
        partitioned(table.parent.table, table.parent.projectColumn);
      }
    }
    if (!Array.isArray(section.journalTypes) || section.journalTypes.some((v: unknown) => typeof v !== 'string' || !v || v.length > 200 || !JOURNAL_TYPE_PATTERN.test(v))) sectionsDenied();
    if (!Array.isArray(section.receiptOperations) || section.receiptOperations.some((v: unknown) => typeof v !== 'string' || !v || v.length > 200 || !RECEIPT_OPERATION_PATTERN.test(v))) sectionsDenied();
    if (!Array.isArray(section.sequenceFields) || section.sequenceFields.some((v: unknown) => typeof v !== 'string' || !v || v.length > 200 || !IDENTIFIER.test(v))) sectionsDenied();
    // A plugin may only select its declared journal vocabulary, not another owner's history.
    if ((section.journalTypes.length || section.receiptOperations.length) && !value.journal) sectionsDenied();
  }
  if (value.journalIgnoredTypes && (!value.journal || !Array.isArray(value.journalIgnoredTypes) || value.journalIgnoredTypes.some(type => typeof type !== 'string' || !RECEIPT_OPERATION_PATTERN.test(type) || !value.business.some(owner => owner.journalTypes.some(pattern => pattern.endsWith('%') ? type.startsWith(pattern.slice(0, -1)) : type === pattern))))) sectionsDenied();
  const permissions = new Set(manifest.permissions.map(p => p.permission));
  if (value.journal && !permissions.has('journal:project')) sectionsDenied();
  if (!value.business.length && !value.platform.length) sectionsDenied();
  for (const platform of value.platform) {
    if (platform !== 'relation-edges' || !permissions.has('context-ledger:read') || !permissions.has('context-ledger:write')) sectionsDenied();
  }
  if (value.per_record !== undefined) validateRecordSections(value, tables);
  if (value.business.length) validateSyncTracking(syncSectionsTracking(value), tables);
}

/** One copy per record: every table says which record a row belongs to, and nothing in it is the project's rather than the record's. */
function validateRecordSections(value: SyncSectionsDeclaration, tables: ReadonlyMap<string, ReadonlySet<string>>): void {
  if (value.per_record !== true || value.journal || value.platform.length || !value.business.length) sectionsDenied();
  const all = value.business.flatMap(section => section.tables), rooted = new Set(all.filter(table => table.record).map(table => table.name));
  for (const table of all) {
    if (tables.get(table.name)!.has('project_id') || table.projectColumn || table.parent?.projectColumn || Boolean(table.record) === Boolean(table.parent)) sectionsDenied();
    if (table.parent && !rooted.has(table.parent.table)) sectionsDenied();
    if (table.record && (!Array.isArray(table.record) || !table.record.length || table.record.some(column => !table.columns.includes(column)))) sectionsDenied();
  }
}

function checkedSyncSections(manifest: PluginManifest, collectionId: string, definition: SyncSectionsDefinition, tables: ReadonlyMap<string, ReadonlySet<string>>): SyncSectionsDefinition {
  const declared = manifest.sync?.collections.find(c => c.id === collectionId)?.sections;
  if (!declared) sectionsDenied();
  validateSyncSections(manifest, declared, tables);
  if (canonicalJsonText(declared, 'null') !== canonicalJsonText(syncSectionsDeclaration(definition), 'null') || definition.business.some(s => typeof s.validate !== 'function')) sectionsDenied();
  return Object.freeze({ ...definition, business: Object.freeze(definition.business.map(s => Object.freeze({ ...structuredClone(declared.business.find(d => d.id === s.id)!), validate: s.validate, ...(s.beforeClear ? { beforeClear: s.beforeClear } : {}), ...(s.project ? { project: s.project } : {}), ...(s.restore ? { restore: s.restore } : {}), ...(s.merge ? { merge: s.merge } : {}), ...(s.contentRefs ? { contentRefs: s.contentRefs } : {}) }))) });
}

/** Supplied by the verified library owner, never by a plugin. The owner installs journals as part of the current baseline. */
export interface PluginSyncServicePort extends PluginSyncLibrary {
  readonly manifest: PluginManifest;
  readonly tables: ReadonlyMap<string, ReadonlySet<string>>;
  assertActive(): void;
}

/** The same admission for built-in and independently installed Runtime plugins. No SQL string or connection crosses this boundary. */
export function createPluginSyncService(port: PluginSyncServicePort): PluginSyncLibrary {
  const prepare = (collectionId: string, definitions: readonly SyncAggregateDefinition[]): readonly SyncAggregateDefinition[] => {
    port.assertActive();
    const declared = port.manifest.sync?.collections.find(row => row.id === collectionId);
    if (!declared || !Array.isArray(definitions) || !definitions.length) declarationDenied();
    if (!isDeepStrictEqual(declared.aggregates, syncAggregateDeclaration(definitions))) declarationDenied();
    const result = validateSyncAggregates(definitions, port.tables);
    port.assertActive();
    return result;
  };
  const prepareCollection = (collectionId: string, definition: PluginSyncCollectionDefinition) => {
    port.assertActive();
    const declared = port.manifest.sync?.collections.find(row => row.id === collectionId);
    if (!declared || !definition || typeof definition.create !== 'function' || !isDeepStrictEqual(declared.tracking, definition.tracking)) declarationDenied();
    if (definition.copy && (!definition.copy.kind.startsWith(port.manifest.plugin_uuid + ':') || ['keys', 'key', 'validate', 'references', 'fork', 'equivalent'].some(method => typeof Reflect.get(definition.copy!, method) !== 'function'))) declarationDenied();
    return Object.freeze({ ...definition, tracking: validateSyncTracking(definition.tracking, port.tables), ...(definition.copy ? { copy: Object.freeze({ ...definition.copy }) } : {}) });
  };
  return {
    sections(collectionId, definition) {
      port.assertActive();
      const checked = checkedSyncSections(port.manifest, collectionId, definition, port.tables);
      port.assertActive();
      return port.sections(collectionId, checked);
    },
    collectionCopy(collectionId, definition, direction) {
      if (direction !== 'source' && direction !== 'target') declarationDenied();
      return port.collectionCopy(collectionId, prepareCollection(collectionId, definition), direction);
    },
    collection(collectionId, definition) { return port.collection(collectionId, prepareCollection(collectionId, definition)); },
    retain(collectionId, transaction, key, value) {
      port.assertActive();
      if (!port.manifest.sync?.collections.some(row => row.id === collectionId) || typeof key !== 'string' || !key || key.length > 4096) declarationDenied();
      port.retain(collectionId, transaction, key, value);
      port.assertActive();
    },
    aggregate(collection, definitions) { return port.aggregate(collection, prepare(collection, definitions)); },
    copy(collection, definitions, direction) {
      if (direction !== 'source' && direction !== 'target') declarationDenied();
      return port.copy(collection, prepare(collection, definitions), direction);
    },
  };
}

/** Validate the complete declared baseline before a physical library is opened. */
export function assertPluginSyncDeclarations(manifest: PluginManifest, tables: ReadonlyMap<string, ReadonlySet<string>>): void {
  for (const collection of manifest.sync?.collections ?? []) {
    if (collection.tracking) validateSyncTracking(collection.tracking, tables);
    if (collection.aggregates) validateSyncAggregates(collection.aggregates.map(row => ({ ...row, validate() {} })), tables);
    if (collection.sections) validateSyncSections(manifest, collection.sections, tables);
    if (collection.aggregates && (collection.tracking || collection.sections)) declarationDenied();
  }
}

function validateSyncAggregates(definitions: readonly SyncAggregateDefinition[], tables: ReadonlyMap<string, ReadonlySet<string>>): readonly SyncAggregateDefinition[] {
  const kinds = new Set<string>();
  const columns = (table: string, names: readonly string[]) => assertTableColumns(tables, table, names, declarationDenied);
  return Object.freeze(definitions.map(definition => {
    if (!definition || !IDENTIFIER.test(definition.kind) || kinds.has(definition.kind) || typeof definition.validate !== 'function' || !Array.isArray(definition.children)) declarationDenied();
    kinds.add(definition.kind);
    // The root names its project exactly when its table has a project column (a shared library); a partition's own library has none.
    if (!definition.columns.includes('id') || tables.get(definition.table)?.has('project_id') !== definition.columns.includes('project_id')) declarationDenied();
    columns(definition.table, ['id', ...definition.columns, ...[definition.versionColumn, definition.timestampVersionColumn, definition.busyColumn].filter((value): value is string => value !== undefined)]);
    const children = definition.children.map(child => {
      // R8 C-11: both the parent key and any partition column must participate in the portable identity.
      if (!child.columns.includes(child.parent) || (child.identityColumns ?? ['id']).some((key: string) => !child.columns.includes(key)) || tables.get(child.table)?.has('project_id') !== child.columns.includes('project_id')) declarationDenied();
      columns(child.table, [child.parent, ...child.columns, ...child.identityColumns ?? []]);
      for (const item of child.orderBy.split(',')) {
        const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:ASC|DESC))?\s*$/iu.exec(item);
        if (!match) declarationDenied();
        if (match[1] !== 'rowid') columns(child.table, [match[1]!]);
      }
      return Object.freeze({ ...child, columns: Object.freeze([...child.columns]), ...(child.identityColumns ? { identityColumns: Object.freeze([...child.identityColumns]) } : {}) });
    });
    return Object.freeze({ ...definition, columns: Object.freeze([...definition.columns]), children: Object.freeze(children), ...(definition.copy ? { copy: Object.freeze({ ...definition.copy }) } : {}) });
  }));
}

/** The owner defines content; the platform enforces the transaction, space and no-revival rule shared by all custom copies. */
export function createCollectionCopy(db: ReplicaDatabase, business: PluginSyncBusinessReader, owner: PluginSyncCollectionOwner, strategy: PluginSyncCollectionCopy, context: AggregateCopyContext): ProjectCopyOwner {
  const space = readDatabaseSpace(db);
  const check = () => { context.authorize(); if (!space || space.spaceId !== context.spaceId) throw syncError('scope', 'sync.copy_space_changed'); };
  const validate = (asset: ProjectCopyAsset) => { check(); strategy.validate(asset, context); check(); };
  const readKey = (key: string) => { check(); const value = owner.read(key); check(); if (value === null) return null; const asset = { key, value }; validate(asset); return asset; };
  return {
    kinds: Object.freeze([strategy.kind]),
    read(reference) { check(); if (reference.kind !== strategy.kind) throw syncError('scope', 'sync.copy_reference_mismatch'); return readKey(strategy.key(reference)); },
    snapshot(projectId) { check(); context.project(projectId); return replicaTransaction(db, () => { const result: ProjectCopyAsset[] = []; for (const key of strategy.keys(business, projectId)) { const asset = readKey(key); if (asset) result.push(asset); } check(); return result; }); },
    references(asset) { validate(asset); const result = strategy.references(asset); check(); return result; },
    fork(asset, identity) { validate(asset); if (context.direction !== 'source' || identity.sourceSpaceId !== context.spaceId || identity.targetSpaceId === identity.sourceSpaceId) throw syncError('scope', 'sync.copy_endpoints_invalid'); const result = strategy.fork(asset, identity); check(); return result; },
    apply(asset) {
      check();
      if (context.direction !== 'target' || space?.kind !== 'personal') throw syncError('scope', 'sync.copy_target_personal');
      replicaTransaction(db, () => {
        validate(asset);
        const current = readKey(asset.key);
        if (current) { if (!strategy.equivalent(current.value, asset.value)) throw syncError('conflict', 'sync.copy_target_changed'); check(); return; }
        if (hasReplicaHistory(db, asset.key)) throw syncError('conflict', 'sync.copy_target_history');
        owner.apply(asset.key, asset.value);
        check();
      });
    },
  };
}
