import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTestSqlite} from '@molis-ai/molis-work-test-kit/sqlite';
import {ArtifactsModule,createArtifactsSchema,createArtifactReplication,createArtifactSyncContent} from '@molis-ai/molis-work-module-artifacts';
import {createSqliteReplica,initializeReplica,replicaSchemaSql,queueReplicaChange,ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {PersonalSync,syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {createProjectApprovalSyncRegistration,LocalProjectDatabase,projectApprovalSyncSelection} from '@molis-ai/molis-work-app-local-host';
import {GoalProjectApplication,boardSnapshot} from '../../tests/fixtures/goal-application.ts';
import {runtimeGoalSync,goalSyncSelection} from '../../tests/fixtures/runtime-goal-sync.ts';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {cloudFixture} from './testing.mjs';

test('PCSYNC-11/12/13 a large Goal fact unit restores atomically through real WASM D1/R2',async t=>{
  const f=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'molis-large-goal-'));
  const runtimes=[],clients=[];t.after(async()=>{clients.forEach(client=>client.close());for(const runtime of runtimes)await runtime.close();rmSync(root,{recursive:true,force:true});});
  const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['a','b','damaged'].map(n=>join(root,n));homes.forEach(home=>ensureStorageSpace(home,space));
  const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async c=>{
    const p=await c.createProject({display_name:'Large Goals',actor_id:'alice'});
    c.addProjectPlugin({project_id:p.project_id,plugin_id:'goals',actor_id:'alice'});
    return p;
  });
  for(const home of homes.slice(1))await withMolisWorkProjectCatalog({homeDirectory:home},async catalog=>{
    await catalog.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},()=>{});
    catalog.addProjectPlugin({project_id:project.project_id,plugin_id:'goals',actor_id:'alice'});
  });
  runtimes.push(...homes.map(home=>runtimeGoalSync(home,space.spaceId,'alice',()=>{})));for(const runtime of runtimes)await runtime.registration.refresh();
  const store=new LocalProjectDatabase(project.database_path);
  try {
    const app=new GoalProjectApplication(store);
    for(let i=0;i<12;i++)app.goalEvents.createIntent({project_id:project.project_id,goal_id:'large-'+i,title:'Goal '+i,outcome:'完整工作内容🙂'.repeat(6000),actor_id:'runtime',actor_kind:'runtime',idempotency_key:'intent-'+i});
  }finally{store.close();}
  const make=(home,transport=f.transport)=>{
    const runtime=runtimes[homes.indexOf(home)];
    const approvals=createProjectApprovalSyncRegistration(home,space.spaceId,()=>{},runtime.withCatalog,runtime.readCatalog,()=>client.policy());
    const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'alice';}},fetch:transport,registrations:[approvals,runtime.registration]});
    runtime.setPolicy(()=>client.policy());clients.push(client);return client;
  };
  let a=make(homes[0]),b=make(homes[1]);t.after(()=>{a.close();b.close();});
  await a.save({spaceId:space.spaceId,revision:0,selections:[projectApprovalSyncSelection,goalSyncSelection]});
  await a.run();assert.equal(a.status().error,null);assert.equal(a.status().progress.failures,0);
  const row=await f.db.prepare('SELECT value,attachments FROM sync_events WHERE namespace=?').bind(syncNamespace(goalSyncSelection)).first();assert.equal(JSON.parse(row.value).value.format,2);assert.ok(Buffer.byteLength(row.value)<4096);assert.ok(JSON.parse(row.attachments).length>1);
  await b.run();assert.equal(b.status().progress.failures,0);assert.equal(b.status().error,null);
  const target=await runtimes[1].withCatalog({homeDirectory:homes[1]},c=>c.listProjects()[0]);
  const read=path=>{const db=new LocalProjectDatabase(path);try{return boardSnapshot(db,project.project_id);}finally{db.close();}};
  const source=read(project.database_path);assert.ok(Buffer.byteLength(JSON.stringify(source))>512*1024);
  const targetDb=new LocalProjectDatabase(target.database_path);
  try{assert.equal(boardSnapshot(targetDb,project.project_id).goals.length,12);assert.equal(new GoalProjectApplication(targetDb).goalQueries.getGoal(project.project_id,'large-0').outcome,'完整工作内容🙂'.repeat(6000));}finally{targetDb.close();}
  const objects=await f.bucket.list();await f.bucket.put(objects.objects[0].key,Buffer.from('damaged'));
  const c=make(homes[2]);t.after(()=>c.close());await c.run();assert.equal(c.status().error,null);assert.ok(c.status().progress.failures>0);assert.equal(c.status().progress.complete,false);
  const refused=await runtimes[2].withCatalog({homeDirectory:homes[2]},c=>c.getProject(project.project_id));assert.equal(read(refused.database_path).goals.length,0,'damaged bytes never restore any Goal into the explicitly provisioned destination');
  assert.deepEqual(read(project.database_path),source,'source content is never changed by failed restore');
});

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const partsDigest=bytes=>{
  const chunk=4*1024*1024,checksums=[];
  for(let part=0;part<Math.ceil(bytes.length/chunk);part++)checksums.push(hash(bytes.subarray(part*chunk,(part+1)*chunk)));
  return hash(Buffer.from(`molis-blob-parts:v1\n${bytes.length}\n${checksums.join('\n')}\n`));
};
const ref=bytes=>({digest:hash(bytes),size:bytes.length});
const query=(f,r,part=0)=>'/v1/blobs/chunk?'+new URLSearchParams({namespace:f.namespace,digest:r.digest,part:String(part)});
const reserve=(f,r,user='alice')=>f.call('/v1/blobs/reserve',user,{namespace:f.namespace,...r});
const complete=(f,r,user='alice',manifest)=>f.call('/v1/blobs/complete',user,{namespace:f.namespace,digest:r.digest,...(manifest?{partsDigest:manifest}:{})});
const put=(f,r,bytes,part=0,user='alice')=>f.transport('https://sync.example.test'+query(f,r,part),{method:'PUT',headers:{Authorization:'Bearer '+user},body:bytes});

