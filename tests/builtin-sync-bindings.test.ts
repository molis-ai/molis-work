import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { BUILDER_PLUGIN_ID, SHELF_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { MolisWorkLocalHost } from '@molis-ai/molis-work-app-local-host';
import { existingPartitionPluginHost, HOST_SURFACE_REGISTRATIONS, personalRuntimeSyncAuthority, personalDocumentRegistrations, discoverRuntimeSyncCollections, molisWorkHostProjectReference, PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions } from '@molis-ai/molis-work-app-local-host/testing';
import { captureHostLog, type HostLogEntry } from '@molis-ai/molis-work-host-base/testing';
import {HOST_FRAMED_SURFACES} from '@molis-ai/molis-work-app-workbench';
import {ActionError, LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {type PluginDefinition, PLUGIN_PACKAGE_FILES} from '@molis-ai/molis-work-contracts/platform/plugin';
import type { HostSurfaceRegistration } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import {codeBundle, packageAuthor, packageManifest} from './fixtures/code-package.js';
import {openPartitionLibraryDatabase} from './fixtures/plugin-home-stores.js';
import {ref as actionRef} from './fixtures/home-sandbox.js';
import {PersonalSync} from '@molis-ai/molis-work-module-sync-replication';
import {openMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {personalSyncFixture} from './fixtures/personal-sync-coordinator.js';
import {syncOwnerPair} from './fixtures/runtime-personal-sync.js';

test('every registered browser entry parses as a standalone module',()=>{
 for(const entry of PAGE_REGISTRATIONS){
  const script=entry.workbench.clientFactory;
  if (script instanceof URL) transformSync(readFileSync(script, 'utf8'), { format: 'esm' });
 }
});

test('Local Host serves the built-in browser modules and project data without importing page renderers', async () => {
  // This suite already imported the catalog. Observe startup in a new process before its first Host import.
  await promisify(execFile)(process.execPath, ['--import', 'tsx', '--experimental-vm-modules',
    fileURLToPath(new URL('./fixtures/builtin-page-imports.ts', import.meta.url))]);
});

test('Home documents bind only declared own factories, by ID, without inheriting cascade authority', t => {
 const {homes,space}=personalSyncFixture(t), home=homes[0]!;
 const shelf=HOST_SURFACE_REGISTRATIONS.find(row=>row.manifest.plugin_uuid===SHELF_PLUGIN_ID)!;
 const original={manifest:shelf.manifest,syncDocuments:shelf.syncDocuments};
 t.after(()=>{Object.assign(shelf,original);});
 const real=personalDocumentRegistrations(home,space.spaceId,space.ownerUserId!,()=>{});
 assert.deepEqual(real.map(row=>row.selection),[{plugin_uuid:SHELF_PLUGIN_ID,collection_id:'copies'}]);
 const calls:string[]=[];
 const file=shelf.manifest.sync!.collections[0]!.owner_document!;
 assert.ok(shelf.manifest.owner_files?.entries.some(entry=>entry.kind==='file' && entry.name===file));
 const factory=(id:string)=>({open():never{calls.push(id);throw new Error('fixture document opened');}});
 const syncDocuments:HostSurfaceRegistration['syncDocuments']={documents:factory('documents'),attachments:factory('attachments'),undeclared:factory('undeclared')};
 const collections=['attachments','documents','future','constructor'].map(id=>({id,title:id,owner_document:file,schema_version:1,
   requires:id==='attachments'?['documents']:[],cascade_children:true}));
 const read=()=>personalDocumentRegistrations(home,space.spaceId,space.ownerUserId!,()=>{});
 const configure=(rows:typeof collections)=>Object.assign(shelf,{syncDocuments,manifest:{...original.manifest,sync:{protocol_version:1,collections:rows}}});
 configure(collections);
 const rows=read(), identity=(id:string)=>({plugin_uuid:SHELF_PLUGIN_ID,collection_id:id});
 assert.deepEqual(rows.map(row=>row.selection),[identity('attachments'),identity('documents')]);
 assert.deepEqual(rows.map(row=>row.dependencies),[[identity('documents')],[]]);
 assert.deepEqual(calls,[]);
 for(const row of rows) assert.throws(()=>row.withReplica(()=>{}),/fixture document opened/);
 assert.deepEqual(calls,['attachments','documents']);
 configure([...collections].reverse());
 assert.deepEqual(read().map(row=>row.selection),[identity('documents'),identity('attachments')]);
 for(const entry of PAGE_REGISTRATIONS) {
   assert.equal('syncDocuments' in entry,false);
   for(const collection of entry.manifest.sync?.collections??[])assert.ok(collection.adapter);
 }
});

test('AC-M1-03 persistent built-ins expose their declared collections through the real coordinator', {timeout: 120_000}, async t => {
 // Inbox keeps nothing to sync since 44B PR3: its attention items are the platform's (system.attention, project library 2→3).
 const excluded = new Set(['diff', 'git', 'inbox'].map(builtinPluginUuid));
 const expected = ['coding', 'cognia', 'dataset', 'feed', 'form', 'goals', 'images', 'issues', 'jelly',
  'lingguang', 'pages', 'ppt', 'risk', 'schedule', 'todo', 'work-brief', 'workflows'].map(builtinPluginUuid).concat(SHELF_PLUGIN_ID).sort();
 // Of the host-framed surfaces only Shelf syncs; the Studio's drafts are the person's, in the personal partition, and do not sync (113 K1).
 const catalog = [...PAGE_REGISTRATIONS.filter(entry => !excluded.has(entry.manifest.plugin_uuid)), ...HOST_FRAMED_SURFACES.filter(entry => entry.manifest.sync !== undefined)];
 assert.deepEqual(HOST_FRAMED_SURFACES.filter(entry => entry.manifest.sync === undefined).map(entry => entry.manifest.plugin_uuid), [BUILDER_PLUGIN_ID]);
 assert.deepEqual(catalog.map(entry => entry.manifest.plugin_uuid).sort(), expected);
 const {source, owner} = await syncOwnerPair(t, catalog.filter(entry => 'create' in entry).map(entry => entry.manifest.plugin_uuid));
 const {spaceId} = source.sync.policy();
 const runtime = await discoverRuntimeSyncCollections(source.home, spaceId, source.host, source.withCatalog, () => {});
 const key = (plugin: string, collection: string) => JSON.stringify([plugin, collection]);
 const registered = new Set(personalDocumentRegistrations(source.home, spaceId, owner, () => {}).map(({selection}) => key(selection.plugin_uuid, selection.collection_id)));
 for (const row of runtime) {
  assert.equal(row.available?.(), true, `running owner for ${row.selection.plugin_uuid}.${row.selection.collection_id}`);
  registered.add(key(row.selection.plugin_uuid, row.selection.collection_id));
 }

 await source.sync.refreshCatalog();
 const coordinator = new Set(source.sync.status().collections.map(({selection}) => key(selection.plugin_uuid, selection.collection_id)));
 for (const entry of catalog) {
  const collections = entry.manifest.sync?.collections;
  assert.ok(collections?.length, `${entry.manifest.plugin_uuid} has a portable collection`);
  for (const collection of collections) {
   const identity = key(entry.manifest.plugin_uuid, collection.id);
   assert.ok(registered.has(identity), `${identity} has a real binding`);
   assert.ok(coordinator.has(identity), `${identity} is reachable through the coordinator`);
  }
 }
 for (const entry of PAGE_REGISTRATIONS.filter(entry => excluded.has(entry.manifest.plugin_uuid))) {
  assert.equal(entry.manifest.sync, undefined);
  assert.equal([...coordinator].some(value => JSON.parse(value)[0] === entry.manifest.plugin_uuid), false);
 }
});

test('P0-1 host-01: installed external package declaring sync.collections is discovered for closed-partition passive sync and dropped when disabled', {timeout: 90_000}, async t => {
 const pluginId = 'c2d3e4f5-6789-4bcd-8ef0-223344556677';
 const bundle = codeBundle(packageAuthor(), (files, manifest) => {
  manifest.actions = [];
  manifest.databases = {
   partition: {
    version: 1,
    schema: 'CREATE TABLE IF NOT EXISTS ext_items (id TEXT PRIMARY KEY, body TEXT NOT NULL);',
    read_permission: 'storage:private',
    write_permission: 'storage:private',
   },
  };
  manifest.sync = {
   protocol_version: 1,
   collections: [{id: 'ext_items', title: 'External items', schema_version: 1, requires: [],
    adapter: {projection: 'declared', conflict: 'keep-both'},
    aggregates: [{kind: 'item', table: 'ext_items', columns: ['id', 'body'], children: []}]}],
  };
  files[PLUGIN_PACKAGE_FILES.entry] = `export default {
   start() { return { views: [], actions: [] }; },
  };\n`;
 }, {pluginId, name: 'External sync package'});

 const {source} = await syncOwnerPair(t, []);
 const project = source.project(0);
 const projectRef = molisWorkHostProjectReference({projectId: project.project_id, databasePath: project.database_path});
 const person = {
  actor_id: LOCAL_PERSON_ACTOR_ID,
  project_id: project.project_id,
  audience: 'user' as const,
  principal: {kind: 'human' as const, entry: 'workbench' as const},
  permissions: [...PLUGIN_INSTALL_PERMISSIONS, 'storage:private'],
  user_action: {source: 'management' as const, conversation_ref: 'sync-ext', message_ref: 'install-ext-sync'},
 };
 const client = source.actions(0);
 const preview = await client.invoke(person, actionRef(pluginInstallActions.preview), {bundle}) as {preview_id: string};
 await client.invoke(person, actionRef(pluginInstallActions.confirm), {preview_id: preview.preview_id, consent: true});

 // Close the project so no open partition runtime runs; discovery must find the external package via passive partition sync.
 await source.host.closeProject(projectRef);
 assert.equal(source.host.projects().some(row => row.project_id === project.project_id), false, 'project is closed before passive sync discovery');

 const {spaceId} = source.sync.policy();
 const closedDiscovered = await discoverRuntimeSyncCollections(source.home, spaceId, source.host, source.withCatalog, () => {});
 const found = closedDiscovered.find(row => row.selection.plugin_uuid === pluginId && row.selection.collection_id === 'ext_items');
 assert.ok(found, 'external package sync collection is discovered while its partition is closed');
 assert.equal(found.available?.(), true, 'closed-partition external sync collection is available');

 const bound = await source.bind(pluginId, 'ext_items');
 bound.withReplica(replica => replica.counts());
 const db = openPartitionLibraryDatabase(source.home, project.project_id, pluginId);
 try { db.prepare('INSERT INTO ext_items(id,body) VALUES (?,?)').run('note','from the closed partition'); }
 finally { db.close(); }
 const mutation = bound.withReplica(replica => replica.next());
 assert.ok(mutation?.operationId);
 assert.equal(mutation.base, 0);
 assert.equal(mutation.key, JSON.stringify([project.project_id, JSON.stringify([project.project_id,'item','note'])]));
 assert.deepEqual(mutation.value, {sync_runtime:1,spaceId,projectId:project.project_id,value:{
   format:1,spaceId,project:{id:project.project_id,title:project.display_name},record:{id:'note',body:'from the closed partition'},children:{}}});
 await source.sync.refreshCatalog();
 await source.sync.save({...source.sync.policy(),selections:[found.selection]});
 await source.sync.run();
 assert.equal(source.sync.status().error,null);
 assert.equal(bound.withReplica(replica=>replica.next()),null,'the passive worker received the upload receipt');
 assert.equal(source.host.projects().some(row=>row.project_id===project.project_id),false);

 // Disabling the external package in this partition removes it from passive sync discovery.
 await source.withCatalog({homeDirectory: source.home}, catalog => {
  catalog.setPartitionPluginDisabled(project.project_id, pluginId, LOCAL_PERSON_ACTOR_ID, true);
 });
 const afterDisable = await discoverRuntimeSyncCollections(source.home, spaceId, source.host, source.withCatalog, () => {});
 assert.equal(afterDisable.some(row => row.selection.plugin_uuid === pluginId), false, 'disabled external package is excluded from closed-partition sync');
});

test('closed partition discovery isolates a preparation failure, continues with the next owner and aborts on revocation', async t => {
 const {homes,space,closeWith,transport,events} = personalSyncFixture(t), home=homes[0]!;
 const ids=['0ebc260a-6a54-4f0d-a7a0-16333b081210','4eb36f71-5eac-443d-a118-cf50b42fbbda'];
 const definitions=ids.map((pluginId):PluginDefinition=>{
   const manifest=packageManifest('fixture',{pluginId});
   const aggregate={kind:'note',table:'notes',columns:['id','body'],children:[]};
   return {manifest:{...manifest,actions:[],databases:{partition:{version:1,schema:'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT);',
     read_permission:'storage:private',write_permission:'storage:private'}},sync:{protocol_version:1,collections:[{id:'notes',title:'Notes',schema_version:1,requires:[],
       aggregates:[aggregate],adapter:{projection:'owner',conflict:'keep-both'}}]}},
     start:async()=>({}),syncProjection:()=>({aggregates:[{...aggregate,validate(){}}]})};
 });
 const host=new MolisWorkLocalHost({homeDirectory:home,completeText:null,pluginFixtures:{project:definitions}});closeWith(()=>host.close());
 const access=host.ensureWebCatalog(home,openMolisWorkProjectCatalog), withCatalog=host.configurePersonalPlanning(home,access.withCatalog);
 await access.warm();
 const project=await withCatalog({homeDirectory:home},catalog=>catalog.createProject({display_name:'Discovery',actor_id:'alice'}));
 const ref=molisWorkHostProjectReference({projectId:project.project_id,databasePath:project.database_path});
 await host.withProject(ref,async()=>{}, {activatePlugins:true});
 await host.closeProject(ref);
 // The catalog's package picker only lists shipped and installed packages. Admit these two in-process fixtures in this partition.
 t.mock.method(host,'partitionSyncMember',(partition:string,plugin:string)=>partition===project.project_id&&ids.includes(plugin));
 const directory=existingPartitionPluginHost(home)!, first=definitions[0]!, second=definitions[1]!;
 const prepared:string[]=[];
 let revokeOnPrepare=false, revoked=false;
 let failure:Error=new ActionError('extension_host.plugin_stopped','private worker diagnostic', { text_key: "" });
 directory.declareFixtures([{definition:first,async preparePartitionSync(){
   prepared.push(first.manifest.plugin_uuid);revoked=revokeOnPrepare;
   throw failure;
 }},{definition:second,async preparePartitionSync(){prepared.push(second.manifest.plugin_uuid);}}]);
 const log:HostLogEntry[]=[];t.after(captureHostLog(log));
 const discover=()=>discoverRuntimeSyncCollections(home,space.spaceId,host,withCatalog,()=>{if(revoked)throw new ActionError('actions.forbidden','revoked', { text_key: "" });});
 const rows=await discover();
 assert.deepEqual(prepared,ids);
 assert.equal(rows.some(row=>row.selection.plugin_uuid===ids[0]),false);
 const healthy=rows.find(row=>row.selection.plugin_uuid===ids[1]);
 assert.ok(healthy);
 const registration=personalRuntimeSyncAuthority({home,spaceId:space.spaceId,withCatalog,readCatalog:access.read,
   authorize(){assert.equal(revoked,false);},policy:()=>({revision:1,selections:[healthy.selection]}),
   hasArtifact:()=>false,hasReference:()=>false}).bind(healthy);
 const client = new PersonalSync({home,spaceId:space.spaceId,endpoint:'http://127.0.0.1:8788',registrations:[registration],fetch:transport,
   authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'test'}});
 t.after(()=>client.close());
 await client.save({...client.policy(),selections:[healthy.selection]});
 registration.withReplica(r=>r.counts());
 const db=openPartitionLibraryDatabase(home,project.project_id,second.manifest.plugin_uuid);
 try { db.prepare('INSERT INTO notes(id,body) VALUES (?,?)').run('note','available'); } finally { db.close(); }
 await client.run();
 assert.equal(client.status().error,null);
 assert.deepEqual(events.map(({key,value})=>({key,value})),[{key:JSON.stringify([project.project_id, JSON.stringify([project.project_id,'note','note'])]),
   value:{sync_runtime:1,spaceId:space.spaceId,projectId:project.project_id,value:{
     format:1,spaceId:space.spaceId,project:{id:project.project_id,title:project.display_name},record:{id:'note',body:'available'},children:{}}}}]);
 assert.equal(registration.withReplica(replica=>replica.next()),null);
 const failures=log.filter(line=>line.area==='sync'&&line.event==='discovery_failed'&&line.fields?.partition_id===project.project_id);
 assert.deepEqual(failures.map(line=>[line.fields?.plugin_id,line.fields?.error_code]),[[ids[0],'extension_host.plugin_stopped']]);
 assert.ok(!JSON.stringify(failures).includes('private worker diagnostic'));
 assert.equal(directory.isPartitionOpen(project.project_id),false);
 failure=new Error('private startup detail');
 await discover();
 assert.equal(log.filter(line=>line.fields?.plugin_id===ids[0]).at(-1)?.fields?.error_code,'sync.unavailable');
 assert.ok(!JSON.stringify(log).includes(failure.message));
 revokeOnPrepare=true;prepared.length=0;
 await assert.rejects(discover(),{code:'actions.forbidden'});
 assert.deepEqual(prepared,[ids[0]]);
});
