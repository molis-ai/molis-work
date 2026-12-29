import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { SyncLocalProtection } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { homeSqlitePath, openHomeBlockDatabase, readSqliteStore, homeTransaction, type HomeTables, type SqliteBaseline } from '@molis-ai/molis-work-storage';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { syncError } from './sync-errors.js';
import { sqliteTableExists } from '@molis-ai/molis-work-plugin-sdk';

const SYNC_SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_policy(id INTEGER PRIMARY KEY CHECK(id=1),json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_partition_cursors(namespace TEXT PRIMARY KEY,cursor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_blob_parts(namespace TEXT NOT NULL,digest TEXT NOT NULL,part INTEGER NOT NULL,checksum TEXT NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(namespace,digest,part));
CREATE TABLE IF NOT EXISTS sync_payload_modes(namespace TEXT PRIMARY KEY,protected INTEGER NOT NULL CHECK(protected IN (0,1)));
CREATE TABLE IF NOT EXISTS sync_blob_uploads(namespace TEXT NOT NULL,operation TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(namespace,operation,digest));
CREATE TABLE IF NOT EXISTS sync_project_cursors(namespace TEXT PRIMARY KEY,scope TEXT NOT NULL,cursor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_stream_cursors(namespace TEXT PRIMARY KEY,cursor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_failures(namespace TEXT NOT NULL,key TEXT NOT NULL,direction TEXT NOT NULL CHECK(direction IN ('upload','download')),event TEXT,reason TEXT NOT NULL,revision INTEGER NOT NULL,automatic INTEGER NOT NULL CHECK(automatic IN (0,1)),attempts INTEGER NOT NULL DEFAULT 0,next_retry_at INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(namespace,key,direction));
`;

export const SYNC_STORE_BASELINE: SqliteBaseline = { version: 1, schema: SYNC_SCHEMA };
export const SYNC_HOME_TABLES: HomeTables = { block: 'sync', owner: 'modules/sync-replication', schema: SYNC_SCHEMA };
export function openSyncDatabase(home: string) {
  return openHomeBlockDatabase(home, SYNC_HOME_TABLES);
}
export const SYNC_HOME_STORE = { path: 'sync', library: { baseline: SYNC_STORE_BASELINE } } as const;

const cycleDatabase = new AsyncLocalStorage<{ home: string; signal: AbortSignal; database: DatabaseSync | null }>();

/** A cycle owns the connection. Each borrow is synchronous and only for its exact Home. */
export function withSyncDatabase<T>(home: string, run: (db: DatabaseSync) => T): T {
  const cycle = cycleDatabase.getStore();
  if (cycle?.home === home) {
    cycle.signal.throwIfAborted();
    if (!cycle.database) throw new ActionError('sync.cycle_closed', 'Sync cycle database already closed', { kind: 'internal', text_key: 'common.error.internal' });
    return run(cycle.database);
  }
  const db = openSyncDatabase(home);
  try { return run(db); } finally { db.close(); }
}

export async function withSyncCycleDatabase<T>(home: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const cycle = { home, signal, database: openSyncDatabase(home) as DatabaseSync | null };
  const close = () => {
    const db = cycle.database;
    cycle.database = null;
    db?.close();
  };
  // All uses are synchronous. Deferring the close allows an interrupted transaction to unwind.
  const abort = () => queueMicrotask(close);
  signal.addEventListener('abort', abort, { once: true });
  try { return await cycleDatabase.run(cycle, run); }
  finally { signal.removeEventListener('abort', abort); close(); }
}

/** The current local format pins the trusted owner's choice. Removing a port cannot downgrade saved bodies. */
export function pinSyncProtection(home: string, namespace: string, authorize: () => void, protection?: SyncLocalProtection): void {
  authorize();
  withSyncDatabase(home, db => {
    homeTransaction(db, () => {
      const protectedMode = protection ? 1 : 0;
      const row = db.prepare('SELECT protected FROM sync_payload_modes WHERE namespace=?').get(namespace);
      if (row && row.protected !== protectedMode) throw syncError('scope', 'sync.protection_changed');
      if (!row) db.prepare('INSERT INTO sync_payload_modes VALUES (?,?)').run(namespace, protectedMode);
      authorize();
    }, 'Sync');
  });
}

/**
 * What this device holds of a plugin's collections besides their data: how far each was read, what was put aside and the attachment parts.
 * Called once the plugin's libraries are gone (uninstalled keeping no data), so a later installation reads every collection from its start;
 * with the old positions kept, nothing before them would ever come again. How a collection's saved bodies are protected stays.
 */
export function forgetPluginSyncProgress(home: string, pluginUuid: string): void {
  if (!existsSync(homeSqlitePath(home, 'sync'))) return;
  withSyncDatabase(home, db => {
    homeTransaction(db, () => {
      for (const table of ['sync_partition_cursors', 'sync_project_cursors', 'sync_stream_cursors', 'sync_failures', 'sync_blob_uploads', 'sync_blob_parts'])
        db.prepare(`DELETE FROM ${table} WHERE json_extract(namespace,'$[0]')=?`).run(pluginUuid);
    }, 'Sync');
  });
}

/** Public technical predicate for the key owner; never reads or decrypts another owner's business records. */
export function hasProtectedSyncPayloads(home: string, namespace: string): boolean {
  const file = homeSqlitePath(home, 'sync');
  if (!existsSync(file)) return false;
  return readSqliteStore(file, db => {
    if (!sqliteTableExists(db, "sync_payload_modes")) return false;
    return !!db.prepare(`SELECT 1 FROM sync_payload_modes WHERE namespace=? AND protected=1 AND
    (EXISTS(SELECT 1 FROM sync_blob_parts WHERE namespace=?) OR
     EXISTS(SELECT 1 FROM sync_failures WHERE namespace=? AND event IS NOT NULL))`).get(namespace, namespace, namespace);
  });
}
