import { objectLink } from '@molis-ai/molis-work-plugin-sdk';
import type { PluginSyncCollectionCopy } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { ProjectCopyArtifactVersion, ProjectCopyArtifactVersionOwner, ProjectCopyIdentity, ProjectCopyReference } from '@molis-ai/molis-work-contracts/services/placement';
import { PAGES_ARTIFACT_SCHEMA_VERSION, PAGES_ARTIFACT_TYPE_ID, PAGES_PLUGIN_ID, pagesBodyContent, type PagesBody } from './contract.js';
import { parsePayload, parsePortablePagesBody } from './sync.js';
import { pagesManifest } from './manifest.js';
import { PAGES_FOLDER_KIND, PAGES_SUBJECT_KIND } from './presentation.js';
import { syncError } from './sync-errors.js';

const folder=PAGES_PLUGIN_ID+':folder',document=PAGES_PLUGIN_ID+':document';
const goal='1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal',artifact='system.artifacts:artifact';
const key=(projectId:string,kind:string,id:string)=>JSON.stringify([projectId,kind,id]);
const invalid=()=>{throw syncError('invalid','文档复制记录不合法');};

function parse(asset:Parameters<PluginSyncCollectionCopy['validate']>[0]){
  const [project,kind,id]=JSON.parse(asset.key) as [string,string,string];
  const payload=asset.value as {project:{id:string;title:string};record:{id:string;folder_id?:string;created_at:string;updated_at:string}};
  if(!payload?.record||payload.record.id!==id||payload.project?.id!==project||!['document','folder'].includes(kind))return invalid();
  if(kind==='folder')return {kind,project,record:parsePayload({folders:[payload.record],documents:[]},project).folders[0]!} as const;
  const parent=payload.record.folder_id?{id:payload.record.folder_id,title:'Folder',created_at:payload.record.created_at,updated_at:payload.record.updated_at}:null;
  return {kind:'document' as const,project,record:parsePayload({folders:parent?[parent]:[],documents:[payload.record]},project).documents[0]!};
}

function rewriteBody(body:PagesBody,projectId:string,link:(reference:ProjectCopyReference|null,url:URL)=>string|null):PagesBody{
  const walk=(node:unknown):unknown=>{
    if(Array.isArray(node))return node.map(walk);
    if(!node||typeof node!=='object')return node;
    return Object.fromEntries(Object.entries(node).map(([name,value])=>{
      if(name!=='href'||typeof value!=='string'||!value.startsWith(`/projects/${encodeURIComponent(projectId)}/?`))return [name,walk(value)];
      const url=new URL(value,'https://molis.invalid'),id=url.searchParams.get('openItem');
      const surface=url.searchParams.get('openPlugin')??url.searchParams.get('openObject')??'';
      const kind=surface==='pages'||surface==='document'||surface===PAGES_SUBJECT_KIND?document
        :surface===PAGES_FOLDER_KIND?folder:surface==='goals'||surface==='goal'?goal
        :surface==='artifacts'||surface==='artifact'?artifact:surface+':object';
      return [name,link(id?{kind,projectId,id}:null,url)??value];
    }));
  };
  return walk(body) as PagesBody;
}

function rebaseBody(body:PagesBody,sourceProjectId:string,targetProjectId:string,identity:ProjectCopyIdentity):PagesBody {
  const path=objectLink(targetProjectId,{surface:'pages'}).split('?')[0]!;
  return rewriteBody(body,sourceProjectId,(reference,url)=>{
    if(reference)url.searchParams.set('openItem',identity.id(reference.kind,reference.id));
    return path+url.search+url.hash;
  });
}

function publishedPage(version:ProjectCopyArtifactVersion,projectId:string){
  if(version.artifact_type_id!==PAGES_ARTIFACT_TYPE_ID)return null;
  const {origin,payload}=version;
  if(version.producer_plugin_id!==PAGES_PLUGIN_ID||version.producer_binding_signature!==pagesManifest.publisher.signature
    ||version.schema_version!==PAGES_ARTIFACT_SCHEMA_VERSION||version.content_kind!=='inline'
    ||origin.kind!=='pinned'||origin.subject.kind!==PAGES_SUBJECT_KIND
    ||!payload||typeof payload!=='object'||Array.isArray(payload)
    ||payload.page_id!==origin.subject.id||typeof payload.title!=='string'||typeof payload.goal_id!=='string'
    ||version.metadata.page_id!==undefined&&version.metadata.page_id!==payload.page_id
    ||version.metadata.goal_id!==undefined&&version.metadata.goal_id!==payload.goal_id)return invalid();
  return {origin,payload,id:origin.subject.id,goalId:payload.goal_id,body:parsePortablePagesBody(payload.body,projectId)};
}

