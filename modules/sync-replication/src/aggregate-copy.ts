import type {ProjectCopyAsset,ProjectCopyOwner} from '@molis-ai/molis-work-contracts/services/placement';
import {aggregateNamesProject} from './aggregate-tracking.js';
import {readFields,readRow} from '@molis-ai/molis-work-plugin-sdk';
import {createAggregatePortableOwner,type AggregateDefinition,type AggregateRecords,type AggregateReplicaContext,type PortableRow} from './aggregate-replica.js';
import {readDatabaseSpace} from '@molis-ai/molis-work-storage';
import {hasReplicaHistory,replicaTransaction,type ReplicaDatabase} from '@molis-ai/molis-work-sync-journal';
import {syncError} from '@molis-ai/molis-work-sync-journal';

export interface AggregateCopyContext extends AggregateReplicaContext {direction:'source'|'target'}
/** Capture immutable scope while preserving class/private-field based authority and project readers. */
export function scopeAggregateCopyContext(context:AggregateCopyContext):AggregateCopyContext {
 if(context.direction!=='source'&&context.direction!=='target')throw syncError('invalid','sync.copy_direction_invalid');
 return Object.freeze({spaceId:context.spaceId,direction:context.direction,authorize:context.authorize.bind(context),project:context.project.bind(context),canUploadProject:context.canUploadProject.bind(context),hasArtifact:context.hasArtifact.bind(context),conflictState:context.conflictState,...(context.hasReference?{hasReference:context.hasReference.bind(context)}:{})});
}
/** Reuses declared owner projections, without opening sync journals for local-space reads. */
export function createAggregateCopy(db:ReplicaDatabase,definitions:readonly AggregateDefinition[],context:AggregateCopyContext):ProjectCopyOwner {
 context=scopeAggregateCopyContext(context);
 const binding=readDatabaseSpace(db);if(!binding||binding.spaceId!==context.spaceId||context.direction==='target'&&binding.kind!=='personal')throw syncError('scope','sync.copy_space_mismatch');
 const owner=createAggregatePortableOwner(db,definitions,context);
 const parse=(asset:ProjectCopyAsset)=>{
  context.authorize();const key:unknown=JSON.parse(asset.key);
  if(!Array.isArray(key)||key.length!==3||key.some(part=>typeof part!=='string'||!part||part.length>80))throw syncError('invalid','sync.copy_asset_id_invalid');
  const definition=definitions.find(d=>d.kind===key[1]);if(!definition?.copy)throw syncError('unsupported','sync.copy_unsupported');
  const mismatch=():never=>{throw syncError('scope','sync.copy_asset_mismatch');},invalid=():never=>{throw syncError('invalid','sync.asset_format_invalid');};
  const value=readFields(asset.value,['format','spaceId','project','record','children'], mismatch),project=readFields(value.project,['id','title'], mismatch),given=readFields(value.children,definition.children.map(c=>c.table), mismatch);
  const record=readRow(value.record,definition.columns,invalid),children:Record<string,PortableRow[]>={};
  if(value.format!==1||value.spaceId!==context.spaceId||project.id!==key[0]||typeof project.title!=='string'||record.id!==key[2]||aggregateNamesProject(definition)&&record.project_id!==key[0])mismatch();
  for(const child of definition.children){const rows=given[child.table];if(!Array.isArray(rows)||rows.length>10000)throw syncError('invalid','sync.copy_children_invalid');const seen=new Set<string>();children[child.table]=rows.map(input=>{const row=readRow(input,child.columns,invalid),ids=(child.identityColumns??['id']).map(column=>row[column]);if(row[child.parent]!==key[2]||child.columns.includes('project_id')&&row.project_id!==key[0]||ids.some(id=>typeof id!=='string'||!id||id.length>200)||seen.has(JSON.stringify(ids)))throw syncError('invalid','sync.copy_child_mismatch');seen.add(JSON.stringify(ids));return row;});}
  const records={record,children};definition.validate(records);return {definition,records,projectId:String(key[0]),id:String(key[2])};
 };
 const comparable=(records:AggregateRecords,definition:AggregateDefinition)=>JSON.stringify({record:definition.columns.filter(column=>column!==definition.timestampVersionColumn).map(column=>[column,records.record[column]]),children:definition.children.map(child=>{const rows=records.children[child.table]!.map(row=>JSON.stringify(child.columns.map(column=>[column,row[column]])));return [child.table,child.orderBy==='rowid'?rows:rows.sort()];})});
 return {
  read(reference){context.authorize();const definition=definitions.find(d=>d.copy?.kind===reference.kind);if(!definition||typeof reference.projectId!=='string'||!reference.id||reference.id.length>80)throw syncError('scope','sync.copy_reference_mismatch');context.project(reference.projectId);const key=JSON.stringify([reference.projectId,definition.kind,reference.id]),value=owner.read(key);context.authorize();return value===null?null:{key,value};},
  kinds:definitions.filter(d=>d.copy).map(d=>d.copy!.kind),
  snapshot(projectId){context.authorize();return replicaTransaction(db,()=>{context.authorize();context.project(projectId);const result:ProjectCopyAsset[]=[];for(const d of definitions){const rows=aggregateNamesProject(d)?db.prepare(`SELECT id FROM ${d.table} WHERE project_id=? ORDER BY id`).all(projectId):db.prepare('SELECT project_id FROM sync_context WHERE id=1').get()?.project_id===projectId?db.prepare(`SELECT id FROM ${d.table} ORDER BY id`).all():[];if(rows.length&&!d.copy)throw syncError('unsupported','sync.project_copy_unsupported');for(const row of rows){const key=JSON.stringify([projectId,d.kind,row.id]),value=owner.read(key);if(value!==null)result.push({key,value});}}context.authorize();return result;});},
  references(asset){const {definition,records,projectId}=parse(asset);return definition.copy!.references?.(records,projectId)??[];},
  fork(asset,identity){
   if(context.direction!=='source')throw syncError('scope','sync.copy_source_required');
   const {definition,records,projectId,id}=parse(asset);if(identity.sourceSpaceId!==context.spaceId||identity.sourceProjectId!==projectId||identity.targetSpaceId===identity.sourceSpaceId||identity.targetProjectId===identity.sourceProjectId||!identity.targetSpaceId||typeof identity.targetProjectId!=='string'||!identity.targetProjectId||identity.targetProjectId.length>80||!identity.targetTitle?.trim()||identity.targetTitle.length>120)throw syncError('scope','sync.copy_mapping_mismatch');
   if(identity.project(projectId)!==identity.targetProjectId)throw syncError('scope','sync.copy_project_changed');
   const next=structuredClone(records),targetId=identity.id(definition.copy!.kind,id);if(typeof targetId!=='string'||!targetId||targetId.length>80||targetId===id)throw syncError('invalid','sync.copy_identity_reused');next.record.id=targetId;if(aggregateNamesProject(definition))next.record.project_id=identity.targetProjectId;
   for(const child of definition.children)for(const row of next.children[child.table]!){row[child.parent]=targetId;if(child.columns.includes('project_id'))row.project_id=identity.targetProjectId;if((child.identityColumns??['id']).includes('id'))row.id=identity.id(definition.copy!.kind+'.'+child.table,String(row.id));}
   definition.copy!.rebase?.(next,identity);definition.validate(next);context.authorize();
   return {key:JSON.stringify([identity.targetProjectId,definition.kind,targetId]),value:{format:1,spaceId:identity.targetSpaceId,project:{id:identity.targetProjectId,title:identity.targetTitle},...next}};
  },
  apply(asset){context.authorize();replicaTransaction(db,()=>{
   context.authorize();if(context.direction!=='target'||binding.kind!=='personal')throw syncError('scope','sync.copy_target_personal');
   const {definition,records,projectId}=parse(asset);context.project(projectId);const current=owner.read(asset.key);
   if(current!==null){const old=parse({key:asset.key,value:current}).records;if(comparable(old,definition)!==comparable(records,definition))throw syncError('conflict','sync.copy_target_changed');context.authorize();return;}
   if(hasReplicaHistory(db,asset.key))throw syncError('conflict','sync.copy_target_history');
   owner.apply(asset.key,asset.value);context.authorize();
  });},
 };
}
