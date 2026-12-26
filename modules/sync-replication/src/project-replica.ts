import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows, ProjectReplicaSection, ProjectReplicaTable, SyncConflictState } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { portableCell, readFields, splitFields, sqlPlaceholders } from '@molis-ai/molis-work-plugin-sdk';
import { PROJECT_JOURNAL_EVENT_COLUMNS as eventColumns, PROJECT_JOURNAL_RECEIPT_COLUMNS as receiptColumns, clearProjectJournalFamilies, insertProjectJournalEvent, insertProjectJournalReceipt, projectJournalEventOwner, readDatabaseSpace, readProjectJournalEvents, readProjectJournalReceipts, setProjectJournalEventPayload } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, initializeReplica, namespacedReplicaDatabase, queueReplicaChange, readReplicaExtras, replicaMarkSql, replicaTransaction, writeReplicaExtras, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { installReplicaTrigger, mapReplicaSequences, putProperty, replicaError } from './replica-primitives.js';

const VALID_JOURNAL_PATTERN = /^(?:[0-9a-f-]+:)?[a-z][a-z0-9_.]*%?$/u;
function invalidJournal(): never { throw replicaError('replica_journal_invalid'); }

function like(value: string, pattern: string): boolean {
  if (!VALID_JOURNAL_PATTERN.test(pattern)) return false;
  return pattern.endsWith('%') ? value.startsWith(pattern.slice(0, -1)) : value === pattern;
}

function parseJournalList(value: unknown, columns: readonly string[], projectId: string): ProjectReplicaRow[] {
  if (!Array.isArray(value) || value.length > 10000) invalidJournal();
  return value.map(input => {
    const row = readFields(input, columns, invalidJournal);
    if (row.project_id !== projectId || Object.values(row).some(v => typeof v !== 'string') || columns.some(c => c !== 'reason' && !row[c])) invalidJournal();
    for (const column of columns.filter(c => c.endsWith('_json'))) JSON.parse(String(row[column]));
    return row as ProjectReplicaRow;
  });
}

function portableJournalRow(row: Record<string, unknown>): ProjectReplicaRow {
  if (Object.values(row).some(value => value !== null && typeof value !== 'string' && typeof value !== 'number')) invalidJournal();
  return row as ProjectReplicaRow;
}

/** Pure current-format check before a Host creates a missing project. Target identity checks still run on apply. */
export function validateProjectReplicaJournal(value: unknown, projectId: string, definitions: readonly ProjectReplicaDefinition[]): { events: ProjectReplicaRow[]; receipts: ProjectReplicaRow[] } {
  const wire = readFields(value, ['events', 'receipts'], invalidJournal);
  const types = definitions.flatMap(d => d.journalTypes), operations = definitions.flatMap(d => d.receiptOperations);
  const events = parseJournalList(wire.events, eventColumns, projectId), receipts = parseJournalList(wire.receipts, receiptColumns, projectId);
  const seen = new Set<string>();
  for (const row of events) {
    if (!types.some(pattern => like(String(row.type), pattern))) invalidJournal();
    const id = String(row.event_id);
    if (seen.has(id)) invalidJournal();
    seen.add(id);
  }
  const receiptsSeen = new Set<string>();
  for (const row of receipts) {
    if (!operations.includes(String(row.operation))) invalidJournal();
    const key = JSON.stringify([row.actor_id, row.operation, row.idempotency_key]);
    if (receiptsSeen.has(key)) invalidJournal();
    receiptsSeen.add(key);
  }
  return { events, receipts };
}

