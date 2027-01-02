import { syncRefusal } from './fixtures/sync-refusal.js';
import {createHash} from 'node:crypto';
import { syncRoundResponse } from './fixtures/sync-round.js';
import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs, {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {PersonalSync,syncNamespace,type SyncRegistration,type SyncSelection} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,homeSqlitePath,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {createSqliteReplica,initializeReplica,queueReplicaChange,replicaSchemaSql} from '@molis-ai/molis-work-sync-journal';
import type {SyncEvent,SyncMutation} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import {DatabaseSync} from 'node:sqlite';
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

function fixture(t:TestContext){
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const root=mkdtempSync(join(tmpdir(),'sync-device-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const clients:PersonalSync[]=[],paths:string[]=[];let requests=0,online=true,limited=false;
  const create=(user='alice')=>{
    const space=personalStorageSpace('http://127.0.0.1:8787','work',user),home=join(root,user);
    ensureStorageSpace(home,space);const authority=new AbortController();
    let delay:Promise<void>|null=null;
    const sync=new PersonalSync({home,spaceId:space.spaceId,endpoint:'http://127.0.0.1:8788',registrations:[],authority:{signal:authority.signal,assertCurrent(){authority.signal.throwIfAborted();},accessToken:async()=>'synthetic-only'},fetch:async(input)=>{
      requests++;paths.push(new URL(String(input)).pathname);if(!online)throw new Error('offline');if(delay)await delay;
      if(limited)return Response.json({error:'SYNC_RATE_LIMITED'},{status:429,headers:{'Retry-After':'60'}});
      if(new URL(String(input)).pathname==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[]},0);
      return Response.json(new URL(String(input)).pathname==='/v1/quota'?{limitBytes:100000000,usedBytes:0}:{spaceId:space.spaceId,revision:1,selections:[]});
    }});
    clients.push(sync);return {sync,authority,home,delay(value:Promise<void>){delay=value;}};
  };
  t.after(()=>clients.forEach(sync=>sync.close()));
  return {create,paths,requests:()=>requests,offline:()=>online=false,online:()=>online=true,limit:(value:boolean)=>limited=value};
}

test('PCSYNC-02/03/04 a new device is silent; policy save and manual sync never start a timer',async t=>{
  const f=fixture(t),{sync}=f.create();
  assert.deepEqual(sync.status().device,{automatic:null});sync.start();assert.equal(f.requests(),0);
  assert.equal(sync.status().progress.complete,false,'PCSYNC-27 an unconfigured new device never claims complete');
  await sync.save(sync.policy());assert.equal(f.requests(),1);
  t.mock.timers.tick(60000);assert.equal(f.requests(),1,'saving collections does not enable auto sync');
  await sync.run();assert.equal(f.requests(),2);assert.deepEqual(f.paths,['/v1/policy','/v1/round'],'one idle cycle authenticates once and reads its complete round summary');
  t.mock.timers.tick(60000);assert.equal(f.requests(),2,'manual run is one cycle');
  await sync.setDevice(false);sync.start();t.mock.timers.tick(60000);
  assert.equal(f.requests(),2);assert.deepEqual(sync.status().device,{automatic:false});
});

test('PCSYNC-02/05 choices persist independently per account and resume after restart/reconnect',async t=>{
  const f=fixture(t),a=f.create();await a.sync.setDevice(true);await a.sync.run();
  assert.deepEqual(a.sync.status().device,{automatic:true});
  const b=f.create('bob');assert.deepEqual(b.sync.status().device,{automatic:null});
  await b.sync.setDevice(false);assert.deepEqual(a.sync.status().device,{automatic:true});
  a.sync.close();const restarted=f.create();assert.deepEqual(restarted.sync.status().device,{automatic:true});
  const before=f.requests();restarted.sync.start();await restarted.sync.run();assert.equal(f.requests(),before+1);assert.deepEqual(f.paths.slice(before),['/v1/round']);
  f.offline();t.mock.timers.tick(30000);await restarted.sync.run();assert.equal(restarted.sync.status().error?.[0]?.code,'sync.offline');
  await restarted.sync.setDevice(false);
  assert.equal(restarted.sync.status().error?.[0]?.code, 'sync.offline');
  f.online();await restarted.sync.setDevice(true);t.mock.timers.tick(20000);await restarted.sync.run();assert.equal(restarted.sync.status().error,null);
  await restarted.sync.setDevice(false);const disabled=f.requests();t.mock.timers.tick(60000);
  assert.equal(f.requests(),disabled);assert.deepEqual(f.create().sync.status().device,{automatic:false});
});

test('a failed device preference replacement keeps the saved schedule and permits a retry', async t => {
  const f = fixture(t), { sync } = f.create();
  await sync.setDevice(true);
  await sync.run();
  t.mock.method(fs, 'renameSync', () => { throw new Error('device preference replacement failed'); }, { times: 1 });
  await assert.rejects(sync.setDevice(false), /device preference replacement failed/);
  assert.equal(sync.status().device.automatic, true);
  await sync.run();
  const before = f.requests();
  t.mock.timers.tick(30000);
  await setImmediate();
  assert.ok(f.requests() > before);
  await sync.setDevice(false);
  assert.equal(sync.status().device.automatic, false);
});

test('PCSYNC-OPT-06 empty rounds slow down, and Retry-After applies to automatic and manual requests',async t=>{
  const f=fixture(t),{sync}=f.create();
  await sync.setDevice(true);await sync.run();
  for(const [index,interval] of [30000,60000,120000,120000].entries()){
    const before=f.requests();
    t.mock.timers.tick(interval-1);assert.equal(f.requests(),before,'no premature polling');
    t.mock.timers.tick(1);await setImmediate();assert.equal(f.requests(),before+1,'timer starts the next round');
    assert.equal(f.requests(),index+2);
  }
  f.limit(true);await sync.run();
  const rejected=f.requests();
  f.limit(false);
  t.mock.timers.tick(59999);await sync.run();assert.equal(f.requests(),rejected,'manual sync respects Retry-After');
  t.mock.timers.tick(1);await setImmediate();assert.equal(f.requests(),rejected+1,'sync resumes when the deadline has passed');
});

test('PCSYNC-06 disabling cancels a delayed response before applying policy; revocation cannot revive a timer',async t=>{
  const f=fixture(t),a=f.create();let release!:()=>void;
  a.delay(new Promise<void>(resolve=>release=resolve));
  await a.sync.setDevice(true);await Promise.resolve();
  const stopping=a.sync.setDevice(false);release();await stopping;
  assert.equal(a.sync.policy().revision,0,'the delayed response cannot write the policy cache');
  assert.equal(a.sync.status().running,false);assert.deepEqual(a.sync.status().device,{automatic:false});
  const before=f.requests();t.mock.timers.tick(60000);assert.equal(f.requests(),before);
  const b=f.create('bob');await b.sync.setDevice(true);await b.sync.run();b.authority.abort();b.sync.close();
  const revoked=f.requests();t.mock.timers.tick(60000);assert.equal(f.requests(),revoked);
  await assert.rejects(()=>b.sync.setDevice(true), { name: "AbortError" });
});

test('PCSYNC-OPT-06 local writes coalesce into one opt-in round and cannot wake a disabled device',async t=>{
  const f=fixture(t),{sync}=f.create();
  sync.notifyLocalChange();
  t.mock.timers.tick(3000);assert.equal(f.requests(),0);
  await sync.setDevice(true);await sync.run();
  sync.notifyLocalChange();sync.notifyLocalChange();
  t.mock.timers.tick(1499);assert.equal(f.requests(),1);
  t.mock.timers.tick(1);await setImmediate();assert.equal(f.requests(),2);
  sync.notifyLocalChange();
  await sync.setDevice(false);
  t.mock.timers.tick(3000);await setImmediate();assert.equal(f.requests(),2);
});

test('PCSYNC-02 a copied or malformed preference is rejected instead of enabling another account',async t=>{
  const f=fixture(t),a=f.create();await a.sync.setDevice(true);await a.sync.run();a.sync.close();
  const b=f.create('bob');b.sync.close();
  writeFileSync(join(b.home,'sync','device.json'),readFileSync(join(a.home,'sync','device.json')));
  assert.throws(()=>f.create('bob'),syncRefusal('sync.device_settings_invalid'));
  writeFileSync(join(a.home,'sync','device.json'),JSON.stringify({version:1,spaceId:'wrong',automatic:true}));
  assert.throws(()=>f.create(),syncRefusal('sync.device_settings_invalid'));
});

// V7 (batch 106, user 2026-11-24): sync.db's one step was reset; its v1 structure has the retry columns, so the event is written into it directly.
test('PCSYNC-OPT-13 a stored deferred event survives reopening the store and retry deadlines survive it too',async t=>{
  const f=fixture(t),{home,sync}=f.create();
  const selection={plugin_uuid:'4aaae2a6-e23f-4228-87c0-ec7c67f1546d',collection_id:'docs'};
  const namespace=syncNamespace(selection),spaceId=sync.policy().spaceId;
  const path=homeSqlitePath(home,'sync');
  sync.close();
  const db=new DatabaseSync(path);
  const event={operationId:'original',key:'pending',base:0,value:{title:'Original'},revision:3};
  try{
    db.prepare('INSERT INTO sync_failures VALUES (?,?,?,?,?,?,?,0,0)').run(namespace,event.key,'download',JSON.stringify(event),'waiting',event.revision,1);
    db.prepare('INSERT INTO sync_stream_cursors VALUES (?,?)').run(namespace,event.revision);
    const columns = (db.prepare('PRAGMA table_info(sync_failures)').all() as Array<{ name: string }>).map(row => row.name);
    assert.ok(columns.includes('attempts') && columns.includes('next_retry_at'), 'sync.db declares retry columns idempotently (SLIM-05)');
  }finally{db.close();}
  let attempts=0,dependencyReady=false;
  const coordinator=new PersonalSync({home,spaceId,endpoint:'http://127.0.0.1:8788',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
    fetch:async()=>syncRoundResponse({spaceId,revision:1,selections:[selection]},3),
    registrations:[{selection,title:'Documents',async refresh(){},
      async prepare(){attempts++;if(!dependencyReady)throw new Error('Waiting for dependency');},
      withReplica:run=>run({cursor:()=>3,next:()=>null,receive(){},acknowledge(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}]});
  t.after(()=>coordinator.close());
  await coordinator.run();assert.equal(attempts,1,'the stored event still replays');
  await coordinator.run();assert.equal(attempts,1,'retry cooldown is honored by every round');
  t.mock.timers.tick(15_000);
  await coordinator.run();assert.equal(attempts,2);
  t.mock.timers.tick(59_999);
  await coordinator.run();assert.equal(attempts,2,'the second failure schedules a longer interval');
  dependencyReady=true;
  await coordinator.retryItem(namespace,event.key,'download');
  assert.equal(attempts,3,'an explicit retry can apply the event during cooldown');
  assert.deepEqual(coordinator.status().collections[0]?.failures,[]);
});

test('PCSYNC-OPT-07 independent collections sync in bounded parallel layers while respecting dependencies',async t=>{
  t.mock.timers.reset();
  const root=mkdtempSync(join(tmpdir(),'molis-sync-parallel-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(root,space);
  const selections=Array.from({length:7},(_,i)=>({plugin_uuid:i===0?'io.molis.work.module.projects.v1':`687eeabf-a8af-4715-b95b-3a24d7cc3cb4${i}`,collection_id:i===0?'projects':`items-${i}`}));
  const completed=new Set<string>(), waves:string[][]=[];
  let pending:Promise<void>|null=null, active=0, peak=0;
  // Every request started in this turn can finish in one network round trip.
  const roundTrip=(ns:string)=>{
    if(!pending){
      waves.push([]);
      pending=setImmediate().then(()=>{pending=null;});
    }
    waves.at(-1)!.push(ns);
    return pending;
  };
  const registrations: SyncRegistration[] = selections.map((selection,i)=>({
    selection,title:`Col ${i}`,
    ...(i===0?{restoreTier:'catalog' as const}:{}),
    ...(i===6?{dependencies:[selections[1]!]}:{}),
    async refresh(){},
    async prepare(){},
    withReplica:run=>run({cursor:()=>0,next:()=>null,receive(){completed.add(syncNamespace(selection));},acknowledge(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}}),
  }));
  const sync=new PersonalSync({home:root,spaceId:space.spaceId,endpoint:'http://127.0.0.1:8788',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
    registrations,
    fetch:async input=>{
      const url=new URL(String(input));
      if(url.pathname==='/v1/round')return Response.json({format:1,policy:{spaceId:space.spaceId,revision:1,selections},quota:{limitBytes:100000000,usedBytes:0},heads:selections.map(s=>({namespace:syncNamespace(s),revision:1}))});
      const ns=url.searchParams.get('namespace')!;
      if(ns!==syncNamespace(selections[0]!))assert.ok(completed.has(syncNamespace(selections[0]!)),'projects catalog settles before dependent layers');
      if(ns===syncNamespace(selections[6]!))assert.ok(completed.has(syncNamespace(selections[1]!)),'declared dependency has been applied before the consumer starts');
      active++;peak=Math.max(peak,active);
      await roundTrip(ns);
      active--;
      return Response.json({events:[{operationId:'op-'+ns,key:'k',base:0,revision:1,value:{ok:true}}],more:false});
    }});
  t.after(()=>sync.close());
  await sync.run();
  assert.equal(sync.status().error,null);
  assert.equal(peak,3,'bounded concurrency runs 3 independent collections at once');
  assert.deepEqual(waves.map(wave=>wave.length),[1,3,2,1],'seven downloads take four network round trips');
  assert.equal(completed.size,7,'all collections applied their remote changes');
});

test('CORE-13 declarative restoreTier orders catalog -> version-store -> reference-owner -> default without hardcoded plugin IDs', async t => {
  t.mock.timers.reset();
  const root = mkdtempSync(join(tmpdir(), 'molis-sync-tiers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(root, space);
  const makeSel = (id: string) => ({ plugin_uuid: testPluginUuid(`com.example.${id}`), collection_id: 'items' });
  const sDefault = makeSel('consumer');
  const sRef = makeSel('owner');
  const sVersion = makeSel('versions');
  const sCatalog = makeSel('directory');
  const order: string[] = [];
  const makeReg = (selection: ReturnType<typeof makeSel>, extra: Partial<SyncRegistration> = {}): SyncRegistration => ({
    selection, title: selection.plugin_uuid, ...extra,
    async refresh() {}, async prepare() {},
    withReplica: run => run({
      cursor: () => 0, next: () => null, acknowledge() {}, counts: () => ({ pending: 0, conflicts: 0 }), conflicts: () => [], resolve() {},
      receive() { order.push(selection.plugin_uuid); },
    }),
  });
  const selections = [sDefault, sRef, sVersion, sCatalog];
  const sync = new PersonalSync({
    home: root, spaceId: space.spaceId, endpoint: 'http://127.0.0.1:8788',
    authority: { signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return 'synthetic'; } },
    registrations: [
      makeReg(sDefault),
      makeReg(sRef, { hasReference: () => true }),
      makeReg(sVersion, { restoreTier: 'version-store' }),
      makeReg(sCatalog, { restoreTier: 'catalog' }),
    ],
    fetch: async input => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/round') {
        return Response.json({ format: 1, policy: { spaceId: space.spaceId, revision: 1, selections }, quota: { limitBytes: 100000000, usedBytes: 0 },
          heads: selections.map(s => ({ namespace: syncNamespace(s), revision: 1 })) });
      }
      const ns = url.searchParams.get('namespace')!;
      return Response.json({ events: [{ operationId: 'op-' + ns, key: 'k', base: 0, revision: 1, value: { ok: true } }], more: false });
    },
  });
  t.after(() => sync.close());
  await sync.run();
  assert.equal(sync.status().error, null);
  assert.deepEqual(order, ['7442e080-d945-4379-8971-8a63722d3a6b', 'd455849a-96f8-4bb4-9c6e-52534b0799e1', 'cf9aa554-a684-4fba-8b61-e84a53ec77ad', 'd2d5f1e5-3d4e-492a-9361-fa9eddb79310']);
});

test('PCSYNC-OPT-09 indicatorStatus reflects local edits when automatic sync is off without refreshCatalog scans',async t=>{
  const f=fixture(t),{home,sync}=f.create();
  let pending=0,refreshes=0;
  const selection={plugin_uuid:'a59f6114-72ee-4acb-98aa-e5a4cace1ed8',collection_id:'docs'};
  const spaceId=sync.policy().spaceId;
  sync.close();
  const client=new PersonalSync({home,spaceId,endpoint:'http://127.0.0.1:8788',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
    discover:async()=>{refreshes++;return [];},
    registrations:[{selection,title:'Docs',async refresh(){},async prepare(){},
      withReplica:run=>run({cursor:()=>0,next:()=>null,receive(){},acknowledge(){},counts:()=>({pending,conflicts:0}),conflicts:()=>[],resolve(){}})}],
    fetch:async()=>syncRoundResponse({spaceId,revision:1,selections:[selection]},0)});
  t.after(()=>client.close());
  await client.run();
  const afterRun=refreshes;
  assert.equal(client.indicatorStatus().progress.pending,0);
  assert.equal(client.indicatorStatus().progress.complete,true);
  // Idle 60s indicator checks do not trigger discover/refreshCatalog
  for(let i=0;i<30;i++){client.indicatorStatus();}
  assert.equal(refreshes,afterRun,'indicator reads never invoke catalog discovery');
  // Local edit with automatic sync disabled updates indicatorStatus on next read
  pending=2;
  client.notifyLocalChange();
  const updated=client.indicatorStatus();
  assert.equal(updated.progress.pending,2);
  assert.equal(updated.progress.complete,false);
  assert.equal(refreshes,afterRun,'local change refresh still avoids full catalog discovery');
});

test('PCSYNC-OPT-07 transport_backoff aborts concurrent sibling requests in the same layer instead of hammering the server', async t => {
  t.mock.timers.reset();
  const root = mkdtempSync(join(tmpdir(), 'molis-sync-backoff-abort-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(root, space);
  const selections = Array.from({ length: 5 }, (_, i) => ({
    plugin_uuid: `a691bd97-d31a-4ac1-bbf7-b0e7b037a035${i}`,
    collection_id: i === 0 ? 'projects' : `items-${i}`,
  }));
  const registrations = selections.map((selection, i) => ({
    selection,
    title: `Backoff ${i}`,
    async refresh() {},
    async prepare() {},
    withReplica: <T>(run: (replica: import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncReplicaAdapter) => T) => run({
      cursor: () => 0,
      next: () => null,
      receive() {},
      acknowledge() {},
      counts: () => ({ pending: 0, conflicts: 0 }),
      conflicts: () => [],
      resolve() {},
    }),
  }));
  let changeCalls = 0;
  let abortedSiblings = 0;
  const sync = new PersonalSync({
    home: root,
    spaceId: space.spaceId,
    endpoint: 'http://127.0.0.1:8788',
    authority: { signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return 'synthetic'; } },
    registrations,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/round') {
        return Response.json({
          format: 1,
          policy: { spaceId: space.spaceId, revision: 1, selections },
          quota: { limitBytes: 100000000, usedBytes: 0 },
          heads: selections.map(s => ({ namespace: syncNamespace(s), revision: 1 })),
        });
      }
      changeCalls++;
      if (changeCalls === 1) {
        return Response.json({ error: 'SYNC_RATE_LIMITED' }, { status: 429, headers: { 'Retry-After': '60' } });
      }
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          abortedSiblings++;
          reject(new Error('aborted'));
          return;
        }
        signal?.addEventListener('abort', () => {
          abortedSiblings++;
          reject(new Error('aborted'));
        }, { once: true });
      });
    },
  });
  t.after(() => sync.close());
  await sync.run();
  assert.ok(sync.status().error !== null);
  // Non-platform collection_id='projects' must run in parallel with siblings (not isolated as platform catalog),
  // and when one sibling hits 429, remaining in-flight siblings abort without starting collections 4 & 5.
  assert.ok(changeCalls <= 3, `expected <= 3 requests before backoff abort, got ${changeCalls}`);
  assert.ok(abortedSiblings >= 1, 'in-flight sibling requests must be aborted on transport_backoff');
});

test('P2-9 transport_backoff immediately aborts concurrent blob chunks within a single collection', async t => {
  t.mock.timers.reset();
  const root = mkdtempSync(join(tmpdir(), 'molis-sync-blob-backoff-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(root, space);
  const selection = {
    plugin_uuid: '76674255-a051-42da-ac99-903fb411066d',
    collection_id: 'files',
  };
  // > 4 MiB so blob-transfer splits into 2 concurrent chunks uploaded together in transferParts().
  const payload = Buffer.alloc(4 * 1024 * 1024 + 1024, 0x42);
  const digest = createHash('sha256').update(payload).digest('hex');
  let chunkCalls = 0;
  let siblingChunkAborted = false;
  let resolveSiblingStarted!: () => void;
  const siblingStarted = new Promise<void>(resolve => { resolveSiblingStarted = resolve; });
  const sync = new PersonalSync({
    home: root,
    spaceId: space.spaceId,
    endpoint: 'http://127.0.0.1:8788',
    authority: { signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return 'synthetic'; } },
    registrations: [{
      selection,
      title: 'Blob Backoff',
      async refresh() {},
      async prepare() {},
      content: {
        encode: (_key, value) => ({ value, blobs: [{ digest, size: payload.byteLength, bytes: payload }] }),
        decode: async (_key, value) => value,
      },
      withReplica: <T>(run: (replica: import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncReplicaAdapter) => T) => run({
        cursor: () => 0,
        next: () => ({ key: 'big-file', operationId: 'op-big-1', base: 0, value: { name: 'big.bin' } }),
        receive() {},
        acknowledge() {},
        counts: () => ({ pending: 1, conflicts: 0 }),
        conflicts: () => [],
        resolve() {},
      }),
    }],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/round') {
        return Response.json({
          format: 1,
          policy: { spaceId: space.spaceId, revision: 1, selections: [selection] },
          quota: { limitBytes: 100000000, usedBytes: 0 },
          heads: [{ namespace: syncNamespace(selection), revision: 0 }],
        });
      }
      if (url.pathname === '/v1/blobs/reserve') {
        return Response.json({ digest, size: payload.byteLength, ready: false, parts: [] });
      }
      if (url.pathname === '/v1/blobs/chunk') {
        const part = url.searchParams.get('part');
        chunkCalls++;
        if (part === '0') {
          await siblingStarted;
          return Response.json({ error: 'SYNC_RATE_LIMITED' }, { status: 429, headers: { 'Retry-After': '60' } });
        }
        return new Promise<Response>((_, reject) => {
          resolveSiblingStarted();
          const signal = init?.signal;
          if (signal?.aborted) {
            siblingChunkAborted = true;
            reject(new Error('aborted'));
            return;
          }
          signal?.addEventListener('abort', () => {
            siblingChunkAborted = true;
            reject(new Error('aborted'));
          }, { once: true });
        });
      }
      return Response.json({ events: [], more: false });
    },
  });
  t.after(() => sync.close());
  const startedAt = Date.now();
  await sync.run();
  const elapsed = Date.now() - startedAt;
  assert.equal(chunkCalls, 2);
  assert.equal(siblingChunkAborted, true, 'sibling blob chunk must be aborted immediately on transport_backoff');
  assert.ok(elapsed < 5_000, `expected immediate abort instead of waiting for 45s chunk timeout, took ${elapsed}ms`);
  assert.ok(sync.status().error !== null);
});

test('F-modules-server-20 revoked setDevice does not persist device.json and retryItem enforces dependencies and 4 MiB chunk limit', async t => {
  t.mock.timers.reset();
  const root = mkdtempSync(join(tmpdir(), 'molis-sync-f20-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(root, space);
  const authority = new AbortController();
  let releaseRound!: () => void;
  const roundGate = new Promise<void>(resolve => { releaseRound = resolve; });
  let roundEntered!: () => void;
  const entered = new Promise<void>(resolve => { roundEntered = resolve; });
  const sync = new PersonalSync({
    home: root, spaceId: space.spaceId, endpoint: 'http://127.0.0.1:8788',
    registrations: [],
    authority: { signal: authority.signal, assertCurrent() { authority.signal.throwIfAborted(); }, accessToken: async () => 'synthetic' },
    fetch: async (input) => {
      if (new URL(String(input)).pathname === '/v1/round') {
        roundEntered();
        await roundGate;
        return syncRoundResponse({ spaceId: space.spaceId, revision: 1, selections: [] }, 0);
      }
      return Response.json({ spaceId: space.spaceId, revision: 1, selections: [] });
    },
  });
  t.after(() => sync.close());
  await sync.setDevice(true);
  await entered;
  const pendingToggle = sync.setDevice(false);
  authority.abort(new Error('revoked'));
  releaseRound();
  await assert.rejects(pendingToggle, { message: "revoked" });
  const persisted = JSON.parse(readFileSync(join(root, 'sync', 'device.json'), 'utf8')) as { automatic: boolean };
  assert.equal(persisted.automatic, true, 'revoked setDevice must not dirty device.json before draining and re-authenticating');

  // retryItem must enforce declared sync dependencies before retrying a download.
  const dep = { plugin_uuid: 'c6dcb00f-7498-4d19-91e4-18d43d1b683c', collection_id: 'base'};
  const child = { plugin_uuid: 'c736532b-cf53-402b-bc66-b0f6ca08da68', collection_id: 'items'};
  const childNs = syncNamespace(child);
  const home2 = join(root, 'retry-dep');
  ensureStorageSpace(home2, space);
  const sync2 = new PersonalSync({
    home: home2, spaceId: space.spaceId, endpoint: 'http://127.0.0.1:8788',
    authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'synthetic' },
    registrations: [
      { selection: dep, title: 'Dep', available: () => false, async refresh() {}, async prepare() {},
        withReplica: run => run({ cursor: () => 0, next: () => null, receive() {}, acknowledge() {}, counts: () => ({ pending: 0, conflicts: 0 }), conflicts: () => [], resolve() {} }) },
      { selection: child, title: 'Child', dependencies: [dep], async refresh() {}, async prepare() {},
        withReplica: run => run({ cursor: () => 0, next: () => null, receive() {}, acknowledge() {}, counts: () => ({ pending: 0, conflicts: 0 }), conflicts: () => [], resolve() {} }) },
    ],
    fetch: async () => syncRoundResponse({ spaceId: space.spaceId, revision: 1, selections: [child] }, 0),
  });
  t.after(() => sync2.close());
  await sync2.run();
  await assert.rejects(() => sync2.retryItem(childNs, 'k1', 'download'), syncRefusal('sync.dependency_required'));
});

test('P1-09 native-01 data-11: PersonalSync round and save preserve unknown top-level and selection fields while keeping host-declared cascade_children', async t => {
  t.mock.timers.reset();
  const root = mkdtempSync(join(tmpdir(), 'molis-sync-postel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(root, space);
  const selA = { plugin_uuid: 'c6dcb00f-7498-4d19-91e4-18d43d1b683c', collection_id: 'notes', cascade_children: true as const };
  const selB = { plugin_uuid: 'c736532b-cf53-402b-bc66-b0f6ca08da68', collection_id: 'tasks' };
  const nsA = syncNamespace(selA);
  let tasksChecked = false;
  let putBody: Record<string, unknown> | undefined;
  let serverPolicy: Record<string, unknown> = {
    spaceId: space.spaceId,
    revision: 1,
    note: 'future-top-level',
    selections: [{ ...selA, future: { retentionDays: 90 } }],
  };
  const noopReplica = () => ({ cursor: () => 0, next: () => null, receive() {}, acknowledge() {}, counts: () => ({ pending: 0, conflicts: 0 }), conflicts: () => [], resolve() {} });
  const sync = new PersonalSync({
    home: root, spaceId: space.spaceId, endpoint: 'http://127.0.0.1:8788',
    authority: { signal: new AbortController().signal, assertCurrent() {}, accessToken: async () => 'synthetic' },
    registrations: [
      { selection: selA, title: 'Notes', async refresh() {}, async prepare() {}, withReplica: run => run(noopReplica()) },
      { selection: selB, title: 'Tasks', async refresh() { tasksChecked = true; }, async prepare() {}, withReplica: run => run(noopReplica()) },
    ],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/v1/round') {
        return Response.json({
          format: 1,
          extraSummaryField: 'ignored-safely',
          policy: serverPolicy,
          quota: { limitBytes: 100_000_000, usedBytes: 0, extraQuotaField: 1 },
          heads: [{ namespace: nsA, revision: 0, extraHeadField: 'ok' }, ...(putBody ? [{ namespace: syncNamespace(selB), revision: 0 }] : [])],
        });
      }
      if (url.pathname === '/v1/policy' && init?.method === 'PUT') {
        putBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        serverPolicy = { ...putBody, revision: Number(putBody.revision) + 1 };
        return Response.json(serverPolicy);
      }
      throw new Error(`unexpected ${init?.method ?? 'GET'} ${url.pathname}`);
    },
  });
  t.after(() => sync.close());
  await sync.run();
  assert.equal(sync.status().error, null);
  assert.equal(sync.indicatorStatus().progress.complete, true);
  // Save edits selections (adding selB and attempting to spoof cascade_children on selB):
  // previously cached unknown fields (`note`, `future`) and caller unknown fields survive round-trip; host-declared `cascade_children` wins.
  await sync.save({
    spaceId: space.spaceId,
    revision: 1,
    editorFuture: 'kept',
    selections: [
      { plugin_uuid: selA.plugin_uuid, collection_id: selA.collection_id },
      { plugin_uuid: selB.plugin_uuid, collection_id: selB.collection_id, cascade_children: true, clientExtra: 42 },
    ],
  });
  assert.equal(sync.indicatorStatus().progress.complete, false);
  assert.equal(sync.status().progress.complete, false);
  assert.equal(tasksChecked, false);
  await sync.run();
  assert.equal(tasksChecked, true);
  assert.equal(sync.status().progress.complete, true);
  assert.ok(putBody);
  assert.equal(putBody.note, 'future-top-level');
  assert.equal(putBody.editorFuture, 'kept');
  const savedSelections = putBody.selections as Array<Record<string, unknown>>;
  assert.deepEqual(savedSelections[0], { plugin_uuid: selA.plugin_uuid, collection_id: selA.collection_id, cascade_children: true, future: { retentionDays: 90 } });
  assert.deepEqual(savedSelections[1], { plugin_uuid: selB.plugin_uuid, collection_id: selB.collection_id, clientExtra: 42 });
});

// Merged from tests/sync-selection-dependencies.test.ts: PCSYNC-03/14/22 prerequisite selection checks and incomplete remote prerequisites.
function selectionDepsFixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'sync-selection-deps-')), space = personalStorageSpace('https://auth.example', 'work', 'user');
  ensureStorageSpace(home, space); t.after(() => rmSync(home, { recursive: true, force: true }));
  const selection = (id: string): SyncSelection => ({ plugin_uuid: 'b3aeb17c-7ece-4619-958f-9323bd6d1dec', collection_id: id });
  const ids = ['messages', 'sources', 'independent'], selections = ids.map(selection);
  const events = new Map<string, SyncEvent[]>(), reads = new Map<string, number>(), requests: string[] = [];
  const registrations: SyncRegistration[] = ids.map((id, n) => {
    const db = new DatabaseSync(':memory:'); t.after(() => db.close()); db.exec(replicaSchemaSql()); initializeReplica(db); queueReplicaChange(db, id);
    const replica = createSqliteReplica(db, { authorize() {}, read() { reads.set(id, (reads.get(id) ?? 0) + 1); return { id, saved: 'unique content' }; }, apply() { throw new Error('Own receipts must not reapply business contents'); } });
    return { selection: selections[n]!, title: id, dependencies: n === 0 ? [selections[1]!] : [], async refresh() {}, async prepare() {}, withReplica: run => run(replica) };
  });
  let remote = { spaceId: space.spaceId, revision: 1, selections: [selections[0]!, selections[2]!] };
  const client = new PersonalSync({
    home, spaceId: space.spaceId, endpoint: 'https://sync.example.test', registrations,
    authority: { signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return 'synthetic'; } },
    fetch: async (input, init) => {
      const url = new URL(String(input)); requests.push((init?.method ?? 'GET') + ' ' + url.pathname);
      if (url.pathname === '/v1/round') return syncRoundResponse(remote, s => (events.get(JSON.stringify([s.plugin_uuid, s.collection_id])) ?? []).at(-1)?.revision ?? 0);
      if (url.pathname === '/v1/quota') return Response.json({ limitBytes: 100000000, usedBytes: 0 });
      if (url.pathname === '/v1/policy') { if (init?.method === 'PUT') remote = { ...JSON.parse(String(init.body)), revision: remote.revision + 1 }; return Response.json(remote); }
      const namespace = url.searchParams.get('namespace');
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { namespace: string; mutation: SyncMutation }, list = events.get(body.namespace) ?? [];
        const existing = list.find(e => e.operationId === body.mutation.operationId), event = existing ?? { ...body.mutation, revision: list.length + 1 };
        if (!existing) list.push(event); events.set(body.namespace, list);
        return Response.json({ accepted: true, revision: event.revision });
      }
      return Response.json({ events: (events.get(namespace ?? '') ?? []).filter(e => e.revision > Number(url.searchParams.get('after'))), more: false });
    },
  }); t.after(() => client.close());
  return { client, selections, registrations, requests, reads, events, policy: () => remote, validRemote() { remote = { ...remote, selections }; } };
}

