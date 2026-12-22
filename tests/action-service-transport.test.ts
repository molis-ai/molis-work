import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { libraryOriginalUuid } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { homeIntegrationRegistry, withConnectorConnections, createPluginConnectionsPort, pluginSlotScope } from "@molis-ai/molis-work-app-local-host";
import type { ActionAccount, ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { objectSchema, parsePluginManifest, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import { inspectApiConnection, sourceAccountRequests } from "../apps/local-host/dist/connectors/access.js";
import { resolveActionAccount } from "../apps/local-host/dist/connectors/action-account.js";
import { materialOwner } from "../apps/local-host/dist/connectors/action-account.js";
import { withConnectorProtocols } from "../apps/local-host/dist/connectors/store.js";
import { attachConversationFile, readConversationAttachment } from "../apps/local-host/dist/material-attachments.js";
import { actionToolReview } from "../horizontal/agent-host/dist/adapters/prologue-gateway-review.js";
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
    headers: { "LinkedIn-Version": "202601", "X-Restli-Protocol-Version": "2.0.0" }, cursor: { link: "after" }, response_header: "X-RestLi-Id" }, { term: "a b" });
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
  const { home, call, token, host, project, agent, view } = await setup(t);
  token("linear"); token("huggingface"); token("github");
  const slack = token("slack");
  withConnectorProtocols(home, store => store.save({ connectionId: slack, protocol: "token", serviceId: "slack", grantedScopes: ["channels:read"] }));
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
  assert.ok(card.summary_text.some(word => typeof word === "string" && word.includes("Chosen github")));
  assert.ok(card.fields.some(row => row.value?.includes(address)));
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

function driveUpload(init: { headers: Record<string, string>; body: string }, name: string, bytes: string) {
  const [type, boundary] = init.headers["content-type"]!.split("; boundary=");
  assert.equal(type, "multipart/related");
  assert.ok(boundary);
  const [start, metadata, content, end] = init.body.split("--" + boundary);
  assert.equal(start, "");
  assert.equal(end, "--\r\n");
  assert.deepEqual(JSON.parse(metadata!.split("\r\n\r\n")[1]!), { name });
  assert.equal(content, "\r\nContent-Type: application/octet-stream\r\n\r\n" + bytes + "\r\n");
  return Response.json({ id: "saved", name, mimeType: "application/octet-stream" });
}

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
    return driveUpload(init, "chosen.txt", original);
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
  assert.deepEqual(sent, ["https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart"]);
});

test("a person uploads the imported Artifact original, without substituting extracted text or inline data", async t => {
  const { token, call } = await setup(t);
  token("google-drive");
  const original = "original file bytes";
  const { version_uuid } = await call("artifacts.import.file", { source: "file", filename: "report.bin",
    original_file: { filename: "report.bin", mime: "application/octet-stream", data_base64: Buffer.from(original).toString("base64") } }) as { version_uuid: string };
  const sent = oauthNetwork(t, (_url, init) => {
    return driveUpload(init, "report.bin", original);
  });
  await assert.rejects(call("google-drive.file.upload", { file: { version_uuid, data_base64: "AQI=" } }), { code: "actions.input_invalid" });
  assert.deepEqual(sent, []);
  await call("google-drive.file.upload", { file: { version_uuid } });
  assert.deepEqual(sent, ["https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart"]);
});

