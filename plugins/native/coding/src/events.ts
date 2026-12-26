import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isRecord, syncSection, syncSectionsDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginEventType } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { CODING_ROLE_IDS } from "./roles.js";
import { planningFields, validPlanningInput, type CodingPlanDraft } from "./plans.js";
import { parseCodingPlan } from "./active-steps.js";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { CODING_ACTIVE_STATES, endedCodingSessions, refreshCodingSavedHistory } from "./store.js";
import type { PluginSyncProjector, SyncSectionsDefinition, SyncTrackedTable } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { validateCodingInputs } from "./inputs.js";

/**
 * What Coding tells the rest of the project.
 *
 * Both payloads carry a path or a reference other Plugins will act on, so both
 * are validated here rather than trusted. The Host stores only what these accept.
 */

/**
 * Event ids owned by Coding, living in this Plugin's own namespace (enforced by the Host).
 * Validators stay with the publisher: only Coding knows what its payloads mean.
 */
export const CODING_RUN_UPDATED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated";
export const CODING_FILE_CHANGED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.file-changed";
export const CODING_WORKSPACE_INVALIDATED_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.workspace-invalidated";
export const CODING_PREFERENCE_EVENT = "4195638c-0ef3-4d89-9f95-e97baad5e8c8.preference";

export interface CodingFileChanged {
  project_id: string;
  /** Workspace-relative segments. Never a joined string, never absolute. */
  path: readonly string[];
}

