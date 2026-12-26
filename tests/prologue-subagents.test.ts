import { offeredChild, declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, sessionSubagentExecution } from "@molis-ai/molis-work-service-agent-host";
import { compactionAnswer } from "./fixtures/compaction.js";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { DatabaseSync } from "node:sqlite";

/** How many SQLite statements `work` runs: the SDK keeps its session and run ledgers in SQLite. */
async function sqliteStatements(work: () => Promise<unknown>): Promise<number> {
  const probe = new DatabaseSync(":memory:"), proto = Object.getPrototypeOf(probe.prepare("select 1"));
  probe.close();
  let count = 0;
  const methods = ["all", "get", "iterate", "run"] as const, originals = methods.map(name => proto[name]);
  methods.forEach((name, index) => { proto[name] = function (this: unknown, ...args: unknown[]) { count++; return originals[index].apply(this, args); }; });
  try { await work(); } finally { methods.forEach((name, index) => { proto[name] = originals[index]; }); }
  return count;
}

const response = (text: string, tool?: {name:string; input:unknown}) => {
  const events: string[] = [], emit=(type:string,value:any)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value})}\n\n`);
  emit('message_start',{message:{id:'fixture',type:'message',role:'assistant',model:'fixture',content:[],usage:{input_tokens:30,output_tokens:0}}});
  if(tool) emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'call-'+Math.random(),name:tool.name,input:tool.input}});
  else {emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text}});}
  emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn'},usage:{output_tokens:8}});emit('message_stop',{});
  return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
};

test('packed SDK child dispatch uses Host review, frozen roles, actual reads and durable results without replay', {timeout:40_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-subagents-'));await writeFile(join(root,'sample.txt'),'ACTUAL CHILD FILE');
  let calls=0, parentCalls=0, childCalls=0;const requests:any[]=[];
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    calls++;const body=JSON.parse(typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array));requests.push(body);
    const messages=JSON.stringify(body.messages);
    if(body.messages.some((message:any)=>message.role==='user' && (typeof message.content==='string'?message.content.startsWith('READ_CHILD_SAMPLE'):Array.isArray(message.content)&&message.content.some((block:any)=>block.type==='text'&&block.text.startsWith('READ_CHILD_SAMPLE'))))){
      childCalls++;
      if(childCalls===1)return response('',{name:'read',input:{path:'sample.txt'}});
      assert.ok(messages.includes('ACTUAL CHILD FILE'));
      return response('Child evidence: ACTUAL CHILD FILE\n'+'detail '.repeat(400)+'REPORT_END');
    }
    parentCalls++;
    if(parentCalls===1){
      const catalog=JSON.stringify(body.system);const character=catalog.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0];assert.ok(character,catalog);
      return response('',{name:'dispatch-subagent',input:{instruction:'READ_CHILD_SAMPLE: read sample.txt and report exact contents; no writes.',tools:['read','search'] /* a parent may leave out optional tools; the child must still start */,character,idempotencyKey:'read-child',maxTurns:3}});
    }
    assert.ok(messages.includes('ACTUAL CHILD FILE'),messages);
    if(parentCalls===2 || parentCalls===3){
      const child=messages.match(/sub-[a-z0-9-]+/)?.[0];assert.ok(child);
      return response('',{name:'await-subagents',input:{refs:[child],mode:'all',timeoutMs:0,reportOffset:parentCalls===2?0:2000}});
    }
    assert.ok(messages.includes('REPORT_END'),'parent must read the terminal result beyond the bounded summary');
    return response('Parent received child report; acceptance pending.');
  });
  let queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });
  const released: string[] = [], release = queue.releaseRun.bind(queue);
  queue.releaseRun = runId => { released.push(runId); release(runId); };
  const make=()=>createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:'98181599-4bed-4249-83a5-9f3ac7b4f734',appVersion:'1.0.0'},storageRoot:join(root,'runtime'),reviewQueue:queue,
    modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'fixture'}),resolveCredential:()=> 'test-only'});
  let adapter=await make();
  try{
    const host=new AgentHost({ prompts: declaredPrompts, reviews:queue});host.register(adapter);
    const owner={project_id:'b',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'i',actor_id:'user'},directory={canonical_path:root,realpath_verified:true};
    const session=await adapter.createSession({...owner,title:'Parent'});
    const handle=await host.start('prologue',{...owner,session,directory,role_id: "builder",task:'Delegate one read-only inspection.'},
      {manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root]});
    // Nothing here is reviewed: dispatching is a read (upstream #168) and the child only reads.
    const deadline=Date.now()+20_000;let view:AgentRunView;
    for(;;){
      view=await adapter.read(handle.ref);
      if(['completed','failed','cancelled'].includes(view.phase))break;
      if(Date.now()>deadline)throw new Error('Timed out: '+JSON.stringify({view,requests,reviews:queue.list('b')}));
      for(const review of queue.list('b','pending')){
        // A read-only child's dispatch opens no review (upstream #168: orchestration tools are reads), and it only reads.
        throw new Error('a read-only delegation raised a review: '+JSON.stringify(review));
      }
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(view.phase,'completed',view.stop_reason);assert.equal(childCalls,2);
    const before=await adapter.subagents!.list(handle.ref);assert.equal(before.length,1);assert.equal(before[0].state,'completed');
    assert.ok(released.includes(before[0].child_run!.run_id), "what the finished child was allowed is let go of");assert.match(before[0].result!,/ACTUAL CHILD FILE/);
    assert.match(before[0].task,/READ_CHILD_SAMPLE/);assert.ok(before[0].activity?.some(item=>item.name==='read'&&item.state==='completed'));
    assert.match(before[0].result!,/REPORT_END$/);assert.equal(parentCalls,4);assert.equal(before[0].usage?.tokens.input,60);
    assert.ok(before[0].host_tools?.includes('read-file'));assert.equal(before[0].host_tools?.includes('write'),false);
    // 105-2 ①: a settled child's ledger is final, so listing it again reopens nothing in the SDK store and says the same.
    let again: unknown;
    assert.equal(await sqliteStatements(async () => { again = await adapter.subagents!.list(handle.ref); }), 0);
    assert.deepEqual(again, before);
    // A caller that changes the list it got does not change the next one.
    const [changed] = again as typeof before;
    changed!.activity!.length = 0; changed!.usage!.tokens.input = 0;
    assert.deepEqual(await adapter.subagents!.list(handle.ref), before);
    const foreign=await adapter.createSession({...owner,title:'Other'});
    await assert.rejects(adapter.subagents!.list({...handle.ref,session_id:foreign.session_id}),{ code: "agent.run_unknown", text_key: "common.error.invalid" });
    // MR19-05: empty historical runs require no read, and a different session cannot borrow this parent's children.
    const emptyHistory = Array.from({ length: 100 }, (_, n) => ({ ...handle.ref, run_id: `unused-${n}` }));
    const parentReads = t.mock.method(adapter, "read");
    assert.deepEqual(await adapter.subagents!.listForRuns!([...emptyHistory, handle.ref, { ...handle.ref, session_id: foreign.session_id }]), before);
    assert.deepEqual(parentReads.mock.calls.map(call => call.arguments[0]), [handle.ref]);
    parentReads.mock.restore();
    assert.deepEqual(await adapter.subagents!.listForRuns!([{ ...handle.ref, session_id: foreign.session_id }]), []);
    await assert.rejects(adapter.subagents!.command!(handle.ref,'foreign',{kind:'stop',request_id:'stop-foreign',child_run:{session_id:'foreign',run_id:'foreign'}},{actor_id:'user',execution:{}}),{code:'agent.collaboration_unknown'});
    const forbidden=structuredClone(codingAgentManifest);Object.assign(forbidden.subagents!.roles[0]!,{execution:'read-only',host_tools:['read-file','write']});
    await assert.rejects(host.start('prologue',{...owner,session,directory,role_id: "builder",task:'must not start'},
      {manifest:forbidden,prompts:codingPrompts,authorizedDirectories:[root]}),
      { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.child-tools" });
    const callCount=calls;await adapter.close();queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });adapter=await make();
    assert.deepEqual(await adapter.subagents!.list(handle.ref),before);assert.equal(calls,callCount,'restart never redispatches child');
    assert.equal((await adapter.readSession(session)).recovery,undefined);
  }finally{await adapter.close();await rm(root,{recursive:true,force:true});}
});

// No 'rejected' case: dispatching opens no review to reject (upstream #168: orchestration tools are reads).
for (const outcome of ['cancelled','failed','refused','cancel-before-send','unknown-role','admission-denied'] as const) test(`packed SDK child ${outcome}: no success substitution or uncontrolled provider continuation`,{timeout:30_000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-child-control-'));let parentCalls=0,childCalls=0;let refused=false, afterRefusal='';const childEntered=Promise.withResolvers<void>();
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    const body=JSON.parse(typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array));
    const child=body.messages.some((message:any)=>message.role==='user'&&(typeof message.content==='string'?message.content.startsWith('CONTROL_CHILD'):Array.isArray(message.content)&&message.content.some((block:any)=>block.type==='text'&&block.text.startsWith('CONTROL_CHILD'))));
    if(child){childCalls++;childEntered.resolve();if(outcome==='failed')return new Response(JSON.stringify({type:'error',error:{type:'invalid_request_error',message:'deliberate child provider failure'}}),{status:400,headers:{'content-type':'application/json'}}); // a final refusal: a 5xx would be retried by the SDK's own bounded policy
      return new Promise<Response>((_resolve,reject)=>{const abort=()=>reject(new DOMException('Stopped','AbortError'));if(init.signal?.aborted)abort();else init.signal?.addEventListener('abort',abort,{once:true});});}
    parentCalls++;
    if(parentCalls===1){let character=JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0];assert.ok(character);
      if(outcome==='unknown-role')character=JSON.stringify(body.system).match(/molis-role-[a-z0-9-]+/)?.[0]+'@8';
      return response('',{name:'dispatch-subagent',input:{instruction:'CONTROL_CHILD inspect only',tools:['read','search','context-remaining'],character,idempotencyKey:'child-control',maxTurns:2}});}
    afterRefusal = JSON.stringify(body.messages);
    return response('Observed child outcome, no acceptance claim.');
  });
  const queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });const adapter=await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:'d4068db1-11f9-4368-b4e4-e15ed63ac01c'+outcome,appVersion:'1.0.0'},storageRoot:join(root,'runtime'),reviewQueue:queue,
    modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'fixture'}),resolveCredential:()=> 'fixture'});
  const release = Promise.withResolvers<void>();
  try{
    const uses: string[] = [];
    let atFence = false;
    const host=new AgentHost({reviews:queue, prompts:{ ...declaredPrompts, recordUse: use => uses.push(use.key) }});host.register(adapter);const owner={project_id:'b',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'i',actor_id:'user'},directory={canonical_path:root,realpath_verified:true};
    const session=await adapter.createSession({...owner,title:'Parent'});
    const handle=await host.start('prologue',{...owner,session,directory,role_id: "builder",task:'Inspect through a child.'},{
      manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root],
      beforeDispatch: async () => {
        if (outcome === 'admission-denied' && parentCalls === 1 && !refused) {
          refused = true;
          return () => { throw Object.assign(new Error("拒绝派发 /private/operator-file"), { code: "PRIVATE_REASON" }); };
        }
        if (adapter.activeRunCount() < 2) return;
        if (outcome === 'cancel-before-send') { atFence = true; await release.promise; }
        return () => { if (outcome === 'refused') throw new Error('revoked before child dispatch'); };
      },
    });
    const deadline=Date.now()+15_000;let cancelled=false;
    for(;;){
      const view=await adapter.read(handle.ref);if(['completed','failed','cancelled'].includes(view.phase))break;
      if(Date.now()>deadline)throw new Error('Control timed out '+JSON.stringify(view));
      for(const review of queue.list('b','pending'))throw new Error('a read-only delegation raised a review: '+JSON.stringify(review));
      if (((outcome === 'cancelled' && childCalls) || atFence) && !cancelled) {
        const rows = await adapter.subagents!.list(handle.ref); assert.equal(rows.length, 1);
        await adapter.subagents!.command!(handle.ref, rows[0].subagent_id, { kind: 'stop', request_id: 'stop-child', child_run: rows[0].child_run! }, { actor_id: 'user', execution: {} });
        cancelled = true;
        release.resolve();
      }
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    const children=await adapter.subagents!.list(handle.ref);
    if (outcome === 'admission-denied') {
      assert.equal(refused, true);
      assert.equal(childCalls, 0);
      assert.equal(parentCalls, 2);
      assert.ok(children.every(child => child.state !== "completed"));
      assert.doesNotMatch(afterRefusal, /PRIVATE_REASON|拒绝派发|operator-file/);
      assert.match(afterRefusal, /TASKBOARD_DISPATCH_REFUSED.*agent\.dispatch_refused.*authority/);
      assert.deepEqual(uses.filter(key => key === "system:agent-host/tool.child.dispatch"), ["system:agent-host/tool.child.dispatch"]);
    }
    else if(outcome==='unknown-role'){assert.equal(childCalls,0);assert.ok(children.every(child=>child.state!=='completed'));}
    else if (outcome === 'refused' || outcome === 'cancel-before-send') {
      assert.equal(childCalls, 0);
      assert.deepEqual(children.map(child => child.state), [outcome === 'refused' ? 'failed' : 'cancelled']);
    }
    else {assert.equal(childCalls,1);assert.equal(children.length,1);assert.equal(children[0].state,outcome);assert.equal(children[0].result,null);}
    assert.deepEqual(queue.list('b'),[],'nothing in a read-only delegation is reviewed');
    assert.equal(uses.filter(key => key === `${owner.plugin_id}/coding-reviewer`).length, childCalls);
  }finally{release.resolve();await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('a named child role brings its own tools: an empty tools list still gives them, and nothing past them or the parent is given (A1)', {timeout:40_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-child-tools-'));let parentCalls=0;const childTools:Record<string,string[]>={};let parentTools:string[]=[];
  const prefix = '原文📙'.repeat(20_000), tail = '子角色的最后一行';
  const readBy = new Set<string>(), uses: string[] = [];
  type ModelRequest={system?:unknown;tools?:Array<{name:string}>;messages:Array<{content:string|Array<{type:string;text?:string}>}>};
  const firstText=(body:ModelRequest)=>{const content=body.messages[0]!.content;return typeof content==='string'?content:content.find(block=>block.type==='text')?.text??'';};
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    const body:ModelRequest=JSON.parse(typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array));
    const names=(body.tools??[]).map(tool=>tool.name).sort(),child=/^TOOLS_CHILD_[AB]/.exec(firstText(body))?.[0];
    if(child){
      if (!childTools[child]) {
        childTools[child] = names;
        return response('', { name: 'read-role-prompt', input: { prompt: 'coding-reviewer', offset: prefix.length, characters: 100 } });
      }
      if (JSON.stringify(body.messages).includes(tail)) readBy.add(child);
      return response(`${child} done`);
    }
    parentCalls++;
    if(parentCalls===1){
      const system=JSON.stringify(body.system);parentTools=names;
      assert.doesNotMatch(system,/完整 tools 清单|显式提供/,'the host no longer asks the model to restate the role\'s tools');
      const character = offeredChild(body.system, tools => tools.includes("run-command"));assert.ok(character,system);
      return response('',{name:'dispatch-subagent',input:{instruction:'TOOLS_CHILD_A: report done.',tools:[],character,idempotencyKey:'tools-a',maxTurns:2}});
    }
    if(parentCalls===2){
      const character = offeredChild(body.system, tools => tools.includes("run-command"));
      // write and edit: the round holds them, but this role does not declare them.
      return response('',{name:'dispatch-subagent',input:{instruction:'TOOLS_CHILD_B: report done.',tools:['read','write','edit','start-command'],character,idempotencyKey:'tools-b',maxTurns:2}});
    }
    return response('Both children reported.');
  });
  const queue=new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });
  const adapter=await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,app:{appId:'98181599-4bed-4249-83a5-9f3ac7b4f734',appVersion:'1.0.0'},storageRoot:join(root,'runtime'),reviewQueue:queue,
    modelConfiguration:async()=>({protocol:'anthropic-compatible',endpoint:modelEndpoint,model:'fixture',credential_ref:'fixture'}),resolveCredential:()=> 'test-only'});
  try{
    const host=new AgentHost({reviews:queue, prompts: { inForce: (owner, id, declared) => ({ body: id === 'coding-reviewer' ? prefix + tail : declared!.body,
      use: { key: `${owner}/${id}`, hash: 'h', user_revision: id === 'coding-reviewer' ? 1 : null } }), recordUse: use => uses.push(use.key) } });host.register(adapter);
    const owner={project_id:'b',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'i',actor_id:'user'},directory={canonical_path:root,realpath_verified:true};
    const session=await adapter.createSession({...owner,title:'Parent'});
    const handle=await host.start('prologue',{...owner,session,directory,role_id: "builder",task:'Delegate two inspections.'},
      {manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root]});
    const deadline=Date.now()+20_000;let view:AgentRunView;
    for(;;){
      view=await adapter.read(handle.ref);
      if(['completed','failed','cancelled'].includes(view.phase))break;
      if(Date.now()>deadline)throw new Error('Timed out: '+JSON.stringify({view,childTools}));
      for(const review of queue.list('b','pending'))await queue.respond({review_id:review.review_id, version: review.reference.version,decision:'approve',actor_id:'user'});
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(view.phase,'completed',view.stop_reason);
    assert.equal(uses.filter(key => key === `${owner.plugin_id}/coding-reviewer`).length, 2, "each child sent its own instruction page");
    const declared=['list','read','search','run-command','read-role-prompt'];
    for(const child of ['TOOLS_CHILD_A','TOOLS_CHILD_B']){
      assert.ok(readBy.has(child), `${child} must receive the saved instruction tail`);
      const tools=childTools[child];assert.ok(tools,`${child} never asked the model`);
      for(const name of declared)assert.ok(tools.includes(name),`${child} lacks its role's ${name}: ${tools}`);
      for(const name of ['write','edit','start-command'])assert.equal(tools.includes(name),false,`${child} was given ${name}: ${tools}`);
      for(const name of tools)assert.ok(parentTools.includes(name),`${child} holds ${name}, which its parent does not: ${tools}`);
    }
    assert.ok(['write','edit','start-command'].every(name=>parentTools.includes(name)),parentTools.join());
    assert.deepEqual(childTools.TOOLS_CHILD_A,childTools.TOOLS_CHILD_B,'what the model put in tools changed nothing');
  }finally{await adapter.close();await rm(root,{recursive:true,force:true});}
});

