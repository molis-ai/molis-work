import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { connectorAccountActionProvider, connectorPluginSlotUsages, connectorUsagesAction, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineConnectorUsagesAction, type ConnectorUsage } from "@molis-ai/molis-work-contracts/services/connector-host";
import { AGENT_MCP_DESTINATION_ID } from "@molis-ai/molis-work-contracts/modules/functions";
import { imagesActions } from "@molis-ai/molis-work-plugin-images";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { functionAuthoringActions } from "@molis-ai/molis-work-module-judgment-rules";
import { judgmentAvailable } from "../apps/local-host/dist/judgment-model.js";
import { judgmentAnswer } from "./fixtures/judgment-provider.js";
import { openTestHome } from "./fixtures/test-home.js";
import { pinImageAccountByCard } from "./fixtures/images-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

const caller: ActionCallContext = { actor_id: "consumer-reader", audience: "agent", principal: { kind: "assistant" }, project_id: null,
  permissions: ["connectors:management:read", "images:connections:read", "images:connections:write", "images:generate", "images:files:write", "model:invoke", "feed:read", "feed:write", "functions:manage", "functions:invoke"] };
type Usage = Omit<ConnectorUsage, "actions"> & { source: ActionReference; actions: Array<ConnectorUsage["actions"][number] & { available: boolean; reason?: string }> };
const read = (client: ActionClient, connection_id: string, context = caller) => client.invoke(context, connectorUsagesAction, { connection_id }) as Promise<{ usages: Usage[]; issues: string[] }>;

