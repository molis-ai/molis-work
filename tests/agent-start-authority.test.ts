import { declaredPrompts } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { PrologueAgentAdapter, type PrologueRuntimePort } from "@molis-ai/molis-work-service-agent-host";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host";
import { agentHostCapabilities, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionRef, type AgentStartExecution, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "project", plugin_id: "0d2fcbd0-df2c-447e-8ec8-086cd9d43814", install_id: "install", actor_id: "actor" };
const directory = { canonical_path: "/authorized", realpath_verified: true as const };
const manifest = { roles: [{ role_id: "reader", name: "Reader", execution: "read-only" as const, host_tools: ["read-file"] }], prompts: [] };
function deferred() { let resolve = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

test("typed Agent validation and execution use the same snapshot when a Plugin hook mutates its references", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), handlers = new Map<string, Function>();
  const session = { runtime_id: "fixture", session_id: "own-session" }, run = { session_id: "own-session", run_id: "own-run" };
  let controlled: unknown, checks = 0;
  const adapter = { descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async readSession(ref: AgentSessionRef) { assert.equal(ref.session_id, "own-session"); return { session: ref, owner, title: "Owned", runs: [{ session_id: "own-session", run_id: "own-run" }], latest_run: null }; },
    async control(ref: AgentRunRef) { controlled = structuredClone(ref); },
  } as unknown as AgentRuntimeAdapter;
  host.register(adapter);
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: () => owner.project_id, authority: () => ({ manifest, authorizedDirectories: [directory.canonical_path] }) });
  const invocation = { consumer: "plugin" as const, plugin: { ...owner, assertActive() {}, declaration: { manifest: {} as never } },
    assertAuthorityCurrent() { this.plugin.assertActive(); },
    async beforeEffect() { if (++checks === 3) { session.session_id = "foreign-session"; run.session_id = "foreign-session"; run.run_id = "foreign-run"; } } };
  await handlers.get(agentHostCapabilities.controlRun.capability_id)!({}, [session, run, { kind: "cancel" }], invocation);
  assert.equal(checks, 3);
  assert.equal(run.run_id, "foreign-run", "the attack actually changed the original input");
  assert.deepEqual(controlled, { session_id: "own-session", run_id: "own-run" });
});

/**
 * A Runtime that is slow before it dispatches (here: choosing its model), written against the contract alone: what the Host hands
 * `start` is a live check of the grant, so a Runtime that asks again after its own await sees a revocation made in between.
 */
function slowRuntime(select: () => Promise<string>, dispatch: () => never): AgentRuntimeAdapter {
  const session: AgentSessionRef = { runtime_id: "fixture", session_id: "own-session" };
  return { descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: { ...emptyCapabilityMatrix(), "run.start": "supported" } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession() { return session; },
    async readSession(ref) { return { session: ref, owner, title: "Owned", runs: [], latest_run: null }; },
    async start(_request, execution) { await select(); await execution?.beforeStart?.(); return dispatch(); },
    async read() { throw new Error("Not used by this fixture"); },
    observe() { throw new Error("Not used by this fixture"); },
    async control() { throw new Error("Not used by this fixture"); },
    async readCommandOutput() { throw new Error("Not used by this fixture"); },
  };
}

for (const kind of ["prologue", "fixture"] as const) test(`${kind} rechecks Host authority after delayed model selection without dispatching or creating a run`, async () => {
  const entered = deferred(), release = deferred(); let active = true, dispatched = 0;
  const select = async () => { entered.resolve(); await release.promise; return "fixture-model"; };
  const runtime: PrologueRuntimePort = { sessions: { async create() { return { ref: { id: "session" } }; } },
    async startAgentRun(input) { dispatched++; assert.equal(typeof input.beforeStart, "function"); throw new Error("authorized dispatch sentinel"); }, async shutdown() {} };
  const adapter = kind === "prologue" ? new PrologueAgentAdapter({ runtime, async modelConfiguration() { return { protocol: "anthropic-compatible", endpoint: "https://model.example/v1/messages", model: await select(), credential_ref: "fixture" }; } })
    : slowRuntime(select, () => { dispatched++; throw new Error("authorized dispatch sentinel"); });
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Owned" });
  const request = { ...owner, session, directory, task: "Read supplied context", role_id: "reader" };
  const authority = { manifest, authorizedDirectories: [directory.canonical_path], beforeStart() { if (!active) throw new Error("installation revoked"); } };
  const pending = host.start(adapter.descriptor.runtime_id, request, authority);
  const rejected = assert.rejects(pending, /installation revoked/);
  await entered.promise; active = false; release.resolve(); await rejected;
  assert.equal(dispatched, 0);
  assert.deepEqual((await adapter.readSession(session)).runs, []);
  active = true;
  await assert.rejects(host.start(adapter.descriptor.runtime_id, request, authority), /authorized dispatch sentinel/);
  assert.equal(dispatched, 1, "the original owner can retry after a denied startup");
});

