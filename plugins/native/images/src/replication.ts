import { IMAGES_PLUGIN_ID } from "./contract.js";
import { createHash } from 'node:crypto';
import { OVERVIEW_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { PluginOwnerFilesReader } from "@molis-ai/molis-work-contracts/platform/plugin";
import { imagesCopy } from "./copy.js";
import type { PluginSyncDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { GeneratedImage } from './contract.js';
import { imagesErrors } from './error.js';
import { readPortableImage, preparedImages } from './sync-files.js';
import { parsePortableImageKey, portableColumns as columns, validateImageValue } from "./portable-record.js";

export const imagesTracking: PluginSyncCollectionDefinition["tracking"] = [{table:"jobs",key:[{scope:"projectId"},{literal:"image"},{column:"id"}]}];
/** One partition's images (batch 108): a key names its partition (`[partition, "image", id]`), and a key of another partition is refused here. */
export function imagesCollection(files:PluginOwnerFilesReader,partition:string):PluginSyncCollectionDefinition {
 return {statusScope: "library", tracking:imagesTracking,copy:imagesCopy,create(db,context) {
 const local=(projectId:string,id:string)=>{if(projectId!==partition)throw imagesErrors.invalid("Image key belongs to another project", { key: "common.error.invalid" });const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);return row&&Object.assign(row,{project_id:partition});};
 return {
  authorizeKey(key){context.project(parsePortableImageKey(key).projectId);},
  belongsToProject:(key:string,projectId:string)=>parsePortableImageKey(key).projectId===projectId,
  canUpload(key:string){const {projectId,id}=parsePortableImageKey(key);return context.canUploadProject(projectId)&&local(projectId,id)?.status!=='running';},
  read(key:string){const {projectId,id}=parsePortableImageKey(key),row=local(projectId,id);if(!row)return null;
   if(row.status==='running')throw imagesErrors.sync_busy("Cannot read a running image job for sync", { key: "images.error.sync-busy" });
   const wire={format:1,spaceId:context.spaceId,project:{id:projectId,title:context.project(projectId).title},record:Object.fromEntries(columns.map(c=>[c,row[c]])),images:(JSON.parse(String(row.images_json)) as GeneratedImage[]).map(image=>readPortableImage(files,image))};return validateImageValue(wire,context.spaceId,projectId,id);
  },
  apply(key:string,value:unknown){const {projectId,id}=parsePortableImageKey(key),row=local(projectId,id);context.project(projectId);if(row?.status==='running')throw imagesErrors.sync_busy("Cannot replace or delete a running image job during sync", { key: "images.error.sync-busy" });
   // A synced generation is never running here, and the device that ran it reported its end: it has no row in this partition's overview.
   db.prepare(`DELETE FROM ${OVERVIEW_TABLE} WHERE kind='background_task' AND row_id=?`).run(id);
   if(value===null){db.prepare('DELETE FROM jobs WHERE id=?').run(id);return;}
   const wire=validateImageValue(value,context.spaceId,projectId,id),images=preparedImages(files,id,wire.images);
   const saved={...wire.record,request_id:'sync:'+id,input_hash:createHash('sha256').update(JSON.stringify(wire.record)).digest('hex'),connection_id:'',runner_id:null,images_json:JSON.stringify(images)};
   // The record names its partition for the wire; the row does not keep it (the library is the partition's).
   const fields=[...columns.filter(c=>c!=='project_id'),'request_id','input_hash','connection_id','runner_id','images_json'] as const;
   db.prepare(`INSERT INTO jobs (${fields.join(',')}) VALUES (${fields.map(()=>'?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${fields.filter(c=>c!=='id').map(c=>c+'=excluded.'+c).join(',')}`).run(...fields.map(c=>saved[c]));
  },
 };
 }};
}

export const imagesSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "saved_images", title: "图片与生成历史", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", local_copy: true, location: { surface: IMAGES_PLUGIN_ID, project: true, record: 2 } },
    tracking: imagesTracking,
  }],
};
