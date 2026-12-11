import { rollbackPreservingError } from "./transaction-errors.js";
import { sqliteErrorName } from "./sqlite-connection.js";
import {authorizeReplicaValue,replicaKeyVisible} from './replica-authorization.js';
import type {SQLInputValue,SQLOutputValue} from "node:sqlite";
export type ReplicaInputValue=SQLInputValue;
export type ReplicaOutputValue=SQLOutputValue;
import { randomUUID } from 'node:crypto';
import {syncError} from './project-replica-sync-errors.js';
import {platformErrorKind} from '@molis-ai/molis-work-contracts/platform/actions';
import {canonicalJsonValue, createSyncConflictIndex} from '@molis-ai/molis-work-plugin-sdk';
import {replicaRecovery} from './replica-recovery.js';
import {replicaSerialization} from './replica-serialization.js';
import { rememberScopedConflictJournal, registerReplicaConflictPage, registerProtectedConflictPages } from './replica-conflict-page.js';
import type { SyncMutation, SyncEvent, SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';

/** Common borrowed connection surface for every owner's SQLite connection. */
export type {ReplicaDatabase} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type {ReplicaDatabase} from '@molis-ai/molis-work-contracts/platform/plugin-registration';
/** Read-only technical history, including a locally deleted target whose body is now absent. */
export function hasReplicaHistory(db:ReplicaDatabase,key:string):boolean {
 return ['replica_changes','replica_heads','replica_outbox','replica_conflicts','replica_resolutions'].some(table=>!!db.prepare(`SELECT 1 FROM ${table} WHERE key=? LIMIT 1`).get(key));
}
/** Only trusted composition code supplies this namespace, never wire data. */
export function namespacedReplicaDatabase(db:ReplicaDatabase,namespace:string):ReplicaDatabase {
  if(!/^[a-z][a-z0-9_]{0,40}$/.test(namespace))throw new Error('INVALID_REPLICA_NAMESPACE');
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
 if(namespace&&!/^[a-z][a-z0-9_]{0,40}$/.test(namespace))throw new Error('INVALID_REPLICA_NAMESPACE');
 return namespace?REPLICA_SCHEMA_SQL.replace(/\breplica_/g,namespace+'_replica_'):REPLICA_SCHEMA_SQL;
}

/** Returns true only for the transaction that first initialized the technical ledger, so an owner can seed existing business rows once. */
export function initializeReplica(db: ReplicaDatabase,initialize=true): boolean {
  db.prepare("SELECT waiting FROM replica_conflicts LIMIT 0").all();
  const created = initialize && !!db.prepare('INSERT OR IGNORE INTO replica_state(id,device) VALUES (1,?) RETURNING id').get(randomUUID());
  if(!db.prepare('SELECT device,cursor,applying FROM replica_state WHERE id=1').get())throw syncError('invalid','同步日志状态缺失，原数据已保留');
  return created;
}

/** Owner supplies an SQL key expression; identifiers/expressions must never come from user input. */
export function replicaMarkSql(keyExpression: string, condition = '1=1', namespace?: string): string {
  if (namespace !== undefined && !/^[a-z][a-z0-9_]{0,40}$/.test(namespace)) throw new Error('INVALID_REPLICA_NAMESPACE');
  const prefix = namespace ? namespace + '_' : '';
  return `INSERT INTO ${prefix}replica_changes(key) SELECT ${keyExpression} WHERE (SELECT applying FROM ${prefix}replica_state WHERE id=1)=0 AND (${condition});`;
}

/** Trusted owner SELECT returns a column named key. Enqueue all affected keys in the business transaction. */
export function replicaMarkRowsSql(selectKeys: string, namespace?: string): string {
  if (namespace !== undefined && !/^[a-z][a-z0-9_]{0,40}$/.test(namespace)) throw new Error('INVALID_REPLICA_NAMESPACE');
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
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw syncError('invalid', '同步保留内容无效，原数据已保留', { sync_key: key });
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
export function retainLocalReplicaSnapshot(db:{prepare(sql:string):{run(...parameters:string[]):unknown}},key:string,value:unknown,authorize:()=>void,protection?:import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncLocalProtection):void {
  authorize();if(typeof key!=='string'||!key||key.length>500||value===null)throw syncError('invalid','本机删除保留内容无效');
  // No byte cap of the platform's own: the preimage stays on this device and is never uploaded as it is. Only what the runtime cannot hold
  // (a string past V8's length, a value past SQLite's) refuses it, as the same `limit` error, and the deletion's transaction rolls back.
  const serial=replicaSerialization(authorize,protection);
  try {
    db.prepare("INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,'local_delete',?,?)").run(key,serial.write(value,key,'recovery_local'),serial.write(null,key,'recovery_remote'));
  } catch (error) {
    if(error instanceof RangeError||sqliteErrorName(error)==='SQLITE_TOOBIG')throw syncError('limit','本机删除保留内容超过上限，原件已保留');
    throw error;
  }
  authorize();
}

export function replicaTransaction<T>(db: ReplicaDatabase, run: () => T): T {
  db.exec('SAVEPOINT replica_write');
  try { const result=run(); db.exec('RELEASE replica_write'); return result; }
  catch(error) { rollbackPreservingError(error, () => db.exec('ROLLBACK TO replica_write; RELEASE replica_write')); throw error; }
}

/** `own`: a key only this device writes (`ownedLocally`) arrived from elsewhere; it moves head and cursor and nothing else. */
export type ReplicaReceiveDisposition = 'ignore' | 'cursor' | 'acknowledge' | 'own' | 'conflict' | 'apply';
export interface SqliteReplica extends SyncReplicaAdapter {
  /** The settled revision of one key, independent of the collection cursor. */
  headRevision(key:string):number;
  /** Read-only observation for asynchronous Host preparation; receive always decides again in its transaction. */
  inspectReceive(event: SyncEvent, options?: {retry?: boolean}): ReplicaReceiveDisposition;
  /** Whether restoring the current cloud value needs owner lifecycle admission. */
  inspectRejectedUpload(key:string,operationId:string,current:SyncEvent|null):boolean;
  /** Reconcile a denied frozen write against a verified current head without advancing the shared cursor. */
  reconcileRejectedUpload(key:string,operationId:string,current:SyncEvent|null):boolean;
  /** Freeze a held local operation for policy inspection only. Ordinary uploads still exclude conflicts. */
  nextConflictedUpload(excludeKeys:readonly string[]):SyncMutation|null;
}
function receiveDecision(db: ReplicaDatabase, serial: ReturnType<typeof replicaSerialization>, event: SyncEvent, options?: {retry?: boolean}, mergesConcurrent=false, ownedLocally?: (key:string)=>boolean): {kind: ReplicaReceiveDisposition; through?: number} {
  if(!Number.isSafeInteger(event.revision)||event.revision<1||typeof event.key!=='string')throw new Error('SYNC_INVALID_EVENT');
  const cursor=Number(db.prepare('SELECT cursor FROM replica_state WHERE id=1').get()!.cursor);
  const head=Number(db.prepare('SELECT revision FROM replica_heads WHERE key=?').get(event.key)?.revision??0);
  if(event.revision<=cursor&&(!options?.retry||event.revision<=head))return {kind:'ignore'};
  if(event.revision<=head)return {kind:'cursor'};
  const out=db.prepare('SELECT through_seq,operation FROM replica_outbox WHERE key=?').get(event.key);
  const mutation=out ? serial.read(out.operation,event.key,'outbox') as SyncMutation : undefined;
  if(mutation&&mutation.operationId===event.operationId){
    if(canonical(mutation)!==canonical({operationId:event.operationId,key:event.key,base:event.base,value:event.value}))throw syncError('invalid','同步回执与待提交内容不一致',{sync_key:event.key});
    return {kind:'acknowledge',through:Number(out!.through_seq)};
  }
  if(ownedLocally?.(event.key))return {kind:'own'};
  if(db.prepare('SELECT 1 FROM replica_conflicts WHERE key=? AND waiting=0').get(event.key))return {kind:'conflict'};
  // A local change not yet sent meets another device's copy. An owner whose merge loses neither side takes it (its own refusal is still a
  // conflict) and the local change goes out afterwards as the merged copy; with a copy of ours in flight, or any other owner, it is a conflict.
  if(db.prepare('SELECT 1 FROM replica_changes WHERE key=?').get(event.key))return {kind:mergesConcurrent&&!out?'apply':'conflict'};
  return {kind:'apply'};
}

type ProjectMembership = (key:string, projectId:string, retained:()=>readonly SyncMutation[])=>boolean;
function projectChanges(db: ReplicaDatabase, projectId: string, authorize: () => void, belongs: ProjectMembership | undefined, serial: ReturnType<typeof replicaSerialization>): boolean {
  return replicaTransaction(db,()=>{
    authorize();
    if(typeof projectId!=='string'||!projectId||projectId.length>500)throw syncError('invalid','项目同步范围无效');
    if(!belongs)throw syncError('unsupported','此内容尚未提供项目变更判断，原件已保留');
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
      if(typeof result!=='boolean')throw syncError('invalid','项目同步范围判断无效');
      return result;
    });
    authorize();return changed;
  });
}

