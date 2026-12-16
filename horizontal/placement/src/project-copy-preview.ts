import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import {createHash} from 'node:crypto';
import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import {canonicalJsonText,compareCodeUnits} from '@molis-ai/molis-work-plugin-sdk';
import type {ProjectCopyAsset,ProjectCopyOwner,ProjectCopyReference} from '@molis-ai/molis-work-contracts/services/placement';

const errors=defineErrorCodes('placement',{copy_invalid:'invalid',copy_unavailable:'unavailable',copy_stale:'conflict',copy_limit:'invalid'});
export interface ProjectCopySource {readonly ownerId:string;readonly owner:ProjectCopyOwner}
export interface ProjectCopyPreviewInput {
 readonly sourceSpaceId:string;
 readonly projectIds:readonly string[];
 /** Only owners whose existing stores have been inspected; this list is not a whole-project coverage claim. */
 readonly sources:readonly ProjectCopySource[];
 authorize():void;
}
export interface ProjectCopyBlocker {readonly reason:'owner_unavailable'|'missing'|'unselected_project';readonly reference:ProjectCopyReference}
export interface ProjectCopyPreviewEntry {readonly ownerId:string;readonly projectId:string;readonly asset:ProjectCopyAsset}
export interface ProjectCopyPreviewView {
 readonly sourceSpaceId:string;
 readonly fingerprint:string;
 readonly projectIds:readonly string[];
 readonly assetCount:number;
 /** Owner-portable JSON bytes. This is not a cloud quota or a measurement of external files. */
 readonly savedBytes:number;
 readonly dependencies:readonly ProjectCopyReference[];
 readonly blockers:readonly ProjectCopyBlocker[];
}
export interface ProjectCopyPreview {
 readonly view:ProjectCopyPreviewView;
 /** Re-read all selected roots and typed dependencies before returning any saved body for import. */
 confirm(fingerprint:string):readonly ProjectCopyPreviewEntry[];
}

/**
 * Complete JSON only; no getters, implicit serialization, lost fields or executable values. Returns a plain copy built from the
 * descriptors it checked, so what is serialized is what was checked: a Proxy cannot answer the check and the read differently.
 */
