import { syncRefusal } from './fixtures/sync-refusal.js';
import {createStaticPersonalSync as createPersonalSync} from './fixtures/static-personal-sync.js';
import { partitionPluginSyncFixture } from './fixtures/project-plugin-sync.js';
import {noEffect} from './fixtures/coding-sessions.js';
import {createPrologueNodeAdapter,readSavedAgentHistory,savedAgentHistoryView} from '@molis-ai/molis-work-service-agent-host';
import {refreshCodingSavedHistory} from '@molis-ai/molis-work-plugin-coding';
import {cogniaModelResponse} from './fixtures/cognia-model-response.js';
import { syncRoundResponse } from './fixtures/sync-round.js';
import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {StatementSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {CodingSessionStore,createCodingPlugin,codingManifest,codingContentReplicationDefinition,CODING_CONTENT_REPLICA_ID} from '@molis-ai/molis-work-plugin-coding';
import { ensureStorageSpace, personalStorageSpace } from '@molis-ai/molis-work-storage';
import { validateProjectContentReplication } from '@molis-ai/molis-work-module-sync-replication';
import {createSyncConflictState} from '@molis-ai/molis-work-plugin-sdk';
import type {ProjectReplicaRows,SyncEvent} from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

async function fixture(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'coding-owner-sync-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const homes=[join(root,'a'),join(root,'b')],space=personalStorageSpace('https://auth.example.test','work','alice');homes.forEach(home=>ensureStorageSpace(home,space));
 const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},catalog=>catalog.createProject({display_name:'Coding facts',actor_id:'alice'}));
 await withMolisWorkProjectCatalog({homeDirectory:homes[1]},catalog=>catalog.ensureSyncedProject({project_id:project.project_id,display_name:'Coding facts',actor_id:'alice'},()=>{}));
 let active=true;
 const authorize=()=>{if(!active)throw new Error('REVOKED');};
 const owners=homes.map(home=>partitionPluginSyncFixture({home,space,projectId:project.project_id,definition:createCodingPlugin(),collectionId:'sessions',authorize,
   services:{savedHistory:{read:async()=>{throw new Error('NO_LIVE_HISTORY');},validate:readSavedAgentHistory,view:savedAgentHistoryView}}}));
 t.after(()=>owners.forEach(owner=>owner.close()));
 const stores=owners.map(owner=>new CodingSessionStore(owner.client)),replicas=owners.map(owner=>owner.replica);
 const definition=codingContentReplicationDefinition(readSavedAgentHistory);
 const contexts=owners.map(()=>({spaceId:space.spaceId,projectId:project.project_id,title:'Coding facts',authorize,conflictState:createSyncConflictState}));
 const create=async (index:number,id='session')=>(await stores[index]!.create(noEffect,{project_id:project.project_id,session_id:id,title:'Saved session',runtime_id:'source-runtime',at:'2026-10-19T00:00:00Z',goal_id:'unresolved-goal'}));
 const plan=async (index:number,id='session',expected=stores[index]!.planRevision(project.project_id,id),task='Original complete request')=>(await stores[index]!.savePlan(noEffect,project.project_id,id,expected,{revision:expected+1,
  content:{title:'Saved plan',steps:[{title:'Inspect source',acceptance:'Report evidence'}],blockers:'',change_reason:''},
  source:{session_id:id,run_id:'planning-run',task,workspace_path:'/source-only-native-directory'},confirmed:null}));
 const send=(revision=1)=>{const mutation=replicas[0]!.next();assert.ok(mutation);const event={...mutation,revision};replicas[1]!.receive(event);replicas[0]!.acknowledge(mutation.key,mutation.operationId,revision);return event;};
 return {root,homes,space,project,owners,stores,replicas,definition,contexts,create,plan,send,revoke(){active=false;},allow(){active=true;}};
}

