import { syncActionError } from '@molis-ai/molis-work-sync-journal';
import type { PluginInstanceRecord, PluginSyncBinding, PluginSyncCollection, PluginSyncIdentity } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SyncContentCodec, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { PluginHostLifecycle } from '@molis-ai/molis-work-plugin-runtime';
import { pluginHoldsNow, pluginManifestDigest } from '@molis-ai/molis-work-plugin-runtime';

export interface RuntimeSyncCollection extends PluginSyncIdentity {
  readonly workProduct?: PluginSyncBinding['workProduct'];
  readonly hasReference?: (projectId: string, assetId: string, version?: number) => boolean;
  readonly prepareUploads?: () => Promise<readonly {key:string;error:unknown}[]>;
  readonly collection: PluginSyncCollection;
  readonly dependencies: readonly PluginSyncCollection[];
  /** Passive current-lifecycle projection for a Host directory, without reading any business content. */
  available(): boolean;
  readonly replica: SyncReplicaAdapter;
  readonly content?: SyncContentCodec;
  readonly copy?: (direction: 'source' | 'target') => import('@molis-ai/molis-work-contracts/services/placement').ProjectCopyOwner;
}
export interface RuntimeSyncAuthority {
  authorize(): void;
  record(installId: string): PluginInstanceRecord | null;
  /** Live permission oracle (UPS) when binding without a full lifecycle installation/activation source. */
  holds?(permission: string): boolean;
}

/** Resolve only an already enabled installation. Discovery never installs, grants or revives a disabled plugin. */
export async function bindRuntimeSyncCollection(lifecycle: PluginHostLifecycle, pluginId: string, collectionId: string, authority: RuntimeSyncAuthority, options: {readonly activeOnly?:boolean} = {}): Promise<RuntimeSyncCollection | null> {
  authority.authorize();
  const manifest = lifecycle.manifest(pluginId), collection = manifest?.sync?.collections.find(row => row.id === collectionId);
  if (!manifest || !collection || !lifecycle.enabledPluginIds().includes(pluginId)) return null;
  const instance = options.activeOnly ? lifecycle.activeInstance?.(pluginId) : await lifecycle.ensureStarted(pluginId); authority.authorize();
  if (!instance) return null;
  const binding = instance.contribution.sync?.find(row => row.collection_id === collectionId);
  if (!binding) return null;
  const installed = authority.record(instance.install_id), digest = pluginManifestDigest(manifest);
  const initialInstallation = typeof lifecycle.installation === 'function' ? lifecycle.installation(pluginId) : undefined;
  const holdsLive = (current: PluginInstanceRecord, permission: string): boolean => {
    if (!current.grants.includes(permission)) return false;
    if (authority.holds && !authority.holds(permission)) return false;
    const activation = instance.source?.()?.activation;
    if (activation && !pluginHoldsNow(activation, permission)) return false;
    if (typeof lifecycle.installation === 'function') {
      const live = lifecycle.installation(pluginId);
      if (live) {
        return live.running
          && live.install_id === current.install_id
          && live.installation_generation === current.installation_generation
          && live.holds(permission);
      }
      if (initialInstallation) return false;
    }
    return true;
  };
  const check = () => {
    authority.authorize();
    if (!instance.active()) throw syncActionError('actions.forbidden', 'sync.instance_replaced');
    const current = authority.record(instance.install_id), currentManifest = lifecycle.manifest(pluginId);
    if (!installed || !current || current.state !== 'running' || current.install_id !== instance.install_id || current.plugin_id !== manifest.plugin_uuid || current.installation_generation !== installed.installation_generation
      || current.package_digest !== installed.package_digest
      || !holdsLive(current, 'storage:private')
      || !currentManifest || pluginManifestDigest(currentManifest) !== digest) throw syncActionError('actions.forbidden', 'sync.installation_changed');
  };
  check();
  return Object.freeze({ plugin_uuid: manifest.plugin_uuid, collection: frozenCollection(collection), dependencies: Object.freeze(manifest.sync!.collections.filter(row => collection.requires.includes(row.id)).map(frozenCollection)),
    available() { try { check(); return true; } catch { return false; /* Directory state, never a replacement authorization. */ } }, ...guardBinding(binding, check, () => {
      check();
      const record = authority.record(instance.install_id);
      if (!record) throw syncActionError('actions.forbidden', 'sync.installation_revoked');
      const liveGrants = record.grants.filter(permission => holdsLive(record, permission)).sort();
      return JSON.stringify([record.installation_generation, liveGrants]);
    }) });
}

function frozenCollection(collection: PluginSyncCollection): PluginSyncCollection {
  return Object.freeze({ ...collection, requires: Object.freeze([...collection.requires]) });
}

