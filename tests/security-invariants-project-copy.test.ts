import { syncRefusal } from './fixtures/sync-refusal.js';
import {openDatasetCopyOwner, openDatasetStore, openFormCopyOwner, openFormStore, openLingguangCopyOwner, openLingguangStore, openPptCopyOwner, openPptStore} from "./fixtures/plugin-sync-stores.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {partitionLibraryFile} from './fixtures/plugin-home-stores.js';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { type AggregateCopyContext } from '@molis-ai/molis-work-module-sync-replication';




import type {ProjectCopyAsset,ProjectCopyIdentity} from '@molis-ai/molis-work-contracts/services/placement';
import m_copy_passive_assert from 'node:assert/strict';
import m_copy_passive_test from 'node:test';
import { type PluginHostLifecycle } from '@molis-ai/molis-work-plugin-runtime';
import { bindRuntimeSyncCollection } from '@molis-ai/molis-work-module-sync-replication';
import type { PluginInstanceRecord } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SyncReplicaAdapter } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { createPersonalNotesSample } from '../examples/personal-sync-plugin/plugin.js';
import { imageRuntimeFixture, imageTerminal, imageSyncFixture, imageCopyFixture } from './fixtures/images-runtime.js';
import m_images_copy_assert from 'node:assert/strict';
import m_images_copy_test from 'node:test';
import { mkdtempSync as m_images_copy_mkdtempSync, rmSync as m_images_copy_rmSync, readFileSync as m_images_copy_readFileSync, readdirSync as m_images_copy_readdirSync, writeFileSync } from 'node:fs';
import { join as m_images_copy_join } from 'node:path';
import { tmpdir as m_images_copy_tmpdir } from 'node:os';
import { imagesActions } from '@molis-ai/molis-work-plugin-images';
import { ensureStorageSpace as m_images_copy_ensureStorageSpace, personalStorageSpace as m_images_copy_personalStorageSpace } from '@molis-ai/molis-work-storage';
import { type AggregateCopyContext as m_images_copy_AggregateCopyContext } from '@molis-ai/molis-work-module-sync-replication';
import { projectCopyIdentities, previewProjectCopy } from '@molis-ai/molis-work-service-placement';
// Each plugin's library is named for its UUID (`libraries/<plugin_uuid>.db`).
const PLUGIN_UUIDS={form:'320281a5-951e-4d88-8059-982a0578e75e',dataset:'2c190cf4-acdf-4090-b805-ddfbc6327da3',ppt:'a1be8c16-c50b-45ea-9235-3bc9a4df9e89',lingguang:'1664eed4-14e6-4a1d-816d-0583cff24bab'} as const;

