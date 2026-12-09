import type { StorageSpace, TeamRevocationCode } from '@molis-ai/molis-work-contracts/platform/storage';
import { readStorageSpace } from '@molis-ai/molis-work-storage';
import { syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { watchTeamCopyEnablement } from './team-copy-enablement.js';
import { header, withCopyStage } from './team-copy-stage.js';
import { teamCopyRegistrations } from './team-copy-sync.js';
import { watchTeamHints } from './team-realtime-socket.js';
import { createPersonalCatalogRegistration } from './personal-catalog-sync.js';
import { createProjectGuidanceSyncRegistration } from './personal-project-approval-sync.js';
import { assertProjectSyncChildren } from './project-sync-children.js';
import { LocalPersonalSync } from './personal-sync-settings-status.js';
import { pluginPagesFor } from './plugin-page-authority.js';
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
  const children:SyncRegistration[]=[guidance];
  const catalog = createPersonalCatalogRegistration(home, space.spaceId, lease.userId, check, withCatalog, 'molis',
    input.lifecycleService ? {
      service: input.lifecycleService, refreshChildren: () => guidance.refresh(),
      assertChildrenSettled: id => assertProjectSyncChildren(children, id, check),
    } : undefined);
  // The tenant Worker admits inspectable project DTOs only. Opaque blob encodings have no team owner here.
  const inline = ({content: _content, ...owner}: SyncRegistration): SyncRegistration => ({...owner, group: 'platform'});
  children.push(...teamCopyRegistrations(home,space.spaceId,check,withCatalog,readCatalog,catalog.selection));
  const registrations = [inline({...catalog,restoreTier:'catalog'}),...children.map(inline)];
  for (const registration of registrations) { await registration.refresh(); check(); }
  let stopWatching:(()=>void)|undefined;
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
    closed:()=>stopWatching?.(),home, readCatalog, check, available: () => '', projectJournals: new Set(registrations.map(r => syncNamespace(r.selection))),
    changed: () => pluginPagesFor(home).events.syncStatus(),
    protectionRevision: ns => ns === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
  });
  stopWatching=watchTeamCopyEnablement(home,project=>{
    const pending=withCopyStage(home,space.spaceId,check,db=>db.prepare('SELECT 1 FROM team_copy_items WHERE journal=? AND key=? AND restored=0').get(header,JSON.stringify([project])));
    if(pending)queueMicrotask(()=>{if(!revoked)void service.run().catch(()=>{/* Sync status retains transport and admission errors. */});});
  });
  return service;
}
