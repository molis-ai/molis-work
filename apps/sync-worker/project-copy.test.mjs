import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {PersonalSync} from '@molis-ai/molis-work-module-sync-replication';
import {MolisWorkLocalHost,molisWorkHostProjectReference,createProjectApprovalSyncRegistration,LocalProjectDatabase,projectApprovalSyncSelection,
  previewLocalProjectsCopy,executeLocalProjectsCopy,projectCopyContent,createPersonalCatalogRegistration,installHostUiText} from '@molis-ai/molis-work-app-local-host';
import {GoalProjectApplication,boardSnapshot} from '../../tests/fixtures/goal-application.ts';
import {runtimeGoalSync,goalSyncSelection} from '../../tests/fixtures/runtime-goal-sync.ts';
import {openMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {cloudFixture} from './testing.mjs';

test('PCSYNC-OPT-15 copied Goal content opens in a second personal Home through the Rust Worker',async t=>{
  installHostUiText();
  const cloud=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'molis-copy-cloud-'));
  const sourceHome=join(root,'local'),targetHome=join(root,'a'),otherHome=join(root,'b');
  const space=personalStorageSpace('https://auth.example.test','work','alice'),check=()=>{};
  ensureStorageSpace(sourceHome);for(const home of [targetHome,otherHome])ensureStorageSpace(home,space);
  const local=new MolisWorkLocalHost({homeDirectory:sourceHome,completeText:null});
  const access=local.ensureWebCatalog(sourceHome,openMolisWorkProjectCatalog);
  const sourceWithCatalog=local.configurePersonalPlanning(sourceHome,access.withCatalog);
  const runtimes=[targetHome,otherHome].map(home=>runtimeGoalSync(home,space.spaceId,'alice',check));
  const clients=[];
  t.after(async()=>{for(const c of clients)c.close();await local.close();for(const r of runtimes)await r.close();rmSync(root,{recursive:true,force:true});});
  const source=await sourceWithCatalog({homeDirectory:sourceHome},async c=>{
    const p=await c.createProject({display_name:'Local research',actor_id:'local-user'});
    c.addProjectPlugin({project_id:p.project_id,plugin_id:'goals',actor_id:'local-user'});return p;
  });
  await local.withProject(molisWorkHostProjectReference({databasePath:source.database_path,projectId:source.project_id}),async runtime=>{
    const app=new GoalProjectApplication(runtime.store);
    app.projectOpened(source.project_id);
    app.goalEvents.createIntent({project_id:source.project_id,goal_id:'local-goal',title:'Research',outcome:'Portable goal content',actor_id:'runtime',actor_kind:'runtime',idempotency_key:'local-intent'});
  },{activatePlugins:true});
  const [a,b]=runtimes;
  for(const runtime of runtimes)await runtime.registration.refresh();
  const personal=await a.withCatalog({homeDirectory:targetHome},c=>c.ensurePersonalSpace('alice'));
  await a.withCatalog({homeDirectory:targetHome},c=>c.addProjectPlugin({project_id:personal.project_id,plugin_id:'goals',actor_id:'alice'}));
  await a.host.withProject(molisWorkHostProjectReference({databasePath:personal.database_path,projectId:personal.project_id}),async()=>{},{activatePlugins:true});
  const opts={sourceHome,targetHome,targetSpaceId:space.spaceId,sourceWithCatalog,targetCatalog:a.readCatalog};
  const ctx={...opts,...projectCopyContent(opts),actorId:'alice',targetWithCatalog:a.withCatalog,authorize:check,quota:async()=>({usedBytes:1,limitBytes:1})};
  const projectIds=[source.project_id],preview=await previewLocalProjectsCopy(ctx,projectIds);
  assert.equal(preview.quota.exceedsAvailable,true);assert.deepEqual(preview.missingOwners,[]);
  assert.ok(preview.projects[0].content.some(row=>row.ownerId===goalSyncSelection.plugin_id),JSON.stringify(preview.projects));
  const request={projectIds,fingerprint:preview.preview.fingerprint,operationId:'copy-local-research'};
  await executeLocalProjectsCopy(ctx,request);
  await executeLocalProjectsCopy(ctx,request);
  const copies=await a.withCatalog({homeDirectory:targetHome},c=>c.listProjects());
  assert.equal(copies.length,1);
  const [copy]=copies;
  assert.notEqual(copy.project_id,source.project_id);
  const inspect=p=>{
    const store=new LocalProjectDatabase(p.database_path);
    try{
      const goals=boardSnapshot(store,p.project_id).goals;
      assert.equal(goals.length,1);
      assert.equal(goals[0].outcome,'Portable goal content');
      return goals[0].goal_id;
    }finally{store.close();}
  };
  const id=inspect(copy);assert.notEqual(id,'local-goal');assert.equal(inspect(source),'local-goal');
  const make=(runtime,home)=>{
    const approvals=createProjectApprovalSyncRegistration(home,space.spaceId,check,runtime.withCatalog,runtime.readCatalog,()=>client.policy());
    const catalog=createPersonalCatalogRegistration(home,space.spaceId,'alice',check,runtime.withCatalog,'molis');
    const client=new PersonalSync({home,spaceId:space.spaceId,endpoint:'https://sync.example.test',authority:{signal:new AbortController().signal,assertCurrent:check,async accessToken(){return 'alice';}},fetch:cloud.transport,registrations:[{...catalog,restoreTier:'catalog'},approvals,runtime.registration]});
    runtime.setPolicy(()=>client.policy());clients.push(client);return {client,selection:catalog.selection};
  };
  await a.registration.refresh();
  const sender=make(a,targetHome),receiver=make(b,otherHome);
  await sender.client.save({spaceId:space.spaceId,revision:0,selections:[sender.selection,projectApprovalSyncSelection,goalSyncSelection]});
  await sender.client.run();assert.equal(sender.client.status().error,null);
  await receiver.client.run();
  // The remote catalog never auto-enables a plugin for another device.
  await b.withCatalog({homeDirectory:otherHome},c=>c.addProjectPlugin({project_id:copy.project_id,plugin_id:'goals',actor_id:'alice'}));
  await b.registration.refresh();await receiver.client.run();assert.equal(receiver.client.status().error,null);
  const remote=await b.withCatalog({homeDirectory:otherHome},c=>c.getProject(copy.project_id));
  assert.equal(inspect(remote),id);
});
