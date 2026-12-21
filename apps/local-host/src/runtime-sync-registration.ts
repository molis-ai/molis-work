import { fixedVersionsCollection } from './plugin-sync-database.js';
import { keptVersionsChanged } from './plugin-route-operations.js';
import type { PluginTextReader } from '@molis-ai/molis-work-ui-host';
import { pagedPartitionedReplica } from './sync-partition-pages.js';
import { ActionError, isSearchEntriesSource } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { InvalidateTopic } from '@molis-ai/molis-work-contracts/platform/refresh';
import { type RuntimeSyncCollection } from '@molis-ai/molis-work-module-sync-replication';
import { syncNamespace, type SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { readRuntimeSyncValue, runtimeSyncKey, runtimeSyncValue, scopeRuntimeReplica } from './runtime-sync-scope.js';
import { projectApprovalSyncSelection } from './platform-sync-catalog.js';
import { hasApprovalOutcomes } from './project-approval-sync-links.js';
import { partitionChanged } from './partition-plugin-host.js';
import { pluginPagesFor } from './plugin-page-authority.js';

export interface RuntimeSyncOwner {
  projectId: string | null;
  binding: RuntimeSyncCollection;
  readLocalePacks?(): PluginTextReader | null;
}

export interface LocalSyncRegistration extends SyncRegistration {
  settingsRevision?(): string | null;
  readLocalePacks?(): PluginTextReader | null;
  /** Present on partition-scoped runtime registrations so project lifecycle checks only query partitions mounted here. */
  coversProject?(projectId: string): boolean;
}

/** A shared collection namespace with independent owner journals in each already installed scope. */
export function runtimeSyncRegistration(home: string, spaceId: string, owners: readonly RuntimeSyncOwner[], authorize: () => void): LocalSyncRegistration & { settingsRevision(): string | null } {
  const first = owners[0]; if (!first) throw new ActionError('actions.input_invalid', 'Missing sync instance', { text_key: 'common.error.invalid' });
  const identity = first.binding;
  const selection = { plugin_uuid: identity.plugin_uuid, collection_id: identity.collection.id };
  const installId = selection.plugin_uuid;
  const byScope = new Map<string, RuntimeSyncOwner>();
  for (const owner of owners) {
    const key = JSON.stringify(owner.projectId), binding = owner.binding;
    if (byScope.has(key) || binding.plugin_uuid !== selection.plugin_uuid
      || binding.collection.id !== selection.collection_id
      || binding.collection.schema_version !== identity.collection.schema_version || dependencies(binding) !== dependencies(identity)) throw new ActionError('actions.input_invalid', 'Sync collection identity mismatch', { text_key: 'common.error.invalid' });
    byScope.set(key, owner);
  }
  const owner = (partition: string) => {
    authorize(); const value = byScope.get(partition);
    if (!value?.binding.available()) throw new ActionError('actions.plugin_unavailable', 'Sync plugin missing, disabled or stopped', { text_key: 'common.error.plugin-unavailable' });
    return value;
  };
  const scope = (key: string) => { const parsed = runtimeSyncKey(key), current = owner(JSON.stringify(parsed.projectId)); return { ...parsed, binding: current.binding, spaceId }; };
  const homeScoped = byScope.size === 1 && byScope.has('null');
  return {
    selection, title: identity.collection.title,
    readLocalePacks: () => owners.find(row => row.binding.available())?.readLocalePacks?.() ?? null,
    ...(homeScoped ? {} : { coversProject: (projectId: string) => byScope.has(JSON.stringify(projectId)) }),
    settingsRevision() {
      authorize();
      const revisions: [string, string | null][] = [];
      for (const [id, { binding }] of byScope) {
        if (!binding.available()) { revisions.push([id, null]); continue; }
        const token = binding.replica.statusRevision?.();
        if (typeof token !== 'string') return null;
        revisions.push([id, token]);
      }
      authorize();
      return JSON.stringify(revisions);
    },
    // The sync service uses this port to restore reference owners before collections that read their facts.
    ...(owners.some(({ binding }) => binding.hasReference) ? { hasReference(projectId: string, assetId: string, version?: number) {
      authorize();const scope=byScope.get(JSON.stringify(projectId));
      if(!scope||!scope.binding.available()||!scope.binding.hasReference)return false;
      const found=scope.binding.hasReference(projectId,assetId,version);authorize();return found;
    }} : {}),
    dependencies: [...identity.dependencies.map(collection => ({ ...selection, collection_id: collection.id })),
      ...(hasApprovalOutcomes(identity.collection) ? [projectApprovalSyncSelection] : [])],
    available: () => owners.some(row => row.binding.available()), refresh: async () => authorize(),
    withReplica(run) { authorize(); if(!owners.some(row=>row.binding.available()))throw new ActionError('actions.plugin_unavailable', 'Sync plugin instance stopped', { text_key: 'workbench.sync-error.instance-replaced' }); const replica = pagedPartitionedReplica({ home, namespace: syncNamespace(selection), authorize,
      partitionTitle: id => owner(id).projectId ?? identity.collection.title,
      partitions: () => { authorize(); return [...byScope].filter(([, row]) => row.binding.available()).map(([id]) => id); },
      partition: key => JSON.stringify(runtimeSyncKey(key).projectId), projectPartition:id=>JSON.stringify(id),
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
    });return run(Object.assign(replica,{authorizeKey(key: string,value?: unknown){const current=scope(key);if(!current.binding.replica.authorizeKey)throw new ActionError('actions.forbidden', 'Sync owner lacks identity grant', { text_key: 'common.error.forbidden' });current.binding.replica.authorizeKey(current.key,value===undefined?undefined:readRuntimeSyncValue(current,value));},hasProjectChanges(projectId: string){
      // A partition's changes live only in that partition's own owner; no Home library answers for a project (110-2).
      authorize();
      if(homeScoped){
        const homeOwner=owner('null');
        if(!homeOwner.binding.replica.hasProjectChanges)throw new ActionError('actions.plugin_unavailable', 'Missing project change check', { text_key: 'workbench.sync-error.project-check-unsupported' });
        const dirty=homeOwner.binding.replica.hasProjectChanges(projectId);authorize();return dirty;
      }
      const target=JSON.stringify(projectId);
      if(!byScope.has(target))throw new ActionError('actions.plugin_unavailable', 'Passive plugin check unavailable', { text_key: 'common.error.unavailable' });
      const counts=owner(target).binding.replica.counts();authorize();return Boolean(counts.pending||counts.conflicts);
    }})); },
    async prepareUploads(){
      const failed:{key:string;error:unknown}[]=[];
      for(const entry of owners){authorize();if(!entry.binding.available())continue;
        for(const row of await entry.binding.prepareUploads?.()??[])failed.push({key:JSON.stringify([entry.projectId,row.key]),error:row.error});
        authorize();if(!entry.binding.available())throw new ActionError('actions.plugin_unavailable', 'Sync plugin instance stopped', { text_key: 'workbench.sync-error.instance-replaced' });
      }return failed;
    },
    content: {
      async prepare(key,input) {
        const current=scope(key),value=readRuntimeSyncValue(current,input);
        await current.binding.content?.prepare?.(current.key,value);
        authorize();if(!current.binding.available())throw new ActionError('actions.plugin_unavailable', 'Sync plugin instance stopped', { text_key: 'workbench.sync-error.instance-replaced' });
      },
      encode(key, input) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        const encoded = current.binding.content?.encode(current.key, value) ?? { value, blobs: [] };
        authorize(); return { value: runtimeSyncValue(current, encoded.value), blobs: encoded.blobs };
      },
      async encodeAsync(key, input) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        const content = current.binding.content;
        const encoded = content
          ? await (content.encodeAsync?.(current.key, value) ?? content.encode(current.key, value))
          : { value, blobs: [] };
        owner(JSON.stringify(current.projectId));
        return { value: runtimeSyncValue(current, encoded.value), blobs: encoded.blobs };
      },
      async decode(key, input, read) {
        const current = scope(key), value = readRuntimeSyncValue(current, input);
        const decoded = current.binding.content ? await current.binding.content.decode(current.key, value, read) : value;
        authorize(); if (!current.binding.available()) throw new ActionError('actions.plugin_unavailable', 'Sync plugin instance stopped', { text_key: 'workbench.sync-error.instance-replaced' });
        return runtimeSyncValue(current, decoded);
      },
    },
    async prepare(event) { const current = scope(event.key); readRuntimeSyncValue(current, event.value); authorize(); },
  };
}
/** Synced rows change what an installation lists into search as much as its own commands do, so the next search re-lists it. */
function syncedTopics(manifest: PluginManifest): InvalidateTopic[] {
  const listsIntoSearch = manifest.actions?.some(({ action }) => isSearchEntriesSource(action) && Boolean(action.search_source?.kinds.length));
  return listsIntoSearch ? ["self", "search"] : ["self"];
}
function dependencies(binding: RuntimeSyncCollection): string {
  return JSON.stringify(binding.dependencies.map(row => [row.id, row.schema_version]).sort(([a], [b]) => String(a).localeCompare(String(b))));
}
