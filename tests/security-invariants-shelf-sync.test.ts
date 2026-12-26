import {SHELF_OWNER_FILES} from '@molis-ai/molis-work-module-shelf/surface';
import { openTestShelfFiles, saveShelfSettings, testShelfRoot } from './shelf-direct-actions.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, utimesSync, mkdirSync, symlinkSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createAtomicFileDocument,ensureStorageSpace,personalStorageSpace } from '@molis-ai/molis-work-storage';
import {syncDocumentFiles,personalDocumentRegistrations} from '@molis-ai/molis-work-app-local-host/testing';
import { openShelfService, SHELF_DOCUMENT_PATH, hashBytes } from '@molis-ai/molis-work-module-shelf';
import { shelfTestAi,shelfTestReceipt } from './shelf-test-ai.js';

function fixture(t:import('node:test').TestContext,bound=false){
  const home=mkdtempSync(join(tmpdir(),'shelf-sync-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  let active=true;const authorize=()=>{if(!active)throw new Error('REVOKED');};
  const spaceId=bound?ensureStorageSpace(home,personalStorageSpace('https://auth.example.test','work','alice')).spaceId:'personal:alice';
  const root=testShelfRoot(home);mkdirSync(root,{recursive:true});
  const options={spaceId,authorize,storage:{...createAtomicFileDocument(join(root,SHELF_DOCUMENT_PATH),authorize),files:syncDocumentFiles(root,SHELF_OWNER_FILES,authorize,authorize)}};
  const open=()=>openShelfService(testShelfRoot(home),openTestShelfFiles(home),{},undefined,options);
  return {home,root,options,open,revoke(){active=false;},filename:join(root,SHELF_DOCUMENT_PATH)};
}
test('opening a local or personal Shelf again preserves an explicitly deleted sample',async t=>{
 const f=fixture(t);
 const local=()=>openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home));
 const personal=fixture(t);
 for(const open of [local,personal.open]){
  const store=open();await store.initialize();const item=(await store.snapshot()).materials[0]!;assert.ok(item);
  await store.deleteCopy(item.item_id);const restarted=open();await restarted.initialize();
  assert.deepEqual((await restarted.snapshot()).materials,[]);
  assert.ok((await restarted.seedSample()).item_id,'explicit sample creation is still available');
 }
});
function transfer(source:ReturnType<typeof fixture>,target:ReturnType<typeof fixture>,start=0){
  let revision=start;for(let i=0;i<50;i++){
    const operation=source.open().replica().next();if(!operation)return revision;
    target.open().replica().receive({...operation,revision:++revision});source.open().replica().acknowledge(operation.key,operation.operationId,revision);
  }throw new Error('Unexpected unbounded queue');
}

