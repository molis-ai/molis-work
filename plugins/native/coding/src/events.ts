import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isIsoTimestamp, isRecord, syncSection, syncSectionsDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginEventType } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { planningFields, validPlanningInput, type CodingPlanDraft } from "./plans.js";
import { parseCodingPlan } from "./active-steps.js";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_ACTIVE_STATES, codingHistorySessions, needsCodingHistory, refreshCodingSavedHistory } from "./store.js";
import type { PluginSyncProjector, SyncSectionsDefinition, SyncTrackedTable } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { validateCodingInputs } from "./inputs.js";

/**
 * What Coding tells the rest of the project. The payload names a workspace and a round other Plugins act on, so it is validated here
 * rather than trusted; the Host stores only what this accepts. The id lives in this Plugin's own namespace (enforced by the Host).
 */
export const CODING_RUN_UPDATED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated";

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Invalid ${field}: expected nonempty text`);
  return value;
}

/** A stopped or uncertain Run may have changed its workspace; this hint never claims success. */
const codingRunUpdatedType: PluginEventType = {
  event_type_id: CODING_RUN_UPDATED_EVENT,
  type_version: 1,
  validate(payload: unknown) {
    if (!isRecord(payload)) throw new Error("Expected run-updated object");
    if (typeof payload.phase !== "string" || !isTerminalOrReconcilingAgentPhase(payload.phase)) throw new Error("Expected terminal or reconciling run phase");
    return { workspace_id: requireText(payload.workspace_id, "workspace_id"),
      session_id: requireText(payload.session_id, "session_id"), run_id: requireText(payload.run_id, "run_id"), phase: payload.phase };
  },
};

export const codingEventTypes = [codingRunUpdatedType] as const;

// Merged from session-replication.ts
export const CODING_CONTENT_REPLICA_ID='coding_content';
const errors=defineErrorCodes('coding',{sync_invalid:'invalid',sync_active:'unavailable'});
const sessionColumns=['session_id','title','untitled','state','archived','goal_id','runtime_id','runtime_session_id','has_inherited_rounds','created_at','updated_at','steps_json','background_json'];
const privateColumns=['state','runtime_id','runtime_session_id','has_inherited_rounds','steps_json','background_json'] as const;
const invalid=():never=>{throw errors.sync_invalid("Invalid session sync content or owner", { key: "common.error.invalid" });};
const nonblank=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const text=(value:unknown,max=200):value is string=>nonblank(value)&&value.length<=max;
function portablePlan(input:string):CodingPlanDraft{
  const value:unknown=JSON.parse(input);if(!isRecord(value))invalid();
  const draft=value as CodingPlanDraft;
  if(!Number.isSafeInteger(draft.revision)||draft.revision<0||!draft.source||typeof draft.source!=='object'
    ||!text(draft.source.session_id)||!text(draft.source.run_id)||!validPlanningInput(draft.source))invalid();
  return {revision:0,content:parseCodingPlan(draft.content),source:{session_id:draft.source.session_id,run_id:draft.source.run_id,...planningFields(draft.source),workspace_path:''},confirmed:null};
}
function nextRevision(value:number):number{if(!Number.isSafeInteger(value)||value<0||!Number.isSafeInteger(value+1))invalid();return value+1;}

/** One conversation is one record: working in one on each device is no conflict, and one that is running holds back only itself. */
const OF_SESSION=['session_id'] as const;
/** Coding stores canonical derived SDK exports; execution and original ledgers remain in the Runtime. */
export function codingContentReplicationDefinition(validateHistory?:(json:string)=>{sessionId:string}):ProjectReplicaDefinition{
  return {id:CODING_CONTENT_REPLICA_ID,assetKind:CODING_CONTENT_REPLICA_ID,
    tables:[
      {name:'coding_plan_versions',columns:['session_id','revision'],keys:['session_id'],record:OF_SESSION,keepRoot:true,journalCondition:'0'},
      {name:'coding_input_versions',columns:['session_id','revision'],keys:['session_id'],record:OF_SESSION,keepRoot:true,journalCondition:'0'},
      {name:'coding_sessions',columns:sessionColumns,keys:['session_id'],record:OF_SESSION,journalColumns:['title','untitled','archived','goal_id','state'],journalUpdateCondition:"$new.title IS NOT $old.title OR $new.untitled IS NOT $old.untitled OR $new.archived IS NOT $old.archived OR $new.goal_id IS NOT $old.goal_id OR ($new.state IS NOT $old.state AND $new.state IN ('done','failed','stopped','cancelled') AND $new.runtime_session_id IS NOT NULL)"},
      {name:'coding_plan_drafts',columns:['session_id','revision','draft_json'],keys:['session_id'],record:OF_SESSION},
      {name:'coding_saved_history',columns:['session_id','source_id','archive_json'],keys:['session_id','source_id'],record:OF_SESSION},
      {name:'coding_inputs',columns:['session_id','revision','draft','questions_json'],keys:['session_id'],record:OF_SESSION},
    ],journalTypes:[],receiptOperations:[],sequenceFields:[],
    project(rows){for(const row of rows.coding_sessions!)if(needsCodingHistory(row)&&!rows.coding_saved_history!.some(archive=>archive.session_id===row.session_id&&archive.source_id===row.runtime_session_id))throw errors.sync_active("Session history export is pending", { key: "coding.error.sync-history-pending" }, {sync_waiting:true});return {coding_saved_history:rows.coding_saved_history!,coding_plan_versions:[],coding_input_versions:[],coding_sessions:rows.coding_sessions!.map(row=>({...row,state:'idle',runtime_session_id:null,has_inherited_rounds:0,steps_json:null,background_json:null})),
      coding_plan_drafts:rows.coding_plan_drafts!.map(row=>({...row,revision:0,draft_json:JSON.stringify(portablePlan(String(row.draft_json)))})),coding_inputs:rows.coding_inputs!.map(row=>({...row,revision:0}))};},
    validate(rows){
      if(rows.coding_plan_versions!.length||rows.coding_input_versions!.length)invalid();const ids=new Set<string>();
      for(const row of rows.coding_sessions!){
        if(!text(row.session_id)||typeof row.title!=='string'||(row.untitled===1?row.title!=='':!nonblank(row.title))||row.state!=='idle'||!text(row.runtime_id)
          ||row.runtime_session_id!==null||row.has_inherited_rounds!==0||row.steps_json!==null||row.background_json!==null||row.archived!==0&&row.archived!==1||row.untitled!==0&&row.untitled!==1
          ||row.goal_id!==null&&!text(row.goal_id)||!isIsoTimestamp(row.created_at)||!isIsoTimestamp(row.updated_at))invalid();ids.add(String(row.session_id));
      }
      for(const row of rows.coding_saved_history!){if(!ids.has(String(row.session_id))||typeof row.archive_json!=='string'||!text(row.source_id,500)||!validateHistory)invalid();if(validateHistory!(String(row.archive_json)).sessionId!==row.source_id)invalid();}
      for(const row of rows.coding_plan_drafts!){
        if(!ids.has(String(row.session_id))||row.revision!==0||typeof row.draft_json!=='string')invalid();
        const plan=portablePlan(String(row.draft_json));
        if(plan.source.session_id!==row.session_id||JSON.stringify(plan)!==row.draft_json)invalid();
      }
      for(const row of rows.coding_inputs!){
        if(!ids.has(String(row.session_id))||row.revision!==0||typeof row.questions_json!=='string')invalid();
        const questions=JSON.parse(String(row.questions_json));validateCodingInputs(row.draft,questions);if(JSON.stringify(questions)!==row.questions_json)invalid();
      }
    },
    beforeClear(local){
      for(const row of local.coding_sessions!){
        if((CODING_ACTIVE_STATES as readonly string[]).includes(String(row.state))||row.background_json!==null&&String(row.background_json)!=='[]')
          throw errors.sync_active("Session or background command is still running", { key: "coding.error.sync-active" }, {sync_waiting:true});
      }
    },
    restore(rows,local){return restore(rows,local);},
  };
}
function restore(rows:ProjectReplicaRows,local:ProjectReplicaRows):ProjectReplicaRows{
  const sessions=new Map(local.coding_sessions!.map(row=>[row.session_id,row]));
  const plans=restoreDrafts(rows,local,'coding_plan_drafts','coding_plan_versions',(row,revision)=>({...row,revision,draft_json:JSON.stringify({...portablePlan(String(row.draft_json)),revision})}));
  const inputs=restoreDrafts(rows,local,'coding_inputs','coding_input_versions',(row,revision)=>({...row,revision}));
  return {coding_saved_history:rows.coding_saved_history!,coding_sessions:rows.coding_sessions!.map(row=>{const old=sessions.get(row.session_id);return old?{...row,...Object.fromEntries(privateColumns.map(key=>[key,old[key]]))}:row;}),
    coding_plan_drafts:plans.drafts,coding_plan_versions:plans.versions,coding_inputs:inputs.drafts,coding_input_versions:inputs.versions};
}
function restoreDrafts(rows:ProjectReplicaRows,local:ProjectReplicaRows,table:string,clock:string,project:(row:ProjectReplicaRow,revision:number)=>ProjectReplicaRow){
 const prior=new Map(local[table]!.map(row=>[row.session_id,row]));
 const versions=new Map(local[clock]!.map(row=>[String(row.session_id),Number(row.revision)]));
 for(const row of local[table]!)versions.set(String(row.session_id),nextRevision(Math.max(versions.get(String(row.session_id))??0,Number(row.revision))));
 const drafts=rows[table]!.map(row=>{const id=String(row.session_id),revision=prior.has(id)?versions.get(id)!:nextRevision(versions.get(id)??0);versions.set(id,revision);return project(row,revision);});
 return {drafts,versions:[...versions].map(([session_id,revision]):ProjectReplicaRow=>({session_id,revision}))};
}

export function codingSections(validateHistory?:(json:string)=>{sessionId:string}):SyncSectionsDefinition {
 return {kind:CODING_CONTENT_REPLICA_ID,business:[syncSection(codingContentReplicationDefinition(validateHistory))],platform:[],journal:false,per_record:true};
}
export const codingTracking:readonly SyncTrackedTable[] = ['coding_sessions','coding_plan_drafts','coding_saved_history','coding_inputs'].map(table=>({
 table,key:[{scope:'projectId'},{literal:CODING_CONTENT_REPLICA_ID},{column:'session_id'}],
 ...(table==='coding_sessions'?{updateAny:[{changed:['title','untitled','archived','goal_id']},{changed:['state'],where:[{column:'state',op:'in' as const,values:['done','failed','stopped','cancelled']},{column:'runtime_session_id',op:'not-null' as const}]}]}:{}),
}));
export const codingSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "sessions", title: "Coding 对话与草稿", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active" },
    tracking: codingTracking,
    sections: syncSectionsDeclaration(codingSections()),
    subjects: [{ kind: "coding_session", table: "coding_sessions", id: "session_id", parts: [{ table: "coding_saved_history", of: "session_id" }, { table: "coding_plan_drafts", of: "session_id" }] }],
  }],
};

/** S-116. Saved histories can be checked and exported only by the running session owner. */
export const codingSyncProjection: PluginSyncProjector = (_id, scope) => {
  const { database, savedHistory } = scope.active ?? {};
  if (!database || !savedHistory) throw new ActionError("actions.unredeemed", "Session sync requires storage and history export", { text_key: "common.error.unavailable" });
  return { sections: codingSections(json => savedHistory.validate(json)), async prepareUploads() {
    const failed: { key: string; error: unknown }[] = [];
    scope.authorize();
    for (const sessionId of codingHistorySessions(database)) {
      try { await refreshCodingSavedHistory(database, (runtime, id) => savedHistory.read(runtime, id), scope.authorize, json => savedHistory.validate(json), sessionId); }
      catch (error) {
        scope.authorize();
        failed.push({ key: JSON.stringify([scope.projectId, CODING_CONTENT_REPLICA_ID, sessionId]), error });
      }
    }
    return failed;
  } };
};