/** Storage owns Journal and receipts. The business owners supply exact families and operations. */
export function createProjectReplicaJournal(db: ReplicaDatabase, projectId: string, definitions: readonly ProjectReplicaDefinition[]) {
  const types = definitions.flatMap(d => d.journalTypes), operations = definitions.flatMap(d => d.receiptOperations);
  const fields = [...new Set(definitions.flatMap(d => d.sequenceFields))];
  const source = (): ProjectReplicaRow[] => readProjectJournalEvents(db, projectId, types).map(portableJournalRow);
  const read = () => {
    const events = source();
    const encode = (value: unknown): string => {
      if (!Number.isSafeInteger(value) || Number(value) < 0) throw replicaError('replica_sequence_invalid');
      const anchor = [...events].reverse().find(row => Number(row.seq) <= Number(value));
      return anchor ? `@event:${anchor.event_id}` : '@start';
    };
    const rows = events.map(({ seq: _seq, ...row }) => row);
    const receipts = readProjectJournalReceipts(db, projectId, operations);
    return { value: mapReplicaSequences({ events: rows, receipts }, fields, encode), encode };
  };
  const validate = (value: unknown): { events: ProjectReplicaRow[]; receipts: ProjectReplicaRow[] } => {
    const { events, receipts } = validateProjectReplicaJournal(value, projectId, definitions);
    for (const row of events) {
      const existing = projectJournalEventOwner(db, String(row.event_id));
      if (existing && (existing.project_id !== projectId || !types.some(pattern => like(String(existing.type), pattern)))) invalidJournal();
    }
    return { events, receipts };
  };
  return {
    read, validate,
    installJournal(mark: (expression: string) => string) {
      const kind = definitions[0]?.assetKind;
      if (!kind || !/^[a-z][a-z0-9_]*$/.test(kind) || definitions.some(d => d.assetKind !== kind)) invalidJournal();
      if (!types.length) return;
      const name = kind + '_journal_sync';
      for (const pattern of types) if (!VALID_JOURNAL_PATTERN.test(pattern)) invalidJournal();
      const filter = types.map(pattern => `NEW.type LIKE '${pattern}'`).join(' OR ');
      installReplicaTrigger(db, name, `CREATE TRIGGER ${name} AFTER INSERT ON events WHEN NEW.type<>'board.created' AND (${filter}) BEGIN ${mark(`json_array(NEW.project_id,'${kind}',NEW.project_id)`)} END`);
    },
    apply(value: unknown) {
      const { events, receipts } = validate(value);
      clearProjectJournalFamilies(db, projectId, { types, operations });
      const ids = new Map<string, number>();
      // Fresh target sequences preserve source order even when old copies had interleaved local histories.
      for (const row of events) ids.set(String(row.event_id), insertProjectJournalEvent(db, row));
      const decode = (v: unknown): number => {
        if (v === '@start') return 0;
        if (typeof v !== 'string' || !v.startsWith('@event:') || !ids.has(v.slice(7))) throw replicaError('replica_sequence_missing');
        return ids.get(v.slice(7))!;
      };
      for (const row of events) {
        const decoded = mapReplicaSequences(row, fields, decode) as ProjectReplicaRow;
        setProjectJournalEventPayload(db, String(row.event_id), String(decoded.payload_json));
      }
      for (const row of receipts) insertProjectJournalReceipt(db, mapReplicaSequences(row, fields, decode) as ProjectReplicaRow);
      return decode;
    },
  };
}

const identityOf = (table: ProjectReplicaTable, row: ProjectReplicaRow): string => JSON.stringify(table.keys.map(key => row[key]));

/** Installs the technical journal from owner declarations, without granting upload permission. */
export function installProjectReplicaJournal(db: ReplicaDatabase, namespace: string, definitions: readonly ProjectReplicaDefinition[], projectIds?: readonly string[]): void {
  replicaTransaction(db, () => {
    initializeReplica(namespacedReplicaDatabase(db, namespace));
    const kind = definitions[0]?.assetKind;
    if (!kind || definitions.some(d => d.assetKind !== kind) || !/^[a-z][a-z0-9_]*$/.test(kind)) throw replicaError('replica_identifier_invalid');
    const marker = `${definitions[0]!.id}_sync_${definitions[0]!.tables.find(t => !t.keepRoot)!.name}_insert`;
    const initialized = db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(marker);
    const mark = (key: string) => replicaMarkSql(key).replace(/\breplica_/g, namespace + '_replica_');
    for (const definition of definitions) createProjectReplicaSection(db, definition, '').installJournal(mark);
    createProjectReplicaJournal(db, '', definitions).installJournal(mark);
    if (initialized) return;
    const root = definitions.flatMap(d => d.tables).find(t => t.keepRoot);
    if (!projectIds && (!root || root.keys.length !== 1)) throw replicaError('replica_root_invalid');
    const ids = projectIds ?? db.prepare(`SELECT ${root!.keys[0]} AS id FROM ${root!.name}`).all().map(row => String(row.id));
    for (const projectId of ids) {
      if (typeof projectId !== 'string' || !projectId || projectId.length > 80) throw replicaError('replica_identifier_invalid');
      const sections = definitions.map(d => createProjectReplicaSection(db, d, projectId).read());
      if (!sections.some(section => Object.entries(section).some(([table, rows]) => table !== root?.name && rows.length > 0))) continue;
      queueReplicaChange(namespacedReplicaDatabase(db, namespace), JSON.stringify([projectId, kind, projectId]));
    }
  });
}

