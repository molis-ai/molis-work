import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { syncRefusal } from './fixtures/sync-refusal.js';
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { runtimePersonalSync } from './fixtures/runtime-personal-sync.js';
import { personalSyncFixture as fixture, pagesSyncSelection as selection } from './fixtures/personal-sync-coordinator.js';
import {openDatasetStore,openFormStore,openLingguangStore,openPptStore,openTodoSyncStore,openWorkflowsStore} from "./fixtures/plugin-sync-stores.js";

import type {TestContext} from "node:test";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';

import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import { initializeReplica, namespacedReplicaDatabase, replicaSchemaSql, withoutReplicaEcho, type ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { ensureStorageSpace, openAssetBlobStore, personalStorageSpace } from '@molis-ai/molis-work-storage';

import {PersonalSync,PROJECT_SECTIONS_INLINE_ENCODING,receiveProjectSections,syncNamespace,type SyncRegistration} from '@molis-ai/molis-work-module-sync-replication';
import type { SyncEvent } from '@molis-ai/molis-work-contracts/platform/sync-transport';

import {openMolisWorkProjectCatalog,withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {MolisWorkLocalHost} from '@molis-ai/molis-work-app-local-host';
import {bindPersonalSpaceAuthority,createPersonalSync,createWebCatalogAccess,discoverRuntimeSyncCollections,molisWorkHostProjectReference,pluginSyncNamespace,projectCatalogSyncSelection,ProjectDeletionService} from '@molis-ai/molis-work-app-local-host/testing';
import {pagesManifest} from '@molis-ai/molis-work-plugin-pages';

import {artifactSyncSelection,createPersonalArtifactRegistration,createPersonalFixedVersionBindings,createProjectChunkedContent,createProjectEvidenceContent} from '@molis-ai/molis-work-app-local-host/testing';
import {LocalProjectDatabase,openProjectVersionStores} from '@molis-ai/molis-work-app-local-host/testing';
import {ARTIFACT_PRODUCER,ArtifactsModule,artifactContentDigest,canonicalArtifactJson,createArtifactReplication,createProcessItemReplication,libraryBodyOf,ProcessItemsModule} from '@molis-ai/molis-work-module-artifacts';
import {IMPORTED_DOCUMENT_TYPE} from '@molis-ai/molis-work-contracts/modules/artifacts';
import {FILE_SNAPSHOT_TYPE} from '@molis-ai/molis-work-contracts/modules/workspace-artifacts';
import {MATERIALS_PROVIDER_ID} from '@molis-ai/molis-work-contracts/platform/project-materials';

import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { withBody } from './fixtures/artifacts.js';
import { keepLibraryVersion } from './fixtures/library-versions.js';

const body=(text:string)=>({type:'doc' as const,content:[{type:'paragraph',content:[{type:'text',text}]}]});

test('Decision 91: project section codecs and their receiver preserve the full name', async t => {
  const f = fixture(t), projectId = 'project-title', spaceId = f.space.spaceId;
  const key = JSON.stringify([projectId, 'test-section', projectId]);
  const title = 'Project  name\r\n'.repeat(5_000) + 'Last line 🟢';
  const envelope = { ...PROJECT_SECTIONS_INLINE_ENCODING, spaceId, project: { id: projectId, title }, facts: {} };
  const check = () => {};
  const codePaths = [
    { codec: createProjectChunkedContent(spaceId, () => projectId, check), input: { ...envelope, journal: {} } },
    { codec: createProjectEvidenceContent(f.homes[0], [], 'test-section', spaceId, check), input: envelope },
  ];
  for (const { codec, input } of codePaths) {
    const encoded = codec.encode(key, input);
    assert.ok(encoded.blobs.length > 0, 'the original uses the chunked transport');
    const restored = await codec.decode(key, encoded.value, async ref => {
      const part = encoded.blobs.find(blob => blob.digest === ref.digest);
      assert.ok(part);
      return part.bytes;
    });
    const refuse = () => assert.fail('a local project name must pass the section receiver');
    const received = receiveProjectSections(restored, [], { spaceId, projectId }, { invalid: refuse, mismatch: refuse });
    assert.ok(received.title === title, 'the name survives transfer and owner validation');
  }
});

test('PERSAF-02 per-document replication works beyond the project snapshot limit and leaves unrelated editor versions untouched',async t=>{
  const f=fixture(t);const ids=f.withStore(0,s=>Array.from({length:170},(_,i)=>s.create({title:'Document '+i,body:body('x'.repeat(100000))}).id));
  await f.enable();
  for(let i=0;i<6;i++){await f.clients[0].run();await f.clients[1].run();}
  assert.equal(f.clients[0].status().error,null);assert.equal(f.clients[1].status().error,null);
  assert.equal(f.withStore(1,s=>s.list().length),170);
  const unchanged=f.withStore(1,s=>s.get(ids[1]!).version);
  f.withStore(0,s=>s.update(ids[0]!,{title:'Changed only one'}));await f.clients[0].run();await f.clients[1].run();
  assert.equal(f.withStore(1,s=>s.get(ids[0]!).title),'Changed only one');
  assert.equal(f.withStore(1,s=>s.get(ids[1]!).version),unchanged);
});

for(const concurrent of [false,true])test('PCSYNC-10 full quota keeps uploads queued while independent deletes and downloads continue '+concurrent,async t=>{
  const f=fixture(t),old=f.withStore(0,s=>s.create({title:'delete me'}));
  await f.enable();await f.clients[1].run();
  const pending=f.withStore(0,s=>s.create({title:'retained locally'}));
  f.withStore(0,s=>s.delete(old.id));
  if(concurrent)f.afterQuotaSnapshot(()=>f.used(100000000));else f.used(100000000);
  await f.clients[0].run();assert.equal(f.clients[0].status().error?.[0]?.code,'sync.quota_full');
  assert.equal(f.clients[0].status().collections[0].pending,1);
  assert.equal(f.withStore(0,s=>s.get(pending.id).title),'retained locally');
  await f.clients[1].run();assert.equal(f.withStore(1,s=>s.list().length),0);
  f.afterQuotaSnapshot(()=>{});f.used(0);await f.clients[0].run();await f.clients[1].run();
  assert.equal(f.clients[0].status().error,null);assert.equal(f.withStore(1,s=>s.get(pending.id).title),'retained locally');
});

for (const reserved of [false, true]) test('Host binding receives Pages in '+(reserved?'the reserved personal partition':'a managed project'),{timeout:30000},async t=>{
  const f=fixture(t);
  const name='跨设备项目\r\n  '.repeat(60)+'末行';
  const previous=process.env.MOLIS_WORK_SYNC_LOCAL;process.env.MOLIS_WORK_SYNC_LOCAL='1';
  t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_LOCAL;else process.env.MOLIS_WORK_SYNC_LOCAL=previous;});
  t.mock.method(globalThis,'fetch',f.transport);
  const project=await withMolisWorkProjectCatalog({homeDirectory:f.homes[0]},async catalog=>{
    const p=reserved ? await catalog.ensurePersonalSpace('alice') : await catalog.createProject({display_name:name,actor_id:'alice'});
    catalog.addProjectPlugin({project_id:p.project_id,plugin_id:builtinPluginUuid('pages'),actor_id:'alice'});return p;
  });
  const page=f.withStore(0,s=>s.create({title:'完整正文',body:body('Shared content')}),project.project_id);
  let active=true;const check=()=>{if(!active)throw new Error('REVOKED');};
  await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},async catalog=>{
    const target=reserved?await catalog.ensurePersonalSpace('alice'):await catalog.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},check);
    assert.equal(target.project_id,project.project_id);catalog.addProjectPlugin({project_id:target.project_id,plugin_id:builtinPluginUuid('pages'),actor_id:'alice'});
  });
  const runtimes=await Promise.all(f.homes.map(home=>runtimePersonalSync(home,f.space,check)));runtimes.forEach(runtime=>f.closeWith(()=>runtime.close()));
  const [a,b]=runtimes.map(runtime=>runtime.sync);
  await a.save({spaceId:f.space.spaceId,revision:0,selections:[selection]});await a.run();assert.equal(a.status().error,null);
  await b.run();assert.equal(b.status().error,null);
  assert.equal(f.withStore(1,s=>s.get(page.id).title,project.project_id),'完整正文');
  await runtimes[1]!.withCatalog({homeDirectory:f.homes[1]},catalog=>{
    assert.equal(catalog.listPartitions().find(p=>p.project_id===project.project_id)?.display_name,reserved?'Personal space':name);
    assert.ok(catalog.listPartitions().some(row=>row.project_id===project.project_id),'synchronization retains the explicit destination project');
  });
  assert.deepEqual(b.status().unavailable,[],'the explicitly opened project retains its installed Pages owner');
  active=false;await b.run();assert.throws(()=>b.status(),/REVOKED/);
});

