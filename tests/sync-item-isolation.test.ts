import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalSync,syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {SYNC_STORE_BASELINE} from '@molis-ai/molis-work-module-sync-replication/testing';
import { bindDatabaseSpace, ensureStorageSpace, personalStorageSpace, openBaselineHomeSqlite } from '@molis-ai/molis-work-storage';

import {createSyncItemFixture as fixture} from './fixtures/sync-items.js';
import {syncRoundResponse} from './fixtures/sync-round.js';

test('PCSYNC-14 bad incoming content is durable and does not block another asset; retry revisits only its head',async t=>{
 const f=fixture(t);f.events.push({operationId:'a:1',key:'broken',base:0,revision:1,value:'recovered'},{operationId:'a:2',key:'healthy',base:0,revision:2,value:'good'});
 await f.client.run();assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('healthy')?.value,'good');assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken'),undefined);
 assert.deepEqual(f.prepared,[{key:'healthy',retry:false}]);
 assert.equal(f.replica.cursor(),2);assert.equal(f.client.status().collections[0]!.failures.length,1);assert.partialDeepStrictEqual(f.client.status().error?.[0],{code:'sync.items_need_attention',details:{count:1}});
 f.restart();await f.client.run();assert.equal(f.client.status().collections[0]!.failures.length,1,'restart retains the exact quarantined item');
 f.repair();await f.client.retryItem(syncNamespace(f.selection),'broken','download');assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken')?.value,'recovered');assert.equal(f.replica.cursor(),2);assert.equal(f.client.status().collections[0]!.failures.length,0);assert.equal(f.replica.next(),null,'recovery never echoes');
 assert.ok(f.prepared.some(p=>p.key==='broken'&&p.retry),'explicit retry passes retry semantics to owner preparation');
 f.replica.receive({operationId:'a:3',key:'broken',base:1,revision:3,value:'newest'});f.replica.receive(f.events[0]!,{retry:true});assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken')?.value,'newest','a stale retry cannot overwrite a newer head');
});

test('PCSYNC-14 a broken local export keeps its source and queue while healthy uploads continue',async t=>{
 const f=fixture(t);f.setBadRead(true);f.edit('broken','unique original');f.edit('healthy','new content');
 await f.client.run();assert.ok(f.events.some(e=>e.key==='healthy'));assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken')?.value,'unique original');assert.equal(f.replica.counts().pending,1);
 const failures=f.client.status().collections[0]!.failures;assert.equal(failures.length,1);assert.equal(failures[0]!.direction,'upload');
 f.repair();await f.client.retryItem(syncNamespace(f.selection),'broken','upload');assert.ok(f.events.some(e=>e.key==='broken'));assert.equal(f.replica.counts().pending,0);
});
test('an item whose JSON the server cannot read is set aside, and the rest of its collection keeps uploading',async t=>{
 const f=fixture(t);f.repair();f.setRefusal(mutation=>mutation.key==='a-cut'?'INVALID_JSON':undefined);
 f.edit('a-cut','text cut inside a character');f.edit('b-healthy','ready');f.edit('c-healthy','also ready');
 await f.client.run();
 assert.deepEqual(f.events.map(e=>e.key).sort(),['b-healthy','c-healthy']);
 assert.partialDeepStrictEqual(f.client.status().collections[0]!.failures,[{key:'a-cut',direction:'upload'}]);
 assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('a-cut')?.value,'text cut inside a character','the person\'s own text is untouched');
 f.setRefusal(()=>undefined);await f.client.retryItem(syncNamespace(f.selection),'a-cut','upload');
 assert.ok(f.events.some(e=>e.key==='a-cut'));assert.equal(f.replica.counts().pending,0);
});
test('PCSYNC-14 temporary owner unavailability waits only this cycle; healthy items upload without permanent quarantine',async t=>{
 const f=fixture(t);f.repair();f.setUnavailable(true);f.edit('broken','waiting for local work');f.edit('healthy','ready');
 await f.client.run();assert.ok(f.events.some(e=>e.key==='healthy'));assert.equal(f.replica.counts().pending,1);assert.equal(f.client.status().collections[0]!.failures.length,0);assert.equal(f.client.status().error?.[0]?.code,'actions.plugin_unavailable');
 f.setUnavailable(false);await f.client.run();assert.ok(f.events.some(e=>e.key==='broken'));assert.equal(f.replica.counts().pending,0);assert.equal(f.client.status().error,null);
});
function queueWaiting(f: ReturnType<typeof fixture>, count: number) {
  for (let revision = 1; revision <= count; revision++) {
    const key = `key-${revision}`;
    f.waiting.add(key);
    f.events.push({ operationId: `move:${revision}`, key, revision, base: 0, value: `body ${revision}` });
  }
}

