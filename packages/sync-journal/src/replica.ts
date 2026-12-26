import { randomUUID } from 'node:crypto';
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite';
import { ActionError, defineErrorCodes, platformErrorKind, type ActionErrorText } from '@molis-ai/molis-work-contracts/platform/actions';
import { SYNC_ERROR_KINDS, syncWaitsForDependencies, type SyncFailureReason } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { ReplicaDatabase } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { SyncConflictState, SyncEvent, SyncLocalProtection, SyncMutation, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { canonicalJsonValue, createSyncConflictIndex, syncFailureCode } from '@molis-ai/molis-work-plugin-sdk';
import { rollbackPreservingError, sqliteErrorName } from '@molis-ai/molis-work-storage';
import { rememberScopedConflictJournal, registerProtectedConflictPages, registerReplicaConflictPage } from './replica-conflict-page.js';

export type ReplicaInputValue=SQLInputValue;
export type ReplicaOutputValue=SQLOutputValue;
/** Common borrowed connection surface for every owner's SQLite connection. */
export type { ReplicaDatabase };
export { syncFailureCode };

const errors = defineErrorCodes('sync_journal', SYNC_ERROR_KINDS);
const shared = {
  invalid: 'common.error.invalid',
  forbidden: 'common.error.forbidden',
  conflict: 'common.error.conflict',
  too_large: 'common.error.too-large',
  unavailable: 'common.error.unavailable',
} as const satisfies Record<(typeof SYNC_ERROR_KINDS)[keyof typeof SYNC_ERROR_KINDS], string>;

const journalKeys: Readonly<Record<string, string>> = {
  'sync.asset_unavailable': 'workbench.sync-error.asset-unavailable',
  'sync.comparison_changed': 'workbench.sync-error.comparison-changed',
  'sync.conflict_version_changed': 'workbench.sync-error.conflict-version-changed',
  'sync.copy_space_changed': 'workbench.sync-error.copy-space-changed',
  'sync.copy_target_changed': 'workbench.sync-error.copy-target-changed',
  'sync.copy_target_history': 'workbench.sync-error.copy-target-history',
  'sync.copy_target_personal': 'workbench.sync-error.copy-target-personal',
  'sync.deletion_snapshot_too_large': 'workbench.sync-error.deletion-snapshot-too-large',
  'sync.dependency_pending': 'workbench.sync-error.dependency-pending',
  'sync.project_copy_unsupported': 'workbench.sync-error.project-copy-unsupported',
  'sync.publication_pending': 'workbench.sync-error.publication-pending',
  'sync.recovery_choice_invalid': 'workbench.sync-error.recovery-choice-invalid',
  'sync.recovery_pending_changes': 'workbench.sync-error.recovery-pending-changes',
  'sync.remote_rollback': 'workbench.sync-error.remote-rollback',
  'sync.state_changed': 'workbench.sync-error.state-changed',
};

export function syncError(kind: SyncFailureReason, reason: string, details?: Readonly<Record<string, unknown>>, text?: ActionErrorText): ActionError {
  const code = `sync_${kind}` as const;
  const key = Object.hasOwn(journalKeys, reason) ? journalKeys[reason]! : shared[SYNC_ERROR_KINDS[code]];
  return errors[code]('Sync journal operation refused: ' + reason, text ?? { key },
    { ...details, reason, sync_waiting: syncWaitsForDependencies(kind) });
}

const actionKeys = {
  'sync.config_content_invalid': 'workbench.sync-error.config-content-invalid',
  'sync.config_space_mismatch': 'workbench.sync-error.config-space-mismatch',
  'sync.config_too_large': 'workbench.sync-error.config-too-large',
  'sync.declaration_outside_plugin': 'common.error.invalid',
  'sync.installation_changed': 'workbench.sync-error.installation-changed',
  'sync.installation_revoked': 'workbench.sync-error.installation-revoked',
  'sync.instance_replaced': 'workbench.sync-error.instance-replaced',
  'sync.key_check_missing': 'common.error.forbidden',
  'sync.read_permission_changed': 'workbench.sync-error.read-permission-changed',
  'sync.reference_id_invalid': 'common.error.invalid',
  'sync.reference_result_invalid': 'common.error.invalid',
  'sync.sections_outside_plugin': 'common.error.invalid',
  'sync.tracking_outside_plugin': 'common.error.invalid',
} as const;

export function syncActionError(code: string, reason: keyof typeof actionKeys): ActionError {
  return new ActionError(code, 'Sync validation failed: ' + reason, { details: { reason }, text_key: actionKeys[reason] });
}

interface ReplicaScopeOwner {
  authorize(): void;
  authorizeKey?(key:string,value?:unknown):void;
  /**
   * `authorizeKey` for a value this device already holds (its own row or a copy kept for recovery) while the person looks at it or puts
   * it back: nothing leaves the device through these, so an owner whose `authorizeKey` also refuses what may not be exported keeps that
   * refusal out of this one. What is sent and what arrives still go through `authorizeKey`. Absent, `authorizeKey` is used.
   */
  authorizeHeld?(key:string,value:unknown):void;
}
/** The owner's rule for values that only stay here. */
function heldScope(owner:ReplicaScopeOwner):ReplicaScopeOwner {
  return {authorize:()=>owner.authorize(),authorizeKey:(key,value)=>{
    if(value!==undefined&&owner.authorizeHeld)owner.authorizeHeld(key,value);
    else owner.authorizeKey?.(key,value);
  }};
}
/** Technical history keeps the original business scope; an opaque journal id is never permission to read its body. */
function authorizeReplicaValue(owner:ReplicaScopeOwner,key:string,value?:unknown):void {
  owner.authorize();owner.authorizeKey?.(key,value);owner.authorize();
}
/** Lists expose only currently reachable keys. Account/lifecycle failures and malformed data still propagate. */
function replicaKeyVisible(owner:ReplicaScopeOwner,key:string,value?:unknown):boolean {
  owner.authorize();
  try { owner.authorizeKey?.(key,value); }
  catch(error) {
    owner.authorize();
    const kind=error&&typeof error==='object'?(('kind' in error?error.kind:undefined)??('code' in error&&typeof error.code==='string'?platformErrorKind(error.code):undefined)):undefined;
    if(kind==='forbidden')return false;
    throw error;
  }
  owner.authorize();return true;
}

type Purpose = 'outbox' | 'conflict' | 'recovery_local' | 'recovery_remote' | 'deferred_event';
const PREFIX = 'sealed-sync:1:';
/** Protect all persisted bodies, not only uploads. No plaintext fallback exists for a protected owner. */
export function replicaSerialization(authorize: () => void, protection?: SyncLocalProtection) {
  const binding = (key: string, purpose: Purpose) => JSON.stringify([purpose, key]);
  return {
    write(value: unknown, key: string, purpose: Purpose): string {
      authorize();
      const json = JSON.stringify(value);
      if (typeof json !== 'string') throw syncError('invalid', 'sync.body_unsavable');
      if (!protection) return json;
      const sealed = protection.seal(Buffer.from(json, 'utf8'), binding(key, purpose));
      authorize();
      if (!(sealed instanceof Uint8Array) || !sealed.length) throw syncError('invalid', 'sync.body_protection_failed');
      return PREFIX + Buffer.from(sealed).toString('base64');
    },
    read(input: unknown, key: string, purpose: Purpose): unknown {
      authorize();
      const raw = String(input);
      if (!protection) return JSON.parse(raw);
      if (!raw.startsWith(PREFIX)) throw syncError('invalid', 'sync.body_unprotected');
      const encoded = raw.slice(PREFIX.length), sealed = Buffer.from(encoded, 'base64');
      if (!sealed.length || sealed.toString('base64') !== encoded) throw syncError('invalid', 'sync.body_protection_invalid');
      const plaintext = protection.open(sealed, binding(key, purpose));
      authorize();
      if (!(plaintext instanceof Uint8Array)) throw syncError('invalid', 'sync.body_protection_failed');
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
    },
  };
}

function replicaRecovery(db:ReplicaDatabase,owner:ReplicaScopeOwner&{read(key:string):unknown},head:(key:string)=>number,apply:(key:string,value:unknown)=>void,restore:(key:string,value:unknown)=>void,transaction:<T>(run:()=>T)=>T,enqueue:(key:string)=>void,comparison:(key:string,event:SyncEvent,local:unknown)=>string,serial:ReturnType<typeof replicaSerialization>):Pick<SyncReplicaAdapter,'inspectConflict'|'recoveries'|'inspectRecovery'|'restoreRecovery'> {
  // This device's own values (its row, and the copies it kept) stay here when shown or put back; the other side's are checked as received.
  const held=heldScope(owner);
  // The full check refuses a value the person may see: no copy of it may leave this device.
  const unsendable=(key:string,value:unknown):boolean=>{
    if(value===null||!owner.authorizeHeld)return false;
    try{authorizeReplicaValue(owner,key,value);return false;}catch{owner.authorize();return true;}
  };
  const recovery=(id:string)=>{
    owner.authorize();if(!/^[1-9][0-9]*$/.test(id))throw syncError('invalid','sync.recovery_id_invalid');
    const row=db.prepare('SELECT id,key,choice,local_json,remote_json FROM replica_resolutions WHERE id=?').get(Number(id));
    if(row)authorizeReplicaValue(owner,String(row.key));return row;
  };
  return {
    inspectConflict(key){
      authorizeReplicaValue(owner,key);const row=db.prepare('SELECT key,event,reason FROM replica_conflicts WHERE key=?').get(key);if(!row)return null;
      const event=serial.read(row.event,key,'conflict') as SyncEvent;
      authorizeReplicaValue(owner,key,event.value);const local=owner.read(key);authorizeReplicaValue(held,key,local);
      return {key,revision:event.revision,state:comparison(key,event,local),reason:String(row.reason),local,remote:event?.value??null,
        ...(unsendable(key,local)?{local_unsendable:true as const}:{})};
    },
    recoveries(){
      owner.authorize();return db.prepare('SELECT id,key,choice,local_json,remote_json FROM replica_resolutions ORDER BY id DESC').all().filter(row=>{
        const key=String(row.key);if(!replicaKeyVisible(owner,key))return false;
        if(!replicaKeyVisible(held,key,serial.read(row.local_json,key,'recovery_local')))return false;
        const event=serial.read(row.remote_json,key,'recovery_remote') as SyncEvent|null;
        return replicaKeyVisible(owner,key,event?.value??null);
      }).map(row=>({id:String(row.id),key:String(row.key),choice:String(row.choice),revision:head(String(row.key))}));
    },
    inspectRecovery(id){
      const row=recovery(id);if(!row)return null;const key=String(row.key),event=serial.read(row.remote_json,key,'recovery_remote') as SyncEvent|null;
      const local=serial.read(row.local_json,key,'recovery_local');authorizeReplicaValue(held,key,local);authorizeReplicaValue(owner,key,event?.value??null);
      return {id,key,choice:String(row.choice),revision:head(key),local,remote:event?.value??null};
    },
    restoreRecovery(id,choice,expectedRevision){transaction(()=>{
      const row=recovery(id);if(!row||!['local','remote'].includes(choice)||!Number.isSafeInteger(expectedRevision))throw syncError('invalid','sync.recovery_choice_invalid');
      const key=String(row.key);
      const localUndo=row.choice==='local_delete'&&choice==='local'&&owner.read(key)===null;
      // A change that may never be sent is not one to wait for; the copy it left is kept below like any other.
      const waiting=!localUndo&&!!db.prepare('SELECT 1 FROM replica_changes WHERE key=?').get(key)&&!(owner.authorizeHeld&&unsendable(key,owner.read(key)));
      if(head(key)!==expectedRevision||waiting||db.prepare('SELECT 1 FROM replica_outbox WHERE key=?').get(key)||db.prepare('SELECT 1 FROM replica_conflicts WHERE key=?').get(key))throw syncError('conflict','sync.recovery_pending_changes');
      const event=serial.read(row.remote_json,String(row.key),'recovery_remote') as SyncEvent|null,value=choice==='local'?serial.read(row.local_json,String(row.key),'recovery_local'):event?.value??null;
      authorizeReplicaValue(held,key,serial.read(row.local_json,key,'recovery_local'));authorizeReplicaValue(owner,key,event?.value??null);
      db.prepare('INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,?,?,?)').run(key,'restore_'+choice,serial.write(owner.read(key),key,'recovery_local'),serial.write(event,key,'recovery_remote'));
      // Nothing here put back as nothing: no change of this device, so no deletion to send.
      if(value===null&&owner.read(key)===null)return;
      (choice==='local'?restore:apply)(key,value);owner.authorize();enqueue(key);
      // Put back, the record is kept from now on like one without a time: `sweepLocalDeletions` dates it again.
      if(row.choice==='local_delete')db.prepare('DELETE FROM replica_deletions WHERE resolution_id=?').run(Number(id));
    });},
  };
}
/** Read-only technical history, including a locally deleted target whose body is now absent. */
export function hasReplicaHistory(db:ReplicaDatabase,key:string):boolean {
 return ['replica_changes','replica_heads','replica_outbox','replica_conflicts','replica_resolutions'].some(table=>!!db.prepare(`SELECT 1 FROM ${table} WHERE key=? LIMIT 1`).get(key));
}
/** Whether this device has changed or removed the key and not yet had that accepted. */
export function hasUnsentReplicaChange(db:ReplicaDatabase,key:string):boolean {
 return ['replica_changes','replica_outbox'].some(table=>!!db.prepare(`SELECT 1 FROM ${table} WHERE key=? LIMIT 1`).get(key));
}
/** Only trusted composition code supplies this namespace, never wire data. */
/** Complete body-presence predicate for a journal's frozen, conflict and recovery data. */
export function hasReplicaBodies(db:ReplicaDatabase):boolean {
  return !!db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM replica_outbox) OR
    EXISTS(SELECT 1 FROM replica_conflicts) OR EXISTS(SELECT 1 FROM replica_resolutions)`).get();
}
export function namespacedReplicaDatabase(db:ReplicaDatabase,namespace:string):ReplicaDatabase {
  if(!/^[a-z][a-z0-9_]{0,40}$/.test(namespace))throw new ActionError('sync.invalid_replica_namespace', 'Invalid replica namespace', { kind: 'internal', text_key: 'common.error.internal' });
  const sql=(text:string)=>text.replace(/\breplica_/g,namespace+'_replica_');
  return {exec:text=>db.exec(sql(text)),prepare:text=>db.prepare(sql(text))};
}

const REPLICA_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS replica_state (id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, applying INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS replica_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS replica_changes_key ON replica_changes(key);
    CREATE TABLE IF NOT EXISTS replica_heads (key TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS replica_outbox (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, operation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS replica_conflicts (key TEXT PRIMARY KEY, event TEXT NOT NULL, reason TEXT NOT NULL, waiting INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS replica_resolutions (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, choice TEXT NOT NULL, local_json TEXT NOT NULL, remote_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS replica_extras (key TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS replica_reasserts (key TEXT PRIMARY KEY, through_seq INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0);
  `;
/** Complete journal fragment, included in its owner's versioned baseline. */
export function replicaSchemaSql(namespace?:string):string {
 if(namespace&&!/^[a-z][a-z0-9_]{0,40}$/.test(namespace))throw new ActionError('sync.invalid_replica_namespace', 'Invalid replica namespace', { kind: 'internal', text_key: 'common.error.internal' });
 return namespace?REPLICA_SCHEMA_SQL.replace(/\breplica_/g,namespace+'_replica_'):REPLICA_SCHEMA_SQL;
}

/** How long the original of a record the person deleted stays on this device (user decision 2026-12-21). */
const LOCAL_DELETION_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * When each `local_delete` record was written. Only a plugin library's journal keeps such records, so the time sits in a table of its own
 * there: `replica_resolutions` is shared by every owner's baseline and keeps its shape, and `CREATE IF NOT EXISTS` would never add a column
 * to a library that already exists. The triggers write and drop a time in the transaction that writes or drops its record.
 */
export function replicaDeletionSchemaSql(namespace:string):string {
  if(!/^[a-z][a-z0-9_]{0,40}$/.test(namespace))throw new ActionError('sync.invalid_replica_namespace', 'Invalid replica namespace', { kind: 'internal', text_key: 'common.error.internal' });
  const p=namespace+'_replica_';
  return `
    CREATE TABLE IF NOT EXISTS ${p}deletions (resolution_id INTEGER PRIMARY KEY, deleted_at INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS ${p}deletion_kept AFTER INSERT ON ${p}resolutions WHEN NEW.choice='local_delete' BEGIN
      INSERT INTO ${p}deletions VALUES (NEW.id,unixepoch()*1000); END;
    CREATE TRIGGER IF NOT EXISTS ${p}deletion_gone AFTER DELETE ON ${p}resolutions WHEN OLD.choice='local_delete' BEGIN
      DELETE FROM ${p}deletions WHERE resolution_id=OLD.id; END;
  `;
}
const DELETION_JOURNAL = /^(sync_[a-f0-9]{28})_replica_resolutions$/;
/** The journals of one library that hold a deleted original without a time, or one kept long enough. Read-only. */
export function dueLocalDeletions(db:ReplicaDatabase,now:number):string[] {
  const named=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE '%replica_resolutions'").all().flatMap(row=>{
    const namespace=DELETION_JOURNAL.exec(String(row.name))?.[1];
    if(!namespace)return [];
    const p=namespace+'_replica_',due=named(p+'deletions')
      ?db.prepare(`SELECT 1 FROM ${p}resolutions r LEFT JOIN ${p}deletions d ON d.resolution_id=r.id WHERE r.choice='local_delete' AND (d.deleted_at IS NULL OR d.deleted_at<=?) LIMIT 1`).get(now-LOCAL_DELETION_KEPT_MS)
      :db.prepare(`SELECT 1 FROM ${p}resolutions WHERE choice='local_delete' LIMIT 1`).get();
    return due?[namespace]:[];
  });
}
/**
 * Clears the originals kept for 30 days, and dates those that have no time (kept before times were written, or put back since) from now.
 * The original's bytes are in the record itself, so the record and its bytes go in one step. Records of conflicts are never touched.
 */
