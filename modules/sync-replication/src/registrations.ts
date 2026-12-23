import type { SpaceSyncPolicy } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncEvent, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { SyncRegistration } from './index.js';
import { syncError, syncNamespace, type SyncProblem } from './sync-errors.js';

export type SyncMutationScope =
  | { kind: 'receive'; event: SyncEvent; retry: boolean }
  | { kind: 'reject-upload'; key: string; operationId: string; current: SyncEvent | null }
  | { kind: 'retry-waiting' }
  | { kind: 'resolve'; key: string; choice: 'local' | 'remote'; revision: number; state: string }
  | { kind: 'restore-recovery'; id: string; choice: 'local' | 'remote'; revision: number };

/** Lifecycle owners may hold an asynchronous reservation; the final synchronous adapter still owns CAS and writes. */
export async function withSyncMutation<T>(registration: SyncRegistration, scope: SyncMutationScope, check: () => void, run: (replica: SyncReplicaAdapter) => T): Promise<T> {
  check();
  let invoked = false, active = true;
  const commit = () => {
    check();
    if (!active) throw new ActionError('sync.mutation_scope_closed', 'Sync mutation scope already closed', { kind: 'internal', text_key: 'common.error.internal' });
    if (invoked) throw new ActionError('sync.mutation_scope_reused', 'Sync mutation already committed', { kind: 'internal', text_key: 'common.error.internal' });
    invoked = true;
    const result = registration.withReplica(run);
    check();
    return result;
  };
  try {
    const result = registration.withMutation ? await registration.withMutation(scope, commit) : commit();
    check();
    if (!invoked) throw new ActionError('sync.mutation_scope_not_committed', 'Sync mutation returned without committing', { kind: 'internal', text_key: 'common.error.internal' });
    return result;
  } finally { active = false; }
}

/** A selected but absent/disabled format is incomplete, not a successful empty sync. Healthy owners still run. */
export function unavailableSyncSelections(registrations: readonly SyncRegistration[], policy: SpaceSyncPolicy): SyncProblem[] {
  const known = new Set(registrations.map(row => syncNamespace(row.selection)));
  const missing = policy.selections.filter(selection => !known.has(syncNamespace(selection)));
  return missing.length ? [{ code: 'sync.selections_unavailable', details: { count: missing.length } }] : [];
}

/** Check the complete registered dependency closure. Never add a selection or substitute another publisher/version. */
export function assertSyncDependencies(root: SyncRegistration, registrations: readonly SyncRegistration[], policy: SpaceSyncPolicy): void {
  const selected = new Set(policy.selections.map(syncNamespace));
  const known = new Map(registrations.map(r => [syncNamespace(r.selection), r]));
  const done = new Set<string>(), active = new Set<string>();
  const visit = (row: SyncRegistration) => {
    const identity = syncNamespace(row.selection);
    if (done.has(identity)) return;
    if (active.has(identity)) throw syncError('dependencies', 'sync.dependency_cycle');
    active.add(identity);
    for (const dependency of row.dependencies ?? []) {
      const id = syncNamespace(dependency), required = known.get(id);
      if (!selected.has(id) || !required) throw syncError('dependencies', 'sync.dependency_required', { collection_id: dependency.collection_id });
      visit(required);
    }
    active.delete(identity);
    done.add(identity);
  };
  visit(root);
}

export function assertSyncRegistration(registration: SyncRegistration | undefined, authorize: () => void): void {
  authorize();
  if (registration?.available?.() === false) throw syncError('scope', 'sync.registration_changed');
  authorize();
}

/** Host discovery is a projection, never policy. Publish a complete checked set only after authority survives the wait. */
export function syncRegistrations(fixed: readonly SyncRegistration[], discover: (() => Promise<readonly SyncRegistration[]>) | undefined, authorize: () => void) {
  const permanent = [...fixed], reserved = new Set(permanent.map(row => syncNamespace(row.selection)));
  if (reserved.size !== permanent.length) throw syncError('invalid', 'sync.duplicate_collection');
  let dynamic: readonly SyncRegistration[] = [], pending: Promise<void> | undefined;
  return {
    current(): SyncRegistration[] {
      authorize();
      const current = [...permanent, ...dynamic].filter(row => {
        try { return row.available?.() !== false; } catch { return false; /* A revoked owner is unavailable, not an empty successful replica. */ }
      });
      authorize();
      return current;
    },
    refresh(): Promise<void> {
      if (!discover) { authorize(); return Promise.resolve(); }
      if (pending) return pending;
      const run = async () => {
        authorize();
        const next = await discover();
        authorize();
        const names = new Set<string>(), result: SyncRegistration[] = [];
        for (const row of next) {
          const namespace = syncNamespace(row.selection);
          if (names.has(namespace)) throw syncError('invalid', 'sync.duplicate_collection');
          names.add(namespace);
          if (!reserved.has(namespace)) result.push(row);
        }
        dynamic = result;
      };
      pending = run().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