for (const count of [20, 21, 41]) test(`PCSYNC-14 waiting downloads rotate across restarts so item ${count} can land`, async t => {
  const f = fixture(t);
  queueWaiting(f, count);
  await f.client.run();
  assert.equal(f.client.status().collections[0]!.failures.length, count);
  // Reaching the end of the incoming pages already tries the first twenty again, in case a dependency just arrived.
  assert.deepEqual(f.prepared.filter(item => item.retry).map(item => item.key), f.events.slice(0, 20).map(event => event.key));
  const last = `key-${count}`, stored = (key: string) => f.db.prepare("SELECT value FROM items WHERE key=?").get(key)?.value;
  f.waiting.delete(last);
  const starts = count === 20 ? [1] : count === 21 ? [21] : [21, 41];
  for (const start of starts) {
    f.restart();
    f.prepared.length = 0;
    await f.client.run();
    assert.equal(f.prepared.length, 20);
    assert.ok(f.prepared.every(item => item.retry));
    assert.equal(f.prepared[0]!.key, `key-${start}`);
    assert.equal(stored(last), start + 19 >= count ? `body ${count}` : undefined);
  }
  assert.equal(stored(last), `body ${count}`);
  assert.equal(f.client.status().collections[0]!.failures.length, count - 1);
  f.waiting.delete("key-1");
  for (let round = 0; round < Math.ceil(count / 20); round++) await f.client.run();
  assert.equal(stored("key-1"), "body 1");
  assert.equal(f.replica.next(), null);
});

test("PCSYNC-14 closing while the next retry is admitted leaves that item queued and commits nothing", { timeout: 30_000 }, async t => {
  const ready = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  const f = fixture(t, async (scope, commit) => {
    if (scope.kind === "receive" && scope.retry && scope.event.key === "key-21") {
      ready.resolve();
      await resume.promise;
    }
    return commit();
  });
  queueWaiting(f, 21);
  await f.client.run();
  f.waiting.delete("key-21");
  const retry = f.client.run();
  try {
    await Promise.race([ready.promise, retry.then(() => assert.fail("the ready item was never admitted"))]);
    f.client.close();
  } finally { resume.resolve(); }
  await retry;
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM items").get()!.n, 0);
  f.restart();
  assert.equal(f.client.status().collections[0]!.failures.length, 21);
  f.prepared.length = 0;
  await f.client.run();
  assert.deepEqual(f.prepared[0], { key: "key-21", retry: true });
  assert.equal(f.db.prepare("SELECT value FROM items WHERE key=?").get("key-21")?.value, "body 21");
  assert.equal(f.client.status().collections[0]!.failures.length, 20);
});

test('PCSYNC-14 temporarily unavailable incoming items persist across restart and recover without blocking healthy downloads',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1_000});
 const f=fixture(t);f.repair();f.setUnavailable(true);f.events.push({operationId:'a:1',key:'broken',base:0,revision:1,value:'later'},{operationId:'a:2',key:'healthy',base:0,revision:2,value:'ready'});
 await f.client.run();assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('healthy')?.value,'ready');assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken'),undefined);
 assert.equal(f.client.status().collections[0]!.failures[0]!.automatic,true);assert.equal(f.replica.cursor(),2);
 f.restart();f.events.push({operationId:'a:3',key:'healthy',base:2,revision:3,value:'newer healthy'});await f.client.run();assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('healthy')?.value,'newer healthy');assert.equal(f.client.status().collections[0]!.failures.length,1);
 f.setUnavailable(false);await f.client.run();assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken'),undefined,'the retry deadline survives restart');
 t.mock.timers.tick(15_000);await f.client.run();assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken')?.value,'later');assert.equal(f.replica.cursor(),3);assert.equal(f.client.status().collections[0]!.failures.length,0);assert.equal(f.client.status().error,null);assert.equal(f.replica.next(),null);
 assert.ok(f.prepared.some(p=>p.key==='broken'&&p.retry),'automatic deferred replay passes retry semantics to owner preparation');
});