export function sweepLocalDeletions(db:ReplicaDatabase,namespace:string,now:number):void {
  replicaTransaction(db,()=>{
    db.exec(replicaDeletionSchemaSql(namespace));
    const p=namespace+'_replica_';
    db.prepare(`INSERT INTO ${p}deletions SELECT id,? FROM ${p}resolutions WHERE choice='local_delete' AND id NOT IN (SELECT resolution_id FROM ${p}deletions)`).run(now);
    db.prepare(`DELETE FROM ${p}resolutions WHERE choice='local_delete' AND id IN (SELECT resolution_id FROM ${p}deletions WHERE deleted_at<=?)`).run(now-LOCAL_DELETION_KEPT_MS);
  });
}

const CHANGE_JOURNAL = /^(sync_[a-f0-9]{28})_replica_changes$/;
/** Superseded marks a plugin library's journal may keep before they are cleared. */
const SUPERSEDED_MARKS = 1_000;
/**
 * The plugin journals of one library that hold far more change marks than changed records. Every write leaves a mark whether or not the
 * collection is synced, and only an upload clears them, so without this a library that never syncs keeps one for every write it ever made.
 */
export function crowdedChangeJournals(db:ReplicaDatabase):string[] {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE '%replica_changes'").all().flatMap(row=>{
    const namespace=CHANGE_JOURNAL.exec(String(row.name))?.[1];
    if(!namespace)return [];
    const count=db.prepare(`SELECT COUNT(*)-COUNT(DISTINCT key) AS spare FROM ${namespace}_replica_changes`).get()!;
    return Number(count.spare)>SUPERSEDED_MARKS?[namespace]:[];
  });
}
/** Keeps each record's last mark: it alone says there is something to send, and that it is newer than a copy already frozen. */
export function clearSupersededMarks(db:ReplicaDatabase,namespace:string):void {
  if(!CHANGE_JOURNAL.test(`${namespace}_replica_changes`))throw new ActionError('sync.invalid_replica_namespace', 'Invalid replica namespace', { kind: 'internal', text_key: 'common.error.internal' });
  db.prepare(`DELETE FROM ${namespace}_replica_changes WHERE seq NOT IN (SELECT MAX(seq) FROM ${namespace}_replica_changes GROUP BY key)`).run();
}

