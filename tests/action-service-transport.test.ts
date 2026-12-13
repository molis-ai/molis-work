import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { homeIntegrationRegistry, withConnectorConnections, createPluginConnectionsPort, pluginSlotScope } from "@molis-ai/molis-work-app-local-host";
import type { ActionAccount, ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { objectSchema, parsePluginManifest, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import { inspectApiConnection, sourceAccountRequests } from "../apps/local-host/dist/connectors/access.js";
import { resolveActionAccount } from "../apps/local-host/dist/connectors/action-account.js";
import { materialOwner } from "../apps/local-host/dist/connectors/action-files.js";
import { withConnectorProtocols } from "../apps/local-host/dist/connectors/store.js";
import { attachConversationFile, readConversationAttachment } from "../apps/local-host/dist/material-attachments.js";
import { actionToolReview } from "../horizontal/agent-host/dist/adapters/prologue-action-gateway.js";
import { integrationPackage } from "./fixtures/home-upgrade-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { openTestHome } from "./fixtures/test-home.js";

const json = { "content-type": "application/json" };
const reader = (account: ActionAccount & { send?: never }) => serviceAction("example.read", {
  account, effect: "read", title: "Find entries", description: "Find matching entries",
  input: objectSchema({}), output: objectSchema({}),
}, async () => ({})).definition;

test("a read cannot declare a mutation, a changeable document, a credential or a transport header", () => {
  const manifest = integrationPackage(undefined, { connectionsUse: true }).payload.manifest;
  const service = manifest.connection_services![0]!;
  const parse = (options: Omit<Partial<ActionAccount>, "send">) => parsePluginManifest({ ...manifest, actions: [reader({
    ...options, service_id: service.service_id, methods: ["token"],
  })] });
  const post = { path: "/graphql", graphql: "query Find($id: ID!) { card(id: $id) { title } }", parameters: ["id"] };
  assert.equal(parse({ post }).actions![0]!.action.effect, "read");
  for (const graphql of ["mutation { publish }", post.graphql + "\nmutation Change { delete }"]) {
    assert.throws(() => parse({ post: { ...post, graphql } }), { code: "plugin.declaration_invalid" });
  }
  assert.throws(() => parse({ post: { path: "/search", fixed: {}, parameters: ["query"] } }), { code: "plugin.declaration_invalid" });
  for (const key of ["Authorization", "Cookie", "Host", "X-HTTP-Method-Override", "transfer-encoding"]) {
    assert.throws(() => parse({ headers: { [key]: "value" } }), { code: "plugin.declaration_invalid" });
  }
  assert.throws(() => parse({ response_header: "Set-Cookie" }), { code: "plugin.declaration_invalid" });
});

async function setup(t: TestContext) {
  const { home, host, createProject } = await openTestHome(t);
  await homeIntegrationRegistry(home);
  const project = await createProject("Service transport");
  const person = await host.localPersonContext(project.reference);
  const client = host.actionClient(project.reference);
  const catalog = await client.discover(person);
  const view = (id: string) => {
    const result = catalog.find(item => item.capability_id === id);
    assert.ok(result, id);
    return result;
  };
  const token = (serviceId: string, key = "private-key-" + serviceId) => withConnectorConnections(home, store =>
    store.createToken({ serviceId, displayName: "Chosen " + serviceId, token: key })).connection_id;
  const call = (id: string, input: unknown, caller: ActionCallContext = person) =>
    client.invoke(caller, { capability_id: id, provider_id: view(id).provider.provider_id }, input);
  const agent: ActionCallContext = { ...person, actor_id: "agent:prologue", principal: { kind: "assistant" }, audience: "agent" };
  return { home, host, person, agent, project, view, call, token };
}

test("the Host checks the complete POST body and extracts continuation values without following or exposing links", async t => {
  const { home, person, host, view, token } = await setup(t);
  token("linear");
  const provider = view("linear.task.read").provider;
  function port(options: Omit<Partial<ActionAccount>, "send">, input: object = {}) {
    const definition = reader({ ...options, service_id: "linear", methods: ["token"] });
    const held = resolveActionAccount(home, person, definition, provider, input, host.permissions?.service, () => undefined);
    t.after(() => held.dispose?.());
    return held.open!({ ...person, beforeEffect: async () => {}, assert_authority_current: held.assertCurrent });
  }
  const sent = oauthNetwork(t, (url, init) => {
    if (url.endsWith("/search")) {
      assert.equal(init.headers["linkedin-version"], "202601");
      assert.equal(init.headers["x-restli-protocol-version"], "2.0.0");
      assert.deepEqual(JSON.parse(init.body), { kind: "notes", term: "a b" });
      return Response.json({}, { headers: { link: '<https://untrusted.example/elsewhere?after=x%2By>; rel="next"', "x-restli-id": "urn:42" } });
    }
    if (url.endsWith("/large")) return new Response("x".repeat(1024 * 1024 + 1));
    if (url.endsWith("/unexpected")) return Response.json(null);
    return new Response(null, { status: 202, headers: { "x-next": "continue" } });
  });
  const graphql = port({ post: { path: "/graphql", graphql: "query { viewer { id } }", parameters: [] } });
  const post = (body: object) => ({ method: "POST" as const, headers: json, body: JSON.stringify(body) });
  await assert.rejects(graphql.request("/graphql", post({ query: "mutation { delete }", variables: {} })), { code: "service.forbidden" });
  const filter = port({ post: { path: "/search", fixed: {}, parameters: ["query"] } }, { query: "notes" });
  await assert.rejects(filter.request("/search", post({ query: "other" })), { code: "service.forbidden" });
  const search = port({ post: { path: "/search", fixed: { kind: "notes" }, parameters: ["term"] },
    headers: { "LinkedIn-Version": "202601", "X-Restli-Protocol-Version": "2.0.0" }, cursor: { link: "after" }, response_header: "X-RestLi-Id" });
  for (const body of [{ kind: "write" }, { term: "missing" }, { kind: "notes", extra: true }]) {
    await assert.rejects(search.request("/search", post(body)), { code: "service.forbidden" });
  }
  await assert.rejects(search.request("/other", post({ kind: "notes" })), { code: "service.forbidden" });
  assert.deepEqual(sent, []);
  const result = await search.request("/search", post({ kind: "notes", term: "a b" }));
  assert.equal(result.nextCursor, "x+y");
  assert.equal(result.header, "urn:42");
  assert.equal(result.headers.link, undefined);
  const empty = port({ response: "empty", cursor: { header: "X-Next" } });
  await assert.rejects(empty.request("https://untrusted.example/elsewhere"), { code: "service.forbidden" });
  const accepted = await empty.request("/status");
  assert.equal(JSON.parse(accepted.body), null);
  assert.equal(accepted.nextCursor, "continue");
  assert.deepEqual(sent, ["https://api.linear.app/search", "https://api.linear.app/status"]);
  await assert.rejects(empty.request("/unexpected"), { code: "service.upstream" });
  await assert.rejects(port({ response: "text" }).request("/large"), { code: "service.upstream" });
});

test("the saved identity reader can still query a shared GraphQL endpoint without granting writes to the source or slot", async t => {
  const { home, token } = await setup(t);
  const connection_id = token("linear");
  const url = "https://api.linear.app/graphql";
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.method, "POST");
    return Response.json({ data: { viewer: { id: "worker", name: "Team member", email: "member@example.org" } } });
  });
  assert.equal((await inspectApiConnection(home, connection_id)).account, "Team member");
  const registry = await homeIntegrationRegistry(home);
  const target = { plugin_id: "consumer", install_id: "test", service_id: "linear", slot_id: "work" };
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id,
    slotId: target.slot_id, serviceId: target.service_id, connectionId: connection_id }));
  const source = sourceAccountRequests(home, { ...target, connection_id, requestService: registry.requestService("linear"),
    readMethods: ["GET", "POST"], granted: () => true });
  const post = (query: string) => ({ ...connectorControl(), method: "POST" as const, url: new URL(url), headers: json, body: JSON.stringify({ query }) });
  await assert.rejects(source.request(post("mutation { change }")), { code: "plugin.connections_read_only" });
  await assert.rejects(createPluginConnectionsPort(home).request(target, post("{ viewer { id } }")), { code: "plugin.connections_read_only" });
  assert.deepEqual(sent, [url]);
});

