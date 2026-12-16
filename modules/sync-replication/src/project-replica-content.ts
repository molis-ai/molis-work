import type {ProjectReplicaDefinition,ProjectReplicaRows} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import {splitFields} from '@molis-ai/molis-work-plugin-sdk';
import {createProjectReplicaSection,receiveProjectReplicaRows,withProjectReplicaExtras,type ProjectReplicaExtras} from './project-replica.js';
import {createSqliteReplica,namespacedReplicaDatabase,readReplicaExtras,writeReplicaExtras,type ReplicaDatabase} from '@molis-ai/molis-work-sync-journal';
import {readDatabaseSpace} from '@molis-ai/molis-work-storage';

const errors=defineErrorCodes('storage',{sync_sections_invalid:'invalid',sync_sections_scope:'forbidden'});
/**
 * A project's sections as they are stored and carried inline. `format` tells this encoding apart from the chunked one the Host's
 * project content codec uses: two values of one field, chosen by size, not a version. Neither moves on its own.
 */
export const PROJECT_SECTIONS_INLINE_ENCODING={format:1} as const;

/** What a project sections copy carried beyond this version's declaration, kept by key and sent back with it (decision 105). */
export interface ProjectSectionsExtras {envelope?:Record<string,unknown>;project?:Record<string,unknown>;facts?:Record<string,unknown>;parts?:Record<string,ProjectReplicaExtras>}

/**
 * The envelope every project sections copy shares, read as this version knows it (decision 105). `format`, `spaceId`, `project` (`id`,
 * `title`), `facts` and the owner's `required` fields (its journal) must be there; each declared part it carries is read with
 * `receiveProjectReplicaRows`, and a part it lacks is left out for the sections to keep. Anything else comes back as `extras`.
 * The caller checks the size of the whole copy, extras included.
 */
export function receiveProjectSections(value:unknown,definitions:readonly ProjectReplicaDefinition[],context:{spaceId:string;projectId:string},refuse:{invalid():never;mismatch():never},required:readonly string[]=[]){
 const named=['format','spaceId','project','facts',...required],wire=splitFields(value,named,refuse.invalid);
 if(named.some(field=>!Object.hasOwn(wire.fields,field)))refuse.invalid();
 const project=splitFields(wire.fields.project,['id','title'],refuse.invalid),title=project.fields.title;
 if(wire.fields.format!==PROJECT_SECTIONS_INLINE_ENCODING.format||wire.fields.spaceId!==context.spaceId||project.fields.id!==context.projectId||typeof title!=='string'||!title.trim())refuse.mismatch();
 const facts=splitFields(wire.fields.facts,definitions.map(d=>d.id),refuse.invalid);
 const parts:Record<string,ProjectReplicaRows>={},kept:Record<string,ProjectReplicaExtras>={};
 for(const d of definitions){
  if(!Object.hasOwn(facts.fields,d.id))continue;
  const received=receiveProjectReplicaRows(facts.fields[d.id],d,context.projectId);
  parts[d.id]=received.rows;if(received.extras)kept[d.id]=received.extras;
 }
 const extras:ProjectSectionsExtras={};
 if(Object.keys(wire.rest).length)extras.envelope=wire.rest;
 if(Object.keys(project.rest).length)extras.project=project.rest;
 if(Object.keys(facts.rest).length)extras.facts=facts.rest;
 if(Object.keys(kept).length)extras.parts=kept;
 return {fields:wire.fields,title:title as string,facts:parts,extras:Object.keys(extras).length?extras:undefined};
}

/** A sections copy with what it kept merged back: declared fields win, unknown envelope fields, parts and tables go back as they came. */
export function withProjectSectionsExtras<T extends {project:{id:string;title:string};facts:Record<string,unknown>}>(wire:T,definitions:readonly ProjectReplicaDefinition[],extras:ProjectSectionsExtras|undefined):T{
 if(!extras)return wire;
 const facts:Record<string,unknown>={...extras.facts};
 for(const d of definitions){
  if(!Object.hasOwn(wire.facts,d.id))continue;
  const kept=extras.parts&&Object.hasOwn(extras.parts,d.id)?extras.parts[d.id]:undefined;
  Object.defineProperty(facts,d.id,{value:withProjectReplicaExtras(d,wire.facts[d.id] as ProjectReplicaRows,kept),enumerable:true,writable:true,configurable:true});
 }
 return {...extras.envelope,...wire,project:{...extras.project,...wire.project},facts};
}

