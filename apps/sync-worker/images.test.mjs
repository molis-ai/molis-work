import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import { openPersonSettings } from '@molis-ai/molis-work-service-person-settings';
import { person } from '../../tests/fixtures/home-runtime.ts';
import { imagesActions, IMAGES_CONNECTIONS_SETTING, IMAGES_ACTION_PERMISSIONS, imagesManifest } from '@molis-ai/molis-work-plugin-images';
import { molisWorkHostProjectReference, withConnectorConnections, readHomePluginInstallations } from '@molis-ai/molis-work-app-local-host';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { cloudFixture } from './testing.mjs';
import {chooseAndVerifyRetention, exerciseOwnerChoices, runOwners} from './fixtures/owner-conflict.mjs';
import {runtimePersonalSync,prepareSyncTestHome} from '../../tests/fixtures/runtime-personal-sync.ts';
import {httpsImageProvider} from '../../tests/fixtures/https-image-provider.ts';
import {pinImageAccountByCard} from '../../tests/fixtures/images-runtime.ts';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginLibraryPath } from '@molis-ai/molis-work-contracts/platform/plugin-identity';

const smallPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const partSize=4*1024*1024;
const padding=Buffer.alloc(5*1024*1024,0x58);padding.write('Comment\0');
const type=Buffer.from('tEXt'),length=Buffer.alloc(4),crc=Buffer.alloc(4);
length.writeUInt32BE(padding.length);crc.writeUInt32BE(crc32(padding,crc32(type)));
const PNG=Buffer.concat([smallPng.subarray(0,-12),length,type,padding,crc,smallPng.subarray(-12)]);
const imageDigest=createHash('sha256').update(PNG).digest('hex');
test('PCSYNC-IMG-READ-01 Images transfers saved bytes/history through actual D1/R2 and reads via actions without services or runners',async t=>{
 const f=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'molis-images-sync-'));
 const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['a','b'].map(n=>join(root,n));homes.forEach(h=>{ensureStorageSpace(h,space);prepareSyncTestHome(h);});
 let executions=0;
 // A keyed HTTPS service (decision 98: Images uses only keyed services); the person pins an account to it through the connection card.
 const provider=await httpsImageProvider(t,async(req,res)=>{for await(const _ of req){}executions++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{b64_json:PNG.toString('base64')}]}));});
 const previous=process.env.MOLIS_WORK_SYNC_ORIGIN;process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previous;});const nativeFetch=globalThis.fetch, partLengths=[];
 t.mock.method(globalThis,'fetch',(url,init)=>{
  const request=new URL(String(url));
  if(request.origin!=='https://sync.example.test')return nativeFetch(url,init);
  if(request.pathname==='/v1/blobs/chunk'&&request.searchParams.get('digest')===imageDigest&&init?.method==='PUT')partLengths.push(init.body.byteLength);
  return f.transport(url,init);
 });
 // Images runs in each partition it is added to (batch 108): both Homes add it to the project, and its library is that partition's.
 const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async c=>{const created=await c.createProject({display_name:'Pictures',actor_id:'alice'});await c.addProjectPlugin({project_id:created.project_id,plugin_id:'images',actor_id:'alice'});return created;});
 const target=await withMolisWorkProjectCatalog({homeDirectory:homes[1]},async c=>{const synced=await c.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},()=>{});await c.addProjectPlugin({project_id:project.project_id,plugin_id:'images',actor_id:'alice'});return synced;});
 const library=index=>join(partitionRoot(homes[index],project.project_id),pluginLibraryPath(imagesManifest.plugin_uuid));
 const runtimes=await Promise.all(homes.map(home=>runtimePersonalSync(home,space,()=>{},{accessToken:async()=>'alice',authOrigin:'https://auth.example.test'}))),hosts=runtimes.map(runtime=>runtime.host);t.after(async()=>{try{for(const runtime of runtimes)await runtime.close();}finally{rmSync(root,{recursive:true,force:true});}});
 const actions=hosts.map((host,i)=>bindActionClient(host.actionClient(molisWorkHostProjectReference({databasePath:[project,target][i].database_path,projectId:project.project_id})),()=>({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:project.project_id,audience:'user',principal:{kind:'human',entry:'workbench'},permissions:IMAGES_ACTION_PERMISSIONS})));
 const generate=async(index,request_id,prompt)=>{
  const {connection}=await actions[index].invoke(imagesActions.saveConnection,{name:'This-device-only',api_format:'openai-images',base_url:provider.origin,model:'synthetic'});
  const account=withConnectorConnections(homes[index],store=>store.createToken({serviceId:'image-api',displayName:'Image test account',token:'fixture-image-key'}));
  pinImageAccountByCard(homes[index],connection,account.connection_id);
  const {job:started}=await actions[index].invoke(imagesActions.start,{request_id,connection_id:connection.id,prompt});
  const deadline=Date.now()+10000;
  for(;;){
   const {job}=await actions[index].invoke(imagesActions.get,{id:started.id});
   if(job.status!=='running'){assert.equal(job.status,'succeeded');return job;}
   assert.ok(Date.now()<deadline,'image generation did not settle');await setTimeout(10);
  }
 };
 const job=await generate(0,'only-click','Saved picture');
 assert.equal(job.status,'succeeded');assert.equal(executions,1);
 const selection={plugin_id:imagesManifest.plugin_uuid,publisher_id:imagesManifest.publisher.publisher_id,publisher_signature:imagesManifest.publisher.signature,collection_id:imagesManifest.sync.collections[0].id,schema_version:imagesManifest.sync.collections[0].schema_version};
 const clients=runtimes.map(runtime=>runtime.sync);
 await runOwners(...clients);
 await clients[0].save({spaceId:space.spaceId,revision:0,selections:[selection]});
 await runOwners(clients[1],clients[0]);
 const ns=JSON.stringify([selection.plugin_id,selection.publisher_id,selection.publisher_signature,selection.collection_id,selection.schema_version]);
 const imageKey=id=>JSON.stringify([project.project_id,JSON.stringify([project.project_id,'image',id])]);
 const event=await f.db.prepare('SELECT revision FROM sync_events WHERE namespace=? AND key=?').bind(ns,imageKey(job.id)).first();
 assert.ok(event);
 const path=join(partitionRoot(homes[1],project.project_id),'plugin-files',imagesManifest.plugin_uuid,'assets');
 const files=()=>existsSync(path)?readdirSync(path).sort():[];
 assert.deepEqual(files(),[]);
 const preview=await clients[1].history.inspect(ns,imageKey(job.id),event.revision);
 assert.equal(preview.value.value.images[0].byte_length,PNG.length);
 assert.deepEqual(files(),[],'history inspection validates the bytes without materializing owner files');
 await assert.rejects(actions[1].invoke(imagesActions.get,{id:job.id}),{code:'images.not_found'});
 await runOwners(clients[1]);
 const restored=(await actions[1].invoke(imagesActions.get,{id:job.id})).job;assert.equal(restored.prompt,job.prompt);assert.equal(restored.connection_id,'');assert.equal(restored.status,'succeeded');
 assert.deepEqual(await actions[1].invoke(imagesActions.list,{}),{items:[restored],next_cursor:null});assert.deepEqual(Buffer.from((await actions[1].invoke(imagesActions.image,{id:job.id,image_id:job.images[0].id})).base64,'base64'),PNG);
 assert.deepEqual((await actions[1].invoke(imagesActions.connections,{})).connections,[]);assert.equal(executions,1);
 assert.deepEqual(partLengths,[partSize,PNG.length-partSize],'the original follows the 4 MiB wire part size');
 const db=new DatabaseSync(library(1));try{assert.equal(db.prepare('SELECT runner_id FROM jobs WHERE id=?').get(job.id).runner_id,null);}finally{db.close();}
 const events=await f.db.prepare('SELECT value FROM sync_events').all();assert.doesNotMatch(events.results.map(r=>r.value).join(''),/only-click|runner_id|input_hash|connection_id|filename|base_url/);assert.ok((await f.bucket.list()).objects.length>=2,'raw PNG and owner JSON are private R2 content');
 // Owner edit versus remote edit: both versions retained, compare then resolve with an observed revision.
 const edit=(index,prompt)=>{const db=new DatabaseSync(library(index));try{db.prepare('UPDATE jobs SET prompt=? WHERE id=?').run(prompt,job.id);}finally{db.close();}};
 edit(0,'source edit');edit(1,'other edit');await clients[0].run();await clients[1].run();const collection=clients[1].status().collections.find(c=>c.selection.plugin_id===selection.plugin_id&&c.selection.collection_id===selection.collection_id);assert.equal(collection.conflicts.length,1);
 const key=collection.conflicts[0].key;assert.equal(key,imageKey(job.id));
 const seen=clients[1].inspectConflict(ns,key);assert.equal(seen.local.value.record.prompt,'other edit');assert.equal(seen.remote.value.record.prompt,'source edit');await clients[1].resolve(ns,key,'remote',seen.revision,seen.state);assert.equal(clients[1].recoveries(ns).length,1);
 await exerciseOwnerChoices(clients,'saved_images',{
  read:async index=>(await actions[index].invoke(imagesActions.get,{id:job.id})).job.prompt,
  edit,
  values:{returned:'B imported an alternate saved prompt',remote:'A offline prompt',local:'B offline prompt',secondRemote:'Second A offline prompt',secondLocal:'Second B offline prompt'},
 });
 const count=(await f.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;await clients[0].run();await clients[1].run();assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n,count,'receipts prevent echo');
 const another=await generate(1,'explicit-b-click','B generation');
 await runOwners(clients[1],clients[0]);
 const back=(await actions[0].invoke(imagesActions.get,{id:another.id})).job;
 assert.equal(back.prompt,'B generation');assert.equal(back.connection_id,'');
 assert.equal(executions,2,'only the two explicit generation actions execute');
 const selectTrash=async key=>{
  const trash=await (await f.call('/v1/trash')).json();
  const entry=trash.items.find(item=>item.namespace===ns&&item.key===key);
  assert.ok(entry);
  const purge=await f.call('/v1/trash/purge','alice',{namespace:ns,key,revision:entry.revision,confirm:true});
  assert.equal(purge.status,200,await purge.clone().text());
  assert.equal((await f.call('/v1/maintenance','alice',{})).status,200);
 };
 const parts=async()=> (await f.bucket.list()).objects.filter(object=>object.key.includes('/'+imageDigest+'/'));
 const references=async()=> (await f.db.prepare('SELECT COUNT(*) AS n FROM sync_event_blobs WHERE space=? AND digest=?').bind(space.spaceId,imageDigest).first()).n;
 assert.equal((await parts()).length,2);
 // Advance this reservation's age in the isolated D1 fixture. A real reference
 // still protects it after the one-day collection grace has elapsed.
 await f.db.prepare('UPDATE sync_blobs SET created_at=unixepoch()*1000-172800000 WHERE space=? AND digest=?').bind(space.spaceId,imageDigest).run();
 // B remains on a stale branch while A deletes. The deletion must win when chosen,
 // and its former R2 parts remain live only because the second saved job still refers to them.
 edit(1,'Stale offline prompt');
 await actions[0].invoke(imagesActions.delete,{id:job.id});
 await runOwners(clients[0],clients[1]);
 await chooseAndVerifyRetention(clients[1],'saved_images','remote');
 for(const action of actions)await assert.rejects(action.invoke(imagesActions.get,{id:job.id}),{code:'images.not_found'});
 await selectTrash(key);
 assert.ok(await references()>0,'the surviving business event still references the original');
 assert.equal((await parts()).length,2,'a live saved job retains the shared R2 bytes');
 assert.deepEqual(Buffer.from((await actions[0].invoke(imagesActions.image,{id:another.id,image_id:another.images[0].id})).base64,'base64'),PNG);
 const usage=async()=> (await (await f.call('/v1/quota')).json()).usedBytes;
 const beforeCleanup=await usage();
 await actions[1].invoke(imagesActions.delete,{id:another.id});
 await runOwners(clients[1],clients[0]);
 await selectTrash(imageKey(another.id));
 assert.equal(await references(),0);
 assert.deepEqual(await parts(),[]);
 assert.ok(beforeCleanup-await usage()>=PNG.length,'reclaiming the final reference releases raw picture storage');
 await runOwners(clients[0],clients[1]);
 for(const action of actions)await assert.rejects(action.invoke(imagesActions.get,{id:another.id}),{code:'images.not_found'});
 assert.equal(executions,2);
});