test('Host sync: Pages waits for its folder and imported versions travel independently by UUID',{timeout:60000},async t=>{
  const f=fixture(t);const previous=process.env.MOLIS_WORK_SYNC_LOCAL;process.env.MOLIS_WORK_SYNC_LOCAL='1';
  t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_LOCAL;else process.env.MOLIS_WORK_SYNC_LOCAL=previous;});
  t.mock.method(globalThis,'fetch',f.transport);
  const project=await withMolisWorkProjectCatalog({homeDirectory:f.homes[0]},async c=>{
    const p=await c.createProject({display_name:'关联测试',actor_id:'alice'});c.addProjectPlugin({project_id:p.project_id,plugin_id:builtinPluginUuid('pages'),actor_id:'alice'});return p;
  });
  const store=new LocalProjectDatabase(project.database_path),references:{version_uuid:string}[]=[];
  try{
    const owner=new ArtifactsModule({db:store.db,appendEvent:e=>store.appendEvent(e),eventCursor:id=>store.eventCursor(id)});
    // Each version is a reference to the body the 成果库 keeps in this device's Home; the line travels with those bodies as attachments.
    for(const version of [1,2]){
      const {artifact}=await keepLibraryVersion(f.homes[0],owner,{project_id:project.project_id,artifact_id:'linked-artifact',version,actor_id:'alice',
        artifact_type_id:'io.molis.work.document',schema_version:1,origin:{kind:'imported',file_name:'report.json'},title:'Report',media_type:'application/json',
        producer:{plugin_id:'94020ba8-1177-4976-a21a-f2ee58b702e2'},
        payload:{title:'固定成果',version,text:'完整正文'}});
      references.push({version_uuid:artifact.version_uuid});
    }
    owner.commands.archiveVersion({project_id:project.project_id,...references[0]!,actor_id:'alice'});
  }finally{store.close();}
  const page=f.withStore(0,s=>{
    const p=s.create({title:'文档',body:body('完整正文')});
    return s.update(p.id,{folder_id:s.createFolder({title:'文件夹'}).id});
  },project.project_id);
  const check=()=>{};
  await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},async catalog=>{await catalog.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},check);catalog.addProjectPlugin({project_id:project.project_id,plugin_id:builtinPluginUuid('pages'),actor_id:'alice'});});
  const runtimes=await Promise.all(f.homes.map(home=>runtimePersonalSync(home,f.space,check)));runtimes.forEach(runtime=>f.closeWith(()=>runtime.close()));
  const [a,b]=runtimes.map(runtime=>runtime.sync);
  await a.save({spaceId:f.space.spaceId,revision:0,selections:[selection]});await a.run();assert.equal(a.status().error,null);
  // The journal first saw the document, then its folder. Deliver just the first event until the next round.
  assert.equal(f.events.length,2);
  const folder=f.events.pop()!;
  assert.deepEqual(JSON.parse(folder.key),[project.project_id,JSON.stringify([project.project_id,'folder',page.folder_id])]);
  await b.run();assert.equal(b.status().error,null);
  const waiting=b.status().collections.find(c=>syncNamespace(c.selection)===syncNamespace(selection))!.conflicts;
  assert.equal(waiting.length,1);assert.equal(waiting[0].waiting,true);assert.equal(waiting[0].reason,'pages.error.sync_folder_pending');
  assert.equal(f.withStore(1,s=>s.list().length,project.project_id),0);
  await assert.rejects(()=>b.resolve(syncNamespace(selection),waiting[0].key,'local'),syncRefusal('sync.dependency_pending'));
  f.events.push(folder);
  await b.run();assert.equal(b.status().error,null);
  const restored=f.withStore(1,s=>s.get(page.id),project.project_id);
  assert.equal(restored.folder_id,page.folder_id);
  assert.equal('artifact_id' in restored || 'artifact_version' in restored,false);
  assert.deepEqual(restored.body,page.body,'the document arrives with its block ids before any artifact selection');
  // Artifact history is a platform owner; selecting it does not install or enable a plugin.
  await a.save({...a.policy(),selections:[selection,artifactSyncSelection]});await a.run();assert.equal(a.status().error,null);
  await b.run();assert.equal(b.status().error,null);
  assert.deepEqual(f.withStore(1,s=>s.get(page.id),project.project_id),restored);
  await runtimes[1]!.withCatalog({homeDirectory:f.homes[1]},c=>{
    const p=c.listProjects().find(p=>p.project_id===project.project_id)!;const db=new LocalProjectDatabase(p.database_path);
    try{
      const owner=new ArtifactsModule({db:db.db,appendEvent:e=>db.appendEvent(e),eventCursor:id=>db.eventCursor(id)});
      assert.equal(owner.query.listArtifactVersions(p.project_id,'linked-artifact').length,2);
      assert.equal(owner.query.getArtifactVersion(p.project_id,references[0]!)!.lifecycle_state,'archived');
      // The row arrived as a reference, and its body arrived with it and is kept in this device's Home.
      assert.equal(owner.query.getArtifactVersion(p.project_id,references[1]!)!.payload,null);
      assert.deepEqual(withBody(f.homes[1],owner.query.getArtifactVersion(p.project_id,references[1]!))!.payload,{title:'固定成果',version:2,text:'完整正文'});
    }finally{db.close();}
  });
  assert.ok(b.status().collections.filter(c=>b.policy().selections.some(s=>syncNamespace(s)===syncNamespace(c.selection))).every(c=>c.conflicts.length===0&&c.pending===0));
  assert.equal(b.status().collections.find(c=>c.selection.plugin_uuid==='io.molis.work.module.projects.v1'&&c.selection.collection_id==='projects')!.pending,0,'unselected project metadata is not read through its adapter');
  assert.equal(b.status().progress.pending,0,'PCSYNC-27 aggregate progress excludes unselected local queues');assert.equal(b.status().progress.complete,true);
  const n=f.events.length;await b.run();await a.run();assert.equal(f.events.length,n,'receipt/apply must not create a replication echo');
});

test('logout during a download cannot apply a late response or advance its cursor',async t=>{
  const f=fixture(t);const page=f.withStore(0,s=>s.create({title:'late'}));await f.enable();
  f.beforeDownload(f.revoke);await f.clients[1].run();
  assert.equal(f.withStore(1,s=>s.list().some(p=>p.id===page.id)),false);
  const db=new DatabaseSync(partitionLibraryFile(f.homes[1],'project', PAGES_PLUGIN_ID));
  try{assert.equal(namespacedReplicaDatabase(db,pluginSyncNamespace(pagesManifest,'documents')).prepare('SELECT cursor FROM replica_state WHERE id=1').get()!.cursor,0);}finally{db.close();}
});

test('an unavailable collection does not block unrelated selected collections',async t=>{
  const f=fixture(t);const page=f.withStore(0,s=>s.create({title:'Still syncs'}));await f.enable();
  // Enable through the synthetic server, as another device may have selected this known collection.
  await f.transport('http://127.0.0.1:8788/v1/policy',{method:'PUT',body:JSON.stringify({...f.clients[0].policy(),selections:[selection,artifactSyncSelection]})});
  const good:SyncRegistration={selection,title:'文档与文件夹',refresh:async()=>{},prepare:async()=>{},withReplica:run=>f.withReplica(1,run)};
  const bad:SyncRegistration={...good,selection:artifactSyncSelection,title:'成果及固定版本',refresh:async()=>{throw new ActionError('fixture.unsupported_content','UNSUPPORTED_CONTENT', { text_key: "" });}};
  const c=new PersonalSync({home:f.homes[1],spaceId:f.space.spaceId,endpoint:'http://127.0.0.1:8788',fetch:f.transport,authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic-only'},registrations:[bad,good]});t.after(()=>c.close());
  await c.run();assert.deepEqual(c.status().error,[{code:'fixture.unsupported_content',collection:bad.title,namespace:syncNamespace(bad.selection)}]);assert.equal(f.withStore(1,s=>s.get(page.id).title),'Still syncs');
});

test('Artifact Host refuses an account or space that does not own its Home',t=>{
  const f=fixture(t);
  assert.throws(()=>createPersonalArtifactRegistration(f.homes[0],f.space.spaceId,'bob',()=>{},withMolisWorkProjectCatalog),{code:'host.version_sync_scope'});
  assert.throws(()=>createPersonalArtifactRegistration(f.homes[0],'foreign-space','alice',()=>{},withMolisWorkProjectCatalog),{code:'host.version_sync_scope'});
});

test('T5 Artifact Host exposes the selected project journal through bounded conflict pagination', async t => {
  const f = fixture(t);
  const [home] = f.homes;
  let active = true;
  const authorize = () => { if (!active) throw new Error('owner revoked'); };
  const project = await withMolisWorkProjectCatalog({homeDirectory:home}, catalog => catalog.ensurePersonalSpace('alice'));
  const store = new LocalProjectDatabase(project.database_path);
  const journal = namespacedReplicaDatabase(store.replicationDatabase,'artifacts');
  try {
    const insert = journal.prepare('INSERT INTO replica_conflicts VALUES (?,?,?,?)');
    const decisions = [...Array.from({length:99},(_,index)=>String(index).padStart(3,'0')), '\uE000', '\u{10000}'];
    const ids = [...decisions, ...Array.from({length:129},(_,index)=>'waiting-'+index)];
    for (const [index,id] of ids.entries()) {
      const key = JSON.stringify([project.project_id,'artifact',id]);
      const event = {key,operationId:'stored:'+index,base:0,revision:index+1,value:null};
      insert.run(key,JSON.stringify(event),'held',Number(index>=decisions.length));
    }
  } finally { store.close(); }
  const {registration} = createPersonalArtifactRegistration(home,f.space.spaceId,'alice',authorize,withMolisWorkProjectCatalog);
  const options = {home,spaceId:f.space.spaceId,endpoint:'https://sync.example',fetch:f.transport,
    authority:{signal:new AbortController().signal,assertCurrent:authorize,async accessToken(){return 'fixture';}}};
  const sync = new PersonalSync({...options,registrations:[registration]});
  const legacy = new PersonalSync({...options,registrations:[{
    ...registration, withReplica: run => registration.withReplica(adapter=>run({...adapter})),
  }]});
  t.after(()=>{ legacy.close(); sync.close(); });
  const namespace = syncNamespace(registration.selection);
  assert.throws(()=>sync.listConflicts(namespace), {code:'sync_replication.sync_scope', text_key:'workbench.sync-error.collection-disabled'}, 'the owner cannot be read before selection');
  await registration.refresh();
  await sync.save({spaceId:f.space.spaceId,revision:0,selections:[registration.selection]});
  const first = sync.listConflicts(namespace);
  assert.deepEqual([first.decisionCount,first.waitingCount,first.conflicts.length],[101,129,100]);
  assert.ok(first.conflicts.every(row=>!row.waiting));
  assert.ok(first.nextConflict);
  assert.equal(first.conflicts.at(-1)?.key,JSON.stringify([project.project_id,'artifact','\uE000']));
  const old = legacy.listConflicts(namespace);
  assert.equal(old.conflicts.at(-1)?.key,JSON.stringify([project.project_id,'artifact','\u{10000}']));
  assert.ok(old.nextConflict);
  const fromOldCursor = sync.listConflicts(namespace,old.nextConflict);
  assert.equal(fromOldCursor.restarted,true);
  assert.deepEqual(fromOldCursor.conflicts,first.conflicts);
  const second = sync.listConflicts(namespace,first.nextConflict);
  assert.equal(second.restarted,false);
  assert.deepEqual(second.conflicts.filter(row=>!row.waiting).map(row=>row.key),[JSON.stringify([project.project_id,'artifact','\u{10000}'])]);
  assert.ok(second.nextConflict);
  const last = sync.listConflicts(namespace,second.nextConflict);
  assert.equal(last.nextConflict,null);
  assert.equal(last.conflicts.length,30);
  assert.equal(new Set([...first.conflicts,...second.conflicts,...last.conflicts].map(row=>row.key)).size,230);
  await withMolisWorkProjectCatalog({homeDirectory:home}, catalog =>
    catalog.createProject({display_name:'Second partition',actor_id:'alice'}));
  await registration.refresh();
  const withMultiplePartitions = sync.listConflicts(namespace,first.nextConflict);
  assert.equal(withMultiplePartitions.restarted,true);
  assert.deepEqual(withMultiplePartitions.conflicts,old.conflicts);
  const continued = sync.listConflicts(namespace,withMultiplePartitions.nextConflict!);
  assert.equal(continued.restarted,false);
  assert.deepEqual(continued.conflicts,legacy.listConflicts(namespace,old.nextConflict!).conflicts);
  active = false;
  assert.throws(()=>sync.listConflicts(namespace), /owner revoked/);
});

test('S-140 PCSYNC-14 Host refuses malformed fixed content and never creates the target project; valid content waits for the catalog',async t=>{
  const f=fixture(t),check=()=>{};
  const title = 'Validated  before creation\n'.repeat(20) + 'Last detail';
  const project=await withMolisWorkProjectCatalog({homeDirectory:f.homes[0]},async c=>{
    const created = await c.createProject({display_name:'Validated before creation',actor_id:'alice'});
    return c.renameProject(created.project_id,title,'alice');
  });
  const source=new LocalProjectDatabase(project.database_path);t.after(()=>source.close());
  await keepLibraryVersion(f.homes[0],new ArtifactsModule({db:source.db,appendEvent:e=>source.appendEvent(e),eventCursor:id=>source.eventCursor(id)}),{
    project_id:project.project_id,artifact_id:'fixed-report',version:1,actor_id:'alice',artifact_type_id:'d91a8c21-a846-4afb-8463-25cf375569c2',schema_version:1,
    origin:{kind:'imported',file_name:'report.json'},title:'Report',media_type:'application/json',
    producer:{plugin_id:'db155760-96b5-4c7f-aa1c-ce05ad88f8c4'},payload:{text:'Complete report'},
  });
  const artifact=createArtifactReplication(source.db,{spaceId:f.space.spaceId,projectId:project.project_id,authorize:check},{appendEvent:e=>source.appendEvent(e),eventCursor:id=>source.eventCursor(id)}).read('fixed-report')!;
  const target=createPersonalArtifactRegistration(f.homes[1],f.space.spaceId,'alice',check,withMolisWorkProjectCatalog).registration;
  const value={project:{id:project.project_id,title:project.display_name},artifact};
  const event={key:JSON.stringify([project.project_id,'artifact','fixed-report']),operationId:'malformed-operation',deviceId:'source',base:0,revision:1,value};
  // A 成果库 row is a reference to its body: one that carries a body inline as well is malformed.
  const tampered=structuredClone(event);tampered.value.artifact.versions[0]!.payload={text:'Tampered'};
  await assert.rejects(()=>target.prepare!(tampered),{code:'artifacts.sync_invalid'});
  const wrong=structuredClone(event);wrong.value.artifact.identity.artifact_id='another-report';
  await assert.rejects(()=>target.prepare!(wrong), { code: "artifacts.sync_invalid" });
  assert.deepEqual(await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},c=>c.listProjects()),[]);
  await assert.rejects(()=>target.prepare!(event),{code:'host.version_sync_unavailable'},'valid content for an absent partition waits');
  assert.deepEqual(await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},c=>c.listProjects()),[],'only the catalog collection creates a partition');
  await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},c=>c.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},check));
  await target.prepare!(event);
  const projects = await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},c=>c.listProjects());
  assert.deepEqual(projects.map(project => project.display_name),[title],'the catalog keeps the complete project name after fixed content is prepared');
});

