import type {HostSurfaceRegistration} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import {HOST_SURFACE_REGISTRATIONS} from './host-surfaces.js';
import type {PluginSyncCollection} from '@molis-ai/molis-work-contracts/platform/plugin';

/**
 * The owner bindings the platform's own surfaces give for the collections their Manifests declare (Shelf's copies, 44B), under the
 * identity each always had. Bound by declared collection identity, never by its position in a manifest; no declaration grants consent.
 * A plugin's collections are served by its running instance (`PluginAppContribution.sync`), never bound here (host-08 / 2c-5).
 */
export function builtinSyncBindings(catalog:readonly HostSurfaceRegistration[]=HOST_SURFACE_REGISTRATIONS){
 return catalog.flatMap(entry=>(entry.manifest.sync?.collections??[]).flatMap(collection=>{
  const binding=Object.hasOwn(entry.sync??{},collection.id)?entry.sync![collection.id]:undefined;
  if(!binding)return [];
  const selection=identity(entry,collection),dependencies=collection.requires.map(id=>{
   const required=entry.manifest.sync!.collections.find(c=>c.id===id);if(!required)throw new Error('同步依赖集合未声明');return identity(entry,required);
  });
  return [{entry,collection,binding,selection,dependencies}];
 }));
}
function identity(entry:HostSurfaceRegistration,collection:PluginSyncCollection){return {plugin_uuid:entry.manifest.plugin_uuid,collection_id:collection.id};}
