import assert from 'node:assert/strict';
import test from 'node:test';
import {join} from 'node:path';
import { FeedModule, SignalsModule } from '@molis-ai/molis-work-plugin-feed/store';
import { fromProjectConnection } from "./fixtures/feed-sql.js";
import { FEED_PLUGIN_ID, createFeedPlugin } from '@molis-ai/molis-work-plugin-feed';
import { partitionPluginScope } from '@molis-ai/molis-work-app-local-host/testing';
import { createContextLedger } from '@molis-ai/molis-work-module-context-ledger';
import { LocalSqliteStorage, personalStorageSpace, createEvidenceContentStore, createLazyFileSecretStore } from '@molis-ai/molis-work-storage';
import { partitionPluginSyncFixture } from './fixtures/project-plugin-sync.js';
import { feedLedgerPort } from './fixtures/feed-ledger.js';

function fixture(){
 let effects=0,authorized=true;
 const authorize=()=>{if(!authorized)throw new Error('lease revoked');};
 const owner=partitionPluginSyncFixture({space:personalStorageSpace('https://auth.example','work','user'),projectId:'project',definition:createFeedPlugin(),collectionId:'messages',authorize});
 const {home}=owner;
 const scope=partitionPluginScope(home,'project',FEED_PLUGIN_ID,`${FEED_PLUGIN_ID}-test`);
 const storage=new LocalSqliteStorage(scope.libraryPath()), db=storage.db, sql=fromProjectConnection(db);
 const attention={
  query:{
   list:()=>(db.prepare('SELECT * FROM molis_attention_entries').all()),
   get:()=>{throw new Error('unused');},
   findForSubject:()=>[],
   seenForSubject:()=>[],
  },
  commands:{
   create:()=>{throw new Error('unused');},
   ensureFeedItem:()=>{throw new Error('unused');},
   setStatus:()=>{throw new Error('unused');},
   deleteSubject:()=>0,
  },
 };
 const signals=new SignalsModule(sql);
 const feed=new FeedModule(sql,attention as never,{ledger:feedLedgerPort(createContextLedger(db,{authorize:()=>true})),eventSink(){effects++;}});
 const content=createEvidenceContentStore({secretStore:createLazyFileSecretStore(home),rootDirectory:join(home,'security','evidence')});
 return {...owner,db,feed,attention,signals,content,codec:owner.content!,deny(){authorized=false;},effects:()=>effects,close(){try{storage.close();}finally{owner.close();}}};
}
function seed(f:ReturnType<typeof fixture>){
 const text='Saved original 🙂\n'.repeat(17000),ref=f.content.write(text).contentRef,at='2026-10-18T00:00:00.000Z';
 const draft={project_id:'project',source_id:'source',provider_dedupe_id:'event',kind:'update',occurred_at:at,observed_at:at,payload:{title:'Version one'},content_refs:[ref],raw_event_id:'raw-event',adapter:{plugin_id:'fixture'},provenance:{source:'fixture'}};
 f.signals.commands.submitDraft(draft);const signal=f.signals.commands.submitDraft({...draft,payload:{title:'Version two'}}).signal;
 const item=f.feed.commands.ingest({project_id:'project',source_id:'source',source_kind:'fixture',source_label:'Saved source',external_id:'event',signal:{signal_id:signal.signal_id,revision:signal.revision},title:'Saved item',summary:'Saved summary',occurred_at:at,attention:false,
 material:{material_id:'material',canonical_url:'https://example.test/item',title:'Original',source_name:'Fixture',published_at:at,preview:'Saved preview',content_hash:'fixed-provider-digest',content_ref:ref,content_available:true,content_type:'text/markdown',character_count:text.length,captured_at:at,provenance:{evidence:'fixed'}}}).item;
 return {text,ref,item,draft,mutation:f.replica.next()!};
}
test('S-133 PCSYNC-01/11/12/22 Feed restores exact evidence bytes, fixed Signal revisions and owner facts without listener or Inbox effects',async t=>{
 const a=fixture(),b=fixture();t.after(()=>{a.close();b.close();});const {text,ref,item,draft,mutation}=seed(a),encoded=a.codec.encode(mutation.key,mutation.value);
 assert.ok(encoded.blobs.some(blob=>Buffer.from(blob.bytes).equals(Buffer.from(text))));assert.doesNotMatch(JSON.stringify(encoded.value),/\.db|evidence-content-key|credential|cursor|lease/);
 const decoded=await b.codec.decode(mutation.key,encoded.value,async r=>{const blob=encoded.blobs.find(b=>b.digest===r.digest&&b.size===r.size);assert.ok(blob);return blob.bytes;});
 b.replica.receive({...mutation,value:decoded,revision:1});assert.equal(b.content.read(ref),text);assert.equal(b.feed.query.get('project',item.item_id).materials[0]!.content_ref,ref);assert.equal(b.signals.query.list('project')[0]!.revision,2);assert.equal(b.signals.events.list('project').length,2);assert.equal(b.attention.query.list().length,0);assert.equal(b.effects(),0);assert.equal(b.replica.next(),null);
 assert.notEqual(createLazyFileSecretStore(a.home).get('system:evidence:content-key:v1'),createLazyFileSecretStore(b.home).get('system:evidence:content-key:v1'),'target encrypts with its own key; no key is transported');
 const next=b.signals.commands.submitDraft({...draft,payload:{title:'Version three'}});assert.equal(next.signal.revision,3,'fixed history resumes without renumbering');
});
test('S-133 PCSYNC-01/12/14/15 Feed refuses foreign identity, missing/corrupt evidence and revoked late writes; concurrent edits meet at the conflict exit',async t=>{
 const a=fixture(),b=fixture(),late=fixture();t.after(()=>{a.close();b.close();late.close();});const {ref,item,mutation}=seed(a),encoded=a.codec.encode(mutation.key,mutation.value);
 await assert.rejects(()=>b.codec.decode(JSON.stringify(['other','project_feed','other']),encoded.value,async()=>{throw new Error('must not read');}), { code: "plugin.sync_scope" });
 await assert.rejects(()=>b.codec.decode(mutation.key,encoded.value,async()=>Buffer.from('damaged')), { code: "plugin.sync_invalid" });assert.equal(b.content.has(ref),false);assert.deepEqual(b.feed.query.list('project', { limit: 200, offset: 0 }),[]);
 const bad=structuredClone(mutation.value) as {facts:{signals_content:{signal_revisions:{content_hash:string}[]}}};bad.facts.signals_content.signal_revisions[0]!.content_hash='0'.repeat(64);assert.throws(()=>a.codec.encode(mutation.key,bad), { code: "feed.signal_replica_invalid" });
 const coerced=structuredClone(mutation.value) as {facts:{feed_content:{feed_materials:{content_available:unknown}[]}}};coerced.facts.feed_content.feed_materials[0]!.content_available='1';assert.throws(()=>a.codec.encode(mutation.key,coerced),{code:'feed.request_invalid'},'current flags must not be silently coerced from text');
 const read=async(r:{digest:string;size:number})=>encoded.blobs.find(b=>b.digest===r.digest&&b.size===r.size)!.bytes;
 await assert.rejects(()=>late.codec.decode(mutation.key,encoded.value,async r=>{const bytes=await read(r);late.deny();return bytes;}),/lease revoked/);assert.equal(late.content.has(ref),false);
 const decoded=await b.codec.decode(mutation.key,encoded.value,read);b.replica.receive({...mutation,value:decoded,revision:1});
 a.feed.commands.setDisposition('project',item.item_id,'saved');const second=a.replica.next()!; // Frozen first operation still exists until its exact ACK.
 assert.equal(second.operationId,mutation.operationId);a.replica.acknowledge(mutation.key,mutation.operationId,1);const changed=a.replica.next()!;
 // Two devices edit the same item before either hears from the other: the received edit does not overwrite the local one; both wait at the
 // replica's conflict exit until the person chooses (spec slimming §5.8: on one machine the last save wins, across devices they meet here).
 b.feed.commands.setDisposition('project',item.item_id,'archived');
 b.replica.receive({...changed,revision:2});assert.equal(b.replica.conflicts().length,1);assert.equal(b.feed.query.get('project',item.item_id).disposition,'archived');
 b.replica.resolve(changed.key,'remote');assert.deepEqual(b.replica.conflicts(),[]);assert.equal(b.feed.query.get('project',item.item_id).disposition,'saved');
 a.content.delete(ref);assert.throws(()=>a.codec.encode(changed.key,changed.value),{code:'host.replica_content_unavailable'});
});