/**
 * SQL is derived exclusively from owner declarations. This layer does not discover business tables. `selected` is what the tables' `where`
 * is asked for: the project, or in a `per_record` collection the one record.
 */
export function createProjectReplicaSection(db: ReplicaDatabase, definition: ProjectReplicaDefinition, projectId: string, selected = projectId): ProjectReplicaSection {
  for (const table of definition.tables) {
    for (const identifier of [definition.id, definition.assetKind, table.name, ...table.columns, ...table.keys]) {
      if (typeof identifier !== 'string' || !/^[a-z][a-z0-9_]*$/.test(identifier)) throw replicaError('replica_identifier_invalid');
    }
    if (table.journalColumns && (!table.journalColumns.length || new Set(table.journalColumns).size !== table.journalColumns.length || table.journalColumns.some(column => !table.columns.includes(column)))) throw replicaError('replica_identifier_invalid');
  }
  const where = (table: ProjectReplicaTable) => table.where ?? `${table.projectColumn ?? 'project_id'} = ?`;
  const local = (): ProjectReplicaRows => Object.fromEntries(definition.tables.map(table => [table.name,
    db.prepare(`SELECT ${table.columns.join(',')} FROM ${table.name} WHERE ${where(table)} ORDER BY ${table.keys.join(',')}`).all(selected) as ProjectReplicaRow[],
  ]));
  const read = () => { const rows = local(); return definition.project?.(rows, projectId) ?? rows; };
  // A column's DEFAULT from this device's own schema (trusted DDL, never wire data), evaluated once when a new row lacks it.
  const defaults = new Map<string, ProjectReplicaRow[string]>();
  const columnDefault = (table: string, column: string) => {
    const name = table + '.' + column;
    if (!defaults.has(name)) {
      const declared = db.prepare(`SELECT dflt_value FROM pragma_table_info('${table}') WHERE name=?`).get(column)?.dflt_value;
      const value = typeof declared === 'string' ? db.prepare(`SELECT (${declared}) AS v`).get()!.v : null;
      defaults.set(name, portableCell(value) ? value : null);
    }
    return defaults.get(name)!;
  };
  return {
    read,
    fillFrom(rows, current = read()) {
      const result: ProjectReplicaRows = {};
      for (const table of definition.tables) {
        const mine = current[table.name] ?? [];
        if (!Object.hasOwn(rows, table.name)) { result[table.name] = mine; continue; }
        const byKey = new Map(mine.map(row => [identityOf(table, row), row]));
        result[table.name] = rows[table.name]!.map(row => {
          const missing = table.columns.filter(column => !Object.hasOwn(row, column));
          if (!missing.length) return row;
          const own = byKey.get(identityOf(table, row)), filled: ProjectReplicaRow = { ...row };
          for (const column of missing) filled[column] = own && Object.hasOwn(own, column) ? own[column]! : columnDefault(table.name, column);
          return filled;
        });
      }
      return result;
    },
    validate(value) {
      const rows = validateProjectReplicaRows(value, definition, projectId);
      for (const table of definition.tables) for (const row of rows[table.name]!) {
        const identity = table.keys.map(key => row[key]);
        const clause = table.keys.map(key => `${key}=?`).join(' AND ');
        const existing = db.prepare(`SELECT 1 FROM ${table.name} WHERE ${clause}`).get(...identity);
        if (existing && !db.prepare(`SELECT 1 FROM ${table.name} WHERE (${where(table)}) AND ${clause}`).get(selected, ...identity)) {
          throw replicaError('replica_identity_scope_mismatch');
        }
      }
      definition.validate(rows, projectId);
      return rows;
    },
    write(incoming) {
      // The owner sees this device's rows before anything changes, and may refuse (an execution still running) or merge its local state.
      const captured = local();
      definition.beforeClear?.(captured, projectId);
      const rows = definition.restore ? validateProjectReplicaRows(definition.restore(incoming, captured, projectId), definition, projectId) : incoming;
      // Rows the copy no longer has go first, children before parents; a kept root stays. Rows it keeps are never deleted and
      // re-inserted, so a cascade from them cannot reach a table the copy did not carry.
      for (const table of [...definition.tables].reverse()) {
        if (table.keepRoot) continue;
        const wanted = new Set(rows[table.name]!.map(row => identityOf(table, row))), clause = table.keys.map(key => `${key}=?`).join(' AND ');
        for (const row of captured[table.name]!) if (!wanted.has(identityOf(table, row))) db.prepare(`DELETE FROM ${table.name} WHERE (${where(table)}) AND ${clause}`).run(selected, ...table.keys.map(key => row[key]!));
      }
      // Then each row in place: an unchanged row is left alone, a changed one updated, a new one inserted.
      for (const table of definition.tables) {
        const before = new Map(captured[table.name]!.map(row => [identityOf(table, row), row])), values = table.columns.filter(c => !table.keys.includes(c));
        for (const row of rows[table.name]!) {
          const old = before.get(identityOf(table, row));
          if (old) {
            if (!values.length || values.every(c => old[c] === row[c])) continue;
            db.prepare(`UPDATE ${table.name} SET ${values.map(c => `${c}=?`).join(',')} WHERE (${where(table)}) AND ${table.keys.map(key => `${key}=?`).join(' AND ')}`).run(...values.map(c => row[c]!), selected, ...table.keys.map(key => row[key]!));
          } else {
            const update = table.keepRoot && values.length ? ` ON CONFLICT(${table.keys.join(',')}) DO UPDATE SET ${values.map(c => `${c}=excluded.${c}`).join(',')}` : '';
            db.prepare(`INSERT INTO ${table.name} (${table.columns.join(',')}) VALUES (${sqlPlaceholders(table.columns.length)})${update}`).run(...table.columns.map(c => row[c]!));
          }
          // C-11: a new or changed parent can move the row outside the partition even when a foreign key exists.
          if (table.where && !db.prepare(`SELECT 1 FROM ${table.name} WHERE (${where(table)}) AND ${table.keys.map(key => `${key}=?`).join(' AND ')}`).get(selected, ...table.keys.map(key => row[key]!))) {
            throw replicaError('replica_identity_scope_mismatch');
          }
        }
      }
    },
    installJournal(mark) {
      for (const table of definition.tables) for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
        const name = `${definition.id}_sync_${table.name}_${operation.toLowerCase()}`;
        const row = operation === 'DELETE' ? 'OLD' : 'NEW';
        const project = table.projectExpression?.replaceAll('$row', row) ?? `${row}.${table.projectColumn ?? 'project_id'}`;
        const predicate = operation === 'UPDATE' && table.journalUpdateCondition ? table.journalUpdateCondition.replaceAll('$old', 'OLD').replaceAll('$new', 'NEW') : table.journalCondition?.replaceAll('$row', row);
        const condition = predicate ? ' WHEN ' + predicate : '';
        const updated = operation === 'UPDATE' && table.journalColumns ? ' OF ' + table.journalColumns.join(',') : '';
        installReplicaTrigger(db, name, `CREATE TRIGGER ${name} ${operation === 'DELETE' ? 'BEFORE' : 'AFTER'} ${operation}${updated} ON ${table.name}${condition} BEGIN ${mark(`json_array(${project},'${definition.assetKind}',${project})`)} END`);
      }
    },
  };
}

