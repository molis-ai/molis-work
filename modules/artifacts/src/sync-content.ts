import {createHash} from 'node:crypto';
import {SYNC_BLOB_MAX_BYTES} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {artifactErrors} from './errors.js';
import type {SyncBlobReference,SyncBlobSource,SyncContentCodec} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import type {AssetBlobInfo,AssetOwner,AssetUuid} from '@molis-ai/molis-work-contracts/platform/asset-ref';
import {canonicalArtifactJson,normalizeArtifactPayload} from './content.js';
import {ARTIFACT_INLINE_ENCODING,validateFixedVersionBundle} from './fixed-version-replication-shape.js';
import {isLibraryBodyMediaType,isLibraryKeptVersion,keptOriginalOf,LIBRARY_BODY_MEDIA_TYPE,libraryBodyAsset,libraryOriginalAsset,withLibraryLine,type LibraryAsset} from './library-bodies.js';

/** The other value of the bundle's `format`: the payloads went out as attachments. Not a later version of the inline encoding. */
const ARTIFACT_ATTACHED_ENCODING={format:2} as const;

function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });return value as Record<string,unknown>;}
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
/**
 * The Home's asset store as this codec sees it: where the bodies the 成果库 keeps itself live, and the originals over the inline size their
 * bodies name (batch 111-3b). Supplied by the trusted Host, which also decides whether the project may hold one; `put` keeps nothing unless
 * `beforeEffect` still passes right before it would, and `release` lets go of what a receive put before it was refused.
 */
export interface LibraryBodyStore {
  record(assetUuid:AssetUuid):(AssetBlobInfo&{readonly owner:AssetOwner;readonly partition_id:string;readonly object_id:string})|null;
  /** The kept bytes in order; fails at the end when they are not the ones that were kept. */
  stream(assetUuid:AssetUuid):AsyncIterable<Uint8Array>;
  put(input:LibraryAsset&{readonly content:Uint8Array},write:{readonly beforeEffect:()=>void|Promise<void>}):Promise<unknown>;
  release(assetUuids:readonly AssetUuid[]):void;
}
/** An asset the 成果库 keeps for a version, and the attachment it travels as: the digest and size its row (or its body) records. */
type KeptAsset={readonly asset:LibraryAsset;readonly reference:SyncBlobReference};
type KeptBody=KeptAsset&{readonly row:{readonly project_id:string;readonly version_uuid:string;readonly artifact_id:string;readonly media_type:string}};

/**
 * Actual immutable Artifact content only: no project paths, SQLite files or producer-specific transport branches. A version the 成果库 keeps the
 * body of itself travels as its row, a reference, with the body as an attachment of the same event, and the original over the inline size the
 * body names as a second one: read from the store on the way out, checked against the row's digest and size (the original against its body)
 * and kept in the store before the row is applied on the way in. A body kept as bytes (restored from a bundle) says so with the row's media type
 * beside its attachment, and names no original.
 */
