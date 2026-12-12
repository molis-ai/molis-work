import { DATASET_PLUGIN_ID } from "./contract.js";
import { syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { syncError } from './sync-errors.js';
import type { SyncAggregateDefinition, SyncPortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";


export const datasetAggregates:readonly SyncAggregateDefinition[]=[{
  kind:'dataset',copy:{kind:'2c190cf4-acdf-4090-b805-ddfbc6327da3:dataset',references(value,projectId){const ids=new Set<string>();if(value.record.artifact_id)ids.add(String(value.record.artifact_id));for(const saved of value.children.dataset_versions!){const snapshot=JSON.parse(String(saved.snapshot_json));if(snapshot.artifact_id)ids.add(snapshot.artifact_id);}return [...ids].map(id=>({kind:'system.artifacts:artifact',id,projectId}));},rebase(value,identity){if(value.record.artifact_id)value.record.artifact_id=identity.id('system.artifacts:artifact',String(value.record.artifact_id));for(const saved of value.children.dataset_versions!){const snapshot=JSON.parse(String(saved.snapshot_json));snapshot.id=value.record.id;snapshot.project_id=identity.targetProjectId;if(snapshot.artifact_id)snapshot.artifact_id=identity.id('system.artifacts:artifact',snapshot.artifact_id);saved.snapshot_json=JSON.stringify(snapshot);}}},table:'datasets',columns:['id','title','description','status','columns_json','rows_json','created_at','updated_at','artifact_id','artifact_version'],
  children:[{table:'dataset_versions',parent:'dataset_id',columns:['id','dataset_id','note','snapshot_json','created_at'],orderBy:'created_at,id'}],versionColumn:'version',busyColumn:'publication_pending_json',
  validate({record:r,children}){
    base(r);table(JSON.parse(String(r.columns_json)),JSON.parse(String(r.rows_json)));
    for(const v of children.dataset_versions!){
      check(typeof v.note==='string'&&typeof v.created_at==='string'&&Number.isFinite(Date.parse(v.created_at))&&typeof v.snapshot_json==='string');
      const s=JSON.parse(v.snapshot_json);check(s&&typeof s==='object'&&!Array.isArray(s));
      check(Object.keys(s).filter(k=>k!=='publication_pending').sort().join(',')==='artifact_id,artifact_version,columns,created_at,description,id,project_id,rows,status,title,updated_at,version');
      // A historical snapshot can describe a pending publication. It is not an executable intent;
      // rollback consumes only its content fields and must preserve the historical description.
      if(s.publication_pending!==undefined){const p=s.publication_pending;check(p&&Object.keys(p).sort().join(',')==='source_version,version'&&Number.isSafeInteger(p.version)&&p.version>0&&Number.isSafeInteger(p.source_version)&&p.source_version>0);}
      check(s.id===r.id&&typeof s.project_id==='string'&&Number.isSafeInteger(s.version)&&s.version>0);base(s);table(s.columns,s.rows);
    }
  },
  dependencies({record:r},context,projectId){if(r.artifact_id&&!context.hasArtifact(projectId,String(r.artifact_id),Number(r.artifact_version)))throw syncError("dependencies",'dataset.error.sync_artifact_pending');},
}];
function base(r:SyncPortableRow){
  for(const k of ['id','title','description','artifact_id'])check(typeof r[k]==='string');
  check(String(r.id).trim().length>0&&['draft','ready'].includes(String(r.status)));
  for(const k of ['created_at','updated_at'])check(typeof r[k]==='string'&&Number.isFinite(Date.parse(r[k])));
  check(Number.isSafeInteger(r.artifact_version)&&Number(r.artifact_version)>=0&&Boolean(r.artifact_id)===(Number(r.artifact_version)>0));
}
function table(columns:unknown,rows:unknown){
  check(Array.isArray(columns)&&Array.isArray(rows));const ids=new Set<string>(),rowIds=new Set<string>();
  // The merge stamps (packages/plugin-sdk item-merge) ride on every column and row.
  const stamped=(item:Record<string,unknown>,keys:readonly string[])=>Object.keys(item).every(k=>[...keys,'added_at_version','changed_at_version'].includes(k))&&keys.every(k=>k in item)&&['added_at_version','changed_at_version'].every(k=>item[k]===undefined||(Number.isSafeInteger(item[k])&&Number(item[k])>=0));
  columns.forEach((c,i)=>{check(c&&stamped(c,['id','name','order','type'])&&typeof c.id==='string'&&c.id.trim().length>0&&!ids.has(c.id)&&typeof c.name==='string'&&c.name.trim().length>0&&c.order===i+1&&['text','number','date'].includes(c.type));ids.add(c.id);});
  for(const r of rows){check(r&&stamped(r,['cells','id'])&&typeof r.id==='string'&&r.id.trim().length>0&&!rowIds.has(r.id));rowIds.add(r.id);check(r.cells&&typeof r.cells==='object'&&!Array.isArray(r.cells)&&Object.keys(r.cells).length===ids.size&&Object.entries(r.cells).every(([k,v])=>ids.has(k)&&typeof v==='string'));}
}
function check(value:unknown):asserts value{if(!value)throw syncError("invalid",'dataset.error.sync_record_invalid');}

export const datasetSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "datasets", title: "数据表与保存版本", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: DATASET_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(datasetAggregates),
  }],
};
