import { savedRefusal } from "./prologue-refusals.js";
import { buildExport, readExport, type Runtime, type SessionExport, type ModelEvent } from '@prologue/sdk';
import type {AgentSavedHistoryView,AgentSavedHistoryMessage} from '@molis-ai/molis-work-contracts/services/agent-host';
import type {SessionIndexStore} from './prologue-session-index.js';
import {agentErrors} from '../errors.js';

export interface SavedHistoryOwner {project_id:string;plugin_id:string;actor_id:string}
export interface PrologueSavedHistoryPort {read(sessionId:string,owner:SavedHistoryOwner,authorize:()=>void):Promise<string>}
/** The SDK's canonical export reader (shape, one terminal event per run) is shared by source, SQL validation and passive display. */
export function readSavedAgentHistory(json:string):SessionExport {
 if(typeof json!=='string')throw agentErrors.history_invalid("History payload must be a string", { key: "common.error.invalid" });
 try {const input:unknown=JSON.parse(json),value=readExport(input),ids=new Set<string>();
  for(const run of value.runs){if(typeof run.runId!=='string'||!run.runId||run.runId.length>500||ids.has(run.runId))throw agentErrors.history_invalid("Invalid or duplicate history run reference", { key: "common.error.invalid" });ids.add(run.runId);
   if(run.events.some(event=>!event||typeof event.type!=='string'))throw agentErrors.history_invalid("Invalid history event", { key: "common.error.invalid" });}
  if(JSON.stringify(value)!==json)throw agentErrors.history_invalid("Noncanonical history export", { key: "common.error.invalid" });return value;
 }catch {throw agentErrors.history_invalid("Corrupt or unsupported history export", { key: "workbench.prologue.error.history-damaged" });}
}
export function savedAgentHistoryView(json:string):AgentSavedHistoryView {
 const value=readSavedAgentHistory(json);
 return {runs:value.runs.map(run=>{
  const messages:AgentSavedHistoryMessage[]=[];
  for(const event of run.events){const row:Record<string,unknown>={...event},type=String(row.type);
   const role=type==='prompt'?(row.role==='user'?'user':'system'):type==='text-delta'||type==='reasoning-delta'?'assistant':type==='tool-call'||type==='tool-result'?'tool':'event';
   const text=typeof row.text==='string'?row.text:JSON.stringify(row);
   const prior=messages.at(-1);if((type==='text-delta'||type==='reasoning-delta')&&prior?.role===role)prior.text+=text;else messages.push({role,text});
  }
  return {run_id:run.runId,outcome:String(run.events.at(-1)!.type),messages};
 })};
}
/** Reuses the existing Runtime owner; never imports a session, resumes work or reads a second SDK store. */
export function createPrologueSavedHistory(runtime:Runtime,index:SessionIndexStore):PrologueSavedHistoryPort {
 return {async read(sessionId,owner,authorize){
  authorize();const saved=await index.read(sessionId);authorize();
  if(!saved||Object.entries(owner).some(([key,value])=>saved.owner[key as keyof typeof owner]!==value))throw agentErrors.history_scope("Session history owner mismatch", { key: "common.error.forbidden" });
  const settled=async()=>{const work=await runtime.listOpenWork();authorize();if(work.unavailable.length||work.items.some(item=>item.origin.session===sessionId)||saved.attempts.some(attempt=>!attempt.run_id&&!attempt.refused))throw agentErrors.history_waiting("Session history upload deferred until settlement", { key: "workbench.prologue.error.history-waiting" }, {sync_waiting:true});};
  await settled();const session=await runtime.sessions.open(saved.ref);authorize();if(!session)throw agentErrors.history_invalid("Original SDK session unavailable", { key: "workbench.prologue.error.session-missing" });
  const exported=await session.exportPackage();authorize();const runs=[];
  for(const run of exported.runs){
   if(!saved.attempts.some(attempt=>attempt.run_id===run.runId))throw agentErrors.history_invalid("History lacks the original start record", { key: "common.error.invalid" });
   const events=await session.replay({kind:'run',id:run.runId,revision:1});authorize();
   // Preserve non-enumerable Error facts before the SDK's own export redaction.
   const portable=JSON.parse(JSON.stringify(events,(_key,value)=>value instanceof Error?{name:value.name,...savedRefusal(value)}:value)) as ModelEvent[];
   runs.push({runId:run.runId,events:portable});
  }
  await settled();const current=await session.terminalRuns();authorize();if(JSON.stringify(current.map(ref=>ref.id))!==JSON.stringify(exported.runs.map(run=>run.runId)))throw agentErrors.history_waiting("Session history changed during export", { key: "workbench.prologue.error.history-changed" }, {sync_waiting:true});
  const result=JSON.stringify(buildExport({sessionId:exported.sessionId,runs,...(exported.entries?{entries:exported.entries}:{})}));
  readSavedAgentHistory(result);authorize();return result;
 }};
}