test("a person uploads an imported original over 6 MB from the 成果库's own asset of that version, and nothing when it is missing", async t => {
  const { home, token, call, person, project } = await setup(t);
  token("google-drive");
  // The person's own import of a file the Host was given (S-55): over 6 MB, it is kept as the version's own asset (batch 111-3b).
  const original = "x".repeat(6_000_001), path = join(home, "big.bin");
  await writeFile(path, original);
  const { version_uuid, artifact_id } = await call("artifacts.import.file", { source: "file", filename: "big.bin", original_file: { filename: "big.bin", mime: "application/octet-stream" } },
    { ...person, original_file: { path, install_id: "system.artifacts" } }) as { version_uuid: string; artifact_id: string };
  const asset = libraryOriginalUuid(project.project_id, version_uuid), kept = openAssetBlobStore(home).record(asset);
  assert.deepEqual(kept && [kept.owner, kept.object_id, kept.size], ["system.artifacts", artifact_id, original.length]);
  const sent = oauthNetwork(t, (_url, init) => driveUpload(init, "big.bin", original));
  await call("google-drive.file.upload", { file: { version_uuid } });
  assert.deepEqual(sent, ["https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart"]);
  openAssetBlobStore(home).release("system.artifacts", [asset]);
  await assert.rejects(call("google-drive.file.upload", { file: { version_uuid } }), { code: "actions.subject_unavailable" });
  assert.equal(sent.length, 1, "a missing original sends nothing");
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
  const write = (origin: string, path = "/items") => serviceAction("example.send", {
    effect: "external_send", title: "Send", description: "Send an item", input: objectSchema({ team: { type: "string" } }), output: objectSchema({}),
    account: { ...account, scopes: [], send: { method: "POST", path, origin } },
  }, async () => ({})).definition;
  const read = (origin: string) => reader({ ...account, post: { path: "/find", parameters: [], fixed: {}, origin } });
  assert.doesNotThrow(() => parsePluginManifest({ ...manifest, actions: [read(other), write(other)] }));
  assert.doesNotThrow(() => parsePluginManifest({ ...manifest, actions: [write(other, "/items?notify=true&team={team}")] }));
  for (const path of ["/items?{team}=one", "/items?team=prefix{team}", "/items?team={other}", "/items?team={team}#extra"]) {
    assert.throws(() => parsePluginManifest({ ...manifest, actions: [write(other, path)] }), { code: "plugin.declaration_invalid" });
  }
  for (const action of [read, write]) {
    assert.throws(() => parsePluginManifest({ ...manifest, actions: [action("https://other.example.org")] }), { code: "plugin.declaration_invalid" });
  }
  assert.throws(() => parsePluginManifest({ ...manifest, actions: [write(other)],
    connection_services: [{ ...service, scope_upgrade: "reconnect", additional_scopes: ["publish"] }] }), { code: "plugin.declaration_invalid" });
  for (const key of ["X-Original-URL", "X-Rewrite-URL", "X-Forwarded-Host", "x-forwarded-proto", "Forwarded", "Content-Encoding", "Transfer-Encoding"]) {
    assert.throws(() => parsePluginManifest({ ...manifest, actions: [reader({ ...account, headers: { [key]: "other" } })] }),
      { code: "plugin.declaration_invalid" });
  }
  const post = { path: "/find", parameters: ["path"], fixed: {} };
  const argument = reader({ ...account, post: { ...post, json_header: "X-File-Arg" } });
  assert.throws(() => parsePluginManifest({ ...manifest, actions: [argument] }), { code: "plugin.declaration_invalid" });
  assert.doesNotThrow(() => parsePluginManifest({ ...manifest, actions: [argument],
    connection_services: [{ ...service, parameter_headers: ["x-file-arg"] }] }));
  assert.throws(() => parsePluginManifest({ ...manifest, actions: [argument],
    connection_services: [{ ...service, parameter_headers: ["X-Forwarded-Host", "x-file-arg"] }] }), { code: "plugin.declaration_invalid" });
  assert.throws(() => parsePluginManifest({ ...manifest, actions: [reader({ ...account, post: { ...post, json_header: "Authorization" } })] }),
    { code: "plugin.declaration_invalid" });
});