test('S-139 PCSYNC-11/15/22 Shelf transfers full text, binary, nested folders and clipboard records without local paths or execution',async t=>{
  const a=fixture(t),b=fixture(t),source=a.open(),target=b.open();
  assert.equal(source.replica().hasProjectChanges!('unrelated-project'),false,'Home copies remain independent even with provenance');
  (await saveShelfSettings(source, {drop_wheel_enabled:false}));(await saveShelfSettings(target, {drop_wheel_enabled:true}));(await source.addClipboard('private clipboard'));(await target.addClipboard('target clipboard'));
  const reference={version_uuid:'92a08b6f-0e45-43b2-b493-d5701c6d891c'};
  const bytes=Buffer.from('beyond preview\n'.repeat(15000)),text=(await source.admit({filename:'long.md',bytes,artifact_source:{project_id:'project',project_path:'/projects/project',reference,producer_plugin_id:'producer',content_hash:hashBytes(bytes)},origin_realpath:join(a.home,'original.md')} as Parameters<typeof source.admit>[0])),binary=(await source.admit({filename:'raw.bin',bytes:Buffer.from([255,0,254,128])}));
  const folder=(await source.admitFolder({name:'directory',entries:[{relative:'empty.txt',bytes:Buffer.alloc(0)},{relative:'z.txt',bytes:Buffer.from('last')},{relative:'nested/a.bin',bytes:Buffer.from([0,255])}]}));
  const origin=join(a.home,'original.md');writeFileSync(origin,bytes);
  const jobStore=openShelfService(testShelfRoot(a.home),openTestShelfFiles(a.home),{},shelfTestAi(),a.options),job=await jobStore.runJob({recipe:'summarize',item_id:text.item_id});
  assert.equal(job.job.status,'succeeded');let rev=transfer(a,b);
  assert.deepEqual(target.readFile(text.item_id).bytes,bytes);assert.deepEqual(target.readFile(binary.item_id).bytes,Buffer.from([255,0,254,128]));
  assert.deepEqual(target.readFile(text.item_id).item.artifact_source?.reference,reference);
  assert.equal(target.readChild(folder.item_id,'empty.txt').bytes.length,0);
  assert.deepEqual(target.readChild(folder.item_id,'nested/a.bin').bytes,Buffer.from([0,255]));assert.ok(job.result);assert.equal(target.readFile(job.result.item_id).bytes.toString(),source.readFile(job.result.item_id).bytes.toString());
  const received=JSON.parse(readFileSync(b.filename,'utf8'));assert.equal(received.version,1);assert.equal(received.settings.drop_wheel_enabled,true);assert.equal(received.clipboard[0].body,'target clipboard');
  assert.equal(received.jobs[0].runtime,'');assert.equal(received.jobs[0].isolation,'');assert.equal(received.jobs[0].execution,undefined);assert.equal(received.items.find((row:{item_id:string})=>row.item_id===text.item_id).origin_realpath,null);
  assert.equal(target.replica().next(),null);assert.equal((await target.snapshot()).materials.length,3,'receive never adds an example');
  const frozenBytes=source.readFile(text.item_id).bytes;(await source.writeCopy(text.item_id,'new complete body',hashBytes(frozenBytes)));
  const frozen=source.replica().next()!;(await source.writeCopy(text.item_id,'later local edit',hashBytes(source.readFile(text.item_id).bytes)));
  assert.match(JSON.stringify(frozen.value),/new complete body/);assert.doesNotMatch(JSON.stringify(frozen.value),/private clipboard|original\.md|model_selection|execution|origin_realpath/);
  target.replica().receive({...frozen,revision:++rev});source.replica().acknowledge(frozen.key,frozen.operationId,rev);
  assert.equal(target.readFile(text.item_id).bytes.toString(),'new complete body');assert.equal(source.replica().counts().pending,1);rev=transfer(a,b,rev);
  (await source.deleteCopy(text.item_id));rev=transfer(a,b,rev);assert.throws(()=>target.readFile(text.item_id),{code:'shelf.item_not_found'});assert.deepEqual(readFileSync(origin),bytes);
  assert.equal(target.replica().next(),null);assert.equal(received.jobs.length,1);assert.ok(rev>5);
});

test('S-139 PCSYNC-11/15 an explicitly emptied text copy remains a file, not a deletion or missing original',async t=>{
  const a=fixture(t),b=fixture(t),s=a.open(),d=b.open(),item=(await s.admit({filename:'empty.md',bytes:Buffer.from('before empty')}));let rev=transfer(a,b);
  (await s.writeCopy(item.item_id,'',hashBytes(s.readFile(item.item_id).bytes)));rev=transfer(a,b,rev);assert.equal(d.readFile(item.item_id).bytes.byteLength,0);assert.equal((await d.snapshot()).materials.length,1);assert.ok(rev>1);
});

test('S-139 PCSYNC-05/12 Shelf frozen bytes survive edits/deletion and conflict confirmation refuses later local content',async t=>{
  const a=fixture(t),b=fixture(t),s=a.open(),d=b.open(),item=(await s.admit({filename:'one.md',bytes:Buffer.from('base')}));let rev=transfer(a,b);
  (await s.writeCopy(item.item_id,'remote branch',hashBytes(s.readFile(item.item_id).bytes)));(await d.writeCopy(item.item_id,'local branch',hashBytes(d.readFile(item.item_id).bytes)));
  const op=s.replica().next()!;d.replica().receive({...op,revision:++rev});s.replica().acknowledge(op.key,op.operationId,rev);
  const seen=d.replica().inspectConflict!(op.key);assert.ok(seen);(await d.writeCopy(item.item_id,'new local branch',hashBytes(d.readFile(item.item_id).bytes)));
  assert.throws(()=>d.replica().resolve(op.key,'remote',seen.revision,seen.state), { code: "plugin.sync_conflict" });assert.equal(d.readFile(item.item_id).bytes.toString(),'new local branch');
  const latest=d.replica().inspectConflict!(op.key)!;d.replica().resolve(op.key,'remote',latest.revision,latest.state);assert.equal(d.readFile(item.item_id).bytes.toString(),'remote branch');
  assert.equal(d.replica().recoveries!().length,1);(await s.writeCopy(item.item_id,'frozen before delete',hashBytes(s.readFile(item.item_id).bytes)));const frozen=s.replica().next()!;
  (await s.deleteCopy(item.item_id));assert.deepEqual(s.replica().next(),frozen);assert.match(JSON.stringify(frozen.value),/frozen before delete/);
  s.replica().acknowledge(frozen.key,frozen.operationId,++rev);assert.equal(s.replica().next()!.value,null);
});

