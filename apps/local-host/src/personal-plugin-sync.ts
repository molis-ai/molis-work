import { syncOwnerConnection } from './sync-owner-connections.js';
import { databaseStamp, versionedSyncRegistration } from './sync-status-revision.js';
import { CHARACTERS_HOME_STORE } from '@molis-ai/molis-work-module-characters';
import { join } from 'node:path';
import { PLATFORM_SYNC_COLLECTIONS } from "./platform-sync-catalog.js";
import type { AggregateReplicaContext } from '@molis-ai/molis-work-storage';
import { createSyncConflictState, createSyncJsonContent } from '@molis-ai/molis-work-plugin-sdk';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';
import type { SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { builtinSyncBindings } from './builtin-sync.js';
import { availableProjectPluginIds } from './plugin-registry.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import { personalDocumentOptions } from './personal-document-options.js';
import { homeStores } from './home-stores.js';
import { projectSyncMap } from './project-sync-catalog.js';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';

export function createPersonalPluginRegistrations(home:string,spaceId:string,userId:string,check:()=>void,withCatalog:LocalWebCatalogRunner,hasArtifact:AggregateReplicaContext['hasArtifact'],hasReference:AggregateReplicaContext['hasReference']):SyncRegistration[]{
  const space=ensureStorageSpace(home);if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
  return builtinSyncBindings().flatMap<SyncRegistration>(({entry,collection,binding:sync,selection,dependencies})=>{
    if(sync.scope==='project-database'||sync.scope==='project-library'||sync.scope==='project-sections'||sync.scope==='project-fixed-versions')return [];
    if(sync.scope==='home-document'){
      // The document sits in the plugin's own folder, `plugin-files/<plugin_uuid>/`; the folder is made on the first borrow, never by listing.
      let context: NonNullable<ReturnType<typeof personalDocumentOptions>> | undefined;
      const documentContext = () => {
        if (context) return context;
        const declaration = entry.manifest.owner_files;
        if (!declaration?.entries.some(file => file.kind === 'file' && file.name === sync.path)) throw new Error('SYNC_DOCUMENT_OWNER_MISMATCH');
        const options = personalDocumentOptions(home, entry.manifest.plugin_uuid, sync.path, check, { declaration, read: check, write: check });
        if (!options || options.spaceId !== spaceId) throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
        return context = options;
      };
      let replica: ReturnType<typeof sync.open> | undefined;
      const registration: SyncRegistration & { settingsRevision(): string | null } = {
        locate: sync.locate, selection, dependencies, title: collection.title, content: sync.content?.({ spaceId, authorize: check }),
        async refresh() { check(); }, async prepare() { check(); },
        settingsRevision() { check(); return replica?.statusRevision?.() ?? null; },
        withReplica(run) { check(); if (!replica) { const opened = documentContext(); replica = sync.open(opened.root, opened); } check(); return run(replica); },
      };
      return sync.statusScope === 'document'
        ? versionedSyncRegistration(registration, () => documentContext().storage.revision(), () => documentContext().authorize())
        : registration;
    }
    const ownerStore=sync.scope==='home-store'?homeStores().get(sync.path):undefined;
    if(sync.scope==='home-store'&&(!ownerStore?.replication||ownerStore.owner!==sync.owner))throw new Error('同步存储主人未注册');
    const resolved=sync.scope==='home-store'?{...sync,scope:'home' as const,open:ownerStore!.replication!}:sync;
    const binding={id:entry.project_plugin_id,manifest:entry.manifest,...resolved};
    const borrow = syncOwnerConnection<ReturnType<typeof binding.open>>();
    let projects=new Map<string,{title:string;enabled:boolean}>();
    return {
      title:collection.title, content: binding.content?.({spaceId,authorize:check}),
      selection,dependencies,locate:binding.locate,
      async refresh(){check();if(binding.scope==='home')return;projects=await withCatalog({homeDirectory:home},c=>new Map(c.listPartitions().map(p=>[p.project_id,{title:p.display_name,enabled:binding.scope==='home-with-projects'||availableProjectPluginIds(c.listProjectPlugins(p.project_id)).has(binding.id)}])));check();},
      withReplica(run){check();const {db:store, release}=borrow(home,()=>binding.open(home,userId));try{return run(store.replica({spaceId,authorize:check,conflictState:createSyncConflictState,hasArtifact,hasReference,canUploadProject:id=>projects.get(id)?.enabled===true,project(id){const p=projects.get(id);if(!p||!p.enabled)throw new Error('同步项目不存在或插件已停用');return {title:p.title};}}));}finally{release();}},
      async prepare(event){
        check();if(binding.scope==='home'||event.value===null)return;
        if(binding.scope==='home-with-projects'){
          const e=event.value as {spaceId?:unknown;project?:{id?:unknown;title?:unknown}|null};
          const key:unknown=JSON.parse(event.key),p=e?.project,prefix=binding.keyPrefix??binding.id;
          if(e.spaceId!==spaceId||!Array.isArray(key)||key.length!==2||key[0]!==prefix||typeof key[1]!=='string'||!key[1])throw new Error('SYNC_INVALID_KEY');
          if(p===null)return;
          if(!p||typeof p.id!=='string'||!p.id||p.id.length>80||typeof p.title!=='string'||!p.title.trim()||p.title.length>120)throw new Error('SYNC_INVALID_PROJECT');
          await withCatalog({homeDirectory:home},async c=>{check();if(!c.listPartitions().some(row=>row.project_id===p.id))await c.ensureSyncedProject({project_id:p.id as string,display_name:p.title as string,actor_id:userId},check);check();});projects.set(p.id,{title:p.title,enabled:true});check();return;
        }
        const e=event.value as {spaceId?:unknown;project?:{id?:unknown;title?:unknown}};
        const key:unknown=JSON.parse(event.key),p=e?.project;
        if((e?.spaceId!==undefined&&e.spaceId!==spaceId)||!p||typeof p.id!=='string'||!p.id||p.id.length>80||typeof p.title!=='string'||p.title.length>120||!Array.isArray(key)||key[0]!==p.id)throw new Error('SYNC_INVALID_PROJECT');
        await withCatalog({homeDirectory:home},async c=>{check();if(c.listPartitions().some(row=>row.project_id===p.id))return;const project=await c.ensureSyncedProject({project_id:p.id as string,display_name:p.title as string,actor_id:userId},check);check();c.addProjectPlugin({project_id:project.project_id,plugin_id:binding.id,actor_id:userId});});check();
      },
    };
  });
}

/** Characters keeps the existing consent identity while scoping project roles through the current catalog. */
export function createPersonalCharacterRegistration(home:string,spaceId:string,userId:string,check:()=>void,withCatalog:LocalWebCatalogRunner,readCatalog?:SyncCatalogReader):SyncRegistration {
  const space=ensureStorageSpace(home);
  if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
  const declaration=PLATFORM_SYNC_COLLECTIONS.find(row=>row.owner==='characters')!;
  const store=homeStores().get('characters');
  if(store?.owner!=='modules/characters'||!store.replication)throw new Error('同步存储主人未注册');
  const borrow = syncOwnerConnection<ReturnType<NonNullable<typeof store.replication>>>();
  let refreshed:ReturnType<typeof projectSyncMap>=new Map();
  const projects=()=>readCatalog?readCatalog(projectSyncMap):refreshed;
  const activeProject=(id:string)=>{
    check();
    const project=projects().get(id);
    return project&&!project.recycled?project:undefined;
  };
  return versionedSyncRegistration({selection:declaration.selection,dependencies:[],title:declaration.title,restoreTier:'reference-owner',
    content:createSyncJsonContent({spaceId,authorize:check}),locate:()=>'/settings/characters/',
    async refresh(){check();refreshed=await withCatalog({homeDirectory:home},projectSyncMap);check();},
    async prepare(){check();},
    withReplica(run){
      check();
      const {db:opened,release}=borrow(home,()=>store.replication!(home,userId));
      try{return run(opened.replica({spaceId,authorize:check,conflictState:createSyncConflictState,canUploadProject:id=>!!activeProject(id),
        project(id){
          const current=projects().get(id);
          if(!current)throw new Error('角色项目当前不可用');
          return {title:current.display_name};
        },hasArtifact:()=>false}));
      }finally{release();}
    }
  }, () => { check(); return JSON.stringify(databaseStamp(join(home, CHARACTERS_HOME_STORE.path, CHARACTERS_HOME_STORE.library.file))); }, check);
}
