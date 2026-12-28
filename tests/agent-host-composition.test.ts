import { frozenCompactionOf } from "./fixtures/compaction.js";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { agentPrompt, declarationsOf, bodiesOf, declaredPrompts } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { ensureProjectRoot } from "./fixtures/goals-board.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import {
  LocalProjectDatabase,
  assistantRoundActions,
  composeAgentHost,
  molisWorkHostProjectReference,
} from "@molis-ai/molis-work-app-local-host/testing";
import { agentHostCapabilities, agentWriteCheckerActions, type AgentActionClient, type AgentRunView, type AgentSessionView, type AgentSessionOwner, type AgentStartExecution, type AgentStartInput, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID, ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { AGENT_SIDE_PANEL_PERMISSION, type PluginAgentStartInput, type PluginDefinition, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { addProjectPlugin, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { JELLY_PLUGIN_ID, jellyActions } from "@molis-ai/molis-work-plugin-jelly";
import { createFeedContentHandlers, FEED_PLUGIN_ID, feedContentActions, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID, todoActions } from "@molis-ai/molis-work-plugin-todo";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { allowClientActions } from "./fixtures/mcp-client-grants.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { startedBy } from "../apps/local-host/dist/agent-host-composition.js";
import { switchPluginContext } from "../apps/local-host/dist/plugin-context-settings-http.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { managementGoals } from "./goal-management-caller.js";
import { grantGoalsMcp } from "./fixtures/goals-mcp-grants.js";
import { serveTestHost, openTestHome, testProjectReference } from "./fixtures/test-home.js";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { callerPlugin, startPlugin, withReaderRole } from "./fixtures/plugin-callers.js";
import { gitHomeHost } from "./fixtures/git-home-host.js";

import { hostOwnCall, simulatedPrincipal } from "./fixtures/principals.js";
import { assertPluginActionCurrent, runInPluginAction } from "../packages/plugin-runtime/dist/action-scope.js";
import { pluginReadOnlyCallback } from "../packages/plugin-runtime/dist/action-provider.js";
import { readWorkbenchText } from '@molis-ai/molis-work-host-base';
import { MEMORY_PROVIDER_ID, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
/** 产品装配真的构造了 Agent Host，插件经动作够得到它。 */

/** A test-only Runtime that, like any Runtime without a Host approval bridge, can read but not write or run commands. */
const READ_ONLY = "fixture-read-only";

function readOnlyRuntime(runtimeId: string): AgentRuntimeAdapter {
  let created: AgentSessionView;
  const unused = async (): Promise<never> => { throw new Error("Not used by this fixture"); };
  return {
    descriptor: { runtime_id: runtimeId, display_name: "Read-only fixture", provider_version: "1", capabilities: { ...emptyCapabilityMatrix(), "session.create": "supported", "run.start": "supported" } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession({ title, project_id, plugin_id, install_id, actor_id }) {
      const session = { runtime_id: runtimeId, session_id: "s" };
      created = { session, title, owner: { project_id, plugin_id, install_id, actor_id }, runs: [], latest_run: null };
      return session;
    },
    async readSession(session) { assert.deepEqual(session, created.session); return created; },
    start: unused, read: unused, control: unused, readCommandOutput: unused,
    observe() { return () => {}; },
  };
}

async function fixture(workspace: ProjectWorkspaceRef | null) {
  const directory = await mkdtemp(join(tmpdir(), "agent-composition-"));
  const localHost = new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({
    databasePath: join(directory, "project.db"),
    projectId: "project-a",
  });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => workspace });
  composition.agentHost.register(readOnlyRuntime(READ_ONLY));
  return { directory, localHost, reference, composition, client: localHost.client(reference), store: new LocalProjectDatabase(join(directory, "starters.db")) };
}

/**
 * A plugin started in `reference` that opens sessions and starts rounds, both its own actions (R8 batch 3), with the owner the Host
 * records its sessions under.
 */
async function roundStarter(localHost: MolisWorkLocalHost, reference: Parameters<typeof startPlugin>[1], store: Parameters<typeof startPlugin>[2], name: string, home?: string) {
  const plugin = withReaderRole(callerPlugin(name, {}));
  await startPlugin(localHost, reference, store, plugin, home ? { home } : {});
  const context = plugin.context(reference.project_id);
  const owner: AgentSessionOwner = { project_id: reference.project_id, plugin_id: plugin.id, install_id: context.install_id, actor_id: context.actor_id! };
  return { actions: plugin.actions(reference.project_id), owner, context };
}

async function startReading(item: Awaited<ReturnType<typeof fixture>>, canonical_path: string) {
  const { actions } = await roundStarter(item.localHost, item.reference, item.store, "opener");
  const session = await actions.invoke(agentHostCapabilities.createSession, [READ_ONLY, { title: "读取项目" }]);
  return actions.invoke(agentHostCapabilities.startRun, [READ_ONLY, {
    session, role_id: "reader", task: "看看代码", directory: { canonical_path, realpath_verified: true },
  }]);
}

/**
 * A plugin started in the fixture's project that reads the Agent Host's runtimes and roles as itself (R8 batch 4); `agent` is its
 * own Agent declaration, none when left out.
 */
async function directoryReader(item: Pick<Awaited<ReturnType<typeof fixture>>, "localHost" | "reference" | "store">, name: string, agent?: NonNullable<ReturnType<typeof callerPlugin>["definition"]["manifest"]["agent"]>, permissions: Readonly<Record<string, boolean>> = {}) {
  const plugin = callerPlugin(name, permissions);
  if (agent) {
    const prompts = [...new Set(agent.roles.flatMap(role => role.prompts ?? [role.role_id]))].map(id => agentPrompt(id, id));
    Object.assign(plugin.definition, { manifest: { ...plugin.definition.manifest, agent, prompts: declarationsOf(prompts) }, prompt_bodies: bodiesOf(prompts) });
  }
  await startPlugin(item.localHost, item.reference, item.store, plugin);
  return plugin.actions(item.reference.project_id);
}

async function close(item: Awaited<ReturnType<typeof fixture>>) {
  item.composition.dispose();
  item.store.close();
  await item.localHost.closeProject(item.reference);
  await item.localHost.close();
  await rm(item.directory, { recursive: true, force: true });
}

test("Agent Host loads current guidance through actions and freezes each real revision", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "agent-guidance-")));
  let denied = false, reads = 0;
  // The Host is the Home's, which Goals runs in; the Home's own Agent service takes the workspace this test names.
  const localHost = new MolisWorkLocalHost({ homeDirectory: directory, membersWithoutCatalog: "every shipped plugin", completeText: null,
    workspaceFor: () => ({ workspace_id: "w", canonical_path: directory, realpath_verified: true, display_name: "workspace" }), actionAvailability: (_caller, action) => {
    if (action.capability_id === "projects.guidance.read") {
      reads++;
      if (denied) return { available: false, code: "actions.plugin_disabled", reason: "说明不可用" };
    }
    return { available: true };
  } });
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: "board" });
  const composition = localHost.ensureAgentService(directory, () => { throw new Error("the Host already owns its Home's Agent service"); });
  const captured: AgentStartRequest[] = [], store = new LocalProjectDatabase(join(directory, "plugins.db"));
  let owner: AgentSessionOwner | undefined;
  composition.agentHost.register({
    descriptor: { runtime_id: "probe", display_name: "Probe", provider_version: "1", capabilities: { ...emptyCapabilityMatrix(), "run.start": "supported" } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession() { throw new Error("Not used by this read fixture"); },
    async read() { throw new Error("Not used by this read fixture"); },
    observe() { return () => {}; },
    async control() { throw new Error("Not used by this read fixture"); },
    async readCommandOutput() { throw new Error("Not used by this read fixture"); },
    async readSession(session) { return { session, owner: owner!, title: "Read", runs: [], latest_run: null }; },
    async start(request) {
      captured.push(request); const role = request.role!;
      return { ref: { run_id: `r${captured.length}`, session_id: "s" }, frozen: { role_id: role.role_id, execution: role.execution,
        model_id: "probe", prompts: role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, hash: prompt.hash, layer: promptLayerOf(prompt) })),
        host_tools: [...role.host_tools], skills: [], mcp_tools: [], mcp_sources: [], text_materials: [], budget: null, ...(role.reply_locale ? { reply_locale: role.reply_locale } : {}),
        directory: request.directory } };
    },
  });
  try {
    await ensureProjectRoot(localHost, reference);
    const management = managementGoals(localHost.actionClient(reference), "board");
    await management.invoke(goalsActions.initialize, { idempotency_key: "init" });
    const added = await management.invoke(projectGuidanceActions.add, { kind: "constraint",
      content: "保留源文件。", reason: "项目边界", confirmation_summary: "用户确认", idempotency_key: "add" });
    const starter = await roundStarter(localHost, reference, store, "guidance", directory), client = starter.actions; owner = starter.owner;
    const request: AgentStartInput = { session: { runtime_id: "probe", session_id: "s" }, task: "读取项目", role_id: "reader", directory: { canonical_path: directory, realpath_verified: true } };
    await client.invoke(agentHostCapabilities.startRun, ["probe", request]);
    const first = captured[0]!.role!.prompts.find(prompt => prompt.prompt_id === "project-guidance")!;
    assert.match(first.body, /保留源文件/); assert.equal(first.hash, promptHash(first.body), "the run records which guidance it ran with");
    await management.invoke(projectGuidanceActions.update, { guidance_id: added.entry.guidance_id,
      action: "edit", kind: "constraint", content: "保留源文件和备份。", reason: "补充边界", confirmation_summary: "用户确认", idempotency_key: "edit" });
    await client.invoke(agentHostCapabilities.startRun, ["probe", request]);
    const second = captured[1]!.role!.prompts.find(prompt => prompt.prompt_id === "project-guidance")!;
    assert.match(second.body, /保留源文件和备份/); assert.notEqual(second.hash, first.hash);
    assert.doesNotMatch(first.body, /和备份/, "the previous run retains its original prompt");
    denied = true;
    await client.invoke(agentHostCapabilities.startRun, ["probe", request]);
    assert.equal(captured[2]!.role!.prompts.some(prompt => prompt.prompt_id === "project-guidance"), false);
    assert.ok(reads >= 3, "each start consults the real guidance action policy");
  } finally { await localHost.close(); store.close(); await rm(directory, { recursive: true, force: true }); }
});

