import { cachedSyncCatalog } from './project-sync-catalog.js';
import { existingPartitionPluginHost } from "./partition-plugin-host.js";
import { needsOwnerProjection, servesSyncCollection } from "./declared-plugin-sync.js";
import { passivePartitionSync } from "./passive-partition-sync.js";
import { serviceSwitchedOff } from "./permission-host.js";
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import { bindRuntimeSyncCollection, pluginManifestDigest, type PluginHostLifecycle } from '@molis-ai/molis-work-plugin-runtime';
import { syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';
import { molisWorkHostProjectReference, type MolisWorkLocalHost } from './project-host.js';
import { runningProjectPluginPlatforms } from './project-plugins.js';
import { runtimeSyncRegistration, type RuntimeSyncOwner } from './runtime-sync-registration.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import type { SpaceWebSurface } from './space-web-server.js';

export function runtimeSyncSurface(server: SpaceWebSurface, home: string, host: MolisWorkLocalHost, withCatalog: LocalWebCatalogRunner, readCatalog?:import('./personal-runtime-sync-authority.js').SyncCatalogReader): SpaceWebSurface {
  server.withSyncCatalog=withCatalog;
  server.readSyncCatalog=readCatalog;
  server.discoverSync = Object.assign((authorize: () => void) =>
    discoverRuntimeSyncCollections(home, ensureStorageSpace(home).spaceId, host, withCatalog, authorize),
    { generation: host.synchronization.directoryGeneration });
  return server;
}

const activeProjects = cachedSyncCatalog(catalog => new Map(catalog.listPartitions().map(p => [p.project_id, p])));

/** Trusted Host directory. Only registered, enabled installations supply data handlers; discovery grants nothing. */
export async function discoverRuntimeSyncCollections(home: string, spaceId: string, host: MolisWorkLocalHost,
  withCatalog: LocalWebCatalogRunner, authorize: () => void): Promise<SyncRegistration[]> {
  authorize();
  const space = ensureStorageSpace(home);
  if (space.kind !== 'personal' || space.spaceId !== spaceId) throw new ActionError('actions.forbidden', '同步目录只接受当前个人空间');
  const grouped = new Map<string, RuntimeSyncOwner[]>();
  const homeOwners = new Map<string, string>(), incompatible = new Set<string>();
  type SyncPlatform = { readonly supervisor: PluginHostLifecycle; readonly runtime: { get(id: string): PluginInstanceRecord } };
  const collect = async (platform: SyncPlatform | null, projectId: string | null) => {
    authorize(); if (!platform) return;
    for (const pluginId of platform.supervisor.enabledPluginIds()) {
      const manifest = platform.supervisor.manifest(pluginId);
      const collections = manifest?.sync?.collections ?? [];
      for (const collection of collections) {
        await isolate(async () => {
        authorize();
        const binding = await bindRuntimeSyncCollection(platform.supervisor, pluginId, collection.id, {
          authorize, record: id => platform.runtime.get(id),
        }, {activeOnly:true});
        authorize(); if (!binding) return;
        const key = syncNamespace({ plugin_uuid: binding.plugin_uuid, collection_id: binding.collection.id });
        // A project activation may hold a Home library. Its journal belongs to that one library,
        // not to whichever project happened to start its current authorized instance first.
        // A partition's own library (`databases.partition`) is that partition's, as a project library is.
        const homeLibrary = collection.database === 'home';
        if (incompatible.has(key)) return;
        if (homeLibrary) {
          const digest = pluginManifestDigest(manifest!), prior = homeOwners.get(key);
          if (prior && prior !== digest) { grouped.delete(key); incompatible.add(key); return; }
          if (prior) return;
          homeOwners.set(key, digest);
        }
        const rows = grouped.get(key) ?? []; rows.push({ projectId: homeLibrary ? null : projectId, binding }); grouped.set(key, rows);
        });
      }
    }
  };
  const isolate = async (run: () => Promise<void>) => {
    try { await run(); }
    catch { authorize(); /* A broken local owner remains unavailable. Account revocation must still abort discovery. */ }
  };
  await isolate(async () => {
    if (!host.shelf) return;
    await host.shelf.ready();
    const shelf = host.shelf;
    await collect({
      supervisor: shelf.lifecycle,
      runtime: { get: id => { const record = shelf.installation(id); if (!record) throw new ActionError('actions.plugin_unavailable', '置物架已停止'); return record; } },
    }, null);
  });
  authorize();
  const projects = await withCatalog({ homeDirectory: home }, activeProjects);
  authorize();
  const partitions = existingPartitionPluginHost(home);
  for (const project of [...projects.values()].sort((a,b)=>a.project_id.localeCompare(b.project_id))) {
    await isolate(async () => {
      authorize();
      const current = await withCatalog({ homeDirectory: home }, catalog => activeProjects(catalog).get(project.project_id));
      authorize(); if (!current || current.database_path !== project.database_path) return;
      await host.synchronization.withExistingProject(molisWorkHostProjectReference({ databasePath: current.database_path, projectId: current.project_id }), async runtime => {
        // A plugin with a library in each partition syncs from its own instance there (batch 107).
        for (const platform of await runningProjectPluginPlatforms(runtime.store, runtime.project_id)) await collect(platform, runtime.project_id);
      });
      for (const pluginId of partitions?.plugins() ?? []) {
        const owner = partitions?.syncOwner(pluginId);
        if (!owner || !host.partitionSyncMember(current.project_id, pluginId)) continue;
        const missing = (owner.definition.manifest.sync?.collections ?? []).filter(collection => {
          if (!servesSyncCollection(collection, "passive")) return false;
          const key = syncNamespace({ plugin_uuid: owner.definition.manifest.plugin_uuid, collection_id: collection.id });
          return !(grouped.get(key) ?? []).some(row => row.projectId === current.project_id);
        });
        if (missing.length === 0) continue;
        if (missing.some(needsOwnerProjection)) await partitions?.prepareSyncOwner(pluginId);
        for (const collection of missing) {
          const binding = passivePartitionSync(home, spaceId, current.project_id, owner, collection, authorize,
            () => host.partitionSyncMember(current.project_id, pluginId),
            permission => serviceSwitchedOff(() => host.permissions?.service, pluginId, current.project_id, permission));
          if (!binding) continue;
          const key = syncNamespace({ plugin_uuid: binding.plugin_uuid, collection_id: collection.id });
          const rows = grouped.get(key) ?? [];
          if (rows.some(row => row.projectId === current.project_id)) continue;
          rows.push({ projectId: current.project_id, binding });
          grouped.set(key, rows);
        }
      }
      authorize();
    });
  }
  authorize();
  return [...grouped.values()].map(owners => runtimeSyncRegistration(home, spaceId, owners, authorize));
}
