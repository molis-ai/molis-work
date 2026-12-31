import { randomUUID, createHash } from "node:crypto";
import type { SyncEvent, SyncMutation, SyncConflictQuery, SyncConflictWindow, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { sha256Hex } from "./digest.js";
import { compareCodeUnits } from "./json-value.js";
import { ACTION_ERROR_CODE, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { syncError, syncRefusalReason } from "./sync-errors.js";
import type { SyncDocumentStorage } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSyncProjection } from "@molis-ai/molis-work-contracts/platform/plugin-sync";

export interface DocumentConflict { event: SyncEvent; reason: string; waiting: boolean }

export interface DocumentRecovery { id: string; key: string; choice: string; local: unknown; remote: unknown }

export interface DocumentState<T> {
  version: 1; spaceId: string; device: string; seq: number; cursor: number; data: T;
  changes: { key: string; seq: number }[];
  heads: { key: string; revision: number }[];
  outbox: { through: number; operation: SyncMutation }[];
  conflicts: DocumentConflict[];
  history: DocumentRecovery[];
}

/**
 * Refuses what is not complete JSON while it sorts, reading each field once. Not `canonicalJsonText`: a document can hold
 * integer-shaped keys, and the conflict state digests this text, so its order stays what these bytes have always been.
 */
export function canonicalDocumentValue(value: unknown): string {
  const ancestors = new Set<object>(); let count = 0;
  const sort = (input: unknown, depth = 0): unknown => {
    if (++count > 1000000 || depth > 100) throw syncError('limit', 'sync.structure_limit');
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object' || ancestors.has(input)
      || (!Array.isArray(input) && ![Object.prototype, null].includes(Object.getPrototypeOf(input)))) throw syncError('invalid', 'sync.json_value_invalid');
    ancestors.add(input);
    const result: unknown = Array.isArray(input) ? Array.from(input, item => sort(item, depth + 1))
      : Object.fromEntries(Object.entries(input).sort(([a], [b]) => compareCodeUnits(a, b)).map(([key, item]) => [key, sort(item, depth + 1)]));
    ancestors.delete(input); return result;
  };
  // No byte cap of the SDK's own: what an upload may carry is the account's quota, which the service answers. Only a value the runtime
  // cannot hold as one string refuses it here.
  let encoded: string | undefined;
  try { encoded = JSON.stringify(sort(value)); } catch (error) {
    if (error instanceof RangeError) throw syncError('limit', 'sync.asset_size_limit');
    throw error;
  }
  if (encoded === undefined) throw syncError('invalid', 'sync.json_value_invalid');
  return encoded;
}

export function documentKey(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 500) throw syncError('invalid', 'sync.asset_key_invalid');
}

export function documentEvent(value: unknown): SyncEvent {
  const row = record(value);
  if (Object.keys(row).sort().join(',') !== 'base,key,operationId,revision,value') throw syncError('invalid', 'sync.invalid_event');
  mutation(row);
  if (!integer(row.revision, 1) || Number(row.revision) <= Number(row.base)) throw syncError('invalid', 'sync.event_revision_invalid');
  return { operationId: String(row.operationId), key: String(row.key), base: Number(row.base), revision: Number(row.revision), value: structuredClone(row.value) };
}

export function newDocumentState<T>(spaceId: string, data: T): DocumentState<T> {
  return { version: 1, spaceId, device: randomUUID(), seq: 0, cursor: 0, data,
    changes: [], heads: [], outbox: [], conflicts: [], history: [] };
}

/** Strict current local format. Malformed input is never rewritten as an empty document. */
export function parseDocumentState<T>(source: string, spaceId: string, validate: (value: unknown) => T): DocumentState<T> {
  let value: unknown;
  try { value = JSON.parse(source); } catch { throw syncError('invalid', 'sync.catalog_json_invalid'); }
  return parseSyncDocumentValue(value, spaceId, validate);
}

