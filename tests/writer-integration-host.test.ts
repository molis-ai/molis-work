import { declarationsOf, bodiesOf } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, rename, rm, access } from "node:fs/promises";
import path from "node:path";
import { homeAgentDefinitions, pluginAgentRegistration, PluginHostExecutor, type AgentHostComposition } from "@molis-ai/molis-work-app-local-host";
import { holdCommandWorkspace } from "../apps/local-host/dist/agent-host-composition.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectDirectoryActions, type ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { registration as codingRegistration } from "@molis-ai/molis-work-plugin-coding/registration";
import { reviewPlugins } from "./fixtures/review-plugins.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { pageText } from "./fixtures/page-text.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { UNNAMED_TEST_PLUGIN } from "./fixtures/principals.js";
function response(name?:string,input?:unknown){const frames=[{type:"message_start",message:{id:"f",type:"message",role:"assistant",model:"fixture",content:[],usage:{input_tokens:10,output_tokens:0}}},
 ...(name?[{type:"content_block_start",index:0,content_block:{type:"tool_use",id:"f-"+name,name,input}}]:[{type:"content_block_start",index:0,content_block:{type:"text",text:""}},{type:"content_block_delta",index:0,delta:{type:"text_delta",text:"finished"}}]),
 {type:"content_block_stop",index:0},{type:"message_delta",delta:{stop_reason:name?"tool_use":"end_turn"},usage:{output_tokens:10}},{type:"message_stop"}];return new Response(frames.map(f=>`event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join(""),{headers:{"content-type":"text/event-stream"}});}

/**
 * Since batch 109-2 the writers' worktrees and their integration are the Git plugin's: Git holds the review kinds and asks for the reviews
 * as itself (`services.reviews`), reading and writing through the platform's executor (`services.vcs`). A caller (Coding) calls Git's
 * plugin-only `git.writers.*` actions and needs only what they declare, the folder read; the platform answers whose session a source run
 * is from the call (S-50, git-plugin-contract-design §2(b) B3).
 */
const CODING="4195638c-0ef3-4d89-9f95-e97baad5e8c8",REVIEWER="8441a282-e6f7-463c-b33a-a5f1e9e5fe5f",READ="workspace:read";
// Git's reads run git on the caller's holding, so the caller holds vcs:run itself (batch 113 #2627).
const VCS="vcs:run",reader:PluginManifest["permissions"]=[{permission:READ,reason:"Reads what a worktree's result would bring back, through Git"},{permission:VCS,reason:"Drives Git's reads, which run git"}];
/** Git's words for a refusal, kept as the sentence's key (`details.text`), the same in every language. */
const refusal=(code:string,text:string)=>({code,details:{text}});
/** Approves every pending review of `project` until `ref` ends, as the person would. */
async function settleRound(composition:AgentHostComposition,project:string,ref:{session_id:string;run_id:string}){
 const adapter=composition.agentHost.adapter("prologue"),deadline=Date.now()+15000,decided=new Set<string>();
 while(!["completed","failed"].includes((await adapter.read(ref)).phase)){
  assert.ok(Date.now()<deadline,"fixture round must end");await composition.agentHost.reviews.refresh(project);
  for(const review of composition.agentHost.reviews.list(project))if(composition.agentHost.reviews.receipt(review.review_id)?.status==="pending"&&!decided.has(review.review_id)){decided.add(review.review_id);await composition.agentHost.reviews.respond({review_id:review.review_id, version: review.reference.version,decision:"approve",actor_id:"user"});}
  await new Promise(r=>setTimeout(r,10));
 }
}
/**
 * Coding's Agent roles and prompts, registered in the Home under `install_id` as Coding's own start in a partition registers them
 * (`registerPluginAgentDefinitions`): the stand-in for Coding here is started outside a partition, and a round of its roles runs only
 * with prompts the Home has registered.
 */
function registerCodingAgent(home:string,install_id:string){
 const registration=pluginAgentRegistration({manifest:{ prompts: declarationsOf(codingPrompts),...codingManifest,agent:codingAgentManifest},prompt_bodies: bodiesOf(codingPrompts),async start(){return{};}});
 assert.ok(registration);homeAgentDefinitions(home).register(registration,install_id);
}
/**
 * The Coding installation enabled in the project calls as itself: the Host starts the definition its build makes, and the test only keeps
 * the context the Host started it with, to call Git through that installation's own SDK. Decision 70: a plugin UUID is one installation,
 * so no stand-in of Coding's UUID can run beside it in the same project.
 */
function keepCodingStarts(t:TestContext){
 const started=new Map<string,PluginStartContext>(),origStart=PluginHostExecutor.prototype.start;
 t.mock.method(PluginHostExecutor.prototype,"start",async function(this:PluginHostExecutor,definition:Parameters<PluginHostExecutor["start"]>[0],context:Parameters<PluginHostExecutor["start"]>[1]){
  if(definition.manifest.plugin_uuid!==codingRegistration.manifest.plugin_uuid)return origStart.call(this,definition,context);
  const inner=definition.start;
  definition.start=async sessionContext=>{definition.start=inner;started.set(sessionContext.project_id??"",sessionContext);return inner.call(definition,sessionContext);};
  try{return await origStart.call(this,definition,context);}
  finally{definition.start=inner;}
 });
 return started;
}
async function enabledCoding(f:Awaited<ReturnType<typeof gitHomeHost>>,started:ReadonlyMap<string,PluginStartContext>){
 await f.host.actionClient(f.reference).discover(f.person);
 const context=started.get(f.projectId),actions=context?.services?.actions;
 assert.ok(context&&actions,"Coding runs in the project");
 return {install_id:context.install_id,actions};
}
/** A worktree Git makes beside the output for `caller`, once the person approves: its id and folder. */
async function gitWorktree(composition:AgentHostComposition,caller:ReturnType<ReturnType<typeof reviewPlugins>["actions"]>,workspace_id:string){
 const prepared=await caller.invoke(gitActions.writersPrepare,{workspace_id,operation_id:randomUUID()});
 const review=composition.agentHost.reviews.get(prepared.review_id)!;
 const receipt=await composition.agentHost.reviews.respond({review_id:prepared.review_id,version:review.reference.version,decision:"approve",actor_id:"user"});
 assert.equal(receipt.effect_error,null);
 const made=(await caller.invoke(gitActions.writersList,{workspace_id})).find(row=>row.worktree_id===prepared.directory.worktree_id);
 assert.ok(made&&!made.problem,"Git made the worktree");
 return made;
}

for (const parentOutcome of ["completed", "failed"] as const) test(`Git integrates an owned completed child after parent ${parentOutcome}, preserving rejection, stale proposal and restart evidence`,{timeout:120_000},async t=>{
 // Coding is on in the project, as the person adds it: dispatching a child writes its step on the conversation's board, which the Host
 // allows only a plugin enabled there (C-09). The calls below are that installation's own, through its SDK.
 const started=keepCodingStarts(t),f=await gitHomeHost(t,{plugins:["git","coding"].map(builtinPluginUuid),pluginManifests:[codingManifest]}),root=f.repo;
 await writeFile(path.join(root,"note.txt"),"base\n");await writeFile(path.join(root,"z-legacy.cfg"),"legacy=1\n");f.git("add",".");f.git("commit","-qm","base");
 let parentCalls=0,childCalls=0;
 const modelEndpoint=await loopbackModel(t,async(_url,init)=>{
  const body=JSON.parse(init.body);
  const isChild=body.messages.some((m:any)=>m.role==='user'&&JSON.stringify(m.content).includes('CHILD_TASK'));
  if(isChild){childCalls++;return childCalls===1?response("read",{path:"note.txt"}):childCalls===2?response("write",{path:"note.txt",text:"child result\n"}):response();}
  parentCalls++;const character=JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];assert.ok(character);
  return parentCalls===1?response("dispatch-subagent",{instruction:"CHILD_TASK read and update note.txt",tools:["read","search","context-remaining","write","edit","run-command"],workspace:"child",character,idempotencyKey:"child",background:false}):parentOutcome === "failed" ? new Response(JSON.stringify({type:"error",error:{type:"invalid_request_error",message:"fixture parent cannot finish its report"}}),{status:400,headers:{"content-type":"application/json"}}):response();
 });
 await seedConfiguredModels(f.home,[{provider_id:"fixture",model_id:"fixture"}],modelEndpoint,f.withCatalog);
 let composition=f.agent;await composition.ready;
 // The caller holds only what Git's writer actions declare (the folder read); Git holds review:git-worktree and review:git-integration.
 const plugins=reviewPlugins(f.host,f.reference,path.join(f.root,"plugins.sqlite"),{reviewPorts:()=>composition.pluginReviews});
 const {install_id,actions:reads}=await enabledCoding(f,started);
 let closed=false;
 const other=await f.project("other"),elsewhere=reviewPlugins(f.host,other.reference,path.join(f.root,"other-plugins.sqlite"),{reviewPorts:()=>composition.pluginReviews});
 try{
  // The child's worktree is Git's, in its derived directory beside the output, not a folder of the project (plan A).
  const tree=await gitWorktree(composition,reads,f.workspaceId),childRoot=tree.canonical_path;
  const adapter=composition.agentHost.adapter("prologue"),owner={project_id:f.projectId,plugin_id:CODING,install_id,actor_id:LOCAL_PERSON_ACTOR_ID},directory={canonical_path:root,realpath_verified:true};
  const session=await adapter.createSession({...owner,title:"integration"});
  const handle=await composition.agentHost.start("prologue",{...owner,session,directory,role_id:"writers",task:"delegate once",subagent_workspaces:[{worktree_id:"child",directory:{canonical_path:childRoot,realpath_verified:true}}]}, {manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root],worktrees:async()=>[{worktree_id:"child",canonical_path:childRoot}]});
  const source={session_id:session.session_id,run_id:handle.ref.run_id,subagent_id:"unknown"};
  await assert.rejects(reads.invoke(gitActions.integrationRead,source),{code:"git.writer.unsettled"});
  await settleRound(composition,f.projectId,handle.ref);
  assert.equal((await adapter.read(handle.ref)).phase,parentOutcome);
  // DEL-01/07/08: child worktree also removes z-legacy.cfg so the real integration review carries both modified and deleted files.
  await rm(path.join(childRoot,"z-legacy.cfg"));
  const children=await adapter.subagents!.list(handle.ref); assert.equal(children.length,1,JSON.stringify(await adapter.read(handle.ref))); source.subagent_id=children[0]!.subagent_id;
  const view=await reads.invoke(gitActions.integrationRead,source);assert.equal(view.files[0]!.after_text,"child result\n");assert.equal(view.files[0]!.selectable,true);
  assert.deepEqual(view.files[1]?.path,["z-legacy.cfg"]);assert.equal(view.files[1]?.target,"deleted");assert.equal(view.files[1]?.after_text,null);assert.equal(view.files[1]?.selectable,true);
  assert.deepEqual([view.workspace_id,view.worktree_id],[f.workspaceId,tree.worktree_id],"the output it comes back to, and Git's worktree it comes from");
  await elsewhere.start(CODING,reader,[READ,VCS]);
  await assert.rejects(elsewhere.actions(CODING).invoke(gitActions.integrationRead,source),refusal("git.writer.session_foreign","git.error.writer.foreign-project"));
  await assert.rejects(reads.invoke(gitActions.integrationRead,{...source,subagent_id:"forged"}),{code:"git.writer.unsettled"});
  const files=view.files.map(f=>({path:[...f.path],revision:f.revision!}));
  // W5-01-CODING-46: whose session this is decides who may integrate it, by plugin and installation together, never by a plugin's name.
  const asked=composition.agentHost.reviews.list(f.projectId).length,refuse=refusal("git.writer.session_foreign","git.error.writer.foreign-installation");
  const foreign=await adapter.createSession({...owner,install_id:"another-installation-of-coding",title:"owned by another installation"});
  await assert.rejects(reads.invoke(gitActions.integrationRead,{...source,session_id:foreign.session_id}),refuse);
  await assert.rejects(reads.invoke(gitActions.integrationPrepare,{...source,session_id:foreign.session_id,files,operation_id:randomUUID()}),refuse);
  await plugins.start(REVIEWER,reader,[READ,VCS]);
  const other_plugin=plugins.actions(REVIEWER);
  await assert.rejects(other_plugin.invoke(gitActions.integrationRead,source),refuse);
  await assert.rejects(other_plugin.invoke(gitActions.integrationPrepare,{...source,files,operation_id:randomUUID()}),refuse);
  // A plugin-audience call into the project that no plugin made carries no caller the Host issued.
  const unissued={actor_id:LOCAL_PERSON_ACTOR_ID,project_id:f.projectId,audience:"plugin" as const, principal: { kind: "plugin" as const, plugin_uuid: UNNAMED_TEST_PLUGIN },permissions:[READ]},gateway=f.host.actionClient(f.reference);
  await assert.rejects(gateway.invoke(unissued,gitActions.integrationRead,source),{code:"host.plugin_caller_invalid"});
  await assert.rejects(gateway.invoke(unissued,gitActions.integrationPrepare,{...source,files,operation_id:randomUUID()}),{code:"host.plugin_caller_invalid"});
  assert.equal(composition.agentHost.reviews.list(f.projectId).length,asked,"none of those refusals left a review");
  const operation_id=randomUUID(),pending=await reads.invoke(gitActions.integrationPrepare,{...source,files,operation_id});
  const pendingReview=composition.agentHost.reviews.get(pending.review_id)!;
  assert.equal(pendingReview.plugin_id,"920e5488-c8d1-41dc-a336-5bcfd3581a69","Git asks for the integration as itself (S-50)");
  assert.equal((await reads.invoke(gitActions.integrationPrepare,{...source,files,operation_id})).review_id,pending.review_id);
  await composition.agentHost.reviews.respond({review_id:pending.review_id, version: pendingReview.reference.version,decision:"reject",actor_id:"user"});assert.equal(await readFile(path.join(root,"note.txt"),"utf8"),"base\n");
  const stale=await reads.invoke(gitActions.integrationPrepare,{...source,files,operation_id:randomUUID()});
  const staleReview=composition.agentHost.reviews.get(stale.review_id)!;
  await writeFile(path.join(childRoot,"note.txt"),"changed after review\n");
  await composition.agentHost.reviews.respond({review_id:stale.review_id, version: staleReview.reference.version,decision:"approve",actor_id:"user"});assert.ok(composition.agentHost.reviews.receipt(stale.review_id)?.effect_error);assert.equal(await readFile(path.join(root,"note.txt"),"utf8"),"base\n");
  const refreshed=await reads.invoke(gitActions.integrationRead,source),ready=await reads.invoke(gitActions.integrationPrepare,{...source,files:refreshed.files.map(f=>({path:[...f.path],revision:f.revision!})),operation_id:randomUUID()});
  const readyReview=composition.agentHost.reviews.get(ready.review_id)!;
  const index=await readFile(path.join(root,".git/index"));await composition.agentHost.reviews.respond({review_id:ready.review_id, version: readyReview.reference.version,decision:"approve",actor_id:"user"});
  assert.equal(composition.agentHost.reviews.receipt(ready.review_id)?.effect_settled,true);assert.equal(await readFile(path.join(root,"note.txt"),"utf8"),"changed after review\n");assert.deepEqual(await readFile(path.join(root,".git/index")),index);
  await assert.rejects(access(path.join(root,"z-legacy.cfg")),{code:"ENOENT"},"DEL-01: confirmed integration removed z-legacy.cfg on disk");
  // DEL-07 (as batch 109-2 changed it): the caller reads this round's settled subtask integration, with the deleted file, from Git's
  // results; the round's own reviews never carry it, and another plugin reads none of it.
  const liveRow=(await reads.invoke(gitActions.integrationResults,{})).find(row=>row.review_id===ready.review_id);
  assert.ok(liveRow);assert.equal(liveRow.outcome,"succeeded");assert.deepEqual(liveRow.source,source);
  assert.deepEqual(liveRow.files.map(file=>[file.path,file.before_text,file.after_text]),[["note.txt","base\n","changed after review\n"],["z-legacy.cfg","legacy=1\n",null]]);
  assert.equal((await reads.invoke(agent.readRunReviews,[session,handle.ref])).some(row=>row.request.review_id===ready.review_id),false,"S-50: the round's reviews are its own");
  assert.deepEqual((await other_plugin.invoke(gitActions.integrationResults,{})).map(row=>row.review_id),[],"another plugin reads no integration it did not ask for");
  await assert.rejects(other_plugin.invoke(agent.readRunReviews,[session,handle.ref]),{code:"agent.session_unknown"});
  // It comes back only to the folder the round ran in while that is still the default directory, and only from the worktree Git made for it.
  const moved=path.join(f.root,"moved");await mkdir(moved);
  const person=f.host.actionClient(f.reference),setDefault=async(workspace_path:string)=>{const now=await person.invoke(f.person,projectDirectoryActions.get,{}) as ProjectDirectories;
   await person.invoke(f.person,projectDirectoryActions.setDefault,{workspace_path,expected_revision:now.revision});};
  await setDefault(moved);await assert.rejects(reads.invoke(gitActions.integrationRead,source),{code:"actions.conflict"},"the round ran in a folder that is no longer the default directory");await setDefault(root);
  assert.equal((await reads.invoke(gitActions.integrationRead,source)).worktree_id,tree.worktree_id,"the default directory again: it reads");
  f.git("worktree","remove","--force",childRoot);await assert.rejects(reads.invoke(gitActions.integrationRead,source),{code:"git.writer.workspace_unavailable"},"the child's worktree is gone");
  const receipt=composition.agentHost.reviews.receipt(ready.review_id),request=composition.agentHost.reviews.get(ready.review_id),calls=parentCalls+childCalls;
  // The next start of the Home: the review and its outcome are restored, and Git still reports it.
  closed=true;await plugins.close();await elsewhere.close();
  const restarted=await f.restart();composition=restarted.agent;await composition.ready;await composition.agentHost.reviews.refresh(f.projectId);
  assert.deepEqual(composition.agentHost.reviews.receipt(ready.review_id),receipt);assert.deepEqual(composition.agentHost.reviews.get(ready.review_id),request);
  // DEL-05/07: the settled integration stays in the queue Git's results read (`services.reviews.list`): Git's own, naming the round's child.
  const restoredRow=composition.agentHost.reviews.list(f.projectId).find(row=>row.review_id===ready.review_id);
  assert.ok(restoredRow?.operation&&"source_run" in restoredRow.operation);assert.equal(restoredRow.plugin_id,"920e5488-c8d1-41dc-a336-5bcfd3581a69");
  assert.deepEqual(restoredRow.operation.source_run,source);
  assert.deepEqual(restoredRow.document.kind==="file-changes"?restoredRow.document.files.map(file=>[file.path,file.after_text]):[],[["note.txt","changed after review\n"],["z-legacy.cfg",null]]);
  await assert.rejects(composition.agentHost.reviews.respond({review_id:ready.review_id, version: readyReview.reference.version,decision:"approve",actor_id:"user"}), { code: "agent.review_already_decided" });assert.equal(parentCalls+childCalls,calls);
 }finally{if(!closed){await plugins.close();await elsewhere.close();}}
});

// Coding's 「用于下一轮」 (coordinator 2026-11-08): a session's rounds run in one of Git's worktrees of the output, and what they changed
// comes back the way a writer's does, reviewed file by file. The worktree is the one the round's frozen record names, never the caller's.
test("CODING-WORKTREE-05 CODING-WORKTREE-06 CODING-WORKTREE-08 a round that ran in a worktree Git made, never one of a writers round, brings what it wrote back to the output; a round in the output, or one whose worktree is not Git's, is refused",{timeout:120_000},async t=>{
 const f=await gitHomeHost(t),root=f.repo;
 await writeFile(path.join(root,"note.txt"),"base\n");f.git("add",".");f.git("commit","-qm","base");
 let calls=0;
 const modelEndpoint=await loopbackModel(t,async(_url,init)=>{
  const body=JSON.parse(init.body);
  // A file that exists is read before it is written.
  calls++;return !JSON.stringify(body.messages).includes("WRITE_NOTE")?response():calls===1?response("read",{path:"note.txt"}):calls===2?response("write",{path:"note.txt",text:"from the worktree\n"}):response();
 });
 await seedConfiguredModels(f.home,[{provider_id:"fixture",model_id:"fixture"}],modelEndpoint,f.withCatalog);
 const composition=f.agent;await composition.ready;
 const plugins=reviewPlugins(f.host,f.reference,path.join(f.root,"plugins.sqlite"),{reviewPorts:()=>composition.pluginReviews});
 const install_id=await plugins.start(CODING,reader,[READ,VCS]);
 registerCodingAgent(f.home,install_id);
 const reads=plugins.actions(CODING);
 try{
  // Made straight from the writers dialog, never assigned to a writer.
  const made=await gitWorktree(composition,reads,f.workspaceId),treeRoot=made.canonical_path;
  const output={workspace_id:f.workspaceId,canonical_path:root,realpath_verified:true,display_name:"Parent"};
  const adapter=composition.agentHost.adapter("prologue"),owner={project_id:f.projectId,plugin_id:CODING,install_id,actor_id:LOCAL_PERSON_ACTOR_ID};
  const authority={manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root],worktrees:async()=>[{worktree_id:made.worktree_id,canonical_path:treeRoot}],
   directories:{revision:"directories-1",default:output,folders:[{...output,access:"read_write" as const}],instructions_trusted:false}};
  const session=await adapter.createSession({...owner,title:"worktree"});
  // CODING-WORKTREE-05: the round runs in the worktree and writes there; the folder itself is untouched.
  const inTree=await composition.agentHost.start("prologue",{...owner,session,directory:{canonical_path:treeRoot,realpath_verified:true},role_id:"writer",task:"WRITE_NOTE in note.txt"},authority);
  await settleRound(composition,f.projectId,inTree.ref);
  assert.equal(await readFile(path.join(treeRoot,"note.txt"),"utf8"),"from the worktree\n");assert.equal(await readFile(path.join(root,"note.txt"),"utf8"),"base\n");
  assert.deepEqual((await adapter.read(inTree.ref)).frozen.directories?.execution,{kind:"worktree",worktree_id:made.worktree_id});
  // CODING-WORKTREE-06: a worktree made straight from the dialog, never a writer's, is read as a child's would be: named by the session and
  // that round alone, as it is now.
  const source={session_id:session.session_id,run_id:inTree.ref.run_id};
  const view=await reads.invoke(gitActions.integrationRead,source);
  assert.deepEqual([view.workspace_id,view.worktree_id,view.source_path],[f.workspaceId,made.worktree_id,treeRoot]);
  assert.equal(view.files[0]!.after_text,"from the worktree\n");assert.equal(view.files[0]!.selectable,true);
  // CODING-WORKTREE-08: a round that ran in the folder itself has nothing to bring back; a round whose record names a worktree Git does not
  // have for this project (another one, or one gone) is refused, whatever the caller says.
  const inOutput=await composition.agentHost.start("prologue",{...owner,session,directory:{canonical_path:root,realpath_verified:true},role_id:"reader",task:"look around"},authority);
  await settleRound(composition,f.projectId,inOutput.ref);
  await assert.rejects(reads.invoke(gitActions.integrationRead,{session_id:session.session_id,run_id:inOutput.ref.run_id}),refusal("git.writer.source_missing","git.error.writer.not-worktree"));
  // Naming the worktree in the input does not make it the round's: only the round's record says where it ran.
  await assert.rejects(reads.invoke(gitActions.integrationRead,{session_id:session.session_id,run_id:inOutput.ref.run_id,worktree_id:made.worktree_id} as never),refusal("git.writer.source_missing","git.error.writer.not-worktree"),"the worktree named in the input is dropped, and the round's record still decides");
  // Since batch 109-2 the platform hands Git the round's frozen folder, and Git takes it only when it is a worktree it made for this output:
  // a record that places the round in another repository (here another project's output) is refused.
  const stray=(await f.project("stray")).repo;
  const recorded=adapter.read.bind(adapter),elsewhere=t.mock.method(adapter,"read",async(ref:Parameters<typeof recorded>[0])=>{const run=await recorded(ref);
   return {...run,frozen:{...run.frozen,directory:{canonical_path:stray,realpath_verified:true as const},directories:{...run.frozen.directories!,execution:{kind:"worktree" as const,worktree_id:"elsewhere"}}}};});
  await assert.rejects(reads.invoke(gitActions.integrationRead,source),{code:"git.writer.workspace_unavailable"});
  elsewhere.mock.restore();
  // CODING-WORKTREE-05: what the person approves lands in the output, and the worktree stays (nothing removes it; switching the session
  // back to the output is CODING-WORKTREE-07, tests/coding-writer-assignments-http.test.ts).
  const asked=await reads.invoke(gitActions.integrationPrepare,{...source,files:view.files.map(f=>({path:[...f.path],revision:f.revision!})),operation_id:randomUUID()});
  const askedReview=composition.agentHost.reviews.get(asked.review_id)!;
  assert.ok(askedReview.operation&&"source_run" in askedReview.operation&&askedReview.operation.source_run?.run_id===inTree.ref.run_id&&askedReview.operation.source_run.subagent_id===undefined,"the review names the round, with no child");
  await composition.agentHost.reviews.respond({review_id:asked.review_id, version: askedReview.reference.version,decision:"approve",actor_id:"user"});
  assert.equal(composition.agentHost.reviews.receipt(asked.review_id)?.effect_settled,true);
  assert.equal(await readFile(path.join(root,"note.txt"),"utf8"),"from the worktree\n");
  assert.equal(f.worktrees(),2,"the worktree is kept");
  // DEL-02/07: Git's results report the worktree integration with no subagent_id, which Coding excludes from per-round change sets.
  const wtRow=(await reads.invoke(gitActions.integrationResults,{})).find(row=>row.review_id===asked.review_id);
  assert.ok(wtRow&&wtRow.outcome==="succeeded"&&wtRow.source?.subagent_id===undefined&&wtRow.source?.run_id===inTree.ref.run_id);
 }finally{await plugins.close();}
});

// A worktree Git made lies beside the folder it came from, so the folder is what the person allowed; the worktree itself is no folder of the project.
test("C-03 after a restart a subtask goes on in the worktree Git made for it, and not while that worktree or its folder is gone or refused",{timeout:120_000},async t=>{
 const started=keepCodingStarts(t),f=await gitHomeHost(t,{plugins:["git","coding"].map(builtinPluginUuid),pluginManifests:[codingManifest]}),root=f.repo;
 await writeFile(path.join(root,"note.txt"),"base\n");f.git("add",".");f.git("commit","-qm","base");
 let parentCalls=0,childCalls=0,workspace="";const read:string[]=[];
 const modelEndpoint=await loopbackModel(t,async(_url,init)=>{
  const body=JSON.parse(init.body),messages=JSON.stringify(body.messages);
  if(messages.includes("CHILD_TASK")){childCalls++;if(!messages.includes("GO_ON"))return response();if(!messages.includes("tool_result"))return response("read",{path:"note.txt"});read.push(messages);return response();}
  const character=JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];assert.ok(character);
  return ++parentCalls===1?response("dispatch-subagent",{instruction:"CHILD_TASK look at note.txt",tools:["read"],workspace,character,idempotencyKey:"child",background:false}):response();
 });
 await seedConfiguredModels(f.home,[{provider_id:"fixture",model_id:"fixture"}],modelEndpoint,f.withCatalog);
 let composition=f.agent;await composition.ready;
 const {install_id,actions}=await enabledCoding(f,started),tree=await gitWorktree(composition,actions,f.workspaceId);
 workspace=tree.worktree_id;await writeFile(path.join(tree.canonical_path,"note.txt"),"in the worktree\n");
 const owner={project_id:f.projectId,plugin_id:CODING,install_id,actor_id:LOCAL_PERSON_ACTOR_ID},directory={canonical_path:root,realpath_verified:true};
 const session=await composition.agentHost.adapter("prologue").createSession({...owner,title:"worktree child"});
 const {ref}=await composition.agentHost.start("prologue",{...owner,session,directory,role_id:"writers",task:"delegate once",subagent_workspaces:[{worktree_id:workspace,directory:{canonical_path:tree.canonical_path,realpath_verified:true}}]},
  {manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root],worktrees:async()=>[{worktree_id:workspace,canonical_path:tree.canonical_path}]});
 await settleRound(composition,f.projectId,ref);
 // The next start of the computer, with the catalog the web server holds, and the person opening the project again.
 const next=await f.restart();await next.host.ensureWebCatalog(f.home,openMolisWorkProjectCatalog).warm();
 composition=next.agent;await composition.ready;await next.host.actionClient(f.reference).discover(f.person);
 const children=composition.agentHost.adapter("prologue").subagents!,[child]=await children.list(ref),text="GO_ON and read note.txt again";assert.ok(child?.child_run);
 const goOn=(request_id:string)=>inAssistantPage("en",()=>children.command!(ref,child.subagent_id,{kind:"continue",request_id,child_run:child.child_run!,text},{actor_id:LOCAL_PERSON_ACTOR_ID,original_text:text,execution:{}}));
 const refused={state:"not-applied",reason:pageText("en")("workbench.prologue.error.subtask-folder")},calls=childCalls;
 for(const gone of [tree.canonical_path,root]){
  const aside=path.join(f.root,"aside");await rename(gone,aside);
  assert.deepEqual(await goOn("while-gone-"+path.basename(gone)),refused);await rename(aside,gone);
 }
 const service=next.host.permissions!.service,decider={principal:f.person.principal,project_id:f.projectId};
 const {grantId}=await service.recordGrant(decider,{scope:{kind:"partition",partitionId:f.projectId},subjectKey:subjectKeyOf({kind:"assistant"}),capability:capability.dirRead(f.workspaceId),origin:"explicit_grant",effect:"deny"});
 assert.deepEqual(await goOn("while-refused"),refused,"what the person refused of the folder is refused of its worktree");
 await service.revoke(decider,grantId);
 assert.equal(childCalls,calls,"nothing ran");
 assert.equal((await goOn("after-restart")).state,"applied");
 const state=async()=>(await children.list(ref))[0]!.state;
 for(const deadline=Date.now()+60_000;await state()==="running";await new Promise(done=>setTimeout(done,20)))assert.ok(Date.now()<deadline,"the subtask must end");
 assert.equal(await state(),"completed");
 assert.match(read.at(-1)??"",/in the worktree/,"it works in its own worktree");
});

test("P2-1b holdCommandWorkspace handles missing permissions safely and maps vanished directories to ActionError(actions.conflict)", { timeout: 60_000 }, async t => {
 const f = await gitHomeHost(t), root = f.repo;
 await f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).warm();
 const conflict = { code: "actions.conflict", text_key: "workbench.agent-review.error.command-location-changed" };

 // 1. Missing permissions or missing verdict fails closed (`undefined`) without throwing a TypeError.
 const hostWithoutPermissions = Object.create(f.host, { permissions: { value: undefined } });
 assert.equal(await holdCommandWorkspace(hostWithoutPermissions, f.projectId, f.workspaceId, root), undefined);
 const hostWithUndefinedCheck = Object.create(f.host, {
  permissions: { value: { service: { check: () => undefined } } },
 });
 assert.equal(await holdCommandWorkspace(hostWithUndefinedCheck, f.projectId, f.workspaceId, root), undefined);

 // 2. When the directory vanishes after holding (or before initial check), assertCurrent/beforeEffect throw coded actions.conflict instead of raw ENOENT.
 const held = await holdCommandWorkspace(f.host, f.projectId, f.workspaceId, root);
 assert.ok(held, "existing authorized workspace is held");
 const aside = path.join(f.root, "workspace-aside");
 await rename(root, aside);
 try {
  assert.throws(() => held.assertCurrent(), conflict);
  await assert.rejects(held.beforeEffect(), conflict);
  await assert.rejects(holdCommandWorkspace(f.host, f.projectId, f.workspaceId, root), conflict);
 } finally {
  await rename(aside, root);
 }
 assert.doesNotThrow(() => held.assertCurrent());
 await held.beforeEffect();

 // 3. Explicit dir:read denial causes assertCurrent to throw coded actions.conflict and fresh holds to return undefined.
 const service = f.host.permissions!.service, decider = { principal: f.person.principal, project_id: f.projectId };
 const { grantId } = await service.recordGrant(decider, {
  scope: { kind: "partition", partitionId: f.projectId },
  subjectKey: subjectKeyOf({ kind: "assistant" }),
  capability: capability.dirRead(f.workspaceId),
  origin: "explicit_grant",
  effect: "deny",
 });
 assert.throws(() => held.assertCurrent(), conflict);
 assert.equal(await holdCommandWorkspace(f.host, f.projectId, f.workspaceId, root), undefined);
 await service.revoke(decider, grantId);
 assert.doesNotThrow(() => held.assertCurrent());
});
