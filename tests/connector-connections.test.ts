import { toldNow } from "./fixtures/told-now.js";
import { startService } from "./fixtures/integration-plugins.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { ASSISTANT_STORE_NAME, AssistantStore, raiseConnectionNotice } from "@molis-ai/molis-work-app-local-host/testing";
import { connectorAuthorizationStatus, ConnectorConnectionStore, listConnectorConnectionViews, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { CONNECTOR_CONNECTIONS_SCHEMA, connectorProtocolSecrets } from "@molis-ai/molis-work-service-connectors/testing";
import { homeSqlitePath, openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { saveImageService } from "./fixtures/image-services.js";
import { imageRuntimeFixture } from "./fixtures/images-runtime.js";
import { realpath } from "node:fs/promises";
import { imagesActions, imagesManifest } from "@molis-ai/molis-work-plugin-images";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { bindPrologueInference } from "@molis-ai/molis-work-service-models";
import { oauthNetwork } from "./fixtures/oauth-network.js";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";

async function gmailDatabase(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), "connector-credentials-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await startService(home, "gmail");
  return new DatabaseSync(homeSqlitePath(home, "home"));
}

test("one service keeps two independent credentials and bindings never cross services", async t => {
  const db = await gmailDatabase(t);
  const values = new Map<string, string>();
  const store = new ConnectorConnectionStore(db, {
    get: (ref) => values.get(ref) ?? null,
    put: (ref, value) => { values.set(ref, value); },
    delete: (ref) => { values.delete(ref); },
  }, () => new Date("2026-10-16T09:00:00.000Z"));
  try {
    const first = store.createToken({ serviceId: "gmail", displayName: "工作邮箱", token: "gmail-work-token" });
    const second = store.createToken({ serviceId: "gmail", displayName: "个人邮箱", token: "gmail-home-token" });
    assert.notEqual(first.connection_id, second.connection_id);
    assert.notEqual(first.credential_ref, second.credential_ref);
    assert.equal(store.resolveToken(first.connection_id, "gmail"), "gmail-work-token");
    assert.equal(store.resolveToken(second.connection_id, "gmail"), "gmail-home-token");
    assert.throws(() => store.resolveToken(first.connection_id, "github"), { code: "connector.connection.service_mismatch", text_key: "workbench.connectors.error.service-mismatch" });
    store.bind({ scopeId: "project-a", pluginId: builtinPluginUuid("feed"), slotId: "inbox", serviceId: "gmail", connectionId: second.connection_id });
    assert.equal(store.binding("project-a", builtinPluginUuid("feed"), "inbox")?.connection_id, second.connection_id);
    // ASC-19: every mutation invalidates a captured revision even under a frozen clock.
    const paused = store.setEnabled(first.connection_id, false);
    const enabled = store.setEnabled(first.connection_id, true);
    assert.ok(paused.updated_at > first.updated_at); assert.ok(enabled.updated_at > paused.updated_at);
    store.disconnect(first.connection_id);
    assert.ok(store.require(first.connection_id).updated_at > enabled.updated_at);
    assert.equal(store.state(store.require(first.connection_id)), "disconnected");
    // J2B-01: connection state stays a business value; the refusal carries its owner's current code.
    assert.throws(() => store.resolveToken(first.connection_id, "gmail"), { code: "connector.connection.disconnected", text_key: "workbench.connectors.error.disconnected" });
    assert.equal(store.resolveToken(second.connection_id, "gmail"), "gmail-home-token");
    assert.equal(JSON.stringify(store.list()).includes("gmail-home-token"), false);
  } finally { db.close(); }
});

test("API and MCP credentials pin their first destination origin and reject a different host", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(CONNECTOR_CONNECTIONS_SCHEMA);
  const values = new Map<string, string>();
  const store = new ConnectorConnectionStore(db, {
    get: ref => values.get(ref) ?? null,
    put: (ref, value) => { values.set(ref, value); },
    delete: ref => { values.delete(ref); },
  });
  try {
    const model = store.createToken({ serviceId: "model-api", displayName: "模型账号", token: "model-secret" });
    assert.equal(store.assertTarget(model.connection_id, "model-api", "https://api.example.com/v1"), "https://api.example.com");
    assert.equal(store.assertTarget(model.connection_id, "model-api", "https://api.example.com/v2"), "https://api.example.com");
    assert.equal(store.view(model).target_origin, "https://api.example.com");
    assert.throws(() => store.assertTarget(model.connection_id, "model-api", "https://other.example.com/v1"), { code: "connector.connection.service_mismatch", text_key: "workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", text_args: { pinned: "https://api.example.com", origin: "https://other.example.com" } });
    assert.throws(() => store.assertTarget(model.connection_id, "mcp-bearer", "https://api.example.com/v1"), { code: "connector.connection.service_mismatch", text_key: "workbench.connectors.error.service-mismatch" });
    assert.throws(() => store.assertTarget(model.connection_id, "model-api", "http://api.example.com/v1"), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.address-invalid" });
    const mcp = store.createToken({ serviceId: "mcp-bearer", displayName: "MCP 账号", token: "mcp-secret" });
    assert.equal(store.assertTarget(mcp.connection_id, "mcp-bearer", "http://127.0.0.1:8787/mcp"), "http://127.0.0.1:8787");
  } finally { db.close(); }
});

test("Images uses the chosen Connector credential for each generation and survives another account disconnect", async t => {
  const home = await realpath(mkdtempSync(join(tmpdir(), "molis-image-connector-")));
  const previousBackend = process.env.MOLIS_WORK_SECRET_BACKEND;
  const seen: string[] = [];
  // Images runs in each partition (batch 108); this test binds its own Prologue inference for the Home, so the fixture starts no Host.
  const unbind = bindPrologueInference(home, {
    completeText: async () => { throw new Error("Unexpected text inference"); },
    completeTextResult: async () => { throw new Error("Unexpected text inference"); },
    evaluateTypeSafe: async () => { throw new Error("Unexpected TypeSafe inference"); },
    probeModel: async () => { throw new Error("Unexpected probeModel"); },
    transcribe: async () => { throw new Error("Unexpected transcription"); },
    generateImages: async input => {
      seen.push(`Bearer ${await input.resolveCredential(input.credential_ref)}`);
      assert.equal(input.endpoint, "https://images.example/v1/images/generations");
      return [{ bytes: Buffer.from(PIXEL, "base64"), mime: "image/png" }];
    },
  });
  try {
    process.env.MOLIS_WORK_SECRET_BACKEND = "file";
    resetSecretStoreCache();
    const runtime = await imageRuntimeFixture(t, { home, inference: false });
    assert.equal(runtime.supervisor.installation(imagesManifest.plugin_uuid)?.state, "running");
    const images = runtime.client("board-one"), base_url = "https://images.example/v1";
    const { model, account: a } = await saveImageService(home, { name: "生图服务", base_url, model: "image-model", key: "image-token-a" });
    async function generate(requestId: string) {
      const { job } = await images.invoke(imagesActions.start, { request_id: requestId, model, prompt: "一张图" });
      let current = job;
      for (let i = 0; i < 100 && current.status === "running"; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        current = (await images.invoke(imagesActions.get, { id: job.id })).job;
      }
      assert.equal(current.status, "succeeded", JSON.stringify(current));
    }
    await generate("account-a");
    assert.equal(withConnectorConnections(home, store => store.targetOrigin(a)), "https://images.example");
    // The person gives the service another key in the model settings.
    const { account: b } = await saveImageService(home, { provider_id: model.provider_id, name: "生图服务", base_url, model: "image-model", key: "image-token-b" });
    assert.notEqual(b, a);
    await generate("account-b");
    assert.deepEqual(seen, ["Bearer image-token-a", "Bearer image-token-b"]);
  } finally {
    unbind();
    resetSecretStoreCache();
    if (previousBackend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND;
    else process.env.MOLIS_WORK_SECRET_BACKEND = previousBackend;
  }
});

// J3C-01's account half (a disconnected account takes its source to disconnected with `sources.connector_disconnected`, a working one
// gives it back) is proven on the Runtime path, where a source's account is the person's per_record binding (T-121):
// `tests/feed-runtime-plugin.test.ts` RAC-1036 and RAC-1037. Switching account is disconnecting and binding again (RAC-2668), so the old
// "a new account makes a separate source" case is gone with the re-key.

test("managed Gmail OAuth creates a named connection and refuses reauthorizing it as another Google account", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-managed-gmail-"));
  const prior = { home: process.env.MOLIS_WORK_HOME, backend: process.env.MOLIS_WORK_SECRET_BACKEND };
  process.env.MOLIS_WORK_HOME = home;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  resetSecretStoreCache();
  const controlToken = "managed-gmail-test-control-token";
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let mailbox = "a@example.com";
  // Gmail signs in through the generic flow (W5-11 slice 6): its requests leave by the Host's own sender, and the account is Google's `sub`.
  oauthNetwork(t, async url => {
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: mailbox.startsWith("a") ? "access-token-a" : "access-token-b", refresh_token: "refresh-token", expires_in: 3600 });
    assert.equal(url, "https://openidconnect.googleapis.com/v1/userinfo");
    return Response.json({ sub: `sub-${mailbox}`, email: mailbox });
  });
  const headers = () => ({ origin, "content-type": "application/json", "x-molis-work-control-token": controlToken,
    "x-molis-work-idempotency-key": crypto.randomUUID() });
  async function start(connectionId?: string) {
    const response = await fetch(`${origin}/api/settings/connectors/methods/oauth/start`, { method: "POST", headers: headers(),
      body: JSON.stringify({ service_id: "gmail", client_id: "test-client-id", client_secret: "test-client-secret", redirect_uri: `${origin}/api/feed/connectors/gmail/oauth/callback`,
        display_name: "工作 Gmail", ...(connectionId ? { connection_id: connectionId } : {}) }) });
    assert.equal(response.status, 200);
    const started = await response.json() as { authorization_url: string; connection_id: string };
    return { state: new URL(started.authorization_url).searchParams.get("state")!, connection_id: started.connection_id };
  }
  try {
    const first = await start();
    const callback = await fetch(`${origin}/api/feed/connectors/gmail/oauth/callback?state=${first.state}&code=first`);
    assert.equal(callback.status, 200);
    assert.match(await callback.text(), /data-connector-authorization-ended="connected"/u);
    const list = await (await fetch(`${origin}/api/settings/connectors/connections?service_id=gmail`)).json() as {
      connections: Array<{ connection_id: string; display_name: string; account_label: string }>;
    };
    assert.equal(list.connections.length, 1);
    assert.equal(list.connections[0]?.connection_id, first.connection_id);
    assert.equal(list.connections[0]?.display_name, "工作 Gmail");
    assert.equal(list.connections[0]?.account_label, "a@example.com");
    assert.equal(withConnectorConnections(home, store => store.resolveToken(first.connection_id, "gmail")), "access-token-a");
    mailbox = "b@example.com";
    const second = await start(first.connection_id);
    const mismatch = await fetch(`${origin}/api/feed/connectors/gmail/oauth/callback?state=${second.state}&code=second`);
    assert.equal(mismatch.status, 400);
    assert.match(await mismatch.text(), /data-connector-authorization-ended="failed"/u);
    assert.equal(withConnectorConnections(home, store => store.resolveToken(first.connection_id, "gmail")), "access-token-a");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    resetSecretStoreCache();
    if (prior.home === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = prior.home;
    if (prior.backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior.backend;
    rmSync(home, { recursive: true, force: true });
  }
});

// CONERR-01 / CONERR-02: real HTTP classification preserves authorization and masks private connection failures.
test("MCP settings keep authorization at 401 and missing connections as safe provider failures", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-mcp-refusal-"));
  const prior = { home: process.env.MOLIS_WORK_HOME, backend: process.env.MOLIS_WORK_SECRET_BACKEND };
  process.env.MOLIS_WORK_HOME = home; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const controlToken = randomUUID();
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const headers = () => ({ origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() });
  try {
    const before = withConnectorConnections(home, store => store.list());
    const refused = await fetch(origin + "/api/settings/connectors/methods/mcp/complete", { method: "POST", headers: headers(),
      body: JSON.stringify({ returned_url: origin + "/api/settings/connectors/methods/mcp/callback?state=missing-state&code=unused" }) });
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: readWorkbenchText("workbench.connectors.error.mcp-session"),
      code: "connector.mcp.authorization", text_key: "workbench.connectors.error.mcp-session" });
    const missing = await fetch(origin + "/api/settings/connectors/connections/missing-connection/mcp", { method: "POST", headers: headers(), body: JSON.stringify({ action: "inspect" }) });
    assert.equal(missing.status, 400);
    assert.deepEqual(await missing.json(), { error: readWorkbenchText("workbench.connectors.error.mcp-failed"),
      code: "connector.mcp.provider", text_key: "workbench.connectors.error.mcp-failed" });
    assert.deepEqual(withConnectorConnections(home, store => store.list()), before);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve())); resetSecretStoreCache();
    if (prior.home === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = prior.home;
    if (prior.backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior.backend;
    rmSync(home, { recursive: true, force: true });
  }
});