/** What a section's copy carried beyond this version's declaration (decision 105): tables it does not declare, and each declared row's other fields by its key. */
export interface ProjectReplicaExtras { tables?: Record<string, unknown>; rows?: Record<string, Record<string, Record<string, unknown>>> }

/**
 * Another device's section as this version reads it (decision 105). Each present cell is checked as before: portable, `_json` parses,
 * `project_id` is this partition, keys present, non-empty and unique. A declared table or column the copy lacks is left out, for the
 * section's `fillFrom` to fill from this device; what it carries beyond the declaration comes back as `extras`, never as a column.
 */
export function receiveProjectReplicaRows(value: unknown, definition: ProjectReplicaDefinition, projectId: string): { rows: ProjectReplicaRows; extras?: ProjectReplicaExtras } {
  const input = splitFields(value, definition.tables.map(table => table.name), () => { throw replicaError('replica_tables_invalid'); });
  const rows: ProjectReplicaRows = {}, kept: NonNullable<ProjectReplicaExtras['rows']> = {};
  for (const table of definition.tables) {
    if (!Object.hasOwn(input.fields, table.name)) continue;
    const list = input.fields[table.name];
    if (!Array.isArray(list) || list.length > 10000) throw replicaError('replica_rows_invalid');
    const seen = new Set<string>(), rest: Record<string, Record<string, unknown>> = {};
    rows[table.name] = list.map(entry => {
      const split = splitFields(entry, table.columns, () => { throw replicaError('replica_columns_invalid'); });
      const row = split.fields as ProjectReplicaRow;
      for (const column of Object.keys(row)) if (!portableCell(row[column])) throw replicaError('replica_value_invalid');
      // Declared or not, a row that names a project names this one: another project's row is never kept, not even as an extra.
      if ((table.columns.includes('project_id') || Object.hasOwn(split.rest, 'project_id')) && (Object.hasOwn(row, 'project_id') ? row.project_id : split.rest.project_id) !== projectId) throw replicaError('replica_scope_mismatch');
      if (table.projectColumn && table.columns.includes(table.projectColumn) && row[table.projectColumn] !== projectId) throw replicaError('replica_scope_mismatch');
      for (const column of table.columns.filter(c => c.endsWith('_json'))) if (Object.hasOwn(row, column) && row[column] !== null) {
        if (typeof row[column] !== 'string') throw replicaError('replica_json_invalid');
        JSON.parse(row[column] as string);
      }
      const identity = identityOf(table, row);
      if (table.keys.some(k => !Object.hasOwn(row, k) || row[k] === null || row[k] === '') || seen.has(identity)) throw replicaError('replica_identity_invalid');
      seen.add(identity);
      if (Object.keys(split.rest).length) putProperty(rest, identity, split.rest);
      return row;
    });
    if (Object.keys(rest).length) putProperty(kept, table.name, rest);
  }
  const extras: ProjectReplicaExtras = {};
  if (Object.keys(input.rest).length) extras.tables = input.rest;
  if (Object.keys(kept).length) extras.rows = kept;
  return Object.keys(extras).length ? { rows, extras } : { rows };
}

