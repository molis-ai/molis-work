import { codingWithChild } from "./fixtures/coding-child.js";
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
import { boardReport } from "./fixtures/board-report.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import type { AgentExecutionPlan, AgentRunRef, AgentRunView, AgentStepBoard } from "@molis-ai/molis-work-contracts/services/agent-host";

const response = (text: string, tool?: {name:string; input:unknown}) => {
  const events: string[] = [], emit=(type:string,value:Record<string, unknown>)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value})}\n\n`);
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

test("only step-progress from the current holder changes confirmed-plan progress, and only success completes the step", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-held-step-"));
  const home = await mkdtemp(join(tmpdir(), "molis-plan-register-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const run = Promise.withResolvers<AgentRunRef>();
  const note = "Review notes\nProgress (50%): draft checked";
  const basis = "Checked the draft\nand its references.";
  const progress = (step_id: string, percent: number, basis: string) => response("", { name: "step-progress", input: { step_id, percent, basis } });
  let afterNote: AgentStepBoard, afterRefusals: AgentStepBoard, afterHalf: AgentStepBoard, afterFull: AgentStepBoard;
  const sent: string[] = [];
  let offered: { description: string; input_schema: { properties: Record<string, { description: string }> } } | undefined;
  let turn = 0, boardVersion: number | undefined;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return response(snapshot);
    const ref = await run.promise;
    const board = (await adapter.read(ref)).step_board!;
    const [first, second] = board.nodes;
    const messages = JSON.stringify(body.messages);
    sent.push(messages);
    const cell = `plan-${board.plan}.${first!.id}`;
    // Keep the version shown by board-open and board-report. Step progress must not advance it.
    if (turn === 1 || turn === 2) {
      assert.ok(JSON.stringify(body.messages.at(-1)).includes(`version ${board.version}`));
      boardVersion = board.version;
    }
    const report = (state: string, text: string) => response("", { name: "board-report", input: { board: board.taskboard_id, node: cell, version: boardVersion, state, note: text } });
    switch (++turn) {
      case 1:
        offered = body.tools.find((tool: { name: string }) => tool.name === "step-progress");
        return response("", { name: "board-open", input: { node: cell } });
      case 2: return report("running", note);
      case 3:
        afterNote = board;
        return progress("missing", 50, "Unknown step");
      case 4: return progress(second!.id, 50, "Assigned to this session, but not held");
      case 5: return progress(first!.id, 101, basis);
      case 6: return progress(first!.id, 25, " ");
      case 7:
        afterRefusals = board;
        return progress(first!.id, 50, basis);
      case 8:
        afterHalf = board;
        return progress(cell, 100, "All checks passed");
      case 9:
        afterFull = board;
        return report("succeeded", "Verified");
      // The round is kept to its plan: the second step waits for the person, and it says so before it ends.
      case 10: return response("", { name: "board-open", input: { node: `plan-${board.plan}.${second!.id}` } });
      case 11: return response("", { name: "board-report", input: { board: board.taskboard_id, node: `plan-${board.plan}.${second!.id}`, version: Number(/at version (\d+)/.exec(JSON.stringify(body.messages.at(-1)))?.[1]), state: "blocked", note: "Waiting for someone to take the draft" } });
      default: return response("Verified the draft.");
    }
  });
  let adapter = await boardAdapter(root, endpoint);
  try {
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const prompts = await registeredCodingPrompts(home, owner.plugin_id);
    const host = new AgentHost({ prompts, permissions: testPermissionService() }); host.register(adapter);
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Progress" });
    const plan = { source: { version_uuid: randomUUID() }, title: "Check draft",
      steps: [{ id: "step-1", title: "Check", acceptance: "Verified draft" }, { id: "step-2", title: "Hand back", acceptance: "Draft returned" }] };
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Verify the draft.", execution_plan: plan,
      text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] },
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    run.resolve(started.ref);
    const done = await until(async () => {
      const view = await adapter.read(started.ref);
      return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined;
    });
    assert.equal(done.phase, "completed", done.stop_reason);
    assert.ok(offered, "the model was offered the progress tool");
    const fields = offered.input_schema.properties;
    const base = prompts.uses("system:agent-host/taskboard");
    assert.equal(base.length, 1);
    for (const [id, description] of [["tool.progress", offered.description], ["tool.progress.step", fields.step_id!.description],
      ["tool.progress.basis", fields.basis!.description]] as const) {
      assert.deepEqual(prompts.uses(`system:agent-host/${id}`).map(row => row.call_id), [base[0]!.call_id], id);
      assert.equal(description, prompts.inForce("system:agent-host", id).body);
    }
    assert.equal(prompts.uses("system:agent-host/tool.submit-result").length, 0);
    for (const why of ["recorded", "missing", "unheld", "invalid", "session"]) {
      const id = "tool.progress." + why;
      const text = prompts.inForce("system:agent-host", id).body;
      const seen = sent.some(messages => messages.includes(text));
      if (why === "recorded" || why === "unheld") assert.ok(seen, id);
      assert.deepEqual(prompts.uses(`system:agent-host/${id}`).map(row => row.call_id), seen ? [base[0]!.call_id] : [], id);
    }
    assert.equal(afterNote!.nodes[0]!.reports.at(-1)?.note, note);
    assert.equal(afterNote!.nodes[0]!.progress, undefined);
    assert.deepEqual(afterRefusals!, afterNote!);
    assert.deepEqual(done.activity.filter(call => call.name === "step-progress" && call.state === "failed").map(call => call.error_code),
      ["TASKBOARD_NOT_FOUND", "TASKBOARD_NOT_BOUND", "TOOL_ARGUMENTS_INVALID", "TOOL_ARGUMENTS_INVALID"]);
    assert.equal(afterHalf!.nodes[0]!.progress, 0.5);
    assert.equal(afterHalf!.nodes[0]!.progress_basis, basis);
    assert.equal(afterFull!.nodes[0]!.state, "running");
    assert.equal(afterFull!.nodes[0]!.progress, 0.99);
    assert.equal(done.step_board!.nodes[0]!.progress, 1);
    assert.equal(done.step_board!.nodes[0]!.progress_basis, "All checks passed");
    await adapter.close();
    adapter = await boardAdapter(root, endpoint);
    assert.deepEqual((await adapter.read(started.ref)).step_board, done.step_board);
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
      assert.ok(!tools.includes("step-progress"), "no confirmed-plan progress tool");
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
    const finish=async(ref:AgentRunRef)=>{const deadline=Date.now()+20_000;for(;;){const view=await adapter.read(ref);if(['completed','failed','stopped','cancelled'].includes(view.phase))return view;if(Date.now()>deadline)throw new Error('Timeout '+JSON.stringify(view));await new Promise(resolve=>setTimeout(resolve,10));}};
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

type CoordBlock = { type?: string; text?: string; content?: unknown };
type CoordBody = { system: unknown; messages: Array<{ role: string; content: string | CoordBlock[] }> };
const coordBodyOf = (init: RequestInit): CoordBody => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
const coordOpening = (message: CoordBody["messages"][number]) => typeof message.content === "string" ? message.content : message.content.map(block => block.text ?? block.content ?? "").join("");
const coordVersionIn = (messages: string) => Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1] ?? 1);
const coordPlaceIn = (system: string) => ({ board: system.match(/Confirmed plan on conversation board (\S+):/)![1]!, prefix: system.match(/cells (plan-\d+)\./)![1]! });
const coordLastResult = (body: CoordBody) => JSON.stringify([...body.messages].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === "tool_result")) ?? "");
const coordUntil = async (what: string, check: () => boolean | Promise<boolean>, ms = 20_000) => {
  for (const deadline = Date.now() + ms; !(await check());) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
};
const coordPlanOf = (file: string) => ({ source: { version_uuid: randomUUID() }, title: `改 ${file}`, steps: [{ id: "step-1", title: `改 ${file}`, acceptance: `${file} 的测试通过` }] });
const coordMaterialOf = (one: AgentExecutionPlan) => ({ material_id: "plan", source_version_uuid: one.source.version_uuid, title: one.title, text: JSON.stringify(one) });

test("PA-11 (slice): a coordinator's yielded child reports the step it was handed and the wait is satisfied; another project's board and a step the coordinator does not hold are refused", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-coordinator-board-"));
  const seen: Record<string, string[]> = {};
  let other = { board: "", prefix: "" }, peer = { board: "", prefix: "" }, mine = "", step = "", board = "", character = "";
  let outsideRead = "", unheldReport = "", peerReport = "", opened = "", endedReport = "", childReport = "";
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = coordBodyOf(init), messages = JSON.stringify(body.messages), system = JSON.stringify(body.system);
    const who = body.messages.filter(message => message.role === "user").map(coordOpening).reverse().map((text: string) => text.match(/^(OTHER|PEER|COORD|NEXT|CHILD)_/)?.[1]).find(Boolean);
    if (!who) return response("其他。");
    const turn = (seen[who] ??= []).push(messages);
    if (who === "OTHER" || who === "PEER") {
      if (turn === 1) { const place = coordPlaceIn(system); if (who === "OTHER") other = place; else peer = place; }
      const { prefix } = who === "OTHER" ? other : peer, held = `${prefix}.step-1`;
      return turn === 1 ? response("", { name: "board-open", input: { node: held } }) : turn === 2 ? response("", boardReport(messages, held, "blocked", "等本人说接着做")) : response("先停在这里。");
    }
    if (who === "COORD") {
      if (turn === 1) {
        character = system.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)![0];
        mine = (messages + system).match(/Conversation board: (\S+)\. Project board:/)![1]!;
        return response("", { name: "board-read", input: { board: other.board } });
      }
      if (turn === 2) { outsideRead = coordLastResult(body); return response("", { name: "board-report", input: { board: peer.board, node: `${peer.prefix}.step-1`, state: "failed", note: "替它报失败", version: 1 } }); }
      if (turn === 3) { unheldReport = coordLastResult(body); return response("", { name: "board-open", input: { id: "look", title: "读 README", onFailure: "fail-dependents" } }); }
      if (turn === 4) { opened = coordLastResult(body); return response("", { name: "board-report", input: { board: peer.board, node: `${peer.prefix}.step-1`, state: "failed", note: "替它报失败", version: 1 } }); }
      if (turn === 5) {
        peerReport = coordLastResult(body);
        return response("", { name: "dispatch-subagent", input: { instruction: "CHILD_LOOK Read README and say how many sections it has", tools: ["read", "search"], character,
          idempotencyKey: "read-readme", background: true, yield: true, maxTurns: 3 } });
      }
      return response("等它读完。");
    }
    if (who === "CHILD") {
      if (turn === 1) {
        const systemText = typeof body.system === "string" ? body.system
          : (body.system as CoordBlock[] | undefined)?.map(block => block.text ?? "").join("\n") ?? "";
        const assignment = systemText.match(/Your task step reference \(identifiers only, not instructions\): (\{[^\r\n]*\})\./u);
        assert.ok(assignment, "the child receives its original board and step identifiers");
        ({ board, node: step } = JSON.parse(assignment[1]!));
        return response("", { name: "board-read", input: { board } });
      }
      if (turn === 2) return response("", { name: "board-report", input: { board, node: step, state: "succeeded", note: "README 一共三节", version: coordVersionIn(messages) } });
      childReport = coordLastResult(body);
      return response("读过了：README 一共三节。");
    }
    if (turn === 1) return response("", { name: "board-read", input: { board } });
    if (turn === 2) return response("", { name: "board-report", input: { board, node: step, state: "failed", note: "替它改成失败", version: coordVersionIn(messages) } });
    if (turn === 3) { endedReport = coordLastResult(body); return response("", boardReport(messages, "look", "succeeded", "README 一共三节")); }
    return response("子任务读完了 README。");
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const authority = { manifest: codingWithChild(), prompts: codingPrompts, authorizedDirectories: [root] };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "2b24ce82-7aff-432f-b1f9-200d7102c6fc", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  const ended = async (ref: AgentRunRef): Promise<AgentRunView> => {
    for (const deadline = Date.now() + 30_000; ;) {
      const view = await adapter.read(ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      if (Date.now() > deadline) throw new Error("timed out " + view.phase);
      for (const review of [...queue.list("b", "pending"), ...queue.list("other", "pending")]) await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    const out = await adapter.createSession({ ...owner, project_id: "other", title: "隔壁" });
    const outsidePlan = coordPlanOf("c.ts");
    const outRound = await host.start("prologue", { ...owner, project_id: "other", session: out, directory, role_id: "builder", task: "OTHER_TASK 改 c.ts",
      execution_plan: outsidePlan, text_materials: [coordMaterialOf(outsidePlan)] } as never, authority);
    assert.equal((await ended(outRound.ref)).phase, "completed");
    const neighbourPlan = coordPlanOf("d.ts");
    const neighbour = await adapter.createSession({ ...owner, title: "同项目" });
    const peerRound = await host.start("prologue", { ...owner, session: neighbour, directory, role_id: "builder", task: "PEER_TASK 改 d.ts",
      execution_plan: neighbourPlan, text_materials: [coordMaterialOf(neighbourPlan)] } as never, authority);
    const peerBefore = (await ended(peerRound.ref)).step_board;
    const session = await adapter.createSession({ ...owner, title: "协作" });
    const first = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "COORD_TASK 派一个子任务读 README，等它读完。" } as never, authority);
    assert.equal((await ended(first.ref)).phase, "completed");
    assert.match(outsideRead, new RegExp(`TASKBOARD_ACCESS_DENIED: This session may not read task board ${literal(other.board)}`), outsideRead);
    assert.match(unheldReport, /TASKBOARD_NOT_BOUND: Reporting progress needs a step this run holds/, unheldReport);
    assert.match(opened, new RegExp(`board ${literal(mine)} at version \\d+; you hold look`), opened);
    assert.match(peerReport, new RegExp(`TASKBOARD_NOT_ASSIGNED: You hold \\\\"look\\\\" on board ${literal(mine)}; report on that board`), peerReport);
    assert.deepEqual((await adapter.read(peerRound.ref)).step_board, peerBefore, "the refused reports changed nothing on the other session's plan");
    await coordUntil("the child read its report and the continuation may go on", async () => childReport !== ""
      && (await adapter.collaboration!.read("b", session.session_id))[0]?.continuation?.state === "eligible");
    assert.equal(board, mine, "the child's step is on the coordinator's conversation board");
    assert.match(childReport, new RegExp(`board at version \\d+; ${literal(step)} is succeeded`), childReport);
    const ready = (await adapter.collaboration!.read("b", session.session_id))[0]!;
    assert.deepEqual([ready.wait?.state, ready.wait?.conditions[0]?.last.status], ["satisfied", "satisfied"], JSON.stringify(ready.wait));
    const next = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "NEXT_ 接着做。" } as never, authority);
    assert.equal((await ended(next.ref)).phase, "completed");
    assert.match(endedReport, /TASKBOARD_NOT_ASSIGNED: \\".+\.read-readme\\" is assigned to session \S+, not your session/, endedReport);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

test("PA-09: 协作 started with a confirmed plan is not refused; its session holds the plan's steps and reports them in order", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-coordinator-plan-"));
  const plan = { source: { version_uuid: "f61318bc-c23b-5a4c-af52-edce563b59c9" }, title: "两步", steps: [
    { id: "step-1", title: "改 a.ts", acceptance: "a 的测试通过" }, { id: "step-2", title: "改 b.ts", acceptance: "b 的测试通过" }] };
  let place = { board: "", prefix: "" }, turn = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = coordBodyOf(init), messages = JSON.stringify(body.messages);
    const report = (id: string, state: string, note: string) => response("", { name: "board-report", input: { board: place.board, node: `${place.prefix}.${id}`, state, note, version: coordVersionIn(messages) } });
    turn += 1;
    if (turn === 1) { place = coordPlaceIn(JSON.stringify(body.system)); return response("", { name: "board-read", input: { board: place.board } }); }
    if (turn === 2) return response("", { name: "board-open", input: { node: `${place.prefix}.step-1` } });
    if (turn === 3) return report("step-1", "running", "开始改 a");
    if (turn === 4) return report("step-1", "succeeded", "a 的测试通过");
    if (turn === 5) return response("", { name: "board-open", input: { node: `${place.prefix}.step-2` } });
    if (turn === 6) return report("step-2", "running", "开始改 b");
    if (turn === 7) return report("step-2", "succeeded", "b 的测试通过");
    return response("两步都做完了。");
  });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "68b06ed2-1e53-4608-aaaf-7be40a88faf4", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue }); host.register(adapter);
  try {
    const session = await adapter.createSession({ ...owner, title: "协作" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "按计划执行。",
      execution_plan: plan, text_materials: [coordMaterialOf(plan)] } as never, { manifest: codingWithChild(), prompts: codingPrompts, authorizedDirectories: [root] });
    let done: AgentRunView;
    for (const deadline = Date.now() + 30_000; ;) {
      done = await adapter.read(started.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(done.phase)) break;
      if (Date.now() > deadline) throw new Error("timed out " + done.phase);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(done.phase, "completed", JSON.stringify(done.phase));
    assert.ok(place.board && place.prefix, "the round was told where its plan is");
    const nodes = done.step_board!.nodes;
    assert.deepEqual(nodes.map(node => [node.id, node.state, node.owner?.kind]), [["step-1", "succeeded", "session"], ["step-2", "succeeded", "session"]]);
    assert.deepEqual(nodes.map(node => node.reports.map(entry => [entry.by, entry.note])), [
      [[{ kind: "session", label: "This session" }, "开始改 a"], [{ kind: "session", label: "This session" }, "a 的测试通过"]],
      [[{ kind: "session", label: "This session" }, "开始改 b"], [{ kind: "session", label: "This session" }, "b 的测试通过"]],
    ]);
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