for (const service of ["gmail", "notion"] as const) test(`S-37 ASC-19 ASC-35 ${service} cancellation and stale callbacks preserve existing credentials`, { timeout: 30_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), `molis-${service}-cancel-`));
  const prior = { home: process.env.MOLIS_WORK_HOME, backend: process.env.MOLIS_WORK_SECRET_BACKEND };
  process.env.MOLIS_WORK_HOME = home; process.env.MOLIS_WORK_SECRET_BACKEND = "file"; resetSecretStoreCache();
  const controlToken = randomUUID();
  const server = createMolisWorkWebServer({ homeDirectory: home, controlToken });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  let hold = false, generation = 0, reached!: () => void, release!: () => void;
  let entered: Promise<void>, waiting: Promise<void>, heldSignal: AbortSignal | undefined;
  function block() { hold = true; heldSignal = undefined; entered = new Promise<void>(resolve => { reached = resolve; }); waiting = new Promise<void>(resolve => { release = resolve; }); }
  // Both sign in through the generic flow (W5-11 slices 6, 7), whose requests leave by the Host's own sender.
  const issue = async (signal?: AbortSignal) => {
    const issued = ++generation; if (hold) { heldSignal = signal; reached(); await waiting; }
    return Response.json({ access_token: `fixture-access-${issued}`, refresh_token: `fixture-refresh-${issued}`, expires_in: 3600, workspace_id: "workspace", workspace_name: "Work", bot_id: "bot" });
  };
  oauthNetwork(t, async (url, init) => url === "https://oauth2.googleapis.com/token" || url === "https://api.notion.com/v1/oauth/token" ? issue(init.signal)
    : url === "https://api.notion.com/v1/users/me" ? Response.json({ object: "user", id: "bot", type: "bot", bot: { workspace_name: "Work" } })
    : (assert.equal(url, "https://openidconnect.googleapis.com/v1/userinfo"), Response.json({ sub: "work-sub", email: "work@example.test" })));
  const secret = (id: string, kind: "access" | "refresh") => connectorProtocolSecrets(home, id).get(kind === "refresh" ? "oauth" : kind) ?? null;
  const headers = () => ({ origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() });
  async function start(connectionId?: string) {
    const response = await fetch(`${origin}/api/settings/connectors/methods/oauth/start`, { method: "POST", headers: headers(), body: JSON.stringify({
      service_id: service, client_id: "fixture-app", client_secret: "fixture-secret", display_name: "Work", ...(connectionId ? { connection_id: connectionId } : {}) }) });
    assert.equal(response.status, 200);
    const result = await response.json() as { authorization_url: string; authorization_id: string; connection_id: string };
    const consent = new URL(result.authorization_url), redirect = new URL(consent.searchParams.get("redirect_uri")!);
    return { ...result, callback: redirect.href + `?state=${consent.searchParams.get("state")}&code=fixture-code` };
  }
  // The provider sends the browser to the address the redirect names (Notion's is `localhost`); the test Host listens on 127.0.0.1 only, so the request goes there with that Host.
  const complete = (attempt: Awaited<ReturnType<typeof start>>) => new Promise<Response>((resolve, reject) => {
    const url = new URL(attempt.callback);
    httpRequest({ host: "127.0.0.1", port: address.port, path: url.pathname + url.search, method: "GET", headers: { host: url.host } }, response => {
      const body: Buffer[] = [];
      response.on("data", chunk => body.push(chunk)); response.on("end", () => resolve(new Response(Buffer.concat(body), { status: response.statusCode ?? 0 })));
    }).on("error", reject).end();
  });
  const cancel = async (attempt: Awaited<ReturnType<typeof start>>) => {
    const response = await fetch(`${origin}/api/settings/connectors/authorizations/${attempt.authorization_id}`, { method: "DELETE", headers: headers() });
    assert.equal(response.status, 200); return response.json() as Promise<{ status: string }>;
  };
  try {
    const first = await start(); const connected = await complete(first);
    assert.match(await connected.text(), /data-connector-authorization-ended="connected"/u);
    assert.equal(withConnectorConnections(home, store => store.resolveToken(first.connection_id, service)), "fixture-access-1");
    assert.equal((await cancel(first)).status, "connected", "a committed connection is not reported as rolled back");
    const reauth = await start(first.connection_id); block();
    const response = complete(reauth); await entered!;
    assert.equal((await cancel(reauth)).status, "cancelled"); release(); await response;
    assert.equal(withConnectorConnections(home, store => store.resolveToken(first.connection_id, service)), "fixture-access-1");
    assert.equal(secret(first.connection_id, "refresh"), "fixture-refresh-1");
    const beforeReplay = generation; await complete(reauth); assert.equal(generation, beforeReplay);
    const fresh = await start(); block();
    const freshResponse = complete(fresh); await entered!; await cancel(fresh); release(); await freshResponse;
    assert.equal(withConnectorConnections(home, store => store.get(fresh.connection_id)), null);
    assert.equal(secret(fresh.connection_id, "access"), null);
    const openConnectionNotices = () => {
      const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
      try { return toldNow(new AssistantStore(db).notices).filter(notice => notice.channel_id === "upkeep"); }
      finally { db.close(); }
    };
    for (const phase of ["consent", "exchange"]) {
      const before = withConnectorConnections(home, store => store.require(first.connection_id));
      const beforeTokens = (["access", "refresh"] as const).map(kind => secret(first.connection_id, kind));
      assert.ok(raiseConnectionNotice(home, { connection_id: first.connection_id, revision: before.updated_at, name: before.display_name,
        failure_class: "unavailable", failing_since: before.updated_at, settings_path: "/settings/connections" }));
      hold = false;
      const stale = await start(first.connection_id);
      let staleResponse: Promise<Response> | undefined;
      if (phase === "exchange") { block(); staleResponse = complete(stale); await entered!; }
      hold = false;
      const newer = await start(first.connection_id);
      assert.equal(connectorAuthorizationStatus(home, stale.authorization_id)?.status, "failed");
      if (phase === "exchange") assert.equal(heldSignal?.aborted, true, "the superseded exchange's socket is aborted");
      assert.deepEqual((["access", "refresh"] as const).map(kind => secret(first.connection_id, kind)), beforeTokens);
      assert.equal(openConnectionNotices().length, 1, "starting another authorization leaves the current connection alone");
      const accepted = await complete(newer);
      assert.match(await accepted.text(), /data-connector-authorization-ended="connected"/u);
      assert.equal(openConnectionNotices().length, 0, "the assistant resolves the notice after the new connection commits");
      const current = withConnectorConnections(home, store => store.require(first.connection_id));
      const credentials = (["access", "refresh"] as const).map(kind => secret(first.connection_id, kind));
      release();
      const rejected = await (staleResponse ?? complete(stale));
      assert.match(await rejected.text(), /data-connector-authorization-ended="failed"/u, `${phase}: stale authorization must be rejected`);
      assert.deepEqual(withConnectorConnections(home, store => store.require(first.connection_id)), current);
      assert.deepEqual((["access", "refresh"] as const).map(kind => secret(first.connection_id, kind)), credentials);
    }
  } finally {
    release?.(); await new Promise<void>(resolve => server.close(() => resolve())); resetSecretStoreCache();
    if (prior.home === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = prior.home;
    if (prior.backend === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior.backend;
    rmSync(home, { recursive: true, force: true });
  }
});

