import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {agentHostCapabilities, type AgentRunHandle,type AgentRunRef} from '@molis-ai/molis-work-contracts/services/agent-host';
import {codingSdkRuntime} from './fixtures/coding-sdk-runtime.js';
import {cogniaModelResponse} from './fixtures/cognia-model-response.js';

type Fixture=Awaited<ReturnType<typeof codingSdkRuntime>>;
const data=<T>(result:Awaited<ReturnType<Fixture['call']>>):T=>{assert.equal(result?.status,200,JSON.stringify(result));return result!.body as T;};
const configuration={intent:'discuss',workspace_id:'work',provider_id:'fixture',model_id:'fixture'};
type Saved={draft:string;question_drafts:Record<string,unknown>;input_revision:number;configuration:unknown};

// S-117 (Decision 88 / Ruling 28 D6): local draft saves use last-write-wins with previous_inputs for undo,
// while invalid payloads/revisions are rejected cleanly before changing other preferences.
test('Coding local draft saves use last-write-wins with undo and preserve independent settings on invalid input',async t=>{
 const fixture=await codingSdkRuntime(t);await fixture.create('A');
 const url='/sessions/A',questions={question:{answers:[{question:1,indexes:[2]}]}};
 assert.equal(data<Saved>(await fixture.call(url)).input_revision,0);
 for(const expected of [-1,0.5])assert.equal((await fixture.call(url,{draft:'invalid premise',configuration,expected_input_revision:expected},'PATCH'))?.status,400);
 const untouched=data<Saved>(await fixture.call(url));assert.equal(untouched.draft,'');assert.equal(untouched.configuration,null);
 // Saving without expected_input_revision succeeds directly (no single-user CAS gate).
 const saved=data<{input_revision:number;previous_inputs?:{draft:string;question_drafts:Record<string,unknown>;revision:number}}>(await fixture.call(url,{draft:'original',question_drafts:questions,configuration},'PATCH'));
 assert.equal(saved.input_revision,1);
 assert.deepEqual(saved.previous_inputs,{draft:'',question_drafts:{},revision:0});
 const invalid=await fixture.call(url,{draft:'must not write',question_drafts:[],expected_input_revision:1},'PATCH');assert.equal(invalid?.status,400);
 for(const bad of [{mcp_sources:[{}]},{mcp_tools:[{}]},{mcp_tools:[{server:'s',tool:'t',version:'v'}]},{skills:[{}]},{budget:{tokens:0}},{budget:{tokens:1.5}},{title:''}]){
  const refused=await fixture.call(url,{draft:'invalid mixed request',expected_input_revision:1,configuration:{...configuration,intent:'execute'},...bad},'PATCH');
  assert.equal(refused?.status,400,JSON.stringify(refused));
  const after=data<Saved>(await fixture.call(url));assert.equal(after.draft,'original');assert.equal(after.input_revision,1);assert.deepEqual(after.configuration,configuration);
 }
 // A one-token alert is a valid preference. It does not change the draft or raise a minimum budget.
 assert.equal(data<{input_revision:number}>(await fixture.call(url,{budget:{tokens:1}},'PATCH')).input_revision,1);
 const withBudget=data<Saved & {budget:{tokens:number}}>(await fixture.call(url));
 assert.deepEqual(withBudget.budget,{tokens:1});
 assert.equal(withBudget.draft,'original');
 assert.equal(data<{input_revision:number}>(await fixture.call(url,{budget:null},'PATCH')).input_revision,1);
 const cleared=data<Saved & {budget:null}>(await fixture.call(url));
 assert.equal(cleared.budget,null);assert.equal(cleared.input_revision,1);
 assert.equal(cleared.draft,'original');assert.deepEqual(cleared.configuration,configuration);
 // A save carrying a stale expected_input_revision succeeds LWW, monotonically advances input_revision, and returns previous_inputs for one-click undo.
 const overwritten=data<{input_revision:number;previous_inputs?:{draft:string;question_drafts:Record<string,unknown>;revision:number}}>(await fixture.call(url,{draft:'later editor',question_drafts:{},configuration:{...configuration,intent:'execute'},expected_input_revision:0},'PATCH'));
 assert.equal(overwritten.input_revision,2);
 assert.deepEqual(overwritten.previous_inputs,{draft:'original',question_drafts:questions,revision:1});
 // One-click undo restores the previous draft and question_drafts cleanly.
 const undone=data<{input_revision:number}>(await fixture.call(url,{draft:overwritten.previous_inputs!.draft,question_drafts:overwritten.previous_inputs!.question_drafts,configuration},'PATCH'));
 assert.equal(undone.input_revision,3);
 const restored=data<Saved>(await fixture.call(url));assert.equal(restored.draft,'original');assert.deepEqual(restored.question_drafts,questions);assert.deepEqual(restored.configuration,configuration);
 const noOp=data<{input_revision:number;previous_inputs?:unknown}>(await fixture.call(url,{draft:'original',question_drafts:questions,expected_input_revision:3},'PATCH'));
 assert.equal(noOp.input_revision,3);assert.equal(noOp.previous_inputs,undefined);
 assert.equal(data<{input_revision:number}>(await fixture.call(url,{title:'rename only'},'PATCH')).input_revision,3);
 assert.equal(data<{input_revision:number}>(await fixture.call(url,{draft:'',expected_input_revision:3},'PATCH')).input_revision,4);
 const empty=data<Saved>(await fixture.call(url));assert.equal(empty.draft,'');assert.deepEqual(empty.question_drafts,questions);
});

