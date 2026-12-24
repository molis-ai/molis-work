import "./fixtures/own-home.js";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { LocalProjectDatabase, MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { callerPlugin, startPlugin } from "./fixtures/plugin-callers.js";
import { AgentHost, registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { agentHostCapabilities } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type {
  AgentRuntimeAdapter,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

import { hostOwnClient } from "./fixtures/principals.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
/**
 * C4 的接线证明：组合根用 registerAction 把 Agent Host 的动作接进宿主，
 * 插件经动作真的够得到它。在此之前这条注册入口只有测试在调用。
 */

const AGENT: AgentManifest = {
  roles: [{ role_id: "reader", name: "Reader", execution: "read-only", prompts: ["read"], host_tools: [] }],
};

const ownerInvocation = () => ({ consumer: "plugin", plugin: { project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1", actor_id: "user", assertActive() {}, declaration: {} },
  beforeEffect: async () => {}, assertAuthorityCurrent() {} });

test("Run review reads refresh original receipts and isolate project, session, run and producer without granting approval", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }) }), adapter = readOnlyAdapter("reviews"), session = { runtime_id: "reviews", session_id: "session-1" }, run = { session_id: "session-1", run_id: "r" };
  const original = adapter.readSession.bind(adapter);
  adapter.readSession = async () => ({ ...await original(session), runs: [run] }); host.register(adapter);
  const handlers = new Map<string, Function>(); let refreshes = 0, unavailable = false;
  host.reviews.registerRefresh(async () => { refreshes++; if (unavailable) throw new Error("original ledger unavailable"); });
  registerAgentHostCapabilities({ register: (definition, handler) => { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: (context: { project_id: string }) => context.project_id, authority: () => ({ manifest: AGENT, authorizedDirectories: [] }) });
  const handler = handlers.get(agentHostCapabilities.readRunReviews.capability_id)!, invocation = ownerInvocation();
  const read = (source: object, input: unknown[]) => handler(source, input, invocation), context = { project_id: "project-a" };
  const base = { reference: { owner: { kind: "agent-review" as const, project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1" }, id: "owned", version: "proposal-1" }, review_id: "owned", project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", run,
    kind: "text-edit" as const, document: { kind: "text-edit" as const, target_path: "a.txt", exists: true, before_text: "before", after_text: "after" }, requested_at: "2026-09-22T00:00:00Z" };
  for (const request of [base, { ...base, review_id: "other-session", run: { ...run, session_id: "elsewhere" } },
    { ...base, review_id: "other-run", run: { ...run, run_id: "elsewhere" } }, { ...base, review_id: "other-plugin", plugin_id: "foreign" }, { ...base, review_id: "other-board", project_id: "foreign" }]) host.reviews.request({ ...request, reference: { ...base.reference, id: request.review_id, owner: { ...base.reference.owner, project_id: request.project_id, plugin_id: request.plugin_id } } });
  host.reviews.request({ ...base, review_id: "other-install", reference: { ...base.reference, id: "other-install", owner: { ...base.reference.owner, install_id: "install-2" } } });
  await assert.rejects(read({ project_id: "foreign" }, [session, run]), { code: "agent.session_unknown" });
  await assert.rejects(read(context, [session, { ...run, session_id: "foreign" }]), { code: "agent.run_unknown" });
  assert.equal(refreshes, 0);
  let rows = await read(context, [session, run]); assert.equal(rows.length, 1); assert.equal(rows[0].receipt.status, "pending");
  rows[0].request.document.after_text = "forged";
  host.reviews.registerDecisionHandler("owned", async (_input, commit) => commit());
  await host.reviews.respond({ review_id: "owned", version: "proposal-1", actor_id: "user", decision: "approve" });
  rows = await read(context, [session, run]); assert.equal(rows[0].request.document.after_text, "after"); assert.equal(rows[0].receipt.effect_settled, false);
  host.reviews.consumeApproval("owned"); host.reviews.settle("owned", { ok: true });
  assert.equal((await read(context, [session, run]))[0].receipt.effect_settled, true);
  unavailable = true; await assert.rejects(read(context, [session, run]), /original ledger unavailable/);
});

// specs/post-anticorruption-roadmap/reference/batches/99.md#acceptance DEL-07, as batch 109-2 changed it (git-plugin-contract-design §2(c), S-50): a round's
// reviews are that round's own. A reviewed integration that names the round as its source is the Git plugin's operation (`services.reviews`, run
// null): Coding reads it through Git's `git.writers.integration.results@1`, and the round's reviews never carry it, whoever's installation it is.
test("DEL-07 S-50: run reviews carry only the round's own reviews, never a plugin operation that names the round as its source", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, reviews: new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }) }), adapter = readOnlyAdapter("reviews"), session = { runtime_id: "reviews", session_id: "session-1" }, run = { session_id: "session-1", run_id: "r" };
  const original = adapter.readSession.bind(adapter);
  adapter.readSession = async () => ({ ...await original(session), runs: [run] }); host.register(adapter);
  const handlers = new Map<string, Function>();
  registerAgentHostCapabilities({ register: (definition, handler) => { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: (context: { project_id: string }) => context.project_id, authority: () => ({ manifest: AGENT, authorizedDirectories: [] }) });
  const read = (invocation = ownerInvocation()) => handlers.get(agentHostCapabilities.readRunReviews.capability_id)!({ project_id: "project-a" }, [session, run], invocation);
  const owner = { kind: "agent-review" as const, project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1" };
  /** A plugin's reviewed integration of a child of `source`, as the platform records one Git asked for (`services.reviews`). */
  const integration = (id: string, source: { session_id: string; run_id: string }, plugin_id = "920e5488-c8d1-41dc-a336-5bcfd3581a69", install_id = "git-install") => ({
    reference: { owner: { ...owner, plugin_id, install_id }, id, version: "proposal-1" }, review_id: id, project_id: "project-a", plugin_id, run: null,
    operation: { operation_id: `op-${id}`, workspace_id: "work", kind: "git-integration", writes_workspace: true, directory: "/work",
      plugin_text: { owner: plugin_id, key: "git.name" }, source_run: { ...source, subagent_id: "child" } },
    kind: "file-changes" as const,
    document: { kind: "file-changes" as const, title_text: { owner: plugin_id, key: "git.review.integrate.title" }, action_text: { owner: plugin_id, key: "git.review.integrate.action" },
      files: [{ path: "gone.ts", before_text: "was\n", after_text: null, before_mode: "100644" as const, after_mode: null }] },
    requested_at: "2026-11-21T00:00:00Z" });
  host.reviews.request({ reference: { owner, id: "edit", version: "proposal-1" }, review_id: "edit", project_id: "project-a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", run,
    kind: "text-edit", document: { kind: "text-edit", target_path: "a.txt", exists: true, before_text: "before", after_text: "after" }, requested_at: "2026-11-21T00:00:00Z" });
  // Git's integration of this very round, another round's, and one recorded for the round's own plugin and installation: none is the round's.
  for (const request of [integration("ours", run), integration("other-run", { ...run, run_id: "earlier" }), integration("as-coding", run, "4195638c-0ef3-4d89-9f95-e97baad5e8c8", "install-1")])
    host.reviews.request(request, { plugin_id: request.plugin_id, install_id: request.reference.owner.install_id, kind: "git-integration", holds: () => true });
  const rows = await read();
  assert.deepEqual(rows.map((row: { request: { review_id: string } }) => row.request.review_id), ["edit"]);
  assert.equal(rows[0].receipt.status, "pending");
  // Revoked or cancelled caller is refused before returning any review.
  let active = true;
  host.reviews.registerRefresh(async () => { active = false; });
  await assert.rejects(read({ ...ownerInvocation(), assertAuthorityCurrent() { if (!active) throw new Error("revoked"); } }), /revoked/);
});