/** Pure check before a Host creates a missing project: envelope, scope and every present cell. Owner validation runs on apply, on the completed rows. */
export function validateProjectContentReplication(value:unknown,definitions:readonly ProjectReplicaDefinition[],context:{spaceId:string;projectId:string;authorize():void}){
 context.authorize();const received=receiveProjectSections(value,definitions,context,{invalid,mismatch:invalid});
 context.authorize();return received;
}
/** Transactional project replication of explicit owner sections, without discovery or execution. */
export function createProjectContentReplicaFactory(definitions:readonly ProjectReplicaDefinition[],namespace:string,kind:string){
 if(!definitions.length||definitions.some(d=>d.assetKind!==kind))invalid();
 return (db:ReplicaDatabase,context:{spaceId:string;projectId:string;title:string;authorize():void;conflictState?:import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncConflictState})=>{
  const bound=readDatabaseSpace(db);if(bound?.kind!=='personal'||bound.spaceId!==context.spaceId)throw errors.sync_sections_scope('Project replica space mismatch', { key: 'common.error.forbidden' }, {reason:'sync.space_mismatch'});
  const sections=definitions.map(d=>createProjectReplicaSection(db,d,context.projectId));
  const replica=namespacedReplicaDatabase(db,namespace);
  const key=JSON.stringify([context.projectId,kind,context.projectId]);
  const check=(input:string)=>{if(input!==key)throw errors.sync_sections_scope('Project replica key mismatch', { key: 'common.error.forbidden' }, {reason:'sync.project_asset_mismatch'});};
  const wire=(title:string,facts:Record<string,ProjectReplicaRows>)=>({...PROJECT_SECTIONS_INLINE_ENCODING,spaceId:context.spaceId,project:{id:context.projectId,title},facts});
  return createSqliteReplica(replica,{authorize:context.authorize,conflictState:context.conflictState,
   read(input){check(input);const facts=Object.fromEntries(definitions.map((d,i)=>[d.id,sections[i]!.validate(sections[i]!.read())]));if(!Object.values(facts).some(part=>Object.values(part).some(rows=>rows.length)))return null;return withProjectSectionsExtras(wire(context.title,facts),definitions,readReplicaExtras(replica,key) as ProjectSectionsExtras|undefined);},
   readReceived(input,value){check(input);const received=validateProjectContentReplication(value,definitions,context);return withProjectSectionsExtras(wire(received.title,received.facts),definitions,received.extras);},
   apply(input,value){check(input);db.exec('PRAGMA defer_foreign_keys=ON');
    if(value===null){[...sections].reverse().forEach((section,i)=>section.write(empty(definitions[definitions.length-1-i]!)));writeReplicaExtras(replica,key,undefined);return;}
    const received=validateProjectContentReplication(value,definitions,context);
    const rows=definitions.map((d,i)=>sections[i]!.validate(sections[i]!.fillFrom(received.facts[d.id]??{})));
    sections.forEach((section,i)=>section.write(rows[i]!));
    if(db.prepare('PRAGMA foreign_key_check').get())invalid();
    writeReplicaExtras(replica,key,received.extras as Record<string,unknown>|undefined);
   },
  });
 };
}
/** Every declared table empty: writing it removes the section. */
export function emptyProjectReplicaRows(definition:ProjectReplicaDefinition):ProjectReplicaRows{return Object.fromEntries(definition.tables.map(table=>[table.name,[]]));}
const empty=emptyProjectReplicaRows;
function invalid():never{throw errors.sync_sections_invalid('Invalid project replica sections', { key: 'common.error.invalid' }, {reason:'sync.project_sections_invalid'});}
