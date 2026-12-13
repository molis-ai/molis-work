import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { join } from "node:path";
import { homeIntegrationRegistry, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { readConnectorConnectionView } from "../apps/local-host/dist/connectors/access.js";
import { ApiOAuthError, startApiOAuth, completeApiOAuth } from "../apps/local-host/dist/connectors/oauth.js";
import { pluginBindingScope } from "../apps/local-host/dist/connectors/store.js";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { agentPrompt } from "./fixtures/agent-prompts.js";
import { response, until } from "./fixtures/prologue-reviewed-tool.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

async function setup(t: TestContext) {
  const { home, origin, host, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject("Service actions");
  const person = await host.localPersonContext(project.reference);
  const client = host.actionClient(project.reference);
  const catalog = await client.discover(person);
  function view(id: string) {
    const item = catalog.find(row => row.capability_id === id);
    assert.ok(item, id);
    assert.ok(item.availability.available, JSON.stringify(item.availability));
    return item;
  }
  const call = (capability_id: string, input: unknown, context = person) =>
    client.invoke(context, { capability_id, provider_id: view(capability_id).provider.provider_id }, input);
  return { home, origin, host, project, person, call, view, client };
}

test("GitHub worker selects only a usable account, pins pagination and classifies HTTP errors", async t => {
  const { home, call } = await setup(t);
  const query = "repo:example/docs";
  const search = (account?: string, cursor?: string) => call("github.issue.search", { query,
    ...(account ? { account } : {}), ...(cursor ? { cursor } : {}) });
  const lookup = () => call("connectors.accounts.list", { service_id: "github", methods: ["token"] });
  let status = 200;
  const keys: string[] = [];
  const sent = oauthNetwork(t, (_url, init) => {
    keys.push(init.headers.authorization!);
    if (status !== 200) return new Response("private upstream details", { status, headers: status === 429 ? { "retry-after": "8" } : {} });
    return Response.json({ total_count: 27, incomplete_results: false, items: [
      { number: 7, title: "Readme", state: "open", html_url: "https://github.com/example/docs/issues/7", body: "long data" },
    ] }, { headers: { link: '<https://other.example.org/page>; rel="next"' } });
  });
  await assert.rejects(search(), { code: "service.account_required" });
  const token = (displayName: string, authMethod: "oauth" | "token" = "token") => withConnectorConnections(home,
    store => store.createToken({ serviceId: "github", displayName, token: "private-key-" + displayName, authMethod })).connection_id;
  const cli = withConnectorConnections(home, store => store.saveCli({ serviceId: "github", displayName: "Local", externalId: "local", accountLabel: "CLI" }));
  await assert.rejects(search(cli.connection_id), { code: "service.method_unsupported" });
  const expired = token("Expired", "oauth");
  await assert.rejects(search(expired), { code: "service.reauth_required" });
  const first = token("Work");
  const page = await search() as { next_cursor: string; items: { title: string }[] };
  assert.equal(page.items[0]?.title, "Readme");
  assert.ok(page.next_cursor);
  await search(first, page.next_cursor);
  assert.equal(new URL(sent[1]!).origin, "https://api.github.com");
  assert.equal(new URL(sent[1]!).searchParams.get("page"), "2");
  const second = token("Private");
  const choices = await lookup() as { account: string; label: string }[];
  assert.deepEqual(new Set(choices.map(row => row.label)), new Set(["Work", "Private"]));
  await assert.rejects(search(), (error: any) => {
    assert.equal(error.code, "service.account_choice");
    assert.deepEqual(error.details.accounts, choices);
    return true;
  });
  await search(choices.find(row => row.label === "Private")!.account);
  assert.deepEqual(keys, ["Bearer private-key-Work", "Bearer private-key-Work", "Bearer private-key-Private"]);
  withConnectorConnections(home, store => store.setEnabled(second, false));
  await assert.rejects(search(second), { code: "service.account_unavailable" });
  await assert.rejects(search("absent"), { code: "service.account_unavailable" });
  for (const [http, code] of [[401, "reauth_required"], [403, "forbidden"], [404, "not_found"], [429, "rate_limited"], [500, "upstream"]] as const) {
    status = http;
    await assert.rejects(search(first), (error: any) => {
      assert.equal(error.code, "service." + code);
      if (http === 429) assert.equal(error.details.retry_after, 8);
      assert.ok(!String(error.message).includes("private upstream details"));
      return true;
    });
  }
});

test("a calling plugin can search only with its own bound slot and cannot send", async t => {
  const consumer = callerPlugin("service-reader", { "connections:use": true });
  consumer.definition.manifest.connections = { slots: [{ slot_id: "repo", service_id: "github", reason: "Find issues" }] };
  const { home, host, createProject } = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [consumer.definition] } } });
  await homeIntegrationRegistry(home);
  const project = await createProject("Consumer");
  await grantPartitionFixture(host, project, consumer.id, consumer.held);
  const caller = await projectPluginCaller(host, project.reference, consumer, consumer.held);
  const client = host.actionClient(project.reference);
  const person = await host.localPersonContext(project.reference);
  const catalog = await client.discover(person);
  const ref = (capability_id: string) => ({ capability_id, provider_id: catalog.find(row => row.capability_id === capability_id)!.provider.provider_id });
  const send = ref("slack.message.send");
  await assert.rejects(client.invoke(caller, send, { channel: "C1", text: "hello" }), { code: "actions.forbidden" });
  const search = (account?: string) => client.invoke(caller, ref("github.issue.search"), { query: "worker", ...(account && { account }) });
  const [mine, other] = withConnectorConnections(home, store => ["Chosen", "Hidden"].map(displayName =>
    store.createToken({ serviceId: "github", displayName, token: "private-key-" + displayName }).connection_id));
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.headers.authorization, "Bearer private-key-Chosen");
    return Response.json({ total_count: 0, incomplete_results: false, items: [] });
  });
  await assert.rejects(search(), { code: "service.account_required" });
  const scopeId = pluginBindingScope({ install_id: caller.plugin_install_id! });
  withConnectorConnections(home, store => store.bind({ scopeId, pluginId: consumer.id, slotId: "repo", serviceId: "github", connectionId: mine! }));
  await assert.rejects(search(other), { code: "service.account_unavailable" });
  assert.deepEqual(await client.invoke(caller, ref("connectors.accounts.list"), { service_id: "github", methods: ["token"] }),
    [{ account: mine, label: "Chosen", method: "token" }]);
  assert.deepEqual((await search() as { items: unknown[] }).items, []);
  withConnectorConnections(home, store => store.unbind(scopeId, consumer.id, "repo"));
  await assert.rejects(search(mine), { code: "service.account_unavailable" });
  assert.equal(sent.length, 1);
});