test("an Agent round carries the number of the call that started it: its tool calls and the start the Runtime is given", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "agent-call-id-")));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const localHost = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null,
    workspaceFor: () => ({ workspace_id: "w", canonical_path: home, realpath_verified: true, display_name: "workspace" }) });
  let served: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  t.after(async () => {
    try { await served?.close(); }
    finally {
      try { await localHost.close(); }
      finally { await rm(home, { recursive: true, force: true }); }
    }
  });
  // The web server reuses the service this Host owns instead of registering a second Agent composition.
  const composition = localHost.ensureAgentService(home, () => { throw new Error("the Host already owns its Home's Agent service"); });
  // The tool lives on this Host, whose real catalog and access settings serve the grant.
  served = await serveTestHost(null, { home, host: localHost });
  const project = await served.createProject("Numbers", [builtinPluginUuid("goals")]);
  const reference = project.reference;
  // Once the web server serves this Home, a project's directories are the catalog's: bind the one this round works in, as its output (SSC-15).
  const withHostCatalog = localHost.configurePersonalPlanning(home, withCatalog);
  await withHostCatalog({ homeDirectory: home }, async catalog => {
    await catalog.commit(() => catalog.addWorkspaceProject({ canonical_path: home, project_id: project.project_id, actor_id: "test-user" }));
    const linked = catalog.listWorkspaceDirectory(project.project_id).find(record => record.canonical_path === home)!;
    await catalog.commit(() => catalog.changeDirectories({ project_id: project.project_id, actor_id: "test-user",
      change: { kind: "set_default", target: { workspace_id: linked.workspace_id } }, expected_revision: catalog.projectDirectories(project.project_id).revision }));
  });
  const ping: ActionDefinition = { capability_id: "fixture.agent.ping", operation: "query", action: { title: "Ping", description: "Answers", kind: "query", effect: "read", scope: "project",
    audiences: ["agent", "mcp"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: {} } } };
  const handled: Array<string | undefined> = [], answered: unknown[] = [];
  let execution: AgentStartExecution | undefined, tools: AgentActionClient | undefined, request: AgentStartRequest | undefined, owner: AgentSessionOwner | undefined;
  composition.agentHost.register({
    descriptor: { runtime_id: "probe", display_name: "Probe", provider_version: "1", supports_action_tools: true, capabilities: { ...emptyCapabilityMatrix(), "run.start": "supported" } },
    async health() { return { ok: true, status: "ready", message: "ready" }; },
    async createSession() { throw new Error("Not used by this fixture"); },
    async read() { throw new Error("Not used by this fixture"); },
    observe() { return () => {}; },
    async control() { throw new Error("Not used by this fixture"); },
    async readCommandOutput() { throw new Error("Not used by this fixture"); },
    async readSession(session) { return { session, owner: owner!, title: "Read", runs: [], latest_run: null }; },
    async start(given, guards) {
      request = given; execution = guards; tools = given.role!.actions!.client; const role = given.role!;
      return { ref: { run_id: "r1", session_id: "s" }, frozen: { role_id: role.role_id, execution: role.execution, model_id: "probe",
        prompts: role.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, hash: prompt.hash, layer: promptLayerOf(prompt) })), host_tools: [...role.host_tools],
        skills: [], mcp_tools: [], mcp_sources: [], text_materials: [], budget: null, directory: { canonical_path: home, realpath_verified: true as const }, action_tools: given.action_tools,
        ...(role.reply_locale ? { reply_locale: role.reply_locale } : {}) } };
    },
  });
  // The starter runs beside the project, its installation in a library of its own (a partition's library keeps no install table since
  // batch 109-3); it starts rounds in the project as itself.
  const startersDirectory = await mkdtemp(join(tmpdir(), "agent-call-id-starters-")), starters = new LocalProjectDatabase(join(startersDirectory, "starters.db"));
  t.after(async () => { starters.close(); await rm(startersDirectory, { recursive: true, force: true }); });
  const starter = await roundStarter(localHost, reference, starters, "numbers", home), client = starter.actions;
  owner = starter.owner;
  localHost.actionRegistry(reference).registerProvider({ provider: { provider_id: "d65bf8a5-d5cd-43f2-ad2a-010d4de22186", kind: "plugin", title: "Fixture" }, definitions: [ping],
    handlers: [{ ...ping, handle(context) { handled.push(context.call_id); answered.push(context.answers_plugins); return "pong"; } }] });
  await grantGoalsMcp(served, project, "agent:probe", [ping]);
  const action = { capability_id: ping.capability_id, provider_id: "d65bf8a5-d5cd-43f2-ad2a-010d4de22186" };
  const start: AgentStartInput = { session: { runtime_id: "probe", session_id: "s" }, task: "读取项目", role_id: "reader", directory: { canonical_path: home, realpath_verified: true }, action_tools: [action] };
  // A number written into the request body is dropped before the handler (W1-b): the round's number is never the plugin's to give.
  const started = newCallId();
  await withCallId(started, () => client.invoke(agentHostCapabilities.startRun, ["probe", { ...start, call_id: "forged" } as AgentStartInput]));
  assert.equal((request as { call_id?: unknown } | undefined)?.call_id, undefined, "the Runtime is never given the written number");
  assert.notEqual(execution?.call_id, "forged");
  assert.equal(request?.role?.actions?.tools.length, 1, "the round was offered the tool");
  // The Runtime calls its tools later, in its own loop, outside the call that started the round.
  await tools!.invoke(action, {});
  await tools!.invoke(action, {});
  assert.equal(handled.length, 2);
  assert.equal(execution?.call_id, started, "the start the Runtime is given carries the number of the typed call that started it");
  assert.deepEqual(handled, [started, started], "every tool call of the round has the round's number");
  // Started inside another plugin's call, for a conversation a third is given: each of them stands behind what the round reads (S-observation-records 14).
  const { install_id, installation_generation } = starter.context, definition = { ...ping, capability_id: "fixture.agent.begin", operation: "command" as const };
  const inside = { actor_id: owner.actor_id, project_id: project.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: "asker" }, answers_plugins: ["reader"], permissions: [], beforeEffect: async () => {} } as unknown as ActionExecutionContext;
  await runInPluginAction({ install_id, installation_generation, definition, caller: inside }, () => client.invoke(agentHostCapabilities.startRun, ["probe", start]));
  await tools!.invoke(action, {});
  assert.deepEqual(answered, [undefined, undefined, ["reader", "asker"]]);
});