// RAC-2421: the port admits a usage id by characters (81–128 wide characters, up to 256 UTF-16 units), so the connection binding has
// to count the same way; 100 😀 is 100 characters but 200 UTF-16 units, and the old check refused it before anything was written.
test("RAC-2421 a binding counts its usage and plugin ids in characters, not UTF-16 units", async t => {
  const db = await gmailDatabase(t);
  const values = new Map<string, string>();
  const store = new ConnectorConnectionStore(db, {
    get: (ref) => values.get(ref) ?? null,
    put: (ref, value) => { values.set(ref, value); },
    delete: (ref) => { values.delete(ref); },
  }, () => new Date("2026-10-16T09:00:00.000Z"));
  try {
    const connection = store.createToken({ serviceId: "gmail", displayName: "工作邮箱", token: "gmail-work-token" });
    const wide = "😀".repeat(100);
    assert.equal(wide.length, 200, "100 characters, 200 UTF-16 units");
    store.bind({ scopeId: "project-a", pluginId: builtinPluginUuid("feed"), slotId: wide, serviceId: "gmail", connectionId: connection.connection_id });
    assert.equal(store.binding("project-a", builtinPluginUuid("feed"), wide)?.connection_id, connection.connection_id, "the id the port admitted reads back");
    store.unbind("project-a", builtinPluginUuid("feed"), wide);
    assert.equal(store.binding("project-a", builtinPluginUuid("feed"), wide), null);
    // The plugin id is counted the same way.
    store.bind({ scopeId: "project-a", pluginId: wide, slotId: "inbox", serviceId: "gmail", connectionId: connection.connection_id });
    assert.equal(store.binding("project-a", wide, "inbox")?.connection_id, connection.connection_id);
    // A 161st character is refused, and the old 160-unit boundary keeps working for ASCII ids.
    assert.throws(() => store.bind({ scopeId: "project-a", pluginId: builtinPluginUuid("feed"), slotId: "😀".repeat(161), serviceId: "gmail", connectionId: connection.connection_id }), { code: "connector.connection.invalid" });
    store.bind({ scopeId: "project-a", pluginId: builtinPluginUuid("feed"), slotId: "a".repeat(160), serviceId: "gmail", connectionId: connection.connection_id });
    assert.equal(store.binding("project-a", builtinPluginUuid("feed"), "a".repeat(160))?.connection_id, connection.connection_id);
    assert.throws(() => store.bind({ scopeId: "project-a", pluginId: builtinPluginUuid("feed"), slotId: "a".repeat(161), serviceId: "gmail", connectionId: connection.connection_id }), { code: "connector.connection.invalid" });
  } finally { db.close(); }
});