/** Validate the same replication envelope when an owner upgrades its physical file. */
export function parseSyncDocumentValue<T>(value: unknown, spaceId: string, validate: (value: unknown) => T): DocumentState<T> {
  const row = record(value);
  if (Object.keys(row).sort().join(',') !== 'changes,conflicts,cursor,data,device,heads,history,outbox,seq,spaceId,version'
    || row.version !== 1 || typeof row.device !== 'string' || !row.device || !integer(row.seq) || !integer(row.cursor)) throw syncError('invalid', 'sync.catalog_version_invalid');
  if (row.spaceId !== spaceId) throw syncError('scope', 'sync.catalog_space_mismatch');
  const changes = rows(row.changes), heads = rows(row.heads), outbox = rows(row.outbox), conflicts = rows(row.conflicts), history = rows(row.history);
  const seen = new Set<number>();
  for (const entry of changes) {
    exact(entry, ['key', 'seq']); documentKey(entry.key);
    if (!integer(entry.seq, 1) || Number(entry.seq) > Number(row.seq) || seen.has(Number(entry.seq))) throw syncError('invalid', 'sync.change_sequence_invalid');
    seen.add(Number(entry.seq));
  }
  unique(heads, entry => { exact(entry, ['key', 'revision']); documentKey(entry.key); if (!integer(entry.revision, 1)) throw syncError('invalid', 'sync.asset_revision_invalid'); return entry.key; });
  unique(outbox, entry => {
    exact(entry, ['operation', 'through']); const operation = record(entry.operation); exact(operation, ['operationId', 'key', 'base', 'value']); mutation(operation);
    if (!integer(entry.through, 1) || Number(entry.through) > Number(row.seq) || !changes.some(change => change.key === operation.key && Number(change.seq) <= Number(entry.through))) throw syncError('invalid', 'sync.frozen_range_invalid');
    return String(operation.key);
  });
  unique(conflicts, entry => {
    exact(entry, ['event', 'reason', 'waiting']); const event = documentEvent(entry.event);
    if (typeof entry.reason !== 'string' || entry.reason.length > 1000 || !ACTION_ERROR_CODE.test(entry.reason) || typeof entry.waiting !== 'boolean') throw syncError('invalid', 'sync.conflict_record_invalid');
    return event.key;
  });
  unique(history, entry => { exact(entry, ['id', 'key', 'choice', 'local', 'remote']); documentKey(entry.key);
    if (typeof entry.id !== 'string' || !entry.id || typeof entry.choice !== 'string' || !['local', 'remote', 'restore_local', 'restore_remote'].includes(entry.choice)) throw syncError('invalid', 'sync.recovery_record_invalid'); return entry.id; });
  const data = validate(structuredClone(row.data));
  return { ...row, data } as DocumentState<T>;
}

function mutation(row: Record<string, unknown>): void {
  documentKey(row.key);
  if (typeof row.operationId !== 'string' || !row.operationId || row.operationId.length > 200 || !integer(row.base)
    || !Object.hasOwn(row, 'value')) throw syncError('invalid', 'sync.operation_format_invalid');
  canonicalDocumentValue(row.value);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw syncError('invalid', 'sync.catalog_format_invalid');
  return value as Record<string, unknown>;
}

function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > 100000) throw syncError('limit', 'sync.catalog_records_limit');
  return value.map(record);
}

function integer(value: unknown, minimum = 0): boolean { return Number.isSafeInteger(value) && Number(value) >= minimum; }

function exact(row: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(row).sort().join(',') !== [...keys].sort().join(',')) throw syncError('invalid', 'sync.catalog_unknown_field');
}

function unique(input: Record<string, unknown>[], key: (row: Record<string, unknown>) => string): void {
  const seen = new Set<string>();
  for (const row of input) { const id = key(row); if (seen.has(id)) throw syncError('invalid', 'sync.catalog_duplicate_record'); seen.add(id); }
}

export function documentHead<T>(state: DocumentState<T>, key: string): number {
  return state.heads.find(row => row.key === key)?.revision ?? 0;
}

