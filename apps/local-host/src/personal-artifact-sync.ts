import { syncOwnerConnection } from './sync-owner-connections.js';
import { pagedPartitionedReplica } from './sync-partition-pages.js';
import { openProjectVersionStores } from './project-version-stores.js';
import type { SyncCatalogReader } from './personal-runtime-sync-authority.js';
import {cachedSyncCatalog, projectSyncCatalog} from './project-sync-catalog.js';
import {
  ARTIFACTS_PLUGIN_ID, createArtifactReplication, createProcessItemReplication, mergeFixedVersionExtras, splitFixedVersionBundle, createArtifactSyncContent,
  type FixedVersionExtras, type LibraryBodyStore,
} from '@molis-ai/molis-work-module-artifacts';
import { createSyncConflictState, createSyncJsonContent, splitFields } from '@molis-ai/molis-work-plugin-sdk';
import { defineErrorCodes, objectLink } from '@molis-ai/molis-work-contracts/platform/actions';
import { ensureStorageSpace, openAssetBlobStore, readDatabaseSpace } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, writeReplicaExtras } from '@molis-ai/molis-work-sync-journal';
import { type SyncRegistration, syncNamespace } from '@molis-ai/molis-work-module-sync-replication';
import { PLATFORM_SYNC_COLLECTIONS } from './platform-sync-catalog.js';
import { LocalProjectDatabase } from './project-database.js';
import { SYSTEM_MATERIALS_SOURCE } from '@molis-ai/molis-work-contracts/platform/project-materials';
import type { PortableProcessItem } from '@molis-ai/molis-work-module-artifacts';
import type { LocalWebCatalogRunner } from './web-project-settings.js';

const errors = defineErrorCodes('host', { version_sync_scope: 'forbidden', version_sync_invalid: 'invalid', version_sync_unavailable: 'unavailable' });
const fixedVersionBindings = () => PLATFORM_SYNC_COLLECTIONS.filter(row => row.owner === 'artifacts');
type FixedVersionBinding = ReturnType<typeof fixedVersionBindings>[number];
function libraryBinding(): FixedVersionBinding {
  const matches = fixedVersionBindings().filter(row => row.store === 'library');
  if (matches.length !== 1) throw errors.version_sync_invalid('Expected one fixed version sync owner', { key: 'common.error.invalid' });
  return matches[0]!;
}
export const artifactSyncSelection = libraryBinding().selection;

const SYSTEM_TYPES = new Set(SYSTEM_MATERIALS_SOURCE.process_items.map(type => `${type.artifact_type_id}@${type.schema_version}`));
const SYSTEM_PRODUCER = { plugin_id: SYSTEM_MATERIALS_SOURCE.plugin_id, signature: SYSTEM_MATERIALS_SOURCE.signature };
/** Nothing may claim the platform materials source with a mismatched signature or an undeclared type. */
function assertSystemMaterialsProducer(item: PortableProcessItem): void {
  const identity = item.identity;
  const exact = (plugin: string, signature: string) => plugin === SYSTEM_PRODUCER.plugin_id && signature === SYSTEM_PRODUCER.signature;
  const claims = (plugin: string, signature: string) => plugin === SYSTEM_PRODUCER.plugin_id || signature === SYSTEM_PRODUCER.signature;
  if (claims(identity.producer_plugin_id, identity.producer_binding_signature)) {
    if (!exact(identity.producer_plugin_id, identity.producer_binding_signature) || item.versions.some(version =>
      !exact(version.producer_plugin_id, version.producer_binding_signature) || !SYSTEM_TYPES.has(`${version.artifact_type_id}@${version.schema_version}`))) {
      throw errors.version_sync_invalid('Process item claimed a platform source', { key: 'workbench.personal.error.original-kept' });
    }
  } else if (item.versions.some(version => claims(version.producer_plugin_id, version.producer_binding_signature))) {
    throw errors.version_sync_invalid('Process item claimed a platform source', { key: 'workbench.personal.error.original-kept' });
  }
}

/** Both fixed stores come from the same plugin catalog, with different journals and explicit opt-in collections. */
export function createPersonalFixedVersionBindings(home: string, spaceId: string, userId: string, check: () => void, withCatalog: LocalWebCatalogRunner, readCatalog?: SyncCatalogReader) {
  const bindings = fixedVersionBindings().map(binding => ({
    store: binding.store,
    ...createVersionRegistration(home, spaceId, userId, check, withCatalog, binding, readCatalog),
  }));
  const artifacts = bindings.find(binding => binding.store === 'library');
  if (!artifacts) throw errors.version_sync_invalid('Artifact sync owner not registered', { key: 'common.error.invalid' });
  return { artifacts, registrations: bindings.map(binding => binding.registration) };
}
/** Existing library entrypoint retained for trusted consumers; process items never pass through this library store. */
export function createPersonalArtifactRegistration(home: string, spaceId: string, userId: string, check: () => void, withCatalog: LocalWebCatalogRunner) {
  return createVersionRegistration(home, spaceId, userId, check, withCatalog, libraryBinding());
}