test('a process item from another device names the platform\'s materials source for its whole line and only for the types that source writes',async t=>{
  const f=fixture(t),check=()=>{};
  const project=await withMolisWorkProjectCatalog({homeDirectory:f.homes[0]},c=>c.createProject({display_name:'平台来源',actor_id:'alice'}));
  await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},c=>c.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},check));
  const source=new LocalProjectDatabase(project.database_path);t.after(()=>source.close());
  const journal={appendEvent:(e:Parameters<typeof source.appendEvent>[0])=>source.appendEvent(e),eventCursor:(id:string)=>source.eventCursor(id)};
  const items=new ProcessItemsModule({db:source.db,...journal}),replication=createProcessItemReplication(source.db,{spaceId:f.space.spaceId,projectId:project.project_id,authorize:check},journal);
  const sent=(artifact_id:string,plugin_id:string,artifact_type_id:string)=>{
    items.commands.registerVersion({project_id:project.project_id,artifact_id,version:1,actor_id:'alice',artifact_type_id,schema_version:1,producer:{plugin_id},content:{kind:'inline',payload:{text:artifact_id}}});
    return {key:JSON.stringify([project.project_id,'process_item',artifact_id]),operationId:artifact_id,deviceId:'source',base:0,revision:1,
      value:{project:{id:project.project_id,title:project.display_name},artifact:replication.read(artifact_id)!}};
  };
  const target=createPersonalFixedVersionBindings(f.homes[1],f.space.spaceId,'alice',check,withMolisWorkProjectCatalog).registrations.find(row=>row.selection.collection_id==='process_items')!;
  const own=sent('own',MATERIALS_PROVIDER_ID,FILE_SNAPSHOT_TYPE),plugin='db155760-96b5-4c7f-aa1c-ce05ad88f8c4';
  await target.prepare!(own);
  await target.prepare!(sent('a-plugin',plugin,FILE_SNAPSHOT_TYPE));
  await assert.rejects(()=>target.prepare!(sent('another-type',MATERIALS_PROVIDER_ID,'d91a8c21-a846-4afb-8463-25cf375569c2')),{code:'host.version_sync_invalid',text_key:'workbench.personal.error.original-kept'});
  for(const part of ['identity','version'] as const){
    const mixed=structuredClone(own);
    if(part==='identity')mixed.value.artifact.identity.producer_plugin_id=plugin;else mixed.value.artifact.versions[0]!.producer_plugin_id=plugin;
    await assert.rejects(()=>target.prepare!(mixed),{code:'artifacts.sync_invalid'},`${part}: one line has one producer`);
  }
});

