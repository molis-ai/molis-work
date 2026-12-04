import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalSync, syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace, personalStorageSpace} from '@molis-ai/molis-work-storage';
import type {SyncMutation} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {syncTransport} from '../modules/sync-replication/dist/transport.js';
import {syncTransportBackoff} from '../modules/sync-replication/dist/transport-backoff.js';
import {syncRoundResponse} from './fixtures/sync-round.js';

const selection={plugin_id:'58428a6b-851a-40e2-93d3-8aae2772b3fd',publisher_id:'example',publisher_signature:'synthetic',collection_id:'notes',schema_version:1};
const item=(i:number,value:string)=>({namespace:syncNamespace(selection),policyRevision:1,attachments:[],mutation:{operationId:String(i),key:String(i),base:0,value}});

function setup(t:TestContext,values:string[], reject?:(items:SyncMutation[])=>Response|undefined){
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  const home=mkdtempSync(join(tmpdir(),'sync-batch-'));
  ensureStorageSpace(home,space);
  const pending=values.map((value,i)=>item(i,value).mutation);
  const posts:{count:number;bytes:number;after:string|null}[]=[];
  const settled:string[]=[];
  let revision=0;
  const client=new PersonalSync({spaceId:space.spaceId,home,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'test';}},
    registrations:[{selection,title:'Notes',async refresh(){},async prepare(){},withReplica:run=>run({
      cursor:()=>0,receive(){},counts:()=>({pending:pending.length,conflicts:0}),conflicts:()=>[],resolve(){},
      next:options=>pending.find(row=>!options?.excludeKeys?.includes(row.key))??null,
      acknowledge(key,id){assert.equal(id,key);settled.push(key);pending.splice(pending.findIndex(row=>row.key===key),1);},
    })}],fetch:async(input,init)=>{
      const path=new URL(String(input)).pathname;
      const headers=new Headers(init?.headers);
      assert.equal(headers.get('authorization'),'Bearer test');
      if(path==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},0);
      if(path==='/v1/quota')return Response.json({usedBytes:0,limitBytes:100000000});
      if(init?.method!=='POST')return Response.json({events:[],more:false});
      const body=String(init.body), wire=JSON.parse(body);
      const members=(wire.changes??[wire]).map((row:{mutation:SyncMutation})=>row.mutation);
      posts.push({count:members.length,bytes:Buffer.byteLength(body),after:headers.get('x-molis-sync-after')});
      const refused=reject?.(members);
      if(refused)return refused;
      const receipts=members.map(()=>({accepted:true,revision:++revision}));
      return Response.json(wire.changes?{receipts}:receipts[0]);
    }});
  t.after(()=>{client.close();rmSync(home,{recursive:true,force:true});});
  return {client,posts,settled};
}

test('a batch of 20 has no followup cursor and the final singleton requests it',async t=>{
  const f=setup(t,Array(21).fill('x'));
  await f.client.run();
  assert.equal(f.client.status().error,null);
  assert.deepEqual(f.posts.map(p=>[p.count,p.after]),[[20,null],[1,'0']]);
  assert.deepEqual(f.settled,Array.from({length:21},(_,i)=>String(i)));
});

for(const overflow of [0,1])test('UTF-8 batch at 2 MiB + '+overflow+' bytes',async t=>{
  const values=Array<string>(5).fill('中'.repeat(130000));
  const bytes=Buffer.byteLength(JSON.stringify({changes:values.map((v,i)=>item(i,v))}));
  const padding=2*1024*1024-bytes+overflow;
  for(let i=0;i<5;i++)values[i]+='x'.repeat(Math.floor(padding/5)+Number(i<padding%5));
  const f=setup(t,values);
  await f.client.run();
  assert.equal(f.client.status().error,null);
  assert.deepEqual(f.posts.map(p=>p.count),overflow?[4,1]:[5]);
  assert.ok(f.posts.every(p=>p.bytes<=2*1024*1024));
  if(!overflow)assert.equal(f.posts[0]!.bytes,2*1024*1024);
  assert.equal(f.settled.length,5);
});

test('invalid ordered receipt leaves the whole frozen group pending',async t=>{
  const f=setup(t,['x','y'],()=>Response.json({receipts:[{accepted:true,revision:1},{accepted:true,revision:0}]}));
  await f.client.run();
  assert.match(f.client.status().error??'',/回执/);
  assert.deepEqual(f.settled,[]);
});

test('a rolled-back batch isolates the purged key and settles its healthy sibling once',async t=>{
  const f=setup(t,['x','y'],members=>members.some(row=>row.key==='0')
    ?Response.json({error:'SYNC_ITEM_PURGED'},{status:409}):undefined);
  await f.client.run();
  assert.deepEqual(f.posts.map(p=>p.count),[2,1,1]);
  assert.deepEqual(f.settled,['1']);
  assert.equal(f.client.status().progress.failures,1);
});

test('signed-read routes use the current bearer including one refresh on a rejected chunk',async()=>{
  const controller=new AbortController();
  const calls:string[][]=[];
  const transport=syncTransport({
    endpoint:()=>'https://sync.example.test',abort:()=>controller.signal,assert(){},
    authority:()=>({signal:controller.signal,assertCurrent(){},async accessToken(rejected){return rejected?'fresh':'original';}}),
    backoff:syncTransportBackoff(),onWrite:()=>()=>{},
    fetch:()=>async(input,init)=>{
      const path=new URL(String(input)).pathname;
      const headers=new Headers(init?.headers),token=headers.get('authorization')!;
      calls.push([init!.method!,path,token]);
      assert.deepEqual([...headers.keys()],['authorization']);
      if(path==='/v1/blobs/chunk' && token==='Bearer original')return new Response(null,{status:401});
      return path==='/v1/blobs/chunk'?new Response('part'):Response.json({});
    },
  });
  await transport.request('/v1/quota');
  await transport.request('/v1/blobs/status?namespace=test');
  assert.equal(Buffer.from(await transport.binary('/v1/blobs/chunk?part=0',undefined,()=>{})).toString(),'part');
  assert.deepEqual(calls,[
    ['GET','/v1/quota','Bearer original'],['GET','/v1/blobs/status','Bearer original'],
    ['GET','/v1/blobs/chunk','Bearer original'],['GET','/v1/blobs/chunk','Bearer fresh'],
  ]);
});