test("S-agent-handout a plugin's role that hands out has the platform's helper without declaring one: the round's own tools in its folder, less handing on, waiting and keeping a memory", { timeout: 60_000 }, async t => {
  for (const lent of [false, true]) await t.test(lent ? "a folder the person gave to this round alone is not passed on (S-assistant-round-folder)" : "in the round's folder", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-helper-tools-")), offered: Record<string, string[]> = {};
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { system?: unknown; tools?: Array<{ name: string }>; messages: unknown[] };
    const names = (body.tools ?? []).map(tool => tool.name), said = JSON.stringify(body.messages);
    if (!names.includes("dispatch-subagent")) { offered.helper = names; offered.instructions = [JSON.stringify(body.system)]; return response("done"); }
    offered.round ??= names;
    return said.includes("tool_result") ? response("The helper reported.") : response("", { name: "dispatch-subagent", input: { instruction: "Rename the constant.", idempotencyKey: "rename" } });
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "98181599-4bed-4249-83a5-9f3ac7b4f735", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ reviews: queue, prompts: { inForce: (owner, id, declared) => ({ body: declared!.body, use: { key: `${owner}/${id}`, hash: "h", user_revision: null } }), recordUse: () => {} } });
    host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const session = await adapter.createSession({ ...owner, title: "Round" });
    const manifest = { roles: [{ role_id: "builder", name: "Builder", execution: "operate" as const,
      host_tools: ["ask-user", "board-read", "board-open", "board-report", "board-wait", "read-file", "write", "edit-file", "run-command", "dispatch-subagent", "await-subagents", "steer-subagent"] }] };
    const { ref } = await host.start("prologue", { ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "builder", task: "Rename it." }, { manifest, prompts: codingPrompts, authorizedDirectories: [root], ...(lent ? { folder_for_round_only: true as const } : {}) });
    await until(async () => (await adapter.read(ref)).phase === "completed");
    for (const tool of ["read", "write", "edit", "run-command"]) assert.equal(offered.helper!.includes(tool), !lent, `${tool}: ${offered.helper}`);
    for (const tool of ["ask-user", "board-open"]) assert.ok(offered.helper!.includes(tool), `${tool}: ${offered.helper}`);
    assert.deepEqual(offered.helper!.filter(tool => ["dispatch-subagent", "await-subagents", "steer-subagent", "board-wait"].includes(tool) || !offered.round!.includes(tool)), []);
    assert.match(offered.instructions![0]!, /parent work's brief/u, "it is told what an assignment is");
    const [child] = await adapter.subagents!.list(ref);
    assert.equal(child?.role_id, "helper");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
  });
});