test('Host sync: a version the 成果库 keeps the body of reaches the other device with that body, sent as an attachment of its line',{timeout:60000},async t=>{
  const f=fixture(t),check=()=>{};
  const project=await withMolisWorkProjectCatalog({homeDirectory:f.homes[0]},c=>c.createProject({display_name:'资料正文',actor_id:'alice'}));
  const target=await withMolisWorkProjectCatalog({homeDirectory:f.homes[1]},c=>c.ensureSyncedProject({project_id:project.project_id,display_name:project.display_name,actor_id:'alice'},check));
  const version_uuid=randomUUID(),document={title:'季度纪要',content:'本季度完成迁移。',format:'markdown',source:'file',source_id:'notes-1',warnings:[]};
  const body=libraryBodyOf({project_id:project.project_id,version_uuid,artifact_id:'document-1'},document);
  await openAssetBlobStore(f.homes[0]).put(body.asset);
  const source=new LocalProjectDatabase(project.database_path);
  try{
    new ArtifactsModule({db:source.db,appendEvent:e=>source.appendEvent(e),eventCursor:id=>source.eventCursor(id)}).commands.registerVersion({
      project_id:project.project_id,artifact_id:'document-1',version:1,version_uuid,actor_id:'alice',artifact_type_id:IMPORTED_DOCUMENT_TYPE,schema_version:1,
      origin:{kind:'imported',file_name:'季度纪要.md'},title:'季度纪要',media_type:'text/markdown',producer:ARTIFACT_PRODUCER,content:body.content});
  }finally{source.close();}
  const devices=f.homes.map(home=>{
    const {registration}=createPersonalArtifactRegistration(home,f.space.spaceId,'alice',check,withMolisWorkProjectCatalog);
    const sync=new PersonalSync({home,spaceId:f.space.spaceId,endpoint:'https://sync.example',fetch:f.transport,registrations:[registration],
      authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic-only';}}});
    t.after(()=>sync.close());
    return {registration,sync};
  });
  for(const device of devices)await device.registration.refresh();
  await devices[0]!.sync.save({spaceId:f.space.spaceId,revision:0,selections:[artifactSyncSelection]});
  await devices[0]!.sync.run();
  assert.equal(devices[0]!.sync.status().error,null);
  const sent=f.events.find(event=>event.key===JSON.stringify([project.project_id,'artifact','document-1'])) as SyncEvent&{attachments?:unknown};
  assert.deepEqual(sent?.attachments,[{digest:createHash('sha256').update(body.asset.content).digest('hex'),size:body.asset.content.byteLength}]);
  assert.equal(JSON.stringify(sent.value).includes('本季度完成迁移'),false,'the body is not in the event itself');
  await devices[1]!.sync.run();
  assert.equal(devices[1]!.sync.status().error,null);
  const kept=openAssetBlobStore(f.homes[1]).record(body.asset.asset_uuid);
  assert.deepEqual(kept&&[kept.owner,kept.partition_id,kept.local],['system.artifacts',project.project_id,true]);
  const library=new LocalProjectDatabase(target.database_path,{existingOnly:true});
  try{
    const row=openProjectVersionStores(library).artifacts.query.getArtifactVersion(project.project_id,{version_uuid});
    assert.deepEqual(row&&[row.content_kind,row.content_ref,row.content_digest],['reference',body.asset.asset_uuid,body.content.digest]);
  }finally{library.close();}
});

test('P1-09 data-11 & data-12: personal artifact replica preserves unknown fields via replica_extras and resolves conflicts via remote replace', async t => {
  const f = fixture(t), check = () => {};
  const projectA = await withMolisWorkProjectCatalog({ homeDirectory: f.homes[0] }, c => c.createProject({ display_name: 'Artifact Postel', actor_id: 'alice' }));
  const sourceA = new LocalProjectDatabase(projectA.database_path); t.after(() => sourceA.close());
  await keepLibraryVersion(f.homes[0], new ArtifactsModule({ db: sourceA.db, appendEvent: e => sourceA.appendEvent(e), eventCursor: id => sourceA.eventCursor(id) }), {
    project_id: projectA.project_id, artifact_id: 'shared-art', version: 1, actor_id: 'alice',
    artifact_type_id: 'd91a8c21-a846-4afb-8463-25cf375569c2', schema_version: 1,
    origin: { kind: 'imported', file_name: 'report.json' }, title: 'Report A', media_type: 'application/json',
    producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4' },
    payload: { text: 'From device A' },
  });
  const artifactA = createArtifactReplication(sourceA.db, { spaceId: f.space.spaceId, projectId: projectA.project_id, authorize: check }, { appendEvent: e => sourceA.appendEvent(e), eventCursor: id => sourceA.eventCursor(id) }).read('shared-art')!;
  const target = createPersonalArtifactRegistration(f.homes[1], f.space.spaceId, 'alice', check, withMolisWorkProjectCatalog).registration;
  const key = JSON.stringify([projectA.project_id, 'artifact', 'shared-art']);
  const extendedValue = {
    futureEnvelope: 'v2',
    project: { id: projectA.project_id, title: projectA.display_name, futureProject: 9 },
    artifact: {
      ...artifactA,
      futureBundle: true,
      identity: { ...artifactA.identity, futureIdentity: 'keep' },
      versions: artifactA.versions.map(v => ({ ...v, futureVersion: 'v-extra' })),
    },
  };
  const remoteEvent = { key, operationId: 'op-ext-1', deviceId: 'dev-a', base: 0, revision: 1, value: extendedValue };
  await withMolisWorkProjectCatalog({ homeDirectory: f.homes[1] }, c => c.ensureSyncedProject({ project_id: projectA.project_id, display_name: projectA.display_name, actor_id: 'alice' }, check));
  await target.prepare!(remoteEvent);
  await target.refresh();
  // Create a conflicting local version on device B before receiving device A's event.
  const projectB = (await withMolisWorkProjectCatalog({ homeDirectory: f.homes[1] }, c => c.listProjects())).find(p => p.project_id === projectA.project_id)!;
  const sourceB = new LocalProjectDatabase(projectB.database_path); t.after(() => sourceB.close());
  const modB = new ArtifactsModule({ db: sourceB.db, appendEvent: e => sourceB.appendEvent(e), eventCursor: id => sourceB.eventCursor(id) });
  await keepLibraryVersion(f.homes[1], modB, {
    project_id: projectA.project_id, artifact_id: 'shared-art', version: 1, actor_id: 'alice',
    artifact_type_id: 'd91a8c21-a846-4afb-8463-25cf375569c2', schema_version: 1,
    origin: { kind: 'imported', file_name: 'report.json' }, title: 'Report B', media_type: 'application/json',
    producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4' },
    payload: { text: 'Conflicting local B' },
  });
  await target.refresh();
  target.withReplica(r => {
    r.receive(remoteEvent);
    assert.equal(r.conflicts().length, 1, 'conflicting content at same version is held as a conflict');
    // Choosing "use remote" resolves cleanly via owner.replace() instead of failing on immutability!
    r.resolve(key, 'remote');
    assert.deepEqual(r.conflicts(), []);
  });
  // The row is now device A's: a reference to the body of A's content (received here as a row; its body is the codec's to bring).
  const resolved = modB.query.getArtifactVersion(projectA.project_id, { version_uuid: artifactA.versions[0]!.version_uuid });
  assert.deepEqual(resolved && [resolved.content_kind, resolved.payload, resolved.content_digest, resolved.title],
    ['reference', null, artifactContentDigest(canonicalArtifactJson({ text: 'From device A' })), 'Report A']);

  // Publishing v2 locally on device B re-emits the unknown fields stored in artifacts_replica_extras!
  await keepLibraryVersion(f.homes[1], modB, {
    project_id: projectA.project_id, artifact_id: 'shared-art', version: 2, supersedes_version: 1, actor_id: 'alice',
    artifact_type_id: 'd91a8c21-a846-4afb-8463-25cf375569c2', schema_version: 1,
    origin: { kind: 'imported', file_name: 'report.json' }, title: 'Report B v2', media_type: 'application/json',
    producer: { plugin_id: 'db155760-96b5-4c7f-aa1c-ce05ad88f8c4' },
    payload: { text: 'Local v2 after resolve' },
  });
  const nextOut = target.withReplica(r => r.next())!;
  assert.ok(nextOut);
  const outVal = nextOut.value as { futureEnvelope?: unknown; project: Record<string, unknown>; artifact: { futureBundle?: unknown; identity: Record<string, unknown>; versions: Array<Record<string, unknown>> } };
  assert.equal(outVal.futureEnvelope, 'v2');
  assert.equal(outVal.project.futureProject, 9);
  assert.equal(outVal.artifact.futureBundle, true);
  assert.equal(outVal.artifact.identity.futureIdentity, 'keep');
  assert.equal(outVal.artifact.versions[0]?.futureVersion, 'v-extra');
});

test('two devices: durable offline edits, per-item deltas, folders, deletion and no echo',async t=>{
  const f=fixture(t);
  const folder=f.withStore(0,s=>s.createFolder({title:'资料'}));
  const page=f.withStore(0,s=>s.create({title:'初稿',folder_id:folder.id,body:body('one')}));
  await f.clients[0].run();assert.equal(f.events.length,0,'default off');
  await f.enable();await f.clients[1].run();
  assert.equal(f.withStore(1,s=>s.get(page.id).title),'初稿');
  assert.equal(f.withReplica(1,r=>r.counts().pending),0,'remote apply does not enqueue');
  const baseline=f.events.length;
  f.offline();f.withStore(0,s=>s.update(page.id,{title:'离线修改'}));await f.clients[0].run();
  assert.equal(f.clients[0].status().error?.[0]?.code,'sync.offline');
  assert.equal(f.withReplica(0,r=>r.counts().pending),1);
  f.online();await f.clients[0].run();await f.clients[1].run();
  assert.equal(f.events.length,baseline+1,'one changed item, not whole collection');
  assert.equal(f.withStore(1,s=>s.get(page.id).title),'离线修改');
  f.withStore(0,s=>s.delete(page.id));await f.clients[0].run();await f.clients[1].run();
  assert.equal(f.withStore(1,s=>s.list().length),0);
  assert.equal(f.events.at(-1)!.value,null);
});

test('lost upload receipt retries exactly once and does not overwrite a newer local edit',async t=>{
  const f=fixture(t);await f.enable();
  const page=f.withStore(0,s=>s.create({title:'v1'}));
  f.drop();await f.clients[0].run();assert.equal(f.events.length,1);
  f.withStore(0,s=>s.update(page.id,{title:'v2'}));
  await f.clients[0].run();await f.clients[1].run();
  assert.equal(f.events.length,2);assert.equal(f.withStore(1,s=>s.get(page.id).title),'v2');
  assert.equal(f.withReplica(0,r=>r.counts().pending),0);
});

test('simultaneous same-item edits preserve both versions and explicit resolution uses latest remote base',async t=>{
  const f=fixture(t);const page=f.withStore(0,s=>s.create({title:'base'}));
  await f.enable();await f.clients[1].run();
  f.withStore(0,s=>s.update(page.id,{title:'A'}));f.withStore(1,s=>s.update(page.id,{title:'B'}));
  await f.clients[0].run();await f.clients[1].run();
  assert.equal(f.withStore(1,s=>s.get(page.id).title),'B');
  const conflict=f.withReplica(1,r=>r.conflicts()[0]);assert.ok(conflict);
  let pinned=false;f.onRetention(async route=>{assert.equal(route,'/v1/history/pin');assert.equal(f.withStore(1,s=>s.get(page.id).title),'B');assert.equal(f.withReplica(1,r=>r.conflicts().length),1);pinned=true;return undefined;});
  await f.clients[1].resolve(syncNamespace(selection),conflict.key,'local');await f.clients[1].run();await f.clients[0].run();
  assert.equal(pinned,true);assert.deepEqual(f.retained,[],'the already-uploaded remote branch is pinned, not duplicated');
  assert.equal(f.withStore(0,s=>s.get(page.id).title),'B');
  const db=new DatabaseSync(partitionLibraryFile(f.homes[1],'project', PAGES_PLUGIN_ID));try{assert.equal(namespacedReplicaDatabase(db,pluginSyncNamespace(pagesManifest,'documents')).prepare('SELECT COUNT(*) AS n FROM replica_resolutions').get()!.n,1);}finally{db.close();}
});

async function conflictedPages(t:TestContext){
  const f=fixture(t),page=f.withStore(0,s=>s.create({title:'base'}));
  await f.enable();await f.clients[1].run();
  f.withStore(0,s=>s.update(page.id,{title:'remote A'}));f.withStore(1,s=>s.update(page.id,{title:'local B'}));
  await f.clients[0].run();await f.clients[1].run();
  const namespace=syncNamespace(selection),conflict=f.clients[1].inspectConflict(namespace,f.withReplica(1,r=>r.conflicts()[0]!.key));assert.ok(conflict);
  return {f,page,namespace,conflict};
}

test('PCSYNC-15 choosing remote archives the exact inspected local branch before the original owner transaction',async t=>{
  const {f,page,namespace,conflict}=await conflictedPages(t),before=f.events.length;
  f.onRetention(async route=>{assert.equal(route,'/v1/history/archive');assert.equal(f.withStore(1,s=>s.get(page.id).title),'local B');assert.equal(f.withReplica(1,r=>r.conflicts().length),1);return undefined;});
  await f.clients[1].resolve(namespace,conflict.key,'remote',conflict.revision,conflict.state);
  assert.equal(f.withStore(1,s=>s.get(page.id).title),'remote A');assert.equal(f.withReplica(1,r=>r.conflicts().length),0);
  assert.equal(f.retained.length,1);assert.deepEqual(f.retained[0]!.mutation.value,conflict.local);assert.equal(f.retained[0]!.mutation.base,conflict.revision);
  assert.equal(f.events.length,before,'an archive is not a new business head or an acknowledgement');
  assert.equal(f.clients[1].recoveries(namespace).length,1,'the original atomic local journal also remains available');
});

for(const scenario of ['connected','offline','restart'] as const)test(
  `SCKP-01 SCKP-02 choosing remote keeps 35 local attachments: ${scenario}`,
  async t=>{
    const {f,page,namespace,conflict}=await conflictedPages(t);
    const chunkSize=4*1024*1024;
    const sources=Array.from({length:35},(_,index)=>{
      // Ten single-part blobs use 30 requests. The first part of this blob uses request 32.
      const bytes=index===10?Buffer.alloc(chunkSize+17,42):Buffer.from(`local file ${index}`);
      return {bytes,size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
    });
    const references=sources.map(({digest,size})=>({digest,size}));
    const sourceByDigest=new Map(sources.map(source=>[source.digest,source]));
    const total=sources.reduce((sum,source)=>sum+source.size,0);
    const cloud=new Map<string,{ready:boolean;parts:Map<number,string>}>();
    const reserves:string[]=[];
    const samples:Array<Pick<ReturnType<PersonalSync['indicatorStatus']>,'running'|'transfer'>>=[];
    let interrupted=false;
    const transport:typeof fetch=async(input,init)=>{
      const url=new URL(String(input));
      if(!url.pathname.startsWith('/v1/blobs/'))return f.transport(input,init);
      samples.push(client.indicatorStatus());
      const body=typeof init?.body==='string'?JSON.parse(init.body):null;
      assert.equal(body?.namespace??url.searchParams.get('namespace'),namespace);
      const digest=body?.digest??url.searchParams.get('digest');
      const source=sourceByDigest.get(digest);
      assert.ok(source);
      let receipt=cloud.get(digest);
      if(url.pathname==='/v1/blobs/reserve'){
        assert.equal(body.size,source.size);
        reserves.push(digest);
        if(!receipt){
          receipt={ready:false,parts:new Map()};
          cloud.set(digest,receipt);
        }
        return Response.json({digest,size:source.size,ready:receipt.ready,parts:[...receipt.parts].map(([part,checksum])=>({part,checksum}))});
      }
      assert.ok(receipt);
      assert.equal(receipt.ready,false);
      if(url.pathname==='/v1/blobs/chunk'){
        assert.equal(init?.method,'PUT');
        const part=Number(url.searchParams.get('part'));
        if(source===sources[10]&&part===1&&!interrupted&&scenario!=='connected'){
          interrupted=true;
          if(scenario==='offline')throw new Error('OFFLINE');
          client.close();
          return new Response(null);
        }
        assert.ok(Buffer.isBuffer(init?.body));
        assert.deepEqual(init.body,source.bytes.subarray(part*chunkSize,(part+1)*chunkSize));
        assert.equal(receipt.parts.has(part),false,'an acknowledged part should never be sent twice');
        receipt.parts.set(part,createHash('sha256').update(init.body).digest('hex'));
        return new Response(null);
      }
      assert.equal(url.pathname,'/v1/blobs/complete');
      assert.equal(receipt.parts.size,Math.ceil(source.size/chunkSize));
      receipt.ready=true;
      return Response.json({ready:true});
    };
    const openClient=()=>new PersonalSync({
      home:f.homes[1],spaceId:f.space.spaceId,endpoint:'http://127.0.0.1:8788',fetch:transport,
      authority:{signal:new AbortController().signal,assertCurrent(){},async accessToken(){return 'synthetic-only';}},
      registrations:[{
        selection,title:'Pages',async refresh(){},async prepare(){},withReplica:run=>f.withReplica(1,run),
        content:{encode(_key,value){return {value,blobs:sources};},async decode(_key,value){return value;}},
      }],
    });
    let client=openClient();
    t.after(()=>client.close());
    f.onRetention(async(route,payload)=>{
      assert.equal(route,'/v1/history/archive');
      assert.deepEqual((payload as {attachments:unknown}).attachments,references);
      assert.ok(references.every(reference=>cloud.get(reference.digest)?.ready),'an archive must reference complete blobs');
      assert.equal(f.withStore(1,s=>s.get(page.id).title),'local B');
      samples.push(client.indicatorStatus());
      return undefined;
    });
    const resolve=()=>client.resolve(namespace,conflict.key,'remote',conflict.revision,conflict.state);
    const eventsBefore=f.events.length;
    let sampleStart=0;
    if(scenario!=='connected'){
      await assert.rejects(resolve,{code:scenario==='offline'?'sync_replication.transport_backoff':'sync_replication.sync_scope'});
      assert.ok(interrupted);
      assert.equal(f.withStore(1,s=>s.get(page.id).title),'local B');
      assert.equal(f.withReplica(1,r=>r.conflicts().length),1);
      assert.equal(f.retained.length,0);
      assert.equal([...cloud.values()].filter(receipt=>receipt.ready).length,10);
      assert.deepEqual([...cloud.get(sources[10]!.digest)!.parts.keys()],[0]);
      if(scenario==='restart')client=openClient();
      assert.equal(client.indicatorStatus().transfer,null);
      const reserveStart=reserves.length;
      sampleStart=samples.length;
      await resolve();
      assert.deepEqual([...new Set(reserves.slice(reserveStart))],references.slice(10).map(ref=>ref.digest),'retry skips files recorded in SQLite');
      assert.equal(samples[sampleStart]?.transfer?.done,sources.slice(0,10).reduce((sum,source)=>sum+source.size,0));
    }else{
      await resolve();
    }
    const received=samples.slice(sampleStart);
    assert.ok(received.length>32);
    assert.ok(received.every(sample=>sample.running&&sample.transfer?.total===total));
    const bytes=received.map(sample=>sample.transfer!.done);
    assert.ok(bytes.every((done,index)=>index===0||done>=bytes[index-1]!),'reported bytes never go backwards at a budget boundary');
    assert.ok(bytes.some(done=>done>0&&done<total),'in-flight requests expose intermediate progress');
    assert.equal(bytes.at(-1),total);
    assert.equal(client.indicatorStatus().transfer,null);
    assert.equal(client.indicatorStatus().running,false);
    assert.equal(f.withStore(1,s=>s.get(page.id).title),'remote A');
    assert.equal(f.withReplica(1,r=>r.conflicts().length),0);
    assert.equal(f.retained.length,1);
    assert.deepEqual(f.retained[0]!.mutation.value,conflict.local);
    assert.equal(f.events.length,eventsBefore);
  },
);

for(const failure of ['quota','offline','invalid-receipt','remote-changed'] as const)test('PCSYNC-15 failed cloud retention keeps original and conflict: '+failure,async t=>{
  const {f,page,namespace,conflict}=await conflictedPages(t);
  if(failure==='quota')f.used(100000000);
  else if(failure==='offline')f.offline();
  else f.onRetention(async()=>Response.json(failure==='invalid-receipt'?{accepted:true,revision:conflict.revision}:{error:'CONFLICT'},{status:failure==='invalid-receipt'?200:409}));
  await assert.rejects(()=>f.clients[1].resolve(namespace,conflict.key,'remote',conflict.revision,conflict.state), {
    quota: {code:'sync_replication.sync_limit', text_key:'workbench.sync-error.quota-full'},
    offline: {code:'sync_replication.transport_backoff', text_key:'workbench.sync-error.offline'},
    'invalid-receipt': {code:'sync_replication.sync_invalid', text_key:'workbench.sync-error.history-receipt-invalid'},
    'remote-changed': {code:'sync.version_changed', text_key:'workbench.sync-error.version-changed'},
  }[failure]);
  assert.equal(f.withStore(1,s=>s.get(page.id).title),'local B');assert.equal(f.withReplica(1,r=>r.conflicts().length),1);assert.equal(f.clients[1].recoveries(namespace).length,0);assert.deepEqual(f.retained,[]);
});

test('PCSYNC-15 a stale inspected revision or state is rejected before any history request',async t=>{
  const {f,namespace,conflict}=await conflictedPages(t);let calls=0;f.onRetention(async()=>{calls++;return undefined;});
  await assert.rejects(()=>f.clients[1].resolve(namespace,conflict.key,'remote',conflict.revision+1,conflict.state),syncRefusal('sync.conflict_version_changed'));
  await assert.rejects(()=>f.clients[1].resolve(namespace,conflict.key,'local',conflict.revision,conflict.state+'stale'),syncRefusal('sync.comparison_changed'));
  assert.equal(calls,0);assert.equal(f.withReplica(1,r=>r.conflicts().length),1);
});

for(const change of ['edit','device-stop'] as const)test('PCSYNC-15 delayed retention never authorizes a newer local state: '+change,async t=>{
  const {f,page,namespace,conflict}=await conflictedPages(t);
  f.onRetention(async()=>{if(change==='edit')f.withStore(1,s=>s.update(page.id,{title:'newer local C'}));else await f.clients[1].setDevice(false);return undefined;});
  await assert.rejects(()=>f.clients[1].resolve(namespace,conflict.key,'remote',conflict.revision,conflict.state),syncRefusal(change==='edit'?'sync.comparison_changed':'sync.state_changed'));
  // A stop cancels the request at once (#2345 serialises the stop behind the resolve); the cloud still finishes its retention afterwards.
  if(change==='device-stop')await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.withStore(1,s=>s.get(page.id).title),change==='edit'?'newer local C':'local B');assert.equal(f.withReplica(1,r=>r.conflicts().length),1);
  assert.equal(f.retained.length,1,'a retained backup does not claim that the user choice committed');assert.deepEqual(f.retained[0]!.mutation.value,conflict.local);
  assert.equal(f.clients[1].recoveries(namespace).length,0);
  if(change==='device-stop'){
    f.onRetention(async()=>undefined);await f.clients[1].resolve(namespace,conflict.key,'remote',conflict.revision,conflict.state);
    assert.equal(f.retained.length,1,'manual retry uses the same operation identity after a cancelled response');assert.equal(f.withStore(1,s=>s.get(page.id).title),'remote A');
  }
});

test('disable retains data; stale policy fails; account revocation blocks late writes',async t=>{
  const f=fixture(t);f.withStore(0,s=>s.create({title:'keep'}));await f.enable();await f.clients[1].run();
  const old=f.clients[1].policy();await f.clients[0].save({...f.clients[0].policy(),selections:[]});await f.clients[0].run();
  await assert.rejects(()=>f.clients[1].save(old),{code:'sync.version_changed'});
  f.withStore(0,s=>s.create({title:'not uploaded'}));await f.clients[0].run();
  assert.equal(f.events.length,1);assert.equal(f.withStore(1,s=>s.list().length),1);
  f.revoke();assert.throws(()=>f.withReplica(0,r=>r.next()),/REVOKED/);
});

test('business SQL rollback rolls back the outbox too',async t=>{
  const f=fixture(t);f.withStore(0,()=>{});
  const db=new DatabaseSync(partitionLibraryFile(f.homes[0],'project', PAGES_PLUGIN_ID));
  try{db.exec("BEGIN; INSERT INTO folders VALUES ('f','Temp','2026-09-30T00:00:00Z','2026-09-30T00:00:00Z'); ROLLBACK;");assert.equal(namespacedReplicaDatabase(db,pluginSyncNamespace(pagesManifest,'documents')).prepare('SELECT COUNT(*) AS n FROM replica_changes').get()!.n,0);}finally{db.close();}
});

test('D1 schema: atomic CAS, owner isolation, idempotency constraint, disabled policy, and covering sync_heads index',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    for(const file of readdirSync('server/migrations').filter(name=>name.endsWith('.sql')).sort()){
      db.exec(readFileSync(join('server/migrations',file),'utf8'));
    }
    const ns=syncNamespace(selection);
    db.prepare('INSERT INTO sync_policy(space,revision,json,namespaces) VALUES (?,1,?,?)').run('alice','{}',JSON.stringify([ns]));
    const insert=db.prepare("INSERT INTO sync_events(space,namespace,operation,key,base,value,attachments,policy_revision,fingerprint) VALUES (?,?,?,?,?,?,'[]',?,'schema-fixture')");
    // BLIND-11: capacity is the per-space value the Worker publishes, never a schema constant; none published means none available.
    assert.throws(()=>insert.run('alice',ns,'one','doc',0,'{}',1),/SYNC_QUOTA_EXCEEDED/);
    db.prepare('INSERT INTO sync_quota VALUES (?,?)').run('alice',1000);
    assert.throws(()=>insert.run('alice',ns,'big','other',0,JSON.stringify('x'.repeat(1000)),1),/SYNC_QUOTA_EXCEEDED/);
    insert.run('alice',ns,'one','doc',0,'{}',1);
    assert.throws(()=>insert.run('alice',ns,'two','doc',0,'{}',1),/SYNC_VERSION_CONFLICT/);
    assert.throws(()=>insert.run('bob',ns,'one','doc',0,'{}',1),/SYNC_POLICY_CONFLICT/);
    // Exercise the deployed query, including its durable high-water mark after pruning.
    const headsSql=readFileSync('server/src/sync/round_heads.sql','utf8');
    const heads=db.prepare(headsSql);
    const guidance=JSON.stringify(['system.project-guidance','guidance']);
    const head=(scope:string|null=null)=>heads.get('alice',scope,guidance);
    assert.equal(head()?.revision,1);
    const plan=db.prepare('EXPLAIN QUERY PLAN '+headsSql).all('alice',null,guidance) as Array<{detail:string}>;
    assert.ok(plan.some(row=>/USING COVERING INDEX sync_heads_revision/i.test(row.detail)),`expected covering index sync_heads_revision in EXPLAIN QUERY PLAN, got ${JSON.stringify(plan)}`);
    const page=db.prepare(readFileSync('server/src/sync/change_page.sql','utf8'));
    const read=(account:string,after:number,scope:string|null=null)=>page.all(account,ns,after,21,20,2*1024*1024,scope,0);
    assert.deepEqual(read('bob',0),[]);
    const guarded=db.prepare(readFileSync('server/src/sync/insert_event.sql','utf8'));
    for(let i=0;i<20;i++){
      const args=['alice',ns,'write'+i,'item'+i,0,'{}','[]',1,'fp','write',null];
      assert.equal(guarded.get(...args)?.revision,i+2);
      assert.equal(guarded.get(...args),undefined);
    }
    const first=read('alice',0);
    assert.deepEqual(first.slice(0,20).map(row=>row.revision),Array.from({length:20},(_,i)=>i+1));
    assert.equal(first[20]?.value,null);
    assert.deepEqual(read('alice',20).map(row=>row.revision),[21]);
    assert.equal(read('alice',21)[0]?.revision,null);
    // A restricted round and a change page must agree even when a hidden key is newer.
    const oneKey=JSON.stringify({all:{doc:1},live:{doc:1}});
    const noKeys=JSON.stringify({all:{},live:{}});
    assert.equal(head(oneKey)?.revision,1);
    assert.deepEqual(read('alice',0,oneKey).map(row=>row.key),['doc']);
    assert.equal(head(noKeys)?.revision,0);
    assert.equal(read('alice',0,noKeys)[0]?.revision,null);
    const small=page.all('alice',ns,0,21,20,1,null,0);
    assert.equal(small[0]?.value,'{}');
    assert.equal(small[1]?.value,null);
    db.exec("DELETE FROM sync_events WHERE revision>1");
    assert.equal(head()?.revision,21);
    assert.equal(head()?.purged_count,0);
    assert.equal(guarded.get('alice',ns,'write19','item19',0,'{}','[]',1,'fp','write',null),undefined);
    // Tombstone purged_at is surfaced by round_heads.sql and change_page.sql only when purged_at IS NOT NULL and value='null'.
    insert.run('alice',ns,'del-doc','doc',1,'null',1);
    const delRev=Number(head()!.revision);
    assert.equal(read('alice',1).find(row=>row.revision===delRev)?.purged_at,null);
    db.prepare("UPDATE sync_heads SET purged_at=1766000000000 WHERE space='alice' AND namespace=? AND key='doc'").run(ns);
    assert.equal(head()?.purged_count,1);
    assert.equal(head(oneKey)?.purged_count,1);
    assert.equal(head(noKeys)?.purged_count,0);
    assert.equal(read('alice',1).find(row=>row.revision===delRev)?.purged_at,1766000000000);
    db.exec("UPDATE sync_policy SET revision=2,namespaces='[]'");
    assert.throws(()=>insert.run('alice',ns,'three','doc',delRev,'{}',1),/SYNC_POLICY_CONFLICT/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_events').get()!.n,2);
  }finally{db.close();}
});

test('PCSYNC-20 aggregate and workflow owners report only their own project changes without exporting content',t=>{
 const f=fixture(t),context={spaceId:f.space.spaceId,authorize(){},project:(id:string)=>({title:id}),canUploadProject:()=>false,hasArtifact:()=>false};
 for(const open of [openFormStore,openDatasetStore,openPptStore,openLingguangStore]){
  const store=open(f.homes[0],'project-a');try{
   store.create({title:'Unsent'});const replica=store.replica(context);
   assert.equal(replica.hasProjectChanges!('project-a'),true);assert.equal(replica.hasProjectChanges!('project-b'),false);
   assert.equal(replica.next(),null,'disabled upload must not hide unsynced project content from lifecycle inspection');
  }finally{store.close();}
 }
 const store=openWorkflowsStore(f.homes[0],'project-a');try{
  store.create({title:'Unsent workflow',steps:[]});
  const replica=store.replica(context);assert.equal(replica.hasProjectChanges!('project-a'),true);assert.equal(replica.hasProjectChanges!('project-b'),false);
 }finally{store.close();}
 // Todo keeps a library in each partition (batch 108): a todo is in one partition's library, so its changes are that partition's alone.
 const todo=openTodoSyncStore(f.homes[0],'project-a');try{
  todo.create({title:'Unsent todo'},{actor:'user',actorId:'alice'});
  const replica=todo.replica(context);assert.equal(replica.hasProjectChanges!('project-a'),true);assert.equal(replica.hasProjectChanges!('project-b'),false);
 }finally{todo.close();}
});

// PCSYNC-14/23: source-only derived exports do not block incoming records or another healthy project/key.
test('upload preparation runs only for selected uploads and isolates an unavailable derived-history key',async t=>{
 const f=fixture(t),a=f.withStore(0,store=>store.create({title:'waiting archive'})),b=f.withStore(0,store=>store.create({title:'healthy archive'}));let preparations=0,maintenance=0,waiting=true;
 const key=JSON.stringify(['project','document',a.id]);
 const registration:SyncRegistration={selection,title:'derived exports',refresh:async()=>{},prepare:async()=>{},withReplica:run=>f.withReplica(0,replica=>run({...replica,maintain(){maintenance++;}})),prepareUploads:async()=>{preparations++;return waiting?[{key,error:new ActionError('fixture.history_active','SDK history still active', { text_key: "" })}]:[];}};
 const client=new PersonalSync({home:f.homes[0],spaceId:f.space.spaceId,endpoint:'http://127.0.0.1:8788',fetch:f.transport,authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'synthetic-only'},registrations:[registration]});t.after(()=>client.close());
 await client.run();assert.equal(preparations,0,'an unselected owner does not export histories or initialize a Runtime');assert.equal(maintenance,0,'unselected owners do not collect files');
 await client.save({...client.policy(),selections:[selection]});await client.run();assert.ok(preparations>0);assert.ok(maintenance>0,'selected owners run bounded cleanup after processing uploads');assert.deepEqual(client.status().error,[{code:'fixture.history_active',collection:registration.title,namespace:syncNamespace(registration.selection)}]);await f.clients[1].run();
 assert.equal(f.withStore(1,store=>store.get(b.id).title),'healthy archive');assert.equal(f.withStore(1,store=>store.list().some(page=>page.id===a.id)),false);assert.ok(f.withReplica(0,replica=>replica.counts().pending)>0);
 waiting=false;await client.run();await f.clients[1].run();assert.equal(f.withStore(1,store=>store.get(a.id).title),'waiting archive');
});