test("a Vercel team stays one query value in the approved address and the actual redeploy", async t => {
  const { home, host, token, call, agent, project, view } = await setup(t);
  const connectionId = token("vercel");
  const id = "vercel.deployment.redeploy", body = { name: "site", deploymentId: "dpl_1" };
  const input = { ...body, teamId: "a&other=b#fragment" };
  const address = "https://api.vercel.com/v13/deployments?teamId=a%26other%3Db%23fragment";
  const receipt = { id: "dpl_2", name: "site", url: "site.example.org", readyState: "BUILDING" };
  const sent = oauthNetwork(t, (_, init) => {
    assert.deepEqual(JSON.parse(init.body), body);
    return Response.json(receipt);
  });
  const target = { plugin_id: "consumer", install_id: "test", service_id: "vercel", slot_id: "work" };
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id,
    slotId: target.slot_id, serviceId: target.service_id, connectionId }));
  const grant = (grantedScopes: string[]) => withConnectorProtocols(home, store =>
    store.save({ connectionId, protocol: "token", serviceId: "vercel", grantedScopes }));
  grant([]);
  await assert.rejects(createPluginConnectionsPort(home).request(target, { ...connectorControl(), method: "POST",
    url: new URL("https://api.vercel.com/v13/deployments"), headers: json, body: JSON.stringify(body) }), { code: "plugin.connections_read_only" });
  grant(["read-write:deployment"]);
  await assert.rejects(call(id, { ...body, teamId: "a\\b" }), { code: "service.forbidden" });
  const held = host.prepareActionReview(agent, view(id), input, project.reference);
  const card = actionToolReview(view(id), id, input, held.accountSelection);
  assert.ok(card.fields.some(field => field.value === "POST " + address));
  const reviewed = { ...agent, reviewed_account: held.reviewedAccount };
  await assert.rejects(call(id, { ...body, teamId: "other" }, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call(id, input, reviewed), receipt);
  assert.deepEqual(sent, [address]);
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
  assert.ok(card.fields.some(row => row.value?.includes(target)));
  assert.ok(card.fields.some(row => row.value?.includes("original.txt") && row.value?.includes(metadata.name) && row.value?.includes("32")));
  const reviewed = { ...caller, reviewed_account: held.reviewedAccount };
  await assert.rejects(call(id, { ...input, parent: { id: "44" } }, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call(id, input, reviewed), { id: "51", name: metadata.name });
  assert.deepEqual(sent, [target]);
});

test("an upgraded JSON POST holds the exact target, static headers, body and page for one Agent approval", async t => {
  const { home, token, call, host, project, agent, view } = await setup(t);
  const account = token("notion");
  const input = { query: "cost & plans" }, id = "notion.content.search";
  const grant = (grantedScopes: string[]) => withConnectorProtocols(home, store =>
    store.save({ connectionId: account, protocol: "token", serviceId: "notion", grantedScopes }));
  const sent: { url: string; version: string; body: string }[] = [];
  oauthNetwork(t, (url, init) => {
    sent.push({ url, version: init.headers["notion-version"]!, body: init.body });
    if (url.endsWith("/pages")) return Response.json({ id: "created" });
    return Response.json({ results: [], has_more: true, next_cursor: "page two" });
  });
  await assert.rejects(call(id, input, agent), { code: "service.review_required" });
  assert.deepEqual(sent, []);
  const pasted = host.prepareActionReview(agent, view(id), input, project.reference);
  await call(id, input, { ...agent, reviewed_account: pasted.reviewedAccount });
  await assert.rejects(call(id, input, agent), { code: "service.review_required" });
  grant([]);
  await call(id, input, agent);
  assert.equal(sent.splice(0).length, 2);
  grant(["insert_content"]);
  const prepare = (fields: object) => host.prepareActionReview(agent, view(id), fields, project.reference);
  const held = prepare(input);
  const card = actionToolReview(view(id), id, input, held.accountSelection);
  const address = "https://api.notion.com/v1/search";
  assert.ok(card.fields.some(field => field.value?.includes(address) && field.value?.includes("notion-version: 2026-12-01")));
  assert.ok(card.fields.some(field => field.value === JSON.stringify(input)));
  await assert.rejects(call(id, input, agent), { code: "service.review_required", text_key: "common.service.review-required" });
  const reviewed = { ...agent, reviewed_account: held.reviewedAccount };
  await assert.rejects(call(id, { query: "different" }, reviewed), { code: "actions.offer_changed" });
  assert.deepEqual(sent, []);
  const result = await call(id, input, reviewed) as { next_cursor: string };
  await assert.rejects(call(id, input, reviewed), { code: "actions.offer_changed" });
  const next = { ...input, cursor: result.next_cursor };
  const second = prepare(next);
  const expected = JSON.stringify({ ...input, start_cursor: "page two" });
  assert.equal(second.accountSelection!.delivery!.content, expected);
  await call(id, next, { ...agent, reviewed_account: second.reviewedAccount });
  assert.deepEqual(sent, [JSON.stringify(input), expected].map(body => ({ url: address, body, version: "2026-12-01" })));
  const write = "notion.page.create";
  const create = { parent: { page_id: "parent" }, properties: { title: { title: [{ type: "text", text: { content: "Plan" } }] } } };
  const offer = host.prepareActionReview(agent, view(write), create, project.reference);
  const writeCard = actionToolReview(view(write), write, create, offer.accountSelection);
  assert.ok(writeCard.fields.some(field => field.value?.includes("https://api.notion.com/v1/pages") && field.value?.includes("notion-version: 2026-12-01")));
  await call(write, create, { ...agent, reviewed_account: offer.reviewedAccount });
  assert.deepEqual(sent.at(-1), { url: "https://api.notion.com/v1/pages", body: JSON.stringify(create), version: "2026-12-01" });
});