test('S-139 PCSYNC-06/15 Shelf rejects bad scope, body, paths, format and revoked writes without replacing unique files',async t=>{
  const a=fixture(t),b=fixture(t),s=a.open(),d=b.open(),item=(await s.admit({filename:'one.md',bytes:Buffer.from('unique original')})),op=s.replica().next()!;
  const values:unknown[]=[{...op.value as object,spaceId:'other'},JSON.parse(JSON.stringify(op.value)),JSON.parse(JSON.stringify(op.value))];
  (values[1] as {items:{files:{data:string}[]}[]}).items[0]!.files[0]!.data=Buffer.from('fake').toString('base64');
  (values[2] as {items:{record:{name:string}}[]}).items[0]!.record.name='../escape';
  values.forEach((value,index)=>{d.replica().receive({...op,operationId:'invalid-'+index,value,revision:index+1});assert.equal(d.replica().conflicts().length,1);assert.throws(()=>d.readFile(item.item_id), { code: "shelf.item_not_found" });});
  assert.equal(existsSync(join(b.home,'escape')),false);assert.equal(s.readFile(item.item_id).bytes.toString(),'unique original');
  const prior=readFileSync(a.filename);assert.throws(()=>openShelfService(testShelfRoot(a.home),openTestShelfFiles(a.home)).settings(),{code:'shelf.invalid_file'});assert.deepEqual(readFileSync(a.filename),prior);
  a.revoke();(await assert.rejects(async ()=>(await s.hide(item.item_id)),/REVOKED/));assert.deepEqual(readFileSync(a.filename),prior);
});

test('S-139 PCSYNC-05/15 Shelf atomic CAS failure leaves the prior bytes reachable while single-user local text edits apply without hash CAS',async t=>{
  const f=fixture(t),s=f.open(),item=(await s.admit({filename:'one.md',bytes:Buffer.from('initial')})),port=f.options.storage;
  const stale=hashBytes(s.readFile(item.item_id).bytes);
  const first=await s.writeCopy(item.item_id,'latest',stale);
  // P1-06: single-user local edit succeeds with a stale hash (LWW) and preserves prior versioned bytes on disk.
  await s.writeCopy(item.item_id,'second local edit',stale);
  assert.equal(s.readFile(item.item_id).bytes.toString(),'second local edit');
  assert.equal(readFileSync(join(s.root,first.relative_path),'utf8'),'latest','previous versioned bytes remain reachable');
  const before=readFileSync(f.filename);
  // S-139 / C-12: storage/sync compareAndSet conflict MUST still refuse and leave catalog & bytes intact.
  const loser=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},undefined,{...f.options,storage:{files:port.files,read:port.read,compareAndSet:()=>false}});
  (await assert.rejects(async ()=>(await loser.writeCopy(item.item_id,'CAS lost',hashBytes(s.readFile(item.item_id).bytes))),{code:'plugin.sync_conflict'}));
  assert.deepEqual(readFileSync(f.filename),before);assert.equal(s.readFile(item.item_id).bytes.toString(),'second local edit');
});