test('PCSYNC-09/10/11 actual 100 MB of private content fills the shared quota without seeded usage', {timeout:60000},async t=>{
 const f=await cloudFixture(t);await f.enable();await f.enable('bob');
 const chunk=4*1024*1024,files=[];
 for(const fill of [71,72]){
  const bytes=Buffer.alloc(49999500,fill),reference=ref(bytes),manifest=partsDigest(bytes);files.push(reference);
  assert.equal((await reserve(f,reference)).status,200);
  for(let part=0;part<Math.ceil(bytes.length/chunk);part++)assert.equal((await put(f,reference,bytes.subarray(part*chunk,(part+1)*chunk),part)).status,200);
  const started=performance.now();
  assert.equal((await complete(f,reference,'alice',manifest)).status,200);
  assert.ok(performance.now()-started<2000,'PCSYNC-OPT-04 50 MB complete streams chunk-by-chunk under 2s while enforcing S-126 whole-object SHA-256');
  assert.equal((await complete(f,reference,'alice',manifest)).status,200,'completion replay does not charge again');
 }
 const value={files},published=await f.write('full:files','files',value,{attachments:files});assert.equal(published.status,200);const revision=(await published.json()).revision;
 const before=(await(await f.call('/v1/quota')).json()).usedBytes;assert.equal(before,99999000+Buffer.byteLength(JSON.stringify(value)));
 const remaining=100000000-before;assert.ok(remaining>=2&&remaining<1000);const filler='x'.repeat(remaining-2);
 assert.equal((await f.write('full:filler','filler',filler)).status,200);assert.equal((await f.write('full:filler','filler',filler)).status,200,'receipt replay at full quota remains idempotent');
 assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,100000000);
 assert.equal((await reserve(f,ref(Buffer.from('one more')))).status,413);assert.equal((await f.write('full:refused','refused','x')).status,413);
 for(const reference of files){
  const digest=createHash('sha256');let downloaded=0;
  for(let part=0;part<Math.ceil(reference.size/chunk);part++){const response=await f.call(query(f,reference,part));assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer());downloaded+=bytes.length;digest.update(bytes);}
  assert.equal(downloaded,reference.size);assert.equal(digest.digest('hex'),reference.digest,'all real stored bytes remain downloadable at full quota');
 }
 assert.equal((await f.write('full:delete','files',null,{base:revision})).status,200);assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,100000000,'soft deletion retains charged content');
 assert.equal((await f.call(query(f,files[0]),'bob')).status,404);assert.equal((await(await f.call('/v1/quota','bob')).json()).usedBytes,0);assert.equal((await f.write('bob:own','own','ok',{user:'bob'})).status,200);
});

