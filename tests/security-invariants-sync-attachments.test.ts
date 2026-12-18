import { syncRefusal } from './fixtures/sync-refusal.js';
import { syncRoundResponse } from './fixtures/sync-round.js';
import { personalSyncFixture } from './fixtures/personal-sync-coordinator.js';
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {mkdtempSync,rmSync,statSync,existsSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ARTIFACT_PRODUCER,ArtifactsModule,createArtifactReplication,createArtifactSyncContent,libraryBodyOf,libraryBytesBodyOf,libraryOriginalAsset} from '@molis-ai/molis-work-module-artifacts';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {PersonalSync,syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {ensureStorageSpace,openAssetBlobStore,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {openBaselineHomeSqlite} from '@molis-ai/molis-work-storage';
import {SYNC_STORE_BASELINE} from '@molis-ai/molis-work-module-sync-replication';
import {createPersonalArtifactRegistration,LocalProjectDatabase,openProjectVersionStores} from '@molis-ai/molis-work-app-local-host';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {createHash,randomUUID} from 'node:crypto';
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

test("PCSYNC an inline row naming an original it does not hold is neither sent nor taken", async () => {
  const codec = createArtifactSyncContent("space-alice");
  // Since batch 111-3b only a body the 成果库 keeps itself names an original over 6 MB, kept beside it as its own asset.
  const input = value({ content: "正文", original_file: { filename: "data.bin", mime: "application/octet-stream", sha256: "a".repeat(64), size_bytes: 6_000_001 } });
  assert.throws(() => codec.encode(key, input), { code: "artifacts.artifact.content_invalid" });
  await assert.rejects(codec.decode(key, input, async () => assert.fail("nothing to read")), { code: "artifacts.artifact.content_invalid" });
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

// Batch 111-3b: a version the 成果库 keeps the body of itself syncs as its row, a reference, with the body as an attachment of the line's event.
// Each case sends one such line from one Home to another through the Host's own 成果库 registration, step by step as the engine does: decode
// (which keeps the body), then prepare and receive (which apply the row).
const LIBRARY_DOCUMENT={title:'季度纪要',content:'# 季度纪要\n\n本季度完成迁移。',format:'markdown',source:'file',source_id:'notes-1',warnings:[]};
const sha256=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
type LibraryWire={artifact:{format:number;versions:Array<Record<string,unknown>&{payload:{body:{digest:string;size:number};file:{digest:string;size:number}|null}}>}};

/**
 * `original`: the line's document is a file over 6 MB, whose body names it and whose bytes the source keeps beside it as their own asset.
 * `picture`: the line's version keeps its body as bytes of the row's media type, as a restore from a bundle keeps a picture; the row keeps the
 * 成果库's own type, so the target takes it without a producer installed (what this covers is the body, not the producer).
 */
async function libraryBodyLine(t:TestContext,{targetProject=true,original,picture}:{targetProject?:boolean;original?:Buffer;picture?:Buffer}={}){
  const f=personalSyncFixture(t),[source,target]=f.homes as [string,string];
  const project=await withMolisWorkProjectCatalog({homeDirectory:source},catalog=>catalog.createProject({display_name:'资料正文',actor_id:'alice'}));
  const received=targetProject?await withMolisWorkProjectCatalog({homeDirectory:target},catalog=>
    catalog.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},()=>{})):null;
  // The source keeps the body first, then registers the reference to it, as a writer of library-kept versions does.
  const version_uuid=randomUUID(),version={project_id:project.project_id,version_uuid,artifact_id:'document-1'};
  const file=original&&{asset:libraryOriginalAsset(version,'application/octet-stream'),bytes:original};
  const document=file?{...LIBRARY_DOCUMENT,format:'file',original_file:{filename:'scan.bin',mime:'application/octet-stream',sha256:sha256(file.bytes),size_bytes:file.bytes.length}}:LIBRARY_DOCUMENT;
  const body=picture?libraryBytesBodyOf({...version,media_type:'image/png'},picture):libraryBodyOf(version,document);
  if(file)await openAssetBlobStore(source).put({...file.asset,content:file.bytes});
  await openAssetBlobStore(source).put(body.asset);
  const db=new LocalProjectDatabase(project.database_path);
  let artifact;
  try{
    const ports={db:db.db,appendEvent:(event:Parameters<typeof db.appendEvent>[0])=>db.appendEvent(event),eventCursor:(id:string)=>db.eventCursor(id)};
    new ArtifactsModule(ports).commands.registerVersion({project_id:project.project_id,actor_id:'alice',artifact_id:'document-1',version:1,version_uuid,
      artifact_type_id:IMPORTED_DOCUMENT_TYPE,schema_version:1,producer:ARTIFACT_PRODUCER,content:body.content,origin:{kind:'imported',file_name:picture?'封面.png':'季度纪要.md'},
      title:'季度纪要',media_type:picture?'image/png':'text/markdown'});
    artifact=createArtifactReplication(db.db,{spaceId:f.space.spaceId,projectId:project.project_id,authorize(){}},ports).read('document-1')!;
  }finally{db.close();}
  let active=true,fence=-1;
  const check=()=>{if(!active)throw new Error('REVOKED');};
  // The target's catalog is asked only at each asset's write fence, once its bytes are staged: the place to revoke for that case. `fence`
  // is how many such writes pass first (an original is written before its body).
  const withCatalog:typeof withMolisWorkProjectCatalog=(options,run)=>{if(fence===0)active=false;else if(fence>0)fence--;return withMolisWorkProjectCatalog(options,run);};
  const upload=createPersonalArtifactRegistration(source,f.space.spaceId,'alice',()=>{},withMolisWorkProjectCatalog).registration;
  const download=createPersonalArtifactRegistration(target,f.space.spaceId,'alice',check,withCatalog).registration;
  await download.refresh();
  const key=JSON.stringify([project.project_id,'artifact','document-1']),value={project:{id:project.project_id,title:project.display_name},artifact};
  const encoded=await upload.content!.encodeAsync!(key,value);
  const store=openAssetBlobStore(target),asset=body.asset.asset_uuid;
  const serve=(ref:{digest:string;size:number})=>{const blob=encoded.blobs.find(row=>row.digest===ref.digest&&row.size===ref.size);assert.ok(blob);return blob.bytes;};
  const row=()=>{
    if(!received)return null;
    const library=new LocalProjectDatabase(received.database_path,{existingOnly:true});
    try{return openProjectVersionStores(library).artifacts.query.getArtifactVersion(project.project_id,{version_uuid});}finally{library.close();}
  };
  /** Nothing of the line was kept: no body, no original, no file, nothing staged, no row. */
  const nothingKept=(what:string)=>{
    for(const uuid of [asset,...file?[file.asset.asset_uuid]:[]]){
      assert.equal(store.record(uuid),null,what);
      assert.equal(existsSync(join(target,'blobs',uuid.slice(0,2),uuid)),false,what);
    }
    assert.deepEqual(existsSync(join(target,'blobs','.staging'))?readdirSync(join(target,'blobs','.staging')):[],[],what);
    assert.equal(row(),null,what);
  };
  const apply=async(decoded:unknown)=>{
    const event={key,operationId:'library-body',deviceId:'source',base:0,revision:1,value:decoded};
    await download.prepare!(event);
    download.withReplica(replica=>replica.receive(event));
  };
  return {key,value,encoded,body,asset,file,store,upload,download,serve,row,nothingKept,apply,source,
    revoke:()=>{active=false;},restore:()=>{active=true;fence=-1;},revokeAtFence:(passing=0)=>{fence=passing;}};
}

test('S-126 PCSYNC-15 a library-kept body travels only as an attachment of its line, and is kept before the row is applied',{timeout:60_000},async t=>{
  const line=await libraryBodyLine(t),bytes=Buffer.from(line.body.asset.content);
  const wire=line.encoded.value as LibraryWire;
  assert.equal(wire.artifact.format,2,'the line goes out in the attached encoding');
  assert.deepEqual(wire.artifact.versions.map(version=>[version.content_kind,version.content_ref,version.payload]),
    [['reference',line.asset,{body:{digest:sha256(bytes),size:bytes.length},file:null}]],'the row stays a reference; the attachment is the body it records');
  assert.deepEqual(line.encoded.blobs.map(blob=>Buffer.from(blob.bytes)),[bytes]);
  assert.equal(JSON.stringify(wire).includes('本季度完成迁移'),false,'the body never rides inline');
  assert.throws(()=>line.upload.content!.encode(line.key,line.value),{code:'artifacts.artifact.content_invalid',text_key:'workbench.artifacts.error.version-unavailable'},
    'a synchronous projection cannot send the row without its body');
  let reads=0;
  const decoded=await line.download.content!.decode(line.key,line.encoded.value,async ref=>{
    reads++;
    line.nothingKept('nothing is kept while the body downloads');
    return line.serve(ref);
  });
  assert.equal(reads,1);
  assert.deepEqual(decoded,line.value,'the line arrives as the journal holds it: a reference, without its body');
  const kept=line.store.record(line.asset);
  assert.deepEqual(kept&&[kept.owner,kept.partition_id,kept.object_id,kept.media_type,kept.sha256,kept.size,kept.local],
    ['system.artifacts',line.value.project.id,'document-1','application/json',sha256(bytes),bytes.length,true]);
  assert.equal(line.row(),null,'the body is kept before the row');
  await line.apply(decoded);
  assert.equal(line.row()?.content_ref,line.asset);
  assert.ok(Buffer.from(line.store.bytesSync(line.asset)).equals(bytes));
  // The same line again (archived, or with a later version) does not ask for a body this Home already keeps.
  assert.deepEqual(await line.download.content!.decode(line.key,line.encoded.value,async()=>assert.fail('a kept body is not downloaded again')),line.value);
  // A held line the person chooses later is applied only while its body is still kept here.
  await line.download.content!.prepare!(line.key,line.value);
  line.store.release('system.artifacts',[line.asset]);
  await assert.rejects(line.download.content!.prepare!(line.key,line.value),{code:'artifacts.artifact.content_invalid',text_key:'workbench.artifacts.error.version-unavailable'});
});

test('S-126 PCSYNC-16 a library-kept body whose digest or size does not match its row is refused, leaving no row and no body',{timeout:60_000},async t=>{
  const line=await libraryBodyLine(t),bytes=Buffer.from(line.body.asset.content);
  const wire=()=>structuredClone(line.encoded.value) as LibraryWire;
  const refuse=async(what:string,value:unknown,serve:(ref:{digest:string;size:number})=>Uint8Array,refusal:{code:string})=>{
    await assert.rejects(line.download.content!.decode(line.key,value,async ref=>serve(ref)),refusal,what);
    line.nothingKept(what);
  };
  const damaged=Buffer.from(bytes);damaged[0]=damaged[0]!^1;
  await refuse('damaged bytes',wire(),()=>damaged,{code:'artifacts.artifact.hash_mismatch'});
  await refuse('short bytes',wire(),()=>bytes.subarray(1),{code:'artifacts.artifact.hash_mismatch'});
  const other=Buffer.from('{"other":true}'),swapped=wire();
  swapped.artifact.versions[0]!.payload.body={digest:sha256(other),size:other.length};
  let reads=0;
  await refuse('an attachment other than the body the row records',swapped,()=>{reads++;return other;},{code:'artifacts.artifact.hash_mismatch'});
  assert.equal(reads,0,'refused before any byte is read');
  const resized=wire();
  resized.artifact.versions[0]!.size_bytes=bytes.length+1;resized.artifact.versions[0]!.payload.body.size=bytes.length+1;
  await refuse('a row whose size the bytes do not have',resized,()=>bytes,{code:'artifacts.artifact.hash_mismatch'});
  const loose=Buffer.from('{"b":1, "a":2}'),forged=wire();
  Object.assign(forged.artifact.versions[0]!,{content_digest:`sha256:${sha256(loose)}`,size_bytes:loose.length,payload:{body:{digest:sha256(loose),size:loose.length},file:null}});
  await refuse('bytes that match their row but are not a body the 成果库 writes',forged,()=>loose,{code:'artifacts.artifact.hash_mismatch'});
  await refuse('the row without its body',line.value,()=>assert.fail('nothing to read'),{code:'artifacts.artifact.payload_invalid'});
  const team=wire();team.artifact.versions[0]!.scope='team_project';
  await refuse('a good body on a line refused afterwards',team,ref=>line.serve(ref),{code:'artifacts.sync_invalid'});
});

test('S-126 PCSYNC-17 a revoked or cancelled receive of a library-kept body keeps neither the body nor the row',{timeout:60_000},async t=>{
  const line=await libraryBodyLine(t);
  await assert.rejects(line.download.content!.decode(line.key,line.encoded.value,async ref=>{line.revoke();return line.serve(ref);}),{message:'REVOKED'});
  line.nothingKept('revoked while the body downloads');
  line.restore();line.revokeAtFence();
  await assert.rejects(line.download.content!.decode(line.key,line.encoded.value,async ref=>line.serve(ref)),{message:'REVOKED'});
  line.nothingKept('revoked at the write fence, with the bytes staged');
  // A project this device does not have yet takes no body: the line waits for the catalog, as its row does.
  const early=await libraryBodyLine(t,{targetProject:false});
  await assert.rejects(early.download.content!.decode(early.key,early.encoded.value,async ref=>early.serve(ref)),
    {code:'host.version_sync_unavailable',text_key:'workbench.personal.error.project-pending'});
  early.nothingKept('a project not here yet');
  // With the authority back, the same receive keeps the body and then the row.
  line.restore();
  await line.apply(await line.download.content!.decode(line.key,line.encoded.value,async ref=>line.serve(ref)));
  assert.equal(line.row()?.content_ref,line.asset);
});

test('S-126 PCSYNC-19 a body restored as bytes travels as its line\'s attachment with the row\'s media type, is kept as those bytes before the row, and another media type is refused',{timeout:60_000},async t=>{
  const picture=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,3,1,4]);
  const line=await libraryBodyLine(t,{picture}),ref={digest:sha256(picture),size:picture.length};
  type PictureWire={artifact:{versions:Array<Record<string,unknown>&{payload:Record<string,unknown>}>}};
  const wire=()=>structuredClone(line.encoded.value) as PictureWire;
  assert.deepEqual(wire().artifact.versions.map(version=>version.payload),[{body:ref,file:null,media_type:'image/png'}],'the attachment says it is the row\'s bytes, not JSON');
  assert.deepEqual(line.encoded.blobs.map(blob=>Buffer.from(blob.bytes)),[picture]);
  // Said to be of another type than the row's, or as JSON, the same bytes are refused before a byte is read.
  for(const [what,mediaType] of [['another type','image/jpeg'],['JSON said out loud','application/json']] as const){
    const other=wire();other.artifact.versions[0]!.payload.media_type=mediaType;
    await assert.rejects(line.download.content!.decode(line.key,other,async()=>assert.fail('nothing is read')),{code:'artifacts.artifact.hash_mismatch'},what);
    line.nothingKept(what);
  }
  // Said to be JSON by saying nothing, the bytes are not a body the 成果库 writes.
  const unsaid=wire();delete unsaid.artifact.versions[0]!.payload.media_type;
  await assert.rejects(line.download.content!.decode(line.key,unsaid,async ref=>line.serve(ref)),{code:'artifacts.artifact.hash_mismatch'});
  line.nothingKept('bytes said to be JSON');
  const decoded=await line.download.content!.decode(line.key,line.encoded.value,async ref=>line.serve(ref));
  const kept=line.store.record(line.asset);
  assert.deepEqual(kept&&[kept.owner,kept.partition_id,kept.object_id,kept.media_type,kept.sha256,kept.size],
    ['system.artifacts',line.value.project.id,'document-1','image/png',ref.digest,ref.size]);
  assert.equal(line.row(),null,'the body is kept before the row');
  await line.apply(decoded);
  assert.equal(line.row()?.content_ref,line.asset);
  // A held line is applied only while its body is still kept here, as bytes.
  await line.download.content!.prepare!(line.key,line.value);
});

