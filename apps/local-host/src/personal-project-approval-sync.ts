import { syncOwnerConnection } from './sync-owner-connections.js';
import { pagedPartitionedReplica } from './sync-partition-pages.js';
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { syncNamespace, type SyncRegistration, type SyncSelection } from "@molis-ai/molis-work-module-sync-replication";
import { ACCEPTANCE_JOURNAL, acceptanceReplica } from "@molis-ai/molis-work-module-acceptance";
import { PROJECT_GUIDANCE_JOURNAL, projectGuidanceReplica } from "@molis-ai/molis-work-module-projects";
import { PROJECT_APPROVALS_JOURNAL, projectApprovalReplica } from "@molis-ai/molis-work-service-permissions";
import type { ReplicaDatabase, SqliteReplica } from "@molis-ai/molis-work-sync-journal";
import { PUBLISHING_JOURNAL, publishingReplica } from "./publishing-replica.js";
import { createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import { readDatabaseSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import { forwardConflictPages, stableScopeConflictPages } from "@molis-ai/molis-work-sync-journal";
import { LocalProjectDatabase } from "./project-database.js";
import { PLATFORM_SYNC_COLLECTIONS, projectApprovalSyncSelection, type PlatformSyncCollection } from "./platform-sync-catalog.js";
import type { SyncCatalogReader } from "./personal-runtime-sync-authority.js";
import { projectSyncMap, teamProjectSyncMap } from "./project-sync-catalog.js";
import { PERSONAL_SPACE_PROJECT_ID } from './personal-space.js';
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

type Selected = () => { revision: number; selections: readonly SyncSelection[] };

/** Rules and immutable decision history have their own opt-in user selection, independent of the Goals installation. */
export function createProjectApprovalSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Selected): SyncRegistration {
  return projectPlatformSyncRegistration({ owner: "project-approvals", journal: PROJECT_APPROVALS_JOURNAL, replica: projectApprovalReplica,
    locate: project => "/settings/authorizations?view=project-rules&project=" + encodeURIComponent(project) },
  home, spaceId, check, withCatalog, readCatalog, selected);
}

/** A project's guidance (contract-design §9) has its own opt-in selection, whichever plugins the project enables. */
export function createProjectGuidanceSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Selected, teamSpaceId?:string): SyncRegistration {
  check();
  const homeSpace=readStorageSpace(home);
  const team=homeSpace?.kind==='team'?homeSpace:undefined;
  if(team&&team.spaceId!==spaceId||teamSpaceId!==undefined&&team?.spaceId!==teamSpaceId)
    throw new ActionError('actions.forbidden','Project guidance team space mismatch', { text_key: 'common.error.forbidden' });
  return projectPlatformSyncRegistration({ owner: "project-guidance", journal: PROJECT_GUIDANCE_JOURNAL, replica: projectGuidanceReplica,
    locate: project => "/projects/" + encodeURIComponent(project) + "/settings/guidance" },
  home, spaceId, check, withCatalog, readCatalog, selected, team);
}

/**
 * A project's requirements and acceptance (contract-design §10.5): one key per subject, its own opt-in selection, and the approvals
 * collection selected with it, since a decision made through the trusted-decision entry counts only once its record has come too.
 */
export function createAcceptanceSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Selected): SyncRegistration {
  return projectPlatformSyncRegistration({ owner: "acceptance", journal: ACCEPTANCE_JOURNAL, replica: acceptanceReplica, keyLength: 5, dependencies: [projectApprovalSyncSelection],
    locate: project => "/projects/" + encodeURIComponent(project) },
  home, spaceId, check, withCatalog, readCatalog, selected);
}

/** Publishing (batch 111-1): the personal space's targets and each project's references. `arrived`: a partition whose records changed. */
export function createPublishingSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Selected, arrived: (partitionId: string) => void): SyncRegistration {
  return projectPlatformSyncRegistration({ owner: "publishing", journal: PUBLISHING_JOURNAL, replica: publishingReplica, keyLength: 4, onMutated: arrived,
    locate: project => "/projects/" + encodeURIComponent(project) },
  home, spaceId, check, withCatalog, readCatalog, selected);
}

/**
 * One platform collection kept in each project's library under the person's selection of it: one key per project
 * (`[project, journal, project]`), or, with `keyLength`, one per object of a project (`[project, journal, …]`).
 */
