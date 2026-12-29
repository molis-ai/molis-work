import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { DatabaseSync } from 'node:sqlite';
import { createSyncConflictState } from '@molis-ai/molis-work-plugin-sdk';
import { ensureStorageSpace, type PartitionLibrary, type StorageSpace } from '@molis-ai/molis-work-storage';
import { declaredSyncBinding, openPartitionPluginDatabase, partitionPluginScope, withPluginSyncAuthority } from '@molis-ai/molis-work-app-local-host/testing';
import type { PluginDefinition, PluginStartContext, PluginHostServices } from '@molis-ai/molis-work-contracts/platform/plugin';

interface SyncFixtureInput {
  home?: string; space: StorageSpace; projectId: string; definition: PluginDefinition;
  collectionId: string; authorize?(permission?: string): void; services?: Partial<PluginHostServices>;
}

/**
 * Verified partition library and Runtime sync admission (`databases.partition`): the library the Host lends that partition's
 * instance as `services.database` (`openPartitionPluginDatabase`), in the project's partition under `home`.
 */
export function partitionPluginSyncFixture(input: SyncFixtureInput) {
  const home = input.home ?? mkdtempSync(join(tmpdir(), 'partition-plugin-sync-'));
  ensureStorageSpace(home, input.space);
  return syncOwner(input, home, (check, instance) => {
    const scope = partitionPluginScope(home, input.projectId, input.definition.manifest.plugin_uuid, instance.install_id);
    mkdirSync(scope.root, { recursive: true });
    let connections: PartitionLibrary | undefined;
    const library = openPartitionPluginDatabase(scope, home, input.definition.manifest, check, instance, (_path, open) => {
      connections = open();
      return { db: connections, release: () => connections?.close() };
    });
    return {library, db: connections!.writer, services: {database: library.client, sync: library.sync}, close() { library.close(); }};
  });
}

function syncOwner<C>(input: SyncFixtureInput, home: string, open: (check: (permission?: string) => void, instance: {install_id: string; installation_generation: string}) => {
  library: {client: C; sync?: ReturnType<typeof openPartitionPluginDatabase>["sync"]}; db: DatabaseSync; services: Partial<PluginHostServices>; close(): void;
}) {
  let closed = false;
  const check = (permission?: string) => { if (closed) throw new Error('SYNC_INSTANCE_CLOSED'); input.authorize?.(permission); };
  const instance = {install_id: input.definition.manifest.plugin_uuid + '-test', installation_generation: 'one'};
  const opened = open(check, instance);
  const context = {...instance, plugin_id: input.definition.manifest.plugin_uuid, provider_id: input.definition.manifest.plugin_uuid, deployment: 'local',
    project_id: input.projectId, actor_id: input.space.ownerUserId ?? 'local-person', grants: input.definition.manifest.permissions.map(p=>p.permission),
    sync: {spaceId: input.space.spaceId, assertActive: check}, requireGrant: check,
    services: {...input.services, ...opened.services}} as PluginStartContext;
  const {manifest, syncProjection} = input.definition;
  const collection = manifest.sync!.collections.find(row => row.id === input.collectionId)!;
  const binding = declaredSyncBinding(manifest, collection, context, opened.library.sync, "active", syncProjection);
  if (!binding) throw new Error('TEST_COLLECTION_NOT_REGISTERED');
  const scope = {spaceId: input.space.spaceId, authorize:()=>check(), conflictState:createSyncConflictState,
    canUploadProject: (id: string)=>id===input.projectId, project: (id: string)=>{if(id!==input.projectId)throw new Error('TEST_PROJECT_SCOPE');return {title:'Test'};},
    hasArtifact:()=>false, hasReference:()=>false};
  const run = <T>(operation:()=>T):T => withPluginSyncAuthority({home, context:scope, assertCollection(identity) {
    check();
    if(identity.plugin_uuid!==input.definition.manifest.plugin_uuid || identity.collection_id!==input.collectionId)throw new Error('TEST_COLLECTION_SCOPE');
  }}, operation);
  const guarded=<T extends object>(value:T):T=>new Proxy(value,{get(target,key){const method=Reflect.get(target,key);return typeof method==='function'?(...args:unknown[])=>run(()=>Reflect.apply(method,target,args)):method;}});
  return {home,db:opened.db,client:opened.library.client,replica:guarded(binding.replica),content:binding.content?guarded(binding.content):undefined,run,
    close(){if(closed)return;closed=true;opened.close();if(!input.home)rmSync(home,{recursive:true,force:true});}};
}
