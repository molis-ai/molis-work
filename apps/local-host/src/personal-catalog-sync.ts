import {ActionError} from '@molis-ai/molis-work-contracts/platform/actions';
import {catalogSyncLifecycle,type CatalogSyncLifecycle} from './catalog-sync-lifecycle.js';
import {validatePortableProject,validateProjectSyncKey} from '@molis-ai/molis-work-module-projects';
import {ensureStorageSpace,createLocalPayloadProtection,createLazyFileSecretStore,sqliteErrorName} from '@molis-ai/molis-work-storage';
import {createSyncJsonContent} from '@molis-ai/molis-work-plugin-sdk';
import {syncNamespace,hasProtectedSyncPayloads,type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import {withProjectCatalogReplica,projectCatalogHasProtectedData} from './project-catalog-replication.js';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';
import {projectCatalogSyncSelection} from './platform-sync-catalog.js';
import {catalogErrors} from './project-catalog-contract.js';
import {projectCatalogTitle} from './personal-sync-words.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';

/** Project facts are owned by Projects, not by Goals or a synthetic plugin. No discovery or network side effects. */
export function createPersonalCatalogRegistration(home:string,spaceId:string,userId:string,authorize:()=>void,withCatalog:LocalWebCatalogRunner,lifecycle?:CatalogSyncLifecycle):SyncRegistration {
  authorize();const space=ensureStorageSpace(home);
  if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new ActionError('catalog.sync_project_scope','catalog.sync_project_scope',{kind:'forbidden'});
  const selection=projectCatalogSyncSelection;
  const namespace=syncNamespace(selection),options={spaceId,authorize,excludedProjectIds:[PERSONAL_SPACE_PROJECT_ID]};let available=true;
  const protection=createLocalPayloadProtection({secrets:createLazyFileSecretStore(home),keyRef:'system:sync:project-catalog:payload:v1',scope:JSON.stringify([spaceId,namespace]),authorize,
    hasProtectedData:()=>projectCatalogHasProtectedData(home)||hasProtectedSyncPayloads(home,namespace)});
  const admission=catalogSyncLifecycle(home,authorize,withCatalog,run=>withProjectCatalogReplica(home,authorize,protection,run),lifecycle);
  return {withMutation:admission.withMutation,selection,locate:key=>'/projects/'+encodeURIComponent(key)+'/settings/general',title:projectCatalogTitle(),available:()=>available,protection,content:createSyncJsonContent({spaceId,authorize}),
    async refresh(){authorize();try{await withCatalog({homeDirectory:home},()=>{});withProjectCatalogReplica(home,authorize,protection,()=>{});available=true;}catch(error){authorize();const code=error&&typeof error==='object'&&'code' in error?error.code:undefined;const name=sqliteErrorName(error);if(name==='SQLITE_BUSY'||name==='SQLITE_LOCKED'||code==='storage.catalog_probe_busy')throw error;available=false;}},
    withReplica(run){authorize();if(!available)throw catalogErrors.sync_catalog_unavailable('catalog.sync_catalog_unavailable');return withProjectCatalogReplica(home,authorize,protection,run,admission.authorizeLifecycle);},
    async prepare(event,receiveOptions){validateProjectSyncKey(event.key,options);if(event.value===null)return;const value=validatePortableProject(event.key,event.value,options);if(withProjectCatalogReplica(home,authorize,protection,r=>r.inspectReceive(event,receiveOptions))!=='apply')return;await withCatalog({homeDirectory:home},async catalog=>{authorize();if(catalog.recycle.isRecycled(event.key)){try{catalog.recycle.inspect(event.key);return;}catch(error){if(!error||typeof error!=='object'||!('code' in error)||error.code!=='catalog.recycle_missing')throw error;}}if(catalog.listPartitions().some(p=>p.project_id===event.key))return;const input={project_id:event.key,display_name:value.project.title,actor_id:userId};if(catalog.recycle.isRecycled(event.key))await catalog.prepareSyncedProjectRestore(input,authorize);else await catalog.ensureSyncedProject(input,authorize);authorize();});authorize();},
  };
}