test("装配不带任何默认 Runtime：命令行 Runtime 已删除，没给 Prologue 时运行时列表为空", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-composition-empty-"));
  const localHost = new MolisWorkLocalHost();
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: "project-a" });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => null }), store = new LocalProjectDatabase(join(directory, "starters.db"));
  try {
    assert.deepEqual(composition.agentHost.descriptors(), [], "a Host registers only what its owner supplied");
    assert.deepEqual(await (await directoryReader({ localHost, reference, store }, "empty")).invoke(agentHostCapabilities.listRuntimes, []), []);
    // RAC-182: the runtime directory is offered to plugins only; the Host's own client is not one.
    await assert.rejects(localHost.actionClient(reference).invoke(hostOwnCall(reference), agentHostCapabilities.listRuntimes, []), { code: "actions.forbidden" });
  } finally {
    await composition.dispose();
    store.close();
    await localHost.closeProject(reference);
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("装配之后，插件经动作就能拿到运行时列表", async () => {
  const item = await fixture(null);
  try {
    const runtimes = await (await directoryReader(item, "runtimes")).invoke(agentHostCapabilities.listRuntimes, []);
    assert.deepEqual(runtimes.map((entry) => entry.runtime_id), [READ_ONLY]);
    // 没有接宿主审批的 Runtime 只读：写入与命令如实报不支持
    assert.equal(runtimes[0]?.capabilities["text-edit"], "unsupported");
    assert.equal(runtimes[0]?.capabilities.command, "unsupported");
  } finally {
    await close(item);
  }
});

test("S-15 a plugin whose Manifest does not declare agent:run starts no round of its own (decision 127)", async () => {
  const real = await realpath(await mkdtemp(join(tmpdir(), "ws-"))), item = await fixture({ workspace_id: "w", canonical_path: real, realpath_verified: true, display_name: "ws" });
  try {
    const actions = await directoryReader(item, "undeclared", { roles: [{ role_id: "reader", name: "Reader", execution: "read-only" as const, prompts: ["reader"], host_tools: ["read-file"] }] });
    const session = await actions.invoke(agentHostCapabilities.createSession, [READ_ONLY, { title: "读取项目" }]);
    await assert.rejects(actions.invoke(agentHostCapabilities.startRun, [READ_ONLY, { session, role_id: "reader", task: "看看代码" }]), { code: "actions.plugin_permission" });
  } finally { await close(item); await rm(real, { recursive: true, force: true }); }
});
test("S-15 a plugin that declares agent:run and not workspace:read is given no project folder for its rounds (decision 127)", async () => {
  const real = await realpath(await mkdtemp(join(tmpdir(), "ws-"))), item = await fixture({ workspace_id: "w", canonical_path: real, realpath_verified: true, display_name: "ws" });
  try {
    const roles = { roles: [{ role_id: "reader", name: "Reader", execution: "read-only" as const, prompts: ["reader"], host_tools: ["read-file"] }] }, start = async (name: string, permissions: Record<string, boolean>) => {
      const actions = await directoryReader(item, name, roles, permissions), session = await actions.invoke(agentHostCapabilities.createSession, [READ_ONLY, { title: "读取项目" }]);
      return actions.invoke(agentHostCapabilities.startRun, [READ_ONLY, { session, role_id: "reader", task: "看看代码", directory: { canonical_path: real, realpath_verified: true } }]);
    };
    await assert.rejects(start("folderless", { "agent:run": true }), { code: "actions.plugin_permission", message: /workspace:read/u });
    await assert.rejects(start("ungranted", { "agent:run": true, "workspace:read": false }), { code: "actions.plugin_permission", message: /workspace:read/u });
    await assert.rejects(start("reading", { "agent:run": true, "workspace:read": true }), /Not used by this fixture/u, "declared, it reaches the Runtime");
  } finally { await close(item); await rm(real, { recursive: true, force: true }); }
});
test("插件的角色从它自己的 Manifest 解析；只读的可用，会写的不可用", async () => {
  const item = await fixture(null);
  try {
    const declared = { roles: [
      { role_id: "reader", name: "Reader", execution: "read-only" as const, prompts: ["reader"], host_tools: [] },
      { role_id: "writer", name: "Writer", execution: "text-edit" as const, prompts: ["reader"], host_tools: ["edit-file"] }] };
    const roles = await (await directoryReader(item, "roles", declared))
      .invoke(agentHostCapabilities.availableRoles, [READ_ONLY]);
    const reader = roles.find((role) => role.role_id === "reader");
    const writer = roles.find((role) => role.role_id === "writer");
    assert.equal(reader?.available, true);
    assert.equal(writer?.available, false, "Runtime 没接宿主审批，会写的角色就该不可用");
    // A plugin is told the role's dictionary words, or its code where no text context is installed (as here); which capability the Runtime
    // lacks is the Host's own diagnostic, read where the Host decides.
    assert.equal(writer?.reason, "agent.capability_unavailable");
    const decided = item.composition.agentHost.availableRoles(READ_ONLY, declared as never).find(role => role.role_id === "writer");
    assert.ok(decided && !decided.available);
    assert.deepEqual([decided.code, decided.text_key], ["agent.capability_unavailable", "workbench.agent-host.error.role-unsupported"]);
    assert.match(decided.reason, /text-edit/);
    // RAC-195, RAC-182: a call no running plugin makes has no declaration to read roles from, and is refused as not a plugin's.
    await assert.rejects(item.localHost.actionClient(item.reference).invoke(hostOwnCall(item.reference), agentHostCapabilities.availableRoles, [READ_ONLY] as never), { code: "actions.forbidden" });
  } finally {
    await close(item);
  }
});

test("没有声明 Agent 的插件，一个角色都拿不到", async () => {
  const item = await fixture(null);
  try {
    const plain = await directoryReader(item, "no-agent");
    assert.deepEqual(await plain.invoke(agentHostCapabilities.availableRoles, [READ_ONLY]), [], "没声明就是没有，不是给个默认角色");
    // RAC-182: 也不能点名别的插件来读它的角色（输入里没有插件这一项）
    await assert.rejects(plain.invoke(agentHostCapabilities.availableRoles, [READ_ONLY, "4195638c-0ef3-4d89-9f95-e97baad5e8c8"] as never), { code: "actions.input_invalid" });
  } finally {
    await close(item);
  }
});

test("项目没绑定工作区时，插件不能在任意目录里启动一轮", async () => {
  const item = await fixture(null);
  try {
    await assert.rejects(
      startReading(item, "/tmp/anywhere"),
      { code: "agent.directory_unauthorized" },
    );
  } finally {
    await close(item);
  }
});

test("插件不能在宿主没授权的目录里启动一轮", async () => {
  const real = await realpath(await mkdtemp(join(tmpdir(), "ws-")));
  const item = await fixture({
    workspace_id: "w", canonical_path: real, realpath_verified: true, display_name: "ws",
  });
  try {
    await assert.rejects(
      startReading(item, "/somewhere/else"),
      { code: "agent.directory_unauthorized" },
      "授权的是这个项目绑定的目录，不是插件报上来的那个",
    );
  } finally {
    await close(item);
    await rm(real, { recursive: true, force: true });
  }
});

test('Git result projection excludes active, uncertain, undelivered and foreign reviews without turning approval into success', { timeout: 60_000 }, async t => {
  // The results projection is the Git plugin's own action since batch 109-2, read over the platform's review queue (`services.reviews.list`),
  // which lists only Git's own installation's reviews of its declared kinds in the calling project.
  const { gitActions } = await import('@molis-ai/molis-work-plugin-git');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('this test sends nothing'); });
  const f = await gitHomeHost(t);
  await writeFile(join(f.repo, 'README.md'), 'changed\n');
  const store = new LocalProjectDatabase(join(f.root, 'plugins.sqlite'));
  t.after(() => store.close());
  // A caller holds what Git's actions declare; Git, not the caller, holds the review kinds.
  const grants = ['artifact:read', 'artifact:write', 'storage:private', 'workspace:read', 'vcs:run'];
  const reader = callerPlugin('gitresults', Object.fromEntries(grants.map(grant => [grant, false])));
  await startPlugin(f.host, f.reference, store, reader, { grants, dependencies: f.host.client(f.reference) });
  const actions = reader.actions(f.projectId);
  const diff = await actions.invoke(gitActions.inspect, { workspace_id: f.workspaceId, kind: 'diff', path: ['README.md'], side: 'worktree' });
  assert.ok(diff.outcome === 'diff', 'the fixture repository reads');
  // The pending review is one Git really asked for; the others are rows of the same installation, kind and card, settled each way.
  const asked = await actions.invoke(gitActions.prepareIndex, { workspace_id: f.workspaceId, files: [{ path: ['README.md'], revision: diff.revision }], action: 'stage', operation_id: 'pending-operation' });
  const queue = f.agent.agentHost.reviews;
  const real = queue.get(asked.review_id)!;
  const install_id = real.reference.owner.install_id;
  assert.equal(real.plugin_id, '920e5488-c8d1-41dc-a336-5bcfd3581a69');
  for (const id of ['approved', 'unknown', 'undelivered', 'done', 'failed', 'denied', 'other-workspace', 'other-project']) {
    const project_id = id === 'other-project' ? 'project-b' : f.projectId;
    queue.request({ ...structuredClone(real), reference: { ...real.reference, owner: { ...real.reference.owner, project_id }, id, version: 'proposal-1' }, review_id: id, project_id,
      operation: { ...real.operation!, operation_id: id, workspace_id: id === 'other-workspace' ? 'other' : f.workspaceId } as typeof real.operation,
      requested_at: '2026-09-22T00:00:00Z' }, { plugin_id: '920e5488-c8d1-41dc-a336-5bcfd3581a69', install_id, kind: 'git-index', holds: () => true });
    queue.registerDecisionHandler(id, async (_input, commit) => commit());
    await queue.respond({ review_id: id, version: 'proposal-1', decision: id === 'denied' ? 'reject' : 'approve', actor_id: 'reviewer' });
    if (id === 'denied') continue;
    queue.consumeApproval(id);
    if (id === 'unknown') queue.uncertain(id, { code: 'actions.outcome_unknown', text_key: 'workbench.assistant-card-view.status-unknown' });
    else if (id === 'undelivered') queue.deliveryFailed(id, { code: 'actions.delivery_unknown', text_key: 'workbench.agent-review.error.delivery-unknown' });
    else if (id === 'failed') queue.settle(id, { ok: false, error: { code: 'actions.conflict', text_key: 'common.error.conflict' } });
    else if (id !== 'approved') queue.settle(id, { ok: true });
  }
  const reconciliation = { actor_id: 'reconciler', at: '2026-09-22T00:05:00Z', reason: 'original process ended before dispatch' };
  queue.recordReconciliation('failed', reconciliation);
  const result = (await actions.invoke(gitActions.results, { workspace_id: f.workspaceId })).items.map(one => one.result);
  assert.deepEqual(result.map(one => [one.operation_id, one.outcome]).sort(), [['denied', 'denied'], ['done', 'succeeded'], ['failed', 'failed']]);
  assert.ok(result.every(one => one.review.decided_by === 'reviewer'));
  assert.deepEqual(result.find(one => one.operation_id === 'failed')?.review.reconciliation, reconciliation);
  // The plugin gets the platform's words already read (its page cannot read workbench keys), with the code to act on.
  assert.deepEqual(result.find(one => one.operation_id === 'failed')?.review.failure, { code: 'actions.conflict', text: { literal: readWorkbenchText('common.error.conflict') } });
  await assert.rejects(actions.invoke(gitActions.results, { workspace_id: 'unlinked' }), { code: 'git.workspace_unavailable' });
});

