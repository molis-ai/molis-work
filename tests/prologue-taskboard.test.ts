import { compactionAnswer } from "./fixtures/compaction.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import { randomUUID } from "node:crypto";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import type { AgentRunRef, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";

const response = (text: string, tool?: {name:string; input:unknown}) => {
  const events: string[] = [], emit=(type:string,value:any)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value})}\n\n`);
  emit('message_start',{message:{id:'fixture',type:'message',role:'assistant',model:'fixture',content:[],usage:{input_tokens:30,output_tokens:0}}});
  if(tool) emit('content_block_start',{index:0,content_block:{type:'tool_use',id:'call-'+Math.random(),name:tool.name,input:tool.input}});
  else {emit('content_block_start',{index:0,content_block:{type:'text',text:''}});emit('content_block_delta',{index:0,delta:{type:'text_delta',text}});}
  emit('content_block_stop',{index:0});emit('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn'},usage:{output_tokens:8}});emit('message_stop',{});
  return new Response(events.join(''),{headers:{'content-type':'text/event-stream'}});
};

const boardAdapter = (root: string, endpoint: string) => createPrologueNodeAdapter({
  budgets: DEFAULT_ASSISTANT_BUDGETS,
  permissions: testPermissionService(), boardPermission: sameProjectBoards,
  app: { appId: "60b14a55-d147-43c6-bb07-01a4e6ae4aaf", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
  reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
  modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
  resolveCredential: () => "test-only",
});

test("a step the plan leaves to the person is theirs from the start: the round works around it, cannot take it up, and goes on once they have answered", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-person-step-")), home = await mkdtemp(join(tmpdir(), "molis-plan-register-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const run = Promise.withResolvers<AgentRunRef>();
  const seen: string[] = [];
  let turn = 0, taken = "", told = "";
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    const board = (await adapter.read(await run.promise)).step_board!, last = JSON.stringify(body.messages.at(-1)), cell = (id: string) => `plan-${board.plan}.${id}`;
    const open = (id: string) => response("", { name: "board-open", input: { node: cell(id) } });
    const report = (id: string, state: string, note: string) => response("", { name: "board-report", input: { board: board.taskboard_id, node: cell(id), version: Number(/at version (\d+)/.exec(last)?.[1]), state, note } });
    switch (++turn) {
      case 1: seen.push(JSON.stringify(body.messages)); return open("ask-2");
      case 2: taken = last; return open("step-1");
      case 3: return report("step-1", "succeeded", "Read both");
      case 4: return open("step-7");
      case 5: told = last; return response("The next step waits for your answer.");
      // The round after they answered.
      case 6: seen.push(JSON.stringify(body.messages)); return open("step-7");
      case 7: return report("step-7", "succeeded", "Kept the old addresses");
      default: return response("Done.");
    }
  });
  const adapter = await boardAdapter(root, endpoint);
  try {
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const host = new AgentHost({ prompts: await registeredCodingPrompts(home, owner.plugin_id), permissions: testPermissionService() }); host.register(adapter);
    const directory = { canonical_path: root, realpath_verified: true }, session = await adapter.createSession({ ...owner, title: "Answer" });
    // Names, not positions: what was taken out or moved leaves the others theirs.
    const plan = { source: { version_uuid: randomUUID() }, title: "Replace the page", steps: [
      { id: "step-1", title: "Read the old page", depends_on: [] }, { id: "ask-2", title: "Keep old addresses?", depends_on: [], held_by: "person" as const },
      { id: "step-7", title: "Move the addresses", acceptance: "They still open", depends_on: ["step-1", "ask-2"] }] };
    const start = (execution_plan: unknown, more: object = {}) => host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Replace it.", execution_plan, ...more,
      text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] } as never, { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    const [first, ask, last] = plan.steps;
    for (const steps of [[first, { ...ask, id: "step-1" }, last], [{ ...first, id: "user-1" }, ask, last], [{ ...first, id: "1" }, ask, last], [first, { ...ask, held_by: "assistant" }, last], [{ ...first, acceptance: " " }, ask, last]])
      await assert.rejects(start({ ...plan, steps }), { code: "agent.plan_not_admitted" }, JSON.stringify(steps[0]));
    assert.equal(turn, 0);
    const ended = (ref: AgentRunRef) => until(async () => { const view = await adapter.read(ref); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
    const started = await start(plan); run.resolve(started.ref);
    const done = await ended(started.ref);
    assert.match(seen[0]!, /Keep old addresses\?.{0,40}owner: user/u, "it is the person's, and the round is told so");
    assert.match(taken, /TASKBOARD_/, taken);
    assert.match(told, /TASKBOARD_/, told);
    assert.deepEqual(done.step_board!.nodes.map(node => [node.id, node.state, node.owner?.kind]), [["step-1", "succeeded", "session"], ["ask-2", "ready", "person"], ["step-7", "not-started", "session"]]);
    assert.equal(done.step_board!.terminal, false);
    await adapter.collaboration!.revise(session.session_id, { kind: "resolve", node: "plan-1.ask-2", state: "succeeded", note: "Yes, for a year" }, "user");
    const next = await start(plan, { continue_plan_of: started.ref.run_id }), finished = await ended(next.ref);
    assert.match(seen[1]!, /Yes, for a year/, "what they answered is where the round starts from");
    assert.equal(finished.step_board!.terminal, true, JSON.stringify(finished.step_board));
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

// Compaction keeps the plan the round opened with and the receipt of a state-changing board-open; what was read goes.
// A result too long to stand whole becomes a reference and needs no summary; shorter ones are only let go by one.
for (const { lines, summarised } of [{ lines: 400, summarised: false }, { lines: 150, summarised: true }])
test(`after compaction a held step still requires an explicit version, and a fresh read lets the round report (${summarised ? "a summary" : "a reference"})`, { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-compacted-board-"));
  // Enough text that reading either takes the round past the compaction threshold below. What the model has not been sent yet is never
  // compacted, so the second read is what lets the first one go.
  for (const name of ["evidence", "appendix"]) await writeFile(join(root, `${name}.txt`), Array.from({ length: lines }, (_, line) => `${name} line ${line}: ${"the draft cites its sources and each one checks out. ".repeat(3)}`).join("\n"));
  const run = Promise.withResolvers<AgentRunRef>();
  let compactions = 0, heldVersion: number | undefined, freshVersion: number | undefined;
  let phase: "open" | "work" | "reread" | "report" | "done" = "open";
  let beforeStale: AgentStepBoard, afterStale: AgentStepBoard;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) { compactions++; return response(snapshot); }
    const board = (await adapter.read(await run.promise)).step_board!;
    const cell = `plan-${board.plan}.${board.nodes[0]!.id}`;
    const messages = JSON.stringify(body.messages);
    const report = (version: number | undefined, note: string) =>
      response("", { name: "board-report", input: { board: board.taskboard_id, node: cell, ...(version === undefined ? {} : { version }), state: "succeeded", note } });
    switch (phase) {
      case "open":
        assert.ok(messages.includes("BEGIN_PLAN_"), "the opening request includes the plan snapshot");
        phase = "work";
        return response("", { name: "board-open", input: { node: cell } });
      case "work":
        if (heldVersion === undefined) {
          heldVersion = board.version;
          return response("", { name: "read", input: { path: "evidence.txt" } });
        }
        if (!messages.includes("appendix line 0:")) {
          assert.ok(messages.includes("evidence line 0:"), "the model reads what it asked for before any of it is compacted");
          return response("", { name: "read", input: { path: "appendix.txt" } });
        }
        assert.ok(messages.includes(`version ${heldVersion}`) && messages.includes(cell), "the board-open receipt survives compaction");
        assert.ok(messages.includes("BEGIN_PLAN_"), "the plan the round opened with stays whole");
        assert.ok(!messages.includes("evidence line 0:"), "the evidence it had read was compacted away");
        beforeStale = board; phase = "reread";
        return report(undefined, "Missing the required version");
      case "reread":
        afterStale = board; phase = "report";
        return response("", { name: "board-read", input: { board: board.taskboard_id } });
      case "report":
        freshVersion = board.version; phase = "done";
        assert.ok(JSON.stringify(body.messages.at(-1)).includes(`version ${freshVersion}`), "board-read returned the current version");
        return report(freshVersion, "Verified after reading the board again");
      default: return response("Verified the draft.");
    }
  });
  // The Coding Agent's own compaction, at a threshold this round crosses once it has read the evidence.
  const manifest = { ...codingAgentManifest, conversation: { full: { ...codingAgentManifest.conversation!.full, window_ratio: 0.05 } } };
  let adapter = await boardAdapter(root, endpoint);
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Compacted" });
    const plan = { source: { version_uuid: randomUUID() }, title: "Check evidence", steps: [{ id: "step-1", title: "Check", acceptance: "Every source checks out" }] };
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Check the evidence.", execution_plan: plan,
      text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] },
      { manifest, prompts: codingPrompts, authorizedDirectories: [root] });
    run.resolve(started.ref);
    const done = await until(async () => {
      const view = await adapter.read(started.ref);
      return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined;
    });
    assert.equal(done.phase, "completed", done.stop_reason);
    assert.equal(compactions > 0, summarised, "the round's context was compacted the way its length calls for");
    assert.equal(heldVersion, beforeStale!.version);
    assert.deepEqual(done.activity.filter(call => call.name === "board-report" && call.state === "failed").map(call => call.error_code), ["TOOL_ARGUMENTS_INVALID"]);
    assert.deepEqual(afterStale!, beforeStale!, "the refused report saved nothing");
    assert.equal(afterStale!.nodes[0]!.state, "running");
    assert.equal(freshVersion, afterStale!.version, "reading the board again gives its current version");
    assert.equal(done.step_board!.nodes[0]!.state, "succeeded");
    assert.deepEqual(done.step_board!.nodes[0]!.reports.map(item => item.note), ["Verified after reading the board again"]);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test('confirmed step graphs use scoped SDK reports, dependency/version guards and durable original state', {timeout:45_000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'molis-step-board-'));await writeFile(join(root,'sample.txt'),'ORIGINAL PLAN EVIDENCE');
  let stage='success',turn=0,asked=0,calls=0,firstBoard='',currentBoard='',firstPrefix='';
  const modelEndpoint = await loopbackModel(t, async(_url:unknown,init:RequestInit)=>{
    calls++;const body=JSON.parse(typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array));
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    turn++;
    const system=JSON.stringify(body.system),messages=JSON.stringify(body.messages);
    // The user's B (specs/prologue-adoption §4.6.10): a round's plan is on the project's board, in its session's block,
    // its steps named with the plan's prefix.
    const board=system.match(/Confirmed plan on conversation board (\S+):/)?.[1],prefix=system.match(/cells (plan-\d+)\./)?.[1];
    if (stage === "ordinary") {
      assert.equal(board, undefined);
      const tools = body.tools.map((tool: { name: string }) => tool.name);
      assert.ok(tools.includes("board-read") && tools.includes("board-report"), "the conversation still owns its board");
      if (turn === 1) return response("", { name: "board-report", input: {
        board: firstBoard, node: `${firstPrefix}.step-1`, version: 1, state: "running", note: "must not change another conversation",
      } });
      assert.match(JSON.stringify(body.messages.at(-1)), /TASKBOARD_NOT_BOUND/);
      return response("Ordinary task has no confirmed plan.");
    }
    assert.ok(board&&prefix,system);currentBoard=board;
    const version=Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1]||1);
    const report=(step:string,state:string,note:string,v=version)=>response('',{name:'board-report',input:{board,node:`${prefix}.${step}`,state,note,version:v}});
    // A round holds one cell at a time: it takes a step up (board-open, which starts it) before it reports on it.
    const open=(step:string)=>response('',{name:'board-open',input:{node:`${prefix}.${step}`}});
    if(stage==='success'){
      firstBoard=board;firstPrefix=prefix;
      if(turn===1)return response('',{name:'board-read',input:{board}});
      if(turn===2)return open('step-1');
      if(turn===3)return response('',{name:'read',input:{path:'sample.txt'}});
      if(turn===4){assert.match(messages,/ORIGINAL PLAN EVIDENCE/);return report('step-1','succeeded','实际读取内容为 ORIGINAL PLAN EVIDENCE');}
      if(turn===5)return open('step-2');
      if(turn===6)return report('step-2','blocked','等待明确第二步的完成依据');
      if(turn===7)return report('step-2','ready','从原材料核对后阻塞已解除');
      if(turn===8)return report('step-2','running','重新核对第二步');
      if(turn===9)return report('step-2','succeeded','第二步已按原材料核对，无文件修改');
      return response('Both steps reported. User acceptance pending.');
    }
    if(stage==='guards'){
      // A report against another conversation's board is refused before any step can change.
      if(turn===1)return response('',{name:'board-read',input:{board}});
      if(turn===2)return response('',{name:'board-report',input:{board:firstBoard,node:`${firstPrefix}.step-1`,state:'failed',note:'not mine',version}});
      if(turn===3){assert.match(JSON.stringify(body.messages.at(-1)),/TASKBOARD_NOT_BOUND/);return open('step-2');}
      if(turn===4)return response('',{name:'board-read',input:{board}});
      if(turn===5)return open('step-1');
      if(turn===6)return report('step-1','succeeded','过期版本不能保存',1);
      if(turn===7)return response('',{name:'board-read',input:{board}});
      if(turn===8)return report('step-1','failed','证据不足，保留失败');
      return response('The run ended, but steps did not succeed.');
    }
    if(stage==='same-session'){
      // The session's earlier plan is the person's to take up again: a later round cannot report on it.
      if(turn===1)return response('',{name:'board-report',input:{board:firstBoard,node:`${firstPrefix}.step-1`,version,state:'running',note:'old run must not change'}});
      if(turn===2){assert.match(JSON.stringify(body.messages.at(-1)),/TASKBOARD_NOT_BOUND/);return open('step-1');}
      // Its own copy of the plan is what this round is kept to: it sets that aside before it ends.
      if(turn===3)return report('step-1','blocked','旧计划不能改，等本人决定');
      return response('Old run graph denied.');
    }
    if(stage==='interrupted'){
      const own=++asked;
      if(own===1)return response('',{name:'board-read',input:{board}});
      if(own===2)return open('step-1');
      return new Promise<Response>((_resolve,reject)=>{const abort=()=>reject(new DOMException('Stopped','AbortError'));if(init.signal?.aborted)abort();else init.signal?.addEventListener('abort',abort,{once:true});});
    }
    throw new Error(stage);
  });
  const make = () => boardAdapter(root, modelEndpoint);
  let adapter=await make();
  const owner={project_id:'b',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'i',actor_id:'user'},directory={canonical_path:root,realpath_verified:true};
  const plan={source:{version_uuid:randomUUID()},title:'Original plan',steps:[{id:'step-1',title:'读取 sample.txt',acceptance:'内容为 ORIGINAL PLAN EVIDENCE'},{id:'step-2',title:'核对材料',acceptance:'记录结果，不修改文件'}]};
  const material={material_id:'plan',source_version_uuid:plan.source.version_uuid,title:plan.title,text:JSON.stringify(plan)};
  try{
    const host=new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });host.register(adapter);const authority={manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root]};
    const session=await adapter.createSession({...owner,title:'Original'}),other=await adapter.createSession({...owner,title:'Other'});
    const request=(at=session)=>({...owner,session:at,directory,role_id:'builder',task:'Follow original steps.',execution_plan:plan,text_materials:[material]});
    const finish=async(ref:any)=>{const deadline=Date.now()+20_000;for(;;){const view=await adapter.read(ref);if(['completed','failed','stopped','cancelled'].includes(view.phase))return view;if(Date.now()>deadline)throw new Error('Timeout '+JSON.stringify(view));await new Promise(resolve=>setTimeout(resolve,10));}};
    await assert.rejects(host.start('prologue',{...request(),text_materials:[]},authority),{ code: "agent.plan_not_admitted", text_key: "workbench.agent-host.error.plan-invalid" });
    await assert.rejects(host.start('prologue',{...request(),role_id:'reader'},authority),{ code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.plan-tools" });
    assert.equal(calls,0);
    const first=await host.start('prologue',request(),authority);const done=await finish(first.ref);
    assert.equal(done.phase,'completed',JSON.stringify(done));assert.equal(turn,10);
    assert.equal(done.step_board?.terminal,true);assert.deepEqual(done.step_board?.nodes.map(node=>node.state),['succeeded','succeeded']);
    assert.match(done.step_board!.nodes[0].reports.at(-1)!.note,/ORIGINAL PLAN EVIDENCE/);
    // Taking a step up (board-open) starts it without a note; what the round reported on step-2 is these four, in order.
    assert.deepEqual(done.step_board!.nodes[1].reports.map(report=>report.note),['等待明确第二步的完成依据','从原材料核对后阻塞已解除','重新核对第二步','第二步已按原材料核对，无文件修改']);
    assert.equal(done.frozen.budget, null, "a plan brings no turn limit either");assert.deepEqual(done.frozen.execution_plan,plan);
    stage='guards';turn=0;const second=await host.start('prologue',request(other),authority);const failedSteps=await finish(second.ref);
    assert.equal(failedSteps.phase,'completed',JSON.stringify(failedSteps));
    // Each conversation has its own board (rc.4 swap): the other conversation's plan is on its board, not the first one's,
    // and cell ids are counted per board.
    assert.notEqual(currentBoard,firstBoard,'one board per conversation');
    assert.deepEqual(failedSteps.step_board?.nodes.map(node=>node.state),['failed','not-started']);
    // Taking step-1 up adds no note, and the stale-version report saved nothing: step-1's one note is the failure.
    assert.deepEqual(failedSteps.step_board!.nodes[0].reports.map(report=>report.note),['证据不足，保留失败']);assert.equal(failedSteps.step_board!.nodes[1].reports.length,0);
    assert.deepEqual((await adapter.read(first.ref)).step_board,done.step_board,'foreign read or writes never change the old graph');
    stage='same-session';turn=0;const third=await host.start('prologue',request(),authority);assert.equal((await finish(third.ref)).phase,'completed');
    assert.deepEqual((await adapter.read(first.ref)).step_board,done.step_board);
    stage='ordinary';turn=0;const ordinary=await host.start('prologue',{...request(other),execution_plan:undefined,text_materials:[]},authority);const ordinaryDone = await finish(ordinary.ref);
    assert.equal(ordinaryDone.phase, "completed");
    assert.equal(ordinaryDone.step_board, undefined);
    assert.equal(turn, 2);
    assert.deepEqual((await adapter.read(first.ref)).step_board, done.step_board);
    assert.deepEqual((await adapter.read(second.ref)).step_board, failedSteps.step_board);
    await assert.rejects(adapter.read({...first.ref,session_id:other.session_id}),{ code: "agent.run_unknown", text_key: "common.error.invalid" });
    stage='interrupted';turn=0;const interrupted=await host.start('prologue',request(other),authority);
    // Stop once the step is really running and the provider is inside the unfinished request.
    const deadline=Date.now()+10_000;while(asked<3||(await adapter.read(interrupted.ref)).step_board?.nodes[0]?.state!=='running'){if(Date.now()>deadline)throw new Error('provider did not enter the unfinished step');await new Promise(resolve=>setTimeout(resolve,10));}
    await adapter.control(interrupted.ref,{kind:'stop'});const stopped=await finish(interrupted.ref);
    assert.equal(stopped.phase,'stopped');assert.deepEqual(stopped.step_board?.nodes.map(node=>node.state),['running','not-started']);
    const count=calls;await adapter.close();adapter=await make();
    assert.deepEqual((await adapter.read(interrupted.ref)).step_board,stopped.step_board,'stop and restart never fabricate terminal step reports');
    assert.deepEqual((await adapter.read(first.ref)).step_board,done.step_board);assert.deepEqual((await adapter.read(second.ref)).step_board,failedSteps.step_board);
    assert.equal(calls,count,'restoring original boards never calls the provider or repeats tools');
  }finally{await adapter.close();await rm(root,{recursive:true,force:true});}
});
