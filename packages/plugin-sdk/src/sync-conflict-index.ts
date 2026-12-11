import { createHash } from 'node:crypto';
import type { SyncConflictPosition, SyncConflictQuery, SyncConflictWindow, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { syncError } from './sync-errors.js';

type Row = SyncConflictWindow['conflicts'][number];
function compare(a: Row | SyncConflictPosition, b: Row | SyncConflictPosition) {
  return Number(!!a.waiting) - Number(!!b.waiting) || (a.key < b.key ? -1 : Number(a.key > b.key));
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
      const rows = visible().map(row => ({ ...row, key: partition === undefined ? row.key : JSON.stringify([partition, row.key]) })).sort(compare);
      const decisions = rows.reduce((n, row) => n + Number(!row.waiting), 0);
      const snapshot = createHash('sha256').update(JSON.stringify([token, partition, rows])).digest('base64url');
      index = { token, partition, rows, decisions, snapshot };
    }
    let start = 0, end = index.rows.length;
    if (after) while (start < end) {
      const mid = Math.floor((start + end) / 2);
      if (compare(index.rows[mid]!, after) <= 0) start = mid + 1;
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