test("装配缺服务时按主人给出带码的错误，调用方分得出缺的是哪一块（BL-221）", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-composition-refusals-"));
  const localHost = new MolisWorkLocalHost();
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, workspaceFor: () => null });
  try {
    await assert.rejects(composition.refreshExternalMcp({ project_id: "project-a" } as never),
      (error: Error & { code?: string; kind?: string }) => error.code === "host.project_connection_unavailable" && error.kind === "unavailable");
  } finally {
    await composition.dispose();
    await localHost.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("BL-221 BL221-REFUSAL-01 BL221-REFUSAL-02 missing Runtime and inference reject through public composition", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bl221-missing-services-"));
  const localHost = new MolisWorkLocalHost({ completeText: null });
  const composition = composeAgentHost({ prompts: declaredPrompts, localHost, homeDirectory: directory, workspaceFor: () => null });
  const reference = molisWorkHostProjectReference({ databasePath: join(directory, "project.db"), projectId: "project-a" });
  let resolved = 0;
  try {
    await assert.rejects(localHost.actionClient(reference).invoke(
      { actor_id: "web-user", project_id: reference.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["projects:settings"] },
      agentWriteCheckerActions.list, {}),
    (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "host.agent_runtime_unavailable");
      assert.equal(error.kind, "unavailable");
      return true;
    });
    await assert.rejects(composition.inference.completeText({
      protocol: "anthropic-compatible", endpoint: "http://127.0.0.1:1", model: "unused", prompt: "unused",
      credential_ref: "unused", resolveCredential: () => { resolved++; return null; },
      max_output_tokens: 1, timeout_ms: 1000,
    }), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "host.inference_unavailable");
      assert.equal(error.kind, "unavailable");
      return true;
    });
    assert.equal(resolved, 0, "unavailable inference never resolves a credential");
    assert.deepEqual(composition.agentHost.descriptors(), [], "the refusals create no fallback Runtime");
  } finally {
    await composition.dispose(); await localHost.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// A plugin's read-only round (a Schedule task's, say: batch 113 P3a, D-23). It reads what the project's enabled parts offer by the space's
// default, as the Host's own Agent (`agent:<runtime>`), and only narrows from there: the project's read queries, never a write, a send or a
// deletion, never an action only the person has, never another project, and not once its plugin or the action is turned off. These take the
// place of the task grant subject tests (S-task-grant-subjects), whose ledger is gone; their refusals are asserted here with their codes.

const ROUND_PLUGIN = "7755b66f-2754-4b61-aba0-a1f865404d12";
/** The plugin Agent service runs its rounds on the Prologue Runtime; the fixture's Runtime answers under its id. */
const PROLOGUE = "prologue";
const roundEmpty = { type: "object", properties: {} } as const;
function roundAction(capability_id: string, fields: Partial<ActionDefinition["action"]> & { operation?: "query" | "command" } = {}): ActionDefinition {
  const { operation = "query", ...action } = fields;
  return { capability_id, operation, action: { title: capability_id, description: "What a round may or may not reach", kind: operation === "query" ? "query" : "operation",
    effect: "read", scope: "project", audiences: ["agent", "user"], permissions: [], subject_kinds: [], input_schema: roundEmpty,
    ...(operation === "query" ? { output_schema: { type: "object" } } : {}), ...action } } as ActionDefinition;
}
/** `notes` is the plugin's project read; the others are what a read-only round must never reach. */
const roundNotes = roundAction("roundreader.notes.list");
const roundReport = roundAction("roundreader.report", { operation: "command", effect: "local_write", scheduling: "concurrent", permissions: ["storage:private"] });
const roundReach = {
  "an action only the person has": roundAction("roundreader.mine.list", { audiences: ["user"] }),
  "a Home-wide read": roundAction("roundreader.home.list", { scope: "home" }),
  "a query that writes": roundAction("roundreader.touch", { effect: "local_write" }),
  "a write": roundAction("roundreader.change", { operation: "command", effect: "local_write" }),
  "a send out of the Home": roundAction("roundreader.send", { operation: "command", effect: "external_send" }),
  "a deletion": roundAction("roundreader.wipe", { operation: "command", effect: "destructive" }),
  "an external local_write": roundAction("roundreader.external", { operation: "command", effect: "local_write", external: true }),
  "a command using a network service": roundAction("roundreader.fetch", { operation: "command", effect: "local_write", permissions: ["materials:fetch"] }),
  "a change requiring review": roundAction("roundreader.review", { operation: "command", effect: "local_write", agent_scenario: {
    id: "review", title: "Review change", instructions: "Have the person review this change.",
    review: { kind: "change", title: "Review this change", fields: [{ field: "note", label: "Note" }] },
  } }),
  "a process": roundAction("roundreader.exec", { operation: "command", effect: "exec" }),
};
const roundBrief: ActionDefinition = { capability_id: "roundreader.brief", operation: "command", action: { title: "Brief", description: "Runs one of its roles",
  kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: ["agent:run"], subject_kinds: [], scheduling: "concurrent",
  input_schema: { type: "object" }, output_schema: { type: "object" } } };

type BoundReport = Awaited<ReturnType<NonNullable<AgentActionClient["bindRoundReport"]>>>;
type RoundCalls = (gateway: AgentActionClient | undefined, report?: BoundReport) => Promise<void>;

/**
 * A Home assembled as the product assembles it and served over its web server, with the round reader in every project and a Runtime of
 * our own: each round runs `during` with the action gateway the Host gave it (the calls a model would make), then ends.
 */
async function roundWorld(t: TestContext, extraPermissions: readonly string[] = [], onReport?: (context: PluginStartContext, caller: ActionExecutionContext) => Promise<unknown>) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "read-only-round-")));
  const contexts: PluginStartContext[] = [];
  const handled: Array<{ capability_id: string; actor_id: string; audit_actor_id: string | undefined }> = [];
  const reached = [roundNotes, roundReport, ...Object.values(roundReach)];
  const definition: PluginDefinition = { manifest: { prompts: declarationsOf([agentPrompt("brief", "Read what the project offers.", { layer: "role" })]), plugin_uuid: ROUND_PLUGIN, name: "Round reader",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: "agent:run", reason: "Run its background tasks" }, { permission: "materials:fetch", reason: "Fetch for a separate command" },
      { permission: "storage:private", reason: "Keep its own report" }, ...extraPermissions.map(permission => ({ permission, reason: "Read the requested materials" }))], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [...reached, roundBrief],
    ...(onReport ? { databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private",
      schema: "CREATE TABLE round_reports (note TEXT NOT NULL);" } } } : {}),
    agent: { roles: [{ role_id: "brief", name: "Brief", execution: "read-only", prompts: ["brief"], host_tools: [] },
      { role_id: "summary", name: "Summary", prompts: ["brief"], host_tools: [] },
      { role_id: "operator", name: "Operator", execution: "operate", prompts: ["brief"], host_tools: [] }] } },
    prompt_bodies: bodiesOf([agentPrompt("brief", "Read what the project offers.", { layer: "role" })]),
    async start(context) {
      contexts.push(context);
      const handlers = reached.map(action => ({ ...action, handle(caller: ActionExecutionContext) {
        handled.push({ capability_id: action.capability_id, actor_id: caller.actor_id, audit_actor_id: caller.audit_actor_id });
        return action === roundReport && onReport ? onReport(context, caller) : {};
      } }));
      return { actions: [...handlers, { ...roundBrief, async handle(_caller, input) {
        assert.ok(context.services?.agents && context.services.actions, "the plugin declares agent:run");
        const { gateway, role, ...round } = input as Omit<PluginAgentStartInput, "role"> & { role: string; gateway?: true };
        if (!gateway) return context.services.agents.start({ ...round, role });
        // As Coding starts one: the round uses what the space has through the gateway, under its own role.
        const { actions } = context.services, session = await actions.invoke(agentHostCapabilities.createSession, [PROLOGUE, { title: round.title }]);
        return actions.invoke(agentHostCapabilities.startRun, [PROLOGUE, { session, role_id: role, task: round.task, action_gateway: true }]);
      } }] };
    } };
  /** Holds an availability check so the test can revoke the action while its call is under way. */
  const hold: { action?: string; armed?: boolean; entered?: PromiseWithResolvers<void>; release?: PromiseWithResolvers<void> } = {};
  const localHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [definition] },
    actionAvailability: async (caller, action) => {
      if (hold.armed && caller.actor_id === `agent:${PROLOGUE}` && action.capability_id === (hold.action ?? roundNotes.capability_id) && hold.entered && hold.release) {
        hold.armed = false; hold.entered.resolve(); await hold.release.promise;
      }
      return { available: true };
    } });
  let served: Awaited<ReturnType<typeof serveTestHost>> | undefined;
  t.after(async () => {
    hold.release?.resolve();
    try { await served?.close(); } finally { try { await localHost.close(); } finally { await rm(home, { recursive: true, force: true }); } }
  });
  const composition = localHost.ensureAgentService(home, () => { throw new Error("The Host binds its Home's Agent service when it is built"); });
  served = await serveTestHost(null, { home, host: localHost });
  const rounds: Array<{ gateway: AgentActionClient | undefined; tools: boolean; title: string; task: string; panel: (() => boolean) | undefined }> = [];
  let during: RoundCalls | undefined;
  await composition.ready;
  // The runtime keeps the conversations; what a round of one is given is seen here instead of being run.
  const adapter = composition.agentHost.adapter(PROLOGUE), readSession = adapter.readSession.bind(adapter);
  const probe: Pick<AgentRuntimeAdapter, "read" | "observe" | "control" | "start"> = {
    async read() { throw new Error("Not used by this fixture"); },
    observe(ref, listener) {
      queueMicrotask(() => listener({ ref, phase: "completed", turns: [{ kind: "assistant", text: "读完了" }], awaiting_input: [] as unknown } as AgentRunView));
      return () => {};
    },
    async control() {},
    async start(given) {
      const frozenRole = given.role;
      assert.ok(frozenRole, "the Host froze the role");
      const gateway = frozenRole.action_gateway?.client;
      rounds.push({ gateway, tools: frozenRole.actions !== undefined, title: (await readSession(given.session)).title, task: given.task, panel: frozenRole.side_panel });
      await during?.(gateway, frozenRole.action_gateway?.report);
      const ref = { run_id: `r${rounds.length}`, session_id: given.session.session_id };
      return { ref, frozen: { role_id: frozenRole.role_id, execution: frozenRole.execution,
        directory: given.directory, model_id: "probe",
        prompts: frozenRole.prompts.map(prompt => ({ prompt_id: prompt.prompt_id, hash: prompt.hash, layer: promptLayerOf(prompt) })),
        host_tools: [...frozenRole.host_tools], skills: [], mcp_tools: [], mcp_sources: [], text_materials: [], budget: null, action_tools: given.action_tools,
        ...(frozenRole.action_gateway ? { action_gateway: true as const } : {}), ...frozenCompactionOf(frozenRole), ...(frozenRole.reply_locale ? { reply_locale: frozenRole.reply_locale } : {}) } };
    },
  };
  Object.assign(adapter, probe);

  const person = (project_id: string, permissions: readonly string[] = ["agent:run"]): ActionCallContext => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user",
    principal: simulatedPrincipal("user"), project_id, permissions: [...permissions] });
  /** A project with the round reader started in it, as the person opening it starts it. */
  async function open(name: string) {
    const project = await served!.createProject(name);
    const views = await localHost.inspectActions(person(project.project_id), project.reference);
    const view = views.find(item => item.capability_id === roundNotes.capability_id);
    assert.ok(view && contexts.length, "the round reader runs in the project");
    const run = async (input: Partial<PluginAgentStartInput> & { gateway?: true }, calls?: RoundCalls) => {
      during = calls;
      try {
        return await localHost.actionClient(project.reference).invoke(person(project.project_id), { capability_id: roundBrief.capability_id, provider_id: view.provider.provider_id },
          { request_id: randomUUID(), role: "brief", title: "读一读", task: "读这个项目能读的", ...input });
      } finally { during = undefined; }
    };
    return { project, providerId: view.provider.provider_id, run };
  }
  const found = async (gateway: AgentActionClient | undefined) => { assert.ok(gateway, "the round has the Host's gateway"); return gateway.discover(); };
  const exact = (view: Pick<ActionView, "capability_id" | "provider">): ExactActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
  /** Takes a plugin out of a project, as the person does on the project's plugin settings. */
  const removePlugin = async (projectId: string, plugin_id: string) => {
    await served!.web.delete(`/api/settings/projects/${encodeURIComponent(projectId)}/plugins`, { plugin_id, expected_revision: await projectPluginRevision(served!.web, projectId) });
  };
  return { home, localHost, served: served!, rounds, handled, hold, open, person, found, exact, removePlugin };
}