test('S-116 PCSYNC-22/23 Coding saved metadata and complete plans travel through their real owner without runtime authority or echo',async t=>{
 const f=await fixture(t),p=f.project.project_id;(await f.create(0));(await f.plan(0));
 (await f.stores[0]!.inputs.write(noEffect,'session',0,{draft:'Complete unsent input',question_drafts:{question:'An unsent answer'}}));
 (await f.stores[0]!.setRuntimeSession(noEffect,p,'session','source-only-sdk-session','2026-10-19T00:01:00Z'));
 (await f.stores[0]!.setState(noEffect,p,'session','running','2026-10-19T00:02:00Z'));
 (await f.stores[0]!.setBackground(noEffect,'session',[{task_id:'source-only-command',summary:'do not dispatch',started_at_ms:10}]));
 const next=f.replicas[0]!.next()!;assert.doesNotMatch(JSON.stringify(next.value),/source-only-native-directory|source-only-sdk-session|source-only-command|do not dispatch/);
 f.send();const copied=f.stores[1]!.get(p,'session'),draft=f.stores[1]!.plan(p,'session')!;
 assert.equal(copied.title,'Saved session');assert.equal(copied.goal_id,'unresolved-goal');assert.equal(copied.state,'idle');assert.equal(copied.runtime_session_id,null);assert.equal(copied.runtime_id,'source-runtime','metadata keeps the declared Runtime instead of selecting an engine');
 assert.equal(f.stores[1]!.backgroundOf('session'),null);assert.equal(f.stores[1]!.stepsOf('session'),null);
 assert.equal(draft.source.task,'Original complete request');assert.equal(draft.source.workspace_path,'');assert.equal(draft.confirmed,null);assert.equal(draft.revision,1);
 assert.deepEqual(f.stores[1]!.inputs.read('session'),{draft:'Complete unsent input',question_drafts:{question:'An unsent answer'},revision:1});
 assert.equal(f.replicas[1]!.next(),null);assert.deepEqual(f.replicas[1]!.conflicts(),[]);
 (await f.stores[0]!.setSteps(noEffect,'session',{mine:1,subtasks:0,unowned:0}));(await f.stores[0]!.setBackground(noEffect,'session',[]));
 (await f.stores[0]!.setState(noEffect,p,'session','done','2026-10-19T00:03:00Z'));
 assert.throws(()=>f.replicas[0]!.next(),{code:'sync_journal.sync_busy',kind:'conflict'},'a terminal SDK transition stays pending until its complete history is captured; private cache polling alone adds no portable body');
});

test('S-116 PCSYNC-12/22 saved input clocks advance monotonically after adoption and accepted runs never clear newer typing',async t=>{
 const f=await fixture(t);(await f.create(0));(await f.stores[0]!.inputs.write(noEffect,'session',0,{draft:'First input'}));f.send();
 (await f.stores[1]!.inputs.write(noEffect,'session',1,{draft:'My concurrent typing'}));(await f.stores[0]!.inputs.write(noEffect,'session',1,{draft:'Other device input',question_drafts:{q:'All answer text'}}));const event=f.send(2);
 f.replicas[1]!.resolve(event.key,'remote',2);assert.deepEqual(f.stores[1]!.inputs.read('session'),{draft:'Other device input',question_drafts:{q:'All answer text'},revision:3});
 // D6 / S-117: local write with a stale premise succeeds LWW, never lowers the high-water mark, and returns previous for undo.
 const next=(await f.stores[1]!.inputs.write(noEffect,'session',2,{draft:'Typing after accepted run'}));
 assert.equal(next.revision,4);assert.deepEqual(next.previous,{draft:'Other device input',question_drafts:{q:'All answer text'},revision:3});
 assert.equal((await f.stores[1]!.inputs.clearIfUnchanged(noEffect,'session',3)),false);assert.equal(f.stores[1]!.inputs.read('session').draft,'Typing after accepted run');
 assert.equal((await f.stores[1]!.inputs.clearIfUnchanged(noEffect,'session',4)),true);assert.deepEqual(f.stores[1]!.inputs.read('session'),{draft:'',question_drafts:{q:'All answer text'},revision:5});
});