test('PCSYNC-01/09/11/12 private R2 parts resume, reserve once, and require a complete verified body',async t=>{
  const f=await cloudFixture(t);await f.enable();await f.enable('bob');
  const bytes=Buffer.alloc(4*1024*1024+11,71),r=ref(bytes);
  assert.equal((await reserve(f,r)).status,200);assert.equal((await reserve(f,r)).status,200);
  assert.equal((await f.call('/v1/quota')).status,200);assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,bytes.length);
  assert.equal((await put(f,r,bytes.subarray(0,4*1024*1024))).status,200);
  assert.equal((await put(f,r,Buffer.from('x'))).status,411,'declared part length is checked before reading an oversized or malformed body');
  assert.equal((await complete(f,r)).status,409);
  assert.equal((await f.call(query(f,r))).status,409,'unfinished content is not readable');
  assert.equal((await f.write('early','asset',{file:r},{attachments:[r]})).status,409,'unfinished reference is not published');
  const receipt=await(await reserve(f,r)).json();assert.equal(receipt.parts.length,1);
  assert.equal((await put(f,r,bytes.subarray(0,4*1024*1024))).status,200);
  assert.equal((await put(f,r,Buffer.alloc(4*1024*1024,72))).status,409,'a committed part cannot be replaced');
  assert.equal((await put(f,r,bytes.subarray(4*1024*1024),1)).status,200);
  assert.equal((await complete(f,r)).status,409,'PCSYNC-OPT-04 multi-part complete without partsDigest is rejected');
  assert.equal((await complete(f,r,'alice','0'.repeat(64))).status,409,'PCSYNC-OPT-04 wrong partsDigest is rejected');
  assert.equal((await complete(f,r,'alice',partsDigest(bytes))).status,200);assert.equal((await complete(f,r,'alice',partsDigest(bytes))).status,200);
  assert.equal((await f.call(query(f,r),'bob')).status,404,'knowledge of a digest gives no other account access');
  assert.equal((await complete(f,r,'bob')).status,404);
  assert.equal((await put(f,r,bytes.subarray(0,4*1024*1024),0,'bob')).status,404);
  assert.equal((await f.call('/v1/blobs/status?'+new URLSearchParams({namespace:f.namespace,digest:'../../private'}))).status,400);
  assert.equal((await f.write('foreign','asset',{file:r},{user:'bob',attachments:[r]})).status,409);
  assert.equal((await f.write('linked','asset',{file:r},{attachments:[r]})).status,200);
  assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,bytes.length+Buffer.byteLength(JSON.stringify({file:r})));
  const response=await f.call(query(f,r));assert.equal(response.headers.get('Content-Type'),'application/octet-stream');assert.equal(response.headers.get('X-Content-Type-Options'),'nosniff');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes.subarray(0,4*1024*1024));
  const objects=await f.bucket.list();assert.equal(objects.objects.length,2);assert.ok(objects.objects.every(o=>o.key.startsWith(f.space('alice')+'/')));
});

test('PCSYNC-09/10 reservations and record writes share one atomic 100 MB account ledger',async t=>{
  const f=await cloudFixture(t);await f.enable();
  await f.db.prepare('INSERT INTO sync_usage VALUES (?,?)').bind(f.space('alice'),99999995).run();
  const r=ref(Buffer.from('four'));
  const results=await Promise.all([reserve(f,r),f.write('race','record','x')]);assert.deepEqual(results.map(r=>r.status).sort(),[200,413]);
  assert.ok((await(await f.call('/v1/quota')).json()).usedBytes<=100000000);
  const row=await f.db.prepare('SELECT size FROM sync_blobs WHERE space=? AND digest=?').bind(f.space('alice'),r.digest).first();
  if(row){assert.equal((await reserve(f,r)).status,200);assert.equal((await reserve(f,{...r,size:5})).status,409);}
});