test('S-126 PCSYNC-18 an original over 6 MB travels beside its body, checked against what the body records, and is kept before the row',{timeout:60_000},async t=>{
  const bytes=Buffer.alloc(6_000_001,27);bytes.write('original',0);
  const line=await libraryBodyLine(t,{original:bytes}),file=line.file!,originalRef={digest:sha256(bytes),size:bytes.length};
  const wire=()=>structuredClone(line.encoded.value) as LibraryWire;
  assert.deepEqual(wire().artifact.versions.map(version=>version.payload.file),[originalRef],'the second attachment is the original the body names');
  assert.ok(line.encoded.blobs.some(blob=>Buffer.from(blob.bytes).equals(bytes)));
  // Refused, with nothing of the line kept: bytes that are not the original, another original than the body names, the body's original left out.
  const damaged=Buffer.from(bytes);damaged[1]=damaged[1]!^1;
  await assert.rejects(line.download.content!.decode(line.key,line.encoded.value,async ref=>ref.digest===originalRef.digest?damaged:line.serve(ref)),{code:'artifacts.artifact.hash_mismatch'});
  line.nothingKept('a damaged original');
  const swapped=wire();swapped.artifact.versions[0]!.payload.file={digest:sha256(Buffer.from('other')),size:5};
  const asked:string[]=[];
  await assert.rejects(line.download.content!.decode(line.key,swapped,async ref=>{asked.push(ref.digest);return line.serve(ref);}),{code:'artifacts.artifact.content_invalid'});
  assert.deepEqual(asked,[sha256(line.body.asset.content)],'only the body is read, never another original');
  line.nothingKept('an original other than the body names');
  const missing=wire();missing.artifact.versions[0]!.payload.file=null;
  await assert.rejects(line.download.content!.decode(line.key,missing,async ref=>line.serve(ref)),{code:'artifacts.artifact.content_invalid'});
  line.nothingKept('the body without the original it names');
  // Revoked at the body's write fence, after the original was kept: the receive lets go of the original too.
  line.revokeAtFence(1);
  await assert.rejects(line.download.content!.decode(line.key,line.encoded.value,async ref=>line.serve(ref)),{message:'REVOKED'});
  line.nothingKept('revoked between the original and its body');
  line.restore();
  const decoded=await line.download.content!.decode(line.key,line.encoded.value,async ref=>line.serve(ref));
  const kept=line.store.record(file.asset.asset_uuid);
  assert.deepEqual(kept&&[kept.owner,kept.partition_id,kept.object_id,kept.media_type,kept.sha256,kept.size,kept.local],
    ['system.artifacts',line.value.project.id,'document-1','application/octet-stream',originalRef.digest,bytes.length,true]);
  assert.equal(line.row(),null,'the original and its body are kept before the row');
  await line.apply(decoded);
  assert.equal(line.row()?.content_ref,line.asset);
  assert.deepEqual(await line.download.content!.decode(line.key,line.encoded.value,async()=>assert.fail('a kept body and original are not downloaded again')),line.value);
  // A held line is applied only while the original is still here; a source without it sends nothing.
  await line.download.content!.prepare!(line.key,line.value);
  line.store.release('system.artifacts',[file.asset.asset_uuid]);
  await assert.rejects(line.download.content!.prepare!(line.key,line.value),{code:'artifacts.artifact.content_invalid'});
  openAssetBlobStore(line.source).release('system.artifacts',[file.asset.asset_uuid]);
  await assert.rejects(line.upload.content!.encodeAsync!(line.key,line.value),{code:'artifacts.artifact.content_invalid'});
});