test('PCSYNC-14 unavailable original bytes skip only that frozen upload; another asset progresses and retry keeps its receipt',async t=>{
 const f=fixture(t);f.repair();f.edit('broken','unique original');f.edit('healthy','ready');const frozen=f.replica.next()!;f.setUnavailableEncode(true);
 await f.client.run();assert.ok(f.events.some(e=>e.key==='healthy'));assert.equal(f.replica.counts().pending,1);assert.equal(f.replica.next()!.operationId,frozen.operationId);assert.equal(f.client.status().collections[0]!.failures.length,0);assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken')?.value,'unique original');
 f.setUnavailableEncode(false);await f.client.run();assert.ok(f.events.some(e=>e.key==='broken'&&e.operationId===frozen.operationId));assert.equal(f.replica.counts().pending,0);assert.equal(f.client.status().error,null);
});
test('PCSYNC-14 a newer head retires a deferred download rather than reviving stale content',async t=>{
 const f=fixture(t);f.repair();f.setUnavailable(true);f.events.push({operationId:'a:1',key:'broken',base:0,revision:1,value:'stale'});await f.client.run();
 assert.equal(f.client.status().collections[0]!.failures.length,1);f.events.push({operationId:'a:2',key:'broken',base:1,revision:2,value:'current'});f.setUnavailable(false);await f.client.run();
 assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('broken')?.value,'current');assert.equal(f.client.status().collections[0]!.failures.length,0);assert.equal(f.replica.next(),null);
});
test('PCSYNC-12 SLIM-05: PersonalSync opens a higher user_version sync library idempotently and refuses foreign space (C-11) intact',t=>{
 const home=mkdtempSync(join(tmpdir(),'molis-sync-v3-'));t.after(()=>rmSync(home,{recursive:true,force:true}));const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 const db=openBaselineHomeSqlite(home,'sync',{version:3,schema:SYNC_STORE_BASELINE.schema});db.close();
 const ok=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',registrations:[],authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){throw new Error('Must not authenticate');}},fetch:async()=>{throw new Error('Must not connect');}});
 ok.close();
 const file=join(home,'sync','sync.db');
 const fsSync=new DatabaseSync(file);fsSync.exec("DELETE FROM molis_storage_space");bindDatabaseSpace(fsSync,personalStorageSpace('https://auth.example.test','work','bob'));fsSync.exec("PRAGMA wal_checkpoint(TRUNCATE)");fsSync.close();
 const before=readFileSync(file);
 assert.throws(()=>new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',registrations:[],authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){throw new Error('Must not authenticate');}},fetch:async()=>{throw new Error('Must not connect');}}),/SPACE_OWNERSHIP_MISMATCH/u);
 assert.deepEqual(readFileSync(file),before);
});


test('PCSYNC-20 asynchronous mutation admission rechecks local edits before receive and encloses retry paths',async t=>{
 const seen:string[]=[];let editDuringWait=()=>{};
 const f=fixture(t,async(scope,commit)=>{seen.push(scope.kind);if(scope.kind==='receive'){await Promise.resolve();editDuringWait();}return commit();});f.repair();
 f.events.push({operationId:'remote',key:'healthy',base:0,revision:1,value:'remote body'});
 editDuringWait=()=>f.edit('healthy','new local edit');await f.client.run();
 assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('healthy')?.value,'new local edit');
 assert.equal(f.replica.conflicts().length,1,'final receive must detect edits made during lifecycle admission');
 assert.ok(seen.includes('retry-waiting'));assert.ok(seen.includes('receive'));
});

test('PCSYNC-20 an abandoned mutation admission cannot invoke its saved commit after returning',async t=>{
 let saved:(()=>unknown)|undefined;
 const f=fixture(t,async(_scope,commit)=>{saved=commit;return undefined as never;});f.repair();
 f.events.push({operationId:'remote',key:'healthy',base:0,revision:1,value:'must not apply'});
 await f.client.run();assert.ok(saved);
 assert.throws(()=>saved!(), {code:'sync.mutation_scope_closed', kind:'internal', text_key:'common.error.internal'});
 assert.equal(f.replica.cursor(),0);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM items').get()!.n,0);
 assert.ok(f.client.status().error,'not committing must not be reported as successful synchronization');
});

