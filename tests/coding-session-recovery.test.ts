import assert from "node:assert/strict";
import test from "node:test";
import type { PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { agentHostCapabilities as agent, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectDirectories } from "./fixtures/plugin-actions.js";
import { CODING_DATABASE, CodingSessionStore } from "@molis-ai/molis-work-plugin-coding";
import { codingFixtureRoutes as codingRoutes } from "./fixtures/coding-surface.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingGoalTitles } from "../plugins/native/coding/dist/goal-titles.js";
import { codingExecutorActions } from "../plugins/native/coding/dist/executor-actions.js";
import { codingInputPatch } from "../plugins/native/coding/dist/inputs.js";
import { readCodingSessions } from "../plugins/native/coding/dist/session-observation.js";
import { startCodingActivation } from "../plugins/native/coding/dist/route-activation.js";
import { roundReport } from "../plugins/native/coding/dist/routes-changesets.js";
import { noEffect } from "./fixtures/coding-sessions.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

let restoreText: (() => void) | undefined;
function useText(locale: "zh" | "en" | "ja") {
  restoreText?.();
  const packs = locale === "zh" ? chinesePagePacks("coding") : ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale));
  restoreText = installTextForTest({ locale, packs });
}
test.before(() => useText("zh"));
test.after(() => { restoreText?.(); });

test("one unreadable runtime history does not hide other sessions or lose its draft", async () => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const sessions = new CodingSessionStore(db);
  const at = "2026-09-20T00:00:00Z";
  for (const id of ["broken", "safe"]) await sessions.create(noEffect, { project_id: "board", session_id: id, title: id, runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "broken", "sdk-broken", at);
  await sessions.setState(noEffect, "board", "broken", "done", at);
  const draft='不要丢掉未提交的要求';await sessions.inputs.write(noEffect,'broken',0,{draft});
  // The Agent Host's actions answer an empty list here, the catalog has no Skills and the project has no folders, but the broken session's history cannot be read.
  const answer = { invoke: async (definition: { capability_id: string }) => {
    if (definition.capability_id === agent.readSession.capability_id) throw new Error("SESSION_HISTORY_UNAVAILABLE");
    if (definition.capability_id === projectDirectoryActions.get.capability_id) return projectDirectories("board", []);
    if (definition.capability_id === skillCatalogActions.list.capability_id) return { skills: [] };
    return [];
  } };
  const context = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", services: {
    storage: { get: () => null }, actions: answer,
  } } as unknown as PluginStartContext;
  const routes = codingRoutes(context, sessions);
  const call = async (id: string, params = {}) => {
    const route = routes.find(route => route.route_id === id)!;
    return await route.handle({ params } as PluginRouteRequest);
  };
  try {
    const state = await call("coding.state");
    assert.equal(state.status, 200);
    const rows = (state.body as { sessions: Array<{session_id:string;state:string}> }).sessions;
    assert.equal(rows.length, 2);
    assert.equal(rows.find(row => row.session_id === "broken")?.state, "reconcile-required");
    assert.equal(rows.find(row => row.session_id === "safe")?.state, "idle");
    const read = await call("coding.read-session", { sessionId: "broken" });
    assert.equal(read.status, 200);
    assert.equal((read.body as {draft:string}).draft, draft);
    assert.equal((read.body as {recovery_required:boolean}).recovery_required, true);
    assert.equal((read.body as {unreadable?:boolean}).unreadable, true, "a session whose rounds cannot be read is never shown as one without them");
    assert.equal(sessions.get("board", "broken").runtime_session_id, "sdk-broken");
    assert.equal(sessions.get("board", "broken").updated_at, at);
  } finally { db.close(); }
});

test("command receipt route binds the selected app session and exact runtime run before reading", async () => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const sessions = new CodingSessionStore(db);
  await sessions.create(noEffect, { project_id: "board", session_id: "app-session", title: "检查", runtime_id: "prologue", at: "2026-09-20T00:00:00Z" });
  await sessions.setRuntimeSession(noEffect, "board", "app-session", "sdk-session", "2026-09-20T00:00:00Z");
  const reads: unknown[] = [];
  const context = codingContext({ agent: { invoke: async (definition: { capability_id: string }, args: unknown[]) => {
    if (definition.capability_id === agent.readSession.capability_id) return { runs: [{ session_id: "sdk-session", run_id: "owned" }] };
    if (definition.capability_id === agent.readCommandOutput.capability_id) { reads.push(args); return { exit_code: 7, stdout: "saved", stderr: "check failed" }; }
    throw new Error("unexpected capability");
  } } });
  const route = codingRoutes(context, sessions).find(route => route.route_id === "coding.command-output")!;
  try {
    const call = (runId: string) => route.handle({ params: { sessionId: "app-session", runId, callId: "call" } } as unknown as PluginRouteRequest);
    assert.equal((await call("other")).status, 400); assert.equal(reads.length, 0);
    const result = await call("owned");assert.equal(result.status, 200);assert.equal((result.body as {exit_code:number}).exit_code, 7);
    assert.deepEqual(reads, [[{runtime_id:"prologue",session_id:"sdk-session"},{run_id:"owned",call_id:"call"}]]);
  } finally { db.close(); }
});

