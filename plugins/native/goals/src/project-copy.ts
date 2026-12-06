import type { PortableSections, SyncSectionsDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import { RELATION_EDGES_REPLICA_ID } from '@molis-ai/molis-work-contracts/modules/context-ledger';
import { GOALS_PLUGIN_ID } from './identity.js';

const kind=GOALS_PLUGIN_ID+':goal';
const artifact='system.artifacts:artifact';
function linked(value:PortableSections){
  return value.facts[RELATION_EDGES_REPLICA_ID]!.context_edges!.flatMap(row=>{
    const target=JSON.parse(String(row.target_json));
    return target.module==='artifacts'&&typeof target.id==='string'?[String(target.id)]:[];
  });
}

/** The board is a single aggregate. Rebase references and stable journal anchors together.
 * Approval effects and operation receipts belong to the original decision context. */
export const goalCopy:NonNullable<SyncSectionsDefinition['copy']>={
  kind,
  ids:value=>value.facts.goals!.goals!.map(row=>String(row.goal_id)),
  references:(value,projectId)=>linked(value).map(id=>({kind:artifact,id,projectId})),
  fork(value,map){
    const goals=value.facts.goals!;
    const ids=new Map<string,string>();
    const collect=(type:string,id:unknown)=>{
      if(typeof id==='string'&&id)ids.set(id,map.id(type,id));
    };
    for(const row of goals.goals!)collect(kind,row.goal_id);
    for(const id of linked(value))collect(artifact,id);
    for(const event of value.journal?.events??[])collect(kind+'.event',event.event_id);
    for(const rows of Object.values(goals))for(const row of rows){
      for(const field of ['criterion_id','relation_id','binding_id','trash_record_id','request_id','concern_id','closure_id']){
        collect(kind+'.'+field,row[field]);
      }
    }
    const rebase=(field:string,entry:unknown):unknown=>{
      if(Array.isArray(entry))return entry.map(item=>rebase(field,item));
      if(entry&&typeof entry==='object')return Object.fromEntries(Object.entries(entry).map(([key,item])=>[key,rebase(key,item)]));
      if(typeof entry!=='string')return entry;
      if(field.endsWith('_json'))return JSON.stringify(rebase('',JSON.parse(entry)));
      if(entry.startsWith('@event:')&&ids.has(entry.slice(7)))return '@event:'+ids.get(entry.slice(7));
      if(field==='id'||field.endsWith('_id')||field.endsWith('_ids')||field==='source_ref'){
        if(entry===map.sourceProjectId)return map.targetProjectId;
        if(entry===map.sourceSpaceId)return map.targetSpaceId;
        return ids.get(entry)??entry;
      }
      return entry;
    };
    for(const table of Object.keys(value.facts.governance!))value.facts.governance![table]=[];
    goals.goal_event_applied_decisions=[];
    if(value.journal){
      value.journal.receipts=[];
      value.journal.events=value.journal.events!.filter(row=>!String(row.type).startsWith(GOALS_PLUGIN_ID+':goal_tree_proposal.'));
    }
    return rebase('',value) as PortableSections;
  },
};