/** Returns true only for the transaction that first initialized the technical ledger, so an owner can seed existing business rows once. */
export function initializeReplica(db: ReplicaDatabase,initialize=true): boolean {
  db.prepare("SELECT waiting FROM replica_conflicts LIMIT 0").all();
  const created = initialize && !!db.prepare('INSERT OR IGNORE INTO replica_state(id,device) VALUES (1,?) RETURNING id').get(randomUUID());
  if(!db.prepare('SELECT device,cursor,applying FROM replica_state WHERE id=1').get())throw syncError('invalid','sync.journal_state_missing');
  return created;
}

/** Owner supplies an SQL key expression; identifiers/expressions must never come from user input. */
export function replicaMarkSql(keyExpression: string, condition = '1=1', namespace?: string): string {
  if (namespace !== undefined && !/^[a-z][a-z0-9_]{0,40}$/.test(namespace)) throw new ActionError('sync.invalid_replica_namespace', 'Invalid replica namespace', { kind: 'internal', text_key: 'common.error.internal' });
  const prefix = namespace ? namespace + '_' : '';
  return `INSERT INTO ${prefix}replica_changes(key) SELECT ${keyExpression} WHERE (SELECT applying FROM ${prefix}replica_state WHERE id=1)=0 AND (${condition});`;
}

