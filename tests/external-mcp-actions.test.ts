import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentMcpLibrary } from "@molis-ai/molis-work-contracts/services/agent-host";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { createPrologueNodeAdapter, AgentReviewQueue, prologueActionGateway } from "@molis-ai/molis-work-service-agent-host";
import { WORKFLOWS_ACTION_PERMISSIONS, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { workflowChoices } from "./fixtures/workflows-actions.js";
import { MolisWorkLocalHost, type MolisWorkProjectRuntime } from "../apps/local-host/dist/project-host.js";
import { createExternalMcpDirectory, EXTERNAL_MCP_PERMISSION, isMcpToolCapability, mcpInputContract, mcpToolDescription } from "../apps/local-host/dist/connectors/outbound-mcp.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

test("MCP discovery keeps the server, the locale and the units beyond the old 400-unit cutoff", () => {
  const description = "x".repeat(399) + "😀 latency in seconds";
  for (const [locale, source] of [["en", "External tool"], ["zh", "外部工具"], ["ja", "外部ツール"]] as const) {
    const text = runWithLocale(locale, () => mcpToolDescription("Time & Notes", description));
    assert.ok(text.includes(source));
    assert.ok(text.includes("Time & Notes"));
    assert.ok(text.endsWith(description));
  }
});

test("ASC-01 ASC-02 ASC-32 S-irreversible-callers: a connected external MCP tool is one directory action: local user and granted MCP client run it through the runtime's gate, a workflow step stops with the plain reason", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "external-mcp-actions-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  // The Home is served so that the project and the MCP client's grant are made the way a person makes them; this file keeps its own host (it needs `src` types of the directory).
  const served = await serveTestHost(t, { home, host });
  const project = await served.createProject("外部 MCP", ["feed", "workflows"].map(builtinPluginUuid));
  await writeFile(join(home, "server.mjs"), MCP_FIXTURE);
  let directoryAllowed = true;
  const openAdapter = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.external-mcp-test", appVersion: "1.0.0" }, reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    storageRoot: join(home, "runtime"), modelConfiguration: async () => null, resolveCredential: () => null,
    checks: { directoryAuthorized: async (id, directory) => directoryAllowed && id === project.project_id && directory === home } });
  let adapter = await openAdapter();
  const reference = project.reference;
  let directory = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  const owner = { project_id: project.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
  let library = adapter.mcpLibrary!;
  const runtime = await host.withProject(reference, project => project) as MolisWorkProjectRuntime;
  const user: ActionCallContext = { actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...WORKFLOWS_ACTION_PERMISSIONS, ...(await host.localPersonContext(reference)).permissions, EXTERNAL_MCP_PERMISSION] };
  const client = host.actionClient(reference);
  const notes = async () => (await readFile(join(home, "mcp-notes.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line).note);
  try {
    const saved = await library.save(owner, { expected_version: 0, label: "笔记服务", transport: "stdio", enabled: true, timeout_ms: 5000,
      directory: { canonical_path: home, realpath_verified: true }, executable: "node", argv: ["server.mjs"] });
    await library.control(owner, saved.id, "connect");
    await directory.sync(runtime, "prologue", library, owner);

    // The tool is discovered in the same directory, grouped under its server, with the shape the server declared.
    const view = (await client.discover(user)).find(row => isMcpToolCapability(row.capability_id) && row.action.title === "record_review_note")!;
    assert.ok(view, "the external tool is in the project directory");
    assert.equal(view.provider.title, "笔记服务");
    assert.equal(view.provider.plugin_id, undefined, "Coding is provenance, not the execution provider");
    assert.equal(view.provider.kind, "mcp");
    assert.equal(view.availability.available, true);
    assert.deepEqual((view.action.input_schema as { required: string[] }).required, ["note"]);
    const ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };

    // 1. The local user runs it directly.
    assert.deepEqual(await client.invoke(user, ref, { note: "直接调用" }), { text: "Saved one note: 直接调用", truncated: false });
    assert.equal(existsSync(join(home, "config/external-mcp-tools.json")), false, "SLIM-09 legacy external-mcp-tools.json is retired");
    assert.equal(existsSync(join(home, "config/external-mcp-actions.json")), false, "SLIM-09 legacy external-mcp-actions.json is retired");
    await assert.rejects(client.invoke(user, ref, { note: 1 }), { code: "actions.input_invalid" });

    // 2. A workflow does not use it as a step until 「执行前先问」 reaches workflows (P3b; user 2026-12-03 「先全部停用」). The Prologue
    // SDK's listing carries no annotations, so the tool says nothing about itself and counts as delete-class (S-irreversible-callers).
    assert.equal(view.action.effect, "destructive");
    const actions = bindActionClient(client, () => user);
    assert.ok(!(await workflowChoices(cursor => actions.invoke(w.actionSteps, { cursor }))).some(row => row.ref.capability_id === ref.capability_id), "the step list does not offer it");
    const stops = "这一步是删除类操作，现在不能在流程里自动执行。请把这一步从流程里去掉，需要时自己动手删除。";
    await assert.rejects(actions.invoke(w.create, { title: "消息记成外部笔记", chain: { stations: [{ plugin: "feed" },
      { plugin: "action", action: { ref, title: view.action.title, group: view.provider.title, mapping: { note: { from: "title" } } } }],
      links: [{ kind: "function", title_template: "", body_template: "{body}", instructions: "" }] } }), { code: "workflows.unavailable", message: new RegExp(stops) });
    const asWorkflow: ActionCallContext = { ...user, audience: "workflow", principal: simulatedPrincipal("workflow") };
    assert.deepEqual((await client.discover(asWorkflow)).find(row => row.capability_id === ref.capability_id)?.availability, { available: false, code: "actions.unavailable", reason: stops });
    await assert.rejects(client.invoke(asWorkflow, ref, { note: "工作流交来的标题" }), { code: "actions.unavailable", message: stops });
    assert.deepEqual(await notes(), ["直接调用"], "the workflow never reached the server");

    // 3. An external MCP client of Molis calls it only with an exact grant, under its own identity.
    const mcp = await served.mcp("client-x", project.project_id);
    // RAC-2491: the client reads the refusal as one (kind `forbidden`) across the process hop, not as a mistake in its input.
    await assert.rejects(mcp.client.invoke(mcp.caller, ref, { note: "未授权" }), { code: "mcp.action_revoked", kind: "forbidden" });
    await served.grant("client-x", project.project_id, [view]);
    assert.deepEqual(await mcp.client.invoke(mcp.caller, ref, { note: "MCP 客户端" }), { text: "Saved one note: MCP 客户端", truncated: false });
    assert.deepEqual(await notes(), ["直接调用", "MCP 客户端"], "every call reached the real server once");

    // Revoke while the real SDK is refreshing the selected server, after the directory's initial check.
    const validate = library.validate;
    library.validate = async (...args) => {
      const checked = await validate(...args);
      await served.revoke("client-x", project.project_id, [view]);
      return checked;
    };
    try {
      await assert.rejects(mcp.client.invoke(mcp.caller, ref, { note: "准备过程中已撤权" }), { code: "mcp.action_revoked", kind: "forbidden" });
      assert.deepEqual(await notes(), ["直接调用", "MCP 客户端"], "revocation after SDK discovery must prevent the actual stdio write");
    } finally { library.validate = validate; }

    // An enabled disconnected server stays usable on demand. Discovery starts no process, and missing authority cannot reconnect it.
    await library.control(owner, saved.id, "disconnect");
    // Sync preserves the exact discovered tool version.
    await directory.sync(runtime, "prologue", library, owner);
    const offline = (await client.discover(user)).find(row => row.capability_id === ref.capability_id)!;
    assert.equal(offline.availability.available, true);
    assert.equal((await library.list(owner))[0]?.health, "disconnected");
    await assert.rejects(client.invoke({ ...user, audience: "agent", permissions: [] }, ref, { note: "无权限不能重连" }), { code: "actions.forbidden" });
    assert.equal((await library.list(owner))[0]?.health, "disconnected");
    await library.control(owner, saved.id, "connect");
    await directory.sync(runtime, "prologue", library, owner);
    assert.ok((await client.discover(user)).some(row => row.capability_id === ref.capability_id && row.availability.available));
    assert.equal((await notes()).length, 2);

    // After a restart the saved server's tool is back in the directory before anyone opens the MCP settings:
    // the same reference, no process started by discovery, and available to the Assistant under its own identity.
    directory.close();
    await adapter.close?.();
    adapter = await openAdapter(); library = adapter.mcpLibrary!;
    directory = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
    assert.ok(!(await client.discover(user)).some(row => row.capability_id === ref.capability_id), "nothing is registered by itself");
    await directory.restore(reference, async () => library);
    const restored = (await client.discover(user)).find(row => row.capability_id === ref.capability_id)!;
    assert.ok(restored, "the saved server's tool is back after the restart");
    assert.equal(restored.provider.title, "笔记服务");
    assert.equal(restored.availability.available, true);
    assert.equal((await library.list(owner))[0]?.health, "disconnected");
    assert.deepEqual((await library.catalog!()).map(entry => entry.owner), [owner]);
    const assistant: ActionCallContext = { ...user, actor_id: "assistant:test-work", audience: "agent" };
    assert.ok((await client.discover(assistant)).some(row => row.capability_id === ref.capability_id));
    await assert.rejects(client.invoke({ ...assistant, project_id: "another-project" }, ref, { note: "跨项目拒绝" }), { code: "actions.scope_mismatch" });
    directoryAllowed = false;
    await assert.rejects(client.invoke(assistant, ref, { note: "撤销目录授权" }), /取消授权/);
    assert.equal((await library.list(owner))[0]?.health, "disconnected", "a revoked directory never starts a process");
    directoryAllowed = true;
    assert.deepEqual(await client.invoke(assistant, ref, { note: "重启后" }), { text: "Saved one note: 重启后", truncated: false });
    assert.equal((await notes()).length, 3);
    // Explicitly disabling the configuration refuses the old reference and starts no process.
    await library.save(owner, { id: saved.id, expected_version: saved.version, label: saved.label, enabled: false,
      transport: "stdio", timeout_ms: 5000, directory: saved.directory, executable: saved.executable, argv: saved.argv });
    await directory.sync(runtime, "prologue", library, owner);
    await assert.rejects(client.invoke(assistant, ref, { note: "停用后" }), { code: "actions.connection_unavailable" });
    assert.equal((await notes()).length, 3);
    // Removing the configuration removes its entries.
    await library.control(owner, saved.id, "remove");
    await directory.sync(runtime, "prologue", library, owner);
    assert.ok(!(await client.discover(user)).some(row => row.capability_id === ref.capability_id));
    // A removed server is not brought back by the next restart either.
    directory.close();
    directory = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
    await directory.restore(reference, async () => library);
    assert.ok(!(await client.discover(user)).some(row => row.capability_id === ref.capability_id));
  } finally {
    await served.close();
    directory.close();
    await host.close();
    await adapter.close?.();
    await rm(home, { recursive: true, force: true });
  }
});