export function createArtifactSyncContent(spaceId:string, store?:{authorize():void;bodies?:LibraryBodyStore}):SyncContentCodec {
  const invalidOriginal=()=>artifactErrors.content_invalid('Synced original missing or inconsistent', { key: 'common.error.invalid' });
  const unavailableBody=()=>artifactErrors.content_invalid('Library-kept body missing or inconsistent', { key: 'workbench.artifacts.error.version-unavailable' });
  const foreignBody=()=>artifactErrors.hash_mismatch('Synced library body does not match its version', { key: 'common.error.invalid' });
  const bodies=()=>{if(!store?.bodies)throw unavailableBody();store.authorize();return store.bodies;};
  /**
   * A row whose body the 成果库 keeps itself: that body's asset, as JSON or (`mediaType`, a body kept as bytes) of the row's own media type, and the
   * attachment it travels as, which is the row's own digest and size.
   */
  const keptBody=(projectId:unknown,version:Record<string,unknown>,mediaType=LIBRARY_BODY_MEDIA_TYPE):KeptBody|null=>{
    const {version_uuid,artifact_id,content_kind,content_ref,content_digest:digest,size_bytes:size,media_type}=version;
    if(content_kind!=='reference'||typeof projectId!=='string'||typeof version_uuid!=='string'||typeof artifact_id!=='string'||typeof content_ref!=='string'
      ||!isLibraryKeptVersion({project_id:projectId,version_uuid,content_kind,content_ref}))return null;
    if(typeof digest!=='string'||!digest.startsWith('sha256:')||!/^[a-f0-9]{64}$/.test(digest.slice(7))||!Number.isSafeInteger(size)||Number(size)<1||Number(size)>SYNC_BLOB_MAX_BYTES
      ||typeof media_type!=='string'||!isLibraryBodyMediaType({media_type},mediaType))throw foreignBody();
    const row={project_id:projectId,version_uuid,artifact_id,media_type};
    return {row,asset:libraryBodyAsset(row,mediaType),reference:{digest:digest.slice(7),size:Number(size)}};
  };
  /** The body as this Home keeps it: JSON, or bytes of the row's own media type when the store holds it so. */
  const asKept=(body:KeptBody):KeptBody=>{
    const mediaType=bodies().record(body.asset.asset_uuid)?.media_type;
    return mediaType&&mediaType!==body.asset.media_type&&isLibraryBodyMediaType(body.row,mediaType)?{...body,asset:libraryBodyAsset(body.row,mediaType)}:body;
  };
  /** The original over the inline size a body names, as the asset that keeps it and the attachment it travels as; null when the body holds its own. */
  const keptOriginal=(body:KeptBody,bytes:Uint8Array):KeptAsset|null=>{
    let parsed:unknown;
    try{parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw foreignBody();}
    const original=keptOriginalOf(parsed,invalidOriginal);
    if(!original)return null;
    if(original.size_bytes>SYNC_BLOB_MAX_BYTES)throw invalidOriginal();
    return {asset:libraryOriginalAsset(body.row,original.mime),reference:{digest:original.sha256,size:original.size_bytes}};
  };
  /** Bytes that are a body as the 成果库 writes one (`libraryBodyOf`): the canonical JSON of a payload, nothing else. */
  const canonicalBody=(bytes:Uint8Array)=>{
    try{const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);return canonicalArtifactJson(normalizeArtifactPayload(JSON.parse(text)))===text;}catch{return false;}
  };
  /** What the store keeps under the asset's UUID: this very asset (here or still to be finished), nothing, or something else, which is refused. */
  const keptHere=(kept:KeptAsset,refuse:()=>Error)=>{
    const record=bodies().record(kept.asset.asset_uuid);
    if(!record)return null;
    if(record.owner!==kept.asset.owner||record.partition_id!==kept.asset.partition_id||record.object_id!==kept.asset.object_id
      ||record.media_type!==kept.asset.media_type||record.sha256!==kept.reference.digest||record.size!==kept.reference.size)throw refuse();
    return record;
  };
  /** The bytes of an asset kept here, whole and as it was kept: a missing or different one is refused. */
  const readKept=async(kept:KeptAsset,refuse:()=>Error)=>{
    if(!keptHere(kept,refuse)?.local)throw refuse();
    const {size,digest}=kept.reference,bytes=Buffer.alloc(size);
    let offset=0;
    for await(const chunk of bodies().stream(kept.asset.asset_uuid)){
      if(offset+chunk.byteLength>size)throw refuse();
      bytes.set(chunk,offset);offset+=chunk.byteLength;
    }
    if(offset!==size||hash(bytes)!==digest)throw refuse();
    return bytes;
  };
  /** An inline row never names an original it does not hold: only a body the 成果库 keeps itself names one kept beside it. */
  const namesOriginal=(version:Record<string,unknown>,payload:unknown)=>version.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&keptOriginalOf(payload,invalidOriginal)!==null;
  const envelope=(key:string,input:unknown)=>{
    const locator:unknown=JSON.parse(key),value=object(input),project=object(value.project),artifact=object(value.artifact);
    if(!Array.isArray(locator)||locator.length!==3||locator[1]!=='artifact'||project.id!==locator[0]||artifact.projectId!==locator[0]||artifact.spaceId!==spaceId||object(artifact.identity).artifact_id!==locator[2]||!Array.isArray(artifact.versions)||artifact.versions.length<1||artifact.versions.length>1000)throw artifactErrors.scope_invalid('Synced artifact space, project or identity mismatch', { key: 'common.error.invalid' });
    return {value,artifact,versions:artifact.versions.map(object)};
  };
  /**
   * `kept` holds, by body UUID, the bodies the 成果库 keeps itself and `originals` the originals those bodies name, read from the store; the
   * synchronous projection has neither.
   */
  function projectContent(key:string,input:unknown,kept:Map<string,SyncBlobSource&{readonly media_type:string}>,originals:Map<string,SyncBlobSource>){
      const {value,artifact,versions}=envelope(key,input);
      if(artifact.format!==ARTIFACT_INLINE_ENCODING.format)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
      const needs=versions.some(v=>keptBody(artifact.projectId,v)||Buffer.byteLength(JSON.stringify(v.payload))>64*1024||v.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&v.payload&&typeof v.payload==='object'&&'original_file' in v.payload);
      if(!needs)return {value:input,blobs:[]};
      const blobs=new Map<string,SyncBlobSource>();
      const add=(bytes:Uint8Array):SyncBlobReference=>{if(!bytes.byteLength)throw artifactErrors.content_invalid('Empty synced artifact content', { key: 'common.error.invalid' });const reference={digest:hash(bytes),size:bytes.byteLength};blobs.set(reference.digest,{...reference,bytes});return reference;};
      const projected=versions.map(version=>{
        const libraryBody=keptBody(artifact.projectId,version);
        if(libraryBody){
          // The row stays a reference and its body goes only as this event's attachment, never inline; an original the body names goes beside it.
          const source=kept.get(libraryBody.asset.asset_uuid);
          if(!source)throw unavailableBody();
          const {media_type,...attachment}=source;
          blobs.set(attachment.digest,attachment);
          const original=originals.get(libraryBody.asset.asset_uuid);
          if(original)blobs.set(original.digest,original);
          return {...version,payload:{body:libraryBody.reference,file:original?{digest:original.digest,size:original.size}:null,
            ...media_type===LIBRARY_BODY_MEDIA_TYPE?{}:{media_type}}};
        }
        if(namesOriginal(version,version.payload))throw invalidOriginal();
        const payload=structuredClone(version.payload);let file:SyncBlobReference|null=null;
        if(version.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&payload&&typeof payload==='object'&&!Array.isArray(payload)){
          const original=Reflect.get(payload,'original_file');
          if(original&&typeof original==='object'&&!Array.isArray(original)&&typeof original.data_base64==='string'){
            const bytes=Buffer.from(original.data_base64,'base64');if(bytes.toString('base64')!==original.data_base64)throw artifactErrors.payload_invalid('Invalid base64 in synced original', { key: 'common.error.invalid' });
            if(bytes.byteLength){file=add(bytes);delete original.data_base64;}
          }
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
      const kept=new Map<string,SyncBlobSource&{readonly media_type:string}>(),originals=new Map<string,SyncBlobSource>();
      for(const version of versions){
        const found=keptBody(artifact.projectId,version);
        if(!found||kept.has(found.asset.asset_uuid))continue;
        // Only the body this row names, whole and as it was kept, and the original it names: a missing or different one keeps the line from going out.
        const body=asKept(found),bytes=await readKept(body,unavailableBody);
        kept.set(body.asset.asset_uuid,{...body.reference,bytes,media_type:body.asset.media_type});
        if(body.asset.media_type!==LIBRARY_BODY_MEDIA_TYPE)continue;
        const original=keptOriginal(body,bytes);
        if(original)originals.set(body.asset.asset_uuid,{...original.reference,bytes:await readKept(original,invalidOriginal)});
      }
      store?.authorize();
      return projectContent(key,input,kept,originals);
    },
    /** A retained value is applied only while the bodies of its library-kept rows, and the originals they name, are still kept here. */
    async prepare(key,input){
      if(input===null)return;
      const {artifact,versions}=envelope(key,input);
      for(const version of versions){
        const found=keptBody(artifact.projectId,version);
        if(!found)continue;
        const body=asKept(found),bytes=await readKept(body,unavailableBody);
        const original=body.asset.media_type===LIBRARY_BODY_MEDIA_TYPE?keptOriginal(body,bytes):null;
        if(original&&!keptHere(original,unavailableBody)?.local)throw unavailableBody();
      }
      store?.authorize();
    },
    async decode(key,input,read){
      const {value,artifact,versions}=envelope(key,input);
      if(artifact.format===ARTIFACT_INLINE_ENCODING.format){
        if(versions.some(version=>namesOriginal(version,version.payload)))throw invalidOriginal();
        if(versions.some(version=>keptBody(artifact.projectId,version)))throw artifactErrors.payload_invalid('Library-kept version without its body', { key: 'common.error.invalid' });
        return input;
      }
      if(artifact.format!==ARTIFACT_ATTACHED_ENCODING.format)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
      const restored=[],arriving:{asset:LibraryAsset;bytes:Uint8Array}[]=[];
      for(const version of versions){
        const content=object(version.payload);if(!('body' in content)||!('file' in content))throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
        const readChecked=async(input:unknown)=>{const ref=object(input);if(typeof ref.digest!=='string'||!/^[a-f0-9]{64}$/.test(ref.digest)||!Number.isSafeInteger(ref.size)||Number(ref.size)<1)throw artifactErrors.content_invalid('Invalid synced attachment reference', { key: 'common.error.invalid' });const reference={digest:ref.digest,size:Number(ref.size)};const bytes=await read(reference);if(bytes.byteLength!==reference.size||hash(bytes)!==reference.digest)throw artifactErrors.hash_mismatch('Synced attachment digest or size mismatch', { key: 'common.error.invalid' });return bytes;};
        // A body kept as bytes says so with the row's own media type; one that says nothing is JSON.
        if('media_type' in content&&(typeof content.media_type!=='string'||content.media_type===LIBRARY_BODY_MEDIA_TYPE))throw foreignBody();
        const json=!('media_type' in content),body=keptBody(artifact.projectId,version,json?LIBRARY_BODY_MEDIA_TYPE:String(content.media_type));
        if(!body&&!json)throw foreignBody();
        if(body){
          // The attachment is the body this row records, by its digest and size, and the bytes are a body as the 成果库 writes one.
          const ref=object(content.body);
          if(ref.digest!==body.reference.digest||ref.size!==body.reference.size)throw foreignBody();
          // A body this Home already keeps is not asked for again (it is read here, for the original it names); one whose write was cut short is read and kept again.
          let bytes:Uint8Array;
          if(keptHere(body,foreignBody)?.local)bytes=await readKept(body,foreignBody);
          else{
            bytes=await readChecked(ref);
            if(json&&!canonicalBody(bytes))throw foreignBody();
            arriving.push({asset:body.asset,bytes});
          }
          // The second attachment is the original the body names, by the digest and size the body records, and nothing when it names none.
          const original=json?keptOriginal(body,bytes):null;
          if(!original){if(content.file!==null)throw foreignBody();}
          else{
            const file=content.file===null?null:object(content.file);
            if(!file||file.digest!==original.reference.digest||file.size!==original.reference.size)throw invalidOriginal();
            if(!keptHere(original,invalidOriginal)?.local)arriving.unshift({asset:original.asset,bytes:await readChecked(file)});
          }
          restored.push({...version,payload:null});
          continue;
        }
        if(version.content_kind==='reference')throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
        const payload:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readChecked(content.body)));
        if(namesOriginal(version,payload))throw invalidOriginal();
        if(content.file!==null){
          if(version.artifact_type_id!==IMPORTED_DOCUMENT_TYPE)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
          const original=object(object(payload).original_file);if('data_base64' in original)throw artifactErrors.payload_invalid('Invalid synced artifact payload', { key: 'common.error.invalid' });
          original.data_base64=Buffer.from(await readChecked(content.file)).toString('base64');
        }
        restored.push({...version,payload});
      }
      const decoded={...value,artifact:{...artifact,...ARTIFACT_INLINE_ENCODING,versions:restored}};
      if(arriving.length){
        // The whole line is checked before anything is kept, so a line refused afterwards leaves nothing behind; then the originals and the
        // bodies, before their rows. A receive refused between two of them lets go of what it put.
        const authorize=()=>{store!.authorize();};
        validateFixedVersionBundle(decoded.artifact,{spaceId,projectId:String(artifact.projectId),authorize},true);
        // Every arriving asset is of this one line (its object); a local import of the line takes the same turn (`withLibraryLine`).
        await withLibraryLine(String(artifact.projectId),arriving[0]!.asset.object_id,async()=>{
          const put:string[]=[];
          try{
            for(const {asset,bytes} of arriving){put.push(asset.asset_uuid);await bodies().put({...asset,content:bytes},{beforeEffect:authorize});}
            authorize();
          }catch(error){store!.bodies!.release(put);throw error;}
        });
      }
      return decoded;
    },
  };
}