type Wire={record:Record<string,string|number|null>;children:Record<string,Record<string,string|number|null>[]>;project:{id:string;title:string};spaceId:string};
function homes(t:import('node:test').TestContext){
 const root=mkdtempSync(join(tmpdir(),'project-owner-copy-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const source=join(root,'local'),target=join(root,'personal');const local=ensureStorageSpace(source),personal=ensureStorageSpace(target,personalStorageSpace('https://auth.example.test','work','alice'));
 let active=true;const context=(direction:'source'|'target'):AggregateCopyContext=>({direction,spaceId:direction==='source'?local.spaceId:personal.spaceId,authorize(){if(!active)throw new Error('REVOKED');},canUploadProject:()=>true,project(id){if(id!==(direction==='source'?'original':'copied'))throw new Error('FOREIGN_PROJECT');return {title:direction==='source'?'Original':'Copied'};},hasArtifact:()=>false});
 const ids=new Map<string,string>(),identity:ProjectCopyIdentity={sourceSpaceId:local.spaceId,targetSpaceId:personal.spaceId,sourceProjectId:'original',targetProjectId:'copied',targetTitle:'Copied',project(id){if(id!=='original')throw new Error('UNCONFIRMED_DEPENDENCY');return 'copied';},id(kind,id){const key=JSON.stringify([kind,id]);if(!ids.has(key))ids.set(key,randomUUID());return ids.get(key)!;}};
 return {source,target,context,identity,revoke(){active=false;}};
}

for(const [name,open] of [['form',openFormStore],['dataset',openDatasetStore],['ppt',openPptStore],['lingguang',openLingguangStore]] as const)test('project copy '+name+' uses the local owner, independent IDs, stable retry and rejects an edited target',t=>{
 const f=homes(t),source=open(f.source,'original'),unselected=open(f.source,'unselected'),target=open(f.target,'copied');t.after(()=>{source.close();unselected.close();target.close();});const original=source.create({title:'Original'});unselected.create({title:'Must stay local'});
 source.update(original.id,{title:'Keep literal source ID '+original.id});
 const a=source.copy(f.context('source')),b=target.copy(f.context('target')),before=readFileSync(partitionLibraryFile(f.source,'original',PLUGIN_UUIDS[name]));assert.throws(()=>source.replica(f.context('source')),/同步空间不匹配/,'copy does not enable personal sync on a local Home');
 const exported=a.snapshot('original');assert.equal(exported.length,1);assert.throws(()=>a.snapshot('unselected'),/FOREIGN_PROJECT/);const copied=a.fork(exported[0]!,f.identity),again=a.fork(exported[0]!,f.identity);assert.deepEqual(copied,again);const wire=copied.value as Wire;
 assert.notEqual(wire.record.id,original.id);assert.equal('project_id' in wire.record,false,'a partition library row names no project');assert.equal(wire.project.id,'copied');assert.equal(wire.spaceId,f.identity.targetSpaceId);assert.equal(wire.record.title,'Keep literal source ID '+original.id,'text is not searched/replaced for IDs');
 b.apply(copied);b.apply(copied);assert.equal(target.list().length,1);assert.equal(target.get(String(wire.record.id)).title,wire.record.title);assert.deepEqual(readFileSync(partitionLibraryFile(f.source,'original',PLUGIN_UUIDS[name])),before,'source database bytes do not change');
 assert.throws(()=>a.apply(copied), { code: "sync_journal.sync_scope", kind: "forbidden" });assert.throws(()=>b.apply(exported[0]!), { code: "sync_journal.sync_scope", kind: "forbidden" });target.update(String(wire.record.id),{title:'Independent later edit'});assert.throws(()=>b.apply(copied),syncRefusal('sync.copy_target_changed'));assert.equal(target.get(String(wire.record.id)).title,'Independent later edit');
 f.revoke();assert.throws(()=>a.snapshot('original'),/REVOKED/);assert.throws(()=>b.apply(copied),/REVOKED/);
});

test('project copy preserves captured form answers and all Dataset saved versions, with new child identities',t=>{
 const f=homes(t),form=openFormStore(f.source,'original'),targetForm=openFormStore(f.target,'copied'),dataset=openDatasetStore(f.source,'original'),targetDataset=openDatasetStore(f.target,'copied');t.after(()=>{form.close();targetForm.close();dataset.close();targetDataset.close();});
 const record=form.create({title:'Questionnaire'});form.update(record.id,{questions:[{id:'question-original',type:'text',title:'Question',required:false}]});
 const answer=form.submit(record.id,{'question-original':'Full original answer'},{requestId:'captured-request'});
 const a=form.copy(f.context('source')),copied=a.fork(a.snapshot('original')[0]!,f.identity),wire=copied.value as Wire;assert.equal(wire.children.submissions!.length,1);assert.notEqual(wire.children.submissions![0]!.id,answer.id);assert.equal(wire.children.submissions![0]!.form_id,wire.record.id);assert.match(String(wire.children.submissions![0]!.answers_json),/Full original answer/);targetForm.copy(f.context('target')).apply(copied);
 const table=dataset.create({title:'Saved table'});dataset.saveVersion(table.id,'First complete snapshot');dataset.update(table.id,{title:'Later table'});dataset.saveVersion(table.id,'Second complete snapshot');
 const d=dataset.copy(f.context('source')),copy=d.fork(d.snapshot('original')[0]!,f.identity),result=copy.value as Wire;assert.equal(result.children.dataset_versions!.length,2);for(const version of result.children.dataset_versions!){const snapshot=JSON.parse(String(version.snapshot_json));assert.equal(snapshot.id,result.record.id);assert.equal(snapshot.project_id,'copied');assert.equal(version.dataset_id,result.record.id);}
 targetDataset.copy(f.context('target')).apply(copy);assert.equal(targetDataset.versionPage(String(result.record.id), {}).items.length,2);assert.equal(dataset.versionPage(table.id, {}).items.length,2);
 const malformed=structuredClone(copy) as ProjectCopyAsset;const bad=malformed.value as Wire;bad.children.dataset_versions![0]!.dataset_id='foreign';assert.throws(()=>targetDataset.copy(f.context('target')).apply(malformed), { code: "sync_journal.sync_invalid" });
});

test('project copy keeps completed Lingguang conversations and explicitly remaps every spark and message reference',t=>{
 const f=homes(t),source=openLingguangStore(f.source,'original'),target=openLingguangStore(f.target,'copied');t.after(()=>{source.close();target.close();});
 const spark=source.create({title:'Saved spark',body:'Full saved body'}),opened=source.openConversation([spark.id]);const original=source.addReply(opened.conversation.id,'Original question','Complete original reply');
 const a=source.copy(f.context('source')),b=target.copy(f.context('target')),snapshots=a.snapshot('original');assert.equal(snapshots.length,2);const conversation=snapshots.find(asset=>(asset.value as Wire).children.messages)!;assert.deepEqual(a.references(conversation),[{kind:'1664eed4-14e6-4a1d-816d-0583cff24bab:spark',id:spark.id,projectId:'original'}]);
 const copies=snapshots.map(asset=>a.fork(asset,f.identity));for(const asset of copies)b.apply(asset);
 const received=target.conversation(f.identity.id('1664eed4-14e6-4a1d-816d-0583cff24bab:conversation',opened.conversation.id));assert.deepEqual(received.conversation.spark_ids,[f.identity.id('1664eed4-14e6-4a1d-816d-0583cff24bab:spark',spark.id)]);assert.equal(received.messages.length,2);assert.equal(received.messages[1]!.body,'Complete original reply');assert.ok(received.messages.every(message=>!original.messages.some(source=>source.id===message.id)),'copied messages receive independent identities');assert.equal(source.conversation(opened.conversation.id).messages.length,2);
});


for(const [name,open] of [['form',openFormStore],['dataset',openDatasetStore],['ppt',openPptStore],['lingguang',openLingguangStore]] as const)test('project copy '+name+' rolls back the content and journal together on final authority refusal',t=>{
 const f=homes(t),source=open(f.source,'original'),target=open(f.target,'copied');t.after(()=>{source.close();target.close();});source.create({title:'Unique original'});const a=source.copy(f.context('source')),asset=a.fork(a.snapshot('original')[0]!,f.identity);let inspecting=false,observed=false,armed=false;
 const context=f.context('target'),b=target.copy({...context,authorize(){context.authorize();if(armed&&!inspecting){inspecting=true;try{if(b.snapshot('copied').length){observed=true;throw new Error('LATE_REVOKED');}}finally{inspecting=false;}}}});armed=true;assert.throws(()=>b.apply(asset),/LATE_REVOKED/);assert.equal(observed,true,'final check observed the inserted content on its own transaction');assert.equal(target.list().length,0);assert.equal(target.replica(f.context('target')).counts().pending,0);
});


for(const [name,open,factory] of [['form',openFormStore,openFormCopyOwner],['dataset',openDatasetStore,openDatasetCopyOwner],['ppt',openPptStore,openPptCopyOwner],['lingguang',openLingguangStore,openLingguangCopyOwner]] as const)test('project copy '+name+' preview uses an existing read-only source and closed handles cannot write',t=>{
 const f=homes(t),ctx=f.context('source'),entries=readdirSync(f.source);assert.equal(factory(f.source,'original',ctx),null);assert.deepEqual(readdirSync(f.source),entries,'preview cannot initialize a missing source store');
 const store=open(f.source,'original'),saved=store.create({title:'Keep every original byte'});store.close();const filename=partitionLibraryFile(f.source,'original',PLUGIN_UUIDS[name]),before=readFileSync(filename),files=readdirSync(dirname(partitionLibraryFile(f.source,'original',PLUGIN_UUIDS[name])));
 const inherited=Object.create(ctx) as AggregateCopyContext,port=factory(f.source,'original',inherited)!;assert.ok(port);t.after(()=>port.close());const assets=port.owner.snapshot('original');assert.equal(assets.length,1);assert.equal((assets[0]!.value as Wire).record.id,saved.id);
 ctx.direction='target';ctx.spaceId=f.identity.targetSpaceId;assert.equal((port.owner.snapshot('original')[0]!.value as Wire).spaceId,f.identity.sourceSpaceId,'opened scope does not follow a reused mutable context');
 port.close();port.close();assert.throws(()=>port.owner.snapshot('original'),/原复制接口已关闭/);assert.throws(()=>port.owner.apply(assets[0]!),/原复制接口已关闭/);assert.deepEqual(readFileSync(filename),before);assert.deepEqual(readdirSync(dirname(partitionLibraryFile(f.source,'original',PLUGIN_UUIDS[name]))),files);
 // Production source binding is passive and tested via openRuntimeProjectCopyDirectory; there is no source pathname opener.
});


// --- Consolidated from tests/security-invariants-copy-passive.test.ts ---
{
m_copy_passive_test('copy source discovery never activates a dormant owner or creates source data', async () => {
  const manifest=createPersonalNotesSample().definition.manifest;
  let starts=0;
  const lifecycle:PluginHostLifecycle={manifest:()=>manifest,contract:()=>undefined,generation:()=>1,
    installation:()=>undefined,enabledPluginIds:()=>[manifest.plugin_uuid],activeInstance:()=>undefined,
    async ensureStarted(){starts++;throw new Error('SOURCE_WOULD_BE_MUTATED');}};
  const binding=await bindRuntimeSyncCollection(lifecycle,manifest.plugin_uuid,'notes',{authorize(){},record:()=>null},{activeOnly:true});
  m_copy_passive_assert.equal(binding,null);m_copy_passive_assert.equal(starts,0);
});

m_copy_passive_test('passive copy owner retains revocation fence across asset preparation',async()=>{
  const manifest=createPersonalNotesSample().definition.manifest;
  let alive=true,starts=0,prepared=0,resume!:()=>void;
  const waiting=new Promise<void>(resolve=>{resume=resolve;});
  const record={install_id:'copy-source',installation_generation:'one',plugin_id:manifest.plugin_uuid,
    publisher_id:manifest.publisher!.publisher_id,state:'running',grants:['storage:private']} as PluginInstanceRecord;
  const replica={next:()=>null,acknowledge(){},receive(){},cursor:()=>0,counts:()=>({pending:0,conflicts:0}),conflicts:()=>[],resolve(){}} satisfies SyncReplicaAdapter;
  const instance={install_id:record.install_id,active:()=>alive,watch:()=>()=>{},contribution:{sync:[{collection_id:'notes',replica,copy:()=>({kinds:[manifest.plugin_uuid+':note'],read:()=>null,snapshot:()=>[],references:()=>[],fork:(asset:{key:string;value:unknown})=>asset,apply(){},async prepare(){await waiting;prepared++;}})}]}};
  const lifecycle:PluginHostLifecycle={manifest:()=>manifest,contract:()=>undefined,generation:()=>1,installation:()=>undefined,
    enabledPluginIds:()=>[manifest.plugin_uuid],activeInstance:()=>instance,async ensureStarted(){starts++;return instance;}};
  const binding=await bindRuntimeSyncCollection(lifecycle,manifest.plugin_uuid,'notes',{authorize(){},record:()=>record},{activeOnly:true});
  m_copy_passive_assert.ok(binding?.copy);m_copy_passive_assert.equal(starts,0);
  const owner=binding.copy('source'),pending=owner.prepare!({key:'one',value:{}});
  alive=false;resume();await m_copy_passive_assert.rejects(pending,{code:'actions.forbidden'});m_copy_passive_assert.equal(prepared,1);
  m_copy_passive_assert.throws(()=>owner.snapshot('project'),{code:'actions.forbidden'});m_copy_passive_assert.equal(starts,0);
});
}


// --- Consolidated from tests/security-invariants-images-copy.test.ts ---
{
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
async function fixture(t:import('node:test').TestContext){
 const root=m_images_copy_mkdtempSync(m_images_copy_join(m_images_copy_tmpdir(),'images-copy-'));const source=m_images_copy_join(root,'local'),target=m_images_copy_join(root,'personal'),local=m_images_copy_ensureStorageSpace(source),personal=m_images_copy_ensureStorageSpace(target,m_images_copy_personalStorageSpace('https://auth.example.test','work','alice'));
 let calls=0,active=true;const authorize=()=>{if(!active)throw new Error('ACCOUNT_CHANGED');};
 const runtime=await imageRuntimeFixture(t,{home:source,respond:(_input,response)=>{calls++;response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));}});
 const {connection}=await runtime.connection('only-in-source-secret-store',{name:'Saved source label'});
 const {job}=await runtime.client('original').invoke(imagesActions.start,{request_id:'original-request',connection_id:connection.id,prompt:'Keep literal original source ID'});
 const saved=await imageTerminal(runtime.client('original'),job.id);m_images_copy_assert.equal(saved.status,'succeeded');const targetRuntime=await imageRuntimeFixture(t,{home:target});t.after(()=>m_images_copy_rmSync(root,{recursive:true,force:true}));

 const maps=projectCopyIdentities({operationId:'same-copy-request',sourceSpaceId:local.spaceId,targetSpaceId:personal.spaceId,projects:[{id:'original',title:'Independent copy'}]}),identity=maps.forProject('original');
 const context=(direction:'source'|'target',check=authorize):m_images_copy_AggregateCopyContext=>({direction,spaceId:direction==='source'?local.spaceId:personal.spaceId,authorize:check,project(id){m_images_copy_assert.equal(id,direction==='source'?'original':maps.project('original'));return {title:direction==='source'?'Source':'Independent copy'};},hasArtifact:()=>false,canUploadProject:()=>false});
 return {source,target,runtime,targetRuntime,local,personal,saved,identity,context,maps,calls:()=>calls,revoke(){active=false;}};
}

m_images_copy_test('S-123 image copy preserves full saved bytes with independent identities and never copies connections or starts generation',async t=>{
 const f=await fixture(t),a=await imageCopyFixture(f.runtime,f.context('source'),'original'),b=await imageCopyFixture(f.targetRuntime,f.context('target'),f.maps.project('original'));t.after(()=>{a.close();b.close();});
 const before=m_images_copy_readFileSync(f.runtime.library('original'));writeFileSync(m_images_copy_join(f.runtime.assetsDirectory('original'),'unreferenced-private.txt'),'not recorded by the owner');
 const preview=previewProjectCopy({sourceSpaceId:f.local.spaceId,projectIds:['original'],sources:[{ownerId:'9be7b865-e8f0-45b5-9a69-56d79237ad94',owner:a.owner}],authorize(){}});m_images_copy_assert.equal(preview.view.assetCount,1);m_images_copy_assert.deepEqual(preview.view.blockers,[]);
 const asset=a.owner.fork(preview.confirm(preview.view.fingerprint)[0]!.asset,f.identity);await b.owner.prepare!(asset);b.owner.apply(asset);b.owner.apply(asset);
 const received=b.owner.snapshot(f.maps.project('original'));m_images_copy_assert.equal(received.length,1);const wire=received[0]!.value as {record:{id:string;project_id:string;prompt:string};images:{id:string;data_base64:string}[]};m_images_copy_assert.notEqual(wire.record.id,f.saved.id);m_images_copy_assert.notEqual(wire.images[0]!.id,f.saved.images[0]!.id);m_images_copy_assert.equal(wire.record.prompt,'Keep literal original source ID');m_images_copy_assert.deepEqual(Buffer.from(wire.images[0]!.data_base64,'base64'),png);m_images_copy_assert.equal(f.calls(),1,'only the explicitly started source fixture generation ran');
 m_images_copy_assert.doesNotMatch(JSON.stringify(received),/source-auth|only-in-source-secret-store|connection_id|runner_id|base_url/);m_images_copy_assert.equal(m_images_copy_readdirSync(f.targetRuntime.assetsDirectory(f.maps.project('original'))).length,1);m_images_copy_assert.deepEqual(m_images_copy_readFileSync(f.runtime.library('original')),before);
 m_images_copy_assert.throws(()=>a.owner.apply(asset), { code: "sync_journal.sync_scope", kind: "forbidden" });m_images_copy_assert.throws(()=>b.owner.apply(a.owner.snapshot('original')[0]!), { code: "ERR_ASSERTION" });const sync=await imageSyncFixture(f.runtime,'original');try{m_images_copy_assert.throws(()=>sync.replica(f.context('source')),/空间不匹配/);}finally{sync.close();}
 f.revoke();m_images_copy_assert.throws(()=>b.owner.apply(asset),/ACCOUNT_CHANGED/);
});

m_images_copy_test('ARCV-19 S-123 image copy rejects corrupted bytes before writing files and rejects closed source handles',async t=>{
 const f=await fixture(t),a=await imageCopyFixture(f.runtime,f.context('source'),'original'),b=await imageCopyFixture(f.targetRuntime,f.context('target'),f.maps.project('original'));t.after(()=>{a.close();b.close();});
 const asset=a.owner.snapshot('original')[0]!,bad=structuredClone(asset);(bad.value as {images:{data_base64:string;byte_length:number}[]}).images[0]!.data_base64='eA==';(bad.value as {images:{byte_length:number}[]}).images[0]!.byte_length=1;
 m_images_copy_assert.throws(()=>a.owner.fork(bad,f.identity), { code: "images.invalid" });m_images_copy_assert.equal(b.owner.snapshot(f.maps.project('original')).length,0);a.close();m_images_copy_assert.throws(()=>a.owner.snapshot('original'),{code:'actions.forbidden',text_key:'common.error.forbidden',message:/Project copy port closed/});
});

m_images_copy_test('S-123 image copy final authority refusal rolls back both the saved record and normal sync queue',async t=>{
 const f=await fixture(t),a=await imageCopyFixture(f.runtime,f.context('source'),'original');let b:Awaited<ReturnType<typeof imageCopyFixture>>|undefined,inspecting=false,reject=true,observed=false;
 const check=()=>{if(b&&!inspecting&&reject){inspecting=true;try{if(b.owner.snapshot(f.maps.project('original')).length){observed=true;reject=false;throw new Error('FINAL_AUTHORITY_REVOKED');}}finally{inspecting=false;}}};
 b=await imageCopyFixture(f.targetRuntime,f.context('target',check),f.maps.project('original'));t.after(()=>{a.close();b?.close();});const asset=a.owner.fork(a.owner.snapshot('original')[0]!,f.identity);await b.owner.prepare!(asset);m_images_copy_assert.throws(()=>b!.owner.apply(asset),/FINAL_AUTHORITY_REVOKED/);m_images_copy_assert.ok(observed,'the refusal happened after the actual SQL row existed');m_images_copy_assert.equal(b.owner.snapshot(f.maps.project('original')).length,0);
 const sync=await imageSyncFixture(f.targetRuntime,f.maps.project('original'));try{m_images_copy_assert.equal(sync.replica(f.context('target')).counts().pending,0);}finally{sync.close();}
});
}
