import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import test,{type TestContext} from 'node:test';
import type {SyncBlobReference,SyncEvent,SyncMutation} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {PersonalSync} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {syncRoundResponse} from './fixtures/sync-round.js';

const partSize=4*1024*1024;
const fileSize=50_000_000;
const selection={plugin_id:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',publisher_id:'example',publisher_signature:'test',collection_id:'files',schema_version:1};
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');

function fixture(t:TestContext,direction:'upload'|'download'){
  const home=mkdtempSync(join(tmpdir(),'sync-batch-continuation-'));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(home,space);
  const authority=new AbortController();
  const policy={spaceId:space.spaceId,revision:1,selections:[selection]};
  const quota={limitBytes:200_000_000,usedBytes:0};
  const files=Array.from({length:3},(_,i)=>{
    const whole=createHash('sha256');
    const part=(n:number)=>Buffer.alloc(Math.min(partSize,fileSize-n*partSize),i+n);
    const checksums=Array.from({length:Math.ceil(fileSize/partSize)},(_,n)=>{
      const bytes=part(n);
      whole.update(bytes);
      return {part:n,checksum:hash(bytes)};
    });
    return {ref:{digest:whole.digest('hex'),size:fileSize},part,checksums,sent:new Set<number>(),ready:direction==='download'};
  });
  const mutations=files.map((_file,index)=>({key:String(index),operationId:'operation-'+index,base:0,value:index}));
  const pending=new Map(direction==='upload'?mutations.map(mutation=>[mutation.key,mutation]):[]);
  const events:(SyncEvent&{attachments?:SyncBlobReference[]})[]=direction==='download'?mutations.map((mutation,i)=>({...mutation,revision:i+1,attachments:[files[i]!.ref]})):[];
  if(direction==='download')events.push({key:'after',operationId:'after',base:0,revision:4,value:null});
  let cursor=0,rounds=0,chunkRequests=0;
  const requestedCursors:number[]=[];
  const received:string[]=[];
  const batches:number[]=[];
  const snapshots:ReturnType<PersonalSync['indicatorStatus']>[]=[];
  const append=(change:{mutation:SyncMutation;attachments:SyncBlobReference[]})=>{
    assert.ok(change.attachments.every(ref=>files.find(file=>file.ref.digest===ref.digest)?.ready));
    const revision=events.length+1;
    events.push({...change.mutation,attachments:change.attachments,revision});
    return {accepted:true,revision};
  };
  const client:PersonalSync=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:authority.signal,assertCurrent(){authority.signal.throwIfAborted();},async accessToken(){return 'test';}},
    registrations:[{selection,title:'Files',async refresh(){},async prepare(){},
      content:{
        encode(key,value){
          const file=files[Number(key)]!;
          const bytes=Buffer.concat(file.checksums.map(item=>file.part(item.part)));
          return {value,blobs:[{...file.ref,bytes}]};
        },
        async decode(_key,value,read){
          if(value!==null){
            const file=files[Number(value)]!;
            assert.equal((await read(file.ref)).byteLength,fileSize);
          }
          return value;
        },
      },
      withReplica:run=>run({
        cursor:()=>cursor,counts:()=>({pending:pending.size,conflicts:0}),conflicts:()=>[],resolve(){},
        next:options=>[...pending.values()].find(item=>!options?.excludeKeys?.includes(item.key))??null,
        acknowledge(key,operation){assert.equal(pending.get(key)?.operationId,operation);pending.delete(key);},
        receive(event){received.push(event.key);cursor=event.revision;},
      }),
    }],
    async fetch(input,init){
      const url=new URL(String(input)),path=url.pathname;
      if(path==='/v1/round'){
        if(++rounds>1)snapshots.push(client.indicatorStatus());
        batches.push(0);
        const response=syncRoundResponse(policy,events.at(-1)?.revision??0);
        return Response.json({...await response.json(),quota});
      }
      if(path==='/v1/quota')return Response.json(quota);
      if(path==='/v1/changes'){
        if(init?.method==='POST'){
          const body=JSON.parse(String(init.body));
          return Response.json(body.changes?{receipts:body.changes.map(append)}:append(body));
        }
        const after=Number(url.searchParams.get('after'));
        requestedCursors.push(after);
        return Response.json({events:events.filter(event=>event.revision>after),more:false});
      }
      batches[batches.length-1]!++;
      const body=typeof init?.body==='string'?JSON.parse(init.body):null;
      const file=files.find(item=>item.ref.digest===(body?.digest??url.searchParams.get('digest')))!;
      assert.ok(file, path);
      if(path==='/v1/blobs/reserve'||path==='/v1/blobs/status'){
        return Response.json({...file.ref,ready:file.ready,
          parts:direction==='download'?file.checksums:file.checksums.filter(item=>file.sent.has(item.part))});
      }
      if(path==='/v1/blobs/complete'){
        assert.equal(file.sent.size,file.checksums.length);
        file.ready=true;
        return Response.json({});
      }
      assert.equal(path,'/v1/blobs/chunk');
      chunkRequests++;
      const part=Number(url.searchParams.get('part'));
      if(init?.method==='PUT'){
        assert.equal(hash(init.body as Uint8Array),file.checksums[part]!.checksum);
        assert.equal(file.sent.has(part),false,'a confirmed chunk is reused across batches');
        file.sent.add(part);
        return new Response(null);
      }
      return new Response(new Uint8Array(file.part(part)));
    },
  });
  t.after(()=>{client.close();rmSync(home,{recursive:true,force:true});});
  return {client,batches,snapshots,received,requestedCursors,events,rounds:()=>rounds,chunkRequests:()=>chunkRequests};
}