const roundRefused = (code: string) => ({ code });
const roundReference = (provider_id: string, action: Pick<ActionDefinition, "capability_id">): ExactActionReference => ({ capability_id: action.capability_id, provider_id });

test("S-task-grant-subjects a reader can report only to its own installation for this run", { timeout: 120_000 }, async t => {
  const kept: unknown[] = [], w = await roundWorld(t, [], async (context, caller) => {
    await caller.beforeEffect();
    await assert.rejects(context.services!.actions!.invoke(roundReach["a write"], {}), { code: "actions.forbidden" });
    const storage = context.services!.storage!;
    storage.set("round-result", "reported");
    const database = context.services!.database!;
    await database.transaction(tx => { tx.run("INSERT INTO round_reports (note) VALUES (?)", ["reported"]); });
    kept.push(storage.get("round-result"), database.all("SELECT note FROM round_reports").map(row => row.note));
    return {};
  });
  const a = await w.open("Reported round");
  await addProjectPlugin(w.served.web, a.project.project_id, builtinPluginUuid("todo"));
  const other = todoActions.create;
  for (const action of [other, roundNotes, roundReach["a send out of the Home"], roundReach["a deletion"],
    roundReach["an external local_write"], roundReach["a command using a network service"], roundReach["a change requiring review"], roundReach["a process"]]) {
    await assert.rejects(a.run({ report_action: action.capability_id }), { code: "actions.forbidden" }, action.capability_id);
  }
  await assert.rejects(a.run({ role: "operator", report_action: roundReport.capability_id }), { code: "actions.forbidden" });
  assert.deepEqual(w.rounds, []);
  let finished: BoundReport | undefined;
  await a.run({ report_action: roundReport.capability_id }, async (gateway, report) => {
    assert.ok(gateway && report);
    assert.equal(report.view.provider.provider_id, a.providerId);
    assert.equal(report.view.capability_id, roundReport.capability_id);
    // The gateway still grants only project reads, even to a round that has its own report tool.
    const foreign = (await gateway.discover()).find(view => view.provider.plugin_id === TODO_PLUGIN_ID);
    assert.ok(foreign);
    for (const ref of [w.exact(report.view), roundReference(a.providerId, roundReach["a write"]), roundReference(foreign.provider.provider_id, other)]) {
      await assert.rejects(gateway.invoke(ref, {}), roundRefused("mcp.action_revoked"));
    }
    await report.submit({}, new AbortController().signal);
    finished = report;
  });
  assert.deepEqual(kept, ["reported", ["reported"]], "though the call that asked has answered");
  await assert.rejects(finished!.submit({}, new AbortController().signal), { name: "AbortError" }, "its round is over");
  await a.run({}, async (_gateway, report) => { assert.equal(report, undefined); });
  await a.run({ role: "summary", report_action: roundReport.capability_id }, async (gateway, report) => {
    assert.ok(gateway && report);
    assert.deepEqual(await gateway.discover(), [], "binding a report adds no project reads to an implicitly read-only role");
  });
  await a.run({ report_action: roundReport.capability_id }, async (_gateway, report) => {
    assert.ok(report);
    w.hold.action = roundReport.capability_id;
    w.hold.entered = Promise.withResolvers(); w.hold.release = Promise.withResolvers(); w.hold.armed = true;
    const inFlight = assert.rejects(report.submit({}, new AbortController().signal), roundRefused("mcp.action_revoked"));
    await w.hold.entered.promise;
    await allowClientActions(w.localHost, `agent:${PROLOGUE}`, a.project.project_id, [report.view], false);
    w.hold.release.resolve();
    await inFlight;
    await assert.rejects(report.submit({}, new AbortController().signal), roundRefused("mcp.action_revoked"));
  });
  assert.deepEqual(w.handled.map(call => call.capability_id), [roundReport.capability_id]);
});