test("workers read a fixed Linear query, preserve README text and close exactly the GitHub issue reviewed", async t => {
  const { call, token, host, project, agent, view } = await setup(t);
  token("linear"); token("huggingface"); token("github"); token("slack");
  const issue = { id: "item", identifier: "DOC-4", title: "Review", url: "https://example.org/issue" };
  const readme = "# Hello\n\n  文本\n";
  let challenge: string | undefined;
  const sent = oauthNetwork(t, (url, init) => {
    if (url === "https://api.linear.app/graphql") {
      assert.equal(init.method, "POST");
      const { query, variables } = JSON.parse(init.body);
      assert.deepEqual(variables, { id: issue.identifier });
      assert.ok(!query.includes(issue.identifier));
      return Response.json({ data: { issue } });
    }
    if (url === "https://huggingface.co/team/card/raw/main/README.md") return new Response(readme);
    assert.equal(init.method, "PATCH");
    assert.equal(init.body, '{"state":"closed"}');
    if (challenge) return new Response(null, { status: 403, headers: { "www-authenticate": challenge } });
    return Response.json({ node_id: "node", state: "closed" });
  });
  await assert.rejects(call("slack.message.search", { query: "issue" }), { code: "service.scope_required" });
  assert.deepEqual(await call("linear.task.read", { id: issue.identifier }), issue);
  assert.deepEqual(await call("huggingface.readme.read", { kind: "models", owner: "team", name: "card" }), { text: readme });
  const id = "github.issue.close", input = { owner: "a b", repository: "project", number: 4, state: "closed" };
  for (const owner of ["a/b", "..", ""]) await assert.rejects(call(id, { ...input, owner }), { code: "actions.input_invalid" });
  for (const owner of ["a\tb", "a\\b"]) await assert.rejects(call(id, { ...input, owner }), { code: "service.forbidden" });
  assert.equal(sent.length, 2);
  const held = host.prepareActionReview(agent, view(id), input, project.reference);
  const card = actionToolReview(view(id), id, input, held.accountSelection);
  const address = "https://api.github.com/repos/a%20b/project/issues/4";
  assert.ok(card.summary.includes("Chosen github"));
  assert.ok(card.fields.some(row => row.value.includes(address)));
  assert.ok(card.fields.some(row => row.value === '{"state":"closed"}'));
  const reviewed = { ...agent, reviewed_account: held.reviewedAccount };
  await assert.rejects(call(id, { ...input, number: 5 }, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual(await call(id, input, reviewed), { id: "node" });
  await assert.rejects(call(id, input, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual(sent.slice(2), [address]);
  challenge = 'Bearer realm="example", error="insufficient_scope"';
  await assert.rejects(call(id, input), { code: "service.scope_required" });
  challenge = 'Bearer realm="example"';
  await assert.rejects(call(id, input), { code: "actions.outcome_unknown" });
  assert.deepEqual(sent.slice(3), [address, address]);
});

test("only a chosen original can be uploaded, with its actual name and size fixed at review", async t => {
  const { home, token, call, host, agent, view, project } = await setup(t);
  token("google-drive");
  const owner = { plugin_id: "fixture-owner", install_id: "test", project_id: project.project_id };
  const attach = (name: string, text: string) => attachConversationFile(home, owner, { file_name: name, data_base64: Buffer.from(text).toString("base64") });
  const original = "first\r\n  résumé";
  const file = await attach("chosen.txt", original), other = await attach("private.txt", "not chosen");
  const caller = { ...agent, selected_files: { owner, refs: [file.ref] } };
  const id = "google-drive.file.upload";
  const prepare = (file: unknown) => host.prepareActionReview(caller, view(id), { file }, project.reference);
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.body, original);
    assert.equal(init.headers["content-type"], "application/octet-stream");
    return Response.json({ id: "saved", name: "Untitled", mimeType: "application/octet-stream" });
  });
  assert.throws(() => prepare(other.ref), { code: "service.forbidden" });
  assert.throws(() => prepare({ bytes: "made up" }), { code: "actions.input_invalid" });
  const held = prepare(file.ref);
  const content = held.accountSelection!.delivery!.content;
  assert.ok(typeof content === "object");
  assert.equal(content.name, "chosen.txt");
  assert.equal(content.bytes, Buffer.byteLength(original));
  assert.deepEqual(sent, []);
  await call(id, { file: file.ref }, { ...caller, reviewed_account: held.reviewedAccount });
  assert.deepEqual(sent, ["https://www.googleapis.com/upload/drive/v3/files?uploadType=media"]);
});

test("a person uploads the imported Artifact original, without substituting extracted text or inline data", async t => {
  const { token, call } = await setup(t);
  token("google-drive");
  const original = "original file bytes";
  const { version_uuid } = await call("artifacts.import.file", { source: "file", filename: "report.bin",
    original_file: { filename: "report.bin", mime: "application/octet-stream", data_base64: Buffer.from(original).toString("base64") } }) as { version_uuid: string };
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.body, original);
    return Response.json({ id: "saved", name: "Untitled", mimeType: "application/octet-stream" });
  });
  await assert.rejects(call("google-drive.file.upload", { file: { version_uuid, data_base64: "AQI=" } }), { code: "actions.input_invalid" });
  assert.deepEqual(sent, []);
  await call("google-drive.file.upload", { file: { version_uuid } });
  assert.deepEqual(sent, ["https://www.googleapis.com/upload/drive/v3/files?uploadType=media"]);
});

