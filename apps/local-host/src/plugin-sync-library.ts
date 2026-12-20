import { createPluginSectionsBinding } from './plugin-sync-sections.js';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { withAttentionExtras } from "./attention-sync.js";
import { ATTENTION_SYNC_COLLECTION_ID, type PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginSyncLibrary, PluginSyncBusinessDatabase, PluginSyncCollectionOwner, SyncAggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { ReplicaDatabase } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createPluginSyncService } from '@molis-ai/molis-work-module-sync-replication';
import { readDatabaseSpace } from '@molis-ai/molis-work-storage';
import { createSqliteReplica, readReplicaExtras, writeReplicaExtras } from '@molis-ai/molis-work-sync-journal';
import { createAggregateReplica, createAggregateCopy, createCollectionCopy } from '@molis-ai/molis-work-module-sync-replication';
import { pluginSyncAuthority } from './plugin-sync-authority.js';
import { createSyncConflictIndex } from '@molis-ai/molis-work-plugin-sdk';
import { databaseStamp, passiveSyncRevisions } from './sync-status-revision.js';
import { outlivesCall } from './extension-host/handle-lifetimes.js';

/** Trusted verified-library owner. Its database accessor includes the collection's platform journal namespace. */
export interface PluginSyncLibraryPort {
  readonly databasePath?: string;
  readonly approvalDb?: ReplicaDatabase;
  inTransaction?(): boolean;
  readonly home: string;
  readonly manifest: PluginManifest;
  readonly tables: ReadonlyMap<string, ReadonlySet<string>>;
  assertActive(): void;
  authorize(permission: string): void;
  readonly readPermission: string;
  readonly writePermission: string;
  database(collectionId: string): ReplicaDatabase;
  businessDatabase(authorize: () => void): PluginSyncBusinessDatabase;
  actorId(): string;
  projectId(): string;
  retain(collectionId: string, transaction: import('@molis-ai/molis-work-contracts/platform/plugin').PluginDatabaseTransaction, key: string, value: unknown): void;
}

type PassiveSyncSample = NonNullable<ReturnType<typeof passiveSyncRevisions.get>>;
const syncLibraryRevisions = new WeakMap<PluginSyncLibrary, Map<string, PassiveSyncSample>>();

/** Passive status-revision probe captured for a collection built through `sync` (used when `binding.replica` crosses the ExtensionHost). */
export function passiveSyncLibraryRevision(sync: PluginSyncLibrary | undefined, collectionId: string): PassiveSyncSample | undefined {
  return sync ? syncLibraryRevisions.get(sync)?.get(collectionId) : undefined;
}

/** Keeps unknown Decision 105 fields in the Host's `replica_extras` table without exposing journal SQL to the plugin. */
function withCollectionExtras(db: ReplicaDatabase, owner: PluginSyncCollectionOwner): PluginSyncCollectionOwner {
  if (!owner.extractExtras && !owner.mergeExtras) return owner;
  return {
    ...owner,
    read(key) {
      const value = owner.read(key);
      if (value === null || !owner.mergeExtras) return value;
      const extras = readReplicaExtras(db, key);
      return extras ? owner.mergeExtras(key, value, extras) : value;
    },
    apply(key, value) {
      owner.apply(key, value);
      if (value === null) {
        writeReplicaExtras(db, key, undefined);
        return;
      }
      if (owner.extractExtras) {
        writeReplicaExtras(db, key, owner.extractExtras(key, value));
      }
    },
  };
}