test('S-139 PCSYNC-12/15 Shelf unavailable original keeps its queue and identifies only that key, without freezing a partial upload',async t=>{
  const f=fixture(t),s=f.open(),bad=(await s.admit({filename:'missing.md',bytes:Buffer.from('not discarded')})),good=(await s.admit({filename:'ok.md',bytes:Buffer.from('keep moving')}));
  const filename=join(s.root,bad.relative_path),bytes=readFileSync(filename);rmSync(filename);
  const key=JSON.stringify(['item',bad.item_id]);assert.throws(()=>s.replica().next(),{code:'plugin.sync_unavailable',kind:'unavailable',details:{sync_key:key,sync_waiting:false,reason:'sync.asset_unavailable'}});
  const healthy=s.replica().next({excludeKeys:[key]})!;assert.equal(healthy.key,JSON.stringify(['item',good.item_id]));s.replica().acknowledge(healthy.key,healthy.operationId,1);
  writeFileSync(filename,bytes);assert.equal(s.replica().next()!.key,key);assert.equal(s.replica().counts().pending,1);
  const prior=readFileSync(f.filename);const other=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},undefined,{...f.options,spaceId:'personal:bob'});assert.throws(()=>other.replica().cursor(), { code: "plugin.sync_scope" });assert.deepEqual(readFileSync(f.filename),prior);
});

test('S-139 PCSYNC-12/15 Shelf live work waits on its own asset, while healthy items continue; receive never starts a job',async t=>{
  const a=fixture(t),b=fixture(t),s=a.open(),d=b.open(),item=(await s.admit({filename:'one.md',bytes:Buffer.from('working')})),healthy=(await s.admit({filename:'other.md',bytes:Buffer.from('healthy')}));let rev=transfer(a,b);
  let finish:((value:Awaited<ReturnType<ReturnType<typeof shelfTestAi>['generate']>>)=>void)|undefined;
  const ai=shelfTestAi(()=>new Promise(resolve=>{finish=resolve;})),active=openShelfService(testShelfRoot(b.home),openTestShelfFiles(b.home),{},ai,b.options),running=active.runJob({recipe:'summarize',item_id:item.item_id});
  for(let i=0;i<100&&!finish;i++)await setImmediate();assert.ok(finish);
  (await s.hide(item.item_id));(await s.hide(healthy.item_id));rev=transfer(a,b,rev);
  assert.equal((await d.snapshot()).materials.some(row=>row.item_id===item.item_id),true);assert.equal((await d.snapshot()).materials.some(row=>row.item_id===healthy.item_id),false);
  assert.equal(d.replica().conflicts()[0]!.waiting,true);assert.equal(d.replica().counts().pending,0,'live job is not uploaded');
  finish({text:'completed explicitly',execution:shelfTestReceipt});await running;
  d.replica().retryWaiting!();assert.equal((await d.snapshot()).materials.some(row=>row.item_id===item.item_id),false);assert.equal(d.replica().conflicts().length,0);assert.ok(rev);
});


test('Shelf deletes a never-uploaded binary, a folder and a copy whose stored file is already gone without keeping any of them on this device',async t=>{
 const f=fixture(t),s=f.open(),binary=(await s.admit({filename:'unique.bin',bytes:Buffer.from([255,0,17,128])})),folder=(await s.admitFolder({name:'folder',entries:[{relative:'nested/a.bin',bytes:Buffer.from([1,2,255])}]}));
 const lost=(await s.admit({filename:'lost.bin',bytes:Buffer.from([7,7,7])})),changed=(await s.admit({filename:'changed.bin',bytes:Buffer.from([8,8,8])}));
 rmSync(join(s.root,lost.relative_path));writeFileSync(join(s.root,changed.relative_path),'changed outside Shelf');
 for(const id of [binary.item_id,folder.item_id,lost.item_id,changed.item_id])(await s.deleteCopy(id));
 assert.deepEqual(s.replica().recoveries!(),[]);assert.equal(s.replica().cursor(),0);assert.deepEqual((await s.snapshot()).materials,[]);
 const stored=readFileSync(f.filename,'utf8');for(const bytes of [[255,0,17,128],[1,2,255]])assert.equal(stored.includes(Buffer.from(bytes).toString('base64')),false);
 const deleted=[];for(let next=s.replica().next();next;next=s.replica().next()){assert.equal(next.value,null);deleted.push(next.key);s.replica().acknowledge(next.key,next.operationId,deleted.length);}
 assert.deepEqual(deleted,[binary,folder,lost,changed].map(item=>JSON.stringify(['item',item.item_id])),'every deletion still reaches the other devices');
 const original=(await s.admit({filename:'reject.bin',bytes:Buffer.from([254,22])})),port=f.options.storage,loser=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},undefined,{...f.options,storage:{files:port.files,read:port.read,compareAndSet:()=>false}});
 (await assert.rejects(async ()=>(await loser.deleteCopy(original.item_id)),{code:'plugin.sync_conflict'}));assert.deepEqual(s.readFile(original.item_id).bytes,Buffer.from([254,22]),'CAS failure must not remove the only original file');
});