type PurgeFixtureWireEvent = Omit<SyncEvent, 'server_purged_at'> & { attachments: unknown[]; server_purged_at?: unknown };

async function createPurgePullFixture(t: TestContext, options?: {
  childUnsettled?: () => boolean;
  onRelease?: (databasePath: string) => Promise<void> | void;
  onKeyLookup?: (key: string) => void;
}) {
  const root = mkdtempSync(join(tmpdir(), 'molis-purge-finalize-'));
  const prevOrigin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  const prevLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test';
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    if (prevOrigin === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN; else process.env.MOLIS_WORK_SYNC_ORIGIN = prevOrigin;
    if (prevLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL; else process.env.MOLIS_WORK_SYNC_LOCAL = prevLocal;
  });

  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  const home = join(root, 'home');
  ensureStorageSpace(home, space);
  const catalogNs = syncNamespace(projectCatalogSyncSelection);
  let policy = { spaceId: space.spaceId, revision: 0, selections: [] as Array<typeof projectCatalogSyncSelection> };
  const events: PurgeFixtureWireEvent[] = [];
  const purgedAt = new Map<string, unknown>();
  const requests: string[] = [];
  let active = true;
  let busy = false;
  let panelAlive = false;
  let releaseCount = 0;

  const withServerPurge = (event: PurgeFixtureWireEvent): PurgeFixtureWireEvent => {
    const latest = events.filter(item => item.key === event.key).at(-1);
    if (latest && latest.revision === event.revision && purgedAt.has(event.key)) {
      return { ...event, server_purged_at: purgedAt.get(event.key) };
    }
    return event;
  };

  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(url.pathname + url.search);
    if (url.pathname === '/v1/policy') {
      if (init?.method === 'PUT') {
        policy = { ...JSON.parse(String(init.body)), revision: policy.revision + 1 };
      }
      return Response.json(policy);
    }
    if (url.pathname === '/v1/quota') return Response.json({ limitBytes: 100_000_000, usedBytes: 0 });
    if (url.pathname === '/v1/round') {
      const purgedCount = [...purgedAt.values()].filter(v => v !== undefined).length;
      const headRevision = events.at(-1)?.revision ?? 0;
      return Response.json({
        format: 1,
        policy,
        quota: { limitBytes: 100_000_000, usedBytes: 0 },
        heads: policy.selections.map(sel => ({
          namespace: syncNamespace(sel),
          revision: syncNamespace(sel) === catalogNs ? headRevision : 0,
          ...(syncNamespace(sel) === catalogNs && purgedCount > 0 ? { purgedCount } : {}),
        })),
      });
    }
    assert.equal(url.pathname, '/v1/changes');
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      const members = Array.isArray(payload.changes) ? payload.changes : [payload];
      const receipts: Array<{ accepted: true; revision: number }> = [];
      for (const member of members) {
        const existing = events.find(e => e.operationId === member.mutation.operationId);
        if (existing) {
          receipts.push({ accepted: true, revision: existing.revision });
          continue;
        }
        const revision = (events.at(-1)?.revision ?? 0) + 1;
        events.push({ ...member.mutation, revision, attachments: member.attachments ?? [] });
        receipts.push({ accepted: true, revision });
      }
      return Response.json(Array.isArray(payload.changes) ? { receipts } : receipts[0]);
    }
    const key = url.searchParams.get('key');
    if (key !== null) {
      options?.onKeyLookup?.(key);
      const latest = events.filter(item => item.key === key).at(-1) ?? null;
      return Response.json({
        spaceId: space.spaceId,
        namespace: url.searchParams.get('namespace'),
        key,
        event: latest ? withServerPurge(latest) : null,
      });
    }
    const after = Number(url.searchParams.get('after'));
    return Response.json({
      events: events.filter(item => item.revision > after).map(withServerPurge),
      more: false,
    });
  });

  const access = createWebCatalogAccess(home, openMolisWorkProjectCatalog);
  await access.warm();
  const deletion = new ProjectDeletionService(access.withCatalog, {
    isPanelAlive: () => panelAlive,
    isProjectBusy: () => busy,
    async releaseProject(databasePath) {
      releaseCount++;
      await options?.onRelease?.(databasePath);
    },
  });
  const check = () => { if (!active) throw new Error('ACCOUNT_REVOKED'); };
  const lease = {
    userId: 'alice',
    applicationId: 'work',
    authOrigin: 'https://auth.example.test',
    signal: new AbortController().signal,
    assertCurrent: check,
    accessToken: async () => 'synthetic-token',
  };
  const discover = options?.childUnsettled
    ? async () => [{
      selection: { plugin_uuid: '847a42b1-7b1e-446f-b4cb-032d145f1208', collection_id: 'child_tasks' },
      title: 'Child Tasks',
      async refresh() {},
      async prepare() {},
      withReplica: <T>(run: (replica: import('@molis-ai/molis-work-contracts/platform/sync-transport').SyncReplicaAdapter) => T) => run({
        cursor: () => 0,
        next: () => null,
        acknowledge() {},
        receive() {},
        counts: () => ({ pending: 0, conflicts: 0 }),
        conflicts: () => [],
        resolve() {},
        hasProjectChanges: () => options.childUnsettled!(),
      }),
    }]
    : undefined;
  const sync = (await createPersonalSync(home, space, lease, access.withCatalog, check, discover, deletion, access.read))!;
  t.after(async () => {
    sync.close();
    await access.close();
  });
  await sync.save({ ...sync.policy(), selections: [projectCatalogSyncSelection] });

  const catalogSql = <T>(read: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(join(home, 'projects', 'catalog.db'), { readOnly: true });
    try { return read(db); } finally { db.close(); }
  };

  return {
    home, space, access, deletion, sync, events, purgedAt, requests, catalogNs, check, catalogSql,
    setBusy: (value: boolean) => { busy = value; },
    setPanelAlive: (value: boolean) => { panelAlive = value; },
    revoke: () => { active = false; },
    restoreAuth: () => { active = true; },
    get releaseCount() { return releaseCount; },
  };
}

