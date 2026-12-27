import { MCP_TOOLS } from "@molis-ai/molis-work-app-local-host";
import { assembleMcpCatalog } from "@molis-ai/molis-work-app-local-host/testing";
import type { MolisWorkRuntimeConnection } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionDefinition, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { RUNTIME_MCP_TOOLS, molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { addProjectPlugin, readMcpActionAccess } from "@molis-ai/molis-work-test-kit/local-host-http";
import { functionsActions } from "@molis-ai/molis-work-module-judgment-rules";
import { formActions, formManifest } from "@molis-ai/molis-work-plugin-form";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { datasetManifest } from "@molis-ai/molis-work-plugin-dataset";
import { pptManifest } from "@molis-ai/molis-work-plugin-ppt";
import { TRUSTED_REVIEW_READ_SCHEMA } from "@molis-ai/molis-work-contracts/services/project-approvals";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { serveTestHost } from "./fixtures/test-home.js";

const reference = (view: ActionView) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
const functionViews: ActionView[] = Object.values(functionsActions).map(action => ({ ...action,
  provider: { provider_id: "system.functions", title: "Functions", kind: "system" }, availability: { available: true },
}));
const creativeViews: ActionView[] = [formManifest, pagesManifest, datasetManifest, pptManifest].flatMap(manifest => manifest.actions!.map(action => ({
  ...action, provider: { provider_id: manifest.plugin_uuid, plugin_id: manifest.plugin_uuid, kind: "plugin" as const, title: manifest.name }, availability: { available: true as const },
})));
const names = (catalog: { tools: Array<{ name: string }> }) => catalog.tools.map(tool => tool.name);

/** The person's grant, saved through the access settings of a Host that serves the Home for the length of the call (the MCP servers of the Home are closed). */
async function grantActions(home: string, connection: MolisWorkRuntimeConnection, actions: ActionDefinition[], plugins: readonly string[]) {
  assert.ok(connection.projectId);
  const clientId = "runtime:codex", projectId = connection.projectId;
  const served = await serveTestHost(null, { home });
  try {
    // A plugin the project does not enable offers nothing to grant (batch 107): the person adds it first.
    for (const pluginId of plugins) await addProjectPlugin(served.web, projectId, pluginId);
    const offered = (await readMcpActionAccess(served.web, { clientId, projectId })).actions;
    const views = actions.map(action => {
      const view = offered.find(row => row.capability_id === action.capability_id);
      assert.ok(view, `${action.capability_id} is offered to ${clientId} in the project`);
      return view;
    });
    await served.grant(clientId, projectId, views);
  } finally { await served.close(); }
}

async function listToolNames(server: MolisWorkServer): Promise<string[]> {
  await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {} } });
  const listed = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) as { result: { tools: Array<{ name: string }> } };
  assert.ok(listed.result, JSON.stringify(listed));
  return listed.result.tools.map(tool => tool.name);
}

test("apps/mcp ships only platform tools; a Runtime gets the connection tools", () => {
  const platform = MCP_TOOLS.map(tool => tool.name);
  assert.ok(platform.includes("molis_work_v1_context_resolve"));
  assert.ok(platform.includes("molis_work_v1_review_request"));
  // A person decides in the workbench: no tool does it for them.
  assert.equal(platform.some(name => name.endsWith("_decide")), false);
  assert.equal(platform.some(name => name.startsWith("molis_work_v1_action_") || name.startsWith("molis_work_v1_functions_")), false);
  assert.deepEqual(RUNTIME_MCP_TOOLS.map(tool => tool.name).filter(name => !name.startsWith("molis_work_v1_context_")), ["molis_work_v1_project_delete"]);
});

test("the management review tool names no actor and says where the person decides: the host reads as the person on this machine", () => {
  const review = MCP_TOOLS.find(tool => tool.name === "molis_work_v1_review_request")!;
  assert.ok(review.description.includes("the person decides in the Molis Work workbench"));
  const schema = review.inputSchema as { properties: Record<string, unknown>; required: string[] };
  // The handler drops an actor_id, so a schema that lists or requires one would promise what is never read.
  assert.equal(Object.hasOwn(schema.properties, "actor_id"), false);
  assert.equal(schema.required.includes("actor_id"), false);
  for (const field of schema.required) assert.ok(Object.hasOwn(schema.properties, field), `${field} is described by the schema`);
});

