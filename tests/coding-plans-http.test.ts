import { fakeWriterActions, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { ProcessItemsModule, createProcessItemReplication } from "@molis-ai/molis-work-module-artifacts";
import { agentHostCapabilities as agent, type AgentStartRequest, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pageText } from "./fixtures/page-text.js";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { CODING_PLAN_TYPE, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

test("Plan formal routes preserve confirmed revisions, reject stale/blocked/foreign proposals, and do not replay execution", async () => {
  const home = mkdtempSync(join(tmpdir(), "coding-plans-")), dbPath = join(home, "board.db");
  let activeHome = home;
  await seedConfiguredModels(home); seedDemoBoard(dbPath); let store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(home, DEMO_PROJECT_ID);
  for (const id of ["app", "other"]) { await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: id, title: id, runtime_id: "prologue", at: new Date().toISOString() }); await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, id, `sdk-${id}`, new Date().toISOString()); }
  const content = { title: "修复运费边界", steps: [{ title: "核对 shipping.mjs", acceptance: "10000 分免运费，9999 分收 500 分" }], blockers: "", change_reason: "" };
  const makeRun = (id: string, role = "planner", text = "已核对文件。"): AgentRunView => ({
    ref: { session_id: "sdk-app", run_id: id }, phase: "completed", started_at: new Date().toISOString(), ended_at: new Date().toISOString(),
    turns: [{ turn_id: "u", kind: "user", text: "检查并修复边界", at: null, sequence: 1 }, { turn_id: "a", kind: "assistant", text, at: null, sequence: 2 }], activity: [], awaiting_input: [],
    frozen: { role_id: role, execution: role === "reader" ? "read-only" : "workspace-write", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: ["read-file"], text_materials: [], budget: null, directory: { canonical_path: home, realpath_verified: true } },
    usage: { tokens: { input: 0, output: 0 } },
  } as unknown as AgentRunView);
  const example = "示例（含原始缩进）：\n```json\n" + JSON.stringify({ ...content, blockers: [] }, null, 2) + "\n```\n这只是一个例子。";
  const planning = makeRun("proposal");
  const runs = [planning, makeRun("example", "planner", example), makeRun("ordinary", "reader")];
  const starts: AgentStartRequest[] = [];
  // The one writer directory the Host lists; the other writer actions are not asked here.
  const writerActions = fakeWriterActions(pluginActions(store, DEMO_PROJECT_ID), definition => {
    if (definition.capability_id === gitActions.writersList.capability_id) return [{ worktree_id: "writer-a", canonical_path: home + "-other", branch: "writer/a", base_commit: "abc123" }];
    throw new Error(`Unexpected action ${definition.capability_id}`);
  });
  const host = () => ({ store, ...openProjectVersionStores(store), homeDirectory: activeHome, projectId: DEMO_PROJECT_ID, actions: writerActions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost: { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
      const input = args as any[];
      // The project's output and one input elsewhere; the fixture completes them into `projects.directories.get@1`'s answer.
      if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: home }, { workspace_id: "foreign", canonical_path: home + "-other" }] as Output;
      if (definition.capability_id === agent.availableRoles.capability_id) return ["planner", "builder", "reader", "writers"].map(role_id => ({ role_id, available: true })) as Output;
      if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
      if (definition.capability_id === agent.readSession.capability_id) return { runs: input[0].session_id === "sdk-app" ? runs.map(run => run.ref) : [], latest_run: planning.phase === "running" ? planning : null } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return structuredClone(runs.find(run => run.ref.run_id === input[1].run_id)) as Output;
      if (definition.capability_id === agent.listSubagents.capability_id) return [{subagent_id:"child",role_id:"writer",role_name:"运费子任务",state:"completed",task:"补边界测试",result:"写入已返回，尚未检查",workspace_path:home+"-other"}] as Output;
      if (definition.capability_id === agent.startRun.capability_id) {
        starts.push(structuredClone(input[1]));const run=makeRun(`execute-${starts.length}`,input[1].role_id,"已收到");
        run.frozen.execution_plan=structuredClone(input[1].execution_plan);
        if(input[1].execution_plan)run.step_board={taskboard_id:`board-${starts.length}`,plan:1,version:3,terminal:true,nodes:input[1].execution_plan.steps.map((step:any)=>({id:step.id,state:"succeeded",reports:[{note:"原步骤证据",at_ms:10}]}))};
        run.frozen.text_materials=input[1].text_materials.map((material: any)=>({material_id:material.material_id,title:material.title,source_artifact_id:material.source_artifact_id,source_version:material.source_version}));runs.push(run);
        return {ref:run.ref,frozen:run.frozen} as Output;
      }
      throw new Error(`Unexpected capability ${definition.capability_id}`);
    } },
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), withFakeAgentHost(host())).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const request = async (suffix = "", method = "GET", body?: unknown, id = "app") => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/${id}${suffix}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: result.status, body: await result.json() };
  };
  const start = (extra = {}) => request("/runs", "POST", { task: "伪造替代任务", intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m", plan_revision: 1, ...extra });
  try {
    assert.equal((await request("/plan")).body.plan, null);
    assert.equal((await start()).status, 400);
    for (const run_id of ["example", "ordinary", "foreign", "proposal"]) assert.equal((await request("/plan", "POST", { run_id, expected_revision: 0 })).status, 400);
    assert.equal((await request("/plan", "POST", { run_id: "proposal", expected_revision: 0 }, "other")).status, 400);
    const caller = { audience: "agent" as const, actor_id: "agent:prologue", principal: { kind: "plugin" as const, plugin_uuid: codingManifest.plugin_uuid },
      project_id: DEMO_PROJECT_ID, runtime_session_id: planning.ref.session_id, call_id: "planning-call", permissions: ["storage:private"] };
    const action = writerActions.registry.discover(caller).find(view => view.capability_id === "coding.plan.propose")!;
    const proposal = { capability_id: action.capability_id, provider_id: action.provider.provider_id };
    Object.assign(planning.frozen, { call_id: caller.call_id, action_tools: [proposal] });
    planning.phase = "running";
    const submit = (steps: unknown[], who = caller) => writerActions.client.invoke(who, proposal, { ...content, steps, blockers: [] });
    const forbidden = { message: pageText("zh", "coding")("coding.server.plan-caller") };
    await assert.rejects(submit(content.steps, { ...caller, call_id: "different-round" }), forbidden);
    planning.frozen.role_id = "builder";
    await assert.rejects(submit(content.steps), forbidden);
    planning.frozen.role_id = "planner";
    await assert.rejects(submit([]), { message: pageText("zh", "coding")("coding.server.plan-steps-count") });
    const detailedSteps = Array.from({ length: 21 }, (_, i) => ({ title: "步骤 " + i, acceptance: "验收条件".repeat(300) + i }));
    await submit(detailedSteps);
    const detailed = (await request()).body.runs.find((run: AgentRunView) => run.ref.run_id === "proposal");
    assert.deepEqual(detailed.proposed_plan.steps, detailedSteps);
    await submit(content.steps);
    planning.phase = "completed";
    await assert.rejects(submit(content.steps), forbidden);
    const shown = (await request()).body.runs;
    assert.deepEqual(shown.find((run: AgentRunView) => run.ref.run_id === "proposal").proposed_plan, content);
    const ordinary = shown.find((run: AgentRunView) => run.ref.run_id === "example");
    assert.equal(ordinary.proposed_plan, undefined);
    assert.equal(ordinary.turns.at(-1).text, example);
    for (const tools of [
      { action_tools: [{ ...proposal, capability_id: "coding.sessions.update" }] },
      { mcp_tools: [{ server: "local", tool: "write", version: "v1", configuration_version: 1 }] },
    ]) {
      const refused = await request("/runs", "POST", { task: "制定计划", intent: "plan", workspace_id: "work", provider_id: "p", model_id: "m", ...tools });
      assert.equal(refused.status, 400);
      assert.equal(refused.body.error, pageText("zh", "coding")("coding.server.plan-tools"));
    }
    let response = await request("/plan", "POST", { run_id: "proposal", expected_revision: 0, content: { title: "伪造" } });
    assert.equal(response.status, 200, JSON.stringify(response.body));assert.deepEqual(response.body.plan.content, content, "an empty blockers list means none, so the plan can be confirmed");
    assert.equal((await start()).status, 400, "draft is not executable");
    assert.equal((await request("/plan/confirm", "POST", { expected_revision: 0 })).status, 400);
    response = await request("/plan/confirm", "POST", { expected_revision: 1 });assert.equal(response.status, 200, JSON.stringify(response.body));
    const localFixed = structuredClone(response.body.plan);
    const { workspace_path: localPath, ...portableSource } = localFixed.source;
    const fixed = { ...localFixed, source: portableSource };
    assert.equal(localPath, home);
    assert.deepEqual((await request("/plan/confirm", "POST", { expected_revision: 1 })).body.plan, localFixed);
    // S-114 PCSYNC-22/23: use the actual confirmation producer, not a hand-written plan-shaped transport fixture.
    const originalStore = store, targetHome = join(home, "second-device"), targetPath = join(targetHome, "board.db");
    seedDemoBoard(targetPath); const targetStore = new LocalProjectDatabase(targetPath);
    const replication = (database: LocalProjectDatabase) => createProcessItemReplication(database.db,
      { spaceId: "space-alice", projectId: DEMO_PROJECT_ID, authorize() {} },
      { appendEvent: event => database.appendEvent(event), eventCursor: id => database.eventCursor(id) });
    try {
      const bundle = replication(store).read(fixed.confirmed.artifact_id)!;
      // What the confirmation really wrote is what the Manifest declares: the Host refuses any other pair (declared-types.ts).
      const declared = codingManifest.process_items!.produces.find(type => type.artifact_type_id === bundle.versions[0]!.artifact_type_id);
      assert.equal(bundle.versions[0]!.artifact_type_id, CODING_PLAN_TYPE);
      assert.equal(bundle.versions[0]!.schema_version, declared?.schema_version);
      assert.deepEqual(bundle.versions[0]!.payload, fixed);
      assert.equal(JSON.stringify(bundle).includes(home), false, "the owner's fixed bytes contain no original directory");
      replication(targetStore).apply(bundle);
      assert.deepEqual(replication(targetStore).read(fixed.confirmed.artifact_id), bundle);
      assert.equal(codingSessions(targetHome, DEMO_PROJECT_ID).list(DEMO_PROJECT_ID).length, 0, "restoring a process item starts no session");
      await codingSessions(targetHome, DEMO_PROJECT_ID).create(noEffect,{ project_id: DEMO_PROJECT_ID, session_id: "app", title: "Observed plan", runtime_id: "prologue", at: new Date().toISOString() });
      // Devices do not share a running JS plugin activation. Close the source before opening the target in this process.
      await releaseProjectPlugins(originalStore, DEMO_PROJECT_ID);
      store = targetStore; activeHome = targetHome;
      assert.deepEqual((await request("/plan?revision=1")).body.plan, fixed);
      const denied = await start({ continue_plan_of: "untrusted-run" });
      assert.equal(denied.status, 503); assert.equal(denied.body.code, "coding.plan_origin_unavailable");
      assert.equal(starts.length, 0, "a synced plan and a guessed continuation cannot start a Run");
    } finally { await releaseProjectPlugins(targetStore, DEMO_PROJECT_ID); store = originalStore; activeHome = home; targetStore.close(); }
    const processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: id => store.eventCursor(id) });
    for (const [revision, schema_version] of [[900, 2], [901, 1]] as const) {
      const reference = { artifact_id: `coding-plan:app:${revision}`, version: 1 };
      processItems.commands.registerVersion({ project_id: DEMO_PROJECT_ID, ...reference, schema_version,
        artifact_type_id: "coding.plan.v1", actor_id: "web-user", producer: { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", binding_signature: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" },
        content: { kind: "inline", payload: { ...localFixed, revision, confirmed: reference } } });
      const refused=await request(`/plan?revision=${revision}`);
      assert.equal(refused.status,400,JSON.stringify(refused.body));
      if(schema_version===2)assert.equal(refused.body.code,"artifacts.plugin_incompatible");
      else assert.match(refused.body.error,/计划来源与当前会话不一致/);
      assert.equal(Object.hasOwn(refused.body,"plan"),false,"old schema and native-path-shaped fixed plans are not portable facts");
    }
    assert.equal((await start({ workspace_id: "foreign" })).status, 409, "a plan made in the output does not run in another of the project's folders");
    const wrongIntent = await start({ intent: "discuss" }); assert.equal(wrongIntent.status, 400, JSON.stringify(wrongIntent.body));
    planning.phase = "running"; assert.equal((await start()).body.code, "coding.plan_origin_unavailable"); planning.phase = "completed";
    planning.frozen.role_id = "reader"; assert.equal((await start()).body.code, "coding.plan_origin_unavailable"); planning.frozen.role_id = "planner";
    const originRef = planning.ref; planning.ref = { ...originRef, session_id: "different-runtime-session" };
    assert.equal((await start()).body.code, "coding.plan_origin_unavailable"); planning.ref = originRef;
    assert.equal(starts.length, 0, "an authorized directory alone cannot replace the original planning Run");
    assert.equal((await request("", "PATCH", { draft: "未发送的独立要求",expected_input_revision:0 })).status,200);
    response = await start();assert.equal(response.status, 200, JSON.stringify(response.body));assert.equal(starts.length, 1);
    assert.deepEqual(starts[0].budget, {max_turns:60});assert.equal(starts[0].task, "检查并修复边界");assert.equal(starts[0].role_id, "builder");
    assert.match(starts[0].text_materials![0].text, /10000 分免运费/);assert.match(starts[0].text_materials![0].text, /不批准任何文件修改或命令/);
    assert.equal((await request()).body.draft, "未发送的独立要求");
    assert.equal((await start()).body.existing, true);assert.equal(starts.length, 1, "lost-response retry does not start a second Run");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);store.close();store = new LocalProjectDatabase(dbPath);
    assert.deepEqual((await request("/plan")).body.plan, localFixed);assert.equal((await start()).body.existing, true);
    const adjusted = { ...content, title: "新计划", change_reason: "增加边界检查", blockers: "尚缺折扣约定" };
    response = await request("/plan", "POST", { expected_revision: 1, content: adjusted });assert.equal(response.status, 200, JSON.stringify(response.body));assert.equal(response.body.plan.revision, 2);
    assert.equal((await request("/plan/confirm", "POST", { expected_revision: 2 })).status, 400);
    assert.equal((await start()).status, 400, "an old confirmation cannot authorize a changed draft");
    await request("/plan", "POST", { expected_revision: 2, content: { ...adjusted, blockers: "" } });
    assert.equal((await request("/plan/confirm", "POST", { expected_revision: 3 })).status, 200);
    const parallel = { plan_revision:3, intent:"parallel", writer_assignments:[{worktree_id:"writer-a",task:"只核对既定运费边界并补测试"}] };
    assert.equal((await start({...parallel,writer_assignments:[]})).status,400);assert.equal(starts.length,1);
    response = await start(parallel);assert.equal(response.status, 200, JSON.stringify(response.body));assert.equal(starts.length, 2);
    assert.equal(starts[1].role_id,"writers");assert.equal(starts[1].subagent_workspaces?.[0]?.directory.canonical_path,home+"-other");
    assert.ok(starts[1].task.startsWith("检查并修复边界"));assert.ok(starts[1].task.includes(parallel.writer_assignments[0].task));
    assert.equal((await start(parallel)).body.existing,true);assert.equal(starts.length,2,"confirmed parallel Plan retry must not redispatch children");
    assert.deepEqual((await request("/plan?revision=1")).body.plan, fixed, "fixed execution plan remains readable after edits");
    assert.equal((await request("/plan?revision=1", "GET", undefined, "other")).status, 400);
    assert.equal((await request("/plan?revision=2")).status, 400, "unconfirmed revisions are not fixed plans");
    const board = (await request()).body;
    assert.equal(board.taskboard_plans.length, 2);
    assert.deepEqual(board.taskboard_plans[0].plan, fixed, "TaskBoard resolves the original confirmed plan instead of the new draft");
    assert.equal(board.taskboard_plans[1].plan.revision, 3);
    assert.equal(board.taskboard_plans[1].run_id, runs.at(-1)!.ref.run_id);
    assert.equal((await request("/plan", "POST", {expected_revision:3,content:{...adjusted,blockers:"等待产品确认"}})).status, 200);
    const childRun=runs.at(-1)!;childRun.phase="failed";
    assert.equal((await request("/runs/"+childRun.ref.run_id+"/subagents/child", "POST", {action:"needs-work",notes:"需要补充负数用例",expected_revision:0})).status,200);
    const changed=(await request()).body;
    assert.equal(changed.plan.revision,4);assert.equal(changed.plan.content.blockers,"等待产品确认");
    assert.deepEqual(changed.taskboard_plans,board.taskboard_plans,"a blocked next draft and failed parent never rewrite the executed plans");
    assert.equal(changed.runs.at(-1).phase,"failed");
    assert.equal(changed.subagents.at(-1).children[0].verdict.status,"needs-work");
    assert.equal(changed.subagents.at(-1).children[0].state,"completed","user rework is distinct from original execution state");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);store.close();store = new LocalProjectDatabase(dbPath);
    const reopened=(await request()).body;
    assert.deepEqual(reopened.runs.find((run: AgentRunView) => run.ref.run_id === "proposal").proposed_plan, content);
    assert.deepEqual(reopened.taskboard_plans,changed.taskboard_plans);assert.deepEqual(reopened.subagents,changed.subagents);
    const unreadable=makeRun("lost-plan","builder");unreadable.frozen.text_materials=[{material_id:"lost",title:"lost",source_artifact_id:"coding-plan:app:999",source_version:1},{material_id:"foreign",title:"foreign",source_artifact_id:"coding-plan:other:1",source_version:1}];runs.push(unreadable);
    const lost=(await request()).body.taskboard_plans.at(-1);
    assert.equal(lost.run_id,"lost-plan");assert.equal(lost.revision,999);assert.equal(lost.plan,null);assert.match(lost.error,/不能替代/);
    assert.equal((await request()).body.taskboard_plans.length,3,"foreign plan references do not expose another session's plan");
    const whole=(await request("/taskboard")).body;
    assert.equal(whole.runs.length,runs.length,"the whole session's TaskBoard lists every round");assert.ok(whole.runs.every((run:any)=>run.light&&run.frozen.directory.canonical_path));
    assert.deepEqual(whole.taskboard_plans.map((entry:any)=>entry.run_id),(await request()).body.taskboard_plans.map((entry:any)=>entry.run_id),"only rounds that ran a plan are read in full, and none is missed");
    runs.push(makeRun("labelled","reader","[retained assistant run:3-8qod6]\n结论：边界已核对。"));
    const labelled=(await request()).body.runs.find((run:any)=>run.ref.run_id==="labelled").turns.find((turn:any)=>turn.kind==="assistant");
    assert.doesNotMatch(labelled.html,/retained/,"the SDK's compaction label a model copied is not shown to the person");assert.match(labelled.html,/边界已核对/);
    assert.match(labelled.text,/^\[retained assistant/,"the answer as the model wrote it is kept");
    // The newer labels, several in a row, go too; a bracket later in the answer is the answer's own and stays.
    runs.push(makeRun("stacked","reader","[retained current assistant run:4-1ab] [historical assistant run:2-9cd]\n[retained tool-result call:7]\n结论：见 [附注] 一节。"));
    const stacked=(await request()).body.runs.find((run:any)=>run.ref.run_id==="stacked").turns.find((turn:any)=>turn.kind==="assistant");
    assert.doesNotMatch(stacked.html,/retained|historical/);assert.match(stacked.html,/结论：见 \[附注\] 一节/);
    assert.equal((await request("", "GET", undefined, "other")).body.taskboard_plans.length,0);
    assert.equal(starts[0].text_materials![0].source_artifact_id, fixed.confirmed.artifact_id);
    assert.notEqual(starts[1].text_materials![0].source_artifact_id, fixed.confirmed.artifact_id);
    const firstRun=runs.find(run=>run.ref.run_id==="execute-1")!;
    const stepPath="/runs/execute-1/steps/step-1",evaluation={action:"accepted",notes:"已独立核对",taskboard_id:"board-1",board_version:3,expected_revision:0};
    assert.equal((await request(stepPath,"POST",evaluation,"other")).status,400,"another app session cannot accept this run");
    assert.equal((await request("/runs/proposal/steps/step-1","POST",evaluation)).status,400,"no graph cannot be accepted");
    assert.equal((await request("/runs/execute-1/steps/step-9","POST",evaluation)).status,400);
    firstRun.phase="running";assert.equal((await request(stepPath,"POST",evaluation)).status,400);firstRun.phase="completed";
    assert.equal((await request(stepPath,"POST",{...evaluation,board_version:2})).status,400);
    assert.equal((await request(stepPath,"POST",{...evaluation,taskboard_id:"foreign"})).status,400);
    const originalBoard=structuredClone(firstRun.step_board);
    response=await request(stepPath,"POST",evaluation);assert.equal(response.status,200,JSON.stringify(response.body));assert.equal(response.body.verdict.revision,1);
    const acceptedReport = await request("/runs/execute-1/report");
    assert.equal(acceptedReport.status, 200, JSON.stringify(acceptedReport.body));
    assert.match(acceptedReport.body.report.body_markdown, /用户已通过此步骤/);
    assert.match(acceptedReport.body.report.title, new RegExp(`· 第 ${runs.findIndex(run=>run.ref.run_id==="execute-1")+1} 轮 · 执行报告$`), "reports of one session are told apart by their round");
    // P1-07: rework notes are optional; decision 91: long ones are kept whole, never refused or cut for their length.
    const longNotes="核对负数与零值输入，逐条写明。".repeat(400);
    const longRework=await request(stepPath,"POST",{...evaluation,action:"needs-work",notes:longNotes,expected_revision:1});
    assert.equal(longRework.status,200,JSON.stringify(longRework.body));assert.equal(longRework.body.verdict.notes,longNotes);
    const blankRework=await request(stepPath,"POST",{...evaluation,action:"needs-work",notes:"",expected_revision:2});
    assert.equal(blankRework.status,200,JSON.stringify(blankRework.body));assert.equal(blankRework.body.verdict.notes,"");assert.equal(blankRework.body.verdict.revision,3);
    response=await request(stepPath,"POST",{...evaluation,action:"needs-work",notes:"还需核对负数输入",expected_revision:3});assert.equal(response.status,200,JSON.stringify(response.body));
    assert.deepEqual(firstRun.step_board,originalBoard,"human rework never rewrites SDK success or report history");
    const verdict=response.body.verdict;
    await releaseProjectPlugins(store,DEMO_PROJECT_ID);store.close();store=new LocalProjectDatabase(dbPath);
    const assessed=(await request()).body.taskboard_plans.find((entry:any)=>entry.run_id==="execute-1");
    assert.deepEqual(assessed.verdicts["step-1"],verdict);assert.equal(assessed.plan.revision,1);assert.equal((await request()).body.plan.revision,4);
    const reportPath = "/runs/execute-1/report";
    const previewReport = (await request(reportPath)).body;
    assert.equal(previewReport.reference, null);
    assert.deepEqual(previewReport.report.steps.board, originalBoard);
    assert.deepEqual(previewReport.report.steps.verdicts["step-1"], verdict);
    assert.match(previewReport.report.body_markdown, /用户要求返工/);
    assert.match(previewReport.report.body_markdown, /还需核对负数输入/);
    assert.match(previewReport.report.body_markdown, /10000 分免运费/);
    assert.doesNotMatch(previewReport.report.body_markdown, /新计划/);
    firstRun.step_board!.version++;
    const staleReport = (await request(reportPath)).body.report;
    assert.match(staleReport.body_markdown, /历史评价：曾要求返工/);
    assert.match(staleReport.body_markdown, /当前版本尚待核对/);
    firstRun.phase = "failed";
    firstRun.step_board!.nodes[0].state = "running";
    const incompleteReport = (await request(reportPath)).body.report;
    assert.equal(incompleteReport.state, "failed");
    assert.equal(incompleteReport.steps.board.nodes[0].state, "running");
    assert.match(incompleteReport.body_markdown, /模型报告执行中/);
    firstRun.phase = "completed";
    firstRun.step_board = structuredClone(originalBoard);
    firstRun.step_board_error = "原步骤图暂不可读";
    const unavailableReport = (await request(reportPath)).body.report;
    assert.equal(unavailableReport.steps.board, undefined);
    assert.match(unavailableReport.body_markdown, /原步骤图暂不可读/);
    assert.equal(unavailableReport.model_answer, "已收到", "missing board never discards the original answer");
    delete firstRun.step_board_error;
    const originalExecution = firstRun.frozen.execution_plan!;
    firstRun.frozen.execution_plan = { ...originalExecution, source: { artifact_id: "coding-plan:other:1", version: 1 } };
    assert.match((await request(reportPath)).body.report.steps.unavailable_reason, /原计划来源/);
    firstRun.frozen.execution_plan = originalExecution;
    const savedReport = (await request(reportPath, "POST", {})).body;
    assert.equal(savedReport.reference.version, 1);
    assert.deepEqual(savedReport.report.steps, previewReport.report.steps);
    response = await request(stepPath, "POST", { ...evaluation, expected_revision: 2, notes: "后续复核已经通过" });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual((await request(reportPath, "POST", {})).body, savedReport, "later evaluation cannot rewrite a saved report");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); store = new LocalProjectDatabase(dbPath);
    assert.deepEqual((await request(reportPath)).body, savedReport, "reopening keeps the exact saved assessment");
    firstRun.step_board!.nodes[0].state="blocked";firstRun.step_board!.version++;
    assert.equal((await request(stepPath,"POST",{...evaluation,expected_revision:2,board_version:4})).status,400,"blocked is not accepted as success");
    firstRun.step_board=originalBoard;
    assert.deepEqual(starts[0].execution_plan?.steps,[{id:"step-1",...content.steps[0]}]);
    assert.equal((await start({plan_revision:undefined,intent:"discuss"})).status, 200, "ordinary direct work does not require planning");
    assert.equal(starts[2].text_materials!.length, 0);
    assert.equal((await request("/runs/execute-3/report")).body.report.steps, undefined, "ordinary runs acquire no inferred steps");
    const secondReport = (await request("/runs/execute-2/report")).body.report;
    assert.match(secondReport.body_markdown, /用户尚未评价/);
    assert.deepEqual(secondReport.steps.verdicts, {}, "other runs' assessments never leak");
    // Confirmed plans are Coding's process items (artifact-positioning A2).
    const plans = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
    plans.commands.archiveVersion({ project_id: DEMO_PROJECT_ID, actor_id: "web-user", ...starts[1].execution_plan!.source });
    const missingPlanReport = (await request("/runs/execute-2/report", "POST", {})).body;
    assert.match(missingPlanReport.report.steps.unavailable_reason, /固定计划暂不可读/);
    assert.equal(missingPlanReport.report.model_answer, "已收到");
    assert.equal(missingPlanReport.report.steps.board, undefined);
    // P1-17: single-user local plan edits & step verdicts succeed without expected_revision / change_reason (and with stale expected_revision).
    const noReason = await request("/plan", "POST", { content: { ...content, title: "无理由局部编辑" } });
    assert.equal(noReason.status, 200, JSON.stringify(noReason.body));
    assert.equal(noReason.body.plan.revision, 5);
    const stalePlan = await request("/plan", "POST", { expected_revision: 1, content: { ...content, title: "旧版本覆盖编辑" } });
    assert.equal(stalePlan.status, 200, JSON.stringify(stalePlan.body));
    assert.equal(stalePlan.body.plan.revision, 6);
    const staleVerdict = await request(stepPath, "POST", { ...evaluation, expected_revision: 0, notes: "再次覆盖核对" });
    assert.equal(staleVerdict.status, 200, JSON.stringify(staleVerdict.body));

  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));await releaseProjectPlugins(store, DEMO_PROJECT_ID);store.close();rmSync(home, { recursive: true, force: true });
  }
});