test('BL-mr21-personal-purge-finalize: pull finalizes server-purged recycled projects, keeps active projects intact, and ignores missing/invalid server_purged_at', async t => {
  const f = await createPurgePullFixture(t);
  const recycled = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '30天到期项目', actor_id: 'alice' }));
  const activeProj = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '活动项目不受影响', actor_id: 'alice' }));
  const conflicted = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '本地有未发编辑的活动项目', actor_id: 'alice' }));
  await f.sync.run();
  assert.equal(f.sync.status().error, null);

  // Recycle `recycled` locally and sync (ordinary <30d tombstone without server_purged_at).
  await f.deletion.changeRecycled(f.home, { project_id: recycled.project_id, recycled: true, actor_id: 'alice', operation_id: 'rec-1' }, f.check);
  await f.sync.run();
  assert.equal(f.sync.status().error, null);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(recycled.project_id)), true);
  assert.equal(existsSync(recycled.database_path), true, 'missing server_purged_at must never finalize a recycled project');

  // Invalid server_purged_at values must be rejected without finalizing.
  for (const invalidProof of [0, -1, 1.5, '1766000000000', null, Number.MAX_SAFE_INTEGER + 1]) {
    f.purgedAt.set(recycled.project_id, invalidProof);
    await f.sync.run();
    assert.notEqual(f.sync.status().error, null, `invalid server_purged_at=${String(invalidProof)} must report refusal`);
    assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(recycled.project_id)), true);
    assert.equal(existsSync(recycled.database_path), true);
  }
  f.purgedAt.delete(recycled.project_id);

  // Forged server_purged_at attached to a non-null active event must be rejected without affecting the active project.
  const activeHead = f.events.filter(e => e.key === activeProj.project_id).at(-1)!;
  f.events.push({
    key: activeProj.project_id,
    operationId: 'forged-active-purge',
    base: activeHead.revision,
    revision: (f.events.at(-1)?.revision ?? 0) + 1,
    value: activeHead.value,
    attachments: [],
    server_purged_at: 1_766_000_000_000,
  });
  await f.sync.run();
  assert.notEqual(f.sync.status().error, null);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.getProject(activeProj.project_id).display_name), '活动项目不受影响');
  f.events.pop();

  // Active project with a local unsent rename receiving a purged tombstone holds a conflict and stays active (never finalized).
  await f.access.withCatalog({ homeDirectory: f.home }, c => c.renameProject(conflicted.project_id, '本机最新编辑', 'alice'));
  const conflictHead = f.events.filter(e => e.key === conflicted.project_id).at(-1)!;
  f.events.push({
    key: conflicted.project_id,
    operationId: 'remote-purged-conflict',
    base: conflictHead.revision,
    revision: (f.events.at(-1)?.revision ?? 0) + 1,
    value: null,
    attachments: [],
  });
  f.purgedAt.set(conflicted.project_id, 1_766_000_000_100);

  // Mark `recycled` as server-purged (>30 days) with valid server_purged_at.
  f.purgedAt.set(recycled.project_id, 1_766_000_000_200);
  await f.sync.run();
  assert.equal(existsSync(recycled.database_path), false, 'locally recycled project with valid server_purged_at is finalized');
  await f.access.withCatalog({ homeDirectory: f.home }, c => {
    assert.equal(c.recycle.isRecycled(recycled.project_id), false);
    assert.equal(c.listProjects().some(p => p.project_id === recycled.project_id), false);
    assert.equal(c.getProject(activeProj.project_id).display_name, '活动项目不受影响');
    assert.equal(c.getProject(conflicted.project_id).display_name, '本机最新编辑', 'conflicted active project stays active');
    assert.equal(c.recycle.isRecycled(conflicted.project_id), false);
    const deletions = c.listProjectDeletions();
    assert.equal(deletions.length, 1);
    assert.equal(deletions[0]!.project_id, recycled.project_id);
    assert.equal(deletions[0]!.actor_id, 'alice');
    assert.equal(deletions[0]!.cleanup_state, 'complete');
  });
  assert.equal(f.catalogSql(db => Number(db.prepare("SELECT COUNT(*) AS n FROM project_events WHERE project_id=? AND type='project.restored'").get(recycled.project_id)!.n)), 0);
  assert.equal(f.catalogSql(db => Number(db.prepare('SELECT COUNT(*) AS n FROM project_catalog_replica_changes WHERE key=?').get(recycled.project_id)!.n)), 0);
});

