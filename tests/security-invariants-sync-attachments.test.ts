import { syncRefusal } from './fixtures/sync-refusal.js';
import { syncRoundResponse } from './fixtures/sync-round.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,statSync,existsSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createArtifactSyncContent} from '@molis-ai/molis-work-module-artifacts';
import {PersonalSync,syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {openBaselineHomeSqlite} from '@molis-ai/molis-work-storage';
import {SYNC_STORE_BASELINE} from '@molis-ai/molis-work-module-sync-replication';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const key=JSON.stringify(['project','artifact','file']);
const value=(payload:unknown)=>({project:{id:'project',title:'File'},artifact:{format:1,spaceId:'space-alice',projectId:'project',identity:{artifact_id:'file'},versions:[{version:1,artifact_type_id:'io.molis.work.document',payload}]}});
test('S-126 PCSYNC-11/13 owner projects raw file bytes and large bodies without changing immutable payloads',async()=>{
  const codec=createArtifactSyncContent('space-alice'),file=Buffer.alloc(700000,31),original=value({content:'正文'.repeat(100000),original_file:{filename:'image.jpg',mime:'image/jpeg',data_base64:file.toString('base64')}});
  const encoded=codec.encode(key,original);assert.equal(encoded.blobs.length,2);assert.ok(JSON.stringify(encoded.value).includes('"artifact":{"format":2,"spaceId":"space-alice"'),'the attached encoding says 2, in its place on the wire');assert.ok(encoded.blobs.some(b=>Buffer.from(b.bytes).equals(file)));assert.ok(Buffer.byteLength(JSON.stringify(encoded.value))<512*1024);
  const restored=await codec.decode(key,encoded.value,async ref=>{const source=encoded.blobs.find(b=>b.digest===ref.digest&&b.size===ref.size);assert.ok(source);return source.bytes;});
  assert.deepEqual(restored,original);assert.equal(original.artifact.format,1,'no mutation of the owner snapshot');
  const empty=value({original_file:{filename:'empty.bin',mime:'application/octet-stream',data_base64:''}}),projected=codec.encode(key,empty);
  assert.deepEqual(await codec.decode(key,projected.value,async ref=>projected.blobs.find(b=>b.digest===ref.digest)!.bytes),empty,'an empty imported file remains portable without a zero-byte reservation');
  await assert.rejects(()=>codec.decode(key,encoded.value,async()=>Buffer.from('corrupt')),{code:'artifacts.artifact.hash_mismatch',text_key:'common.error.invalid'});
});

test("QEA-80: sync carries exact v1 TextRef import warnings with their fixed versions", async () => {
  const codec = createArtifactSyncContent("space-alice");
  const original = value({ content: "First import", warnings: [{ key: "workbench.import.warning-html-snapshot" }] });
  const first = { ...original.artifact.versions[0]!, schema_version: 1 };
  const second = { ...first, version: 2, schema_version: 1, payload: {
    content: "Later import", warnings: [{ key: "workbench.import.remaining-files", args: [{ name: "count", kind: "number", number: 626 }] }],
  } };
  const snapshot = { ...original, artifact: { ...original.artifact, versions: [first, second] } };
  const encoded = codec.encode(key, snapshot);
  const restored = await codec.decode(key, encoded.value, async ref => encoded.blobs.find(blob => blob.digest === ref.digest)!.bytes);
  assert.deepEqual(restored, snapshot);
});

for(const version of [1,2,3,4])test(`S-126 PCSYNC-12 SLIM-05: the sync store opens idempotently for v${version} preserving policy and refuses foreign space (C-11) byte-intact`,t=>{
  const home=mkdtempSync(join(tmpdir(),'molis-sync-v1-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  ensureStorageSpace(home,personalStorageSpace('https://auth.example.test','work','alice'));
  const current=SYNC_STORE_BASELINE.schema;
  const schema=version<=SYNC_STORE_BASELINE.version?`${current}; DROP TABLE sync_blob_parts;`:current,old=openBaselineHomeSqlite(home,'sync',{version,schema});
  old.prepare('INSERT INTO sync_policy VALUES(1,?)').run('{"preserved":true}');old.close();
  const reopened=openBaselineHomeSqlite(home,'sync',SYNC_STORE_BASELINE);
  try{
    assert.ok(JSON.stringify(reopened.prepare('SELECT * FROM sync_policy').get()).includes('preserved'));
    assert.ok(reopened.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_blob_parts'").get());
  }finally{reopened.close();}
  const foreignHome=mkdtempSync(join(tmpdir(),'molis-sync-foreign-'));t.after(()=>rmSync(foreignHome,{recursive:true,force:true}));
  ensureStorageSpace(foreignHome,personalStorageSpace('https://auth.example.test','work','bob'));
  const foreignDb=openBaselineHomeSqlite(foreignHome,'sync',SYNC_STORE_BASELINE);foreignDb.close();
  const path=join(home,'sync','sync.db');
  const foreignBytes=readFileSync(join(foreignHome,'sync','sync.db'));
  writeFileSync(path,foreignBytes);
  for(const suffix of ['-wal','-shm'])if(existsSync(path+suffix))rmSync(path+suffix,{force:true});
  assert.throws(()=>openBaselineHomeSqlite(home,'sync',SYNC_STORE_BASELINE),/SPACE_OWNERSHIP_MISMATCH/u);
  assert.deepEqual(readFileSync(path),foreignBytes);
});

test('S-126 PCSYNC-06/12 revocation during a file download prevents late cache and owner writes',async t=>{
  const home=mkdtempSync(join(tmpdir(),'molis-blob-revoke-'));t.after(()=>rmSync(home,{recursive:true,force:true}));const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const bytes=Buffer.from('private content'),digest=createHash('sha256').update(bytes).digest('hex'),reference={digest,size:bytes.length};let active=true,commits=0;
  const selection={plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'};
  const replica={cursor:()=>0,next:()=>null,receive:()=>{commits++;},acknowledge(){throw new Error('no upload expected');},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}};
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){if(!active)throw new Error('REVOKED');},async accessToken(){return 'synthetic';}},registrations:[{selection,title:'Files',content:{encode:value=>({value,blobs:[]}),async decode(_key,value,read){await read(reference);return value;}},async refresh(){},async prepare(){},withReplica:run=>run(replica)}],fetch:async input=>{
    const path=new URL(String(input)).pathname;
    if(path==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},1);
    if(path==='/v1/policy')return Response.json({spaceId:space.spaceId,revision:1,selections:[selection]});
    if(path==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
    if(path==='/v1/changes')return Response.json({events:[{operationId:'saved',key:'file',base:0,revision:1,value:{},attachments:[reference]}],more:false});
    if(path==='/v1/blobs/status')return Response.json({...reference,ready:true,parts:[{part:0,checksum:digest}]});
    assert.equal(path,'/v1/blobs/chunk');active=false;return new Response(bytes);
  }});t.after(()=>client.close());await client.run();assert.throws(()=>client.status(),/REVOKED/);
  assert.equal(commits,0);const db=openBaselineHomeSqlite(home,'sync',SYNC_STORE_BASELINE);try{assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_blob_parts').get()!.n,0);}finally{db.close();}
});

test('PCSYNC-OPT-08 a 50 MB ordinary attachment resumes from private files without filling SQLite',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const home=mkdtempSync(join(tmpdir(),'molis-file-stage-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const size=50_000_000,chunk=4*1024*1024,hash=createHash('sha256');
  const partBytes=(part:number)=>Buffer.alloc(Math.min(chunk,size-part*chunk),part+1);
  const parts=Array.from({length:Math.ceil(size/chunk)},(_,part)=>{
    const bytes=partBytes(part);hash.update(bytes);
    return {part,checksum:createHash('sha256').update(bytes).digest('hex')};
  });
  const reference={size,digest:hash.digest('hex')};
  const selection={plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'};
  const namespace=syncNamespace(selection),scope={spaceId:space.spaceId,revision:1,selections:[selection]};
  const stage=join(home,'sync','staging','v1',createHash('sha256').update(namespace).digest('hex'),reference.digest);
  let downloaded=0,applied=false,ready=false,active=0,peak=0;
  const create=()=>new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
    registrations:[{selection,title:'Files',async refresh(){},async prepare(){if(!ready)throw new Error('Missing owner dependency');},
      content:{encode(value){return {value,blobs:[]};},async decode(_key,_value,read){
        assert.equal(createHash('sha256').update(await read(reference)).digest('hex'),reference.digest);return {};
      }},
      withReplica:run=>run({cursor:()=>applied?1:0,next:()=>null,receive(){applied=true;},acknowledge(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],
    fetch:async input=>{
      const url=new URL(String(input));
      if(url.pathname==='/v1/round')return syncRoundResponse(scope,1);
      if(url.pathname==='/v1/changes')return Response.json({events:[{key:'file',base:0,operationId:'remote',revision:1,value:{},attachments:[reference]}],more:false});
      if(url.pathname==='/v1/blobs/status')return Response.json({...reference,ready:true,parts});
      assert.equal(url.pathname,'/v1/blobs/chunk');
      downloaded++;peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;return new Response(partBytes(Number(url.searchParams.get('part'))));
    }});
  const first=create();
  try{await first.run();assert.equal(applied,false);}finally{first.close();}
  assert.equal(downloaded,parts.length);
  assert.equal(peak,4);
  assert.ok(statSync(join(home,'sync','sync.db')).size<1_000_000);
  assert.equal(statSync(join(stage,'0')).mode & 0o777,0o600);
  ready=true;t.mock.timers.tick(15_000);
  const resumed=create();
  try{await resumed.run();assert.equal(resumed.status().error,null);}finally{resumed.close();}
  assert.ok(applied);
  assert.equal(downloaded,parts.length,'restart reused the staged parts');
  assert.equal(existsSync(stage),false,'a committed owner releases the stage');
});
test('S-126 PCSYNC-01/11 owner rejects foreign space, project or identity before reading bytes',async()=>{
  const codec=createArtifactSyncContent('space-alice'),encoded=codec.encode(key,value({original_file:{data_base64:Buffer.from('bytes').toString('base64'),filename:'x',mime:'application/octet-stream'}}));
  for(const change of [(v:ReturnType<typeof value>)=>v.artifact.spaceId='space-bob',(v:ReturnType<typeof value>)=>v.project.id='other',(v:ReturnType<typeof value>)=>v.artifact.identity.artifact_id='other']){
    const input=structuredClone(encoded.value) as ReturnType<typeof value>;change(input);let reads=0;
    await assert.rejects(()=>codec.decode(key,input,async()=>{reads++;return new Uint8Array();}),{code:'artifacts.artifact.scope_invalid',text_key:'common.error.invalid'});assert.equal(reads,0);
  }
  assert.throws(()=>codec.encode(key,value({original_file:{data_base64:'not base64',filename:'x',mime:'x'}})),{code:'artifacts.artifact.payload_invalid',text_key:'common.error.invalid',message:/Invalid base64 in synced original/});
});
test('S-126 PCSYNC-11 common coordinator rejects an undeclared body reference before network or owner commit',async t=>{
  const home=mkdtempSync(join(tmpdir(),'molis-blob-scope-'));t.after(()=>rmSync(home,{recursive:true,force:true}));const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'},namespace=syncNamespace(selection),codec=createArtifactSyncContent('space-alice');
  const encoded=codec.encode(key,value({original_file:{filename:'x',mime:'x',data_base64:Buffer.from('saved').toString('base64')}}));let commits=0,blobRequests=0;
  const replica={cursor:()=>0,next:()=>null,receive:()=>{commits++;},acknowledge(){throw new Error('no upload expected');},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}};
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},registrations:[{selection,title:'Files',content:codec,async refresh(){},async prepare(){},withReplica:run=>run(replica)}],fetch:async input=>{
    const url=new URL(String(input));if(url.pathname.startsWith('/v1/blobs'))blobRequests++;
    if(url.pathname==='/v1/round')return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},1);
    if(url.pathname==='/v1/policy')return Response.json({spaceId:space.spaceId,revision:1,selections:[selection]});
    if(url.pathname==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
    assert.equal(url.searchParams.get('namespace'),namespace);return Response.json({events:[{operationId:'saved',key,base:0,revision:1,value:encoded.value,attachments:[]}],more:false});
  }});t.after(()=>client.close());await client.run();assert.ok(client.status().error?.some(problem=>problem.details?.reasons?.includes('sync.attachment_undeclared')));assert.equal(commits,0);assert.equal(blobRequests,0);
});