/** Trusted owner SELECT returns a column named key. Enqueue all affected keys in the business transaction. */
export function replicaMarkRowsSql(selectKeys: string, namespace?: string): string {
  if (namespace !== undefined && !/^[a-z][a-z0-9_]{0,40}$/.test(namespace)) throw new ActionError('sync.invalid_replica_namespace', 'Invalid replica namespace', { kind: 'internal', text_key: 'common.error.internal' });
  const prefix = namespace ? namespace + '_' : '';
  return `INSERT INTO ${prefix}replica_changes(key) SELECT key FROM (${selectKeys}) WHERE (SELECT applying FROM ${prefix}replica_state WHERE id=1)=0;`;
}

/** Seed or enqueue a known owner key through Storage rather than its journal table. */
export function queueReplicaChange(db: ReplicaDatabase, key: string): void {
  db.prepare('INSERT INTO replica_changes(key) VALUES (?)').run(key);
}

/**
 * What the last copy applied for `key` carried that this version does not name (decision 105): an owner that syncs keeps it and puts
 * it back into the copy it sends, so a device on an older version never drops what a newer one added. Stored and read as one JSON
 * value only: its keys never become a column name or SQL. It travels inside the copy, so the copy's own byte limit counts it.
 */
export function readReplicaExtras(db: ReplicaDatabase, key: string): Record<string, unknown> | undefined {
  const row = db.prepare('SELECT json FROM replica_extras WHERE key=?').get(key);
  if (!row) return undefined;
  const value: unknown = JSON.parse(String(row.json));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw syncError('invalid', 'sync.retained_content_invalid', { sync_key: key });
  return value as Record<string, unknown>;
}
/** Write in the owner's apply transaction; `undefined` (nothing unknown, or the key deleted) removes the row. */
export function writeReplicaExtras(db: ReplicaDatabase, key: string, extras: Record<string, unknown> | undefined): void {
  if (extras === undefined) { db.prepare('DELETE FROM replica_extras WHERE key=?').run(key); return; }
  db.prepare('INSERT INTO replica_extras(key,json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json').run(key, JSON.stringify(extras));
}

/** Save a complete owner preimage before a local deletion. Call in the same owner transaction as deletion.
 * No server event/revision is invented; unuploaded originals remain durable until an explicit recovery decision.
 */
export function retainLocalReplicaSnapshot(db:{prepare(sql:string):{run(...parameters:string[]):unknown}},key:string,value:unknown,authorize:()=>void,protection?:SyncLocalProtection):void {
  authorize();if(typeof key!=='string'||!key||key.length>500||value===null)throw syncError('invalid','sync.deletion_snapshot_invalid');
  // No byte cap of the platform's own: the preimage stays on this device and is never uploaded as it is. Only what the runtime cannot hold
  // (a string past V8's length, a value past SQLite's) refuses it, as the same `limit` error, and the deletion's transaction rolls back.
  const serial=replicaSerialization(authorize,protection);
  try {
    db.prepare("INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,'local_delete',?,?)").run(key,serial.write(value,key,'recovery_local'),serial.write(null,key,'recovery_remote'));
  } catch (error) {
    if(error instanceof RangeError||sqliteErrorName(error)==='SQLITE_TOOBIG')throw syncError('limit','sync.deletion_snapshot_too_large');
    throw error;
  }
  authorize();
}

export function replicaTransaction<T>(db: ReplicaDatabase, run: () => T): T {
  db.exec('SAVEPOINT replica_write');
  try { const result=run(); db.exec('RELEASE replica_write'); return result; }
  catch(error) { rollbackPreservingError(error, () => db.exec('ROLLBACK TO replica_write; RELEASE replica_write')); throw error; }
}

const SYNC_JOURNAL_TABLE = /^(sync_[a-f0-9]{28}_)?replica_(changes|outbox|conflicts)$/;

/** Read-only check across every replica journal (bare or `sync_<hash>_`-prefixed) in one SQLite library. */
export function hasUnsettledReplicaJournals(db: ReplicaDatabase): boolean {
  const rows = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND (name LIKE '%replica_changes' OR name LIKE '%replica_outbox' OR name LIKE '%replica_conflicts')").all();
  for (const row of rows) {
    const name = typeof row.name === 'string' ? row.name : '';
    if (!SYNC_JOURNAL_TABLE.test(name)) continue;
    if (db.prepare(`SELECT 1 FROM "${name}" LIMIT 1`).get()) return true;
  }
  return false;
}

/** Run local owner cleanup that mirrors an already-authoritative server state without queueing an upload echo. */
export function withoutReplicaEcho<T>(db: ReplicaDatabase, run: () => T): T {
  const state = db.prepare('SELECT applying FROM replica_state WHERE id=1').get() as { applying?: unknown } | undefined;
  if (!state || Number(state.applying) !== 0) return run();
  db.exec('UPDATE replica_state SET applying=1 WHERE id=1');
  try {
    const result = run();
    db.exec('UPDATE replica_state SET applying=0 WHERE id=1');
    return result;
  } catch (error) {
    rollbackPreservingError(error, () => db.exec('UPDATE replica_state SET applying=0 WHERE id=1'));
    throw error;
  }
}

