import type { SyncEvent, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { DocumentAccess } from './sync-document.js';
import { canonicalDocumentValue, documentEvent, documentHead, documentSetHead, type DocumentState } from './sync-document-state.js';
import { documentRecovery } from './sync-document-recovery.js';
import { syncError, syncRefusalReason } from './sync-errors.js';
import { createSyncConflictIndex } from './sync-conflict-index.js';
import { authorizeDocumentKey, documentKeyVisible, documentRead } from './sync-document-authority.js';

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
        const operation = { operationId: state.device + ':' + through, key, base: documentHead(state, key), value };
        state.outbox.push({ through, operation }); return structuredClone(operation);
      }
      return null;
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