test('a long saved session title, plan request, composer and answer keep their full text through sync', async t => {
 const f = await fixture(t), project = f.project.project_id;
 const title = 'renamed  session '.repeat(100) + 'end';
 const task = 'context\n\n'.repeat(12_000) + 'actual request';
 const draft = 'more  draft\n'.repeat(9_000) + 'complete';
 const answer = 'more\r\nanswer '.repeat(9_000) + 'complete';
 await f.create(0);
 await f.stores[0]!.rename(noEffect, project, 'session', title, '2026-10-19T00:01:00Z');
 await f.plan(0, 'session', 0, task);
 await f.stores[0]!.inputs.write(noEffect, 'session', 0, { draft, question_drafts: { question: answer } });
 f.send();
 assert.equal(f.stores[1]!.get(project, 'session').title, title);
 assert.equal(f.stores[1]!.plan(project, 'session')?.source.task, task);
 assert.deepEqual(f.stores[1]!.inputs.read('session'), { draft, question_drafts: { question: answer }, revision: 1 });
});

test('S-116 PCSYNC-23 active or uncertain local execution blocks remote overwrite and explicit adoption, then preserves its local binding',async t=>{
 const f=await fixture(t),p=f.project.project_id;(await f.create(0));(await f.plan(0));f.send();
 (await f.stores[1]!.setRuntimeSession(noEffect,p,'session','target-only-sdk','2026-10-19T00:01:00Z'));(await f.stores[1]!.setState(noEffect,p,'session','running','2026-10-19T00:02:00Z'));
 (await f.stores[0]!.rename(noEffect,p,'session','Remote title','2026-10-19T00:03:00Z'));const event=f.send(2);
 assert.equal(f.stores[1]!.get(p,'session').title,'Saved session');assert.equal(f.replicas[1]!.conflicts()[0]!.waiting,true);
 assert.throws(()=>f.replicas[1]!.resolve(event.key,'remote',event.revision),syncRefusal('sync.dependency_pending'));
 (await f.stores[1]!.setState(noEffect,p,'session','reconcile-required','2026-10-19T00:04:00Z'));f.replicas[1]!.retryWaiting!();assert.equal(f.stores[1]!.get(p,'session').title,'Saved session');
 // No Run was created in this metadata-only fixture; clear its transient execution cache to idle. Real completed SDK history is tested below.
 (await f.stores[1]!.setState(noEffect,p,'session','idle','2026-10-19T00:05:00Z'));f.replicas[1]!.retryWaiting!();
 assert.equal(f.stores[1]!.get(p,'session').title,'Remote title');assert.equal(f.stores[1]!.get(p,'session').runtime_session_id,'target-only-sdk');
 assert.equal(f.stores[1]!.get(p,'session').state,'idle');assert.equal(f.stores[1]!.plan(p,'session')!.revision,2);assert.equal(f.replicas[1]!.next(),null);
});

test('S-116 PCSYNC-12/23 a tombstone cannot bypass execution guards and editor high-water marks survive deletion and recreation',async t=>{
 const f=await fixture(t),p=f.project.project_id;(await f.create(0));(await f.plan(0));const first=f.send();
 (await f.stores[1]!.setState(noEffect,p,'session','paused','2026-10-19T00:01:00Z'));
 const removed:SyncEvent={...first,operationId:'remote-delete',base:1,revision:2,value:null};f.replicas[1]!.receive(removed);
 assert.equal(f.stores[1]!.get(p,'session').state,'paused');assert.throws(()=>f.replicas[1]!.resolve(removed.key,'remote',2),syncRefusal('sync.dependency_pending'));
 (await f.stores[1]!.setState(noEffect,p,'session','done','2026-10-19T00:02:00Z'));f.replicas[1]!.retryWaiting!();assert.equal(f.stores[1]!.list(p).length,0);
 (await f.create(1));assert.equal(f.stores[1]!.planRevision(p,'session'),2);
 const conflict = { code: 'coding.plan_conflict', kind: 'conflict', text_key: 'coding.server.plan-changed-view' };
 await assert.rejects(f.plan(1,'session',0), conflict);
 await assert.rejects(f.plan(1,'session',1), conflict);
 assert.equal((await f.plan(1)).revision,3);assert.equal(f.stores[1]!.planRevision(p,'session'),3);
});