test('S-133 PCSYNC-JOIN changes of one item that do not clash are joined, and the local one still goes out',async t=>{
 const a=fixture(),b=fixture();t.after(()=>{a.close();b.close();});const {item,mutation}=seed(a),encoded=a.codec.encode(mutation.key,mutation.value);
 const decoded=await b.codec.decode(mutation.key,encoded.value,async r=>encoded.blobs.find(blob=>blob.digest===r.digest&&blob.size===r.size)!.bytes);
 b.replica.receive({...mutation,value:decoded,revision:1});a.replica.acknowledge(mutation.key,mutation.operationId,1);
 a.feed.commands.setDisposition('project',item.item_id,'saved');b.feed.commands.markRead('project',item.item_id);
 const theirs=a.replica.next()!;b.replica.receive({...theirs,revision:2});a.replica.acknowledge(theirs.key,theirs.operationId,2);
 const seen=(f:ReturnType<typeof fixture>)=>{const found=f.feed.query.get('project',item.item_id);return [found.disposition,found.read_at!==null];};
 assert.deepEqual(b.replica.conflicts(),[]);assert.deepEqual(seen(b),['saved',true]);
 const joined=b.replica.next()!;assert.equal(joined.base,2);a.replica.receive({...joined,revision:3});assert.deepEqual(seen(a),['saved',true]);
});