test('BLIND-11 a plan above 24 parts admits larger reservations up to its actual limit',async t=>{
  const size=24*4*1024*1024+1;
  const f=await cloudFixture(t,{billing:(_request,Response)=>Response.json({data:{
    active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:size},
  }})});
  await f.enable();
  assert.equal((await reserve(f,{digest:'1'.repeat(64),size})).status,200);
  const over=await reserve(f,{digest:'2'.repeat(64),size:1});
  assert.deepEqual([over.status,(await over.json()).error],[413,'SYNC_QUOTA_EXCEEDED']);
  assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM sync_blobs').first()).n,1);
});

test('SYNC-T04 S-126 PCSYNC-11/12 wrong digest or damaged R2 chunks never become a usable attachment',async t=>{
  const f=await cloudFixture(t);await f.enable();const r=ref(Buffer.from('good'));
  await reserve(f,r);assert.equal((await put(f,r,Buffer.from('evil'))).status,200);
  assert.equal((await complete(f,r)).status,409);assert.equal((await f.write('bad','record',{}, {attachments:[r]})).status,409);
  const proper=ref(Buffer.from('okay'));await reserve(f,proper);await put(f,proper,Buffer.from('okay'));await complete(f,proper);
  const objects=await f.bucket.list();const key=objects.objects.find(o=>o.key.includes('/'+proper.digest+'/')).key;
  await f.bucket.put(key,Buffer.from('oops'));
  assert.equal((await f.call(query(f,proper))).status,503);
  // S-126: multi-part (> 4 MiB) forged whole-object digest with a matching partsDigest must be rejected and stay ready=0.
  const evil=Buffer.alloc(4*1024*1024+17,0x45);
  const forged={digest:hash(Buffer.alloc(4*1024*1024+17,0x47)),size:evil.length};
  assert.equal((await reserve(f,forged)).status,200);
  assert.equal((await put(f,forged,evil.subarray(0,4*1024*1024),0)).status,200);
  assert.equal((await put(f,forged,evil.subarray(4*1024*1024),1)).status,200);
  const badComplete=await complete(f,forged,'alice',partsDigest(evil));
  assert.equal(badComplete.status,409,'S-126 forged multi-part whole-object digest is refused even when partsDigest matches uploaded chunks');
  assert.deepEqual(await badComplete.json(),{error:'SYNC_BLOB_DIGEST_MISMATCH'});
  const forgedRow=await f.db.prepare('SELECT ready FROM sync_blobs WHERE space=? AND digest=?').bind(f.space('alice'),forged.digest).first();
  assert.equal(forgedRow.ready,0,'S-126 rejected forged multi-part blob must remain ready=0');
  assert.equal((await f.write('forged-multi','record',{file:forged},{attachments:[forged]})).status,409,'S-126 unverified forged multi-part blob cannot be published');
});