test("application tokens stay at the Host, including query credentials, scope refusals and reflected answers", async t => {
  const { home, call, token, person, host, view } = await setup(t);
  token("feishu", "application:private-secret");
  token("wechat", "corporation:private-secret");
  const lark = token("lark", "application:private-secret");
  const bitbucket = token("bitbucket", "person@example.org:private-secret");
  token("linear");
  const temporary = "private-short-lived-token";
  let denied = false;
  const sent = oauthNetwork(t, (url, init) => {
    if (url.endsWith("/internal")) {
      assert.deepEqual(JSON.parse(init.body), { app_id: "application", app_secret: "private-secret" });
      assert.equal(init.headers.authorization, undefined);
      return Response.json({ code: 0, tenant_access_token: temporary });
    }
    if (url.startsWith("https://open.larksuite.com/")) {
      assert.equal(init.headers.authorization, "Bearer " + temporary);
      return Response.json({ result: "ok" });
    }
    if (url.startsWith("https://api.bitbucket.org/")) {
      assert.equal(init.headers.authorization, "Basic " + Buffer.from("person@example.org:private-secret").toString("base64"));
      return Response.json({ result: "ok" });
    }
    if (url.startsWith("https://open.feishu.cn/open-apis/im/")) {
      assert.equal(init.headers.authorization, "Bearer " + temporary);
      return Response.json(denied ? { code: 99991672 } : { code: 0, data: { message_id: "sent" } });
    }
    if (url.includes("/gettoken?")) return Response.json({ access_token: temporary });
    if (url.startsWith("https://qyapi.weixin.qq.com/")) {
      assert.equal(new URL(url).searchParams.get("access_token"), temporary);
      assert.equal(init.headers.authorization, undefined);
      return Response.json({ leaked: temporary });
    }
    return new Response(new Uint8Array([0, 255, 42, 7]));
  });
  const message = { receive_id: "group", msg_type: "text", content: JSON.stringify({ text: "hello" }) };
  assert.deepEqual(await call("feishu.message.send", message), { message_id: "sent" });
  denied = true;
  await assert.rejects(call("feishu.message.send", message), { code: "service.scope_required" });
  const port = createPluginConnectionsPort(home);
  for (const service_id of ["feishu", "lark", "wechat", "bitbucket"]) {
    await assert.rejects(port.request({ plugin_id: "consumer", install_id: "test", service_id, slot_id: "fixture" },
      { ...connectorControl(), method: "GET", url: new URL("https://other.example.org/"), headers: {} }), { code: "connector.plugin_requests.origin_refused" });
  }
  assert.equal(sent.length, 4);
  for (const [service_id, connectionId, url] of [
    ["lark", lark, "https://open.larksuite.com/open-apis/example"],
    ["bitbucket", bitbucket, "https://api.bitbucket.org/2.0/user"],
  ] as const) {
    const target = { plugin_id: "consumer", install_id: "test", service_id, slot_id: service_id };
    withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id,
      slotId: target.slot_id, serviceId: service_id, connectionId }));
    const result = await port.request(target, { ...connectorControl(), method: "GET", url: new URL(url), headers: {} });
    assert.deepEqual(JSON.parse(result.body), { result: "ok" });
  }
  assert.deepEqual(sent.slice(4), ["https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal",
    "https://open.larksuite.com/open-apis/example", "https://api.bitbucket.org/2.0/user"]);
  const registry = await homeIntegrationRegistry(home);
  for (const service_id of ["wechat", "linear"]) {
    const entry = registry.connectionService(service_id)!;
    const definition = reader({ service_id, methods: ["token"], response: { material: "file.bin" } });
    const provider = { ...view("linear.task.read").provider, plugin_id: entry.owner };
    const owner = { plugin_id: "fixture-owner", install_id: "download", project_id: person.project_id };
    const held = resolveActionAccount(home, { ...person, selected_files: { owner, refs: [] } }, definition, provider, {},
      host.permissions?.service, () => undefined);
    t.after(() => held.dispose?.());
    const client = held.open!({ ...person, beforeEffect: async () => {}, assert_authority_current: held.assertCurrent });
    if (service_id === "wechat") {
      await assert.rejects(client.request("/cgi-bin/read"), { code: "service.upstream" });
    } else {
      const answer = await client.request("/file");
      const saved = await readConversationAttachment(home, owner, JSON.parse(answer.body), { as: "original" });
      assert.deepEqual(Array.from(saved.original!), [0, 255, 42, 7]);
    }
  }
});

