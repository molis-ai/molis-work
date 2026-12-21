import {parsePartitionEnablementKey,validatePortablePartitionEnablement} from '@molis-ai/molis-work-module-projects';
import {ensureStorageSpace,createLocalPayloadProtection,createLazyFileSecretStore,sqliteErrorName} from '@molis-ai/molis-work-storage';
import {createSyncJsonContent} from '@molis-ai/molis-work-plugin-sdk';
import {syncNamespace,hasProtectedSyncPayloads,type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import {ActionError} from '@molis-ai/molis-work-contracts/platform/actions';
import {withPartitionEnablementReplica,partitionEnablementHasProtectedData} from './project-catalog-replication.js';
import {partitionEnablementSyncSelection,projectCatalogSyncSelection} from './platform-sync-catalog.js';
import { existingPartitionPluginHost } from './partition-plugin-hosts.js';
import {hostLog} from '@molis-ai/molis-work-host-base';
import {catalogErrors} from './project-catalog-contract.js';
import {partitionEnablementTitle} from './personal-sync-words.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';

/**
 * The person's partition enablement list (V4, S-sync-enablement-own-choice), personal space included. A received record turns a
 * plugin on or off (「停用」) in a partition that is already here; it never creates a partition or installs a package. A record for
 * a partition not here yet waits for the catalog; one for a package not installed here takes effect once it is installed.
 */
export function createPersonalEnablementRegistration(home:string,spaceId:string,userId:string,authorize:()=>void,withCatalog:LocalWebCatalogRunner):SyncRegistration {
  authorize();const space=ensureStorageSpace(home);
  if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new ActionError('actions.forbidden','Plugin enablement sync space mismatch', { text_key: 'common.error.forbidden' });
  const selection=partitionEnablementSyncSelection,namespace=syncNamespace(selection),options={spaceId,authorize,actorId:userId};let available=true;
  const protection=createLocalPayloadProtection({secrets:createLazyFileSecretStore(home),keyRef:'system:sync:partition-enablement:payload:v1',scope:JSON.stringify([spaceId,namespace]),authorize,
    hasProtectedData:()=>partitionEnablementHasProtectedData(home)||hasProtectedSyncPayloads(home,namespace)});
  const withReplica=<T>(run:Parameters<SyncRegistration['withReplica']>[0])=>withPartitionEnablementReplica(home,authorize,protection,userId,run) as T;
  /**
   * What runs follows the committed record: cached membership reads start over, then the partition (or every open one) reconciles.
   * The record is already committed, so a failure here is logged and never reported as a failed receive (that would retry a done change).
   */
  const followMembership=async(partitionId?:string)=>{
    try{
      await withCatalog({homeDirectory:home},catalog=>catalog.noteSyncedPluginMembership());authorize();
      const host=existingPartitionPluginHost(home);
      if(partitionId)await host?.refresh(partitionId);else await host?.refreshOpen();
    }catch(error){hostLog.warn('plugins','partition_refresh_after_enablement_sync_failed',error);}
  };
  return {selection,title:partitionEnablementTitle(),dependencies:[projectCatalogSyncSelection],available:()=>available,protection,content:createSyncJsonContent({spaceId,authorize}),
    locate:key=>{const {partition_id}=parsePartitionEnablementKey(key,options);return '/projects/'+encodeURIComponent(partition_id)+'/settings/plugins';},
    async refresh(){authorize();try{await withCatalog({homeDirectory:home},()=>{});withPartitionEnablementReplica(home,authorize,protection,userId,()=>{});available=true;}catch(error){authorize();const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;const name=sqliteErrorName(error);if(name==='SQLITE_BUSY'||name==='SQLITE_LOCKED'||code==='storage.catalog_probe_busy')throw error;available=false;}},
    withReplica(run){authorize();if(!available)throw catalogErrors.sync_enablement_unavailable('Plugin enablement sync unavailable', { key: 'workbench.sync-error.enablement-unavailable' });return withReplica(run);},
    async prepare(event){
      const {partition_id}=parsePartitionEnablementKey(event.key,options);if(event.value===null)return;
      validatePortablePartitionEnablement(event.key,event.value,options);
      try {
        await withCatalog({homeDirectory:home},catalog=>{authorize();catalog.assertPartitionEnablementReady(partition_id);});
      } finally {
        authorize();
      }
    },
    async withMutation(scope,commit){
      authorize();const result=commit();
      await followMembership(scope.kind==='receive'?parsePartitionEnablementKey(scope.event.key,options).partition_id:undefined);
      return result;
    },
  };
}
