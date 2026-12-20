import { startService } from "./fixtures/integration-plugins.js";
import { callbackEnding } from "./fixtures/connector-callback-page.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import assert from "node:assert/strict";
import { connectorMethodsOf } from "../apps/local-host/dist/host-connector-methods.js";
import { builtinIntegrationDeclarations } from "../apps/local-host/dist/integration-registry.js";
import { installHostUiText } from "../apps/local-host/dist/ui-text-provider.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { startApiOAuth, completeApiOAuth, resolveApiOAuthToken, apiOAuthContext } from "../apps/local-host/dist/connectors/oauth.js";
import { checkCandidateKey, inspectApiConnection, resolveApiConnection } from "../apps/local-host/dist/connectors/access.js";
import { connectorAccountControl, oauthRefreshGuard } from "../apps/local-host/dist/connectors/oauth.js";
import { connectorProtocolSecrets, createPluginConnectionsPort, handleConnectorApiMethodsHttp, onPlatformChange, readConnectorAccount, withConnectorConnections, withConnectorProtocols } from "@molis-ai/molis-work-app-local-host";
import { pluginBindingScope } from "@molis-ai/molis-work-app-local-host";
import { createCatalogProvider, catalogWhoami } from "@molis-ai/molis-work-integration-catalog";
import { handleConnectorConnectionsHttp } from "../apps/local-host/dist/web-connector-connections.js";

/** The methods the connections directory offers for a built-in service, from that service's own registration. */
function methodsOf(serviceId: string) {
  installHostUiText();
  const service = builtinIntegrationDeclarations().connectionServices().find(entry => entry.declaration.service_id === serviceId);
  assert.ok(service, `${serviceId} is a built-in connection service`);
  return connectorMethodsOf(service);
}

