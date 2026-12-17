import { agentPrompt, declarationsOf, bodiesOf, declaredPrompts } from "./fixtures/agent-prompts.js";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalHost } from "@molis-ai/molis-work-app-local-host";
import { composeAgentHost } from "@molis-ai/molis-work-app-local-host";
import { PluginHostExecutor, homelessInstallDatabase, hostDependencyCheck } from "@molis-ai/molis-work-app-local-host";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ArtifactsModule, ProcessItemsModule } from "@molis-ai/molis-work-module-artifacts";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentHostCapabilities as agent, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginDefinition, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { PENDING, within } from "./fixtures/stopped-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";

import { hostOwnCall } from "./fixtures/principals.js";
import { hostPluginPermits } from "./fixtures/plugin-permits.js";
import { withTestPermissions } from "./fixtures/test-permissions.js";
const rejected = { code: "agent.session_unknown" };
async function terminal(adapter: any, ref: any): Promise<AgentRunView> {
  return new Promise((resolve, reject) => {
    let off = () => {}; const timer = setTimeout(() => reject(new Error("Original run did not finish")), 8_000);
    off = adapter.observe(ref, (view: AgentRunView) => {
      if (!["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return;
      clearTimeout(timer); queueMicrotask(() => off()); resolve(view);
    });
  });
}

test("real Plugin executor binds unknown Agent declarations and rejects forged owner/options and foreign sessions", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "plugin-agent-identity-"));
  const project = { project_id: "board", storage_key: join(home, "project.sqlite") };
  const store = new LocalProjectDatabase(project.storage_key);
  // A library keeps no install table since batch 109-3: this one, served without a Home, reads the one beside it, as a platform without a
  // Home does (`homelessInstallDatabase`). The installs here are the bare Runtime's own, so it reads none of them.
  homelessInstallDatabase(store.db);
  const artifacts = new ArtifactsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) }), processItems = new ProcessItemsModule({ db: store.db, appendEvent: event => store.appendEvent(event), eventCursor: projectId => store.eventCursor(projectId) });
  const permits = hostPluginPermits("a30d53cd-22ad-4f7f-9b41-45e9c9d06f6a", "19e0b2be-d028-4e05-bfbf-bc4d17db3ce5");
  const local = new LocalHost({ runtimeFactory: { open: () => ({ project_id: project.project_id, store, artifacts }), close: () => {} }, pluginPermits: permits.pluginPermits });
  let modelCalls = 0;
  const modelEndpoint = await loopbackModel(t, async () => { modelCalls++; return cogniaModelResponse("Original owner result"); });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost: withTestPermissions({ registerAction: local.registerAction.bind(local), client: local.client.bind(local) }) as any,
    workspaceFor: () => ({ workspace_id: "workspace", canonical_path: home, realpath_verified: true, display_name: "workspace" }),
    prologue: { boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"), modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" } });
  const contexts: PluginStartContext[] = [], definitions: PluginDefinition[] = [];
  let stopWait: Promise<void> | undefined, stopEntered = () => {};
  const make = (plugin_id: string) => {
    const definition: PluginDefinition = { manifest: { prompts: declarationsOf([agentPrompt("reader", "Answer from supplied context only.", { layer: "role" })]), plugin_uuid: plugin_id, name: "Unknown agent",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: [], capabilities: { provides: []}, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      agent: { roles: [{ role_id: "private-reader", name: "Private Reader", execution: "read-only", prompts: ["reader"], host_tools: [] }] } },
      prompt_bodies: bodiesOf([agentPrompt("reader", "Answer from supplied context only.", { layer: "role" })]),
      async start(context) { contexts.push(context); return {}; },
      async stop() { if (plugin_id === "a30d53cd-22ad-4f7f-9b41-45e9c9d06f6a") { stopEntered(); await stopWait; } } };
    definitions.push(definition); return definition;
  };
  const actions = { registry: local.actionRegistry(project), client: { ...local.actionClient(project), ...local.syncActionClient(project) }, project_id: project.project_id };
  const executor = new PluginHostExecutor({ actions, project_id: project.project_id, actor_id: "web-user", artifacts, processItems, ui: new UiHost(), dependencyCheck: hostDependencyCheck(local.client(project)),
    privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) });
  const runtime = new PluginRuntime(undefined, executor, { owners: ISOLATED_OWNERS });
  const first = runtime.install({ definition: make("a30d53cd-22ad-4f7f-9b41-45e9c9d06f6a"), deployment: "local", grants: [] }).install;
  const second = runtime.install({ definition: make("19e0b2be-d028-4e05-bfbf-bc4d17db3ce5"), deployment: "local", grants: [] }).install;
  try {
    await runtime.start(first.install_id); await runtime.start(second.install_id);
    const a = contexts[0]!, b = contexts[1]!, api = a.services!.actions!, other = b.services!.actions!;
    const owner = { project_id: project.project_id, plugin_id: a.plugin_id, install_id: a.install_id, actor_id: "web-user", directory: { canonical_path: home, realpath_verified: true } };
    assert.deepEqual(await api.invoke(agent.availableRoles, ["prologue"]), [{ role_id: "private-reader", available: true }], "the caller's own roles");
    const forged = { ...owner, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "forged-install" };
    // RAC-180: who a session is for is never an input. W1-b: an owner written into it is dropped before anything is asked, so the session
    // is the caller's own.
    const invalid = { code: "actions.input_invalid" }, place = { directory: owner.directory };
    const ownerOf = { project_id: project.project_id, plugin_id: a.plugin_id, install_id: a.install_id, actor_id: "web-user" };
    const named = await api.invoke(agent.createSession, ["prologue", { ...forged, title: "Forged" } as never]);
    assert.deepEqual((await api.invoke(agent.readSession, [named])).owner, ownerOf);
    // RAC-182: nor is the plugin whose roles are read; naming one is an input the action does not take.
    await assert.rejects(api.invoke(agent.availableRoles, ["prologue", "4195638c-0ef3-4d89-9f95-e97baad5e8c8"] as never), invalid);
    const forgedControl = { beforeEffect: async () => {}, host_plugin: { ...forged, project_id: project.project_id, assertActive() {}, declaration: { manifest: definitions[0]!.manifest } } };
    // A caller in the call's control is not the plugin's to give either: its SDK drops it, and the session is the plugin's own.
    const unforged = await api.invoke(agent.createSession, ["prologue", { ...place, title: "Forged options" }], forgedControl);
    assert.deepEqual((await api.invoke(agent.readSession, [unforged])).owner, { project_id: project.project_id, plugin_id: a.plugin_id, install_id: a.install_id, actor_id: "web-user" });
    // The Host's own project client is no plugin's: it calls as the person, and the plugin-only Agent action refuses it before the Agent Host is asked.
    await assert.rejects(local.actionClient(project).invoke(hostOwnCall(project), agent.createSession, ["prologue", { ...place, title: "Unbound client" }]), { code: "actions.forbidden" });
    assert.equal(modelCalls, 0);
    const session = await api.invoke(agent.createSession, ["prologue", { ...place, title: "Owned" }]);
    const view = await api.invoke(agent.readSession, [session]);
    assert.deepEqual(view.owner, { project_id: project.project_id, plugin_id: a.plugin_id, install_id: a.install_id, actor_id: "web-user" });
    const handle = await api.invoke(agent.startRun, ["prologue", { ...place, session, role_id: "private-reader", task: "Read", budget: { max_turns: 1 } }]);
    const adapter = composition.agentHost.adapter("prologue");
    assert.equal((await terminal(adapter, handle.ref)).phase, "completed"); assert.equal(modelCalls, 1);
    for (const [definition, input] of [
      [agent.readSession, [session]], [agent.readRun, [session, handle.ref]], [agent.controlRun, [session, handle.ref, { kind: "cancel" }]],
      [agent.inspectRecovery, [session]], [agent.listCheckpoints, [session]], [agent.readRunReviews, [session, handle.ref]],
      [agent.readCommandOutput, [session, { call_id: "foreign", run_id: handle.ref.run_id }]], [agent.listSubagents, [session, handle.ref]],
    ] as const) await assert.rejects(other.invoke(definition as any, input), rejected);
    // W1-b: an actor written into a start is dropped too; the round runs in the caller's own session, as the caller.
    const another = await api.invoke(agent.startRun, ["prologue", { ...place, actor_id: "another-user", session, role_id: "private-reader", task: "Read", budget: { max_turns: 1 } } as never]);
    assert.equal((await terminal(adapter, another.ref)).phase, "completed"); assert.equal(modelCalls, 2);
    assert.deepEqual((await api.invoke(agent.readSession, [session])).owner, ownerOf);
    // Nor does a round start in another plugin's session: the session is read as the caller's, and it is not.
    await assert.rejects(other.invoke(agent.startRun, ["prologue", { ...place, session, role_id: "private-reader", task: "Read" }]), rejected);
    let releaseQueue = () => {}, releaseStop = () => {}, queueEntered = () => {};
    const queueReady = new Promise<void>(resolve => { queueEntered = resolve; });
    const queueWait = new Promise<void>(resolve => { releaseQueue = resolve; });
    const stopReady = new Promise<void>(resolve => { stopEntered = resolve; });
    stopWait = new Promise<void>(resolve => { releaseStop = resolve; });
    const blocker = { capability_id: "fixture.hold", operation: "command" as const, action: { title: "Hold", description: "Hold the project's line",
      kind: "operation" as const, effect: "local_write" as const, scope: "project" as const, audiences: ["user" as const], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
    local.registerAction(blocker, async () => { queueEntered(); await queueWait; });
    const holding = local.actionClient(project).invoke(hostOwnCall(project), blocker, {}); await queueReady;
    const queued = api.invoke(agent.createSession, ["prologue", { ...place, title: "Queued before stop" }]);
    // A stopping installation's calls are refused: by the SDK once it is stopped, or, now that these are actions, by the action
    // service, which no longer holds a caller the Host issued it.
    const stopped = (error: unknown) => error instanceof ActionError && (
      error.code === "actions.plugin_unavailable"
      || error.code === "actions.forbidden" && error.text_key === "common.error.plugin-unavailable"
      || error.code === "host.plugin_caller_invalid" && error.text_key === "common.error.forbidden"
    );
    const queuedRejected = assert.rejects(queued, stopped);
    const stopping = runtime.stop(first.install_id); await stopReady;
    try {
      await assert.rejects(api.invoke(agent.readSession, [session]), stopped);
      releaseQueue(); await holding; await queuedRejected;
    } finally { releaseQueue(); releaseStop(); await stopping; }
    // BL-411: once the stop hook returned, outside every call the handle is refused and its call never settles.
    assert.equal(await within(api.invoke(agent.readSession, [session])), PENDING);
    assert.equal(modelCalls, 2, "rejected calls never dispatch another model");
  } finally {
    await runtime.stop(first.install_id).catch(() => {}); await runtime.stop(second.install_id).catch(() => {});
    await composition.dispose(); await local.close(); permits.close(); store.close(); await rm(home, { recursive: true, force: true });
  }
});