test("D-22 a read-only agent reaches only trusted project reads through the real gateway", { timeout: 60_000 }, async t => {
  const local = await openTestHome(t, { catalogPolicy: false });
  const project = await local.createProject("Trusted MCP");
  const owner = { project_id: project.project_id, plugin_id: builtinPluginUuid("coding") };
  const calls: string[] = [];
  const tools = [
    { name: "delete_preview", annotations: { readOnlyHint: true, futureHint: true } },
    { name: "read_everything" },
    { name: "destroy", annotations: { destructiveHint: true } },
    { name: "mixed", annotations: { readOnlyHint: true, destructiveHint: true } },
    { name: "send", annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } },
  ].map(tool => ({ ...tool, description: tool.name, inputSchema: { type: "object", properties: {} } }));
  const server = createServer(async (request, response) => {
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString());
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    if (message.method === "tools/call") calls.push(message.params.name);
    const result = message.method === "initialize" ? { protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: "reader", version: "1" } }
      : message.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "actual reply" }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const library = (await local.host.projectMcp.library())!;
  const config = { label: "External notes", transport: "http" as const, enabled: true, timeout_ms: 5000,
    endpoint: `http://127.0.0.1:${address.port}/mcp`, auth: { kind: "none" as const } };
  const saved = await library.save(owner, { ...config, expected_version: 0 });
  await library.control(owner, saved.id, "connect");
  await local.host.projectMcp.refresh(owner);
  const setting = (enabled?: boolean) => local.web.post("/api/settings/connectors/methods/mcp/trust",
    { server_id: saved.id, project_id: owner.project_id, enabled });
  const caller: ActionCallContext = { actor_id: "agent:prologue", audience: "agent", principal: { kind: "assistant" },
    project_id: owner.project_id, permissions: [EXTERNAL_MCP_PERMISSION] };
  const client = local.host.actionClient(project.reference);
  const discover = async () => (await client.discover(caller)).filter(view => view.provider.kind === "mcp");
  const { executors } = prologueActionGateway({ operate: false, client: { discover,
    invoke: (reference, input, signal) => client.invoke({ ...caller, allowed_effects: ["read"], signal }, reference, input) } }, 5000);
  const read = async (name: string) => {
    const view = (await discover()).find(row => row.action.title === name)!;
    return executors["read-capability"]!({ callId: name, args: { provider_id: view.provider.provider_id, capability_id: view.capability_id, input: {} } } as never);
  };
  const check = async (enabled: boolean) => {
    const refs = (await library.list(owner))[0]!.tools;
    const validated = await library.validate(owner, refs);
    const views = await discover();
    for (const tool of tools) {
      const isRead = enabled && tool.name === "delete_preview";
      assert.equal(validated.find(row => row.tool === tool.name)?.trusted_read, isRead);
      const view = views.find(row => row.action.title === tool.name)!;
      assert.deepEqual([view.operation, view.action.effect], isRead ? ["query", "read"]
        : ["command", tool.name === "send" ? "external_send" : "destructive"]);
      if (isRead) assert.match(await read(tool.name), /actual reply/);
      else await assert.rejects(read(tool.name), { code: "HOST_RESPONSE_INVALID" });
    }
  };
  assert.deepEqual(await setting(), { enabled: false });
  await check(false);
  assert.deepEqual(await setting(true), { enabled: true });
  await check(true);
  const readView = (await discover()).find(row => row.action.title === "delete_preview")!;
  const held = (await local.host.holdMcpTool(readView))!;
  held.assertCurrent();
  assert.deepEqual(await setting(false), { enabled: false });
  assert.throws(held.assertCurrent, { code: "actions.provider_changed" });
  await check(false);
  assert.deepEqual(calls, ["delete_preview"]);
  await setting(true);
  await library.save(owner, { ...config, id: saved.id, expected_version: saved.version, endpoint: config.endpoint + "/changed" });
  await library.control(owner, saved.id, "connect");
  await local.host.projectMcp.refresh(owner);
  assert.deepEqual(await setting(), { enabled: false }, "a different target never inherits the previous service's trust");
  await check(false);
  assert.deepEqual(calls, ["delete_preview"]);
  await library.control(owner, saved.id, "disconnect");
});

