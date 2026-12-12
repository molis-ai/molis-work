import type { StorageSpace, TeamRevocationCode } from "@molis-ai/molis-work-contracts/platform/storage";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { syncNamespace } from "@molis-ai/molis-work-module-sync-replication";
import { createPersonalCatalogRegistration } from "./personal-catalog-sync.js";
import { createProjectGuidanceSyncRegistration } from "./personal-project-approval-sync.js";
import { assertProjectSyncChildren } from "./project-sync-children.js";
import { LocalPersonalSync } from "./personal-sync-settings-status.js";
import { watchTeamHints } from "./team-realtime-socket.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import type { SyncCatalogReader } from "./personal-runtime-sync-authority.js";
import type { ProjectDeletionService } from "./project-deletion-service.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

/** Only the catalog and project guidance participate in the inspectable tenant transport. */
export async function createTeamSync(input: {
  home: string; space: StorageSpace; teamId: string; endpoint: string; localOrigin?: string; lease: PersonalAccountLease;
  check(): void; readOnly(): void; revoke(reason: TeamRevocationCode): void | Promise<void>;
  withCatalog: LocalWebCatalogRunner; readCatalog?: SyncCatalogReader; lifecycleService?: ProjectDeletionService;
}): Promise<LocalPersonalSync> {
  const { home, space, teamId, endpoint, lease, withCatalog, readCatalog } = input;
  let revoked: TeamRevocationCode | undefined;
  const check = () => {
    if (revoked) throw new Error(revoked);
    lease.assertCurrent();
    input.check();
  };
  check();
  const descriptor = readStorageSpace(home);
  if (descriptor?.kind !== "team" || descriptor.spaceId !== space.spaceId || descriptor.teamId !== teamId
    || descriptor.issuer !== lease.authOrigin || descriptor.applicationId !== lease.applicationId)
    throw new Error("SPACE_OWNERSHIP_MISMATCH");
  let service: LocalPersonalSync;
  const guidance = createProjectGuidanceSyncRegistration(home, space.spaceId, check, withCatalog, readCatalog, () => service.policy(), space.spaceId);
  const catalog = createPersonalCatalogRegistration(home, space.spaceId, lease.userId, check, withCatalog, input.lifecycleService ? {
    service: input.lifecycleService,
    refreshChildren: () => guidance.refresh(),
    assertChildrenSettled: projectId => assertProjectSyncChildren([guidance], projectId, check),
  } : undefined);
  const registrations = [{ ...catalog, restoreTier: "catalog" as const }, guidance];
  for (const registration of registrations) {
    await registration.refresh();
    check();
  }
  service = new LocalPersonalSync({
    home, spaceId: space.spaceId, endpoint, localOrigin: input.localOrigin, registrations,
    subscribeChanges: (signal, notify) => watchTeamHints({ endpoint, teamId, lease: { ...lease, assertCurrent: check } }, signal, notify),
    authority: { ...lease, assertCurrent: check, team: { id: teamId, readOnly: input.readOnly, revoke(reason) {
      if (revoked) return;
      revoked = reason;
      service.close();
      return input.revoke(reason);
    } } },
  }, {
    home, readCatalog, check, available: () => "",
    projectJournals: new Set(registrations.map(registration => syncNamespace(registration.selection))),
    protectionRevision: namespace => namespace === syncNamespace(catalog.selection) ? catalog.protection?.accessRevision?.() ?? null : null,
  });
  return service;
}
