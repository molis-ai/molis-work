import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalSync, syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace, personalStorageSpace} from '@molis-ai/molis-work-storage';
import type {SyncMutation, SyncReplicaAdapter} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {syncTransport, syncTransportBackoff} from '@molis-ai/molis-work-module-sync-replication/testing';
import {syncRoundResponse} from './fixtures/sync-round.js';

const selection={plugin_id:'58428a6b-851a-40e2-93d3-8aae2772b3fd',publisher_id:'example',publisher_signature:'synthetic',collection_id:'notes',schema_version:1};
const item=(i:number,value:string)=>({namespace:syncNamespace(selection),policyRevision:1,attachments:[],mutation:{operationId:String(i),key:String(i),base:0,value}});

function setup(t:TestContext,values:string[], reject?:(items:SyncMutation[], signal?:AbortSignal|null)=>Response|undefined|Promise<Response|undefined>,includeFollowups=false){
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  const home=mkdtempSync(join(tmpdir(),'sync-batch-'));
  ensureStorageSpace(home,space);
  const lease = new AbortController();
  const pending=values.map((value,i)=>item(i,value).mutation);
  const posts:{count:number;bytes:number;after:string|null}[]=[];
  const settled:string[]=[];
  let revision=0,cursor=0,changesReads=0,quotaReads=0;
  const events:(SyncMutation&{revision:number})[]=[];
  const page=(after:number)=>({events:events.filter(event=>event.revision>after),more:false});
  const client=new PersonalSync({spaceId:space.spaceId,home,endpoint:'https://sync.example.test',
    authority:{signal:lease.signal,assertCurrent(){lease.signal.throwIfAborted();},async accessToken(){return 'test';}},
    registrations:[{selection,title:'Notes',async refresh(){},async prepare(){},withReplica:run=>run({
      cursor:()=>cursor,receive(event){cursor=event.revision;},counts:()=>({pending:pending.length,conflicts:0}),conflicts:()=>[],resolve(){},
      next:options=>pending.find(row=>!options?.excludeKeys?.includes(row.key))??null,
      acknowledge(key,id){assert.equal(id,key);settled.push(key);pending.splice(pending.findIndex(row=>row.key===key),1);},
    })}],fetch:async(input,init)=>{
      const url=new URL(String(input)),path=url.pathname;
      const headers=new Headers(init?.headers);
      assert.equal(headers.get('authorization'),'Bearer test');
      if(path==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},0);
      if(path==='/v1/policy' && init?.method==='PUT'){
        const policy = JSON.parse(String(init.body));
        if(policy.revision !== 1)return Response.json({error:'SYNC_CONFLICT'}, {status:409});
        return Response.json({...policy,revision:2});
      }
      if(path==='/v1/quota'){quotaReads++;return Response.json({usedBytes:events.length,limitBytes:100000000});}
      if(init?.method!=='POST'){changesReads++;return Response.json(page(Number(url.searchParams.get('after'))));}
      const body=String(init.body), wire=JSON.parse(body);
      const members:SyncMutation[]=(wire.changes??[wire]).map((row:{mutation:SyncMutation})=>row.mutation);
      const after=headers.get('x-molis-sync-after');
      posts.push({count:members.length,bytes:Buffer.byteLength(body),after});
      const refused=await reject?.(members, init?.signal);
      if(refused)return refused;
      const receipts=members.map(member=>{events.push({...member,revision:++revision});return {accepted:true,revision};});
      const result=wire.changes?{receipts}:receipts[0];
      const followup=includeFollowups&&after!==null?{after:Number(after),page:page(Number(after)),quota:{usedBytes:events.length,limitBytes:100000000}}:undefined;
      return Response.json({...result,followup});
    }});
  t.after(()=>{client.close();rmSync(home,{recursive:true,force:true});});
  return {client,posts,settled,lease,pending,counts:()=>({changesReads,quotaReads,cursor})};
}

test('SYNC-PERF-03 a batch followup consumes the same ordered events without another change-page request',async t=>{
  for(const includeFollowups of [true,false]){
    const f=setup(t,Array(20).fill('x'),undefined,includeFollowups);
    await f.client.run();
    assert.equal(f.client.status().error,null);
    assert.deepEqual(f.posts.map(p=>[p.count,p.after]),[[20,'0']]);
    assert.deepEqual(f.settled,Array.from({length:20},(_,i)=>String(i)));
    const expected=Number(!includeFollowups);
    assert.deepEqual(f.counts(),{changesReads:expected,quotaReads:expected,cursor:20});
    assert.equal(f.client.status().quota?.usedBytes,20);
  }
});

