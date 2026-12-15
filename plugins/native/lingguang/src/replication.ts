import { LINGGUANG_PLUGIN_ID } from "./contract.js";
import { syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncError } from './sync-errors.js';
import type { SyncAggregateDefinition, SyncPortableRow } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";


export const lingguangAggregates:readonly SyncAggregateDefinition[] = [
  {kind:'spark',copy:{kind:'1664eed4-14e6-4a1d-816d-0583cff24bab:spark'},table:'sparks',columns:['id','title','body','source_kind','source_json','status','created_at','updated_at'],timestampVersionColumn:'updated_at',
    children:[{table:'spark_requests',parent:'spark_id',columns:['request_id','spark_id'],orderBy:'request_id',identityColumns:['request_id']}],
    validate({record:r,children}){
      base(r);check(typeof r.title==='string'&&typeof r.body==='string'&&r.source_kind==='manual'&&(r.source_json===null||validSourceJson(r.source_json))&&['inbox','discarded'].includes(String(r.status)));
      for(const row of children.spark_requests!)check(typeof row.request_id==='string'&&row.request_id.length>0);
    },
  },
  {kind:'conversation',copy:{kind:'1664eed4-14e6-4a1d-816d-0583cff24bab:conversation',references(value,projectId){return sparkIds(value.record).map(id=>({kind:'1664eed4-14e6-4a1d-816d-0583cff24bab:spark',id,projectId}));},rebase(value,identity){const ids=sparkIds(value.record).map(id=>identity.id('1664eed4-14e6-4a1d-816d-0583cff24bab:spark',id)).sort();value.record.spark_key=ids.join(',');value.record.spark_ids_json=JSON.stringify(ids);}},table:'conversations',columns:['id','spark_key','spark_ids_json','created_at','updated_at'],timestampVersionColumn:'updated_at',
    children:[{table:'messages',parent:'conversation_id',columns:['id','conversation_id','role','body','truncated','created_at'],orderBy:'rowid'}],
    validate({record:r,children}){
      base(r);const ids=sparkIds(r);check(ids.join(',')===r.spark_key&&[...ids].sort().join(',')===r.spark_key);
      for(const m of children.messages!)check(['user','assistant','stub'].includes(String(m.role))&&typeof m.body==='string'
        &&(m.truncated===0||m.truncated===1&&m.role==='assistant')&&typeof m.created_at==='string'&&Number.isFinite(Date.parse(m.created_at)));
    },
    // The library is one partition's, so every spark here is that partition's.
    dependencies({record:r},_context,_projectId,db){
      if(!db)throw syncError("unavailable","lingguang.error.sync_reader_unavailable");
      for(const id of sparkIds(r)){if(!db.prepare('SELECT 1 FROM sparks WHERE id=?').get(id))throw syncError("dependencies",'lingguang.error.sync_spark_pending');}
      const prior=db.prepare('SELECT id FROM conversations WHERE spark_key=?').get(r.spark_key);
      if(prior&&prior.id!==r.id)throw syncError("conflict",'lingguang.error.sync_conversation_conflict');
    },
  },
];
function base(r:SyncPortableRow){for(const k of ['id'])check(typeof r[k]==='string'&&r[k].trim().length>0);for(const k of ['created_at','updated_at'])check(typeof r[k]==='string'&&Number.isFinite(Date.parse(r[k])));}
function sparkIds(r:SyncPortableRow):string[]{check(typeof r.spark_ids_json==='string');const ids:unknown=JSON.parse(r.spark_ids_json);check(Array.isArray(ids)&&ids.length>0&&ids.length<=1000&&ids.every(id=>typeof id==='string'&&id.trim().length>0&&!exceedsCharacters(id,80))&&new Set(ids).size===ids.length);return ids;}
function validSourceJson(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    return typeof obj.kind === "string" && obj.kind.trim().length > 0
      && typeof obj.id === "string" && obj.id.trim().length > 0
      && (obj.title === undefined || typeof obj.title === "string");
  } catch {
    return false;
  }
}
function check(value:unknown):asserts value{if(!value)throw syncError("invalid",'lingguang.error.sync_record_invalid');}

export const lingguangSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "ideas", title: "灵光与对话", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: LINGGUANG_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(lingguangAggregates),
  }],
};
