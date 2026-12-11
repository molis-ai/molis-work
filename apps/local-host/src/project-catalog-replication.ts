import { syncOwnerConnection } from './sync-owner-connections.js';
import { projectReplicationOwner,projectPluginRequirements } from '@molis-ai/molis-work-module-projects';
import { LocalSqliteStorage,ensureStorageSpace,readDatabaseSpace,initializeReplica,createSqliteReplica,hasReplicaBodies,inspectCatalogFile,type SqliteReplica } from '@molis-ai/molis-work-storage';
import type { SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {createSyncConflictState} from '@molis-ai/molis-work-plugin-sdk';
import {join} from 'node:path';
import {assertCurrentCatalog,assertOwnedCatalog,assertCatalogMetadata} from './catalog-schema.js';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';
import {projectCatalogJournal as journal} from './project-catalog-replication-schema.js';
import {homeProjectPlugins} from './project-plugin-registry.js';

/** Refuse old/foreign stores read-only before a writer can change journal_mode or create sidecars. */
export function preflightProjectCatalog(databasePath:string){
  assertCatalogMetadata(inspectCatalogFile(databasePath),databasePath);
}
function open(home:string,authorize:()=>void){
  authorize();const path=join(home,'projects','catalog.db');preflightProjectCatalog(path);authorize();
  const store=new LocalSqliteStorage(path,{fileMustExist:true});
  try{
    const space=ensureStorageSpace(home),bound=readDatabaseSpace(store.db);
    if(space.kind==='local'||bound?.spaceId!==space.spaceId||bound.kind!==space.kind||bound.ownerUserId!==space.ownerUserId||bound.teamId!==space.teamId)throw new Error('项目资料库不属于当前个人空间');
    assertOwnedCatalog(store,path);assertCurrentCatalog(store,path);initializeReplica(journal(store.db),false);
    return {store,space,close: () => store.close()};
  }catch(error){store.close();throw error;}
}
const borrow = syncOwnerConnection<ReturnType<typeof open>>();
export type SyncedProjectCatalogChange = (projectId: string, before: readonly string[], after: readonly string[], membershipChanged: boolean) => void;
export function withProjectCatalogReplica<T>(home:string,authorize:()=>void,protection:SyncLocalProtection,run:(replica:SqliteReplica)=>T,
  authorizeLifecycle?:(key:string,recycled:boolean)=>void,catalogChanged?:SyncedProjectCatalogChange):T{
  authorize();
  const {db:{store,space},release}=borrow(home,()=>open(home,authorize),join(home,'projects','catalog.db'));
  try {
    const owner = projectReplicationOwner(store.db, {
      spaceId: space.spaceId, authorize, authorizeLifecycle, excludedProjectIds: [PERSONAL_SPACE_PROJECT_ID],
      ...(space.kind === 'team' ? { teamPluginAvailable: homeProjectPlugins(home).has } : {}),
    });
    const beforeApply = new Map<string, {membership:readonly string[]; value:string}>();
    const apply = (key: string, value: unknown) => {
      if (space.kind === 'team' && catalogChanged && !beforeApply.has(key)) {
        beforeApply.set(key, {membership:owner.readMembership(key), value:JSON.stringify(owner.read(key))});
      }
      owner.apply(key, value);
    };
    const result = run(createSqliteReplica(journal(store.db), { ...owner, apply, protection, conflictState: createSyncConflictState }));
    // Receive can roll back an attempted apply and record a conflict. Publish only the committed difference.
    for (const [id, before] of beforeApply) {
      const after = owner.readMembership(id);
      const membershipChanged=before.membership.length!==after.length||before.membership.some((plugin,i)=>plugin!==after[i]);
      if(membershipChanged||before.value!==JSON.stringify(owner.read(id)))catalogChanged?.(id,before.membership,after,membershipChanged);
    }
    return result;
  } finally { release(); }
}
export function projectCatalogHasProtectedData(home:string):boolean{
  const path=join(home,'projects','catalog.db');preflightProjectCatalog(path);
  const store=new LocalSqliteStorage(path,{readonly:true});try{return hasReplicaBodies(journal(store.db));}finally{store.close();}
}
export {projectPluginRequirements};
