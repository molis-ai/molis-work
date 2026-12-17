import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_SYNC_COLLECTION_ID, type PartitionSyncContext, type PluginContribution, type PluginDefinition, type PluginManifest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncBinding, PluginSyncCollection, PluginSyncContext, PluginSyncLibrary, PluginSyncProjection, PluginSyncProjector } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { SyncContentCodec, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { createSyncJsonContent, openPrivateSyncDocument, syncTupleLocation } from "@molis-ai/molis-work-plugin-sdk";
import { attentionCollection } from "./attention-sync.js";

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
export function declaredActivationSync(definition: PluginDefinition, context: PluginStartContext,
  started: PluginContribution, library?: PluginSyncLibrary): PluginContribution {
  if (started.sync !== undefined) throw new ActionError("actions.input_invalid", "Sync requires an installation declaration", { text_key: "common.error.invalid" });
  if (!definition.manifest.sync && !started.syncProjections) return started;
  const projections = activeSyncProjections(definition, context, started);
  const sync: PluginSyncBinding[] = [];
  for (const collection of definition.manifest.sync?.collections ?? []) {
    const projection = Object.hasOwn(projections, collection.id) ? projections[collection.id] : undefined;
    if (collection.private_document && context.sync) {
      if (!projection?.document || collection.adapter?.conflict !== "keep-both") unavailable();
      const document = openPrivateSyncDocument(context, collection.private_document, projection.document);
      sync.push({ collection_id: collection.id, replica: document.replica, content: projection.content ?? createSyncJsonContent({
        spaceId: context.sync.spaceId, authorize: () => context.sync!.assertActive(),
      }) });
    } else {
      const binding = declaredSyncBinding(definition.manifest, collection, context, library, "active", undefined, projection);
      if (binding) sync.push(binding);
    }
  }
  const {syncProjections: _ownerProjections, ...contribution} = started;
  return {...contribution, sync};
}

/** Only a verified library executes these declarations. Both paths use the same existing SQLite journal and conflict transaction. */
export function declaredSyncBinding(manifest: PluginManifest, collection: PluginSyncCollection, context: PartitionSyncContext,
  library: PluginSyncLibrary | undefined, mode: Mode, project?: PluginSyncProjector, activeProjection?: PluginSyncProjection): PluginSyncBinding | undefined {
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
    binding = { collection_id: id, replica: library.aggregate(id, definitions),
      ...(adapter.local_copy ? { copy: direction => library.copy(id, definitions, direction) } : {}) };
  } else if (collection.tracking && projection.records) {
    const records = projection.records;
    binding = { collection_id: id, replica: library.collection(id, records),
      ...(adapter.local_copy ? { copy(direction) {
        const owner = library.collectionCopy(id, records, direction), prepare = projection.content?.prepare;
        return prepare ? { ...owner, prepare: asset => prepare(asset.key, asset.value) } : owner;
      } } : {}) };
  } else return unavailable();
  const content = projection.content ?? binding.content ?? createSyncJsonContent({ spaceId: scope.spaceId, authorize: () => scope.assertActive() });
  const location = adapter.location;
  return { ...binding, replica: afterApplying(binding.replica, projection),
    content: projection.holdContent ? withContentHolds(content, projection.holdContent) : content,
    ...(location ? {locate: syncTupleLocation(location.surface, location.project, location.record, location.item)} : {}),
    ...(projection.prepareUploads ? {prepareUploads: projection.prepareUploads} : {}),
    ...(projection.hasReference ? {hasReference: projection.hasReference} : {}) };
}

function afterApplying(replica: SyncReplicaAdapter, { afterApply, afterRetry }: PluginSyncProjection): SyncReplicaAdapter {
  if (!afterApply && !afterRetry) return replica;
  return { ...replica,
    receive(event, options) { replica.receive(event, options); afterApply?.(); },
    resolve(key, choice, revision, state) { replica.resolve(key, choice, revision, state); afterApply?.(); },
    ...(replica.restoreRecovery ? {restoreRecovery(id, choice, revision) { replica.restoreRecovery!(id, choice, revision); afterApply?.(); }} : {}),
    ...(afterRetry && replica.retryWaiting ? {retryWaiting() { replica.retryWaiting!(); afterRetry(); }} : {}),
  };
}

function withContentHolds(content: SyncContentCodec, hold: NonNullable<PluginSyncProjection["holdContent"]>): SyncContentCodec {
  return {
    encode: content.encode,
    ...(content.encodeAsync ? {encodeAsync: content.encodeAsync} : {}),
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