test('BL-mr21-personal-purge-finalize: unsettled child tasks, busy runtime, and live terminals block finalization safely and recover on subsequent pull', async t => {
  let childDirty = false;
  let dirtyOnRelease = false;
  const f = await createPurgePullFixture(t, {
    childUnsettled: () => childDirty,
    onRelease() {
      if (dirtyOnRelease) {
        dirtyOnRelease = false;
        childDirty = true;
      }
    },
  });
  const project = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '待结算后清理项目', actor_id: 'alice' }));
  // Select the discovered child collection so personalRuntimeSyncAuthority authorizes its replica check.
  await f.sync.run();
  const childSel = f.sync.status().collections.find(c => c.selection.collection_id === 'child_tasks')!.selection;
  await f.sync.save({ ...f.sync.policy(), selections: [projectCatalogSyncSelection, childSel] });
  await f.sync.run();
  assert.equal(f.sync.status().error, null);

  await f.access.withCatalog({ homeDirectory: f.home }, c => c.commit(() => {
    c.terminalPanels.insert({
      panel_id: 'term-live-1',
      install_id: 'fixture-install',
      project_id: project.project_id,
      actor_id: 'alice',
      key: 'term-1',
      subject: 'shell',
      runtime: 'command',
      launch_command: '/bin/cat',
      launch_args: [],
      title: 'cat',
    }, f.home);
  }));
  await f.deletion.changeRecycled(f.home, { project_id: project.project_id, recycled: true, actor_id: 'alice', operation_id: 'rec-busy' }, f.check);
  await f.sync.run();
  assert.equal(f.sync.status().error, null);

  // Mark server-purged while project is busy -> rejected, state preserved.
  f.purgedAt.set(project.project_id, 1_766_000_000_300);
  f.setBusy(true);
  await f.sync.run();
  assert.notEqual(f.sync.status().error, null);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(project.project_id)), true);
  assert.equal(existsSync(project.database_path), true);

  // Runtime idle, live terminal active -> rejected, state preserved.
  f.setBusy(false);
  f.setPanelAlive(true);
  await f.sync.run();
  assert.notEqual(f.sync.status().error, null);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(project.project_id)), true);
  assert.equal(existsSync(project.database_path), true);

  // Terminal closed, child sync owner unsettled -> rejected, state preserved.
  f.setPanelAlive(false);
  childDirty = true;
  await f.sync.run();
  assert.notEqual(f.sync.status().error, null);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(project.project_id)), true);
  assert.equal(existsSync(project.database_path), true);

  // Late child-unsettled failure during releaseProject (before commit transaction) keeps project recycled with zero project.restored (#2200).
  childDirty = false;
  dirtyOnRelease = true;
  await f.sync.run();
  assert.notEqual(f.sync.status().error, null);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(project.project_id)), true);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.listProjects().some(p => p.project_id === project.project_id)), false);
  assert.equal(existsSync(project.database_path), true);
  assert.equal(f.catalogSql(db => Number(db.prepare("SELECT COUNT(*) AS n FROM project_events WHERE project_id=? AND type='project.restored'").get(project.project_id)!.n)), 0);

  // Once child settles, subsequent sync pull immediately finalizes cleanly without delay.
  childDirty = false;
  await f.sync.run();
  assert.equal(f.sync.status().error, null);
  assert.equal(existsSync(project.database_path), false);
  await f.access.withCatalog({ homeDirectory: f.home }, c => {
    assert.equal(c.recycle.isRecycled(project.project_id), false);
    assert.equal(c.listProjects().some(p => p.project_id === project.project_id), false);
    assert.equal(c.listProjectDeletions().length, 1);
    assert.equal(c.listProjectDeletions()[0]!.cleanup_state, 'complete');
  });
  assert.equal(f.catalogSql(db => Number(db.prepare("SELECT COUNT(*) AS n FROM project_events WHERE project_id=? AND type='project.restored'").get(project.project_id)!.n)), 0);
});

test('BL-mr21-personal-purge-finalize: concurrent/replayed pulls are idempotent by (actor_id, idempotency_key) and preserve account fence', async t => {
  let revokeDuringLookup = false;
  let revokeDuringRelease = false;
  const f = await createPurgePullFixture(t, {
    onKeyLookup() {
      if (revokeDuringLookup) {
        revokeDuringLookup = false;
        f.revoke();
      }
    },
    onRelease() {
      if (revokeDuringRelease) {
        revokeDuringRelease = false;
        f.revoke();
      }
    },
  });
  const project = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '并发幂等与账号围栏项目', actor_id: 'alice' }));
  await f.sync.run();
  await f.deletion.changeRecycled(f.home, { project_id: project.project_id, recycled: true, actor_id: 'alice', operation_id: 'rec-idem' }, f.check);
  await f.sync.run();
  const tombstone = f.events.filter(e => e.key === project.project_id).at(-1)!;
  const purgedTs = 1_766_000_000_400;
  f.purgedAt.set(project.project_id, purgedTs);

  // Account revoked during /v1/changes?key= lookup -> aborts without finalizing.
  revokeDuringLookup = true;
  await f.sync.run();
  f.restoreAuth();
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(project.project_id)), true);
  assert.equal(existsSync(project.database_path), true);

  // Account revoked during releaseProject -> aborts before commit without finalizing or emitting project.restored.
  revokeDuringRelease = true;
  await f.sync.run();
  f.restoreAuth();
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(project.project_id)), true);
  assert.equal(existsSync(project.database_path), true);
  assert.equal(f.catalogSql(db => Number(db.prepare("SELECT COUNT(*) AS n FROM project_events WHERE project_id=? AND type='project.restored'").get(project.project_id)!.n)), 0);

  // Concurrent pulls coalesce cleanly and finalize exactly once.
  const releasesBefore = f.releaseCount;
  await Promise.all([f.sync.run(), f.sync.run()]);
  assert.equal(f.sync.status().error, null);
  assert.equal(existsSync(project.database_path), false);
  assert.equal(f.releaseCount, releasesBefore + 1);
  const deletions = await f.access.withCatalog({ homeDirectory: f.home }, c => c.listProjectDeletions());
  assert.equal(deletions.length, 1);
  assert.equal(deletions[0]!.cleanup_state, 'complete');

  // Simulate an interrupted post-commit cleanup and replay the exact same purged event directly via finalizeExpiredPersonalProject receipt key.
  const db = new DatabaseSync(join(f.home, 'projects', 'catalog.db'));
  let stagedDir = '';
  let storedKey = '';
  try {
    const row = db.prepare('SELECT deletion_id, idempotency_key, staged_directory FROM project_deletions WHERE project_id=?').get(project.project_id) as { deletion_id: string; idempotency_key: string; staged_directory: string };
    stagedDir = row.staged_directory;
    storedKey = row.idempotency_key;
    assert.equal(storedKey, `sync-purge:${f.space.spaceId}:${project.project_id}:${tombstone.revision}:${purgedTs}`);
    mkdirSync(stagedDir, { recursive: true });
    writeFileSync(join(stagedDir, 'leftover.txt'), 'interrupted');
    db.prepare("UPDATE project_deletions SET cleanup_state='pending', cleaned_at=NULL WHERE deletion_id=?").run(row.deletion_id);
  } finally {
    db.close();
  }
  const replayed = await f.deletion.finalizeExpiredPersonalProject(
    f.home,
    { project_id: project.project_id, actor_id: 'alice', idempotency_key: storedKey, server_purged_at: purgedTs },
    { authorize: f.check, assertChildrenSettled() {} },
  );
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.deletion.cleanup_state, 'complete');
  assert.equal(existsSync(stagedDir), false);
  assert.equal(f.releaseCount, releasesBefore + 1, 'idempotent replay never releases runtime again');

  // Replaying another pull cycle is a no-op with zero duplicate side effects and strictly 1 /v1/round call.
  const reqCount = f.requests.length;
  await f.sync.run();
  assert.equal(f.sync.status().error, null);
  assert.deepEqual(f.requests.slice(reqCount), ['/v1/round']);
  assert.equal(f.catalogSql(db => Number(db.prepare("SELECT COUNT(*) AS n FROM project_events WHERE project_id=? AND type='project.restored'").get(project.project_id)!.n)), 0);
});

