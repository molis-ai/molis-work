import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import type {SyncAuthority} from './index.js';
import {isTransportBackoff,BillingReadUnavailable,type syncTransportBackoff} from './transport-backoff.js';
import {syncQuotaError,syncResponseMessage} from './quota.js';
import {syncError,syncItemTooLarge} from './sync-errors.js';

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
export class RejectedChangeBatch extends Error {
  constructor(readonly responseCode:unknown,readonly status:number){super(syncResponseMessage(responseCode));}
}

export class TeamPolicyDenied extends RejectedChangeBatch {
  constructor(){super('TEAM_POLICY_DENIED',403);}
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
  const send=async(route:string,body?:string|Buffer,method=body===undefined?'GET':'POST',type='application/json',check=ports.assert,after?:number,partSignal?:AbortSignal,allowBillingFallback=false)=>{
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
          method,signal,redirect:'error',headers:{...(authority.team ? {[TEAM_ID_HEADER]:authority.team.id} : {}),Authorization:`Bearer ${token}`,...(body===undefined?{}:{'Content-Type':type}),...(after===undefined?{}:{'x-molis-sync-after':String(after)})},
          ...(body===undefined?{}:{body}),
        }),signal);
      }catch(error){
        check();
        partSignal?.throwIfAborted();
        if(cycleSignal?.aborted)throw ports.backoff.currentError();
        const backoffError=ports.backoff.offline(error);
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
    if (authority.team && (response.status === 403 || response.status === 409 || response.status === 503)) {
      const failure = await untilAborted(response.clone().json().catch(() => null), signal);
      check();
      const code = failure && typeof failure === 'object' && 'error' in failure ? failure.error : undefined;
      if (response.status === 403 && (code === 'TEAM_SEAT_REVOKED' || code === 'TEAM_MEMBERSHIP_REVOKED')) {
        await authority.team.revoke(code);
        throw new Error(code);
      }
      if ((response.status === 409 && code === 'TEAM_SYNC_READ_ONLY')
        || (response.status === 503 && code === 'TEAM_SEAT_UNCONFIRMED')) {
        authority.team.readOnly?.();
        throw new Error(code);
      }
    }
    try{
      await untilAborted(ports.backoff.check(response,()=>{
        signal.throwIfAborted();
        check();
      },allowBillingFallback),signal);
    }catch(error){
      if(isTransportBackoff(error))ports.onBackoff?.();
      throw error;
    }
    return {response,signal};
  };
  const requestJson=async<T>(route:string,body:string|undefined,method:string,check:()=>void,after?:number,isolateRejection=false,signalOverride?:AbortSignal,allowBillingFallback=false):Promise<T>=>{
    const {response,signal}=await send(route,body,method,'application/json',check,after,signalOverride,allowBillingFallback);
    const text=await untilAborted(response.text(),signal);
    check();
    if(text.length>4*1024*1024)throw new Error('SYNC_RESPONSE_TOO_LARGE');
    let result:Record<string,unknown>;
    try{
      const parsed:unknown=JSON.parse(text);
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw syncError('invalid','同步响应格式无效');
      result=parsed as Record<string,unknown>;
    }catch{throw syncError('invalid','同步响应格式无效');}
    if(!response.ok){
      if(method==='POST'&&(route==='/v1/changes'||route==='/v1/changes/check')&&ports.authority().team&&response.status===403&&result.error==='TEAM_POLICY_DENIED')throw new TeamPolicyDenied();
      if(isolateRejection && [400,409,413].includes(response.status))throw new RejectedChangeBatch(result.error,response.status);
      if(result.error==='SYNC_ITEM_PURGED'||result.error==='SYNC_ITEM_EXPIRED')throw syncError('invalid','云端内容已过保留期或永久删除，本机原件仍保留');
      if(result.error==='SYNC_BLOB_MISSING'||result.error==='SYNC_BLOB_CORRUPT')throw syncError('invalid',syncResponseMessage(result.error));
      if(result.error==='SYNC_QUOTA_EXCEEDED')throw syncQuotaError();
      if(result.error==='ITEM_TOO_LARGE'&&response.status===413)throw syncItemTooLarge();
      throw new Error(response.status===409?'同步版本已变化，请重试':response.status===401?'登录已失效，请重新登录':syncResponseMessage(result.error));
    }
    return result as T;
  };
  const binary=async(route:string,body:Buffer|undefined,check:()=>void,partSignal?:AbortSignal,target?:Uint8Array)=>{
    const {response,signal}=await send(route,body,body===undefined?'GET':'PUT','application/octet-stream',check,undefined,partSignal);
    if(!response.ok)throw syncError('invalid','同步附件传输失败');
    const limit=4*1024*1024;
    const reader=response.body?.getReader();
    if(!reader)return new Uint8Array();
    const chunks:Uint8Array[]=[];
    let length=0;
    try {
      if(Number(response.headers.get('content-length'))>limit)throw syncError('limit','同步附件分块过大');
      for(;;){
        const part=await untilAborted(reader.read(),signal);
        check();
        if(part.done)break;
        length+=part.value.byteLength;
        if(length>limit)throw syncError('limit','同步附件分块过大');
        if(target){
          if(length>target.byteLength)throw syncError('invalid','同步附件校验失败');
          target.set(part.value,length-part.value.byteLength);
        }else chunks.push(part.value);
      }
      if(target)return target.subarray(0,length);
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
  const postChanges=<T>(body:string,isolateRejection:boolean,check:()=>void,after?:number,signal?:AbortSignal)=>
    requestJson<T>('/v1/changes',body,'POST',check,after,isolateRejection,signal);
  const checkChangePolicy=(body:unknown,check:()=>void,signal?:AbortSignal)=>
    requestJson<{allowed:true}>('/v1/changes/check',JSON.stringify(body),'POST',check,undefined,true,signal);
  const optionalBillingRead=async(route:string)=>{
    try {
      return await requestJson(route,undefined,'GET',ports.assert,undefined,false,undefined,true);
    } catch(error) {
      if(error instanceof BillingReadUnavailable)return null;
      throw error;
    }
  };
  const round=async(includeQuota:boolean,allowBillingFallback:boolean)=>{
    if(includeQuota){
      const value=allowBillingFallback ? await optionalBillingRead('/v1/round') : await request('/v1/round');
      if(value!==null)return {value,includeQuota:true};
    }
    return {value:await request('/v1/round?quota=0'),includeQuota:false};
  };
  return {binary,request,postChanges,checkChangePolicy,round,quotaObservation:()=>optionalBillingRead('/v1/quota')};
}
