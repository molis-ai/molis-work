import {transferSyncParts} from '@molis-ai/molis-work-plugin-sdk';
import {createHash} from 'node:crypto';
import {setImmediate} from 'node:timers/promises';
import {ActionError} from '@molis-ai/molis-work-contracts/platform/actions';
import type {SyncBlobReference,SyncBlobSource,SyncLocalProtection} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {withSyncDatabase} from './database.js';
import {syncError} from './sync-errors.js';
import {blobCache} from './blob-cache.js';
import {blobFiles} from './blob-files.js';

const CHUNK=4*1024*1024;
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
export function blobPartsDigest(size:number,checksums:readonly string[]):string {
  return createHash('sha256').update(`molis-blob-parts:v1\n${size}\n${checksums.join('\n')}\n`).digest('hex');
}

export function blobReference(input:unknown):SyncBlobReference {
  if(!input||typeof input!=='object'||!('digest' in input)||!('size' in input)||typeof input.digest!=='string'||!/^[a-f0-9]{64}$/.test(input.digest)||!Number.isSafeInteger(input.size)||Number(input.size)<1)throw syncError('invalid','同步附件引用无效');
  return {digest:input.digest,size:Number(input.size)};
}
interface Receipt extends SyncBlobReference {ready:boolean;parts:{part:number;checksum:string}[]}
export interface BlobChannel {
  assert():void;
  json<T>(route:string,body?:unknown,signal?:AbortSignal):Promise<T>;
  binary(route:string,body?:Uint8Array,signal?:AbortSignal,target?:Uint8Array):Promise<Uint8Array>;
  onProgress?(delta:{done:number;total:number;attachment?:string;part?:number;fresh?:boolean}):void;
  onUploadConfirmed?(operation:string,digest:string):void;
  waitForContinuation?():Promise<void>;
}

export function isBlobBudgetExhausted(error:unknown):boolean {
  return error instanceof ActionError && error.code==='sync_replication.sync_busy' && error.details?.sync_resume===true;
}

