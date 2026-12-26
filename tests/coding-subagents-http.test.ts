import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities as agent, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { setProjectDefaultFolder } from "./fixtures/project-directories-http.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";

test('Coding child controls bind original run, keep acceptance separate, reject stale and foreign requests',async()=>{
  const home=mkdtempSync(join(tmpdir(),'coding-child-http-')),dbPath=join(home,'board.db');seedDemoBoard(dbPath);let store=new LocalProjectDatabase(dbPath);
  const sessions=codingSessions(home, DEMO_PROJECT_ID);await sessions.create(noEffect, {project_id:DEMO_PROJECT_ID,session_id:'app',title:'App',runtime_id:'prologue',at:new Date().toISOString()});await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID,'app','sdk',new Date().toISOString());
  let state='running',cancels=0;
  const agentHost={async invoke<I,O>(definition:{capability_id:string},args:I):Promise<O>{
      const input=args as any[];
      if(input[0]?.session_id!=='sdk'||input[1]?.run_id!=='parent')throw new ActionError('agent.run_unknown','当前会话找不到这一轮执行', { text_key: "" }); // as the Host refuses a round the session does not have
      if(definition.capability_id===agent.listSubagents.capability_id)return [{subagent_id:'child',parent_run:input[1],role_id:'coding-reviewer',task:'read',state,result:'candidate',workspace_path:home}] as O;
      // Who stops it is the caller the host knows, never a field of the input (R8 rule 4).
      if(definition.capability_id===agent.commandSubagent.capability_id){
        assert.equal(input[2],'child');assert.equal(input.length,4);
        if(input[3].child_run.run_id==='old-child-run')return {state:'not-applied',reason:'The original run changed'} as O;
        if(input[3].request_id==='unknown-stop')return {state:'unknown'} as O;
        assert.deepEqual(input[3],{kind:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}});cancels++;return {state:'applied',run:input[3].child_run} as O;
      }
      throw new Error('Unexpected capability');
    }};
  const host=()=>withFakeAgentHost({store,...openProjectVersionStores(store),homeDirectory:home,projectId:DEMO_PROJECT_ID,actions:pluginActions(store,DEMO_PROJECT_ID),actorId:'web-user',escapeHtml:(v:unknown)=>String(v),translate:(v:string)=>v,
    agentHost});
  const server=createServer((req,res)=>{void handleProjectPluginHttp(req,res,new URL(req.url!,'http://localhost'),host()).catch(error=>{res.writeHead(500);res.end(String(error));});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');
  const post=async(body:any,child='child',run='parent')=>{const res=await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/runs/${run}/subagents/${child}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};};
  try{
    assert.equal((await post({action:'accepted',expected_revision:0})).status,400);
    assert.equal((await post({action:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}},'foreign')).status,400);assert.equal((await post({action:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}},'child','other')).status,400);assert.equal(cancels,0);
    assert.equal((await post({action:'stop',request_id:'stop-child',child_run:{session_id:'child-session',run_id:'child-run'}})).status,200);assert.equal(cancels,1);
    // SAI-08/14: the existing timeline and result controls use HTTP success to show "requested".
    for(const action of ['stop','retry','extend-budget']){
      const refused=await post({action,request_id:'stale-'+action,child_run:{session_id:'child-session',run_id:'old-child-run'}});
      assert.equal(refused.status,400,'the original control reports refusal before the browser shows success');
    }
    const unknown=await post({action:'stop',request_id:'unknown-stop',child_run:{session_id:'child-session',run_id:'child-run'}});
    assert.equal(unknown.status,400);
    assert.notDeepEqual(unknown.body,(await post({action:'stop',request_id:'stale-stop',child_run:{session_id:'child-session',run_id:'old-child-run'}})).body);
    assert.equal(cancels,1);
    // P1-07 & P1-06: rework notes are optional and kept whole however long (decision 91); self-verdict updates use LWW with previous_verdict for undo.
    state='completed';
    const blankVerdict=await post({action:'needs-work',expected_revision:0,notes:''});
    assert.equal(blankVerdict.status,200);assert.equal((blankVerdict.body as {verdict:{revision:number;notes:string}}).verdict.revision,1);assert.equal((blankVerdict.body as {verdict:{notes:string}}).verdict.notes,'');
    const longNotes='缺少文件依据，逐条列出。'.repeat(500);
    const updated=await post({action:'needs-work',expected_revision:0,notes:longNotes});
    assert.equal(updated.status,200);assert.equal((updated.body as {verdict:{notes:string}}).verdict.notes,longNotes);assert.equal((updated.body as {verdict:{revision:number};previous_verdict:{revision:number}}).verdict.revision,2);assert.equal((updated.body as {previous_verdict:{revision:number}}).previous_verdict.revision,1);
    await releaseProjectPlugins(store,DEMO_PROJECT_ID);store.close();store=new LocalProjectDatabase(dbPath);
    const accepted=await post({action:'accepted',expected_revision:0,notes:'已独立核对'});
    assert.equal(accepted.status,200,'revision and verdict persist after reopen and advance monotonically');
    assert.equal((accepted.body as {verdict:{revision:number};previous_verdict:{revision:number;status:string}}).verdict.revision,3);
    assert.equal((accepted.body as {previous_verdict:{status:string}}).previous_verdict.status,'needs-work');
    assert.equal(state,'completed','verdict does not modify execution state');assert.equal(cancels,1,'verdict does not execute or stop again');
    state='reconcile-required';assert.equal((await post({action:'accepted',expected_revision:3})).status,400);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await releaseProjectPlugins(store,DEMO_PROJECT_ID);store.close();rmSync(home,{recursive:true,force:true});}
});

