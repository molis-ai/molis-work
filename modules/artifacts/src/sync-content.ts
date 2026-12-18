import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile,rm,rename,readFile,stat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {artifactOriginalPath} from './artifact-original-store.js';
import {SYNC_BLOB_MAX_BYTES} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {artifactErrors} from './errors.js';
import type {SyncBlobReference,SyncBlobSource,SyncContentCodec} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import type {AssetBlobInfo,AssetOwner,AssetUuid} from '@molis-ai/molis-work-contracts/platform/asset-ref';
import {canonicalArtifactJson,normalizeArtifactPayload} from './content.js';
import {ARTIFACT_INLINE_ENCODING,validateFixedVersionBundle} from './fixed-version-replication-shape.js';
import {isLibraryKeptVersion,libraryBodyAsset} from './library-bodies.js';

/** The other value of the bundle's `format`: the payloads went out as attachments. Not a later version of the inline encoding. */
const ARTIFACT_ATTACHED_ENCODING={format:2} as const;

function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });return value as Record<string,unknown>;}
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
/**
 * The Home's asset store as this codec sees it: where the bodies the 成果库 keeps itself live (batch 111-3b). Supplied by the trusted Host, which
 * also decides whether the project may hold one; `put` keeps nothing unless `beforeEffect` still passes right before it would.
 */
export interface LibraryBodyStore {
  record(assetUuid:AssetUuid):(AssetBlobInfo&{readonly owner:AssetOwner;readonly partition_id:string;readonly object_id:string})|null;
  /** The kept bytes in order; fails at the end when they are not the ones that were kept. */
  stream(assetUuid:AssetUuid):AsyncIterable<Uint8Array>;
  put(input:ReturnType<typeof libraryBodyAsset>&{readonly content:Uint8Array},write:{readonly beforeEffect:()=>void|Promise<void>}):Promise<unknown>;
}
type KeptBody={readonly asset:ReturnType<typeof libraryBodyAsset>;readonly reference:SyncBlobReference};

/**
 * Actual immutable Artifact content only: no project paths, SQLite files or producer-specific transport branches. A version the 成果库 keeps the
 * body of itself travels as its row, a reference, with the body as an attachment of the same event: read from the store on the way out, checked
 * against the row's digest and size and kept in the store before the row is applied on the way in. Originals over the inline limit still use
 * their own store until a later 111-3b PR moves them.
 */
