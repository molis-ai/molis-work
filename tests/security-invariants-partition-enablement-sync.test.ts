import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTestSqlite} from '@molis-ai/molis-work-test-kit/sqlite';
import {createProjectsSchema,ProjectsModule,partitionEnablementOwner,partitionEnablementKey,projectPluginRequirements,installPartitionEnablementJournal} from '@molis-ai/molis-work-module-projects';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { replicaSchemaSql, replicaMarkSql, initializeReplica, namespacedReplicaDatabase, createSqliteReplica } from '@molis-ai/molis-work-sync-journal';
import { borrowedReplicaDatabase } from '@molis-ai/molis-work-module-sync-replication';
import {createSyncConflictState} from '@molis-ai/molis-work-plugin-sdk';
import {createPersonalEnablementRegistration} from '@molis-ai/molis-work-app-local-host';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';

// A5 / V4: the separate enablement record and local membership name the same plugin UUID.
const GOALS = builtinPluginUuid('goals'), PAGES = builtinPluginUuid('pages'), FEED = builtinPluginUuid('feed');
const spaceId='personal:alice',at='2026-12-10T00:00:00.000Z',later='2026-12-10T01:00:00.000Z';
function moduleFixture(t:TestContext){
  const db=openTestSqlite(':memory:');t.after(()=>db.close());db.pragma('foreign_keys = ON');createProjectsSchema(db);db.exec(replicaSchemaSql('partition_enablement'));
  const ledger=namespacedReplicaDatabase(borrowedReplicaDatabase({exec:sql=>db.exec(sql),prepare:sql=>db.prepare(sql)}),'partition_enablement');initializeReplica(ledger);
  installPartitionEnablementJournal(db,key=>replicaMarkSql(key,'1=1','partition_enablement'));
  const options={spaceId,authorize:()=>{},actorId:'alice'};
  const projects=new ProjectsModule({db,spaceId,projects_directory:'/source/private-only',outputs_directory:'/source/private-only-outputs',now:()=>at,plugins:{has:id=>[GOALS,PAGES].includes(id),initial:()=>[GOALS],companions:()=>[]}});
  const owner=partitionEnablementOwner(db,options),replica=createSqliteReplica(ledger,{...owner,conflictState:createSyncConflictState});
  const create=(id:string)=>{const p=projects.lifecycle.prepareRecord({project_id:id,display_name:'项目',data_class:'user'});projects.lifecycle.register(p,'project.sync_prepared','alice');return p;};
  const members=(id:string)=>db.prepare('SELECT plugin_id,disabled_at FROM partition_plugins WHERE partition_id=? ORDER BY plugin_id').all(id) as Array<{plugin_id:string;disabled_at:string|null}>;
  let revision=0;const drain=()=>{const keys:string[]=[];for(let next=replica.next();next;next=replica.next()){keys.push(next.key);replica.acknowledge(next.key,next.operationId,++revision);}return keys;};
  return {db,projects,owner,replica,options,create,members,drain};
}
const entry=(partition:string,plugin:string,enabled:boolean,changed_at=later,space=spaceId)=>({format:1,spaceId:space,entry:{partition_id:partition,plugin_uuid:plugin,enabled,changed_at}});

test('S-sync-enablement-own-choice local enable, disable and remove each queue one enablement record in the same transaction',t=>{
  const f=moduleFixture(t),p=f.create('project-a');f.drain();
  f.projects.commands.addProjectPlugin({project_id:p.project_id,plugin_id:PAGES,actor_id:'alice'});
  assert.deepEqual(f.drain(),[partitionEnablementKey(p.project_id,PAGES)]);
  assert.deepEqual(f.owner.read(partitionEnablementKey(p.project_id,PAGES))!.entry,{partition_id:p.project_id,plugin_uuid:PAGES,enabled:true,changed_at:at});
  f.projects.commands.addProjectPlugin({project_id:p.project_id,plugin_id:PAGES,actor_id:'alice'});assert.deepEqual(f.drain(),[],'no change, no record');
  f.db.exec("CREATE TRIGGER reject_remove AFTER INSERT ON project_events WHEN NEW.type='project.plugin_removed' BEGIN SELECT RAISE(ABORT,'reject remove event'); END");
  assert.throws(()=>f.projects.commands.removeProjectPlugin({project_id:p.project_id,plugin_id:PAGES,actor_id:'alice'}),/reject remove event/);
  assert.equal(f.owner.read(partitionEnablementKey(p.project_id,PAGES))!.entry.enabled,true,'a rolled-back removal leaves the record');assert.deepEqual(f.drain(),[]);
  f.db.exec('DROP TRIGGER reject_remove');
  f.projects.commands.removeProjectPlugin({project_id:p.project_id,plugin_id:PAGES,actor_id:'alice'});
  assert.deepEqual(f.drain(),[partitionEnablementKey(p.project_id,PAGES)]);assert.equal(f.owner.read(partitionEnablementKey(p.project_id,PAGES))!.entry.enabled,false);
});