test("the same upgraded account requires the exact JSON POST but runs a fixed GraphQL read without review", async t => {
  const { home, token, call, agent, person, view, host } = await setup(t);
  const connectionId = token("linear");
  withConnectorProtocols(home, store => store.save({ connectionId, protocol: "token", serviceId: "linear", grantedScopes: ["issues:create"] }));
  const task = { id: "1", identifier: "A-1", title: "Plan", url: "https://example.org/task" };
  const sent = oauthNetwork(t, (_url, init) => {
    assert.deepEqual(JSON.parse(init.body).variables, { id: "A-1" });
    return Response.json({ data: { issue: task } });
  });
  const definition = reader({ service_id: "linear", methods: ["token"], post: { path: "/search", fixed: { limit: 10 }, parameters: ["term"] } });
  const ref = view("linear.task.read").provider;
  const input = { term: "project" };
  const authority = resolveActionAccount(home, agent, definition, ref, input, host.permissions?.service, () => undefined);
  t.after(() => authority.dispose?.());
  assert.throws(() => authority.open!({ ...agent, beforeEffect: async () => {}, assert_authority_current: authority.assertCurrent }), { code: "service.review_required" });
  const direct = resolveActionAccount(home, person, definition, ref, input, host.permissions?.service, () => undefined);
  t.after(() => direct.dispose?.());
  const port = direct.open!({ ...person, beforeEffect: async () => {}, assert_authority_current: direct.assertCurrent });
  await assert.rejects(port.request("/search", { method: "POST", headers: json,
    body: JSON.stringify({ limit: 10, term: "other" }) }), { code: "service.forbidden" });
  assert.deepEqual(sent, []);
  assert.deepEqual(await call("linear.task.read", { id: task.identifier }, agent), task);
  assert.deepEqual(sent, ["https://api.linear.app/graphql"]);
});

test("Dropbox parameter headers on read and upload are exactly those approved, including Unicode", async t => {
  const { home, token, call, agent, view, host, project } = await setup(t);
  const connectionId = token("dropbox");
  withConnectorProtocols(home, store => store.save({ connectionId, protocol: "token", serviceId: "dropbox",
    grantedScopes: ["files.content.read", "files.content.write"] }));
  const path = "/原件 📁.txt";
  const owner = { plugin_id: "fixture-owner", install_id: "test", project_id: project.project_id };
  const file = await attachConversationFile(home, owner, { file_name: "note.txt", data_base64: Buffer.from("selected").toString("base64") });
  const caller = { ...agent, selected_files: { owner, refs: [file.ref] } };
  const argumentsSent: string[] = [];
  oauthNetwork(t, (url, init) => {
    argumentsSent.push(init.headers["dropbox-api-arg"]!);
    if (url.endsWith("/download")) {
      assert.equal(init.body, "");
      return new Response("original");
    }
    assert.equal(init.body, "selected");
    return Response.json({ id: "1", name: "note.txt", path_display: path });
  });
  for (const [id, input] of [["dropbox.file.read", { path }], ["dropbox.file.upload", { file: file.ref, path }]] as const) {
    const held = host.prepareActionReview(caller, view(id), input, project.reference);
    const card = actionToolReview(view(id), id, input, held.accountSelection);
    const header = held.accountSelection!.delivery!.headers!["Dropbox-API-Arg"]!;
    assert.deepEqual(JSON.parse(header), { path });
    assert.ok(card.fields.some(field => field.value?.includes("Dropbox-API-Arg: " + header)));
    await assert.rejects(call(id, input, caller), { code: id === "dropbox.file.read" ? "service.review_required" : "service.forbidden" });
    await call(id, input, { ...caller, reviewed_account: held.reviewedAccount });
    assert.deepEqual(argumentsSent.splice(0), [header]);
  }
});

