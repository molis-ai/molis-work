import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile,rm,rename,readFile,stat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {artifactOriginalPath} from './artifact-original-store.js';
import {SYNC_BLOB_MAX_BYTES} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {artifactErrors} from './errors.js';
import type {SyncBlobReference,SyncBlobSource,SyncContentCodec} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {canonicalArtifactJson,normalizeArtifactPayload} from './content.js';
import {ARTIFACT_INLINE_ENCODING} from './fixed-version-replication-shape.js';

/** The other value of the bundle's `format`: the payloads went out as attachments. Not a later version of the inline encoding. */
const ARTIFACT_ATTACHED_ENCODING={format:2} as const;

function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });return value as Record<string,unknown>;}
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
/** Actual immutable Artifact content only: no project paths, SQLite files or producer-specific transport branches. */
export function createArtifactSyncContent(spaceId:string, store?:{home:string;authorize():void}):SyncContentCodec {
  const invalidOriginal=()=>artifactErrors.content_invalid('Synced original missing or inconsistent', { key: 'common.error.invalid' });
  const stored=(version:Record<string,unknown>,payload:unknown)=>{
    if(version.artifact_type_id!==IMPORTED_DOCUMENT_TYPE||!payload||typeof payload!=='object'||!('original_file' in payload)||!payload.original_file)return null;
    const original=object(payload.original_file);
    if(!('sha256' in original))return null;
    if('data_base64' in original||typeof original.sha256!=='string'||!/^[a-f0-9]{64}$/.test(original.sha256)
      ||!Number.isSafeInteger(original.size_bytes)||Number(original.size_bytes)<=0||Number(original.size_bytes)>SYNC_BLOB_MAX_BYTES)throw invalidOriginal();
    return {digest:original.sha256,size:Number(original.size_bytes)};
  };
  const pathFor=(project:unknown,digest:string)=>{
    if(!store||typeof project!=='string'||!project)throw invalidOriginal();
    store.authorize();
    return artifactOriginalPath(store.home,project,digest);
  };
  const envelope=(key:string,input:unknown)=>{
    const locator:unknown=JSON.parse(key),value=object(input),project=object(value.project),artifact=object(value.artifact);
    if(!Array.isArray(locator)||locator.length!==3||locator[1]!=='artifact'||project.id!==locator[0]||artifact.projectId!==locator[0]||artifact.spaceId!==spaceId||object(artifact.identity).artifact_id!==locator[2]||!Array.isArray(artifact.versions)||artifact.versions.length<1||artifact.versions.length>1000)throw artifactErrors.scope_invalid('Synced artifact space, project or identity mismatch', { key: 'common.error.invalid' });
    return {value,artifact,versions:artifact.versions.map(object)};
  };
  function projectContent(key:string,input:unknown,originals:Map<string,SyncBlobSource>){
      const {value,artifact,versions}=envelope(key,input);
      if(artifact.format!==ARTIFACT_INLINE_ENCODING.format)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
      const needs=versions.some(v=>Buffer.byteLength(JSON.stringify(v.payload))>64*1024||v.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&v.payload&&typeof v.payload==='object'&&'original_file' in v.payload);
      if(!needs)return {value:input,blobs:[]};
      const blobs=new Map(originals);
      const add=(bytes:Uint8Array):SyncBlobReference=>{if(!bytes.byteLength)throw artifactErrors.content_invalid('Empty synced artifact content', { key: 'common.error.invalid' });const reference={digest:hash(bytes),size:bytes.byteLength};blobs.set(reference.digest,{...reference,bytes});return reference;};
      const projected=versions.map(version=>{
        const payload=structuredClone(version.payload);let file:SyncBlobReference|null=null;
        if(version.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&payload&&typeof payload==='object'&&!Array.isArray(payload)){
          const original=Reflect.get(payload,'original_file');
          if(original&&typeof original==='object'&&!Array.isArray(original)&&typeof original.data_base64==='string'){
            const bytes=Buffer.from(original.data_base64,'base64');if(bytes.toString('base64')!==original.data_base64)throw artifactErrors.payload_invalid('Invalid base64 in synced original', { key: 'common.error.invalid' });
            if(bytes.byteLength){file=add(bytes);delete original.data_base64;}
          }
        }
        const fixed=stored(version,version.payload);
        if(fixed){
          if(originals.get(fixed.digest)?.size!==fixed.size)throw invalidOriginal();
          file=fixed;
        }
        const body=add(Buffer.from(canonicalArtifactJson(normalizeArtifactPayload(payload))));
        return {...version,payload:{body,file}};
      });
      return {value:{...value,artifact:{...artifact,...ARTIFACT_ATTACHED_ENCODING,versions:projected}},blobs:[...blobs.values()].sort((a,b)=>a.digest.localeCompare(b.digest))};
  }
  return {
    // Synchronous projection cannot silently send a descriptor without its file.
    encode(key,input){return projectContent(key,input,new Map());},
    async encodeAsync(key,input){
      const {artifact,versions}=envelope(key,input);
      const originals=new Map<string,SyncBlobSource>();
      for(const version of versions){
        const fixed=stored(version,version.payload);
        if(!fixed||originals.has(fixed.digest))continue;
        const path=pathFor(artifact.projectId,fixed.digest);
        if((await stat(path)).size!==fixed.size)throw invalidOriginal();
        const bytes=await readFile(path);
        if(bytes.length!==fixed.size||hash(bytes)!==fixed.digest)throw invalidOriginal();
        originals.set(fixed.digest,{...fixed,bytes});
      }
      store?.authorize();
      return projectContent(key,input,originals);
    },
    async decode(key,input,read){
      const {value,artifact,versions}=envelope(key,input);
      if(artifact.format===ARTIFACT_INLINE_ENCODING.format){
        if(versions.some(version=>stored(version,version.payload)))throw invalidOriginal();
        return input;
      }
      if(artifact.format!==ARTIFACT_ATTACHED_ENCODING.format)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
      const restored=[];
      for(const version of versions){
        const content=object(version.payload);if(!('body' in content)||!('file' in content))throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
        const readChecked=async(input:unknown)=>{const ref=object(input);if(typeof ref.digest!=='string'||!/^[a-f0-9]{64}$/.test(ref.digest)||!Number.isSafeInteger(ref.size)||Number(ref.size)<1)throw artifactErrors.content_invalid('Invalid synced attachment reference', { key: 'common.error.invalid' });const reference={digest:ref.digest,size:Number(ref.size)};const bytes=await read(reference);if(bytes.byteLength!==reference.size||hash(bytes)!==reference.digest)throw artifactErrors.hash_mismatch('Synced attachment digest or size mismatch', { key: 'common.error.invalid' });return bytes;};
        const payload:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readChecked(content.body)));
        const fixed=stored(version,payload);
        if(fixed){
          const ref=object(content.file);
          if(ref.digest!==fixed.digest||ref.size!==fixed.size)throw invalidOriginal();
          const path=pathFor(artifact.projectId,fixed.digest),bytes=await readChecked(ref);
          const temp=path+'.'+randomUUID();
          await mkdir(dirname(path),{recursive:true});
          try{
            await writeFile(temp,bytes,{flag:'wx'});
            store!.authorize();
            await rename(temp,path);
          }finally{await rm(temp,{force:true});}
        }else if(content.file!==null){
          if(version.artifact_type_id!==IMPORTED_DOCUMENT_TYPE)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
          const original=object(object(payload).original_file);if('data_base64' in original)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
          original.data_base64=Buffer.from(await readChecked(content.file)).toString('base64');
        }
        restored.push({...version,payload});
      }
      return {...value,artifact:{...artifact,...ARTIFACT_INLINE_ENCODING,versions:restored}};
    },
  };
}
