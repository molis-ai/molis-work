import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_SYNC_COLLECTION_ID, type PartitionSyncContext, type PluginContribution, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBinding, PluginSyncCollection, PluginSyncContext, PluginSyncLibrary, PluginSyncProjection, PluginSyncProjector } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncContentCodec, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import type { RuntimeSyncCollection } from "@molis-ai/molis-work-module-sync-replication";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { createSyncConflictIndex, createSyncJsonContent, openPrivateSyncDocument, syncTupleLocation } from "@molis-ai/molis-work-plugin-sdk";
import type { PartitionLibrary } from "@molis-ai/molis-work-storage";
import { attentionCollection } from "@molis-ai/molis-work-service-attention";
import { pluginDueFor } from "./partition-platform-services.js";
import type { PartitionPluginHost } from "./partition-plugin-host.js";
import { partitionPluginScope } from "./partition-plugin-scope.js";
import { fixedVersionsBinding } from "./plugin-fixed-versions.js";
import { goneBackFrom } from "./plugin-earlier.js";
import { openPartitionPluginDatabase } from "./plugin-home-database-client.js";
import { pluginOwnerFilesFor } from "./plugin-owner-files.js";
import { fixedVersionsCollection, keepsFixedVersions, passiveSyncLibraryRevision, pluginSyncAuthority } from "./plugin-sync-database.js";
import { syncOwnerConnection } from "./sync-owner-connections.js";
import { passiveSyncRevisions } from "./sync-owner-connections.js";

type Mode = "active" | "passive";

export function servesSyncCollection(collection: PluginSyncCollection, mode: Mode): boolean {
  const adapter = collection.adapter;
  // R8 C-11: a fixed Home document can only be served by its registered platform owner.
  return !collection.owner_document && !!adapter && (!adapter.availability || adapter.availability === mode);
}

export function needsOwnerProjection(collection: PluginSyncCollection): boolean {
  return collection.adapter?.projection === "owner" && collection.id !== ATTENTION_SYNC_COLLECTION_ID;
}

// R8 C-11: a missing required owner projection cannot fall back to broader table access.
function unavailable(): never {
  throw new ActionError("actions.unredeemed", "Missing declared sync data or service", { text_key: "common.error.unavailable" });
}

function ownerProjection(project: PluginSyncProjector, collection: PluginSyncCollection, context: PartitionSyncContext, scope: PluginSyncContext, mode: Mode) {
  const { services } = context;
  const active = mode === "active" ? (context as PluginStartContext).services : undefined;
  return project(collection.id, {
    projectId: context.project_id!, spaceId: scope.spaceId, authorize: () => scope.assertActive(),
    database: services?.database && { get: services.database.get.bind(services.database) },
    files: services?.ownerFiles, due: services?.due,
    ...(active ? { active: { database: active.database, savedHistory: active.savedHistory } } : {}),
  });
}

/** Materialize domain callbacks inside the activation that owns them, so the ExtensionHost can route them across a worker restart. */
export function activeSyncProjections(definition: Pick<PluginDefinition, "manifest" | "syncProjection">, context: PluginStartContext, started: PluginContribution) {
  const projections = { ...started.syncProjections };
  for (const collection of definition.manifest.sync?.collections ?? []) {
    const scope = context.sync ?? (collection.adapter?.local_copy ? context.copy : undefined);
    if (!scope || !servesSyncCollection(collection, "active") || !needsOwnerProjection(collection) || Object.hasOwn(projections, collection.id)) continue;
    if (!definition.syncProjection || !context.project_id) unavailable();
    projections[collection.id] = ownerProjection(definition.syncProjection, collection, context, scope, "active");
  }
  return projections;
}

/** Only the executor supplies runtime bindings. An installation supplies the domain checks and projections its catalog requires. */
export function declaredActivationSync(
  definition: PluginDefinition,
  context: PluginStartContext,
  started: PluginContribution,
  library?: PluginSyncLibrary,
): PluginContribution {
  if (started.sync !== undefined) throw new ActionError("actions.input_invalid", "Sync requires an installation declaration", { text_key: "common.error.invalid" });
  if (!definition.manifest.sync && !started.syncProjections) return started;
  const projections = activeSyncProjections(definition, context, started);
  const sync: PluginSyncBinding[] = [];
  for (const collection of definition.manifest.sync?.collections ?? []) {
    const projection = Object.hasOwn(projections, collection.id) ? projections[collection.id] : undefined;
    if (collection.private_document && context.sync) {
      if (!projection?.document || collection.adapter?.conflict !== "keep-both") unavailable();
      const document = openPrivateSyncDocument(context, collection.private_document, projection.document);
      sync.push({
        collection_id: collection.id,
        replica: document.replica,
        content: projection.content ?? createSyncJsonContent({
          spaceId: context.sync.spaceId,
          authorize: () => context.sync!.assertActive(),
        }),
      });
    } else {
      const binding = declaredSyncBinding(definition.manifest, collection, context, library, "active", undefined, projection);
      if (binding) sync.push(binding);
    }
  }
  const { syncProjections: _ownerProjections, ...contribution } = started;
  return { ...contribution, sync };
}