test('Shelf bounded collection keeps current/shared paths, and checked CAS refuses a file collected after reuse staging',async t=>{
 const f=fixture(t),s=f.open(),item=(await s.admit({filename:'staged.md',bytes:Buffer.from('base')})),old=(await s.writeCopy(item.item_id,'reusable old body',hashBytes(s.readFile(item.item_id).bytes)));
 const oldPath=join(s.root,old.relative_path);(await s.writeCopy(item.item_id,'current complete body',hashBytes(s.readFile(item.item_id).bytes)));const current=s.readFile(item.item_id).bytes;
 const aged=new Date(Date.now()-172800000);utimesSync(oldPath,aged,aged);const filename=join(s.root,'files','unknown-partition');mkdirSync(filename);writeFileSync(join(filename,'must-stay'),'unknown');utimesSync(join(filename,'must-stay'),aged,aged);
 const external=join(f.home,'external.txt');writeFileSync(external,'outside owner');symlinkSync(external,join(s.root,'files','external-link'));
 const port=f.options.storage;let competed=false;
 const racer=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},undefined,{...f.options,storage:{...port,compareAndSetChecked(expected,next,verify){competed=true;s.replica().maintain!();return port.compareAndSetChecked!(expected,next,verify);}}});
 (await assert.rejects(async ()=>(await racer.writeCopy(item.item_id,'reusable old body',hashBytes(current))),{code:'shelf.sync_unavailable'}));assert.equal(competed,true);assert.equal(existsSync(oldPath),false);assert.deepEqual(s.readFile(item.item_id).bytes,current);
 assert.equal(readFileSync(join(filename,'must-stay'),'utf8'),'unknown');assert.equal(readFileSync(external,'utf8'),'outside owner');
 const lost=(await s.admit({filename:'old-delete.bin',bytes:Buffer.from([255,23])})),deletedPath=join(s.root,lost.relative_path);utimesSync(deletedPath,aged,aged);(await s.deleteCopy(lost.item_id));assert.equal(existsSync(deletedPath),false);
 assert.deepEqual(s.replica().recoveries!(),[],'no copy of the deleted file stays behind its physical cleanup');
});

test('Shelf bounded collection advances beyond a large retained prefix across passes and restarts safely',async t=>{
 const f=fixture(t,true),s=f.open(),item=(await s.admit({filename:'current.md',bytes:Buffer.from('Keep current complete bytes')})),directory=join(s.root,'files'),unknown=join(directory,'aaaa_unknown');mkdirSync(unknown);
 for(let index=0;index<5100;index++)writeFileSync(join(unknown,String(index).padStart(5,'0')),'unknown owner path');
 const orphanDirectory=join(directory,'item_zzzzzz_aaaaaaaa');mkdirSync(orphanDirectory);const orphan=join(orphanDirectory,'orphan.bin');writeFileSync(orphan,'old unreferenced bytes');const aged=new Date(Date.now()-172800000);utimesSync(orphan,aged,aged);
 const registration=personalDocumentRegistrations(f.home,f.options.spaceId,'alice',f.options.authorize).find(row=>row.selection.collection_id==='copies')!;assert.ok(registration);
 registration.withReplica(replica=>replica.maintain!());assert.equal(existsSync(orphan),true,'first bounded pass stops before the suffix');
 registration.withReplica(replica=>replica.maintain!());assert.equal(existsSync(orphan),false,'real Host calls reuse the same owner traversal cursor');
 assert.equal(readFileSync(join(unknown,'00000'),'utf8'),'unknown owner path');assert.equal(readFileSync(join(unknown,'05099'),'utf8'),'unknown owner path');assert.equal(s.readFile(item.item_id).bytes.toString(),'Keep current complete bytes');
 const reopened=f.open();reopened.replica().maintain!();assert.equal(reopened.readFile(item.item_id).bytes.toString(),'Keep current complete bytes','a new owner may safely restart traversal');
 // A directory can become a link between bounded passes. Refuse that pass, then restart without getting stuck on the cached path.
 writeFileSync(orphan,'old unreferenced bytes');utimesSync(orphan,aged,aged);
 registration.withReplica(replica=>replica.maintain!());
 const moved=join(f.home,'moved-unknown');renameSync(unknown,moved);symlinkSync(moved,unknown);
 assert.throws(()=>registration.withReplica(replica=>replica.maintain!()),{code:'shelf.sync_unavailable'});
 registration.withReplica(replica=>replica.maintain!());
 assert.equal(existsSync(orphan),false,'a failed cached directory does not permanently starve later candidates');
 assert.equal(readFileSync(join(moved,'00000'),'utf8'),'unknown owner path','the link target stays untouched');
 f.revoke();assert.throws(()=>registration.withReplica(replica=>replica.cursor()),/REVOKED/,'a cached owner cannot outlive its authorization');
});

