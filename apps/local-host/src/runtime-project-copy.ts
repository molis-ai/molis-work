import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { AggregateReplicaContext } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { ProjectCopyOwner } from '@molis-ai/molis-work-contracts/services/placement';
import { bindRuntimeSyncCollection } from '@molis-ai/molis-work-module-sync-replication';
import { readStorageSpace } from '@molis-ai/molis-work-storage';
import type { PluginPlatform } from './plugin-platform.js';
import { withPluginSyncAuthority, type PluginSyncCollectionIdentity } from './plugin-sync-authority.js';

/** Explicit copy authority, separate from account sync opt-in. Callers obtain it from the current copy preview/confirmation. */
export interface RuntimeProjectCopyInput {
  readonly home:string;
  readonly platform: Pick<PluginPlatform, 'supervisor' | 'runtime'>;
  readonly direction:'source'|'target';
  readonly context:AggregateReplicaContext;
}
export interface RuntimeProjectCopyDirectory {
  readonly owners:readonly {ownerId:string;owner:ProjectCopyOwner}[];
  close():void;
}

/** Discover only enabled owners. Retained ports recheck the exact installation, collection and copy authorization each call. */
export async function openRuntimeProjectCopyDirectory(input:RuntimeProjectCopyInput):Promise<RuntimeProjectCopyDirectory> {
  let active=true;
  const initial=readStorageSpace(input.home);
  if(!initial)throw new ActionError('actions.forbidden', 'Source space is not bound', { text_key: 'common.error.forbidden' });
  const check=()=>{
    if(!active)throw new ActionError('actions.forbidden', 'Project copy port closed', { text_key: 'common.error.forbidden' });
    input.context.authorize();
    const space=readStorageSpace(input.home);
    if(!space||space.spaceId!==initial.spaceId||space.kind!==initial.kind||space.spaceId!==input.context.spaceId||input.direction==='target'&&space.kind!=='personal')throw new ActionError('actions.forbidden', 'Project copy space changed', { text_key: 'common.error.account-changed' });
  };
  check();
  const owners:{ownerId:string;owner:ProjectCopyOwner}[]=[];
  const byPlugin=new Set<string>();
  for(const pluginId of input.platform.supervisor.enabledPluginIds()){
    const manifest=input.platform.supervisor.manifest(pluginId);
    for(const collection of manifest?.sync?.collections??[]){
      check();
      const binding=await bindRuntimeSyncCollection(input.platform.supervisor,pluginId,collection.id,{authorize:check,record:id=>input.platform.runtime.get(id)},{activeOnly:input.direction==='source'});
      check();if(!binding?.copy)continue;
      if(byPlugin.has(pluginId))throw new ActionError('actions.input_invalid', 'Plugin copy collections require one business entry', { text_key: 'common.error.invalid' });
      const expected:PluginSyncCollectionIdentity={plugin_uuid:binding.plugin_uuid,collection_id:binding.collection.id};
      const context={...input.context,authorize:check,project:input.context.project.bind(input.context),canUploadProject:input.context.canUploadProject.bind(input.context),hasArtifact:input.context.hasArtifact.bind(input.context),...(input.context.hasReference?{hasReference:input.context.hasReference.bind(input.context)}:{})};
      const authority={home:input.home,context,assertCollection(identity:PluginSyncCollectionIdentity){
        check();if(Object.keys(expected).some(key=>Reflect.get(expected,key)!==Reflect.get(identity,key))||!binding.available())throw new ActionError('actions.forbidden', 'Copy plugin identity or installation changed', { text_key: 'workbench.sync-error.registration-changed' });
      }};
      const invoke=<T>(run:()=>T):T=>{check();return withPluginSyncAuthority(authority,run);};
      const owner=invoke(()=>binding.copy!(input.direction));
      if(owner.kinds.some(kind=>!kind.startsWith(pluginId+':')))throw new ActionError('actions.forbidden', 'Copy plugin does not own the content', { text_key: 'common.error.forbidden' });
      const guarded:ProjectCopyOwner={kinds:Object.freeze([...owner.kinds]),read:reference=>invoke(()=>owner.read(reference)),snapshot:project=>invoke(()=>owner.snapshot(project)),references:asset=>invoke(()=>owner.references(asset)),fork:(asset,identity)=>invoke(()=>owner.fork(asset,identity)),apply:asset=>invoke(()=>owner.apply(asset)),
        ...(owner.prepare?{async prepare(asset:Parameters<NonNullable<ProjectCopyOwner['prepare']>>[0]){await invoke(()=>owner.prepare!(asset));check();}}:{})};
      owners.push({ownerId:pluginId,owner:guarded});byPlugin.add(pluginId);
    }
  }
  check();return {owners:Object.freeze(owners),close(){active=false;}};
}
