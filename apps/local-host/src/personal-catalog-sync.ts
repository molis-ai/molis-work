import {ActionError} from '@molis-ai/molis-work-contracts/platform/actions';
import {catalogSyncLifecycle,type CatalogSyncLifecycle} from './catalog-sync-lifecycle.js';
import {assertProjectSyncChildren} from './project-sync-children.js';
import {validatePortableProject,validateProjectSyncKey} from '@molis-ai/molis-work-module-projects';
import {ensureStorageSpace,createLocalPayloadProtection,createLazyFileSecretStore,sqliteErrorName} from '@molis-ai/molis-work-storage';
import type {SqliteReplica} from '@molis-ai/molis-work-sync-journal';
import {createSyncJsonContent} from '@molis-ai/molis-work-plugin-sdk';
import {syncNamespace,hasProtectedSyncPayloads,type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import {withProjectCatalogReplica,projectCatalogHasProtectedData} from './project-catalog-replication.js';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';
import {projectCatalogSyncSelection} from './platform-sync-catalog.js';
import {catalogErrors} from './project-catalog-contract.js';
import {projectCatalogTitle} from './personal-sync-words.js';
import { existingPartitionPluginHost } from './partition-plugin-hosts.js';
import {partitionMembersMoved} from './project-workspace-actions.js';
import {pluginPagesFor} from './plugin-page-authority.js';
import {hostLog} from '@molis-ai/molis-work-host-base';
import type {LocalWebCatalogRunner} from './web-project-settings.js';

/** Project facts are owned by Projects, not by Goals or a synthetic plugin. No discovery or network side effects. */
export function createPersonalCatalogRegistration(home:string,spaceId:string,userId:string,authorize:()=>void,withCatalog:LocalWebCatalogRunner,lifecycle?:CatalogSyncLifecycle):SyncRegistration {
  authorize();const space=ensureStorageSpace(home);
  if(space.kind==='local'||space.spaceId!==spaceId||space.kind==='personal'&&space.ownerUserId!==userId)throw new ActionError('catalog.sync_project_scope','Project catalog sync space mismatch', { kind:'forbidden', text_key: 'common.error.forbidden' });
  const selection=projectCatalogSyncSelection;
  const team=space.kind==='team';
  const namespace=syncNamespace(selection),options={spaceId,authorize,excludedProjectIds:[PERSONAL_SPACE_PROJECT_ID],team};let available=true;
  const protection=createLocalPayloadProtection({secrets:createLazyFileSecretStore(home),keyRef:'system:sync:project-catalog:payload:v1',scope:JSON.stringify([spaceId,namespace]),authorize,
    hasProtectedData:()=>projectCatalogHasProtectedData(home)||hasProtectedSyncPayloads(home,namespace)});
  const admission=catalogSyncLifecycle(home,authorize,withCatalog,run=>withProjectCatalogReplica(home,authorize,protection,run),lifecycle);
  const followCatalog=async(projectId:string,before:readonly string[],after:readonly string[])=>{
    authorize();
    if(before.length!==after.length||before.some((plugin,index)=>plugin!==after[index])){
      await withCatalog({homeDirectory:home},catalog=>{authorize();catalog.noteSyncedPluginMembership();});
      authorize();partitionMembersMoved(home,projectId,before,after);
      pluginPagesFor(home).events.directory(projectId);
      await existingPartitionPluginHost(home)?.refresh(projectId);
    }else pluginPagesFor(home).events.directory(projectId);
  };
  const withReplica=<T>(run:(replica:SqliteReplica)=>T)=>{
    authorize();if(!available)throw catalogErrors.sync_catalog_unavailable('Project catalog sync unavailable', { key: 'workbench.sync-error.catalog-unavailable' });
    return withProjectCatalogReplica(home,authorize,protection,run,admission.authorizeLifecycle,team?(id,before,after)=>{
      void followCatalog(id,before,after).catch(error=>hostLog.warn('projects','team_catalog_refresh_failed',error,{project_id:id}));
    }:undefined);
  };
  const teamSpaceId=team?space.spaceId:undefined;
  const teamPolicy:Pick<SyncRegistration,'nextConflictedUpload'|'reconcileRejectedUpload'>=teamSpaceId?{
    nextConflictedUpload:excludeKeys=>withReplica(replica=>replica.nextConflictedUpload(excludeKeys)),
    async reconcileRejectedUpload(key,operationId,current,check){
      check();validateProjectSyncKey(key,options);
      if(current&&current.value!==null)validatePortableProject(key,current.value,options);
      return admission.withMutation({kind:'reject-upload',key,operationId,current},()=>{
        check();return withReplica(replica=>replica.reconcileRejectedUpload(key,operationId,current));
      });
    },
  }:{};
  return {withMutation:admission.withMutation,selection,locate:key=>'/projects/'+encodeURIComponent(key)+'/settings/general',title:projectCatalogTitle(),available:()=>available,protection,withReplica,
    ...(teamSpaceId?teamPolicy:{content:createSyncJsonContent({spaceId,authorize})}),
    async refresh(){authorize();try{await withCatalog({homeDirectory:home},()=>{});withProjectCatalogReplica(home,authorize,protection,()=>{});available=true;}catch(error){authorize();const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;const name=sqliteErrorName(error);if(name==='SQLITE_BUSY'||name==='SQLITE_LOCKED'||code==='storage.catalog_probe_busy')throw error;available=false;}},
    async prepare(event,receiveOptions){validateProjectSyncKey(event.key,options);if(event.value===null)return;const value=validatePortableProject(event.key,event.value,options);if(withProjectCatalogReplica(home,authorize,protection,r=>r.inspectReceive(event,receiveOptions))!=='apply')return;await withCatalog({homeDirectory:home},async catalog=>{authorize();if(catalog.recycle.isRecycled(event.key)){try{catalog.recycle.inspect(event.key);return;}catch(error){if(!error||typeof error!=='object'||!('code' in error)||error.code!=='catalog.recycle_missing')throw error;}}if(catalog.listPartitions().some(p=>p.project_id===event.key))return;const input={project_id:event.key,display_name:value.project.title,actor_id:userId};if(catalog.recycle.isRecycled(event.key))await catalog.prepareSyncedProjectRestore(input,authorize,teamSpaceId);else await catalog.ensureSyncedProject(input,authorize,teamSpaceId);authorize();});authorize();},
    async pendingPurgeKeys(){
      authorize();
      return withCatalog({homeDirectory:home},catalog=>{
        authorize();
        return catalog.recycle.list()
          .filter(row=>!catalog.recycle.isStagedCopy(row.project_id))
          .map(row=>row.project_id);
      });
    },
    async finalizePurged(event,serverPurgedAt,check){
      check();
      validateProjectSyncKey(event.key,options);
      if(event.value!==null||!Number.isSafeInteger(serverPurgedAt)||serverPurgedAt<=0){
        throw catalogErrors.project_storage_invalid('Missing remote purge receipt', { key: 'workbench.personal.error.purge-unconfirmed' });
      }
      const projectId=event.key;
      const idempotencyKey=`sync-purge:${spaceId}:${projectId}:${event.revision}:${serverPurgedAt}`;
      const currentHead=withReplica(replica=>replica.head(projectId));
      if(event.revision<currentHead){
        throw catalogErrors.project_storage_invalid('Stale remote purge revision', { key: 'workbench.personal.error.purge-unconfirmed' });
      }
      const state=await withCatalog({homeDirectory:home},catalog=>{
        check();
        const existing=catalog.findProjectDeletion(userId,idempotencyKey);
        if(existing)return 'replay' as const;
        if(!catalog.recycle.isRecycled(projectId)||catalog.recycle.isStagedCopy(projectId))return 'skip' as const;
        try{
          catalog.recycle.inspect(projectId);
          return 'finalize' as const;
        }catch(error){
          if(error&&typeof error==='object'&&'code' in error&&error.code==='catalog.recycle_missing')return 'skip' as const;
          throw error;
        }
      });
      check();
      if(state==='skip')return false;
      if(!lifecycle)throw catalogErrors.project_storage_invalid('Project lifecycle service missing', { key: 'workbench.personal.error.purge-unconfirmed' });
      const catalogOwner:SyncRegistration={selection,title:projectCatalogTitle(),available:()=>available,refresh:async()=>{},prepare:async()=>{},withReplica};
      const result=await lifecycle.service.finalizeExpiredPersonalProject(
        home,
        {project_id:projectId,actor_id:userId,idempotency_key:idempotencyKey,server_purged_at:serverPurgedAt},
        {
          authorize:check,
          refreshChildren:lifecycle.refreshChildren,
          assertChildrenSettled:targetProjectId=>{
            check();
            assertProjectSyncChildren([catalogOwner],targetProjectId,check);
            lifecycle.assertChildrenSettled(targetProjectId);
          },
        },
      );
      check();
      return !result.replayed;
    },
  };
}
