import { ACTION_ERROR_CODE } from '@molis-ai/molis-work-contracts/platform/actions';
import type { PersonalSync } from '@molis-ai/molis-work-module-sync-replication';
import { readSyncReason } from './ui-error-words.js';

type Status = ReturnType<PersonalSync['status']>;
type Problems = Status['error'];
type PresentedProblems = {error: string | null; problems: Problems};
type Collection = Status['collections'][number];
type PresentedItem<T> = T & {reason_code: string};
type PresentedCollection = Collection & {
  conflicts: PresentedItem<Collection['conflicts'][number]>[];
  failures: PresentedItem<Collection['failures'][number]>[];
};

export function presentSyncProblems(problems: Problems): PresentedProblems {
  const error = problems?.map(({code, collection, details}) => {
    const message = readSyncReason(code, details?.count);
    const reasons = details?.reasons?.map(reason => readSyncReason(reason)) ?? [];
    return [collection, message, ...reasons].filter(Boolean).join(' · ');
  }).join('\n') ?? null;
  return {error, problems};
}

export function presentSyncReason<T extends {reason: string; waiting?: boolean}>(item: T) {
  const code = ACTION_ERROR_CODE.test(item.reason) ? item.reason : 'sync.unavailable';
  return {...item, reason_code: code, reason: readSyncReason(code, undefined, item.waiting)};
}

export function presentSyncStatus(status: Status): Omit<Status, 'error' | 'collections'> & PresentedProblems & {collections: PresentedCollection[]} {
  const collections = status.collections.map(row => ({
    ...row, conflicts: row.conflicts.map(presentSyncReason), failures: row.failures.map(presentSyncReason),
  }));
  return {...status, ...presentSyncProblems(status.error), collections};
}
