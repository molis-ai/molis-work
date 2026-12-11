import { syncError } from './sync-errors.js';
import type { PluginSyncCollectionDefinition, PluginSyncBusinessDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { parsePayload } from './sync.js';
import { parseBlockStamps, stampBody } from './block-merge.js';
import { parsePagesBody } from './document.js';
import { isGenerationLeaseActive } from './store-generations.js';

/** A document or folder is keyed by the partition its library belongs to (bound by the Host, never a column), its kind and its id. */
export const pagesTracking: PluginSyncCollectionDefinition["tracking"] = [
  {table:"folders",key:[{scope:'projectId'},{literal:"folder"},{column:"id"}]},
  {table:"pages",key:[{scope:'projectId'},{literal:"document"},{column:"id"}],
   revision:{table:"pages_editor_versions",key:[{column:"id",rowColumn:"id"}],column:"version",rowColumn:"version"}},
];

/** The documents and folders of one partition's library: every key names that partition, and nothing in it names another. */
export function pagesCollection(projectId: string): PluginSyncCollectionDefinition {
 return {statusScope: "library", tracking:pagesTracking,create(db,caller) {
  const decode=(key:string):['folder'|'document',string]=>{
    const parts=JSON.parse(key);
    if(!Array.isArray(parts)||parts.length!==3||!parts.every(p=>typeof p==='string'&&p.length>0&&p.length<=80)||!['folder','document'].includes(parts[1]))throw syncError("invalid",'pages.error.sync_key_invalid');
    if(parts[0]!==projectId)throw syncError('scope','pages.error.sync_key_scope');
    return [parts[1],parts[2]] as ['folder'|'document',string];
  };
  return {
    authorizeKey(key){
      decode(key);
      caller.project(projectId);
    },
    belongsToProject:(key,target)=>{
      decode(key);
      return target===projectId;
    },
    canUpload:key=>{
      decode(key);
      return caller.canUploadProject?.(projectId)!==false;
    },
    read(key){
      const [kind,id]=decode(key),project=caller.project(projectId);
      const record=readRecord(db,projectId,kind,id);
      if(!record)return null;
      const value={project:{id:projectId,title:project.title},record};
      return value;
    },
    apply(key,value){
      const [kind,id]=decode(key);
      caller.project(projectId); caller.authorize();
      const table=kind==='folder'?'folders':'pages';
      if(db.prepare("SELECT 1 FROM pages WHERE id=? AND publication_pending_json IS NOT NULL").get(id)
        ||hasActiveRunningGeneration(db))throw syncError('busy','pages.error.sync_generation_or_publication_busy');
      if(value===null){
        if(kind==='folder'&&db.prepare('SELECT 1 FROM pages WHERE folder_id=? LIMIT 1').get(id))throw syncError('dependencies','pages.error.sync_folder_documents_pending');
        if(kind==='document')db.prepare('DELETE FROM page_creations WHERE page_id=?').run(id);
        db.prepare('DELETE FROM '+table+' WHERE id=?').run(id);
        return;
      }
      if(typeof value!=='object'||Array.isArray(value)||!value||Object.keys(value).sort().join(',')!=='project,record')throw syncError('invalid','pages.error.sync_envelope_invalid');
      const envelope=value as {project?:{id:string;title:string};record?:{id:string;folder_id?:string}};
      if(envelope.project?.id!==projectId||typeof envelope.project.title!=='string'||envelope.project.title.length>120||envelope.record?.id!==id)throw syncError('invalid','pages.error.sync_record_mismatch');
      const folders=kind==='folder'?[envelope.record]:dependencyFolder(db,envelope.record.folder_id);
      const parsed=parsePayload({folders,documents:kind==='document'?[envelope.record]:[]},projectId);
      if(kind==='folder'){
        const row=parsed.folders[0]!;
        db.prepare('INSERT INTO folders(id,title,created_at,updated_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,created_at=excluded.created_at,updated_at=excluded.updated_at').run(id,row.title,row.created_at,row.updated_at);
      }else{
        const row=parsed.documents[0]!;
        if(row.goal_id&&!caller.hasReference?.(projectId,{owner:'1bb0edb2-133e-4ec8-a8aa-f6461b1ba891',collectionId:'project_goals',assetId:row.goal_id}))throw syncError('dependencies','pages.error.sync_goal_pending');
        if(row.artifact_id&&!caller.hasReference?.(projectId,{owner:'artifacts',assetId:row.artifact_id,version:row.artifact_version}))throw syncError('dependencies','pages.error.sync_artifact_pending');
        const high=Number(db.prepare('SELECT version FROM pages_editor_versions WHERE id=?').get(id)?.version??0);
        // The version is worked out here, not in the upsert, so the blocks that arrived are stamped with it (roadmap item 75).
        const here=db.prepare('SELECT version,body_json,block_stamps_json FROM pages WHERE id=?').get(id);
        const version=here?Math.max(Number(here.version)+1,high+1):high+1;
        const written=stampBody(here?{body:parsePagesBody(JSON.parse(String(here.body_json))),stamps:parseBlockStamps(here.block_stamps_json)}:null,row.body,version);
        db.prepare(`INSERT INTO pages(id,title,body_json,block_stamps_json,folder_id,starred,goal_id,artifact_id,artifact_version,created_at,updated_at,version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title,body_json=excluded.body_json,block_stamps_json=excluded.block_stamps_json,folder_id=excluded.folder_id,starred=excluded.starred,goal_id=excluded.goal_id,artifact_id=excluded.artifact_id,artifact_version=excluded.artifact_version,created_at=excluded.created_at,updated_at=excluded.updated_at,version=excluded.version`)
          .run(id,row.title,JSON.stringify(written.body),JSON.stringify(written.stamps),row.folder_id,row.starred?1:0,row.goal_id,row.artifact_id,row.artifact_version,row.created_at,row.updated_at,version);
      }
      caller.authorize();
    },
  };
 }};
}

function hasActiveRunningGeneration(db:PluginSyncBusinessDatabase):boolean{
 const rows=db.prepare("SELECT updated_at, record_json FROM page_generations WHERE json_extract(record_json,'$.status')='running'").all();
 return rows.some(row=>{
  try{
   const parsed=JSON.parse(String(row.record_json)) as {updated_at?:unknown};
   return isGenerationLeaseActive(typeof parsed.updated_at==='string'?parsed.updated_at:String(row.updated_at));
  }catch{
   return isGenerationLeaseActive(String(row.updated_at));
  }
 });
}

function dependencyFolder(db:PluginSyncBusinessDatabase,folderId:unknown){
 if(!folderId)return [];
 if(typeof folderId!=='string')throw syncError('invalid','pages.error.sync_folder_id_invalid');
 const folder=db.prepare('SELECT id,title,created_at,updated_at FROM folders WHERE id=?').get(folderId);
 if(!folder)throw syncError('dependencies','pages.error.sync_folder_pending');
 return [folder];
}
function readRecord(db:PluginSyncBusinessDatabase,projectId:string,kind:'folder'|'document',id:string){
 if(kind==='folder'){
  const folder=db.prepare('SELECT id,title,created_at,updated_at FROM folders WHERE id=?').get(id);
  return folder?parsePayload({folders:[folder],documents:[]},projectId).folders[0]:null;
 }
 const row=db.prepare('SELECT id,title,body_json,folder_id,starred,goal_id,artifact_id,artifact_version,created_at,updated_at,publication_pending_json FROM pages WHERE id=?').get(id);
 if(!row)return null;
 if(row.publication_pending_json)throw syncError('busy','pages.error.sync_publication_busy');
 const {body_json,starred,publication_pending_json:_pending,...record}=row;
 return parsePayload({folders:dependencyFolder(db,row.folder_id),documents:[{...record,body:JSON.parse(String(body_json)),starred:!!starred}]},projectId).documents[0];
}