/** `own`: a key only this device writes (`ownedLocally`) arrived from elsewhere; it moves head and cursor and nothing else. */
export type ReplicaReceiveDisposition = 'ignore' | 'cursor' | 'acknowledge' | 'own' | 'conflict' | 'apply';
export interface SqliteReplica extends SyncReplicaAdapter {
  /** Last observed server revision for this key (0 when never observed). */
  head(key: string): number;
  /** Read-only observation for asynchronous Host preparation; receive always decides again in its transaction. */
  inspectReceive(event: SyncEvent, options?: {retry?: boolean}): ReplicaReceiveDisposition;
  /** Whether restoring the verified cloud head needs owner lifecycle admission. */
  inspectRejectedUpload(key:string,operationId:string,current:SyncEvent|null):boolean;
  /** Reconcile exactly one refused mutation without moving the collection cursor. */
  reconcileRejectedUpload(key:string,operationId:string,current:SyncEvent|null):boolean;
  /** Freeze a held local operation for cloud policy inspection. Never used for ordinary uploads. */
  nextConflictedUpload(excludeKeys:readonly string[]):SyncMutation|null;
}
function receiveDecision(db: ReplicaDatabase, serial: ReturnType<typeof replicaSerialization>, event: SyncEvent, options?: {retry?: boolean}, mergesConcurrent=false, ownedLocally?: (key:string)=>boolean): {kind: ReplicaReceiveDisposition; through?: number} {
  if(!Number.isSafeInteger(event.revision)||event.revision<1||typeof event.key!=='string')throw new ActionError('sync.invalid_event', 'Invalid sync event revision or key', { kind: 'internal', text_key: 'common.error.internal' });
  const cursor=Number(db.prepare('SELECT cursor FROM replica_state WHERE id=1').get()!.cursor);
  const head=Number(db.prepare('SELECT revision FROM replica_heads WHERE key=?').get(event.key)?.revision??0);
  if(event.revision<=cursor&&(!options?.retry||event.revision<=head))return {kind:'ignore'};
  if(event.revision<=head)return {kind:'cursor'};
  const out=db.prepare('SELECT through_seq,operation FROM replica_outbox WHERE key=?').get(event.key);
  const mutation=out ? serial.read(out.operation,event.key,'outbox') as SyncMutation : undefined;
  if(mutation&&mutation.operationId===event.operationId){
    if(canonical(mutation)!==canonical({operationId:event.operationId,key:event.key,base:event.base,value:event.value}))throw syncError('invalid','sync.receipt_mismatch',{sync_key:event.key});
    return {kind:'acknowledge',through:Number(out!.through_seq)};
  }
  if(ownedLocally?.(event.key))return {kind:'own'};
  if(db.prepare('SELECT 1 FROM replica_conflicts WHERE key=? AND waiting=0').get(event.key))return {kind:'conflict'};
  // A local change not yet sent meets another device's copy. An owner whose merge loses neither side takes it (its own refusal is still a
  // conflict) and the local change goes out afterwards as the merged copy; any other owner has a conflict. A copy of ours already frozen for
  // sending was made on an older revision than this event's, so the server refuses it (had it been accepted, its own event would have come
  // first and settled it above): it is let go, and what it said goes out with the merged copy.
  if(db.prepare('SELECT 1 FROM replica_changes WHERE key=?').get(event.key))return {kind:mergesConcurrent?'apply':'conflict'};
  return {kind:'apply'};
}

type ProjectMembership = (key:string, projectId:string, retained:()=>readonly SyncMutation[])=>boolean;
function projectChanges(db: ReplicaDatabase, projectId: string, authorize: () => void, belongs: ProjectMembership | undefined, serial: ReturnType<typeof replicaSerialization>): boolean {
  return replicaTransaction(db,()=>{
    authorize();
    if(typeof projectId!=='string'||!projectId||projectId.length>500)throw syncError('invalid','sync.project_scope_invalid');
    if(!belongs)throw syncError('unsupported','sync.project_check_unsupported');
    const keys=db.prepare('SELECT key FROM replica_changes UNION SELECT key FROM replica_outbox UNION SELECT key FROM replica_conflicts').all();
    const changed=keys.some(row=>{
      const key=String(row.key),result=belongs(key,projectId,()=>{
        authorize();const retained:SyncMutation[]=[];
        const out=db.prepare('SELECT operation FROM replica_outbox WHERE key=?').get(key);
        const conflict=db.prepare('SELECT event FROM replica_conflicts WHERE key=?').get(key);
        if(out)retained.push(serial.read(out.operation,key,'outbox') as SyncMutation);
        if(conflict)retained.push(serial.read(conflict.event,key,'conflict') as SyncEvent);
        authorize();return retained;
      });
      if(typeof result!=='boolean')throw syncError('invalid','sync.project_check_invalid');
      return result;
    });
    authorize();return changed;
  });
}

