import { ACTION_ERROR_CODE, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog, readSyncReason, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { parsePartitionEnablementKey, validatePortablePartitionEnablement, validatePortableProject, validateProjectSyncKey } from "@molis-ai/molis-work-module-projects";
import { hasProtectedSyncPayloads, syncNamespace, type PersonalSync, type SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncJsonContent, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { createLazyFileSecretStore, createLocalPayloadProtection, ensureStorageSpace, sqliteErrorName } from "@molis-ai/molis-work-storage";
import type { SqliteReplica } from "@molis-ai/molis-work-sync-journal";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { catalogErrors } from "./catalog-lookup.js";
import {
  partitionEnablementHasProtectedData, projectCatalogHasProtectedData,
  withPartitionEnablementReplica, withProjectCatalogReplica,
} from "./catalog-schema.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { partitionEnablementSyncSelection, PLATFORM_SYNC_COLLECTIONS, projectCatalogSyncSelection } from "./platform-sync-catalog.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { fixedVersionsCollection } from "./plugin-sync-database.js";
import { assertProjectSyncChildren, type ProjectDeletionService } from "./project-deletion-service.js";
import { partitionMembersMoved } from "./project-workspace-actions.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

export const projectCatalogTitle = () => readWorkbenchText("workbench.settings-sync.project-catalog");
export const partitionEnablementTitle = () => readWorkbenchText("workbench.settings-sync.partition-enablement");

const PLATFORM_COLLECTION_TITLES: Readonly<Record<string, () => string>> = {
  "workbench.settings-sync.collection.artifacts-library": () => readWorkbenchText("workbench.settings-sync.collection.artifacts-library"),
  "workbench.settings-sync.collection.artifacts-process": () => readWorkbenchText("workbench.settings-sync.collection.artifacts-process"),
  "workbench.settings-sync.collection.publishing": () => readWorkbenchText("workbench.settings-sync.collection.publishing"),
  "workbench.settings-sync.collection.characters": () => readWorkbenchText("workbench.settings-sync.collection.characters"),
  "workbench.settings-sync.collection.project-approvals": () => readWorkbenchText("workbench.settings-sync.collection.project-approvals"),
  "workbench.settings-sync.collection.project-guidance": () => readWorkbenchText("workbench.settings-sync.collection.project-guidance"),
  "workbench.settings-sync.collection.acceptance": () => readWorkbenchText("workbench.settings-sync.collection.acceptance"),
  "workbench.settings-sync.collection.appearance": () => readWorkbenchText("workbench.settings-sync.collection.appearance"),
  "workbench.settings-sync.collection.surfaces": () => readWorkbenchText("workbench.settings-sync.collection.surfaces"),
  "workbench.settings-sync.collection.home-layouts": () => readWorkbenchText("workbench.settings-sync.collection.home-layouts"),
  "workbench.settings-sync.collection.home-pieces": () => readWorkbenchText("workbench.settings-sync.collection.home-pieces"),
  "workbench.settings-sync.collection.prompt-overrides": () => readWorkbenchText("workbench.settings-sync.collection.prompt-overrides"),
  "workbench.settings-sync.collection.blueprints": () => readWorkbenchText("workbench.settings-sync.collection.blueprints"),
  "workbench.settings-sync.collection.judgment-rules": () => readWorkbenchText("workbench.settings-sync.collection.judgment-rules"),
  "workbench.settings-sync.collection.person-settings": () => readWorkbenchText("workbench.settings-sync.collection.person-settings"),
  "workbench.settings-sync.collection.assistant-identity": () => readWorkbenchText("workbench.settings-sync.collection.assistant-identity"),
  "workbench.settings-sync.collection.attention": () => readWorkbenchText("workbench.settings-sync.collection.attention"),
};

const catalogTitles = new Map<string, () => string>([
  [syncNamespace(projectCatalogSyncSelection), projectCatalogTitle],
  [syncNamespace(partitionEnablementSyncSelection), partitionEnablementTitle],
  ...PLATFORM_SYNC_COLLECTIONS.flatMap(row => {
    const read = PLATFORM_COLLECTION_TITLES[row.title_key];
    return read ? [[syncNamespace(row.selection), read] as const] : [];
  }),
]);

type PluginWords = (namespace: string) => PluginTextReader | null;
type CollectionTitle = (namespace: string) => string | null;
type SyncStatus = ReturnType<PersonalSync["status"]>;
type SyncProblems = SyncStatus["error"];
type PresentedProblems = { error: string | null; problems: SyncProblems };
type SyncCollection = SyncStatus["collections"][number];
type PresentedItem<T> = T & { reason_code: string };
type PresentedCollection = SyncCollection & {
  conflicts: PresentedItem<SyncCollection["conflicts"][number]>[];
  failures: PresentedItem<SyncCollection["failures"][number]>[];
};

function localizedCollectionTitle(namespace: string | undefined, fallback: string, collectionTitle?: CollectionTitle, collectionId?: string): string {
  const platformTitle = namespace ? catalogTitles.get(namespace)?.() : undefined;
  if (platformTitle) return platformTitle;
  const discoveredTitle = namespace ? collectionTitle?.(namespace) : null;
  if (discoveredTitle) return discoveredTitle;
  const suffix = ` · ${fixedVersionsCollection.title}`;
  if ((collectionId === fixedVersionsCollection.id || collectionId === undefined) && fallback.endsWith(suffix)) {
    return `${fallback.slice(0, -fixedVersionsCollection.title.length)}${readWorkbenchText("workbench.settings-storage.fixed")}`;
  }
  return fallback;
}

export function presentSyncProblems(problems: SyncProblems, pluginWords: PluginWords, collectionTitle?: CollectionTitle): PresentedProblems {
  const error = problems?.map(({ code, collection, namespace, details }) => {
    const plugin = namespace ? () => pluginWords(namespace) : undefined;
    const message = readSyncReason(code, { count: details?.count, collection_id: details?.collection_id, plugin });
    const reasons = details?.reasons?.map(reason => readSyncReason(reason, { plugin })) ?? [];
    const title = collection ? localizedCollectionTitle(namespace, collection, collectionTitle) : (namespace && (catalogTitles.get(namespace)?.() ?? collectionTitle?.(namespace))) || "";
    return [title, message, ...reasons].filter(Boolean).join(" · ");
  }).join("\n") ?? null;
  return { error, problems };
}

export function presentSyncReason<T extends { reason: string; waiting?: boolean }>(item: T, plugin: () => ReturnType<PluginWords>) {
  const code = ACTION_ERROR_CODE.test(item.reason) ? item.reason : "sync.unavailable";
  return { ...item, reason_code: code, reason: readSyncReason(code, { waiting: item.waiting, plugin }) };
}

export function presentSyncStatus(status: SyncStatus, pluginWords: PluginWords, collectionTitle?: CollectionTitle): Omit<SyncStatus, "error" | "collections"> & PresentedProblems & { collections: PresentedCollection[] } {
  const collections = status.collections.map(row => {
    const namespace = syncNamespace(row.selection);
    const plugin = () => pluginWords(namespace);
    return {
      ...row, title: localizedCollectionTitle(namespace, row.title, collectionTitle, row.selection.collection_id),
      conflicts: row.conflicts.map(item => presentSyncReason(item, plugin)),
      failures: row.failures.map(item => presentSyncReason(item, plugin)),
    };
  });
  return { ...status, ...presentSyncProblems(status.error, pluginWords, collectionTitle), collections };
}

export interface CatalogSyncLifecycle { service: ProjectDeletionService; assertChildrenSettled(projectId: string): void; refreshChildren?(): Promise<void> }

/** Capabilities exist only during the final receiver callback, never during asynchronous preparation. */
export function catalogSyncLifecycle(home: string, check: () => void, withCatalog: LocalWebCatalogRunner, withReplica: <T>(run: (r: SqliteReplica) => T) => T, lifecycle?: CatalogSyncLifecycle): { authorizeLifecycle(key: string, recycled: boolean): void; withMutation: NonNullable<SyncRegistration["withMutation"]> } {
  const permits = new Map<string, boolean>();
  const authorizeLifecycle = (key: string, recycled: boolean) => {
    check();
    if (permits.get(key) !== recycled) throw catalogErrors.project_storage_invalid("Project lifecycle not authorized", { key: "workbench.sync-error.catalog-unavailable" });
  };
  const withMutation: NonNullable<SyncRegistration["withMutation"]> = async (scope, commit) => {
    check();
    const candidates = withReplica(r => {
      if (scope.kind === "receive") return r.inspectReceive(scope.event, { retry: scope.retry }) === "apply" ? [{ key: scope.event.key, value: scope.event.value }] : [];
      if (scope.kind === "reject-upload") return r.inspectRejectedUpload(scope.key, scope.operationId, scope.current) ? [{ key: scope.key, value: scope.current?.value ?? null }] : [];
      if (scope.kind === "resolve") {
        const view = r.inspectConflict?.(scope.key);
        if (view && (view.revision !== scope.revision || view.state !== scope.state)) throw catalogErrors.project_storage_invalid("Project conflict revision changed", { key: "common.error.sync-conflict-review" });
        return scope.choice === "remote" && view ? [{ key: scope.key, value: view.remote }] : [];
      }
      if (scope.kind === "restore-recovery") {
        const view = r.inspectRecovery?.(scope.id);
        if (view && view.revision !== scope.revision) throw catalogErrors.project_storage_invalid("Project recovery revision changed", { key: "common.error.conflict" });
        return view ? [{ key: view.key, value: view[scope.choice] }] : [];
      }
      return r.conflicts().filter(c => c.waiting).flatMap(c => { const view = r.inspectConflict?.(c.key); return view ? [{ key: c.key, value: view.remote }] : []; });
    });
    const changes = await withCatalog({ homeDirectory: home }, catalog => candidates.filter(c => scope.kind === "reject-upload"
      ? catalog.recycle.isRecycled(c.key) !== (c.value === null)
      : c.value === null || catalog.recycle.isRecycled(c.key)).sort((a, b) => a.key.localeCompare(b.key)));
    check();
    if (!changes.length) return commit();
    if (!lifecycle) throw catalogErrors.project_storage_invalid("Project lifecycle service unavailable", { key: "workbench.sync-error.catalog-unavailable" });
    await lifecycle.refreshChildren?.();
    check();
    const enter = async (index: number): Promise<ReturnType<typeof commit>> => {
      const change = changes[index];
      if (!change) { check(); for (const c of changes) permits.set(c.key, c.value === null); try { return commit(); } finally { permits.clear(); } }
      return lifecycle.service.admitSync(home, change.key, change.value === null, check, () => {
        // Refusal reconciliation changes catalog visibility and keeps all child owner contents and journals.
        if (scope.kind !== "reject-upload") lifecycle.assertChildrenSettled(change.key);
      }, () => enter(index + 1));
    };
    return enter(0);
  };
  return { authorizeLifecycle, withMutation };
}

function rethrowCatalogBusy(error: unknown) {
  const code = errorCode(error);
  const name = sqliteErrorName(error);
  if (name === "SQLITE_BUSY" || name === "SQLITE_LOCKED" || code === "storage.catalog_probe_busy") throw error;
}

/** Project facts are owned by Projects, not by Goals or a synthetic plugin. No discovery or network side effects. */
export function createPersonalCatalogRegistration(home: string, spaceId: string, userId: string, authorize: () => void, withCatalog: LocalWebCatalogRunner, lifecycle?: CatalogSyncLifecycle): SyncRegistration {
  authorize();
  const space = ensureStorageSpace(home);
  if (space.kind === "local" || space.spaceId !== spaceId || (space.kind === "personal" && space.ownerUserId !== userId)) {
    throw new ActionError("catalog.sync_project_scope", "Project catalog sync space mismatch", { kind: "forbidden", text_key: "common.error.forbidden" });
  }
  const selection = projectCatalogSyncSelection, team = space.kind === "team";
  const namespace = syncNamespace(selection), options = { spaceId, authorize, excludedProjectIds: [PERSONAL_SPACE_PROJECT_ID], team };
  let available = true;
  const protection = createLocalPayloadProtection({
    secrets: createLazyFileSecretStore(home), keyRef: "system:sync:project-catalog:payload:v1", scope: JSON.stringify([spaceId, namespace]), authorize,
    hasProtectedData: () => projectCatalogHasProtectedData(home) || hasProtectedSyncPayloads(home, namespace),
  });
  const admission = catalogSyncLifecycle(home, authorize, withCatalog, run => withProjectCatalogReplica(home, authorize, protection, run), lifecycle);
  const followCatalog = async (projectId: string, before: readonly string[], after: readonly string[]) => {
    authorize();
    if (before.length !== after.length || before.some((plugin, index) => plugin !== after[index])) {
      await withCatalog({ homeDirectory: home }, catalog => { authorize(); catalog.noteSyncedPluginMembership(); });
      authorize();
      partitionMembersMoved(home, projectId, before, after);
      pluginPagesFor(home).events.directory(projectId);
      await existingPartitionPluginHost(home)?.refresh(projectId);
    } else pluginPagesFor(home).events.directory(projectId);
  };
  const withReplica = <T>(run: (replica: SqliteReplica) => T) => {
    authorize();
    if (!available) throw catalogErrors.sync_catalog_unavailable("Project catalog sync unavailable", { key: "workbench.sync-error.catalog-unavailable" });
    return withProjectCatalogReplica(home, authorize, protection, run, admission.authorizeLifecycle, team ? (id, before, after) => {
      void followCatalog(id, before, after).catch(error => hostLog.warn("projects", "team_catalog_refresh_failed", error, { project_id: id }));
    } : undefined);
  };
  const teamSpaceId = team ? space.spaceId : undefined;
  const teamPolicy: Pick<SyncRegistration, "nextConflictedUpload" | "reconcileRejectedUpload"> = teamSpaceId ? {
    nextConflictedUpload: excludeKeys => withReplica(replica => replica.nextConflictedUpload(excludeKeys)),
    async reconcileRejectedUpload(key, operationId, current, check) {
      check(); validateProjectSyncKey(key, options);
      if (current && current.value !== null) validatePortableProject(key, current.value, options);
      return admission.withMutation({ kind: "reject-upload", key, operationId, current }, () => {
        check(); return withReplica(replica => replica.reconcileRejectedUpload(key, operationId, current));
      });
    },
  } : {};
  return {
    withMutation: admission.withMutation, selection, locate: key => "/projects/" + encodeURIComponent(key) + "/settings/general", title: projectCatalogTitle(), available: () => available, protection, withReplica,
    ...(teamSpaceId ? teamPolicy : { content: createSyncJsonContent({ spaceId, authorize }) }),
    async refresh() {
      authorize();
      try { await withCatalog({ homeDirectory: home }, () => {}); withProjectCatalogReplica(home, authorize, protection, () => {}); available = true; }
      catch (error) {
        authorize();
        rethrowCatalogBusy(error);
        available = false;
      }
    },
    async prepare(event, receiveOptions) {
      validateProjectSyncKey(event.key, options);
      if (event.value === null) return;
      const value = validatePortableProject(event.key, event.value, options);
      if (withProjectCatalogReplica(home, authorize, protection, r => r.inspectReceive(event, receiveOptions)) !== "apply") return;
      await withCatalog({ homeDirectory: home }, async catalog => {
        authorize();
        if (catalog.recycle.isRecycled(event.key)) {
          try { catalog.recycle.inspect(event.key); return; }
          catch (error) { if (errorCode(error) !== "catalog.recycle_missing") throw error; }
        }
        if (catalog.listPartitions().some(p => p.project_id === event.key)) return;
        const input = { project_id: event.key, display_name: value.project.title, actor_id: userId };
        if (catalog.recycle.isRecycled(event.key)) await catalog.prepareSyncedProjectRestore(input, authorize, teamSpaceId);
        else await catalog.ensureSyncedProject(input, authorize, teamSpaceId);
        authorize();
      });
      authorize();
    },
    async pendingPurgeKeys() {
      authorize();
      return withCatalog({ homeDirectory: home }, catalog => {
        authorize();
        return catalog.recycle.list().filter(row => !catalog.recycle.isStagedCopy(row.project_id)).map(row => row.project_id);
      });
    },
    async finalizePurged(event, serverPurgedAt, check) {
      check();
      validateProjectSyncKey(event.key, options);
      if (event.value !== null || !Number.isSafeInteger(serverPurgedAt) || serverPurgedAt <= 0) {
        throw catalogErrors.project_storage_invalid("Missing remote purge receipt", { key: "workbench.personal.error.purge-unconfirmed" });
      }
      const projectId = event.key;
      const idempotencyKey = `sync-purge:${spaceId}:${projectId}:${event.revision}:${serverPurgedAt}`;
      const currentHead = withReplica(replica => replica.head(projectId));
      if (event.revision < currentHead) throw catalogErrors.project_storage_invalid("Stale remote purge revision", { key: "workbench.personal.error.purge-unconfirmed" });
      const state = await withCatalog({ homeDirectory: home }, catalog => {
        check();
        const existing = catalog.findProjectDeletion(userId, idempotencyKey);
        if (existing) return "replay" as const;
        if (!catalog.recycle.isRecycled(projectId) || catalog.recycle.isStagedCopy(projectId)) return "skip" as const;
        try { catalog.recycle.inspect(projectId); return "finalize" as const; }
        catch (error) { if (errorCode(error) === "catalog.recycle_missing") return "skip" as const; throw error; }
      });
      check();
      if (state === "skip") return false;
      if (!lifecycle) throw catalogErrors.project_storage_invalid("Project lifecycle service missing", { key: "workbench.personal.error.purge-unconfirmed" });
      const catalogOwner: SyncRegistration = { selection, title: projectCatalogTitle(), available: () => available, refresh: async () => {}, prepare: async () => {}, withReplica };
      const result = await lifecycle.service.finalizeExpiredPersonalProject(
        home,
        { project_id: projectId, actor_id: userId, idempotency_key: idempotencyKey, server_purged_at: serverPurgedAt },
        {
          authorize: check,
          refreshChildren: lifecycle.refreshChildren,
          assertChildrenSettled: targetProjectId => {
            check();
            assertProjectSyncChildren([catalogOwner], targetProjectId, check);
            lifecycle.assertChildrenSettled(targetProjectId);
          },
        },
      );
      check();
      return !result.replayed;
    },
  };
}

/**
 * The person's partition enablement list (V4, S-sync-enablement-own-choice), personal space included. A received record turns a
 * plugin on or off (「停用」) in a partition that is already here; it never creates a partition or installs a package. A record for
 * a partition not here yet waits for the catalog; one for a package not installed here takes effect once it is installed.
 */
export function createPersonalEnablementRegistration(home: string, spaceId: string, userId: string, authorize: () => void, withCatalog: LocalWebCatalogRunner): SyncRegistration {
  authorize();
  const space = ensureStorageSpace(home);
  if (space.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== userId) {
    throw new ActionError("actions.forbidden", "Plugin enablement sync space mismatch", { text_key: "common.error.forbidden" });
  }
  const selection = partitionEnablementSyncSelection, namespace = syncNamespace(selection), options = { spaceId, authorize, actorId: userId };
  let available = true;
  const protection = createLocalPayloadProtection({
    secrets: createLazyFileSecretStore(home), keyRef: "system:sync:partition-enablement:payload:v1", scope: JSON.stringify([spaceId, namespace]), authorize,
    hasProtectedData: () => partitionEnablementHasProtectedData(home) || hasProtectedSyncPayloads(home, namespace),
  });
  const withReplica = <T>(run: Parameters<SyncRegistration["withReplica"]>[0]) => withPartitionEnablementReplica(home, authorize, protection, userId, run) as T;
  /**
   * What runs follows the committed record: cached membership reads start over, then the partition (or every open one) reconciles.
   * The record is already committed, so a failure here is logged and never reported as a failed receive (that would retry a done change).
   */
  const followMembership = async (partitionId?: string) => {
    try {
      await withCatalog({ homeDirectory: home }, catalog => catalog.noteSyncedPluginMembership()); authorize();
      const host = existingPartitionPluginHost(home);
      if (partitionId) await host?.refresh(partitionId); else await host?.refreshOpen();
    } catch (error) { hostLog.warn("plugins", "partition_refresh_after_enablement_sync_failed", error); }
  };
  return {
    selection, title: partitionEnablementTitle(), dependencies: [projectCatalogSyncSelection], available: () => available, protection, content: createSyncJsonContent({ spaceId, authorize }),
    locate: key => { const { partition_id } = parsePartitionEnablementKey(key, options); return "/projects/" + encodeURIComponent(partition_id) + "/settings/plugins"; },
    async refresh() {
      authorize();
      try { await withCatalog({ homeDirectory: home }, () => {}); withPartitionEnablementReplica(home, authorize, protection, userId, () => {}); available = true; }
      catch (error) {
        authorize();
        rethrowCatalogBusy(error);
        available = false;
      }
    },
    withReplica(run) { authorize(); if (!available) throw catalogErrors.sync_enablement_unavailable("Plugin enablement sync unavailable", { key: "workbench.sync-error.enablement-unavailable" }); return withReplica(run); },
    async prepare(event) {
      const { partition_id } = parsePartitionEnablementKey(event.key, options);
      if (event.value === null) return;
      validatePortablePartitionEnablement(event.key, event.value, options);
      try { await withCatalog({ homeDirectory: home }, catalog => { authorize(); catalog.assertPartitionEnablementReady(partition_id); }); }
      finally { authorize(); }
    },
    async withMutation(scope, commit) {
      authorize(); const result = commit();
      await followMembership(scope.kind === "receive" ? parsePartitionEnablementKey(scope.event.key, options).partition_id : undefined);
      return result;
    },
  };
}
