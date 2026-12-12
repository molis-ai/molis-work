import { DATASET_PLUGIN_ID } from "./contract.js";
import { syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { DATASET_PLUGIN_ID } from "./contract.js";
import { syncError } from "./sync-errors.js";
import type { SyncAggregateDefinition, SyncPortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";


export const datasetAggregates:readonly SyncAggregateDefinition[]=[{
  kind: "dataset",
  copy: {
    kind: `${DATASET_PLUGIN_ID}:dataset`,
    rebase(value, identity) {
      for (const saved of value.children.dataset_versions!) {
        const snapshot = JSON.parse(String(saved.snapshot_json));
        snapshot.id = value.record.id;
        snapshot.project_id = identity.targetProjectId;
        saved.snapshot_json = JSON.stringify(snapshot);
      }
    },
  },
  table: "datasets",
  columns: ["id", "title", "description", "status", "columns_json", "rows_json", "created_at", "updated_at"],
  children: [{ table: "dataset_versions", parent: "dataset_id", columns: ["id", "dataset_id", "note", "snapshot_json", "created_at"], orderBy: "created_at,id" }],
  versionColumn: "version",
  validate({record:r,children}){
    base(r);table(JSON.parse(String(r.columns_json)),JSON.parse(String(r.rows_json)));
    for(const v of children.dataset_versions!){
      check(typeof v.note==='string'&&typeof v.created_at==='string'&&Number.isFinite(Date.parse(v.created_at))&&typeof v.snapshot_json==='string');
      const s=JSON.parse(v.snapshot_json);check(s&&typeof s==='object'&&!Array.isArray(s));
      check(Object.keys(s).sort().join(",") === "columns,created_at,description,id,project_id,rows,status,title,updated_at,version");
      check(s.id===r.id&&typeof s.project_id==='string'&&Number.isSafeInteger(s.version)&&s.version>0);base(s);table(s.columns,s.rows);
    }
  },
}];
function base(r:SyncPortableRow){
  for(const k of ['id','title','description'])check(typeof r[k]==='string');
  check(String(r.id).trim().length>0&&['draft','ready'].includes(String(r.status)));
  for(const k of ['created_at','updated_at'])check(typeof r[k]==='string'&&Number.isFinite(Date.parse(r[k])));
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