test('sync file capability enforces declared paths, link refusal, separate grants and revocation',t=>{
 const f=fixture(t);let canRead=true,canWrite=true;
 const files=syncDocumentFiles(f.root,SHELF_OWNER_FILES,()=>{f.options.authorize();if(!canRead)throw new Error('READ_DENIED');},()=>{f.options.authorize();if(!canWrite)throw new Error('WRITE_DENIED');});
 files.create('files/kept.txt',Buffer.from('kept'));
 for(const relative of ['../outside','/tmp/outside','files/../../outside','undeclared/file']){
  assert.throws(()=>files.read(relative), { code: "host.owner_file_invalid" });assert.throws(()=>files.create(relative,Buffer.from('bad')), { code: "host.owner_file_invalid" });assert.throws(()=>files.removeFile(relative), { code: "host.owner_file_invalid" });
 }
 const outside=join(f.home,'outside');writeFileSync(outside,'outside');symlinkSync(outside,join(f.root,'files/link'));
 assert.equal(files.list('files').find(entry=>entry.name==='link')?.kind,'unsafe');
 assert.throws(()=>files.read('files/link'), { code: "host.owner_file_unsafe" });assert.throws(()=>files.removeFile('files/link'), { code: "host.owner_file_unsafe" });
 assert.equal(readFileSync(outside,'utf8'),'outside');
 canWrite=false;assert.throws(()=>files.create('files/denied',Buffer.from('bad')),/WRITE_DENIED/);assert.throws(()=>files.removeFile('files/kept.txt'),/WRITE_DENIED/);
 assert.equal(Buffer.from(files.read('files/kept.txt')!).toString(),'kept');
 canRead=false;assert.throws(()=>files.stat('files/kept.txt'),/READ_DENIED/);assert.throws(()=>files.list('files'),/READ_DENIED/);
 canRead=true;canWrite=true;f.revoke();assert.throws(()=>files.read('files/kept.txt'),/REVOKED/);assert.throws(()=>files.removeFile('files/kept.txt'),/REVOKED/);
 assert.equal(readFileSync(join(f.root,'files/kept.txt'),'utf8'),'kept');
});

test('S-shelf-true-delete a synced shelf keeps the version a run is reading, however old, and reclaims it once the run is over',async t=>{
 const f=fixture(t),started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const ai=shelfTestAi(async()=>{started.resolve();await release.promise;return {text:'summary',execution:shelfTestReceipt};});
 const s=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},ai,f.options);
 const item=await s.admit({filename:'old.md',bytes:Buffer.from('as it was')}),first=join(s.root,item.relative_path);
 const aged=new Date(Date.now()-172800000);utimesSync(first,aged,aged);
 const running=s.runJob({recipe:'summarize',item_id:item.item_id});await started.promise;
 await s.writeCopy(item.item_id,'edited meanwhile');
 f.open().replica().maintain!();
 assert.equal(existsSync(first),true,'another opening of the same shelf sees the run too');
 release.resolve();assert.equal((await running).job.status,'succeeded');
 f.open().replica().maintain!();
 assert.equal(existsSync(first),false);
});