/**
 * A Coding context in project `board` with the services a test gives; the rest of the context is not read by these routes.
 * The Agent Host's actions answer through the test's `agent` fake, after the route's write fence.
 */
const codingContext=({agent:host,...services}:{agent:{invoke:(definition:{capability_id:string},args:unknown[])=>Promise<unknown>}}&Record<string,unknown>)=>({project_id:'board',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',
  services:{actions:{invoke:async(definition:{capability_id:string},input:unknown[],control?:{beforeEffect():Promise<void>})=>{await control?.beforeEffect();return host.invoke(definition,input);}},...services}}) as unknown as PluginStartContext;

test("answer route preserves the original run and questionnaire, rejects foreign runs and malformed selections",async()=>{
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const sessions=new CodingSessionStore(db),at='2026-09-20T00:00:00Z';
  await sessions.create(noEffect, {project_id:'board',session_id:'app',title:'问卷',runtime_id:'prologue',at});await sessions.setRuntimeSession(noEffect, 'board','app','sdk',at);
  let phase='awaiting-input';const delivered:unknown[]=[];
  const context=codingContext({agent:{invoke:async(definition:{capability_id:string},args:unknown[])=>{
    if(definition.capability_id===agent.readSession.capability_id)return {runs:[{session_id:'sdk',run_id:'owned'}]};
    if(definition.capability_id===agent.readRun.capability_id)return {phase,awaiting_input:[]};
    if(definition.capability_id===agent.controlRun.capability_id){delivered.push(args);return;}
    throw new Error('unexpected capability');
  }}});
  const route=codingRoutes(context,sessions).find(item=>item.route_id==='coding.control-run')!;
  const call=(body:unknown)=>route.handle({params:{sessionId:'app'},body} as unknown as PluginRouteRequest);
  const answer={kind:'answer',run_id:'owned',pending_id:'original',pending_revision:7,answers:[{question:1,indexes:[2,4],other:'保留原文'}]};
  try {
    // A run of another session is not found here, which also says nothing of whether it exists elsewhere (AC-08, #708).
    const refused=async(body:unknown)=>{const {status,body:reply}=await call(body);return [status,(reply as {code?:string}).code];};
    assert.deepEqual(await refused({...answer,run_id:'foreign'}),[404,'coding.run_not_found']);
    assert.equal((await call({...answer,pending_revision:0})).status,400);
    assert.equal((await call({...answer,answers:[{question:1,indexes:['invented']}]})).status,400);
    assert.equal(delivered.length,0);
    assert.equal((await call(answer)).status,200);
    assert.deepEqual(delivered,[[{runtime_id:'prologue',session_id:'sdk'},{session_id:'sdk',run_id:'owned'},
      {kind:'answer',pending_id:'original',pending_revision:7,answers:answer.answers}]]);
    const verbatim='  星河购物车 <保留原文>\n';
    assert.equal((await call({...answer,answers:undefined,text:verbatim})).status,200);
    assert.deepEqual(delivered[1],[{runtime_id:'prologue',session_id:'sdk'},{session_id:'sdk',run_id:'owned'},
      {kind:'answer',pending_id:'original',pending_revision:7,text:verbatim}]);
    assert.equal((await call({...answer,answers:undefined,text:' \n '})).status,400);
    phase='stopped';assert.deepEqual(await refused(answer),[409,'coding.round_ended'],'an answer to an ended round');assert.equal(delivered.length,2);
  }finally{db.close();}
});

/** How the parked round worked, by its own record: the next one is started as that says (`goesOnLike`), and Coding keeps no copy of it. */
const parkedFrozen = { role_id: "reader", provider_id: "p", model_id: "m", skills: [], mcp_tools: [], directory: { canonical_path: "/tmp/parked-answer", realpath_verified: true },
  directories: { default: "w", execution: { kind: "folder", workspace_id: "w" } } };
type AnswerState = "queued" | "applied" | "missing" | "duplicate";
const parkedSession = (state: AnswerState = "queued") => {
  const ref = { session_id: "sdk", run_id: "parked" };
  const input = { input_id: "queued-answer", source: "host", text: "answer", key: "answer.asked", left_by: { run_id: ref.run_id, applied: state === "applied" } };
  return { session: { runtime_id: "prologue", session_id: "sdk" }, runs: [{ ...ref, run_id: "earlier" }, ref],
    latest_run: { ref, phase: "completed" },
    queued_inputs: state === "missing" ? [] : state === "duplicate" ? [input, { ...input, input_id: "other" }] : [input] };
};