test("Slack scope upgrade keeps the same account, never replays, and every Agent send waits for the person", { timeout: 60_000 }, async t => {
  const { home, origin, host, project, person, view, call, client } = await setup(t);
  const operation = "slack.message.send", send = view(operation);
  const input = { channel: "C_DRAFTS", text: "Ready for review?" };
  const delivered: unknown[] = [];
  let status = 200;
  oauthNetwork(t, (url, init) => {
    assert.equal(url, "https://slack.com/api/chat.postMessage");
    assert.equal(init.method, "POST");
    delivered.push(JSON.parse(init.body));
    return Response.json({ ok: true, channel: input.channel, ts: "11.22" }, { status });
  });
  async function authorize(connectionId?: string, withhold = false) {
    const start = await startApiOAuth(home, { serviceId: "slack", displayName: "Design team", origin,
      ...(connectionId ? { connectionId, clientId: "", additionalScopes: ["chat:write"] } : { clientId: "app-id", clientSecret: "private-app-secret" }) });
    const params = new URL(start.authorization_url).searchParams;
    const scope = params.get("scope")!;
    assert.equal(scope.split(",").includes("chat:write"), Boolean(connectionId));
    await completeApiOAuth(home, { origin, state: params.get("state")!, code: "valid-code" }, async url =>
      Response.json(String(url).endsWith("/api/auth.test") ? { ok: true, user_id: "U1", team_id: "T1", user: "Emma" }
        : { ok: true, scope: withhold ? "channels:read" : scope, access_token: "private-slack-key" }));
    return start.connection_id;
  }
  const id = await authorize();
  const connection = () => readConnectorConnectionView(home, id);
  const initial = connection();
  assert.deepEqual(initial?.missing_scopes, ["chat:write"]);
  await assert.rejects(call(operation, input), { code: "service.scope_required" });
  await assert.rejects(authorize(id, true), ApiOAuthError);
  assert.deepEqual(connection(), initial);
  assert.equal(await authorize(id), id);
  assert.equal(connection()?.missing_scopes, undefined);
  await assert.rejects(call(operation, input, { ...person, audience: "workflow" }), { code: "actions.forbidden" });
  const agent = { ...person, actor_id: "agent:prologue", principal: { kind: "assistant" as const }, audience: "agent" as const };
  await assert.rejects(call(operation, input, agent), { code: "service.forbidden" });
  assert.deepEqual(delivered, []);
  status = 500;
  await assert.rejects(call(operation, { ...input, account: id }), { code: "actions.outcome_unknown" });
  assert.deepEqual(delivered, [input]);
  status = 200;
  const selected = { capability_id: operation, provider_id: send.provider.provider_id };
  const reviewed = host.prepareActionReview(agent, send, input, project.reference);
  await assert.rejects(call(operation, { ...input, channel: "C_OTHER" }, { ...agent, reviewed_account: reviewed.reviewedAccount }),
    { code: "actions.offer_changed" });
  assert.deepEqual(delivered, [input]);
  const owner = { project_id: project.project_id, plugin_id: "caller", install_id: "original", actor_id: "person" };
  let propose = true;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    if (!propose) return response();
    propose = false;
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const tool = body.tools.find((item: { input_schema: any }) => item.input_schema?.properties?.channel);
    assert.ok(tool);
    return response(tool.name, input);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), runner = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "molis.test.slack", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  runner.register(adapter);
  t.after(async () => { await adapter.close(); queue.close(); });
  const directory = { canonical_path: home, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, directory, title: "Send a message" });
  const authority: AgentStartAuthority = { authorizedDirectories: [home],
    manifest: { roles: [{ role_id: "writer", name: "Writer", execution: "workspace-write", prompts: ["base"], host_tools: [] }] },
    prompts: [agentPrompt("base", "Use the selected action.", { layer: "base" })],
    actions: async () => ({ discover: async () => [send],
      prepareReview: async (row, fields) => host.prepareActionReview(agent, row, fields, project.reference),
      invoke: (ref, fields, signal, _, review) => client.invoke({ ...agent, signal, reviewed_account: review?.reviewedAccount }, ref, fields) }),
  };
  for (const decision of ["approve", "reject"] as const) {
    propose = true;
    const run = await runner.start("prologue", { ...owner, session, directory, task: "Send it", role_id: "writer", action_tools: [selected] }, authority);
    const review = await until(async () => {
      const pending = queue.list(project.project_id, "pending").find(item => item.run?.run_id === run.ref.run_id);
      const current = await adapter.read(run.ref);
      if (!pending && ["completed", "failed", "cancelled"].includes(current.phase)) throw new Error(JSON.stringify(current));
      return pending;
    });
    for (const value of ["Design team", input.channel, input.text]) assert.ok(JSON.stringify(review.document).includes(value), JSON.stringify(review.document));
    assert.equal(delivered.length, decision === "approve" ? 1 : 2);
    await queue.respond({ review_id: review.review_id, version: review.reference.version, decision, actor_id: "person" });
    await until(async () => ["completed", "failed", "cancelled"].includes((await adapter.read(run.ref)).phase));
    assert.deepEqual(delivered, [input, input]);
  }
});
