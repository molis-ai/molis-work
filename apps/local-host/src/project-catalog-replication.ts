import { syncOwnerConnection } from './sync-owner-connections.js';
import { projectReplicationOwner,projectPluginRequirements,partitionEnablementOwner } from '@molis-ai/molis-work-module-projects';
import { LocalSqliteStorage, ensureStorageSpace, readDatabaseSpace, inspectCatalogFile } from '@molis-ai/molis-work-storage';
import { initializeReplica, createSqliteReplica, type SqliteReplica } from '@molis-ai/molis-work-sync-journal';
import { hasReplicaBodies } from '@molis-ai/molis-work-sync-journal';
import type { SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {createSyncConflictState} from '@molis-ai/molis-work-plugin-sdk';
import {join} from 'node:path';
import {assertCurrentCatalog,assertOwnedCatalog,assertCatalogMetadata} from './catalog-schema.js';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';
import {projectCatalogJournal as journal,partitionEnablementJournal} from './project-catalog-replication-schema.js';

/** Refuse old/foreign stores read-only before a writer can change journal_mode or create sidecars. */
export function preflightProjectCatalog(databasePath:string){
  assertCatalogMetadata(inspectCatalogFile(databasePath),databasePath);
}
function open(home:string,authorize:()=>void){
  authorize();const path=join(home,'projects','catalog.db');preflightProjectCatalog(path);authorize();
  const store=new LocalSqliteStorage(path,{fileMustExist:true});
  try{
    const space=ensureStorageSpace(home),bound=readDatabaseSpace(store.db);
    if(space.kind==='local'||bound?.spaceId!==space.spaceId||bound.kind!==space.kind||bound.ownerUserId!==space.ownerUserId
      ||bound.teamId!==space.teamId||bound.issuer!==space.issuer||bound.applicationId!==space.applicationId)throw new Error('SPACE_OWNERSHIP_MISMATCH');
    assertOwnedCatalog(store,path);assertCurrentCatalog(store,path);initializeReplica(journal(store.db),false);
    if(space.kind==='personal')initializeReplica(partitionEnablementJournal(store.db),false);
    return {store,space,close: () => store.close()};
  }catch(error){store.close();throw error;}
}
const borrow = syncOwnerConnection<ReturnType<typeof open>>();
type CatalogChanged=(id:string,before:readonly string[],after:readonly string[])=>void;
export function withProjectCatalogReplica<T>(home:string,authorize:()=>void,protection:SyncLocalProtection,run:(replica:SqliteReplica)=>T,
  authorizeLifecycle?:(key:string,recycled:boolean)=>void,catalogChanged?:CatalogChanged):T{
  authorize();
  const {db:{store,space},release}=borrow(home,()=>open(home,authorize),join(home,'projects','catalog.db'));
  try{
    const owner=projectReplicationOwner(store.db,{spaceId:space.spaceId,authorize,authorizeLifecycle,excludedProjectIds:[PERSONAL_SPACE_PROJECT_ID],team:space.kind==='team',extrasDb:journal(store.db)});
    const before=new Map<string,{value:string;members:readonly string[]}>();
    const apply=(key:string,value:unknown)=>{
      if(space.kind==='team'&&catalogChanged&&!before.has(key))before.set(key,{value:JSON.stringify(owner.read(key)),members:owner.readTeamMembership(key)});
      owner.apply(key,value);
    };
    const result=run(createSqliteReplica(journal(store.db),{...owner,apply,protection,conflictState:createSyncConflictState}));
    for(const [key,prior] of before){
      if(prior.value!==JSON.stringify(owner.read(key)))catalogChanged?.(key,prior.members,owner.readTeamMembership(key));
    }
    return result;
  }finally{release();}
}
export function projectCatalogHasProtectedData(home:string):boolean{
  const path=join(home,'projects','catalog.db');preflightProjectCatalog(path);
  const store=new LocalSqliteStorage(path,{readonly:true});try{return hasReplicaBodies(journal(store.db));}finally{store.close();}
}
/** The person's partition enablement list (V4) on the same catalog connection; the owner aligns `partition_plugins` in the same transaction. */
export function withPartitionEnablementReplica<T>(home:string,authorize:()=>void,protection:SyncLocalProtection,actorId:string,run:(replica:SqliteReplica)=>T):T{
  authorize();
  const {db:{store,space},release}=borrow(home,()=>open(home,authorize),join(home,'projects','catalog.db'));
  try{
    if(space.kind!=='personal'||space.ownerUserId!==actorId)throw new Error('SPACE_OWNERSHIP_MISMATCH');
    return run(createSqliteReplica(partitionEnablementJournal(store.db),{...partitionEnablementOwner(store.db,{spaceId:space.spaceId,authorize,actorId,extrasDb:partitionEnablementJournal(store.db)}),protection,conflictState:createSyncConflictState}));
  }finally{release();}
}
export function partitionEnablementHasProtectedData(home:string):boolean{
  const path=join(home,'projects','catalog.db');preflightProjectCatalog(path);
  const store=new LocalSqliteStorage(path,{readonly:true});try{return hasReplicaBodies(partitionEnablementJournal(store.db));}finally{store.close();}
}
export {projectPluginRequirements};