test('SYNC-T04 three distinct 50 MiB uploads reuse server receipts after a restart and continue on the automatic scheduler', {timeout:90_000}, async t=>{
  const size=50*1024*1024,chunkSize=4*1024*1024;
  const f=await cloudFixture(t,{billing:(_request,Response)=>Response.json({data:{
    active:true,seatAssigned:true,entitlements:{syncEnabled:true,storageLimitBytes:4*size},
  }})});
  const home=mkdtempSync(join(tmpdir(),'molis-sync-t04-'));
  const space=personalStorageSpace('https://auth.example.test','work','alice');
  ensureStorageSpace(home,space);
  const generatedChunk=Buffer.alloc(chunkSize);
  const sources=new Map([1,2,3].map(file=>{
    const key=`file-${file}`;
    const fillPart=(offset,target)=>target.fill(file*32+offset/chunkSize);
    const objectHash=createHash('sha256');
    for(let offset=0;offset<size;offset+=chunkSize){
      objectHash.update(fillPart(offset,generatedChunk.subarray(0,Math.min(chunkSize,size-offset))));
    }
    return [key,{size,digest:objectHash.digest('hex'),async readPart(offset,target,signal){
      signal?.throwIfAborted();
      return fillPart(offset,target).length;
    }}];
  }));
  const references=new Map([...sources].map(([key,{size,digest}])=>[key,{size,digest}]));
  assert.equal(new Set([...references.values()].map(ref=>ref.digest)).size,3);

  const bothAccepted=Promise.withResolvers();
  const firstRequests=[],resumedRequests=[],resumedRounds=[],samples=[];
  const offlineMessage='SYNC-T04 simulated network disconnect';
  let interrupted=true,accepted=0,closeSource=()=>{};
  t.after(()=>{closeSource();rmSync(home,{recursive:true,force:true});});
  const partId=(digest,part)=>`${digest}:${part}`;
  const transport=async(input,init)=>{
    const url=new URL(String(input));
    if(!interrupted){
      if(url.pathname==='/v1/round')resumedRounds.push(0);
      if(url.pathname.startsWith('/v1/blobs/'))resumedRounds[resumedRounds.length-1]++;
    }
    if(url.pathname!=='/v1/blobs/chunk'||init?.method!=='PUT')return f.transport(input,init);
    const id=partId(url.searchParams.get('digest'),url.searchParams.get('part'));
    if(!interrupted){
      resumedRequests.push(id);
      return f.transport(input,init);
    }
    firstRequests.push(id);
    if(firstRequests.length>2){
      await bothAccepted.promise;
      throw new Error(offlineMessage);
    }
    const response=await f.transport(input,init);
    assert.ok(response.ok,`the Worker accepts ${id} before the disconnect`);
    if(++accepted===2)bothAccepted.resolve();
    return response;
  };
  class ObservedSync extends PersonalSync {
    transferChanged(){
      if(!interrupted)samples.push({requests:resumedRounds.at(-1),status:this.indicatorStatus()});
    }
  }
  const openSource=()=>{
    const db=openTestSqlite(join(home,'source.db'));
    let client;
    closeSource=()=>{client?.close();db.close();closeSource=()=>{};};
    db.exec(replicaSchemaSql());initializeReplica(db);
    const replica=createSqliteReplica(db,{authorize(){},read:key=>({file:references.get(key)}),apply(){
      throw new Error('the source must not apply its own committed upload');
    }});
    client=new ObservedSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',fetch:transport,
      authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'alice';}},
      registrations:[{selection:f.selection,title:'Large files',async refresh(){},async prepare(){},
        content:{encode:(key,value)=>({value,blobs:[sources.get(key)]}),async decode(){throw new Error('unexpected source download');}},
        withReplica:run=>run(replica)}],
    });
    return {db,client,replica};
  };

  const first=openSource();
  for(const key of sources.keys())queueReplicaChange(first.db,key);
  await first.client.save({spaceId:space.spaceId,revision:0,selections:[f.selection]});
  await first.client.run();
  assert.equal(first.client.indicatorStatus().error,offlineMessage);
  assert.equal(first.client.indicatorStatus().continuing,false);
  assert.equal(first.replica.counts().pending,3);
  closeSource();
  const confirmedRows=await f.db.prepare('SELECT digest,part FROM sync_blob_parts WHERE space=?').bind(space.spaceId).all();
  const confirmed=new Set(confirmedRows.results.map(({digest,part})=>partId(digest,part)));
  assert.deepEqual(confirmed,new Set(firstRequests.slice(0,2)),'only the Worker-confirmed parts survive the disconnect');
  assert.ok(firstRequests.length>confirmed.size,'at least one requested part was interrupted before reaching the Worker');

  interrupted=false;
  const restarted=openSource();
  const runs=t.mock.method(restarted.client,'run');
  await restarted.client.setDevice(true);
  assert.equal(runs.mock.callCount(),1);
  assert.deepEqual(runs.mock.calls[0].arguments,['automatic']);
  await runs.mock.calls[0].result;
  assert.equal(runs.mock.callCount(),1,'the automatic run continues internally across exhausted rounds');
  assert.equal(resumedRounds[0],32);
  assert.ok(resumedRounds.length>1&&resumedRounds.every(count=>count<=32));
  assert.ok(samples.some(({requests,status})=>requests===32&&status.continuing&&status.progress.pending>0),
    'the 32-request budget enters the real continuation path with uploads still pending');
  assert.ok(samples.every(({status})=>status.error===null&&status.progress.failures===0),
    'automatic budget continuation surfaces no sync error or failed item');
  assert.equal(restarted.client.status().error,null);
  assert.equal(restarted.client.status().progress.complete,true);
  assert.equal(restarted.replica.counts().pending,0);
  assert.ok(resumedRequests.every(id=>!confirmed.has(id)),'no server-confirmed digest and part was sent again');
  assert.equal(new Set(resumedRequests).size,resumedRequests.length,'no missing part was sent more than once after restart');
  const expectedParts=[...references.values()].flatMap(ref=>
    Array.from({length:Math.ceil(ref.size/chunkSize)},(_,part)=>partId(ref.digest,part)));
  assert.deepEqual(new Set([...confirmed,...resumedRequests]),new Set(expectedParts));

  const stored=await f.db.prepare('SELECT digest,size,ready FROM sync_blobs WHERE space=? ORDER BY digest').bind(space.spaceId).all();
  assert.deepEqual(stored.results.map(({digest,size,ready})=>({digest,size,ready})),
    [...references.values()].map(ref=>({...ref,ready:1})).sort((a,b)=>a.digest.localeCompare(b.digest)));
  const published=await f.db.prepare('SELECT key,attachments FROM sync_events WHERE namespace=? ORDER BY key').bind(f.namespace).all();
  assert.deepEqual(published.results.map(row=>[row.key,JSON.parse(row.attachments)]),
    [...references].map(([key,ref])=>[key,[ref]]));
  t.diagnostic(`Confirmed ${[...confirmed].join(', ')} before disconnect; resumed blob requests per round ${resumedRounds.join(', ')}`);
});

