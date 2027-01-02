import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePrompts } from '@molis-ai/molis-work-app-local-host/testing';
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from '@molis-ai/molis-work-service-agent-host';
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const until = async <T>(read: () => T | Promise<T>): Promise<NonNullable<T>> => {
  for (let i=0;i<200;i++) { const result=await read(); if(result)return result as NonNullable<T>; await new Promise(r=>setTimeout(r,25)); }
  throw new Error('Expected review/run state not reached');
};

// specs/ai-interaction-experience AC-11 (the approval semantics under the package in use): a rejected review's reason reaches the model, and survives a restart.
test('AC-11: packed SDK: rejected review feedback reaches the next model request before a revised proposal and survives restart', {timeout:30_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-review-feedback-')), project=join(root,'project');await mkdir(project);await writeFile(join(project,'a.ts'),'original\n');
  const requests: Array<{ messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    const body=typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array);requests.push(JSON.parse(body));
    const round=requests.length, events:string[]=[];
    const emit=(type:string,value:unknown)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value as object})}\n\n`);
    emit('message_start',{message:{id:'message-'+round,type:'message',role:'assistant',model:'fixture',content:[],stop_reason:null,usage:{input_tokens:20,output_tokens:0}}});
    if(round<=3){
      emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'write-'+round,name:round===1?'read':'write',input:{}}});
      emit('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(round===1?{path:'a.ts'}:{path:'a.ts',text:round===2?'wrong\n':'revised\n'})}});
    }else{
      emit('content_block_start',{index:0,content_block:{type:'text',text:''}});
      emit('content_block_delta',{index:0,delta:{type:'text_delta',text:'The revised proposal was applied after approval.'}});
    }
    emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:round<=3?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:10}});emit('message_stop',{});
    return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
  });
  let queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) });
  const make=()=>createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:'molis.review-feedback.test',appVersion:'1.0.0'},storageRoot:join(root,'sdk'),reviewQueue:queue,
    modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'test'}),resolveCredential:()=> 'test-only'});
  let adapter=await make();
  try{
    const owner={project_id:'board',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'installed',actor_id:'user'},directory={canonical_path:project,realpath_verified:true as const};
    const session=await adapter.createSession({...owner,title:'review feedback'});
    const prompts = homePrompts(root), host = new AgentHost({ prompts, reviews: queue });
    host.register(adapter);
    const handle = await host.start("prologue", { ...owner,directory,session,task:'Change a.ts after host review.', role_id: "writer" }, {
      authorizedDirectories: [project], manifest: { roles: [{ name: "writer", role_id:'writer',execution:'text-edit',prompts:[],host_tools:['read-file','write'] }] },
    });
    const first=await until(async()=>{const review=queue.list('board','pending')[0];const view=await adapter.read(handle.ref);if(!review && ['failed','completed'].includes(view.phase))throw new Error(JSON.stringify({view,requests}));return review;});assert.equal(await readFile(join(project,'a.ts'),'utf8'),'original\n');
    const note='第 1 行不要写 wrong，改为 revised。保留新提案供我批准。反馈标记 REVIEW-FEEDBACK-1。';
    const rejected=await queue.respond({review_id:first.review_id, version: first.reference.version,decision:'reject',actor_id:'user',note});assert.equal(rejected.delivery_error,undefined);assert.equal(rejected.note,note);assert.equal(rejected.status,'rejected');
    const second=await until(()=>queue.list('board','pending').find(row=>row.review_id!==first.review_id));
    assert.equal(await readFile(join(project,'a.ts'),'utf8'),'original\n');assert.equal(second.run?.run_id,first.run?.run_id);
    assert.ok(JSON.stringify(requests[2].messages).includes(note),'real next provider request must contain the complete rejection feedback');
    assert.ok(JSON.stringify(requests[2].messages).includes(first.review_id),'feedback remains tied to its exact original review');
    const guide = prompts.inForce("system:agent-host", "review.revise");
    assert.ok(guide.body.includes("New actions remain subject to Host review"));
    assert.ok(JSON.stringify(requests[2].messages).includes(guide.body));
    assert.equal(prompts.uses(guide.use.key).length, 1);
    assert.equal(second.document.kind,'text-edit');
    if (second.document.kind !== 'text-edit') throw new Error('expected text-edit review');
    assert.equal(second.document.after_text,'revised\n');
    await assert.rejects(queue.respond({review_id:first.review_id, version: first.reference.version,decision:'approve',actor_id:'user'}), { code: "agent.review_already_decided" });
    await queue.respond({review_id:second.review_id, version: second.reference.version,decision:'approve',actor_id:'user'});
    const completed=await until(async()=>{const view=await adapter.read(handle.ref);return view.phase==='completed'?view:null;});
    assert.equal(await readFile(join(project,'a.ts'),'utf8'),'revised\n');assert.equal(requests.length,4);
    // The Host's forwarding is a notice, not the person's words (ai-input-receipts D18); its receipt reached the model (applied, then read: D17).
    const steer=completed.turns.find(turn=>turn.kind==='notice' && (turn.steer?.state==='applied' || turn.steer?.state==='read') && turn.notice==='review-declined' && turn.text==='');assert.ok(steer,'SDK keeps the original durable feedback event: '+JSON.stringify(completed.turns));
    await queue.refresh('board');const before=[queue.receipt(first.review_id),queue.receipt(second.review_id)];
    const originalRequests=queue.list('board');
    await adapter.close();queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) });adapter=await make();const restored=await adapter.readSession(session);await queue.refresh('board');
    assert.deepEqual(queue.list('board'),originalRequests,'the original request timestamps, deadlines and proposal survive restart');
    assert.deepEqual([queue.receipt(first.review_id),queue.receipt(second.review_id)],before);assert.deepEqual(restored.latest_run?.turns,completed.turns);assert.equal(requests.length,4,'restoration cannot send feedback or execute again');
    assert.equal(await readFile(join(project,'a.ts'),'utf8'),'revised\n');
  }finally{await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('AC-11: packed SDK: a refused command carries its reason, naming the command, into the next model request', {timeout:30_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-review-command-')), project=join(root,'project');await mkdir(project);
  const requests: Array<{ messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    const body=typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array);requests.push(JSON.parse(body));
    const round=requests.length, events:string[]=[];
    const emit=(type:string,value:unknown)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value as object})}\n\n`);
    emit('message_start',{message:{id:'message-'+round,type:'message',role:'assistant',model:'fixture',content:[],stop_reason:null,usage:{input_tokens:20,output_tokens:0}}});
    if(round===1){
      emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'command-1',name:'run-command',input:{}}});
      emit('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify({executable:'touch',argv:['ran.txt']})}});
    }else{
      emit('content_block_start',{index:0,content_block:{type:'text',text:''}});
      emit('content_block_delta',{index:0,delta:{type:'text_delta',text:'Understood; the command was not run.'}});
    }
    emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:round===1?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:10}});emit('message_stop',{});
    return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
  });
  const queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) });
  const adapter=await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:'molis.review-command.test',appVersion:'1.0.0'},storageRoot:join(root,'sdk'),reviewQueue:queue,
    modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'test'}),resolveCredential:()=> 'test-only'});
  try{
    const owner={project_id:'board',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'installed',actor_id:'user'},directory={canonical_path:project,realpath_verified:true as const};
    const session=await adapter.createSession({...owner,title:'command feedback'});
    const prompts = homePrompts(root), host = new AgentHost({ prompts, reviews: queue });
    host.register(adapter);
    const handle = await host.start("prologue", { ...owner,directory,session,task:'Touch a file.', role_id: "builder" }, {
      authorizedDirectories: [project], manifest: { roles: [{ name: "builder", role_id:'builder',execution:'operate',prompts:[],host_tools:['read-file','run-command'] }] },
    });
    const asked=await until(async()=>{const review=queue.list('board','pending')[0];const view=await adapter.read(handle.ref);if(!review && ['failed','completed'].includes(view.phase))throw new Error(JSON.stringify({view,requests}));return review;});
    assert.equal(asked.document.kind,'command');
    const note='先别跑这个命令：计划的下一步是向我确认测试范围。反馈标记 COMMAND-FEEDBACK-1。';
    const rejected=await queue.respond({review_id:asked.review_id, version: asked.reference.version,decision:'reject',actor_id:'user',note});
    assert.equal(rejected.delivery_error,undefined);assert.equal(rejected.note,note);
    const completed=await until(async()=>{const view=await adapter.read(handle.ref);return view.phase==='completed'?view:null;});
    const next=JSON.stringify(requests.at(-1)?.messages);
    assert.equal(next.split(note).length - 1, 1, "the reason reaches the model once");
    assert.equal(prompts.uses("system:agent-host/review.revise").length, 1);
    assert.ok(next.includes('touch ran.txt'),'the refused command is named, not just its kind');
    assert.ok(completed.turns.some(turn=>turn.kind==='notice' && turn.notice==='review-declined'),'the refusal reaches the run as the Host\'s notice, not as the person\'s words (ai-input-receipts D18)');
    assert.ok(!JSON.stringify(completed.turns).includes(note),'its wording is the model\'s (134-2); the reason stays on the review\'s receipt');
    await assert.rejects(access(join(project,'ran.txt')),{code:'ENOENT'},'a refused command never runs');
  }finally{await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('AC-11: packed SDK: stop withdraws waiting reviews and never surfaces one asked for after the stop', {timeout:30_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-stop-review-')), project=join(root,'project');await mkdir(project);await writeFile(join(project,'a.ts'),'original\n');
  let requests=0, hold: Promise<void> | null=null, command=false;
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    requests++;
    const body=JSON.parse(typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array));
    const last=body.messages.at(-1), write=Array.isArray(last?.content) && last.content.some((part: { type?: string })=>part.type==='tool_result');
    if(write && hold)await hold;
    const events:string[]=[], emit=(type:string,value:unknown)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value as object})}\n\n`);
    emit('message_start',{message:{id:'message-'+requests,type:'message',role:'assistant',model:'fixture',content:[],stop_reason:null,usage:{input_tokens:20,output_tokens:0}}});
    const [name,input]=command?['run-command',{executable:'touch',argv:['ran.txt']}]:write?['write',{path:'a.ts',text:'changed\n'}]:['read',{path:'a.ts'}];
    emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'call-'+requests,name,input:{}}});
    emit('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(input)}});
    emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:'tool_use',stop_sequence:null},usage:{output_tokens:10}});emit('message_stop',{});
    return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
  });
  const queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) });
  const adapter=await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:'molis.stop-review.test',appVersion:'1.0.0'},storageRoot:join(root,'sdk'),reviewQueue:queue,
    modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'test'}),resolveCredential:()=> 'test-only'});
  try{
    const owner={project_id:'board',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'installed',actor_id:'user'},directory={canonical_path:project,realpath_verified:true};
    const role={role_id:'writer',execution:'text-edit' as const,prompts:[],host_tools:['read-file','write']};
    const session=await adapter.createSession({...owner,title:'stop'});

    const first=await adapter.start({...owner,directory,session,task:'Change a.ts.',role_id:'writer',role});
    const waiting=await until(()=>queue.list('board','pending')[0]);
    await adapter.control(first.ref,{kind:'stop'});
    const stopped=await until(async()=>{const view=await adapter.read(first.ref);return view.phase==='stopped'?view:null;});
    assert.equal(stopped.awaiting_input.length, 0);
    assert.equal("awaiting_review" in stopped ? (stopped as { awaiting_review?: unknown[] }).awaiting_review?.length ?? 0 : 0, 0);
    await queue.refresh('board');
    assert.equal(queue.receipt(waiting.review_id)?.status,'cancelled','the review is withdrawn, not left for a decision');
    await assert.rejects(queue.respond({review_id:waiting.review_id, version: waiting.reference.version,decision:'approve',actor_id:'user'}), { code: "agent.review_already_decided" });
    assert.equal(await readFile(join(project,'a.ts'),'utf8'),'original\n');
    assert.equal(requests,2,'no further model request after the stop');

    let release!: () => void; hold=new Promise<void>(resolve=>{release=resolve;});
    const second=await adapter.start({...owner,directory,session,task:'Change a.ts again.',role_id:'writer',role});
    await until(()=>requests===4);
    await adapter.control(second.ref,{kind:'stop'});
    release();
    const ended=await until(async()=>{const view=await adapter.read(second.ref);return view.phase==='stopped'?view:null;});
    assert.equal(ended.awaiting_input.length, 0);
    assert.equal("awaiting_review" in ended ? (ended as { awaiting_review?: unknown[] }).awaiting_review?.length ?? 0 : 0, 0);
    await queue.refresh('board');
    assert.equal(queue.list('board','pending').length,0,'nothing waits for the person after they stopped');
    assert.equal(await readFile(join(project,'a.ts'),'utf8'),'original\n');

    hold=null;command=true;
    const third=await adapter.start({...owner,directory,session,task:'Touch a file.',role_id:'builder',role:{role_id:'builder',execution:'operate',prompts:[],host_tools:['read-file','run-command']}});
    const asked=await until(()=>queue.list('board','pending').find(row=>row.run?.run_id===third.ref.run_id));
    assert.equal(asked.document.kind,'command');
    await adapter.control(third.ref,{kind:'stop'});
    await until(async()=>(await adapter.read(third.ref)).phase==='stopped');
    await queue.refresh('board');
    assert.equal(queue.receipt(asked.review_id)?.status,'cancelled');
    await assert.rejects(readFile(join(project,'ran.txt'),'utf8'),{code:'ENOENT'},'the command never ran');
  }finally{await adapter.close();await rm(root,{recursive:true,force:true});}
});
