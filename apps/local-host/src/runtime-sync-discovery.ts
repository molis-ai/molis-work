import type { HostAuthorizationAccess, HostHomeParts, HostPluginReach } from "./project-host-ports.js";
import { SHELF_PLUGIN_ID } from '@molis-ai/molis-work-module-shelf/surface';
import { pluginTextReader } from '@molis-ai/molis-work-ui-host';
import { hostLog } from '@molis-ai/molis-work-host-base';
import { cachedSyncCatalog } from './project-sync-catalog.js';
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { needsOwnerProjection, servesSyncCollection } from "./declared-plugin-sync.js";
import { passivePartitionSync } from "./passive-partition-sync.js";
import { fixedVersionsCollection, keepsFixedVersions } from "./plugin-sync-database.js";
import { readHomePluginInstallations } from "./effective-plugin-manifests.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { serviceSwitchedOff } from "./permission-host.js";
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import { installIdentity, type PluginHostLifecycle } from '@molis-ai/molis-work-plugin-runtime';
import { bindRuntimeSyncCollection } from '@molis-ai/molis-work-module-sync-replication';
import { syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { ensureStorageSpace } from '@molis-ai/molis-work-storage';
import { molisWorkHostProjectReference } from './host-project-reference.js';
import { runningProjectPluginPlatforms } from './project-plugin-state.js';
import { runtimeSyncRegistration, type RuntimeSyncOwner, type LocalSyncRegistration } from './runtime-sync-registration.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import type { SpaceWebSurface } from './space-web-server.js';

export function runtimeSyncSurface(server: SpaceWebSurface, home: string, host: HostAuthorizationAccess & HostHomeParts & HostPluginReach, withCatalog: LocalWebCatalogRunner, readCatalog?:import('./personal-runtime-sync-authority.js').SyncCatalogReader): SpaceWebSurface {
  server.withSyncCatalog=withCatalog;
  server.readSyncCatalog=readCatalog;
  server.discoverSync = Object.assign((authorize: () => void) =>
    discoverRuntimeSyncCollections(home, ensureStorageSpace(home).spaceId, host, withCatalog, authorize),
    { generation: host.synchronization.directoryGeneration });
  return server;
}

const activeProjects = cachedSyncCatalog(catalog => new Map(catalog.listPartitions().map(p => [p.project_id, p])));

/** Trusted Host directory. Only registered, enabled installations supply data handlers; discovery grants nothing. */
export async function discoverRuntimeSyncCollections(home: string, spaceId: string, host: HostAuthorizationAccess & HostHomeParts & HostPluginReach,
  withCatalog: LocalWebCatalogRunner, authorize: () => void): Promise<LocalSyncRegistration[]> {
  authorize();
  const space = ensureStorageSpace(home);
  if (space.kind !== 'personal' || space.spaceId !== spaceId) throw new ActionError('actions.forbidden', 'Sync discovery requires the current personal space', { text_key: 'common.error.sync-personal-required' });
  const grouped = new Map<string, RuntimeSyncOwner[]>();
  type SyncPlatform = { readonly supervisor: PluginHostLifecycle; readonly runtime: { get(id: string): PluginInstanceRecord } };
  const collect = async (platform: SyncPlatform | null, projectId: string | null) => {
    authorize(); if (!platform) return;
    for (const pluginId of platform.supervisor.enabledPluginIds()) {
      await isolate(projectId, pluginId, async () => {
        const manifest = platform.supervisor.manifest(pluginId);
        for (const collection of manifest?.sync?.collections ?? []) {
          authorize();
          const binding = await bindRuntimeSyncCollection(platform.supervisor, pluginId, collection.id, {
            authorize, record: id => platform.runtime.get(id),
          }, {activeOnly:true});
          authorize(); if (!binding) continue;
          const key = syncNamespace({ plugin_uuid: binding.plugin_uuid, collection_id: binding.collection.id });
          // Every collection lives in that partition's own library (`databases.partition`).
          const rows = grouped.get(key) ?? [];
          rows.push({ projectId, binding, readLocalePacks() {
            const source = platform.supervisor.activeInstance?.(pluginId)?.source?.();
            return source ? pluginTextReader(source.activation) : null;
          } });
          grouped.set(key, rows);
        }
      });
    }
  };
  const isolate = async (partition_id: string | null, plugin_id: string | null, run: () => Promise<void>) => {
    authorize();
    try { await run(); }
    catch (error) {
      authorize();
      hostLog.warn('sync', 'discovery_failed', error, { partition_id, plugin_id,
        error_code: error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'sync.unavailable' });
    }
  };
  await isolate(null, SHELF_PLUGIN_ID, async () => {
    if (!host.shelf) return;
    await host.shelf.ready();
    const shelf = host.shelf;
    await collect({
      supervisor: shelf.lifecycle,
      runtime: { get: id => { const record = shelf.installation(id); if (!record) throw new ActionError('actions.plugin_unavailable', 'Shelf stopped', { text_key: 'common.error.unavailable' }); return record; } },
    }, null);
  });
  authorize();
  const projects = await withCatalog({ homeDirectory: home }, activeProjects);
  authorize();
  const partitions = existingPartitionPluginHost(home);
  // These records need no plugin projection. In particular an active-only document adapter need not start to restore its pins.
  const installed = new Map(partitions ? readHomePluginInstallations(home, { availableOnly: true })
    .map(({ manifest }) => [manifest.plugin_uuid, manifest] as const) : []);
  for (const project of [...projects.values()].sort((a,b)=>a.project_id.localeCompare(b.project_id))) {
    await isolate(project.project_id, null, async () => {
      authorize();
      const current = await withCatalog({ homeDirectory: home }, catalog => activeProjects(catalog).get(project.project_id));
      authorize(); if (!current || current.database_path !== project.database_path) return;
      await host.synchronization.withExistingProject(molisWorkHostProjectReference({ databasePath: current.database_path, projectId: current.project_id }), async runtime => {
        // A plugin with a library in each partition syncs from its own instance there (batch 107).
        for (const platform of await runningProjectPluginPlatforms(runtime.store, runtime.project_id)) await collect(platform, runtime.project_id);
      });
      if (!partitions) return;
      for (const pluginId of partitions.plugins()) {
        await isolate(current.project_id, pluginId, async () => {
          const owner = partitions.syncOwner(pluginId);
          const manifest = installed.get(pluginId) ?? partitions.fixtureManifest(pluginId);
          const producer = manifest && keepsFixedVersions(manifest);
          const member = () => host.partitionSyncMember(current.project_id, pluginId);
          if ((!owner && !producer) || !member()) return;
          const off = (permission: string) => serviceSwitchedOff(() => host.permissions?.service, pluginId, current.project_id, permission);
          if (producer) {
            const installId = installIdentity(manifest);
            const binding = passivePartitionSync(home, spaceId, current.project_id, {
              manifest, installId,
              record: () => partitions.closed ? null : pluginInstallRecords(partitions.installDb()).get(installId),
            }, fixedVersionsCollection, authorize, member, off);
            if (binding) {
              const key = syncNamespace({ plugin_uuid: pluginId, collection_id: fixedVersionsCollection.id });
              const rows = grouped.get(key) ?? [];
              rows.push({ projectId: current.project_id, binding });
              grouped.set(key, rows);
            }
          }
          if (!owner) return;
          const missing = (owner.definition.manifest.sync?.collections ?? []).filter(collection => {
            if (!servesSyncCollection(collection, "passive")) return false;
            const key = syncNamespace({ plugin_uuid: owner.definition.manifest.plugin_uuid, collection_id: collection.id });
            return !(grouped.get(key) ?? []).some(row => row.projectId === current.project_id);
          });
          if (missing.length === 0) return;
          if (missing.some(needsOwnerProjection)) await owner.preparePartitionSync();
          authorize();
          for (const collection of missing) {
            const binding = passivePartitionSync(home, spaceId, current.project_id, owner, collection, authorize, member, off);
            if (!binding) continue;
            const key = syncNamespace({ plugin_uuid: binding.plugin_uuid, collection_id: collection.id });
            const rows = grouped.get(key) ?? [];
            if (rows.some(row => row.projectId === current.project_id)) continue;
            rows.push({ projectId: current.project_id, binding, readLocalePacks: owner.readLocalePacks });
            grouped.set(key, rows);
          }
        });
      }
      authorize();
    });
  }
  authorize();
  return [...grouped.values()].map(owners => runtimeSyncRegistration(home, spaceId, owners, authorize));
}