test('D0327 Feed signal reads are bounded and all equal-timestamp rows remain reachable',()=>{
 const f=fixture();
 try{
  const at='2026-10-18T00:00:00.000Z';
  for(let i=0;i<235;i++)f.signals.commands.submitDraft({project_id:'project',source_id:'source',provider_dedupe_id:String(i),kind:'update',occurred_at:at,observed_at:at,payload:{title:String(i)},content_refs:[],raw_event_id:'raw-'+i,adapter:{plugin_id:'fixture'},provenance:{}});
  assert.equal(f.signals.query.list('project').length,100);
  // Since batch 109-1 a partition's library holds one project, so there is no other project in it to keep these rows from.
  const ids=new Set<string>();
  for(let offset=0;;offset+=100){const page=f.signals.query.list('project',undefined,{limit:100,offset});for(const item of page){assert.ok(!ids.has(item.signal_id));ids.add(item.signal_id);}if(page.length<100)break;}
  assert.equal(ids.size,235);
  assert.equal(f.signals.events.list('project').length,100);
 }finally{f.close();}
});

test('P1-23 Feed replication accepts research:<id> content_ref without looking it up as a local evidence blob',async t=>{
 const a=fixture(),b=fixture();t.after(()=>{a.close();b.close();});
 const at='2026-10-18T00:00:00.000Z',researchRef='research:github-issue-42';
 const draft={project_id:'project',source_id:'source',provider_dedupe_id:'research-event',kind:'update',occurred_at:at,observed_at:at,payload:{title:'Research item'},content_refs:[],raw_event_id:'raw-research',adapter:{plugin_id:'fixture'},provenance:{source:'fixture'}};
 const signal=a.signals.commands.submitDraft(draft).signal;
 const item=a.feed.commands.ingest({project_id:'project',source_id:'source',source_kind:'research_library',source_label:'Research',external_id:'research-event',signal:{signal_id:signal.signal_id,revision:signal.revision},title:'Research item',summary:'Summary',occurred_at:at,attention:false,
 material:{material_id:'research-material',canonical_url:'https://example.test/research',title:'Research',source_name:'Research',published_at:at,preview:'Preview',content_hash:'research-digest',content_ref:researchRef,content_available:true,content_type:'text/markdown',character_count:120,captured_at:at,provenance:{evidence:'research'}}}).item;
 const mutation=a.replica.next()!;
 const encoded=a.codec.encode(mutation.key,mutation.value);
 assert.equal(encoded.blobs.length,0,'research:<id> is not fetched from local evidence blob store');
 const decoded=await b.codec.decode(mutation.key,encoded.value,async()=>{throw new Error('must not request blob for research:<id>');});
 b.replica.receive({...mutation,value:decoded,revision:1});
 assert.equal(b.feed.query.get('project',item.item_id).materials[0]!.content_ref,researchRef);
});
