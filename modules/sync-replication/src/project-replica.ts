import { portableCell, splitFields } from '@molis-ai/molis-work-plugin-sdk';
import { installReplicaTrigger } from './replica-triggers.js';
import { replicaError } from './project-replica-errors.js';
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows, ProjectReplicaSection, ProjectReplicaTable } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { initializeReplica, namespacedReplicaDatabase, queueReplicaChange, replicaMarkSql, replicaTransaction } from '@molis-ai/molis-work-sync-journal';
import { createProjectReplicaJournal } from './project-replica-journal.js';

/** Installs the technical journal from owner declarations, without granting upload permission. */
export function installProjectReplicaJournal(db: ReplicaDatabase, namespace: string, definitions: readonly ProjectReplicaDefinition[], projectIds?:readonly string[]): void {
  replicaTransaction(db, () => {
    initializeReplica(namespacedReplicaDatabase(db, namespace));
    const kind=definitions[0]?.assetKind;
    if(!kind||definitions.some(d=>d.assetKind!==kind)||!/^[a-z][a-z0-9_]*$/.test(kind))throw replicaError('replica_identifier_invalid');
    const marker = `${definitions[0]!.id}_sync_${definitions[0]!.tables.find(t => !t.keepRoot)!.name}_insert`;
    const initialized = db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(marker);
    const mark = (key: string) => replicaMarkSql(key).replace(/\breplica_/g, namespace + '_replica_');
    for (const definition of definitions) createProjectReplicaSection(db, definition, '').installJournal(mark);
    createProjectReplicaJournal(db, '', definitions).installJournal(mark);
    if (initialized) return;
    const root = definitions.flatMap(d => d.tables).find(t => t.keepRoot);
    if (!projectIds&&(!root||root.keys.length!==1))throw replicaError('replica_root_invalid');
    const ids=projectIds??db.prepare(`SELECT ${root!.keys[0]} AS id FROM ${root!.name}`).all().map(row=>String(row.id));
    for (const projectId of ids) {
      if(typeof projectId!=='string'||!projectId||projectId.length>80)throw replicaError('replica_identifier_invalid');
      const sections = definitions.map(d => createProjectReplicaSection(db, d, projectId).read());
      if (!sections.some(section => Object.entries(section).some(([table, rows]) => table !== root?.name && rows.length > 0))) continue;
      queueReplicaChange(namespacedReplicaDatabase(db, namespace), JSON.stringify([projectId, kind, projectId]));
    }
  });
}

