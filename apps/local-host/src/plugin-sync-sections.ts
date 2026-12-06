import { isDeepStrictEqual } from 'node:util';
import type { PortableSections } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { ProjectCopyAsset, ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginSyncBinding, SyncSectionsDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { ProjectReplicaDefinition, ProjectReplicaRows, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { relationEdgesReplicationDefinition, relationEdgesTriggerCondition, CONTEXT_LEDGER_SCHEMA } from '@molis-ai/molis-work-module-context-ledger';
import { replicaTransaction, LOCAL_JOURNAL_SCHEMA_SQL, PROJECT_SECTIONS_INLINE_ENCODING, createProjectReplicaSection, createProjectReplicaJournal, emptyProjectReplicaRows, mapReplicaSequences, createSqliteReplica, readReplicaExtras, receiveProjectSections, replicaMarkSql, withProjectSectionsExtras, writeReplicaExtras, type ProjectSectionsExtras } from '@molis-ai/molis-work-storage';
import { createProjectChunkedContent } from './project-chunked-content.js';
import { pluginSyncAuthority } from './plugin-sync-authority.js';
import { createProjectEvidenceContent } from './project-replication-content.js';
import { replicaError } from './project-replication-errors.js';
import { projectApprovalSyncSelection } from './platform-sync-catalog.js';
import { hasApprovalOutcomes, verifyPluginApprovalLinks } from './project-approval-sync-links.js';

/** The project the open library is bound to (`bindPluginSyncProject`); the namespaced database names its own `sync_context`. */
const LIBRARY_PROJECT_SQL='(SELECT project_id FROM sync_context WHERE id=1)';
type Context = ReturnType<typeof pluginSyncAuthority>;
interface Port { readonly home: string; readonly manifest: PluginManifest; projectId(): string; assertActive(): void; authorize(permission: string): void }
type Adapter = (id: string, create: (db: ReplicaDatabase, context: Context) => SyncReplicaAdapter) => SyncReplicaAdapter;

/** Only structural owner relations are compiled. The shared journal is always the installation's namespace. */
function definitions(manifest: PluginManifest, value: SyncSectionsDefinition): ProjectReplicaDefinition[] {
  const namespace=manifest.plugin_uuid+':';
  const result: ProjectReplicaDefinition[]=value.business.map(owner=>({ ...owner, assetKind:value.kind,
    journalTypes:owner.journalTypes.map(type=>namespace+type), receiptOperations:owner.receiptOperations.map(type=>namespace+type),
    tables:owner.tables.map(table=>({ name:table.name, columns:table.columns, keys:table.keys, keepRoot:table.keepRoot,
      ...(table.projectColumn?{projectColumn:table.projectColumn}:{}),
      ...(table.parent?{where:`${table.parent.column} IN (SELECT ${table.parent.key} FROM ${table.parent.table} WHERE ${table.parent.projectColumn??'project_id'}=?)`,
        projectExpression:`(SELECT ${table.parent.projectColumn??'project_id'} FROM ${table.parent.table} WHERE ${table.parent.key}=$row.${table.parent.column})`}:{}),
      // A table that names no partition holds only its library's (U3, batch 109-1): read whole, under the project the library is bound to
      // (`sync_context`, as tracking keys it), whether that library is the project's own or the plugin's partition library.
      ...(!table.parent&&!table.columns.includes(table.projectColumn??'project_id')?{where:`? = ${LIBRARY_PROJECT_SQL}`,projectExpression:LIBRARY_PROJECT_SQL}:{}) })) }));
  for(const platform of value.platform){if(platform==='relation-edges')result.push(relationEdgesReplicationDefinition(value.kind,manifest.plugin_uuid));}
  return result;
}
function refuse():never{throw replicaError('replica_invalid');}
function owner(db:ReplicaDatabase,context:Context,projectId:string,definition:SyncSectionsDefinition,parts:readonly ProjectReplicaDefinition[],
  validateLinked: (facts: Readonly<Record<string, ProjectReplicaRows>>, previous?: () => Readonly<Record<string, ProjectReplicaRows>>) => void) {
  const sections=parts.map(d=>createProjectReplicaSection(db,d,projectId));
  const journal=definition.journal?createProjectReplicaJournal(db,projectId,parts):undefined;
  const readFacts = () => Object.fromEntries(parts.map((d,i)=>[d.id,sections[i]!.read()]));
  const fields=[...new Set(parts.flatMap(d=>d.sequenceFields))];
  const key=JSON.stringify([projectId,definition.kind,projectId]);
  const check=(input:string)=>{context.authorize();if(input!==key)throw replicaError('replica_key_invalid');context.project(projectId);};
  /**
   * Another device's copy as this version reads it (decision 105), still in its wire form (sequence anchors encoded): the declared parts,
   * tables and columns it carries, and `extras` for the rest. What it lacks is filled from this device's own copy on apply.
   */
  const received=(value:unknown)=>{
    const given=receiveProjectSections(value,parts,{spaceId:context.spaceId,projectId},{invalid:refuse,mismatch:()=>{throw replicaError('replica_scope_mismatch');}},journal?['journal']:[]);
    const copy={...PROJECT_SECTIONS_INLINE_ENCODING,spaceId:context.spaceId,project:{id:projectId,title:given.title},facts:given.facts,...(journal?{journal:journal.validate(given.fields.journal)}:{})};
    return {copy,facts:given.facts,extras:given.extras};
  };
  /** This device's facts as it would send them, sequence anchors encoded: what a received copy's gaps are filled from. */
  const ownWire=()=>{const facts=readFacts(),history=journal?.read();return (history?mapReplicaSequences(facts,fields,history.encode):facts) as Record<string,ProjectReplicaRows>;};
  return {authorize:context.authorize,conflictState:context.conflictState,authorizeKey:check,canUpload:()=>context.canUploadProject(projectId),
    read(input:string){
      check(input);const facts=readFacts();definition.validate?.(facts);validateLinked(facts);
      if(!Object.values(facts).some(part=>Object.values(part).some(rows=>rows.length)))return null;
      const history=journal?.read();return withProjectSectionsExtras({...PROJECT_SECTIONS_INLINE_ENCODING,spaceId:context.spaceId,project:{id:projectId,title:context.project(projectId).title},
        facts:(history?mapReplicaSequences(facts,fields,history.encode):facts) as Record<string,ProjectReplicaRows>,...(history?{journal:history.value as ProjectReplicaRows}:{})},parts,readReplicaExtras(db,key) as ProjectSectionsExtras|undefined);
    },
    readReceived(input:string,value:unknown){check(input);if(value===null)return null;const {copy,extras}=received(value);return withProjectSectionsExtras(copy,parts,extras);},
    apply(input:string,value:unknown){
      check(input);db.exec('PRAGMA defer_foreign_keys=ON');
      if(value===null){if(journal)throw replicaError('replica_invalid');for(let i=parts.length-1;i>=0;i--)sections[i]!.write(emptyProjectReplicaRows(parts[i]!));writeReplicaExtras(db,key,undefined);return;}
      const {copy,extras}=received(value),own=ownWire();
      const facts=Object.fromEntries(parts.map((d,i)=>[d.id,sections[i]!.fillFrom(copy.facts[d.id]??{},own[d.id])])) as Record<string,ProjectReplicaRows>;
      // Stable event anchors are decoded before owner validation, then verified again against the committed journal sequence.
      let restored=facts;
      if(journal){const ids=new Map(copy.journal!.events.map((e,i)=>[String(e.event_id),i+1]));
        const decode=(v:unknown)=>{if(v==='@start')return 0;if(typeof v!=='string'||!v.startsWith('@event:')||!ids.has(v.slice(7)))throw replicaError('replica_references_invalid');return ids.get(v.slice(7))!;};
        restored=mapReplicaSequences(facts,fields,decode) as Record<string,ProjectReplicaRows>;
      }
      restored=Object.fromEntries(parts.map((d,i)=>[d.id,sections[i]!.validate(restored[d.id])]));definition.validate?.(restored);
      validateLinked(restored, readFacts);
      if(journal){const decode=journal.apply(copy.journal);restored=mapReplicaSequences(facts,fields,decode) as Record<string,ProjectReplicaRows>;
        for(const rows of Object.values(restored).flatMap(part=>Object.values(part)))for(const row of rows)if('journal_seq' in row&&'event_id' in row&&row.journal_seq!==decode('@event:'+row.event_id))throw replicaError('replica_references_invalid');}
      definition.validate?.(restored);parts.forEach((d,i)=>sections[i]!.write(sections[i]!.validate(restored[d.id])));
      if(db.prepare('PRAGMA foreign_key_check').get())throw replicaError('replica_references_invalid');
      writeReplicaExtras(db,key,extras as Record<string,unknown>|undefined);context.authorize();
    },
  };
}
export function createPluginSectionsBinding(port:Port,collectionId:string,definition:SyncSectionsDefinition,adapter:Adapter,use:<T>(id:string,run:(db:ReplicaDatabase,context:Context)=>T,write?:boolean)=>T):PluginSyncBinding{
  const parts=definitions(port.manifest,definition);
  const collection = port.manifest.sync!.collections.find(row => row.id === collectionId)!;
  const identity = { plugin_id: port.manifest.plugin_uuid, publisher_id: port.manifest.publisher.publisher_id,
    publisher_signature: port.manifest.publisher.signature, collection_id: collectionId, schema_version: collection.schema_version };
  const grants=()=>{
    port.assertActive();
    if(definition.journal)port.authorize('journal:project');
    if(definition.platform.includes('relation-edges')){port.authorize('context-ledger:read');port.authorize('context-ledger:write');}
    port.assertActive();
  };
  const authority=()=>{port.assertActive();grants();const context=pluginSyncAuthority(port.home,identity);context.authorize();return context;};
  const authorize=()=>{authority();grants();};
  const codec=()=>{const context=authority();return definition.journal?createProjectChunkedContent(context.spaceId,key=>{const value:unknown=JSON.parse(key);if(!Array.isArray(value)||value.length!==3||value[1]!==definition.kind||value[0]!==value[2]||typeof value[0]!=='string')throw replicaError('replica_key_invalid');return value[0];},authorize):createProjectEvidenceContent(port.home,parts,definition.kind,context.spaceId,authorize);};
  const strategy=definition.copy;
  const localCopy=(direction:'source'|'target'):ProjectCopyOwner=>{
    if(!strategy||!strategy.kind.startsWith(identity.plugin_id+':'))return refuse();
    const project=port.projectId(),key=JSON.stringify([project,definition.kind,project]);
    const call=<T>(run:(data:ReturnType<typeof owner>,ctx:Context)=>T,write=false)=>use(collectionId,(db,context)=>{
      grants();context.authorize();context.project(project);
      const data=owner(db,context,project,definition,parts,facts=>{
        if(hasApprovalOutcomes(collection))verifyPluginApprovalLinks(db,project,identity,collection,facts);
      });
      const invoke=()=>{const result=run(data,context);grants();context.authorize();return result;};
      return write?replicaTransaction(db,invoke):invoke();
    },write);
    const inspect=(asset:ProjectCopyAsset)=>{
      if(asset.key!==key)return refuse();
      return asset.value as PortableSections;
    };
    const snapshot=()=>call(data=>{
      if(direction!=='source')return refuse();
      const value=data.read(key);
      return value&&strategy.ids(value).length?{key,value}:null;
    });
    return {kinds:[strategy.kind],
      snapshot(id){if(id!==project)return refuse();const item=snapshot();return item?[item]:[];},
      read(ref){const item=snapshot();return item&&ref.kind===strategy.kind&&ref.projectId===project&&strategy.ids(item.value).includes(ref.id)?item:null;},
      references(asset){return strategy.references(inspect(asset),project);},
      fork(asset,map){
        if(direction!=='source'||map.sourceProjectId!==project||!map.targetProjectId)return refuse();
        const next=strategy.fork(structuredClone(inspect(asset)),map);
        return {key:JSON.stringify([map.targetProjectId,definition.kind,map.targetProjectId]),
          value:{...PROJECT_SECTIONS_INLINE_ENCODING,spaceId:map.targetSpaceId,project:{id:map.targetProjectId,title:map.targetTitle},
            facts:next.facts,...(next.journal?{journal:next.journal}:{})}};
      },
      apply(asset){
        if(direction!=='target'||asset.key!==key)return refuse();
        call((data,context)=>{
          const current=data.read(key);
          if(current&&strategy.ids(current).length){
            if(!isDeepStrictEqual(current,asset.value))throw replicaError('replica_invalid');
            return;
          }
          data.apply(key,asset.value);context.authorize();
        },true);
      },
    };
  };
  return {collection_id:collectionId,...(strategy?{copy:localCopy}:{}),replica:adapter(collectionId,(db,context)=>{
    const check=context.authorize;const guarded={...context,authorize(){grants();check();grants();}};
    guarded.authorize();
    const projectId = port.projectId();
    const validateLinked = (facts: Readonly<Record<string, ProjectReplicaRows>>, previous?: () => Readonly<Record<string, ProjectReplicaRows>>) => {
      if (!hasApprovalOutcomes(collection)) return;
      const approvals = pluginSyncAuthority(port.home, projectApprovalSyncSelection);
      approvals.project(projectId);
      verifyPluginApprovalLinks(db, projectId, identity, collection, facts, previous?.());
      approvals.authorize();
    };
    return createSqliteReplica(db,owner(db,guarded,projectId,definition,parts,validateLinked));}),
    content:{
      encode:(...args)=>codec().encode(...args),
      async encodeAsync(key,value){
        const content=codec();
        const encoded=await (content.encodeAsync?.(key,value) ?? content.encode(key,value));
        authorize();
        return encoded;
      },
      decode:(...args)=>codec().decode(...args),
    },
    locate:key=>{const value:unknown=JSON.parse(key);return Array.isArray(value)&&typeof value[0]==='string'?'/projects/'+encodeURIComponent(value[0])+'/':null;}};
}

/** Trusted platform tables exist only in the reference scratch; they are never plugin-owned objects. */
export function sectionsPlatformPrelude(manifest:PluginManifest):string{
  const selected=(manifest.sync?.collections??[]).filter(c=>c.sections);
  return (selected.some(c=>c.sections!.platform.includes('relation-edges'))?CONTEXT_LEDGER_SCHEMA:'') +
    (selected.some(c=>c.sections!.journal)?LOCAL_JOURNAL_SCHEMA_SQL:'');
}
/** Changes to the explicitly joined platform slice participate in the same current baseline. */
export function sectionsPlatformSchema(manifest:PluginManifest,collectionId:string,namespace:string):string{
  const declared=manifest.sync?.collections.find(c=>c.id===collectionId)?.sections;if(!declared)return '';
  const mark=(project:string)=>replicaMarkSql(`json_array(${project},'${declared.kind}',${project})`).replace(/\breplica_/gu,namespace+'_replica_');
  let sql='';
  if(declared.platform.includes('relation-edges'))for(const operation of ['INSERT','UPDATE','DELETE']){
    const row=operation==='DELETE'?'OLD':'NEW';
    sql+=`CREATE TRIGGER ${namespace}_context_${operation.toLowerCase()} ${operation==='DELETE'?'BEFORE':'AFTER'} ${operation} ON context_edges WHEN ${relationEdgesTriggerCondition(row,manifest.plugin_uuid)} BEGIN ${mark(row+'.scope_id')} END;\n`;
  }
  if(declared.journal){const prefix=(manifest.plugin_uuid+':').replaceAll("'","''"), ignored=(declared.journalIgnoredTypes??[]).map(type=>"'"+prefix+type.replaceAll("'","''")+"'").join(',');sql+=`CREATE TRIGGER ${namespace}_journal AFTER INSERT ON events WHEN substr(NEW.type,1,${manifest.plugin_uuid.length+1})='${prefix}'${ignored?' AND NEW.type NOT IN ('+ignored+')':''} BEGIN ${mark('NEW.project_id')} END;\n`;}
  return sql;
}