function artifactDevice(t,f,name,fetcher=f.transport){
  const home=mkdtempSync(join(tmpdir(),'molis-r2-'+name+'-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
  const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
  const db=openTestSqlite(join(home,'fixture.db'));t.after(()=>db.close());
  db.pragma('foreign_keys=ON');
  db.exec('CREATE TABLE project_root(project_id TEXT PRIMARY KEY);CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,project_id TEXT);');db.prepare('INSERT INTO project_root VALUES (?)').run('project');createArtifactsSchema(db);db.exec(replicaSchemaSql());initializeReplica(db);
  const options={eventCursor:()=>0,appendEvent:()=>0,now:()=> '2026-10-17T00:00:00Z'};
  const owner=new ArtifactsModule({db,...options}),replication=createArtifactReplication(db,{spaceId:space.spaceId,projectId:'project',authorize(){}},options),key=JSON.stringify(['project','artifact','asset']);
  const replica=createSqliteReplica(db,{authorize(){},read:()=>{const artifact=replication.read('asset');return artifact?{project:{id:'project',title:'R2 fixture'},artifact}:null;},apply:(_,value)=>replication.apply(value.artifact)});
  const registration={selection:f.selection,title:'Artifact',content:createArtifactSyncContent(space.spaceId),async refresh(){},async prepare(){},withReplica:run=>run(replica)};
  const make=()=>new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'alice';}},fetch:fetcher,registrations:[registration]});
  const publish=(version,payload,type='io.molis.work.document')=>{owner.commands.registerVersion({project_id:'project',artifact_id:'asset',version,actor_id:'alice',artifact_type_id:type,schema_version:1,origin:{kind:'imported',file_name:'file.bin'},title:'A saved file',media_type:'application/octet-stream',producer:{plugin_id:'c12b8e72-eaf4-48a7-9f77-6407e2a7b45a',plugin_version:'1.0.0',binding_signature:'synthetic'},content:{kind:'inline',payload},...(version>1?{supersedes_version:version-1}:{})});queueReplicaChange(db,key);};
  return {home,owner,replication,publish,make,replica};
}

