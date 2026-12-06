import type {SyncBlobReader,SyncBlobReference,SyncEvent} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type {SyncRegistration} from './index.js';
import {blobReference} from './blob-transfer.js';
import {syncError} from './sync-errors.js';

export async function decodeContent(
  registration:SyncRegistration,
  event:SyncEvent&{attachments?:SyncBlobReference[]},
  reader:{bytes(ref:SyncBlobReference):Promise<Uint8Array>;parts(ref:SyncBlobReference):Promise<AsyncIterable<Uint8Array>>},
){
  const declared=event.attachments??[];
  if(!Array.isArray(declared)||declared.length>2000)throw syncError('invalid','同步附件引用无效');
  const allowed=declared.map(blobReference);
  const checked=(input:SyncBlobReference)=>{
    const ref=blobReference(input);
    if(!allowed.some(a=>a.digest===ref.digest&&a.size===ref.size))throw syncError('scope','同步附件未声明');
    return ref;
  };
  const prepared:((authorize:()=>void)=>Promise<void>)[]=[];
  const read:SyncBlobReader=reference=>reader.bytes(checked(reference));
  let decoding=true;
  const assertDecoding=()=>{if(!decoding)throw syncError('scope','同步附件读取已结束');};
  read.stage=async(reference,install)=>{
    assertDecoding();
    const parts=await reader.parts(checked(reference));
    assertDecoding();
    prepared.push(authorize=>install(parts,authorize));
  };
  let value=event.value;
  try{
    if(!registration.content||event.value===null){
      if(allowed.length)throw syncError('unsupported','此同步集合尚未接入附件');
    }else value=await registration.content.decode(event.key,event.value,read);
  }catch(error){
    if(error instanceof SyntaxError)throw syncError('invalid','同步内容格式无效，原件已保留');
    throw error;
  }finally{decoding=false;}
  return {
    event:{operationId:event.operationId,key:event.key,base:event.base,revision:event.revision,value},
    async install(authorize:()=>void){
      for(const write of prepared){
        authorize();
        await write(authorize);
        authorize();
      }
    },
  };
}