test('S-shelf-true-delete a material being tried cannot be deleted; once the try ends or is stopped it can',async t=>{
 const f=fixture(t);let started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const ai=shelfTestAi(async(_input,control)=>{started.resolve();await Promise.race([release.promise,new Promise((_,reject)=>control.signal!.addEventListener('abort',()=>reject(control.signal!.reason),{once:true}))]);return {text:'tried',execution:shelfTestReceipt};});
 const s=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},ai,f.options);
 const item=await s.admit({filename:'note.md',bytes:Buffer.from('as it was')}),file=join(s.root,item.relative_path);
 const input={prompt:'One line.',kinds:['markdown'] as const,item_ids:[item.item_id]};
 const trial=s.tryRecipe({...input,kinds:[...input.kinds]});await started.promise;
 await assert.rejects(s.deleteCopy(item.item_id),{code:'shelf.busy'});
 await assert.rejects(f.open().deleteCopy(item.item_id),{code:'shelf.busy'},'another opening of the same shelf sees the try too');
 // An upload freezes the copy it reads, so it waits as it does for a job: `canUpload` asks what a delete from another device is asked.
 assert.equal(f.open().replica().next(),null,'sync waits for the try');
 assert.equal(readFileSync(file,'utf8'),'as it was');
 release.resolve();assert.equal((await trial).text,'tried');
 started=Promise.withResolvers();release=Promise.withResolvers();
 const left=new AbortController(),stopped=s.tryRecipe({...input,kinds:[...input.kinds]},{signal:left.signal});await started.promise;
 left.abort(new Error('LEFT'));await assert.rejects(stopped,/LEFT/);
 await s.deleteCopy(item.item_id);assert.equal(existsSync(file),false);
});

test('S-shelf-true-delete C-08 deleting an edited material removes all versions and leaves no copy a run made; sync GC reclaims orphaned files without following links or bypassing revocation',async t=>{
 const f=fixture(t);
 const ai=shelfTestAi();
 const s=openShelfService(testShelfRoot(f.home),openTestShelfFiles(f.home),{},ai,f.options);
 const item=await s.admit({filename:'note.md',bytes:Buffer.from('v1 body')});
 const origPath=join(s.root,item.relative_path);
 const v2=await s.writeCopy(item.item_id,'v2 body',hashBytes(s.readFile(item.item_id).bytes));
 const v2Path=join(s.root,v2.relative_path);
 const v3=await s.writeCopy(item.item_id,'v3 body',hashBytes(s.readFile(item.item_id).bytes));
 const v3Path=join(s.root,v3.relative_path);
 const outcome=await s.runJob({recipe:'summarize',item_id:item.item_id});
 const holding=(text:string)=>readdirSync(s.root,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath,entry.name)).filter(file=>readFileSync(file,'utf8')===text);
 assert.equal(existsSync(origPath),true);assert.equal(existsSync(v2Path),true);assert.equal(existsSync(v3Path),true);
 assert.deepEqual(holding('v3 body'),[v3Path],'the run read the shelf\'s own copy and made none');

 await s.deleteCopy(item.item_id);
 assert.equal(existsSync(join(s.root,'files',item.item_id)),false,'entire files/<item_id> directory must be removed');
 for(const text of ['v1 body','v2 body','v3 body'])assert.deepEqual(holding(text),[],'no copy of a deleted material is left anywhere');
 assert.ok(s.readFile(outcome.result!.item_id).bytes.byteLength>0,'result copy survives material deletion');

 // Aged orphaned files are reclaimed by sync maintain(), while unknown directories and symlinks stay untouched.
 const aged=new Date(Date.now()-172800000);
 const orphanDir=join(s.root,'files','item_orphan99_abcdef01');
 mkdirSync(orphanDir,{recursive:true});
 const orphanFile=join(orphanDir,'stale.md');
 writeFileSync(orphanFile,'orphaned copy');utimesSync(orphanFile,aged,aged);
 const unknownDir=join(s.root,'files','unknown-owner');mkdirSync(unknownDir,{recursive:true});
 const unknownFile=join(unknownDir,'keep.txt');writeFileSync(unknownFile,'unknown-job');utimesSync(unknownFile,aged,aged);
 const external=join(f.home,'external-job.txt');writeFileSync(external,'outside');
 symlinkSync(external,join(s.root,'files','external-link'));

 s.replica().maintain!();
 assert.equal(existsSync(orphanFile),false,'sync maintain must reclaim aged orphaned files');
 assert.equal(readFileSync(unknownFile,'utf8'),'unknown-job');
 assert.equal(readFileSync(external,'utf8'),'outside');

 f.revoke();
 assert.throws(()=>s.replica().maintain!(),/REVOKED/);
});