test("S-surface-round only a plugin's own conversation gets the side panel, and only while the plugin holds the permission", { timeout: 120_000 }, async t => {
  const w = await roundWorld(t, [AGENT_SIDE_PANEL_PERMISSION], async () => ({}));
  const a = await w.open("Side panel");
  const panelOf = async (input: Parameters<typeof a.run>[0]) => { await a.run(input); return w.rounds.at(-1)!.panel; };
  await grantPartitionFixture(w.localHost, a.project, ROUND_PLUGIN, ["agent:run", "materials:fetch", "storage:private"]);
  assert.equal(await panelOf({ role: "operator", gateway: true }), undefined, "asked for in the Manifest and not agreed to");
  await grantPartitionFixture(w.localHost, a.project, ROUND_PLUGIN);
  const given = await panelOf({ role: "operator", gateway: true });
  assert.equal(given?.(), true);
  // A round the plugin runs for itself, and one that reports to it, are no conversation the person follows.
  assert.equal(await panelOf({ role: "operator" }), undefined);
  assert.equal(await panelOf({ role: "brief", report_action: roundReport.capability_id }), undefined);
  const { service } = w.localHost.permissions!, letPlugin = (enabled: boolean) => switchPluginContext(service, [{ plugin_uuid: ROUND_PLUGIN }], { plugin_uuid: ROUND_PLUGIN, side_panel: true, enabled });
  await letPlugin(false);
  assert.equal(given!(), false, "taken back, a round under way is refused its next look");
  assert.equal(await panelOf({ role: "operator", gateway: true }), undefined);
  await letPlugin(true);
  assert.equal(given!(), true);
});

test("S-surface-round a round is started by the person's own action or a job of the plugin's, and by nobody for a scheduled request, an Agent's call or a start outside both", () => {
  const by = (audience: "user" | "agent") => ({ definition: roundBrief, caller: { actor_id: "a", project_id: "p", audience, principal: simulatedPrincipal(audience), permissions: [] } });
  assert.deepEqual([startedBy(by("user"), false), startedBy(by("user"), true), startedBy(by("agent"), false), startedBy(undefined, false)], ["person", undefined, undefined, undefined]);
  // The name says nothing: a plugin may keep a job called `continue` itself. Whether the platform has the session go on is asked where that is known.
  assert.deepEqual([startedBy({ job: "continue" }, false), startedBy({ job: "due" }, false)], ["job", "job"]);
});