test('SYNC-PERF-03 overlapping collection batches refresh quota once after both commit',async t=>{
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  const home=mkdtempSync(join(tmpdir(),'sync-concurrent-batch-'));
  ensureStorageSpace(home,space);
  const selections=[selection,{...selection,collection_id:'other'}];
  const bothPosted=Promise.withResolvers<void>();
  let writes=0,quotaReads=0;
  const registrations=selections.map((selected,index)=>{
    const queue=[item(index*2,'x').mutation,item(index*2+1,'y').mutation];
    let cursor=0;
    return {selection:selected,title:selected.collection_id,async refresh(){},async prepare(){},withReplica<T>(run:(replica:SyncReplicaAdapter)=>T){
      return run({cursor:()=>cursor,receive(event){cursor=event.revision;},counts:()=>({pending:queue.length,conflicts:0}),conflicts:()=>[],resolve(){},
        next:options=>queue.find(row=>!options?.excludeKeys?.includes(row.key))??null,
        acknowledge(key){queue.splice(queue.findIndex(row=>row.key===key),1);}});
    }};
  });
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',registrations,
    authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'fixture'},
    fetch:async(input,init)=>{
      const route=new URL(String(input)).pathname;
      if(route==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections},0);
      if(route==='/v1/quota'){quotaReads++;return Response.json({usedBytes:4,limitBytes:100000000});}
      assert.equal(init?.method,'POST','the two followup pages replace separate change reads');
      assert.equal(new Headers(init?.headers).get('x-molis-sync-after'),'0');
      const {changes}=JSON.parse(String(init?.body)) as {changes:{mutation:SyncMutation}[]};
      assert.equal(changes.length,2);
      if(++writes===2)bothPosted.resolve();
      await bothPosted.promise;
      const events=changes.map(({mutation})=>({...mutation,revision:Number(mutation.key)+1}));
      return Response.json({receipts:events.map(({revision})=>({accepted:true,revision})),
        followup:{after:0,page:{events,more:false},quota:{usedBytes:2,limitBytes:100000000}}});
    },
  });
  t.after(()=>{client.close();rmSync(home,{recursive:true,force:true});});
  await client.run();
  assert.equal(client.status().error,null);
  assert.equal(writes,2);
  assert.equal(quotaReads,1);
  assert.equal(client.status().quota?.usedBytes,4);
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


test('SYNC-GAP-02 reports the UTF-8 size of an oversized item and still uploads its healthy neighbors',async t=>{
  const limitBytes=512*1024,oversize='🙂'.repeat(limitBytes/4),atLimit='x'.repeat(limitBytes-2);
  const f=setup(t,[oversize,atLimit,'healthy']);
  await f.client.run();
  const status=f.client.status(),failure=status.collections[0]!.failures[0]!;
  assert.deepEqual(f.settled,['1','2']);
  assert.equal(status.progress.pending,1);
  assert.equal(status.progress.failures,1);
  assert.equal(status.error,null);
  assert.equal(failure.key,'0');
  assert.deepEqual(failure.payload,{sizeBytes:limitBytes+2,limitBytes});
});

test('SYNC-GAP-02 isolates the Worker size rejection after splitting an atomic batch',async t=>{
  const rejected='a server-side encoding refusal',limitBytes=512*1024;
  const f=setup(t,[rejected,'healthy'],members=>members.some(member=>member.key==='0')?Response.json({error:'ITEM_TOO_LARGE'},{status:413}):undefined);
  await f.client.run();
  const status=f.client.status(),failure=status.collections[0]!.failures[0]!;
  assert.deepEqual(f.posts.map(post=>post.count),[2,1,1]);
  assert.deepEqual(f.settled,['1']);
  assert.equal(status.error,null);
  assert.equal(status.progress.pending,1);
  assert.equal(failure.key,'0');
  assert.deepEqual(failure.payload,{sizeBytes:Buffer.byteLength(JSON.stringify(rejected)),limitBytes});
});

test('SYNC-T05: one rejected member in a full batch leaves exactly nineteen receipts', async t => {
  const values = Array.from({length:20}, (_, i) => 'item-' + i);
  const f = setup(t, values, members => members.some(row => row.key === '11')
    ? Response.json({error:'SYNC_ITEM_PURGED'}, {status:409}) : undefined, true);
  await f.client.run();
  assert.equal(f.posts[0]!.count, 20);
  assert.deepEqual([...f.settled].sort(), values.map((_, i) => String(i)).filter(key => key !== '11').sort());
  assert.equal(f.client.status().progress.pending, 1);
  assert.equal(f.client.status().progress.failures, 1);
  assert.equal(f.client.status().collections[0]!.failures[0]!.key, '11');
});


for (const stop of ['logout', 'disable', 'close']) test('X-01 late batch receipt cannot settle after ' + stop, async t => {
  let stopped: Promise<void> | undefined;
  const f = setup(t, ['one', 'two'], () => {
    if (stop === 'logout') f.lease.abort();
    if (stop === 'disable') stopped = f.client.setDevice(false);
    if (stop === 'close') f.client.close();
    return undefined; // the transport still returns a valid receipt and followup
  }, true);
  await f.client.run();
  await stopped;
  assert.deepEqual(f.posts.map(row => row.count), [2]);
  assert.deepEqual(f.settled, []);
  assert.equal(f.counts().cursor, 0);
});

for (const change of ['remove', 'unchanged', 'stale']) test('X-01 selection change during batch upload: ' + change, async t => {
  const sent = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const f = setup(t, ['one','two'], async (_, signal) => {
    assert.ok(signal);
    sent.resolve(signal);
    await release.promise;
    return undefined;
  }, true);
  const running = f.client.run();
  const signal = await sent.promise;
  const current = f.client.policy();
  const saving = f.client.save(change === 'unchanged' ? current :
    {...current, revision:change === 'stale' ? 0 : current.revision, selections:[]});
  const cancelled = signal.aborted;
  release.resolve();
  await Promise.all([running, change === 'stale' ? assert.rejects(saving) : saving]);
  if (change !== 'remove') {
    assert.equal(cancelled, false);
    assert.deepEqual(f.settled, ['0','1']);
    assert.deepEqual(f.client.policy().selections, [selection]);
    return;
  }
  assert.deepEqual(f.client.policy().selections, []);
  assert.deepEqual(f.settled, []);
  assert.equal(f.counts().cursor, 0);
  assert.equal(cancelled, true);
  assert.deepEqual(f.pending.map(item => item.value), ['one','two']);
});