export function documentSetHead<T>(state: DocumentState<T>, key: string, revision: number): void {
  const head = state.heads.find(row => row.key === key);
  if (head) head.revision = Math.max(head.revision, revision);
  else state.heads.push({ key, revision });
}

function failureKind(error: unknown): unknown {
  if (!error || typeof error !== 'object') return undefined;
  const kind = 'kind' in error ? error.kind : undefined;
  return kind ?? ('code' in error && typeof error.code === 'string' ? platformErrorKind(error.code) : undefined);
}

/** Owner scope is checked without exporting a snapshot or reading external files. */
export function authorizeDocumentKey<T>(access:DocumentAccess<T>,state:DocumentState<T>,key:string,value?:unknown):void {
  documentKey(key);access.owner.authorize();access.owner.authorizeKey(state.data,key,value);access.owner.authorize();
}

/** Bound lists can omit inaccessible records, but never conceal a revoked account or a broken owner. */
export function documentKeyVisible<T>(access:DocumentAccess<T>,state:DocumentState<T>,key:string,value?:unknown):boolean {
  documentKey(key);access.owner.authorize();
  try { access.owner.authorizeKey(state.data,key,value); }
  catch(error) {
    access.owner.authorize();
    if (failureKind(error) === 'forbidden') return false;
    throw error;
  }
  access.owner.authorize();return true;
}

/** Read an authorized snapshot and check the returned value against the owner's scope before handing it out. */
export function documentRead<T>(access: DocumentAccess<T>, state: DocumentState<T>, key: string): unknown | null {
  try {
    authorizeDocumentKey(access, state, key);
    const value = access.owner.read(state.data, key);
    canonicalDocumentValue(value);
    authorizeDocumentKey(access, state, key, value);
    return structuredClone(value);
  } catch (error) {
    access.owner.authorize();
    const kind = failureKind(error);
    const reason = syncRefusalReason(error);
    if (kind === 'unavailable') throw syncError('unavailable', reason ?? 'sync.asset_unavailable', { sync_key: key });
    if (kind === 'forbidden') throw syncError('scope', reason ?? 'sync.document_read_forbidden', { sync_key: key });
    throw syncError('invalid', reason ?? (error instanceof SyntaxError ? 'sync.content_format_invalid' : 'sync.document_read_failed'), { sync_key: key });
  }
}

type Row = SyncConflictWindow['conflicts'][number];

export function compareSyncConflictPosition(a: { key: string; waiting?: boolean }, b: { key: string; waiting?: boolean }): number {
  return Number(!!a.waiting) - Number(!!b.waiting) || compareCodeUnits(a.key, b.key);
}

/** Owned by one binding. Materialize only metadata admitted by its existing key AND retained-value checks. */
export function createSyncConflictIndex(revision: () => string | null) {
  let cached: { token: string | null; partition?: string | null; rows: Row[]; decisions: number; snapshot: string } | undefined;
  return ({ after, partition, permissionRevision }: SyncConflictQuery, visible: SyncReplicaAdapter['conflicts']): SyncConflictWindow => {
    const owner = revision();
    const token = owner === null ? null : JSON.stringify([owner, permissionRevision]);
    let index = cached;
    if (token === null || !index || index.token !== token || index.partition !== partition) {
      cached = undefined;
      const rows = visible().map(row => ({ ...row, key: partition === undefined ? row.key : JSON.stringify([partition, row.key]) })).sort(compareSyncConflictPosition);
      const decisions = rows.reduce((n, row) => n + Number(!row.waiting), 0);
      const snapshot = createHash('sha256').update(JSON.stringify([token, partition, rows])).digest('base64url');
      index = { token, partition, rows, decisions, snapshot };
    }
    let start = 0, end = index.rows.length;
    if (after) while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (compareSyncConflictPosition(index.rows[mid]!, after) <= 0) start = mid + 1;
      else end = mid;
    }
    if (revision() !== owner) {
      cached = undefined;
      throw syncError('conflict', 'sync.conflict_index_changed');
    }
    if (token !== null) cached = index;
    return { conflicts: index.rows.slice(start, start + 101).map(row => ({ ...row })), decisionCount: index.decisions,
      waitingCount: index.rows.length - index.decisions, snapshot: index.snapshot };
  };
}

