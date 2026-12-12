import { FORM_PLUGIN_ID } from "./contract.js";
import { syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { syncError } from './sync-errors.js';
import type { SyncAggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";


export const formAggregates:readonly SyncAggregateDefinition[]=[{
  kind:'form',copy:{kind:'320281a5-951e-4d88-8059-982a0578e75e:form',references(value,projectId){return value.record.artifact_id?[{kind:'system.artifacts:artifact',id:String(value.record.artifact_id),projectId}]:[];},rebase(value,identity){if(value.record.artifact_id)value.record.artifact_id=identity.id('system.artifacts:artifact',String(value.record.artifact_id));value.record.share_id=null;}},table:'forms',columns:['id','title','description','source_text','status','share_id','questions_json','created_at','updated_at','artifact_id','artifact_version'],
  children:[{table:'submissions',parent:'form_id',columns:['id','form_id','answers_json','submitted_at','form_version','questions_json','request_id','source'],orderBy:'submitted_at,id'}],versionColumn:'version',busyColumn:'publication_pending_json',
  validate({record:r,children}){
    for(const k of ['id','title','description','questions_json','artifact_id'])check(typeof r[k]==='string');
    check(String(r.title).trim().length>0&&(r.source_text===null||typeof r.source_text==='string'));
    check(['draft','published','closed'].includes(String(r.status))&&(r.share_id===null||typeof r.share_id==='string'));
    for(const k of ['created_at','updated_at'])check(typeof r[k]==='string'&&Number.isFinite(Date.parse(r[k])));
    check(Number.isSafeInteger(r.artifact_version)&&Number(r.artifact_version)>=0&&Boolean(r.artifact_id)===(Number(r.artifact_version)>0));
    questions(JSON.parse(String(r.questions_json)));
    const requests=new Set<string>();
    for(const s of children.submissions!){
      check(['preview','fill','file','agent','mcp','workflow','plugin'].includes(String(s.source)));
      check(typeof s.answers_json==='string'&&typeof s.submitted_at==='string'&&Number.isFinite(Date.parse(s.submitted_at)));
      check(s.form_version===null||(Number.isSafeInteger(s.form_version)&&Number(s.form_version)>0));
      check(s.request_id===null||(typeof s.request_id==='string'&&s.request_id.length>0&&!requests.has(s.request_id)));if(s.request_id)requests.add(String(s.request_id));
      check(s.questions_json===null||typeof s.questions_json==='string');
      const answers:unknown=JSON.parse(s.answers_json);check(answers&&typeof answers==='object'&&!Array.isArray(answers)&&Object.values(answers).every(v=>typeof v==='string'));
      // Submissions without a captured question snapshot keep their original question IDs when no snapshot exists.
      if(s.questions_json!==null){
        const captured=JSON.parse(String(s.questions_json)),qs=questions(captured);check(Object.keys(answers).every(k=>qs.includes(k)));
        const entries=new Map(Object.entries(answers));
        for(const q of captured){
          const answer=entries.get(q.id)??'';check(typeof answer==='string');check(!q.required||answer.trim().length>0);
          if(answer&&['singleChoice','multiChoice','dropdown'].includes(q.type)){
            const allowed=new Set(q.options.map((o:{label:string})=>o.label)),values=q.type==='multiChoice'?answer.split('\n'):[answer];
            check(values.every((v:string)=>allowed.has(v))&&new Set(values).size===values.length);
          }
          if(answer&&q.type==='rating')check(/^[1-5]$/.test(answer));
          if(answer&&q.type==='date')check(/^\d{4}-\d{2}-\d{2}$/.test(answer)&&Number.isFinite(Date.parse(answer))&&new Date(answer).toISOString().slice(0,10)===answer);
        }
      }
    }
  },
  dependencies({record:r},context,projectId){if(r.artifact_id&&!context.hasArtifact(projectId,String(r.artifact_id),Number(r.artifact_version)))throw syncError("dependencies",'form.error.sync_artifact_pending');},
}];
function questions(value:unknown):string[]{
  check(Array.isArray(value));const ids=new Set<string>();
  value.forEach((q,i)=>{
    check(q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).every(k=>['id','type','title','required','order','options','added_at_version','changed_at_version','copy_of'].includes(k)));
    // The merge stamps (packages/plugin-sdk item-merge) and the mark on a copy kept from a save both sides changed.
    for(const k of ['added_at_version','changed_at_version'])check(q[k]===undefined||(Number.isSafeInteger(q[k])&&q[k]>=0));
    check(q.copy_of===undefined||(typeof q.copy_of==='string'&&q.copy_of.length>0));
    check(typeof q.id==='string'&&q.id.length>0&&!exceedsCharacters(q.id,80)&&!ids.has(q.id));ids.add(q.id);
    check(['text','singleChoice','multiChoice','dropdown','rating','date'].includes(q.type)&&typeof q.title==='string'&&q.title.trim().length>0&&typeof q.required==='boolean'&&q.order===i+1);
    if(['singleChoice','multiChoice','dropdown'].includes(q.type)){
      check(Array.isArray(q.options));const options=new Set<string>();
      for(const o of q.options){check(o&&Object.keys(o).sort().join(',')==='id,label'&&typeof o.id==='string'&&o.id.length>0&&!options.has(o.id)&&typeof o.label==='string');options.add(o.id);}
    }else check(q.options===undefined);
  });return [...ids];
}
function check(value:unknown):asserts value{if(!value)throw syncError("invalid",'form.error.sync_record_invalid');}

export const formSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "forms", title: "问卷与答卷", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: FORM_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(formAggregates),
  }],
};
