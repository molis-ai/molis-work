import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { RESULT_READERS } from "@molis-ai/molis-work-contracts/text-range";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginAgentWork, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { capability, mcpReadTrust, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentActionClient, AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { agentPrompt, declarationsOf, declaredPrompts, offeredChild } from "./fixtures/agent-prompts.js";
import { count, until, write } from "./fixtures/assistant-gateway.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { compactionAnswer, userBlocks } from "./fixtures/compaction.js";
import { connectorAssistantModel, toolField } from "./fixtures/connector-assistant-model.js";
import { declarationManifest } from "./fixtures/declaration-manifest.js";
import { mcpToolsHttp } from "./fixtures/mcp-tools-http.js";
import { callerPlugin } from "./fixtures/plugin-callers.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

type Wire = {
  tools: { name: string; input_schema: { properties?: Record<string, unknown> } }[];
  messages: unknown[];
  system: unknown;
};
const project_id = "acceptance";
const scope = { kind: "partition", partitionId: project_id } as const;
const person = { actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] } as const;
const ownerOf = (plugin_id: string) => ({ project_id, plugin_id, actor_id: person.actor_id, install_id: randomUUID() });
const names = (body: Wire) => body.tools.map(tool => tool.name).sort();
const folderReads = ["read", "list", "search"];
const hasResult = (body: Wire, text: string) => userBlocks(body).some(block =>
  block.type === "tool_result" && JSON.stringify(block.content).includes(text));

async function roundHost(t: TestContext, script: (body: Wire, request: number) => Response | Promise<Response>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "molis-round-authority-")));
  const path = join(root, "shared");
  await mkdir(path);
  const directory = { canonical_path: path, realpath_verified: true };
  const requests: Wire[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body: Wire = JSON.parse(init.body);
    const snapshot = compactionAnswer(body);
    if (snapshot !== undefined) return reply(undefined, snapshot);
    requests.push(body);
    return script(body, requests.length);
  });
  const permissions = testPermissionService({ host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined } });
  const queue = new AgentReviewQueue({ permissions });
  const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, reviewQueue: queue,
    app: { appId: "io.molis.round-acceptance", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  t.after(async () => { await adapter.close(); queue.close(); await rm(root, { recursive: true, force: true }); });
  const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  host.register(adapter);
  const finish = (ref: AgentRunRef) => until(async () => {
    const view = await adapter.read(ref);
    if (["failed", "stopped", "cancelled", "awaiting-review"].includes(view.phase)) assert.fail(view.stop_reason ?? view.phase);
    return view.phase === "completed" ? view : undefined;
  }, "completed run " + ref.run_id);
  return { adapter, host, queue, permissions, directory, requests, finish };
}