/** A comparison CAS token, not an authorization credential. Bind both contents and the local edit generation. */
export function createSyncConflictState(event: SyncEvent, local: unknown, localRevision: number): string {
  if (!Number.isSafeInteger(localRevision) || localRevision < 0) throw syncError('invalid', 'sync.comparison_revision_invalid');
  const digest = (value: unknown) => sha256Hex(canonicalDocumentValue(value));
  return sha256Hex(JSON.stringify([event.operationId, event.key, event.base, event.revision, localRevision,
    digest(event.value), digest(local)]));
}

export function documentRecovery<T>(access: DocumentAccess<T>): Pick<SyncReplicaAdapter, 'resolve' | 'inspectConflict' | 'recoveries' | 'inspectRecovery' | 'restoreRecovery'> {
  const { inspect, transaction, owner } = access;
  const hasChange = (state: DocumentState<T>, key: string) =>
    state.changes.some(change => change.key === key) || state.outbox.some(out => out.operation.key === key);
  const comparison=(state:DocumentState<T>,key:string,event:import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncEvent,local:unknown)=>createSyncConflictState(event,local,state.changes.reduce((seq,row)=>row.key===key?Math.max(seq,row.seq):seq,0));
  return {
    inspectConflict: key => inspect(state => {
      authorizeDocumentKey(access,state,key);
      const row = state.conflicts.find(conflict => conflict.event.key === key);
      if(!row)return null;authorizeDocumentKey(access,state,key,row.event.value);const local=documentRead(access,state,key);
      return { key, revision: row.event.revision, state:comparison(state,key,row.event,local),reason: row.reason, local, remote: structuredClone(row.event.value),
        ...(local === null && hasChange(state, key) ? { local_deletion: true as const } : {}) };
    }),
    resolve: (key, choice, expectedRevision, expectedState) => transaction(state => {
      const row = state.conflicts.find(conflict => conflict.event.key === key);
      if (!row || row.waiting || !['local', 'remote'].includes(choice) || row.event.revision !== expectedRevision) throw syncError('conflict', 'sync.conflict_version_or_dependency_changed');
      authorizeDocumentKey(access,state,key,row.event.value);
      if(expectedState!==undefined&&comparison(state,key,row.event,documentRead(access,state,key))!==expectedState)throw syncError('conflict','sync.comparison_changed');
      preserve(access, state, key, choice, row.event.value);
      // A copy this device never held and could not take in: keeping this device's side leaves it out here. Only a deletion the person
      // made here goes out as one. The other copy stays in the history record above.
      const leftOut = choice === 'local' && documentRead(access, state, key) === null && !hasChange(state, key);
      if (choice === 'remote') owner.apply(state.data, key, structuredClone(row.event.value));
      state.changes = state.changes.filter(change => change.key !== key);
      state.outbox = state.outbox.filter(out => out.operation.key !== key);
      state.conflicts = state.conflicts.filter(conflict => conflict.event.key !== key);
      documentSetHead(state, key, row.event.revision);
      if (choice === 'local' && !leftOut) access.mark(state, key);
    }),
    recoveries: () => inspect(state => state.history
      .filter(row => documentKeyVisible(access, state, row.key, row.local) && documentKeyVisible(access, state, row.key, row.remote))
      .reverse()
      .map(row => ({ id: row.id, key: row.key, choice: row.choice, revision: documentHead(state, row.key) }))),
    inspectRecovery: id => inspect(state => {
      const row = state.history.find(history => history.id === id);
      if(row){authorizeDocumentKey(access,state,row.key,row.local);authorizeDocumentKey(access,state,row.key,row.remote);}
      return row ? { ...structuredClone(row), hasRemote: true, revision: documentHead(state, row.key) } : null;
    }),
    restoreRecovery: (id, choice, expectedRevision) => transaction(state => {
      const row = state.history.find(history => history.id === id);
      if (!row || !['local', 'remote'].includes(choice) || !Number.isSafeInteger(expectedRevision)) throw syncError('invalid', 'sync.recovery_choice_invalid');
      const key = row.key;
      authorizeDocumentKey(access,state,key,row.local);authorizeDocumentKey(access,state,key,row.remote);
      if (documentHead(state, key) !== expectedRevision || state.changes.some(change => change.key === key) || state.outbox.some(out => out.operation.key === key) || state.conflicts.some(conflict => conflict.event.key === key)) throw syncError('conflict', 'sync.recovery_pending_changes');
      preserve(access, state, key, 'restore_' + choice, row.remote);
      const value = structuredClone(choice === 'local' ? row.local : row.remote);
      // Nothing here put back as nothing: no change of this device, so no deletion to send.
      if (value === null && documentRead(access, state, key) === null) return;
      owner.apply(state.data, key, value);
      access.mark(state, key);
    }),
  };
}