/** Complete rows: every declared table and column must be there; anything else is not read. */
export function validateProjectReplicaRows(value: unknown, definition: ProjectReplicaDefinition, projectId: string): ProjectReplicaRows {
  const { rows } = receiveProjectReplicaRows(value, definition, projectId);
  for (const table of definition.tables) {
    if (!Object.hasOwn(rows, table.name)) throw replicaError('replica_tables_invalid');
    for (const row of rows[table.name]!) if (table.columns.some(c => !Object.hasOwn(row, c))) throw replicaError('replica_columns_invalid');
  }
  return rows;
}

/** Declared fields win; a row this device deleted takes its kept fields with it; tables this version does not declare go back as they came. */
export function withProjectReplicaExtras(definition: ProjectReplicaDefinition, rows: ProjectReplicaRows, extras: ProjectReplicaExtras | undefined): Record<string, unknown> {
  if (!extras) return rows;
  const result: Record<string, unknown> = { ...extras.tables };
  for (const table of definition.tables) {
    if (!Object.hasOwn(rows, table.name)) continue;
    const kept = extras.rows && Object.hasOwn(extras.rows, table.name) ? extras.rows[table.name]! : undefined;
    putProperty(result, table.name, rows[table.name]!.map(row => {
      const identity = identityOf(table, row);
      return kept && Object.hasOwn(kept, identity) ? { ...kept[identity], ...row } : row;
    }));
  }
  return result;
}

