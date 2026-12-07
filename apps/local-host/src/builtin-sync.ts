import {PLATFORM_PLUGIN_REGISTRATIONS} from './plugin-registry.js';
import type {HostSurfaceRegistration as BuiltinPluginEntry} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import {HOST_SURFACE_REGISTRATIONS} from './host-surfaces.js';
import type {PluginSyncCollection} from '@molis-ai/molis-work-contracts/platform/plugin';

/** Bind by declared collection identity, never by its position in a manifest. No declaration grants consent. */
/** The built-in plugins' collections and the platform's own surfaces' (the studio's drafts, 47-1 C), under the identity each always had. */
export function builtinSyncBindings(catalog:readonly BuiltinPluginEntry[]=[...PLATFORM_PLUGIN_REGISTRATIONS,...HOST_SURFACE_REGISTRATIONS]){
 return catalog.flatMap(entry=>(entry.manifest.sync?.collections??[]).flatMap(collection=>{
  const binding=Object.hasOwn(entry.sync??{},collection.id)?entry.sync![collection.id]:undefined;
  if(!binding)return [];
  const selection=collectionIdentity(entry,collection),dependencies=collection.requires.map(id=>{
   const required=entry.manifest.sync!.collections.find(c=>c.id===id);if(!required)throw new Error('同步依赖集合未声明');return collectionIdentity(entry,required);
  });
  return [{entry,collection,binding,selection,dependencies}];
 }));
}
export function collectionIdentity(entry:BuiltinPluginEntry,collection:PluginSyncCollection){return {plugin_id:entry.manifest.plugin_uuid,publisher_id:entry.manifest.publisher.publisher_id,publisher_signature:entry.manifest.publisher.signature,collection_id:collection.id,schema_version:collection.schema_version};}