// BL-156 (specs/ai-interaction-experience §15.9): an answer to a round parked at a restart ends that round; Coding opens the
// next one the way the parked round started, and says when it could not. A busy session is read once and tried once more.
test("AC-07 an answer to a round parked at a restart opens the next round, or says why not; busy, one look and one more try",async()=>{
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const sessions=new CodingSessionStore(db),at='2026-10-17T00:00:00Z';
  await sessions.create(noEffect, {project_id:'board',session_id:'app',title:'问卷',runtime_id:'prologue',at});await sessions.setRuntimeSession(noEffect, 'board','app','sdk',at);
  const saved=new Map<string,string>(),calls:string[]=[];let busy=0, state: AnswerState = "queued";
  const context=codingContext({storage:{get:(key:string)=>saved.get(key)??null,set:(key:string,value:string)=>{saved.set(key,value);},delete:(key:string)=>{saved.delete(key);}},
    agent:{invoke:async(definition:{capability_id:string})=>{
      calls.push(definition.capability_id);
      if(definition.capability_id===agent.readSession.capability_id)return parkedSession(state);
      if(definition.capability_id===agent.readRun.capability_id)return {phase:'reconcile-required',ended_at:null,awaiting_input:[{pending_id:'asked',pending_revision:1,parked:true}],frozen:parkedFrozen};
      if(definition.capability_id===agent.controlRun.capability_id||definition.capability_id===agent.inspectRecovery.capability_id)return {runs:[],blockers:[]};
      // Read before anything of the round is made; a session still being recovered refuses it the way the Agent Host does.
      if(definition.capability_id===projectDirectoryActions.get.capability_id){if(busy-->0)throw Object.assign(new Error('这个会话正在恢复，请稍后再试'),{code:'agent.session_busy'});return projectDirectories('board',[]);}
      throw new Error('unexpected capability '+definition.capability_id);
  }}});
  const route=codingRoutes(context,sessions).find(item=>item.route_id==='coding.control-run')!;
  const call=async()=>(await route.handle({params:{sessionId:'app'},body:{kind:'answer',run_id:'parked',pending_id:'asked',pending_revision:1,answers:[{question:0,value:45}]}} as unknown as PluginRouteRequest)).body as {accepted:boolean;next_round?:{started:boolean;reason?:string};message:string};
  try {
    const zh = pageTextForPacks("zh", chinesePagePacks("coding"));
    const unknown=await call();
    assert.deepEqual(unknown.next_round,{started:false,reason:zh("coding.server.start-unknown")},'without how the parked round started, no round is guessed');
    assert.ok(unknown.message.includes(unknown.next_round!.reason!));
    const last = {origin_task:'约复盘会'};
    for (const [locale, accepted, unverified, view, queue] of [
      ["zh", "回答已接受", "无法确认", "查看会话", "排队"],
      ["en", "answer was accepted", "couldn’t confirm", "Check the session", "queue"],
      ["ja", "回答を受け付けました", "確認できません", "会話をご確認", "待機列"],
    ] as const) {
      useText(locale);
      try {
        for (const receipt of ["queued", "missing", "duplicate", "applied"] as const) {
          const origin_run_id = receipt === "queued" ? "earlier" : "parked";
          saved.delete("round-start:sdk:parked");
          saved.set("round-start:sdk:" + origin_run_id, JSON.stringify({ ...last, origin_run_id }));
          state = receipt; calls.length = 0;
          const stale = await call();
          assert.equal(stale.accepted, true);
          assert.equal(stale.next_round?.started, false);
          assert.ok(stale.message.includes(accepted) && stale.message.includes(view), stale.message);
          assert.ok(!stale.message.includes(queue), "an unverified follow-up cannot promise an answer is still queued");
          if (receipt !== "queued") assert.ok(stale.message.includes(unverified), stale.message);
          assert.equal(calls.filter(key => key === agent.controlRun.capability_id).length, 1);
          assert.ok(!calls.includes(agent.startRun.capability_id) && !calls.includes(projectDirectoryActions.get.capability_id));
        }
      } finally { useText("zh"); }
    }
    state = "queued";
    busy=2;calls.length=0;
    const refused=await call();
    assert.equal(calls.filter(id=>id===projectDirectoryActions.get.capability_id).length,2,'busy: the round is tried once more, not in a loop');
    assert.equal(calls.filter(id=>id===agent.inspectRecovery.capability_id).length,1,'after one look at the session');
    assert.equal(refused.next_round?.started,false);
    assert.equal(refused.next_round?.reason,zh("coding.error.session-recovering"));
    busy=1;calls.length=0;
    const later=await call();
    assert.equal(later.next_round?.reason,zh("coding.server.authorize-workspace"),'busy once, the second try is a real start, refused here for its own reason');
    assert.equal(calls.filter(id=>id===agent.controlRun.capability_id).length,1,'the answer itself was handed over once');
  }finally{db.close();}
});

