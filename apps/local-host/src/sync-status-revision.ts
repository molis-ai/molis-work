import { statSync } from 'node:fs';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createSyncConflictIndex } from '@molis-ai/molis-work-plugin-sdk';
import type { SyncRegistration } from '@molis-ai/molis-work-module-sync-replication';
import { forwardConflictPages } from '@molis-ai/molis-work-sync-journal';

export function fileStamp(path: string, database = false) {
  const file = statSync(path, { bigint: true, throwIfNoEntry: false });
  return file ? [file.dev, file.ino, file.mode, file.uid, file.gid, file.size, database ? '' : file.ctimeNs, file.mtimeNs].join('/') : '-';
}
// SQLite opens reapply the same file mode. ctime changes even when content and access do not.
export const databaseStamp = (path: string) => [path, ...['', '-wal', '-journal'].map(suffix => fileStamp(path + suffix, true))];

/** Only verified library bindings supply detached observers. They contain file/permission
 * identities and an optional owner token, never a callable business adapter or a database lease. */
export const passiveSyncRevisions = new WeakMap<SyncReplicaAdapter, (check: (permission: string) => void) => string | null>();

/** One metadata index per registration. Its reader uses the current borrow, never a retained handle. */
export function versionedSyncRegistration(registration: SyncRegistration, settingsRevision: () => string | null, check: () => void): SyncRegistration & { settingsRevision(): string | null } {
  const read = createSyncConflictIndex(settingsRevision);
  return { ...registration, settingsRevision,
    withReplica<T>(run: (replica: SyncReplicaAdapter) => T) {
      return registration.withReplica(replica => {
        let active = true;
        try {
          return run(forwardConflictPages(replica, { ...replica, conflictWindow(query) {
            if (!active) throw new Error('SYNC_OWNER_BORROW_CLOSED');
            check();
            const result = read(query, () => replica.conflicts());
            check();
            return result;
          } }));
        } finally { active = false; }
      });
    },
  };
}