function preserve<T>(access: DocumentAccess<T>, state: DocumentState<T>, key: string, choice: string, remote: unknown): void {
  authorizeDocumentKey(access,state,key,remote);
  state.history.push({ id: randomUUID(), key, choice, local: documentRead(access, state, key), remote: structuredClone(remote) });
}

export function documentReplica<T>(access: DocumentAccess<T>): SyncReplicaAdapter {
  const { owner, transaction, inspect } = access;
  const visible = () => inspect(state => state.conflicts.filter(row => documentKeyVisible(access, state, row.event.key) && documentKeyVisible(access, state, row.event.key, row.event.value)).map(row => ({ key: row.event.key, reason: row.reason, waiting: row.waiting })));
  const statusRevision = () => {
    owner.authorize();
    if (!owner.visibilityRevision || !owner.storage.revision) return null;
    const token = JSON.stringify([owner.spaceId, owner.visibilityRevision(), owner.storage.revision()]);
    owner.authorize();
    return token;
  };
  const window = createSyncConflictIndex(statusRevision);
  return {
    statusRevision, conflictWindow: query => window(query, visible),
    ...documentRecovery(access),
    authorizeKey:(key,value)=>inspect(state=>authorizeDocumentKey(access,state,key,value)),
    cursor: () => inspect(state => state.cursor),
    ...(owner.locate?{locate:(key:string)=>inspect(state=>{authorizeDocumentKey(access,state,key);return owner.locate!(state.data,key);})}:{}),
    hasProjectChanges: projectId => inspect(state => {
      if(typeof projectId!=='string'||!projectId||projectId.length>500)throw syncError('invalid','sync.project_scope_invalid');
      if(!owner.belongsToProject)throw syncError('unsupported','sync.document_project_undeclared');
      const keys=new Set([...state.changes.map(row=>row.key),...state.outbox.map(row=>row.operation.key),...state.conflicts.map(row=>row.event.key)]);
      return [...keys].some(key=>{
        const retained=[...state.outbox.filter(row=>row.operation.key===key).map(row=>row.operation),...state.conflicts.filter(row=>row.event.key===key).map(row=>row.event)];
        const result=owner.belongsToProject!(state.data,key,projectId,retained);if(typeof result!=='boolean')throw syncError('invalid','sync.project_check_invalid');return result;
      });
    }),
    counts: () => inspect(state => ({ pending: new Set([...state.changes.map(row => row.key),...state.outbox.map(row=>row.operation.key)]).size, conflicts: state.conflicts.length })),
    conflicts: visible,
    next: options => transaction(state => {
      const eligible = (key: string) => !options?.excludeKeys?.includes(key) && !state.conflicts.some(row => row.event.key === key) && owner.canUpload?.(state.data, key) !== false;
      const frozen = state.outbox.find(row => eligible(row.operation.key) && (!options?.deletionsOnly || row.operation.value === null));
      if (frozen) {authorizeDocumentKey(access,state,frozen.operation.key,frozen.operation.value);return structuredClone(frozen.operation);}
      const candidates = [...state.changes].sort((a, b) => a.seq - b.seq).filter(row => eligible(row.key) && !state.outbox.some(out => out.operation.key === row.key));
      for (const { key } of candidates) {
        const value = documentRead(access, state, key);
        if (options?.deletionsOnly && value !== null) continue;
        const through = state.changes.reduce((max, row) => row.key === key ? Math.max(max, row.seq) : max, 0);
        // Random, not this device's sequence: a restored Home counts again from an older number, and the server never forgets an identity.
        const operation = { operationId: randomUUID(), key, base: documentHead(state, key), value };
        state.outbox.push({ through, operation }); return structuredClone(operation);
      }
      return null;
    }),
    uploadMark: key => inspect(state => {
      authorizeDocumentKey(access, state, key);
      return state.outbox.find(row => row.operation.key === key)?.through ?? state.changes.reduce((max, row) => row.key === key ? Math.max(max, row.seq) : max, 0);
    }),
    renewUpload: (key, mark) => transaction(state => {
      authorizeDocumentKey(access, state, key);
      if (!state.changes.some(row => row.key === key && row.seq > mark)) return false;
      state.outbox = state.outbox.filter(row => row.operation.key !== key || row.through > mark);
      return true;
    }),
    acknowledge: (key, operationId, revision) => transaction(state => {
      authorizeDocumentKey(access,state,key);
      if (!Number.isSafeInteger(revision) || revision < 1) throw syncError('invalid', 'sync.receipt_revision_invalid');
      const out = state.outbox.find(row => row.operation.key === key);
      if (!out) { if (documentHead(state, key) >= revision) return; throw syncError('conflict', 'sync.frozen_upload_missing'); }
      authorizeDocumentKey(access,state,key,out.operation.value);
      if (out.operation.operationId !== operationId || revision <= out.operation.base) throw syncError('invalid', 'sync.receipt_mismatch');
      settle(state, key, out.through, revision);
    }),
    receive: (input, options) => transaction(state => {
      const event = documentEvent(input), head = documentHead(state, event.key);
      authorizeDocumentKey(access,state,event.key,event.value);
      if (state.conflicts.some(row => row.event.key === event.key && row.event.revision > event.revision)) return;
      if (event.revision <= state.cursor && (!options?.retry || event.revision <= head)) return;
      if (event.revision > head) {
        const out = state.outbox.find(row => row.operation.key === event.key);
        if (out?.operation.operationId === event.operationId) {
          const { revision, ...mutation } = event;
          if (canonicalDocumentValue(out.operation) !== canonicalDocumentValue(mutation)) throw syncError('invalid', 'sync.receipt_content_mismatch');
          settle(state, event.key, out.through, revision);
        } else applyIncoming(access, state, event);
      }
      state.cursor = Math.max(state.cursor, event.revision);
    }),
    retryWaiting: () => transaction(state => {
      // Only attempts in this owner's scope count against the per-cycle budget.
      let attempts = 0;
      for (const { waiting, event } of state.conflicts) {
        if (!waiting || !documentKeyVisible(access, state, event.key, event.value)) continue;
        applyIncoming(access, state, event);
        if (++attempts === 20) break;
      }
    }),
  };
}