/** SQL is derived exclusively from owner declarations. This layer does not discover business tables. */
export function createProjectReplicaSection(db: ReplicaDatabase, definition: ProjectReplicaDefinition, projectId: string): ProjectReplicaSection {
  for (const table of definition.tables) {
    for (const identifier of [definition.id, definition.assetKind, table.name, ...table.columns, ...table.keys]) {
      if (typeof identifier!=='string'||!/^[a-z][a-z0-9_]*$/.test(identifier)) throw replicaError('replica_identifier_invalid');
    }
    if(table.journalColumns&&(!table.journalColumns.length||new Set(table.journalColumns).size!==table.journalColumns.length||table.journalColumns.some(column=>!table.columns.includes(column))))throw replicaError('replica_identifier_invalid');
  }
  const where = (table: ProjectReplicaTable) => table.where ?? `${table.projectColumn ?? 'project_id'} = ?`;
  const local = (): ProjectReplicaRows => Object.fromEntries(definition.tables.map(table => [table.name,
    db.prepare(`SELECT ${table.columns.join(',')} FROM ${table.name} WHERE ${where(table)} ORDER BY ${table.keys.join(',')}`).all(projectId) as ProjectReplicaRow[],
  ]));
  const read=()=>{const rows=local();return definition.project?.(rows,projectId)??rows;};
  // A column's DEFAULT from this device's own schema (trusted DDL, never wire data), evaluated once when a new row lacks it.
  const defaults=new Map<string,ProjectReplicaRow[string]>();
  const columnDefault=(table:string,column:string)=>{
    const name=table+'.'+column;
    if(!defaults.has(name)){
      const declared=db.prepare(`SELECT dflt_value FROM pragma_table_info('${table}') WHERE name=?`).get(column)?.dflt_value;
      const value=typeof declared==='string'?db.prepare(`SELECT (${declared}) AS v`).get()!.v:null;
      defaults.set(name,portableCell(value)?value:null);
    }
    return defaults.get(name)!;
  };
  return {
    read,
    fillFrom(rows,current=read()){
      const result:ProjectReplicaRows={};
      for(const table of definition.tables){
        const mine=current[table.name]??[];
        if(!Object.hasOwn(rows,table.name)){result[table.name]=mine;continue;}
        const byKey=new Map(mine.map(row=>[identityOf(table,row),row]));
        result[table.name]=rows[table.name]!.map(row=>{
          const missing=table.columns.filter(column=>!Object.hasOwn(row,column));
          if(!missing.length)return row;
          const own=byKey.get(identityOf(table,row)),filled:ProjectReplicaRow={...row};
          for(const column of missing)filled[column]=own&&Object.hasOwn(own,column)?own[column]!:columnDefault(table.name,column);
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
        if (existing && !db.prepare(`SELECT 1 FROM ${table.name} WHERE (${where(table)}) AND ${clause}`).get(projectId, ...identity)) {
          throw replicaError('replica_identity_scope_mismatch');
        }
      }
      definition.validate(rows, projectId);
      return rows;
    },
    write(incoming) {
      // The owner sees this device's rows before anything changes, and may refuse (an execution still running) or merge its local state.
      const captured=local();
      definition.beforeClear?.(captured,projectId);
      const rows=definition.restore?validateProjectReplicaRows(definition.restore(incoming,captured,projectId),definition,projectId):incoming;
      // Rows the copy no longer has go first, children before parents; a kept root stays. Rows it keeps are never deleted and
      // re-inserted, so a cascade from them cannot reach a table the copy did not carry.
      for (const table of [...definition.tables].reverse()) {
        if (table.keepRoot) continue;
        const wanted=new Set(rows[table.name]!.map(row=>identityOf(table,row))),clause=table.keys.map(key=>`${key}=?`).join(' AND ');
        for (const row of captured[table.name]!) if (!wanted.has(identityOf(table,row))) db.prepare(`DELETE FROM ${table.name} WHERE (${where(table)}) AND ${clause}`).run(projectId, ...table.keys.map(key=>row[key]!));
      }
      // Then each row in place: an unchanged row is left alone, a changed one updated, a new one inserted.
      for (const table of definition.tables) {
        const before=new Map(captured[table.name]!.map(row=>[identityOf(table,row),row])),values=table.columns.filter(c=>!table.keys.includes(c));
        for (const row of rows[table.name]!) {
          const old=before.get(identityOf(table,row));
          if (old) {
            if (!values.length||values.every(c=>old[c]===row[c])) continue;
            db.prepare(`UPDATE ${table.name} SET ${values.map(c=>`${c}=?`).join(',')} WHERE (${where(table)}) AND ${table.keys.map(key=>`${key}=?`).join(' AND ')}`).run(...values.map(c=>row[c]!), projectId, ...table.keys.map(key=>row[key]!));
          } else {
            const update = table.keepRoot && values.length ? ` ON CONFLICT(${table.keys.join(',')}) DO UPDATE SET ${values.map(c => `${c}=excluded.${c}`).join(',')}` : '';
            db.prepare(`INSERT INTO ${table.name} (${table.columns.join(',')}) VALUES (${table.columns.map(() => '?').join(',')})${update}`).run(...table.columns.map(c => row[c]!));
          }
          // C-11: a new or changed parent can move the row outside the partition even when a foreign key exists.
          if (table.where && !db.prepare(`SELECT 1 FROM ${table.name} WHERE (${where(table)}) AND ${table.keys.map(key => `${key}=?`).join(' AND ')}`).get(projectId, ...table.keys.map(key => row[key]!)))
            throw replicaError('replica_identity_scope_mismatch');
        }
      }
    },
    installJournal(mark) {
      for (const table of definition.tables) for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
        const name = `${definition.id}_sync_${table.name}_${operation.toLowerCase()}`;

        const row = operation === 'DELETE' ? 'OLD' : 'NEW';
        const project = table.projectExpression?.replaceAll('$row', row) ?? `${row}.${table.projectColumn ?? 'project_id'}`;
        const predicate=operation==='UPDATE'&&table.journalUpdateCondition?table.journalUpdateCondition.replaceAll('$old','OLD').replaceAll('$new','NEW'):table.journalCondition?.replaceAll('$row',row);
        const condition=predicate?' WHEN '+predicate:'';
        const updated=operation==='UPDATE'&&table.journalColumns?' OF '+table.journalColumns.join(','):'';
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
    rows[table.name] = list.map(value => {
      const split = splitFields(value, table.columns, () => { throw replicaError('replica_columns_invalid'); });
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
      if (Object.keys(split.rest).length) define(rest, identity, split.rest);
      return row;
    });
    if (Object.keys(rest).length) define(kept, table.name, rest);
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
    define(result, table.name, rows[table.name]!.map(row => {
      const identity = identityOf(table, row);
      return kept && Object.hasOwn(kept, identity) ? { ...kept[identity], ...row } : row;
    }));
  }
  return result;
}

function identityOf(table: ProjectReplicaTable, row: ProjectReplicaRow): string { return JSON.stringify(table.keys.map(key => row[key])); }
function define(target: Record<string, unknown>, key: string, value: unknown): void { Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true }); }