// Decision 105 §5: keys this device alone writes. Another device or the server sending one changes nothing here and raises no conflict;
// this device's row goes out again once and lands after it. The fake server, like the real one, takes a copy on an older base.
const mine=(key:string)=>key.startsWith('device-a:');
test('a copy of a key this device owns, arriving while ours is in flight, changes nothing and ours lands after it',async t=>{
 const f=fixture(t,undefined,mine);f.edit('device-a:accepted','mine');const frozen=f.replica.next()!;
 f.events.push({operationId:'forged:1',key:'device-a:accepted',base:0,revision:1,value:'forged'});
 await f.client.run();
 assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('device-a:accepted')?.value,'mine');
 assert.deepEqual([f.replica.conflicts().length,f.replica.counts().conflicts,f.replica.counts().pending],[0,0,0]);
 assert.deepEqual(f.events.map(e=>[e.operationId,e.revision]),[['forged:1',1],[frozen.operationId,2]],'the copy in flight is sent once, as it was, and acknowledged at the higher revision');
 assert.equal(f.replica.next(),null);
});
test('a copy of a key this device owns is answered by one resend; later copies are held until this device edits it again',async t=>{
 const f=fixture(t,undefined,mine);f.edit('device-a:accepted','mine');await f.client.run();assert.equal(f.events.length,1);
 const forge=async(n:number)=>{for(let i=0;i<n;i++){f.events.push({operationId:`forged:${f.events.length}`,key:'device-a:accepted',base:f.events.length,revision:f.events.length+1,value:`forged ${i}`});await f.client.run();}await f.client.run();};
 await forge(1);
 const resent=f.events.at(-1)!;assert.deepEqual([resent.value,resent.base,f.events.length],['mine',2,3],'one forged copy, exactly one resend on its revision');
 assert.deepEqual([f.replica.conflicts().length,f.replica.counts().conflicts],[0,0]);
 await forge(3);
 assert.equal(f.events.filter(e=>e.value==='mine').length,2,'three more forged copies add no resend: a device sharing this identity cannot loop');
 assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('device-a:accepted')?.value,'mine');
 assert.equal(f.db.prepare('SELECT held FROM replica_reasserts WHERE key=?').get('device-a:accepted')?.held,1,'held, with no content');
 f.edit('device-a:accepted','mine again');await f.client.run();assert.equal(f.events.at(-1)!.value,'mine again');
 assert.equal(f.db.prepare('SELECT 1 FROM replica_reasserts').get(),undefined,'an edit of this device\'s own ends the hold');
 await forge(1);assert.deepEqual([f.events.at(-1)!.value,f.replica.conflicts().length],['mine again',0],'and the next forged copy is answered once more');
});
test('a copy of a key this device owns that matches it, or of a key it does not own, takes the ordinary path',async t=>{
 const f=fixture(t,undefined,mine);f.edit('device-a:accepted','mine');f.edit('device-b:accepted','theirs');await f.client.run();
 f.events.push({operationId:'same:1',key:'device-a:accepted',base:1,revision:3,value:'mine'},{operationId:'b:1',key:'device-b:accepted',base:2,revision:4,value:'theirs, edited'});
 await f.client.run();await f.client.run();
 assert.equal(f.events.length,4,'nothing to resend when the copy already says what this device has');
 assert.equal(f.db.prepare('SELECT value FROM items WHERE key=?').get('device-b:accepted')?.value,'theirs, edited');
});