test("BL-1050 the connections page counts saved Coding MCP settings in the visible projects, including disabled settings", async t => {
  const home = await openTestHome(t), a = await home.createProject("First"), b = await home.createProject("Second");
  const library = await ensureSystemAgentService(home.host, home.home).mcpLibrary();
  assert.ok(library);
  const owner = (project_id: string) => ({ project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" });
  const endpoint = "https://mcp.example.test/tools";
  const accounts = withConnectorConnections(home.home, store => ["A", "B"].map(displayName => {
    const row = store.createToken({ serviceId: "mcp-bearer", displayName, token: "fixture-coding-usage-key" });
    store.assertTarget(row.connection_id, "mcp-bearer", endpoint);
    return row.connection_id;
  }));
  const input = { expected_version: 0, transport: "http" as const, enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, endpoint,
    label: "Notes", auth: { kind: "connection" as const, connection_id: accounts[0]! } };
  const first = await library.save(owner(a.project_id), input);
  const second = await library.save(owner(b.project_id), { ...input, enabled: false });
  const uses = async (project?: typeof a) => {
    const result = await read(project ? home.host.actionClient(project.reference) : home.host.homeActionClient(),
      accounts[0]!, { ...caller, project_id: project?.project_id ?? null });
    return result.usages.filter(usage => usage.source.capability_id === "connectors.project_mcp.usages")
      .map(({ usage_id, title, enabled, actions }) => ({ usage_id, title, enabled, actions })).sort((x, y) => Number(y.enabled) - Number(x.enabled));
  };
  const one = { usage_id: first.id, title: "First · Notes", enabled: true, actions: [] };
  const two = { usage_id: second.id, title: "Second · Notes", enabled: false, actions: [] };
  assert.deepEqual(await uses(), [one, two]);
  assert.deepEqual(await uses(a), [one]);
  assert.deepEqual(await uses(b), [two]);
  await library.save(owner(a.project_id), { ...input, id: first.id, expected_version: first.version, auth: { kind: "connection", connection_id: accounts[1]! } });
  assert.deepEqual(await uses(), [two]);
  await library.control(owner(b.project_id), second.id, "remove");
  assert.deepEqual(await uses(), []);
});

test("ASC-10 ASC-21: real model and image bindings are reported without keys, and rebinding never changes another account", async t => {
  const home = await openTestHome(t), client = home.host.homeActionClient();
  const [model, first, second] = withConnectorConnections(home.home, store => [
    store.createToken({ serviceId: "model-api", displayName: "Text account", token: "fixture-model-usage-key" }),
    store.createToken({ serviceId: "model-api", displayName: "Image A", token: "fixture-image-a-usage-key" }),
    store.createToken({ serviceId: "model-api", displayName: "Image B", token: "fixture-image-b-usage-key" }),
  ]);
  withConnectorConnections(home.home, store => store.assertTarget(model!.connection_id, "model-api", "https://model.example/v1"));
  await home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog)({ homeDirectory: home.home }, catalog => catalog.models.upsert({ provider_id: "usage-model", display_name: "My text provider",
    base_url: "https://model.example/v1", api_format: "openai-chat-completions", credential_ref: model!.credential_ref!, models: [{ model_id: "text-1", enabled: true }] }));
  const modelUses = await read(client, model!.connection_id);
  assert.equal(modelUses.usages.length, 1); assert.equal(modelUses.usages[0]?.usage_id, "usage-model");
  assert.equal(modelUses.usages[0]?.enabled, true); assert.deepEqual(modelUses.usages[0]?.actions, [], "no claim that an arbitrary text action is bound to this model");
  const input = { name: "My image service", api_format: "openai-images" as const, base_url: "https://images.example/v1", model: "image-1" };
  // Images runs in each partition it is added to (batch 108): its service is the person's, and the project it is in reports the use.
  const project = await home.createProject("Image usages", [builtinPluginUuid("images")]);
  // The image services are the person's own settings: the person's connections page reads where they are used; an Agent is given none.
  const scoped: ActionCallContext = { ...caller, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id }, projectClient = typedActionClient(home.host.actionClient(project.reference));
  const { connection } = await projectClient.invoke(scoped, imagesActions.saveConnection, input) as { connection: Parameters<typeof pinImageAccountByCard>[1] };
  pinImageAccountByCard(home.home, connection, first!.connection_id);
  // Images' own reporter, read as the person: an image service names an account; its own id is not one, so no use is reported for it.
  assert.deepEqual(await projectClient.invoke(scoped, imagesActions.connectionUsages, { connection_id: connection.id }), { usages: [] });
  const agent = await read(projectClient, first!.connection_id, { ...caller, project_id: project.project_id });
  assert.deepEqual(agent.usages, []); assert.equal(agent.issues.length, 1, "an Agent learns only that the use could not be read, not the person's services");
  const result = await read(projectClient, first!.connection_id, scoped), image = result.usages.find(usage => usage.usage_id === connection.id)!;
  assert.deepEqual(image.actions[0]?.input, { connection_id: connection.id });
  assert.equal(image.actions[0]?.action.capability_id, imagesActions.start.capability_id);
  assert.equal(image.actions[0]?.available, true);
  assert.ok(!(await read(client, first!.connection_id)).usages.some(usage => usage.usage_id === connection.id), "the Home runs no Images, so it reports none");
  const noGenerate = await read(projectClient, first!.connection_id, { ...scoped, permissions: scoped.permissions.filter(permission => permission !== "images:generate") });
  assert.equal(noGenerate.usages[0]?.actions[0]?.available, false);
  assert.equal(noGenerate.usages[0]?.actions[0]?.reason, readWorkbenchText("workbench.connectors.error.action-missing"));
  const noModel = await read(projectClient, first!.connection_id, { ...scoped, permissions: scoped.permissions.filter(permission => permission !== "model:invoke") });
  assert.equal(noModel.usages[0]?.actions[0]?.available, false, "Images v2 also requires model invocation authority");
  assert.equal(noModel.usages[0]?.actions[0]?.reason, readWorkbenchText("workbench.connectors.error.action-missing"));
  const noRead = await read(projectClient, first!.connection_id, { ...scoped, permissions: ["connectors:management:read"] });
  assert.equal(noRead.usages.length, 0); assert.deepEqual(noRead.issues, [], "a reporter outside the caller's visible directory is not disclosed as an error");
  await assert.rejects(projectClient.invoke({ ...scoped, permissions: ["connectors:management:read"] }, imagesActions.connectionUsages, { connection_id: first!.connection_id }), { code: "actions.forbidden" });
  // The person replaces an account that stopped working on the connection card.
  withConnectorConnections(home.home, store => store.disconnect(first!.connection_id));
  pinImageAccountByCard(home.home, connection, second!.connection_id);
  assert.deepEqual((await read(projectClient, first!.connection_id, scoped)).usages, []);
  assert.equal((await read(projectClient, second!.connection_id, scoped)).usages[0]?.actions[0]?.available, true);
  withConnectorConnections(home.home, store => { store.setEnabled(second!.connection_id, false); store.setEnabled(model!.connection_id, false); });
  assert.equal((await read(projectClient, second!.connection_id, scoped)).usages[0]?.actions[0]?.available, false);
  assert.equal((await read(client, model!.connection_id)).usages[0]?.enabled, false);
  assert.doesNotMatch(JSON.stringify([modelUses, result, noRead]), /fixture-.*usage-key|credential_ref/);
});

test("ASC-10 ASC-13 ASC-21: Functions reports the account of the model that judges and invokes the same published action", async t => {
  let calls = 0, homeDirectory = "";
  const home = await openTestHome(t, { host: { functions: { provider: { available: () => judgmentAvailable(homeDirectory), async evaluate(record) {
    calls++; return judgmentAnswer(record, { choice: "yes" });
  } } } } });
  homeDirectory = home.home;
  const client = typedActionClient(home.host.homeActionClient()), account = withConnectorConnections(home.home, store => {
    const row = store.createToken({ serviceId: "model-api", displayName: "Judging model", token: "fixture-functions-usage-key" });
    store.assertTarget(row.connection_id, "model-api", "https://model.example/v1"); return row;
  });
  await home.host.configurePersonalPlanning(home.home, withMolisWorkProjectCatalog)({ homeDirectory: home.home }, catalog => catalog.models.upsert({ provider_id: "judging", display_name: "Judging provider",
    base_url: "https://model.example/v1", api_format: "openai-chat-completions", credential_ref: account.credential_ref!, models: [{ model_id: "text-1", enabled: true }] }));
  // The person writes the rule (D-16 M0: only they, or a caller they allowed, change a saved rule); the assistant reads and invokes it.
  const person: ActionCallContext = { ...caller, actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" } };
  const { function: draft } = await client.invoke(person, functionAuthoringActions.create, { primitive: "choice", name: "Use this account", function_key: "usage_choice" });
  await client.invoke(person, functionAuthoringActions.update, { id: draft.id, patch: { instructions: "Pick yes", criteria: [{ key: "yes", description: "Yes" }, { key: "no", description: "No" }], use_id: AGENT_MCP_DESTINATION_ID } });
  await client.invoke(caller, functionAuthoringActions.preview, { id: draft.id, input: "Yes" });
  const ruleUse = async () => (await read(client, account.connection_id)).usages.find(usage => usage.usage_id === "usage_choice");
  const usage = (await ruleUse())!;
  assert.equal(usage.actions[0]?.available, true); assert.equal(calls, 1, "listing does not evaluate");
  const invocation = await client.invoke(caller, usage.actions[0]!.action, { ...usage.actions[0]!.input, content: "Yes" }) as { data: { choice: string } };
  assert.equal(invocation.data.choice, "yes"); assert.equal(calls, 2);
  withConnectorConnections(home.home, store => store.setEnabled(account.connection_id, false));
  assert.notEqual((await ruleUse())?.actions[0]?.available, true, "an account that is off judges nothing");
  await assert.rejects(client.invoke(caller, usage.actions[0]!.action, { content: "Must not invoke" }), { code: "actions.model_required" }); assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify(usage), /fixture-functions-usage-key|credential_ref/);
});

// RAC-2669 (T-121): a plugin keeps no connection of its own, so the platform, which holds the slot bindings, reports them. Feed's own reporter
// (`feed.connection.usages`) is gone: its sources hold no connection id any more.
test("RAC-2669 ASC-10 ASC-13 BL-920: the plugin slots bound to a connection are the platform's to report, by plugin, slot purpose and project name: installation slots, and per_record ones counted per project without naming a record", async t => {
  const home = await openTestHome(t), a = await home.createProject("A", [builtinPluginUuid("feed")]), b = await home.createProject("B", [builtinPluginUuid("feed")]);
  // Feed's per-record accounts belong to its installation in each project (batch 109-1: Feed has no Home installation any more).
  const feedInstallIn = async (project: typeof a) => {
    const asked = { ...caller, project_id: project.project_id };
    await home.host.inspectActions(asked, project.reference);
    return home.host.inspectActionMetadata(asked, project.reference).find(row => row.provider.plugin_id === FEED_PLUGIN_ID && row.provider.plugin_install_id)!.provider.plugin_install_id!;
  };
  const feedInstalls = new Map([[a.project_id, await feedInstallIn(a)], [b.project_id, await feedInstallIn(b)]]);
  const account = withConnectorConnections(home.home, store => store.createToken({ serviceId: "github", displayName: "Work", token: "fixture-feed-usage-key" }));
  const bind = (scopeId: string, pluginId: string, slotId: string) => withConnectorConnections(home.home, store => store.bind({ scopeId, pluginId, slotId, serviceId: "github", connectionId: account.connection_id }));
  bind(pluginBindingScope({ install_id: "install-example" }), "dec7366b-5606-4651-95c9-9dedbbc10990", "account");
  for (const [project, record] of [[a, "source-1"], [a, "source-2"], [b, "source-3"]] as const) {
    bind(pluginBindingScope({ install_id: feedInstalls.get(project.project_id)!, project_id: project.project_id, record_key: record }), FEED_PLUGIN_ID, "github");
  }
  const platform = (result: { usages: Usage[] }) => result.usages.filter(usage => usage.source.capability_id === connectorPluginSlotUsages.capability_id);
  const atHome = await read(home.host.homeActionClient(), account.connection_id);
  const rows = (usages: Usage[]) => usages.map(usage => JSON.stringify([usage.title, usage.detail, usage.enabled])).sort();
  assert.deepEqual(rows(platform(atHome)), rows([
    // An installation this Home no longer has keeps its ids: there is no Manifest left to name it by.
    { title: "dec7366b-5606-4651-95c9-9dedbbc10990 · account", detail: "插件这个安装发出的请求都用这个账号", enabled: true },
    { title: "Feed · Read the account you selected for this source", detail: "项目「A」里 2 条记录用这个账号", enabled: true },
    { title: "Feed · Read the account you selected for this source", detail: "项目「B」里 1 条记录用这个账号", enabled: true },
  ] as Usage[]));
  assert.equal(atHome.usages.some(usage => usage.source.capability_id.startsWith("feed.")), false, "Feed reports nothing of its own");
  assert.doesNotMatch(JSON.stringify(atHome), /source-[123]|fixture-feed-usage-key|credential_ref/);
  // In a project, only that project's records are counted; the installation slot is every project's.
  const inA = await read(home.host.actionClient(a.reference), account.connection_id, { ...caller, project_id: a.project_id });
  assert.deepEqual(platform(inA).map(usage => usage.detail).sort(), ["插件这个安装发出的请求都用这个账号", "项目「A」里 2 条记录用这个账号"].sort());
  assert.doesNotMatch(JSON.stringify(platform(atHome).map(usage => [usage.title, usage.detail])), new RegExp(`${a.project_id}|${b.project_id}|${[...feedInstalls.values()].join("|")}`), "no raw project or installation id where a name is known");
  withConnectorConnections(home.home, store => store.disconnect(account.connection_id));
  assert.deepEqual(platform(await read(home.host.homeActionClient(), account.connection_id)).map(usage => usage.enabled), [false, false, false]);
});

test("ASC-13 ASC-16: usage reporters are discovered by contract and a withdrawn owner cannot return a late association", async t => {
  const home = await openTestHome(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const account = withConnectorConnections(home.home, store => store.createToken({ serviceId: "github", displayName: "Report target", token: "fixture-report-target" }));
  const first = defineConnectorUsagesAction("fixture.first.usages", "First owner", [], "home"), second = defineConnectorUsagesAction("fixture.second.usages", "Slow owner", [], "home");
  const disposeFirst = home.host.actionRegistry().registerProvider({ provider: { provider_id: "038347ef-3d43-4f09-9235-b9bb13c9158e", title: "First owner", kind: "system" }, definitions: [first],
    handlers: [{ ...first, handle: () => ({ usages: [{ usage_id: "one", title: "Actual saved reference", enabled: true, actions: [] }] }) }] });
  const disposeSecond = home.host.actionRegistry().registerProvider({ provider: { provider_id: "84233e30-8fa1-4b55-9bfc-c37f64ddd7b1", title: "Slow owner", kind: "system" }, definitions: [second],
    handlers: [{ ...second, handle: async () => { entered.resolve(); await release.promise; return { usages: [] }; } }] });
  t.after(disposeFirst); t.after(disposeSecond);
  const pending = read(home.host.homeActionClient(), account.connection_id);
  await entered.promise; disposeFirst(); release.resolve();
  const result = await pending;
  assert.deepEqual(result.usages, []); assert.ok(result.issues.some(issue => issue.includes("First owner")), "withdrawal is visible, not silently reported as no references");
});

test("projectMcpUsagesHandler falls back to project_id when projectNames() rejects", async t => {
  const home = await openTestHome(t), project = await home.createProject("First");
  const library = await ensureSystemAgentService(home.host, home.home).mcpLibrary();
  assert.ok(library);
  const endpoint = "https://mcp.example.test/tools";
  const account = withConnectorConnections(home.home, store => {
    const row = store.createToken({ serviceId: "mcp-bearer", displayName: "A", token: "fixture-mcp-fallback-key" });
    store.assertTarget(row.connection_id, "mcp-bearer", endpoint);
    return row.connection_id;
  });
  await library.save({ project_id: project.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, {
    expected_version: 0, transport: "http", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, endpoint, label: "Notes",
    auth: { kind: "connection", connection_id: account },
  });
  const provider = connectorAccountActionProvider(
    home.home,
    () => {},
    { library: async () => library, refresh: async () => {} },
    undefined,
    undefined,
    { manifest: async () => null, projectNames: async () => { throw new Error("catalog unavailable"); } },
  );
  const handler = provider.handlers.find(item => item.capability_id === "connectors.project_mcp.usages")!;
  const response = await handler.handle({ ...caller, beforeEffect: async () => {} }, { connection_id: account }) as { usages: Array<{ title: string }> };
  assert.deepEqual(response.usages.map(item => item.title), [`${project.project_id} · Notes`]);
});
