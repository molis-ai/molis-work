import { createSyncConflictIndex } from '@molis-ai/molis-work-plugin-sdk';
import type { SpaceSyncPolicy, SpaceSyncProgress } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { syncNamespace } from './sync-errors.js';
import type { ReplicaConflictCursor, ReplicaConflictPage } from '@molis-ai/molis-work-sync-journal';

type Conflict = { key: string; reason: string; waiting?: boolean };

export type ConflictCursor = ReplicaConflictCursor;

export function conflictPage(conflicts: Conflict[], after?: ConflictCursor): ReplicaConflictPage {
  // The owner has already filtered this list. Without its own revision it must be read afresh on every call.
  const window = createSyncConflictIndex(() => null);
  const visible = () => conflicts;
  let page = window(after ? { after } : {}, visible);
  const restarted = !!after && page.snapshot !== after.snapshot;
  if (restarted) page = window({}, visible);
  const items = page.conflicts.slice(0, 100), last = items.at(-1);
  return { conflicts: items, waitingCount: page.waitingCount, restarted, decisionCount: page.decisionCount,
    nextConflict: last && page.conflicts.length > items.length ? { key: last.key, waiting: !!last.waiting, snapshot: page.snapshot } : null };
}

/** Presentation only; this never acknowledges an owner or changes policy/cursors. */
export function syncProgress(input: {
  policy: SpaceSyncPolicy;
  collections: readonly { selection: SpaceSyncPolicy['selections'][number]; pending: number; waitingCount: number; decisionCount: number; failures: readonly unknown[] }[];
  running: boolean;
  error: readonly import('./sync-errors.js').SyncProblem[] | null;
  lastSuccess: string | null;
}): SpaceSyncProgress {
  const selected = new Set(input.policy.selections.map(syncNamespace));
  const known = new Set(input.collections.map(item => syncNamespace(item.selection)));
  const unavailable = [...selected].filter(namespace => !known.has(namespace)).length;
  let pending = 0, conflicts = 0, waiting = 0, failures = 0;
  for (const item of input.collections) {
    if (!selected.has(syncNamespace(item.selection))) continue;
    pending += item.pending;
    waiting += item.waitingCount;
    conflicts += item.decisionCount;
    failures += item.failures.length;
  }
  return { selected: selected.size, pending, conflicts, waiting, failures, unavailable,
    complete: selected.size > 0 && !input.running && !input.error && input.lastSuccess !== null
      && pending + conflicts + waiting + failures + unavailable === 0 };
}