test("S-69 Bitbucket uses only the declared origin and a comment needs its own approval", async t => {
  const { home, token, host, agent, project, view, call } = await setup(t);
  const account = token("bitbucket", "reader@example.org:fixture-secret");
  withConnectorProtocols(home, store => store.save({ connectionId: account, protocol: "token", serviceId: "bitbucket", grantedScopes: ["pullrequest", "pullrequest:write"] }));
  const id = "bitbucket.pull.comment", input = { workspace: "team", repository: "repo", id: 3, content: { raw: "Reviewed" } };
  const url = "https://api.bitbucket.org/2.0/repositories/team/repo/pullrequests/3/comments";
  const sent = oauthNetwork(t, (_url, init) => {
    assert.equal(init.headers.authorization, "Basic " + Buffer.from("reader@example.org:fixture-secret").toString("base64"));
    assert.deepEqual(JSON.parse(init.body), { content: input.content });
    return Response.json({ id: 14 });
  });
  const port = createPluginConnectionsPort(home);
  await assert.rejects(port.request({ plugin_id: "reader", install_id: "test", service_id: "bitbucket", slot_id: "work" },
    { ...connectorControl(), url: new URL("https://bitbucket.org/2.0/user"), method: "GET", headers: {} }), { code: "connector.plugin_requests.origin_refused" });
  await assert.rejects(call(id, input, agent), { code: "service.forbidden" });
  const held = host.prepareActionReview(agent, view(id), input, project.reference);
  assert.equal(held.accountSelection!.delivery!.url, url);
  const approved = { ...agent, reviewed_account: held.reviewedAccount };
  assert.deepEqual(sent, []);
  assert.deepEqual(await call(id, input, approved), { id: 14 });
  await assert.rejects(call(id, input, approved), { code: "actions.offer_changed" });
  assert.deepEqual(sent, [url]);
});

test("a failed app exchange is definitely unsent, and a slot reuses only a current tenant token", async t => {
  const { home, token, call } = await setup(t);
  const connectionId = token("feishu", "application:fixture-secret");
  const target = { plugin_id: "reader", install_id: "test", service_id: "feishu", slot_id: "messages" };
  withConnectorConnections(home, store => store.bind({ scopeId: pluginSlotScope(target.install_id), pluginId: target.plugin_id,
    slotId: target.slot_id, serviceId: target.service_id, connectionId }));
  const port = createPluginConnectionsPort(home);
  const url = "https://open.feishu.cn/open-apis/im/v1/messages";
  const exchange = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
  let exchanges = 0;
  const used: string[] = [];
  const sent = oauthNetwork(t, (address, init) => {
    if (address === exchange) {
      exchanges++;
      if (exchanges === 1) return new Response(null, { status: 503 });
      if (exchanges === 2) return Response.json({ code: 10003 });
      return Response.json({ code: 0, tenant_access_token: "fixture-tenant-" + exchanges, expire: exchanges === 3 ? 15 : 7200 });
    }
    assert.equal(init.method, "GET");
    used.push(init.headers.authorization!);
    return Response.json({ ok: true });
  });
  const send = () => call("feishu.message.send", { receive_id: "group", msg_type: "text", content: JSON.stringify({ text: "Hello" }) });
  await assert.rejects(send(), { code: "service.upstream" });
  await assert.rejects(send(), { code: "service.upstream" });
  assert.deepEqual(sent, [exchange, exchange]);
  const request = (method: "GET" | "POST", path = url) => port.request(target,
    { ...connectorControl(), method, url: new URL(path), headers: {} });
  for (const path of [url, url + "/", url + "/%XX/reply"]) {
    await assert.rejects(request("POST", path), { code: "plugin.connections_read_only" });
  }
  assert.deepEqual(sent, [exchange, exchange]);
  withConnectorProtocols(home, store => store.save({ connectionId, protocol: "token", serviceId: "feishu", grantedScopes: ["im:message:send_as_bot"] }));
  for (let i = 0; i < 3; i++) assert.deepEqual(JSON.parse((await request("GET")).body), { ok: true });
  assert.deepEqual(used, ["Bearer fixture-tenant-3", "Bearer fixture-tenant-4", "Bearer fixture-tenant-4"]);
  withConnectorConnections(home, store => { store.setEnabled(connectionId, false); store.setEnabled(connectionId, true); });
  await request("GET");
  assert.equal(used.at(-1), "Bearer fixture-tenant-5");
  withConnectorConnections(home, store => store.disconnect(connectionId));
  await assert.rejects(request("GET"), { code: "connector.plugin_requests.connection_unavailable" });
  assert.deepEqual(sent, [exchange, exchange, exchange, url, exchange, url, url, exchange, url]);
});
