import type { SyncHistoryProjection } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import { PERSONAL_SPACE_PROJECT_ID, ACTION_ERROR_TEXT_KEYS, ActionError, isSearchEntriesSource, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type ActionMetadata } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SyncMutation, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { ProjectCopyOwner } from "@molis-ai/molis-work-contracts/services/placement";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { SHELF_PLUGIN_ID } from "@molis-ai/molis-work-module-shelf/surface";
import { bindRuntimeSyncCollection, syncNamespace, type RuntimeSyncCollection, type SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { installIdentity, type PluginHostLifecycle } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind, isRecord, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { ensureStorageSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import { pluginNameWords, pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { cachedSyncCatalog } from "./catalog-lookup.js";
import { needsOwnerProjection, passivePartitionSync, servesSyncCollection } from "./declared-plugin-sync.js";
import { readHomePluginInstallations } from "./effective-plugin-manifests.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { partitionChanged } from "./partition-plugin-host.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { serviceSwitchedOff } from "./permission-host.js";
import { projectApprovalSyncSelection } from "./platform-sync-catalog.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import type { PluginPlatform } from "./plugin-platform.js";
import { keptVersionsChanged } from "./plugin-route-operations.js";
import { fixedVersionsCollection, keepsFixedVersions, withPluginSyncAuthority, type PluginSyncCollectionIdentity } from "./plugin-sync-database.js";
import type { HostAuthorizationAccess, HostHomeParts, HostPluginReach } from "./project-host-ports.js";
import { runningProjectPluginPlatforms } from "./project-plugin-state.js";
import { hasApprovalOutcomes } from "./project-replication-content.js";
import type { SpaceWebSurface } from "./space-web-server.js";
import { pagedPartitionedReplica } from "./sync-owner-connections.js";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

// ── Host-only runtime sync namespacing & replica scoping ─────────────────────────────────────────────────────────────

export interface RuntimeSyncScope { spaceId: string; projectId: string | null }
const invalidSyncScope = () => new ActionError("actions.input_invalid", "Sync content belongs to another space or project", { text_key: "common.error.invalid" });

export function runtimeSyncKey(key: string): { projectId: string | null; key: string } {
  let value: unknown;
  try { value = JSON.parse(key); } catch { throw invalidSyncScope(); }
  if (!Array.isArray(value) || value.length !== 2 || (value[0] !== null && (typeof value[0] !== "string" || !value[0] || value[0].length > 80))
    || typeof value[1] !== "string" || !value[1] || key.length > 500 || JSON.stringify(value) !== key) throw invalidSyncScope();
  return { projectId: value[0], key: value[1] };
}

export function runtimeSyncValue(scope: RuntimeSyncScope, value: unknown): unknown {
  if (value === null) return null;
  return { sync_runtime: 1, spaceId: scope.spaceId, projectId: scope.projectId, value };
}

export function readRuntimeSyncValue(scope: RuntimeSyncScope, value: unknown): unknown {
  if (value === null) return null;
  if (!isRecord(value) || Object.keys(value).sort().join(",") !== "projectId,spaceId,sync_runtime,value"
    || !("sync_runtime" in value) || value.sync_runtime !== 1 || !("spaceId" in value) || value.spaceId !== scope.spaceId
    || !("projectId" in value) || value.projectId !== scope.projectId || !("value" in value) || value.value === null) throw invalidSyncScope();
  return value.value;
}

function scopeLocation(target: string | null, projectId: string | null): string | null {
  if (!target || !projectId) return target;
  return target.startsWith("/?") ? `/projects/${encodeURIComponent(projectId)}${target}` : target;
}

/** Host-only namespacing. The owner receives its original key/value and never a request-selected project identity. */
export function scopeRuntimeReplica(source: SyncReplicaAdapter, scope: RuntimeSyncScope, committed?: () => void): SyncReplicaAdapter {
  const change = <T>(run: () => T): T => {
    const result = run();
    committed?.();
    return result;
  };
  const waitingCount = () => {
    try { return source.conflicts().filter(row => row.waiting).length; }
    catch { return undefined; }
  };
  const wrapKey = (key: string) => { const wire = JSON.stringify([scope.projectId, key]); runtimeSyncKey(wire); return wire; };
  const localKey = (key: string) => { const parsed = runtimeSyncKey(key); if (parsed.projectId !== scope.projectId) throw invalidSyncScope(); return parsed.key; };
  const mutation = (value: SyncMutation) => ({ ...value, key: wrapKey(value.key), value: runtimeSyncValue(scope, value.value) });
  return {
    ...(source.conflictWindow ? { conflictWindow(query) {
      const result = source.conflictWindow!({ after: query.after, partition: scope.projectId });
      for (const row of result.conflicts) localKey(row.key);
      return result;
    } } : {}),
    ...(source.statusRevision ? { statusRevision: () => source.statusRevision!() } : {}),
    authorizeKey(key, value) { if (!source.authorizeKey) throw invalidSyncScope(); source.authorizeKey(localKey(key), value === undefined ? undefined : readRuntimeSyncValue(scope, value)); },
    next(options) {
      const excludeKeys = options?.excludeKeys?.flatMap(key => { const parsed = runtimeSyncKey(key); return parsed.projectId === scope.projectId ? [parsed.key] : []; });
      try { const next = source.next({ ...options, excludeKeys }); return next ? mutation(next) : null; }
      catch (error) {
        if (error instanceof ActionError && typeof error.details?.sync_key === "string")
          throw new ActionError(error.code, "Failed to read next scoped sync mutation", { kind: error.kind,
            text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)], text_args: error.text_args,
            recovery: error.recovery, details: { ...error.details, sync_key: wrapKey(error.details.sync_key) }, cause: error });
        throw error;
      }
    },
    ...(source.maintain ? { maintain: () => source.maintain!() } : {}),
    ...(source.locate ? { locate: (key: string) => scopeLocation(source.locate!(localKey(key)), scope.projectId) } : {}),
    acknowledge: (key, id, revision) => source.acknowledge(localKey(key), id, revision),
    receive: (event, options) => change(() => source.receive({ ...event, key: localKey(event.key), value: readRuntimeSyncValue(scope, event.value) }, options)),
    cursor: () => source.cursor(), counts: () => source.counts(), conflicts: () => source.conflicts().map(row => ({ ...row, key: wrapKey(row.key) })),
    resolve: (key, choice, revision, state) => change(() => source.resolve(localKey(key), choice, revision, state)),
    ...(source.uploadMark ? { uploadMark: (key: string) => source.uploadMark!(localKey(key)) } : {}),
    ...(source.renewUpload ? { renewUpload: (key: string, mark: number) => source.renewUpload!(localKey(key), mark) } : {}),
    ...(source.retryWaiting ? { retryWaiting() {
      const waiting = waitingCount();
      source.retryWaiting!();
      if (waiting && (waitingCount() ?? waiting) < waiting) committed?.();
    } } : {}),
    ...(source.inspectConflict ? { inspectConflict(key: string) { const value = source.inspectConflict!(localKey(key)); return value ? { ...value, key, local: runtimeSyncValue(scope, value.local), remote: runtimeSyncValue(scope, value.remote) } : null; } } : {}),
    ...(source.recoveries ? { recoveries: () => source.recoveries!().map(row => ({ ...row, key: wrapKey(row.key) })) } : {}),
    ...(source.inspectRecovery ? { inspectRecovery(id: string) { const value = source.inspectRecovery!(id); return value ? { ...value, key: wrapKey(value.key), local: runtimeSyncValue(scope, value.local), remote: runtimeSyncValue(scope, value.remote) } : null; } } : {}),
    ...(source.restoreRecovery ? { restoreRecovery: (id: string, choice: "local" | "remote", revision: number) => change(() => source.restoreRecovery!(id, choice, revision)) } : {}),
  };
}

// ── Runtime sync collection registration ─────────────────────────────────────────────────────────────────────────────

export interface RuntimeSyncOwner {
  projectId: string | null;
  binding: RuntimeSyncCollection;
  readLocalePacks?(): PluginTextReader | null;
  localizeTitle?(): string;
}

export interface LocalSyncRegistration extends SyncRegistration, SyncHistoryProjection {
  workProduct?(key: string, value: unknown): ReturnType<NonNullable<RuntimeSyncCollection["workProduct"]>>;
  settingsRevision?(): string | null;
  readLocalePacks?(): PluginTextReader | null;
  localizeTitle?(): string;
  /** Present on partition-scoped runtime registrations so project lifecycle checks only query partitions mounted here. */
  coversProject?(projectId: string): boolean;
}

/**
 * What an installation's synced rows can change besides its own views: every aggregate it takes part in, found as each one finds it, so what
 * another device wrote shows on the home, the work line and in search as this device's own commands do.
 */
function syncedTopics(manifest: PluginManifest): InvalidateTopic[] {
  const has = (joins: (action: ActionMetadata) => boolean) => manifest.actions?.some(({ action }) => joins(action)) === true;
  return ["self",
    ...(has(action => isSearchEntriesSource(action) && Boolean(action.search_source?.kinds.length)) ? ["search" as const] : []),
    ...(manifest.presentation?.overview ? ["home" as const] : []),
    ...(has(action => action.input_type === WORK_EVENTS_INPUT_TYPE && action.output_type === WORK_EVENTS_OUTPUT_TYPE) ? ["mainline" as const] : []),
    ...(manifest.overview_projection ? ["overview" as const] : [])];
}

function dependencies(binding: RuntimeSyncCollection): string {
  return JSON.stringify(binding.dependencies.map(row => [row.id, row.schema_version]).sort(([a], [b]) => String(a).localeCompare(String(b))));
}

/** A shared collection namespace with independent owner journals in each already installed scope. */
export function runtimeSyncRegistration(home: string, spaceId: string, owners: readonly RuntimeSyncOwner[], authorize: () => void): LocalSyncRegistration & { settingsRevision(): string | null } {
  const first = owners[0]; if (!first) throw new ActionError("actions.input_invalid", "Missing sync instance", { text_key: "common.error.invalid" });
  const identity = first.binding;
  const selection = { plugin_uuid: identity.plugin_uuid, collection_id: identity.collection.id };
  const installId = selection.plugin_uuid;
  const byScope = new Map<string, RuntimeSyncOwner>();
  for (const owner of owners) {
    const key = JSON.stringify(owner.projectId), binding = owner.binding;
    if (byScope.has(key) || binding.plugin_uuid !== selection.plugin_uuid
      || binding.collection.id !== selection.collection_id
      || binding.collection.schema_version !== identity.collection.schema_version || dependencies(binding) !== dependencies(identity)) throw new ActionError("actions.input_invalid", "Sync collection identity mismatch", { text_key: "common.error.invalid" });
    byScope.set(key, owner);
  }
  const owner = (partition: string) => {
    authorize(); const value = byScope.get(partition);
    if (!value?.binding.available()) throw new ActionError("actions.plugin_unavailable", "Sync plugin missing, disabled or stopped", { text_key: "common.error.plugin-unavailable" });
    return value;
  };
  const scope = (key: string) => { const parsed = runtimeSyncKey(key), current = owner(JSON.stringify(parsed.projectId)); return { ...parsed, binding: current.binding, spaceId }; };
  const homeScoped = byScope.size === 1 && byScope.has("null");
  return {
    selection, title: identity.collection.title,
    ...(identity.workProduct && identity.collection.history_preview ? {
      // History already passed the selected owner's decoder. This projection
      // never grants export access or resolves references to other records.
      historyPreview(key: string, value: unknown) {
        const current = scope(key);
        const kind = current.binding.collection.history_preview;
        if (!kind || kind !== identity.collection.history_preview) return null;
        const product = current.binding.workProduct?.(readRuntimeSyncValue(current, value));
        return product?.kind === kind ? product : null;
      },
    } : {}),
    ...(identity.workProduct ? {
      workProduct(key: string, value: unknown) {
        const current = scope(key);
        if (current.projectId !== PERSONAL_SPACE_PROJECT_ID || !current.binding.workProduct) throw invalidSyncScope();
        return current.binding.workProduct(readRuntimeSyncValue(current, value));
      },
    } : {}),
    readLocalePacks: () => owners.find(row => row.binding.available())?.readLocalePacks?.() ?? null,
    ...(first.localizeTitle ? { localizeTitle: () => (owners.find(row => row.binding.available()) ?? first).localizeTitle?.() ?? identity.collection.title } : {}),
    ...(homeScoped ? {} : { coversProject: (projectId: string) => byScope.has(JSON.stringify(projectId)) }),
    settingsRevision() {
      authorize();
      const revisions: [string, string | null][] = [];
      for (const [id, { binding }] of byScope) {
        if (!binding.available()) { revisions.push([id, null]); continue; }
        const token = binding.replica.statusRevision?.();
        if (typeof token !== "string") return null;
        revisions.push([id, token]);
      }
      authorize();
      return JSON.stringify(revisions);
    },
    ...(owners.some(({ binding }) => binding.hasReference) ? { hasReference(projectId: string, assetId: string, version?: number) {
      authorize(); const target = byScope.get(JSON.stringify(projectId));
      if (!target || !target.binding.available() || !target.binding.hasReference) return false;
      const found = target.binding.hasReference(projectId, assetId, version); authorize(); return found;
    } } : {}),
    dependencies: [...identity.dependencies.map(collection => ({ ...selection, collection_id: collection.id })),
      ...(hasApprovalOutcomes(identity.collection) ? [projectApprovalSyncSelection] : [])],
    available: () => owners.some(row => row.binding.available()), refresh: async () => authorize(),
    withReplica(run) {
      authorize();
      if (!owners.some(row => row.binding.available())) throw new ActionError("actions.plugin_unavailable", "Sync plugin instance stopped", { text_key: "workbench.sync-error.instance-replaced" });
      const replica = pagedPartitionedReplica({ home, namespace: syncNamespace(selection), authorize,
        partitionTitle: id => owner(id).projectId ?? identity.collection.title,
        partitions: () => { authorize(); return [...byScope].filter(([, row]) => row.binding.available()).map(([id]) => id); },
        partition: key => JSON.stringify(runtimeSyncKey(key).projectId), projectPartition: id => JSON.stringify(id),
        withPartition(id, operation) {
          const current = owner(id);
          return operation(scopeRuntimeReplica(current.binding.replica, { spaceId, projectId: current.projectId }, () => {
            if (current.projectId !== null) partitionChanged(home, current.projectId, installId);
            const pages = pluginPagesFor(home);
            const live = pages.refreshOwner(selection.plugin_uuid, current.projectId);
            if (live && current.binding.available()) pages.events.invalidate(live.owner, { topics: syncedTopics(live.manifest) });
            if (selection.collection_id === fixedVersionsCollection.id && current.projectId !== null) keptVersionsChanged(pages, current.projectId);
          }));
        },
      });
      return run(Object.assign(replica, {
        authorizeKey(key: string, value?: unknown) {
          const current = scope(key);
          if (!current.binding.replica.authorizeKey) throw new ActionError("actions.forbidden", "Sync owner lacks identity grant", { text_key: "common.error.forbidden" });
          current.binding.replica.authorizeKey(current.key, value === undefined ? undefined : readRuntimeSyncValue(current, value));
        },
        hasProjectChanges(projectId: string) {
          authorize();
          if (homeScoped) {
            const homeOwner = owner("null");
            if (!homeOwner.binding.replica.hasProjectChanges) throw new ActionError("actions.plugin_unavailable", "Missing project change check", { text_key: "workbench.sync-error.project-check-unsupported" });
            const dirty = homeOwner.binding.replica.hasProjectChanges(projectId); authorize(); return dirty;
          }
          const target = JSON.stringify(projectId);
          if (!byScope.has(target)) throw new ActionError("actions.plugin_unavailable", "Passive plugin check unavailable", { text_key: "common.error.unavailable" });
          const counts = owner(target).binding.replica.counts(); authorize(); return Boolean(counts.pending || counts.conflicts);
        },
      }));
    },
    async prepareUploads() {
      const failed: { key: string; error: unknown }[] = [];
      for (const entry of owners) {
        authorize(); if (!entry.binding.available()) continue;
        for (const row of await entry.binding.prepareUploads?.() ?? []) failed.push({ key: JSON.stringify([entry.projectId, row.key]), error: row.error });
        authorize(); if (!entry.binding.available()) throw new ActionError("actions.plugin_unavailable", "Sync plugin instance stopped", { text_key: "workbench.sync-error.instance-replaced" });
      }
      return failed;
    },
    content: {
      async prepare(key, input) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        await current.binding.content?.prepare?.(current.key, value);
        authorize(); if (!current.binding.available()) throw new ActionError("actions.plugin_unavailable", "Sync plugin instance stopped", { text_key: "workbench.sync-error.instance-replaced" });
      },
      encode(key, input) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        const encoded = current.binding.content?.encode(current.key, value) ?? { value, blobs: [] };
        authorize(); return { value: runtimeSyncValue(current, encoded.value), blobs: encoded.blobs };
      },
      async encodeAsync(key, input) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        const content = current.binding.content;
        const encoded = content ? await (content.encodeAsync?.(current.key, value) ?? content.encode(current.key, value)) : { value, blobs: [] };
        owner(JSON.stringify(current.projectId));
        return { value: runtimeSyncValue(current, encoded.value), blobs: encoded.blobs };
      },
      async decode(key, input, read) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        const decoded = current.binding.content ? await current.binding.content.decode(current.key, value, read) : value;
        authorize(); if (!current.binding.available()) throw new ActionError("actions.plugin_unavailable", "Sync plugin instance stopped", { text_key: "workbench.sync-error.instance-replaced" });
        return runtimeSyncValue(current, decoded);
      },
    },
    async prepare(event) { const current = scope(event.key); readRuntimeSyncValue(current, event.value); authorize(); },
  };
}