test('S-116 PCSYNC-23 explicit conflict adoption still checks local execution and background commands before clearing rows',async t=>{
 const f=await fixture(t),p=f.project.project_id;(await f.create(0));(await f.plan(0));f.send();
 (await f.stores[1]!.rename(noEffect,p,'session','My pending edit','2026-10-19T00:01:00Z'));(await f.stores[1]!.setState(noEffect,p,'session','waiting-approval','2026-10-19T00:02:00Z'));
 (await f.stores[0]!.rename(noEffect,p,'session','Remote edit','2026-10-19T00:03:00Z'));const event=f.send(2);
 assert.equal(f.replicas[1]!.conflicts()[0]!.waiting,false,'this is an actual edit conflict, not the coordinator waiting shortcut');
 assert.throws(()=>f.replicas[1]!.resolve(event.key,'remote',2),{code:'coding.sync_active'});assert.equal(f.stores[1]!.get(p,'session').title,'My pending edit');
 (await f.stores[1]!.setState(noEffect,p,'session','done','2026-10-19T00:04:00Z'));(await f.stores[1]!.setBackground(noEffect,'session',[{task_id:'still-active',summary:'Keep the real command',started_at_ms:1}]));
 assert.throws(()=>f.replicas[1]!.resolve(event.key,'remote',2),{code:'coding.sync_active'});assert.equal(f.stores[1]!.planRevision(p,'session'),1);
 (await f.stores[1]!.setBackground(noEffect,'session',[]));f.replicas[1]!.resolve(event.key,'remote',2);
 assert.equal(f.stores[1]!.get(p,'session').title,'Remote edit');assert.equal(f.stores[1]!.planRevision(p,'session'),2);assert.deepEqual(f.replicas[1]!.conflicts(),[]);
});

test('S-116 PCSYNC-01/14 malformed Coding owner content cannot create a project, leak native fields or lower local counters',async t=>{
 const f=await fixture(t);(await f.create(0));(await f.plan(0));(await f.stores[0]!.inputs.write(noEffect,'session',0,{draft:'Complete saved input'}));const event={...f.replicas[0]!.next()!,revision:1};
 const previous=process.env.MOLIS_WORK_SYNC_ORIGIN;process.env.MOLIS_WORK_SYNC_ORIGIN='https://sync.example.test';
 t.after(()=>{if(previous===undefined)delete process.env.MOLIS_WORK_SYNC_ORIGIN;else process.env.MOLIS_WORK_SYNC_ORIGIN=previous;});
 const collection=codingManifest.sync!.collections[0]!,selection={plugin_uuid:codingManifest.plugin_uuid,collection_id:collection.id};
 let incoming:unknown=null;
 t.mock.method(globalThis,'fetch',async(input:URL|string)=>{const url=new URL(String(input));
  if(url.pathname==='/v1/round')return syncRoundResponse({spaceId:f.space.spaceId,revision:1,selections:[selection]},(incoming as {revision:number}|null)?.revision??0);
  if(url.pathname==='/v1/policy')return Response.json({spaceId:f.space.spaceId,revision:1,selections:[selection]});
  if(url.pathname==='/v1/quota')return Response.json({limitBytes:100000000,usedBytes:0});
  assert.equal(url.pathname,'/v1/changes');return Response.json({events:[incoming],more:false});
 });
 const check=()=>{},lease={userId:'alice',applicationId:'work',authOrigin:'https://auth.example.test',signal:new AbortController().signal,assertCurrent:check,accessToken:async()=>'synthetic-only'};
 type Unit={facts:Record<string,ProjectReplicaRows>};
 const edits:((unit:Unit)=>void)[]=[
  unit=>{unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_sessions![0]!.runtime_session_id='foreign-native';},
  unit=>{unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_plan_versions!.push({project_id:f.project.project_id,session_id:'session',revision:1});},
  unit=>{unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_plan_drafts![0]!.revision=-1;},
  unit=>{const row=unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_plan_drafts![0]!;const plan=JSON.parse(String(row.draft_json));plan.source.workspace_path='/foreign-directory';row.draft_json=JSON.stringify(plan);},
  unit=>{unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_inputs![0]!.revision=1;},
  unit=>{unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_inputs![0]!.draft=17;},
  unit=>{unit.facts[CODING_CONTENT_REPLICA_ID]!.coding_inputs![0]!.questions_json='{"q":1e400}';},
 ];
 for(const [index,edit] of edits.entries()){const value=structuredClone(event.value) as Unit;edit(value);incoming={...event,value};
  f.replicas[1]!.receive({...event,value,operationId:'malformed-'+index,revision:index+1});assert.equal(f.stores[1]!.list(f.project.project_id).length,0);assert.ok(f.replicas[1]!.conflicts().length,'current owner rejects malformed content');
  const home=join(f.root,'uninitialized-target-'+index);ensureStorageSpace(home,f.space);
  const client=(await createPersonalSync(home,f.space,lease,withMolisWorkProjectCatalog,check))!;
  try{await client.run();assert.notEqual(client.status().error,null);assert.deepEqual(await client.withCatalog({homeDirectory:home},catalog=>catalog.listProjects()),[]);}finally{client.close();}
 }
 assert.throws(()=>validateProjectContentReplication(event.value,[f.definition],{...f.contexts[0]!,spaceId:'foreign'}), { code: "storage.sync_sections_invalid" });
});