export function createSqliteReplica(db: ReplicaDatabase, owner: {
  authorize(): void;
  statusRevision?(): string | null;
  authorizeKey?(key:string,value?:unknown):void;
  authorizeHeld?:ReplicaScopeOwner['authorizeHeld'];
  maintain?():void;
  conflictState?: SyncConflictState;
  protection?: SyncLocalProtection;
  /** Only for personal-sync owners whose authorization covers the whole SQLite conflict journal. */
  wholeJournalConflictPages?: boolean;
  canUpload?(key: string): boolean;
  locate?(key:string):string|null;
  /** Must resolve deleted/frozen keys too; owner chooses the business scope, Storage never guesses it. */
  belongsToProject?:ProjectMembership;
  read(key: string): unknown | null;
  apply(key: string, value: unknown | null): void;
  /** The person chose the other device's copy in a conflict: put it in place whole. Defaults to `apply` (an owner whose merge already takes it). */
  replace?(key: string, value: unknown | null): void;
  /** Put back a copy this device kept (`authorizeHeld` has checked it). Defaults to `apply`. */
  restore?(key: string, value: unknown | null): void;
  /**
   * `apply` merges another device's copy into this one without losing either side's rows, and throws where both cannot stand. Such an
   * owner takes a copy that arrives while a local change of the same key waits to be sent, instead of holding it as a conflict.
   */
  mergesConcurrent?: boolean;
  /**
   * Another device's copy as this version reads it, checked: a fresh value with the fields this version names and, kept as they came,
   * the ones it does not (decision 105), so choosing that copy in a held conflict applies and keeps them again. A held conflict and the
   * recovery copy keep this instead of what arrived. Throws where the copy cannot be read; it is then held as it came.
   */
  readReceived?(key: string, value: unknown): unknown;
  /**
   * Keys only this device writes, such as a row keyed by its own device. Another copy of one (from the server, or a device that shares
   * this one's identity after a copied Home or a restored backup) never applies and never becomes a conflict: it moves head and cursor,
   * and this device's row goes out again on the new base, once. A second such copy before this device changes the row again only
   * marks the key held (`replica_reasserts.held`, no content), so two devices that share an identity cannot keep resending.
   */
  ownedLocally?(key: string): boolean;
  onDeleteSettled?(key: string): void;
}): SqliteReplica {
  const serial=replicaSerialization(()=>owner.authorize(),owner.protection);
  const comparison=(key:string,event:SyncEvent,local:unknown)=>{
    if(!owner.conflictState)throw syncError('unsupported','sync.fingerprint_unsupported');
    const state=owner.conflictState(event,local,Number(db.prepare('SELECT MAX(seq) AS seq FROM replica_changes WHERE key=?').get(key)?.seq??0));
    if(typeof state!=='string'||!/^[a-f0-9]{64}$/.test(state))throw syncError('invalid','sync.fingerprint_invalid');return state;
  };
  const head=(key:string)=>Number(db.prepare('SELECT revision FROM replica_heads WHERE key=?').get(key)?.revision??0);
  const cursor=()=>Number(db.prepare('SELECT cursor FROM replica_state WHERE id=1').get()!.cursor);
  const visibleConflicts = (): ReturnType<SyncReplicaAdapter['conflicts']> => {
    const visible: ReturnType<SyncReplicaAdapter['conflicts']> = [];
    const eventFor = db.prepare('SELECT event FROM replica_conflicts WHERE key=?');
    for (const row of db.prepare('SELECT key,reason,waiting FROM replica_conflicts ORDER BY key').all()) {
      const key = String(row.key);
      if (!replicaKeyVisible(owner, key)) continue;
      const saved = eventFor.get(key);
      if (saved && replicaKeyVisible(owner, key, (serial.read(saved.event, key, 'conflict') as SyncEvent).value)) {
        visible.push({ key, reason: String(row.reason), waiting: !!row.waiting });
      }
    }
    return visible;
  };
  const setHead=(event:SyncEvent)=>db.prepare('INSERT INTO replica_heads VALUES (?,?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision').run(event.key,event.revision);
  const held=heldScope(owner);
  // Writes a copy into the owner's rows without queuing it as a change of this device.
  const write=(run:()=>void)=>{
    db.exec('UPDATE replica_state SET applying=1 WHERE id=1');
    run();
    db.exec('UPDATE replica_state SET applying=0 WHERE id=1');
  };
  const apply=(event:Pick<SyncEvent,'key'|'value'>,replace=false)=>{
    owner.authorize();owner.authorizeKey?.(event.key,event.value);
    write(()=>(replace&&owner.replace?owner.replace:owner.apply)(event.key,event.value));
  };
  const restore=(key:string,value:unknown)=>{
    authorizeReplicaValue(held,key,value);
    write(()=>(owner.restore??owner.apply)(key,value));
  };
  const missingDependency=(error:unknown)=>!!error&&typeof error==='object'&&'details' in error&&!!error.details&&typeof error.details==='object'&&'sync_waiting' in error.details&&error.details.sync_waiting===true;
  const readable=(event:SyncEvent):SyncEvent=>{
    if(!owner.readReceived||event.value===null)return event;
    // A copy this version cannot read is held as it came, so the person can still see it and choose; it was never applied.
    try{return {...event,value:owner.readReceived(event.key,event.value)};}catch{
      owner.authorize();
      return event;
    }
  };
  const conflict=(event:SyncEvent,reason:string,waiting=false)=>db.prepare('INSERT INTO replica_conflicts(key,event,reason,waiting) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET event=excluded.event,reason=excluded.reason,waiting=excluded.waiting').run(event.key,serial.write(readable(event),event.key,'conflict'),reason,waiting?1:0);
  const readIn=(scope:ReplicaScopeOwner,key:string,load:()=>unknown)=>{
    try{authorizeReplicaValue(scope,key);const value=load();authorizeReplicaValue(scope,key,value);return value;}catch(error){owner.authorize();
      const kind=error&&typeof error==='object'?(('kind' in error?error.kind:undefined)??('code' in error&&typeof error.code==='string'?platformErrorKind(error.code):undefined)):undefined;
      const reason=kind==='too_large'?'limit':kind==='forbidden'?'scope':kind&&kind!=='invalid'?'busy':'invalid';
      const text = error instanceof ActionError && error.text_key ? { key: error.text_key, args: error.text_args } : undefined;
      throw syncError(reason,syncFailureCode(error,'sync.apply_failed'),{sync_key:key},text);}
  };
  // `read` is for what may be sent; `readHeld` for what is only compared or kept here.
  const read=(key:string,load:()=>unknown=()=>owner.read(key))=>readIn(owner,key,load);
  const readHeld=(key:string)=>readIn(held,key,()=>owner.read(key));
  const owned=owner.ownedLocally?(key:string)=>{const result=owner.ownedLocally!(key);if(typeof result!=='boolean')throw syncError('invalid','sync.ownership_result_invalid');return result;}:undefined;
  // A key only this device writes was rewritten elsewhere. A change of ours already waiting goes out on the new base by itself; with
  // none, our row is queued once, and only when the copy differs from it. Until this device changes the row again, a second rewrite
  // only marks the key held: two devices that share an identity (a copied Home, a restored backup) stop after one resend each.
  const reassert=(event:SyncEvent)=>{
    if(db.prepare('SELECT 1 FROM replica_changes WHERE key=? UNION ALL SELECT 1 FROM replica_outbox WHERE key=?').get(event.key,event.key))return;
    if(canonical(event.value)===canonical(read(event.key)))return;
    if(db.prepare('SELECT 1 FROM replica_reasserts WHERE key=?').get(event.key)){db.prepare('UPDATE replica_reasserts SET held=1 WHERE key=?').run(event.key);return;}
    const queued=db.prepare('INSERT INTO replica_changes(key) VALUES (?) RETURNING seq').get(event.key)!;
    db.prepare('INSERT INTO replica_reasserts(key,through_seq) VALUES (?,?)').run(event.key,Number(queued.seq));
  };
  // A change of this device's own, sent after the resend, ends the hold.
  const settleReassert=(key:string,through:number)=>db.prepare('DELETE FROM replica_reasserts WHERE key=? AND through_seq<?').run(key,through);
  // Once this device's deletion is accepted, what the last copy carried beyond this version's fields goes with it.
  const settleDeletion=(key:string,value:unknown)=>{if(value===null){writeReplicaExtras(db,key,undefined);owner.onDeleteSettled?.(key);}};
  const rejectedUpload=(key:string,operationId:string,current:SyncEvent|null)=>{
    authorizeReplicaValue(owner,key,current?.value??null);
    const row=db.prepare('SELECT operation,through_seq FROM replica_outbox WHERE key=?').get(key);
    if(!row)return null;
    const frozen=serial.read(row.operation,key,'outbox') as SyncMutation;
    if(frozen.key!==key||frozen.operationId!==operationId)return null;
    authorizeReplicaValue(owner,key,frozen.value);
    const conflictRow=db.prepare('SELECT event FROM replica_conflicts WHERE key=?').get(key);
    const observed=conflictRow?serial.read(conflictRow.event,key,'conflict') as SyncEvent:undefined;
    if((current&&current.key!==key)||(current?.revision??0)<Math.max(head(key),frozen.base,observed?.revision??0))
      throw syncError('conflict','sync.remote_rollback',{sync_key:key});
    if(current&&observed?.revision===current.revision&&canonical(observed)!==canonical(current))
      throw syncError('invalid','sync.receipt_mismatch',{sync_key:key});
    const through=Number(row.through_seq);
    const accepted=current?.operationId===operationId;
    if(accepted&&canonical(frozen)!==canonical({key,operationId,base:current.base,value:current.value}))
      throw syncError('invalid','sync.receipt_mismatch',{sync_key:key});
    const newer=!!db.prepare('SELECT 1 FROM replica_changes WHERE key=? AND seq>? LIMIT 1').get(key,through);
    return {through,accepted,newer,frozen};
  };
  const next=(options:Parameters<SyncReplicaAdapter['next']>[0],conflicted=false)=>replicaTransaction(db,()=>{
    owner.authorize();
    const eligible=(row:Record<string,SQLOutputValue>)=>!options?.excludeKeys?.includes(String(row.key))&&owner.canUpload?.(String(row.key))!==false;
    const conflictFilter=`key ${conflicted?'IN':'NOT IN'} (SELECT key FROM replica_conflicts)`;
    const frozen=db.prepare(`SELECT key,operation FROM replica_outbox WHERE ${conflictFilter} ORDER BY through_seq`).all().find(row=>eligible(row)&&(!options?.deletionsOnly||(serial.read(row.operation,String(row.key),'outbox') as SyncMutation).value===null));
    if(frozen){const mutation=serial.read(frozen.operation,String(frozen.key),'outbox') as SyncMutation;read(mutation.key,()=>mutation.value);return mutation;}
    const row=db.prepare(`SELECT key,MAX(seq) AS seq FROM replica_changes WHERE ${conflictFilter} AND key NOT IN (SELECT key FROM replica_outbox) GROUP BY key ORDER BY MIN(seq)`).all().find(row=>eligible(row)&&(!options?.deletionsOnly||read(String(row.key))===null));
    if(!row)return null;
    const key=String(row.key),seq=Number(row.seq);
    // Random, not this device's sequence: a restored Home counts again from an older number, and the server never forgets an identity.
    const operation:SyncMutation={operationId:randomUUID(),key,base:head(key),value:read(key)};
    owner.authorize();
    db.prepare('INSERT INTO replica_outbox VALUES (?,?,?)').run(key,seq,serial.write(operation,key,'outbox'));
    return operation;
  });
  const adapter: SqliteReplica = {
    ...replicaRecovery(db,owner,head,(key,value)=>apply({key,value}),restore,run=>replicaTransaction(db,run),key=>queueReplicaChange(db,key),comparison,serial),
    cursor() { owner.authorize(); const value = cursor(); owner.authorize(); return value; },
    head(key){owner.authorize();return head(key);},
    authorizeKey(key,value){owner.authorize();if(!owner.authorizeKey)throw syncError('unsupported','sync.copy_key_check_missing');owner.authorizeKey(key,value);owner.authorize();},
    ...(owner.maintain?{maintain(){owner.authorize();owner.maintain!();owner.authorize();}}:{}),
    ...(owner.locate?{locate(key:string){owner.authorize();const target=owner.locate!(key);owner.authorize();return target;}}:{}),
    hasProjectChanges:projectId=>projectChanges(db,projectId,owner.authorize,owner.belongsToProject,serial),
    inspectReceive(event,options){return replicaTransaction(db,()=>{
      authorizeReplicaValue(owner,event.key,event.value);const decision=receiveDecision(db,serial,event,options,owner.mergesConcurrent,owned);owner.authorize();return decision.kind;
    });},
    inspectRejectedUpload(key,operationId,current){return replicaTransaction(db,()=>{
      const attempt=rejectedUpload(key,operationId,current);owner.authorize();
      return !!attempt&&!attempt.accepted&&!attempt.newer;
    });},
    reconcileRejectedUpload(key,operationId,current){return replicaTransaction(db,()=>{
      const attempt=rejectedUpload(key,operationId,current);
      if(!attempt)return false;
      if(attempt.accepted&&current){adapter.acknowledge(key,operationId,current.revision);return false;}
      if(attempt.newer){
        // Unfreeze only this refused operation. The newer state and its journal prefix are still pending.
        db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);
        owner.authorize();return false;
      }
      const local=read(key),value=current?.value??null;
      if(canonical(local)!==canonical(attempt.frozen.value))throw syncError('conflict','sync.state_changed',{sync_key:key});
      if(canonical(local)!==canonical(value)){
        db.prepare('INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,?,?,?)')
          .run(key,'remote',serial.write(local,key,'recovery_local'),serial.write(current,key,'recovery_remote'));
        apply({key,value},true);
      }
      db.prepare('DELETE FROM replica_changes WHERE key=? AND seq<=?').run(key,attempt.through);
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);
      db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(key);
      if(current)setHead(current);
      owner.authorize();return true;
    });},
    acknowledge(key,operationId,revision){replicaTransaction(db,()=>{
      authorizeReplicaValue(owner,key);if(!Number.isSafeInteger(revision)||revision<1)throw syncError('invalid','sync.receipt_revision_invalid');
      const out=db.prepare('SELECT through_seq,operation FROM replica_outbox WHERE key=?').get(key);
      if(!out){if(head(key)>=revision)return;throw syncError('conflict','sync.receipt_stale');}
      const mutation=serial.read(out.operation,key,'outbox') as SyncMutation;authorizeReplicaValue(owner,key,mutation.value);
      if(mutation.operationId!==operationId||mutation.key!==key||revision<=mutation.base)throw syncError('invalid','sync.receipt_mismatch');
      db.prepare('DELETE FROM replica_changes WHERE key=? AND seq<=?').run(key,Number(out.through_seq));
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);settleReassert(key,Number(out.through_seq));settleDeletion(key,mutation.value);
      db.prepare('INSERT INTO replica_heads VALUES (?,?) ON CONFLICT(key) DO UPDATE SET revision=MAX(revision,excluded.revision)').run(key,revision);owner.authorize();
    });},
    next:options=>next(options),
    uploadMark(key){
      authorizeReplicaValue(held,key);
      const mark=Number(db.prepare('SELECT COALESCE((SELECT through_seq FROM replica_outbox WHERE key=?1),(SELECT MAX(seq) FROM replica_changes WHERE key=?1),0) AS seq').get(key)!.seq);
      owner.authorize();return mark;
    },
    renewUpload(key,mark){return replicaTransaction(db,()=>{
      authorizeReplicaValue(held,key);
      const newer=!!db.prepare('SELECT 1 FROM replica_changes WHERE key=? AND seq>? LIMIT 1').get(key,mark);
      if(newer)db.prepare('DELETE FROM replica_outbox WHERE key=? AND through_seq<=?').run(key,mark);
      owner.authorize();return newer;
    });},
    nextConflictedUpload:excludeKeys=>next({excludeKeys},true),
    receive(event,options) { replicaTransaction(db,()=>{
      authorizeReplicaValue(owner,event.key,event.value);
      const decision=receiveDecision(db,serial,event,options,owner.mergesConcurrent,owned);
      if(decision.kind==='ignore')return;
      if(decision.kind==='cursor'){db.prepare('UPDATE replica_state SET cursor=MAX(cursor,?) WHERE id=1').run(event.revision);owner.authorize();return;}
      if(decision.kind==='acknowledge'){
        db.prepare('DELETE FROM replica_changes WHERE key=? AND seq<=?').run(event.key,decision.through!);
        db.prepare('DELETE FROM replica_outbox WHERE key=?').run(event.key);
        settleReassert(event.key,decision.through!);settleDeletion(event.key,event.value);
        setHead(event);
      } else if(decision.kind==='own') {
        setHead(event);reassert(event);
      } else if(decision.kind==='conflict') {
        conflict(event,'sync.concurrent_edits');
      } else {
        try { replicaTransaction(db,()=>{
          if(owner.mergesConcurrent)db.prepare('DELETE FROM replica_outbox WHERE key=?').run(event.key);
          apply(event);setHead(event);db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(event.key);
        }); }
        catch(error) { owner.authorize(); conflict(event,syncFailureCode(error,'sync.apply_failed'),missingDependency(error)); }
      }
      owner.authorize();
      db.prepare('UPDATE replica_state SET cursor=MAX(cursor,?) WHERE id=1').run(event.revision);
    }); },
    counts() {
      owner.authorize();
      const pendingRows = db.prepare('SELECT key FROM replica_changes UNION SELECT key FROM replica_outbox').all();
      const pending = owner.canUpload
        ? pendingRows.filter(row => owner.canUpload!(String(row.key)) !== false).length
        : pendingRows.length;
      const conflicts = visibleConflicts().length;
      owner.authorize();
      return { pending, conflicts };
    },
    conflicts() {
      owner.authorize();
      const visible = visibleConflicts();
      owner.authorize();
      return visible;
    },
    retryWaiting(){replicaTransaction(db,()=>{
      owner.authorize();
      for(const row of db.prepare('SELECT key,event FROM replica_conflicts WHERE waiting=1 ORDER BY key').all()){
        const event=serial.read(row.event,String(row.key),'conflict') as SyncEvent;
        if(!replicaKeyVisible(owner,event.key,event.value))continue;
        const sending=!!db.prepare('SELECT 1 FROM replica_outbox WHERE key=?').get(event.key);
        if(sending||(!owner.mergesConcurrent&&db.prepare('SELECT 1 FROM replica_changes WHERE key=?').get(event.key))){
          conflict(event,'sync.concurrent_edits');continue;
        }
        try{replicaTransaction(db,()=>{apply(event);setHead(event);db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(event.key);owner.authorize();});}
        catch(error){owner.authorize();conflict(event,syncFailureCode(error,'sync.apply_failed'),missingDependency(error));}
      }
      owner.authorize();
    });},
    resolve(key,choice,expectedRevision,expectedState){replicaTransaction(db,()=>{
      owner.authorize();
      const row=db.prepare('SELECT key,event,waiting FROM replica_conflicts WHERE key=?').get(key);
      if(!row)throw new ActionError('sync.conflict_changed', 'Sync conflict no longer exists', { kind: 'conflict', text_key: 'workbench.sync-error.conflict-changed' });
      if(row.waiting)throw new ActionError('sync.dependency_pending','Sync conflict still waiting for a dependency', { kind: 'conflict', text_key: 'workbench.sync-error.dependency-pending' });
      const event=serial.read(row.event,String(row.key),'conflict') as SyncEvent;authorizeReplicaValue(owner,key,event.value);
      if(expectedRevision!==undefined&&event.revision!==expectedRevision)throw syncError('conflict','sync.conflict_version_changed');
      if(expectedState!==undefined&&comparison(key,event,readHeld(key))!==expectedState)throw syncError('conflict','sync.comparison_changed');
      if(choice!=='local'&&choice!=='remote')throw new ActionError('sync.conflict_choice_invalid', 'Invalid sync conflict resolution choice', { kind: 'invalid', text_key: 'workbench.sync-error.conflict-choice-invalid' });
      db.prepare('INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,?,?,?)').run(key,choice,serial.write(readHeld(key),key,'recovery_local'),serial.write(event,key,'recovery_remote'));
      // A copy this device never held and could not take in: keeping this device's side leaves it out here. Only a deletion the person
      // made here goes out as one. The other copy stays in the recovery record above.
      const leftOut=choice==='local'&&readHeld(key)===null&&!hasUnsentReplicaChange(db,key);
      if(choice==='remote')apply(event,true);
      db.prepare('DELETE FROM replica_changes WHERE key=?').run(key);
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);
      db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(key);
      setHead(event);
      if(choice==='local'&&!leftOut)db.prepare('INSERT INTO replica_changes(key) VALUES (?)').run(key);
      owner.authorize();
    });},
  };
  if (owner.statusRevision) {
    adapter.statusRevision = () => {
      owner.authorize();
      const token = owner.statusRevision!();
      owner.authorize();
      if (token === null || !owner.protection) return token;
      return owner.protection.accessRevision ? JSON.stringify([token, owner.protection.accessRevision()]) : null;
    };
    const window = createSyncConflictIndex(adapter.statusRevision);
    adapter.conflictWindow = query => window(query, () => adapter.conflicts());
  } else if (owner.wholeJournalConflictPages !== false && !owner.authorizeKey && owner.protection?.accessRevision)
    registerProtectedConflictPages(adapter, db, owner.authorize, owner.protection);
  else if (owner.wholeJournalConflictPages !== false && !owner.authorizeKey && !owner.protection)
    registerReplicaConflictPage(adapter, db, owner.authorize);
  else if (!owner.protection && owner.authorizeKey) rememberScopedConflictJournal(adapter, db, owner.authorize);
  return adapter;
}

function canonical(value:unknown):string {
  return JSON.stringify(canonicalJsonValue(value));
}
