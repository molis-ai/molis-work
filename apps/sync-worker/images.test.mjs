import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { imagesActions, IMAGES_ACTION_PERMISSIONS, imagesManifest } from '@molis-ai/molis-work-plugin-images';
import { molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host/testing';
import { bindActionClient } from '@molis-ai/molis-work-contracts/platform/actions';
import { runWithLocale } from '@molis-ai/molis-work-host-base';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { cloudFixture } from './testing.mjs';
import {runtimePersonalSync,prepareSyncTestHome} from '../../tests/fixtures/runtime-personal-sync.ts';
import {httpsImageProvider} from '../../tests/fixtures/https-image-provider.ts';
import {saveImageService} from '../../tests/fixtures/image-services.ts';
import { shippedPack } from '../../tests/fixtures/shipped-language-file.ts';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import { partitionRoot } from '@molis-ai/molis-work-module-projects';
import {LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import { pluginLibraryPath } from '@molis-ai/molis-work-contracts/platform/plugin-identity';

const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
test('PCSYNC-IMG-READ-01 Images transfers saved bytes/history through actual D1/R2 and reads via actions without services or runners',t=>runWithLocale('zh',async()=>{
 const f=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'molis-images-sync-'));
 const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['a','b'].map(n=>join(root,n));homes.forEach(h=>{ensureStorageSpace(h,space);prepareSyncTestHome(h);});
 let executions=0;
 // A keyed HTTPS service, saved with its key in the model settings of the first Home alone.
 const provider=await httpsImageProvider(t,async(req,res)=>{for await(const _ of req){}executions++;res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:[{b64_json:PNG.toString('base64')}]}));});
 const previous=process.env.MOLIS_WORK_SYNC_ORIGIN;process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previous;});const nativeFetch=globalThis.fetch;t.mock.method(globalThis,'fetch',(url,init)=>new URL(String(url)).origin==='https://sync.example.test'?f.transport(url,init):nativeFetch(url,init));
 // Images runs in each partition it is added to (batch 108): both Homes add it to the project, and its library is that partition's.
 const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async c=>{const created=await c.createProject({display_name:'Pictures',actor_id:'alice'});await c.addProjectPlugin({project_id:created.project_id,plugin_id:imagesManifest.plugin_uuid,actor_id:'alice'});return created;});
 const target=await withMolisWorkProjectCatalog({homeDirectory:homes[1]},async c=>{const synced=await c.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},()=>{});await c.addProjectPlugin({project_id:project.project_id,plugin_id:imagesManifest.plugin_uuid,actor_id:'alice'});return synced;});
 const library=index=>join(partitionRoot(homes[index],project.project_id),pluginLibraryPath(imagesManifest.plugin_uuid));
 const runtimes=await Promise.all(homes.map(home=>runtimePersonalSync(home,space,()=>{},{accessToken:async()=>'alice',authOrigin:'https://auth.example.test'}))),hosts=runtimes.map(runtime=>runtime.host);t.after(async()=>{try{for(const runtime of runtimes)await runtime.close();}finally{rmSync(root,{recursive:true,force:true});}});
 const actions=hosts.map((host,i)=>bindActionClient(host.actionClient(molisWorkHostProjectReference({databasePath:[project,target][i].database_path,projectId:project.project_id})),()=>({actor_id:LOCAL_PERSON_ACTOR_ID,project_id:project.project_id,audience:'user',principal:{kind:'human',entry:'workbench'},permissions:IMAGES_ACTION_PERMISSIONS})));
 const {model}=await saveImageService(homes[0],{name:'This-device-only',base_url:provider.origin,model:'synthetic',key:'fixture-image-key'});
 const {job:started}=await actions[0].invoke(imagesActions.start,{request_id:'only-click',model,prompt:'Saved picture'});
 let job;const deadline=Date.now()+5000;do{job=(await actions[0].invoke(imagesActions.get,{id:started.id})).job;if(job.status==='running')await setTimeout(10);}while(job.status==='running'&&Date.now()<deadline);
 assert.equal(job.status,'succeeded');assert.equal(executions,1);
 const selection={plugin_uuid:imagesManifest.plugin_uuid,collection_id:imagesManifest.sync.collections[0].id};
 const clients=runtimes.map(runtime=>runtime.sync);await clients[0].run();await clients[1].run();
 await clients[0].save({spaceId:space.spaceId,revision:0,selections:[selection]});await clients[0].run();await clients[1].run();clients.forEach(c=>assert.equal(c.status().error,null));
 const restored=(await actions[1].invoke(imagesActions.get,{id:job.id})).job;assert.equal(restored.prompt,job.prompt);assert.equal(restored.connection_id,'');assert.equal(restored.status,'succeeded');
 assert.deepEqual(await actions[1].invoke(imagesActions.list,{}),{items:[restored],next_cursor:null});assert.deepEqual(Buffer.from((await actions[1].invoke(imagesActions.image,{id:job.id,image_id:job.images[0].id})).base64,'base64'),PNG);
 assert.deepEqual((await actions[1].invoke(imagesActions.models,{})).models,[]);assert.equal(executions,1);
 const db=new DatabaseSync(library(1));try{assert.equal(db.prepare('SELECT runner_id FROM jobs WHERE id=?').get(job.id).runner_id,null);}finally{db.close();}
 const events=await f.db.prepare('SELECT value FROM sync_events').all();assert.doesNotMatch(events.results.map(r=>r.value).join(''),/only-click|runner_id|input_hash|connection_id|filename|base_url/);assert.ok((await f.bucket.list()).objects.length>=2,'raw PNG and owner JSON are private R2 content');
 // Owner edit versus remote edit: both versions retained, compare then resolve with an observed revision.
 const edit=(index,prompt)=>{const db=new DatabaseSync(library(index));try{db.prepare('UPDATE jobs SET prompt=? WHERE id=?').run(prompt,job.id);}finally{db.close();}};
 edit(0,'source edit');edit(1,'other edit');await clients[0].run();await clients[1].run();const collection=clients[1].status().collections.find(c=>c.selection.plugin_uuid===selection.plugin_uuid&&c.selection.collection_id===selection.collection_id);assert.equal(collection.conflicts.length,1);
 const key=collection.conflicts[0].key,ns=JSON.stringify([selection.plugin_uuid,selection.collection_id]);
 const seen=clients[1].inspectConflict(ns,key);assert.equal(seen.local.value.record.prompt,'other edit');assert.equal(seen.remote.value.record.prompt,'source edit');await clients[1].resolve(ns,key,'remote',seen.revision,seen.state);assert.equal(clients[1].recoveries(ns).length,1);
 const count=(await f.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;await clients[0].run();await clients[1].run();assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n,count,'receipts prevent echo');
 // Continuing a pinned picture must keep its bytes and leave the private generation prompt on the original job.
 const ref=molisWorkHostProjectReference({databasePath:project.database_path,projectId:project.project_id});
 const source=hosts[0].actionClient(ref),caller=await hosts[0].localPersonContext(ref);
 const kind=imagesManifest.push.kinds.find(item=>item.kind==='generated_image');
 const {artifact:{version_uuid}}=await source.invoke(caller,{capability_id:kind.pin_action},{subject_id:job.id+'/'+job.images[0].id});
 const resume=locale=>runWithLocale(locale,async()=>source.invoke(await hosts[0].localPersonContext(ref),{capability_id:kind.continue_action},{request_id:'picture-copy',artifact:{
  version_uuid,artifact_type_id:'images.picture',availability:'available',content_kind:'reference',content_ref:version_uuid,
 }}));
 const {open}=await resume('ja');
 assert.notEqual(open.id,job.id);
 assert.equal(open.title,shippedPack('plugins/native/images/locales/ja.json').messages['images.publication.picture']);
 const repeated=await resume('en');
 assert.equal(repeated.open.id,open.id);
 assert.equal(repeated.open.title,shippedPack('plugins/native/images/locales/en.json').messages['images.publication.picture']);
 await clients[0].run();await clients[1].run();clients.forEach(client=>assert.equal(client.status().error,null));
 const copied=(await actions[1].invoke(imagesActions.get,{id:open.id})).job;
 assert.deepEqual([copied.status,copied.prompt,copied.model,copied.connection_id,copied.images.length],['saved','','','',1]);
 const picture=await actions[1].invoke(imagesActions.image,{id:copied.id,image_id:copied.images[0].id});
 assert.deepEqual(Buffer.from(picture.base64,'base64'),PNG);
 await actions[0].invoke(imagesActions.delete,{id:job.id});await clients[0].run();await clients[1].run();await assert.rejects(actions[1].invoke(imagesActions.get,{id:job.id}),{code:'images.not_found'});assert.equal(executions,1);
}));