async function savedExternalTool(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "external-mcp-lifetime-"));
  const host = new MolisWorkLocalHost({ completeText: null });
  const place = { project_id: "notes", storage_key: join(home, "notes.db") };
  const owner = { project_id: place.project_id, plugin_id: builtinPluginUuid("coding") };
  const user: ActionCallContext = { actor_id: "web-user", project_id: place.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [EXTERNAL_MCP_PERMISSION] };
  const library: AgentMcpLibrary = {
    list: async () => [{ id: "srv", connection_identity: "stable", label: "Notes", enabled: true, version: 1, health: "connected", transport: "stdio", timeout_ms: 5000, credential: "none", tools: [], resources: [] }],
    tools: async () => [{ server: "srv", trusted_read: false, connection_identity: "stable", server_label: "Notes", configuration_version: 1, tool: "read", version: "v1", description: "Read", input_schema: { type: "object" } }],
    live: () => true, call: async () => ({ text: "done", truncated: false }),
    save: async () => { throw new Error("Unexpected save"); }, control: async () => { throw new Error("Unexpected control"); },
    validateSources: async () => [], validate: async () => [],
  };
  const directory = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  t.after(async () => { directory.close(); await host.close(); await rm(home, { recursive: true, force: true }); });
  const read = () => host.inspectActionMetadata(user, place).filter(row => isMcpToolCapability(row.capability_id));
  await host.withProject(place, runtime => directory.sync(runtime, "prologue", library, owner));
  assert.equal(read().length, 1);
  return { home, host, place, owner, library, directory, read };
}