test("D0104 protocol metadata and target origin commit together and notify only after success", () => {
  const db = new DatabaseSync(":memory:"); db.exec(CONNECTOR_CONNECTIONS_SCHEMA);
  const changed: string[] = [];
  const store = new ConnectorConnectionStore(db, { get: () => null, put() {}, delete() {} }, () => new Date("2026-11-09T00:00:00Z"), id => changed.push(id));
  const input = { connectionId: randomUUID(), serviceId: "mcp-atomic", displayName: "First", endpoint: "https://first.example/mcp", credentialRef: null };
  try {
    db.exec("CREATE TRIGGER refuse_target BEFORE INSERT ON connector_connection_targets BEGIN SELECT RAISE(ABORT, 'target write refused'); END");
    assert.throws(() => store.saveProtocol(input), /target write refused/);
    assert.equal(store.get(input.connectionId), null); assert.deepEqual(changed, []);
    db.exec("DROP TRIGGER refuse_target");
    const original = store.saveProtocol(input);
    db.exec("CREATE TRIGGER refuse_target BEFORE INSERT ON connector_connection_targets BEGIN SELECT RAISE(ABORT, 'target write refused'); END");
    assert.throws(() => store.saveProtocol({ ...input, displayName: "Changed", endpoint: "https://second.example/mcp" }), /target write refused/);
    assert.deepEqual(store.require(input.connectionId), original);
    assert.equal(store.view(original).target_origin, "https://first.example"); assert.deepEqual(changed, []);
    db.exec("DROP TRIGGER refuse_target");
    store.saveProtocol({ ...input, displayName: "Committed", endpoint: "https://second.example/mcp" });
    assert.deepEqual(changed, [input.connectionId]); assert.equal(store.view(store.require(input.connectionId)).target_origin, "https://second.example");
  } finally { db.close(); }
});