function readOnlyAdapter(runtimeId: string): AgentRuntimeAdapter {
  const capabilities = emptyCapabilityMatrix();
  capabilities["session.create"] = "supported";
  return {
    descriptor: { runtime_id: runtimeId, display_name: runtimeId, provider_version: "1.0.0", capabilities },
    async health() { return { ok: true, status: "ready", message: "就绪" }; },
    async createSession() { return { session_id: "session-1", runtime_id: runtimeId }; },
    async readSession(session) { return {session, owner:{project_id:"project-a",plugin_id:"4195638c-0ef3-4d89-9f95-e97baad5e8c8",install_id:"install-1",actor_id:"user"},title:"任务",runs:[],latest_run:null}; },
    async start() { throw new Error("未使用"); },
    async read() { throw new Error("未使用"); },
    observe() { return () => {}; },
    async control() {},
    async readCommandOutput() {
      throw Object.assign(new Error("命令未接审批"), { code: "agent.capability_unavailable" });
    },
  };
}

test("组合根把 Agent Host 接进宿主之后，插件经动作够得到它", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-wiring-"));
  const localHost = new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({
    databasePath: join(directory, "project.db"),
    projectId: "project-a",
  });
  const store = new LocalProjectDatabase(join(directory, "plugins.db"));
  try {
    const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() });
    agentHost.register(readOnlyAdapter("fixture-read-only"));

    // 这一步就是原先缺的那一环：生产装配调用注册入口
    registerAgentHostCapabilities(
      { register: (definition, handler) => localHost.registerAction(definition, handler) },
      {
        agentHost: () => agentHost,
        authority: () => ({ manifest: AGENT, authorizedDirectories: [directory] }),
        projectId: (runtime: unknown) => (runtime as { project_id: string }).project_id,
      },
    );

    // 插件以自己的身份调（R8 第 4 批）
    const plugin = callerPlugin("wiring", {});
    await startPlugin(localHost, reference, store, plugin);
    const client = hostOwnClient(localHost, reference), actions = plugin.actions(reference.project_id);
    const runtimes = await actions.invoke(agentHostCapabilities.listRuntimes, []);
    assert.deepEqual(runtimes.map((entry) => entry.runtime_id), ["fixture-read-only"]);

    const roles = await actions.invoke(agentHostCapabilities.availableRoles, ["fixture-read-only"]);
    assert.deepEqual(roles, [{ role_id: "reader", available: true }]);

    // W2-18-CODING-WAKE-02: a runtime without a task graph has no wait to read, and controlling one is unavailable, not a success.
    assert.deepEqual(await actions.invoke(agentCollaborationActions.read, { runtime_id: "fixture-read-only" }), { sessions: [] });
    await assert.rejects(
      () => actions.invoke(agentCollaborationActions.control, { runtime_id: "fixture-read-only", kind: "cancel-wait", wait_id: "w1" }),
      (error: unknown) => (error as { code?: string }).code === "agent.capability_unavailable",
    );

    // 命令回执只给插件（R8 第 3 批，RAC-199）：宿主自己的客户端调不到；运行时那一侧仍然如实不可用——接线不等于接通
    await assert.rejects(
      () => client.invoke(agentHostCapabilities.readCommandOutput,
        [{ session_id: "session-1", runtime_id: "fixture-read-only" }, { call_id: "c1", run_id: "r1" }]),
      (error: unknown) => (error as { code?: string }).code === "actions.forbidden",
    );
    await assert.rejects(
      () => agentHost.adapter("fixture-read-only").readCommandOutput({ session_id: "session-1", runtime_id: "fixture-read-only" }, { call_id: "c1", run_id: "r1" }),
      (error: unknown) => (error as { code?: string }).code === "agent.capability_unavailable",
    );

    // RAC-187: 列项目全部审批的入口已删（插件看自己一轮的审批走 readRunReviews），宿主里没有这一项
    await assert.rejects(() => client.invoke({ capability_id: "agent.reviews.list.v1", operation: "query" } as ActionDefinition, ["project-a"]), { code: "actions.missing" });
  } finally {
    store.close();
    await localHost.closeProject(reference);
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('checkpoint capability enforces current project, authorized roots and declared writable roles', async () => {
  const agentHost=new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }),adapter=readOnlyAdapter('checkpoints');let prepared=0;
  const cp={checkpoint_id:'cp',session_id:'session-1',created_at:'2026-09-20T00:00:00Z',label:'a',directory:{canonical_path:'/allowed',realpath_verified:true}};
  Object.assign(adapter,{checkpoints:{list:async()=>[cp,{...cp,checkpoint_id:'foreign-root',directory:{...cp.directory,canonical_path:'/other'}}],prepareRewind:async()=>{prepared++;return {review_id:'pending'};}}});
  agentHost.register(adapter);
  const handlers=new Map<string,Function>();let allowed=['/allowed'];
  registerAgentHostCapabilities({register:(definition,handler)=>{handlers.set(definition.capability_id,handler);return ()=>{};}},{agentHost:()=>agentHost,projectId:(ctx:{project_id:string})=>ctx.project_id,authority:()=>({manifest:{...AGENT,roles:[...AGENT.roles,{role_id:'writer',name:'Writer',execution:'text-edit',prompts:[],host_tools:[]}]},authorizedDirectories:allowed})});
  const session={runtime_id:'checkpoints',session_id:'session-1'},context={project_id:'project-a'};
  // Called as the session's own plugin, as every Agent Host action is (R8): authority is the caller's, never a plugin the session names.
  const asOwner={consumer:'plugin',plugin:{project_id:'project-a',plugin_id:'4195638c-0ef3-4d89-9f95-e97baad5e8c8',install_id:'install-1',actor_id:'user',assertActive(){},declaration:{}},beforeEffect:async()=>{},assertAuthorityCurrent:()=>{}};
  const listed=handlers.get(agentHostCapabilities.listCheckpoints.capability_id)!,prepared_=handlers.get(agentHostCapabilities.prepareRewind.capability_id)!;
  const list=(ctx:object,input:unknown[])=>listed(ctx,input,asOwner),prepare=(ctx:object,input:unknown[])=>prepared_(ctx,input,asOwner);
  assert.deepEqual(await list(context,[session]),[cp]);
  await assert.rejects(list({project_id:'foreign'},[session]), { code: "agent.session_unknown" });
  await assert.rejects(prepare(context,[session,'cp','reader']),{ code: "agent.capability_unavailable", text_key: "workbench.agent-host.error.rewind-mode" });
  await assert.rejects(prepare(context,[session,'foreign-root','writer']),{ code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.rewind-folder" });assert.equal(prepared,0);
  await prepare(context,[session,'cp','writer']);assert.equal(prepared,1);
  allowed=[];await assert.rejects(prepare(context,[session,'cp','writer']),{ code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.rewind-folder" });assert.deepEqual(await list(context,[session]),[]);assert.equal(prepared,1);
});

test("recovery capabilities bind project and exact session/run before allowing closure", async () => {
  const agentHost = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), adapter = readOnlyAdapter("recovery");
  let closes = 0;
  const session = { runtime_id: "recovery", session_id: "session-1" }, run = { session_id: "session-1", run_id: "owned" };
  const readSession = adapter.readSession.bind(adapter);
  Object.assign(adapter, { readSession: async () => ({ ...await readSession(session), runs: [run] }),
    recovery: { inspect: async () => ({ session_id: session.session_id, blockers: [],
      runs: [{ run_id: "child-run", version: 1, live: false, waiting: 0, can_close: true, blockers: [], operations: [], subagent: { subagent_id: "sub-1" } }] }),
    close: async () => { closes++; return { session_id: session.session_id, runs: [], blockers: [] }; } } });
  agentHost.register(adapter);
  const handlers = new Map<string, Function>();
  registerAgentHostCapabilities({ register: (definition, handler) => { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => agentHost, projectId: (ctx: { project_id: string }) => ctx.project_id, authority: () => ({ manifest: AGENT, authorizedDirectories: [] }) });
  const invocation = ownerInvocation();
  const inspect = (source: object, input: unknown[]) => handlers.get(agentHostCapabilities.inspectRecovery.capability_id)!(source, input, invocation);
  const close = (source: object, input: unknown[]) => handlers.get(agentHostCapabilities.recoverRun.capability_id)!(source, input, invocation);
  await assert.rejects(inspect({ project_id: "other" }, [session]), { code: "agent.session_unknown" });
  await assert.rejects(close({ project_id: "other" }, [session, run, 1]), { code: "agent.session_unknown" });
  await assert.rejects(close({ project_id: "project-a" }, [session, { ...run, session_id: "other" }, 1]), { code: "agent.run_unknown" });
  await assert.rejects(close({ project_id: "project-a" }, [session, { ...run, run_id: "foreign" }, 1]), { code: "agent.run_unknown" });
  assert.equal(closes, 0);
  await close({ project_id: "project-a" }, [session, run, 1]); assert.equal(closes, 1);
  // A subtask's interrupted round is closed through its parent only while the parent's recovery lists it as the subtask's.
  await close({ project_id: "project-a" }, [session, { session_id: "session-1", run_id: "child-run" }, 1]); assert.equal(closes, 2);
  await assert.rejects(close({ project_id: "project-a" }, [session, { session_id: "other", run_id: "child-run" }, 1]), { code: "agent.run_unknown" });
  await assert.rejects(close({ project_id: "other" }, [session, { session_id: "session-1", run_id: "child-run" }, 1]), { code: "agent.session_unknown" });
  assert.equal(closes, 2);
});
