import { testPermissionService } from "../../tests/fixtures/test-permissions.ts";
import {runtimePersonalSync} from '../../tests/fixtures/runtime-personal-sync.ts';
import {codingSessions} from '../../tests/fixtures/coding-sessions.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStorageSpace,personalStorageSpace} from '@molis-ai/molis-work-storage';
import {codingManifest} from '@molis-ai/molis-work-plugin-coding';
import {withMolisWorkProjectCatalog} from '@molis-ai/molis-work-app-desktop';
import {recordProjectEnabledConsentAtHome} from '@molis-ai/molis-work-app-local-host/testing';
import {createPrologueNodeAdapter,savedAgentHistoryView} from '@molis-ai/molis-work-service-agent-host';
import {loopbackModel} from '@molis-ai/molis-work-test-kit';
import {cloudFixture} from './testing.mjs';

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
 const project=await withMolisWorkProjectCatalog({homeDirectory:homes[0]},async catalog=>{
  const p=await catalog.createProject({display_name:'Real Coding content',actor_id:'alice'});catalog.addProjectPlugin({project_id:p.project_id,plugin_id:codingManifest.plugin_uuid,actor_id:'alice'});return p;
 });
 // Coding keeps its sessions in its own library in the project's partition of each Home.
 const source=codingSessions(homes[0],project.project_id);
 // Each session travels as its own item; the first one alone is larger than 1 MiB.
 const taskOf=index=>'COMPLETE-CODING-REQUEST-'.repeat(index?4000:24000),content={title:'A complete saved plan',summary:'Nothing of it is lost.',steps:[{id:'step-1',title:'Inspect source',acceptance:'Keep every saved character'}],given:{step:1,ask:0}};
 for(let index=0;index<16;index++){
  const id='saved-session-'+index,task=taskOf(index);await source.create(noEffect,{project_id:project.project_id,session_id:id,title:'Saved session '+index,runtime_id:'prologue',at:'2026-10-19T00:00:00Z'});
  await source.writePlan(noEffect,project.project_id,id,()=>({content,source:{session_id:id,run_id:'source-planner-'+index,task}}));
  await source.inputs.write(noEffect,id,0,{draft:task,question_drafts:{question:'Full unsent answer '+index}});
 }
 const identity={project_id:project.project_id,plugin_id:codingManifest.plugin_uuid,install_id:'coding-source',actor_id:'web-user'};
 const adapter=await createPrologueNodeAdapter({permissions:testPermissionService(),app:{appId:'io.molis.work',appVersion:'0.0.0'},storageRoot:join(homes[0],'agent-runtime'),modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'fixture'}),resolveCredential:()=> 'fixture-only'});
 t.after(()=>adapter.close());
 const runtime=await adapter.createSession({...identity,workspace:'business',title:'Actual saved SDK conversation'});
 await source.setRuntimeSession(noEffect,project.project_id,'saved-session-0',runtime.session_id,'2026-10-19T00:01:00Z');
 const role={role_id:'reader',workspace:'business',execution:'read-only',prompts:[],host_tools:[]};
 for(const task of ['Original complete request','Follow-up — 后续问题']){
  // As Coding starts a round the person typed: with their own words beside what the model is sent.
  const handle=await adapter.start({...identity,workspace:'business',session:runtime,role_id:'reader',role,task,original_input:{input_id:randomUUID(),text:task,written_by:'person',occurred_at:new Date().toISOString()}}),deadline=Date.now()+15000;
  for(;;){const run=await adapter.read(handle.ref);if(['completed','failed','stopped','cancelled'].includes(run.phase)){assert.equal(run.phase,'completed');break;}assert.ok(Date.now()<deadline);await new Promise(resolve=>setTimeout(resolve,5));}
 }
 await source.setState(noEffect,project.project_id,'saved-session-0','done','2026-10-19T00:02:00Z');
 await adapter.close();
 const check=()=>{},lease={userId:'alice',applicationId:'work',authOrigin:'https://auth.example.test',signal:new AbortController().signal,assertCurrent:check,accessToken:async()=>'alice'};
 await withMolisWorkProjectCatalog({homeDirectory:homes[1]},async catalog=>{await catalog.ensureSyncedProject({project_id:project.project_id,display_name:'Restored project',actor_id:'alice'},check);catalog.addProjectPlugin({project_id:project.project_id,plugin_id:codingManifest.plugin_uuid,actor_id:'alice'});});
 // The person turned Coding on in each Home (batch 113 P3): its vcs:run is agreed as that enable records it, which writing the catalog
 // directly does not, or Coding does not start.
 for(const home of homes)await recordProjectEnabledConsentAtHome(home,project.project_id,[codingManifest.plugin_uuid]);
 const runtimes=await Promise.all(homes.map(home=>runtimePersonalSync(home,space,check,{accessToken:async()=>'alice',authOrigin:'https://auth.example.test'})));t.after(async()=>{try{for(const runtime of runtimes)await runtime.close();}finally{rmSync(root,{recursive:true,force:true});}});const clients=runtimes.map(runtime=>runtime.sync);t.after(()=>clients.forEach(client=>client.close()));
 await Promise.all(clients.map(client=>client.refreshCatalog()));
 const coding=clients[0].status().collections.find(row=>row.selection.plugin_uuid===codingManifest.plugin_uuid&&row.selection.collection_id==='sessions');assert.ok(coding,JSON.stringify(clients[0].status()));assert.equal(clients[0].policy().selections.length,0);
 // A round carries a bounded number of attachment requests and the next one goes on from there.
 const settle=async client=>{for(let round=0;round<12;round++){await client.run();if(client.status().error===null)return;assert.deepEqual(client.status().error.map(problem=>problem.code),['sync.attachment_pending'],'only the bounded round may interrupt healthy content');}};
 await clients[0].save({...clients[0].policy(),selections:[coding.selection]});await settle(clients[0]);await settle(clients[1]);clients.forEach(client=>assert.equal(client.status().error,null));
 const targetProject=await runtimes[1].withCatalog({homeDirectory:homes[1]},catalog=>catalog.listProjects().find(p=>p.project_id===project.project_id));assert.ok(targetProject);
 const target=codingSessions(homes[1],project.project_id);
 assert.equal(target.list(project.project_id).length,16);
 for(let index=0;index<16;index++){
  const id='saved-session-'+index,session=target.get(project.project_id,id),plan=target.plan(project.project_id,id);
  assert.equal(session.title,'Saved session '+index);assert.equal(session.state,'idle');assert.equal(session.runtime_session_id,null);
  assert.equal(target.backgroundOf(project.project_id,id),null);assert.equal(target.stepsOf(project.project_id,id),null);
  assert.deepEqual(plan.content,content);assert.equal(plan.source.task,taskOf(index));assert.deepEqual(Object.keys(plan.source).sort(),['run_id','session_id','task']);assert.equal(plan.confirmed,null);assert.equal(plan.revision,1);
  assert.deepEqual(target.inputs.read(id),{draft:taskOf(index),question_drafts:{question:'Full unsent answer '+index},revision:1});
 }
 const namespace=JSON.stringify([coding.selection.plugin_uuid,coding.selection.collection_id]);
 const saved=await cloud.db.prepare("SELECT value FROM sync_events WHERE namespace=? AND json_extract(json_extract(key,'$[1]'),'$[2]')='saved-session-0' ORDER BY revision DESC LIMIT 1").bind(namespace).first();
 const envelope=JSON.parse(saved.value);assert.equal(envelope.sync_runtime,1);assert.equal(envelope.spaceId,space.spaceId);assert.equal(envelope.projectId,project.project_id);const wire=envelope.value;assert.equal(wire.sync_content,1);assert.ok(wire.size>1024*1024,'complete real owner content, not a synthetic preview, uses R2');
 const objects=(await cloud.bucket.list()).objects;assert.ok(objects.length>0);
 for(const object of objects){const bytes=Buffer.from(await(await cloud.bucket.get(object.key)).arrayBuffer());assert.doesNotMatch(bytes.toString('utf8'),/source-only-native-directory|source-only-sdk-session|source-only-command|never dispatch/);}
 const before=(await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n;await clients[0].run();await clients[1].run();assert.equal((await cloud.db.prepare('SELECT COUNT(*) AS n FROM sync_events').first()).n,before);
 await source.rename(noEffect,project.project_id,'saved-session-0','A later saved title','2026-10-19T00:03:00Z');await clients[0].run();await clients[1].run();clients.forEach(client=>assert.equal(client.status().error,null));
 assert.equal(target.get(project.project_id,'saved-session-0').title,'A later saved title');assert.equal(target.plan(project.project_id,'saved-session-0').source.task,taskOf(0));assert.equal(target.plan(project.project_id,'saved-session-0').revision,2);
 assert.deepEqual(target.inputs.read('saved-session-0'),{draft:taskOf(0),question_drafts:{question:'Full unsent answer 0'},revision:2});
 assert.equal(source.get(project.project_id,'saved-session-0').runtime_session_id,runtime.session_id);
 const history=target.savedHistory(project.project_id,'saved-session-0');assert.equal(history.length,1);const view=savedAgentHistoryView(history[0]);assert.equal(view.runs.length,2);assert.deepEqual(view.runs.map(run=>[run.requested,run.turns[0].kind,run.turns[0].text]),[[true,'user','Original complete request'],[true,'user','Follow-up — 后续问题']]);assert.match(JSON.stringify(view),/后续问题/);assert.match(JSON.stringify(view),/完整原始答复/);assert.equal(modelCalls,2,'receiver and preparation read saved events without any model execution');
});

function modelResponse(text){
 const events=[],emit=(type,value)=>events.push('event: '+type+'\ndata: '+JSON.stringify({type,...value})+'\n\n');
 emit('message_start',{message:{id:'saved',type:'message',role:'assistant',model:'fixture',content:[],stop_reason:null,usage:{input_tokens:10,output_tokens:0}}});
 emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text}});emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:10}});emit('message_stop',{});
 return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
}

const noEffect=async()=>{};
