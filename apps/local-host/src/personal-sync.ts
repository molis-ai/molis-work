import type { LocalSyncRegistration } from './runtime-sync-registration.js';
import { LocalPersonalSync } from './personal-sync-settings-status.js';
import { databaseStamp } from './sync-status-revision.js';
import { homeSqlitePath } from '@molis-ai/molis-work-storage';
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import { createTeamSync } from './team-sync.js';
import { personalRuntimeSyncAuthority } from './personal-runtime-sync-authority.js';
import type {ProjectDeletionService} from './project-deletion-service.js';
import {assertPartitionPluginSyncSettled,assertProjectSyncChildren} from './project-sync-children.js';
import { syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { readHomePluginInstallations } from './effective-plugin-manifests.js';
import { personSettingsInstallations } from './partition-platform-services.js';
import type { StorageSpace, TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import type { PersonalAccountLease } from './personal-auth.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';
import { isPlatformSyncSelection, PLATFORM_SYNC_COLLECTIONS, publishingSyncSelection } from './platform-sync-catalog.js';
import {artifactSyncSelection, createPersonalFixedVersionBindings} from './personal-artifact-sync.js';
import {fixedVersionsCollection} from './plugin-sync-database.js';
import {personalDocumentRegistrations,createPersonalCharacterRegistration} from './personal-plugin-sync.js';
import {createPersonalCatalogRegistration} from './personal-catalog-sync.js';
import {createPersonalEnablementRegistration} from './personal-enablement-sync.js';
import {createAcceptanceSyncRegistration,createProjectApprovalSyncRegistration,createProjectGuidanceSyncRegistration,createPublishingSyncRegistration} from './personal-project-approval-sync.js';
import { publishingArrived } from './publishing-record.js';
import { personalConfigRegistrations } from './personal-config-sync.js';

/** Built-in bindings only; the sync service and Rust transport never import plugin owners. */
export async function createPersonalSync(home:string,space:StorageSpace,lease:PersonalAccountLease,withCatalog:LocalWebCatalogRunner,assertActive:()=>void,discover?: ((authorize:()=>void)=>Promise<readonly LocalSyncRegistration[]>) & { generation?(): number },lifecycleService?:ProjectDeletionService,readCatalog?:import('./personal-runtime-sync-authority.js').SyncCatalogReader,
  team?: { readOnly():void; revoke(reason:TeamRevocationCode):void|Promise<void> }) {
  const destination = cloudServiceEndpoint();
  if(!destination)return null;
  const check=()=>{lease.assertCurrent();assertActive();};
  if(space.kind==='team'){
    if(!space.teamId||!team)throw new Error('SYNC_TEAM_AUTHORITY_MISSING');
    return createTeamSync({home,space,teamId:space.teamId,...destination,lease,withCatalog,check,lifecycleService,readCatalog,...team});
  }
  if(space.kind!=='personal')return null;
  let children:readonly SyncRegistration[]=[],discovered:readonly LocalSyncRegistration[]=[],rawDiscovered:readonly LocalSyncRegistration[]=[];
  const hasPluginReference=(projectId:string,reference:{owner:string;collectionId?:string;assetId:string;version?:number})=>{
    check();
    const owner=discovered.find(row=>row.selection.plugin_uuid===reference.owner
      &&(reference.collectionId===undefined||row.selection.collection_id===reference.collectionId)
      &&typeof row.hasReference==='function');
    const result=owner?.hasReference?.(projectId,reference.assetId,reference.version)??false;check();return result;
  };
  const {artifacts,registrations:versions}=createPersonalFixedVersionBindings(home,space.spaceId,lease.userId,check,withCatalog,readCatalog);
  for (const version of versions) await version.refresh();
  const hasArtifact=(projectId:string,id:string,version?:number)=>artifacts.hasReference(projectId,{owner:'artifacts',assetId:id,version});
  const hasReference=(projectId:string,reference:Parameters<typeof hasPluginReference>[1])=>reference.owner==='artifacts'
    ? hasArtifact(projectId,reference.assetId,reference.version) : hasPluginReference(projectId,reference);
  const plugins=personalDocumentRegistrations(home,space.spaceId,lease.userId,check);
  plugins.push(createPersonalCharacterRegistration(home,space.spaceId,lease.userId,check));
  for(const plugin of plugins)await plugin.refresh();
  const catalog=createPersonalCatalogRegistration(home,space.spaceId,lease.userId,check,withCatalog,lifecycleService?{service:lifecycleService,refreshChildren:async()=>{for(const child of [...children,...rawDiscovered]){await child.refresh();check();}},assertChildrenSettled:projectId=>{const scoped=rawDiscovered.filter(row=>!row.coversProject||row.coversProject(projectId));assertProjectSyncChildren([...children,...scoped],projectId,check);assertPartitionPluginSyncSettled(home,projectId,check);}}:undefined);await catalog.refresh();
  // V4: which plugins each partition (personal included) has on is its own kind, applied only from the person's own records.
  const enablement=createPersonalEnablementRegistration(home,space.spaceId,lease.userId,check,withCatalog);
  await enablement.refresh();
  let service: LocalPersonalSync;
  const approvals=createProjectApprovalSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy());
  await approvals.refresh();
  const guidance=createProjectGuidanceSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy());
  await guidance.refresh();
  const acceptance=createAcceptanceSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy());
  await acceptance.refresh();
  // Carried out once the round is over: the devices' own halves of one publishing arrive apart, and acting between them would send a second copy.
  const published=new Set<string>(),settlePublished=()=>{const partitions=[...published];published.clear();publishingArrived(home,partitions);};
  const publishing=createPublishingSyncRegistration(home,space.spaceId,check,withCatalog,readCatalog,()=>service.policy(),
    partition=>{published.add(partition);if(!service.syncing)settlePublished();});
  await publishing.refresh();
  // Resolve active Home plugin installations read-only (never waking any plugin or creating home.db) so portable person settings sync automatically once plugins live in Home's install table.
  const personSettings = personSettingsInstallations(() => readHomePluginInstallations(home));
  const configuration = personalConfigRegistrations({ home, spaceId: space.spaceId, actor: lease.userId, authorize: check, catalog: withCatalog,
    ...(readCatalog ? { readCatalog } : {}), selected: () => service.policy(), personSettings,
    personSettingsRevision: () => JSON.stringify(databaseStamp(homeSqlitePath(home, 'home'))) });
  for (const registration of configuration) await registration.refresh();
  const projectConfiguration = new Set(PLATFORM_SYNC_COLLECTIONS
    .filter(row => row.owner === 'surfaces' || row.owner === 'home-layouts' || row.owner === 'attention').map(row => syncNamespace(row.selection)));
  // Enablement is partition metadata beside the catalog record, not content inside the partition: a recycle keeps its rows and holds its
  // records until restore (canUpload), so a received recycle hides nothing unsynced and never waits on it.
  children = [approvals, guidance, acceptance, publishing, ...versions, ...plugins,
    ...configuration.filter(row => projectConfiguration.has(syncNamespace(row.selection)))];
  const runtimeAuthority=personalRuntimeSyncAuthority({home,spaceId:space.spaceId,authorize:check,policy:()=>service.policy(),withCatalog,readCatalog,hasArtifact,hasReference});
  const tagGroup = (registration: SyncRegistration): SyncRegistration => ({
    ...registration,
    group: isPlatformSyncSelection(registration.selection) ? 'platform' : 'plugin',
  });
  const staticRegistrations = [{ ...catalog, restoreTier: 'catalog' as const }, enablement, approvals, guidance, acceptance, publishing, ...versions, ...plugins, ...configuration].map(tagGroup);
  const platformConfiguration = new Set(configuration.map(row => syncNamespace(row.selection)));
  service = new LocalPersonalSync({
    home,
    spaceId: space.spaceId,
    ...destination,
    authority: { ...lease, assertCurrent: check },
    registrations: staticRegistrations,
    // A plugin's fixed versions, and where they were published, are parts of 成果及固定版本: the person makes that one choice, never one each.
    follows: selection => selection.collection_id === fixedVersionsCollection.id || syncNamespace(selection) === syncNamespace(publishingSyncSelection) ? artifactSyncSelection : null,
    ...(discover
      ? {
          discover: async () => {
            await runtimeAuthority.refresh();
            rawDiscovered = (await discover(check)).filter(row => !platformConfiguration.has(syncNamespace(row.selection)));
            discovered = rawDiscovered.map(registration => tagGroup(runtimeAuthority.bind(registration)));
            return discovered;
          },
        }
      : {}),
  }, { home, readCatalog, check, ended: settlePublished, generation: discover?.generation, projectJournals: new Set([catalog, enablement, approvals, guidance, acceptance, publishing, ...versions].map(row => syncNamespace(row.selection)).concat([...projectConfiguration])),
    pluginWords: ns => discovered.find(row => syncNamespace(row.selection) === ns)?.readLocalePacks?.() ?? null,
    ownerRevision: ns => {
      const row: LocalSyncRegistration | undefined =
        [...staticRegistrations, ...discovered].find(row => syncNamespace(row.selection) === ns);
      return row?.settingsRevision?.() ?? null;
    },
    protectionRevision: ns => ns === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
    available: () => JSON.stringify(discovered.map(row => [syncNamespace(row.selection), row.available?.() !== false])) });
  return service;
}