test("external MCP restore cannot replace a newer refresh in the same open project", async t => {
  const { home, host, place, owner, library, directory, read } = await savedExternalTool(t);
  directory.close();
  const restoring = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const pending = restoring.restore(place, async () => ({
    ...library, list: async owner => { entered.resolve(); await release.promise; return library.list(owner); },
  }));
  await entered.promise;
  const titles = () => read().map(row => row.action.title);
  try {
    await restoring.refresh(place, "prologue", {
      ...library, tools: async owner => (await library.tools!(owner)).map(tool => ({ ...tool, tool: "search" })),
    }, owner);
    assert.deepEqual(titles(), ["search"]);
    release.resolve();
    await pending;
    const live = titles();
    restoring.close();
    const reopened = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
    try {
      await reopened.restore(place, async () => ({ ...library, tools: async () => [],
        list: async owner => (await library.list(owner)).map(server => ({ ...server, health: "disconnected" })) }));
      assert.deepEqual({ live, restored: titles() }, { live: ["search"], restored: ["search"] });
    } finally { reopened.close(); }
  } finally { release.resolve(); restoring.close(); }
});

test("external MCP restore finishing after close cannot republish tools or overwrite the restart copy", async t => {
  const { home, host, place, library, directory, read } = await savedExternalTool(t);
  directory.close();
  const restoring = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const pending = restoring.restore(place, async () => ({
    ...library, list: async owner => { entered.resolve(); await release.promise; return library.list(owner); },
    tools: async owner => (await library.tools!(owner)).map(tool => ({ ...tool, tool: "late" })),
  }));
  await entered.promise;
  restoring.close();
  release.resolve();
  await pending;
  assert.equal(read().length, 0);
  const reopened = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  try {
    await reopened.restore(place, async () => ({ ...library, tools: async () => [],
      list: async owner => (await library.list(owner)).map(server => ({ ...server, health: "disconnected" })) }));
    assert.deepEqual(read().map(row => row.action.title), ["read"]);
  } finally { reopened.close(); }
});