// RAC-345, 44B: no management tool describes a plugin's action (Goals' `initialize` went with the plugins' management actions); review uses
// the common platform contract.
test("RAC-345 44B management lists no plugin's action and review uses the common platform contract", () => {
  assert.equal(MCP_TOOLS.some(item => item.name === "molis_work_v1_initialize"), false);
  const wire = MCP_TOOLS.find(item => item.name === "molis_work_v1_review_request")!.inputSchema;
  const { database_path: _path, project_id: _project, ...business } = wire.properties as Record<string, unknown>;
  assert.deepEqual(business, TRUSTED_REVIEW_READ_SCHEMA.properties);
  // The wire schema is as open as the business one (W1-b): an undeclared argument is dropped before the read, never kept.
  assert.equal(wire.additionalProperties, (TRUSTED_REVIEW_READ_SCHEMA as { additionalProperties?: unknown }).additionalProperties);
});

test("assembleMcpCatalog lists exactly the granted actions that are available now", () => {
  const actions = [...functionViews, ...creativeViews];
  const none = assembleMcpCatalog({ audience: "runtime", actions, actionToolName: molisWorkActionToolName });
  assert.deepEqual(names(none), RUNTIME_MCP_TOOLS.map(tool => tool.name), "no grant, no action tool");
  const invoke = functionViews.find(view => view.capability_id === functionsActions.invoke.capability_id)!;
  const formList = creativeViews.find(view => view.capability_id === formActions.list.capability_id)!;
  const granted = assembleMcpCatalog({ audience: "runtime", actions, actionToolName: molisWorkActionToolName,
    authorized_actions: [reference(invoke), reference(formList)] });
  assert.deepEqual(names(granted).filter(name => name.startsWith("molis_work_v1_action_")).sort(),
    [molisWorkActionToolName(invoke), molisWorkActionToolName(formList)].sort());
  assert.equal(granted.entries.find(entry => entry.definition.name === molisWorkActionToolName(formList))?.action?.provider.plugin_id, formManifest.plugin_uuid);
  for (const view of actions) assert.ok(granted.known_names.has(molisWorkActionToolName(view)), "every discovered action is a known name");
  assert.equal(names(granted).includes("molis_work_v1_review_request"), false, "a Runtime never lists a management tool");
  assert.ok(granted.known_names.has("molis_work_v1_review_request"));

  const offline = assembleMcpCatalog({ audience: "runtime", actionToolName: molisWorkActionToolName, authorized_actions: [reference(invoke)],
    actions: [{ ...invoke, availability: { available: false, code: "offline", reason: "offline" } }] });
  assert.equal(names(offline).includes(molisWorkActionToolName(invoke)), false, "an unavailable action is not listed even when granted");
  assert.ok(offline.known_names.has(molisWorkActionToolName(invoke)));
  assert.equal(offline.entries.filter(entry => entry.source === "action").length, 1, "W3-09-2-01: an exact grant retains the unavailable action for named dispatch");
  for (const wrong of [{ ...reference(invoke), provider_id: "other-provider" }]) {
    const denied = assembleMcpCatalog({ audience: "runtime", actions: [invoke], authorized_actions: [wrong] });
    assert.equal(denied.entries.filter(entry => entry.source === "action").length, 0, "a different provider confers no named-call authority");
  }
});