test("AC-07 the round after a parked answer is started by the one who answered, not by who started the parked round",async()=>{
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const sessions=new CodingSessionStore(db),at='2026-10-18T00:00:00Z';
  await sessions.create(noEffect, {project_id:'board',session_id:'app',title:'问卷',runtime_id:'prologue',at});await sessions.setRuntimeSession(noEffect, 'board','app','sdk',at);
  // The parked round was started by someone else; what is saved of it names them.
  const saved=new Map([['round-start:sdk:parked',JSON.stringify({actor_id:'who-started',origin_task:'约复盘会',origin_run_id:'parked'})]]);
  type Start = Pick<AgentStartRequest, "queued" | "resume_answer"> & { actor_id?: string };
  const started: Start[] = [];
  const view={ref:{session_id:'sdk',run_id:'parked'},phase:'reconcile-required',ended_at:null,awaiting_input:[{pending_id:'asked',pending_revision:1,parked:true}],frozen:{...parkedFrozen,history:'session',text_materials:[]},usage:{}};
  const context=codingContext({storage:{get:(key:string)=>saved.get(key)??null,set:(key:string,value:string)=>{saved.set(key,value);},delete:(key:string)=>{saved.delete(key);}},
    agent:{invoke:async(definition:{capability_id:string},args:unknown[])=>{
      if (definition.capability_id === agent.readSession.capability_id) {
        const snapshot = parkedSession();
        return { ...snapshot, queued_inputs: [...snapshot.queued_inputs, { input_id: "extra", source: "person", text: "Also check the schedule." }] };
      }
      if (definition.capability_id === agentCollaborationActions.read.capability_id) return { sessions: [] };
      if(definition.capability_id===agent.readRun.capability_id)return view;
      if(definition.capability_id===agent.controlRun.capability_id)return;
      if(definition.capability_id===projectDirectoryActions.get.capability_id)return projectDirectories('board',[{workspace_id:'w',canonical_path:'/tmp/parked-answer'}]);
      if(definition.capability_id===agent.availableRoles.capability_id)return [{role_id:'reader',available:true},{role_id:'builder',available:true}];
      if(definition.capability_id===agent.listActions.capability_id)return [];
      // The start itself: what it was asked as is all this needs, so it stops here.
      if(definition.capability_id===agent.startRun.capability_id){started.push(args[1] as Start);throw new Error('不再往下');}
      throw new Error('unexpected capability '+definition.capability_id);
  }}});
  (context as {actor_id?:string}).actor_id='who-answered';
  const routes = codingRoutes(context,sessions,[{provider_id:'p',model_id:'m',label:'M'}]);
  const route = routes.find(item => item.route_id === "coding.control-run")!;
  try {
    const answered=await route.handle({params:{sessionId:'app'},body:{kind:'answer',run_id:'parked',pending_id:'asked',pending_revision:1,answers:[{question:0,value:45}]}} as unknown as PluginRouteRequest);
    assert.equal(started.length,1,`the next round was asked for: ${JSON.stringify(answered.body)}`);
    // Who starts it is the answering call's caller, as the Host knows it (R8 batch 3): the input names no one, least of all who started the parked round.
    const resume_answer = { run_id: "parked", pending_id: "asked", queued_input_id: "queued-answer" };
    assert.deepEqual(started[0]!.resume_answer, resume_answer);
    assert.equal(started[0]!.queued, "carry", "the ordinary session takes the answer and other queued inputs");
    assert.equal(started[0]!.actor_id,undefined,'the start names no actor of its own');
    assert.doesNotMatch(JSON.stringify(started[0]),/who-started/,'nothing of the parked round\'s starter is carried over');

    // A delegated Work has a separate request to take up exactly the answer it accepted.
    const start = (resume?: typeof resume_answer) => context.services!.actions!.invoke(codingExecutorActions["run.start"],
      { session_id: "app", task: "Continue this work.", ...(resume ? { resume_answer: resume } : {}) });
    await assert.rejects(start(resume_answer), { message: "不再往下" });
    assert.deepEqual(started[1]!.resume_answer, resume_answer);
    assert.deepEqual(started[1]!.queued, [resume_answer.queued_input_id], "the child receives no unrelated supplements");
    await assert.rejects(start(), { message: "不再往下" });
    assert.equal(started[2]!.resume_answer, undefined);
    assert.equal(started[2]!.queued, "carry");

    const pageStart = routes.find(item => item.route_id === "coding.start-run")!;
    for (const claim of [{ resume_answer }, { queued: ["extra"] }, { resumes: "parked_question_answered" },
      { resumes: "parked_question_answered", resume_answer, queued: "carry" }]) {
      const rejected = await pageStart.handle({ method: "POST", params: { sessionId: "app" },
        body: { intent: "discuss", provider_id: "p", model_id: "m", workspace_id: "w", task: "Continue.", ...claim } } as unknown as PluginRouteRequest);
      assert.equal(rejected.status, 400);
      assert.equal(started.length, 3, "the page cannot manufacture a queue handoff");
    }

    // A listed model can lose its connection. Keep the platform's refusal, including its arguments.
    const refusal = { code: "actions.connection_required", kind: "unavailable", text_key: "common.error.unavailable", text_args: { model: "M" } };
    Object.assign(context.services!.model!, { availability: () => ({ available: false, reason: "Model service disconnected", ...refusal }) });
    await assert.rejects(start(), { ...refusal, recovery: "reconnect" });
    assert.equal(started.length, 3, "no further start after the model service refused");
  }finally{db.close();}
});

