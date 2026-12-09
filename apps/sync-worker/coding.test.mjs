import {runtimePersonalSync} from '../../tests/fixtures/runtime-personal-sync.ts';
import {codingSessions} from '../../tests/fixtures/coding-sessions.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {codingManifest} from '@molis-ai/molis-work-plugin-coding';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {createPrologueNodeAdapter,savedAgentHistoryView} from '@molis-ai/molis-work-service-agent-host';
import {loopbackModel} from '@molis-ai/molis-work-test-kit';
import {cloudFixture} from './testing.mjs';
import {exerciseOwnerChoices, runOwners} from './fixtures/owner-conflict.mjs';

test('S-116 PCSYNC-15/22/23 actual Coding sessions and complete saved plans cross Host/Rust/D1/R2 without native authority or echo',async t=>{
 const cloud=await cloudFixture(t),root=mkdtempSync(join(tmpdir(),'coding-owner-cloud-'));
 const env={MOLIS_WORK_SYNC_ORIGIN:'https://sync.example.test',MOLIS_WORK_SYNC_LOCAL:undefined,MOLIS_WORK_SECRET_BACKEND:'file',MOLIS_WORK_ENCRYPTION_KEY:''};
 const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
 for(const [key,value] of Object.entries(env))if(value===undefined)delete process.env[key];else process.env[key]=value;
 t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;});
 let modelCalls=0;
 // The runtime reaches the model through its own transport, so the fake model listens on 127.0.0.1; only sync traffic goes through the cloud fixture.
 const modelEndpoint=await loopbackModel(t,()=>modelResponse('Real SDK saved reply '+(++modelCalls)+' — 完整原始答复'));
 t.mock.method(globalThis,'fetch',(url,options)=>cloud.transport(url,options));
 const space=personalStorageSpace('https://auth.example.test','work','alice'),homes=['a','b'].map(id=>join(root,id));homes.forEach(home=>ensureStorageSpace(home,space));
 const [project,draftProject]=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async catalog=>{
  const projects=[];
  for(const display_name of ['Real Coding history','Independent saved drafts']){
   const row=await catalog.createProject({display_name,actor_id:'alice'});
   catalog.addProjectPlugin({project_id:row.project_id,plugin_id:'coding',actor_id:'alice'});
   projects.push(row);
  }
  return projects;
 });
 // Coding keeps its sessions in its own library in the project's partition of each Home.
 const source=codingSessions(homes[0],project.project_id);
 const task='COMPLETE-CODING-REQUEST-'.repeat(4000),content={title:'A complete saved plan',steps:[{title:'Inspect source',acceptance:'Keep every saved character'}],blockers:'',change_reason:''};
 for(let index=0;index<16;index++){
  const id='saved-session-'+index;await source.create(noEffect,{project_id:project.project_id,session_id:id,title:'Saved session '+index,runtime_id:'prologue',at:'2026-10-19T00:00:00Z'});
  await source.savePlan(noEffect,project.project_id,id,0,{revision:1,content,source:{session_id:id,run_id:'source-planner-'+index,task,workspace_path:'/source-only-native-directory'},confirmed:null});
  await source.inputs.write(noEffect,id,0,{draft:task,question_drafts:{question:'Full unsent answer '+index}});
 }
 // The editable project has no native execution. A reconciliation in the SDK-history
 // project correctly blocks that aggregate's remote application, never a sibling's draft.
 const draftSource=codingSessions(homes[0],draftProject.project_id),sessionId='draft-session';
 await draftSource.create(noEffect,{project_id:draftProject.project_id,session_id:sessionId,title:'Initial draft session',runtime_id:'prologue',at:'2026-10-19T00:00:00Z'});
 await draftSource.savePlan(noEffect,draftProject.project_id,sessionId,0,{revision:1,content,source:{session_id:sessionId,run_id:'draft-plan',task:'Draft task',workspace_path:''},confirmed:null});
 await draftSource.inputs.write(noEffect,sessionId,0,{draft:'Original unsent draft',question_drafts:{question:'Original answer'}});
 const identity={project_id:project.project_id,plugin_id:codingManifest.plugin_uuid,install_id:'coding-source',actor_id:'web-user'};
 const adapter=await createPrologueNodeAdapter({app:{appId:'io.molis.work',appVersion:'0.0.0'},storageRoot:join(homes[0],'agent-runtime'),modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'fixture'}),resolveCredential:()=> 'fixture-only'});
 t.after(()=>adapter.close());
 const runtime=await adapter.createSession({...identity,workspace:'business',title:'Actual saved SDK conversation'});
 await source.setRuntimeSession(noEffect,project.project_id,'saved-session-0',runtime.session_id,'2026-10-19T00:01:00Z');
 const role={role_id:'reader',workspace:'business',execution:'read-only',prompts:[],host_tools:[]};
 for(const task of ['Original complete request','Follow-up — 后续问题']){
  const handle=await adapter.start({...identity,workspace:'business',session:runtime,role_id:'reader',role,task}),deadline=Date.now()+15000;
  for(;;){const run=await adapter.read(handle.ref);if(['completed','failed','stopped','cancelled'].includes(run.phase)){assert.equal(run.phase,'completed');break;}assert.ok(Date.now()<deadline);await new Promise(resolve=>setTimeout(resolve,5));}
 }
 await source.setState(noEffect,project.project_id,'saved-session-0','done','2026-10-19T00:02:00Z');
 await adapter.close();
 const check=()=>{},lease={userId:'alice',applicationId:'work',authOrigin:'https://auth.example.test',signal:new AbortController().signal,assertCurrent:check,accessToken:async()=>'alice'};
 await withMolisWorkProjectCatalog({homeDirectory:homes[1]},async catalog=>{
  for(const row of [project,draftProject]){
   await catalog.ensureSyncedProject({project_id:row.project_id,display_name:row.display_name,actor_id:'alice'},check);
   catalog.addProjectPlugin({project_id:row.project_id,plugin_id:'coding',actor_id:'alice'});
  }
 });
 const runtimes=await Promise.all(homes.map(home=>runtimePersonalSync(home,space,check,{accessToken:async()=>'alice',authOrigin:'https://auth.example.test'})));t.after(async()=>{try{for(const runtime of runtimes)await runtime.close();}finally{rmSync(root,{recursive:true,force:true});}});const clients=runtimes.map(runtime=>runtime.sync);t.after(()=>clients.forEach(client=>client.close()));
 await Promise.all(clients.map(client=>client.refreshCatalog()));
 const coding=clients[0].status().collections.find(row=>row.selection.plugin_id===codingManifest.plugin_uuid&&row.selection.collection_id==='sessions');assert.ok(coding,JSON.stringify(clients[0].status()));assert.equal(clients[0].policy().selections.length,0);
 await clients[0].save({...clients[0].policy(),selections:[coding.selection]});await clients[0].run();await clients[1].run();clients.forEach(client=>assert.equal(client.status().error,null));
 const targetProject=await runtimes[1].withCatalog({homeDirectory:homes[1]},catalog=>catalog.listProjects().find(p=>p.project_id===project.project_id));assert.ok(targetProject);
 const target=codingSessions(homes[1],project.project_id);
 assert.equal(target.list(project.project_id).length,16);
 for(let index=0;index<16;index++){
  const id='saved-session-'+index,session=target.get(project.project_id,id),plan=target.plan(project.project_id,id);
  assert.equal(session.title,'Saved session '+index);assert.equal(session.state,'idle');assert.equal(session.runtime_session_id,null);
  assert.equal(target.backgroundOf(project.project_id,id),null);assert.equal(target.stepsOf(project.project_id,id),null);
  assert.deepEqual(plan.content,content);assert.equal(plan.source.task,task);assert.equal(plan.source.workspace_path,'');assert.equal(plan.confirmed,null);assert.equal(plan.revision,1);
  assert.deepEqual(target.inputs.read(id),{draft:task,question_drafts:{question:'Full unsent answer '+index},revision:1});
 }
 const namespace=JSON.stringify([coding.selection.plugin_id,coding.selection.publisher_id,coding.selection.publisher_signature,coding.selection.collection_id,coding.selection.schema_version]);
 const saved=await cloud.db.prepare("SELECT value FROM sync_events WHERE namespace=? AND json_extract(key,'$[0]')=? ORDER BY revision DESC LIMIT 1").bind(namespace,project.project_id).first();
 const envelope=JSON.parse(saved.value);assert.equal(envelope.sync_runtime,1);assert.equal(envelope.spaceId,space.spaceId);assert.equal(envelope.projectId,project.project_id);const wire=envelope.value;assert.equal(wire.sync_content,1);assert.ok(wire.size>1024*1024,'complete real owner content, not a synthetic preview, uses R2');
 const objects=(await cloud.bucket.list()).objects;assert.ok(objects.length>0);
 for(const object of objects){const bytes=Buffer.from(await(await cloud.bucket.get(object.key)).arrayBuffer());assert.doesNotMatch(bytes.toString('utf8'),/source-only-native-directory|source-only-sdk-session|source-only-command|never dispatch/);}
 const before=(await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;await clients[0].run();await clients[1].run();assert.equal((await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n,before);
 await source.rename(noEffect,project.project_id,'saved-session-0','A later saved title','2026-10-19T00:03:00Z');await clients[0].run();await clients[1].run();clients.forEach(client=>assert.equal(client.status().error,null));
 assert.equal(target.get(project.project_id,'saved-session-0').title,'A later saved title');assert.equal(target.plan(project.project_id,'saved-session-0').source.task,task);assert.equal(target.plan(project.project_id,'saved-session-0').revision,2);
 assert.deepEqual(target.inputs.read('saved-session-0'),{draft:task,question_drafts:{question:'Full unsent answer 0'},revision:2});
 const draftTarget=codingSessions(homes[1],draftProject.project_id),owners=[draftSource,draftTarget],draftProjectId=draftProject.project_id;
 assert.equal(draftTarget.get(draftProjectId,sessionId).title,'Initial draft session');
 assert.equal(draftTarget.inputs.read(sessionId).draft,'Original unsent draft');
 let tick=3;
 const date=()=>new Date(Date.UTC(2026,9,19,0,++tick)).toISOString();
 await draftTarget.inputs.write(noEffect,sessionId,draftTarget.inputs.read(sessionId).revision,{draft:'B unsent draft',question_drafts:{question:'B exact unsent answer'}});
 await runOwners(clients[1],clients[0]);
 assert.equal(draftSource.inputs.read(sessionId).draft,'B unsent draft');
 assert.equal(draftSource.inputs.read(sessionId).question_drafts.question,'B exact unsent answer');
 await exerciseOwnerChoices(clients,'sessions',{
  read:index=>owners[index].get(draftProjectId,sessionId).title,
  edit:(index,title)=>owners[index].rename(noEffect,draftProjectId,sessionId,title,date()),
  values:{returned:'B renamed saved session',remote:'A offline name',local:'B offline name',secondRemote:'Second A offline name',secondLocal:'Second B offline name'},
 });
 await draftTarget.archive(noEffect,draftProjectId,sessionId,date());
 await runOwners(clients[1],clients[0],clients[1]);
 for(const side of owners){
  const saved=side.get(draftProjectId,sessionId);
  assert.equal(saved.archived,true);
  assert.equal(saved.runtime_session_id,null);
  assert.equal(side.inputs.read(sessionId).draft,'B unsent draft');
  assert.deepEqual(side.plan(draftProjectId,sessionId).content,content);
 }
 assert.equal(source.get(project.project_id,'saved-session-0').runtime_session_id,runtime.session_id);
 const history=target.savedHistory(project.project_id,'saved-session-0');assert.equal(history.length,1);const view=savedAgentHistoryView(history[0]);assert.equal(view.runs.length,2);assert.match(JSON.stringify(view),/后续问题/);assert.match(JSON.stringify(view),/完整原始答复/);assert.equal(modelCalls,2,'receiver and preparation read saved events without any model execution');
});

function modelResponse(text){
 const events=[],emit=(type,value)=>events.push('event: '+type+'\ndata: '+JSON.stringify({type,...value})+'\n\n');
 emit('message_start',{message:{id:'saved',type:'message',role:'assistant',model:'fixture',content:[],stop_reason:null,usage:{input_tokens:10,output_tokens:0}}});
 emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text}});emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:10}});emit('message_stop',{});
 return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
}

const noEffect=async()=>{};