const origin = "http://localhost:19358";
async function home(...services: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "molis-api-oauth-"));
  for (const service of services) await startService(directory, service);
  return directory;
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
function callback(authorization: string) { const url = new URL(authorization); return { origin, state: url.searchParams.get("state")!, code: "code-from-provider" }; }
function transport(account: string, name = "Alex", calls: URLSearchParams[] = []): typeof fetch {
  return (async (url: unknown, init?: RequestInit) => {
    if (String(url).includes("oauth_token")) {
      const body = new URLSearchParams(String(init?.body)); calls.push(body);
      return json({ access_token: `access-${account}`, refresh_token: `refresh-${account}-${calls.length}`, expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer access-${account}`);
    return json({ data: { gid: account, name, email: `${account}@example.test` } });
  }) as typeof fetch;
}
test("product OAuth starts without browser credentials and never mixes a custom client with product secrets", async () => {
  const directory = await home("asana");
  const idKey = "MOLIS_WORK_CONNECTOR_ASANA_OAUTH_CLIENT_ID";
  const secretKey = "MOLIS_WORK_CONNECTOR_ASANA_OAUTH_CLIENT_SECRET";
  const previous = [process.env[idKey], process.env[secretKey]];
  process.env[idKey] = "molis-product-app"; process.env[secretKey] = "product-secret";
  try {
    const methods = methodsOf("asana");
    assert.equal(methods.find(m => m.kind === "oauth")?.login_ready, true);
    assert.doesNotMatch(JSON.stringify(methods), /molis-product-app|product-secret/);
    const first = await startApiOAuth(directory, { serviceId: "asana", displayName: "Work", clientId: "", origin });
    assert.equal(new URL(first.authorization_url).searchParams.get("client_id"), "molis-product-app");
    assert.doesNotMatch(JSON.stringify(first), /product-secret/);
    const calls: URLSearchParams[] = [];
    await completeApiOAuth(directory, callback(first.authorization_url), transport("work", "Work", calls));
    assert.equal(calls[0]!.get("client_secret"), "product-secret");
    process.env[idKey] = "changed-product-app"; process.env[secretKey] = "changed-secret";
    const resumed = await startApiOAuth(directory, { serviceId: "asana", displayName: "Work", clientId: "", connectionId: first.connection_id, origin });
    assert.equal(new URL(resumed.authorization_url).searchParams.get("client_id"), "molis-product-app");
    await assert.rejects(startApiOAuth(directory, { serviceId: "asana", displayName: "Custom", clientId: "custom-app", origin }),
      { code: "connector.connection.invalid", text_key: "workbench.connectors.error.client-secret" });
    assert.equal(methodsOf("slack").find(m => m.kind === "oauth")?.login_ready, false);
    assert.equal(methodsOf("asana").find(m => m.kind === "mcp")?.login_ready, false);
  } finally {
    for (const [i, key] of [idKey, secretKey].entries()) { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }
    rmSync(directory, { recursive: true, force: true });
  }
});

test("S-upgrade-too-new-untouched: an entry in the vault that is not sealed stops a callback's exchange and a refresh before either is sent; a read still finds its own entry", async () => {
  const directory = await home("asana");
  try {
    let sent = 0;
    const counted = (send: typeof fetch): typeof fetch => (async (url: unknown, init?: RequestInit) => { sent++; return send(url as string, init); }) as typeof fetch;
    const a = await startApiOAuth(directory, { serviceId: "asana", displayName: "A", clientId: "app-a", clientSecret: "secret-a", origin });
    await completeApiOAuth(directory, callback(a.authorization_url), transport("account-a"));
    const b = await startApiOAuth(directory, { serviceId: "asana", displayName: "B", clientId: "app-b", clientSecret: "secret-b", origin });
    // Version and structure are fine; one entry of another owner's is not a current envelope, which only the check `put` makes finds.
    const vault = join(directory, "security", "secrets.json"), file = JSON.parse(readFileSync(vault, "utf8")) as { entries: Record<string, string> };
    writeFileSync(vault, JSON.stringify({ ...file, entries: { ...file.entries, "another-owner:entry": "not-sealed" } }));
    const before = readFileSync(vault, "utf8");
    const refusal = { code: "storage.secret_entry_invalid", kind: "invalid", text_key: "workbench.storage.error.credential-format" };
    await assert.rejects(completeApiOAuth(directory, callback(b.authorization_url), counted(transport("account-b"))), refusal);
    await assert.rejects(resolveApiOAuthToken(directory, a.connection_id, connectorControl(), true, counted(transport("account-a"))), refusal);
    assert.equal(sent, 0, "neither the code nor the refresh token reached the service");
    assert.equal(readFileSync(vault, "utf8"), before);
    assert.equal(connectorProtocolSecrets(directory, a.connection_id).get("access"), "access-account-a", "a read still finds the connection's own entry");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("API OAuth connects, survives host reload, refreshes with its own app and refuses callback replay", async () => {
  const directory = await home("asana");
  try {
    const calls: URLSearchParams[] = [];
    const a = await startApiOAuth(directory, { serviceId: "asana", displayName: "A", clientId: "app-a", clientSecret: "secret-a", origin });
    const url = new URL(a.authorization_url);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    const complete = await completeApiOAuth(directory, callback(a.authorization_url), transport("account-a", "Alex", calls));
    const b = await startApiOAuth(directory, { serviceId: "asana", displayName: "B", clientId: "app-b", clientSecret: "secret-b", origin });
    await completeApiOAuth(directory, callback(b.authorization_url), transport("account-b"));
    assert.equal(await resolveApiOAuthToken(directory, a.connection_id, connectorControl(), true, transport("account-a", "Alex", calls)), "access-account-a");
    assert.equal(calls[1]!.get("client_id"), "app-a");
    assert.equal(calls[1]!.get("client_secret"), "secret-a");
    assert.equal(calls[1]!.get("refresh_token"), "refresh-account-a-1");
    assert.equal(connectorProtocolSecrets(directory, b.connection_id).get("access"), "access-account-b");
    assert.equal(apiOAuthContext(directory, complete.connection.connection_id)?.account_id, ":account-a");
    await assert.rejects(completeApiOAuth(directory, callback(a.authorization_url), transport("account-a")), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.session-used" });
    assert.equal(JSON.stringify(withConnectorConnections(directory, store => store.list())).includes("secret-a"), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
// BM-1117 (113): a disable and enable while the one-time refresh token is out is not the person withdrawing it; losing the rotated
// token would leave the connection unusable. A new authorization meanwhile still refuses the answer (S-95, tests/notion-oauth.test.ts).
test("ASC-19 ASC-35: BM-1117 renaming, disabling and reenabling during API refresh keeps the rotated token", async () => {
  const directory = await home("asana");
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  try {
    const first = await startApiOAuth(directory, { serviceId: "asana", displayName: "Work", clientId: "app", clientSecret: "fixture-secret", origin });
    await completeApiOAuth(directory, callback(first.authorization_url), transport("work"));
    const secrets = connectorProtocolSecrets(directory, first.connection_id);
    const refreshing = resolveApiOAuthToken(directory, first.connection_id, connectorControl(), true, async () => {
      entered(); await waiting;
      return json({ access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600 });
    });
    await reached;
    withConnectorConnections(directory, store => { store.rename(first.connection_id, "Renamed"); store.setEnabled(first.connection_id, false); store.setEnabled(first.connection_id, true); });
    release();
    assert.equal(await refreshing, "late-access");
    assert.deepEqual([secrets.get("access"), secrets.get("oauth")], ["late-access", "late-refresh"]);
    assert.equal(withConnectorConnections(directory, store => store.state(store.require(first.connection_id))), "connected");
  } finally { release(); rmSync(directory, { recursive: true, force: true }); }
});
test("reauthorization rejects same display name from another account and allows a renamed original account", async () => {
  const directory = await home("asana");
  try {
    const input = { serviceId: "asana", displayName: "Workspace", clientId: "app", clientSecret: "secret", origin };
    const first = await startApiOAuth(directory, input);
    await completeApiOAuth(directory, callback(first.authorization_url), transport("user-one", "Alex"));
    const swap = await startApiOAuth(directory, { ...input, connectionId: first.connection_id });
    await assert.rejects(completeApiOAuth(directory, callback(swap.authorization_url), transport("user-two", "Alex")), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.account-unconfirmed" });
    assert.equal(connectorProtocolSecrets(directory, first.connection_id).get("access"), "access-user-one");
    const rename = await startApiOAuth(directory, { ...input, connectionId: first.connection_id });
    await completeApiOAuth(directory, callback(rename.authorization_url), transport("user-one", "New name"));
    assert.equal(withConnectorConnections(directory, store => store.require(first.connection_id)).account_label, "New name");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("reauthorization reuses only the selected account's saved app without exposing or re-entering its secret", async () => {
  const directory = await home("asana", "clickup");
  try {
    const first = await startApiOAuth(directory, { serviceId: "asana", displayName: "Work", clientId: "work-app", clientSecret: "work-secret", origin });
    await completeApiOAuth(directory, callback(first.authorization_url), transport("work-account"));
    const other = await startApiOAuth(directory, { serviceId: "asana", displayName: "Personal", clientId: "personal-app", clientSecret: "personal-secret", origin });
    await completeApiOAuth(directory, callback(other.authorization_url), transport("personal-account"));
    const revision = withConnectorConnections(directory, store => store.require(first.connection_id)).updated_at;
    const resumed = await startApiOAuth(directory, { serviceId: "asana", displayName: "Work", clientId: "", connectionId: first.connection_id, origin });
    assert.equal(resumed.connection_id, first.connection_id);
    assert.equal(new URL(resumed.authorization_url).searchParams.get("client_id"), "work-app");
    assert.equal(JSON.stringify(resumed).includes("work-secret"), false);
    const exchanges: URLSearchParams[] = [];
    await completeApiOAuth(directory, callback(resumed.authorization_url), transport("work-account", "Work", exchanges));
    assert.equal(exchanges[0]!.get("client_secret"), "work-secret");
    assert.notEqual(withConnectorConnections(directory, store => store.require(first.connection_id)).updated_at, revision);
    assert.equal(withConnectorConnections(directory, store => store.list()).length, 2);
    assert.equal(connectorProtocolSecrets(directory, other.connection_id).get("access"), "access-personal-account");
    await assert.rejects(startApiOAuth(directory, { serviceId: "clickup", displayName: "Wrong service", clientId: "", connectionId: first.connection_id, origin }),
      { code: "connector.connection.service_mismatch", text_key: "workbench.connectors.error.service-mismatch" });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("B-12 a connection's read reports the exact account revision; an OAuth that ends tells the waiting pages and its own window", async () => {
  const directory = await home("asana");
  // The 连接卡 and the connections page wait on the Home's page bus, not on a timer: each end of a login is said there once.
  const heard: string[] = [], unheard = onPlatformChange(directory, topic => heard.push(topic));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    if (await handleConnectorApiMethodsHttp(req, res, url, directory, () => {}, () => {})) return;
    if (await handleConnectorConnectionsHttp(req, res, url, directory)) return;
    res.writeHead(404); res.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const local = `http://127.0.0.1:${address.port}`;
  try {
    const input = { serviceId: "asana", displayName: "Work", clientId: "app", clientSecret: "private-app-secret", origin: local };
    const cancelled = await startApiOAuth(directory, input);
    heard.length = 0;
    const state = new URL(cancelled.authorization_url).searchParams.get("state");
    const response = await fetch(`${local}/api/settings/connectors/methods/oauth/callback?state=${state}&error=access_denied`, { redirect: "manual" });
    // The login's window is told how it ended on a page of its own, and keeps the callback's address to itself.
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null);
    assert.deepEqual(callbackEnding(await response.text()), ["cancelled", "asana", null]);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(heard, ["connections"], "the cancelled login is said to the waiting pages");
    assert.equal(withConnectorConnections(directory, s => s.list()).length, 0);
    const missing = await fetch(`${local}/api/settings/connectors/connections/${cancelled.connection_id}`);
    assert.equal(missing.status, 404);
    const success = await startApiOAuth(directory, input);
    heard.length = 0;
    await completeApiOAuth(directory, { ...callback(success.authorization_url), origin: local }, transport("work-account"));
    assert.deepEqual(heard, ["connections"], "and so is the finished one");
    const result = await (await fetch(`${local}/api/settings/connectors/connections/${success.connection_id}`)).json();
    assert.equal(result.connection.connection_id, success.connection_id);
    assert.equal(result.connection.state, "connected");
    assert.equal(result.authorization_flow, "oauth");
    assert.equal(result.revision, withConnectorConnections(directory, s => s.require(success.connection_id)).updated_at);
    assert.equal(JSON.stringify(result).includes("private-app-secret"), false);
    assert.equal(JSON.stringify(result).includes("access-work-account"), false);
  } finally {
    unheard();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  }
});
test("OAuth without refresh token is usable, and disconnect during refresh never restores a secret", async () => {
  const directory = await home("asana", "clickup");
  try {
    const start = await startApiOAuth(directory, { serviceId: "asana", displayName: "Account", clientId: "app", clientSecret: "secret", origin });
    await completeApiOAuth(directory, callback(start.authorization_url), transport("one"));
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    const refreshing = resolveApiOAuthToken(directory, start.connection_id, connectorControl(), true, (async () => { entered(); await wait; return json({ access_token: "late-token", refresh_token: "late-refresh" }); }) as typeof fetch);
    await started;
    withConnectorConnections(directory, store => store.disconnect(start.connection_id));
    release();
    await assert.rejects(refreshing, { code: "connector.connection.invalid", text_key: "workbench.connectors.error.disconnected" });
    for (const name of ["access", "oauth", "client", "expires"]) assert.equal(connectorProtocolSecrets(directory, start.connection_id).get(name), null);
    const noRefresh = await startApiOAuth(directory, { serviceId: "clickup", displayName: "No refresh", clientId: "app", clientSecret: "secret", origin });
    await completeApiOAuth(directory, callback(noRefresh.authorization_url), (async url => String(url).includes("oauth/token") ? json({ access_token: "permanent-access" }) : String(url).endsWith("/team") ? json({ teams: [{ id: "team-one" }] }) : json({ user: { id: 9, username: "ClickUp user" } })) as typeof fetch);
    assert.equal(await resolveApiOAuthToken(directory, noRefresh.connection_id, connectorControl()), "permanent-access");
    // RAC-349: the plugin's optional refresh must not change existing API readers' boolean force-refresh contract.
    assert.equal((await resolveApiConnection(directory, noRefresh.connection_id, connectorControl())).token, "permanent-access");
    await assert.rejects(resolveApiOAuthToken(directory, noRefresh.connection_id, connectorControl(), true), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.reconnect" });
    await assert.rejects(resolveApiConnection(directory, noRefresh.connection_id, connectorControl(), "clickup", true), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.reconnect" });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("expired and denied authorization removes temporary app credentials; HTTPS manual callback matches exactly", async () => {
  const directory = await home("asana");
  try {
    const start = await startApiOAuth(directory, { serviceId: "asana", displayName: "A", clientId: "app", clientSecret: "secret", origin });
    const state = callback(start.authorization_url).state;
    const session = withConnectorProtocols(directory, store => store.consume(state, origin));
    const staged = session.configuration as typeof session.configuration & { sessionId: string };
    const expiredState = withConnectorProtocols(directory, store => store.begin(origin, session.configuration, Date.now() - 700_000));
    assert.throws(() => withConnectorProtocols(directory, store => store.consume(expiredState, origin)), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.expired" });
    assert.equal(connectorProtocolSecrets(directory, staged.sessionId).get("client"), null);
    const manual = await startApiOAuth(directory, { serviceId: "asana", displayName: "Manual", clientId: "app", clientSecret: "secret", origin, redirectUri: "https://my-app.example/callback" });
    const returned = new URL("https://other.example/callback"); returned.searchParams.set("state", callback(manual.authorization_url).state); returned.searchParams.set("code", "bad");
    await assert.rejects(completeApiOAuth(directory, { origin, returnedUrl: returned.href }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.redirect-mismatch" });
    const denied = await startApiOAuth(directory, { serviceId: "asana", displayName: "Denied", clientId: "app", clientSecret: "secret", origin });
    await assert.rejects(completeApiOAuth(directory, { ...callback(denied.authorization_url), error: "access_denied" }), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.authorization-denied" });
    assert.equal(withConnectorConnections(directory, store => store.list()).length, 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("the Host sends the service's token header and uses bearer credentials for OAuth", async t => {
  const directory = await home("linear", "discord", "clickup", "feishu");
  let payload: unknown;
  const headers: string[] = [];
  const urls = oauthNetwork(t, (url, init) => {
    if (url.endsWith("/token")) return json({ access_token: "sample-access" });
    if (url.endsWith("/team")) return json({ teams: [{ id: "team" }] });
    headers.push(init.headers.authorization!);
    return json(payload);
  });
  try {
    for (const [serviceId, tokenHeader, identity] of [
      ["linear", "sample-access", { data: { viewer: { id: "linear-user", name: "User" } } }],
      ["discord", "Bot sample-access", { id: "discord-user", username: "User" }],
      ["clickup", "sample-access", { user: { id: "clickup-user", username: "User" } }],
      ["feishu", null, { code: 0, data: { name: "User", open_id: "ou_123" } }],
    ] as const) {
      payload = identity;
      if (tokenHeader) {
        assert.equal((await checkCandidateKey(directory, { serviceId, token: "sample-access" }))?.account?.login, "User");
        assert.deepEqual(headers.splice(0), [tokenHeader]);
      }
      const started = await startApiOAuth(directory, { serviceId, displayName: "Work", clientId: "app", clientSecret: "secret", origin });
      const { connection } = await completeApiOAuth(directory, callback(started.authorization_url));
      assert.equal(connection.account_label, "User");
      assert.deepEqual(headers.splice(0), ["Bearer sample-access"]);
    }
    assert.equal(urls.at(-1), "https://open.feishu.cn/open-apis/authen/v1/user_info");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("invalid identity payload cannot report connected and identity-only APIs never manufacture Feed items", async () => {
  const invalid = await catalogWhoami({ connectorId: "notion", token: "invalid-test-token", fetchImpl: async () => new Response("<html>sign in</html>") });
  assert.equal(invalid.ok, false);
  const missing = await catalogWhoami({ connectorId: "notion", token: "invalid-test-token", fetchImpl: async () => json({}) });
  assert.equal(missing.ok, false);
  for (const service of ["figma", "adobe", "linkedin", "loom"]) {
    let reads = 0;
    const result = await createCatalogProvider({ connectorId: service, token: "sample-access", fetchImpl: async () => { reads++; return json({ id: "user", name: "User" }); } }).sync({ cursor: null }, connectorControl());
    assert.equal(result.ok, false); assert.equal(reads, 0);
  }
});


test("disconnect cancels an API preview already waiting on the provider", async t => {
  const directory = await home("asana");
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  try {
    const connection = withConnectorConnections(directory, store => store.createToken({ serviceId: "asana", displayName: "A", token: "private-token" }));
    oauthNetwork(t, async (_url, init) => { entered(); await blocked; assert.equal(init?.signal?.aborted, true); return json({ data: { gid: "a", name: "A" } }); });
    const pending = inspectApiConnection(directory, connection.connection_id);
    await started;
    withConnectorConnections(directory, store => store.disconnect(connection.connection_id));
    release();
    await assert.rejects(pending, { code: "connector.request.changed", text_key: "workbench.connectors.error.request-changed" });
  } finally { release?.(); rmSync(directory, { recursive: true, force: true }); }
});

// BM-1117 C-09 (113 P co-review): the account read's guard holds the authorization the read started on. Disconnecting and connecting
// again, or putting a new token in, while the read waits is the person withdrawing what it used: the read is refused and hands nothing back.
test("BM-1117 C-09 an account read refuses its answer when the connection was reconnected or given a new token meanwhile", async t => {
  for (const change of ["disconnect-and-reconnect", "new-token"] as const) await t.test(change, async t => {
    const directory = await home("asana");
    let entered!: () => void, release!: () => void, answered = 0;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    try {
      const connection = withConnectorConnections(directory, store => store.createToken({ serviceId: "asana", displayName: "A", token: "private-token" }));
      oauthNetwork(t, async url => {
        entered(); await blocked;
        assert.equal(url, "https://app.asana.com/api/1.0/users/me");
        answered++; return json({ data: { gid: "a", name: "A" } });
      });
      const pending = inspectApiConnection(directory, connection.connection_id);
      await started;
      withConnectorConnections(directory, store => {
        if (change === "disconnect-and-reconnect") store.disconnect(connection.connection_id);
        store.replaceToken(connection.connection_id, "another-private-token");
      });
      release();
      // Inside a connector request the change also aborts the request (connector-lifecycle); the guard alone is shown in the next test.
      await assert.rejects(pending, { code: "connector.request.changed", text_key: "workbench.connectors.error.request-changed" });
      assert.equal(answered, 1, "the request that was out came back and its answer was not used");
      assert.equal(withConnectorConnections(directory, store => store.resolveToken(connection.connection_id, "asana")), "another-private-token");
    } finally { release?.(); rmSync(directory, { recursive: true, force: true }); }
  });
});

test("BM-1117 the account guard lets a rename and a disable and enable pass, and stops at a new authorization", async () => {
  const directory = await home("asana");
  try {
    const connection = withConnectorConnections(directory, store => store.createToken({ serviceId: "asana", displayName: "A", token: "private-token" }));
    const guard = oauthRefreshGuard(directory, connection.connection_id);
    withConnectorConnections(directory, store => { store.rename(connection.connection_id, "Renamed"); store.setEnabled(connection.connection_id, false); });
    assert.throws(guard, { code: "connector.connection.disconnected", text_key: "workbench.connectors.error.disconnected" }, "while it is disabled the read is stopped (C-09)");
    withConnectorConnections(directory, store => store.setEnabled(connection.connection_id, true));
    guard();
    withConnectorConnections(directory, store => store.replaceToken(connection.connection_id, "another-private-token"));
    assert.throws(guard, { code: "actions.conflict", text_key: "workbench.connectors.error.reauthorized" });
    // A reader that holds the account control outside a connector request (no abort on change) is stopped by the guard alone, at its next
    // check and before its next effect, once the connection was disconnected and connected again.
    const control = connectorAccountControl(directory, connection.connection_id);
    withConnectorConnections(directory, store => { store.disconnect(connection.connection_id); store.replaceToken(connection.connection_id, "third-private-token"); });
    assert.throws(() => control.current(), { code: "actions.conflict", text_key: "workbench.connectors.error.reauthorized" });
    await assert.rejects(control.beforeEffect(), { code: "actions.conflict", text_key: "workbench.connectors.error.reauthorized" });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// RAC-1085 (W5-11 slice 5; 用户 10-27 定：只存新令牌): a cancelled call no longer aborts a refresh it already sent. When its answer comes
// back with nobody waiting, only the rotated credentials are written back; the protocol, the connection and the refusal mark stay as they were.
test("S-97 FI-C-02 RAC-1085: a cancelled refresh keeps only the rotated credentials, and leaves protocol and prior refusal state alone", { timeout: 30_000 }, async t => {
  for (const priorRefusal of [false, true]) await t.test(`prior-refusal=${priorRefusal}`, async t => {
    const directory = await home("asana");
    let release!: () => void, entered!: () => void, first = priorRefusal;
    const reached = new Promise<void>(done => { entered = done; }), wait = new Promise<void>(done => { release = done; });
    t.after(() => { release(); rmSync(directory, { recursive: true, force: true }); });
    const started = await startApiOAuth(directory, { serviceId: "asana", displayName: "Controlled", clientId: "fixture-client", clientSecret: "fixture-app", origin });
    await completeApiOAuth(directory, callback(started.authorization_url), transport("controlled"));
    const id = started.connection_id, secrets = connectorProtocolSecrets(directory, id);
    const target = { install_id: "fixture-api-refusal", plugin_id: "8d807b2e-4809-449a-a7e0-20851a2f7ca2", slot_id: "account", service_id: "asana" };
    withConnectorConnections(directory, store => store.bind({ scopeId: pluginBindingScope(target), pluginId: target.plugin_id, slotId: target.slot_id, serviceId: target.service_id, connectionId: id }));
    const port = createPluginConnectionsPort(directory), state = async () => (await port.describe(target)).state;
    oauthNetwork(t, async () => {
      if (first) { first = false; return json({ error: "invalid_grant" }, 400); }
      entered(); await wait;
      return priorRefusal ? json({ access_token: "late-access", refresh_token: "late-refresh", expires_in: 3600 }) : json({ error: "invalid_grant" }, 400);
    });
    if (priorRefusal) await assert.rejects(resolveApiConnection(directory, id, connectorControl(), "asana", true), { status: 400 });
    assert.equal(await state(), priorRefusal ? "reauth_required" : "connected");
    const before = Object.fromEntries(["access", "oauth", "expires", "client"].map(key => [key, secrets.get(key)]));
    const protocol = withConnectorProtocols(directory, store => store.get(id));
    const connection = withConnectorConnections(directory, store => store.require(id));
    const abort = new AbortController(), control = connectorControl({ signal: abort.signal });
    const pending = resolveApiConnection(directory, id, control, "asana", true);
    const rejected = assert.rejects(pending, /call cancelled/u);
    try { await reached; abort.abort(new DOMException("call cancelled", "AbortError")); } finally { release(); }
    await rejected;
    // A refused answer writes nothing; a token answer writes back the access token, the refresh token and the expiry, and nothing else.
    const after = Object.fromEntries(Object.keys(before).map(key => [key, secrets.get(key)]));
    if (priorRefusal) {
      assert.deepEqual({ access: after.access, oauth: after.oauth, client: after.client }, { access: "late-access", oauth: "late-refresh", client: before.client });
      assert.ok(Number(after.expires) > Date.now(), "the new expiry is written with the tokens");
    } else assert.deepEqual(after, before);
    assert.deepEqual(withConnectorProtocols(directory, store => store.get(id)), protocol);
    assert.equal(withConnectorConnections(directory, store => store.require(id)).updated_at, connection.updated_at);
    assert.equal(await state(), priorRefusal ? "reauth_required" : "connected", "a cancelled call neither sets nor clears the refusal mark");
  });
});

test("S-97 FI-C-02: a cancelled refresh waiting in the existing queue never dispatches", { timeout: 30_000 }, async t => {
  const directory = await home("asana");
  let release!: () => void, entered!: () => void, calls = 0;
  const reached = new Promise<void>(done => { entered = done; }), wait = new Promise<void>(done => { release = done; });
  t.after(() => { release(); rmSync(directory, { recursive: true, force: true }); });
  const started = await startApiOAuth(directory, { serviceId: "asana", displayName: "Queued", clientId: "fixture-client", clientSecret: "fixture-app", origin });
  await completeApiOAuth(directory, callback(started.authorization_url), transport("queued"));
  const id = started.connection_id;
  oauthNetwork(t, async () => {
    calls += 1; entered(); await wait;
    return json({ access_token: "first-access", refresh_token: "first-refresh", expires_in: 3600 });
  });
  const first = resolveApiOAuthToken(directory, id, connectorControl(), true);
  await reached;
  const abort = new AbortController(), second = resolveApiOAuthToken(directory, id, connectorControl({ signal: abort.signal }), true);
  const rejected = assert.rejects(second, /queued call withdrawn/u);
  abort.abort(new Error("queued call withdrawn")); release();
  assert.equal(await first, "first-access"); await rejected;
  assert.equal(calls, 1);
  const secrets = connectorProtocolSecrets(directory, id);
  assert.equal(secrets.get("access"), "first-access");
  assert.equal(secrets.get("oauth"), "first-refresh");
});

// W5-11 §2.2「检查连接和读账号」(RAC-1080, slice 4): an OAuth connection of the generic flow reads the same account three ways, by the
// one declaration: the authorization, the connection check and `connectors.account.read`. Only the authorization sends the context
// request; a check, an account read and a refresh read what it left, so an organization added later changes no account.
const THREE_WAY: Record<string, { token: string; tokenExtra?: object; context?: [string, unknown, unknown]; identity: [string, unknown]; account: string; label: string }> = {
  notion: { token: "https://api.notion.com/v1/oauth/token", tokenExtra: { workspace_id: "w-1", workspace_name: "Acme" },
    identity: ["https://api.notion.com/v1/users/me", { object: "user", type: "bot", bot: { workspace_name: "Acme (bot)" } }], account: "w-1", label: "Acme" },
  sentry: { token: "https://sentry.io/oauth/token/", tokenExtra: { user: { id: "u-7" } },
    identity: ["https://sentry.io/api/0/organizations/", [{ id: "9", slug: "beta", name: "Beta" }, { id: "10", slug: "alpha", name: "Alpha" }]], account: ":10:u-7", label: "Alpha" },
  clickup: { token: "https://api.clickup.com/api/v2/oauth/token", context: ["https://api.clickup.com/api/v2/team", { teams: [{ id: "9" }, { id: "10" }] }, { teams: [{ id: "9" }, { id: "10" }, { id: "11" }] }],
    identity: ["https://api.clickup.com/api/v2/user", { user: { id: 123, username: "ada" } }], account: ":123:workspaces:10,9", label: "ada" },
  supabase: { token: "https://api.supabase.com/v1/oauth/token", context: ["https://api.supabase.com/v1/organizations", [{ id: "o2" }, { id: "o1" }], [{ id: "o2" }, { id: "o1" }, { id: "o3" }]],
    identity: ["https://api.supabase.com/v1/profile", { gotrue_id: "g-1", primary_email: "ada@example.com" }], account: ":g-1:workspaces:o1,o2", label: "ada@example.com" },
  x: { token: "https://api.x.com/2/oauth2/token", identity: ["https://api.x.com/2/users/me", { data: { id: "x-1", username: "ada", name: "Ada" } }], account: ":x-1", label: "@ada" },
};
for (const [serviceId, c] of Object.entries(THREE_WAY)) test(`RAC-1080 ${serviceId}: the authorization, the check and the account read find the same account, and only the authorization asks for context`, async () => {
  const directory = await home(serviceId);
  let authorized = false, contextReads = 0, refreshes = 0;
  const send = (async (url: unknown, init?: RequestInit) => {
    const address = String(url);
    if (address === c.token) {
      const refreshing = String(init?.body ?? "").includes("refresh_token");
      if (refreshing) refreshes++;
      return json({ access_token: refreshing ? "access-2" : "access-1", refresh_token: "refresh-1", expires_in: 3600, ...c.tokenExtra });
    }
    if (c.context && address === c.context[0]) { contextReads++; return json(authorized ? c.context[2] : c.context[1]); }
    assert.equal(address.split("?")[0], c.identity[0], `unexpected request ${address}`);
    return json(c.identity[1]);
  }) as typeof fetch;
  try {
    const start = await startApiOAuth(directory, { serviceId, displayName: "Work", clientId: "app", clientSecret: "secret", origin });
    const result = await completeApiOAuth(directory, callback(start.authorization_url), send);
    authorized = true;
    const reads = contextReads;
    assert.equal(reads, c.context ? 1 : 0, "the authorization asks once");
    assert.deepEqual({ account_id: apiOAuthContext(directory, start.connection_id)?.account_id, label: result.connection.account_label }, { account_id: c.account, label: c.label });
    const checked = await inspectApiConnection(directory, start.connection_id, false, undefined, undefined, send) as { verified_account: { login: string; account_id: string } };
    assert.deepEqual(checked.verified_account, { login: c.label, account_id: c.account }, "the connection check");
    const read = await readConnectorAccount(directory, start.connection_id, connectorControl(), send);
    assert.deepEqual({ login: read.login, account_id: read.account_id }, { login: c.label, account_id: c.account }, "connectors.account.read");
    assert.equal(await resolveApiOAuthToken(directory, start.connection_id, connectorControl(), true, send), "access-2");
    assert.equal(refreshes, 1);
    assert.equal(apiOAuthContext(directory, start.connection_id)?.account_id, c.account, "a refresh keeps the account");
    assert.equal(contextReads, reads, "no context request on a check, an account read or a refresh");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// RAC-1082 (slice 4): every request of the flow leaves by `sendPublicHttps`, the context request to the account origin and the identity
// request through the gateway included; the global fetch is never used.
test("RAC-1082 jira: the token, context and identity requests of an authorization all leave by sendPublicHttps", async t => {
  const directory = await home("jira"), cloud = "11111111-2222-3333-4444-555555555555";
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => { throw new Error("the OAuth flow never uses the global fetch"); });
  const sent = oauthNetwork(t, url => {
    if (url === "https://auth.atlassian.com/oauth/token") return json({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 });
    if (url === "https://api.atlassian.com/oauth/token/accessible-resources") return json([{ id: cloud, url: "https://acme.atlassian.net" }]);
    return json({ accountId: "a-1", emailAddress: "ada@example.com" });
  });
  const start = await startApiOAuth(directory, { serviceId: "jira", displayName: "Work", clientId: "app", clientSecret: "secret", settings: { site_url: "https://acme.atlassian.net" }, origin });
  assert.deepEqual(sent, [], "starting sends nothing");
  await completeApiOAuth(directory, callback(start.authorization_url));
  assert.deepEqual(sent, ["https://auth.atlassian.com/oauth/token", "https://api.atlassian.com/oauth/token/accessible-resources",
    `https://api.atlassian.com/ex/jira/${cloud}/rest/api/3/myself`]);
  const context = apiOAuthContext(directory, start.connection_id);
  assert.equal(context?.account_id, `${cloud}:a-1`);
  // The site the connection was authorized for and its base on the gateway: without them the platform's request check pins no site and
  // the connection's requests are refused (second review of #1439).
  assert.deepEqual({ site_url: context?.site_url, base: context?.base }, { site_url: "https://acme.atlassian.net", base: `https://api.atlassian.com/ex/jira/${cloud}` });
});

// Regression coverage promoted from the 2026-09-27 Connector review.
test("product-configured OAuth can reconnect the disconnected account without asking the user for a client secret", async () => {
  const directory = await home("asana");
  const keys = ["MOLIS_WORK_CONNECTOR_ASANA_OAUTH_CLIENT_ID", "MOLIS_WORK_CONNECTOR_ASANA_OAUTH_CLIENT_SECRET"];
  const previous = keys.map(key => process.env[key]);
  process.env[keys[0]!] = "review-app";
  process.env[keys[1]!] = "review-fixture-secret";
  const reviewTransport: typeof fetch = async (url) => new Response(JSON.stringify(String(url).includes("oauth_token")
    ? { access_token: "review-fixture-access", refresh_token: "review-fixture-refresh", expires_in: 3600 }
    : { data: { gid: "review-account", name: "Review account" } }), { headers: { "content-type": "application/json" } });
  try {
    const first = await startApiOAuth(directory, { serviceId: "asana", displayName: "Review account", clientId: "", origin });
    await completeApiOAuth(directory, { origin, state: new URL(first.authorization_url).searchParams.get("state")!, code: "review-code" }, reviewTransport);
    withConnectorConnections(directory, store => store.disconnect(first.connection_id));
    const retry = await startApiOAuth(directory, { serviceId: "asana", displayName: "Review account", clientId: "", connectionId: first.connection_id, origin });
    assert.equal(retry.connection_id, first.connection_id);
  } finally {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    rmSync(directory, { recursive: true, force: true });
  }
});

test("generic OAuth reconnect restores the same connection after disconnect", async () => {
  const directory = await home("asana");
  const reviewApp = { serviceId: "asana", displayName: "Review account", clientId: "review-app", clientSecret: "review-fixture-secret", origin };
  const reviewTransport: typeof fetch = async (url) => new Response(JSON.stringify(String(url).includes("oauth_token")
    ? { access_token: "review-fixture-access", refresh_token: "review-fixture-refresh", expires_in: 3600 }
    : { data: { gid: "review-account", name: "Review account" } }), { headers: { "content-type": "application/json" } });
  try {
    const first = await startApiOAuth(directory, reviewApp);
    await completeApiOAuth(directory, { origin, state: new URL(first.authorization_url).searchParams.get("state")!, code: "review-code" }, reviewTransport);
    withConnectorConnections(directory, store => store.disconnect(first.connection_id));
    assert.equal(withConnectorConnections(directory, store => store.state(store.require(first.connection_id))), "disconnected");
    const retry = await startApiOAuth(directory, { ...reviewApp, connectionId: first.connection_id });
    await completeApiOAuth(directory, { origin, state: new URL(retry.authorization_url).searchParams.get("state")!, code: "review-code" }, reviewTransport);
    assert.equal(withConnectorConnections(directory, store => store.state(store.require(first.connection_id))), "connected");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