const sectionErrors = defineErrorCodes('storage', { sync_sections_invalid: 'invalid', sync_sections_scope: 'forbidden' });
const invalidSections = (): never => { throw sectionErrors.sync_sections_invalid('Invalid project replica sections', { key: 'common.error.invalid' }, { reason: 'sync.project_sections_invalid' }); };

/**
 * A project's sections as they are stored and carried inline. `format` tells this encoding apart from the chunked one the Host's
 * project content codec uses: two values of one field, chosen by size, not a version. Neither moves on its own.
 */
export const PROJECT_SECTIONS_INLINE_ENCODING = { format: 1 } as const;

/** What a project sections copy carried beyond this version's declaration, kept by key and sent back with it (decision 105). */
export interface ProjectSectionsExtras { envelope?: Record<string, unknown>; project?: Record<string, unknown>; facts?: Record<string, unknown>; parts?: Record<string, ProjectReplicaExtras> }

/**
 * The envelope every project sections copy shares, read as this version knows it (decision 105). `format`, `spaceId`, `project` (`id`,
 * `title`), `facts` and the owner's `required` fields (its journal) must be there; each declared part it carries is read with
 * `receiveProjectReplicaRows`, and a part it lacks is left out for the sections to keep. Anything else comes back as `extras`.
 * The caller checks the size of the whole copy, extras included.
 */
export function receiveProjectSections(value: unknown, definitions: readonly ProjectReplicaDefinition[], context: { spaceId: string; projectId: string }, refuse: { invalid(): never; mismatch(): never }, required: readonly string[] = []) {
  const named = ['format', 'spaceId', 'project', 'facts', ...required], wire = splitFields(value, named, refuse.invalid);
  if (named.some(field => !Object.hasOwn(wire.fields, field))) refuse.invalid();
  const project = splitFields(wire.fields.project, ['id', 'title'], refuse.invalid), title = project.fields.title;
  if (wire.fields.format !== PROJECT_SECTIONS_INLINE_ENCODING.format || wire.fields.spaceId !== context.spaceId || project.fields.id !== context.projectId || typeof title !== 'string' || !title.trim()) refuse.mismatch();
  const facts = splitFields(wire.fields.facts, definitions.map(d => d.id), refuse.invalid);
  const parts: Record<string, ProjectReplicaRows> = {}, kept: Record<string, ProjectReplicaExtras> = {};
  for (const d of definitions) {
    if (!Object.hasOwn(facts.fields, d.id)) continue;
    const received = receiveProjectReplicaRows(facts.fields[d.id], d, context.projectId);
    parts[d.id] = received.rows;
    if (received.extras) kept[d.id] = received.extras;
  }
  const extras: ProjectSectionsExtras = {};
  if (Object.keys(wire.rest).length) extras.envelope = wire.rest;
  if (Object.keys(project.rest).length) extras.project = project.rest;
  if (Object.keys(facts.rest).length) extras.facts = facts.rest;
  if (Object.keys(kept).length) extras.parts = kept;
  return { fields: wire.fields, title: title as string, facts: parts, extras: Object.keys(extras).length ? extras : undefined };
}

