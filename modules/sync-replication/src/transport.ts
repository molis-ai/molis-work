import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import type {SyncAuthority} from './index.js';
import {isTransportBackoff,type syncTransportBackoff} from './transport-backoff.js';
import {syncQuotaError,syncResponseCode,syncResponseDetails} from './quota.js';
import {syncError, syncResponseKeys} from './sync-errors.js';

/**
 * Stop waiting the moment the request is cancelled, whatever the injected `fetch` does with its signal: a device stop or
 * sign-out waits for the operation holding the sync lock, so a response that never comes must not hold that lock.
 */
function untilAborted<T>(pending:Promise<T>,signal:AbortSignal):Promise<T>{
  if(signal.aborted){
    pending.catch(()=>undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve,reject)=>{
    const stop=()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
    pending.finally(()=>signal.removeEventListener('abort',stop)).then(resolve,reject);
  });
}

// A rejected atomic batch has no committed members. Isolate its item-level error on retry.
export class RejectedChangeBatch extends Error {}
export class TeamPolicyDenied extends RejectedChangeBatch {
  constructor(){super('Team policy rejected the sync change');}
}

export function syncTransport(ports:{
  endpoint():string;
  fetch():typeof fetch;
  abort():AbortSignal;
  cycleAbort?():AbortSignal|undefined;
  onBackoff?():void;
  authority():SyncAuthority;
  assert():void;
  backoff:ReturnType<typeof syncTransportBackoff>;
  onWrite():()=>void;
}){
  let recovery:{authority:SyncAuthority;token:string;promise:Promise<string>}|undefined;
  const recover=(authority:SyncAuthority,token:string)=>{
    if(recovery?.authority===authority&&recovery.token===token)return recovery.promise;
    const promise=authority.accessToken(token).finally(()=>{
      if(recovery?.promise===promise)recovery=undefined;
    });
    recovery={authority,token,promise};
    return promise;
  };
  const send=async(route:string,body?:string|Buffer,method=body===undefined?'GET':'POST',type='application/json',check=ports.assert,after?:number,partSignal?:AbortSignal)=>{
    const canSend=()=>{
      check();
      if(ports.cycleAbort?.()?.aborted)throw ports.backoff.currentError();
      try{
        ports.backoff.assertReady();
      }catch(error){
        if(isTransportBackoff(error))ports.onBackoff?.();
        throw error;
      }
    };
    canSend();
    const authority=ports.authority();
    const timeout=type==='application/octet-stream'?45_000:15_000;
    const cycleSignal=ports.cycleAbort?.();
    const signals=[authority.signal,ports.abort(),AbortSignal.timeout(timeout)];
    if(cycleSignal)signals.push(cycleSignal);
    if(partSignal)signals.push(partSignal);
    const signal=AbortSignal.any(signals);
    const attempt=async(token:string)=>{
      signal.throwIfAborted();
      canSend();
      const finishWrite=method==='GET'||route==='/v1/changes/check'?undefined:ports.onWrite();
      try{
        return await untilAborted(ports.fetch()(new URL(route,ports.endpoint()),{
          method,signal,redirect:'error',headers:{Authorization:`Bearer ${token}`,...(authority.team?{[TEAM_ID_HEADER]:authority.team.id}:{}),...(body===undefined?{}:{'Content-Type':type}),...(after===undefined?{}:{'x-molis-sync-after':String(after)})},
          ...(body===undefined?{}:{body}),
        }),signal);
      }catch{
        check();
        partSignal?.throwIfAborted();
        if(cycleSignal?.aborted)throw ports.backoff.currentError();
        const backoffError=ports.backoff.offline();
        ports.onBackoff?.();
        throw backoffError;
      }finally{finishWrite?.();}
    };
    const token=await untilAborted(authority.accessToken(),signal);
    let response=await attempt(token);
    if(response.status===401){
      void response.body?.cancel().catch(()=>undefined);
      check();
      signal.throwIfAborted();
      response=await attempt(await untilAborted(recover(authority,token),signal));
    }
    check();
    try{
      await untilAborted(ports.backoff.check(response,()=>{
        signal.throwIfAborted();
        check();
      }, code => {
        if(response.status===503 && code==='TEAM_SEAT_UNCONFIRMED')authority.team?.readOnly?.();
      }),signal);
    }catch(error){
      if(isTransportBackoff(error))ports.onBackoff?.();
      throw error;
    }
    return {response,signal,team:authority.team};
  };
  const requestJson=async<T>(route:string,body:string|undefined,method:string,check:()=>void,after?:number,isolateRejection=false,signalOverride?:AbortSignal):Promise<T>=>{
    const {response,signal,team}=await send(route,body,method,'application/json',check,after,signalOverride);
    const text=await untilAborted(response.text(),signal);
    check();
    if(text.length>4*1024*1024)throw new ActionError('sync.response_too_large', 'Sync response exceeds the size limit', { kind: 'internal', text_key: 'common.error.internal' });
    let result:Record<string,unknown>;
    try{
      const parsed:unknown=JSON.parse(text);
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw syncError('invalid','sync.response_invalid');
      result=parsed as Record<string,unknown>;
    }catch{throw syncError('invalid','sync.response_invalid');}
    if(!response.ok){
      const details = syncResponseDetails(result.error, response.status);
      if(team && response.status===403 && (result.error==='TEAM_SEAT_REVOKED'||result.error==='TEAM_MEMBERSHIP_REVOKED')){
        await team.revoke(result.error);
        throw syncError('scope','sync.unavailable',details);
      }
      if(team && response.status===409 && result.error==='TEAM_SYNC_READ_ONLY'){
        team.readOnly?.();
        throw syncError('scope','sync.maintenance',details);
      }
      if(team&&method==='POST'&&(route==='/v1/changes'||route==='/v1/changes/check')&&response.status===403&&result.error==='TEAM_POLICY_DENIED')throw new TeamPolicyDenied();
      if(isolateRejection && [400,409,413].includes(response.status))throw new RejectedChangeBatch('Sync change batch rejected: ' + syncResponseCode(result.error));
      if(result.error==='SYNC_ITEM_PURGED'||result.error==='SYNC_ITEM_EXPIRED')throw syncError('invalid','sync.item_purged',details);
      if(result.error==='SYNC_BLOB_MISSING'||result.error==='SYNC_BLOB_CORRUPT')throw syncError('invalid',syncResponseCode(result.error),details);
      if(result.error==='SYNC_QUOTA_EXCEEDED')throw syncQuotaError(response.status);
      // One item above the server's single-item bound stays local and is parked, so the rest of the queue keeps syncing.
      if(result.error==='ITEM_TOO_LARGE')throw syncError('limit',syncResponseCode(result.error),details);
      const reason = syncResponseCode(result.error, response.status);
      throw new ActionError(reason, 'Sync request failed with HTTP ' + response.status, { kind: 'upstream', details, text_key: syncResponseKeys[reason] });
    }
    return result as T;
  };
  const binary=async(route:string,body:Buffer|undefined,check:()=>void,partSignal?:AbortSignal)=>{
    const {response,signal}=await send(route,body,body===undefined?'GET':'PUT','application/octet-stream',check,undefined,partSignal);
    if(!response.ok)throw syncError('invalid','sync.attachment_transfer_failed');
    const limit=4*1024*1024;
    const reader=response.body?.getReader();
    if(!reader)return new Uint8Array();
    const chunks:Uint8Array[]=[];
    let length=0;
    try {
      if(Number(response.headers.get('content-length'))>limit)throw syncError('limit','sync.attachment_part_too_large');
      for(;;){
        const part=await untilAborted(reader.read(),signal);
        check();
        if(part.done)break;
        length+=part.value.byteLength;
        if(length>limit)throw syncError('limit','sync.attachment_part_too_large');
        chunks.push(part.value);
      }
      return chunks.length===1?chunks[0]!:Buffer.concat(chunks,length);
    } catch(error) {
      void reader.cancel(error).catch(()=>undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
  };
  const request=<T=unknown>(route:string,body?:unknown,method=body===undefined?'GET':'POST',check=ports.assert,after?:number,signal?:AbortSignal)=>
    requestJson<T>(route,body===undefined?undefined:JSON.stringify(body),method,check,after,false,signal);
  const postChanges=<T>(body:string,isolateRejection:boolean,check:()=>void,after?:number)=>
    requestJson<T>('/v1/changes',body,'POST',check,after,isolateRejection);
  const checkChangePolicy=(body:unknown,check:()=>void)=>request<{allowed:true}>('/v1/changes/check',body,'POST',check);
  return {binary,request,postChanges,checkChangePolicy};
}
