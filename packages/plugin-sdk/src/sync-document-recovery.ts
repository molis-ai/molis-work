import { randomUUID } from 'node:crypto';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { syncError } from './sync-errors.js';
import type { DocumentAccess } from './sync-document.js';
import { documentHead, documentSetHead, type DocumentState } from './sync-document-state.js';
import { createSyncConflictState } from './sync-conflict.js';
import { authorizeDocumentKey, documentKeyVisible, documentRead } from './sync-document-authority.js';

export function documentRecovery<T>(access: DocumentAccess<T>): Pick<SyncReplicaAdapter, 'resolve' | 'inspectConflict' | 'recoveries' | 'inspectRecovery' | 'restoreRecovery'> {
  const { inspect, transaction, owner } = access;
  const comparison=(state:DocumentState<T>,key:string,event:import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncEvent,local:unknown)=>createSyncConflictState(event,local,state.changes.reduce((seq,row)=>row.key===key?Math.max(seq,row.seq):seq,0));
  return {
    inspectConflict: key => inspect(state => {
      authorizeDocumentKey(access,state,key);
      const row = state.conflicts.find(conflict => conflict.event.key === key);
      if(!row)return null;authorizeDocumentKey(access,state,key,row.event.value);const local=documentRead(access,state,key);
      return { key, revision: row.event.revision, state:comparison(state,key,row.event,local),reason: row.reason, local, remote: structuredClone(row.event.value) };
    }),
    resolve: (key, choice, expectedRevision, expectedState) => transaction(state => {
      const row = state.conflicts.find(conflict => conflict.event.key === key);
      if (!row || row.waiting || !['local', 'remote'].includes(choice) || row.event.revision !== expectedRevision) throw syncError('conflict', 'sync.conflict_version_or_dependency_changed');
      authorizeDocumentKey(access,state,key,row.event.value);
      if(expectedState!==undefined&&comparison(state,key,row.event,documentRead(access,state,key))!==expectedState)throw syncError('conflict','sync.comparison_changed');
      preserve(access, state, key, choice, row.event.value);
      if (choice === 'remote') owner.apply(state.data, key, structuredClone(row.event.value));
      state.changes = state.changes.filter(change => change.key !== key);
      state.outbox = state.outbox.filter(out => out.operation.key !== key);
      state.conflicts = state.conflicts.filter(conflict => conflict.event.key !== key);
      documentSetHead(state, key, row.event.revision);
      if (choice === 'local') access.mark(state, key);
    }),
    recoveries: () => inspect(state => state.history
      .filter(row => documentKeyVisible(access, state, row.key, row.local) && documentKeyVisible(access, state, row.key, row.remote))
      .reverse()
      .map(row => ({ id: row.id, key: row.key, choice: row.choice, revision: documentHead(state, row.key) }))),
    inspectRecovery: id => inspect(state => {
      const row = state.history.find(history => history.id === id);
      if(row){authorizeDocumentKey(access,state,row.key,row.local);authorizeDocumentKey(access,state,row.key,row.remote);}
      return row ? { ...structuredClone(row), revision: documentHead(state, row.key) } : null;
    }),
    restoreRecovery: (id, choice, expectedRevision) => transaction(state => {
      const row = state.history.find(history => history.id === id);
      if (!row || !['local', 'remote'].includes(choice) || !Number.isSafeInteger(expectedRevision)) throw syncError('invalid', 'sync.recovery_choice_invalid');
      const key = row.key;
      authorizeDocumentKey(access,state,key,row.local);authorizeDocumentKey(access,state,key,row.remote);
      const localUndo=row.choice==='local_delete'&&choice==='local'&&documentRead(access,state,key)===null;
      if (documentHead(state, key) !== expectedRevision || !localUndo&&state.changes.some(change => change.key === key) || state.outbox.some(out => out.operation.key === key) || state.conflicts.some(conflict => conflict.event.key === key)) throw syncError('conflict', 'sync.recovery_pending_changes');
      preserve(access, state, key, 'restore_' + choice, row.remote);
      owner.apply(state.data, key, structuredClone(choice === 'local' ? row.local : row.remote));
      access.mark(state, key);
    }),
  };
}
function preserve<T>(access: DocumentAccess<T>, state: DocumentState<T>, key: string, choice: string, remote: unknown): void {
  authorizeDocumentKey(access,state,key,remote);
  state.history.push({ id: randomUUID(), key, choice, local: documentRead(access, state, key), remote: structuredClone(remote) });
}