/** Only a verified library executes these declarations. Both paths use the same existing SQLite journal and conflict transaction. */
export function declaredSyncBinding(
  manifest: PluginManifest,
  collection: PluginSyncCollection,
  context: PartitionSyncContext,
  library: PluginSyncLibrary | undefined,
  mode: Mode,
  project?: PluginSyncProjector,
  activeProjection?: PluginSyncProjection,
): PluginSyncBinding | undefined {
  const adapter = collection.adapter;
  const scope = context.sync ?? (mode === "active" && adapter?.local_copy ? context.copy : undefined);
  if (!adapter || !scope || !servesSyncCollection(collection, mode)) return;
  if (!context.project_id || !library || adapter.conflict !== "keep-both") unavailable();
  let projection: PluginSyncProjection;
  if (collection.id === ATTENTION_SYNC_COLLECTION_ID) {
    if (!manifest.attention?.subjects.length) unavailable();
    projection = { records: attentionCollection(context.project_id, manifest.attention) };
  } else if (adapter.projection === "owner") {
    projection = activeProjection ?? (project && ownerProjection(project, collection, context, scope, mode)) ?? unavailable();
  } else if (collection.aggregates) {
    // SQLite and the aggregate adapter validate the declared keys, portable cells, parentage and library scope.
    projection = { aggregates: collection.aggregates.map(row => ({ ...row, validate() {} })) };
  } else if (collection.sections) {
    projection = { sections: { ...collection.sections, business: collection.sections.business.map(section => ({ ...section, validate() {} })) } };
  } else return unavailable();

  const id = collection.id;
  let binding: PluginSyncBinding;
  if (collection.sections && projection.sections) {
    binding = library.sections(id, projection.sections);
  } else if (collection.aggregates && projection.aggregates) {
    const definitions = projection.aggregates;
    binding = {
      collection_id: id,
      replica: library.aggregate(id, definitions),
      ...(projection.workProduct ? { workProduct: projection.workProduct } : {}),
      ...(adapter.local_copy ? { copy: direction => library.copy(id, definitions, direction) } : {}),
    };
  } else if (collection.tracking && projection.records) {
    const records = projection.records;
    binding = {
      collection_id: id,
      replica: library.collection(id, records),
      ...(records.workProduct ? { workProduct: records.workProduct } : {}),
      ...(adapter.local_copy ? {
        copy(direction) {
          const owner = library.collectionCopy(id, records, direction), prepare = projection.content?.prepare;
          return prepare ? { ...owner, prepare: asset => prepare(asset.key, asset.value) } : owner;
        },
      } : {}),
    };
  } else return unavailable();
  const content = projection.content ?? binding.content ?? createSyncJsonContent({ spaceId: scope.spaceId, authorize: () => scope.assertActive() });
  const location = adapter.location;
  return {
    ...binding,
    replica: afterApplying(binding.replica, projection),
    content: projection.holdContent ? withContentHolds(content, projection.holdContent) : content,
    ...(location ? { locate: syncTupleLocation(location.surface, location.project, location.record, location.item) } : {}),
    ...(projection.prepareUploads ? { prepareUploads: projection.prepareUploads } : {}),
    ...(projection.hasReference ? { hasReference: projection.hasReference } : {}),
  };
}

function afterApplying(replica: SyncReplicaAdapter, { afterApply, afterRetry }: PluginSyncProjection): SyncReplicaAdapter {
  if (!afterApply && !afterRetry) return replica;
  return {
    ...replica,
    receive(event, options) { replica.receive(event, options); afterApply?.(); },
    resolve(key, choice, revision, state) { replica.resolve(key, choice, revision, state); afterApply?.(); },
    ...(replica.restoreRecovery ? { restoreRecovery(id, choice, revision) { replica.restoreRecovery!(id, choice, revision); afterApply?.(); } } : {}),
    ...(afterRetry && replica.retryWaiting ? { retryWaiting() { replica.retryWaiting!(); afterRetry(); } } : {}),
  };
}

