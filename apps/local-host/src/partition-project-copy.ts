import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginSyncBinding } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AggregateCopyContext } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { ProjectCopyAsset, ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import { pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';
import { assertSqliteLibraryReady, LocalSqliteStorage, readDatabaseSpace, readStorageSpace } from '@molis-ai/molis-work-storage';
import { partitionDatabasePath } from '@molis-ai/molis-work-module-projects';
import { openPartitionCopySourceDatabase, openPartitionPluginDatabase } from './plugin-home-database-client.js';
import { partitionPluginScope } from './partition-plugin-assembly.js';
import type { PartitionPluginHost } from './partition-plugin-host.js';
import { openPluginProjectLibrary } from './plugin-project-library.js';
import { pluginOwnerFilesFor } from './plugin-sandbox-owner-files.js';
import { withPluginSyncAuthority } from './plugin-sync-authority.js';

type InstalledOwner=NonNullable<ReturnType<PartitionPluginHost['copyOwner']>>;
const unavailable=()=>new ActionError('actions.forbidden','复制插件、安装授权或项目已变化');

/** Portable copy borrows the verified partition library. It does not activate a plugin or authorize cloud sync. */
export function openPartitionProjectCopyOwner(home:string,projectId:string,registration:InstalledOwner,context:AggregateCopyContext){
  const {definition,installId}=registration,{manifest}=definition;
  if(!manifest.databases?.partition&&!manifest.databases?.project)return null;
  const initial=registration.record();
  if(!initial||!['installed','running','stopped'].includes(initial.state))return null;
  const requiredPermissions=new Set<string>();
  const digest=pluginManifestDigest(manifest);
  const scope=partitionPluginScope(home,projectId,manifest.plugin_uuid,installId);
  const check=()=>{
    context.authorize();context.project(projectId);
    if(readStorageSpace(home)?.spaceId!==context.spaceId)throw unavailable();
    const current=registration.record();
    if(!current||current.installation_generation!==initial.installation_generation||current.manifest_digest!==digest
      ||current.publisher_id!==manifest.publisher.publisher_id||current.publisher_signature!==manifest.publisher.signature
      ||!['installed','running','stopped'].includes(current.state))throw unavailable();
    return current;
  };
  const allowed=(permission:string)=>{
    if(!check().grants.includes(permission))throw unavailable();
    requiredPermissions.add(permission);
  };
  const instance={install_id:installId,installation_generation:initial.installation_generation,requireGrant:allowed};
  const openMainLibrary=()=>{
    const path=partitionDatabasePath(home,projectId);
    assertSqliteLibraryReady(path);
    const file=new LocalSqliteStorage(path,{fileMustExist:true,readonly:context.direction==='source',journalMode:'preserve'});
    try{
      if(readDatabaseSpace(file.db)?.spaceId!==context.spaceId)throw unavailable();
      const service=openPluginProjectLibrary({db:file.db,path},manifest,allowed,instance,home);
      return {client:service.client,sync:service.sync,close(){try{service.close();}finally{file.close();}}};
    }catch(error){file.close();throw error;}
  };
  const bind=()=>{
    allowed('storage:private');
    const library=manifest.databases?.partition?(context.direction==='source'?openPartitionCopySourceDatabase(scope,home,manifest,allowed,instance)
      :openPartitionPluginDatabase(scope,home,manifest,allowed,instance)):openMainLibrary();
    if(!library)return null;
    try{
      const files=pluginOwnerFilesFor({partitionScope:scope,home:{directory:home},project_id:projectId},definition,instance,check)?.client;
      const ownerFiles=files&&context.direction==='source'?{...files,write:async()=>{throw unavailable();}}:files;
      const database={get:library.client.get.bind(library.client)};
      const binding=registration.bindings({project_id:projectId,copy:{spaceId:context.spaceId,assertActive:check},
        services:{sync:library.sync,ownerFiles,...(manifest.databases?.partition?{database}:{project_database:database})}});
      return {library,binding};
    }catch(error){library.close();throw error;}
  };
  const opened=bind();
  if(!opened)return null;
  let live=true;
  const checked=()=>{if(!live)throw unavailable();check();};
  const guardedContext={...context,authorize:checked};
  const rows:{binding:PluginSyncBinding;owner:ProjectCopyOwner}[]=[];
  const invoke=<T>(binding:PluginSyncBinding,run:()=>T):T=>{
    checked();
    const declaration=manifest.sync?.collections.find(row=>row.id===binding.collection_id);
    if(!declaration)throw unavailable();
    return withPluginSyncAuthority({home,context:guardedContext,assertCollection(identity){
      checked();
      if(identity.plugin_id!==manifest.plugin_uuid||identity.publisher_id!==manifest.publisher.publisher_id
        ||identity.publisher_signature!==manifest.publisher.signature||identity.collection_id!==declaration.id
        ||identity.schema_version!==declaration.schema_version)throw unavailable();
    }},run);
  };
  try{
    for(const binding of opened.binding){
      if(!binding.copy)continue;
      const owner=invoke(binding,()=>binding.copy!(context.direction));
      if(!owner.kinds.length||owner.kinds.some(kind=>!kind.startsWith(manifest.plugin_uuid+':')))throw unavailable();
      rows.push({binding,owner});
    }
    if(!rows.length){opened.library.close();return null;}
    const kinds=rows.flatMap(row=>row.owner.kinds);
    if(new Set(kinds).size!==kinds.length)throw unavailable();
    // Scoped owner keys are supplied by the provider. Routing them never infers a plugin or project from the key syntax.
    const seen=new Map<string,typeof rows[number]>();
    const remember=(row:typeof rows[number],asset:ProjectCopyAsset)=>{
      if(seen.has(asset.key)&&seen.get(asset.key)!==row)throw unavailable();
      seen.set(asset.key,row);return asset;
    };
    const sourceFor=(asset:ProjectCopyAsset)=>{const row=seen.get(asset.key);if(!row)throw unavailable();return row;};
    const targetFor=(asset:ProjectCopyAsset)=>{
      const row=rows.find(candidate=>candidate.owner.kinds.includes(asset.kind??''));
      if(row)return row;
      if(asset.kind===undefined&&rows.length===1)return rows[0]!;
      throw unavailable();
    };
    const producers=rows.filter(row=>row.owner.artifactVersions);
    const verifyProducer=(version:{producer_plugin_id:string;producer_binding_signature:string},id:string|null)=>{
      if(id!==projectId||version.producer_plugin_id!==manifest.plugin_uuid||
        version.producer_binding_signature!==manifest.publisher.signature)throw unavailable();
    };
    const owner:ProjectCopyOwner={kinds,
      artifactVersions:producers.length?{
        references(version,id){
          verifyProducer(version,id);
          return producers.flatMap(row=>invoke(row.binding,()=>row.owner.artifactVersions!.references(version,id)));
        },
        fork(version,identity){
          verifyProducer(version,identity.sourceProjectId);
          const projections=producers.map(row=>invoke(row.binding,()=>row.owner.artifactVersions!.fork(version,identity))).filter(value=>value!==null);
          if(projections.length>1)throw unavailable();
          return projections[0]??null;
        },
      }:undefined,
      snapshot(id){if(id!==projectId)throw unavailable();return rows.flatMap(row=>invoke(row.binding,()=>row.owner.snapshot(id).map(asset=>remember(row,asset))));},
      read(reference){if(reference.projectId!==projectId)throw unavailable();const row=rows.find(candidate=>candidate.owner.kinds.includes(reference.kind));
        if(!row)return null;const asset=invoke(row.binding,()=>row.owner.read(reference));return asset?remember(row,asset):null;},
      references(asset){const row=sourceFor(asset);return invoke(row.binding,()=>row.owner.references(asset));},
      attachments(asset){const row=sourceFor(asset);return invoke(row.binding,()=>row.owner.attachments?.(asset)??[]);},
      fork(asset,identity){const row=sourceFor(asset);return invoke(row.binding,()=>({...row.owner.fork(asset,identity),kind:row.owner.kinds[0]}));},
      async prepare(asset){const row=targetFor(asset);await invoke(row.binding,()=>row.owner.prepare?.({key:asset.key,value:asset.value}));checked();},
      apply(asset){const row=targetFor(asset);invoke(row.binding,()=>row.owner.apply({key:asset.key,value:asset.value}));},
    };
    return {owner,authorize(){checked();const current=check();for(const permission of requiredPermissions)if(!current.grants.includes(permission))throw unavailable();},hasReference(collectionId:string|undefined,id:string,version?:number){
      return opened.binding.some(binding=>(collectionId===undefined||binding.collection_id===collectionId)
        &&invoke(binding,()=>binding.hasReference?.(projectId,id,version)??false));
    },close(){if(live){live=false;opened.library.close();}}};
  }catch(error){opened.library.close();throw error;}
}