test('S-11 an item the service refused goes out by itself once the person changed it, and waits while they did not',async t=>{
 const f=fixture(t);f.repair();f.setRefusal(({value})=>String(value).startsWith('too large')?'ITEM_TOO_LARGE':undefined);f.edit('broken','too large');f.edit('healthy','ready');
 await f.client.run();assert.deepEqual(f.events.map(event=>event.key),['healthy']);
 const failure=()=>f.client.status().collections[0]!.failures.map(row=>[row.key,row.direction,row.reason]);
 assert.deepEqual(failure(),[['broken','upload','sync.item_too_large']]);
 await f.client.run();assert.deepEqual(failure(),[['broken','upload','sync.item_too_large']],'the same words are not sent over and over');
 f.edit('broken','too large, second try');await f.client.run();
 assert.deepEqual(failure(),[['broken','upload','sync.item_too_large']],'the new words were tried and refused again');
 f.edit('broken','short enough');await f.client.run();
 assert.deepEqual(f.events.filter(event=>event.key==='broken').map(event=>event.value),['short enough']);
 assert.deepEqual(failure(),[]);assert.equal(f.replica.counts().pending,0);assert.equal(f.client.status().error,null);
});
test('S-11 the person\'s own retry sends what is there now, not the copy that was refused',async t=>{
 const f=fixture(t);f.repair();f.setRefusal(({value})=>value==='too large'?'ITEM_TOO_LARGE':undefined);f.edit('broken','too large');await f.client.run();
 f.edit('broken','short enough');await f.client.retryItem(syncNamespace(f.selection),'broken','upload');
 assert.deepEqual(f.events.map(event=>event.value),['short enough']);assert.equal(f.client.status().collections[0]!.failures.length,0);
});
test('S-33 what only the person can settle does not keep the short interval',async t=>{
 const f=fixture(t);f.repair();f.setRefusal(({value})=>value==='too large'?'ITEM_TOO_LARGE':undefined);f.edit('broken','too large');await f.client.run();
 t.mock.timers.enable({apis:['setTimeout','Date']});
 // A round here answers itself, so it ends before the clock moves on.
 const quiet=async(ms:number)=>{const before=f.rounds;t.mock.timers.tick(ms);for(let turn=0;turn<20;turn++)await new Promise(resolve=>setImmediate(resolve));return f.rounds-before;};
 await f.client.setDevice(true);await f.client.run();
 assert.equal(f.client.status().error?.[0]?.code,'sync.items_need_attention');
 assert.equal(await quiet(14_000),0);
 const seen:number[]=[];
 for(let second=14;second<300;second+=1)if(await quiet(1_000))seen.push(second+1);
 assert.ok(seen.length>=2&&seen.length<=6,`rounds at ${seen.join(', ')}`);
});
test('a round carries many small changes in few requests',async t=>{
 const f=fixture(t);f.repair();for(let n=0;n<100;n++)f.edit('small-'+n,'value '+n);
 await f.client.run();assert.equal(f.events.length,100);assert.equal(f.client.status().error,null,'more than 40 of them, in one round');
});
test('received items whose attachments take several rounds are on their way, not something to look at',async t=>{
 const home=mkdtempSync(join(tmpdir(),'sync-many-attachments-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 const selection={plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'};
 const files=Array.from({length:40},(_,index)=>{const bytes=Buffer.from('file '+index);return{bytes,ref:{size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')}};});
 const events=files.map(({ref},index)=>({key:'file-'+index,base:0,operationId:'remote:'+index,revision:index+1,value:{},attachments:[ref]}));
 const received=new Map<string,unknown>();
 const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
  registrations:[{selection,title:'Files',async refresh(){},async prepare(){},
   content:{encode(value){return{value,blobs:[]};},async decode(key,_value,read){return Buffer.from(await read(files[Number(key.slice(5))]!.ref)).toString();}},
   withReplica:run=>run({cursor:()=>0,next:()=>null,receive(item){received.set(item.key,item.value);},acknowledge(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],
  fetch:async input=>{const url=new URL(String(input));
   if(url.pathname==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},events.length);
   if(url.pathname==='/v1/changes'){const rest=events.filter(event=>event.revision>Number(url.searchParams.get('after')));return Response.json({events:rest.slice(0,20),more:rest.length>20});}
   const {bytes,ref}=files.find(file=>file.ref.digest===url.searchParams.get('digest'))!;
   return url.pathname==='/v1/blobs/status'?Response.json({...ref,ready:true,parts:[{part:0,checksum:ref.digest}]}):new Response(bytes);
  }});t.after(()=>client.close());
 let rounds=0;
 for(await client.run();client.status().error!==null;await client.run()){
  assert.ok(++rounds<6,'each round goes on from the last');
  const status=client.status();
  assert.deepEqual(status.error!.map(problem=>problem.code),['sync.attachment_pending']);
  assert.deepEqual(status.collections[0]!.failures,[]);assert.equal(status.progress.failures,0);assert.equal(status.progress.complete,false);
 }
 assert.ok(rounds>0,'forty files do not fit in one round');
 assert.deepEqual([...received.values()].sort(),files.map(file=>file.bytes.toString()).sort());
});
