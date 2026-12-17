import type {SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import type { SqliteReplica } from '@molis-ai/molis-work-sync-journal';
import type {ProjectDeletionService} from './project-deletion-service.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';
import {catalogErrors} from './project-catalog-contract.js';
export interface CatalogSyncLifecycle {service:ProjectDeletionService;assertChildrenSettled(projectId:string):void;refreshChildren?():Promise<void>}
/** Capabilities exist only during the final receiver callback, never during asynchronous preparation. */
export function catalogSyncLifecycle(home:string,check:()=>void,withCatalog:LocalWebCatalogRunner,withReplica:<T>(run:(r:SqliteReplica)=>T)=>T,lifecycle?:CatalogSyncLifecycle):{authorizeLifecycle(key:string,recycled:boolean):void;withMutation:NonNullable<SyncRegistration['withMutation']>}{
 const permits=new Map<string,boolean>();
 const authorizeLifecycle=(key:string,recycled:boolean)=>{check();if(permits.get(key)!==recycled)throw catalogErrors.project_storage_invalid("Project lifecycle not authorized", { key: "workbench.sync-error.catalog-unavailable" });};
 const withMutation:NonNullable<SyncRegistration['withMutation']>=async(scope,commit)=>{
  check();const candidates=withReplica(r=>{
   if(scope.kind==='receive')return r.inspectReceive(scope.event,{retry:scope.retry})==='apply'?[{key:scope.event.key,value:scope.event.value}]:[];
   if(scope.kind==='reject-upload')return r.inspectRejectedUpload(scope.key,scope.operationId,scope.current)?[{key:scope.key,value:scope.current?.value??null}]:[];
   if(scope.kind==='resolve'){const view=r.inspectConflict?.(scope.key);if(view&&(view.revision!==scope.revision||view.state!==scope.state))throw catalogErrors.project_storage_invalid("Project conflict revision changed", { key: "common.error.sync-conflict-review" });return scope.choice==='remote'&&view?[{key:scope.key,value:view.remote}]:[];}
   if(scope.kind==='restore-recovery'){const view=r.inspectRecovery?.(scope.id);if(view&&view.revision!==scope.revision)throw catalogErrors.project_storage_invalid("Project recovery revision changed", { key: "common.error.conflict" });return view?[{key:view.key,value:view[scope.choice]}]:[];}
   return r.conflicts().filter(c=>c.waiting).flatMap(c=>{const view=r.inspectConflict?.(c.key);return view?[{key:c.key,value:view.remote}]:[];});
  });
  const changes=await withCatalog({homeDirectory:home},catalog=>candidates.filter(c=>scope.kind==='reject-upload'
   ? catalog.recycle.isRecycled(c.key)!==(c.value===null)
   : c.value===null||catalog.recycle.isRecycled(c.key)).sort((a,b)=>a.key.localeCompare(b.key)));check();
  if(!changes.length)return commit();
  if(!lifecycle)throw catalogErrors.project_storage_invalid("Project lifecycle service unavailable", { key: "workbench.sync-error.catalog-unavailable" });
  await lifecycle.refreshChildren?.();check();
  const enter=async(index:number):Promise<ReturnType<typeof commit>>=>{
   const change=changes[index];if(!change){check();for(const c of changes)permits.set(c.key,c.value===null);try{return commit();}finally{permits.clear();}}
   return lifecycle.service.admitSync(home,change.key,change.value===null,check,()=>{
    // Refusal reconciliation changes catalog visibility and keeps all child owner contents and journals.
    if(scope.kind!=='reject-upload')lifecycle.assertChildrenSettled(change.key);
   },()=>enter(index+1));
  };
  return enter(0);
 };
 return {authorizeLifecycle,withMutation};
}
