import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { ReplicaDatabase } from './replica.js';
import { rollbackPreservingError } from './transaction-errors.js';

export interface ReplicaConflictCursor {
  key: string;
  waiting: boolean;
  snapshot: string;
}

export interface ReplicaConflictPage {
  conflicts: ReturnType<SyncReplicaAdapter['conflicts']>;
  waitingCount: number;
  decisionCount: number;
  restarted: boolean;
  nextConflict: ReplicaConflictCursor | null;
}

const pageSize = 100;
const readers = new WeakMap<SyncReplicaAdapter, (after?: ReplicaConflictCursor) => ReplicaConflictPage>();

/** Host-side storage optimization for a journal authorized as a whole. */
export function readReplicaConflictPage(adapter: SyncReplicaAdapter, after?: ReplicaConflictCursor): ReplicaConflictPage | undefined {
  return readers.get(adapter)?.(after);
}

const schema = `
  CREATE TABLE IF NOT EXISTS replica_conflict_page (
    waiting INTEGER NOT NULL, key TEXT NOT NULL, reason TEXT NOT NULL,
    PRIMARY KEY(waiting, key)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS replica_conflict_page_state (
    id INTEGER PRIMARY KEY CHECK(id=1), snapshot TEXT NOT NULL,
    decisions INTEGER NOT NULL, waiting INTEGER NOT NULL
  );
  INSERT INTO replica_conflict_page(waiting,key,reason)
    SELECT waiting<>0,key,reason FROM replica_conflicts;
  INSERT INTO replica_conflict_page_state
    SELECT 1,lower(hex(randomblob(16))),COUNT(*)-COALESCE(SUM(waiting),0),COALESCE(SUM(waiting),0)
    FROM replica_conflict_page;
  CREATE TRIGGER replica_conflict_page_insert AFTER INSERT ON replica_conflicts BEGIN
    INSERT INTO replica_conflict_page VALUES(NEW.waiting<>0,NEW.key,NEW.reason);
    UPDATE replica_conflict_page_state SET snapshot=lower(hex(randomblob(16))),
      decisions=decisions+(NEW.waiting=0), waiting=waiting+(NEW.waiting<>0) WHERE id=1;
  END;
  CREATE TRIGGER replica_conflict_page_delete AFTER DELETE ON replica_conflicts BEGIN
    DELETE FROM replica_conflict_page WHERE waiting=(OLD.waiting<>0) AND key=OLD.key;
    UPDATE replica_conflict_page_state SET snapshot=lower(hex(randomblob(16))),
      decisions=decisions-(OLD.waiting=0), waiting=waiting-(OLD.waiting<>0) WHERE id=1;
  END;
  CREATE TRIGGER replica_conflict_page_update AFTER UPDATE ON replica_conflicts BEGIN
    DELETE FROM replica_conflict_page WHERE waiting=(OLD.waiting<>0) AND key=OLD.key;
    INSERT INTO replica_conflict_page VALUES(NEW.waiting<>0,NEW.key,NEW.reason);
    UPDATE replica_conflict_page_state SET snapshot=lower(hex(randomblob(16))),
      decisions=decisions+(NEW.waiting=0)-(OLD.waiting=0),
      waiting=waiting+(NEW.waiting<>0)-(OLD.waiting<>0) WHERE id=1;
  END;
`;

function pageStateExists(db: ReplicaDatabase): boolean {
  // Literal name is rewritten by namespacedReplicaDatabase, just like journal identifiers.
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='replica_conflict_page_state' AND type='table'").get();
}

export function registerReplicaConflictPage(adapter: SyncReplicaAdapter, db: ReplicaDatabase, authorize: () => void): void {
  readers.set(adapter, after => {
    authorize();
    if (!pageStateExists(db)) {
      // Acquire the writer slot before inspecting again: another connection may be creating
      // the projection. The source journal and its version are untouched.
      db.exec('BEGIN IMMEDIATE');
      try {
        authorize();
        if (!pageStateExists(db)) db.exec(schema);
        authorize();
        db.exec('COMMIT');
      } catch (error) {
        rollbackPreservingError(error, () => db.exec('ROLLBACK'));
        throw error;
      }
    }
    // The counts, token and bounded page must be from one SQLite read snapshot.
    db.exec('SAVEPOINT replica_conflict_page_read');
    try {
      const state = db.prepare('SELECT snapshot,decisions,waiting FROM replica_conflict_page_state WHERE id=1').get();
      if (!state) throw new Error('SYNC_CONFLICT_PAGE_STATE_MISSING');
      const snapshot = String(state.snapshot);
      const restarted = !!after && after.snapshot !== snapshot;
      const rows = after && !restarted
        ? db.prepare('SELECT key,reason,waiting FROM replica_conflict_page WHERE (waiting,key)>(?,?) ORDER BY waiting,key LIMIT ?')
          .all(Number(after.waiting), after.key, pageSize + 1)
        : db.prepare('SELECT key,reason,waiting FROM replica_conflict_page ORDER BY waiting,key LIMIT ?').all(pageSize + 1);
      const conflicts = rows.slice(0, pageSize).map(row => ({ key: String(row.key), reason: String(row.reason), waiting: !!row.waiting }));
      const last = conflicts.at(-1);
      authorize();
      db.exec('RELEASE replica_conflict_page_read');
      return {
        conflicts, waitingCount: Number(state.waiting), decisionCount: Number(state.decisions), restarted,
        nextConflict: rows.length > pageSize && last ? { key: last.key, waiting: last.waiting, snapshot } : null,
      };
    } catch (error) {
      rollbackPreservingError(error, () => db.exec('ROLLBACK TO replica_conflict_page_read; RELEASE replica_conflict_page_read'));
      throw error;
    }
  });
}