test('BL-mr21-personal-purge-finalize: real discoverRuntimeSyncCollections (Shelf + sibling partition plugins + unselected library) blocks dirty recycled partition and finalizes once settled', async t => {
  const home = mkdtempSync(join(tmpdir(), 'personal-sync-real-discover-'));
  const space = personalStorageSpace('https://auth.example.test', 'work', 'alice');
  ensureStorageSpace(home, space);
  const check = () => {};
  const releaseSpaceAuthority = bindPersonalSpaceAuthority(home, space.spaceId, check);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const webCatalog = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  await webCatalog.warm();
  await host.shelf?.ready();
  const withCatalog = host.configurePersonalPlanning(home, webCatalog.withCatalog);
  const catalogNs = syncNamespace(projectCatalogSyncSelection);
  const events: Array<{ key: string; operationId: string; base: number; revision: number; value: unknown; attachments: unknown[] }> = [];
  const purgedAt = new Map<string, unknown>();
  const withServerPurge = (item: (typeof events)[number]) => (
    item.value === null && purgedAt.has(item.key) ? { ...item, server_purged_at: purgedAt.get(item.key) } : item
  );
  const previousOrigin = process.env.MOLIS_WORK_SYNC_ORIGIN;
  const previousLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN = 'https://sync.example.test';
  delete process.env.MOLIS_WORK_SYNC_LOCAL;
  t.after(async () => {
    if (previousOrigin === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previousOrigin;
    if (previousLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = previousLocal;
    try { await host.close(); } finally { releaseSpaceAuthority(); }
    rmSync(home, { recursive: true, force: true });
  });
  let policy = { spaceId: space.spaceId, revision: 0, selections: [] as Array<typeof projectCatalogSyncSelection> };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (url.pathname === '/v1/policy') {
      if (method === 'PUT') policy = { ...JSON.parse(String(init?.body ?? '{}')), revision: policy.revision + 1 };
      return Response.json(policy);
    }
    if (url.pathname === '/v1/quota') {
      return Response.json({ usedBytes: 0, limitBytes: 100_000_000 });
    }
    if (url.pathname === '/v1/round') {
      const head = events.at(-1)?.revision ?? 0;
      const latestByKey = new Map<string, (typeof events)[number]>();
      for (const item of events) latestByKey.set(item.key, item);
      let purgedCount = 0;
      for (const item of latestByKey.values()) {
        if (item.value === null && purgedAt.has(item.key)) purgedCount++;
      }
      return Response.json({
        format: 1,
        policy,
        quota: { usedBytes: 0, limitBytes: 100_000_000 },
        heads: [{ namespace: catalogNs, revision: head, ...(purgedCount > 0 ? { purgedCount } : {}) }],
      });
    }
    if (url.pathname === '/v1/changes' && method === 'POST') {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { changes?: Array<{ mutation: { key: string; operationId: string; base: number; value: unknown }; attachments?: unknown[] }>; mutation?: { key: string; operationId: string; base: number; value: unknown }; attachments?: unknown[] };
      const members = Array.isArray(payload.changes) ? payload.changes : [payload as { mutation: { key: string; operationId: string; base: number; value: unknown }; attachments?: unknown[] }];
      const receipts = members.map(member => {
        const existing = events.find(item => item.operationId === member.mutation.operationId);
        if (existing) return { accepted: true, revision: existing.revision };
        const revision = (events.at(-1)?.revision ?? 0) + 1;
        events.push({ ...member.mutation, revision, attachments: member.attachments ?? [] });
        return { accepted: true, revision };
      });
      return Response.json(Array.isArray(payload.changes) ? { receipts } : receipts[0]);
    }
    if (url.pathname === '/v1/changes' && url.searchParams.has('key')) {
      const key = url.searchParams.get('key')!;
      const latest = events.filter(item => item.key === key).at(-1) ?? null;
      return Response.json({ spaceId: space.spaceId, namespace: catalogNs, key, event: latest ? withServerPurge(latest) : null });
    }
    const after = Number(url.searchParams.get('after'));
    return Response.json({ events: events.filter(item => item.revision > after).map(withServerPurge), more: false });
  });

  const target = await withCatalog({ homeDirectory: home }, async c => {
    const p = await c.createProject({ display_name: '真实发现待终清项目', actor_id: 'alice' });
    c.addProjectPlugin({ project_id: p.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: 'alice' });
    return p;
  });
  const sibling = await withCatalog({ homeDirectory: home }, async c => {
    const p = await c.createProject({ display_name: '同 Home 兄弟活跃项目', actor_id: 'alice' });
    c.addProjectPlugin({ project_id: p.project_id, plugin_id: PAGES_PLUGIN_ID, actor_id: 'alice' });
    return p;
  });
  await host.withProject(molisWorkHostProjectReference({ databasePath: sibling.database_path, projectId: sibling.project_id }), () => undefined, { activatePlugins: true });
  await host.withProject(molisWorkHostProjectReference({ databasePath: target.database_path, projectId: target.project_id }), () => undefined, { activatePlugins: true });
  await host.closeProject(target.database_path);

  const deletion = new ProjectDeletionService(withCatalog, {
    isPanelAlive: () => false,
    isProjectBusy: () => false,
    releaseProject: async databasePath => { await host.closeProject(databasePath); },
  });
  const lease = {
    userId: 'alice',
    applicationId: 'work',
    authOrigin: 'https://auth.example.test',
    signal: new AbortController().signal,
    assertCurrent: check,
    accessToken: async () => 'synthetic-token',
  };
  const discover = (authorize: () => void) => discoverRuntimeSyncCollections(home, space.spaceId, host, withCatalog, authorize);
  const sync = (await createPersonalSync(home, space, lease, withCatalog, check, discover, deletion, webCatalog.read))!;
  t.after(() => sync.close());
  // Select only project catalog (Shelf & sibling Pages remain unselected in policy.selections, matching real defaults).
  await sync.save({ ...sync.policy(), selections: [projectCatalogSyncSelection] });
  await sync.run();
  assert.equal(sync.status().error, null);

  // Recycle target locally, upload tombstone, then mark cloud purge.
  await deletion.changeRecycled(home, { project_id: target.project_id, recycled: true, actor_id: 'alice', operation_id: 'rec-real-discover' }, check);
  await sync.run();
  assert.equal(sync.status().error, null);

  const discoveredNow = await discover(check);
  assert.ok(discoveredNow.some(row => row.selection.plugin_uuid === PAGES_PLUGIN_ID), 'real discoverRuntimeSyncCollections mounts sibling partition Pages');
  // Seed an unsettled pending sync change inside the recycled project's Pages partition library.
  const pagesDbPath = partitionLibraryFile(home, target.project_id, PAGES_PLUGIN_ID);
  const pagesNs = pluginSyncNamespace(pagesManifest, pagesManifest.sync!.collections[0]!.id);
  const seedDirty = new DatabaseSync(pagesDbPath);
  try {
    seedDirty.prepare(`INSERT INTO "${pagesNs}_replica_changes"(key) VALUES (?)`).run('unsynced-page');
  } finally {
    seedDirty.close();
  }
  purgedAt.set(target.project_id, 1_766_000_000_500);
  await sync.run();
  assert.notEqual(sync.status().error, null, 'unsettled plugin library inside recycled partition must block finalization');
  assert.equal(await withCatalog({ homeDirectory: home }, c => c.recycle.isRecycled(target.project_id)), true);
  assert.equal(existsSync(target.database_path), true);

  // Clear the pending row -> with Shelf + sibling active Pages mounted in real discoverRuntimeSyncCollections, finalization succeeds cleanly.
  const clearDirty = new DatabaseSync(pagesDbPath);
  try {
    clearDirty.prepare(`DELETE FROM "${pagesNs}_replica_changes"`).run();
  } finally {
    clearDirty.close();
  }
  await sync.run();
  assert.equal(sync.status().error, null);
  assert.equal(existsSync(target.database_path), false);
  assert.equal(await withCatalog({ homeDirectory: home }, c => c.recycle.isRecycled(target.project_id)), false);
  assert.equal(await withCatalog({ homeDirectory: home }, c => c.listProjects().some(p => p.project_id === sibling.project_id)), true);
});

test('BL-mr21-personal-purge-finalize: deferred recycle replayed after serverPurgedCount latched still finalizes, live heads with attachments pass, and withoutReplicaEcho preserves errors', async t => {
  const f = await createPurgePullFixture(t);
  const alreadyPurged = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '已清理项', actor_id: 'alice' }));
  const deferredProject = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '延迟回收后终清项目', actor_id: 'alice' }));
  const liveWithBlob = await f.access.withCatalog({ homeDirectory: f.home }, c => c.createProject({ display_name: '带附件活跃项目', actor_id: 'alice' }));
  await f.sync.run();

  // First project recycles and purges cleanly so serverPurgedCount latches at 1.
  await f.deletion.changeRecycled(f.home, { project_id: alreadyPurged.project_id, recycled: true, actor_id: 'alice', operation_id: 'rec-first' }, f.check);
  await f.sync.run();
  f.purgedAt.set(alreadyPurged.project_id, 1_766_000_000_600);
  await f.sync.run();
  assert.equal(f.sync.status().error, null);
  assert.equal(existsSync(alreadyPurged.database_path), false);

  // Locally recycle `liveWithBlob` while its server head is still live with a blob attachment (large JSON payload).
  await f.deletion.changeRecycled(f.home, { project_id: liveWithBlob.project_id, recycled: true, actor_id: 'alice', operation_id: 'rec-live-blob' }, f.check);
  const liveHead = f.events.filter(e => e.key === liveWithBlob.project_id).at(-1)!;
  liveHead.attachments = [{ digest: 'a'.repeat(64), bytes: 128 }];

  // Remote device recycles `deferredProject` while local device is busy -> stored in sync_failures without server_purged_at.
  f.setBusy(true);
  const deferredHead = f.events.filter(e => e.key === deferredProject.project_id).at(-1)!;
  f.events.push({
    key: deferredProject.project_id,
    operationId: 'remote-rec-deferred',
    base: deferredHead.revision,
    revision: (f.events.at(-1)?.revision ?? 0) + 1,
    value: null,
    attachments: [],
  });
  await f.sync.run();
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(deferredProject.project_id)), false);

  // Server purges `deferredProject` while still deferred locally (purgedCount=2); cycle runs while local pendingPurgeKeys lacks it.
  f.purgedAt.set(deferredProject.project_id, 1_766_000_000_700);
  await f.sync.run();
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(deferredProject.project_id)), false);

  // Task finishes -> replayDeferred applies the saved recycle tombstone, pendingStamp changes, and next lookup finalizes `deferredProject`.
  f.setBusy(false);
  await f.sync.run();
  assert.equal(f.sync.status().error, null);
  assert.equal(existsSync(deferredProject.database_path), false);
  assert.equal(await f.access.withCatalog({ homeDirectory: f.home }, c => c.recycle.isRecycled(deferredProject.project_id)), false);

  // withoutReplicaEcho preserves the original thrown error even if resetting applying=0 throws.
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(replicaSchemaSql());
    initializeReplica(db as unknown as ReplicaDatabase);
    const wrapped: ReplicaDatabase = {
      exec(sql) {
        if (sql.includes('applying=0')) throw new Error('RESET_FAILURE');
        return db.exec(sql);
      },
      prepare: sql => db.prepare(sql) as ReturnType<ReplicaDatabase['prepare']>,
    };
    assert.throws(() => withoutReplicaEcho(wrapped, () => { throw new Error('ORIGINAL_FAILURE'); }), /ORIGINAL_FAILURE/);
  } finally {
    db.close();
  }
});

test('history uses the owner preview, refuses bad deadlines and reports concurrent or expired selections', async t => {
  const f=fixture(t), ns=syncNamespace(selection);
  const key='record', preview={kind:'document' as const,title:'周报',content:'line one\nline two'};
  let reads=0, expired=false;
  const registration:SyncRegistration & {historyPreview(key:string,value:unknown):typeof preview}={
    selection,title:'collection',refresh:async()=>{},prepare:async()=>{},withReplica:run=>f.withReplica(0,run),
    historyPreview(id,value){ assert.equal(id,key);assert.deepEqual(value,{text:'old'});reads++;return preview; },
  };
  const version={event:{key,base:0,operationId:'initial',revision:1,value:{text:'old'}},currentRevision:2,
    createdAt:1700000000000,retained:true,pinned:false,retainedUntil:1702592000000 as number|null};
  const client=new PersonalSync({home:f.homes[0],spaceId:f.space.spaceId,endpoint:'https://sync.example.test',
    authority:{assertCurrent(){},signal:new AbortController().signal,accessToken:async()=>'isolated'},
    registrations:[registration],fetch:async(input,init)=>{
      const url=new URL(String(input));
      if(url.pathname==='/v1/history/version')return expired
        ? Response.json({error:'SYNC_RECOVERY_MISSING'},{status:404}) : Response.json(version);
      if(url.pathname==='/v1/history/restore'||url.pathname==='/v1/history/purge'){
        const body=JSON.parse(String(init?.body));
        assert.deepEqual([body.sourceRevision,body.revision],[1,2]);
        return Response.json({error:'SYNC_CONFLICT'},{status:409});
      }
      return f.transport(input,init);
    }});
  t.after(()=>client.close());
  await client.save({spaceId:f.space.spaceId,revision:0,selections:[selection]});
  const inspect=()=>client.history.inspect(ns,key,1);
  const view=await inspect();
  assert.deepEqual(view.preview,{title:preview.title,content:preview.content});
  assert.equal(view.retainedUntil,version.retainedUntil);
  await assert.rejects(client.history.restore(ns,key,1,view.currentRevision,randomUUID()),syncRefusal('sync.recovery_pending_changes'));
  await assert.rejects(client.history.purge(ns,key,1,view.currentRevision,true),syncRefusal('sync.recovery_pending_changes'));
  version.pinned=true;
  await assert.rejects(inspect(),syncRefusal('sync.history_response_invalid'));
  version.retainedUntil=null;
  assert.equal((await inspect()).pinned,true);
  expired=true;
  await assert.rejects(inspect(),syncRefusal('sync.history_changed'));
  assert.equal(reads,2);
});
