import {runtimePersonalSync} from '../../tests/fixtures/runtime-personal-sync.ts';
import {feedManifest} from '@molis-ai/molis-work-plugin-feed';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace,runWithMolisWorkHome,createEvidenceContentStore,createLazyFileSecretStore} from '@molis-ai/molis-work-storage';
import {SignalsModule,SourcesModule,FeedModule,fromProjectConnection} from '@molis-ai/molis-work-plugin-feed/store';
import {feedLedgerPort} from '../../tests/fixtures/feed-ledger.ts';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {LocalProjectDatabase} from '@molis-ai/molis-work-app-local-host';
import {createDemoFeedApplication} from '../../tests/fixtures/feed-assembly.ts';
import {cloudFixture} from './testing.mjs';
import {chooseAndVerifyRetention, exerciseOwnerChoices, runOwners} from './fixtures/owner-conflict.mjs';

test('PCSYNC-01/11/12/15/22 Messages and exact evidence cross actual Host/Rust/D1/R2 without keys, listeners or automatic Inbox work',async t=>{
 const cloud=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'molis-feed-cloud-'));const runtimes=[];t.after(async()=>{for(const runtime of runtimes)await runtime.close();rmSync(root,{recursive:true,force:true});});
 const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['a','b'].map(n=>join(root,n));homes.forEach(h=>ensureStorageSpace(h,space));
 const env={MOLIS_WORK_SYNC_ORIGIN:'https://sync.example.test',MOLIS_WORK_SYNC_LOCAL:undefined,MOLIS_WORK_SECRET_BACKEND:'file',MOLIS_WORK_ENCRYPTION_KEY:''},previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 for(const [k,v]of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
 t.after(()=>{for(const [k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;});t.mock.method(globalThis,'fetch',cloud.transport);
 const p=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async c=>{const project=await c.createProject({display_name:'Saved messages',actor_id:'alice'});c.addProjectPlugin({project_id:project.project_id,plugin_id:'feed',actor_id:'alice'});return project;});
 const source=new LocalProjectDatabase(p.database_path);t.after(()=>source.close());const at='2026-10-18T00:00:00.000Z',sources=new SourcesModule(fromProjectConnection(source.db));
 sources.commands.save({project_id:p.project_id,source_id:'source',kind:'github',definition_id:'github.notifications',sync_kind:'github',name:'Saved source',description:'Only its description',status:'active',enabled:true,origin:'molis_work',config:{connection_id:'must-not-share-provider'},schedule:{mode:'manual'},connection_ref:'must-not-share-connection',account_label:null,last_sync_at:null,last_outcome:null,last_error_code:null,imported_at:at,updated_at:at});
 const stores=homes.map(home=>runWithMolisWorkHome(home,()=>createEvidenceContentStore({secretStore:createLazyFileSecretStore(home)}))),text='Saved raw evidence 🙂\n'.repeat(21000),ref=stores[0].write(text).contentRef;
 const signals=new SignalsModule(fromProjectConnection(source.db)),draft={project_id:p.project_id,source_id:'source',provider_dedupe_id:'one',kind:'update',occurred_at:at,observed_at:at,payload:{title:'First'},content_refs:[ref],raw_event_id:'raw-fixed',adapter:{plugin_id:'fixture',version:'1.0.0'},provenance:{fixture:true}};
 signals.commands.submitDraft(draft);const signal=signals.commands.submitDraft({...draft,payload:{title:'Second'}}).signal,feed=createDemoFeedApplication(source.db);
 const longTitle='Saved notification 长标题 — '.repeat(40).trimEnd(),longSummary='Summary 保存长摘要🙂 '.repeat(260).trimEnd();
 const result=feed.ingestItem({source:sources.query.get(p.project_id,'source'),externalId:'one',signal:{signal_id:signal.signal_id,revision:2},title:longTitle,summary:longSummary,occurredAt:at,attention:false});
 // The owner module provides the explicit material command; no Host SQL writes business facts.
 const {AttentionModule}=await import('@molis-ai/molis-work-module-attention-resumption'),{createContextLedger}=await import('@molis-ai/molis-work-module-context-ledger');
 const materialOwner=new FeedModule(fromProjectConnection(source.db),new AttentionModule(source.db,{exists:()=>true}),{ledger:feedLedgerPort(createContextLedger(source.db,{authorize:()=>true}))}),item=materialOwner.query.list(p.project_id,{limit:10,offset:0})[0];assert.ok(result);assert.ok(item);
 materialOwner.commands.upsertMaterial({project_id:p.project_id,item_id:item.item_id,material_id:'material',canonical_url:'https://example.test/item',title:'Original',source_name:'Fixture',published_at:at,preview:'Saved preview',content_hash:'provider-fixed-hash',content_ref:ref,content_available:true,content_type:'text/markdown',character_count:text.length,captured_at:at,provenance:{fixture:true},imported_at:at,updated_at:at});
 // The other device explicitly opens the known project before passive synchronization discovery.
 await withMolisWorkProjectCatalog({homeDirectory:homes[1]},async c=>{await c.ensureSyncedProject({project_id:p.project_id,display_name:p.display_name,actor_id:'alice'},()=>{});c.addProjectPlugin({project_id:p.project_id,plugin_id:'feed',actor_id:'alice'});});
 for(const home of homes)runtimes.push(await runtimePersonalSync(home,space,()=>{},{authOrigin:'https://auth.example.test',accessToken:async()=>'alice'}));
 const clients=runtimes.map(runtime=>runtime.sync);
 const select=id=>{const collection=feedManifest.sync.collections.find(row=>row.id===id);assert.ok(collection);return {plugin_id:feedManifest.plugin_uuid,publisher_id:feedManifest.publisher.publisher_id,publisher_signature:feedManifest.publisher.signature,collection_id:id,schema_version:collection.schema_version};};
 const selected=['source_descriptions','messages'].map(id=>({selection:select(id)}));
 await assert.rejects(()=>clients[0].save({...clients[0].policy(),selections:[select('messages')]}),err=>{
  assert.match(err.message,/依赖|需要/);return true;
 });
 assert.deepEqual(clients[0].policy().selections,[]);
 await clients[0].save({...clients[0].policy(),selections:selected.map(c=>c.selection)});await clients[0].run();await clients[1].run();clients.forEach(c=>assert.equal(c.status().error,null));
 const restored=await runtimes[1].withCatalog({homeDirectory:homes[1]},c=>c.listProjects().find(row=>row.project_id===p.project_id));assert.ok(restored);const target=new LocalProjectDatabase(restored.database_path);t.after(()=>target.close());
 const destinationFeed=createDemoFeedApplication(target.db),received=destinationFeed.snapshot(p.project_id);assert.equal(received.feed_items.length,1);assert.equal(received.feed_items[0].title,longTitle);assert.equal(received.feed_items[0].summary,longSummary);assert.equal(destinationFeed.getItem(p.project_id,item.item_id).materials[0].content_ref,ref);assert.equal(stores[1].read(ref),text);assert.equal(new SignalsModule(fromProjectConnection(target.db)).query.list(p.project_id)[0].revision,2);assert.equal(new SignalsModule(fromProjectConnection(target.db)).events.list(p.project_id).length,2);
 assert.equal(new AttentionModule(target.db,{exists:()=>false}).query.list(p.project_id).length,0,'sync does not admit messages into Inbox');assert.equal(new SourcesModule(fromProjectConnection(target.db)).query.get(p.project_id,'source').enabled,false);
 assert.notEqual(createLazyFileSecretStore(homes[0]).get('system:evidence:content-key:v1'),createLazyFileSecretStore(homes[1]).get('system:evidence:content-key:v1'));
 for(const object of (await cloud.bucket.list()).objects){const bytes=Buffer.from(await(await cloud.bucket.get(object.key)).arrayBuffer());assert.doesNotMatch(bytes.toString('utf8'),/must-not-share-provider|must-not-share-connection|evidence-content-key/);}
 const returnedOwner=new FeedModule(fromProjectConnection(target.db),new AttentionModule(target.db,{exists:()=>false}),{ledger:feedLedgerPort(createContextLedger(target.db,{authorize:()=>true}))});
 const owners=[materialOwner,returnedOwner],material=index=>owners[index].query.materials(p.project_id,item.item_id,0,10)[0];
 await exerciseOwnerChoices(clients,'messages',{
  read:index=>material(index).title,
  edit:(index,title)=>owners[index].commands.upsertMaterial({...material(index),title,updated_at:new Date().toISOString()}),
  values:{returned:'Material written on B',remote:'A material',local:'B material',secondRemote:'Second A material',secondLocal:'Second B material'},
 });
 materialOwner.commands.setDisposition(p.project_id,item.item_id,'archived');await clients[0].run();await clients[1].run();assert.equal(createDemoFeedApplication(target.db).snapshot(p.project_id).feed_items[0].disposition,'archived');assert.equal(stores[1].read(ref),text);
 materialOwner.commands.upsertMaterial({...material(0),title:'Stale offline material update'});
 assert.equal(returnedOwner.commands.deleteBySource(p.project_id,'source'),1);
 await runOwners(clients[1],clients[0]);
 await chooseAndVerifyRetention(clients[0],'messages','remote');
 await runOwners(clients[0],clients[1]);
 for(const owner of owners)assert.equal(owner.query.exists(item.item_id),false,'local history cleanup deletes the saved message on both devices');
 assert.equal(stores[1].read(ref),text,'removing a message cannot silently destroy fixed evidence still referenced by signal history');

 const before=(await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;await clients[0].run();await clients[1].run();assert.equal((await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n,before,'restoration does not echo into a new upload');
});