test("Manifest binds reads and sends to declared origins and only scope-free services may send with empty scopes", () => {
  const other = "https://files.example.org";
  const manifest = integrationPackage(undefined, { connectionsUse: true, origins: ["https://api.example.org", other] }).payload.manifest;
  const service = manifest.connection_services![0]!;
  const account = { service_id: service.service_id, methods: ["token"] } as const;
  const write = (origin: string) => serviceAction("example.send", {
    effect: "external_send", title: "Send", description: "Send an item", input: objectSchema({}), output: objectSchema({}),
    account: { ...account, scopes: [], send: { method: "POST", path: "/items", origin } },
  }, async () => ({})).definition;
  const read = (origin: string) => reader({ ...account, post: { path: "/find", parameters: [], fixed: {}, origin } });
  assert.doesNotThrow(() => parsePluginManifest({ ...manifest, actions: [read(other), write(other)] }));
  for (const action of [read, write]) {
    assert.throws(() => parsePluginManifest({ ...manifest, actions: [action("https://other.example.org")] }), { code: "plugin.declaration_invalid" });
  }
  assert.throws(() => parsePluginManifest({ ...manifest, actions: [write(other)],
    connection_services: [{ ...service, scope_upgrade: "reconnect", additional_scopes: ["publish"] }] }), { code: "plugin.declaration_invalid" });
  const post = { path: "/find", parameters: ["path"], fixed: {} };
  assert.throws(() => parsePluginManifest({ ...manifest, actions: [reader({ ...account, post: { ...post, json_header: "Authorization" } })] }),
    { code: "plugin.declaration_invalid" });
});