test('SYNC-T02 portable preferences wait for a local installation and replay without credentials', async t => {
  const cloud = await cloudFixture(t);
  const root = mkdtempSync(join(tmpdir(), 'molis-cold-settings-'));
  const authOrigin = 'https://auth.example.test';
  const space = personalStorageSpace(authOrigin, 'work', 'alice');
  const previous = process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test';
  const a = join(root, 'a'), b = join(root, 'b');
  const active = new Set();
  t.after(async () => {
    if (previous === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previous;
    for (const device of active) await device.close();
    rmSync(root, {recursive:true, force:true});
  });
  t.mock.method(globalThis, 'fetch', (url, init) => {
    assert.equal(new URL(String(url)).origin, process.env.MOLIS_WORK_SYNC_ORIGIN);
    if (init?.body) assert.ok(!Buffer.from(init.body).includes('device-only-reference'));
    return cloud.transport(url, init);
  });
  for (const home of [a,b]) { ensureStorageSpace(home, space); prepareSyncTestHome(home); }
  const enable = home => withMolisWorkProjectCatalog({homeDirectory:home}, async catalog => {
    await catalog.addProjectPlugin({project_id:'personal', plugin_id:'images', actor_id:'alice'});
  });
  const start = async home => {
    const device = await runtimePersonalSync(home, space, () => {}, {authOrigin,accessToken:async () => 'alice'});
    active.add(device);
    return device;
  };
  const installation = home => readHomePluginInstallations(home, id => id === imagesManifest.plugin_uuid ? imagesManifest : undefined,
    {pluginId:imagesManifest.plugin_uuid})[0];
  await enable(a);
  const source = await start(a);
  const target = await start(b);
  const me = {...person([]), actor_id:LOCAL_PERSON_ACTOR_ID};
  const pref = imagesManifest.person_settings;
  const store = openPersonSettings(a);
  try {
    const owner = {install_id:installation(a).install_id,plugin_id:imagesManifest.plugin_uuid};
    store.set(me,owner,pref,IMAGES_CONNECTIONS_SETTING,{label:'portable service'});
    store.set(me,owner,pref,'pending_deletes',['device-only-reference']);
  } finally { store.close(); }
  await source.sync.run();
  const row = source.sync.status().collections.find(c => c.selection.collection_id === 'person_settings');
  await source.sync.save({...source.sync.policy(), selections:[row.selection]});
  await source.sync.run();
  assert.equal(source.sync.status().error, null);
  await target.sync.run();
  const waiting = await target.sync.settingsStatus();
  assert.equal(waiting.error, null);
  assert.equal(waiting.progress.failures, 0);
  assert.equal(waiting.collections.find(c => c.selection.collection_id === 'person_settings').waitingPlugin,imagesManifest.name);
  assert.equal(installation(b), undefined, 'receiving settings must not install a plugin');
  await target.close();
  active.delete(target);
  await enable(b);
  const resumed = await start(b);
  await resumed.sync.run();
  const status = await resumed.sync.settingsStatus();
  assert.equal(status.error, null);
  assert.equal(status.progress.failures, 0);
  assert.equal(status.collections.find(c => c.selection.collection_id === 'person_settings').waitingPlugin,null);
  const copy = openPersonSettings(b);
  try {
    const id = installation(b).install_id;
    assert.equal(copy.get(me,id,pref,IMAGES_CONNECTIONS_SETTING)?.value.label,'portable service');
    assert.equal(copy.get(me,id,pref,'pending_deletes'),null);
  } finally { copy.close(); }
});
