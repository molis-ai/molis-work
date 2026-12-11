import type { StorageSpace, TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import { readStorageSpace } from '@molis-ai/molis-work-storage';
import { syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { watchTeamHints } from './team-realtime-socket.js';
import { createPersonalCatalogRegistration } from './personal-catalog-sync.js';
import { createProjectGuidanceSyncRegistration } from './personal-project-approval-sync.js';
import { assertProjectSyncChildren } from './project-sync-children.js';
import { LocalPersonalSync } from './personal-sync-settings-status.js';
import { pluginPagesFor } from './plugin-page-authority.js';
import { invalidateProjectPluginMembership } from './project-catalog.js';
import { partitionMembersMoved } from './project-workspace-actions.js';
import { existingPartitionPluginHost } from './partition-plugin-host.js';
import { refreshHomeProjectPackages } from './home-side.js';
import { hostLog } from './host-log.js';
import type { PersonalAccountLease } from './personal-auth.js';
import type { ProjectDeletionService } from './project-deletion-service.js';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';
import type { LocalWebCatalogRunner } from './web-project-settings.js';

/** Only these project owners publish tenant data. Personal stores and runtime plugin discovery
 * stay outside this assembly, including during settings refresh and conflict recovery. */
export async function createTeamSync(input: {
  home: string; space: StorageSpace; teamId: string; lease: PersonalAccountLease; endpoint: string;
  check(): void; readOnly?(): void; revoke(reason: TeamRevocationCode): Promise<void> | void;
  withCatalog: LocalWebCatalogRunner; readCatalog?: SyncCatalogReader; lifecycleService?: ProjectDeletionService;
}) {
  const {home, space, teamId, lease, endpoint, withCatalog, readCatalog} = input;
  let revoked: TeamRevocationCode | undefined;
  const check = () => {
    if (revoked) throw new Error(revoked);
    input.check();
  };
  check();
  const descriptor = readStorageSpace(home);
  if (descriptor?.kind !== 'team' || descriptor.spaceId !== space.spaceId || descriptor.teamId !== teamId
    || descriptor.issuer !== lease.authOrigin || descriptor.applicationId !== lease.applicationId) throw new Error('SPACE_OWNERSHIP_MISMATCH');
  let service: LocalPersonalSync;
  const guidance = createProjectGuidanceSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy(), true);
  const catalog = createPersonalCatalogRegistration(home, space.spaceId, lease.userId, check, withCatalog, 'molis',
    input.lifecycleService ? {
      service: input.lifecycleService, refreshChildren: () => guidance.refresh(),
      assertChildrenSettled: id => assertProjectSyncChildren([guidance], id, check),
    } : undefined, (projectId, before, after, membershipChanged) => {
      check();
      if (membershipChanged) invalidateProjectPluginMembership(home);
      try {
        if (!membershipChanged) {
          pluginPagesFor(home).events.directory(projectId);
          return;
        }
        const moved = partitionMembersMoved(home, projectId, before, after);
        pluginPagesFor(home).events.directory(projectId);
        if (moved.packages) {
          void refreshHomeProjectPackages(home, projectId, check)
            ?.catch(error => hostLog.warn('projects', 'team_plugin_membership_refresh_failed', error, { project_id: projectId }));
        }
      } catch (error) {
        hostLog.warn('projects', 'team_plugin_membership_refresh_failed', error, { project_id: projectId });
      }
      void existingPartitionPluginHost(home)?.refresh(projectId)
        .catch(error => hostLog.warn('projects', 'team_plugin_membership_refresh_failed', error, { project_id: projectId }));
    });
  // The tenant Worker admits inspectable project DTOs only. Opaque blob encodings have no team owner here.
  const inline = ({content: _content, ...owner}: SyncRegistration): SyncRegistration => ({...owner, group: 'platform'});
  const registrations = [inline({...catalog,restoreTier:'catalog'}),inline(guidance)];
  for (const registration of registrations) { await registration.refresh(); check(); }
  service = new LocalPersonalSync({
    home, spaceId: space.spaceId, endpoint, registrations,
    subscribeChanges: (signal, wake) => watchTeamHints({ endpoint, teamId, lease: { ...lease, assertCurrent: check } }, signal, wake),
    authority: {...lease, assertCurrent: check, team: {id: teamId, readOnly: input.readOnly, revoke(reason) {
      if (revoked) return;
      revoked = reason;
      service.close();
      return input.revoke(reason);
    }}},
  }, {
    home, readCatalog, check, available: () => '', projectJournals: new Set(registrations.map(r => syncNamespace(r.selection))),
    changed: () => pluginPagesFor(home).events.syncStatus(),
    protectionRevision: ns => ns === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
  });
  return service;
}