test('S-sync-enablement-own-choice refuses a foreign account space, a malformed key or value and a key that does not match its entry, without writes',t=>{
  const f=moduleFixture(t),p=f.create('project-a');f.drain();const key=partitionEnablementKey(p.project_id,PAGES),before=f.members(p.project_id);
  for(const [k,v,code] of [
    [key,{...entry(p.project_id,PAGES,true),spaceId:'personal:bob'},'catalog.sync_enablement_invalid'],
    [key,{...entry(p.project_id,PAGES,true),format:2},'catalog.sync_enablement_invalid'],
    [key,entry(p.project_id,GOALS,true),'catalog.sync_enablement_invalid'],
    [key,entry('project-b',PAGES,true),'catalog.sync_enablement_invalid'],
    [key,{...entry(p.project_id,PAGES,true),entry:{...entry(p.project_id,PAGES,true).entry,enabled:1}},'catalog.sync_enablement_invalid'],
    [key,entry(p.project_id,PAGES,true,'yesterday'),'catalog.sync_enablement_invalid'],
    ['["project-a"]',entry(p.project_id,PAGES,true),'catalog.sync_enablement_scope'],
    [partitionEnablementKey(p.project_id,'pages'),entry(p.project_id,'pages',true),'catalog.sync_enablement_scope'],
    [' '+key,entry(p.project_id,PAGES,true),'catalog.sync_enablement_scope'],
    [JSON.stringify(['../x',PAGES]),entry('../x',PAGES,true),'catalog.sync_enablement_scope'],
  ] as const){
    assert.throws(()=>f.owner.apply(k,v),{code});
    assert.deepEqual(f.members(p.project_id),before);assert.equal(f.owner.read(key),null);
  }
  // M-P1-03 / Decision 105: unknown extra fields are tolerated without granting permissions or installing plugins.
  const tolerant = { ...entry(p.project_id, PAGES, true), grant: ['*'], entry: { ...entry(p.project_id, PAGES, true).entry, install: true } };
  f.owner.apply(key, tolerant);
  assert.deepEqual(f.owner.read(key), entry(p.project_id, PAGES, true));
});

test('S-sync-enablement-own-choice a record for a partition not here yet waits and never creates it; once the catalog brings it, the record applies',t=>{
  const f=moduleFixture(t),key=partitionEnablementKey('project-late',PAGES);
  assert.throws(()=>f.owner.apply(key,entry('project-late',PAGES,true)),{code:'catalog.sync_enablement_waiting',kind:'unavailable',details:{sync_waiting:true}});
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE project_id=?').get('project-late') as {n:number}).n,0,'no partition is created');
  assert.deepEqual(f.members('project-late'),[]);assert.equal(f.owner.read(key),null);
  f.replica.receive({key,operationId:'remote:1',base:0,revision:1,value:entry('project-late',PAGES,true)});
  assert.deepEqual(f.replica.conflicts(),[{key,reason:'catalog.sync_enablement_waiting',waiting:true}]);
  f.create('project-late');f.drain();f.replica.retryWaiting!();
  assert.deepEqual(f.replica.conflicts(),[]);
  assert.deepEqual(f.members('project-late').map((m:{plugin_id:string})=>m.plugin_id),[GOALS,PAGES].sort());assert.equal(f.replica.counts().pending,0,'passive apply never echoes');
});

test('S-sync-enablement-own-choice a received on turns a plugin on (a missing package waits for install); a received off is 「停用」 and keeps the membership',t=>{
  const f=moduleFixture(t),p=f.create('project-a');f.drain();
  const missing='a9aae3ce-a316-4218-8198-f2ee2ab87167',keyMissing=partitionEnablementKey(p.project_id,missing),keyGoals=partitionEnablementKey(p.project_id,GOALS);
  f.replica.receive({key:keyMissing,operationId:'remote:1',base:0,revision:1,value:entry(p.project_id,missing,true)});
  assert.deepEqual(projectPluginRequirements(f.db,p.project_id,id=>[GOALS,PAGES].includes(id)).filter(r=>r.plugin_id===missing),[{plugin_id:missing,installed:false,active:false}],'not installed: shows as needing install and not active, starts nothing');
  f.replica.receive({key:keyGoals,operationId:'remote:2',base:0,revision:2,value:entry(p.project_id,GOALS,false)});
  assert.deepEqual(f.projects.query.listProjectPlugins(p.project_id).sort(),[missing,GOALS].sort(),'off elsewhere keeps the membership');
  const goals=(f.members(p.project_id) as {plugin_id:string;disabled_at:string|null}[]).find(m=>m.plugin_id===GOALS);
  assert.equal(goals?.disabled_at,later,'stopped, not removed: data and membership stay');
  f.replica.receive({key:keyGoals,operationId:'remote:3',base:2,revision:3,value:entry(p.project_id,GOALS,true,'2026-12-10T02:00:00.000Z')});
  assert.equal((f.members(p.project_id) as {plugin_id:string;disabled_at:string|null}[]).find(m=>m.plugin_id===GOALS)?.disabled_at,null,'on again restores it');
  assert.equal(f.replica.counts().pending,0);assert.equal(f.replica.counts().conflicts,0);
});

