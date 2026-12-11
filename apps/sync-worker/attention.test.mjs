import {runtimePersonalSync} from '../../tests/fixtures/runtime-personal-sync.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {AttentionDispositions,attentionContentDigest} from '@molis-ai/molis-work-module-attention-resumption';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {LocalProjectDatabase,recordProjectEnabledConsentAtHome} from '@molis-ai/molis-work-app-local-host';
import {syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {cloudFixture} from './testing.mjs';
import {builtinPluginUuid} from '../../tests/fixtures/builtin-plugin-uuids.ts';

// Every entry has an owner (batch 113 item 20); here Feed's, whose items these are.
const FEED_OWNER='04e96c4f-993a-405f-8b01-d65d1b47ef51';

test('PCSYNC-01/11/15/22 Inbox dispositions use actual Host registry and Rust/D1/R2, retaining references without running them',async t=>{
 const cloud=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'molis-attention-cloud-'));
 const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['a','b'].map(n=>join(root,n));homes.forEach(h=>ensureStorageSpace(h,space));
 const previous={origin:process.env.MOLIS_WORK_SYNC_ORIGIN,local:process.env.MOLIS_WORK_SYNC_LOCAL};process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';delete process.env.MOLIS_WORK_SYNC_LOCAL;
 t.after(()=>{for(const [name,value]of [['MOLIS_WORK_SYNC_ORIGIN',previous.origin],['MOLIS_WORK_SYNC_LOCAL',previous.local]])if(value===undefined)delete process.env[name];else process.env[name]=value;});t.mock.method(globalThis,'fetch',cloud.transport);
 const p=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async c=>{const project=await c.createProject({display_name:'Saved Inbox',actor_id:'alice'});c.addProjectPlugin({project_id:project.project_id,plugin_id:builtinPluginUuid('inbox'),actor_id:'alice'});return project;});
 const source=new LocalProjectDatabase(p.database_path);t.after(()=>source.close());const owner=new AttentionDispositions(source.db);
 const at='2026-11-08T00:00:00.000Z';
 const digest=n=>attentionContentDigest({subject_type:'feed_item',subject_id:'saved-item-'+n,reason:'manual',detail:{source_id:'source'},status:'open'});
 for(let n=0;n<320;n++){owner.record(p.project_id,FEED_OWNER,'entry-'+n,{status:n%2===0?'done':'open',seen_revision:1,seen_incarnation:'inc-'+n,content_digest:digest(n),by:'alice',at});}
 const check=()=>{};
 await withMolisWorkProjectCatalog({homeDirectory:homes[1]},async catalog=>{await catalog.ensureSyncedProject({project_id:p.project_id,display_name:'Restored project',actor_id:'alice'},check);catalog.addProjectPlugin({project_id:p.project_id,plugin_id:builtinPluginUuid('inbox'),actor_id:'alice'});});
 // The person turned Inbox on in each Home (batch 113 P3): its connections:use is agreed as that enable records it, which writing the
 // catalog directly does not, or Inbox does not start.
 for(const home of homes)await recordProjectEnabledConsentAtHome(home,p.project_id,[builtinPluginUuid('inbox')]);
 const runtimes=await Promise.all(homes.map(home=>runtimePersonalSync(home,space,check,{accessToken:async()=>'alice',authOrigin:'https://auth.example.test'})));t.after(async()=>{try{for(const runtime of runtimes)await runtime.close();}finally{rmSync(root,{recursive:true,force:true});}});const clients=runtimes.map(runtime=>runtime.sync);t.after(()=>clients.forEach(c=>c.close()));
 await Promise.all(clients.map(client=>client.refreshCatalog()));
 const selected=clients[0].status().collections.find(row=>row.selection.collection_id==='attention');assert.ok(selected,JSON.stringify(clients[0].status()));assert.equal(clients[0].policy().selections.length,0,'new collection does not grant consent');
 await clients[0].save({...clients[0].policy(),selections:[selected.selection]});await clients[0].run();await clients[1].run();clients.forEach(c=>assert.equal(c.status().error,null));
 const restored=await runtimes[1].withCatalog({homeDirectory:homes[1]},c=>c.listProjects().find(row=>row.project_id===p.project_id));assert.ok(restored);
 const target=new LocalProjectDatabase(restored.database_path);t.after(()=>target.close());const received=new AttentionDispositions(target.db);
 assert.equal(received.list(p.project_id).length,320);assert.equal(received.get(p.project_id,FEED_OWNER,'entry-0').status,'done');assert.equal(received.get(p.project_id,FEED_OWNER,'entry-1').status,'open');assert.ok((await cloud.bucket.list()).objects.length>0);
 // Two devices edit the same previously synchronized disposition. Resolve explicitly; don't overwrite either branch silently.
 owner.record(p.project_id,FEED_OWNER,'entry-1',{status:'done',seen_revision:1,seen_incarnation:'inc-1',content_digest:digest(1),by:'alice',at:'2026-11-08T00:01:00.000Z'});
 received.record(p.project_id,FEED_OWNER,'entry-1',{status:'dismissed',seen_revision:1,seen_incarnation:'inc-1',content_digest:digest(1),by:'alice',at:'2026-11-08T00:02:00.000Z'});
 await clients[0].run();await clients[1].run();const collection=clients[1].status().collections.find(row=>row.selection.collection_id==='attention'),conflict=collection.conflicts[0];assert.ok(conflict);
 const namespace=syncNamespace(collection.selection),comparison=clients[1].inspectConflict(namespace,conflict.key);assert.ok(comparison);await clients[1].resolve(namespace,conflict.key,'remote',comparison.revision);
 const adopted=received.get(p.project_id,FEED_OWNER,'entry-1');assert.equal(adopted.status,'done');
 const before=(await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;await clients[0].run();await clients[1].run();assert.equal((await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n,before,'adopting remote content produces no echo');
});