test('PCSYNC-OPT-08 staging keeps sync.db under 1 MB across 24 MiB downloads and reports byte transfer progress',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  const home=mkdtempSync(join(tmpdir(),'molis-blob-progress-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const size=24*1024*1024,chunk=4*1024*1024;
  const partBytes=(part:number)=>Buffer.alloc(Math.min(chunk,size-part*chunk),part+11);
  const hasher=createHash('sha256');
  const parts=Array.from({length:Math.ceil(size/chunk)},(_,part)=>{const b=partBytes(part);hasher.update(b);return {part,checksum:createHash('sha256').update(b).digest('hex')};});
  const reference={size,digest:hasher.digest('hex')};
  const selection={plugin_uuid:'88786006-24e0-4fd7-97a2-3423cf0db339',collection_id:'large'};
  const scope={spaceId:space.spaceId,revision:1,selections:[selection]};
  let applied=false,seenProgress=false;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
    registrations:[{selection,title:'Large',async refresh(){},async prepare(){},
      content:{encode(v){return {value:v,blobs:[]};},async decode(_k,_v,read){const b=await read(reference);assert.equal(createHash('sha256').update(b).digest('hex'),reference.digest);return {};}},
      withReplica:run=>run({cursor:()=>applied?1:0,next:()=>null,receive(){applied=true;},acknowledge(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],
    fetch:async input=>{
      const url=new URL(String(input));
      if(url.pathname==='/v1/round')return syncRoundResponse(scope,1);
      if(url.pathname==='/v1/changes')return Response.json({events:[{key:'big',base:0,operationId:'op1',revision:1,value:{},attachments:[reference]}],more:false});
      if(url.pathname==='/v1/blobs/status')return Response.json({...reference,ready:true,parts});
      const transfer=client.indicatorStatus().transfer;
      if(transfer&&transfer.total===size)seenProgress=true;
      return new Response(partBytes(Number(url.searchParams.get('part'))));
    }});
  t.after(()=>client.close());
  await client.run();
  assert.equal(client.status().error,null);
  assert.equal(applied,true);
  assert.equal(seenProgress,true,'byte-level attachment progress is reported during transfer');
  assert.equal(client.indicatorStatus().transfer,null,'transfer progress clears after cycle');
  assert.ok(statSync(join(home,'sync','sync.db')).size<1_000_000,'24 MiB download keeps sync.db under 1 MB');
});

test('T3 ignore and cursor dispositions advance the stream before attachment work', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-attachment-echo-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const selection = {plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'};
  const reference = {digest:createHash('sha256').update('x').digest('hex'),size:1};
  const events = ['ignore', 'cursor'].map((key, i) => ({key, operationId:key, base:0, revision:i+1, value:{}, attachments:[reference]}));
  let decodes = 0, prepares = 0, refreshes = 0, downloads = 0, cursor = 0;
  const replica = {
    inspectReceive(event: {key:string}) { return event.key === 'ignore' ? 'ignore' : 'cursor'; },
    cursor: () => cursor, next: () => null, acknowledge() {},
    receive(event: {revision:number}) { cursor = event.revision; },
    counts: () => ({pending:0, conflicts:0}), conflicts: () => [], resolve() {},
  };
  const client = new PersonalSync({home, spaceId:space.spaceId, endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal, assertCurrent() {}, async accessToken() { return 'test'; }},
    registrations:[{selection, title:'Files', withReplica:run => run(replica),
      async prepare() { prepares++; }, async refresh() { refreshes++; },
      content:{encode:(_key,value) => ({value,blobs:[]}), async decode(_key,value,read) { decodes++; await read(reference); return value; }}}],
    async fetch(input) {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/round') return syncRoundResponse({spaceId:space.spaceId,revision:1,selections:[selection]},2);
      if (path === '/v1/changes') return Response.json({events,more:false});
      downloads++;
      if (path === '/v1/blobs/status') return Response.json({...reference,ready:true,parts:[{part:0,checksum:reference.digest}]});
      return new Response('x');
    }});
  t.after(() => client.close());
  await client.run();
  assert.equal(client.status().error, null);
  assert.deepEqual({decodes,prepares,downloads,cursor,refreshes}, {decodes:0,prepares:0,downloads:0,cursor:2,refreshes:2});
});

test('T3 sync writers use WAL and NORMAL on existing and reopened connections', async t => {
  const {openSyncDatabase} = await import('@molis-ai/molis-work-module-sync-replication/testing');
  const home = mkdtempSync(join(tmpdir(), 'sync-wal-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  ensureStorageSpace(home, personalStorageSpace('https://auth.example.test', 'work', 'alice'));
  const original = openBaselineHomeSqlite(home, 'sync', SYNC_STORE_BASELINE);
  original.exec('PRAGMA journal_mode=DELETE');
  original.close();
  for (let round = 0; round < 2; round++) {
    const db = openSyncDatabase(home);
    try {
      assert.deepEqual([db.prepare('PRAGMA journal_mode').get()?.journal_mode, db.prepare('PRAGMA synchronous').get()?.synchronous], ['wal', 1]);
    } finally { db.close(); }
  }
});

test('T3 an attachment write receipt skips only its own echo on a replica without inspection', async t => {
  const home = mkdtempSync(join(tmpdir(), 'sync-write-echo-'));
  t.after(() => rmSync(home, {recursive:true, force:true}));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const selection = {plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'};
  const policy = {spaceId:space.spaceId,revision:1,selections:[selection]};
  const bytes = Buffer.from('owner file');
  const ref = {digest:createHash('sha256').update(bytes).digest('hex'), size:bytes.length};
  const mine = {key:'file', operationId:'upload', base:0, value:'owner'};
  const prepared:string[] = [], decoded:string[] = [], applied:string[] = [], pulls:number[] = [];
  let settled = false, downloads = 0;
  const client = new PersonalSync({home, spaceId:space.spaceId, endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal, assertCurrent() {}, async accessToken() { return 'test'; }},
    registrations:[{selection, title:'Files', async refresh() {}, async prepare(event) { prepared.push(event.key); },
      withReplica:run => run({cursor:() => 0, next:() => settled ? null : mine, acknowledge() { settled=true; },
        receive(event) { applied.push(event.key); }, counts:() => ({pending:Number(!settled),conflicts:0}), conflicts:() => [], resolve() {}}),
      content:{encode:() => ({value:'wire',blobs:[{...ref,bytes}]}),
        async decode(key,value,read) { decoded.push(key); if (key === mine.key) await read(ref); return value; }}}],
    async fetch(input, init) {
      const url = new URL(String(input));
      if (url.pathname === '/v1/round') return syncRoundResponse(policy, settled ? 2 : 0);
      if (url.pathname === '/v1/quota') return Response.json({limitBytes:100000000,usedBytes:ref.size});
      if (url.pathname === '/v1/blobs/status' || url.pathname === '/v1/blobs/reserve') {
        if (url.pathname === '/v1/blobs/status') downloads++;
        return Response.json({...ref,ready:true,parts:[{part:0,checksum:ref.digest}]});
      }
      if (url.pathname === '/v1/blobs/chunk') { downloads++; return new Response(bytes); }
      assert.equal(url.pathname, '/v1/changes');
      if (init?.method === 'POST') return Response.json({accepted:true,revision:2});
      pulls.push(Number(url.searchParams.get('after')));
      return Response.json({events:[{...mine,key:'peer',operationId:'remote',revision:1},
        {...mine,value:'wire',attachments:[ref],revision:2}],more:false});
    }});
  t.after(() => client.close());
  await client.run();
  await client.run();
  assert.equal(client.status().error,null);
  assert.deepEqual({downloads,decoded,prepared,applied,pulls}, {downloads:0,decoded:['peer'],prepared:['peer'],applied:['peer'],pulls:[0]});
});

test("PCSYNC stored originals must arrive intact before the version can be used", async t => {
  const { storeArtifactOriginal, artifactOriginalPath, ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } = await import("@molis-ai/molis-work-module-artifacts");
  const home = mkdtempSync(join(tmpdir(), "sync-file-")), other = join(home, "receive");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bytes = Buffer.alloc(ARTIFACT_ORIGINAL_INLINE_MAX_BYTES + 1, 27), path = join(home, "source");
  writeFileSync(path, bytes);
  const ref = await storeArtifactOriginal(home, "project", path);
  const input = value({ original_file: { ...ref, filename: "data.bin", mime: "application/octet-stream" } });
  const send = createArtifactSyncContent("space-alice", { home, authorize() {} });
  const receive = createArtifactSyncContent("space-alice", { home: other, authorize() {} });
  const encoded = await send.encodeAsync!(key, input);
  const target = artifactOriginalPath(other, "project", ref.sha256);
  await assert.rejects(receive.decode(key, encoded.value, async r => r.digest === ref.sha256 ? Buffer.alloc(r.size) : encoded.blobs.find(b => b.digest === r.digest)!.bytes), { code: "artifacts.artifact.hash_mismatch" });
  assert.equal(existsSync(target), false);
  assert.deepEqual(await receive.decode(key, encoded.value, async r => encoded.blobs.find(b => b.digest === r.digest)!.bytes), input);
  assert.ok(readFileSync(target).equals(bytes));
  rmSync(artifactOriginalPath(home, "project", ref.sha256));
  await assert.rejects(send.encodeAsync!(key, input), { code: "ENOENT" });
});

test('an explicit retry resumes the already verified versions of a multi-file item across transfer windows',async t=>{
  const home=mkdtempSync(join(tmpdir(),'molis-retry-stage-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const selection={plugin_uuid:'30ac5619-cf4d-4d32-84fd-5da9c840d5bb',collection_id:'files'};
  const namespace=syncNamespace(selection),scope={spaceId:space.spaceId,revision:1,selections:[selection]};
  const versions=Array.from({length:40},(_,i)=>Buffer.from('version '+i));
  const attachments=versions.map(bytes=>({size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')}));
  const event={key:'file',base:0,operationId:'remote',revision:1,value:{},attachments};
  const downloads:string[]=[];
  let received:unknown;
  const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',
    authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic';}},
    registrations:[{selection,title:'Files',async refresh(){},async prepare(){},
      content:{encode(value){return {value,blobs:[]};},async decode(_key,_value,read){
        const bodies:string[]=[];
        for(const ref of attachments) bodies.push(Buffer.from(await read(ref)).toString());
        return bodies;
      }},
      withReplica:run=>run({cursor:()=>received?1:0,next:()=>null,receive(item){received=item.value;},acknowledge(){},counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}})}],
    fetch:async input=>{
      const url=new URL(String(input));
      if(url.pathname==='/v1/round')return syncRoundResponse(scope,1);
      if(url.pathname==='/v1/changes')return Response.json({events:[event],more:false});
      const index=attachments.findIndex(ref=>ref.digest===url.searchParams.get('digest')),ref=attachments[index]!;
      if(url.pathname==='/v1/blobs/status')return Response.json({...ref,ready:true,parts:[{part:0,checksum:ref.digest}]});
      assert.equal(url.pathname,'/v1/blobs/chunk');
      downloads.push(ref.digest);
      return new Response(versions[index]);
    }});
  t.after(()=>client.close());
  await client.run();
  await assert.rejects(client.retryItem(namespace,event.key,'download'),syncRefusal('sync.attachment_pending'));
  assert.equal(received,undefined);
  await client.retryItem(namespace,event.key,'download');
  assert.deepEqual(received,versions.map(bytes=>bytes.toString()));
  assert.deepEqual(downloads,attachments.map(ref=>ref.digest),'no verified version was requested twice');
  assert.deepEqual(client.status().collections[0]?.failures,[]);
});
