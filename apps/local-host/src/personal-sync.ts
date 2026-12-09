import { collectionIdentity } from './builtin-sync.js';
import { cachedSyncCatalog } from './project-sync-catalog.js';
import { cachedProjectReachablePlugins } from './project-action-availability.js';
import { hasApprovalOutcomes } from './project-approval-sync-links.js';
import { LocalPersonalSync } from './personal-sync-settings-status.js';
import { databaseStamp } from './sync-status-revision.js';
import { homeSqlitePath } from '@molis-ai/molis-work-storage';
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { personalRuntimeSyncAuthority } from './personal-runtime-sync-authority.js';
import type {ProjectDeletionService} from './project-deletion-service.js';
import {assertProjectSyncChildren} from './project-sync-children.js';
import { syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { builtinPluginByProjectKey, shippedPartByManifestId, PLATFORM_PLUGIN_REGISTRATIONS } from './plugin-registry.js';
import { readHomePluginInstallations } from './home-plugin-store.js';
import { personSettingsInstallations } from './partition-platform-services.js';
import { hostSurfaceByProjectKey } from './host-surfaces.js';
import { pluginPagesFor } from "./plugin-page-authority.js";
import { createTeamSync } from './team-sync.js';
import type { StorageSpace, TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import type { PersonalAccountLease } from './personal-auth.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import { isPlatformSyncSelection, PLATFORM_SYNC_COLLECTIONS, projectApprovalSyncSelection } from './platform-sync-catalog.js';
import {createPersonalFixedVersionBindings} from './personal-artifact-sync.js';
import {createPersonalPluginRegistrations,createPersonalCharacterRegistration} from './personal-plugin-sync.js';
import {createPersonalProjectRegistrations} from './personal-project-sync.js';
import {createPersonalCatalogRegistration} from './personal-catalog-sync.js';
import {createAcceptanceSyncRegistration,createProjectApprovalSyncRegistration,createProjectGuidanceSyncRegistration} from './personal-project-approval-sync.js';
import { personalConfigRegistrations } from './personal-config-sync.js';

// Cache membership by catalog stamp, but recompute runtime availability on every discovery.
const syncMembership = cachedSyncCatalog(catalog => catalog.listPartitions().map(({project_id}) => ({
  projectId: project_id, reachable: cachedProjectReachablePlugins(catalog, project_id),
})));
function inactiveCollections(members: ReturnType<typeof syncMembership>, cold: ReadonlySet<string>) {
  const enabled = new Set<string>();
  for (const {projectId, reachable} of members) {
    if (!reachable) return new Map<string, never>();
    // Only exact, known declarations can wait. A broken owner on an open partition still fails.
    if (cold.has(projectId)) continue;
    for (const key of reachable) enabled.add(key);
  }
  const rows = new Map<string, Pick<SyncRegistration, 'title' | 'dependencies'> & { pluginName: string }>();
  for (const entry of PLATFORM_PLUGIN_REGISTRATIONS) {
    if (!entry.project_runtime || enabled.has(entry.project_plugin_id)) continue;
    const collections = entry.manifest.sync?.collections ?? [];
    for (const collection of collections) {
      const dependencies = collections.filter(row => collection.requires.includes(row.id)).map(row => collectionIdentity(entry, row));
      if (hasApprovalOutcomes(collection)) dependencies.push(projectApprovalSyncSelection);
      rows.set(syncNamespace(collectionIdentity(entry, collection)), {
        title: collection.title, pluginName: entry.manifest.name, dependencies,
      });
    }
  }
  return rows;
}

/** Built-in bindings only; the sync service and Rust transport never import plugin owners. */
export async function createPersonalSync(home:string,space:StorageSpace,lease:PersonalAccountLease,withCatalog:LocalWebCatalogRunner,assertActive:()=>void,discover?: ((authorize:()=>void, cold?: Set<string>)=>Promise<readonly SyncRegistration[]>) & { generation?(): number },lifecycleService?:ProjectDeletionService,readCatalog?:import('./personal-runtime-sync-authority.js').SyncCatalogReader,onTeamRevoked?:(reason:TeamRevocationCode)=>Promise<void>|void,onTeamReadOnly?:()=>void) {
  const endpoint = cloudServiceEndpoint();
  if(!endpoint)return null;
  const check=()=>{lease.assertCurrent();assertActive();};
  if (space.kind === 'team') {
    if (!space.teamId || !onTeamRevoked) throw new Error('TEAM_SYNC_AUTHORITY_REQUIRED');
    return createTeamSync({home, space, teamId: space.teamId, lease, withCatalog, readCatalog,
      check, endpoint, revoke: onTeamRevoked, readOnly: onTeamReadOnly, lifecycleService});
  }
  let children:readonly SyncRegistration[]=[],discovered:readonly (SyncRegistration & { settingsRevision?(): string | null })[]=[];
  let inactive: ReturnType<typeof inactiveCollections> | undefined;
  const hasPluginReference=(projectId:string,reference:{owner:string;collectionId?:string;assetId:string;version?:number})=>{
    check();
    const manifestId=(builtinPluginByProjectKey(reference.owner)??hostSurfaceByProjectKey(reference.owner))?.manifest.plugin_uuid??reference.owner;
    const owner=discovered.find(row=>row.selection.plugin_id===manifestId
      &&(reference.collectionId===undefined||row.selection.collection_id===reference.collectionId)
      &&typeof row.hasReference==='function');
    const result=owner?.hasReference?.(projectId,reference.assetId,reference.version)??false;check();return result;
  };
  const {artifacts,registrations:versions}=createPersonalFixedVersionBindings(home,space.spaceId,lease.userId,check,withCatalog,readCatalog);
  for (const version of versions) await version.refresh();
  const hasArtifact=(projectId:string,id:string,version?:number)=>artifacts.hasReference(projectId,{owner:'artifacts',assetId:id,version});
  const hasReference=(projectId:string,reference:Parameters<typeof hasPluginReference>[1])=>reference.owner==='artifacts'
    ? hasArtifact(projectId,reference.assetId,reference.version) : hasPluginReference(projectId,reference);
  const plugins=createPersonalPluginRegistrations(home,space.spaceId,lease.userId,check,withCatalog,hasArtifact,hasReference);
  plugins.push(createPersonalCharacterRegistration(home,space.spaceId,lease.userId,check,withCatalog,readCatalog));
  for(const plugin of plugins)await plugin.refresh();
  const catalog=createPersonalCatalogRegistration(home,space.spaceId,lease.userId,check,withCatalog,'molis',lifecycleService?{service:lifecycleService,refreshChildren:async()=>{for(const child of [...children,...discovered]){await child.refresh();check();}},assertChildrenSettled:projectId=>assertProjectSyncChildren([...children,...discovered],projectId,check)}:undefined);await catalog.refresh();
  const projectPlugins=createPersonalProjectRegistrations(home,space.spaceId,lease.userId,check,withCatalog,readCatalog);
  for(const plugin of projectPlugins)await plugin.refresh();
  let service: LocalPersonalSync;
  const approvals=createProjectApprovalSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy());
  await approvals.refresh();
  const guidance=createProjectGuidanceSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy());
  await guidance.refresh();
  const acceptance=createAcceptanceSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy());
  await acceptance.refresh();
  // Resolve active Home plugin installations read-only (never waking any plugin or creating plugin-runtime.db) so portable person settings sync automatically once plugins live in Home's install table.
  const personSettings = personSettingsInstallations(() => readHomePluginInstallations(home, id => shippedPartByManifestId(id)?.manifest));
  const configuration = personalConfigRegistrations({ home, spaceId: space.spaceId, actor: lease.userId, authorize: check, catalog: withCatalog,
    ...(readCatalog ? { readCatalog } : {}), selected: () => service.policy(), personSettings,
    // A shared settings stream can arrive before its owner is installed on a new device.
    // Defer only exact portable preferences. Unknown keys still take the normal refusal path.
    holdPreference(key) {
      check();
      const separator = key.lastIndexOf('/');
      if (separator < 1) return;
      const pluginId = key.slice(0, separator);
      const manifest = shippedPartByManifestId(pluginId)?.manifest;
      const setting = manifest?.person_settings?.keys.find(row => row.key === key.slice(separator + 1));
      if (!manifest || !setting?.portable || setting.kind !== 'preference' || personSettings(pluginId)) return;
      return {kind: 'inactive', pluginName: manifest.name};
    },
    personSettingsRevision: () => JSON.stringify(databaseStamp(homeSqlitePath(home, 'plugin-runtime'))) });
  for (const registration of configuration) await registration.refresh();
  const projectConfiguration = new Set(PLATFORM_SYNC_COLLECTIONS
    .filter(row => row.owner === 'surfaces' || row.owner === 'attention').map(row => syncNamespace(row.selection)));
  children = [approvals, guidance, acceptance, ...projectPlugins, ...versions, ...plugins,
    ...configuration.filter(row => projectConfiguration.has(syncNamespace(row.selection)))];
  const runtimeAuthority=personalRuntimeSyncAuthority({home,spaceId:space.spaceId,authorize:check,policy:()=>service.policy(),withCatalog,readCatalog,hasArtifact,hasReference});
  const tagGroup = (registration: SyncRegistration): SyncRegistration => ({
    ...registration,
    group: isPlatformSyncSelection(registration.selection) ? 'platform' : 'plugin',
  });
  const staticRegistrations = [{ ...catalog, restoreTier: 'catalog' as const }, approvals, guidance, acceptance, ...projectPlugins, ...versions, ...plugins, ...configuration].map(tagGroup);
  const platformConfiguration = new Set(configuration.map(row => syncNamespace(row.selection)));
  service = new LocalPersonalSync({
    home,
    spaceId: space.spaceId,
    endpoint,
    authority: { ...lease, assertCurrent: check },
    registrations: staticRegistrations,
    ...(discover
      ? {
          inactive: (namespace: string) => inactive?.get(namespace),
          discover: async () => {
            await runtimeAuthority.refresh();
            const cold = new Set<string>();
            discovered = (await discover(check, cold)).filter(row => !platformConfiguration.has(syncNamespace(row.selection)))
              .map(registration => tagGroup(runtimeAuthority.bind(registration)));
            inactive = inactiveCollections(await withCatalog({ homeDirectory: home }, syncMembership), cold);
            check();
            return discovered;
          },
        }
      : {}),
  }, { home, readCatalog, check, changed: () => pluginPagesFor(home).events.syncStatus(), generation: discover?.generation, projectJournals: new Set([catalog, approvals, guidance, acceptance, ...versions].map(row => syncNamespace(row.selection)).concat([...projectConfiguration])),
    ownerRevision: ns => {
      const row: (SyncRegistration & { settingsRevision?(): string | null }) | undefined =
        [...staticRegistrations, ...discovered].find(row => syncNamespace(row.selection) === ns);
      return row?.settingsRevision?.() ?? null;
    },
    protectionRevision: ns => ns === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
    available: () => JSON.stringify(discovered.map(row => [syncNamespace(row.selection), row.available?.() !== false])) });
  return service;
}
