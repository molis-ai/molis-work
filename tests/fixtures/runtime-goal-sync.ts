import { MolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host';
import { discoverRuntimeSyncCollections, molisWorkHostProjectReference, projectApprovalSyncSelection, runningPluginPlatform } from '@molis-ai/molis-work-app-local-host/testing';
import { goalsManifest } from '@molis-ai/molis-work-plugin-goals';
import { openMolisWorkProjectCatalog } from '@molis-ai/molis-work-app-desktop';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';
import type { SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import type { SpaceSyncPolicy } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { personalRuntimeSyncAuthority } from '@molis-ai/molis-work-app-local-host/testing';
import { bindPersonalSpaceAuthority } from '@molis-ai/molis-work-app-local-host/testing';

const collection=goalsManifest.sync!.collections.find(row=>row.id==='project_goals')!;
export const goalSyncSelection={plugin_uuid:goalsManifest.plugin_uuid,collection_id:collection.id};
/** Real discovery and the same account/policy adapter used by createPersonalSync. Facts are edited by the existing owner fixture. */
export function runtimeGoalSync(home:string,spaceId:string,userId:string,authorize:()=>void) {
  const space=ensureStorageSpace(home);
  if(space.kind!=='personal'||space.spaceId!==spaceId||space.ownerUserId!==userId)throw new Error('SYNC_PERSONAL_SPACE_REQUIRED');
  const release=bindPersonalSpaceAuthority(home,spaceId,authorize);
  const host=new MolisWorkLocalHost({homeDirectory:home,completeText:null});
  const catalogAccess=host.ensureWebCatalog(home,openMolisWorkProjectCatalog);
  const withCatalog=host.configurePersonalPlanning(home,catalogAccess.withCatalog);
  let policy=():SpaceSyncPolicy=>({spaceId,revision:0,selections:[goalSyncSelection, projectApprovalSyncSelection]});
  const authority=personalRuntimeSyncAuthority({home,spaceId,authorize,readCatalog:catalogAccess.read,withCatalog:withCatalog,policy:()=>policy(),hasArtifact:()=>false,hasReference:()=>false});
  let current:SyncRegistration|undefined;
  const required=()=>{authorize();if(!current)throw new Error('SYNC_OWNER_NOT_INSTALLED');return current;};
  const registration:SyncRegistration={selection:goalSyncSelection,title:collection.title, dependencies: [projectApprovalSyncSelection],
    available:()=>current?.available?.()??false,
    async refresh(){
      await catalogAccess.warm();
      // The person explicitly opens these test projects before passive synchronization discovery.
      for(const project of await withCatalog({homeDirectory:home},catalog=>catalog.listProjects()))
        await host.withProject(molisWorkHostProjectReference({databasePath:project.database_path,projectId:project.project_id}),async runtime=>{const platform=await runningPluginPlatform(runtime.store,runtime.project_id,goalSyncSelection.plugin_uuid);if(platform?.supervisor.state(goalSyncSelection.plugin_uuid)?.status!=='running')throw new Error('GOAL_RUNTIME:'+JSON.stringify(platform?.supervisor.state(goalSyncSelection.plugin_uuid)));}, {activatePlugins:true});
      await authority.refresh();current=(await discoverRuntimeSyncCollections(home,spaceId,host,withCatalog,authorize)).find(row=>row.selection.plugin_uuid===goalSyncSelection.plugin_uuid&&row.selection.collection_id===goalSyncSelection.collection_id);if(current)current=authority.bind(current);},
    withReplica:run=>required().withReplica(run),prepare:async(event,options)=>required().prepare(event,options),
    content:{encode:(...args)=>required().content!.encode(...args),decode:(...args)=>required().content!.decode(...args)},
  };
  return {registration,host,withCatalog,readCatalog:catalogAccess.read,setPolicy(read:()=>SpaceSyncPolicy){policy=read;},async close(){try{await host.close();}finally{release();}}};
}
export function goalWire(value:unknown):unknown{return (value as {value:unknown}).value;}