const MAX_SEGMENTS = 64;
const MAX_SEGMENT_LENGTH = 255;

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Invalid ${field}: expected nonempty text`);
  return value;
}

/** Any control character in a path segment is refused, not just the null byte. */
function hasControlCharacter(segment: string): boolean {
  for (let index = 0; index < segment.length; index += 1) {
    if (segment.charCodeAt(index) < 32) return true;
  }
  return false;
}

export function parseCodingFileChanged(payload: unknown): CodingFileChanged {
  if (!isRecord(payload)) throw new Error("Expected file-changed object");
  const project_id = requireText(payload.project_id, "project_id");
  if (!Array.isArray(payload.path) || payload.path.length === 0) throw new Error("Expected nonempty path array");
  if (payload.path.length > MAX_SEGMENTS) throw new Error("Exceeded path depth limit");
  const path = payload.path.map((segment, index) => {
    if (typeof segment !== "string") throw new Error(`Expected string at path[${index}]`);
    // `..` and separators are refused rather than normalised: a payload trying
    // to climb out of the workspace is a bad payload, and quietly rewriting it
    // would hide that from whoever sent it.
    if (
      segment === ""
      || segment === "."
      || segment === ".."
      || segment.includes("/")
      || segment.includes("\\")
      || hasControlCharacter(segment)
      || segment.length > MAX_SEGMENT_LENGTH
    ) {
      throw new Error(`Invalid path segment at index ${index}`);
    }
    return segment;
  });
  return { project_id, path };
}

const codingFileChangedType: PluginEventType<CodingFileChanged> = {
  event_type_id: CODING_FILE_CHANGED_EVENT,
  type_version: 1,
  validate: parseCodingFileChanged,
};

export interface CodingWorkspaceInvalidated {
  project_id: string;
  run_id: string;
  /**
   * The review whose change set no longer matches the workspace.
   *
   * `content_version` is what the review was prepared against, so a consumer
   * compares it instead of assuming the review is still current.
   */
  review: { review_id: string; content_version: number };
}

export function parseCodingWorkspaceInvalidated(payload: unknown): CodingWorkspaceInvalidated {
  if (!isRecord(payload)) throw new Error("Expected workspace-invalidated object");
  const project_id = requireText(payload.project_id, "project_id");
  const run_id = requireText(payload.run_id, "run_id");
  if (!isRecord(payload.review)) throw new Error("Expected review object");
  const review_id = requireText(payload.review.review_id, "review.review_id");
  const content_version = payload.review.content_version;
  if (typeof content_version !== "number" || !Number.isInteger(content_version)) {
    throw new Error("Expected integer review.content_version");
  }
  return { project_id, run_id, review: { review_id, content_version } };
}

const codingWorkspaceInvalidatedType: PluginEventType<CodingWorkspaceInvalidated> = {
  event_type_id: CODING_WORKSPACE_INVALIDATED_EVENT,
  type_version: 1,
  validate: parseCodingWorkspaceInvalidated,
};

/**
 * Which role the user wants next, and whether they trust this project.
 *
 * `project_trusted` is deliberately separate from the role: a trusted project
 * does not widen what a role may do — the Host still freezes execution and
 * still requires approval. It records the user's stance so a surface can stop
 * asking the same question, never so a Run can skip a gate.
 */
export interface CodingPreference {
  role_id: string;
  project_trusted: boolean;
}

export function parseCodingPreference(payload: unknown): CodingPreference {
  if (!isRecord(payload)) throw new Error("Expected preference object");
  const role_id = requireText(payload.role_id, "role_id");
  if (!CODING_ROLE_IDS.includes(role_id as (typeof CODING_ROLE_IDS)[number])) {
    throw new Error("Undeclared Coding role_id");
  }
  if (typeof payload.project_trusted !== "boolean") {
    throw new Error("Expected boolean project_trusted");
  }
  return { role_id, project_trusted: payload.project_trusted };
}

const codingPreferenceType: PluginEventType<CodingPreference> = {
  event_type_id: CODING_PREFERENCE_EVENT,
  type_version: 1,
  validate: parseCodingPreference,
};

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

export const codingEventTypes = [
  codingRunUpdatedType,
  codingFileChangedType,
  codingWorkspaceInvalidatedType,
  codingPreferenceType,
] as const;

// Merged from session-replication.ts
export const CODING_CONTENT_REPLICA_ID='coding_content';
const errors=defineErrorCodes('coding',{sync_invalid:'invalid',sync_active:'unavailable'});
const sessionColumns=['session_id','title','untitled','delegated','state','archived','goal_id','runtime_id','runtime_session_id','created_at','updated_at','steps_json','background_json'];
const privateColumns=['state','runtime_id','runtime_session_id','steps_json','background_json'] as const;
const invalid=():never=>{throw errors.sync_invalid("Invalid session sync content or owner", { key: "common.error.invalid" });};
const nonblank=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const text=(value:unknown,max=200):value is string=>nonblank(value)&&value.length<=max;
const stamp=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value));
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
    project(rows){for(const row of rows.coding_sessions!)if(row.runtime_session_id!==null&&['done','failed','stopped','cancelled'].includes(String(row.state))&&!rows.coding_saved_history!.some(archive=>archive.session_id===row.session_id&&archive.source_id===row.runtime_session_id))throw errors.sync_active("Session history export is pending", { key: "coding.error.sync-history-pending" }, {sync_waiting:true});return {coding_saved_history:rows.coding_saved_history!,coding_plan_versions:[],coding_input_versions:[],coding_sessions:rows.coding_sessions!.map(row=>({...row,state:'idle',runtime_session_id:null,steps_json:null,background_json:null})),
      coding_plan_drafts:rows.coding_plan_drafts!.map(row=>({...row,revision:0,draft_json:JSON.stringify(portablePlan(String(row.draft_json)))})),coding_inputs:rows.coding_inputs!.map(row=>({...row,revision:0}))};},
    validate(rows){
      if(rows.coding_plan_versions!.length||rows.coding_input_versions!.length)invalid();const ids=new Set<string>();
      for(const row of rows.coding_sessions!){
        if(!text(row.session_id)||typeof row.title!=='string'||(row.untitled===1?row.title!=='':!nonblank(row.title))||row.state!=='idle'||!text(row.runtime_id)
          ||row.runtime_session_id!==null||row.steps_json!==null||row.background_json!==null||row.archived!==0&&row.archived!==1||row.untitled!==0&&row.untitled!==1||row.delegated!==0&&row.delegated!==1
          ||row.goal_id!==null&&!text(row.goal_id)||!stamp(row.created_at)||!stamp(row.updated_at))invalid();ids.add(String(row.session_id));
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
    id: "sessions", title: "编码会话与草稿", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active" },
    tracking: codingTracking,
    sections: syncSectionsDeclaration(codingSections()),
  }],
};

/** S-116. Saved histories can be checked and exported only by the running session owner. */
export const codingSyncProjection: PluginSyncProjector = (_id, scope) => {
  const { database, savedHistory } = scope.active ?? {};
  if (!database || !savedHistory) throw new ActionError("actions.unredeemed", "Session sync requires storage and history export", { text_key: "common.error.unavailable" });
  return { sections: codingSections(json => savedHistory.validate(json)), async prepareUploads() {
    const failed: { key: string; error: unknown }[] = [];
    scope.authorize();
    for (const sessionId of endedCodingSessions(database)) {
      try { await refreshCodingSavedHistory(database, (runtime, id) => savedHistory.read(runtime, id), scope.authorize, json => savedHistory.validate(json), sessionId); }
      catch (error) {
        scope.authorize();
        failed.push({ key: JSON.stringify([scope.projectId, CODING_CONTENT_REPLICA_ID, sessionId]), error });
      }
    }
    return failed;
  } };
};