test('held messages are kept beside the draft by id and leave its text, clock and settings alone',async t=>{
 const fixture=await codingSdkRuntime(t);await fixture.create('A');const url='/sessions/A',text='  first\n\nkept ';
 type Held=Saved&{held_drafts:{id:string;text:string;input?:string}[]};
 data(await fixture.call(url,{draft:'next words'},'PATCH'));
 for(const keep of [{id:'one',text},{id:'two',text},{id:'one',text,input:'send.1'}])data(await fixture.call(url,{held:{keep}},'PATCH'));
 const kept=data<Held>(await fixture.call(url));
 assert.deepEqual(kept.held_drafts,[{id:'one',text,input:'send.1'},{id:'two',text}]);assert.equal(kept.draft,'next words');assert.equal(kept.input_revision,1);
 for(const held of [null,{},{keep:{id:'three'}},{keep:{id:'',text}},{drop:''},{drop:'one',keep:{id:'one',text}}])assert.equal((await fixture.call(url,{held,draft:'must not write'},'PATCH'))?.status,400);
 data(await fixture.call(url,{held:{drop:'one'}},'PATCH'));
 const left=data<Held>(await fixture.call(url));assert.deepEqual(left.held_drafts,[{id:'two',text}]);assert.equal(left.draft,'next words');assert.equal(left.input_revision,1);
});

// S-117, PCS-S6: use a real Runtime/SDK and local HTTP model. Only the accepted handle receipt is held back.
for(const concurrentEdit of [false,true])test(`an accepted Coding Run clears only its original saved input (later typing: ${concurrentEdit})`,{timeout:30000},async t=>{
 let requests=0;const modelRequest=Promise.withResolvers<void>();
 const server=createServer((_request,response)=>{
  requests++;modelRequest.resolve();void cogniaModelResponse('Actual SDK round completed.').text().then(text=>{response.writeHead(200,{'content-type':'text/event-stream'});response.end(text);},error=>response.destroy(error));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');
 t.after(()=>new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();}));
 const accepted=Promise.withResolvers<AgentRunRef>(),release=Promise.withResolvers<void>();t.after(()=>release.resolve());
 // Hold delivery to Coding after the real action has returned its receipt and released the project's command queue.
 const fixture=await codingSdkRuntime(t,{modelEndpoint:`http://127.0.0.1:${address.port}/v1/messages`,wrapCoding:definition=>({...definition,start(context){
  const actions=context.services!.actions!;
  return definition.start({...context,services:{...context.services!,actions:{...actions,async invoke(def,input,control,transport){
   const result=await actions.invoke(def,input,control,transport);
   if(def.capability_id===agentHostCapabilities.startRun.capability_id){accepted.resolve((result as AgentRunHandle).ref);await release.promise;}
   return result;
  }}}});
 }})});await fixture.create('A');
 const url='/sessions/A',questions={original:{answers:[{question:1,value:'保留待答输入'}]}};
 data(await fixture.call(url,{draft:'sent task',question_drafts:questions,expected_input_revision:0},'PATCH'));
 const pending=fixture.call(url+'/runs',{...configuration,task:'sent task'});
 const ref=await Promise.race([accepted.promise,pending.then(result=>{throw new Error('SDK start returned without reaching the acceptance barrier: '+JSON.stringify(result));})]);
 // The SDK owns a real accepted Run before the user makes a second normal save.
 assert.equal((await fixture.adapter.read(ref)).ref.run_id,ref.run_id);
 if(concurrentEdit)data(await fixture.call(url,{draft:'new unsent input',expected_input_revision:1},'PATCH'));
 release.resolve();
 const result=data<{cleared_input_revision?:number}>(await pending),read=data<Saved>(await fixture.call(url));
 assert.equal(read.draft,concurrentEdit?'new unsent input':'');assert.equal(read.input_revision,2);assert.deepEqual(read.question_drafts,questions);
 assert.equal(result.cleared_input_revision,concurrentEdit?undefined:2);
 await modelRequest.promise;
 assert.ok(requests>0,'the real SDK used the isolated local HTTP model');
});