export function createArtifactSyncContent(spaceId:string, store?:{home:string;authorize():void;bodies?:LibraryBodyStore}):SyncContentCodec {
  const invalidOriginal=()=>artifactErrors.content_invalid('Synced original missing or inconsistent', { key: 'common.error.invalid' });
  const unavailableBody=()=>artifactErrors.content_invalid('Library-kept body missing or inconsistent', { key: 'workbench.artifacts.error.version-unavailable' });
  const foreignBody=()=>artifactErrors.hash_mismatch('Synced library body does not match its version', { key: 'common.error.invalid' });
  const bodies=()=>{if(!store?.bodies)throw unavailableBody();store.authorize();return store.bodies;};
  /** A row whose body the 成果库 keeps itself: that body's asset, and the attachment it travels as, which is the row's own digest and size. */
  const keptBody=(projectId:unknown,version:Record<string,unknown>):KeptBody|null=>{
    const {version_uuid,artifact_id,content_kind,content_ref,content_digest:digest,size_bytes:size}=version;
    if(content_kind!=='reference'||typeof projectId!=='string'||typeof version_uuid!=='string'||typeof artifact_id!=='string'||typeof content_ref!=='string'
      ||!isLibraryKeptVersion({project_id:projectId,version_uuid,content_kind,content_ref}))return null;
    if(typeof digest!=='string'||!digest.startsWith('sha256:')||!/^[a-f0-9]{64}$/.test(digest.slice(7))||!Number.isSafeInteger(size)||Number(size)<1||Number(size)>SYNC_BLOB_MAX_BYTES)throw foreignBody();
    return {asset:libraryBodyAsset({project_id:projectId,version_uuid,artifact_id}),reference:{digest:digest.slice(7),size:Number(size)}};
  };
  /** Bytes that are a body as the 成果库 writes one (`libraryBodyOf`): the canonical JSON of a payload, nothing else. */
  const canonicalBody=(bytes:Uint8Array)=>{
    try{const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);return canonicalArtifactJson(normalizeArtifactPayload(JSON.parse(text)))===text;}catch{return false;}
  };
  /** What the store keeps under the body's UUID: this very body (here or still to be finished), nothing, or something else, which is refused. */
  const keptHere=(body:KeptBody,refuse:()=>Error)=>{
    const record=bodies().record(body.asset.asset_uuid);
    if(!record)return null;
    if(record.owner!==body.asset.owner||record.partition_id!==body.asset.partition_id||record.object_id!==body.asset.object_id
      ||record.media_type!==body.asset.media_type||record.sha256!==body.reference.digest||record.size!==body.reference.size)throw refuse();
    return record;
  };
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
  function projectContent(key:string,input:unknown,originals:Map<string,SyncBlobSource>,kept:Map<string,SyncBlobSource>){
      const {value,artifact,versions}=envelope(key,input);
      if(artifact.format!==ARTIFACT_INLINE_ENCODING.format)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
      const needs=versions.some(v=>keptBody(artifact.projectId,v)||Buffer.byteLength(JSON.stringify(v.payload))>64*1024||v.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&v.payload&&typeof v.payload==='object'&&'original_file' in v.payload);
      if(!needs)return {value:input,blobs:[]};
      const blobs=new Map(originals);
      const add=(bytes:Uint8Array):SyncBlobReference=>{if(!bytes.byteLength)throw artifactErrors.content_invalid('Empty synced artifact content', { key: 'common.error.invalid' });const reference={digest:hash(bytes),size:bytes.byteLength};blobs.set(reference.digest,{...reference,bytes});return reference;};
      const projected=versions.map(version=>{
        const libraryBody=keptBody(artifact.projectId,version);
        if(libraryBody){
          // The row stays a reference and its body goes only as this event's attachment, never inline.
          const source=kept.get(libraryBody.asset.asset_uuid);
          if(!source)throw unavailableBody();
          blobs.set(source.digest,source);
          return {...version,payload:{body:libraryBody.reference,file:null}};
        }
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
    // Synchronous projection cannot silently send a descriptor without its file, nor a library-kept row without its body.
    encode(key,input){return projectContent(key,input,new Map(),new Map());},
    async encodeAsync(key,input){
      const {artifact,versions}=envelope(key,input);
      const originals=new Map<string,SyncBlobSource>(),kept=new Map<string,SyncBlobSource>();
      for(const version of versions){
        const body=keptBody(artifact.projectId,version);
        if(!body||kept.has(body.asset.asset_uuid))continue;
        // Only the body this row names, whole and as it was kept: a missing or different one keeps the line from going out.
        if(!keptHere(body,unavailableBody)?.local)throw unavailableBody();
        const {size,digest}=body.reference,bytes=Buffer.alloc(size);
        let offset=0;
        for await(const chunk of bodies().stream(body.asset.asset_uuid)){
          if(offset+chunk.byteLength>size)throw unavailableBody();
          bytes.set(chunk,offset);offset+=chunk.byteLength;
        }
        if(offset!==size||hash(bytes)!==digest)throw unavailableBody();
        kept.set(body.asset.asset_uuid,{...body.reference,bytes});
      }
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
      return projectContent(key,input,originals,kept);
    },
    /** A retained value is applied only while the bodies of its library-kept rows are still kept here. */
    async prepare(key,input){
      if(input===null)return;
      const {artifact,versions}=envelope(key,input);
      for(const version of versions){
        const body=keptBody(artifact.projectId,version);
        if(body&&!keptHere(body,unavailableBody)?.local)throw unavailableBody();
      }
      store?.authorize();
    },
    async decode(key,input,read){
      const {value,artifact,versions}=envelope(key,input);
      if(artifact.format===ARTIFACT_INLINE_ENCODING.format){
        if(versions.some(version=>stored(version,version.payload)))throw invalidOriginal();
        if(versions.some(version=>keptBody(artifact.projectId,version)))throw artifactErrors.payload_invalid('Library-kept version without its body', { key: 'common.error.invalid' });
        return input;
      }
      if(artifact.format!==ARTIFACT_ATTACHED_ENCODING.format)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
      const restored=[],arriving:{asset:KeptBody['asset'];bytes:Uint8Array}[]=[];
      for(const version of versions){
        const content=object(version.payload);if(!('body' in content)||!('file' in content))throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
        const readChecked=async(input:unknown)=>{const ref=object(input);if(typeof ref.digest!=='string'||!/^[a-f0-9]{64}$/.test(ref.digest)||!Number.isSafeInteger(ref.size)||Number(ref.size)<1)throw artifactErrors.content_invalid('Invalid synced attachment reference', { key: 'common.error.invalid' });const reference={digest:ref.digest,size:Number(ref.size)};const bytes=await read(reference);if(bytes.byteLength!==reference.size||hash(bytes)!==reference.digest)throw artifactErrors.hash_mismatch('Synced attachment digest or size mismatch', { key: 'common.error.invalid' });return bytes;};
        const body=keptBody(artifact.projectId,version);
        if(body){
          // The attachment is the body this row records, by its digest and size, and the bytes are a body as the 成果库 writes one.
          const ref=object(content.body);
          if(content.file!==null||ref.digest!==body.reference.digest||ref.size!==body.reference.size)throw foreignBody();
          // A body this Home already keeps is not asked for again; one whose write was cut short is read and kept again.
          if(!keptHere(body,foreignBody)?.local){
            const bytes=await readChecked(ref);
            if(!canonicalBody(bytes))throw foreignBody();
            arriving.push({asset:body.asset,bytes});
          }
          restored.push({...version,payload:null});
          continue;
        }
        if(version.content_kind==='reference')throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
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
      const decoded={...value,artifact:{...artifact,...ARTIFACT_INLINE_ENCODING,versions:restored}};
      if(arriving.length){
        // The whole line is checked before any body is kept, so a line refused afterwards leaves none behind; then each body, before its row.
        const authorize=()=>{store!.authorize();};
        validateFixedVersionBundle(decoded.artifact,{spaceId,projectId:String(artifact.projectId),authorize},true);
        for(const {asset,bytes} of arriving)await bodies().put({...asset,content:bytes},{beforeEffect:authorize});
        authorize();
      }
      return decoded;
    },
  };
}