for(const direction of ['upload','download'] as const)test(`SYNC-UX-02 three 50 MB files continue through the ${direction} budget`,{timeout:20000},async t=>{
  const f=fixture(t,direction);
  if(direction==='upload')await f.client.setDevice(true);
  await f.client.run();
  assert.ok(f.rounds()>1);
  assert.equal(f.batches[0],32);
  assert.ok(f.batches.every(count=>count<=32));
  assert.ok(f.snapshots.every(s=>s.running&&s.continuing&&!s.error&&!s.progress.complete));
  assert.equal(f.snapshots[0]!.transfer?.total,3*fileSize);
  assert.ok(f.snapshots[0]!.transfer!.done>0&&f.snapshots[0]!.transfer!.done<3*fileSize);
  assert.equal(f.chunkRequests(),3*Math.ceil(fileSize/partSize),'no chunk is sent or downloaded twice');
  assert.equal(f.client.status().progress.failures,0);
  assert.equal(f.client.status().progress.complete,true);
  if(direction==='upload')assert.equal(f.events.length,3);
  else{
    assert.deepEqual(f.requestedCursors,[0,2],'resume starts before the first unconsumed event');
    assert.deepEqual(f.received,['0','1','2','after']);
  }
});

test('SYNC-UX-02 stopping during the continuation wait cancels the next batch', {timeout:15000},async t=>{
  const f=fixture(t,'download');
  await f.client.setDevice(true);
  while(!f.client.indicatorStatus().continuing)await wait(10);
  assert.equal(f.rounds(),1);
  await f.client.setDevice(false);
  assert.equal(f.client.status().continuing,false);
  assert.equal(f.client.status().running,false);
  assert.equal(f.client.status().error,null);
  assert.equal(f.client.status().progress.failures,0);
  await wait(450);
  assert.equal(f.rounds(),1);
  assert.deepEqual(f.received,['0','1']);
});

test('SYNC-UX-02 repeated acknowledgements do not keep a stalled queue in its fast loop',{timeout:5000},async t=>{
  const home=mkdtempSync(join(tmpdir(),'sync-stalled-continuation-'));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(home,space);
  const policy={spaceId:space.spaceId,revision:1,selections:[selection]};
  const same={key:'retained',operationId:'frozen',base:0,value:'local original'};
  let rounds=0;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'test';}},
    registrations:[{selection,title:'Files',async refresh(){},async prepare(){},
      withReplica:run=>run({
        cursor:()=>0,next:()=>same,acknowledge(){},receive(){},resolve(){},
        counts:()=>({pending:1,conflicts:0}),conflicts:()=>[],
      }),
    }],
    async fetch(input,init){
      const path=new URL(String(input)).pathname;
      if(path==='/v1/round'){rounds++;return syncRoundResponse(policy,0);}
      if(path==='/v1/quota')return Response.json({limitBytes:100_000_000,usedBytes:0});
      if(init?.method==='POST')return Response.json({accepted:true,revision:1});
      return Response.json({events:[],more:false});
    },
  });
  t.after(()=>{client.close();rmSync(home,{recursive:true,force:true});});
  await client.run();
  const status=client.indicatorStatus();
  assert.equal(rounds,3,'the first confirmation counts once; two repeated rounds stop');
  assert.equal(status.running,false);
  assert.equal(status.continuing,false);
  assert.equal(status.continuationStalled,true);
  assert.equal(status.lastSuccess,null);
  assert.equal(status.progress.pending,1);
  assert.equal(status.progress.failures,0);
});