function guardBinding(binding: PluginSyncBinding, check: () => void, grants: () => string): Pick<RuntimeSyncCollection, 'workProduct' | 'replica' | 'content' | 'copy' | 'prepareUploads' | 'hasReference'> {
  const source = binding.replica;
  const locate = source.locate ?? binding.locate;
  const invoke = <T>(run: () => T): T => { check(); const result = run(); check(); return result; };
  const replica: SyncReplicaAdapter = {
    ...(source.conflictWindow ? { conflictWindow: query => invoke(() => {
      const permissions = grants();
      const page = source.conflictWindow!({ ...query, permissionRevision: JSON.stringify([permissions, query.permissionRevision]) });
      if (permissions !== grants()) throw syncActionError('actions.forbidden', 'sync.read_permission_changed');
      return page;
    }) } : {}),
    ...(source.statusRevision ? { statusRevision: () => invoke(() => {
      const token = source.statusRevision!();
      return token === null ? null : JSON.stringify([grants(), token]);
    }) } : {}),
    authorizeKey:(key,value)=>invoke(()=>{if(!source.authorizeKey)throw syncActionError('actions.forbidden', 'sync.key_check_missing');source.authorizeKey(key,value);}),
    next: options => invoke(() => source.next(options)), acknowledge: (key, id, revision) => invoke(() => source.acknowledge(key, id, revision)),
    receive: (event, options) => invoke(() => source.receive(event, options)), cursor: () => invoke(() => source.cursor()),
    counts: () => invoke(() => source.counts()), conflicts: () => invoke(() => source.conflicts()),
    resolve: (key, choice, revision, state) => invoke(() => source.resolve(key, choice, revision, state)),
    ...(source.maintain?{maintain:()=>invoke(()=>source.maintain!())}:{}),
    ...(locate ? { locate: key => invoke(() => locate(key)) } : {}),
    ...(source.hasProjectChanges ? { hasProjectChanges: id => invoke(() => source.hasProjectChanges!(id)) } : {}),
    ...(source.uploadMark ? { uploadMark: key => invoke(() => source.uploadMark!(key)) } : {}),
    ...(source.renewUpload ? { renewUpload: (key, mark) => invoke(() => source.renewUpload!(key, mark)) } : {}),
    ...(source.retryWaiting ? { retryWaiting: () => invoke(() => source.retryWaiting!()) } : {}),
    ...(source.inspectConflict ? { inspectConflict: key => invoke(() => source.inspectConflict!(key)) } : {}),
    ...(source.recoveries ? { recoveries: () => invoke(() => source.recoveries!()) } : {}),
    ...(source.inspectRecovery ? { inspectRecovery: id => invoke(() => source.inspectRecovery!(id)) } : {}),
    ...(source.restoreRecovery ? { restoreRecovery: (id, choice, revision) => invoke(() => source.restoreRecovery!(id, choice, revision)) } : {}),
  };
  const content = binding.content;
  const copy = binding.copy ? (direction: 'source' | 'target') => {
    const owner = invoke(() => binding.copy!(direction));
    return { ...(owner.prepare ? {async prepare(asset: import('@molis-ai/molis-work-contracts/services/placement').ProjectCopyAsset) { check(); await owner.prepare!(asset); check(); }} : {}), kinds: Object.freeze([...owner.kinds]), read: reference => invoke(() => owner.read(reference)),
      snapshot: projectId => invoke(() => owner.snapshot(projectId)), references: asset => invoke(() => owner.references(asset)),
      fork: (asset, identity) => invoke(() => owner.fork(asset, identity)), apply: asset => invoke(() => owner.apply(asset)),
    } satisfies import('@molis-ai/molis-work-contracts/services/placement').ProjectCopyOwner;
  } : undefined;
  return { ...(binding.workProduct ? { workProduct: (value: unknown) => invoke(() => binding.workProduct!(value)) } : {}),
    ...(binding.hasReference ? {hasReference(projectId:string,assetId:string,version?:number){
    if(!projectId||projectId.length>80||!assetId||assetId.length>200||version!==undefined&&(!Number.isSafeInteger(version)||version<1))throw syncActionError('actions.input_invalid', 'sync.reference_id_invalid');
    const result=invoke(()=>binding.hasReference!(projectId,assetId,version));
    if(typeof result!=='boolean')throw syncActionError('actions.input_invalid', 'sync.reference_result_invalid');return result;
  }} : {}), ...(binding.prepareUploads ? {async prepareUploads(){check();const result=await binding.prepareUploads!();check();return result;}} : {}), replica: Object.freeze(replica), ...(copy ? {copy} : {}), ...(content ? { content: Object.freeze({
    ...(content.prepare ? {async prepare(key:string,value:unknown) { check(); await content.prepare!(key,value); check(); }} : {}),
    encode: (key, value) => invoke(() => content.encode(key, value)),
    ...(content.encodeAsync ? {async encodeAsync(key:string,value:unknown) {
      check();
      const encoded=await content.encodeAsync!(key,value);
      check();
      return encoded;
    }} : {}),
    async decode(key, value, read) {
      check(); const result = await content.decode(key, value, async reference => { check(); const bytes = await read(reference); check(); return bytes; }); check(); return result;
    },
  } satisfies SyncContentCodec) } : {}) };
}