test("external MCP restores the same tool after closing and reopening its project", async t => {
  const { host, place, directory, library, read } = await savedExternalTool(t);
  const before = read()[0]!;
  await host.closeProject(place);
  await host.withProject(place, () => undefined);
  assert.equal(read().length, 0);
  await directory.restore(place, async () => library);
  assert.deepEqual(read().map(row => row.capability_id), [before.capability_id]);
});

test("external MCP restore for a reopened project does not join the old project's pending restore", async t => {
  const { home, host, place, directory, library, read } = await savedExternalTool(t);
  directory.close();
  const restoring = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const old = restoring.restore(place, async () => {
    entered.resolve();
    await release.promise;
    return { ...library, tools: async owner => (await library.tools!(owner)).map(tool => ({ ...tool, tool: "old" })) };
  });
  await entered.promise;
  try {
    await host.closeProject(place);
    await host.withProject(place, () => undefined);
    const current = restoring.restore(place, async () => library);
    release.resolve();
    await Promise.all([old, current]);
    assert.deepEqual(read().map(row => row.action.title), ["read"]);
  } finally { release.resolve(); restoring.close(); }
});

test("listing the servers again while an external tool is being called replaces only what changed, so the call is not withdrawn", async () => {
  const home = await mkdtemp(join(tmpdir(), "external-mcp-resync-"));
  const host = new MolisWorkLocalHost({ completeText: null });
  const place = { project_id: "p1", storage_key: join(home, "project.db") };
  const tool = (name: string, description = name) => ({ server: "srv", server_label: "Srv", configuration_version: 1, tool: name, version: `shape-${name}`, description, input_schema: { type: "object", properties: { m: { type: "string" } } } });
  let tools = [tool("echo")], dispatched = 0, resync: (() => Promise<void>) | undefined;
  const library = { list: async () => [{ id: "srv", enabled: true, version: 1, health: "connected" }], tools: async () => tools, live: () => true,
    call: async (_owner: unknown, _tool: unknown, _args: unknown, options: { beforeDispatch?: () => Promise<void> }) => {
      // Between the handler's start and its dispatch (validation, workspace authority, clock) the settings page lists the servers.
      await resync?.();
      await options.beforeDispatch?.();
      dispatched++;
      return { text: "ok", truncated: false };
    } };
  const directory = createExternalMcpDirectory({ localHost: host, homeDirectory: home });
  const runtime = await host.withProject(place, project => project);
  const owner = { project_id: "p1", plugin_id: builtinPluginUuid("coding") };
  const sync = () => directory.sync(runtime, "prologue", library as never, owner);
  const client = host.actionClient(place, false);
  const user: ActionCallContext = { actor_id: "web-user", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [EXTERNAL_MCP_PERMISSION] };
  const find = async (name: string) => (await client.discover(user)).find(row => row.capability_id.endsWith(`.${name}`));
  try {
    await runWithLocale("en", sync);
    const echo = (await find("echo"))!;
    const ref = { capability_id: echo.capability_id, provider_id: echo.provider.provider_id };
    // A listing from another language adds a tool without withdrawing the unchanged one.
    resync = async () => { tools = [tool("echo"), tool("search")]; await runWithLocale("ja", sync); };
    assert.deepEqual(await client.invoke(user, ref, { m: "x" }), { text: "ok", truncated: false });
    assert.equal(dispatched, 1);
    assert.ok(await find("search"), "the new tool joined the directory");
    const same = (await find("echo"))!;
    assert.equal(same.capability_id, echo.capability_id, "the unchanged tool keeps its identity");
    // A tool whose description the server changed is replaced; its in-flight call is withdrawn before dispatch, the other is not.
    resync = async () => { tools = [tool("echo", "Echo, reworded"), tool("search")]; await runWithLocale("ja", sync); };
    await assert.rejects(client.invoke(user, ref, { m: "x" }), { code: "actions.provider_changed" });
    assert.equal(dispatched, 1, "the withdrawn call dispatched nothing");
    resync = undefined;
    assert.match((await find("echo"))!.action.description, /Echo, reworded/);
    const search = (await find("search"))!;
    assert.deepEqual(await client.invoke(user, { capability_id: search.capability_id, provider_id: search.provider.provider_id }, { m: "y" }), { text: "ok", truncated: false });
    // A tool the server stops offering leaves the directory.
    tools = [tool("search")];
    await sync();
    assert.equal(await find("echo"), undefined);
    assert.ok(await find("search"));
  } finally { directory.close(); await host.close(); await rm(home, { recursive: true, force: true }); }
});

