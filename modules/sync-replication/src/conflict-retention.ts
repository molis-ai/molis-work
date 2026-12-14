import {createHash} from 'node:crypto';
import {setImmediate} from 'node:timers/promises';
import type {SyncConflictInspection} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type {SyncRegistration} from './index.js';
import {blobReference,blobTransfer,isBlobBudgetExhausted,type BlobChannel} from './blob-transfer.js';
import {pinSyncProtection} from './local-protection.js';
import {syncError} from './sync-errors.js';

/** Preserve the losing branch before the owner's original compare-and-swap resolves it. */
export async function retainConflict(options:{home:string;namespace:string;key:string;choice:'local'|'remote';revision?:number;state?:string;policyRevision:number;registration:SyncRegistration;channel:BlobChannel}):Promise<SyncConflictInspection>{
  const {home,namespace,key,choice,registration,channel}=options;
  channel.assert();
  if(choice!=='local'&&choice!=='remote')throw syncError('invalid','sync.conflict_choice_invalid');
  const inspection=registration.withReplica(replica=>{
    if(replica.conflicts().find(conflict=>conflict.key===key)?.waiting)throw syncError('conflict','sync.dependency_pending');
    if(!replica.inspectConflict)throw syncError('unsupported','sync.comparison_unsupported');
    return replica.inspectConflict(key);
  });
  if(!inspection)throw syncError('conflict','sync.conflict_changed');
  if(inspection.key!==key||!Number.isSafeInteger(inspection.revision)||inspection.revision<1||typeof inspection.state!=='string'||!inspection.state)throw syncError('invalid','sync.comparison_invalid');
  if(options.revision!==undefined&&options.revision!==inspection.revision)throw syncError('conflict','sync.conflict_version_changed');
  if(options.state!==undefined&&options.state!==inspection.state)throw syncError('conflict','sync.comparison_changed');
  if(choice==='local'){
    const receipt=await channel.json<{accepted:boolean;revision:number}>('/v1/history/pin',{namespace,key,revision:inspection.revision,policyRevision:options.policyRevision});
    channel.assert();
    if(receipt.accepted!==true||receipt.revision!==inspection.revision)throw syncError('invalid','sync.history_receipt_invalid');
  }else if(!inspection.local_unsendable){
    // An unsendable losing branch stays in this device's recovery copy only.
    pinSyncProtection(home,namespace,()=>channel.assert(),registration.protection);
    const encoded=registration.content&&inspection.local!==null?await (registration.content.encodeAsync?.(key,inspection.local) ?? registration.content.encode(key,inspection.local)):{value:inspection.local,blobs:[]};
    channel.assert();
    const operationId='conflict-'+createHash('sha256').update(JSON.stringify([namespace,key,inspection.revision,inspection.state,choice])).digest('hex');
    const attachments=encoded.blobs.map(blobReference);
    channel.onProgress?.({done:0,total:attachments.reduce((sum,attachment)=>sum+attachment.size,0)});
    let received=0,reported=0;
    const report=(done:number)=>{
      if(done<=reported)return;
      channel.onProgress?.({done:done-reported,total:0});
      reported=done;
    };
    const trackedChannel:BlobChannel={...channel,onProgress:({done})=>{
      received+=done;
      report(received);
    }};
    let transfer=blobTransfer(home,trackedChannel);
    for(const source of encoded.blobs){
      received=0;
      reported=0;
      try{
        await transfer.upload(namespace,operationId,source);
      }catch(error){
        if(!isBlobBudgetExhausted(error))throw error;
        await setImmediate();
        channel.assert();
        received=0;
        // A full window fits any single blob. Resume only this blob using its cloud receipt.
        transfer=blobTransfer(home,trackedChannel);
        await transfer.upload(namespace,operationId,source);
      }
      report(source.size);
    }
    try{
      const receipt=await channel.json<{accepted:boolean;revision:number}>('/v1/history/archive',{namespace,policyRevision:options.policyRevision,mutation:{operationId,key,base:inspection.revision,value:encoded.value},attachments});
      channel.assert();
      if(receipt.accepted!==true||!Number.isSafeInteger(receipt.revision)||receipt.revision<=inspection.revision)throw syncError('invalid','sync.history_receipt_invalid');
    }finally{transfer.forget(namespace,operationId);}
  }
  channel.assert();return inspection;
}
