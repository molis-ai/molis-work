import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {createProjectsSchema,ProjectsModule,projectReplicationOwner,projectPluginRequirements,installProjectReplicationJournal} from '@molis-ai/molis-work-module-projects';
import {createSqliteReplica,initializeReplica,replicaMarkSql,replicaSchemaSql} from '@molis-ai/molis-work-sync-journal';
import {openTestSqlite} from '@molis-ai/molis-work-test-kit/sqlite';
import {PAGES_PLUGIN_ID} from '@molis-ai/molis-work-plugin-pages';

const otherPackage = '11111111-1111-4111-8111-111111111111';
const bothPlugins = [otherPackage, PAGES_PLUGIN_ID];

function teamCatalog(t:TestContext,member:string,spaceId='team-space'){
  const db=openTestSqlite(':memory:');t.after(()=>db.close());
  createProjectsSchema(db);db.exec(replicaSchemaSql());initializeReplica(db);installProjectReplicationJournal(db,replicaMarkSql,true);
  const at='2026-12-11T00:00:00.000Z';
  const projects=new ProjectsModule({db,spaceId,spaceKind:'team',projects_directory:`/private/${member}/projects`,outputs_directory:`/private/${member}/outputs`,
    plugins:{has:id=>id===PAGES_PLUGIN_ID||member==='owner'&&id===otherPackage,companions:()=>[]},now:()=>at});
  const row=projects.lifecycle.prepareRecord({project_id:'shared',display_name:'Project',data_class:'user'});
  projects.lifecycle.register(row,member==='owner'?'project.created':'project.sync_prepared',member);
  let active=true;
  const authorize=()=>{if(!active)throw new Error('TEAM_SCOPE_REVOKED');};
  const owner=projectReplicationOwner(db,{spaceId,team:true,excludedProjectIds:['personal'],authorize});
  return {db,owner,replica:createSqliteReplica(db,owner),projects,closeScope:()=>{active=false;},openScope:()=>{active=true;}};
}

test('T2-01 the team catalog carries V4 membership, preserves a local pause, and never installs an unavailable package',t=>{
  const owner=teamCatalog(t,'owner'),member=teamCatalog(t,'member');
  let revision=0;
  const sync=()=>{
    const edit=owner.replica.next()!;
    const event={...edit,revision:++revision};
    member.replica.receive(event);
    owner.replica.acknowledge(edit.key,edit.operationId,revision);
    assert.equal(member.replica.next(),null,'received V4 membership is not re-uploaded');
    return event;
  };
  sync();
  const original=member.projects.query.projectPluginMembershipWithRevision('shared');
  owner.projects.commands.addProjectPlugin({project_id:'shared',plugin_id:PAGES_PLUGIN_ID,actor_id:'owner'});
  owner.projects.commands.addProjectPlugin({project_id:'shared',plugin_id:otherPackage,actor_id:'owner'});
  const added=sync();
  assert.deepEqual(member.projects.query.listProjectPlugins('shared'),bothPlugins);
  assert.notEqual(member.projects.query.projectPluginMembershipWithRevision('shared').revision,original.revision);
  assert.deepEqual(projectPluginRequirements(member.db,'shared',id=>id===PAGES_PLUGIN_ID),[
    {plugin_id:otherPackage,installed:false,active:false},{plugin_id:PAGES_PLUGIN_ID,installed:true,active:true},
  ]);
  assert.doesNotMatch(JSON.stringify(added.value),/\/private\/|disabled_at|actor_id|permissions/);
  member.projects.commands.setPartitionPluginDisabled('shared',PAGES_PLUGIN_ID,'member',true);
  assert.deepEqual(member.owner.readTeamMembership('shared'),bothPlugins);
  owner.projects.commands.renameProject('shared','Renamed','owner');
  sync();
  assert.deepEqual(member.projects.query.disabledPartitionPlugins('shared'),[PAGES_PLUGIN_ID],'a newer catalog head keeps the member’s pause');
  owner.projects.commands.removeProjectPlugin({project_id:'shared',plugin_id:PAGES_PLUGIN_ID,actor_id:'owner'});
  sync();
  assert.deepEqual(member.projects.query.listProjectPlugins('shared'),[otherPackage]);
  owner.projects.commands.addProjectPlugin({project_id:'shared',plugin_id:PAGES_PLUGIN_ID,actor_id:'owner'});
  sync();
  assert.deepEqual(member.projects.query.listProjectPlugins('shared'),bothPlugins);
  assert.equal(member.replica.counts().conflicts,0);
});

test('C-09 C-11 a foreign or withdrawn team cannot update V4 membership',t=>{
  const member=teamCatalog(t,'member');
  const current=member.owner.read('shared')!;
  for (const plugins of [['pages'],[PAGES_PLUGIN_ID.toUpperCase()],[PAGES_PLUGIN_ID,PAGES_PLUGIN_ID],[...bothPlugins].reverse()]) {
    assert.throws(()=>member.owner.apply('shared',{...current,plugins}),{code:'catalog.sync_project_invalid'});
  }
  assert.throws(()=>member.owner.apply('shared',{...current,spaceId:'other-team',plugins:[PAGES_PLUGIN_ID]}),{code:'catalog.sync_project_invalid'});
  assert.throws(()=>member.replica.receive({key:'shared',operationId:'other:1',base:0,revision:1,
    value:{...current,spaceId:'other-team',plugins:[PAGES_PLUGIN_ID]}}),{code:'catalog.sync_project_invalid'});
  assert.deepEqual(member.replica.conflicts(),[]);
  assert.deepEqual(member.projects.query.listProjectPlugins('shared'),[]);
  const before=member.replica.cursor();
  member.closeScope();
  assert.throws(()=>member.replica.receive({key:'shared',operationId:'owner:1',base:0,revision:1,value:{...current,plugins:[PAGES_PLUGIN_ID]}}),/TEAM_SCOPE_REVOKED/);
  assert.deepEqual(member.projects.query.listProjectPlugins('shared'),[]);
  assert.throws(()=>member.replica.cursor(),/TEAM_SCOPE_REVOKED/);
  member.openScope();
  assert.equal(member.replica.cursor(),before);
});
