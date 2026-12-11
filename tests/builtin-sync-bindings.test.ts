import assert from 'node:assert/strict';
import test from 'node:test';
import { Script } from 'node:vm';
import {captureHostLog, type HostLogEntry, existingPartitionPluginHost, MolisWorkLocalHost, builtinSyncBindings, discoverRuntimeSyncCollections, molisWorkHostProjectReference, PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions} from '@molis-ai/molis-work-app-local-host';
import {BUILTIN_PLUGIN_CATALOG, HOST_FRAMED_SURFACES} from '@molis-ai/molis-work-app-workbench';
import {ActionError, LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {type PluginDefinition, PLUGIN_PACKAGE_FILES} from '@molis-ai/molis-work-contracts/platform/plugin';
import type { HostSurfaceRegistration } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import {codeBundle, packageAuthor, packageManifest} from './fixtures/code-package.js';
import {ref as actionRef} from './fixtures/home-sandbox.js';
import {PersonalSync} from '@molis-ai/molis-work-module-sync-replication';
import {openMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {personalSyncFixture} from './fixtures/personal-sync-coordinator.js';
import {syncOwnerPair} from './fixtures/runtime-personal-sync.js';

test('every registered browser factory parses after composing its shared helpers',()=>{
 for(const entry of BUILTIN_PLUGIN_CATALOG){
  const script=entry.workbench.clientFactory;
  if(script)new Script('('+script+')',{filename:entry.manifest.plugin_uuid});
 }
});

test('BLIND-11 a cascade written into a plugin manifest has no effect: selections carry only the plugin UUID and collection id',()=>{
 const entry=BUILTIN_PLUGIN_CATALOG.find(row=>row.project_plugin_id==='pages')!;
 const factory = builtinSyncBindings()[0]!.binding;
 // Only the Host's project-catalog selection declares cascade_children; a manifest field is never copied into a selection.
 const projects={id:'projects',title:'Projects',schema_version:1,requires:[],cascade_children:true};
 const items={id:'items',title:'Items',schema_version:1,requires:['projects'],cascade_children:true};
 const custom:HostSurfaceRegistration={...entry,manifest:{...entry.manifest,sync:{protocol_version:1,collections:[projects,items]}},sync:{projects:factory,items:factory}};
 const bindings=builtinSyncBindings([custom]);
 assert.deepEqual(bindings.map(row=>row.selection),[{plugin_uuid:custom.manifest.plugin_uuid,collection_id:'projects'},{plugin_uuid:custom.manifest.plugin_uuid,collection_id:'items'}]);
 assert.deepEqual(bindings[1]!.dependencies,[{plugin_uuid:custom.manifest.plugin_uuid,collection_id:'projects'}]);
});

test('PCSYNC-03/25 each declared collection resolves its own explicit factory, independent of order',()=>{
 const entry=BUILTIN_PLUGIN_CATALOG.find(row=>row.project_plugin_id==='pages')!;
 const calls:string[]=[];
 const factory=(id:string)=>({scope:'home-document' as const,path:id,open():never{calls.push(id);throw new Error('fixture document opened');}});
 const documents=factory('documents'),attachments=factory('attachments');
 const custom:HostSurfaceRegistration={...entry,manifest:{...entry.manifest,sync:{protocol_version:1,collections:[
  {id:'attachments',title:'Saved attachments',schema_version:1,requires:['documents']},
  {id:'documents',title:'Documents',schema_version:1,requires:[]},
  {id:'future',title:'Not connected',schema_version:1,requires:[]},
  {id:'constructor',title:'Not an own binding',schema_version:1,requires:[]},
 ]}},sync:{documents,attachments,undeclared:factory('must not advertise')}};
 const bindings=builtinSyncBindings([custom]);assert.deepEqual(calls,[],'discovery does not read, upload or grant consent');
 assert.deepEqual(bindings.map(row=>row.collection.id),['attachments','documents']);assert.equal(bindings[0]!.binding,attachments);assert.equal(bindings[1]!.binding,documents);
 assert.deepEqual(bindings[0]!.dependencies.map(s=>s.collection_id),['documents']);assert.equal(bindings[0]!.dependencies[0]!.plugin_uuid,custom.manifest.plugin_uuid);assert.deepEqual(bindings[1]!.dependencies,[]);
 for(const {binding} of bindings){
  assert.equal(binding.scope,'home-document');
  assert.throws(()=>binding.open('unused',{spaceId:'test',authorize(){},storage:{read:()=>null,compareAndSet:()=>false}}),/fixture document opened/);
 }
 assert.deepEqual(calls,['attachments','documents']);
 const reordered={...custom,manifest:{...custom.manifest,sync:{...custom.manifest.sync!,collections:[...custom.manifest.sync!.collections].reverse()}}};
 assert.deepEqual(builtinSyncBindings([reordered]).map(row=>[row.collection.id,row.binding]),[['documents',documents],['attachments',attachments]]);
});

test('PCSYNC-22 current built-in bindings all name a declared collection exactly once',()=>{
 const bindings=builtinSyncBindings();assert.deepEqual(bindings.map(({entry,collection})=>[entry.manifest.plugin_uuid,collection.id]).sort(),[['system.shelf','copies']]);
 for(const {entry,binding} of bindings){assert.equal(binding.scope,'home-document');assert.ok(entry.manifest.owner_files?.entries.some(file=>file.kind==='file'&&file.name===binding.path));}
 const identities=bindings.map(({entry,collection})=>JSON.stringify([entry.manifest.plugin_uuid,collection.id]));assert.equal(new Set(identities).size,identities.length);
 // A plugin's collections are its running instance's to serve: its catalog entry carries no owner binding (host-08 / 2c-5).
 for(const entry of BUILTIN_PLUGIN_CATALOG){assert.equal('sync' in entry,false,`${entry.project_plugin_id} binds no collection in its catalog entry`);for(const collection of entry.manifest.sync?.collections??[])assert.ok(collection.sections||collection.tracking||collection.aggregates,`${entry.manifest.plugin_uuid}.${collection.id} declares a Runtime binding`);}
});

test('AC-M1-03 all 18 persistent built-ins resolve through static bindings or an active Runtime owner', {timeout: 120_000}, async t => {
 // Inbox keeps nothing to sync since 44B PR3: its attention items are the platform's (system.attention, project library 2→3).
 const excluded = new Set(['diff', 'git', 'inbox']);
 const expected = ['coding', 'cognia', 'dataset', 'feed', 'form', 'goals', 'images', 'issues', 'jelly',
  'lingguang', 'pages', 'ppt', 'risk', 'schedule', 'shelf', 'todo', 'work-brief', 'workflows'];
 // Of the host-framed surfaces only Shelf syncs; the Studio's drafts are the person's, in the personal partition, and do not sync (113 K1).
 const catalog = [...BUILTIN_PLUGIN_CATALOG.filter(entry => !excluded.has(entry.project_plugin_id)), ...HOST_FRAMED_SURFACES.filter(entry => entry.manifest.sync !== undefined)];
 assert.deepEqual(HOST_FRAMED_SURFACES.filter(entry => entry.manifest.sync === undefined).map(entry => entry.project_plugin_id), ['plugin-builder']);
 assert.deepEqual(catalog.map(entry => entry.project_plugin_id).sort(), expected);
 const {source} = await syncOwnerPair(t, catalog.filter(entry => 'create' in entry).map(entry => entry.project_plugin_id));
 const {spaceId} = source.sync.policy();
 const runtime = await discoverRuntimeSyncCollections(source.home, spaceId, source.host, source.withCatalog, () => {});
 const key = (plugin: string, collection: string) => JSON.stringify([plugin, collection]);
 const registered = new Set(builtinSyncBindings().map(({selection}) => key(selection.plugin_uuid, selection.collection_id)));
 for (const row of runtime) {
  assert.equal(row.available?.(), true, `running owner for ${row.selection.plugin_uuid}.${row.selection.collection_id}`);
  registered.add(key(row.selection.plugin_uuid, row.selection.collection_id));
 }

 await source.sync.refreshCatalog();
 const coordinator = new Set(source.sync.status().collections.map(({selection}) => key(selection.plugin_uuid, selection.collection_id)));
 for (const entry of catalog) {
  const collections = entry.manifest.sync?.collections;
  assert.ok(collections?.length, `${entry.project_plugin_id} has a portable collection`);
  for (const collection of collections) {
   const identity = key(entry.manifest.plugin_uuid, collection.id);
   assert.ok(registered.has(identity), `${identity} has a real binding`);
   assert.ok(coordinator.has(identity), `${identity} is reachable through the coordinator`);
  }
 }
 for (const entry of BUILTIN_PLUGIN_CATALOG.filter(entry => excluded.has(entry.project_plugin_id))) {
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
   collections: [{id: 'ext_items', title: 'External items', schema_version: 1, requires: []}],
  };
  files[PLUGIN_PACKAGE_FILES.entry] = `let pending = true;
  export default {
   start() { return { kind: 'app', views: [], actions: [] }; },
   partitionSync() {
    return [{
     collection_id: 'ext_items',
     replica: {
      next: () => pending ? {key:'note', operationId:'ext-note', base:0, value:'from the closed partition'} : null,
      acknowledge(key, operationId) { if (key === 'note' && operationId === 'ext-note') pending = false; },
      authorizeKey() {}, cursor: () => 0, counts: () => ({pending: Number(pending), conflicts: 0}),
      receive() {}, conflicts: () => [], resolve() {},
     },
    }];
   },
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

 const mutation = found.withReplica(replica => replica.next());
 assert.deepEqual(mutation, {key:JSON.stringify([project.project_id,'note']),operationId:'ext-note',base:0,
   value:{sync_runtime:1,spaceId,projectId:project.project_id,value:'from the closed partition'}});
 await source.sync.refreshCatalog();
 await source.sync.save({...source.sync.policy(),selections:[found.selection]});
 await source.sync.run();
 assert.equal(source.sync.status().error,null);
 assert.equal(found.withReplica(replica=>replica.next()),null,'the passive worker received the upload receipt');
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
   let pending=true;
   return {manifest:{...manifest,actions:[],databases:{partition:{version:1,schema:'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);',
     read_permission:'storage:private',write_permission:'storage:private'}},sync:{protocol_version:1,collections:[{id:'notes',title:'Notes',schema_version:1,requires:[]}]}},
     start:async()=>({kind:'app'}),partitionSync:()=>[{collection_id:'notes',replica:{
       next:()=>pending?{key:'note',operationId:'healthy',base:0,value:'available'}:null,
       acknowledge(key,id){if(key==='note'&&id==='healthy')pending=false;},authorizeKey(){},receive(){},resolve(){},
       counts:()=>({pending:Number(pending),conflicts:0}),cursor:()=>0,conflicts:()=>[],
     }}]};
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
 let failure:Error=new ActionError('extension_host.plugin_stopped','private worker diagnostic');
 directory.declare([{definition:first,async preparePartitionSync(){
   prepared.push(first.manifest.plugin_uuid);revoked=revokeOnPrepare;
   throw failure;
 }},{definition:second,async preparePartitionSync(){prepared.push(second.manifest.plugin_uuid);}}]);
 const log:HostLogEntry[]=[];t.after(captureHostLog(log));
 const discover=()=>discoverRuntimeSyncCollections(home,space.spaceId,host,withCatalog,()=>{if(revoked)throw new ActionError('actions.forbidden','revoked');});
 const rows=await discover();
 assert.deepEqual(prepared,ids);
 assert.equal(rows.some(row=>row.selection.plugin_uuid===ids[0]),false);
 const healthy=rows.find(row=>row.selection.plugin_uuid===ids[1]);
 assert.ok(healthy);
 const client = new PersonalSync({home,spaceId:space.spaceId,endpoint:'http://127.0.0.1:8788',registrations:[healthy],fetch:transport,
   authority:{signal:new AbortController().signal,assertCurrent(){},accessToken:async()=>'test'}});
 t.after(()=>client.close());
 await client.save({...client.policy(),selections:[healthy.selection]});
 await client.run();
 assert.equal(client.status().error,null);
 assert.deepEqual(events.map(({key,value})=>({key,value})),[{key:JSON.stringify([project.project_id,'note']),
   value:{sync_runtime:1,spaceId:space.spaceId,projectId:project.project_id,value:'available'}}]);
 assert.equal(healthy.withReplica(replica=>replica.next()),null);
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
