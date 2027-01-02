import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { join } from "node:path";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import {
  activateConnectorConnection, ApiOAuthError, completeApiOAuth, createPluginConnectionsPort, listConnectorConnectionViews, rememberCandidateCheck, startApiOAuth, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { pluginBindingScope, sourceAccountRequests } from "@molis-ai/molis-work-service-connectors/testing";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { connectorControl } from "./fixtures/connector-control.js";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { agentPrompt, declaredPrompts } from "./fixtures/agent-prompts.js";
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
  const { home, call, person } = await setup(t);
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
      { node_id: "I_7", number: 7, title: "Readme", state: "open", html_url: "https://github.com/example/docs/issues/7", body: "long data" },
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
  const workflow = { ...person, audience: "workflow" as const };
  // A step reads through the account of the person who started the run (124-3b); what sends still waits for the person (`actions.person_required`, below).
  assert.deepEqual((await call("connectors.accounts.list", {}, workflow) as { service_id: string; account: string }[]).map(row => [row.service_id, row.account]), [["github", first]]);
  assert.equal((await call("github.issue.search", { query }, workflow) as { items: { title: string }[] }).items[0]?.title, "Readme");
  sent.length = 0; keys.length = 0;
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
    assert.deepEqual(error.details.accounts.map((row: object) => ({ service_id: "github", ...row })), choices);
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

test("a calling plugin reads through its binding or the personal space grant and cannot send", async t => {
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
    [{ service_id: "github", account: mine, label: "Chosen", method: "token" }]);
  assert.deepEqual((await search() as { items: unknown[] }).items, []);
  withConnectorConnections(home, store => store.unbind(scopeId, consumer.id, "repo"));
  await assert.rejects(search(mine), { code: "service.account_unavailable" });
  assert.equal(sent.length, 1);
  const scope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID } as const;
  const owner = { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID } as const;
  for (const grant of [capability.spaceCross, capability.spaceUse(project.project_id)]) {
    await host.permissions!.service.patchToggle(owner, { scope, subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}`, capability: grant, enabled: true });
  }
  const visible = await client.invoke(caller, ref("connectors.accounts.list"), { service_id: "github", methods: ["token"] }) as { account: string }[];
  assert.deepEqual(new Set(visible.map(row => row.account)), new Set([mine, other]));
  await assert.rejects(search(), { code: "service.account_choice" });
  assert.deepEqual((await search(mine) as { items: unknown[] }).items, []);
  // Of several it may reach, the one the person chose for this plugin is used, and none takes its place when it cannot be.
  withConnectorConnections(home, store => store.bind({ scopeId, pluginId: consumer.id, slotId: "repo", serviceId: "github", connectionId: mine! }));
  assert.deepEqual((await search() as { items: unknown[] }).items, []);
  withConnectorConnections(home, store => store.setEnabled(mine!, false));
  await assert.rejects(search(), { code: "service.account_unavailable" });
});

async function authorize(home: string, origin: string, connectionId?: string, withhold = false) {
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

test("a send asks even when only one account has the scope, and only declared failures mean it did not land", async t => {
  const { home, origin, call, person } = await setup(t);
  const id = await authorize(home, origin);
  await authorize(home, origin, id);
  const other = withConnectorConnections(home, store =>
    store.createToken({ serviceId: "slack", displayName: "Another team", token: "other-private-key" })).connection_id;
  // The provider reported read access only. A token with unreported grants may attempt a confirmed send.
  rememberCandidateCheck(home, other, { checked_at: new Date().toISOString(), scopes: ["channels:history"] });
  const input = { channel: "C_TEAM", text: "One copy" };
  const send = (account?: string, signal?: AbortSignal) =>
    call("slack.message.send", { ...input, ...(account && { account }) }, { ...person, signal });
  let answer = () => Response.json({ ok: true, ...input, ts: "1.0" });
  const requests = oauthNetwork(t, () => answer());
  await assert.rejects(send(), (error: any) => {
    assert.equal(error.code, "service.account_choice");
    const choices = new Map(error.details.accounts.map((item: any) => [item.account, item.missing_scopes]));
    assert.deepEqual(choices, new Map([[id, undefined], [other, ["chat:write"]]]));
    return true;
  });
  await assert.rejects(send(other), { code: "service.scope_required" });
  assert.deepEqual(requests, []);
  for (const [error, code] of [
    ["msg_too_long", "service.invalid"], ["channel_not_found", "service.not_found"], ["ratelimited", "service.rate_limited"],
    ["internal_error", "actions.outcome_unknown"], ["unexpected", "actions.outcome_unknown"], [undefined, "actions.outcome_unknown"],
  ] as const) {
    answer = () => Response.json({ ok: false, error });
    await assert.rejects(send(id), { code });
  }
  answer = () => new Response("no receipt", { status: 400 });
  await assert.rejects(send(id), { code: "actions.outcome_unknown" });
  const cancelled = new AbortController();
  answer = () => { cancelled.abort(); return Response.json({ ok: true, channel: input.channel, ts: "2.0" }); };
  await assert.rejects(send(id, cancelled.signal), { code: "actions.outcome_unknown" });
  answer = () => {
    withConnectorConnections(home, store => store.setEnabled(id, false));
    return Response.json({ ok: true, channel: input.channel, ts: "3.0" });
  };
  await assert.rejects(send(id), { code: "actions.outcome_unknown" });
  await assert.rejects(send(id), { code: "service.account_unavailable" });
  assert.equal(requests.length, 9);
});

test("a slot and a source can still read after a scope upgrade but cannot issue the service's send request", async t => {
  const { home, origin } = await setup(t);
  const id = await authorize(home, origin);
  await authorize(home, origin, id);
  const registry = await homeIntegrationRegistry(home);
  const target = { service_id: "slack", install_id: "test-install", slot_id: "team", plugin_id: "reader" };
  withConnectorConnections(home, store => store.bind({ scopeId: pluginBindingScope(target), pluginId: target.plugin_id,
    slotId: target.slot_id, serviceId: target.service_id, connectionId: id }));
  const slot = createPluginConnectionsPort(home);
  const source = sourceAccountRequests(home, { ...target, connection_id: id, requestService: registry.requestService("slack"),
    readMethods: ["GET", "POST"], granted: () => true });
  const read = "https://slack.com/api/conversations.list";
  const post = "https://slack.com/api/chat.postMessage?channel=C1&text=blocked";
  const sent = oauthNetwork(t, (url, init) => {
    assert.equal(init.method, "GET");
    if (url === read + "?redirect") return Response.redirect(post);
    return url === post ? Response.redirect("https://example.org/outside") : Response.json({ ok: true });
  });
  for (const request of [slot.request.bind(slot, target), source.request.bind(source)]) {
    const query = { ...connectorControl(), url: new URL(read), method: "GET" as const, headers: {} };
    assert.equal((await request(query)).status, 200);
    await assert.rejects(request({ ...query, method: "POST" }), { code: "plugin.connections_read_only" });
    await assert.rejects(request({ ...query, method: "POST", url: new URL(post) }), { code: "plugin.connections_read_only" });
    for (const name of ["X-Http-Method-Override", "x-http-method", "x-method-override"]) {
      await assert.rejects(request({ ...query, headers: { [name]: "POST" } }), { code: "plugin.connections_request_invalid" });
    }
    assert.equal((await request({ ...query, url: new URL(read + "?redirect") })).status, 302);
  }
  assert.deepEqual(sent, [read, read + "?redirect", post, read, read + "?redirect", post]);
});

test("a slot can GET a shared path after a scope upgrade but cannot make the matching delivery", async t => {
  const { home, view } = await setup(t);
  const slot = createPluginConnectionsPort(home);
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.method, "GET");
    assert.ok(init.headers.authorization);
    return Response.json({ ok: true });
  });
  for (const [operation, address] of [
    ["zoom.meeting.create", "https://api.zoom.us/v2/users/me/meetings"],
    ["outlook.draft.create", "https://graph.microsoft.com/v1.0/me/messages"],
    ["google-calendar.event.create", "https://www.googleapis.com/calendar/v3/calendars/primary/events"],
    ["google-calendar.event.update", "https://www.googleapis.com/calendar/v3/calendars/primary/events/e1"],
    ["google-drive.file.rename", "https://www.googleapis.com/drive/v3/files/f1"],
    ["github.issue.close", "https://api.github.com/repos/a/b/issues/9"],
    ["jira.task.comment", "https://studio.atlassian.net/rest/api/2/issue/PROJ-1/comment"],
    ["sentry.issue.status", "https://sentry.io/api/0/organizations/team/issues/42/"],
    ["airtable.record.create", "https://api.airtable.com/v0/base/table"],
    ["airtable.record.update", "https://api.airtable.com/v0/base/table/record"],
  ] as const) {
    const { service_id: serviceId, send, scopes } = view(operation).action.account!;
    assert.ok(send && scopes?.length, operation);
    const token = serviceId === "jira" ? "studio.atlassian.net|person@example.org|fixture-key" : "fixture-key";
    const { connection_id: connectionId } = activateConnectorConnection(home, { kind: "token", input: { serviceId, displayName: operation, token } });
    const target = { service_id: serviceId, install_id: "test-install", slot_id: operation, plugin_id: "reader" };
    withConnectorConnections(home, store => store.bind({ scopeId: pluginBindingScope(target), pluginId: target.plugin_id,
      slotId: target.slot_id, serviceId, connectionId }));
    const query = { ...connectorControl(), url: new URL(address), method: "GET" as const, headers: {} };
    const write = { ...query, method: send.method, body: "{}" };
    await assert.rejects(slot.request(target, write), { code: "plugin.connections_read_only" }, operation);
    rememberCandidateCheck(home, connectionId, { checked_at: new Date().toISOString(), scopes: [...scopes] });
    assert.equal((await slot.request(target, query)).status, 200, operation);
    await assert.rejects(slot.request(target, write), { code: "plugin.connections_read_only" }, operation);
    assert.deepEqual(sent.splice(0), [address], operation);
  }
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
  const id = await authorize(home, origin);
  const connection = () => listConnectorConnectionViews(home).find(row => row.connection_id === id);
  const initial = connection();
  const account = send.action.account!;
  const service = (await homeIntegrationRegistry(home)).connectionService(account.service_id)!.declaration;
  const addable = service.additional_scopes!;
  const forSend = account.scopes!.filter(scope => addable.includes(scope));
  // Search, and reading the direct messages it finds, is only for a pasted key: a signed-in account is not offered what that takes, which Slack would not give it.
  const pasted = ["search:read", "im:history", "mpim:history"];
  assert.deepEqual([pasted.every(scope => addable.includes(scope)), initial?.missing_scopes], [true, addable.filter(scope => !pasted.includes(scope))]);
  assert.deepEqual(forSend, ["chat:write"]);
  await assert.rejects(call(operation, input), (error: any) => {
    assert.equal(error.code, "service.scope_required");
    assert.equal(error.details.account, id);
    assert.deepEqual(error.details.scopes, forSend);
    assert.equal(error.details.repair, service.scope_upgrade);
    return true;
  });
  await assert.rejects(authorize(home, origin, id, true), ApiOAuthError);
  assert.deepEqual(connection(), initial);
  assert.equal(await authorize(home, origin, id), id);
  const remaining = initial!.missing_scopes!.filter(scope => !forSend.includes(scope));
  assert.deepEqual(connection()?.missing_scopes, remaining.length ? remaining : undefined);
  await assert.rejects(call(operation, input, { ...person, audience: "workflow" }), { code: "actions.person_required" });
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
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), runner = new AgentHost({ reviews: queue, prompts: declaredPrompts });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "molis.test.slack", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  runner.register(adapter);
  t.after(async () => { await adapter.close(); queue.close(); });
  const session = await adapter.createSession({ ...owner, title: "Send a message" });
  const authority: AgentStartAuthority = { authorizedDirectories: [],
    manifest: { roles: [{ role_id: "writer", name: "Writer", execution: "operate", prompts: ["base"], host_tools: [] }] },
    prompts: [agentPrompt("base", "Use the selected action.", { layer: "base" })],
    actions: async () => ({ discover: async () => [send],
      prepareReview: async (row, fields) => host.prepareActionReview(agent, row, fields, project.reference),
      invoke: (ref, fields, signal, _, review) => client.invoke({ ...agent, signal, reviewed_account: review?.reviewedAccount }, ref, fields) }),
  };
  for (const decision of ["approve", "reject"] as const) {
    propose = true;
    const run = await runner.start("prologue", { ...owner, session, task: "Send it", role_id: "writer", action_tools: [selected] }, authority);
    const review = await until(async () => {
      const pending = queue.list(project.project_id, "pending").find(item => item.run?.run_id === run.ref.run_id);
      const current = await adapter.read(run.ref);
      if (!pending && isTerminalAgentPhase(current.phase)) throw new Error(JSON.stringify(current));
      return pending;
    });
    for (const value of ["Design team", input.channel, input.text]) assert.ok(JSON.stringify(review.document).includes(value), JSON.stringify(review.document));
    assert.equal(delivered.length, decision === "approve" ? 1 : 2);
    await queue.respond({ review_id: review.review_id, version: review.reference.version, decision, actor_id: "person" });
    const phase = await until(async () => {
      const { phase } = await adapter.read(run.ref);
      return isTerminalAgentPhase(phase) ? phase : undefined;
    });
    // Told no, the round goes on without it: nothing more is sent.
    assert.equal(phase, "completed");
    assert.deepEqual(delivered, [input, input]);
  }
});
