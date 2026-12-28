import { syncRefusal } from './fixtures/sync-refusal.js';
import {imageRuntimeFixture,imageTerminal,IMAGE_PNG,imageSyncFixture} from './fixtures/images-runtime.js';
import {compileActionSchema} from '@molis-ai/molis-work-kernel';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, symlinkSync, writeFileSync,utimesSync,existsSync, readdirSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {createImagesPlugin,imagesActions,imagesManifest} from '@molis-ai/molis-work-plugin-images';
import {ownerSyncFixture} from './fixtures/plugin-sync-stores.js';
import {bindPersonalSpaceAuthority, openPartitionPluginDatabase, partitionPluginScope, sweepDeletedOriginals} from '@molis-ai/molis-work-app-local-host/testing';
import { ensureStorageSpace, personalStorageSpace, bindDatabaseSpace } from '@molis-ai/molis-work-storage';
import { replicaSchemaSql, retainLocalReplicaSnapshot } from '@molis-ai/molis-work-sync-journal';
import { partitionLibraryFile } from './fixtures/plugin-home-stores.js';
import { IMAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-images";

test('S-128 PCSYNC-IMG-READ-01/02 restored images are readable without a local service, never authority to generate',async t=>{
 const root=mkdtempSync(join(tmpdir(),'images-read-sync-'));
 const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['source','target'].map(name=>join(root,name));homes.forEach(home=>ensureStorageSpace(home,space));
 const source=await imageRuntimeFixture(t,{home:homes[0]}),target=await imageRuntimeFixture(t,{home:homes[1]});
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const left=source.client('project'),right=target.client('project'),{model}=await source.service();
 const prompt='A saved cat  \r\n'.repeat(7_000)+'tail 🟢';
 const {job:started}=await left.invoke(imagesActions.start,{request_id:'saved-picture',model,prompt});
 const saved=await imageTerminal(left,started.id);assert.equal(saved.status,'succeeded');assert.equal(source.calls.length,1);
 const stores=await Promise.all([source,target].map(runtime=>imageSyncFixture(runtime)));t.after(()=>stores.forEach(store=>store.close()));
 const context={spaceId:space.spaceId,authorize(){},canUploadProject:()=>true,project:()=>({title:'Pictures of  our trip\n'.repeat(15)+'Album'}),hasArtifact:()=>false};
 const [x,y]=stores.map(store=>store.replica(context)),message=x!.next()!;assert.ok(message);await stores[1]!.prepare(message.key,message.value);y!.receive({...message,revision:1});assert.deepEqual(y!.conflicts(),[]);
 assert.deepEqual((await target.client(null).invoke(imagesActions.models,{})).models,[]);
 const {job}=await right.invoke(imagesActions.get,{id:saved.id});assert.equal(job.connection_id,'');assert.equal(job.prompt,prompt);
 assert.deepEqual(await right.invoke(imagesActions.list,{}),{items:[job],next_cursor:null});
 const input={id:job.id,image_id:job.images[0]!.id};assert.equal((await right.invoke(imagesActions.image,input)).base64,IMAGE_PNG);
 assert.equal((await right.invoke(imagesActions.cancel,{id:job.id})).job.status,'succeeded','cancel on saved history must not require a service or restart execution');
 const reader=target.client('project',{audience:'mcp', principal: { kind: "mcp_client", client_id: "test-client" },permissions:['images:read']});assert.equal((await reader.invoke(imagesActions.get,{id:job.id})).job.id,job.id);
 await assert.rejects(target.client('other-project').invoke(imagesActions.get,{id:job.id}),{code:'images.not_found'});
 await assert.rejects(target.client('other-project').invoke(imagesActions.image,input),{code:'images.not_found'});
 await assert.rejects(target.client('project',{permissions:[]}).invoke(imagesActions.get,{id:job.id}),{code:'actions.forbidden'});
 for(const provider_id of ['', '  '])await assert.rejects(right.invoke(imagesActions.start,{request_id:'invalid-model',model:{...model,provider_id},prompt:'Do not generate'}),{code:'actions.input_invalid'});
 await assert.rejects(right.invoke(imagesActions.start,{request_id:'unknown-model',model,prompt:'Do not inherit the source service'}),{code:'images.not_found'});
 const validate=compileActionSchema(imagesActions.get.action.output_schema!);
 for(const status of ['succeeded','failed','cancelled','interrupted'])assert.equal(validate({job:{...job,status}}),true);
 assert.equal(validate({job:{...job,status:'running'}}),false,'a running job must have a service binding');
 assert.equal(validate({job:{...job,status:'running',connection_id:model.provider_id}}),true);
 assert.equal(validate({job:{...job,connection_id:'  '}}),false,'blank IDs are not the explicit absent binding');
 await target.platform.supervisor.restart('9be7b865-e8f0-45b5-9a69-56d79237ad94');
 assert.equal((await right.invoke(imagesActions.image,input)).base64,IMAGE_PNG);assert.equal(target.calls.length,0);assert.equal(source.calls.length,1);
});

test('S-128 PCSYNC-01/23 image restoration refuses foreign identities, execution state and filesystem paths without effects',async t=>{
 const home=mkdtempSync(join(tmpdir(),'image-sync-boundary-'));
 const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 const runtime=await imageRuntimeFixture(t,{home});const store=await imageSyncFixture(runtime);t.after(()=>store.close());
 assert.throws(()=>store.replica({spaceId:'other',authorize(){},canUploadProject:()=>true,project:()=>({title:'P'}),hasArtifact:()=>false}),/空间不匹配/);
 const replica=store.replica({spaceId:space.spaceId,authorize(){},canUploadProject:()=>true,project:()=>({title:'P'}),hasArtifact:()=>false});
 const record={id:'image',project_id:'project',connection_name:'',api_format:'openai-images',model:'saved',prompt:'text',size:'',aspect_ratio:'',status:'succeeded',error:'',created_at:'2026-10-18T00:00:00Z',finished_at:null};
 const value={format:1,spaceId:space.spaceId,project:{id:'project',title:'P'},record,images:[]};
 const key=JSON.stringify(['project','image','image']);
 let revision=0;
 for(const bad of [{...value,spaceId:'foreign'},{...value,record:{...record,status:'running'}},{...value,record:{...record,runner_id:'execution'}},{...value,images:[{id:'x',filename:'../../private',mime_type:'image/png',byte_length:1,data_base64:'eA=='}]}]){
  replica.receive({key,operationId:'bad:'+revision,base:0,revision:++revision,value:bad});
  assert.equal(replica.conflicts().length,1,'owner rejection retains the original event without a business write');
  assert.equal(replica.hasProjectChanges!('project'),true);assert.equal(replica.hasProjectChanges!('unrelated'),false);
  assert.throws(()=>replica.resolve(key,'remote',revision), { code: "images.invalid" });assert.equal(replica.counts().pending,0);
  const db=new DatabaseSync(runtime.library('project'),{readOnly:true});try{assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs').get()!.n,0);}finally{db.close();}
 }
 replica.receive({key,operationId:'good',base:0,revision:++revision,value});replica.resolve(key,'remote',revision);assert.equal(replica.cursor(),revision);assert.equal(replica.counts().pending,0);
});
test('S-128 PCSYNC-12 Images refuses a foreign storage space (C-11) with original bytes unchanged and opens idempotently across schema/version',async t=>{
 const currentSql=imagesManifest.databases!.partition!.schema;
 // C-11: foreign-space DB is refused before any DDL or WAL mutation touches disk.
 {
  const root=mkdtempSync(join(tmpdir(),'sync-foreign-space-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const home=join(root,'images'),space=personalStorageSpace('https://auth.example.test','work','alice'),foreign=personalStorageSpace('https://auth.example.test','work','bob');
  ensureStorageSpace(home,space);
  const file=partitionLibraryFile(home,'personal', IMAGES_PLUGIN_ID);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(currentSql);bindDatabaseSpace(db,foreign);db.exec('PRAGMA user_version = 1');db.close();const before=readFileSync(file);
  assert.throws(()=>ownerSyncFixture(home,createImagesPlugin(),'personal'),/SPACE_OWNERSHIP_MISMATCH/u);
  assert.deepEqual(readFileSync(file),before);
 }
 // SLIM-05 (Decision 70): same-space DB opens idempotently with CREATE TABLE/INDEX IF NOT EXISTS across user_version.
 for(const [version,schema] of [[1,currentSql+'; DROP INDEX jobs_created;'],[2,currentSql]] as const){
  const root=mkdtempSync(join(tmpdir(),'sync-idempotent-schema-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const home=join(root,'images'),space=personalStorageSpace('https://auth.example.test','work','alice');
  const stored=ensureStorageSpace(home,space),file=partitionLibraryFile(home,'personal', IMAGES_PLUGIN_ID);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(schema);bindDatabaseSpace(db,stored);db.exec(`PRAGMA user_version = ${version}`);db.close();
  const scope=partitionPluginScope(home,'personal',IMAGES_PLUGIN_ID,IMAGES_PLUGIN_ID+'-test');
  const opened=openPartitionPluginDatabase(scope,home,imagesManifest,()=>{},{install_id:IMAGES_PLUGIN_ID+'-test',installation_generation:'one'});
  try{
   const check=new DatabaseSync(file,{readOnly:true});
   try{
    assert.ok(check.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='jobs_created'").get(),'missing index recreated idempotently');
   }finally{check.close();}
  }finally{opened.close();}
 }
});

test('S-128 PCSYNC-11 the Images owner refuses a symlinked assets directory before exporting bytes',async t=>{
 const home=mkdtempSync(join(tmpdir(),'images-symlink-refusal'));const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 const runtime=await imageRuntimeFixture(t,{home});const sync=await imageSyncFixture(runtime);t.after(()=>sync.close());const external=join(home,'external');mkdirSync(external);const secret=Buffer.from('not-an-authorized-saved-image');writeFileSync(join(external,'aa.png'),secret);const assets=runtime.assetsDirectory('project');rmSync(assets,{recursive:true,force:true});mkdirSync(dirname(assets),{recursive:true});symlinkSync(external,assets);
 const db=new DatabaseSync(runtime.library('project'));try{db.prepare("INSERT INTO jobs VALUES ('image','request','hash','','','openai-images','saved','prompt','','','succeeded',?,'','2026-10-18T00:00:00Z',NULL,NULL)").run(JSON.stringify([{id:'picture',mime_type:'image/png',byte_length:secret.length,filename:'aa.png'}]));}finally{db.close();}
 const r=sync.replica({spaceId:space.spaceId,authorize(){},canUploadProject:()=>true,project:()=>({title:'P'}),hasArtifact:()=>false});assert.throws(()=>r.next(),syncRefusal('host.owner_file_unsafe'));assert.equal(r.counts().pending,1);assert.deepEqual(readFileSync(join(external,'aa.png')),secret);
});


test('Images deletion preserves an unfrozen original and bounded GC keeps shared references, with offline undo',async t=>{
 const home=mkdtempSync(join(tmpdir(),'images-local-retention-'));const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 const release=bindPersonalSpaceAuthority(home,space.spaceId,()=>{});t.after(release);
 const runtime=await imageRuntimeFixture(t,{home}),client=runtime.client('project');t.after(()=>rmSync(home,{recursive:true,force:true}));
 const sync=await imageSyncFixture(runtime);t.after(()=>sync.close());const context={spaceId:space.spaceId,authorize(){},canUploadProject:()=>true,project:()=>({title:'P'}),hasArtifact:()=>false},replica=sync.replica(context);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L8UAAAAASUVORK5CYII=','base64'),directory=runtime.assetsDirectory('project'),filename='aaaaaaaa.png';mkdirSync(directory,{recursive:true});writeFileSync(join(directory,filename),png);
 const db=new DatabaseSync(runtime.library('project'));t.after(()=>db.close());const image={id:'picture',filename,mime_type:'image/png',byte_length:png.length};
 for(const id of ['first','shared'])db.prepare("INSERT INTO jobs VALUES (?,?,'hash','','','openai-images','saved','prompt','','','succeeded',?,'','2026-10-18T00:00:00Z',NULL,NULL)").run(id,'request-'+id,JSON.stringify([image]));
 const old=new Date(Date.now()-172800000);utimesSync(join(directory,filename),old,old);await client.invoke(imagesActions.delete,{id:'first'});assert.equal(existsSync(join(directory,filename)),true,'another live job protects shared bytes');
 await client.invoke(imagesActions.delete,{id:'shared'});assert.equal(existsSync(join(directory,filename)),false,'only old unreferenced bytes are collected after durable preimages');
 const records=replica.recoveries!().filter(row=>row.choice==='local_delete');assert.equal(records.length,2);assert.ok(replica.counts().pending>0);
 for(const row of records){
  assert.equal(row.revision,0);
  const inspected=replica.inspectRecovery!(row.id)!;
  assert.equal(inspected.hasRemote,false);
  await sync.prepare(row.key,inspected.local);
  replica.restoreRecovery!(row.id,'local',0);
 }
 for(let revision=1;revision<=2;revision++){
  const upload=replica.next()!;assert.notEqual(upload.value,null);
  replica.acknowledge(upload.key,upload.operationId,revision);
 }
 for(const row of records){
  const saved=replica.inspectRecovery!(row.id)!;
  assert.throws(()=>replica.restoreRecovery!(row.id,'remote',saved.revision),syncRefusal('sync.recovery_choice_invalid'));
 }
 assert.equal(replica.next(),null);
 assert.equal((await client.invoke(imagesActions.list,{})).items.length,2);
 const {job:restored}=await client.invoke(imagesActions.get,{id:'first'});assert.deepEqual(readFileSync(join(directory,restored.images[0]!.filename)),png);assert.equal(replica.cursor(),0,'local undo never invents a server head');
 release();await assert.rejects(client.invoke(imagesActions.delete,{id:'first'}),{code:'actions.forbidden'});assert.equal((await client.invoke(imagesActions.get,{id:'first'})).job.id,'first');
});

test('C-09 a deleted image keeps its original here for 30 days: the Host sweep then clears the record with its bytes, and nothing else',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const home=mkdtempSync(join(tmpdir(),'images-thirty-days-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 let release=bindPersonalSpaceAuthority(home,space.spaceId,()=>{});t.after(()=>release());
 const runtime=await imageRuntimeFixture(t,{home}),client=runtime.client('project');await client.invoke(imagesActions.list,{});
 const sync=await imageSyncFixture(runtime);t.after(()=>sync.close());
 const replica=sync.replica({spaceId:space.spaceId,authorize(){},canUploadProject:()=>true,project:()=>({title:'P'}),hasArtifact:()=>false});
 const directory=runtime.assetsDirectory('project');mkdirSync(directory,{recursive:true});
 const db=new DatabaseSync(runtime.library('project'));t.after(()=>db.close());
 const picture=(tail:string)=>Buffer.concat([Buffer.from(IMAGE_PNG,'base64'),Buffer.from(tail)]),bodies=Object.fromEntries(['old','recent','undated','shared'].map(name=>[name,picture(name)]));
 const add=(id:string,body=id)=>{
  const filename=body.padEnd(8,'0').replace(/[^a-f0-9]/g,'a')+'.png';writeFileSync(join(directory,filename),bodies[body]!);
  db.prepare("INSERT INTO jobs VALUES (?,?,'hash','','','openai-images','saved',?,'','','succeeded',?,'','2026-10-18T00:00:00Z',NULL,NULL)").run(id,'request-'+id,id,JSON.stringify([{id:'picture',filename,mime_type:'image/png',byte_length:bodies[body]!.length}]));
  return join(directory,filename);
 };
 for(const id of ['old','recent','undated'])add(id);
 const sharedFile=add('shared-old','shared');add('shared-live','shared');
 const deleted=['old','recent','undated','shared-old'];for(const id of deleted)await client.invoke(imagesActions.delete,{id});
 // A conflict kept on the same journal: its records have no time and never expire.
 const key=(id:string)=>JSON.stringify(['project','image',id]),live=replica.next({excludeKeys:deleted.map(key)})!;assert.equal(live.key,key('shared-live'));
 const theirs=structuredClone(live.value) as {record:{prompt:string}};theirs.record.prompt='changed elsewhere';
 await sync.prepare(live.key,theirs);replica.receive({key:live.key,operationId:'elsewhere',base:0,revision:1,value:theirs});replica.resolve(live.key,'local',1);

 const table=String(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'sync_*_replica_deletions'").all().map(row=>String(row.name)).find(name=>Number(db.prepare(`SELECT count(*) AS n FROM ${name}`).get()!.n)>0));
 const records=table.replace(/deletions$/,'resolutions'),kept=(id:string)=>replica.recoveries!().find(row=>row.choice==='local_delete'&&row.key===key(id));
 const stored=(name:string)=>db.prepare(`SELECT count(*) AS n FROM ${records} WHERE instr(local_json,?)>0`).get(bodies[name]!.toString('base64'))!.n;
 const day=86_400_000,times=()=>Object.fromEntries(db.prepare(`SELECT r.key,d.deleted_at FROM ${records} r LEFT JOIN ${table} d ON d.resolution_id=r.id WHERE r.choice='local_delete'`).all().map(row=>[JSON.parse(String(row.key))[2],row.deleted_at]));
 for(const at of Object.values(times()))assert.ok(Math.abs(Date.now()-Number(at))<60_000,'each deletion is dated as it is written');
 const age=(id:string,days:number)=>db.prepare(`UPDATE ${table} SET deleted_at=? WHERE resolution_id=?`).run(Date.now()-days*day,Number(kept(id)!.id));
 age('old',30);age('shared-old',30);age('recent',29);
 db.prepare(`DELETE FROM ${table} WHERE resolution_id=?`).run(Number(kept('undated')!.id));
 const oldId=kept('old')!.id,sweep=async()=>{t.mock.timers.tick(60_000);for(let i=0;i<50;i++)await setImmediate();};

 // Signed out, nothing is touched. Signed in again, a clearing that fails half way leaves the record, its bytes and its time.
 release();await sweep();assert.ok(kept('old'));
 release=bindPersonalSpaceAuthority(home,space.spaceId,()=>{});
 db.exec(`CREATE TRIGGER cut_off BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'cut off'); END`);
 sweepDeletedOriginals(home,'project',()=>{});assert.ok(kept('old'));assert.equal(stored('old'),1);assert.ok(times().old);assert.equal(times().undated,null);
 db.exec('DROP TRIGGER cut_off');await sweep();

 assert.equal(kept('old'),undefined);assert.equal(stored('old'),0);assert.equal(kept('shared-old'),undefined);
 assert.deepEqual(readFileSync(sharedFile),bodies.shared,'the file another image still uses stays');
 assert.deepEqual(replica.recoveries!().filter(row=>row.choice!=='local_delete').map(row=>[row.key,row.choice]),[[key('shared-live'),'local']],'a conflict record stays');
 assert.ok(Math.abs(Date.now()-Number(times().undated))<60_000,'an original without a time is dated now: not cleared at once, not kept forever');
 assert.throws(()=>replica.restoreRecovery!(oldId,'local',0),syncRefusal('sync.recovery_choice_invalid'));

 // 29 days: still here, and it can be put back; its time goes with that, so the next sweep counts again.
 const recent=kept('recent')!;await sync.prepare(recent.key,replica.inspectRecovery!(recent.id)!.local);replica.restoreRecovery!(recent.id,'local',0);
 assert.equal((await client.invoke(imagesActions.get,{id:'recent'})).job.status,'succeeded');assert.equal(times().recent,null);
 db.prepare(`DELETE FROM ${records} WHERE id=?`).run(Number(kept('undated')!.id));
 assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n,0,'a time never outlives its record');
});

test('C-09 C-11 the sweep of deleted originals makes no library, skips another space, and one unreadable library does not stop the rest',async t=>{
 const home=mkdtempSync(join(tmpdir(),'images-sweep-scope-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const space=personalStorageSpace('https://auth.example.test','work','alice');ensureStorageSpace(home,space);
 t.after(bindPersonalSpaceAuthority(home,space.spaceId,()=>{}));
 const journal='sync_'+'a'.repeat(28);
 const library=(pluginId:string,owner=space)=>{
  const file=partitionLibraryFile(home,'project',pluginId);mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(file);db.exec(replicaSchemaSql(journal));bindDatabaseSpace(db,owner);
  db.exec(`INSERT INTO ${journal}_replica_resolutions(key,choice,local_json,remote_json) VALUES('k','local_delete','"original"','null')`);db.close();return file;
 };
 const dated=(file:string)=>{const db=new DatabaseSync(file,{readOnly:true});try{return !!db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(`${journal}_replica_deletions`);}finally{db.close();}};
 const broken=partitionLibraryFile(home,'project','00000000-0000-4000-8000-000000000001');mkdirSync(dirname(broken),{recursive:true,mode:0o700});writeFileSync(broken,'not a database');
 const foreign=library('00000000-0000-4000-8000-000000000002',personalStorageSpace('https://auth.example.test','work','bob')),own=library('00000000-0000-4000-8000-000000000003');
 const before=readdirSync(dirname(own));
 assert.throws(()=>sweepDeletedOriginals(home,'project',()=>{throw new Error('HOST_CLOSED');}),/HOST_CLOSED/);assert.equal(dated(own),false);
 sweepDeletedOriginals(home,'project',()=>{});
 assert.equal(dated(own),true);assert.equal(dated(foreign),false);assert.equal(readFileSync(broken,'utf8'),'not a database');
 assert.deepEqual(readdirSync(dirname(own)),before);sweepDeletedOriginals(home,'never-opened',()=>{});assert.equal(existsSync(join(home,'projects','never-opened')),false);
});

test('Images deletion keeps a preimage past 100 MB: no byte cap of the platform, only what the runtime cannot hold refuses as sync_journal.sync_limit',()=>{
 const rows:unknown[][]=[];
 retainLocalReplicaSnapshot({prepare:()=>({run:(...parameters:string[])=>{rows.push(parameters);}})},'images:big',{body:'x'.repeat(100_000_001)},()=>{});
 assert.equal(rows.length,1);
 for(const failure of [new RangeError('Invalid string length'),Object.assign(new Error('string or blob too big'),{code:'ERR_SQLITE_ERROR',errcode:18})]){
  assert.throws(()=>retainLocalReplicaSnapshot({prepare:()=>({run:()=>{throw failure;}})},'images:big',{body:'x'},()=>{}),{code:'sync_journal.sync_limit'});
 }
 const other=new Error('disk I/O error');
 assert.throws(()=>retainLocalReplicaSnapshot({prepare:()=>({run:()=>{throw other;}})},'images:big',{body:'x'},()=>{}),error=>error===other);
});