test("S-15 C-08 C-09 a round that may act is shown a send out and a deletion, and runs one only with the person's approval of that call, still good when it is sent", { timeout: 120_000 }, async t => {
  const w = await roundWorld(t);
  // In a conversation of the plugin's that its page started a round of, and in a piece of its work that a role which acts was given (S-agent-works).
  for (const input of [{ gateway: true as const }, {}]) { const a = await w.open(`Operator round ${Object.keys(input)}`); await a.run({ role: "operator", ...input }, async gateway => {
    assert.ok(gateway?.prepareReview);
    for (const action of [roundReach["a send out of the Home"], roundReach["a deletion"]]) {
      const view = (await w.found(gateway)).find(item => item.capability_id === action.capability_id);
      assert.ok(view?.availability.available, action.capability_id + " is listed");
      const ref = w.exact(view), ran = w.handled.length;
      await assert.rejects(gateway.invoke(ref, {}), roundRefused("mcp.action_revoked"), "called without an approval");
      assert.equal(w.handled.length, ran);
      await gateway.invoke(ref, {}, undefined, undefined, await gateway.prepareReview(view, {}));
      assert.deepEqual(w.handled.slice(ran).map(call => call.capability_id), [action.capability_id], "the approved call ran, once");
      const approved = await gateway.prepareReview(view, {});
      await allowClientActions(w.localHost, `agent:${PROLOGUE}`, a.project.project_id, [view], false);
      await assert.rejects(gateway.invoke(ref, {}, undefined, undefined, approved), roundRefused("mcp.action_revoked"), "turned off after the approval");
      assert.equal(w.handled.length, ran + 1);
    }
  }); }
});

async function offerRoundFeed(t: TestContext, w: Awaited<ReturnType<typeof roundWorld>>, round: Awaited<ReturnType<typeof w.open>>, beforeRead?: () => Promise<void>) {
  const { project } = round;
  const body = "Only the authorized reader sees this Feed body";
  const { item, definition, handler } = await w.localHost.withProject(project.reference, async ({ store }) => {
    const source = (await createLocalFeedSourceService(store.db, project.project_id).register({ kind: "web_query", query: "Fixture source" })).source;
    const feed = createLocalFeedApplication(store.db, undefined, project.project_id);
    const item = feed.ingestItem({ source, externalId: "round-feed-body",
      title: "Fixture item", summary: "A summary", body, occurredAt: "2026-12-10T00:00:00.000Z", attention: false }).item;
    const definition = feedManifest.actions!.find(action => action.capability_id === feedContentActions.read.capability_id);
    const handler = createFeedContentHandlers(feed, project.project_id, async item => {
      await beforeRead?.();
      return item;
    }).find(action => action.capability_id === feedContentActions.read.capability_id);
    assert.ok(definition && handler);
    return { item, definition, handler };
  });
  // Register Feed's actual declaration and content reader over the isolated Feed library.
  const provider_id = "fixture.feed-content";
  t.after(w.localHost.actionRegistry(project.reference).registerProvider({ provider: { provider_id,
    kind: "plugin", plugin_id: FEED_PLUGIN_ID, title: "Feed", project_id: project.project_id }, definitions: [definition], handlers: [handler] }));
  const read = roundReference(provider_id, feedContentActions.read), input = { item_id: item.item_id };
  const client = w.localHost.actionClient(project.reference);
  const permissioned = w.person(project.project_id, ["feed:read", "evidence:read"]);
  assert.equal((await client.invoke(permissioned, read, input) as { body: string }).body, body);
  return { read, input, body };
}

test("S-15 a plugin with agent:run and without feed:read cannot discover or read Feed bodies through its Agent", async t => {
  const w = await roundWorld(t), round = await w.open("Feed permission");
  const { read, input } = await offerRoundFeed(t, w, round);
  await round.run({}, async gateway => {
    assert.ok(gateway);
    await assert.rejects(gateway.invoke(read, input), { kind: "forbidden" });
    assert.ok(!(await w.found(gateway)).some(view => view.capability_id === read.capability_id && view.availability.available));
    assert.ok(gateway.discoverOne);
    assert.ok(!(await gateway.discoverOne(read))?.availability.available);
    await w.localHost.permissions!.service.patchToggle(w.person(round.project.project_id), {
      scope: { kind: "partition", partitionId: round.project.project_id }, subjectKey: "plugin:" + ROUND_PLUGIN,
      capability: capability.action(read.capability_id), enabled: true,
    });
    await assert.rejects(gateway.invoke(read, input), { kind: "forbidden" });
  });
});

test("S-15 turning off the originating plugin's feed:read during an Agent read prevents delivery of the Feed body", async t => {
  const w = await roundWorld(t, ["feed:read"]), round = await w.open("Live Feed permission");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let hold = false;
  const { read, input, body } = await offerRoundFeed(t, w, round, async () => {
    if (hold) { entered.resolve(); await release.promise; }
  });
  let refusedAtDelivery = false;
  const run = round.run({}, async gateway => {
    assert.ok(gateway);
    assert.ok(gateway.discoverOne);
    assert.equal((await gateway.discoverOne(read))?.availability.available, true);
    assert.equal((await gateway.invoke(read, input) as { body: string }).body, body);
    hold = true;
    const pending = gateway.invoke(read, input);
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("the Feed read ended before hydration"))]);
      await setServiceSwitch(w.localHost.permissions!.service, ROUND_PLUGIN, round.project.project_id, "feed:read", false);
    } finally { release.resolve(); }
    await assert.rejects(pending, { code: "actions.plugin_permission" });
    refusedAtDelivery = true;
  });
  await run;
  assert.equal(refusedAtDelivery, true);
});

