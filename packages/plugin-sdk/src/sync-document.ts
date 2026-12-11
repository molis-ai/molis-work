import {randomUUID} from 'node:crypto';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { syncError } from './sync-errors.js';
import { documentKey, newDocumentState, parseDocumentState, type DocumentState } from './sync-document-state.js';
import { documentReplica } from './sync-document-replica.js';
import { documentRead } from './sync-document-authority.js';

/** One conditional replacement must include business content and its journal, never get + unconditional set. */
export type {SyncDocumentStorage} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type {SyncDocumentStorage} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
export interface SyncDocumentOwner<T> {
  spaceId: string;
  storage: SyncDocumentStorage;
  authorize(): void;
  /** Versions all external inputs to key/value authorization. Document content is versioned separately. */
  visibilityRevision?(): string;
  /** Pure key/current and retained value scope check. Home-only owners explicitly validate their key and account. No snapshot/file reads or mutations. */
  authorizeKey(data:T,key:string,value?:unknown):void;
  initial(): T;
  validate(value: unknown): T;
  /** Stable object keys and content revision tokens, not previews or device paths. */
  observe(data: T): ReadonlyMap<string, string>;
  /** Portable, self-contained value; immutable bytes must be frozen before returning. */
  read(data: T, key: string): unknown | null;
  /** Only this owner interprets incoming facts. Stage immutable files, then change the document. Never execute. */
  apply(data: T, key: string, value: unknown | null): void;
  /**
   * Another device's copy as this version reads it: only the fields this version names, a fresh value. A held conflict keeps this
   * instead of what arrived, so fields this version does not know are never stored. Throws where the copy cannot be read.
   */
  readReceived?(key: string, value: unknown): unknown;
  canUpload?(data: T, key: string): boolean;
  locate?(data:T,key:string):string|null;
  belongsToProject?(data:T,key:string,projectId:string,retained:readonly import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncMutation[]):boolean;
}
export interface SyncDocument<T> {
  read(): T;
  /** The synchronous callback is run once. A CAS failure rejects, never replays side effects. */
  update<R>(mutate: (data: T) => R): R;
  replica: SyncReplicaAdapter;
}
export interface DocumentAccess<T> {
  owner: SyncDocumentOwner<T>;
  inspect<R>(read: (state: DocumentState<T>) => R): R;
  transaction<R>(write: (state: DocumentState<T>) => R): R;
  mark(state: DocumentState<T>, key: string): void;
}

/** Same atomic document primitive for author private-KV stores and owner JSON files. No private platform dependency. */
export const SYNC_DOCUMENT_MAX_BYTES = 500_000_000;

export function createSyncDocument<T>(owner: SyncDocumentOwner<T>): SyncDocument<T> {
  documentKey(owner.spaceId);
  if (typeof owner.storage.compareAndSet !== 'function') throw syncError('unsupported', 'sync.atomic_write_unsupported');
  if (typeof owner.authorizeKey !== 'function') throw syncError('unsupported', 'sync.key_check_missing');
  const load = () => {
    owner.authorize(); const source = owner.storage.read();
    const state = source === null ? newDocumentState(owner.spaceId, owner.validate(owner.initial())) : parseDocumentState(source, owner.spaceId, owner.validate);
    return { source, state };
  };
  const access: DocumentAccess<T> = {
    owner,
    inspect(read) { const { state } = load(), result = read(state); owner.authorize(); return result; },
    transaction(write) {
      const { source, state } = load(), result = write(state);
      state.data = owner.validate(state.data); owner.authorize();
      const value = JSON.stringify(state);
      if (value === source) {
        if (owner.storage.read() !== source) throw syncError('conflict', 'sync.local_document_changed');
        owner.authorize();
        return result;
      }
      if (Buffer.byteLength(value) > SYNC_DOCUMENT_MAX_BYTES) throw syncError('limit', 'sync.catalog_size_limit');
      parseDocumentState(value, owner.spaceId, owner.validate);
      if (!owner.storage.compareAndSet(source, value)) throw syncError('conflict', 'sync.local_document_changed');
      return result;
    },
    mark(state, key) {
      documentKey(key);
      if (!Number.isSafeInteger(state.seq + 1)) throw syncError('limit', 'sync.local_revision_limit');
      state.changes.push({ key, seq: ++state.seq });
    },
  };
  return {
    read: () => access.inspect(state => structuredClone(state.data)),
    update: mutate => access.transaction(state => {
      const previous=structuredClone(state.data),before = observed(owner.observe(state.data)), result = mutate(state.data);
      if (result && (typeof result === 'object' || typeof result === 'function') && 'then' in result) throw syncError('invalid', 'sync.async_commit_invalid');
      const after = observed(owner.observe(state.data));
      for (const key of new Set([...before.keys(), ...after.keys()])) if (before.get(key) !== after.get(key)) {
        if(before.has(key)&&!after.has(key)){
          const local=documentRead(access,{...state,data:previous},key);
          if(local!==null)state.history.push({id:randomUUID(),key,choice:'local_delete',local,remote:null});
        }
        access.mark(state, key);
      }
      return result;
    }),
    replica: documentReplica(access),
  };
}
function observed(values: ReadonlyMap<string, string>): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, value] of values) {
    documentKey(key);
    if (typeof value !== 'string' || !value || value.length > 1000) throw syncError('invalid', 'sync.asset_version_invalid');
    result.set(key, value);
  }
  return result;
}