test('S-116 PCSYNC-06 late revocation rolls back imported rows and high-water marks together',async t=>{
 const f=await fixture(t),p=f.project.project_id;(await f.create(0));(await f.plan(0));(await f.stores[0]!.inputs.write(noEffect,'session',0,{draft:'Keep this input'}));f.send();const before=f.stores[1]!.plan(p,'session');
 (await f.stores[0]!.rename(noEffect,p,'session','Must roll back','2026-10-19T00:01:00Z'));const event={...f.replicas[0]!.next()!,revision:2};
 // The import runs on the Host's own connection to Coding's library, so the revocation is hooked where a trigger would fire. The session is
 // already there, so the copy updates its row in place (decision 105) and revocation lands right after that write, inside the import's transaction.
 const run=StatementSync.prototype.run;let written=false;
 (StatementSync.prototype as unknown as { run: (...args: unknown[]) => unknown }).run=function(this:StatementSync,...args:unknown[]){const result=Reflect.apply(run,this,args);if(/^\s*(?:INSERT\b[^;]*?\bINTO|UPDATE)\s+"?coding_sessions\b/iu.test(this.sourceSQL)){written=true;f.revoke();}return result;};
 try{assert.throws(()=>f.replicas[1]!.receive(event),/REVOKED/);}finally{StatementSync.prototype.run=run;}
 assert.ok(written,'the session row was written before the revocation was seen');f.allow();
 assert.equal(f.stores[1]!.get(p,'session').title,'Saved session');assert.deepEqual(f.stores[1]!.plan(p,'session'),before);assert.equal(f.stores[1]!.planRevision(p,'session'),1);
 assert.deepEqual(f.stores[1]!.inputs.read('session'),{draft:'Keep this input',question_drafts:{},revision:1});
});

// PCSYNC-22/23: real SDK event ledgers, not fabricated session-view metadata.
test('canonical saved SDK conversations round-trip through the Coding owner with no target execution binding', {timeout:45000},async t=>{
 const f=await fixture(t),p=f.project.project_id,identity={project_id:p,plugin_id:codingManifest.plugin_uuid,install_id:'source-coding',actor_id:'web-user'};
 let calls=0;const modelEndpoint=await loopbackModel(t,async()=>cogniaModelResponse('Actual SDK reply '+(++calls)+' — 完整中文结尾'));
 const adapter=await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,app:{appId:'c1b98244-07c4-4ccb-b3df-d7eeb39157b5',appVersion:'1.0.0'},storageRoot:join(f.root,'sdk'),modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'fixture'}),resolveCredential:()=> 'fixture-only'});
 t.after(()=>adapter.close());const runtime=await adapter.createSession({...identity,role_id:'reader',title:'Portable conversation'});
 (await f.stores[0]!.create(noEffect,{project_id:p,session_id:'conversation',title:'Portable conversation',runtime_id:'prologue',at:'2026-10-19T00:00:00Z'}));
 (await f.stores[0]!.setRuntimeSession(noEffect,p,'conversation',runtime.session_id,'2026-10-19T00:00:00Z'));
 const authorize=()=>{},owner={project_id:p,plugin_id:identity.plugin_id,actor_id:identity.actor_id};let revision=0;
 const role={role_id:'reader',execution:'read-only' as const,prompts:[],host_tools:[]};
 for(const [index,task] of ['Original first request','Follow-up request — 后续问题'].entries()){
  const handle=await adapter.start({...identity,session:runtime,role_id:'reader',role,task}),deadline=Date.now()+15000;
  // Match the production start-round receipt (start-round.ts): acknowledge each accepted SDK run through its owner before observing termination.
  await f.stores[0]!.roundStarted(noEffect,p,'conversation',new Date().toISOString(),null);
  for(;;){const run=await adapter.read(handle.ref);if(['completed','failed','stopped','cancelled'].includes(run.phase)){assert.equal(run.phase,'completed');break;}assert.ok(Date.now()<deadline);await new Promise(resolve=>setTimeout(resolve,5));}
  if(index===0){await f.stores[0]!.setState(noEffect,p,'conversation','done','2026-10-19T00:01:00Z');await refreshCodingSavedHistory(f.owners[0]!.client,(_runtime,id)=>adapter.savedHistory.read(id,owner,authorize),authorize,readSavedAgentHistory);f.send(++revision);assert.equal(f.replicas[0]!.counts().pending,0);}else{(await f.stores[0]!.setState(noEffect,p,'conversation','done','2026-10-19T00:02:00Z'));assert.ok(f.replicas[0]!.counts().pending>0,'a newly completed SDK round protects the project until exported and acknowledged');}
 }
 await refreshCodingSavedHistory(f.owners[0]!.client,(_runtime,id)=>adapter.savedHistory.read(id,owner,authorize),authorize,readSavedAgentHistory);
 assert.equal(calls,2,'exporting saved history must not call the model');
 const event=f.send(++revision),wire=JSON.stringify(event.value);assert.match(wire,/Original first request/);assert.match(wire,/后续问题/);assert.match(wire,/Actual SDK reply 2/);
 const target=f.stores[1]!.get(p,'conversation');assert.equal(target.runtime_session_id,null);assert.equal(target.state,'idle');
 const saved=f.stores[1]!.savedHistory(p,'conversation');assert.equal(saved.length,1);const view=savedAgentHistoryView(saved[0]!);assert.equal(view.runs.length,2);assert.match(JSON.stringify(view),/完整中文结尾/);
 const received=f.replicas[1]!.next();assert.equal(received,null,'archive adoption does not echo or start a new SDK session');
 // An idle branch is already a conversation. Going on in it later replaces that source's snapshot.
 const branch=await adapter.conversation!.fork(runtime),now=()=>new Date().toISOString();
 await f.stores[0]!.branch(noEffect,p,'conversation',{session_id:'fork',runtime_session_id:branch.session_id,at:now()});
 assert.throws(()=>f.replicas[0]!.next(),{code:'sync_journal.sync_busy'},'an inherited round cannot silently disappear before upload');
 const sync=createCodingPlugin().syncProjection!('sessions',{projectId:p,spaceId:f.space.spaceId,authorize,active:{
  database:f.owners[0]!.client,savedHistory:{read:(_runtime,id)=>adapter.savedHistory.read(id,owner,authorize),validate:readSavedAgentHistory,view:savedAgentHistoryView}
 }});
 let latest=event;
 const upload=async()=>{
  assert.deepEqual(await sync.prepareUploads!(),[]);
  latest=f.send(++revision);
  assert.deepEqual(f.replicas[1]!.conflicts(),[]);
  const copy=f.stores[1]!.get(p,'fork');
  assert.equal(copy.runtime_session_id,null);
  assert.equal(copy.state,'idle');
  assert.deepEqual(f.stores[0]!.savedHistory(p,'fork'),[],'no second copy beside the local rounds');
  return f.stores[1]!.savedHistory(p,'fork').flatMap(json=>savedAgentHistoryView(json).runs.map(run=>run.ref.run_id));
 };
 const earlier=view.runs.map(run=>run.ref.run_id);
 assert.deepEqual(await upload(),earlier);
 const next=await adapter.start({...identity,session:branch,role_id:'reader',role,task:'In the branch only'});
 await f.stores[0]!.roundStarted(noEffect,p,'fork',now(),null);
 await untilSetup(async()=> (await adapter.read(next.ref)).phase==='completed'||undefined,'branch finished');
 await f.stores[0]!.setState(noEffect,p,'fork','done',now());
 assert.deepEqual(await upload(),[...earlier,next.ref.run_id]);
 assert.equal(calls,3,'only the new round called the model');
 // The SDK export carries no digest (#161/#181): its reader refuses a broken shape, so a run cut before its one terminal event is the damage.
 const cutTerminal=(json:string)=>{const value=JSON.parse(json) as {runs:Array<{events:unknown[]}>};value.runs.at(-1)!.events.pop();return JSON.stringify(value);};
 assert.throws(()=>readSavedAgentHistory(cutTerminal(saved[0]!)),{code:'agent.history_invalid',text_key:'workbench.prologue.error.history-damaged'});
 await assert.rejects(()=>adapter.savedHistory.read(runtime.session_id,{...owner,project_id:'foreign'},authorize),{code:'agent.history_scope'});
 await assert.rejects(()=>adapter.savedHistory.read(runtime.session_id,owner,()=>{throw new Error('REVOKED');}),/REVOKED/);
 const before=f.owners[1]!.client.all('SELECT archive_json FROM coding_saved_history');
 // Damage the next revision of the latest copy. An older revision could be refused before validation.
 const bad=structuredClone(latest),facts=(bad.value as {facts:Record<string,Record<string,import('@molis-ai/molis-work-contracts/platform/sync-transport').ProjectReplicaRow[]>>}).facts.coding_content!.coding_saved_history!;facts[0]!.archive_json=cutTerminal(String(facts[0]!.archive_json));
 f.replicas[1]!.receive({...bad,operationId:'damaged-history',base:latest.revision,revision:latest.revision+1});assert.deepEqual(f.owners[1]!.client.all('SELECT archive_json FROM coding_saved_history'),before);assert.ok(f.replicas[1]!.conflicts().length);
 assert.equal(calls,3,'validation and target reads remain passive');
});


test('Coding history passes the stored Runtime identity and retains pending history when the provider refuses it', async t => {
 const f=await fixture(t),p=f.project.project_id;await f.create(0);
 await f.stores[0]!.setRuntimeSession(noEffect,p,'session','same-session-id','2026-10-19T00:01:00Z');
 await f.stores[0]!.setState(noEffect,p,'session','done','2026-10-19T00:02:00Z');
 const calls:string[][]=[];
 await assert.rejects(refreshCodingSavedHistory(f.owners[0]!.client,async(runtime,id)=>{calls.push([runtime,id]);throw new Error('UNSUPPORTED_RUNTIME');},()=>{},readSavedAgentHistory),/UNSUPPORTED_RUNTIME/);
 assert.deepEqual(calls,[['source-runtime','same-session-id']]);
 assert.deepEqual(f.stores[0]!.savedHistory(p,'session'),[]);
 assert.ok(f.replicas[0]!.counts().pending>0);
});