test("two windows saving different parts of a Coding draft keep both changes", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  await sessions.create(noEffect, { project_id: "board", session_id: "one", title: "one", runtime_id: "prologue", at: "2026-09-20T00:00:00Z" });
  const { inputs } = sessions, paused = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const edit = codingInputPatch({ draft: "任务" })!;
  const first = inputs.write(async () => { paused.resolve(); await release.promise; }, "one", edit.expected, edit.value);
  await paused.promise;
  await inputs.write(noEffect, "one", 0, { question_drafts: { q: "我的回答" } });
  release.resolve();
  const saved = await first;
  assert.deepEqual(inputs.read("one"), { draft: "任务", question_drafts: { q: "我的回答" }, revision: 2 });
  assert.deepEqual(saved.previous?.question_drafts, { q: "我的回答" });
});

test("a cached Goal renamed on the next page refreshes without a fallback request", async () => {
  const actions = { invoke: async (_action: unknown, input: { after_cursor?: string }) => input.after_cursor
    ? { goals: [{ goal_id: "target", title: "改名后" }] } : { goals: [], next_cursor: "page-two" } };
  const titles = codingGoalTitles({ services: { actions, storage: { get: () => "旧名" } } } as unknown as PluginStartContext);
  assert.equal(titles.known("target"), "旧名");
  await titles.read(["target"], Object.assign(async () => {}, { assert_current() {} }));
  assert.equal(titles.known("target"), "改名后");
});

test("P1-52: coding.read-session rethrows forbidden, abort, invalid, and post-error revocation without leaking drafts", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-09-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "s1", title: "secret", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "s1", "sdk-s1", at);
  await sessions.setState(noEffect, "board", "s1", "done", at);
  await sessions.inputs.write(noEffect, "s1", 0, { draft: "PRIVATE_UNSENT_DRAFT_SECRET" });

  let failure: unknown;
  let revoked = false;
  const context = {
    project_id: "board",
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    requireGrant: () => {
      if (revoked) throw new ActionError("actions.forbidden", "grant revoked", { text_key: "" });
    },
    services: {
      storage: { get: () => null },
      actions: {
        invoke: async (definition: { capability_id: string }) => {
          if (definition.capability_id === agent.readSession.capability_id) throw failure;
          return [];
        },
      },
    },
  } as unknown as PluginStartContext;
  const readRoute = codingRoutes(context, sessions).find(route => route.route_id === "coding.read-session")!;
  const call = () => readRoute.handle({ params: { sessionId: "s1" } } as unknown as PluginRouteRequest);

  for (const [err, expectedStatus] of [
    [new ActionError("actions.forbidden", "denied", { text_key: "" }), 403],
    [new ActionError("actions.cancelled", "cancelled", { text_key: "" }), 499],
    [Object.assign(new Error("aborted"), { name: "AbortError" }), 500],
    [new ActionError("actions.input_invalid", "bad window", { text_key: "" }), 400],
  ] as const) {
    revoked = false;
    failure = err;
    const response = await call();
    assert.equal(response.status, expectedStatus, JSON.stringify(response.body));
    assert.equal(JSON.stringify(response.body).includes("PRIVATE_UNSENT_DRAFT_SECRET"), false, "no draft leaked on error");
    assert.notEqual((response.body as { session?: { state?: string } }).session?.state, "reconcile-required");
  }

  // Non-cancel failure while caller authority was revoked before downgrade also refuses with zero leak.
  failure = new Error("SESSION_HISTORY_UNAVAILABLE");
  revoked = false;
  const originalInvoke = context.services!.actions!.invoke;
  context.services!.actions!.invoke = async (definition, input, control) => {
    revoked = true;
    return originalInvoke(definition, input, control);
  };
  const revokedAfterFailure = await call();
  assert.equal(revokedAfterFailure.status, 403, JSON.stringify(revokedAfterFailure.body));
  assert.equal(JSON.stringify(revokedAfterFailure.body).includes("PRIVATE_UNSENT_DRAFT_SECRET"), false);
});