const requireC3Sdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createNodeHost: createC3Host } = await import(requireC3Sdk.resolve("@prologue/sdk/node"));
type C3ParentIndex = { attempts: Array<{ refused?: { code: string; at: string }; child_openings?: Array<{ parent_run: string; session?: { id: string }; run?: { id: string }; format: string }> }> };
type C3ChildWire = { messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>; system?: unknown };

for (const indexed of [false, true]) test(`C3 real Node child exact caller survives reopen without opening a new entry; indexed=${indexed}`, { timeout: 40_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "molis-c3-child-"));
  const requests: C3ChildWire[] = []; let parentCalls = 0, childCalls = 0;
  const childCharacter = /molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
  const model = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req.setEncoding("utf8")) raw += chunk;
    const body = JSON.parse(raw) as C3ChildWire; requests.push(body);
    const child = body.messages.some(m => m.role === "user" && (typeof m.content === "string" ? m.content.startsWith("EXACT_NEW_CHILD") : m.content?.some(p => p.text?.startsWith("EXACT_NEW_CHILD"))));
    let reply: Response;
    if (child) { childCalls++; reply = response("CHILD_DONE"); }
    else {
      parentCalls++;
      if (parentCalls === 1 || parentCalls === 2) {
        const character = JSON.stringify(body.system).match(childCharacter)?.[0]; assert.ok(character);
        reply = response("", { name: "dispatch-subagent", input: { instruction: "EXACT_NEW_CHILD: inspect the source, no changes.", tools: ["read", "search"], character, idempotencyKey: "same-child", maxTurns: 2 } });
      } else if (parentCalls === 3) {
        const childRef = JSON.stringify(body.messages).match(/sub-[a-z0-9-]+/)?.[0]; assert.ok(childRef);
        reply = response("", { name: "await-subagents", input: { refs: [childRef], mode: "all", timeoutMs: 10000 } });
      } else reply = response("Parent done.");
    }
    res.writeHead(200, { "content-type": "text/event-stream" }); res.end(Buffer.from(await reply.arrayBuffer()));
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const address = model.address(); assert.ok(address && typeof address !== "string");
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "4cc75501-757a-436c-b6a9-ac9706659e39", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: `http://127.0.0.1:${address.port}/v1/messages`, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture" });
  let adapter = await make();
  try {
    let host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "person" }, directory = { canonical_path: root, realpath_verified: true };
    const manifest = structuredClone(codingAgentManifest);
    // A child that only reads has no index of its own; one that may run commands does.
    manifest.subagents!.roles = indexed ? manifest.subagents!.roles.filter(role => role.role_id === "coding-reviewer")
      : [{ role_id: "coding-reader", name: "Reading", execution: "read-only", host_tools: ["read-file", "list", "search"] }];
    const session = await adapter.createSession({ ...owner, title: "Parent" });
    const parent = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Delegate one exact child." }, { manifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const approved = new Set<string>();
    for (const deadline = Date.now() + 20000; ;) {
      const view = await adapter.read(parent.ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason); break; }
      assert.ok(Date.now() < deadline, JSON.stringify({ requests, view }));
      for (const review of queue.list("p", "pending")) if (!approved.has(review.review_id)) { approved.add(review.review_id); await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" }); }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const children = await adapter.subagents!.list(parent.ref); assert.equal(children.length, 1); assert.equal(childCalls, 1);
    const child = children[0]!;
    assert.equal(child.continuation_task?.status, "available");
    assert.deepEqual(child.continuation_task, { status: "available", text: "EXACT_NEW_CHILD: inspect the source, no changes." });
    const before = requests.length;
    await adapter.close(); queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) }); adapter = await make();
    assert.deepEqual(await adapter.subagents!.list(parent.ref), children, "the original parent's body-free generation fact restores the exact child task");
    assert.equal(requests.length, before);
    if (indexed) {
      host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
      const childSession = { runtime_id: "prologue", session_id: child.child_run!.session_id };
      const next = await host.start("prologue", { ...owner, session: childSession, directory, role_id: "reader", task: "NEXT_CHILD_TASK" }, { manifest, prompts: codingPrompts, authorizedDirectories: [root] });
      for (const deadline = Date.now() + 10000; ;) {
        const view = await adapter.read(next.ref);
        if (["completed", "failed", "cancelled"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason); break; }
        assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(JSON.stringify(requests.at(-1)).includes("NEXT_CHILD_TASK"));
    } else await assert.rejects(adapter.readSession({ runtime_id: "prologue", session_id: child.child_run!.session_id }), { code: "agent.session_unknown", text_key: "workbench.prologue.error.session-missing" });
    // Exercise attribution through the public Adapter after altering only the persisted fixture's body-free proof.
    await adapter.close();
    const inspector = createC3Host({ storageRoot: join(root, "runtime") });
    const kind = `molis-agent-index-${createHash("sha256").update("4cc75501-757a-436c-b6a9-ac9706659e39").digest("hex").slice(0, 24)}`;
    const bytes = await inspector.storage.readSecure({ kind, id: session.session_id });
    let original: C3ParentIndex;
    try { original = JSON.parse(new TextDecoder().decode(bytes)) as C3ParentIndex; } finally { bytes.fill(0); }
    const proof = original.attempts[0]!.child_openings![0]!;
    assert.deepEqual(Object.keys(proof).sort(), ["format", "parent_run", "run", "session"], "the original parent stores no copied caller body");
    assert.equal(original.attempts[0]!.child_openings!.length, 1);
    for (const change of ["old-generation", "missing", "duplicate", "foreign-parent", "foreign-session", "foreign-run", "duplicate-parent", "refused-parent", "missing-run", "missing-session", "non-array"] as const) {
      const saved = structuredClone(original), facts = saved.attempts[0]!.child_openings!;
      if (change === "old-generation") facts[0]!.format = "caller-only-v1";
      else if (change === "missing") saved.attempts[0]!.child_openings = [];
      else if (change === "duplicate") facts.push(structuredClone(facts[0]!));
      else if (change === "foreign-parent") facts[0]!.parent_run = "foreign-parent";
      else if (change === "foreign-session") facts[0]!.session!.id = "foreign-session";
      else if (change === "foreign-run") facts[0]!.run!.id = "foreign-run";
      else if (change === "duplicate-parent") saved.attempts.push(structuredClone(saved.attempts[0]!));
      else if (change === "refused-parent") saved.attempts[0]!.refused = { code: "SESSION_HISTORY_UNAVAILABLE", at: "2026-11-04T00:00:00.000Z" };
      else if (change === "missing-run") delete facts[0]!.run;
      else if (change === "missing-session") delete facts[0]!.session;
      else Object.assign(saved.attempts[0]!, { child_openings: { format: "caller-only-v1" } });
      const record = await inspector.storage.get({ kind, id: session.session_id }); assert.ok(record);
      await inspector.storage.commit({ kind, id: session.session_id, expectedVersion: record.version, metadata: { schema: 1 }, secureBody: new TextEncoder().encode(JSON.stringify(saved)) });
      adapter = await make();
      const actual = (await adapter.subagents!.list(parent.ref))[0]!;
      assert.deepEqual(actual.continuation_task, { status: "unavailable" }, change);
      assert.equal(actual.task, "", "unattributed task history cannot become a display description");
      const conversation = await adapter.subagents!.conversation!(parent.ref, child.subagent_id);
      assert.ok(conversation.messages.some(turn => turn.notice === "task-unavailable" && turn.text === ""), change);
      assert.ok(conversation.messages.some(turn => turn.kind === "assistant" && turn.text === "CHILD_DONE"), "the child result remains readable");
      if (indexed) {
        host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
        const count = requests.length;
        await assert.rejects(host.start("prologue", { ...owner, session: { runtime_id: "prologue", session_id: child.child_run!.session_id }, directory, role_id: "reader", task: "UNPROVEN_CHILD_FOLLOWUP" },
          { manifest, prompts: codingPrompts, authorizedDirectories: [root] }), (error: unknown) => error instanceof Error && "code" in error && error.code === "agent.capability_unavailable");
        assert.equal(requests.length, count, `${change}: rejected indexed child sends nothing`);
        assert.ok((await adapter.read(child.child_run!)).turns.some(turn => turn.text.startsWith("EXACT_NEW_CHILD")), `${change}: raw indexed child remains readable`);
      }
      await adapter.close();
    }
  } finally { await adapter.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test("a dispatched subagent uses the configured turn budget", { timeout: 60_000 }, async t => {
  const childTurns = 4;
  const root = await mkdtemp(join(tmpdir(), "molis-subagent-turns-"));
  await writeFile(join(root, "sample.txt"), "CHILD FILE");
  let parentCalls = 0;
  let childCalls = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const opening = (message: { content?: string | Array<{ text?: string }> }) => typeof message.content === "string"
      ? message.content
      : (message.content ?? []).map(block => block.text ?? "").join("");
    const child = body.messages.some((message: { role?: string; content?: string | Array<{ text?: string }> }) => message.role === "user" && opening(message).startsWith("KEEP_READING"));
    if (child) {
      childCalls++;
      return response("", { name: "read", input: { path: "sample.txt" } });
    }
    parentCalls++;
    if (parentCalls === 1) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0];
      assert.ok(character);
      return response("", { name: "dispatch-subagent", input: { instruction: "KEEP_READING sample.txt until told otherwise.", tools: ["read", "search"], character, idempotencyKey: "turns-child" } });
    }
    const messages = JSON.stringify(body.messages);
    const ref = messages.match(/sub-[a-z0-9-]+/)?.[0];
    if (parentCalls === 2 && ref) return response("", { name: "await-subagents", input: { refs: [ref], mode: "all", timeoutMs: 0 } });
    return response("Child stopped at its turn limit.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "d7ab8854-71da-490f-8461-21ad6c2eeb5f", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    budgets: { ...DEFAULT_ASSISTANT_BUDGETS, childTurns }, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  try {
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    host.register(adapter);
    const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Parent" });
    const max_turns = 123;
    const handle = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Delegate one long read.", budget: { max_turns } },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const decided = new Set<string>();
    for (const deadline = Date.now() + 40_000; ;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) break;
      if (Date.now() > deadline) throw new Error("timed out: " + JSON.stringify({ view, childCalls }));
      for (const review of queue.list("b", "pending")) {
        if (!decided.has(review.review_id)) {
          decided.add(review.review_id);
          await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
        }
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const children = await adapter.subagents!.list(handle.ref);
    assert.equal(children.length, 1);
    assert.equal((await adapter.read(handle.ref)).frozen.budget?.max_turns, max_turns);
    assert.equal(childCalls, childTurns);
    assert.ok(children[0]?.budget);
    assert.equal(children[0].budget.max_turns, childTurns);
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("P1-16 KV-cache stability: deterministic child role id across rounds/restarts and child reply-language in dynamic tail on initial dispatch and continuation", { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-subagent-kvcache-")));
  type SystemBlock = { type: string; text: string; cache_control?: unknown };
  type WireBody = { max_tokens: number; system?: SystemBlock[]; messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }> };
  const parentStatic: string[] = [];
  const parentDynamic: string[] = [];
  const childStatic: string[] = [];
  const childLimits: number[] = [];
  const childDynamic: string[] = [];
  const childIds: string[] = [];
  let parentTurn = 0;
  const firstUserText = (body: WireBody) => {
    const first = body.messages.find(m => m.role === "user");
    if (!first) return "";
    return typeof first.content === "string" ? first.content : first.content.map(part => part.text ?? "").join("");
  };
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as WireBody;
    const blocks = Array.isArray(body.system) ? body.system : [];
    const staticText = blocks.filter(b => b.cache_control !== undefined).map(b => b.text).join("\n");
    const dynamicText = blocks.filter(b => b.cache_control === undefined).map(b => b.text).join("\n");
    if (firstUserText(body).startsWith("KV_CHILD_TASK")) {
      childLimits.push(body.max_tokens);
      childStatic.push(staticText);
      childDynamic.push(dynamicText);
      return response("Child inspected.");
    }
    parentTurn += 1;
    if (parentTurn === 1 || parentTurn === 3) {
      parentStatic.push(staticText);
      parentDynamic.push(dynamicText);
      const id = staticText.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/u)?.[0];
      assert.ok(id, `expected deterministic child id in static system block: ${staticText}`);
      childIds.push(id);
      return response("", { name: "dispatch-subagent", input: { instruction: `KV_CHILD_TASK_${parentTurn}`, tools: ["read"], character: id, idempotencyKey: `kv-child-${parentTurn}`, maxTurns: 2 } });
    }
    return response("Parent done.");
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  let queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });
  const make = () => createPrologueNodeAdapter({
    permissions: queue.permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "b5f63ef1-2258-4a34-bc9b-d891f48e1a9d", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: queue,
    checks: {
      holdWorkspaceDirectory: async (project, path) => project === owner.project_id && path === root
        ? { identity: "fixture", beforeEffect: async () => {}, assertCurrent() {} } : undefined,
    },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort", context_tokens: 80_000 }),
    resolveCredential: () => "test-only",
  });
  let adapter = await make();
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const manifest = structuredClone(codingAgentManifest);
    manifest.subagents!.roles = manifest.subagents!.roles.filter(role => role.role_id === "coding-reviewer");
    const session = await adapter.createSession({ ...owner, title: "KV Parent" });
    const waitSettled = async (ref: Parameters<typeof adapter.read>[0]) => {
      for (const deadline = Date.now() + 20_000; ;) {
        const view = await adapter.read(ref);
        if (["completed", "failed", "cancelled"].includes(view.phase)) return view;
        assert.ok(Date.now() < deadline, `timed out waiting for ${ref.run_id}`);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    const host1 = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host1.register(adapter);
    const run1 = await host1.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Round 1" },
      { manifest, prompts: codingPrompts, authorizedDirectories: [root], reply_language: { locale: "en", name: "English" } });
    assert.equal((await waitSettled(run1.ref)).phase, "completed");
    for (const deadline = Date.now() + 20_000; ;) {
      const list = await adapter.subagents!.list(run1.ref);
      if (list.length === 1 && list[0]!.state === "completed") break;
      assert.ok(Date.now() < deadline, "timed out waiting for child 1 to complete");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const children1 = await adapter.subagents!.list(run1.ref);
    assert.equal(children1.length, 1);

    // Reopen adapter (simulating restart) and run Round 2 with a different reply_language.
    await adapter.close();
    queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b", "p"] }) });
    adapter = await make();
    const host2 = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host2.register(adapter);
    const run2 = await host2.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Round 2" },
      { manifest, prompts: codingPrompts, authorizedDirectories: [root], reply_language: { locale: "ja", name: "日本語" } });
    assert.equal((await waitSettled(run2.ref)).phase, "completed");
    for (const deadline = Date.now() + 5_000; ;) {
      const list = await adapter.subagents!.list(run2.ref);
      if (list.length === 1 && list[0]!.state === "completed") break;
      assert.ok(Date.now() < deadline, `timed out waiting for child 2 to complete: ${JSON.stringify({ list, parentTurn, childIds, childCount: childStatic.length, run2View: await adapter.read(run2.ref) })}`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    // Continue child 1 after reopen and verify its static prefix & dynamic reply-language tail stay separated.
    const continued = await adapter.subagents!.command!(run1.ref, children1[0]!.subagent_id,
      { kind: "continue", child_run: children1[0]!.child_run!, text: "Follow up", request_id: "kv-continue" },
      { actor_id: owner.actor_id, original_text: "Follow up", execution: {} });
    assert.equal(continued.state, "applied", JSON.stringify(continued));
    for (const deadline = Date.now() + 20_000; ;) {
      const updated = (await adapter.subagents!.list(run1.ref))[0]!;
      if (updated.child_run?.run_id !== children1[0]!.child_run?.run_id && updated.state === "completed") break;
      assert.ok(Date.now() < deadline, "timed out waiting for continued child");
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    assert.equal(childIds.length, 2);
    assert.equal(childIds[0], childIds[1], "deterministic child role id stays identical across rounds and restart");
    assert.equal(parentStatic[0], parentStatic[1], "parent static system prefix stays byte-identical across language change and restart");
    assert.ok(parentDynamic[0]?.includes("English") && !parentStatic[0]?.includes("English"), "parent reply-language stays in dynamic block");
    assert.ok(parentDynamic[1]?.includes("日本語") && !parentStatic[1]?.includes("日本語"), "parent switched reply-language stays in dynamic block");

    assert.equal(childStatic.length, 3, "two initial child dispatches + one continuation");
    assert.deepEqual(childLimits, [20_000, 20_000, 20_000], "the continuation uses the same frozen model window as initial dispatch");
    assert.equal(childStatic[0], childStatic[1], "child static system prefix stays byte-identical when reply_language changes");
    assert.equal(childStatic[0], childStatic[2], "continued child static system prefix stays byte-identical");
    assert.ok(!childStatic[0]?.includes("English") && !childStatic[0]?.includes("日本語"), "reply-language never enters child static cache prefix");
    assert.ok(childDynamic[0]?.includes("English"), "initial child 1 receives English reply-language in dynamic zone");
    assert.ok(childDynamic[1]?.includes("日本語"), "initial child 2 receives Japanese reply-language in dynamic zone");
    assert.ok(childDynamic[2]?.includes("English"), "continued child 1 receives its frozen English reply-language in dynamic zone");
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a sub-task the person continues works as it was handed out: its conversation is summed up when it no longer fits, its changes are checked, and the project's own rules are read", { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-subtask-goes-on-"))), project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "AGENTS.md"), "House rule: keep file names short.\n");
  const long = "The helper read one more page of the log. ".repeat(4_200);
  let step = 0, summaries = 0;
  const child: string[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array), body = JSON.parse(raw) as { tools?: Array<{ name: string }>; messages: unknown[] };
    const summary = compactionAnswer(body);
    if (summary) { summaries += 1; return response(summary); }
    if ((body.tools ?? []).some(tool => tool.name === "dispatch-subagent")) {
      return raw.includes("tool_result") ? response("Handed out.") : response("", { name: "dispatch-subagent", input: { instruction: "Write the notes.", idempotencyKey: "notes" } });
    }
    child.push(raw);
    step += 1;
    if (step === 1 || step === 3) return response("", { name: "write", input: { path: step === 1 ? "a.txt" : "b.txt", text: "1\n" } });
    return response(step === 2 ? long : "Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "2f6d5b0c-2f0e-4a08-9a52-1f3b3f6f2d11", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    checks: { workspaceAt: async (_project, path) => path === project ? "app" : undefined, holdWorkspaceDirectory: async (_project, path) => path === project ? { identity: "fixture", beforeEffect: async () => {}, assertCurrent() {} } : undefined },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", context_tokens: 48_000 }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  await adapter.writeCheckers.save("b", "app", 0, [{ checker_id: "node", display_name: "Node", executable: "node", args: ["--check", "{file}"], applies_to: [".js"], cwd: "." }]);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, used: string[] = [];
  const host = new AgentHost({ reviews: queue, prompts: { recordUse: use => { used.push(use.key); }, inForce: (plugin, id, declared) =>
    declaredPrompts.inForce(plugin, id, declared ?? (id === "coding-compaction" ? codingPrompts.find(prompt => prompt.prompt_id === id) : undefined)) } });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Notes" });
  const manifest = { ...codingAgentManifest, roles: [{ role_id: "builder", name: "Builder", execution: "operate" as const, host_tools: ["read-file", "write", "dispatch-subagent", "await-subagents"] }], subagents: undefined };
  const folder = { workspace_id: "app", canonical_path: project };
  const authority = { manifest, prompts: codingPrompts, authorizedDirectories: [project], directories: { revision: "1", default: folder, folders: [{ ...folder, access: "read_write" as const }], instructions_trusted: true } };
  const { ref } = await host.start("prologue", { ...owner, session, directory: { canonical_path: project, realpath_verified: true }, role_id: "builder", task: "Hand out the notes." }, authority);
  const helper = async () => (await adapter.subagents!.list(ref))[0];
  await until(async () => (await helper())?.state === "completed");
  const first = (await helper())!, notChecked = /not checked: No checker applies to this file/u;
  assert.match(child[1]!, notChecked);
  assert.ok(child.every(sent => sent.includes("House rule")));

  const view = await adapter.read(ref);
  const went = await adapter.subagents!.command!(ref, first.subagent_id, { kind: "continue", child_run: first.child_run!, text: "Write the second one too.", request_id: "go-on" },
    { actor_id: "user", original_text: "Write the second one too.", execution: sessionSubagentExecution(host, authority, { session, owner, title: "Notes" } as never, view) });
  assert.equal(went.state, "applied", JSON.stringify(went));
  const second = await until(async () => { const now = await helper(); return now?.child_run?.run_id !== first.child_run!.run_id && ["completed", "failed"].includes(now?.state ?? "") ? now : undefined; });
  assert.equal(second.state, "completed", JSON.stringify(second));
  assert.ok(summaries > 0, "the earlier part was summed up");
  assert.ok(used.includes(`${owner.plugin_id}/coding-compaction`), "in the plugin's own words too");
  assert.match(child.at(-1)!, notChecked, "a change is checked as it was before");
  assert.ok(child.at(-1)!.includes("House rule"));
});

// S-project-instructions-trust on a continuation: never wider than at dispatch, never past the default folder, and taken back with the person's word.
for (const [when, folderOf, before, after, read] of [
  ["the person trusts the project only since", "app", { trusted: false, default: "app" }, { trusted: true, default: "app" }, false],
  ["the round works in another folder the project may write", "other", { trusted: true, default: "app" }, { trusted: true, default: "app" }, false],
  ["another folder became the default since", "app", { trusted: true, default: "app" }, { trusted: true, default: "other" }, false],
  ["the person took their trust back since", "app", { trusted: true, default: "app" }, { trusted: false, default: "app" }, false],
  ["nothing changed", "app", { trusted: true, default: "app" }, { trusted: true, default: "app" }, true],
] as const) test(`a sub-task goes on where ${when}: it ${read ? "reads" : "does not read"} the project's own rules again`, { timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-subtask-trust-"))), at = { app: join(root, "app"), other: join(root, "other") };
  for (const folder of Object.values(at)) { await mkdir(folder); await writeFile(join(folder, "AGENTS.md"), "House rule: keep file names short.\n"); }
  const child: string[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    if ((JSON.parse(raw) as { tools?: Array<{ name: string }> }).tools?.some(tool => tool.name === "dispatch-subagent"))
      return raw.includes("tool_result") ? response("Handed out.") : response("", { name: "dispatch-subagent", input: { instruction: "Look at the notes.", idempotencyKey: "notes" } });
    child.push(raw);
    return response("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "7d0c1c5e-31c7-4d0e-8f0a-6a1c0b8e5c21", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ reviews: queue, prompts: declaredPrompts });
  host.register(adapter);
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, session = await adapter.createSession({ ...owner, title: "Notes" });
  const manifest = { ...codingAgentManifest, roles: [{ role_id: "builder", name: "Builder", execution: "operate" as const, host_tools: ["read-file", "dispatch-subagent", "await-subagents"] }], subagents: undefined };
  const authority = (now: { trusted: boolean; default: keyof typeof at }) => ({ manifest, prompts: codingPrompts, authorizedDirectories: Object.values(at), directories: { revision: "1",
    default: { workspace_id: now.default, canonical_path: at[now.default] }, instructions_trusted: now.trusted,
    folders: (["app", "other"] as const).map(id => ({ workspace_id: id, canonical_path: at[id], access: "read_write" as const })) } });
  const { ref } = await host.start("prologue", { ...owner, session, directory: { canonical_path: at[folderOf], realpath_verified: true }, role_id: "builder", task: "Hand out the notes." }, authority(before));
  const helper = async () => (await adapter.subagents!.list(ref))[0];
  const first = await until(async () => { const now = await helper(); return now?.state === "completed" ? now : undefined; });
  assert.equal(child.length, 1);
  assert.equal(child[0]!.includes("House rule"), before.trusted && folderOf === before.default);
  const went = await adapter.subagents!.command!(ref, first.subagent_id, { kind: "continue", child_run: first.child_run!, text: "Look again.", request_id: "go-on" },
    { actor_id: "user", original_text: "Look again.", execution: sessionSubagentExecution(host, authority(after), { session, owner, title: "Notes" } as never, await adapter.read(ref)) });
  assert.equal(went.state, "applied", JSON.stringify(went));
  await until(async () => { const now = await helper(); return now?.child_run?.run_id !== first.child_run!.run_id && now?.state === "completed"; });
  assert.deepEqual(child.slice(1).map(sent => sent.includes("House rule")), [read]);
});