function settle<T>(state: DocumentState<T>, key: string, through: number, revision: number): void {
  state.changes = state.changes.filter(row => row.key !== key || row.seq > through);
  state.outbox = state.outbox.filter(row => row.operation.key !== key);
  documentSetHead(state, key, revision);
}

function applyIncoming<T>(access: DocumentAccess<T>, state: DocumentState<T>, event: SyncEvent): void {
  authorizeDocumentKey(access,state,event.key,event.value);
  const prior = state.conflicts.find(row => row.event.key === event.key);
  if (state.changes.some(row => row.key === event.key) || (prior && !prior.waiting)) {
    conflict(access, state, event, 'sync.concurrent_edits', false); return;
  }
  const data = structuredClone(state.data);
  try {
    access.owner.apply(data, event.key, structuredClone(event.value)); access.owner.validate(data); access.owner.authorize();
    state.data = data; documentSetHead(state, event.key, event.revision);
    state.conflicts = state.conflicts.filter(row => row.event.key !== event.key);
  } catch (error) {
    access.owner.authorize();
    const waiting = !!error && typeof error === 'object' && 'details' in error && !!error.details && typeof error.details === 'object' && 'sync_waiting' in error.details && error.details.sync_waiting === true;
    conflict(access, state, event, syncRefusalReason(error) ?? (waiting ? 'sync.dependency_pending' : 'sync.owner_validation_failed'), waiting);
  }
}