test("P1-52: persistent observe never overwrites healthy SQLite state to reconcile-required on transient status errors", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-09-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "ok", title: "ok", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "ok", "sdk-ok", at);
  await sessions.setState(noEffect, "board", "ok", "done", at);

  let mode: "error" | "recovery" = "error";
  const context = {
    project_id: "board",
    actor_id: "web-user",
    install_id: "coding-fixture",
    requireGrant: () => {},
    services: {
      storage: { get: () => null },
      model: { choices: () => [], availability: () => ({ available: true }) },
      actions: {
        invoke: async (definition: { capability_id: string }) => {
          if (definition.capability_id === agent.readSessionStatuses.capability_id) {
            if (mode === "error") throw new Error("TRANSIENT_STATUS_FAILURE");
            return [{ session_id: "sdk-ok", latest_phase: "completed", recovery: true, checkpoint_busy: false }];
          }
          if (definition.capability_id === agent.readBackground.capability_id) return [];
          return [];
        },
      },
    },
  } as unknown as PluginStartContext;
  const execution = {
    sessions,
    models: { list: () => [], requireChoice: () => { throw new Error("unused"); } },
    goalTitles: { read: async () => {}, known: () => undefined },
    characters: { catalog: async () => ({ choices: [], catalog: { defaults: {}, effective: null } }), effective: async () => null, chosen: async () => null, actionTools: async () => null },
  };
  const activation = startCodingActivation(context, execution as never, [], error => ({ status: 500, body: { error: String(error) } }));
  const beforeWrite = Object.assign(async () => {}, { assert_current: () => {} });

  const observed = await readCodingSessions(activation, execution as never, beforeWrite, true);
  assert.equal(sessions.get("board", "ok").state, "done", "transient read error must never persist reconcile-required");
  assert.equal((observed[0] as { status_unreadable?: boolean }).status_unreadable, true);

  // Genuine Host-reported recovery still persists reconcile-required.
  mode = "recovery";
  const recovered = await readCodingSessions(activation, execution as never, beforeWrite, true);
  assert.equal(sessions.get("board", "ok").state, "reconcile-required");
  assert.equal((recovered[0] as { status_unreadable?: boolean }).status_unreadable, undefined);
});

test("P1-51: roundReport coalescing isolates caller abort and revocation", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-09-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "s1", title: "rep", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "s1", "sdk-s1", at);
  const record = sessions.get("board", "s1");

  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const abort1 = new AbortController();
  let fixCalls = 0;
  let storedVersion: { version_uuid: string; ordinal: number; fixed_at: string } | null = null;
  const run = {
    ref: { session_id: "sdk-s1", run_id: "r1" },
    phase: "completed",
    started_at: at,
    ended_at: at,
    frozen: { role_id: "builder", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/repo", realpath_verified: true } },
    turns: [],
    activity: [],
    usage: { tokens: { input: 1, output: 1 } },
    awaiting_input: [],
    command_outputs: [],
  };
  const context = {
    project_id: "board",
    actor_id: "web-user",
    install_id: "coding-fixture",
    requireGrant: () => {},
    services: {
      storage: { get: () => null },
      fixedVersions: {
        list: () => storedVersion ? [{ ...storedVersion, source_revision: "r1" }] : [],
        get: () => storedVersion,
        readJson: async () => ({
          title: "rep", run_id: "r1", source: { session_id: "s1", runtime_id: "prologue", runtime_session_id: "sdk-s1" },
          state: "completed", ended_at: at, task: "t", model_answer: "", body_markdown: "ok",
          frozen: run.frozen, usage: run.usage, commands: [],
        }),
        fix: async () => {
          const attempt = ++fixCalls;
          if (attempt === 1) {
            started.resolve();
            await release.promise;
            abort1.signal.throwIfAborted();
          }
          storedVersion = { version_uuid: "00000000-0000-4000-8000-000000000001", ordinal: 1, fixed_at: at };
          return { version: storedVersion };
        },
      },
      artifacts: {
        read: () => storedVersion ? {
          artifact_type_id: "coding.report",
          schema_version: 1,
          producer_plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
          availability: "available",
          lifecycle_state: "active",
          version_uuid: storedVersion.version_uuid,
          version: 1,
          created_at: at,
          title: "rep",
          origin: { kind: "pinned", subject: { kind: "coding_session", id: "s1" }, revision: "r1" },
        } : null,
      },
      actions: {
        invoke: async (definition: { capability_id: string }) => {
          if (definition.capability_id === agent.readSession.capability_id) return { runs: [run.ref] };
          if (definition.capability_id === agent.readRun.capability_id) return run;
          return [];
        },
      },
    },
  } as unknown as PluginStartContext;
  const execution = {
    sessions,
    models: { list: () => [], requireChoice: () => { throw new Error("unused"); } },
    goalTitles: { read: async () => {}, known: () => undefined },
    characters: { catalog: async () => ({ choices: [], catalog: { defaults: {}, effective: null } }), effective: async () => null, chosen: async () => null, actionTools: async () => null },
  };
  const activation = startCodingActivation(context, execution as never, [], error => ({ status: 500, body: { error: String(error) } }));
  const fence1 = Object.assign(async () => { abort1.signal.throwIfAborted(); }, { assert_current: () => abort1.signal.throwIfAborted(), signal: abort1.signal });
  const fence2 = Object.assign(async () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); }, { assert_current: () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); }, signal: new AbortController().signal });
  const fence3 = Object.assign(async () => {}, { assert_current: () => {}, signal: new AbortController().signal });

  const first = roundReport(activation, record, "r1", true, fence1);
  await started.promise;
  await assert.rejects(roundReport(activation, record, "r1", true, fence2), { code: "actions.forbidden" });
  const third = roundReport(activation, record, "r1", true, fence3);
  await new Promise<void>(resolve => setImmediate(resolve));
  const firstRejection = assert.rejects(first, { name: "AbortError" });
  abort1.abort(Object.assign(new Error("caller 1 cancelled"), { name: "AbortError" }));
  release.resolve();

  await firstRejection;
  const saved = await third;
  assert.equal(saved.reference!.version_uuid, "00000000-0000-4000-8000-000000000001");
  assert.equal(fixCalls, 2, "healthy caller retries under its own scope after leader abort");
});

