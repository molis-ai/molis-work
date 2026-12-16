import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from '@molis-ai/molis-work-contracts/platform/plugin-identity';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import type { SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { isPathInsideRoot, readDatabaseSpace, readSqliteStore, readStorageSpace } from '@molis-ai/molis-work-storage';
import { hasUnsettledReplicaJournals, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { catalogErrors } from './project-catalog-contract.js';
const errors=defineErrorCodes('host',{sync_project_unsettled:'unavailable'});
const LIBRARY_SIDECARS = ['', '-wal', '-shm', '-journal'] as const;

/** All registered owners participate, including disabled uploads. Unknown scope must never mean clean. */
export function assertProjectSyncChildren(children:readonly SyncRegistration[],projectId:string,check:()=>void):void {
 check();for(const child of children){
  check();if(child.available?.()===false)throw catalogErrors.project_storage_invalid('项目内容暂不可检查，原件已保留');
  const dirty=child.withReplica(replica=>{
   if(!replica.hasProjectChanges)throw catalogErrors.project_storage_invalid('项目内容归属检查尚未接入，原件已保留');
   return replica.hasProjectChanges(projectId);
  });
  if(dirty)throw errors.sync_project_unsettled('项目仍有未同步内容或冲突，原件已保留',undefined, {sync_waiting:true});
 }check();
}

/**
 * Passive read-only verification of every plugin library under `<partition>/libraries/<plugin_uuid>.db`,
 * covering recycled partitions and unselected collections without waking plugins or creating sidecars.
 */
export function assertPartitionPluginSyncSettled(home: string, projectId: string, check: () => void): void {
 check();
 const realHome = realpathSync(home);
 const root = partitionRoot(realHome, projectId);
 const rootStat = lstatSync(root, { throwIfNoEntry: false });
 if (!rootStat) return;
 if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || realpathSync(root) !== root || !isPathInsideRoot(realHome, root)) {
  throw catalogErrors.project_storage_invalid('项目目录无效，原件已保留');
 }
 const librariesDir = join(root, PLUGIN_LIBRARIES_DIRECTORY);
 const dirStat = lstatSync(librariesDir, { throwIfNoEntry: false });
 if (!dirStat) return;
 if (dirStat.isSymbolicLink() || !dirStat.isDirectory() || realpathSync(librariesDir) !== librariesDir) {
  throw catalogErrors.project_storage_invalid('项目插件库目录无效，原件已保留');
 }
 const expectedSpace = readStorageSpace(realHome);
 for (const entry of readdirSync(librariesDir, { withFileTypes: true })) {
  check();
  if (!entry.name.endsWith('.db')) continue;
  const pluginUuid = entry.name.slice(0, -3);
  if (!isPluginUuid(pluginUuid)) continue;
  const file = join(librariesDir, entry.name);
  for (const suffix of LIBRARY_SIDECARS) {
   const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
   if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    throw catalogErrors.project_storage_invalid('项目插件库文件无效，原件已保留');
   }
  }
  if (!lstatSync(file, { throwIfNoEntry: false })) continue;
  const unsettled = readSqliteStore(file, db => {
   if (expectedSpace) {
    const stored = readDatabaseSpace(db);
    if (stored && JSON.stringify(stored) !== JSON.stringify(expectedSpace)) {
     throw catalogErrors.project_storage_invalid('项目插件库空间不匹配，原件已保留');
    }
   }
   return hasUnsettledReplicaJournals(db as unknown as ReplicaDatabase);
  });
  if (unsettled) throw errors.sync_project_unsettled('项目仍有未同步内容或冲突，原件已保留', undefined, { sync_waiting: true });
 }
 check();
}