export function projectPlatformSyncRegistration(owner: {
  readonly owner: PlatformSyncCollection["owner"]; readonly journal: string; locate(projectId: string): string;
  readonly keyLength?: number; readonly dependencies?: readonly SyncSelection[];
  readonly onMutated?: (projectId: string) => void;
  replica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void, title: string): SqliteReplica;
}, home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner, readCatalog: SyncCatalogReader | undefined,
  selected: Selected, team?:StorageSpace): SyncRegistration {
  const denied = () => new ActionError("actions.forbidden", `Project or sync authority changed for ${owner.owner}`, { text_key: 'workbench.personal.error.sync-access-changed' });
  const { selection, title } = PLATFORM_SYNC_COLLECTIONS.find(row => row.owner === owner.owner)!;
  const namespace = syncNamespace(selection);
  const validateJournal = stableScopeConflictPages();
  const borrow = syncOwnerConnection<LocalProjectDatabase>();
  const catalog = () => {
    check();
    if (!readCatalog) throw denied();
    return readCatalog(team?teamProjectSyncMap:projectSyncMap);
  };
  const keyProject = (key: string) => {
    let found: unknown;
    try { found = JSON.parse(key); } catch { throw denied(); }
    if (!Array.isArray(found) || typeof found[0] !== "string" || found[1] !== owner.journal
      || team&&found[0]===PERSONAL_SPACE_PROJECT_ID) throw denied();
    if (owner.keyLength === undefined ? found.length !== 3 || found[0] !== found[2] : found.length !== owner.keyLength || !found.slice(2).every(part => typeof part === "string" && part)) throw denied();
    return found[0];
  };
  const requireSelected = () => {
    check();
    const current = selected();
    if (!current.selections.some(row => syncNamespace(row) === namespace)) throw denied();
  };
  const project = (id: string, passive = false) => {
    const row = catalog().get(id);
    if (!row || !passive && row.recycled) {
      if(team&&!passive)throw new ActionError('actions.service_unavailable','Catalog has not received an available project revision', { text_key: 'workbench.personal.error.project-pending' });
      throw denied();
    }
    return row;
  };
  return {
    selection, title, ...(owner.dependencies ? { dependencies: owner.dependencies } : {}),
    ...(team?{}:{content:createSyncJsonContent({ spaceId, authorize: requireSelected })}),
    locate: key => owner.locate(keyProject(key)),
    async refresh() { check(); await withCatalog({ homeDirectory: home }, () => undefined); check(); },
    withReplica(run) {
      check();
      return run(pagedPartitionedReplica({
        home, namespace, authorize: check, partition: keyProject, projectPartition: id => id,
        projectPartitions: () => [...catalog().keys()], projectAbsent: id => !catalog().has(id),
        partitionTitle: id => project(id).display_name,
        partitions: () => [...catalog()].filter(([, row]) => !row.recycled).map(([id]) => id),
        withPartition(id, operation, passive) {
          const before = project(id, passive);
          const authorize = () => {
            check();
            if (!passive) requireSelected();
            if (project(id, passive).database_path !== before.database_path) throw denied();
          };
          authorize();
          const { db: store, release } = borrow(before.database_path, () => new LocalProjectDatabase(before.database_path, { existingOnly: true }), before.database_path);
          let mutated = false;
          let result: ReturnType<typeof operation>;
          try {
            const bound=readDatabaseSpace(store.db);
            if(bound?.spaceId!==spaceId||team&&(bound.kind!==team.kind||bound.teamId!==team.teamId||bound.issuer!==team.issuer
              ||bound.applicationId!==team.applicationId||bound.ownerUserId!==team.ownerUserId))throw denied();
            const base = owner.replica(store.replicationDatabase, id, spaceId, authorize, before.display_name);
            validateJournal(id, base);
            const tracked: SqliteReplica = owner.onMutated ? forwardConflictPages(base, {
              ...base,
              receive(event, options) {
                base.receive(event, options);
                mutated = true;
              },
              resolve(key, choice, expectedRevision, expectedState) {
                base.resolve(key, choice, expectedRevision, expectedState);
                mutated = true;
              },
              ...(base.restoreRecovery ? {
                restoreRecovery(recoveryId, choice, expectedRevision) {
                  base.restoreRecovery!(recoveryId, choice, expectedRevision);
                  mutated = true;
                },
              } : {}),
            }) : base;
            result = operation(tracked);
          } finally { release(); }
          if (mutated) owner.onMutated?.(id);
          return result;
        },
      }));
    },
    async prepare(event) {
      requireSelected();
      project(keyProject(event.key));
      requireSelected();
    },
  };
}