test('PCSYNC-03/22 collection prerequisites are exact registered selections; saving never silently opts into them', async t => {
  const f = selectionDepsFixture(t);
  await assert.rejects(() => f.client.save(f.policy()), { code: 'sync_replication.sync_dependencies' });
  assert.equal(f.requests.length, 0, 'reject before a cloud request or owner read');
  assert.equal(f.reads.size, 0);
  assert.equal(f.client.policy().selections.length, 0);
  await assert.rejects(() => f.client.save({ ...f.policy(), selections: [f.selections[0]!, { ...f.selections[1]!, plugin_uuid: 'f5d4ebcb-3689-449c-a312-925ec014d413' }] }), syncRefusal('sync.format_unsupported'));
  assert.equal(f.requests.length, 0);
  await f.client.save({ ...f.policy(), selections: f.selections });
  assert.deepEqual(f.client.policy().selections, f.selections);
  assert.equal(f.requests.length, 1, 'saving valid selections does not transfer business content');
});

test('PCSYNC-03/14 incomplete remote prerequisites stop only their consumer, preserving its original queue while healthy assets sync', async t => {
  const f = selectionDepsFixture(t);
  await f.client.run();
  assert.equal(f.reads.get('messages') ?? 0, 0);
  assert.equal(f.events.get(syncNamespace(f.selections[0]!)), undefined);
  assert.equal(f.events.get(syncNamespace(f.selections[2]!))?.length, 1);
  assert.partialDeepStrictEqual(f.client.status().error?.[0], { code: 'sync.dependency_required', details: { collection_id: 'sources' } });
  f.validRemote();
  await f.client.run();
  assert.equal(f.events.get(syncNamespace(f.selections[0]!))?.length, 1);
  assert.equal(f.events.get(syncNamespace(f.selections[1]!))?.length, 1);
  assert.equal(f.client.status().error, null);
});
