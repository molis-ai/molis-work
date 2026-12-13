import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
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

const boardAdapter = (root: string, endpoint: string, budgets = DEFAULT_ASSISTANT_BUDGETS) => createPrologueNodeAdapter({
  budgets,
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
    if (!body.tools?.length) return response('{"selections":[]}');
    const ref = await run.promise;
    const board = (await adapter.read(ref)).step_board!;
    const [first, second] = board.nodes;
    const messages = JSON.stringify(body.messages);
    sent.push(messages);
    const cell = `plan-${board.plan}.${first!.id}`;
    // The model goes on with the last board version a tool told it: a long round may compact that result away (this fixture's
    // compaction keeps nothing), and the board's version does not move for step progress.
    const seen = Number([...messages.matchAll(/board (?:at|[^ ]+ at) version (\d+)/g)].at(-1)?.[1]);
    if (Number.isSafeInteger(seen)) boardVersion = seen;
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
      default: return response("Verified the draft.");
    }
  });
  let adapter = await boardAdapter(root, endpoint);
  try {
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const prompts = await registeredCodingPrompts(home, owner.plugin_id);
    const host = new AgentHost({ prompts, permissions: testPermissionService() }); host.register(adapter);
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, directory, title: "Progress" });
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

// A long confirmed-plan round compacts its context, and the results that told the model the board's version (taking the step
// up, and the opening board snapshot) go with it. A real model then reports with what it can still see, which is no version:
// the board refuses and saves nothing, and reading the board again gives the version a report needs. A report with an old
// version is refused as stale in the guards stage of the next test.
test("after compaction drops the board version, a report on the held step is refused until the round reads the board again", { timeout: 45_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-compacted-board-"));
  // Enough text that reading it takes the round past the compaction threshold below.
  await writeFile(join(root, "evidence.txt"), Array.from({ length: 400 }, (_, line) => `evidence line ${line}: ${"the draft cites its sources and each one checks out. ".repeat(3)}`).join("\n"));
  const run = Promise.withResolvers<AgentRunRef>();
  let compactions = 0, reads = 0, leftInView: number | undefined, freshVersion: number | undefined;
  let phase: "open" | "work" | "reread" | "report" | "done" = "open";
  let beforeStale: AgentStepBoard, afterStale: AgentStepBoard;
  const versions = (text: string) => [...text.matchAll(/board (?:at|[^ ]+ at) version (\d+)|Plan board snapshot \(version (\d+)/g)].map(match => Number(match[1] ?? match[2]));
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.tools?.length) { compactions++; return response('{"selections":[]}'); }
    const board = (await adapter.read(await run.promise)).step_board!;
    const cell = `plan-${board.plan}.${board.nodes[0]!.id}`;
    const messages = JSON.stringify(body.messages);
    // What the model can still see: the last board version anywhere in this request.
    const visible = versions(JSON.stringify(body.system) + messages).at(-1);
    const report = (version: number | undefined, note: string) =>
      response("", { name: "board-report", input: { board: board.taskboard_id, node: cell, ...(version === undefined ? {} : { version }), state: "succeeded", note } });
    switch (phase) {
      case "open":
        phase = "work";
        return response("", { name: "board-open", input: { node: cell } });
      case "work":
        // The model keeps working on the step until compaction has taken the result that told it the board's version
        // (compaction keeps the latest turns, so that takes more than one read).
        if (compactions === 0 || messages.includes("you hold")) {
          if (++reads > 6) { phase = "done"; return response("Gave up before compaction took the board version."); }
          return response("", { name: "read", input: { path: "evidence.txt" } });
        }
        beforeStale = board; leftInView = visible; phase = "reread";
        return report(visible, "Verified with what was left in view");
      case "reread":
        afterStale = board; phase = "report";
        return response("", { name: "board-read", input: { board: board.taskboard_id } });
      case "report":
        freshVersion = visible; phase = "done";
        return report(visible, "Verified after reading the board again");
      default: return response("Verified the draft.");
    }
  });
  // The Coding Agent's own compaction, at a threshold this round crosses once it has read the evidence.
  const manifest = { ...codingAgentManifest, compaction: { prompt_id: codingAgentManifest.compaction!.prompt_id, above_tokens: 4_000 } };
  let adapter = await boardAdapter(root, endpoint);
  try {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
    const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, directory, title: "Compacted" });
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
    assert.ok(compactions > 0, "the round's context was compacted");
    assert.ok(beforeStale!, "the result that gave the board version was compacted away before the report");
    assert.equal(leftInView, undefined, "no board version was left in view");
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
    // A history selection may run before any board turn, including the first plan's later steps.
    if (!body.tools?.length && Array.isArray(parseFencedMaterials<{ older: unknown[] }>(body.messages[0].content).older)) return response('{"selections":[]}');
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
      assert.match(JSON.stringify(body.messages.at(-1)),/TASKBOARD_NOT_BOUND/);return response('Old run graph denied.');
    }
    if(stage==='interrupted'){
      const own=++asked;
      if(own===1)return response('',{name:'board-read',input:{board}});
      if(own===2)return open('step-1');
      return new Promise<Response>((_resolve,reject)=>{const abort=()=>reject(new DOMException('Stopped','AbortError'));if(init.signal?.aborted)abort();else init.signal?.addEventListener('abort',abort,{once:true});});
    }
    throw new Error(stage);
  });
  const budgets = { ...DEFAULT_ASSISTANT_BUDGETS, planBaseTurns: 10, planTurnsPerStep: 4 };
  const make = () => boardAdapter(root, modelEndpoint, budgets);
  let adapter=await make();
  const owner={project_id:'b',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'i',actor_id:'user'},directory={canonical_path:root,realpath_verified:true};
  const plan={source:{version_uuid:randomUUID()},title:'Original plan',steps:[{id:'step-1',title:'读取 sample.txt',acceptance:'内容为 ORIGINAL PLAN EVIDENCE'},{id:'step-2',title:'核对材料',acceptance:'记录结果，不修改文件'}]};
  const material={material_id:'plan',source_version_uuid:plan.source.version_uuid,title:plan.title,text:JSON.stringify(plan)};
  try{
    const host=new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });host.register(adapter);const authority={manifest:codingAgentManifest,prompts:codingPrompts,authorizedDirectories:[root]};
    const session=await adapter.createSession({...owner,directory,title:'Original'}),other=await adapter.createSession({...owner,directory,title:'Other'});
    const request=(at=session)=>({...owner,session:at,directory,role_id:'builder',task:'Follow original steps.',execution_plan:plan,text_materials:[material]});
    const finish=async(ref:any)=>{const deadline=Date.now()+20_000;for(;;){const view=await adapter.read(ref);if(['completed','failed','stopped','cancelled'].includes(view.phase))return view;if(Date.now()>deadline)throw new Error('Timeout '+JSON.stringify(view));await new Promise(resolve=>setTimeout(resolve,10));}};
    await assert.rejects(host.start('prologue',{...request(),text_materials:[]},authority),/固定材料/);
    await assert.rejects(host.start('prologue',{...request(),role_id:'reader'},authority),/未开放计划/);
    assert.equal(calls,0);
    const first=await host.start('prologue',request(),authority);const done=await finish(first.ref);
    assert.equal(done.phase,'completed',JSON.stringify(done));assert.equal(turn,10);
    assert.equal(done.step_board?.terminal,true);assert.deepEqual(done.step_board?.nodes.map(node=>node.state),['succeeded','succeeded']);
    assert.match(done.step_board!.nodes[0].reports.at(-1)!.note,/ORIGINAL PLAN EVIDENCE/);
    // Taking a step up (board-open) starts it without a note; what the round reported on step-2 is these four, in order.
    assert.deepEqual(done.step_board!.nodes[1].reports.map(report=>report.note),['等待明确第二步的完成依据','从原材料核对后阻塞已解除','重新核对第二步','第二步已按原材料核对，无文件修改']);
    assert.equal(done.frozen.budget?.max_turns, budgets.planBaseTurns + plan.steps.length * budgets.planTurnsPerStep);assert.deepEqual(done.frozen.execution_plan,plan);
    stage='guards';turn=0;const second=await host.start('prologue',request(other),authority);const failedSteps=await finish(second.ref);
    assert.equal(failedSteps.phase,'completed',JSON.stringify(failedSteps));
    // Each conversation has its own board (rc.4 swap): the other conversation's plan is on its board, not the first one's,
    // and cell ids are counted per board.
    assert.notEqual(currentBoard,firstBoard,'one board per conversation');
    assert.deepEqual(failedSteps.step_board?.nodes.map(node=>node.state),['failed','not-started']);
    // Taking step-1 up adds no note, and the stale-version report saved nothing: step-1's one note is the failure.
    assert.deepEqual(failedSteps.step_board!.nodes[0].reports.map(report=>report.note),['证据不足，保留失败']);assert.equal(failedSteps.step_board!.nodes[1].reports.length,0);
    assert.deepEqual((await adapter.read(first.ref)).step_board,done.step_board,'foreign read or writes never change the old graph');
    stage='same-session';turn=0;const third=await host.start('prologue',request(),authority);await finish(third.ref);
    assert.deepEqual((await adapter.read(first.ref)).step_board,done.step_board);
    stage='ordinary';turn=0;const ordinary=await host.start('prologue',{...request(other),execution_plan:undefined,text_materials:[]},authority);const ordinaryDone = await finish(ordinary.ref);
    assert.equal(ordinaryDone.phase, "completed");
    assert.equal(ordinaryDone.step_board, undefined);
    assert.equal(turn, 2);
    assert.deepEqual((await adapter.read(first.ref)).step_board, done.step_board);
    assert.deepEqual((await adapter.read(second.ref)).step_board, failedSteps.step_board);
    await assert.rejects(adapter.read({...first.ref,session_id:other.session_id}),/不属于/);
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