test("P1-10: Coding archive refuses with coding.server.stop-before-archive when any run has a running, queued, reconcile-required, or queue_unconfirmed subagent", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-10-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "sub", title: "有子任务", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "sub", "sdk-sub", at);
  await sessions.setState(noEffect, "board", "sub", "done", at);
  let subagents: Array<Record<string, unknown>> = [];
  const lifecycleCalls: string[] = [];
  const run = { session_id: "sdk-sub", run_id: "r1" };
  const context = codingContext({
    storage: { get: () => null, set: () => {}, delete: () => {} },
    agent: {
      invoke: async (definition: { capability_id: string }) => {
        if (definition.capability_id === agent.readSession.capability_id) {
          return { session: { runtime_id: "prologue", session_id: "sdk-sub" }, runs: [run], latest_run: { ref: run, phase: "completed" }, checkpoint_busy: false, recovery: null };
        }
        if (definition.capability_id === agent.listSubagents.capability_id) return subagents;
        if (definition.capability_id === agent.readSessionLifecycle.capability_id) return { session: { runtime_id: "prologue", session_id: "sdk-sub" }, state: "active" };
        if (definition.capability_id === agent.endSessionWork.capability_id || definition.capability_id === agent.archiveSession.capability_id) {
          lifecycleCalls.push(definition.capability_id);
          return { session: { runtime_id: "prologue", session_id: "sdk-sub" }, state: "archived" };
        }
        throw new Error(`unexpected capability ${definition.capability_id}`);
      },
    },
  });
  const route = codingRoutes(context, sessions).find(item => item.route_id === "coding.update-session")!;
  const archive = () => route.handle({ params: { sessionId: "sub" }, body: { archive: true } } as unknown as PluginRouteRequest);

  for (const active of [
    { subagent_id: "c1", state: "running" },
    { subagent_id: "c2", state: "failed", queued: true },
    { subagent_id: "c3", state: "reconcile-required" },
    { subagent_id: "c4", state: "failed", queue_unconfirmed: true },
  ]) {
    subagents = [active];
    const res = await archive();
    assert.equal(res.status, 409, JSON.stringify({ active, res }));
    assert.equal((res.body as { code?: string }).code, "coding.lifecycle_conflict");
    assert.equal((res.body as { text_key?: string }).text_key, "coding.server.stop-before-archive");
    assert.deepEqual(lifecycleCalls, [], "blocked archive never calls endSessionWork or archiveSession");
    assert.equal(sessions.get("board", "sub").archived, false);
  }

  // Once all subagents are terminal and not queued/unconfirmed, archiving succeeds.
  subagents = [{ subagent_id: "c1", state: "completed" }, { subagent_id: "c2", state: "cancelled" }];
  const ok = await archive();
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(sessions.get("board", "sub").archived, true);
  assert.deepEqual(lifecycleCalls, [agent.endSessionWork.capability_id, agent.archiveSession.capability_id]);
});