/** One cycle has a bounded request budget; D1 receipts and local parts survive a process restart. */
export function blobTransfer(home:string,channel:BlobChannel,budget:{remaining:number}={remaining:32}){
  const available:Buffer[]=[];
  const borrow=(size:number)=>{
    const index=available.findIndex(buffer=>buffer.byteLength>=size);
    return index===-1?Buffer.allocUnsafe(size):available.splice(index,1)[0]!;
  };
  const recycle=(buffer:Buffer)=>{available.push(buffer);};
  const exhausted=()=>syncError('busy','附件传输尚未完成，请继续同步',{sync_resume:true});
  const take=()=>{
    channel.assert();
    if(budget.remaining<=0)throw exhausted();
    budget.remaining--;
  };
  // Let already admitted requests finish. Only a real failure aborts their shared window.
  const transferWithinBudget:typeof transferSyncParts=async(count,transfer,parent)=>{
    let paused=false;
    await transferSyncParts(count,async(part,signal)=>{
      if(paused)return;
      try{await transfer(part,signal);}
      catch(error){
        if(!isBlobBudgetExhausted(error))throw error;
        paused=true;
      }
    },parent);
    if(paused)throw exhausted();
  };
  const db=<T>(run:(db:import('node:sqlite').DatabaseSync)=>T)=>{channel.assert();return withSyncDatabase(home,run);};
  const status=async(namespace:string,reference:SyncBlobReference,reserve:boolean,signal?:AbortSignal)=>{
    take();const receipt=reserve?await channel.json<Receipt>('/v1/blobs/reserve',{namespace,...reference},signal):await channel.json<Receipt>('/v1/blobs/status?'+new URLSearchParams({namespace,digest:reference.digest}),undefined,signal);signal?.throwIfAborted();channel.assert();
    if(receipt.digest!==reference.digest||receipt.size!==reference.size||typeof receipt.ready!=='boolean'||!Array.isArray(receipt.parts)||receipt.parts.length>Math.ceil(reference.size/CHUNK))throw syncError('invalid','同步附件响应无效');
    const seen=new Set<number>();for(const part of receipt.parts){if(!Number.isSafeInteger(part.part)||part.part<0||part.part>=Math.ceil(reference.size/CHUNK)||seen.has(part.part)||!/^[a-f0-9]{64}$/.test(part.checksum))throw syncError('invalid','同步附件响应无效');seen.add(part.part);}
    return receipt;
  };
  async function upload(namespace:string,operation:string,source:SyncBlobSource,parent?:AbortSignal){
    parent?.throwIfAborted();
    const reference=blobReference(source),count=Math.ceil(reference.size/CHUNK);
    const checksums:string[]=[];
    if(source.bytes){
      if(source.bytes.byteLength!==reference.size||hash(source.bytes)!==reference.digest)throw syncError('invalid','同步附件校验失败');
    }else{
      const whole=createHash('sha256'),buffer=borrow(Math.min(CHUNK,reference.size));
      try{
        for(let part=0;part<count;part++){
          const bytes=await readSourcePart(source,part,parent,buffer);
          whole.update(bytes);
          checksums[part]=hash(bytes);
        }
      }finally{recycle(buffer);}
      if(whole.digest('hex')!==reference.digest)throw syncError('invalid','同步附件校验失败');
    }
    if(db(connection=>connection.prepare('SELECT 1 FROM sync_blob_uploads WHERE namespace=? AND operation=? AND digest=?').get(namespace,operation,reference.digest)))return;
    const remember=()=>{
      const result=db(connection=>connection.prepare('INSERT OR IGNORE INTO sync_blob_uploads VALUES (?,?,?)').run(namespace,operation,reference.digest));
      if(Number(result.changes)>0)channel.onUploadConfirmed?.(operation,reference.digest);
    };
    const receipt=await status(namespace,reference,true,parent);if(receipt.ready){remember();return;}
    const attachment=JSON.stringify(['upload',namespace,operation,reference.digest]);
    channel.onProgress?.({attachment,done:0,total:reference.size});
    await transferWithinBudget(count,async (part,signal)=>{
      const existing=receipt.parts.find(p=>p.part===part);
      const length=Math.min(CHUNK,reference.size-part*CHUNK);
      if(existing){
        const checksum=checksums[part]??hash(await readSourcePart(source,part,signal));
        checksums[part]=checksum;
        if(existing.checksum!==checksum)throw syncError('conflict','同步附件分块冲突');
        channel.onProgress?.({attachment,part,done:length,total:0});
        return;
      }
      take();
      const buffer=source.bytes?undefined:borrow(length);
      let reusable=true;
      try{
        const bytes=await readSourcePart(source,part,signal,buffer),checksum=hash(bytes);
        if(checksums[part]!==undefined&&checksums[part]!==checksum)throw syncError('invalid','同步附件校验失败');
        checksums[part]=checksum;
        reusable=false;
        await channel.binary('/v1/blobs/chunk?'+new URLSearchParams({namespace,digest:reference.digest,part:String(part)}),bytes,signal);
        reusable=true;
        signal.throwIfAborted();channel.assert();
        channel.onProgress?.({attachment,part,fresh:true,done:length,total:0});
      }finally{if(buffer&&reusable)recycle(buffer);}
    },parent);
    take();await channel.json('/v1/blobs/complete',{namespace,digest:reference.digest,partsDigest:blobPartsDigest(reference.size,checksums)},parent);parent?.throwIfAborted();channel.assert();remember();
  }
  async function readSourcePart(source:SyncBlobSource,part:number,signal?:AbortSignal,buffer?:Buffer){
    channel.assert();signal?.throwIfAborted();
    const offset=part*CHUNK,length=Math.min(CHUNK,source.size-offset);
    if(source.bytes)return source.bytes.subarray(offset,offset+length);
    const bytes=buffer!.subarray(0,length);
    const read=await source.readPart(offset,bytes,signal);
    signal?.throwIfAborted();channel.assert();
    if(read!==length)throw syncError('invalid','同步附件校验失败');
    return bytes;
  }
  async function verifyDownload(namespace:string,input:SyncBlobReference,protection:SyncLocalProtection|undefined,operation:string|undefined,asBytes:boolean){
    const reference=blobReference(input);
    const cache=blobCache(home,namespace,()=>channel.assert(),protection),cachedParts=cache.parts(reference);
    const count=Math.ceil(reference.size/CHUNK);
    const expectedSize=(part:number)=>Math.min(CHUNK,reference.size-part*CHUNK);
    const corrupt=()=>syncError('invalid','同步暂存校验失败，原数据已保留');
    if(protection&&cachedParts.some(part=>!Number.isSafeInteger(part)||part<0||part>=count))throw corrupt();
    const cached=(part:number,target?:Uint8Array)=>{
      const saved=cache.read(reference,part,target);
      if(!saved)return null;
      if(saved.bytes.byteLength===expectedSize(part)&&hash(saved.bytes)===saved.checksum)return saved;
      if(protection)throw corrupt();
      return null;
    };
    const verify=()=>{
      const result=asBytes?Buffer.allocUnsafe(reference.size):null;
      const whole=createHash('sha256'),checksums:string[]=[];
      const buffer=protection?undefined:borrow(Math.min(CHUNK,reference.size));
      try{
        for(let part=0;part<count;part++){
          const saved=cached(part,buffer);
          if(!saved)return null;
          checksums.push(saved.checksum);
          whole.update(saved.bytes);
          result?.set(saved.bytes,part*CHUNK);
        }
      }finally{if(buffer)recycle(buffer);}
      channel.assert();
      if(whole.digest('hex')!==reference.digest)return null;
      return {bytes:result,async *parts(){
        const buffer=protection?undefined:borrow(Math.min(CHUNK,reference.size));
        try{
          for(const [part,checksum] of checksums.entries()){
            channel.assert();
            const saved=cached(part,buffer);
            if(saved?.checksum!==checksum)throw corrupt();
            yield saved.bytes;
          }
          channel.assert();
        }finally{if(buffer)recycle(buffer);}
      }};
    };
    if(cachedParts.length===count&&cachedParts.every((part,i)=>part===i)){
      const result=verify();
      if(result)return result;
    }
    const receipt=await status(namespace,reference,false);
    if(!receipt.ready||receipt.parts.length!==count)throw syncError('invalid','同步附件尚未就绪');
    const attachment=JSON.stringify(['download',namespace,operation,reference.digest]);
    channel.onProgress?.({attachment,done:0,total:reference.size});
    await transferWithinBudget(receipt.parts.length,async (part,signal)=>{
      const expected=receipt.parts.find(p=>p.part===part)!,size=expectedSize(part),buffer=borrow(size);
      let reusable=true;
      try{
        const saved=cached(part,buffer);
        if(saved?.checksum===expected.checksum){channel.onProgress?.({attachment,part,done:size,total:0});return;}
        take();
        reusable=false;
        const bytes=await channel.binary('/v1/blobs/chunk?'+new URLSearchParams({namespace,digest:reference.digest,part:String(part)}),undefined,signal,buffer.subarray(0,size));
        reusable=true;
        signal.throwIfAborted();channel.assert();
        if(bytes.byteLength!==size||hash(bytes)!==expected.checksum)throw syncError('invalid','同步附件校验失败');
        cache.write(reference,part,expected.checksum,bytes);
        channel.onProgress?.({attachment,part,fresh:true,done:size,total:0});
      }finally{if(reusable)recycle(buffer);}
    });
    const result=verify();
    if(!result)throw syncError('invalid','同步附件校验失败');
    return result;
  }
  return {
    release(namespace:string,references:SyncBlobReference[]){
      const files=blobFiles(home,namespace,()=>channel.assert());
      for(const reference of references){
        const ref=blobReference(reference);
        files.release(ref.digest);
        db(connection=>connection.prepare('DELETE FROM sync_blob_parts WHERE namespace=? AND digest=?').run(namespace,ref.digest));
      }
    },
    forget(namespace:string,operation:string){db(connection=>connection.prepare('DELETE FROM sync_blob_uploads WHERE namespace=? AND operation=?').run(namespace,operation));},
    upload,
    async uploadAll(namespace:string,operation:string,sources:SyncBlobSource[]){
      // Large files use all four slots internally. Independent single-part files share the window.
      if(sources.some(source=>source.size>CHUNK) || new Set(sources.map(s=>s.digest)).size!==sources.length){
        for(const source of sources)await upload(namespace,operation,source);
        return;
      }
      await transferWithinBudget(sources.length,(i,signal)=>upload(namespace,operation,sources[i]!,signal));
    },
    async download(namespace:string,input:SyncBlobReference,protection?:SyncLocalProtection,operation?:string):Promise<Uint8Array>{
      return (await verifyDownload(namespace,input,protection,operation,true)).bytes!;
    },
    reader(namespace:string,protection?:SyncLocalProtection,operation?:string){
      return {
        bytes:async(ref:SyncBlobReference)=>(await verifyDownload(namespace,ref,protection,operation,true)).bytes!,
        parts:async(ref:SyncBlobReference)=>(await verifyDownload(namespace,ref,protection,operation,false)).parts(),
      };
    },
  };
}

/** Explicit attachment operations use the same request window and stay in their original authorization scope. */
export async function runBlobBatches<T>(home:string,channel:BlobChannel,run:(transfer:ReturnType<typeof blobTransfer>)=>Promise<T>):Promise<T>{
  const progress=new Set<string>();
  let stalled=0;
  const tracked:BlobChannel={...channel,
    onProgress(delta){
      if(delta.fresh)progress.add(JSON.stringify([delta.attachment,delta.part]));
      channel.onProgress?.(delta);
    },
    onUploadConfirmed(operation,digest){
      progress.add(JSON.stringify([operation,digest]));
      channel.onUploadConfirmed?.(operation,digest);
    },
  };
  for(;;){
    channel.assert();
    const before=progress.size;
    try{return await run(blobTransfer(home,tracked));}
    catch(error){if(!isBlobBudgetExhausted(error))throw error;}
    stalled=progress.size===before?stalled+1:0;
    if(stalled>=2)throw syncError('unavailable','Sync continuation stalled');
    await (channel.waitForContinuation?.()??setImmediate());
  }
}