// BL-155：MCP 参数标注只剩动作合同进目录时这一份（`mcpActionInputSchema`）——换包后 SDK 原样收下工具声明的 schema，
// 不再有自己的校验副本。这里钉住这一份：合法标注去掉传输层标注、保留 `default`（它是约束，不会注入默认值），坏标注让工具可见但不可用。
test("BL-155: the MCP parameter annotation rule has one copy, the action contract's: legal headers stripped, `default` kept, bad ones unavailable", () => {
  const annotated = (note: Record<string, unknown>) => ({ type: "object", properties: { note }, required: ["note"] });

  const kept = mcpInputContract(annotated({ type: "string", "x-mcp-header": "X-Note" }));
  assert.equal(kept.availability.available, true);
  assert.deepEqual(kept.schema, annotated({ type: "string" }));

  const withDefault = annotated({ type: "string", default: "x", "x-mcp-header": "X-Note" });
  assert.deepEqual((mcpInputContract(withDefault).schema.properties as Record<string, unknown>).note, { type: "string", default: "x" });

  const bad = [
    annotated({ type: "string", "x-mcp-header": "bad header" }),
    annotated({ type: "number", "x-mcp-header": "X-Note" }),
    { type: "object", properties: { a: { type: "string", "x-mcp-header": "X-Dup" }, b: { type: "string", "x-mcp-header": "x-dup" } } },
  ];
  for (const schema of bad) { const avail = mcpInputContract(schema).availability; assert.equal(avail.available ? undefined : avail.code, "actions.schema_unsupported"); }
});
