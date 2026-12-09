import { imageExtensions, parsePortableImageKey, portableImageBytes, validateImageValue, type PortableImage } from "./portable-record.js";
import type { PluginOwnerFilesClient, PluginOwnerFilesReader } from "@molis-ai/molis-work-contracts/platform/plugin";
import { IMAGES_ASSETS } from "./owner-files.js";
import { createHash } from 'node:crypto';
import { createSyncJsonContent } from '@molis-ai/molis-work-plugin-sdk';
import type { SyncBlobReader, SyncBlobReference } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { GeneratedImage } from './contract.js';
import { imagesErrors } from './error.js';

const hash=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
/** Read only owner-recorded names through the Runtime's declared file service. */
export function readPortableImage(files:PluginOwnerFilesReader,image:GeneratedImage):PortableImage {
 if(!/^[a-f0-9-]+\.(png|jpg|webp)$/.test(image.filename))throw imagesErrors.invalid('本机图片文件名无效');
 const bytes=files.read(`${IMAGES_ASSETS}/${image.filename}`);
 if(!bytes||bytes.byteLength!==image.byte_length)throw imagesErrors.invalid('本机图片长度不匹配');
 const value={id:image.id,mime_type:image.mime_type,byte_length:image.byte_length,data_base64:Buffer.from(bytes).toString('base64')};portableImageBytes(value);return value;
}
function imageReference(jobId:string,image:PortableImage,bytes:Buffer):GeneratedImage {
 const filename=hash(JSON.stringify([jobId,image.id,hash(bytes)]))+'.'+imageExtensions[image.mime_type];
 return {id:image.id,mime_type:image.mime_type,byte_length:image.byte_length,filename};
}
/** Receive commits only already materialized, immutable content. Never opens a native path. */
export function preparedImages(files:PluginOwnerFilesReader,jobId:string,images:PortableImage[]):GeneratedImage[] {
 return images.map(image=>{const reference=imageReference(jobId,image,portableImageBytes(image)),present=readPortableImage(files,reference);
  if(present.data_base64!==image.data_base64)throw imagesErrors.invalid('目标图片与保留原件不一致');return reference;});
}
export async function prepareImages(files:PluginOwnerFilesClient,jobId:string,images:PortableImage[],authorize:()=>void):Promise<void> {
 const prepared = images.map(image => {
   const bytes = portableImageBytes(image);
   return { image, reference: imageReference(jobId, image, bytes), bytes };
 });
 authorize();
 await files.write(writer=>{authorize();writer.mkdir(IMAGES_ASSETS);for(const {image,reference,bytes} of prepared){
  authorize();const path=`${IMAGES_ASSETS}/${reference.filename}`;
  if(writer.stat(path)){const present=readPortableImage(writer,reference);if(present.data_base64!==image.data_base64)throw imagesErrors.invalid('目标图片与保留原件不一致');}
  else writer.writeFile(path,bytes,"create");
 }authorize();});authorize();
}
export function createImagesSyncContent(context:{spaceId:string;authorize():void},files:PluginOwnerFilesClient) {
 const codec=createSyncJsonContent({...context,
  project(_key,input,put){const wire=input as {images:PortableImage[]};return {...wire,images:wire.images.map(image=>({...image,data_base64:put(portableImageBytes(image))}))};},
  async restore(_key,input,read){const wire=input as {images:(Omit<PortableImage,'data_base64'>&{data_base64:SyncBlobReference})[]};
   if(!Array.isArray(wire.images)||wire.images.length>100)throw imagesErrors.invalid('同步图片清单无效');
   const images:PortableImage[]=[];for(const image of wire.images){images.push({...image,data_base64:Buffer.from(await read(image.data_base64)).toString('base64')});portableImageBytes(images.at(-1)!);}return {...wire,images};},
 });
 const prepare=async(key:string,value:unknown)=>{
  context.authorize();if(value===null)return;
  const { projectId, id } = parsePortableImageKey(key);
  const wire = validateImageValue(value, context.spaceId, projectId, id);
  await prepareImages(files, id, wire.images, context.authorize);
 };
 return {...codec,prepare,async decode(key:string,value:unknown,read:SyncBlobReader){
  const result=await codec.decode(key,value,read);
  if(result===null)return result;
  const {projectId,id}=parsePortableImageKey(key);
  const decoded=validateImageValue(result,context.spaceId,projectId,id);
  // History inspection decodes and validates the same payload but never runs the installer.
  if(read.stage)for(const image of decoded.images){
   const bytes=portableImageBytes(image);
   await read.stage({digest:hash(bytes),size:bytes.byteLength},async(_parts,authorize)=>{
    await prepareImages(files,id,[image],()=>{context.authorize();authorize();});
   });
  }
  return result;
 }};
}
