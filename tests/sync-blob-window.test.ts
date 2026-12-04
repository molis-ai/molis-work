import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {blobPartsDigest,blobTransfer,type BlobChannel} from '@molis-ai/molis-work-module-sync-replication/testing';

const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const chunk=4*1024*1024;

for(const direction of ['upload','download'] as const){
  for(const fail of [false,true])test(direction+(fail?' cancels in-flight siblings':' refills a slot before slow parts finish'),{timeout:4000},async t=>{
    const home=mkdtempSync(join(tmpdir(),'sync-window-'));
    t.after(()=>rmSync(home,{recursive:true,force:true}));
    ensureStorageSpace(home,personalStorageSpace('https://auth.example.test','work','alice'));
    const bytes=Buffer.alloc(20_000_000);
    const parts=Array.from({length:5},(_,part)=>bytes.subarray(part*chunk,(part+1)*chunk).fill(part));
    const checksums=parts.map(hash),ref={size:bytes.length,digest:hash(bytes)};
    const entered=parts.map(()=>Promise.withResolvers<void>()), release=parts.map(()=>Promise.withResolvers<void>());
    let active=0,peak=0,completed=0,aborted=0;
    const started:number[]=[];
    const channel:BlobChannel={assert(){},
      async json<T>(path:string,body?:unknown){
        if(path==='/v1/blobs/complete'){
          completed++;
          assert.equal((body as {partsDigest:string}).partsDigest,blobPartsDigest(ref.size,checksums));
          return {} as T;
        }
        return {...ref,ready:direction==='download',parts:direction==='upload'?[]:checksums.map((checksum,part)=>({part,checksum})).reverse()} as T;
      },
      async binary(route,body,signal){
        const part=Number(new URL(route,'https://sync.test').searchParams.get('part'));
        started.push(part);
        entered[part]!.resolve();
        active++;
        peak=Math.max(peak,active);
        const gate=release[part]!;
        const stop=()=>{aborted++;gate.reject(signal!.reason);};
        signal!.addEventListener('abort',stop,{once:true});
        try {
          await gate.promise;
          if(body)assert.equal(hash(body),checksums[part]);
          return parts[part]!;
        } finally {active--;signal!.removeEventListener('abort',stop);}
      }};
    const transfer=blobTransfer(home,channel);
    const result=direction==='upload'?transfer.upload('ns','op',{...ref,bytes}):transfer.download('ns',ref);
    await Promise.all(entered.slice(0,4).map(g=>g.promise));
    assert.deepEqual(started,[0,1,2,3]);
    if(fail){
      const failed=assert.rejects(result,/part refused/);
      release[1]!.reject(new Error('part refused'));
      await failed;
      assert.equal(aborted,3);
      assert.equal(started.length,4);
      assert.equal(completed,0);
    }else{
      release[2]!.resolve();
      await entered[4]!.promise;
      for(const i of [4,3,1,0])release[i]!.resolve();
      const restored=await result;
      if(restored)assert.equal(hash(restored),ref.digest);
      assert.equal(completed,Number(direction==='upload'));
    }
    assert.equal(active,0);
    assert.equal(peak,4);
  });
}

test('independent 1 MiB sources share four upload slots and reuse durable receipts',async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-json-uploads-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  ensureStorageSpace(home,personalStorageSpace('https://auth.example.test','work','alice'));
  const sources=Array.from({length:7},(_,i)=>{
    const bytes=Buffer.alloc(1024*1024,i);
    return {bytes,size:bytes.length,digest:hash(bytes)};
  });
  let active=0,peak=0,completed=0;
  const transfer=blobTransfer(home,{assert(){},async json<T>(path:string,input?:unknown){
    if(path==='/v1/blobs/complete'){completed++;return {} as T;}
    return {...input as object,ready:false,parts:[]} as T;
  },async binary(_route,body){
    peak=Math.max(peak,++active);
    await new Promise<void>(resolve=>setImmediate(resolve));
    active--;
    assert.equal(body!.length,1024*1024);
    return new Uint8Array();
  }});
  await transfer.uploadAll('ns','op',sources);
  await transfer.uploadAll('ns','op',sources);
  assert.equal(peak,4);
  assert.equal(completed,sources.length);
});