export function createSqliteReplica(db: ReplicaDatabase, owner: {
  authorize(): void;
  statusRevision?(): string | null;
  authorizeKey?(key:string,value?:unknown):void;
  maintain?():void;
  conflictState?: import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncConflictState;
  protection?: import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncLocalProtection;
  /** Only for personal-sync owners whose authorization covers the whole SQLite conflict journal. */
  wholeJournalConflictPages?: boolean;
  isConcurrentSingleton?(event:SyncEvent):boolean;
  canUpload?(key: string): boolean;
  locate?(key:string):string|null;
  /** Must resolve deleted/frozen keys too; owner chooses the business scope, Storage never guesses it. */
  belongsToProject?:ProjectMembership;
  read(key: string): unknown | null;
  apply(key: string, value: unknown | null): void;
  /** An explicit conflict choice or recovery restores the whole selected copy. Defaults to `apply` if it already takes that copy. */
  replace?(key: string, value: unknown | null): void;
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
}): SqliteReplica {
  const serial=replicaSerialization(()=>owner.authorize(),owner.protection);
  const comparison=(key:string,event:SyncEvent,local:unknown)=>{
    if(!owner.conflictState)throw syncError('unsupported','此资产未接入内容比较指纹，原内容已保留');
    const state=owner.conflictState(event,local,Number(db.prepare('SELECT MAX(seq) AS seq FROM replica_changes WHERE key=?').get(key)?.seq??0));
    if(typeof state!=='string'||!/^[a-f0-9]{64}$/.test(state))throw syncError('invalid','内容比较指纹无效');return state;
  };
  const head=(key:string)=>Number(db.prepare('SELECT revision FROM replica_heads WHERE key=?').get(key)?.revision??0);
  const cursor=()=>Number(db.prepare('SELECT cursor FROM replica_state WHERE id=1').get()!.cursor);
  const setHead=(event:SyncEvent)=>db.prepare('INSERT INTO replica_heads VALUES (?,?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision').run(event.key,event.revision);
  const apply=(event:Pick<SyncEvent,'key'|'value'>,replace=false)=>{
    owner.authorize();owner.authorizeKey?.(event.key,event.value);
    db.exec('UPDATE replica_state SET applying=1 WHERE id=1');
    (replace&&owner.replace?owner.replace:owner.apply)(event.key,event.value);
    db.exec('UPDATE replica_state SET applying=0 WHERE id=1');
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
  const conflict=(event:SyncEvent,reason:string,waiting=false)=>db.prepare('INSERT INTO replica_conflicts(key,event,reason,waiting) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET event=excluded.event,reason=excluded.reason,waiting=excluded.waiting').run(event.key,serial.write(readable(event),event.key,'conflict'),
    !waiting && event.base===0 && event.value!==null && owner.isConcurrentSingleton?.(event) ? 'sync.singleton-created' : reason,waiting?1:0);
  const read=(key:string,load:()=>unknown=()=>owner.read(key))=>{
    try{authorizeReplicaValue(owner,key);const value=load();authorizeReplicaValue(owner,key,value);return value;}catch(error){owner.authorize();
      const kind=error&&typeof error==='object'?(('kind' in error?error.kind:undefined)??('code' in error&&typeof error.code==='string'?platformErrorKind(error.code):undefined)):undefined;
      const reason=kind==='too_large'?'limit':kind==='forbidden'?'scope':kind&&kind!=='invalid'?'busy':'invalid';
      throw syncError(reason,replicaFailureMessage(error),{sync_key:key});}
  };
  const owned=owner.ownedLocally?(key:string)=>{const result=owner.ownedLocally!(key);if(typeof result!=='boolean')throw syncError('invalid','本机专属判断无效');return result;}:undefined;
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
  const settleDeletion=(key:string,value:unknown)=>{if(value===null)writeReplicaExtras(db,key,undefined);};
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
      throw syncError('conflict','云端项目版本已回退，原件已保留');
    if(current&&observed?.revision===current.revision&&canonical(observed)!==canonical(current))
      throw syncError('invalid','云端项目版本与此前收到的内容不一致，原件已保留',{sync_key:key});
    const through=Number(row.through_seq);
    const accepted=current?.operationId===operationId;
    if(accepted&&canonical(frozen)!==canonical({key,operationId,base:current.base,value:current.value}))
      throw syncError('invalid','同步回执与待提交内容不一致',{sync_key:key});
    const newer=!!db.prepare('SELECT 1 FROM replica_changes WHERE key=? AND seq>? LIMIT 1').get(key,through);
    return {through, accepted, newer};
  };
  const next=(options:Parameters<SyncReplicaAdapter['next']>[0],conflicted=false)=>replicaTransaction(db,()=>{
    owner.authorize();
    const eligible=(row:Record<string,SQLOutputValue>)=>!options?.excludeKeys?.includes(String(row.key))&&owner.canUpload?.(String(row.key))!==false;
    const eligibleForConflictState=`key ${conflicted?'IN':'NOT IN'} (SELECT key FROM replica_conflicts)`;
    const frozen=db.prepare(`SELECT key,operation FROM replica_outbox WHERE ${eligibleForConflictState} ORDER BY through_seq`).all().find(row=>eligible(row)&&(!options?.deletionsOnly||(serial.read(row.operation,String(row.key),'outbox') as SyncMutation).value===null));
    if(frozen){const mutation=serial.read(frozen.operation,String(frozen.key),'outbox') as SyncMutation;read(mutation.key,()=>mutation.value);return mutation;}
    const row=db.prepare(`SELECT key,MAX(seq) AS seq FROM replica_changes WHERE ${eligibleForConflictState} AND key NOT IN (SELECT key FROM replica_outbox) GROUP BY key ORDER BY MIN(seq)`).all().find(row=>eligible(row)&&(!options?.deletionsOnly||read(String(row.key))===null));
    if(!row)return null;
    const key=String(row.key),seq=Number(row.seq);
    const device=String(db.prepare('SELECT device FROM replica_state WHERE id=1').get()!.device);
    const operation:SyncMutation={operationId:`${device}:${seq}`,key,base:head(key),value:read(key)};
    owner.authorize();
    db.prepare('INSERT INTO replica_outbox VALUES (?,?,?)').run(key,seq,serial.write(operation,key,'outbox'));
    return operation;
  });
  const adapter: SqliteReplica & Required<Pick<SyncReplicaAdapter, "discardUnsubmitted">> = {
    ...replicaRecovery(db,owner,head,(key,value)=>apply({key,value},true),run=>replicaTransaction(db,run),key=>queueReplicaChange(db,key),comparison,serial),
    cursor,
    headRevision(key){owner.authorize();return head(key);},
    inspectCurrent: key => read(key),
    authorizeKey(key,value){owner.authorize();if(!owner.authorizeKey)throw syncError('unsupported','复制主人尚未提供独立标识授权');owner.authorizeKey(key,value);owner.authorize();},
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
      if(attempt.newer){adapter.discardUnsubmitted(key,operationId);return false;}
      const local=read(key),value=current?.value??null;
      if(canonical(local)!==canonical(value)){
        db.prepare('INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,?,?,?)')
          .run(key,'remote',serial.write(local,key,'recovery_local'),serial.write(current,key,'recovery_remote'));
        apply({key,value},true);
      }
      db.prepare('DELETE FROM replica_changes WHERE key=? AND seq<=?').run(key,attempt.through);
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);
      db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(key);
      settleDeletion(key,value);
      if(current)setHead(current);
      owner.authorize();return true;
    });},
    acknowledge(key,operationId,revision){replicaTransaction(db,()=>{
      authorizeReplicaValue(owner,key);if(!Number.isSafeInteger(revision)||revision<1)throw syncError('invalid','同步回执版本无效');
      const out=db.prepare('SELECT through_seq,operation FROM replica_outbox WHERE key=?').get(key);
      if(!out){if(head(key)>=revision)return;throw syncError('conflict','同步回执已不属于当前待提交内容');}
      const mutation=serial.read(out.operation,key,'outbox') as SyncMutation;authorizeReplicaValue(owner,key,mutation.value);
      if(mutation.operationId!==operationId||mutation.key!==key||revision<=mutation.base)throw syncError('invalid','同步回执与待提交内容不一致');
      db.prepare('DELETE FROM replica_changes WHERE key=? AND seq<=?').run(key,Number(out.through_seq));
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);settleReassert(key,Number(out.through_seq));settleDeletion(key,mutation.value);
      db.prepare('INSERT INTO replica_heads VALUES (?,?) ON CONFLICT(key) DO UPDATE SET revision=MAX(revision,excluded.revision)').run(key,revision);owner.authorize();
    });},
    discardUnsubmitted(key,operationId){replicaTransaction(db,()=>{
      authorizeReplicaValue(owner,key);
      const row=db.prepare('SELECT operation FROM replica_outbox WHERE key=?').get(key);
      if(!row)return;
      const frozen=serial.read(row.operation,key,'outbox') as SyncMutation;
      if(frozen.key!==key||frozen.operationId!==operationId)return;
      authorizeReplicaValue(owner,key,frozen.value);
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);
      owner.authorize();
    });},
    next:options=>next(options),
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
        conflict(event,'两台设备修改了同一项，双方内容均已保留');
      } else {
        try { replicaTransaction(db,()=>{apply(event);setHead(event);db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(event.key);}); }
        catch(error) { owner.authorize(); conflict(event,replicaFailureMessage(error),missingDependency(error)); }
      }
      owner.authorize();
      db.prepare('UPDATE replica_state SET cursor=MAX(cursor,?) WHERE id=1').run(event.revision);
    }); },
    counts() {
      const pendingRows = db.prepare('SELECT key FROM replica_changes UNION SELECT key FROM replica_outbox').all();
      const pending = owner.canUpload
        ? pendingRows.filter(row => owner.canUpload!(String(row.key)) !== false).length
        : pendingRows.length;
      const conflicts = Number(db.prepare('SELECT COUNT(*) AS n FROM replica_conflicts').get()!.n);
      return { pending, conflicts };
    },
    conflicts() {
      owner.authorize();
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
    },
    retryWaiting(){replicaTransaction(db,()=>{
      owner.authorize();
      for(const row of db.prepare('SELECT key,event FROM replica_conflicts WHERE waiting=1 ORDER BY key').all()){
        const event=serial.read(row.event,String(row.key),'conflict') as SyncEvent;
        if(!replicaKeyVisible(owner,event.key,event.value))continue;
        const sending=!!db.prepare('SELECT 1 FROM replica_outbox WHERE key=?').get(event.key);
        if(sending||(!owner.mergesConcurrent&&db.prepare('SELECT 1 FROM replica_changes WHERE key=?').get(event.key))){
          conflict(event,'两台设备修改了同一项，双方内容均已保留');continue;
        }
        try{replicaTransaction(db,()=>{apply(event);setHead(event);db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(event.key);owner.authorize();});}
        catch(error){owner.authorize();conflict(event,replicaFailureMessage(error),missingDependency(error));}
      }
      owner.authorize();
    });},
    resolve(key,choice,expectedRevision,expectedState){replicaTransaction(db,()=>{
      owner.authorize();
      const row=db.prepare('SELECT key,event,waiting FROM replica_conflicts WHERE key=?').get(key);
      if(!row)throw new Error('SYNC_CONFLICT_MISSING');
      if(row.waiting)throw new Error('关联资产尚未到达，请稍后重试同步');
      const event=serial.read(row.event,String(row.key),'conflict') as SyncEvent;authorizeReplicaValue(owner,key,event.value);
      if(expectedRevision!==undefined&&event.revision!==expectedRevision)throw syncError('conflict','冲突版本已变化，请重新查看');
      if(expectedState!==undefined&&comparison(key,event,read(key))!==expectedState)throw syncError('conflict','比较内容已变化，请重新查看');
      if(choice!=='local'&&choice!=='remote')throw new Error('SYNC_INVALID_CHOICE');
      db.prepare('INSERT INTO replica_resolutions(key,choice,local_json,remote_json) VALUES (?,?,?,?)').run(key,choice,serial.write(read(key),key,'recovery_local'),serial.write(event,key,'recovery_remote'));
      if(choice==='remote')apply(event,true);
      db.prepare('DELETE FROM replica_changes WHERE key=?').run(key);
      db.prepare('DELETE FROM replica_outbox WHERE key=?').run(key);
      db.prepare('DELETE FROM replica_conflicts WHERE key=?').run(key);
      setHead(event);
      if(choice==='local')db.prepare('INSERT INTO replica_changes(key) VALUES (?)').run(key);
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

/** JSON parser diagnostics may quote source text; never persist it as a sync failure reason. */
function replicaFailureMessage(error:unknown):string {
  return error instanceof SyntaxError?'同步内容格式无效，原内容已保留':error instanceof Error?error.message:'无法应用同步内容';
}

/** SQL fragment for owner triggers; the technical table remains owned here. */
export function replicaApplyingSql():string {return "(SELECT applying FROM replica_state WHERE id=1)";}