test("QEA-48: exhausted subagents extend only their own budget without mutating sibling budgets, recover a failed write, and retry with frozen model and permission ceiling", { timeout: 120_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => {
    if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = prior;
    resetSecretStoreCache();
  });

  type Body = { system?: unknown; messages: unknown; model: string; tools?: Array<{ name: string }> };
  const childCalls: Body[] = [], release = Promise.withResolvers<void>();
  let dispatched = 0, recover = false;
  t.after(() => release.resolve());
  const model = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const aside = asideReply(raw), body = JSON.parse(raw) as Body;
    let result: Response;
    if (aside) result = cogniaModelResponse(aside);
    else if (!body.tools?.some(tool => tool.name === "delegate-work") && JSON.stringify(body.messages).includes("QEA_CHILD")) {
      childCalls.push(body);
      if (recover) { await release.promise; result = cogniaModelResponse("Recovered child output"); }
      else result = Response.json({ type: "error", error: { type: "invalid_request_error", message: "Fixture child provider refused this attempt" } }, { status: 400 });
    } else if (dispatched < 2) {
      const character = JSON.stringify(body.system).match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];
      assert.ok(character, "the round lists a registered child character");
      dispatched++;
      result = cogniaScriptedResponse({ name: "delegate-work", input: { subagent: {
        instruction: `QEA_CHILD_${dispatched} inspect module boundaries`,
        tools: ["read", "search", "context-remaining"], character, idempotencyKey: `budget-child-${dispatched}`,
      } } });
    } else result = cogniaModelResponse("两个子任务已派出，请查看各自结果。");
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(await result.text());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address !== "string");

  const home = await realpath(await mkdtemp(join(tmpdir(), "coding-qea48-http-")));
  await seedConfiguredModels(home, [
    { provider_id: "fixture", model_id: "fixture-model" },
    { provider_id: "fixture", model_id: "different-next-model" },
  ], `http://127.0.0.1:${address.port}`);
  const f = await serveHomeRuntime(t, { homeDirectory: home, completeText: undefined });
  const project = await f.project("Coding budget recovery", [builtinPluginUuid("coding")]);
  const directory = join(home, "budget-recovery");
  await mkdir(directory);
  await writeFile(join(directory, "note.txt"), "Fixture content remains unchanged.\n");
  const folder = await setProjectDefaultFolder(f.web, project.project_id, directory);

  const codingBase = `/projects/${project.project_id}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8`;
  const created = await f.web.post<{ session: { session_id: string } }>(`${codingBase}/sessions`, {});
  const sid = created.session.session_id;
  const started = await f.web.post<{ run: { ref: AgentRunRef } }>(`${codingBase}/sessions/${sid}/runs`, {
    task: "派出两个子任务检查模块边界",
    intent: "execute",
    workspace_id: folder.workspace_id,
    provider_id: "fixture",
    model_id: "fixture-model",
  });
  const ref = started.run.ref;
  await untilSetup(async () => dispatched >= 2 ? true : undefined, "the round requests both child dispatches");

  const adapter = ensureSystemAgentService(f.host, home).agentHost.adapter("prologue"), port = adapter.subagents!;
  const failed = await untilSetup(async () => {
    const rows = await port.list(ref);
    return rows.length === 2 && rows.every(row => row.state === "failed") ? rows : undefined;
  }, "both real children fail");
  // A child keeps the tools of its role, those for reading and reporting its own board step across attempts, and finds and uses what the
  // space has as its parent does; the reviewer is given nothing to write a file with.
  const reviewerTools = ["list", "search", "read", "run-command", "ask-user", "board-read", "board-report", "command-output", "await-commands", "read-resource", "grep-resource", "change-capability", "find-capabilities", "list-memories", "read-capability", "read-round-text"];
  assert.deepEqual(childCalls[0]!.tools?.map(tool => tool.name), reviewerTools);
  await untilSetup(async () => (await adapter.read(ref)).phase === "completed" ? true : undefined, "parent ends before child retry");

  const ids = failed.map(row => row.subagent_id);
  const readChild = async (id: string) => (await port.list(ref)).find(row => row.subagent_id === id)!;
  const controlChild = (id: string, body: Record<string, unknown>) =>
    f.request(`${codingBase}/sessions/${sid}/runs/${ref.run_id}/subagents/${id}`, { method: "POST", body });

  // Exhaust both children's initial 2-attempt budget.
  for (const id of ids) {
    const current = await readChild(id);
    const retried = await controlChild(id, { action: "retry", request_id: randomUUID(), child_run: current.child_run });
    assert.equal(retried.status, 200, await retried.clone().text());
    await untilSetup(async () => {
      const row = await readChild(id);
      return row.state === "failed" && row.budget?.attempt === 2 ? row : undefined;
    }, `retry consumes second attempt for ${id}`);
  }
  const exhausted = await port.list(ref);
  assert.ok(exhausted.every(row => row.budget?.exhausted && row.budget.max_attempts === 2));
  const callsBeforeExtension = childCalls.length;

  // Fail once at the real owner boundary before a budget write; nothing mutates and no model call starts.
  let failExtension = true, extensionCalls = 0;
  const originalCommand = port.command!.bind(port);
  t.mock.method(port as { command: typeof originalCommand }, "command", async (...args: Parameters<typeof originalCommand>) => {
    if (args[2].kind === "extend-budget") {
      extensionCalls++;
      if (failExtension) throw new Error("Fixture budget write unavailable");
    }
    return originalCommand(...args);
  });

  const failedExt = await controlChild(ids[0]!, { action: "extend-budget", extend_attempts: 3, request_id: randomUUID(), child_run: exhausted[0]!.child_run });
  assert.ok(failedExt.status >= 400, `expected failure status, got ${failedExt.status}`);
  assert.equal(extensionCalls, 1);
  assert.deepEqual(await port.list(ref), exhausted, "a failed budget write mutates neither child");
  assert.equal(childCalls.length, callsBeforeExtension);

  // Extending child 0 updates only child 0; sibling child 1 remains completely unmutated.
  failExtension = false;
  const ext0 = await controlChild(ids[0]!, { action: "extend-budget", extend_attempts: 3, request_id: randomUUID(), child_run: exhausted[0]!.child_run });
  assert.equal(ext0.status, 200, await ext0.clone().text());
  assert.equal((await readChild(ids[0]!)).budget?.max_attempts, 5);
  assert.deepEqual(await readChild(ids[1]!), exhausted[1], "extending one exhausted subagent must not mutate its sibling's budget");

  // Extending child 1 updates child 1 independently without invoking any model call.
  const ext1 = await controlChild(ids[1]!, { action: "extend-budget", extend_attempts: 3, request_id: randomUUID(), child_run: exhausted[1]!.child_run });
  assert.equal(ext1.status, 200, await ext1.clone().text());
  assert.equal((await readChild(ids[1]!)).budget?.max_attempts, 5);
  assert.equal(childCalls.length, callsBeforeExtension);
  for (const id of ids) {
    const row = await readChild(id);
    assert.equal(row.state, "failed");
    assert.equal(row.budget?.attempt, 2);
  }

  // Retry child 0 after recovery: runs with original frozen model and reader tool ceiling, leaves sibling untouched.
  recover = true;
  const current0 = await readChild(ids[0]!);
  const retry0 = await controlChild(ids[0]!, { action: "retry", request_id: randomUUID(), child_run: current0.child_run });
  assert.equal(retry0.status, 200, await retry0.clone().text());
  await untilSetup(async () => childCalls.length > callsBeforeExtension ? true : undefined, "explicit retry reaches model");
  const running = await readChild(ids[0]!);
  assert.equal(running.state, "running");
  assert.equal(running.budget?.attempt, 3);
  assert.equal(running.child_run?.session_id, failed[0]!.child_run?.session_id);
  assert.notEqual(running.child_run?.run_id, failed[0]!.child_run?.run_id);
  assert.equal(running.budget?.prior_attempts?.length, 2);
  assert.equal(childCalls.at(-1)!.model, "fixture-model", "retry preserves original frozen model");
  assert.deepEqual(running.host_tools, failed[0]!.host_tools);
  assert.deepEqual(childCalls.at(-1)!.tools?.map(tool => tool.name), reviewerTools, "retry preserves original reader tool ceiling");

  release.resolve();
  await untilSetup(async () => (await readChild(ids[0]!)).state === "completed" ? true : undefined, "explicit retry completes");
  const persisted = await port.list(ref);
  assert.equal(persisted[0]!.budget?.max_attempts, 5);
  assert.equal(persisted[0]!.budget?.attempt, 3);
  assert.equal(persisted[1]!.budget?.max_attempts, 5);
  assert.equal(persisted[1]!.budget?.attempt, 2);
  assert.equal(persisted[1]!.state, "failed");
});