test("S-task-grant-subjects C-11 C-08 C-09 a read-only round reads only this project's enabled read queries: never a write, a send or a deletion, never the person's own actions, never another project, and nothing once its plugin or the action is turned off", { timeout: 120_000 }, async t => {
  const w = await roundWorld(t), a = await w.open("Round"), b = await w.open("Other project");
  // Todo is a partition plugin: each project keeps its own to-dos. Jelly is taken out of this project, so it is not one of its enabled parts.
  for (const project of [a.project, b.project]) {
    await addProjectPlugin(w.served.web, project.project_id, builtinPluginUuid("todo"));
    await w.localHost.actionClient(project.reference).invoke(w.person(project.project_id, TODO_ACTION_PERMISSIONS), todoActions.create, { title: `只在 ${project.display_name}` });
  }
  await addProjectPlugin(w.served.web, a.project.project_id, builtinPluginUuid("jelly"));
  await w.removePlugin(a.project.project_id, builtinPluginUuid("jelly"));
  await a.run({}, async gateway => {
    const views = await w.found(gateway), ids = views.map(view => view.capability_id);
    // Only narrows: the round's catalog is this project's read queries, nothing that writes, sends or deletes (C-08), nothing Home-wide.
    for (const view of views) assert.ok(view.operation === "query" && view.action.effect === "read" && view.action.scope === "project", `${view.capability_id} is a project read`);
    assert.ok(ids.includes(roundNotes.capability_id), "the plugin's own project read is there by the space's default");
    const todoList = views.find(view => view.capability_id === "todo.items.list");
    assert.ok(todoList, "an enabled part's project read is there too");
    // (b, C-08) an action only the person has, a write, a send, a deletion, a query that writes, a Home-wide read: not listed, refused, not run.
    for (const [name, action] of Object.entries(roundReach)) {
      assert.equal(ids.includes(action.capability_id), false, `${name} is not in the round's catalog`);
      await assert.rejects(gateway!.invoke(roundReference(a.providerId, action), {}), roundRefused("mcp.action_revoked"), name);
    }
    await assert.rejects(gateway!.invoke(roundReference(a.providerId, roundBrief), {}), roundRefused("mcp.action_revoked"), "the round cannot start another round");
    // The person's memories are Home-wide too: what the round may look up of them is handed to it beside its actions, and is none of them.
    await assert.rejects(gateway!.invoke(roundReference(MEMORY_PROVIDER_ID, memoryActions.list), {}), roundRefused("mcp.action_revoked"), "nor the person's memories");
    // (a) a plugin the project has not enabled offers the round nothing, and naming its read is refused.
    // The catalog may still name it, as it does for the person, but only as unavailable, and the call is refused before it runs.
    assert.ok(views.filter(view => view.capability_id === jellyActions.calendar.capability_id).every(view => view.availability.available === false && view.availability.code === "actions.plugin_disabled"),
      "a part the project has not enabled is not callable");
    await assert.rejects(gateway!.invoke(roundReference(JELLY_PLUGIN_ID, jellyActions.calendar), {}), roundRefused("actions.plugin_disabled"), "a part the project does not have");
    // The round's calls are the Host's own Agent's in this project; an identity a tool input names is dropped before the action runs.
    for (const field of ["actor_id", "grant_subject", "audit_actor_id"]) await gateway!.invoke(w.exact(views.find(view => view.capability_id === roundNotes.capability_id)!), { [field]: "agent:task:x:y:z" });
    // (c, C-11) every part the round reaches is this project's; only this project's to-dos, and naming another project in the input reads
    // nothing of it (the field is not the action's, so it is dropped before the action runs).
    assert.ok(views.every(view => !view.provider.project_id || view.provider.project_id === a.project.project_id), "nothing of another project");
    const { items } = await gateway!.invoke(w.exact(todoList), { view: "all" }) as { items: Array<{ title: string }> };
    assert.deepEqual(items.map(item => item.title), [`只在 ${a.project.display_name}`], "only its own project's to-dos");
    const asked = await gateway!.invoke(w.exact(todoList), { view: "all", all_projects: true }) as { items: Array<{ title: string }> };
    assert.deepEqual(asked.items.map(item => item.title), [`只在 ${a.project.display_name}`], "there is no reading across projects to ask for");
    const named = await gateway!.invoke(w.exact(todoList), { view: "all", project_id: b.project.project_id }) as { items: Array<{ title: string }> };
    assert.deepEqual(named.items.map(item => item.title), [`只在 ${a.project.display_name}`], "naming the other project reads nothing of it");
  });
  assert.deepEqual(w.handled.map(call => call.capability_id), [roundNotes.capability_id, roundNotes.capability_id, roundNotes.capability_id], "only the reads ran");
  assert.deepEqual([...new Set(w.handled.map(call => call.actor_id))], [`agent:${PROLOGUE}`], "each call is the round's, never the identity a tool input named");
  assert.ok(w.handled.every(call => /^agent:prologue:[^:]+$/.test(call.audit_actor_id ?? "")), "the author recorded is the round's session");
  assertWrittenNowhere(w.home, "agent:task:x:y:z", "the identity a tool input named");

  // A round in the other project reaches only that project (C-11).
  await b.run({}, async gateway => {
    const views = await w.found(gateway);
    assert.ok(views.every(view => !view.provider.project_id || view.provider.project_id === b.project.project_id), "nothing of another project");
    const todoList = views.find(view => view.capability_id === "todo.items.list");
    assert.ok(todoList);
    const { items } = await gateway!.invoke(w.exact(todoList), { view: "all", project_id: a.project.project_id }) as { items: Array<{ title: string }> };
    assert.deepEqual(items.map(item => item.title), [`只在 ${b.project.display_name}`], "the same read in the other project reads that project's to-dos only");
  });

  // (a, C-09) turned off mid-way: the person turns the round's read off (an explicit deny of that one action), and takes Todo out of the project.
  const before = w.handled.length;
  await a.run({}, async gateway => {
    const views = await w.found(gateway);
    const notes = w.exact(views.find(view => view.capability_id === roundNotes.capability_id)!), todoList = views.find(view => view.capability_id === "todo.items.list")!;
    // A call already under way is refused when the action is turned off meanwhile.
    w.hold.entered = Promise.withResolvers(); w.hold.release = Promise.withResolvers(); w.hold.armed = true;
    const pending = assert.rejects(gateway!.invoke(notes, {}), roundRefused("mcp.action_revoked"), "the call under way is refused");
    await w.hold.entered.promise;
    await allowClientActions(w.localHost, `agent:${PROLOGUE}`, a.project.project_id, [notes], false);
    w.hold.release.resolve();
    await pending;
    assert.equal((await w.found(gateway)).some(view => view.capability_id === roundNotes.capability_id), false, "and it leaves the catalog");
    await assert.rejects(gateway!.invoke(notes, {}), roundRefused("mcp.action_revoked"), "the next call is refused");
    await w.removePlugin(a.project.project_id, builtinPluginUuid("todo"));
    assert.ok((await w.found(gateway)).filter(view => view.capability_id === "todo.items.list").every(view => view.availability.available === false),
      "a part the project no longer has is not callable");
    await assert.rejects(gateway!.invoke(w.exact(todoList), { view: "all" }), roundRefused("actions.plugin_disabled"), "and its read is refused");
  });
  assert.equal(w.handled.length, before, "nothing ran after it was turned off");
});

test("Decision 91: a plugin Agent receives the original task and session title past the old caps", async t => {
  const world = await roundWorld(t), project = await world.open("Long background round");
  const title = "Long scheduled  title\n".repeat(16) + "Last line";
  const task = "Original instruction with  spacing.\r\n".repeat(5_800) + "Final line 🟢";
  await project.run({ task, title });
  assert.equal(world.rounds.length, 1);
  assert.equal(world.rounds[0]!.title, title);
  assert.ok(world.rounds[0]!.task === task, "the whole task reaches the runtime that handles on-demand delivery");
});

test("P1-05 ai-01: composeAgentHost and assistantRoundActions fail closed when UnifiedPermissionService is unavailable", async t => {
  const { host: localHost, home } = await openTestHome(t);
  const project_ref = await testProjectReference(localHost, home)(PERSONAL_SPACE_PROJECT_ID);
  const hostWithoutPermissions = Object.create(localHost, { permissions: { value: undefined } }) as MolisWorkLocalHost;
  assert.throws(() => composeAgentHost({ prompts: declaredPrompts, localHost: hostWithoutPermissions, workspaceFor: () => null }), { code: "actions.unavailable" });
  const actions = await assistantRoundActions(
    hostWithoutPermissions,
    { work_id: "work-no-ups", session_id: null, scope: { kind: "project", project_id: project_ref.project_id }, project_ref } as never,
    () => new Set(),
  ).actions!("prologue", { validate: () => {} });
  await assert.rejects(() => actions.discover(), { code: "assistant.authority" });
});

// S-task-grant-subjects (2026-12-10): a read-only round's report command may write its own installation's data; a read-only callback
// run for that same command (availability, subject state) carries no report binding and stays read-only.
test("S-task-grant-subjects a read-only callback inside the report command cannot write, while the report command itself can", () => {
  const instance = { install_id: "install-1", installation_generation: "1" };
  const report = { capability_id: "probe.round.report", provider_id: "provider-1" };
  const definition = { capability_id: report.capability_id, operation: "command" } as unknown as ActionDefinition;
  const caller = { actor_id: "agent:prologue", project_id: "p1", permissions: [], query_only: true, plugin_round_report: report,
    current_action: { capability_id: report.capability_id, provider_id: report.provider_id }, beforeEffect: async () => {} } as unknown as ActionExecutionContext;

  runInPluginAction({ install_id: instance.install_id, installation_generation: instance.installation_generation, activation: instance, definition, caller },
    () => assert.doesNotThrow(() => assertPluginActionCurrent(instance, "private-storage"), "the report command writes its own storage"));

  assert.throws(() => pluginReadOnlyCallback(instance, definition, caller, () => assertPluginActionCurrent(instance, "private-storage")),
    { code: "actions.forbidden" }, "a read-only callback of the same command writes nothing");
});
