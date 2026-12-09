import { IMPORTED_DOCUMENT_TYPE } from '@molis-ai/molis-work-contracts/modules/artifacts';
import type { ProjectCopyArtifactVersion, ProjectCopyArtifactVersionOwner, ProjectCopyAsset, ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import { isDeepStrictEqual } from 'node:util';
import { fixedVersionInvalid } from './fixed-version-replication-shape.js';
import { ARTIFACT_TABLES, type ArtifactsSqliteDatabase } from './repository.js';
import { createArtifactReplication, validateArtifactReplication, type PortableArtifact } from './replication.js';
import { artifactOriginalSource, deliverSyncedArtifactOriginal } from './artifact-original-store.js';
import type { ArtifactsServiceOptions } from './service.js';
import { storedOriginal } from './sync-content.js';
import { artifactContentDigest, artifactContentSize, canonicalArtifactJson, normalizeArtifactMetadata, normalizeArtifactPayload } from './content.js';

export const artifactProjectCopyOwnerId='system.artifacts';
const kind=artifactProjectCopyOwnerId+':artifact';
const key=(projectId:string,id:string)=>JSON.stringify([projectId,'artifact',id]);
interface ArtifactProjectCopyInput {
  readonly home:string;
  readonly spaceId:string;
  readonly sourceHome:string;
  readonly direction:'source'|'target';
  /** The trusted fork destination supplies its team asset filter before digests are computed. */
  readonly teamFilter?:(value:unknown)=>unknown;
  withDatabase<T>(projectId:string,run:(db:ArtifactsSqliteDatabase,options:ArtifactsServiceOptions)=>T):T;
  authorize():void;
  authorizeSource(projectId:string):void;
  producerVersions?(version:ProjectCopyArtifactVersion,sourceProjectId:string):ProjectCopyArtifactVersionOwner|undefined;
}

function originals(bundle:PortableArtifact){
  const result=new Map<string,{digest:string;size:number}>();
  for(const version of bundle.versions){
    const ref=version.artifact_type_id===IMPORTED_DOCUMENT_TYPE&&version.payload&&typeof version.payload==='object'
      ? storedOriginal(Reflect.get(version.payload,'original_file')):undefined;
    if(!ref)continue;
    const prior=result.get(ref.digest);
    if(prior&&prior.size!==ref.size)fixedVersionInvalid('成果原件大小不一致');
    result.set(ref.digest,ref);
  }
  return [...result.values()];
}

/** Fixed versions and original files copy through the Artifact owner's own portable envelope. */
export function createArtifactProjectCopyOwner(scope:ArtifactProjectCopyInput):ProjectCopyOwner {
  const check=()=>scope.authorize();
  const context=(projectId:string)=>({projectId,spaceId:scope.spaceId,teamCopyTarget:!!scope.teamFilter && scope.direction==='target',authorize:check});
  const read=(projectId:string,id:string)=>scope.withDatabase(projectId,(db,options)=>{
    const bundle=createArtifactReplication(db,context(projectId),options).read(id);
    return bundle?{key:key(projectId,id),value:{bundle,sourceProjectId:projectId}}:null;
  });
  const parse=(asset:ProjectCopyAsset)=>{
    check();
    const value=asset.value as {bundle?:PortableArtifact;sourceProjectId?:unknown};
    const bundle=value?.bundle;
    if(!bundle||typeof bundle.projectId!=='string'||typeof value.sourceProjectId!=='string'
      ||asset.key!==key(bundle.projectId,bundle.identity?.artifact_id))fixedVersionInvalid('成果复制身份不匹配');
    scope.authorizeSource(value.sourceProjectId);
    validateArtifactReplication(bundle,context(bundle.projectId));
    return {bundle,sourceProjectId:value.sourceProjectId};
  };
  return {kinds:[kind],
    snapshot(projectId){
      check();scope.authorizeSource(projectId);
      return scope.withDatabase(projectId,(db,options)=>{
        const owner=createArtifactReplication(db,context(projectId),options);
        return db.prepare(`SELECT artifact_id FROM ${ARTIFACT_TABLES.identities} WHERE project_id=? ORDER BY artifact_id`).all(projectId)
          .flatMap(row=>{
            const id=String((row as {artifact_id:string}).artifact_id),bundle=owner.read(id);
            return bundle?[{key:key(projectId,id),value:{bundle,sourceProjectId:projectId}}]:[];
          });
      });
    },
    read(reference){check();if(reference.kind!==kind||reference.projectId===null)return null;scope.authorizeSource(reference.projectId);return read(reference.projectId,reference.id);},
    references(asset){
      const {bundle,sourceProjectId}=parse(asset);
      const result=bundle.versions.flatMap(version=>scope.producerVersions?.(version,sourceProjectId)?.references(version,sourceProjectId)??[]);
      check();return result;
    },
    attachments(asset){return originals(parse(asset).bundle);},
    fork(asset,identity){
      const {bundle}=parse(asset);
      if(scope.direction!=='source'||identity.sourceSpaceId!==scope.spaceId||identity.sourceProjectId!==bundle.projectId||!identity.targetProjectId)fixedVersionInvalid('成果复制空间不匹配');
      const projectId=identity.targetProjectId,id=identity.id(kind,bundle.identity.artifact_id);
      const versions=bundle.versions.map(version=>{
        const projection=scope.producerVersions?.(version,bundle.projectId)?.fork(version,identity);
        check();
        if(!projection && !scope.teamFilter)return {...version,artifact_id:id};
        const filter=scope.teamFilter ?? ((value:unknown)=>value);
        const payload=normalizeArtifactPayload(filter(projection ? projection.payload : version.payload));
        const serialized=canonicalArtifactJson(payload);
        return {...version,artifact_id:id,payload,origin:projection?.origin ?? version.origin,
          metadata:normalizeArtifactMetadata(filter(projection ? projection.metadata : version.metadata)),
          ...(scope.teamFilter ? {scope:'team_project' as const,trace:[]} : {}),
          content_digest:artifactContentDigest(serialized),size_bytes:artifactContentSize(serialized)};
      });
      const relocated={...bundle,spaceId:identity.targetSpaceId,projectId,identity:{...bundle.identity,artifact_id:id},versions};
      validateArtifactReplication(relocated,{spaceId:identity.targetSpaceId,projectId,teamCopyTarget:!!scope.teamFilter,authorize:check});
      return {key:key(projectId,id),value:{sourceProjectId:bundle.projectId,bundle:relocated}};
    },
    async prepare(asset){
      if(scope.direction!=='target')fixedVersionInvalid('成果复制只能写入已暂存的项目');
      const {bundle,sourceProjectId}=parse(asset);
      for(const ref of originals(bundle)){
        const authorize=()=>{check();scope.authorizeSource(sourceProjectId);};
        const source=artifactOriginalSource(scope.sourceHome,sourceProjectId,ref,authorize);
        async function* parts(){
          if(!source.readPart)fixedVersionInvalid('成果原件缺少安全读取入口');
          for(let offset=0;offset<ref.size;offset+=4*1024*1024){
            authorize();const bytes=new Uint8Array(Math.min(4*1024*1024,ref.size-offset));
            if(await source.readPart(offset,bytes)!==bytes.length)fixedVersionInvalid('成果原件读取不完整');
            yield bytes;
          }
        }
        await deliverSyncedArtifactOriginal(scope.home,bundle.projectId,ref,parts(),authorize);
        check();
      }
    },
    apply(asset){
      if(scope.direction!=='target')fixedVersionInvalid('成果复制只能写入已暂存的项目');
      const {bundle}=parse(asset);
      scope.withDatabase(bundle.projectId,(db,options)=>{
        const owner=createArtifactReplication(db,context(bundle.projectId),options);
        const existing=owner.read(bundle.identity.artifact_id);
        if(existing){if(!isDeepStrictEqual(structuredClone(existing),bundle))fixedVersionInvalid('目标成果已变化，原件已保留');return;}
        owner.apply(bundle);
      });
    },
  };
}
