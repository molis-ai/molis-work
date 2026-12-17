import { IMAGES_PLUGIN_ID } from './contract.js';
import type { ProjectCopyAsset, ProjectCopyIdentity, ProjectCopyReference } from '@molis-ai/molis-work-contracts/services/placement';
import type { PluginSyncBusinessReader } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { AggregateReplicaContext } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import { parsePortableImageKey, validateImageValue } from "./portable-record.js";
import { imagesErrors } from './error.js';

const kind=IMAGES_PLUGIN_ID+':image';
const comparable=(value:ReturnType<typeof validateImageValue>)=>JSON.stringify([value.format,value.spaceId,value.project.id,value.project.title,Object.keys(value.record).sort().map(key=>[key,Reflect.get(value.record,key)]),value.images.map(image=>[image.id,image.mime_type,image.byte_length,image.data_base64])]);
/** Business identity and projection only. The platform owns leases, transactions and prior-deletion checks. */
export const imagesCopy = {
 kind,
 keys(db:PluginSyncBusinessReader,projectId:string):readonly string[] {
  // The reader is the partition's own library: every job in it is that partition's.
  return db.prepare('SELECT id FROM jobs ORDER BY id').all().map(row=>JSON.stringify([projectId,'image',row.id]));
 },
 key(reference:ProjectCopyReference):string {
  if(reference.kind!==kind||typeof reference.projectId!=='string')throw imagesErrors.invalid("Invalid image copy reference", { key: "common.error.invalid" });
  const key=JSON.stringify([reference.projectId,'image',reference.id]);parsePortableImageKey(key, "copy");return key;
 },
 validate(asset:ProjectCopyAsset,context:AggregateReplicaContext):void {
  context.authorize();const {projectId,id}=parsePortableImageKey(asset.key, "copy");context.project(projectId);validateImageValue(asset.value,context.spaceId,projectId,id);
 },
 references(_asset:ProjectCopyAsset):readonly ProjectCopyReference[] {return [];},
 fork(asset:ProjectCopyAsset,identity:ProjectCopyIdentity):ProjectCopyAsset {
  const {projectId,id:originalId}=parsePortableImageKey(asset.key, "copy"),original=validateImageValue(asset.value,identity.sourceSpaceId,projectId,originalId);
  if(identity.sourceProjectId!==projectId||!identity.targetProjectId||identity.targetSpaceId===identity.sourceSpaceId||identity.project(projectId)!==identity.targetProjectId)throw imagesErrors.invalid("Invalid space mapping for image copy", { key: "common.error.invalid" });
  const id=identity.id(kind,originalId),value=structuredClone(original);
  if(!id||id===originalId||id.length>80||identity.targetProjectId===projectId)throw imagesErrors.invalid("Image copy needs distinct job and project IDs", { key: "common.error.invalid" });
  value.spaceId=identity.targetSpaceId;value.project={id:identity.targetProjectId,title:identity.targetTitle};value.record.id=id;value.record.project_id=identity.targetProjectId;
  value.images=value.images.map(image=>({...image,id:identity.id(kind+'.image',image.id)}));
  validateImageValue(value,value.spaceId,identity.targetProjectId,id);return {key:JSON.stringify([identity.targetProjectId,'image',id]),value};
 },
 equivalent(left:unknown,right:unknown):boolean {return comparable(left as ReturnType<typeof validateImageValue>)===comparable(right as ReturnType<typeof validateImageValue>);},
};
