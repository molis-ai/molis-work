import { replicaTransaction, type ReplicaDatabase } from './replica.js';

/** Return the keys actually observed from the server, including keys waiting for a fresh head. */
export function replicaHeadKeys(db: ReplicaDatabase) {
  return db.prepare('SELECT key,revision FROM replica_heads').all().map(row => ({ key: String(row.key), revision: Number(row.revision) }));
}

/** For an access downgrade, keep the local owner and material. The caller first
 * saves unsent personal contributions and arranges a rescan of the server head. */
export const retireReplicaUploads = (db: ReplicaDatabase, key: string, check: () => void) => replicaTransaction(db, () => {
    check();
    if (!db.prepare("SELECT 1 FROM replica_changes WHERE key=? UNION ALL SELECT 1 FROM replica_outbox WHERE key=? LIMIT 1").get(key, key)) return;
    db.prepare("DELETE FROM replica_outbox WHERE key=?").run(key);
    db.prepare("DELETE FROM replica_changes WHERE key=?").run(key);
    db.prepare("DELETE FROM replica_reasserts WHERE key=?").run(key);
    db.prepare("UPDATE replica_heads SET revision=0 WHERE key=?").run(key);
    check();
  });

/** The caller owns the catalog transaction that removes this local replica. */
export function evictReplicaKey(db: ReplicaDatabase, key: string) {
  for (const table of ['replica_changes', 'replica_outbox', 'replica_conflicts', 'replica_resolutions', 'replica_extras', 'replica_reasserts', 'replica_heads']) {
    db.prepare('DELETE FROM ' + table + ' WHERE key=?').run(key);
  }
}