test('PR-26 / P0-25 C-03 remote Shelf sync apply forces sensitive=true and clears preview_text for credential paths and nested .gnupg folders',async t=>{
 const f=fixture(t),s=f.open();
 const envText=Buffer.from('API_KEY=sk-secret-value-123');
 const envId='item_remote_env_1';
 const envKey=JSON.stringify(['item',envId]);
 const envHash=hashBytes(envText);
 s.replica().receive({
  base:0,
  key:envKey,
  operationId:'op-remote-env',
  revision:1,
  value:{
   format:1,
   spaceId:f.options.spaceId,
   jobs:[],
   items:[{
    record:{
     item_id:envId,group:'material',kind:'text',name:'.env',mime:'text/plain',size_bytes:envText.byteLength,
     origin_hash:envHash,copy_hash:envHash,hidden:false,created_at:'2026-12-10T00:00:00.000Z',
     source_item_id:null,source_item_ids:[],job_id:null,preview_text:'API_KEY=sk-secret-value-123',status:'done',children:[],
    },
    files:[{relative:'.env',digest:envHash,size:envText.byteLength,data:envText.toString('base64')}],
   }],
  },
 });
 const envItem=s.findItem(envId)!;
 assert.equal(envItem.sensitive,true);
 assert.equal(envItem.preview_text,null);
 assert.equal(s.replica().next(),null,'forced-sensitive remote item must not be re-observed for upload');

 const gpgBytes=Buffer.from('gpg-secret-ring');
 const gpgHash=hashBytes(gpgBytes);
 const folderHash=createHash('sha256').update(`.gnupg/secring.gpg:${gpgHash}\n`).digest('hex');
 const folderId='item_remote_gnupg_1';
 const folderKey=JSON.stringify(['item',folderId]);
 s.replica().receive({
  base:0,
  key:folderKey,
  operationId:'op-remote-gnupg',
  revision:2,
  value:{
   format:1,
   spaceId:f.options.spaceId,
   jobs:[],
   items:[{
    record:{
     item_id:folderId,group:'material',kind:'folder',name:'backup',mime:'inode/directory',size_bytes:gpgBytes.byteLength,
     origin_hash:folderHash,copy_hash:folderHash,hidden:false,created_at:'2026-12-10T00:00:00.000Z',
     source_item_id:null,source_item_ids:[],job_id:null,preview_text:'leaked-preview',status:'done',
     children:[{relative:'.gnupg/secring.gpg',name:'secring.gpg',kind:'file',size_bytes:gpgBytes.byteLength}],
    },
    files:[{relative:'.gnupg/secring.gpg',digest:gpgHash,size:gpgBytes.byteLength,data:gpgBytes.toString('base64')}],
   }],
  },
 });
 const folderItem=s.findItem(folderId)!;
 assert.equal(folderItem.sensitive,true);
 assert.equal(folderItem.preview_text,null);
 assert.equal(s.replica().next(),null,'forced-sensitive remote folder must not be re-observed for upload');

 // An entry of several segments can start at the folder's own name.
 const tokenBytes=Buffer.from('token'),tokenHash=hashBytes(tokenBytes),configId='item_remote_gcloud_1';
 const configHash=createHash('sha256').update(`gcloud/access_tokens.db:${tokenHash}\n`).digest('hex');
 s.replica().receive({
  base:0,
  key:JSON.stringify(['item',configId]),
  operationId:'op-remote-gcloud',
  revision:3,
  value:{
   format:1,
   spaceId:f.options.spaceId,
   jobs:[],
   items:[{
    record:{
     item_id:configId,group:'material',kind:'folder',name:'.config',mime:'inode/directory',size_bytes:tokenBytes.byteLength,
     origin_hash:configHash,copy_hash:configHash,hidden:false,created_at:'2026-12-10T00:00:00.000Z',
     source_item_id:null,source_item_ids:[],job_id:null,preview_text:'leaked-preview',status:'done',
     children:[{relative:'gcloud/access_tokens.db',name:'access_tokens.db',kind:'file',size_bytes:tokenBytes.byteLength}],
    },
    files:[{relative:'gcloud/access_tokens.db',digest:tokenHash,size:tokenBytes.byteLength,data:tokenBytes.toString('base64')}],
   }],
  },
 });
 assert.equal(s.findItem(configId)!.sensitive,true);
 assert.equal(s.findItem(configId)!.preview_text,null);
});