test("a Box file follows confirmed hops without forwarding the bearer, and refuses a later unlisted hop", async t => {
  const { call, home, token, person } = await setup(t);
  const account = token("box");
  withConnectorProtocols(home, store => store.save({ connectionId: account, serviceId: "box", protocol: "token", grantedScopes: ["root_readonly"] }));
  const source = "https://api.box.com/2.0/files/123/content", download = "https://dl.boxcloud.com/d/1/file/download";
  let state = "ready";
  const sent = oauthNetwork(t, (url, init) => {
    if (url === source) {
      assert.equal(init.headers.authorization, "Bearer private-key-box");
      return Response.redirect(download);
    }
    assert.equal(url, download);
    assert.equal(init.headers.authorization, undefined);
    if (state === "pending") return new Response(null, { status: 202, headers: { "retry-after": "30" } });
    if (state === "outside") return Response.redirect("https://unlisted.example.org/next");
    return new Response(new Uint8Array([3, 255, 0]));
  });
  const read = () => call("box.file.read", { fileId: "123" });
  const result = await read() as { file: MaterialRef };
  const held = await readConversationAttachment(home, materialOwner(person), result.file, { as: "original" });
  assert.deepEqual(Array.from(held.original!), [3, 255, 0]);
  state = "pending";
  await assert.rejects(read(), { code: "service.upstream" });
  state = "outside";
  await assert.rejects(read(), { code: "service.upstream" });
  assert.deepEqual(sent, [source, download, source, download, source, download]);
});