function conflict<T>(access: DocumentAccess<T>, state: DocumentState<T>, event: SyncEvent, reason: string, waiting: boolean): void {
  state.conflicts = state.conflicts.filter(row => row.event.key !== event.key);
  state.conflicts.push({ event: readable(access, event), reason, waiting });
}

function readable<T>(access: DocumentAccess<T>, event: SyncEvent): SyncEvent {
  const read = access.owner.readReceived;
  if (!read || event.value === null) return structuredClone(event);
  // A copy this version cannot read is held as it came, so the person can still see it and choose; it was never applied.
  try { return { ...structuredClone(event), value: read(event.key, structuredClone(event.value)) }; } catch {
    access.owner.authorize();
    return structuredClone(event);
  }
}

/** One conditional replacement must include business content and its journal, never get + unconditional set. */
export type {SyncDocumentStorage} from '@molis-ai/molis-work-contracts/platform/plugin-registration';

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
      const before = observed(owner.observe(state.data)), result = mutate(state.data);
      if (result && (typeof result === 'object' || typeof result === 'function') && 'then' in result) throw syncError('invalid', 'sync.async_commit_invalid');
      const after = observed(owner.observe(state.data));
      // A deletion is only marked to go out: what the person deletes is not kept here, and need not be readable any more.
      for (const key of new Set([...before.keys(), ...after.keys()])) if (before.get(key) !== after.get(key)) access.mark(state, key);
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

/** The action handlers and the Host journal open the same installation-scoped document through the declaration. */
export function openPrivateSyncDocument<Field extends string, Value>(context: PluginStartContext,
  declaration: { readonly storage_key: string; readonly records: Field }, rules: NonNullable<PluginSyncProjection['document']>) {
  type Data = Record<Field, Record<string, Value>>;
  const scope = context.sync, storage = context.services?.storage;
  if (!scope || !storage?.compareAndSet) throw syncError('unsupported', 'sync.unavailable');
  const { records, storage_key } = declaration;
  const authorize = () => { scope.assertActive(); context.requireGrant('storage:private'); };
  return createSyncDocument<Data>({
    spaceId: scope.spaceId, authorize, authorizeKey(_data, key) { authorize(); rules.authorizeKey(key); },
    storage: { read: () => storage.get(storage_key), compareAndSet: (before, after) => storage.compareAndSet!(storage_key, before, after) },
    initial: () => ({ [records]: {} }) as Data,
    validate(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.hasOwn(data, records) || Object.keys(data).length !== 1)
        throw syncError('invalid', 'sync.content_format_invalid');
      const entries = (data as Data)[records];
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw syncError('invalid', 'sync.content_format_invalid');
      for (const [key, value] of Object.entries(entries)) { rules.authorizeKey(key); rules.validateValue(value); }
      return data as Data;
    },
    // R8 product rule (S-136): SHA-256 identifies the complete edited value in the private document journal.
    observe: data => new Map(Object.entries(data[records]).map(([key, value]) => [key, sha256Hex(JSON.stringify(value))])),
    read: (data, key) => Object.hasOwn(data[records], key) ? data[records][key] : null,
    apply(data, key, value) {
      rules.authorizeKey(key);
      if (value === null) delete data[records][key];
      else {
        rules.validateValue(value);
        Object.defineProperty(data[records], key, { value: structuredClone(value), enumerable: true, writable: true, configurable: true });
      }
    },
    // Private dictionary records belong only to their installation. Runtime supplies its outer partition identity.
    belongsToProject: () => false,
  });
}