test("ACC-02 Coding reader needs live trust for each MCP read and never gains write access", { timeout: 45_000 }, async t => {
  const inputSchema = { type: "object", properties: { note_id: { type: "string" } }, required: ["note_id"] };
  const remote = await mcpToolsHttp(t, [
    { name: "lookup", description: "Read one note", inputSchema, annotations: { readOnlyHint: true } },
    { name: "replace", description: "Change a note", inputSchema, annotations: { readOnlyHint: false, destructiveHint: false } },
  ]);
  const owner = ownerOf(codingManifest.plugin_uuid);
  const f = await roundHost(t, async (body, turn) => {
    if (turn === 2 || turn === 4) return reply();
    assert.ok(turn === 1 || turn === 3);
    const selected = body.tools.filter(tool => tool.input_schema.properties?.note_id);
    assert.equal(selected.length, 1);
    if (turn === 3) await f.permissions.patchToggle(person, { ...toggle, enabled: false });
    return reply({ name: selected[0]!.name, input: { note_id: "n" + turn } });
  });
  const library = f.adapter.mcpLibrary!;
  const saved = await library.save(owner, { expected_version: 0, label: "Notebook", enabled: true, transport: "http",
    endpoint: remote.endpoint, auth: { kind: "none" }, connect_timeout_ms: 5000, idle_timeout_ms: 5000 });
  await library.control(owner, saved.id, "connect");
  const [server] = await library.list(owner);
  assert.ok(server);
  const lookup = server.tools.find(tool => tool.tool === "lookup"), replace = server.tools.find(tool => tool.tool === "replace");
  assert.ok(lookup && replace);
  const toggle = { scope, subjectKey: "mcp:" + saved.id, capability: capability.mcpTrustAnnotations };
  const authority: AgentStartAuthority = { manifest: codingAgentManifest, mcp_owner: owner, prompts: codingPrompts, authorizedDirectories: [] };
  const session = await f.host.createSession("prologue", { ...owner, role_id: "reader", title: "MCP facts" }, authority);
  const start = (tool: typeof lookup) => f.host.start("prologue", { ...owner, session, role_id: "reader",
    task: "Check the note.", mcp_tools: [tool] }, authority);
  await assert.rejects(start(lookup), { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.tools-mode" });
  assert.deepEqual(remote.calls, []);
  assert.equal(f.requests.length, 0);
  const { grantId } = await f.permissions.recordGrant(person, { ...toggle, origin: "explicit_grant", source: "ui_toggle",
    coverage: { identity: server.connection_identity } });
  assert.equal(mcpReadTrust(f.permissions, scope, saved.id, server.connection_identity), grantId);
  assert.equal(mcpReadTrust(f.permissions, scope, saved.id, "different-service"), undefined);
  await assert.rejects(start(replace), { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.tools-mode" });
  assert.equal(f.requests.length, 0);
  const first = await f.finish((await start(lookup)).ref);
  assert.equal(first.frozen.execution, "read-only");
  assert.deepEqual(remote.calls, ["lookup"]);
  assert.ok(hasResult(f.requests[1]!, "actual reply"));
  assert.deepEqual(f.queue.list(project_id, "pending"), []);
  for (const row of f.queue.list(project_id)) {
    assert.partialDeepStrictEqual(f.queue.receipt(row.review_id)?.source, { kind: "policy", owner: "agent.mcp-trust", id: grantId });
  }
  const allows = (await f.permissions.listGrants(person, { scopeKey: "partition:acceptance", effect: "allow" })).items;
  assert.deepEqual(allows.map(row => row.grantId), [grantId]);
  // Turn the switch off after the next round was frozen, while its model is about to call the very same tool.
  const revoked = await f.finish((await start(lookup)).ref);
  assert.equal(mcpReadTrust(f.permissions, scope, saved.id, server.connection_identity), undefined);
  assert.deepEqual(revoked.activity.map(step => [step.state, step.failure_reason]), [["failed", "not-authorized"]]);
  assert.deepEqual(remote.calls, ["lookup"]);
  assert.deepEqual(f.queue.list(project_id, "pending"), []);
  await assert.rejects(start(lookup), { code: "agent.role_execution_exceeded", text_key: "workbench.agent-host.error.tools-mode" });
  assert.equal(f.requests.length, 4);
  await library.control(owner, saved.id, "disconnect");
});

// The public action registry supplies both choices, including a real command that a narrowed child must never reach.
function notebook() {
  const service = new ActionService();
  const provider_id = randomUUID(), calls: string[] = [], note = randomUUID();
  const caller = { actor_id: "agent:prologue", project_id, audience: "agent", principal: { kind: "assistant" },
    permissions: ["notes:read", "notes:write"] } as const;
  service.registerProvider({ provider: { kind: "plugin", provider_id, title: "Notes" }, definitions: [count, write],
    handlers: [{ ...count, handle() { calls.push("read"); return { note }; } },
      { ...write, handle() { calls.push("write"); return { saved: true }; } }] });
  const client: AgentActionClient = { discover: async () => service.discover(caller),
    invoke: (ref, input, signal) => service.invoke({ ...caller, signal }, ref, input) };
  return { calls, client, note,
    read: { name: "read-capability", input: { provider_id, capability_id: count.capability_id, input: {} } },
    change: { name: "change-capability", input: { provider_id, capability_id: write.capability_id, input: { text: "forbidden" } } } };
}

function unknownPlugin(name: string, reverse = false) {
  const prompts = [agentPrompt("inspect", "Read the selected materials.", { layer: "role" })];
  const roles = [
    { role_id: "inspector", name, execution: "operate", prompts: ["inspect"], host_tools: ["ask-user", "read-file", "list", "search"] },
    { role_id: "observer", name: "Observer", execution: "read-only", prompts: ["inspect"], host_tools: [] },
  ];
  const manifest = parsePluginManifest(declarationManifest({ plugin_uuid: randomUUID(), name,
    agent: { roles: reverse ? roles.toReversed() : roles }, prompts: declarationsOf(prompts) }));
  return { owner: ownerOf(manifest.plugin_uuid), agent: manifest.agent!, name: manifest.name, prompts };
}

async function pluginRounds(t: TestContext) {
  const book = notebook(), text = randomUUID();
  const f = await roundHost(t, (body, turn) => {
    switch ((turn - 1) % 5) {
      case 0: return reply({ name: "read", input: { path: "result.txt" } });
      case 1: assert.ok(hasResult(body, text)); return reply(book.read);
      case 3: return reply(book.read);
      default: assert.equal(toolField(body.messages, "note"), book.note); return reply();
    }
  });
  const path = f.directory.canonical_path;
  await writeFile(join(path, "result.txt"), text);
  const run = async ({ owner, agent, name, prompts }: ReturnType<typeof unknownPlugin>) => {
    const authority = { manifest: agent, prompts, authorizedDirectories: [path], actions: async () => book.client };
    const session = await f.host.createSession("prologue", { ...owner, title: name, role_id: "inspector" }, authority);
    assert.deepEqual((await f.adapter.readSession(session)).owner, owner);
    const results = [];
    for (const folder of [true, false]) {
      const offset = f.requests.length;
      const handle = await f.host.start("prologue", { ...owner, session, role_id: "inspector", task: "Check the materials.",
        action_gateway: true, ...(folder ? { directory: f.directory } : {}) }, authority);
      const view = await f.finish(handle.ref);
      const offered = names(f.requests[offset]!);
      assert.deepEqual(offered, ["ask-user", "find-capabilities", "read-capability", "change-capability", "read-round-text",
        ...(folder ? [...folderReads, ...RESULT_READERS] : [])].sort());
      const outcomes = view.activity.map(step => [step.name, step.state]);
      assert.deepEqual(outcomes, [...(folder ? [["read", "completed"]] : []), ["read-capability", "completed"]]);
      results.push({ offered, outcomes });
    }
    return results;
  };
  return { run, permissions: f.permissions, path, calls: book.calls };
}

test("ACC-03 A public Manifest gives an unknown role gateway access and only the requested folder", { timeout: 30_000 }, async t => {
  const f = await pluginRounds(t);
  await f.run(unknownPlugin("Field notes"));
  assert.deepEqual(f.calls, ["read", "read"]);
});

test("ACC-04 Changing plugin identity and role order preserves execution but not the other plugin's grant", { timeout: 45_000 }, async t => {
  const f = await pluginRounds(t);
  const a = unknownPlugin("Field notes"), b = unknownPlugin("Research desk", true);
  assert.notEqual(a.name, b.name);
  assert.notEqual(a.owner.plugin_id, b.owner.plugin_id);
  assert.notEqual(a.owner.install_id, b.owner.install_id);
  assert.notEqual(a.agent.roles[0]!.role_id, b.agent.roles[0]!.role_id);
  // Project working folders above are distinct from a plugin's own lasting OS-picker consent.
  const target = capability.pluginDir(f.path);
  const subject = ({ owner }: typeof a) => ({ kind: "plugin" as const, pluginUuid: owner.plugin_id });
  const check = (plugin: typeof a) => f.permissions.check({ scope, subject: subject(plugin), capability: target, effect: "read",
    caller: { project_id, principal: { kind: "plugin", plugin_uuid: plugin.owner.plugin_id } } });
  const permit = (plugin: typeof a) => f.permissions.recordGrant(person, { scope, subjectKey: subjectKeyOf(subject(plugin)),
    capability: target, source: "os_picker", origin: "action_as_grant" });
  const grant = await permit(a);
  assert.partialDeepStrictEqual(check(a), { verdict: "allow", grantId: grant.grantId });
  assert.equal(check(b).verdict, "deny");
  const first = await f.run(a);
  const second = await f.run(b);
  assert.deepEqual(second, first);
  assert.deepEqual(f.calls, ["read", "read", "read", "read"]);
  assert.equal(check(b).verdict, "deny");
  const other = await permit(b);
  assert.notEqual(other.grantId, grant.grantId);
  await f.permissions.revoke(person, grant.grantId);
  assert.equal(check(a).verdict, "deny");
  assert.partialDeepStrictEqual(check(b), { verdict: "allow", grantId: other.grantId });
});

test("ACC-06 A reader child inherits the folder and gateway but cannot use its parent's change tool", { timeout: 45_000 }, async t => {
  const owner = ownerOf(randomUUID()), book = notebook(), file = randomUUID();
  const instruction = "Compare the local result and the note.";
  let parentTurns = 0, childTurns = 0;
  const childCalls: string[] = [];
  const f = await roundHost(t, body => {
    const offered = names(body);
    if (!userBlocks(body).some(block => block.text?.startsWith(instruction))) {
      if (++parentTurns > 1) return reply(undefined, "Checked.");
      assert.ok(offered.includes("change-capability"));
      const character = offeredChild(body.system, tools => tools.includes("read"));
      return reply({ name: "dispatch-subagent", input: { instruction, tools: [], character, idempotencyKey: "check" } });
    }
    for (const name of [...folderReads, "find-capabilities", "read-capability"]) assert.ok(offered.includes(name), name);
    for (const name of ["change-capability", "change-reversible", "write", "run-command"]) assert.ok(!offered.includes(name), name);
    switch (++childTurns) {
      case 1: return reply({ name: "read", input: { path: "result.txt" } });
      case 2: assert.ok(hasResult(body, file)); return reply(book.read);
      case 3: assert.equal(toolField(body.messages, "note"), book.note); return reply(book.change);
      default: return reply(undefined, "Compared both sources without changing either.");
    }
  });
  await writeFile(join(f.directory.canonical_path, "result.txt"), file);
  const manifest: AgentManifest = {
    roles: [{ role_id: "parent", name: "Parent", execution: "operate", prompts: [],
      host_tools: ["read-file", "list", "search", "dispatch-subagent", "await-subagents"] }],
    subagents: { parent_role_ids: ["parent"], roles: [{ role_id: "reader", name: "Reader", execution: "read-only",
      host_tools: ["read-file", "list", "search"] }] },
  };
  const authority: AgentStartAuthority = { manifest, prompts: [agentPrompt("reader", "Compare the evidence.")],
    authorizedDirectories: [f.directory.canonical_path], actions: async (_runtime, { session: target } = {}) => {
      assert.ok(target);
      return { ...book.client, invoke: (...args) => { childCalls.push(target.session_id); return book.client.invoke(...args); } };
    } };
  const session = await f.host.createSession("prologue", { ...owner, role_id: "parent", title: "Compare records" }, authority);
  const request = { ...owner, session, role_id: "parent", task: "Delegate the comparison.", directory: f.directory, action_gateway: true as const };
  const wider = structuredClone(manifest);
  wider.roles[0]!.execution = "read-only";
  wider.subagents!.roles[0]!.execution = "operate";
  await assert.rejects(f.host.start("prologue", request, { ...authority, manifest: wider }), { code: "agent.role_execution_exceeded" });
  assert.deepEqual((await f.adapter.readSession(session)).runs, []);
  assert.equal(f.requests.length, 0);
  const parent = await f.host.start("prologue", request, authority);
  const child = await until(async () => {
    const [item] = await f.adapter.subagents!.list(parent.ref);
    return item && item.state !== "running" ? item : undefined;
  }, "child settlement");
  assert.equal(child.state, "completed", child.error);
  assert.deepEqual(child.activity?.map(step => [step.name, step.state, step.error_code]), [
    ["read", "completed", undefined], ["read-capability", "completed", undefined],
    ["change-capability", "failed", "AGENT_TOOL_NOT_ALLOWED"],
  ]);
  assert.ok(child.child_run);
  assert.notEqual(child.child_run.session_id, session.session_id);
  assert.equal(childTurns, 4);
  assert.deepEqual(childCalls, [child.child_run.session_id]);
  const conversation = await f.adapter.subagents!.conversation!(parent.ref, child.subagent_id);
  assert.deepEqual(conversation.child.child_run, child.child_run);
  assert.ok(conversation.messages.some(message => message.kind === "assistant" && message.text === "Compared both sources without changing either."));
  assert.deepEqual(book.calls, ["read"]);
  assert.deepEqual(f.queue.list(project_id), []);
  await f.finish(parent.ref);
});

test("ACC-10 A plugin's background reader can query the project but cannot execute changes", { timeout: 90_000 }, async t => {
  const role_id = "brief";
  const { definition, id } = callerPlugin("round-brief", { "agent:run": true }, {
    prompts: [agentPrompt(role_id, "Read the current project note.", { layer: "role" })],
    block: { roles: [{ role_id, name: "Brief", execution: "read-only", prompts: [role_id], host_tools: [] }] },
  });
  const launch: ActionDefinition = { ...write, capability_id: "brief.start", action: { ...write.action, title: "Start brief",
    description: "Run the reader", scheduling: "concurrent", permissions: ["agent:run"], audiences: ["user"],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const lookup: ActionDefinition = { ...count, capability_id: "brief.note", action: { ...count.action, permissions: [],
    title: "Read note", description: "Read the project note", output_schema: { type: "object" } } };
  const stands: ActionDefinition = { ...count, capability_id: "brief.stands", action: { ...count.action, permissions: [],
    title: "Read brief", description: "How the brief stands", audiences: ["user"], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const save: ActionDefinition = { ...write, capability_id: "brief.save", action: { ...write.action, permissions: ["storage:private"] } };
  const readers: string[] = [], writes: unknown[] = [];
  const note = randomUUID();
  const plugin: PluginDefinition = { ...definition, manifest: { ...definition.manifest, actions: [launch, stands, lookup, save] },
    async start(context) {
      return { actions: [
        { ...launch, async handle() {
          assert.ok(context.services?.agents);
          return context.services.agents.start({ request_id: "brief", role: role_id, title: "Project brief", task: "Check today's note." });
        } },
        { ...stands, async handle(_caller, input) { return context.services!.agents!.read((input as { id: string }).id); } },
        { ...lookup, handle(caller) { readers.push(caller.actor_id); return { note }; } },
        { ...save, handle(_caller, input) { writes.push(input); return { saved: true }; } },
      ] };
    } };
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin] } } });
  const project = await home.createProject("Morning brief");
  const caller = { ...person, project_id: project.project_id, permissions: ["agent:run"] };
  const view = (await home.host.inspectActions(caller, project.reference)).find(row => row.capability_id === launch.capability_id);
  assert.ok(view);
  assert.equal(view.provider.plugin_id, id);
  const provider_id = view.provider.provider_id;
  const model = await connectorAssistantModel(t, home.home, (_body, turn) => {
    if (turn === 1) return { name: "read-capability", input: { provider_id, capability_id: lookup.capability_id, input: {} } };
    if (turn === 2) return { name: "change-capability", input: { provider_id, capability_id: save.capability_id, input: { text: "blocked" } } };
    return "Read the project note.";
  }, home.withCatalog);
  const composition = home.host.ensureAgentService(home.home, () => assert.fail("missing Home agent service"));
  await composition.ready;
  const adapter = composition.agentHost.adapter("prologue"), begin = adapter.start.bind(adapter);
  let begun: AgentRunRef | undefined;
  t.mock.method(adapter, "start", async (...given: Parameters<typeof begin>) => { const handle = await begin(...given); begun = handle.ref; return handle; });
  const client = home.host.actionClient(project.reference), { id: work } = await client.invoke(caller, { provider_id, capability_id: launch.capability_id }, {}) as { id: string };
  let result: PluginAgentWork;
  do { await new Promise(resolve => setTimeout(resolve, 20)); result = await client.invoke(caller, { provider_id, capability_id: stands.capability_id }, { id: work }) as PluginAgentWork; } while (result.state === "running");
  assert.deepEqual(result, { state: "succeeded", reply: "Read the project note.", open: null }, "it asks nobody and is no conversation of the person's");
  assert.deepEqual(readers, ["agent:prologue"]);
  assert.deepEqual(writes, []);
  const run = await adapter.read(begun!);
  assert.equal(run.frozen.execution, "read-only");
  assert.deepEqual(run.activity.map(step => [step.name, step.state]), [["read-capability", "completed"], ["change-capability", "failed"]]);
  // The change tool is not bound to a read-only round, so the runtime refuses the call by name before any Host check.
  assert.equal(run.activity[1]!.error_code, "AGENT_TOOL_NOT_ALLOWED");
  assert.equal(model.requests.length, 3);
  assert.equal(toolField(model.requests[1]!.messages, "note"), note);
  for (const request of model.requests) {
    const offered = names(request as Wire);
    assert.ok(offered.includes("find-capabilities") && offered.includes("read-capability"));
  }
  // The model is never offered a change tool; the call above is refused by name.
  assert.deepEqual(model.requests.map(request => names(request as Wire)
    .filter(name => ["change-capability", "change-reversible"].includes(name))), [[], [], []]);
});
