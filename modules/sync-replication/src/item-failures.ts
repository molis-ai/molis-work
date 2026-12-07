import { rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type {SyncEvent,SyncLocalProtection} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {createSyncBodySerialization} from '@molis-ai/molis-work-storage';
import {withSyncDatabase} from './database.js';
import {platformErrorKind} from '@molis-ai/molis-work-contracts/platform/actions';
import {pinSyncProtection} from './local-protection.js';
import {isSyncItemTooLarge,SYNC_ITEM_LIMIT_BYTES} from './sync-errors.js';

export interface SyncItemFailure {key:string;direction:'upload'|'download';reason:string;revision:number;automatic:boolean;held?:boolean;payload?:{sizeBytes:number;limitBytes:number}}
/** Settings needs metadata only, grouped by the exact selected, available identities. */
export function readSyncFailures(connection:import('node:sqlite').DatabaseSync,namespaces:readonly string[]){
  const groups=new Map<string,SyncItemFailure[]>();
  if(!namespaces.length)return groups;
  const rows=connection.prepare(`SELECT namespace,key,direction,reason,payload_bytes,revision,automatic,attempts FROM sync_failures
    WHERE namespace IN (SELECT value FROM json_each(?)) ORDER BY namespace,key,direction`).iterate(JSON.stringify(namespaces));
  for(const row of rows){
    const namespace=String(row.namespace);
    let items=groups.get(namespace);
    if(!items){
      items=[];
      groups.set(namespace,items);
    }
    items.push({key:String(row.key),direction:row.direction as SyncItemFailure['direction'],reason:String(row.reason),
      revision:Number(row.revision),automatic:row.automatic===1,
      ...(row.automatic===1 && row.attempts===0 ? { held: true } : {}),
      ...(typeof row.payload_bytes==='number'?{payload:{sizeBytes:row.payload_bytes,limitBytes:SYNC_ITEM_LIMIT_BYTES}}:{})});
  }
  return groups;
}
const RETRY_DELAYS=[15_000,60_000,300_000,1_800_000] as const;
export function syncItemFailures(home:string,authorize:()=>void,protection?:SyncLocalProtection) {
  const serialization=createSyncBodySerialization(authorize,protection),binding=(namespace:string,key:string)=>JSON.stringify([namespace,key]);
  const pin=(namespace:string)=>pinSyncProtection(home,namespace,authorize,protection);
  const db=<T>(run:(connection:import('node:sqlite').DatabaseSync)=>T)=>{authorize();return withSyncDatabase(home,run);};
  const advance=(connection:import('node:sqlite').DatabaseSync,namespace:string,revision:number)=>connection.prepare('INSERT INTO sync_stream_cursors VALUES (?,?) ON CONFLICT(namespace) DO UPDATE SET cursor=MAX(cursor,excluded.cursor)').run(namespace,revision);
  return {
    cursor:(namespace:string)=>db(c=>Number(c.prepare('SELECT cursor FROM sync_stream_cursors WHERE namespace=?').get(namespace)?.cursor??0)),
    keys:(namespace:string)=>db(c=>c.prepare('SELECT DISTINCT key FROM sync_failures WHERE namespace=?').all(namespace).map(row=>String(row.key))),
    deferredSummary:(namespace:string)=>db(c=>{
      const rows=c.prepare('SELECT reason,(SELECT COUNT(*) FROM sync_failures WHERE namespace=?1 AND automatic=1 AND attempts>0) AS total FROM sync_failures WHERE namespace=?1 AND automatic=1 AND attempts>0 ORDER BY key,direction LIMIT 3').all(namespace);
      return {count:Number(rows[0]?.total??0),reasons:rows.map(row=>String(row.reason))};
    }),
    // Held downloads are automatic with zero attempts: no transfer has failed. Skip them
    // before paging so a dormant project cannot starve an enabled project's retries.
    deferred(namespace: string, dependencyChanged = false, hold?: (key: string) => unknown) {
      pin(namespace);
      return db(c => {
        const events: SyncEvent[] = [];
        const rows = c.prepare(`SELECT key,attempts FROM sync_failures WHERE namespace=? AND direction='download'
          AND automatic=1 AND (? OR next_retry_at<=?) ORDER BY revision`).iterate(namespace, dependencyChanged ? 1 : 0, Date.now());
        const read = c.prepare("SELECT event FROM sync_failures WHERE namespace=? AND key=? AND direction='download'");
        for (const row of rows) {
          const key = String(row.key);
          if (row.attempts === 0 && hold?.(key)) continue;
          if (events.length === 20) return { events, more: true };
          events.push(serialization.read(read.get(namespace, key)!.event, binding(namespace, key), 'deferred_event') as SyncEvent);
        }
        return { events, more: false };
      });
    },
    attempted:(namespace:string,key:string,operation:string)=>db(c=>
      !!c.prepare('SELECT 1 FROM sync_write_attempts WHERE namespace=? AND key=? AND operation=?').get(namespace,key,operation)),
    recordAttempt:(namespace:string,key:string,operation:string)=>db(c=>
      Number(c.prepare('INSERT OR IGNORE INTO sync_write_attempts VALUES (?,?,?)').run(namespace,key,operation).changes)>0),
    forgetAttempt:(namespace:string,key:string,operation:string)=>db(c=>
      c.prepare('DELETE FROM sync_write_attempts WHERE namespace=? AND key=? AND operation=?').run(namespace,key,operation)),
    recoverableUpload:(namespace:string,key:string)=>db(c=>{
      const row=c.prepare("SELECT recovery_operation FROM sync_failures WHERE namespace=? AND key=? AND direction='upload'").get(namespace,key);
      return typeof row?.recovery_operation==='string'?row.recovery_operation:null;
    }),
    save(namespace:string,key:string,direction:'upload'|'download',error:unknown,event?:SyncEvent,automatic:boolean|'held'=false,recoveryOperation?:string){pin(namespace);return db(c=>{
      c.exec('BEGIN IMMEDIATE');try{
        const reason=protection?'同步资产暂时不可用，原内容已保留':error instanceof SyntaxError?'同步内容格式无效，原内容已保留':error instanceof Error?error.message.slice(0,1000):'同步资产校验失败';
        const size=isSyncItemTooLarge(error)?error.details?.sizeBytes:undefined;
        const payloadBytes=Number.isSafeInteger(size)&&Number(size)>=0?Number(size):null;
        const revision=event?.revision??0;
        const previous=c.prepare('SELECT revision,automatic,attempts FROM sync_failures WHERE namespace=? AND key=? AND direction=?').get(namespace,key,direction);
        const priorAttempts=previous?.revision===revision&&previous.automatic===1?Number(previous.attempts):0;
        const attempts=automatic===true?Math.min(priorAttempts+1,RETRY_DELAYS.length):0;
        const next=attempts?Date.now()+RETRY_DELAYS[attempts-1]!:0;
        c.prepare('INSERT INTO sync_failures(namespace,key,direction,event,reason,payload_bytes,recovery_operation,revision,automatic,attempts,next_retry_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(namespace,key,direction) DO UPDATE SET event=excluded.event,reason=excluded.reason,payload_bytes=excluded.payload_bytes,recovery_operation=excluded.recovery_operation,revision=excluded.revision,automatic=excluded.automatic,attempts=excluded.attempts,next_retry_at=excluded.next_retry_at WHERE excluded.revision>=sync_failures.revision').run(namespace,key,direction,event?serialization.write(event,binding(namespace,key),'deferred_event'):null,reason,payloadBytes,recoveryOperation??null,revision,automatic?1:0,attempts,next);
        if(event)advance(c,namespace,event.revision);authorize();c.exec('COMMIT');
        return !previous;
      }catch(error){rollbackPreservingError(error, () => c.exec('ROLLBACK'));throw error;}
    });},
    acknowledge(namespace:string,event:SyncEvent){db(c=>{
      c.exec('BEGIN IMMEDIATE');try{advance(c,namespace,event.revision);c.prepare("DELETE FROM sync_failures WHERE namespace=? AND key=? AND revision<=?").run(namespace,event.key,event.revision);authorize();c.exec('COMMIT');}catch(error){rollbackPreservingError(error, () => c.exec('ROLLBACK'));throw error;}
    });},
    event:(namespace:string,key:string)=>{pin(namespace);return db(c=>{const row=c.prepare("SELECT event FROM sync_failures WHERE namespace=? AND key=? AND direction='download'").get(namespace,key);return row?.event?serialization.read(row.event,binding(namespace,key),'deferred_event') as SyncEvent:null;});},
    clear:(namespace:string,key:string,direction:'upload'|'download')=>db(c=>c.prepare('DELETE FROM sync_failures WHERE namespace=? AND key=? AND direction=?').run(namespace,key,direction)),
  };
}
export function itemFailureKey(error:unknown):string|null {
  if(error&&typeof error==='object'&&'details' in error&&error.details&&typeof error.details==='object'&&'sync_key' in error.details&&typeof error.details.sync_key==='string')return error.details.sync_key;
  return null;
}
export function isPermanentItemFailure(error:unknown):boolean {
  if(error instanceof SyntaxError)return true;
  if(!error||typeof error!=='object')return false;
  const kind=('kind' in error?error.kind:undefined)??('code' in error&&typeof error.code==='string'?platformErrorKind(error.code):undefined);
  return ['invalid','forbidden','too_large'].includes(String(kind));
}
/** Only an owner's explicit availability refusal, not arbitrary transport/network failures. */
export function isTemporaryOwnerFailure(error:unknown):boolean {
 if(!error||typeof error!=='object')return false;
 const kind=('kind' in error?error.kind:undefined)??('code' in error&&typeof error.code==='string'?platformErrorKind(error.code):undefined);
 return kind==='unavailable';
}
