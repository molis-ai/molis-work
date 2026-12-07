import { createPluginSectionsBinding } from './plugin-sync-sections.js';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginSyncClient, PluginSyncBusinessDatabase, SyncAggregateDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-sync';
import type { ReplicaDatabase } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createPluginSyncService } from '@molis-ai/molis-work-plugin-runtime';
import { createAggregateReplica, createAggregateCopy, createSqliteReplica, createCollectionCopy, readDatabaseSpace } from '@molis-ai/molis-work-storage';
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
const syncLibraryRevisions = new WeakMap<PluginSyncClient, Map<string, PassiveSyncSample>>();

/** Passive status-revision probe captured for a collection built through `sync` (used when `binding.replica` crosses the ExtensionHost). */
export function passiveSyncLibraryRevision(sync: PluginSyncClient | undefined, collectionId: string): PassiveSyncSample | undefined {
  return sync ? syncLibraryRevisions.get(sync)?.get(collectionId) : undefined;
}

/** Retaining this service or an adapter never retains a login lease. Every operation reads its current authority scope. */
export function pluginSyncLibrary(port: PluginSyncLibraryPort): PluginSyncClient {
  const collectionRevisions = new Map<string, PassiveSyncSample>();
  const authority = (collectionId: string, write = false) => {
    port.assertActive();
    const collection = port.manifest.sync?.collections.find(row => row.id === collectionId);
    if (!collection) throw new ActionError('actions.forbidden', '当前插件未声明这个同步集合');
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
    if (readDatabaseSpace(db)?.spaceId !== context.spaceId) throw new ActionError('actions.forbidden', '同步操作与当前库的空间归属不符');
    const result = run(db, context);
    context.authorize();
    return result;
  };
  const adapter = (collectionId: string, create: (db: ReplicaDatabase, context: ReturnType<typeof pluginSyncAuthority>, until: Promise<void>) => SyncReplicaAdapter, revision?: () => string | null): SyncReplicaAdapter => {
    const call = <T>(run: (adapter: SyncReplicaAdapter) => T, write = false): T => use(collectionId, (db, context) => {
      let end!: () => void;
      const done = new Promise<void>(resolve => { end = resolve; });
      try { return run(create(db, context, done)); }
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
      authorizeKey:(key,value)=>call(a=>{if(!a.authorizeKey)throw new ActionError('actions.forbidden','同步主人尚未声明标识授权');a.authorizeKey(key,value);}),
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
      return createSqliteReplica(db, { ...owner, authorize: context.authorize, conflictState: context.conflictState });
    }, definition.statusRevision ? () => definition.statusRevision!() : definition.statusScope === 'library' ? () => 'library' : undefined);
  }, collectionCopy(collectionId, definition, direction) {
    const strategy = definition.copy;
    if (!strategy) throw new ActionError('actions.input_invalid', '此集合没有声明本机复制内容');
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

/** A library plugin reaches each collection through its declared library owner. */
export function combinePluginSyncLibraries(manifest: PluginManifest, library?: PluginSyncClient): PluginSyncClient | undefined {
  if (!library) return undefined;
  const select = (id: string) => {
    const collection = manifest.sync?.collections.find(row => row.id === id);
    const declared = (['home', 'partition'] as const).filter(scope => manifest.databases?.[scope]);
    const scope = collection?.database ?? (declared.length === 1 ? declared[0] : undefined);
    // Both Home and partition libraries open via `services.database`, so their collections come through the same client.
    const client = scope === 'home' || scope === 'partition' ? library : undefined;
    if (!collection || !client) throw new ActionError('actions.forbidden', '当前实例没有这个同步集合所属的库');
    return client;
  };
  const combined = Object.freeze({
    sections: (id, definition) => select(id).sections(id, definition),
    collection: (id, definition) => select(id).collection(id, definition),
    collectionCopy: (id, definition, direction) => select(id).collectionCopy(id, definition, direction),
    aggregate: (id, definitions) => select(id).aggregate(id, definitions),
    copy: (id, definitions, direction) => select(id).copy(id, definitions, direction),
    retain: (id, transaction, key, value) => select(id).retain(id, transaction, key, value),
  } satisfies PluginSyncClient);
  const revisions = syncLibraryRevisions.get(library);
  if (revisions) syncLibraryRevisions.set(combined, revisions);
  return combined;
}