function createVersionRegistration(home: string, spaceId: string, userId: string, check: () => void, withCatalog: LocalWebCatalogRunner, declared: FixedVersionBinding, readCatalog?: SyncCatalogReader) {
  check();
  const space = ensureStorageSpace(home), library = declared.store === 'library';
  if (space.kind !== 'personal' || space.spaceId !== spaceId || space.ownerUserId !== userId) throw errors.version_sync_scope('Fixed version sync space mismatch', { key: 'common.error.forbidden' });
  const kind = library ? 'artifact' : 'process_item', journal = library ? 'artifacts' : 'process_items';
  const namespace = syncNamespace(declared.selection);
  const readProjects = cachedSyncCatalog(catalog => new Map(projectSyncCatalog(catalog).map(project => [
    project.project_id, { title: project.display_name, path: project.database_path, enabled: !project.recycled },
  ])));
  let refreshed = new Map<string, { title: string; path: string; enabled: boolean }>();
  const projects = () => readCatalog ? readCatalog(readProjects) : refreshed;
  const decode = (key: string): [string, string, string] => {
    const value: unknown = JSON.parse(key);
    if (!Array.isArray(value) || value.length !== 3 || value[1] !== kind || !value.every(part => typeof part === 'string' && part.length > 0 && part.length <= 200)) throw errors.version_sync_invalid('Invalid fixed version sync key', { key: 'common.error.invalid' });
    return value as [string, string, string];
  };
  const borrow = syncOwnerConnection<LocalProjectDatabase>();
  const withProject = <T>(id: string, run: (store: LocalProjectDatabase, project: NonNullable<ReturnType<typeof refreshed.get>>) => T, requireLibrary = true): T => {
    check();
    const project = projects().get(id);
    if (!project || requireLibrary && !project.enabled) throw errors.version_sync_unavailable('Project or artifact plugin unavailable', { key: 'workbench.personal.error.project-unavailable' });
    const { db: store, release } = borrow(project.path, () => new LocalProjectDatabase(project.path), project.path);
    try {
      if (readDatabaseSpace(store.db)?.spaceId !== spaceId) throw errors.version_sync_scope('Fixed version database space mismatch', { key: 'common.error.forbidden' });
      check(); return run(store, project);
    } finally { release(); }
  };
  interface StoredArtifactExtras {
    readonly envelope?: Record<string, unknown>;
    readonly project?: Record<string, unknown>;
    readonly artifact?: FixedVersionExtras;
  }
  const nonEmpty = (record: Record<string, unknown>) => Object.keys(record).length > 0 ? record : undefined;
  const parseEnvelope = (key: string, value: unknown, id: string, requireTrimmedTitle = false) => {
    const [projectId, , artifactId] = decode(key);
    if (projectId !== id) throw errors.version_sync_invalid('Fixed version project mismatch', { key: 'common.error.invalid' });
    const invalid = () => { throw errors.version_sync_invalid('Invalid fixed version content or project', { key: 'common.error.invalid' }); };
    const { fields: top, rest: envelopeRest } = splitFields(value, ['project', 'artifact'], invalid);
    if (!('project' in top) || !('artifact' in top)) invalid();
    const { fields: proj, rest: projectRest } = splitFields(top.project, ['id', 'title'], invalid);
    if (proj.id !== id || typeof proj.title !== 'string' || (requireTrimmedTitle && !proj.title.trim())) {
      throw errors.version_sync_invalid(requireTrimmedTitle ? 'Invalid fixed version project reference' : 'Invalid fixed version content or project', { key: 'common.error.invalid' });
    }
    const context = { spaceId, projectId: id, authorize: check };
    const { bundle, extras: artifactExtras } = splitFixedVersionBundle(top.artifact, context, library);
    if (bundle.identity.artifact_id !== artifactId) throw errors.version_sync_invalid('Fixed version identity mismatch', { key: 'common.error.invalid' });
    if (!library) assertSystemMaterialsProducer(bundle as PortableProcessItem);
    const eRest = nonEmpty(envelopeRest), pRest = nonEmpty(projectRest);
    const storedExtras: StoredArtifactExtras | undefined = eRest || pRest || artifactExtras
      ? { ...(eRest ? { envelope: eRest } : {}), ...(pRest ? { project: pRest } : {}), ...(artifactExtras ? { artifact: artifactExtras } : {}) }
      : undefined;
    return { project: { id, title: proj.title as string }, bundle, storedExtras };
  };
  const combineEnvelope = (project: { id: string; title: string }, bundle: ReturnType<typeof splitFixedVersionBundle>['bundle'], extras: StoredArtifactExtras | undefined) => ({
    ...(extras?.envelope ?? {}),
    project: { ...(extras?.project ?? {}), ...project },
    artifact: mergeFixedVersionExtras(bundle, extras?.artifact),
  });
  const replicaOf = (store: LocalProjectDatabase, project: NonNullable<ReturnType<typeof refreshed.get>>, id: string) => {
    const context = { spaceId, projectId: id, authorize: check };
    const events = { appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
    const owner = library ? createArtifactReplication(store.db, context, events) : createProcessItemReplication(store.db, context, events);
    const replicaDb = namespacedReplicaDatabase(store.replicationDatabase, journal);
    return createSqliteReplica(replicaDb, {
      authorize: check, conflictState: createSyncConflictState, wholeJournalConflictPages: true,
      read(key) {
        const [projectId, , artifactId] = decode(key);
        if (projectId !== id) throw errors.version_sync_invalid('Fixed version project mismatch', { key: 'common.error.invalid' });
        const artifact = owner.read(artifactId);
        if (!artifact) return null;
        const extras = readReplicaExtras(replicaDb, key) as StoredArtifactExtras | undefined;
        return combineEnvelope({ id, title: project.title }, artifact, extras);
      },
      readReceived(key, value) {
        const parsed = parseEnvelope(key, value, id);
        return combineEnvelope(parsed.project, parsed.bundle, parsed.storedExtras);
      },
      apply(key, value) {
        const parsed = parseEnvelope(key, value, id);
        owner.apply(parsed.bundle);
        writeReplicaExtras(replicaDb, key, parsed.storedExtras as Record<string, unknown> | undefined);
      },
      replace(key, value) {
        const parsed = parseEnvelope(key, value, id);
        owner.replace(parsed.bundle);
        writeReplicaExtras(replicaDb, key, parsed.storedExtras as Record<string, unknown> | undefined);
      },
    });
  };
  // Only the catalog collection creates a partition (110-2 ①): content, or a body, for one that is not here yet waits for it.
  const awaitPartition = async (id: string) => {
    check();
    const present = await withCatalog({ homeDirectory: home }, async catalog => { check(); return catalog.listPartitions().some(project => project.project_id === id); });
    check();
    if (!present) throw errors.version_sync_unavailable('Waiting for project catalog sync', { key: 'workbench.personal.error.project-pending' });
  };
  // The bodies the 成果库 keeps itself (111-3b), and the originals over the inline size they name, arrive with their line and are kept before
  // it, in its project, under the same fence as the row.
  const assets = openAssetBlobStore(home);
  const bodies: LibraryBodyStore = {
    record: uuid => assets.record(uuid),
    stream: uuid => assets.stream(uuid),
    put: (input, write) => assets.put(input, { beforeEffect: async () => { await write.beforeEffect(); await awaitPartition(input.partition_id); } }),
    release: uuids => { assets.release(ARTIFACTS_PLUGIN_ID, uuids); },
  };
  const registration: SyncRegistration = {
    locate:key=>objectLink(decode(key)[0]!,{surface:'artifacts',id:decode(key)[2]!}),selection: declared.selection, restoreTier: 'version-store', dependencies: [], title: declared.title,
    content: library ? createArtifactSyncContent(spaceId,{ authorize: check, bodies }) : createSyncJsonContent({ spaceId, authorize: check }),
    async refresh() {
      check();
      refreshed = await withCatalog({ homeDirectory: home }, readProjects);
      check();
    },
    withReplica(run) {
      return run(pagedPartitionedReplica({
        home, namespace, authorize: check,
        singlePartitionBinaryOrder: true,
        partitionTitle: id => projects().get(id)!.title,
        partitions: () => [...projects()].filter(([, project]) => project.enabled).map(([id]) => id),
        partition: key => decode(key)[0], projectPartition:id=>id, projectPartitions:()=>[...projects().keys()],projectAbsent:id=>!projects().has(id),
        withPartition(id, operation,passive) {
          return withProject(id, (store, project) => operation(replicaOf(store, project, id)),!passive);
        },
      }));
    },
    // Validates the complete content, then waits: content for a partition that is not here yet is a temporary owner refusal the engine keeps
    // and retries after the catalog lands.
    async prepare(event) {
      check(); const [id] = decode(event.key);
      parseEnvelope(event.key, event.value, id, true);
      await awaitPartition(id);
    },
  };
  return {
    registration,
    hasReference(projectId: string, reference: { owner: string; collectionId?: string; assetId: string; version?: number }): boolean {
      check();
      if (reference.owner !== 'artifacts' || !projects().get(projectId)?.enabled) return false;
      return withProject(projectId, store => reference.version !== undefined && !!openProjectVersionStores(store).artifacts.query.getLineVersion(projectId,reference.assetId,reference.version), true);
    },
  };
}
