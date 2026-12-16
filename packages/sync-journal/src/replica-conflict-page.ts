import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { createHash } from 'node:crypto';
import type { SyncLocalProtection, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { ReplicaDatabase } from './replica.js';
import { rollbackPreservingError } from '@molis-ai/molis-work-storage';

export interface ReplicaConflictCursor {
  key: string;
  waiting: boolean;
  snapshot: string;
}

export interface ReplicaConflictPage {
  conflicts: ReturnType<SyncReplicaAdapter['conflicts']>;
  waitingCount: number;
  decisionCount: number;
  partitions?: { id: string; title: string }[];
  restarted: boolean;
  nextConflict: ReplicaConflictCursor | null;
}

const pageSize = 100;
type Position = Pick<ReplicaConflictCursor, 'key' | 'waiting'>;
type Window = { partitions?: ReplicaConflictPage['partitions']; snapshot: string; conflicts: ReplicaConflictPage['conflicts']; waitingCount: number; decisionCount: number };
type WindowReader = (after?: Position, wireOrder?: boolean) => Window;
const readers = new WeakMap<SyncReplicaAdapter, WindowReader>();

/** The reader includes one lookahead row. A changed snapshot restarts at the current first page. */
export function readReplicaConflictPage(adapter: SyncReplicaAdapter, after?: ReplicaConflictCursor): ReplicaConflictPage | undefined {
  const read = readers.get(adapter) ?? (adapter.conflictWindow && ((after?: Position): Window => adapter.conflictWindow!({ after })));
  if (!read) return undefined;
  let window = read(after);
  const restarted = !!after && after.snapshot !== window.snapshot;
  if (restarted) window = read();
  const conflicts = window.conflicts.slice(0, pageSize), last = conflicts.at(-1);
  return { conflicts, restarted, ...(window.partitions?.length ? { partitions: window.partitions } : {}), decisionCount: window.decisionCount, waitingCount: window.waitingCount,
    nextConflict: last && window.conflicts.length > pageSize ? { key: last.key, waiting: !!last.waiting, snapshot: window.snapshot } : null };
}

// The public multi-owner cursor predates SQLite paging and compares JavaScript UTF-16 code units.
function compare(a: { key: string; waiting?: boolean }, b: { key: string; waiting?: boolean }): number {
  return Number(!!a.waiting) - Number(!!b.waiting) || (a.key < b.key ? -1 : Number(a.key > b.key));
}

export function forwardConflictPages<T extends SyncReplicaAdapter>(source: SyncReplicaAdapter, wrapper: T): T {
  const reader = readers.get(source);
  if (reader) readers.set(wrapper, reader);
  return wrapper;
}

function mergeWindow(left: Window['conflicts'], right: Window['conflicts']): Window['conflicts'] {
  const merged: Window['conflicts'] = [];
  let l = 0, r = 0;
  while (merged.length <= pageSize && (l < left.length || r < right.length)) {
    if (r === right.length || (l < left.length && compare(left[l]!, right[r]!) <= 0)) merged.push(left[l++]!);
    else merged.push(right[r++]!);
  }
  return merged;
}

function visibleWindow(replica: SyncReplicaAdapter, after?: Position): Window {
  // Document plugins and value-scoped owners alone know which rows are visible under today's grants.
  const visible = [...replica.conflicts()].sort(compare);
  const waitingCount = visible.reduce((sum, row) => sum + Number(!!row.waiting), 0);
  const first = after ? visible.findIndex(row => compare(row, after) > 0) : 0;
  return { conflicts: first < 0 ? [] : visible.slice(first, first + pageSize + 1), waitingCount, decisionCount: visible.length - waitingCount,
    snapshot: createHash('sha256').update(JSON.stringify(visible)).digest('base64url') };
}

/** Keys supplied by each partition are already qualified in the collection's wire namespace. */
export function registerPartitionConflictPages(adapter: SyncReplicaAdapter, options: {
  namespace: string; authorize(): void; partitions(): string[]; singlePartitionBinaryOrder?: boolean; partitionTitle?(id: string): string;
  withPartition<T>(id: string, run: (replica: SyncReplicaAdapter) => T): T;
}): SyncReplicaAdapter {
  readers.set(adapter, after => {
    options.authorize();
    const ids = [...options.partitions()].sort();
    const wireOrder = ids.length !== 1 || !options.singlePartitionBinaryOrder;
    const hash = createHash('sha256').update(JSON.stringify([options.namespace, wireOrder]));
    const partitions: NonNullable<ReplicaConflictPage['partitions']> = [];
    let decisionCount = 0, waitingCount = 0;
    let conflicts: Window['conflicts'] = [];
    for (const id of ids) {
      options.authorize();
      const part = options.withPartition(id, replica => readers.get(replica)?.(after, wireOrder) ?? replica.conflictWindow?.({ after }) ?? visibleWindow(replica, after));
      hash.update(JSON.stringify([id, part.snapshot]));
      if (options.partitionTitle && part.decisionCount + part.waitingCount) partitions.push({ id, title: options.partitionTitle(id) });
      decisionCount += part.decisionCount;
      waitingCount += part.waitingCount;
      conflicts = mergeWindow(conflicts, part.conflicts);
    }
    options.authorize();
    return { conflicts, decisionCount, waitingCount, partitions, snapshot: hash.digest('base64url') };
  });
  return adapter;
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

const sqliteOwners = new WeakMap<SyncReplicaAdapter, { db: ReplicaDatabase; authorize(): void }>();
const authenticatedJournals = new WeakMap<SyncLocalProtection, string>();

/** Authenticate retained ciphertext once per journal and live key generation. A missing or
 * replaced key must fail before counts, cursors or metadata leave the owner. */
export function registerProtectedConflictPages(adapter: SyncReplicaAdapter, db: ReplicaDatabase, authorize: () => void, protection: SyncLocalProtection) {
  registerReplicaConflictPage(adapter, db, authorize, (snapshot, total) => {
    if (!total) return true;
    const token = JSON.stringify([snapshot, protection.accessRevision!()]);
    if (authenticatedJournals.get(protection) !== token) {
      if (adapter.conflicts().length !== total) return false;
      if (JSON.stringify([snapshot, protection.accessRevision!()]) !== token) throw new ActionError('sync.protection_changed', 'Local protection changed during conflict lookup', { kind: 'internal', text_key: 'workbench.sync-error.protection-changed' });
      authenticatedJournals.set(protection, token);
    }
    return true;
  }, true);
}

export function rememberScopedConflictJournal(adapter: SyncReplicaAdapter, db: ReplicaDatabase, authorize: () => void) {
  sqliteOwners.set(adapter, { db, authorize });
}

/** For a trusted owner whose per-key rule depends only on the immutable space/project and stored event.
 * Validate existing journal rows against that rule before using the whole-journal counts. Unknown
 * plugins, protected journals and owners with changing grants cannot opt in by supplying a cursor. */
export function stableScopeConflictPages() {
  const checked = new Map<string, string>();
  return (scope: string, adapter: SyncReplicaAdapter) => {
    const owner = sqliteOwners.get(adapter);
    if (!owner) return;
    registerReplicaConflictPage(adapter, owner.db, owner.authorize, (snapshot, total) => {
      if (checked.get(scope) === snapshot) return true;
      if (adapter.conflicts().length !== total) return false;
      checked.set(scope, snapshot);
      return true;
    });
  };
}

// In UTF-8, BMP U+E000..FFFF starts with EE or EF, before the supplementary planes.
// UTF-16 puts those two BMP ranges after every surrogate pair. Move just their leading
// bytes beyond F4 in a BLOB index. Continuation bytes (80..BF) are untouched.
const wireKey = (column: 'key' | '?') =>
  `CAST(replace(replace(${column},CAST(x'EE' AS TEXT),CAST(x'F5' AS TEXT)),CAST(x'EF' AS TEXT),CAST(x'F6' AS TEXT)) AS BLOB)`;

function readWindowRows(db: ReplicaDatabase, after: Position | undefined, wireOrder: boolean) {
  const key = wireOrder ? wireKey('key') : 'key';
  const source = 'SELECT key,reason,waiting FROM replica_conflict_page';
  if (!after) return db.prepare(`${source} ORDER BY waiting,${key} LIMIT ?`).all(pageSize + 1);
  // Two index seeks keep a deep cursor bounded even with an expression index.
  const position = wireOrder ? wireKey('?') : '?';
  const rows = db.prepare(`${source} WHERE waiting=? AND ${key}>${position} ORDER BY ${key} LIMIT ?`)
    .all(Number(after.waiting), after.key, pageSize + 1);
  if (!after.waiting && rows.length <= pageSize) {
    rows.push(...db.prepare(`${source} WHERE waiting=1 ORDER BY ${key} LIMIT ?`).all(pageSize + 1 - rows.length));
  }
  return rows;
}

export function registerReplicaConflictPage(adapter: SyncReplicaAdapter, db: ReplicaDatabase, authorize: () => void,
  wholeScope?: (snapshot: string, total: number) => boolean, defaultWireOrder = false): void {
  readers.set(adapter, (after, wireOrder = defaultWireOrder) => {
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
    if (wireOrder && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='replica_conflict_wire_keys' AND type='index'").get()) {
      db.exec(`CREATE INDEX IF NOT EXISTS replica_conflict_wire_keys ON replica_conflict_page(waiting,${wireKey('key')})`);
    }
    // The counts, token and bounded page must be from one SQLite read snapshot.
    db.exec('SAVEPOINT replica_conflict_page_read');
    try {
      const state = db.prepare('SELECT snapshot,decisions,waiting FROM replica_conflict_page_state WHERE id=1').get();
      if (!state) throw new ActionError('sync.conflict_page_state_missing', 'Conflict page state missing', { kind: 'internal', text_key: 'workbench.sync-error.conflict-page-state-missing' });
      const snapshot = String(state.snapshot);
      const total = Number(state.waiting) + Number(state.decisions);
      if (wholeScope && !wholeScope(snapshot, total)) {
        const result = visibleWindow(adapter, after);
        authorize();
        db.exec('RELEASE replica_conflict_page_read');
        return result;
      }
      const rows = readWindowRows(db, after, wireOrder);
      const conflicts = rows.map(row => ({ key: String(row.key), reason: String(row.reason), waiting: !!row.waiting }));
      authorize();
      if (wholeScope && !wholeScope(snapshot, total)) throw new ActionError('sync.conflict_scope_changed', 'Conflict lookup scope changed', { kind: 'internal', text_key: 'workbench.sync-error.conflict-scope-changed' });
      db.exec('RELEASE replica_conflict_page_read');
      return {
        conflicts, waitingCount: Number(state.waiting), decisionCount: Number(state.decisions), snapshot,
      };
    } catch (error) {
      rollbackPreservingError(error, () => db.exec('ROLLBACK TO replica_conflict_page_read; RELEASE replica_conflict_page_read'));
      throw error;
    }
  });
}
