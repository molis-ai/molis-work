import { rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type {SyncEvent,SyncLocalProtection} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createSyncBodySerialization } from '@molis-ai/molis-work-sync-journal';
import {withSyncDatabase} from './database.js';
import {ActionError,platformErrorKind} from '@molis-ai/molis-work-contracts/platform/actions';
import {pinSyncProtection} from './local-protection.js';

export interface SyncItemFailure {key:string;direction:'upload'|'download';reason:string;revision:number;automatic:boolean}
/** Settings needs metadata only, grouped by the exact selected, available identities. */
export function readSyncFailures(connection:import('node:sqlite').DatabaseSync,namespaces:readonly string[]){
  const groups=new Map<string,SyncItemFailure[]>();
  if(!namespaces.length)return groups;
  const rows=connection.prepare(`SELECT namespace,key,direction,reason,revision,automatic FROM sync_failures
    WHERE namespace IN (SELECT value FROM json_each(?)) ORDER BY namespace,key,direction`).iterate(JSON.stringify(namespaces));
  for(const row of rows){
    const namespace=String(row.namespace);
    let items=groups.get(namespace);
    if(!items){
      items=[];
      groups.set(namespace,items);
    }
    items.push({key:String(row.key),direction:row.direction as SyncItemFailure['direction'],reason:String(row.reason),
      revision:Number(row.revision),automatic:row.automatic===1});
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
    summary:(namespace:string)=>db(c=>{
      const rows=c.prepare('SELECT reason,(SELECT COUNT(*) FROM sync_failures WHERE namespace=?1) AS total FROM sync_failures WHERE namespace=?1 ORDER BY key,direction LIMIT 3').all(namespace);
      return {count:Number(rows[0]?.total??0),reasons:rows.map(row=>String(row.reason))};
    }),
    deferred:(namespace:string,dependencyChanged=false):SyncEvent[]=>{pin(namespace);return db(c=>c.prepare("SELECT key,event FROM sync_failures WHERE namespace=? AND direction='download' AND automatic=1 AND (? OR next_retry_at<=?) ORDER BY revision LIMIT 20").all(namespace,dependencyChanged?1:0,Date.now()).map(row=>serialization.read(row.event,binding(namespace,String(row.key)),'deferred_event') as SyncEvent));},
    save(namespace:string,key:string,direction:'upload'|'download',error:unknown,event?:SyncEvent,automatic=false){pin(namespace);db(c=>{
      c.exec('BEGIN IMMEDIATE');try{
        const reason=protection?'同步资产暂时不可用，原内容已保留':error instanceof SyntaxError?'同步内容格式无效，原内容已保留':error instanceof Error?error.message.slice(0,1000):'同步资产校验失败';
        const revision=event?.revision??0;
        const delaysRetry=automatic&&!(error instanceof ActionError&&error.details?.sync_resume===true);
        const previous=delaysRetry?c.prepare('SELECT attempts FROM sync_failures WHERE namespace=? AND key=? AND direction=? AND revision=? AND automatic=1').get(namespace,key,direction,revision):undefined;
        const attempts=delaysRetry?Math.min(Number(previous?.attempts??0)+1,RETRY_DELAYS.length):0;
        const next=attempts?Date.now()+RETRY_DELAYS[attempts-1]!:0;
        c.prepare('INSERT INTO sync_failures(namespace,key,direction,event,reason,revision,automatic,attempts,next_retry_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(namespace,key,direction) DO UPDATE SET event=excluded.event,reason=excluded.reason,revision=excluded.revision,automatic=excluded.automatic,attempts=excluded.attempts,next_retry_at=excluded.next_retry_at WHERE excluded.revision>=sync_failures.revision').run(namespace,key,direction,event?serialization.write(event,binding(namespace,key),'deferred_event'):null,reason,revision,automatic?1:0,attempts,next);
        if(event)advance(c,namespace,event.revision);authorize();c.exec('COMMIT');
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