function homes(t:TestContext){const root=mkdtempSync(join(tmpdir(),'partition-enablement-sync-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const space=personalStorageSpace('https://auth.example.test','work','alice');return {root,space,make:(name:string)=>{const home=join(root,name);ensureStorageSpace(home,space);return home;}};}

test('S-sync-enablement-own-choice Host: personal space included, other accounts and local spaces refused, a missing partition waits',async t=>{
  const f=homes(t),home=f.make('a'),local=join(f.root,'local');
  await withMolisWorkProjectCatalog({homeDirectory:home},async c=>{await c.ensurePersonalSpace('alice');c.addProjectPlugin({project_id:'personal',plugin_id:FEED,actor_id:'alice'});});
  const registration=createPersonalEnablementRegistration(home,f.space.spaceId,'alice',()=>{},withMolisWorkProjectCatalog);await registration.refresh();
  assert.equal(registration.available!(),true);
  const keys=registration.withReplica(r=>{const out:string[]=[];for(let n=r.next(),i=1;n;n=r.next(),i++){out.push(n.key);r.acknowledge(n.key,n.operationId,i);}return out;});
  assert.ok(keys.includes(partitionEnablementKey('personal',FEED)),'the personal partition\'s choices sync too');
  assert.throws(()=>createPersonalEnablementRegistration(home,'personal:bob','bob',()=>{},withMolisWorkProjectCatalog),{code:'actions.forbidden'});
  await withMolisWorkProjectCatalog({homeDirectory:local},()=>{});
  assert.throws(()=>createPersonalEnablementRegistration(local,f.space.spaceId,'alice',()=>{},withMolisWorkProjectCatalog),{code:'actions.forbidden'});
  await assert.rejects(async()=>registration.prepare({key:partitionEnablementKey('project-absent',FEED),value:entry('project-absent',FEED,true,later,f.space.spaceId)} as never),{code:'catalog.sync_enablement_waiting',kind:'unavailable',details:{sync_waiting:true}});
  const unavailable=createPersonalEnablementRegistration(home,f.space.spaceId,'alice',()=>{},async()=>{throw new Error('catalog closed');});
  await unavailable.refresh();
  assert.throws(()=>unavailable.withReplica(r=>r.counts()),{name:'ActionError',code:'catalog.sync_enablement_unavailable',kind:'unavailable'});
  await withMolisWorkProjectCatalog({homeDirectory:home},c=>assert.throws(()=>c.getProject('project-absent'),{code:'catalog.project_not_found'}));
});

test('S-sync-enablement-own-choice adding a member already here records nothing: a 「停用」 member stays stopped and what goes up matches it',t=>{
  const f=moduleFixture(t),p=f.create('project-a');f.drain();const key=partitionEnablementKey(p.project_id,GOALS);
  f.projects.commands.setPartitionPluginDisabled(p.project_id,GOALS,'alice',true);assert.deepEqual(f.drain(),[key]);
  f.projects.commands.addProjectPlugin({project_id:p.project_id,plugin_id:GOALS,actor_id:'alice'});
  assert.deepEqual(f.drain(),[],'no join, no record');assert.equal(f.owner.read(key)!.entry.enabled,false);
  assert.notEqual((f.members(p.project_id) as {plugin_id:string;disabled_at:string|null}[]).find(m=>m.plugin_id===GOALS)?.disabled_at,null,'still stopped here, as the record says');
});

test('S-sync-enablement-own-choice a staged or recycled partition keeps its records pending until it is live; one recycled on the receiving device still takes a record',t=>{
  const f=moduleFixture(t),p=f.create('project-staged'),key=partitionEnablementKey(p.project_id,GOALS);
  // As stageHidden does inside the copy's creation transaction: the catalog sends nothing for it yet, so neither does this kind.
  f.db.prepare('INSERT INTO project_recycle(project_id,recycled,generation,observed_at) VALUES(?,1,1,?)').run(p.project_id,at);
  assert.deepEqual(f.drain(),[],'held back while staged');
  f.db.prepare('UPDATE project_recycle SET recycled=0 WHERE project_id=?').run(p.project_id);
  assert.deepEqual(f.drain(),[key],'goes up once live');
  const q=f.create('project-recycled');f.drain();f.db.prepare('INSERT INTO project_recycle(project_id,recycled,generation,observed_at) VALUES(?,1,1,?)').run(q.project_id,at);
  f.replica.receive({key:partitionEnablementKey(q.project_id,PAGES),operationId:'remote:1',base:0,revision:1,value:entry(q.project_id,PAGES,true)});
  assert.deepEqual(f.members(q.project_id).map((m:{plugin_id:string})=>m.plugin_id),[GOALS,PAGES].sort(),'taken, not retried: in place when restored');
  assert.equal(f.replica.counts().pending,0);
});

test('S-sync-enablement-own-choice Host receive end to end: prepare, then the mutation commits and membership follows; a failure following it is logged, never a failed receive',async t=>{
  const f=homes(t),home=f.make('a');let breakFollow=false;
  const runner:typeof withMolisWorkProjectCatalog=((options:never,run:never)=>{if(breakFollow){breakFollow=false;return Promise.reject(new Error('follow failed'));}return withMolisWorkProjectCatalog(options,run);}) as never;
  await withMolisWorkProjectCatalog({homeDirectory:home},async c=>{await c.ensurePersonalSpace('alice');c.addProjectPlugin({project_id:'personal',plugin_id:FEED,actor_id:'alice'});});
  const registration=createPersonalEnablementRegistration(home,f.space.spaceId,'alice',()=>{},runner);await registration.refresh();
  registration.withReplica(r=>{for(let n=r.next(),i=1;n;n=r.next(),i++)r.acknowledge(n.key,n.operationId,i);});
  const key=partitionEnablementKey('personal',FEED);
  const receive=async(event:{key:string;operationId:string;base:number|null;revision:number;value:unknown},breakFollowing=false)=>{
    await registration.prepare(event as never,{retry:false});await registration.refresh();breakFollow=breakFollowing;
    await registration.withMutation!({kind:'receive',event:event as never,retry:false},()=>registration.withReplica(r=>r.receive(event as never)));
  };
  await receive({key,operationId:'remote:1',base:100,revision:101,value:entry('personal',FEED,false,later,f.space.spaceId)});
  await withMolisWorkProjectCatalog({homeDirectory:home},c=>assert.deepEqual(c.disabledPartitionPlugins('personal'),[FEED],'off elsewhere is 「停用」 here'));
  await receive({key,operationId:'remote:2',base:101,revision:102,value:entry('personal',FEED,true,'2026-12-10T02:00:00.000Z',f.space.spaceId)},true);
  assert.equal(breakFollow,false,'following the record was attempted');
  await withMolisWorkProjectCatalog({homeDirectory:home},c=>assert.deepEqual(c.disabledPartitionPlugins('personal'),[],'the committed record stands'));
});

test('P1-08 syncing enabled:false for a home-scoped package without a prior partition_plugins row upserts disabled state and stops reach',t=>{
  const f=moduleFixture(t),p=f.create('project-home-disable');f.drain();
  const homePkg='c2d3e4f5-6789-4abc-8def-1234567890ab',key=partitionEnablementKey(p.project_id,homePkg);
  assert.equal(f.projects.query.listProjectPlugins(p.project_id).includes(homePkg),false,'home-scoped package has no explicit partition_plugins row initially');
  assert.equal(f.projects.query.disabledPartitionPlugins(p.project_id).includes(homePkg),false,'not disabled initially');

  f.replica.receive({key,operationId:'remote:disable-home-pkg',base:0,revision:1,value:entry(p.project_id,homePkg,false,later)});
  assert.ok(f.projects.query.disabledPartitionPlugins(p.project_id).includes(homePkg),'synced disable must upsert a disabled row in partition_plugins');
  assert.equal(f.replica.counts().pending,0,'passive apply must not echo');

  f.replica.receive({key,operationId:'remote:reenable-home-pkg',base:1,revision:2,value:entry(p.project_id,homePkg,true,'2026-12-10T02:00:00.000Z')});
  assert.equal(f.projects.query.disabledPartitionPlugins(p.project_id).includes(homePkg),false,'re-enabling clears disabled_at');
  assert.equal(f.projects.query.listProjectPlugins(p.project_id).includes(homePkg),true,'re-enabled row is active in partition_plugins');
});