test('PCSYNC-11/12/13 Artifact original bytes and large immutable bodies round-trip through real WASM D1/R2',async t=>{
  const f=await cloudFixture(t);let fail=true,uploads=0;
  const transport=async(url,options)=>{const result=await f.transport(url,options);if(options?.method==='PUT'&&new URL(String(url)).pathname==='/v1/blobs/chunk'){uploads++;if(fail){fail=false;throw new Error('simulated lost upload response');}}return result;};
  const a=artifactDevice(t,f,'source',transport),b=artifactDevice(t,f,'target');
  const file=Buffer.alloc(5*1024*1024,41),payload={original_file:{filename:'image.jpg',mime:'image/jpeg',data_base64:file.toString('base64')}};
  a.publish(1,payload);a.publish(2,{content:'大正文'.repeat(100000)},'d91a8c21-a846-4afb-8463-25cf375569c2');
  let sender=a.make();await sender.save({spaceId:f.space('alice'),revision:0,selections:[f.selection]});await sender.run();assert.match(sender.status().error,/simulated lost/);assert.equal(a.replica.counts().pending,1);sender.close();
  sender=a.make();t.after(()=>sender.close());await sender.run();assert.equal(sender.status().error,null);assert.equal(a.replica.counts().pending,0);
  assert.equal(uploads,4,'lost reply resumes the stored first part rather than uploading it again');
  const receiver=b.make();t.after(()=>receiver.close());await receiver.run();assert.equal(receiver.status().error,null);
  assert.deepEqual(b.replication.read('asset'),a.replication.read('asset'));assert.deepEqual(Buffer.from(b.owner.query.getArtifactVersion('project',{artifact_id:'asset',version:1}).payload.original_file.data_base64,'base64'),file);
  const rows=await f.db.prepare('SELECT value,attachments FROM sync_events').all();assert.equal(rows.results.length,1);assert.ok(Buffer.byteLength(rows.results[0].value)<512*1024);assert.ok(!rows.results[0].value.includes(file.toString('base64').slice(0,100)));
  const attachments=JSON.parse(rows.results[0].attachments);const bytes=attachments.reduce((sum,r)=>sum+r.size,0);assert.equal((await(await f.call('/v1/quota')).json()).usedBytes,bytes+Buffer.byteLength(rows.results[0].value));
  const objects=await f.bucket.list();const fileKey=objects.objects.find(o=>o.key.includes('/'+hash(file)+'/')).key;await f.bucket.put(fileKey,Buffer.alloc(4*1024*1024,99));
  const c=artifactDevice(t,f,'damaged-target'),damaged=c.make();t.after(()=>damaged.close());await damaged.run();assert.equal(damaged.status().error,null);assert.ok(damaged.status().progress.failures>0);assert.equal(damaged.status().progress.complete,false);assert.equal(c.replication.read('asset'),null,'no partial business import');assert.deepEqual(Buffer.from(a.owner.query.getArtifactVersion('project',{artifact_id:'asset',version:1}).payload.original_file.data_base64,'base64'),file,'the unique original is unchanged');
});

test('PCSYNC-04/12 bounded cycles resume past completed prefixes across coordinator restarts',async t=>{
  const f=await cloudFixture(t),batches=[];
  const transport=async(url,options)=>{
    const path=new URL(String(url)).pathname;
    if(path==='/v1/round')batches.push(0);
    if(path.startsWith('/v1/blobs/'))batches[batches.length-1]++;
    return f.transport(url,options);
  };
  const a=artifactDevice(t,f,'many-source',transport),b=artifactDevice(t,f,'many-target',transport);
  for(let version=1;version<=40;version++)a.publish(version,{original_file:{filename:'file.bin',mime:'application/octet-stream',data_base64:Buffer.from('file-'+version).toString('base64')}});
  const resume=async(device,download)=>{
    const original=device.make();
    if(!download)await original.save({spaceId:f.space('alice'),revision:0,selections:[f.selection]});
    batches.length=0;
    const run=original.run();
    const stop=setInterval(()=>{if(original.indicatorStatus().continuing)original.close();},15);
    try{await run;}finally{clearInterval(stop);original.close();}
    assert.deepEqual(batches,[32],'interrupt during the first continuation pause');
    if(download)assert.equal(b.replication.read('asset'),null,'an interrupted download publishes nothing');
    const resumed=device.make();
    try{
      await resumed.run();
      assert.equal(resumed.status().error,null);
      assert.equal(resumed.status().progress.complete,true);
      assert.ok(batches.length>1&&batches.every(n=>n<=32),'every batch obeys the request budget across restart');
    }finally{resumed.close();}
  };
  await resume(a,false);assert.equal(a.replica.counts().pending,0);
  await resume(b,true);assert.deepEqual(b.replication.read('asset'),a.replication.read('asset'));
});