test("P2-2a: stop-subtasks cancels all open background_subtasks waits even beneath a newer non-subtask wait and keeps session state queued", async t => {
  const db = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  t.after(() => db.close());
  const sessions = new CodingSessionStore(db);
  const at = "2026-10-20T00:00:00Z";
  await sessions.create(noEffect, { project_id: "board", session_id: "s-wait", title: "双等待", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, "board", "s-wait", "sdk-wait", at);
  await sessions.setState(noEffect, "board", "s-wait", "queued", at);

  const run = { session_id: "sdk-wait", run_id: "r1" };
  const makeWait = (wait_id: string, bg: boolean) => ({
    wait: {
      wait_id, session_id: "sdk-wait", run_id: "r1", taskboard_id: "tb", node_id: wait_id, by: "agent" as const,
      reason: bg ? "waiting for subtasks" : "waiting for command",
      ...(bg ? { background_subtasks: [{ parent_run: run, subagent_id: "sub-" + wait_id, child_run: { session_id: "cs-" + wait_id, run_id: "cr-" + wait_id } }] } : {}),
      mode: "all" as const, until: "settled" as const, on_failure: "continue" as const,
      conditions: [{ kind: bg ? "node" as const : "command" as const, ref: wait_id, label: wait_id, last: { status: "pending" as const, at } }],
      state: "waiting" as const, created_at: at,
    },
    continuation: { taskboard_id: "tb", node_id: wait_id, session_id: "sdk-wait", request_key: `tb.${wait_id}`, state: "armed" as const, auto: true },
  });
  const open = [makeWait("w-cmd", false), makeWait("w-bg-2", true), makeWait("w-bg-1", true)];
  const cancelledWaits: string[] = [];
  const stoppedChildren: string[] = [];
  const context = codingContext({
    storage: { get: () => null, set: () => {}, delete: () => {} },
    agent: {
      invoke: async (definition: { capability_id: string }, args: unknown) => {
        if (definition.capability_id === agentCollaborationActions.read.capability_id) {
          const active = open.filter(one => one.wait.state === "waiting");
          if (!active.length) return { sessions: [{ session_id: "sdk-wait" }] };
          return { sessions: [{ session_id: "sdk-wait", wait: active[0]!.wait, continuation: active[0]!.continuation, ...(active.length > 1 ? { waits: active } : {}) }] };
        }
        if (definition.capability_id === agentCollaborationActions.control.capability_id) {
          const { wait_id } = args as { wait_id: string };
          cancelledWaits.push(wait_id);
          const found = open.find(one => one.wait.wait_id === wait_id)!;
          found.wait.state = "cancelled" as never;
          found.continuation.state = "cancelled" as never;
          return { session: { session_id: "sdk-wait" } };
        }
        if (definition.capability_id === agent.readSession.capability_id) {
          return { session: { runtime_id: "prologue", session_id: "sdk-wait" }, runs: [run], latest_run: { ref: run, phase: "completed" } };
        }
        if (definition.capability_id === agent.listSubagents.capability_id) {
          return [
            { subagent_id: "sub-1", state: "running", child_run: { session_id: "cs-1", run_id: "cr-1" } },
            { subagent_id: "sub-2", state: "failed", queued: true, child_run: { session_id: "cs-2", run_id: "cr-2" } },
          ];
        }
        if (definition.capability_id === agent.commandSubagent.capability_id) {
          const [, , id] = args as [unknown, unknown, string];
          stoppedChildren.push(id);
          return { state: "applied" };
        }
        if (definition.capability_id === agent.readSessionStatuses.capability_id) {
          return [{ session_id: "sdk-wait", latest_phase: "completed", recovery: false, checkpoint_busy: false }];
        }
        throw new Error(`unexpected capability ${definition.capability_id}`);
      },
    },
  });
  const route = codingRoutes(context, sessions).find(item => item.route_id === "coding.queued-round")!;
  const res = await route.handle({ params: { sessionId: "s-wait" }, body: { action: "stop-subtasks" } } as unknown as PluginRouteRequest);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body, { stopped: 2 });
  assert.deepEqual(cancelledWaits, ["w-bg-2", "w-bg-1"], "both hidden background_subtasks waits were cancelled, leaving the newer non-subtask wait untouched");
  assert.deepEqual(stoppedChildren, ["sub-1", "sub-2"]);
  assert.equal(open[0]!.wait.state, "waiting", "newer non-subtask wait remains open");
  assert.equal(sessions.get("board", "s-wait").state, "queued", "session stays queued while the newer non-subtask wait remains open");
});
