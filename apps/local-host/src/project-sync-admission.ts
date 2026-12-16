import {withPassiveProjectChange} from './passive-sync-execution.js';
import {catalogErrors} from './project-catalog-contract.js';
import {PERSONAL_SPACE_PROJECT_ID} from './personal-space.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';
import type {ProjectDeletionPorts} from './project-deletion-service.js';

/** No owner write precedes commit. The receiver, not admission, owns the final CAS and lifecycle transaction. */
export async function admitProjectSync<T>(withCatalog:LocalWebCatalogRunner,ports:ProjectDeletionPorts,home:string,projectId:string,recycled:boolean,check:()=>void,assertChildrenSettled:()=>void,commit:()=>T):Promise<T> {
 check();if(typeof projectId==='string'&&projectId.trim()===PERSONAL_SPACE_PROJECT_ID)throw catalogErrors.personal_space("Personal space cannot be recycled", { key: "workbench.project.error.personal-recycle" });
 return withCatalog({homeDirectory:home},async catalog=>{
  const observe=()=>{try{return catalog.recycle.inspect(projectId);}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='catalog.recycle_missing')return null;throw error;}};
  check();const observed=observe();
  const ready=()=>{
   check();
   if(!ports.isProjectBusy)throw catalogErrors.project_storage_invalid("Project activity check is unavailable", { key: "workbench.sync-error.catalog-unavailable" });
   if(observed&&ports.isProjectBusy(observed.database_path))throw catalogErrors.project_task_live("Project has running or queued tasks", { key: "workbench.project.error.live-tasks" }, {sync_waiting:true});
   if(catalog.terminalPanels.listIds(projectId).some(panelId=>ports.isPanelAlive(panelId)))throw catalogErrors.project_terminal_live("Live terminals block project sync", { key: "workbench.project.error.terminals-sync" }, {sync_waiting:true});
   assertChildrenSettled();check();
  };
  ready();
  return withPassiveProjectChange(home,projectId,async()=>{
   ready();if(recycled&&observed)await ports.releaseProject(observed.database_path);ready();
   if(observe()?.state!==observed?.state)throw catalogErrors.project_storage_invalid("Project changed during sync admission", { key: "workbench.project.error.sync-changed" });
   // No catalog transaction is held across a wait or across another connection's receive transaction.
   return commit();
  });
 });
}
