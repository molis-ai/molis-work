import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import {createHash,randomUUID} from 'node:crypto';
import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import {compareCodeUnits} from '@molis-ai/molis-work-plugin-sdk';

const errors=defineErrorCodes('placement',{copy_journal_invalid:'invalid',copy_journal_scope:'forbidden',copy_journal_conflict:'conflict'});
export interface ProjectCopyPlan {
 readonly operationId:string;readonly sourceSpaceId:string;readonly targetSpaceId:string;readonly fingerprint:string;
 readonly projects:readonly {readonly sourceId:string;readonly targetId:string;readonly title:string}[];
 readonly assets:readonly {readonly id:string;readonly targetKey:string;readonly targetHash:string}[];
}
export interface ProjectCopyReceipt {
 readonly plan:ProjectCopyPlan;readonly planHash:string;readonly attempt:string;
 readonly applied:readonly string[];readonly published:readonly string[];readonly state:'copying'|'complete';
}
interface Journal {format:1;spaceId:string;operations:Record<string,ProjectCopyReceipt>}
export interface ProjectCopyJournal {
 get(operationId:string):ProjectCopyReceipt|null;
 list():readonly ProjectCopyReceipt[];
 reserve(plan:ProjectCopyPlan):ProjectCopyReceipt;
 start(operationId:string,planHash:string):{readonly attempt:string;check():void};
 applied(operationId:string,attempt:string,assetId:string):void;
 published(operationId:string,attempt:string,projectId:string):void;
 complete(operationId:string,attempt:string):ProjectCopyReceipt;
}
const exact=(value:object,keys:string[])=>Object.keys(value).sort().join(',')===keys.sort().join(',');
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown,max=240):value is string=>typeof value==='string'&&value.length>0&&value.length<=max;
const hash=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const unique=(values:readonly string[])=>new Set(values).size===values.length;
function planValue(input:unknown,spaceId:string):ProjectCopyPlan {
 if(!object(input)||!exact(input,['operationId','sourceSpaceId','targetSpaceId','fingerprint','projects','assets'])||!text(input.operationId,200)||!text(input.sourceSpaceId)||input.targetSpaceId!==spaceId||input.sourceSpaceId===spaceId||!hash(input.fingerprint)||!Array.isArray(input.projects)||input.projects.length<1||input.projects.length>100||!Array.isArray(input.assets))throw errors.copy_journal_invalid('Invalid copy plan or target space', { key: 'common.error.invalid' });
 const projects = input.projects.map(value => {
  if (!object(value) || !exact(value, ['sourceId', 'targetId', 'title']) || !text(value.sourceId, 80) ||
   value.sourceId === PERSONAL_SPACE_PROJECT_ID || !text(value.targetId, 80) || value.targetId === value.sourceId ||
   typeof value.title !== 'string' || !value.title.trim()) {
   throw errors.copy_journal_invalid('Invalid copy plan project mapping', { key: 'common.error.invalid' });
  }
  return { sourceId: value.sourceId, targetId: value.targetId, title: value.title };
 }).sort((a, b) => compareCodeUnits(a.sourceId, b.sourceId));
 const assets=input.assets.map(value=>{if(!object(value)||!exact(value,['id','targetKey','targetHash'])||!text(value.id,2500)||!text(value.targetKey,2000)||!hash(value.targetHash))throw errors.copy_journal_invalid('Invalid copy plan asset mapping', { key: 'common.error.invalid' });return {id:value.id,targetKey:value.targetKey,targetHash:value.targetHash};}).sort((a,b)=>compareCodeUnits(a.id,b.id));
 if(!unique(projects.map(p=>p.sourceId))||!unique(projects.map(p=>p.targetId))||!unique(assets.map(a=>a.id)))throw errors.copy_journal_invalid('Duplicate identity in copy plan', { key: 'common.error.invalid' });
 return {operationId:input.operationId,sourceSpaceId:input.sourceSpaceId,targetSpaceId:spaceId,fingerprint:input.fingerprint,projects,assets};
}
const planHash=(plan:ProjectCopyPlan)=>createHash('sha256').update(JSON.stringify(plan)).digest('hex');
const RETAINED_COMPLETE_RECEIPTS = 500;
const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;
function pruneCompletedReceipts(journal: Journal): void {
 const completed = Object.entries(journal.operations).filter(([, entry]) => entry.state === 'complete').map(([id]) => id);
 const excess = completed.length - RETAINED_COMPLETE_RECEIPTS;
 if (excess > 0) {
  for (const id of completed.slice(0, excess)) delete journal.operations[id];
 }
 // If still above the on-disk file safety budget, roll off oldest completed receipts while keeping every in-flight 'copying' receipt.
 const remaining = excess > 0 ? completed.slice(excess) : completed;
 let index = 0;
 while (index < remaining.length && Buffer.byteLength(JSON.stringify(journal)) > MAX_JOURNAL_BYTES) {
  delete journal.operations[remaining[index++]!];
 }
}
function readJournal(raw:string|null,spaceId:string):Journal {
 if(raw===null)return {format:1,spaceId,operations:{}};
 if(Buffer.byteLength(raw)>MAX_JOURNAL_BYTES)throw errors.copy_journal_invalid('Copy journal exceeds the read limit', { key: 'common.error.invalid' });
 let value:unknown;try{value=JSON.parse(raw);}catch{throw errors.copy_journal_invalid('Copy journal is not valid JSON', { key: 'common.error.invalid' });}
 if(!object(value)||!exact(value,['format','spaceId','operations'])||value.format!==1||value.spaceId!==spaceId||!object(value.operations))throw errors.copy_journal_invalid('Unexpected copy journal format or space', { key: 'common.error.invalid' });
 const operations:Record<string,ProjectCopyReceipt>={};
 for(const [id,entry] of Object.entries(value.operations)){
  if(!object(entry)||!exact(entry,['plan','planHash','attempt','applied','published','state'])||!text(entry.attempt)||!hash(entry.planHash)||!Array.isArray(entry.applied)||!entry.applied.every(a=>text(a,2500))||!unique(entry.applied)||!Array.isArray(entry.published)||!entry.published.every(p=>text(p,80))||!unique(entry.published)||!['copying','complete'].includes(String(entry.state)))throw errors.copy_journal_invalid('Invalid copy journal entry', { key: 'common.error.invalid' });
  const plan=planValue(entry.plan,spaceId);if(plan.operationId!==id||planHash(plan)!==entry.planHash||entry.applied.some(a=>!plan.assets.some(asset=>asset.id===a))||entry.published.some(p=>!plan.projects.some(project=>project.targetId===p))||entry.published.length&&entry.applied.length!==plan.assets.length||entry.state==='complete'&&entry.published.length!==plan.projects.length)throw errors.copy_journal_invalid('Copy journal state contradicts the confirmed plan', { key: 'common.error.invalid' });
  Object.defineProperty(operations,id,{value:{plan,planHash:entry.planHash,attempt:entry.attempt,applied:entry.applied,published:entry.published,state:entry.state},enumerable:true,writable:true,configurable:true});
 }
 return {format:1,spaceId,operations};
}
/** Local metadata only: identities, hashes and stages; never source bodies, credentials or execution grants. */
export function createProjectCopyJournal(storage:{read():string|null;compareAndSet(expected:string|null,value:string):boolean},targetSpaceId:string,authorize:()=>void):ProjectCopyJournal {
 if(!text(targetSpaceId))throw errors.copy_journal_scope('Invalid copy target space', { key: 'common.error.forbidden' });
 const load=()=>{authorize();const raw=storage.read();authorize();return {raw,journal:readJournal(raw,targetSpaceId)};};
 const get=(id:string)=>{const {journal}=load();return Object.hasOwn(journal.operations,id)?structuredClone(journal.operations[id]!):null;};
 const list=()=>Object.values(load().journal.operations).map(entry=>structuredClone(entry));
 const change=<T>(mutate:(journal:Journal)=>T):T=>{const {raw,journal}=load(),result=mutate(journal),next=JSON.stringify(journal);readJournal(next,targetSpaceId);if(Buffer.byteLength(next)>16*1024*1024)throw errors.copy_journal_invalid('Copy journal exceeds the storage limit', { key: 'common.error.invalid' });authorize();if(next!==raw&&!storage.compareAndSet(raw,next))throw errors.copy_journal_conflict('Concurrent copy journal update', { key: 'workbench.placement.error.copy-progress-changed' });authorize();return structuredClone(result);};
 const requireAttempt=(journal:Journal,id:string,attempt:string)=>{const receipt=Object.hasOwn(journal.operations,id)?journal.operations[id]:null;if(!receipt||receipt.attempt!==attempt||receipt.state!=='copying')throw errors.copy_journal_conflict('Copy attempt superseded', { key: 'workbench.placement.error.copy-taken-over' });return receipt;};
 return {get,list,reserve(input){const plan=planValue(structuredClone(input),targetSpaceId),digest=planHash(plan);return change(journal=>{
  const old=Object.hasOwn(journal.operations,plan.operationId)?journal.operations[plan.operationId]:null;
  if(old){if(old.planHash!==digest)throw errors.copy_journal_conflict('Cannot replace the original copy plan', { key: 'workbench.placement.error.copy-request-changed' });return old;}
  const receipt:ProjectCopyReceipt={plan,planHash:digest,attempt:randomUUID(),applied:[],published:[],state:'copying'};Object.defineProperty(journal.operations,plan.operationId,{value:receipt,enumerable:true,writable:true,configurable:true});
  pruneCompletedReceipts(journal);
  return receipt;
 });},start(id,digest){const attempt=randomUUID();change(journal=>{const receipt=Object.hasOwn(journal.operations,id)?journal.operations[id]:null;if(!receipt||receipt.planHash!==digest||receipt.state!=='copying')throw errors.copy_journal_conflict('Copy plan is complete or its digest changed', { key: 'common.error.conflict' });journal.operations[id]={...receipt,attempt};});return {attempt,check(){const receipt=get(id);authorize();if(!receipt||receipt.attempt!==attempt||receipt.state!=='copying')throw errors.copy_journal_conflict('Copy attempt superseded', { key: 'workbench.placement.error.copy-taken-over' });}};},
 applied(id,attempt,assetId){change(journal=>{const receipt=requireAttempt(journal,id,attempt);if(!receipt.plan.assets.some(asset=>asset.id===assetId))throw errors.copy_journal_scope('Asset is outside the confirmed copy plan', { key: 'common.error.forbidden' });if(!receipt.applied.includes(assetId))journal.operations[id]={...receipt,applied:[...receipt.applied,assetId].sort()};});},
 published(id,attempt,projectId){change(journal=>{const receipt=requireAttempt(journal,id,attempt);if(receipt.applied.length!==receipt.plan.assets.length||!receipt.plan.projects.some(project=>project.targetId===projectId))throw errors.copy_journal_conflict('Publishing requires all assets and a confirmed target', { key: 'workbench.placement.error.copy-incomplete' });if(!receipt.published.includes(projectId))journal.operations[id]={...receipt,published:[...receipt.published,projectId].sort()};});},
 complete(id,attempt){return change(journal=>{const receipt=requireAttempt(journal,id,attempt);if(receipt.applied.length!==receipt.plan.assets.length||receipt.published.length!==receipt.plan.projects.length)throw errors.copy_journal_conflict('Project copy is incomplete', { key: 'workbench.placement.error.copy-incomplete' });return journal.operations[id]={...receipt,state:'complete'};});},
 };
}
