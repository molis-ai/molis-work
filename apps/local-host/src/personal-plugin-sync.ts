import { syncOwnerConnection } from './sync-owner-connections.js';
import { databaseStamp, versionedSyncRegistration } from './sync-status-revision.js';
import { createCharactersReplicationBinding } from '@molis-ai/molis-work-module-characters';
import { PLATFORM_SYNC_COLLECTIONS } from "./platform-sync-catalog.js";
import { createSyncConflictState, createSyncJsonContent } from '@molis-ai/molis-work-plugin-sdk';
import { ensureStorageSpace, homeSqlitePath } from '@molis-ai/molis-work-storage';
import type { SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
import { personalDocumentOptions } from './personal-document-options.js';

/** Static Home parts own only their fixed documents. All installed plugin libraries come from runtime discovery. */
export function personalDocumentRegistrations(home: string, spaceId: string, userId: string, check: () => void): SyncRegistration[] {
  const space = ensureStorageSpace(home);
  if (space.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== userId) throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
  return HOST_SURFACE_REGISTRATIONS.flatMap(({ manifest, syncDocuments }) => (manifest.sync?.collections ?? []).flatMap(collection => {
    if (!syncDocuments || !Object.hasOwn(syncDocuments, collection.id)) return [];
    const document = syncDocuments[collection.id]!, path = collection.owner_document, declaration = manifest.owner_files;
    if (!path || !declaration?.entries.some(file => file.kind === "file" && file.name === path)) throw new Error("SYNC_DOCUMENT_OWNER_MISMATCH");
    let opened: NonNullable<ReturnType<typeof personalDocumentOptions>> | undefined;
    const context = () => {
      check();
      if (opened) return opened;
      const value = personalDocumentOptions(home, manifest.plugin_uuid, path, check, {declaration, read: check, write: check});
      if (!value || value.spaceId !== spaceId) throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
      return opened = value;
    };
    let replica: ReturnType<typeof document.open> | undefined;
    const identity = (id: string) => ({plugin_uuid: manifest.plugin_uuid, collection_id: id});
    return [versionedSyncRegistration({
      selection: identity(collection.id), dependencies: collection.requires.map(identity), title: collection.title,
      content: document.content?.({spaceId, authorize: check}),
      async refresh() { check(); }, async prepare() { check(); },
      withReplica(run) {
        const owner = context();
        replica ??= document.open(owner.root, owner);
        check();
        return run(replica);
      },
    }, () => context().storage.revision(), () => context().authorize())];
  }));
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
