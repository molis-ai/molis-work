import {t as uiText} from '@molis-ai/molis-work-plugin-sdk/ui';
import {catalogSyncLifecycle,type CatalogSyncLifecycle} from './catalog-sync-lifecycle.js';
import {modulesProjectsContract} from '@molis-ai/molis-work-contracts/modules/projects';
import {partitionDatabasePath,validatePortableProject,validateProjectSyncKey} from '@molis-ai/molis-work-module-projects';
import {partitionHasPendingPluginSync,ensureStorageSpace,createLocalPayloadProtection,createLazyFileSecretStore,sqliteErrorName,type SqliteReplica} from '@molis-ai/molis-work-storage';
import {createSyncJsonContent} from '@molis-ai/molis-work-plugin-sdk';
import {syncNamespace,hasProtectedSyncPayloads,type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import {withProjectCatalogReplica,projectCatalogHasProtectedData,type SyncedProjectCatalogChange} from './project-catalog-replication.js';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';

const projectCatalogSelection = (publisherId: string) => ({
  plugin_id: modulesProjectsContract.contractId, publisher_id: publisherId,
  publisher_signature: 'official-project-catalog-binding', collection_id: 'projects', schema_version: 1,
});
export const TEAM_PROJECT_CATALOG_NAMESPACE = syncNamespace(projectCatalogSelection('molis'));

/** Project facts are owned by Projects, not by Goals or a synthetic plugin. No discovery or network side effects. */
export function createPersonalCatalogRegistration(home:string,spaceId:string,userId:string,authorize:()=>void,withCatalog:LocalWebCatalogRunner,publisherId:string,lifecycle?:CatalogSyncLifecycle,
  catalogChanged?:SyncedProjectCatalogChange):SyncRegistration {
  authorize();const space=ensureStorageSpace(home);
  if(space.kind==='local'||space.spaceId!==spaceId||space.kind==='personal'&&space.ownerUserId!==userId)throw new Error('项目资料不属于当前个人空间');
  const selection=projectCatalogSelection(publisherId);
  const namespace=syncNamespace(selection),options={spaceId,authorize,excludedProjectIds:[PERSONAL_SPACE_PROJECT_ID]};let available=true;
  const protection=createLocalPayloadProtection({secrets:createLazyFileSecretStore(home),keyRef:'system:sync:project-catalog:payload:v1',scope:JSON.stringify([spaceId,namespace]),authorize,
    hasProtectedData:()=>projectCatalogHasProtectedData(home)||hasProtectedSyncPayloads(home,namespace)});
  const admission=catalogSyncLifecycle(home,authorize,withCatalog,run=>withProjectCatalogReplica(home,authorize,protection,run),lifecycle);
  const withReplica=<T>(run:(replica:SqliteReplica)=>T)=>{
    authorize();if(!available)throw new Error('项目资料库暂不可用，原件已保留');
    return withProjectCatalogReplica(home,authorize,protection,run,admission.authorizeLifecycle,catalogChanged);
  };
  const reconcileRejectedUpload:SyncRegistration['reconcileRejectedUpload']=space.kind!=='team'?undefined:async(key,operationId,current,check)=>{
    check();validateProjectSyncKey(key,options);
    if(current&&current.value!==null)validatePortableProject(key,current.value,options);
    return admission.withMutation({kind:'reject-upload',key,operationId,current},()=>{
      check();return withReplica(replica=>replica.reconcileRejectedUpload(key,operationId,current));
    });
  };
  return {withMutation:admission.withMutation,selection,locate:key=>'/projects/'+encodeURIComponent(key)+'/settings/general',title:'项目资料与插件清单',available:()=>available,protection,content:createSyncJsonContent({spaceId,authorize}),withReplica,reconcileRejectedUpload,
    ...(space.kind==='team'?{nextConflictedUpload:(excludeKeys:readonly string[])=>withReplica(replica=>replica.nextConflictedUpload(excludeKeys))}:{}),
    async reconcilePurges(read,check){
      if(!lifecycle)return;
      check();
      const keys=await withCatalog({homeDirectory:home},catalog=>catalog.recycle.list()
        .map(p=>p.project_id).filter(key=>key!==PERSONAL_SPACE_PROJECT_ID&&!catalog.recycle.isStagedCopy(key)));
      check();
      const held:string[]=[];
      for(let offset=0;offset<keys.length;offset+=20){
        const proofs=await read(keys.slice(offset,offset+20));
        for(const proof of proofs){
          check();
          const assertSettled=(key:string)=>{
            check();
            withProjectCatalogReplica(home,authorize,protection,r=>{
              if(key!==proof.key||r.headRevision(key)!==proof.revision||r.inspectCurrent?.(key)!==null
                ||r.hasProjectChanges?.(key)!==false)throw new Error('Unsettled catalog head');
            });
            lifecycle.assertChildrenSettled(key);
            if(partitionHasPendingPluginSync(home,partitionDatabasePath(home,key),spaceId))throw new Error('Unsettled partition');
          };
          try{
            validateProjectSyncKey(proof.key,options);
            const result=await lifecycle.service.finalizeExpiredPersonalProject(home,{
              project_id:proof.key,actor_id:userId,idempotency_key:'cloud-purge-'+proof.revision+'-'+proof.key,
              server_purged_at:proof.server_purged_at,
            },{authorize:check,assertChildrenSettled:assertSettled,refreshChildren:lifecycle.refreshChildren});
            if(result.deletion.cleanup_state!=='complete')held.push(proof.key);
          }catch{check();held.push(proof.key);}
        }
      }
      if(held.length)throw new Error(uiText.text('workbench.settings-sync.purge-held',{count:held.length}));
    },
    async refresh(){authorize();try{await withCatalog({homeDirectory:home},()=>{});withProjectCatalogReplica(home,authorize,protection,()=>{});available=true;}catch(error){authorize();const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;const name=sqliteErrorName(error);if(name==='SQLITE_BUSY'||name==='SQLITE_LOCKED'||code==='storage.catalog_probe_busy')throw error;available=false;}},
    async prepare(event,receiveOptions){validateProjectSyncKey(event.key,options);if(event.value===null)return;const value=validatePortableProject(event.key,event.value,options);if(withProjectCatalogReplica(home,authorize,protection,r=>r.inspectReceive(event,receiveOptions))!=='apply')return;await withCatalog({homeDirectory:home},async catalog=>{authorize();if(catalog.recycle.isRecycled(event.key)){try{catalog.recycle.inspect(event.key);return;}catch(error){if(!error||typeof error!=='object'||!('code' in error)||error.code!=='catalog.recycle_missing')throw error;}}if(catalog.listPartitions().some(p=>p.project_id===event.key))return;const input={project_id:event.key,display_name:value.project.title,actor_id:userId};if(catalog.recycle.isRecycled(event.key))await catalog.prepareSyncedProjectRestore(input,authorize,space.kind==='team'?space.spaceId:undefined);else await catalog.ensureSyncedProject(input,authorize,space.kind==='team'?space.spaceId:undefined);authorize();});authorize();},
  };
}