test("D0276 pure connection and authorization queries leave absent and empty registry files untouched", () => {
  const home = mkdtempSync(join(tmpdir(), "connector-read-only-"));
  try {
    const path = homeSqlitePath(home, "home");
    assert.deepEqual(listConnectorConnectionViews(home), []);
    assert.equal(connectorAuthorizationStatus(home, "not-created"), null);
    assert.throws(() => withConnectorConnections(home, store => store.require("missing"), "required"), { code: "connector.connection.not_found" });
    assert.equal(existsSync(path), false);
    mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "");
    assert.deepEqual(listConnectorConnectionViews(home), []);
    assert.equal(connectorAuthorizationStatus(home, "not-created"), null);
    assert.throws(() => withConnectorConnections(home, store => store.require("missing"), "required"), { code: "connector.connection.not_found" });
    assert.equal(readFileSync(path).length, 0);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("P2-7① connector-connections route forwards responseAbortSignal to bound actions so client disconnect aborts manage/usages", async () => {
  const { Readable } = await import("node:stream");
  const { ServerResponse } = await import("node:http");
  const { CATALOG_ROUTES } = await import("../apps/local-host/dist/web-catalog.js");
  const route = CATALOG_ROUTES.find(entry => entry.id === "connector-connections");
  assert.ok(route, "connector-connections route must exist");

  let observedSignal: AbortSignal | undefined;
  let invoked = 0;
  const entered = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ action: "remove", only_if_unused: true }))]), {
    method: "POST",
    url: "/api/settings/connectors/connections/conn-1/manage",
    headers: { "content-type": "application/json" },
  }) as unknown as import("node:http").IncomingMessage;
  const res = new ServerResponse(req);
  const localHost = {
    inspectPreparedActionMetadata: async (ctx: { signal?: AbortSignal }) => {
      observedSignal = ctx.signal;
      entered.resolve();
      await new Promise<void>(resolve => {
        if (ctx.signal?.aborted) { aborted.resolve(); resolve(); return; }
        ctx.signal?.addEventListener("abort", () => { aborted.resolve(); resolve(); }, { once: true });
      });
      ctx.signal?.throwIfAborted();
      return [];
    },
    homeActionClient: () => ({
      discover: async () => [],
      invoke: async () => { invoked += 1; return { usages: [], issues: [] }; },
    }),
  };
  const pending = route.handle({
    request: req,
    response: res,
    url: new URL("http://127.0.0.1/api/settings/connectors/connections/conn-1/manage"),
    serverOptions: { homeDirectory: tmpdir() },
    localHost,
    composition: { projectSettings: {} },
  } as never);
  await entered.promise;
  assert.ok(observedSignal, "route must attach an AbortSignal to bound actions");
  assert.equal(observedSignal.aborted, false);
  res.emit("close");
  await aborted.promise;
  assert.equal(observedSignal.aborted, true, "closing the HTTP response must abort the bound action signal");
  await assert.rejects(() => Promise.resolve(pending), { name: "AbortError" });
  assert.equal(invoked, 0, "aborted request must never reach remove");
});