function completeJsonCopy(value:unknown,depth=0):unknown {
 if(depth>100)throw errors.copy_limit('Copy payload exceeds the nesting limit', { key: 'common.error.invalid' });
 if(value===null||typeof value==='string'||typeof value==='boolean')return value;
 if(typeof value==='number'&&Number.isFinite(value))return value;
 if(Array.isArray(value)){
  const descriptors=Object.getOwnPropertyDescriptors(value as object),keys=Reflect.ownKeys(descriptors),length=descriptors.length!.value as number;
  if(keys.length!==length+1||Object.keys(value).length!==length||keys.some(key=>typeof key!=='string'||key!=='length'&&(!/^(0|[1-9][0-9]*)$/.test(key)||Number(key)>=length||!descriptors[key]?.enumerable||!Object.hasOwn(descriptors[key]!,'value'))))throw errors.copy_invalid('Invalid array in copy payload', { key: 'common.error.invalid' });
  return Array.from({length},(_,index)=>completeJsonCopy(descriptors[String(index)]!.value,depth+1));
 }
 if(value&&typeof value==='object'&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)){
  const descriptors=Object.getOwnPropertyDescriptors(value),keys=Reflect.ownKeys(descriptors);
  if(keys.some(key=>typeof key!=='string'||!descriptors[key]?.enumerable||!Object.hasOwn(descriptors[key]!,'value')))throw errors.copy_invalid('Copy payload contains non-JSON fields', { key: 'common.error.invalid' });
  return Object.fromEntries((keys as string[]).sort().map(key=>[key,completeJsonCopy(descriptors[key]!.value,depth+1)]));
 }
 throw errors.copy_invalid('Owner supplied a non-JSON copy payload', { key: 'common.error.invalid' });
}
function canonical(value:unknown):string {
 return canonicalJsonText(completeJsonCopy(value),'null');
}
const referenceKey=(ref:ProjectCopyReference)=>JSON.stringify([ref.kind,ref.projectId,ref.id]);
function checkedReference(input:ProjectCopyReference):ProjectCopyReference {
 if(!input||Object.keys(input).sort().join(',')!=='id,kind,projectId'||typeof input.kind!=='string'||input.kind.length>240||!input.kind.includes(':')||typeof input.id!=='string'||!input.id||input.id.length>240||typeof input.projectId!=='string'||!input.projectId||input.projectId.length>80)throw errors.copy_invalid('Invalid project copy reference', { key: 'common.error.invalid' });
 return {kind:input.kind,id:input.id,projectId:input.projectId};
}
function capture(input:ProjectCopyPreviewInput){
 input.authorize();
 const projects=[...input.projectIds].sort();
 if(!input.sourceSpaceId||!input.sources.length||projects.length<1||projects.length>100||new Set(projects).size!==projects.length||projects.some(id=>typeof id!=='string'||!id||id===PERSONAL_SPACE_PROJECT_ID||id.length>80))throw errors.copy_invalid('Invalid project copy selection', { key: 'workbench.placement.error.copy-selection' });
 const byKind=new Map<string,ProjectCopySource>(),byOwner=new Map<string,ProjectCopySource>();
 for(const source of input.sources){
  if(!source.ownerId||byOwner.has(source.ownerId))throw errors.copy_invalid('Missing or duplicate copy owner', { key: 'common.error.invalid' });byOwner.set(source.ownerId,source);
  if(!source.owner.kinds.length)throw errors.copy_invalid('Copy owner declares no content kinds', { key: 'common.error.invalid' });
  for(const kind of source.owner.kinds){if(typeof kind!=='string'||!kind.startsWith(source.ownerId+':')||kind.length===source.ownerId.length+1||byKind.has(kind))throw errors.copy_invalid('Invalid or duplicate copy content kind', { key: 'common.error.invalid' });byKind.set(kind,source);}
 }
 const entries=new Map<string,ProjectCopyPreviewEntry>(),queue:{source:ProjectCopySource;entry:ProjectCopyPreviewEntry}[]=[],dependencies=new Map<string,ProjectCopyReference>(),blockers=new Map<string,ProjectCopyBlocker>();
 let savedBytes=0;
 const add=(source:ProjectCopySource,projectId:string,asset:ProjectCopyAsset)=>{
  if(!asset||Object.keys(asset).sort().join(',')!=='key,value'||typeof asset.key!=='string'||!asset.key||asset.key.length>2000)throw errors.copy_invalid('Invalid copy asset key', { key: 'common.error.invalid' });
  const key=JSON.stringify([source.ownerId,asset.key]),body=canonical(asset.value),old=entries.get(key);
  if(old){if(old.projectId!==projectId||canonical(old.asset.value)!==body)throw errors.copy_stale('Source changed while reading copy dependencies', { key: 'workbench.placement.error.preview-changed' });return;}
  savedBytes+=Buffer.byteLength(body);
  const entry={ownerId:source.ownerId,projectId,asset:{key:asset.key,value:JSON.parse(body) as unknown}};entries.set(key,entry);queue.push({source,entry});
 };
 // Snapshot every selected project, including empty ones, so additions invalidate confirmation too.
 for(const projectId of projects)for(const source of [...byOwner.values()].sort((a,b)=>compareCodeUnits(a.ownerId,b.ownerId))){input.authorize();for(const asset of source.owner.snapshot(projectId))add(source,projectId,asset);input.authorize();}
 for(let index=0;index<queue.length;index++){
  const {source,entry}=queue[index]!;input.authorize();
  for(const raw of source.owner.references(structuredClone(entry.asset))){
   const reference=checkedReference(raw),key=referenceKey(reference);if(dependencies.has(key))continue;dependencies.set(key,reference);
   let reason:ProjectCopyBlocker['reason']|null=null;
   if(reference.projectId!==PERSONAL_SPACE_PROJECT_ID&&!projects.includes(reference.projectId))reason='unselected_project';
   const target=byKind.get(reference.kind);if(!reason&&!target)reason='owner_unavailable';
   if(reason){blockers.set(key,{reason,reference});continue;}
   input.authorize();const asset=target!.owner.read(reference);input.authorize();
   if(asset===null){blockers.set(key,{reason:'missing',reference});continue;}add(target!,reference.projectId,asset);
  }
 }
 input.authorize();
 const ordered=[...entries.values()].sort((a,b)=>compareCodeUnits(JSON.stringify([a.ownerId,a.asset.key]),JSON.stringify([b.ownerId,b.asset.key]))),refs=[...dependencies.values()].sort((a,b)=>compareCodeUnits(referenceKey(a),referenceKey(b))),blocked=[...blockers.values()].sort((a,b)=>compareCodeUnits(referenceKey(a.reference),referenceKey(b.reference)));
 const fingerprint=createHash('sha256').update(canonical({format:1,sourceSpaceId:input.sourceSpaceId,projects,owners:[...byOwner.values()].map(s=>({id:s.ownerId,kinds:[...s.owner.kinds].sort()})).sort((a,b)=>compareCodeUnits(a.id,b.id)),entries:ordered,dependencies:refs,blockers:blocked})).digest('hex');
 return {entries:ordered,view:{sourceSpaceId:input.sourceSpaceId,fingerprint,projectIds:projects,assetCount:ordered.length,savedBytes,dependencies:refs,blockers:blocked}};
}

/** Generic dependency closure over owner ports. It neither opens stores nor creates projects. */
export function previewProjectCopy(input:ProjectCopyPreviewInput):ProjectCopyPreview {
 const authorize=input.authorize.bind(input),scope={sourceSpaceId:input.sourceSpaceId,projectIds:[...input.projectIds],sources:input.sources.map(source=>({ownerId:source.ownerId,owner:source.owner})),authorize};
 const saved=capture(scope);
 // The returned view contains no source bodies and cannot mutate the saved confirmation state.
 return {get view(){return structuredClone(saved.view);},confirm(fingerprint){
  authorize();if(fingerprint!==saved.view.fingerprint)throw errors.copy_stale('Copy preview fingerprint mismatch', { key: 'workbench.placement.error.preview-changed' });
  if(saved.view.blockers.length)throw errors.copy_unavailable('Missing dependencies prevent project copy', { key: 'workbench.placement.error.copy-blocked' });
  const current=capture(scope);if(current.view.fingerprint!==fingerprint)throw errors.copy_stale('Project or dependencies changed after preview', { key: 'workbench.placement.error.preview-changed' });
  authorize();return structuredClone(saved.entries);
 }};
}