function withContentHolds(content: SyncContentCodec, hold: NonNullable<PluginSyncProjection["holdContent"]>): SyncContentCodec {
  return {
    encode: content.encode,
    ...(content.encodeAsync ? { encodeAsync: content.encodeAsync } : {}),
    async prepare(key, value) { await content.prepare?.(key, value); await hold(value); },
    async decode(key, input, read) {
      const bytes = new Map<string, Uint8Array>();
      const cached: typeof read = async ref => {
        const id = JSON.stringify([ref.digest, ref.size]), held = bytes.get(id);
        if (held) return held;
        const value = await read(ref);
        bytes.set(id, value);
        return value;
      };
      const value = await content.decode(key, input, cached);
      // A concurrent release may have removed a freshly decoded file before the new hold committed.
      return await hold(value) ? content.decode(key, input, cached) : value;
    },
  };
}

type PassiveOwner = NonNullable<ReturnType<PartitionPluginHost["syncOwner"]>>;
type VersionOwner = Pick<PassiveOwner, "installId" | "record"> & { manifest: PassiveOwner["definition"]["manifest"] };

function passiveSyncAdapters(
  use: <T>(run: (binding: PluginSyncBinding) => T) => T,
  check: () => void,
  hasObserve: () => boolean,
  statusRevision: () => string | null,
  window: ReturnType<typeof createSyncConflictIndex>,
  visible: () => ReturnType<SyncReplicaAdapter["conflicts"]>,
): Pick<RuntimeSyncCollection, "replica" | "content"> {
  return {
    replica: {
      statusRevision,
      conflictWindow(query) {
        if (!hasObserve()) return use(({ replica }) => replica.conflictWindow?.(query) ?? createSyncConflictIndex(() => null)(query, () => replica.conflicts()));
        return window(query, visible);
      },
      authorizeKey: (key, value) =>
        use(({ replica }) => {
          if (!replica.authorizeKey) throw new ActionError("actions.forbidden", "Sync collection lacks identity grant", { text_key: "common.error.forbidden" });
          replica.authorizeKey(key, value);
        }),
      next: (options) => use(({ replica }) => replica.next(options)),
      acknowledge: (key, id, revision) => use(({ replica }) => replica.acknowledge(key, id, revision)),
      receive: (event, options) => use(({ replica }) => replica.receive(event, options)),
      cursor: () => use(({ replica }) => replica.cursor()),
      counts: () => use(({ replica }) => replica.counts()),
      conflicts: visible,
      resolve: (key, choice, revision, state) => use(({ replica }) => replica.resolve(key, choice, revision, state)),
      locate: (key) => use((binding) => binding.locate?.(key) ?? null),
      hasProjectChanges: (id) => use(({ replica }) => {
        if (!replica.hasProjectChanges) throw new ActionError("actions.plugin_unavailable", "Missing project change check", { text_key: "workbench.sync-error.project-check-unsupported" });
        return replica.hasProjectChanges(id);
      }),
      uploadMark: (key) => use(({ replica }) => replica.uploadMark?.(key) ?? 0),
      renewUpload: (key, mark) => use(({ replica }) => replica.renewUpload?.(key, mark) ?? false),
      retryWaiting: () => use(({ replica }) => replica.retryWaiting?.()),
      inspectConflict: (key) => use(({ replica }) => replica.inspectConflict?.(key) ?? null),
      recoveries: () => use(({ replica }) => replica.recoveries?.() ?? []),
      inspectRecovery: (id) => use(({ replica }) => replica.inspectRecovery?.(id) ?? null),
      restoreRecovery: (id, choice, revision) => use(({ replica }) => {
        if (!replica.restoreRecovery) throw new ActionError("actions.plugin_unavailable", "Sync collection cannot restore records", { text_key: "common.error.unavailable" });
        return replica.restoreRecovery(id, choice, revision);
      }),
    },
    content: {
      prepare: (key, value) =>
        use(async (binding) => {
          await binding.content?.prepare?.(key, value);
        }),
      encode: (key, value) => use((binding) => binding.content?.encode(key, value) ?? { value, blobs: [] }),
      encodeAsync: (key, value) => use(async ({ content }) =>
        content?.encodeAsync?.(key, value) ?? content?.encode(key, value) ?? { value, blobs: [] }),
      decode: (key, value, read) =>
        use(async (binding) =>
          binding.content
            ? binding.content.decode(key, value, async (ref) => {
                check();
                const bytes = await read(ref);
                check();
                return bytes;
              })
            : value,
        ),
    },
  };
}