/** A sections copy with what it kept merged back: declared fields win, unknown envelope fields, parts and tables go back as they came. */
export function withProjectSectionsExtras<T extends { project: { id: string; title: string }; facts: Record<string, unknown> }>(wire: T, definitions: readonly ProjectReplicaDefinition[], extras: ProjectSectionsExtras | undefined): T {
  if (!extras) return wire;
  const facts: Record<string, unknown> = { ...extras.facts };
  for (const d of definitions) {
    if (!Object.hasOwn(wire.facts, d.id)) continue;
    const kept = extras.parts && Object.hasOwn(extras.parts, d.id) ? extras.parts[d.id] : undefined;
    putProperty(facts, d.id, withProjectReplicaExtras(d, wire.facts[d.id] as ProjectReplicaRows, kept));
  }
  return { ...extras.envelope, ...wire, project: { ...extras.project, ...wire.project }, facts };
}

/** Pure check before a Host creates a missing project: envelope, scope and every present cell. Owner validation runs on apply, on the completed rows. */
export function validateProjectContentReplication(value: unknown, definitions: readonly ProjectReplicaDefinition[], context: { spaceId: string; projectId: string; authorize(): void }) {
  context.authorize();
  const received = receiveProjectSections(value, definitions, context, { invalid: invalidSections, mismatch: invalidSections });
  context.authorize();
  return received;
}

/** Every declared table empty: writing it removes the section. */
export function emptyProjectReplicaRows(definition: ProjectReplicaDefinition): ProjectReplicaRows {
  return Object.fromEntries(definition.tables.map(table => [table.name, []]));
}

/** Transactional project replication of explicit owner sections, without discovery or execution. */
export function createProjectContentReplicaFactory(definitions: readonly ProjectReplicaDefinition[], namespace: string, kind: string) {
  if (!definitions.length || definitions.some(d => d.assetKind !== kind)) invalidSections();
  return (db: ReplicaDatabase, context: { spaceId: string; projectId: string; title: string; authorize(): void; conflictState?: SyncConflictState }) => {
    const bound = readDatabaseSpace(db);
    if (bound?.kind !== 'personal' || bound.spaceId !== context.spaceId) throw sectionErrors.sync_sections_scope('Project replica space mismatch', { key: 'common.error.forbidden' }, { reason: 'sync.space_mismatch' });
    const sections = definitions.map(d => createProjectReplicaSection(db, d, context.projectId));
    const replica = namespacedReplicaDatabase(db, namespace);
    const key = JSON.stringify([context.projectId, kind, context.projectId]);
    const check = (input: string) => { if (input !== key) throw sectionErrors.sync_sections_scope('Project replica key mismatch', { key: 'common.error.forbidden' }, { reason: 'sync.project_asset_mismatch' }); };
    const wire = (title: string, facts: Record<string, ProjectReplicaRows>) => ({ ...PROJECT_SECTIONS_INLINE_ENCODING, spaceId: context.spaceId, project: { id: context.projectId, title }, facts });
    return createSqliteReplica(replica, {
      authorize: context.authorize, conflictState: context.conflictState,
      read(input) {
        check(input);
        const facts = Object.fromEntries(definitions.map((d, i) => [d.id, sections[i]!.validate(sections[i]!.read())]));
        if (!Object.values(facts).some(part => Object.values(part).some(rows => rows.length))) return null;
        return withProjectSectionsExtras(wire(context.title, facts), definitions, readReplicaExtras(replica, key) as ProjectSectionsExtras | undefined);
      },
      readReceived(input, value) {
        check(input);
        const received = validateProjectContentReplication(value, definitions, context);
        return withProjectSectionsExtras(wire(received.title, received.facts), definitions, received.extras);
      },
      apply(input, value) {
        check(input);
        db.exec('PRAGMA defer_foreign_keys=ON');
        if (value === null) {
          [...sections].reverse().forEach((section, i) => section.write(emptyProjectReplicaRows(definitions[definitions.length - 1 - i]!)));
          writeReplicaExtras(replica, key, undefined);
          return;
        }
        const received = validateProjectContentReplication(value, definitions, context);
        const rows = definitions.map((d, i) => sections[i]!.validate(sections[i]!.fillFrom(received.facts[d.id] ?? {})));
        sections.forEach((section, i) => section.write(rows[i]!));
        if (db.prepare('PRAGMA foreign_key_check').get()) invalidSections();
        writeReplicaExtras(replica, key, received.extras as Record<string, unknown> | undefined);
      },
    });
  };
}