test("a returned typed start keeps only explicit dispatch authority and the original activation", async () => {
  for (const explicit of [false, true]) {
    const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), handlers = new Map<string, Function>();
    const session = { runtime_id: "fixture", session_id: "owned" }; let active = true, invocationActive = true, checks = 0;
    let execution: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution | undefined;
    host.register({ descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
      async readSession() { return { session, owner, title: "Owned", runs: [], latest_run: null }; },
      async start(_request: AgentStartRequest, guards?: AgentStartExecution) { execution = guards; return { ref: { session_id: session.session_id, run_id: "run" }, frozen: {
        role_id: "reader", execution: "read-only", prompts: [], skills: [], host_tools: ["read-file"], mcp_tools: [], mcp_sources: [],
        text_materials: [], budget: null, directory, model_id: "fixture",
      } }; },
    } as unknown as AgentRuntimeAdapter);
    registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler); return () => {}; } },
      { agentHost: () => host, projectId: () => owner.project_id, authority: () => ({ manifest, authorizedDirectories: [directory.canonical_path],
        beforeStart() { assert.ok(invocationActive, "startup callback must not survive as a network callback"); },
        ...(explicit ? { beforeDispatch() { checks++; } } : {}),
      }) });
    const invocation = { consumer: "plugin" as const, plugin: { ...owner, declaration: { manifest: {} as never }, assertActive() { if (!active) throw new Error("activation revoked"); } },
      assertAuthorityCurrent() { this.plugin.assertActive(); },
      async beforeEffect() { assert.ok(invocationActive); } };
    await handlers.get(agentHostCapabilities.startRun.capability_id)!({}, ["fixture", { ...owner, directory, session, role_id: "reader", task: "Read" }], invocation);
    invocationActive = false;
    await execution!.beforeDispatch!(); assert.equal(checks, explicit ? 1 : 0);
    active = false; await assert.rejects(async () => execution!.beforeDispatch!(), /activation revoked/);
  }
});

test("a round's frozen record keeps the call number the Host gave its start, and takes none from the request", async () => {
  const frozen: Array<Record<string, unknown>> = [];
  const runtime: PrologueRuntimePort = { sessions: { async create() { return { ref: { id: "session" } }; } },
    async startAgentRun(input) { frozen.push({ ...input.provenance.frozen }); throw new Error("frozen record sentinel"); }, async shutdown() {} };
  const adapter = new PrologueAgentAdapter({ runtime, modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: "https://model.example/v1/messages", model: "fixture", credential_ref: "fixture" }) });
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Owned" });
  // A plugin controls the body of `agent.run.start`, so a number in it is plugin data.
  const request = { ...owner, session, directory, task: "Read supplied context", role_id: "reader", call_id: "forged-by-the-request" };
  const authority = { manifest, authorizedDirectories: [directory.canonical_path] };
  const given = "6f1c2d9e-0b7a-4c55-8f0e-3a2b1c0d9e8f";
  await assert.rejects(host.start(adapter.descriptor.runtime_id, request, { ...authority, call_id: given }), /frozen record sentinel/);
  await assert.rejects(host.start(adapter.descriptor.runtime_id, request, authority), /frozen record sentinel/);
  assert.equal(frozen[0]!.call_id, given);
  assert.equal("call_id" in frozen[1]!, false, "a round started without a number has none; nothing invents one");
});

test("C3 typed dispatch returns one original caller fence after startup is gone", async () => {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), handlers = new Map<string, Function>();
  const session = { runtime_id: "fixture", session_id: "owned" }; let active = true, invocationActive = true, explicit = true;
  let execution: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartExecution | undefined;
  host.register({ descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async readSession() { return { session, owner, title: "Owned", runs: [], latest_run: null }; },
    async start(_request: AgentStartRequest, guards?: AgentStartExecution) { execution = guards; return { ref: { session_id: session.session_id, run_id: "run" }, frozen: {
      role_id: "reader", execution: "read-only", prompts: [], skills: [], host_tools: ["read-file"], mcp_tools: [], mcp_sources: [], text_materials: [], budget: null, directory, model_id: "fixture" } }; },
  } as unknown as AgentRuntimeAdapter);
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler); return () => {}; } },
    { agentHost: () => host, projectId: () => owner.project_id, authority: () => ({ manifest, authorizedDirectories: [directory.canonical_path],
      beforeStart() { assert.ok(invocationActive); }, beforeDispatch() { return () => { assert.ok(explicit, "original explicit authority revoked"); }; } }) });
  const invocation = { consumer: "plugin" as const, plugin: { ...owner, declaration: { manifest: {} as never }, assertActive() { if (!active) throw new Error("original activation revoked"); } },
    assertAuthorityCurrent() { assert.ok(invocationActive); }, async beforeEffect() { assert.ok(invocationActive); } };
  await handlers.get(agentHostCapabilities.startRun.capability_id)!({}, ["fixture", { session, directory, task: "Inspect", role_id: "reader" }], invocation);
  invocationActive = false;
  const fence = await execution!.beforeDispatch!(); assert.equal(typeof fence, "function"); fence!();
  explicit = false; assert.throws(() => fence!(), /original explicit authority revoked/);
  explicit = true; active = false; assert.throws(() => fence!(), /original activation revoked/);
});

// D0134: exercise every registered wrapper, before any owner/handler can run.
test("D0134 missing invocation and failed authority never reach Agent Host", async () => {
  const handlers = new Map<string, Function>();
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler); return () => {}; } }, {
    agentHost: () => assert.fail("uncontrolled handler reached the host"), projectId: () => "project",
    authority: () => assert.fail("uncontrolled handler requested authority"),
  });
  assert.ok(handlers.size > 0);
  for (const handler of handlers.values()) {
    for (const invocation of [undefined, null, {}, { beforeEffect() {} }]) {
      await assert.rejects(Promise.resolve(Reflect.apply(handler, undefined, [{}, [], invocation])), { code: "agent.session_unknown" });
    }
    const refusal = new Error("revoked or cancelled");
    await assert.rejects(Promise.resolve(Reflect.apply(handler, undefined, [{}, [], {
      async beforeEffect() { throw refusal; }, assertAuthorityCurrent() { throw refusal; },
    }])), error => error === refusal);
  }
});