/** Retaining this service or an adapter never retains a login lease. Every operation reads its current authority scope. */
export function pluginSyncLibrary(port: PluginSyncLibraryPort): PluginSyncLibrary {
  const collectionRevisions = new Map<string, PassiveSyncSample>();
  const authority = (collectionId: string, write = false) => {
    port.assertActive();
    const collection = port.manifest.sync?.collections.find(row => row.id === collectionId);
    if (!collection) throw new ActionError('actions.forbidden', 'Plugin did not declare this sync collection', { text_key: 'common.error.forbidden' });
    const context = pluginSyncAuthority(port.home, { plugin_uuid: port.manifest.plugin_uuid,
      collection_id: collection.id });
    const authorize = context.authorize;
    context.authorize = () => { port.assertActive(); port.authorize(port.readPermission); if (write) port.authorize(port.writePermission); authorize(); port.assertActive(); };
    context.authorize();
    return context;
  };
  const use = <T>(collectionId: string, run: (db: ReplicaDatabase, context: ReturnType<typeof pluginSyncAuthority>) => T, write = false): T => {
    const context = authority(collectionId, write);
    const db = port.database(collectionId);
    if (readDatabaseSpace(db)?.spaceId !== context.spaceId) throw new ActionError('actions.forbidden', 'Sync operation and library belong to different spaces', { text_key: 'common.error.forbidden' });
    const result = run(db, context);
    context.authorize();
    return result;
  };
  const adapter = (collectionId: string, create: (db: ReplicaDatabase, context: ReturnType<typeof pluginSyncAuthority>, until: Promise<void>) => SyncReplicaAdapter, revision?: () => string | null): SyncReplicaAdapter => {
    const call = <T>(run: (adapter: SyncReplicaAdapter) => T, write = false): T => use(collectionId, (db, context) => {
      let end!: () => void;
      const done = new Promise<void>(resolve => { end = resolve; });
      // C-11: even a row that carries a project_id cannot name a sibling library or borrow its membership.
      const partition = port.projectId();
      const own = (id: string) => {
        context.authorize();
        if (id !== partition) throw new ActionError('actions.forbidden', 'Sync record belongs to another partition', { text_key: 'common.error.forbidden' });
      };
      const scoped: typeof context = { ...context,
        project(id) { own(id); return context.project(id); },
        canUploadProject(id) { return id === partition && context.canUploadProject(id); },
        hasArtifact(id, asset, version) { own(id); return context.hasArtifact(id, asset, version); },
        ...(context.hasReference ? {hasReference(id, reference) { own(id); return context.hasReference!(id, reference); }} : {}),
      };
      try { return run(create(db, scoped, done)); }
      finally { end(); }
    }, write);
    const metadata = port.manifest.sync?.collections.find(c => c.id === collectionId);
    const { databasePath, readPermission } = port;
    const required = [readPermission];
    if (metadata?.sections?.journal) required.push('journal:project');
    if (metadata?.sections?.platform.includes('relation-edges')) required.push('context-ledger:read', 'context-ledger:write');
    const sample = (check: (permission: string) => void) => {
      required.forEach(check);
      // Aggregate/section visibility is implemented by the Host and depends on project
      // membership + this physical library. Tracking owners may consult additional grants.
      const token = revision?.() ?? null;
      const result = token === null || !databasePath ? null : JSON.stringify([token, databaseStamp(databasePath)]);
      required.forEach(check);
      return result;
    };
    const statusRevision = () => {
      port.assertActive();
      return port.inTransaction?.() ? null : sample(perm => port.authorize(perm));
    };
    const visible = () => call(a => a.conflicts());
    const window = createSyncConflictIndex(() => {
      const scope = authority(collectionId).permissionRevision?.();
      const token = statusRevision();
      return scope == null || token === null ? null : JSON.stringify([scope, token]);
    });
    const replica: SyncReplicaAdapter = {
      statusRevision, conflictWindow: query => window(query, visible),
      authorizeKey: (key, value) => call(a => {
        if (!a.authorizeKey) throw new ActionError('actions.forbidden', 'Sync adapter has no key authorizer', { text_key: 'common.error.forbidden' });
        a.authorizeKey(key, value);
      }),
      next: options => call(a => a.next(options)), acknowledge: (key, operation, revision) => call(a => a.acknowledge(key, operation, revision)),
      receive: (event, options) => call(a => a.receive(event, options), true), cursor: () => call(a => a.cursor()), counts: () => call(a => a.counts()),
      conflicts: visible, resolve: (key, choice, revision, state) => call(a => a.resolve(key, choice, revision, state), true),
      retryWaiting: () => call(a => a.retryWaiting!(), true), hasProjectChanges: project => call(a => a.hasProjectChanges!(project)),
      inspectConflict: key => call(a => a.inspectConflict!(key)), recoveries: () => call(a => a.recoveries!()),
      inspectRecovery: id => call(a => a.inspectRecovery!(id)), restoreRecovery: (id, choice, revision) => call(a => a.restoreRecovery!(id, choice, revision), true),
    };
    passiveSyncRevisions.set(replica, sample);
    collectionRevisions.set(collectionId, sample);
    return replica;
  };
  const businessReader = (authorize: () => void) => {
    const business = port.businessDatabase(authorize);
    return Object.freeze({prepare(sql: string) { const statement = business.prepare(sql); return Object.freeze({get: statement.get, all: statement.all}); }});
  };
  const dependencies = (definitions: readonly SyncAggregateDefinition[], authorize: () => void): readonly SyncAggregateDefinition[] => definitions.map<SyncAggregateDefinition>(definition => ({...definition,
    ...(definition.dependencies ? {dependencies: (value, context, projectId) => definition.dependencies!(value, context, projectId, businessReader(authorize))} : {}),
  }));
  const scopedBusinessDatabase = (authorize: () => void, until: Promise<void>): PluginSyncBusinessDatabase => {
    const business = port.businessDatabase(authorize);
    return outlivesCall({
      exec(sql: string) { business.exec(sql); },
      prepare(sql: string) { return outlivesCall(business.prepare(sql), until); },
    }, until);
  };
  const aggregate = (collectionId: string, definitions: readonly SyncAggregateDefinition[]) => adapter(collectionId, (db, context) => createAggregateReplica(db, dependencies(definitions, context.authorize), context), () => 'library');
  const service = createPluginSyncService({ ...port, aggregate, sections(collectionId, definition) { return createPluginSectionsBinding(port, collectionId, definition, (id, create) => adapter(id, create, () => 'library')); }, collection(collectionId, definition) {
    return adapter(collectionId, (db, context, until) => {
      const owner = definition.create(scopedBusinessDatabase(context.authorize, until), outlivesCall({ ...context, actorId: port.actorId() }, until));
      const projection = collectionId === ATTENTION_SYNC_COLLECTION_ID ? withAttentionExtras(db, owner) : withCollectionExtras(db, owner);
      const partition = port.manifest.databases?.partition ? port.projectId() : undefined;
      const scopedProjection = partition === undefined ? projection : {
        ...projection,
        authorizeKey: (key: string) => { projection.authorizeKey?.(key); context.authorize(); context.project(partition); },
        canUpload: (key: string) => {
          if (projection.canUpload && projection.canUpload(key) === false) return false;
          return context.canUploadProject(partition) !== false;
        },
        belongsToProject: (key: string, target: string, retained: () => readonly import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncMutation[]) => {
          projection.belongsToProject?.(key, target, retained);
          return target === partition;
        },
      };
      return createSqliteReplica(db, { ...scopedProjection, authorize: context.authorize, conflictState: context.conflictState });
    }, definition.statusRevision ? () => definition.statusRevision!() : definition.statusScope === 'library' ? () => 'library' : undefined);
  }, collectionCopy(collectionId, definition, direction) {
    const strategy = definition.copy;
    if (!strategy) throw new ActionError('actions.input_invalid', 'Sync collection has no local copy strategy', { text_key: 'common.error.invalid' });
    const call = <T>(run: (owner: ReturnType<typeof createCollectionCopy>) => T, write = false): T => use(collectionId, (db, context) => {
      let end!: () => void;
      const done = new Promise<void>(resolve => { end = resolve; });
      try {
        const owner = definition.create(scopedBusinessDatabase(context.authorize, done), outlivesCall({ ...context, actorId: port.actorId() }, done));
        return run(createCollectionCopy(db, businessReader(context.authorize), owner, strategy, {...context, direction}));
      } finally { end(); }
    }, write);
    return {kinds: [strategy.kind], read: reference => call(owner => owner.read(reference)), snapshot: project => call(owner => owner.snapshot(project)),
      references: asset => call(owner => owner.references(asset)), fork: (asset, identity) => call(owner => owner.fork(asset, identity)), apply: asset => call(owner => owner.apply(asset), true)};
  }, copy(collectionId, definitions, direction) {
    const call = <T>(run: (owner: ReturnType<typeof createAggregateCopy>) => T, write = false): T => use(collectionId, (db, context) => run(createAggregateCopy(db, dependencies(definitions, context.authorize), {...context, direction})), write);
    return {
      kinds: definitions.flatMap(definition => definition.copy ? [definition.copy.kind] : []),
      read: reference => call(owner => owner.read(reference)), snapshot: project => call(owner => owner.snapshot(project)),
      references: asset => call(owner => owner.references(asset)), fork: (asset, identity) => call(owner => owner.fork(asset, identity)),
      apply: asset => call(owner => owner.apply(asset), true),
    };
  } });
  syncLibraryRevisions.set(service, collectionRevisions);
  return service;
}
