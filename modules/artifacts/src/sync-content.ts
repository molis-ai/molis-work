import {createHash} from 'node:crypto';
import {artifactErrors} from './errors.js';
import type {SyncBlobReference,SyncBlobSource,SyncContentCodec} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {canonicalArtifactJson,normalizeArtifactPayload} from './content.js';
import {ARTIFACT_INLINE_ENCODING} from './fixed-version-replication-shape.js';
import {artifactOriginalSource,deliverSyncedArtifactOriginal} from './artifact-original-store.js';

/** The other value of the bundle's `format`: the payloads went out as attachments. Not a later version of the inline encoding. */
const ARTIFACT_ATTACHED_ENCODING={format:2} as const;

function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步内容格式无效');return value as Record<string,unknown>;}
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
function documentOriginal(payload:unknown):unknown{
  return payload&&typeof payload==='object'&&!Array.isArray(payload)?Reflect.get(payload,'original_file'):undefined;
}
export function storedOriginal(original:unknown):SyncBlobReference|undefined{
  if(!original||typeof original!=='object'||!('sha256' in original)&&!('size_bytes' in original))return;
  const file=object(original);
  if('data_base64' in file||typeof file.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(file.sha256)||!Number.isSafeInteger(file.size_bytes)||Number(file.size_bytes)<1){
    throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步原件引用无效');
  }
  return {digest:file.sha256,size:Number(file.size_bytes)};
}
function reference(input:unknown):SyncBlobReference{
  const ref=object(input);
  if(Object.keys(ref).length!==2||typeof ref.digest!=='string'||!/^[a-f0-9]{64}$/u.test(ref.digest)||!Number.isSafeInteger(ref.size)||Number(ref.size)<1){
    throw artifactErrors['artifacts.artifact.content_invalid']('成果同步附件引用无效');
  }
  return {digest:ref.digest,size:Number(ref.size)};
}
/** Actual immutable Artifact content only: no project paths, SQLite files or producer-specific transport branches. */
export function createArtifactSyncContent(spaceId:string,originals?:{home:string;authorize(projectId:string):void}):SyncContentCodec {
  const envelope=(key:string,input:unknown)=>{
    const locator:unknown=JSON.parse(key),value=object(input),project=object(value.project),artifact=object(value.artifact);
    if(!Array.isArray(locator)||locator.length!==3||locator[1]!=='artifact'||typeof locator[0]!=='string'||!locator[0]||project.id!==locator[0]||artifact.projectId!==locator[0]||artifact.spaceId!==spaceId||object(artifact.identity).artifact_id!==locator[2]||!Array.isArray(artifact.versions)||artifact.versions.length<1||artifact.versions.length>1000)throw artifactErrors['artifacts.artifact.scope_invalid']('成果同步内容的空间、项目或身份不匹配');
    return {value,artifact,projectId:locator[0],versions:artifact.versions.map(object)};
  };
  return {
    encode(key,input){
      const {value,artifact,projectId,versions}=envelope(key,input);
      if(artifact.format!==ARTIFACT_INLINE_ENCODING.format)throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步内容格式无效');
      const needs=versions.some(v=>v.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&v.payload&&typeof v.payload==='object'&&'original_file' in v.payload||Buffer.byteLength(JSON.stringify(v.payload))>64*1024);
      if(!needs)return {value:input,blobs:[]};
      const blobs=new Map<string,SyncBlobSource>();
      const add=(bytes:Uint8Array):SyncBlobReference=>{if(!bytes.byteLength)throw artifactErrors['artifacts.artifact.content_invalid']('成果同步附件不能为空');const reference={digest:hash(bytes),size:bytes.byteLength};blobs.set(reference.digest,{...reference,bytes});return reference;};
      const projected=versions.map(version=>{
        const payload=structuredClone(version.payload);let file:SyncBlobReference|null=null;
        if(version.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&payload&&typeof payload==='object'&&!Array.isArray(payload)){
          const original=Reflect.get(payload,'original_file');
          file=storedOriginal(original)??null;
          if(file){
            if(!originals)throw artifactErrors['artifacts.artifact.scope_invalid']('成果同步缺少原件库');
            originals.authorize(projectId);
            blobs.set(file.digest,artifactOriginalSource(originals.home,projectId,file,()=>originals.authorize(projectId)));
          }else if(original&&typeof original==='object'&&!Array.isArray(original)&&typeof original.data_base64==='string'){
            const bytes=Buffer.from(original.data_base64,'base64');if(bytes.toString('base64')!==original.data_base64)throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步原件编码无效');
            if(bytes.byteLength){file=add(bytes);delete original.data_base64;}
          }
        }
        const body=add(Buffer.from(canonicalArtifactJson(normalizeArtifactPayload(payload))));
        return {...version,payload:{body,file}};
      });
      return {value:{...value,artifact:{...artifact,...ARTIFACT_ATTACHED_ENCODING,versions:projected}},blobs:[...blobs.values()].sort((a,b)=>a.digest.localeCompare(b.digest))};
    },
    async decode(key,input,read){
      const {value,artifact,projectId,versions}=envelope(key,input);
      if(artifact.format===ARTIFACT_INLINE_ENCODING.format){
        for(const version of versions){
          if(version.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&storedOriginal(documentOriginal(version.payload))){
            throw artifactErrors['artifacts.artifact.content_invalid']('成果同步原件缺少附件');
          }
        }
        return input;
      }
      if(artifact.format!==ARTIFACT_ATTACHED_ENCODING.format)throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步内容格式无效');
      const restored=[];
      const staged=new Map<string,number>();
      const readChecked=async(ref:SyncBlobReference)=>{
        const bytes=await read(ref);
        if(bytes.byteLength!==ref.size||hash(bytes)!==ref.digest)throw artifactErrors['artifacts.artifact.hash_mismatch']('成果同步附件校验失败');
        return bytes;
      };
      for(const version of versions){
        const content=object(version.payload);if(Object.keys(content).length!==2||!('body' in content)||!('file' in content))throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步内容格式无效');
        const payload:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readChecked(reference(content.body))));
        const original=version.artifact_type_id===IMPORTED_DOCUMENT_TYPE?documentOriginal(payload):undefined;
        const stored=storedOriginal(original);
        if(stored){
          const file=reference(content.file);
          if(!originals||!read.stage||stored.digest!==file.digest||stored.size!==file.size){
            throw artifactErrors['artifacts.artifact.content_invalid']('成果同步原件与附件不匹配');
          }
          const previous=staged.get(file.digest);
          if(previous!==undefined&&previous!==file.size)throw artifactErrors['artifacts.artifact.content_invalid']('成果同步原件与附件不匹配');
          if(previous===undefined){
            await read.stage(file,(parts,authorize)=>deliverSyncedArtifactOriginal(originals.home,projectId,file,parts,()=>{
              authorize();
              originals.authorize(projectId);
            }));
            staged.set(file.digest,file.size);
          }
        }else if(content.file!==null){
          if(version.artifact_type_id!==IMPORTED_DOCUMENT_TYPE)throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步内容格式无效');
          const target=object(original);if('data_base64' in target)throw artifactErrors['artifacts.artifact.payload_invalid']('成果同步内容格式无效');
          target.data_base64=Buffer.from(await readChecked(reference(content.file))).toString('base64');
        }
        restored.push({...version,payload});
      }
      return {...value,artifact:{...artifact,...ARTIFACT_INLINE_ENCODING,versions:restored}};
    },
  };
}