// ── Runtime sync discovery & project copy directory ──────────────────────────────────────────────────────────────────

export function runtimeSyncSurface(server: SpaceWebSurface, home: string, host: HostAuthorizationAccess & HostHomeParts & HostPluginReach, withCatalog: LocalWebCatalogRunner, readCatalog?: import("./personal-sync.js").SyncCatalogReader): SpaceWebSurface {
  server.withSyncCatalog = withCatalog;
  server.discoverWorkbench = authorize =>
    discoverRuntimeSyncCollections(home, ensureStorageSpace(home).spaceId, host, withCatalog, authorize, true);
  server.readSyncCatalog = readCatalog;
  server.discoverSync = Object.assign((authorize: () => void) =>
    discoverRuntimeSyncCollections(home, ensureStorageSpace(home).spaceId, host, withCatalog, authorize),
    { generation: host.synchronization.directoryGeneration });
  return server;
}

const activeProjects = cachedSyncCatalog(catalog => new Map(catalog.listPartitions().map(p => [p.project_id, p])));

/** Trusted Host directory. Only registered, enabled installations supply data handlers; discovery grants nothing. */
export async function discoverRuntimeSyncCollections(home: string, spaceId: string, host: HostAuthorizationAccess & HostHomeParts & HostPluginReach,
  withCatalog: LocalWebCatalogRunner, authorize: () => void, workbenchOnly = false): Promise<LocalSyncRegistration[]> {
  authorize();
  const space = ensureStorageSpace(home);
  if (space.kind !== (workbenchOnly ? "team" : "personal") || space.spaceId !== spaceId) throw new ActionError("actions.forbidden", "Sync discovery requires the current personal space", { text_key: "common.error.sync-personal-required" });
  const grouped = new Map<string, RuntimeSyncOwner[]>();
  type SyncPlatform = { readonly supervisor: PluginHostLifecycle; readonly runtime: { get(id: string): PluginInstanceRecord } };
  const isolate = async (partition_id: string | null, plugin_id: string | null, run: () => Promise<void>) => {
    authorize();
    try { await run(); }
    catch (error) {
      authorize();
      hostLog.warn("sync", "discovery_failed", error, { partition_id, plugin_id,
        error_code: errorCode(error) ?? "sync.unavailable" });
    }
  };
  const collect = async (platform: SyncPlatform | null, projectId: string | null) => {
    authorize(); if (!platform) return;
    for (const pluginId of platform.supervisor.enabledPluginIds()) {
      await isolate(projectId, pluginId, async () => {
        const manifest = platform.supervisor.manifest(pluginId);
        for (const collection of manifest?.sync?.collections ?? []) {
          authorize();
          const binding = await bindRuntimeSyncCollection(platform.supervisor, pluginId, collection.id, {
            authorize, record: id => platform.runtime.get(id),
          }, { activeOnly: true });
          authorize(); if (!binding) continue;
          const key = syncNamespace({ plugin_uuid: binding.plugin_uuid, collection_id: binding.collection.id });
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
  if (!workbenchOnly) await isolate(null, SHELF_PLUGIN_ID, async () => {
    if (!host.shelf) return;
    await host.shelf.ready();
    const shelf = host.shelf;
    await collect({
      supervisor: shelf.lifecycle,
      runtime: { get: id => { const record = shelf.installation(id); if (!record) throw new ActionError("actions.plugin_unavailable", "Shelf stopped", { text_key: "common.error.unavailable" }); return record; } },
    }, null);
  });
  authorize();
  const projects = await withCatalog({ homeDirectory: home }, activeProjects);
  authorize();
  const partitions = existingPartitionPluginHost(home);
  const installed = new Map(partitions ? readHomePluginInstallations(home, { availableOnly: true })
    .map(({ manifest }) => [manifest.plugin_uuid, manifest] as const) : []);
  for (const project of [...projects.values()].sort((a, b) => a.project_id.localeCompare(b.project_id))) {
    if (workbenchOnly && project.project_id !== PERSONAL_SPACE_PROJECT_ID) continue;
    await isolate(project.project_id, null, async () => {
      authorize();
      const current = await withCatalog({ homeDirectory: home }, catalog => activeProjects(catalog).get(project.project_id));
      authorize(); if (!current || current.database_path !== project.database_path) return;
      await host.synchronization.withExistingProject(molisWorkHostProjectReference({ databasePath: current.database_path, projectId: current.project_id }), async runtime => {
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
              const readLocalePacks = owner?.readLocalePacks ?? (() => pluginPackageText(manifest, home));
              rows.push({
                projectId: current.project_id,
                binding,
                readLocalePacks,
                localizeTitle: () => `${pluginNameWords(manifest, manifestWordResolver(readLocalePacks())).name} · ${readWorkbenchText("workbench.settings-storage.fixed")}`,
              });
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
  return [...grouped.values()].filter(owners => !workbenchOnly || owners.every(row =>
    row.projectId === PERSONAL_SPACE_PROJECT_ID && (row.binding.collection.tracking || row.binding.collection.aggregates) && !!row.binding.workProduct))
    .map(owners => runtimeSyncRegistration(home, spaceId, owners, authorize));
}

/** Explicit copy authority, separate from account sync opt-in. Callers obtain it from the current copy preview/confirmation. */
export interface RuntimeProjectCopyInput {
  readonly home: string;
  readonly platform: Pick<PluginPlatform, "supervisor" | "runtime">;
  readonly direction: "source" | "target";
  readonly context: AggregateReplicaContext;
}
export interface RuntimeProjectCopyDirectory {
  readonly owners: readonly { ownerId: string; owner: ProjectCopyOwner }[];
  close(): void;
}

/** Discover only enabled owners. Retained ports recheck the exact installation, collection and copy authorization each call. */
export async function openRuntimeProjectCopyDirectory(input: RuntimeProjectCopyInput): Promise<RuntimeProjectCopyDirectory> {
  let active = true;
  const initial = readStorageSpace(input.home);
  if (!initial) throw new ActionError("actions.forbidden", "Source space is not bound", { text_key: "common.error.forbidden" });
  const check = () => {
    if (!active) throw new ActionError("actions.forbidden", "Project copy port closed", { text_key: "common.error.forbidden" });
    input.context.authorize();
    const space = readStorageSpace(input.home);
    if (!space || space.spaceId !== initial.spaceId || space.kind !== initial.kind || space.spaceId !== input.context.spaceId || input.direction === "target" && space.kind !== "personal") {
      throw new ActionError("actions.forbidden", "Project copy space changed", { text_key: "common.error.account-changed" });
    }
  };
  check();
  const owners: { ownerId: string; owner: ProjectCopyOwner }[] = [];
  const byPlugin = new Set<string>();
  for (const pluginId of input.platform.supervisor.enabledPluginIds()) {
    const manifest = input.platform.supervisor.manifest(pluginId);
    for (const collection of manifest?.sync?.collections ?? []) {
      check();
      const binding = await bindRuntimeSyncCollection(input.platform.supervisor, pluginId, collection.id, { authorize: check, record: id => input.platform.runtime.get(id) }, { activeOnly: input.direction === "source" });
      check(); if (!binding?.copy) continue;
      if (byPlugin.has(pluginId)) throw new ActionError("actions.input_invalid", "Plugin copy collections require one business entry", { text_key: "common.error.invalid" });
      const expected: PluginSyncCollectionIdentity = { plugin_uuid: binding.plugin_uuid, collection_id: binding.collection.id };
      const context = { ...input.context, authorize: check, project: input.context.project.bind(input.context), canUploadProject: input.context.canUploadProject.bind(input.context), hasArtifact: input.context.hasArtifact.bind(input.context), ...(input.context.hasReference ? { hasReference: input.context.hasReference.bind(input.context) } : {}) };
      const authority = { home: input.home, context, assertCollection(identity: PluginSyncCollectionIdentity) {
        check(); if (Object.keys(expected).some(key => Reflect.get(expected, key) !== Reflect.get(identity, key)) || !binding.available()) throw new ActionError("actions.forbidden", "Copy plugin identity or installation changed", { text_key: "workbench.sync-error.registration-changed" });
      } };
      const invoke = <T>(run: () => T): T => { check(); return withPluginSyncAuthority(authority, run); };
      const owner = invoke(() => binding.copy!(input.direction));
      if (owner.kinds.some(kind => !kind.startsWith(pluginId + ":"))) throw new ActionError("actions.forbidden", "Copy plugin does not own the content", { text_key: "common.error.forbidden" });
      const guarded: ProjectCopyOwner = { kinds: Object.freeze([...owner.kinds]), read: reference => invoke(() => owner.read(reference)), snapshot: project => invoke(() => owner.snapshot(project)), references: asset => invoke(() => owner.references(asset)), fork: (asset, identity) => invoke(() => owner.fork(asset, identity)), apply: asset => invoke(() => owner.apply(asset)),
        ...(owner.prepare ? { async prepare(asset: Parameters<NonNullable<ProjectCopyOwner["prepare"]>>[0]) { await invoke(() => owner.prepare!(asset)); check(); } } : {}) };
      owners.push({ ownerId: pluginId, owner: guarded }); byPlugin.add(pluginId);
    }
  }
  check();
  return { owners: Object.freeze(owners), close() { active = false; } };
}
