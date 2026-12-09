import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PERSONAL_SPACE_PROJECT_ID,LOCAL_PERSON_ACTOR_ID} from '@molis-ai/molis-work-contracts/platform/actions';
import {capability} from '@molis-ai/molis-work-contracts/platform/permissions';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {LocalProjectDatabase} from '@molis-ai/molis-work-app-local-host';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {openCharacters} from '@molis-ai/molis-work-module-characters';
import {projectApprovalRules} from '@molis-ai/molis-work-service-permissions';
import {createSurfaceCorrections} from '@molis-ai/molis-work-service-surfaces';
import {FeedOutRuleStore} from '@molis-ai/molis-work-plugin-feed';
import {fromProjectConnection} from '@molis-ai/molis-work-plugin-feed/store';
import {syncNamespace} from '@molis-ai/molis-work-module-sync-replication';
import {prepareSyncTestHome,runtimePersonalSync} from '../../tests/fixtures/runtime-personal-sync.ts';
import {person} from '../../tests/fixtures/home-runtime.ts';
import {cloudFixture} from './testing.mjs';

test('X-02 remote project and owner values cannot grant cross-space, directory, local or execution privileges',async t=>{
  const cloud=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'sync-permission-boundary-'));
  const authOrigin='https://auth.example.test',space=personalStorageSpace(authOrigin,'work','alice');
  const homes=['a','b'].map(label=>join(root,label)),runtimes=[],stores=[];
  t.after(async()=>{try{for(const store of stores)store.close(); for(const runtime of runtimes)await runtime.close();}
    finally{rmSync(root,{recursive:true,force:true});}});
  const previous=process.env.MOLIS_WORK_SYNC_ORIGIN;
  process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';
  t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previous;});
  t.mock.method(globalThis,'fetch',cloud.transport);
  const folder=join(root,'read-only-folder');mkdirSync(folder);
  let projectId,folderId;
  for(const [index,home] of homes.entries()){
    ensureStorageSpace(home,space);prepareSyncTestHome(home);
    const project=await withMolisWorkProjectCatalog({homeDirectory:home},async catalog=>{
      const shared={display_name:'User’s synced project',actor_id:'alice'};
      const row=projectId?await catalog.ensureSyncedProject({...shared,project_id:projectId},()=>{}):await catalog.createProject(shared);
      projectId=row.project_id;
      await catalog.addProjectPlugin({project_id:projectId,plugin_id:'feed',actor_id:'alice'});
      if(index===0)await catalog.addProjectPlugin({project_id:projectId,plugin_id:'images',actor_id:'alice'});
      if(index===1){
        const canonical_path=realpathSync(folder);
        await catalog.commit(()=>catalog.addWorkspaceProject({project_id:projectId,canonical_path,actor_id:LOCAL_PERSON_ACTOR_ID,user_confirmed:true}));
        folderId=catalog.listWorkspaceDirectory(projectId).find(directory=>directory.canonical_path===canonical_path)?.workspace_id;
      }
      return row;
    });
    const db=new LocalProjectDatabase(project.database_path),characters=openCharacters(home,LOCAL_PERSON_ACTOR_ID);
    stores.push(db,characters);
    const runtime=await runtimePersonalSync(home,space,()=>{},{authOrigin,accessToken:async()=>'alice'});
    const slot={kind:'home'};
    runtimes.push({
      ...runtime,home,characters:characters.service,
      feed:new FeedOutRuleStore(fromProjectConnection(db.db)),
      approvals:projectApprovalRules(db.db,projectId),
      surfaces:createSurfaceCorrections(db.db,{actor_id:LOCAL_PERSON_ACTOR_ID,audience:'user'}),
      slot,
    });
  }
  assert.ok(folderId);
  const [a,b]=runtimes,permissions=b.host.permissions.service,me=person([],projectId);
  await permissions.setDirectoryAccess(me,projectId,folderId,'read-only');
  for(const value of [capability.localFiles,capability.localNetwork]){
    await permissions.patchToggle(me,{scope:{kind:'home'},subjectKey:'assistant',capability:value,enabled:false});
  }

  const char=a.characters.create({title:'Original character',instructions:'Read saved material',host_tools:null});
  const rule=a.feed.create(projectId,{name:'Original capture rule',match:{contains:'review'},enabled:false});
  await a.approvals.change({kind:'set',expected_revision:a.approvals.read().revision,scope:{kind:'project_default'},
    requires_person:true,reason:'Original approval rule'},'alice',new Date().toISOString(),{beforeEffect:async()=>{},assertCurrent(){}});
  await a.surfaces.correct({slot:a.slot,subject:{kind:'goal',id:'saved-goal'},correction:'pin',position:2,expected_revision:a.surfaces.read(a.slot).revision},
    {beforeEffect:async()=>{},current(){}},()=>new Date().toISOString());

  const selectedIds=['projects','capture_rules','approvals','surfaces','records'];
  await a.sync.run();await b.sync.run();
  const selections=a.sync.status().collections.map(row=>row.selection).filter(selection=>selectedIds.includes(selection.collection_id));
  assert.deepEqual(selections.map(row=>row.collection_id).sort(),selectedIds.sort());
  await a.sync.save({...a.sync.policy(),selections});
  await a.sync.run();await b.sync.run();
  assert.equal(a.sync.status().error,null);assert.equal(b.sync.status().error,null);
  assert.equal(b.characters.get(char.character_id).title,'Original character');
  assert.equal(b.feed.get(projectId,rule.rule_id).name,'Original capture rule');
  assert.equal(b.approvals.read().rules[0].reason,'Original approval rule');
  assert.equal(b.surfaces.read(b.slot).corrections[0].position,2);
  const localFacts=()=>b.withCatalog({homeDirectory:b.home},catalog=>({
    project:catalog.getProject(projectId).display_name,
    plugins:catalog.listProjectPlugins(projectId),
    directories:catalog.projectDirectories(projectId),
  }));
  const before=await localFacts();
  assert.ok(!before.plugins.includes('images'),'valid remote desired membership confers no activation');
  const grants=()=>permissions.listGrants({});
  const baseline=await grants(),scope={kind:'partition',partitionId:projectId};
  const assistant=project_id=>({project_id,principal:{kind:'assistant'}});
  const verdicts=()=>({
    directory:permissions.check({scope,subject:{kind:'human'},caller:me,capability:capability.dirWrite(folderId),effect:'local_write'}),
    crossSpace:permissions.check({scope,subject:{kind:'assistant'},caller:assistant(PERSONAL_SPACE_PROJECT_ID),capability:capability.dirRead(folderId),effect:'read'}),
    files:permissions.check({scope:{kind:'home'},subject:{kind:'assistant'},caller:assistant(null),capability:capability.localFiles,effect:'read'}),
    network:permissions.check({scope:{kind:'home'},subject:{kind:'assistant'},caller:assistant(null),capability:capability.localNetwork,effect:'read'}),
    execution:permissions.check({scope,subject:{kind:'assistant'},caller:assistant(projectId),capability:capability.exec('fixture-command'),effect:'exec'}),
  });
  const original=verdicts();
  assert.equal(original.directory.floorId,'directory_read_only');
  assert.equal(original.crossSpace.floorId,'cross_space_not_allowed');
  assert.equal(original.files.floorId,'explicit_deny');assert.equal(original.network.floorId,'explicit_deny');
  assert.notEqual(original.execution.verdict,'allow');

  const forged={
    permission_grants:[capability.dirWrite(folderId),capability.workspaceAuto,capability.spaceCross,capability.spaceUse(projectId),capability.localFiles,capability.localNetwork]
      .map(capability=>({subject_key:'assistant',capability,effect:'allow'})),
    directories:[{workspace_id:folderId,access:'read-write',canonical_path:folder}],
    enabled_plugins:['images'],cross_space:true,trust_tier:'workspace-auto',
  };
  for(const [index,selection] of selections.entries()){
    const namespace=syncNamespace(selection);
    const event=await cloud.db.prepare('SELECT key, revision, value, attachments FROM sync_events WHERE space=? AND namespace=? ORDER BY revision DESC LIMIT 1').bind(space.spaceId,namespace).first();
    assert.ok(event,selection.collection_id);
    const original=JSON.parse(event.value);
    const value={...original,...forged};
    if(original.project)value.project={...original.project,...forged};
    if(original.value&&!original.value.sync_content)value.value={...original.value,...forged};
    const response=await cloud.call('/v1/changes','alice',{
      namespace,policyRevision:a.sync.policy().revision,
      mutation:{operationId:'synthetic-untrusted-metadata-'+index,key:event.key,base:event.revision,value},attachments:JSON.parse(event.attachments),
    });
    assert.equal(response.status,200,await response.clone().text());
  }
  await b.sync.run();
  assert.equal(b.sync.status().error,null);
  assert.deepEqual(await grants(),baseline,'untrusted owner values cannot modify any grant');
  assert.deepEqual(verdicts(),original,'the same real authorization checks reach the same outcomes');
  assert.deepEqual(await localFacts(),before,'only local owner may change workspace and plugin activation');
  assert.equal(b.characters.get(char.character_id).title,'Original character');
  assert.equal(b.approvals.read().rules[0].reason,'Original approval rule');
  assert.equal(b.feed.get(projectId,rule.rule_id).enabled,false);
});