/** The same collection handler as a live partition, opened only around one authorized operation. Discovery opens no business library. */
export function passivePartitionSync(
  home: string,
  spaceId: string,
  projectId: string,
  owner: PassiveOwner | VersionOwner,
  collection: PluginSyncCollection,
  authorize: () => void,
  isMember: () => boolean,
  switchedOff: (permission: string) => boolean,
): RuntimeSyncCollection | null {
  const { installId } = owner;
  const manifest = "definition" in owner ? owner.definition.manifest : owner.manifest;
  const installed = owner.record();
  if (!installed || !manifest.databases?.partition) return null;
  if ("definition" in owner) {
    if (!servesSyncCollection(collection, "passive")) return null;
  } else if (collection !== fixedVersionsCollection || !keepsFixedVersions(manifest)) return null;
  const digest = pluginManifestDigest(manifest);
  const allowed = (permission: string) => {
    authorize();
    const current = owner.record();
    if (
      !isMember() ||
      !current ||
      !["installed", "running", "stopped"].includes(current.state) ||
      current.installation_generation !== installed.installation_generation ||
      current.manifest_digest !== digest || current.package_digest !== installed.package_digest ||
      current.plugin_id !== manifest.plugin_uuid || current.install_id !== installId ||
      // What it declares, unless the person turned it off for it (the permission service; its membership above is its enablement).
      !current.grants.includes(permission) || !manifest.permissions.some(declared => declared.permission === permission) ||
      switchedOff(permission)
    ) {
      throw new ActionError("actions.forbidden", "Sync installation or grant changed", { text_key: "workbench.sync-error.registration-changed" });
    }
  };
  const check = () => allowed("storage:private");
  const available = () => {
    try { check(); return true; } catch { return false; }
  };
  if (!available()) return null;
  const scope = partitionPluginScope(home, projectId, manifest.plugin_uuid, installId);
  const instance = { install_id: installId, installation_generation: installed.installation_generation, requireGrant: allowed };
  const borrow = syncOwnerConnection<PartitionLibrary>();
  let observe: ReturnType<typeof passiveSyncRevisions.get>;
  function bind(library: ReturnType<typeof openPartitionPluginDatabase>) {
    if (!("definition" in owner)) {
      if (!library.fixedVersions) throw new ActionError("actions.forbidden", "Store cannot sync fixed versions", { text_key: "common.error.forbidden" });
      return fixedVersionsBinding(home, scope, manifest, library.fixedVersions.writer, allowed);
    }
    const { definition } = owner;
    const ownerFiles = pluginOwnerFilesFor(
      { partitionScope: scope, home: { directory: home }, project_id: projectId },
      definition,
      instance,
      check,
    );
    return declaredSyncBinding(manifest, collection, {
      project_id: projectId, sync: { spaceId, assertActive: check },
      services: { ownerFiles: ownerFiles?.client, database: library.client, due: pluginDueFor(home, scope, manifest, instance, check) },
    }, library.sync, "passive", definition.syncProjection);
  }
  function use<T>(run: (binding: PluginSyncBinding) => T): T {
    check();
    const library = openPartitionPluginDatabase(scope, home, manifest, allowed, instance, (path, open) => borrow(path, open, path), undefined, undefined, goneBackFrom(home, manifest.plugin_uuid));
    let pending = false;
    try {
      const binding = bind(library);
      if (!binding) throw new ActionError("actions.plugin_unavailable", "Plugin does not provide this sync collection", { text_key: "common.error.unavailable" });
      observe = passiveSyncRevisions.get(binding.replica) ?? passiveSyncLibraryRevision(library.sync, collection.id);
      const result = run(binding);
      if (result instanceof Promise) {
        pending = true;
        return result.then((value) => { check(); return value; }).finally(() => library.close()) as T;
      }
      check();
      return result;
    } finally {
      if (!pending) library.close();
    }
  }
  const statusRevision = () => {
    check();
    scope.assertOwnPath(scope.libraryPath());
    return observe?.(allowed) ?? null;
  };
  const visible = () => use(binding => binding.replica.conflicts());
  const identity = { plugin_uuid: manifest.plugin_uuid, collection_id: collection.id };
  const window = createSyncConflictIndex(() => {
    const permission = pluginSyncAuthority(home, identity).permissionRevision?.();
    const token = statusRevision();
    return permission == null || token === null ? null : JSON.stringify([permission, token]);
  });
  return {
    plugin_uuid: manifest.plugin_uuid,
    collection: collection === fixedVersionsCollection ? { ...collection, title: `${manifest.name} · ${collection.title}` } : collection,
    dependencies: (manifest.sync?.collections ?? []).filter((row) => collection.requires.includes(row.id)),
    available,
    ...(collection.tracking && needsOwnerProjection(collection) ? {
      workProduct: (value: unknown) => use(binding => binding.workProduct?.(value) ?? null),
    } : {}),
    ...passiveSyncAdapters(use, check, () => Boolean(observe), statusRevision, window, visible),
  };
}