test("W1-f: a name two providers share is listed under each provider, the platform tools stay, and assembling never fails", () => {
  const invoke = functionViews.find(view => view.capability_id === functionsActions.invoke.capability_id)!;
  const twin: ActionView = { ...invoke, provider: { provider_id: "a-twin-provider", title: "Twin", kind: "system" } };
  const actions = [...functionViews, twin];
  const catalog = assembleMcpCatalog({ audience: "runtime", actions, actionToolName: molisWorkActionToolName,
    authorized_actions: actions.map(reference) });
  const qualified = (view: ActionView) => molisWorkActionToolName({ capability_id: `${view.provider.provider_id}.${view.capability_id}` });
  for (const tool of RUNTIME_MCP_TOOLS) assert.ok(names(catalog).includes(tool.name), `platform tool ${tool.name} is still listed`);
  assert.ok(names(catalog).includes(qualified(invoke)) && names(catalog).includes(qualified(twin)));
  assert.equal(names(catalog).includes(molisWorkActionToolName(invoke)), false, "the shared plain name goes to neither");
  assert.match(catalog.tools.find(tool => tool.name === qualified(twin))!.description ?? "", /Provider: a-twin-provider$/);
  for (const view of functionViews.filter(view => view !== invoke)) assert.ok(names(catalog).includes(molisWorkActionToolName(view)), "unshared names are unchanged");
  assert.equal(new Set(names(catalog)).size, names(catalog).length, "every listed name is one tool");
});

test("Pages Forms Dataset PPT actions take no identity fields: the project comes from the connection", () => {
  for (const view of creativeViews) {
    const properties = view.action.input_schema.properties ?? {};
    for (const field of ["project_id", "project_id", "database_path", "actor_id"]) {
      assert.equal(Object.hasOwn(properties, field), false, `${view.capability_id}.${field}`);
    }
  }
});

test("runtime named call of a management platform tool is authority_denied, not unknown", async () => {
  const server = new MolisWorkServer("runtime");
  try {
    await assert.rejects(
      () => server.callTool("molis_work_v1_review_request", { request_id: "unauthorized" }),
      (error: unknown) => error instanceof Error && "code" in error && (error as { code: string }).code === "mcp.authority_denied",
    );
    // There is no tool that decides for the person, for a Runtime or for the management audience.
    await assert.rejects(() => server.callTool("molis_work_v1_review_decide", { choice_id: "approve", request_key: "unauthorized" }), { code: "mcp.tool_unknown" });
  } finally {
    await server.close();
  }
});

test("RAC-2918: an embedded MCP owning its Home restores a bound session and discovers/invokes project tools", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-form-mcp-reconnect-"));
  const servers: MolisWorkServer[] = [];
  t.after(async () => {
    for (const server of servers) await server.close();
    await rm(home, { recursive: true, force: true });
  });
  const formList = molisWorkActionToolName(formActions.list);
  const runtimeHost = {
    homeDirectory: home,
    runtimeContext: { runtime_id: "codex", stable_work_context_id: "form-reconnect", host_declares_stable: true },
    webBaseUrl: "http://127.0.0.1:4173",
  };
  const first = new MolisWorkServer("runtime", null, runtimeHost);
  servers.push(first);
  assert.equal((await listToolNames(first)).includes(formList), false);

  const created = await first.handleMessage({
    jsonrpc: "2.0",
    id: 20,
    method: "tools/call",
    params: {
      name: "molis_work_v1_context_create_and_bind",
      arguments: { display_name: "闸门重连", binding_scope: "session", idempotency_key: "form-mcp-reconnect-1" },
    },
  }) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(created.result.isError, false, created.result.content[0]?.text);
  assert.equal((JSON.parse(created.result.content[0]?.text ?? "{}") as { status: string }).status, "bound", created.result.content[0]?.text);

  // Each MCP client is its own process in production; one Home has one Runtime owner per process, so the earlier server closes first.
  const firstConnection = first.runtimeConnection!;
  await first.close();
  await grantActions(home, firstConnection, [formActions.list], [formManifest.plugin_uuid]);
  const second = new MolisWorkServer("runtime", null, runtimeHost);
  servers.push(second);
  const secondNames = await listToolNames(second);
  assert.ok(secondNames.includes(formList), secondNames.join(","));
  const queried = await second.handleMessage({ jsonrpc: "2.0", id: 30, method: "tools/call",
    params: { name: formList, arguments: {} },
  }) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(queried.result.isError, false, queried.result.content[0]?.text);
  assert.deepEqual(JSON.parse(queried.result.content[0]!.text).items, []);
});