const publishedVersions:ProjectCopyArtifactVersionOwner={
  references(version,projectId){
    const fixed=publishedPage(version,projectId);
    if(!fixed)return [];
    const refs:ProjectCopyReference[]=[{kind:document,projectId,id:fixed.id}];
    if(fixed.goalId)refs.push({kind:goal,projectId,id:fixed.goalId});
    rewriteBody(fixed.body,projectId,reference=>{if(reference)refs.push(reference);return null;});
    return refs;
  },
  fork(version,identity){
    const source=identity.sourceProjectId,target=identity.targetProjectId;
    if(!source||!target)return invalid();
    const fixed=publishedPage(version,source);
    if(!fixed)return null;
    const pageId=identity.id(document,fixed.id),goalId=fixed.goalId?identity.id(goal,fixed.goalId):'';
    return {
      origin:{...fixed.origin,subject:{...fixed.origin.subject,id:pageId}},
      payload:{...fixed.payload,page_id:pageId,goal_id:goalId,body:JSON.parse(JSON.stringify(rebaseBody(fixed.body,source,target,identity)))},
      metadata:{...version.metadata,page_id:pageId,goal_id:goalId},
    };
  },
};

/** A document carries its original text, explicit relationships, and portable embedded images. */
export const pagesCopy:PluginSyncCollectionCopy={
  kind:document,
  kinds:[folder,document],
  artifactVersions:publishedVersions,
  keys(db,projectId){return [
    ...db.prepare('SELECT id FROM folders ORDER BY id').all().map(row=>key(projectId,'folder',String(row.id))),
    ...db.prepare('SELECT id FROM pages ORDER BY id').all().map(row=>key(projectId,'document',String(row.id))),
  ];},
  key(ref){if(!ref.projectId||ref.kind!==folder&&ref.kind!==document)return invalid();return key(ref.projectId,ref.kind===folder?'folder':'document',ref.id);},
  validate(asset,context){const data=parse(asset);context.project(data.project);},
  references(asset){
    const {project,record}=parse(asset);
    if(!('body' in record))return [];
    const refs:ProjectCopyReference[]=[];
    if(record.folder_id)refs.push({kind:folder,projectId:project,id:record.folder_id});
    if(record.goal_id)refs.push({kind:goal,projectId:project,id:record.goal_id});
    if(record.artifact_id)refs.push({kind:artifact,projectId:project,id:record.artifact_id});
    rewriteBody(record.body,project,reference=>{if(reference)refs.push(reference);return null;});
    return refs;
  },
  fork(asset,identity){
    const {kind,project,record}=parse(asset),target=identity.targetProjectId;
    if(identity.sourceProjectId!==project||!target)return invalid();
    const id=identity.id(kind==='folder'?folder:document,record.id);
    const copied='body' in record?{...record,id,folder_id:record.folder_id?identity.id(folder,record.folder_id):'',
      goal_id:record.goal_id?identity.id(goal,record.goal_id):'',artifact_id:record.artifact_id?identity.id(artifact,record.artifact_id):'',
      body:rebaseBody(record.body,project,target,identity),
    }:{...record,id};
    return {key:key(target,kind,id),value:{project:{id:target,title:identity.targetTitle},record:copied}};
  },
  equivalent(left,right){
    const record=(value:unknown)=>(value as {record:Record<string,unknown>}).record;
    // The shared owner restamps editor blocks when applying a saved document.
    const normalized=(value:unknown)=>JSON.stringify(Object.keys(record(value)).sort().map(name=>[name,name==='body'?portableBody(pagesBodyContent(record(value).body)):record(value)[name]]));
    return normalized(left)===normalized(right);
  },
};

function portableBody(value:unknown):unknown{
  if(Array.isArray(value))return value.map(portableBody);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).filter(([name])=>name!=='copy_of').map(([name,entry])=>[name,portableBody(entry)]));
}