test("upload review binds the selected original and destination metadata to the declared upload origin", async t => {
  const { home, token, call, host, agent, project, view } = await setup(t);
  token("box");
  const owner = { plugin_id: "fixture-owner", install_id: "test", project_id: project.project_id };
  const original = "First line\r\n  second line";
  const file = await attachConversationFile(home, owner, { file_name: "original.txt", data_base64: Buffer.from(original).toString("base64") });
  const caller = { ...agent, selected_files: { owner, refs: [file.ref] } };
  const id = "box.file.upload", target = "https://upload.box.com/api/2.0/files/content";
  const metadata = { name: "報告.txt", parent: { id: "32" } };
  const input = { file: file.ref, ...metadata };
  const sent = oauthNetwork(t, async (url, init) => {
    assert.equal(url, target);
    assert.equal(init.headers.authorization, "Bearer private-key-box");
    const form = await new Response(init.body, { headers: { "content-type": init.headers["content-type"]! } }).formData();
    assert.deepEqual([...form.keys()], ["attributes", "file"]);
    assert.deepEqual(JSON.parse(String(form.get("attributes"))), metadata);
    assert.equal(await (form.get("file") as File).text(), original);
    return Response.json({ entries: [{ id: "51", name: metadata.name }] });
  });
  const held = host.prepareActionReview(caller, view(id), input, project.reference);
  const card = actionToolReview(view(id), id, input, held.accountSelection);
  assert.ok(card.fields.some(row => row.value.includes(target)));
  assert.ok(card.fields.some(row => row.value.includes("original.txt") && row.value.includes(metadata.name) && row.value.includes("32")));
  const reviewed = { ...caller, reviewed_account: held.reviewedAccount };
  await assert.rejects(call(id, { ...input, parent: { id: "44" } }, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call(id, input, reviewed), { id: "51", name: metadata.name });
  assert.deepEqual(sent, [target]);
});
