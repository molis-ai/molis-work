import { compileAggregateTrackingSql, aggregateTrackingSeedSql, aggregateNamesProject } from './aggregate-tracking.js';
import {readDatabaseSpace} from '@molis-ai/molis-work-storage';
import { syncError } from '@molis-ai/molis-work-sync-journal';
import { portableCell, readRow, splitFields } from '@molis-ai/molis-work-plugin-sdk';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createSqliteReplica, initializeReplica, readReplicaExtras, replicaTransaction, writeReplicaExtras, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';

import type { SyncAggregateRecords as AggregateRecords, SyncAggregateDefinition as AggregateDefinition, SyncPortableRow as PortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
export type { SyncPortableRow as PortableRow, SyncAggregateRecords as AggregateRecords, SyncAggregateDefinition as AggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
export type {AggregateReplicaContext} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type {AggregateReplicaContext} from '@molis-ai/molis-work-contracts/platform/plugin-registration';

/** Owner-declared aggregate journal. This is not a database export/discovery API. */
export function initializeAggregateReplication(db: ReplicaDatabase, definitions: readonly AggregateDefinition[]): void {
  const binding=db.prepare('SELECT descriptor FROM molis_storage_space WHERE singleton=1').get();
  if(!binding||JSON.parse(String(binding.descriptor)).kind!=='personal')return;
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

export function createAggregateReplica(db: ReplicaDatabase, definitions: readonly AggregateDefinition[], context: AggregateReplicaContext): SyncReplicaAdapter {
  const binding=db.prepare('SELECT space_id,descriptor FROM molis_storage_space WHERE singleton=1').get();
  if(!binding||JSON.parse(String(binding.descriptor)).kind!=='personal'||binding.space_id!==context.spaceId)throw syncError("scope",'sync.space_mismatch');
  return createSqliteReplica(db,createAggregatePortableOwner(db,definitions,context,{keepsUnknown:true}));
}
/**
 * What a copy carried that this version does not name, kept by key (decision 105): the envelope's, the project's and the record's
 * other fields, child tables this version does not declare, and each declared child row's other fields by its identity.
 */
interface AggregateExtras {envelope?:Record<string,unknown>;project?:Record<string,unknown>;record?:Record<string,unknown>;tables?:Record<string,unknown>;rows?:Record<string,Record<string,Record<string,unknown>>>}
type AggregateEnvelope={format:1;spaceId:string;project:{id:string;title:string}}&AggregateRecords;

/**
 * Owner-declared portable facts; local-copy readers do not acquire personal sync permission or technical journals. With `keepsUnknown`
 * (the sync journal's owner) what another version's copy carries beyond the declaration is kept by key and sent again with this row.
 */
export function createAggregatePortableOwner(db:ReplicaDatabase,definitions:readonly AggregateDefinition[],context:AggregateReplicaContext,options:{keepsUnknown?:boolean}={}){
  const binding=readDatabaseSpace(db);context.authorize();if(!binding||binding.spaceId!==context.spaceId)throw syncError('scope','sync.content_space_mismatch');
  // A partition's own library holds one partition: the platform bound it (`sync_context` is the collection's own context row).
  const partition=()=>{
    const row=db.prepare('SELECT project_id FROM sync_context WHERE id=1').get();
    if(typeof row?.project_id!=='string'||!row.project_id)throw syncError('scope','sync.partition_unbound');
    return row.project_id;
  };
  const decode=(key:string) => {
    const parts:unknown=JSON.parse(key);
    if(!Array.isArray(parts)||parts.length!==3||!parts.every(v=>typeof v==='string'&&v.length>0&&v.length<=80))invalid();
    const [projectId,kind,id]=parts as string[];
    const definition=definitions.find(d=>d.kind===kind);if(!definition)invalid();
    if(!aggregateNamesProject(definition!)&&projectId!==partition())throw syncError("scope",'sync.asset_partition_mismatch');
    return {projectId:projectId!,id:id!,definition:definition!};
  };
  const local=(d:AggregateDefinition,id:string,projectId:string) => {
    const row=db.prepare(`SELECT * FROM ${d.table} WHERE id=?`).get(id);
    if(row&&aggregateNamesProject(d)&&row.project_id!==projectId)throw syncError("scope",'sync.asset_project_mismatch');
    // C-11: neither a snapshot nor a cascading remove can include another partition's child with the same parent key.
    for (const child of d.children) {
      if (child.columns.includes('project_id') && db.prepare(`SELECT 1 FROM ${child.table} WHERE ${child.parent}=? AND project_id IS NOT ? LIMIT 1`).get(id,projectId))
        throw syncError('scope','sync.child_asset_mismatch');
    }
    if(row&&d.busyColumn&&row[d.busyColumn])throw syncError("busy",'sync.publication_pending');
    return row;
  };
  const records=(d:AggregateDefinition,id:string,row:Record<string,unknown>):AggregateRecords=>({record:readRow(row,d.columns,invalid),children:Object.fromEntries(d.children.map(c=>[c.table,db.prepare(`SELECT ${c.columns.join(',')} FROM ${c.table} WHERE ${c.parent}=? ORDER BY ${c.orderBy}`).all(id).map(row=>readRow(row,c.columns,invalid))]))});
  /**
   * Pure: another device's copy, checked against the key; no reads of this library. A declared column it lacks is left out (apply keeps
   * the local value), and so is a child table it lacks (apply leaves those rows alone). What it carries that this version does not name
   * comes back as `extras` and is never read as a column. Present cells must still be portable; the keys, parent and project must be there.
   */
  const received=(key:string,value:unknown)=>{
    const {projectId,id,definition:d}=decode(key);
    const wire=splitFields(value,['format','spaceId','project','record','children'],invalid),envelope=wire.fields;
    const project=splitFields(envelope.project,['id','title'],invalid),named=project.fields;
    if(envelope.format!==1||envelope.spaceId!==context.spaceId||named.id!==projectId||typeof named.title!=='string'||named.title.length>120)invalid();
    const recordSplit=splitFields(envelope.record,d.columns,invalid),record=present(recordSplit.fields);
    if(record.id!==id||aggregateNamesProject(d)&&record.project_id!==projectId)invalid();
    const tables=splitFields(envelope.children,d.children.map(c=>c.table),invalid);
    const parsed:AggregateRecords={record,children:{}},rows:NonNullable<AggregateExtras['rows']>={};
    for(const c of d.children){
      if(!Object.hasOwn(tables.fields,c.table))continue;
      const given=tables.fields[c.table];if(!Array.isArray(given)||given.length>10000)invalid();
      const seen=new Set<string>(),kept:Record<string,Record<string,unknown>>={};
      parsed.children[c.table]=(given as unknown[]).map(input=>{
        const split=splitFields(input,c.columns,invalid),result=present(split.fields);
        const values=(c.identityColumns??['id']).map(k=>result[k]),identity=JSON.stringify(values);
        if(result[c.parent]!==id || (c.columns.includes('project_id') && result.project_id!==projectId)
          || values.some(v=>typeof v!=='string'||!v||v.length>200)||seen.has(identity))invalid();
        seen.add(identity);if(Object.keys(split.rest).length)put(kept,identity,split.rest);
        return result;
      });
      if(Object.keys(kept).length)put(rows,c.table,kept);
    }
    const extras:AggregateExtras={};
    if(Object.keys(wire.rest).length)extras.envelope=wire.rest;
    if(Object.keys(project.rest).length)extras.project=project.rest;
    if(Object.keys(recordSplit.rest).length)extras.record=recordSplit.rest;
    if(Object.keys(tables.rest).length)extras.tables=tables.rest;
    if(Object.keys(rows).length)extras.rows=rows;
    return {project:{id:projectId,title:named.title as string},parsed,extras:Object.keys(extras).length?extras:undefined};
  };
  /** Declared fields win; a child row this device deleted takes its kept fields with it; unknown tables go back as they came. */
  const withExtras=(d:AggregateDefinition,envelope:AggregateEnvelope,extras:AggregateExtras|undefined)=>{
    if(!extras)return envelope;
    const children:Record<string,unknown>={...extras.tables};
    for(const c of d.children){
      if(!Object.hasOwn(envelope.children,c.table))continue;
      const kept=extras.rows&&Object.hasOwn(extras.rows,c.table)?extras.rows[c.table]!:undefined;
      put(children,c.table,envelope.children[c.table]!.map(row=>{const identity=identityOf(c,row);return kept&&Object.hasOwn(kept,identity)?{...kept[identity],...row}:row;}));
    }
    return {...extras.envelope,format:envelope.format,spaceId:envelope.spaceId,project:{...extras.project,...envelope.project},record:{...extras.record,...envelope.record},children};
  };
  const extrasOf=(key:string)=>options.keepsUnknown?readReplicaExtras(db,key) as AggregateExtras|undefined:undefined;
  return {
    authorize:context.authorize,
    authorizeKey(key:string){context.authorize();context.project(decode(key).projectId);context.authorize();},
    belongsToProject:(key:string,projectId:string)=>decode(key).projectId===projectId,
    conflictState:context.conflictState,
    canUpload:(key:string)=>context.canUploadProject(decode(key).projectId),
    readReceived:(key:string,value:unknown)=>{const {project,parsed,extras}=received(key,value);return withExtras(decode(key).definition,{format:1,spaceId:context.spaceId,project,...parsed},extras);},
    read(key:string) {
      const {projectId,id,definition:d}=decode(key),project=context.project(projectId),row=local(d,id,projectId);
      if(!row)return null;
      const value=records(d,id,row);
      d.validate(value);
      const envelope=withExtras(d,{format:1,spaceId:context.spaceId,project:{id:projectId,title:project.title},...value},extrasOf(key));
      return envelope;
    },
    apply(key:string,value:unknown) {
      const {projectId,id,definition:d}=decode(key);context.project(projectId);
      const current=local(d,id,projectId);
      if(value===null){
        for(const c of [...d.children].reverse())db.prepare(`DELETE FROM ${c.table} WHERE ${c.parent}=?`).run(id);
        if(aggregateNamesProject(d))db.prepare(`DELETE FROM ${d.table} WHERE id=? AND project_id=?`).run(id,projectId);else db.prepare(`DELETE FROM ${d.table} WHERE id=?`).run(id);
        if(options.keepsUnknown)writeReplicaExtras(db,key,undefined);
        return;
      }
      const {parsed,extras}=received(key,value),record=parsed.record;
      for(const c of d.children)for(const result of parsed.children[c.table]??[]){
        const identity=c.identityColumns??['id'],values=identity.map(k=>result[k]!);
        const existing=db.prepare(`SELECT ${c.parent} FROM ${c.table} WHERE ${identity.map(k=>`${k}=?`).join(' AND ')}`).get(...values);
        if(existing&&existing[c.parent]!==id)throw syncError("scope",'sync.child_asset_mismatch');
      }
      if(d.timestampVersionColumn){
        const col=d.timestampVersionColumn;
        record[col]=new Date(Math.max(Date.now(),Object.hasOwn(record,col)?Date.parse(String(record[col])):0,current?Date.parse(String(current[col]))+1:0)).toISOString();
      }
      // Only the columns the copy carries are written: an existing row keeps its other values, a new one takes the table's DEFAULT or
      // NULL, and a NOT NULL column with no default refuses it (held as a conflict, both copies kept).
      const columns=d.columns.filter(k=>Object.hasOwn(record,k)),values=columns.map(k=>record[k]!);
      if(d.versionColumn){columns.push(d.versionColumn);values.push(Math.max(Number(current?.[d.versionColumn]??0),Number(db.prepare('SELECT version FROM aggregate_editor_versions WHERE key=?').get(key)?.version??0))+1);}
      // Target editor versions advance independently of remote revisions, invalidating stale forms.
      // SQLite checks NOT NULL on an upsert's insert row before its conflict clause, so an existing row is updated in place.
      const update=columns.filter(k=>k!=='id');
      if(!current)db.prepare(`INSERT INTO ${d.table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...values);
      else if(update.length)db.prepare(`UPDATE ${d.table} SET ${update.map(k=>`${k}=?`).join(',')} WHERE id=?`).run(...update.map(k=>values[columns.indexOf(k)]!),id);
      // A child table the copy carries is replaced in the copy's order; a row it keeps takes the local values of the columns the copy
      // lacks. A child table the copy does not carry is left as it is.
      const given=d.children.filter(c=>Object.hasOwn(parsed.children,c.table));
      const before=new Map(given.map(c=>[c.table,new Map(db.prepare(`SELECT * FROM ${c.table} WHERE ${c.parent}=?`).all(id).map(row=>[identityOf(c,row),row] as const))]));
      for(const c of [...given].reverse())db.prepare(`DELETE FROM ${c.table} WHERE ${c.parent}=?`).run(id);
      for(const c of given)for(const row of parsed.children[c.table]!){
        const kept=before.get(c.table)!.get(identityOf(c,row)),cols=c.columns.filter(k=>Object.hasOwn(row,k)||kept!==undefined&&Object.hasOwn(kept,k));
        db.prepare(`INSERT INTO ${c.table} (${cols.join(',')}) VALUES (${cols.map(()=>'?').join(',')})`).run(...cols.map(k=>Object.hasOwn(row,k)?row[k]!:kept![k]!));
      }
      // The owner checks the aggregate as it now stands, whole; a refusal rolls the apply back and the copy is held.
      const completed=records(d,id,local(d,id,projectId)!);
      d.validate(completed);d.dependencies?.(completed,context,projectId);
      if(options.keepsUnknown)writeReplicaExtras(db,key,extras as Record<string,unknown>|undefined);
    },
  };
}

function identityOf(c:AggregateDefinition['children'][number],row:Record<string,unknown>){return JSON.stringify((c.identityColumns??['id']).map(k=>row[k]));}
/** The named fields a copy carries, each a portable cell. */
function present(fields:Partial<Record<string,unknown>>):PortableRow {
  for(const value of Object.values(fields))if(!portableCell(value))invalid();
  return fields as PortableRow;
}
function put(target:Record<string,unknown>,key:string,value:unknown){Object.defineProperty(target,key,{value,enumerable:true,writable:true,configurable:true});}
function invalid():never{throw syncError("invalid",'sync.asset_format_invalid');}
