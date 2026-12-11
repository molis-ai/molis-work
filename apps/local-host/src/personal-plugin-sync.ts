import { syncOwnerConnection } from './sync-owner-connections.js';
import { databaseStamp, versionedSyncRegistration } from './sync-status-revision.js';
import { createCharactersReplicationBinding } from '@molis-ai/molis-work-module-characters';
import { PLATFORM_SYNC_COLLECTIONS } from "./platform-sync-catalog.js";
import { createSyncConflictState, createSyncJsonContent } from '@molis-ai/molis-work-plugin-sdk';
import { ensureStorageSpace, homeSqlitePath } from '@molis-ai/molis-work-storage';
import type { SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { builtinSyncBindings } from './builtin-sync.js';
import { personalDocumentOptions } from './personal-document-options.js';

/** The platform's own Home documents (Shelf's copies). Partition content never binds here, so nothing here creates a partition or enables a plugin. */
export function createPersonalPluginRegistrations(home:string,spaceId:string,userId:string,check:()=>void):SyncRegistration[]{
  const space=ensureStorageSpace(home);if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
  return builtinSyncBindings().map<SyncRegistration>(({entry,collection,binding:sync,selection,dependencies})=>{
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
  });
}

/** Characters is a platform service after main's migration; its personal draft store keeps the existing consent identity. */
export function createPersonalCharacterRegistration(home:string,spaceId:string,userId:string,check:()=>void):SyncRegistration {
  const space=ensureStorageSpace(home);
  if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
  const declaration=PLATFORM_SYNC_COLLECTIONS.find(row=>row.owner==='characters')!;
  const borrow = syncOwnerConnection<ReturnType<typeof createCharactersReplicationBinding>>();
  return versionedSyncRegistration({selection:declaration.selection,dependencies:[],title:declaration.title,
    content:createSyncJsonContent({spaceId,authorize:check}),locate:()=>'/settings/characters/',
    async refresh(){check();},async prepare(){check();},
    withReplica(run){check();const {db:opened,release}=borrow(home,()=>createCharactersReplicationBinding(home,userId));try{return run(opened.replica({spaceId,authorize:check,conflictState:createSyncConflictState,canUploadProject:()=>false,project(){throw new Error('角色草稿不属于项目');},hasArtifact:()=>false}));}finally{release();}}
  }, () => { check(); return JSON.stringify(databaseStamp(homeSqlitePath(home, 'home'))); }, check);
}
