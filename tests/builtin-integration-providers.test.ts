import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AccountDriver, CliDriver, DocumentDriver, IntegrationDriverDefinition, IntegrationDrivers, MailboxDriver, WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import type { IntegrationBinding, IntegrationSourceBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { createGithubProvider } from "@molis-ai/molis-work-integration-catalog";
import { createGmailProvider } from "@molis-ai/molis-work-integration-catalog";
import { completeApiOAuth, connectorDirectory, connectorProtocolSecrets, homeIntegrationRegistry, IntegrationRegistry, integrationDriverDirectory, sourceAccountClientFor, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { catalogConnectorIds, createCatalogProvider } from "@molis-ai/molis-work-integration-catalog";
import { createFileSecretStore } from "@molis-ai/molis-work-storage";
import { connectorControl } from "./fixtures/connector-control.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";

// T-120 (BL-740 group; specs/archive/repository-anti-corruption/slices/pg046-integrations-from-manifest.md): which connector reads a source's
// credential is decided where the built-in integrations are listed, one per kind, and not by a function that guesses the kind from the
// integration id. The cases that say "unchanged" were run on the tree before the move and passed there.

const root = fileURLToPath(new URL("..", import.meta.url));
const FIXTURE = "dummy-fixture-token";
const BUILTIN_IDS = ["github", "gmail", ...catalogConnectorIds()];

/** The ids the Host's registry serves: a catalog connector with no feed has no integration plugin. */
const served = (registry: { integration(id: string): unknown }) => BUILTIN_IDS.filter(id => registry.integration(id));

const binding = (extra: Partial<IntegrationSourceBinding> = {}): IntegrationSourceBinding => ({ source_id: "source-1", connection_id: null, credential_ref: null, config: {}, ...extra });

/** Runs `run` with `fetch` replaced, so a connector that reaches for the network never gets out; a stub that records says what it was asked. */
async function withFetch<T>(fetchImpl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try { return await run(); } finally { globalThis.fetch = original; }
}

const headerOf = (headers: RequestInit["headers"] | Record<string, string> | undefined, name: string): string | undefined => {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const found = Object.entries(headers as Record<string, string>).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found?.[1];
};

/** Builds a Host-confined `control.account` for an integration call, matching `createConnectorSourcePort` (C-02, C-04, S-95). */
function accountControl(home: string, registry: IntegrationRegistry, service: string, connectionId: string | null) {
  const base = connectorControl();
  return connectionId ? { ...base, account: sourceAccountClientFor(home, registry, service, connectionId, base) } : base;
}

test("RAC-2660 integration-providers.ts imports no connector and names no integration: the kinds are wired where the built-in integrations are listed", () => {
  const file = "apps/local-host/src/integration-providers.ts";
  const source = ts.createSourceFile(file, readFileSync(`${root}${file}`, "utf8"), ts.ScriptTarget.Latest, true);
  const imported: string[] = [], literals: string[] = [], comparisons: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) imported.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(node.arguments[0])) imported.push(node.arguments[0].text);
    if (ts.isStringLiteral(node) && !ts.isImportDeclaration(node.parent) && !ts.isExportDeclaration(node.parent)) literals.push(node.text);
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) comparisons.push(node.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.deepEqual(imported.filter(specifier => specifier.startsWith("./")), [], "it imports no Host file, so no connector");
  assert.deepEqual(literals.filter(text => BUILTIN_IDS.includes(text)), [], "it names no integration");
  assert.deepEqual(comparisons, [], "it chooses nothing by comparison");
});

test("RAC-2661 every built-in integration reads through the connector of its own kind (unchanged)", async t => {
  await withIntegrationHome(async home => {
    // Without a connection none of the reads asks the network anything: a wiring that does is seen in `calls`, not hidden in a health answer.
    const calls: string[] = [];
    oauthNetwork(t, async url => { calls.push(url); throw new Error("offline"); });
    const offline = (async (input: RequestInfo | URL) => { calls.push(String(input)); throw new Error("offline"); }) as typeof fetch;
    await withFetch(offline, async () => {
      const registry = await homeIntegrationRegistry(home.directory);
      const direct = (id: string): IntegrationProviderPort => id === "github" ? createGithubProvider({ allowFixture: false, resolveToken: async () => null })
        : id === "gmail" ? createGmailProvider({ allowFixture: false, resolveUsableToken: async () => ({ ok: false, status: "none" }) }) : createCatalogProvider({ connectorId: id });
      assert.ok(served(registry).length > 3, "the Host serves github, gmail and several catalog connectors");
      for (const id of served(registry)) {
        const bound = await registry.bind(id, "source", binding({ source_id: `source-${id}` }));
        const driver = await bound.connector_driver.health(connectorControl());
        const expected = await direct(id).health(connectorControl());
        assert.equal(driver.ok, expected.ok, `${id}: the same answer as its own connector`);
        assert.equal(driver.message, expected.message, `${id}: and in its own words`);
      }
    });
    assert.deepEqual(calls, [], "no request left for the network");
  });
});

test("RAC-2662 a Host that brings its own provider factory is asked once for each built-in integration, by its id, with its binding, and gets a registry of its own (unchanged)", async () => {
  const asked: Array<{ id: string; source_id: string }> = [];
  const stand: IntegrationProviderPort = {
    type: "stand-in",
    async health() { return { ok: true, status: "connected", message: "stand-in" }; },
    async sync() { return { ok: true, mode: "fixture", items: [], cursor: {} }; },
  };
  const factory = (id: string, seen: IntegrationBinding): IntegrationProviderPort => { asked.push({ id, source_id: seen.source_id }); return stand; };
  const registry = await homeIntegrationRegistry("unused-home", factory);
  const ids = served(registry);
  assert.ok(ids.length > 3);
  for (const id of ids) await registry.bind(id, "source", binding({ source_id: `source-${id}` }));
  assert.deepEqual(asked, ids.map(id => ({ id, source_id: `source-${id}` })));
  assert.notEqual(await homeIntegrationRegistry("unused-home", factory), registry, "a caller's own factory shares nothing");
});

test("RAC-2663 RAC-2861 each source reads its current connection through ExtensionHost + control.account: an old credential_ref cannot select another account, and no binding sends nothing", async t => {
  await withIntegrationHome(async home => {
    const seen: Array<{ url: string; method: string; authorization: string | undefined }> = [];
    oauthNetwork(t, async (url, init) => {
      seen.push({ url, method: init.method, authorization: headerOf(init.headers, "authorization") });
      return new Response("{}", { status: 401, headers: { "content-type": "application/json" } });
    });
    const registry = await homeIntegrationRegistry(home.directory);
    const carrying = () => seen.filter(call => call.authorization?.includes(FIXTURE));

    // A catalog source with Manifest `read_methods: ["GET", "HEAD", "POST"]`: Linear GraphQL runs in ExtensionHost and sends through Host `control.account`.
    const connection = withConnectorConnections(home.directory, store => store.createToken({ serviceId: "linear", displayName: "Fixture", token: FIXTURE }));
    await (await registry.bind("linear", "source", binding({ connection_id: connection.connection_id })))
      .connector_driver.health(accountControl(home.directory, registry, "linear", connection.connection_id));
    assert.ok(carrying().length > 0, "linear: the request carries its connection's token");
    assert.ok(carrying().every(call => call.url.includes("linear") && call.method === "POST"), "linear: goes to its own service via Manifest-declared POST");
    seen.length = 0;
    const unbound = await registry.bind("linear", "source", binding());
    assert.equal((await unbound.connector_driver.health(connectorControl())).ok, false, "linear: no connection, no account");
    assert.deepEqual(carrying(), [], "linear: without a connection nothing is sent with a token");

    // GitHub and Gmail run in ExtensionHost and resolve the connection via Host `control.account`; a stale reference neither selects nor authorizes an account.
    for (const { id, host } of [{ id: "github", host: "github" }, { id: "gmail", host: "google" }]) {
      const reference = `secret:${id}-fixture`;
      createFileSecretStore().put(reference, "stale-reference-token");
      const account = withConnectorConnections(home.directory, store => store.createToken({ serviceId: id, displayName: "Current", token: FIXTURE }));
      for (const credential_ref of [reference, null]) {
        seen.length = 0;
        await (await registry.bind(id, "source", binding({ connection_id: account.connection_id, credential_ref })))
          .connector_driver.health(accountControl(home.directory, registry, id, account.connection_id));
        assert.ok(carrying().length > 0, `${id}: the request carries the current connection's token`);
        assert.ok(carrying().every(call => call.url.includes(host)), `${id}: and goes to its own service`);
        assert.ok(seen.every(call => call.authorization !== "Bearer stale-reference-token"));
      }
      seen.length = 0;
      await (await registry.bind(id, "source", binding({ credential_ref: account.credential_ref }))).connector_driver.health(connectorControl());
      assert.deepEqual(seen, [], `${id}: a reference without a connection sends nothing`);
    }
  });
});

test("RAC-2663 plugins-06 every shipped kind:source official integration dispatches through ExtensionHost + control.account, and app-secret/non-source services declare source_available: false", async t => {
  await withIntegrationHome(async home => {
    const seen: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    oauthNetwork(t, async (url, init) => {
      const headers: Record<string, string> = {};
      if (init.headers) {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) headers[k.toLowerCase()] = v;
      }
      seen.push({ url, method: init.method, headers });
      return new Response("{}", { status: 401, headers: { "content-type": "application/json" } });
    });
    const registry = await homeIntegrationRegistry(home.directory);
    const sourceIds = registry.listIntegrations()
      .filter(item => item.declaration.kind === "source" && item.declaration.integration_id !== "rss")
      .map(item => item.declaration.integration_id);
    assert.ok(sourceIds.length >= 30, `expected all live official sources, got ${sourceIds.length}`);

    // Services without Manifest request origins (S-69) or requiring app-secret exchange (C-02) must not declare kind:source.
    const directory = connectorDirectory(registry);
    for (const nonSource of ["feishu", "lark", "wechat", "bitbucket", "loom", "figma", "adobe", "linkedin"]) {
      assert.equal(sourceIds.includes(nonSource), false, `${nonSource} must not declare kind:source`);
      assert.equal(directory.find(entry => entry.connector_id === nonSource)?.source_available, false, `${nonSource} directory card must report source_available: false`);
    }

    const tokenFor = (id: string) =>
      id === "jira" || id === "confluence" ? `acme.atlassian.net|ada@example.com|${FIXTURE}`
      : id === "salesforce" ? `https://acme.my.salesforce.com|${FIXTURE}`
      : FIXTURE;
    const expectedBasic = Buffer.from(`ada@example.com:${FIXTURE}`).toString("base64");

    const tenantOriginFor = (id: string) =>
      id === "jira" || id === "confluence" ? "https://acme.atlassian.net"
      : id === "salesforce" ? "https://acme.my.salesforce.com"
      : null;

    for (const id of sourceIds) {
      seen.length = 0;
      const connection = withConnectorConnections(home.directory, store => {
        const created = store.createToken({ serviceId: id, displayName: `Fixture ${id}`, token: tokenFor(id) });
        const origin = tenantOriginFor(id);
        if (origin) store.retarget(created.connection_id, id, origin);
        return created;
      });
      const bound = await registry.bind(id, "source", binding({ source_id: `source-${id}`, connection_id: connection.connection_id }));
      await bound.connector_driver.health(accountControl(home.directory, registry, id, connection.connection_id));
      assert.ok(seen.length > 0, `${id}: ExtensionHost health must dispatch through control.account rather than failing locally`);
      const credentialValues = seen.flatMap(call => [call.headers.authorization, call.headers["private-token"]].filter((value): value is string => typeof value === "string"));
      assert.ok(credentialValues.every(value => !value.includes("host-account")), `${id}: placeholder token must never reach upstream`);
      assert.ok(
        credentialValues.some(value => value.includes(FIXTURE) || value.includes(expectedBasic)),
        `${id}: Host control.account must inject the real connection credential`,
      );
    }
  });
});

const CURRENT_SERVICES = ["github", "gmail", "google-drive"] as const;

/** Only the HTTP response is scripted: registry binding, resolver, secret owner and protocol mapping remain production code. */
function accountResponse(service: string, input: RequestInfo | URL): Response {
  const url = new URL(String(input));
  if (service === "github") return url.pathname === "/user"
    ? Response.json({ login: "octo" }, { headers: { "x-oauth-scopes": "notifications, read:user" } })
    : Response.json([{ id: "oauth-notification", repository: { full_name: "fixture/project" }, subject: { title: "OAuth notification", type: "Issue" },
      reason: "subscribed", unread: true, updated_at: "2026-11-01T12:00:00Z" }]);
  if (service === "gmail") {
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "200", emailAddress: "me@example.test" });
    if (url.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "oauth-message" }] });
    return Response.json({ id: "oauth-message", snippet: "OAuth message", labelIds: ["INBOX", "UNREAD"], payload: { headers: [{ name: "Subject", value: "OAuth message" }] } });
  }
  return url.pathname === "/drive/v3/about" ? Response.json({ user: { emailAddress: "drive@example.test" } })
    : Response.json({ files: [{ id: "oauth-file", name: "OAuth document", modifiedTime: "2026-11-01T12:00:00Z" }] });
}

test("RAC-2861 RAC-2862 invalid, disabled, disconnected, missing-secret and wrong-service connections keep the closed health/sync answers and dispatch nothing", async t => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    let dispatched = 0;
    oauthNetwork(t, async () => { dispatched += 1; throw new Error("unexpected dispatch"); });
    for (const service of CURRENT_SERVICES) {
      const make = (serviceId = service) => withConnectorConnections(home.directory, store => store.createToken({ serviceId, displayName: "Account", token: FIXTURE }));
      const disabled = make(), disconnected = make(), missing = make(), wrong = make(service === "github" ? "gmail" : "github");
      withConnectorConnections(home.directory, store => { store.setEnabled(disabled.connection_id, false); store.disconnect(disconnected.connection_id); });
      createFileSecretStore().delete(missing.credential_ref!);
      for (const connection_id of [null, "missing-connection", disabled.connection_id, disconnected.connection_id, missing.connection_id, wrong.connection_id]) {
        // Without a usable Host account (what `createConnectorSourcePort` hands over when `accountOf` returns null), health & sync stay closed.
        const provider = (await registry.bind(service, "source", binding({ connection_id: null, credential_ref: missing.credential_ref }))).connector_driver;
        const health = await provider.health(connectorControl());
        assert.equal(health.ok, false, `${service}/${connection_id}`);
        assert.equal(health.status, service === "google-drive" ? "needs_auth" : "disconnected");
        const pulled = await provider.poll({ cursor: null, intent: {} }, connectorControl());
        assert.equal(pulled.ok, false);
        if (!pulled.ok) assert.equal(pulled.failure, "needs_auth");
        // Even if a Host caller passes an unusable connection_id directly into `sourceAccountClientFor`, `sourceAccountRequests` refuses it before any network I/O.
        if (connection_id) {
          const bound = (await registry.bind(service, "source", binding({ connection_id, credential_ref: missing.credential_ref }))).connector_driver;
          const directHealth = await bound.health(accountControl(home.directory, registry, service, connection_id));
          assert.equal(directHealth.ok, false, `direct ${service}/${connection_id}`);
          const directPoll = await bound.poll({ cursor: null, intent: {} }, accountControl(home.directory, registry, service, connection_id));
          assert.equal(directPoll.ok, false, `direct poll ${service}/${connection_id}`);
        }
      }
    }
    assert.equal(dispatched, 0);
  });
});

test("RAC-2863 concurrent sources in one Home and in another Home retain their own account even when the default Home is the other one", async t => {
  let apiAnswer: OAuthNetworkAnswer = async () => { throw new Error("no active answer"); };
  oauthNetwork(t, (url, init) => apiAnswer(url, init));
  await withIntegrationHome(async first => withIntegrationHome(async second => {
    for (const service of CURRENT_SERVICES) {
      const accounts = [first.directory, first.directory, second.directory].map((home, index) => ({ home, token: `fixture-${service}-account-${index}`,
        connection: withConnectorConnections(home, store => store.createToken({ serviceId: service, displayName: `Account ${index}`, token: `fixture-${service}-account-${index}` })) }));
      const gates = accounts.map(() => Promise.withResolvers<void>()), entered = Promise.withResolvers<void>(), seen: string[] = [];
      apiAnswer = async (input, init) => {
        const authorization = headerOf(init.headers, "authorization")!;
        const index = accounts.findIndex(account => authorization === `Bearer ${account.token}`);
        assert.ok(index >= 0, "only one of the three exact accounts may be sent");
        seen.push(authorization);
        if (seen.length === accounts.length) entered.resolve();
        await gates[index]!.promise;
        return accountResponse(service, input);
      };
      const pending = accounts.map(async (account, index) => {
        const registry = await homeIntegrationRegistry(account.home);
        const bound = await registry.bind(service, "source", binding({ source_id: `source-${index}`, connection_id: account.connection.connection_id, credential_ref: "secret:stale" }));
        return bound.connector_driver.health(accountControl(account.home, registry, service, account.connection.connection_id));
      });
      try {
        await Promise.race([entered.promise, Promise.all(pending).then(() => assert.fail("reads ended before every request entered"))]);
        for (const gate of gates.toReversed()) gate.resolve();
        assert.ok((await Promise.all(pending)).every(result => result.ok));
      } finally { for (const gate of gates) gate.resolve(); }
      assert.deepEqual(seen.sort(), accounts.map(account => `Bearer ${account.token}`).sort());
    }
  }));
});

/** A real generic OAuth flow + API transport over one shared `oauthNetwork` (`sendPublicHttps`). */
function oauthAccounts(t: TestContext) {
  const issued = new Map<string, number>(), sent: Array<{ service: string; grant: string | null }> = [];
  let active = "", refuse = false;
  let apiHandler: OAuthNetworkAnswer | null = null;
  oauthNetwork(t, async (url, init) => {
    if (url.endsWith("/token") || url.endsWith("/access_token")) {
      const body = new URLSearchParams(init.body), service = body.get("client_id")!;
      sent.push({ service, grant: body.get("grant_type") });
      if (refuse) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const count = (issued.get(service) ?? 0) + 1; issued.set(service, count);
      return Response.json({ access_token: `${service}-oauth-${count}`, refresh_token: `${service}-refresh-${count}`, expires_in: 3600 });
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      return Response.json({ sub: `${active}-sub`, email: `${active}@example.test` });
    }
    if (apiHandler) return apiHandler(url, init);
    assert.equal(url, "https://api.github.com/user");
    return Response.json({ id: 17, login: "octo" });
  });
  return {
    sent,
    refuse: () => { refuse = true; },
    onApi: (handler: OAuthNetworkAnswer | null) => { apiHandler = handler; },
    async connect(home: string, service: string) {
      active = service;
      const previous = apiHandler;
      apiHandler = null;
      try {
        const origin = "http://127.0.0.1:19404";
        const started = await startApiOAuth(home, { serviceId: service, displayName: service, clientId: service, clientSecret: "fixture-oauth-client", origin });
        await completeApiOAuth(home, { state: new URL(started.authorization_url).searchParams.get("state")!, code: "fixture-code", origin });
        return withConnectorConnections(home, store => store.require(started.connection_id));
      } finally { apiHandler = previous; }
    },
  };
}

test("RAC-2862 the production registry reads all three OAuth connections through ExtensionHost + control.account; all three retry one 401 on refresh: host while GitHub without refresh material preserves its health and sync failures", async t => {
  const oauth = oauthAccounts(t);
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    for (const service of CURRENT_SERVICES) {
      const account = await oauth.connect(home.directory, service), seen: string[] = [];
      let unauthorized = false;
      oauth.onApi(async (input, init) => {
        const authorization = headerOf(init.headers, "authorization")!; seen.push(authorization);
        if (unauthorized && authorization === `Bearer ${service}-oauth-1`) return Response.json({}, { status: 401 });
        return accountResponse(service, input);
      });
      const provider = (await registry.bind(service, "source", binding({ connection_id: account.connection_id, credential_ref: "secret:forged" }))).connector_driver;
      assert.equal((await provider.health(accountControl(home.directory, registry, service, account.connection_id))).ok, true);
      const pulled = await provider.poll({ cursor: null }, accountControl(home.directory, registry, service, account.connection_id));
      assert.equal(pulled.ok, true);
      if (pulled.ok) assert.equal(pulled.events.length, 1);
      unauthorized = true; seen.length = 0;
      const result = await provider.health(accountControl(home.directory, registry, service, account.connection_id));
      assert.equal(result.ok, true, `${service} refreshes once via Host sourceAccountRequests (refresh: host)`);
      assert.deepEqual(seen, [`Bearer ${service}-oauth-1`, `Bearer ${service}-oauth-2`]);
      assert.equal(oauth.sent.filter(call => call.service === service && call.grant === "refresh_token").length, 1);
      if (service === "github") {
        // Without refresh material, GitHub preserves its HTTP 401 health (`status: "error"`) and poll (`failure: "needs_auth"`) answers with 0 retries.
        connectorProtocolSecrets(home.directory, account.connection_id).delete("oauth");
        oauth.onApi(async (_input, init) => { seen.push(headerOf(init.headers, "authorization")!); return Response.json({}, { status: 401 }); });
        seen.length = 0;
        const failedHealth = await provider.health(accountControl(home.directory, registry, service, account.connection_id));
        assert.equal(failedHealth.ok, false);
        assert.equal(failedHealth.status, "error", "GitHub health keeps its existing error status for HTTP 401");
        assert.deepEqual(seen, ["Bearer github-oauth-2"]);
        seen.length = 0;
        const refused = await provider.poll({ cursor: null }, accountControl(home.directory, registry, service, account.connection_id));
        assert.equal(refused.ok, false);
        if (!refused.ok) assert.equal(refused.failure, "needs_auth");
        assert.deepEqual(seen, ["Bearer github-oauth-2"]);
        assert.equal(oauth.sent.filter(call => call.service === service && call.grant === "refresh_token").length, 1);
      }
      oauth.onApi(null);
    }
  });
});

test("RAC-2862 Gmail's 401 without refresh material is not retried, and a refused refresh dispatches no second business request", async t => {
  const oauth = oauthAccounts(t);
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory), account = await oauth.connect(home.directory, "gmail");
    const secrets = connectorProtocolSecrets(home.directory, account.connection_id), refresh = secrets.get("oauth")!;
    for (const failure of ["no-refresh", "refused-refresh"] as const) {
      if (failure === "no-refresh") secrets.delete("oauth");
      else { secrets.put("oauth", refresh); oauth.refuse(); }
      let dispatched = 0;
      oauth.onApi(async () => { dispatched += 1; return Response.json({}, { status: 401 }); });
      const provider = (await registry.bind("gmail", "source", binding({ connection_id: account.connection_id }))).connector_driver;
      const result = await provider.health(accountControl(home.directory, registry, "gmail", account.connection_id));
      assert.deepEqual([result.ok, result.status], [false, failure === "no-refresh" ? "needs_auth" : "error"]);
      assert.equal(dispatched, 1, failure);
    }
    oauth.onApi(null);
    assert.equal(oauth.sent.filter(call => call.grant === "refresh_token").length, 1);
  });
});

test("44C-2 PSD-08 the Host does not start on two integrations that declare the same service's driver, the same return address, or two of a single driver", () => {
  const cli: CliDriver = { binary: "one", login: ["login"], identity: ["whoami"], install: "https://example.com/install" };
  const account: AccountDriver = { check: "identity" };
  const search: WebSearchDriver = { search: async () => [], failure: () => null };
  const documents: DocumentDriver = { read: async () => { throw new Error("not read"); }, refused: () => false };
  const mailbox: MailboxDriver = { service: "mail-a", title: "Mail", account_title: "Mail account", origin: "https://mail.example.com/", readRecent: async () => [] };
  const feed = () => { throw new Error("made at start"); };
  const declared: ReadonlyArray<readonly [IntegrationDrivers, RegExp]> = [
    [{ cli: { "service-a": cli } }, /two integrations declare the CLI of service-a/u],
    [{ accounts: { "service-a": account } }, /two integrations declare the account of service-a/u],
    [{ web_search: { "service-a": search } }, /two integrations declare the web search of service-a/u],
    [{ marks: { "service-a": "<svg/>" } }, /two integrations declare the mark of service-a/u],
    [{ local_mcp_servers: { "service-a": { endpoint: "http://127.0.0.1:1/mcp", loopback: true } } }, /two integrations declare the local MCP server of service-a/u],
    [{ oauth_callback_aliases: [{ service: "service-a", path: "/oauth/a", project: false }] }, /two integrations declare the OAuth return address \/oauth\/a/u],
    [{ documents }, /two integrations declare the document driver/u],
    [{ mailbox }, /two integrations declare the mailbox driver/u],
    [{ public_feed: feed }, /two integrations declare the public-feed driver/u],
    [{ repository: { read: async () => { throw new Error("not read"); } } }, /two integrations declare the repository driver/u],
  ];
  for (const [driver, refused] of declared) {
    assert.doesNotThrow(() => integrationDriverDirectory([{ ...driver }, {}]), "one declaration is taken as it is");
    assert.throws(() => integrationDriverDirectory([{ ...driver }, { ...driver }]), refused);
  }
  const other = integrationDriverDirectory([{ cli: { "service-a": cli } }, { cli: { "service-b": cli } }]);
  assert.deepEqual(Object.keys(other.cli()), ["service-a", "service-b"], "different services stand side by side");
  assert.throws(() => other.mailbox(), /no integration declares a mailbox driver/u);
  // Disjoint document_source drivers coexist and resolve by source; a duplicate document_source throws.
  const docDef = (pluginId: string, source: string): IntegrationDriverDefinition => ({
    manifest: {
      plugin_uuid: pluginId,
      name: pluginId,
      kind: "integration",
      publisher: { publisher_id: "test" },
      entrypoints: [{ deployment: "local", entrypoint: "./e.mjs" }],
      permissions: [],
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      ui: { contributions: [] },
      integrations: [{ integration_id: source, kind: "document_import", service_id: source, document_source: source }],
    },
    start: async () => ({
      kind: "integration",
      bind: () => {
        throw new Error("not started");
      },
    }),
  });
  const docA: DocumentDriver = { read: async () => { throw new Error("a"); }, refused: () => false };
  const docB: DocumentDriver = { read: async () => { throw new Error("b"); }, refused: () => false };
  const multiDocs = integrationDriverDirectory([
    { integrations: () => [docDef("2dda25da-fa83-4c79-bcca-ed353e047f01", "source-a")], documents: docA },
    { integrations: () => [docDef("72cd2d55-5997-478a-b0fe-a13213f0b51a", "source-b")], documents: docB },
  ]);
  assert.equal(multiDocs.documentDriver("source-a"), docA);
  assert.equal(multiDocs.documentDriver("source-b"), docB);
  assert.equal(multiDocs.documentDriver("source-c"), undefined);
  assert.throws(() => integrationDriverDirectory([
    { integrations: () => [docDef("2dda25da-fa83-4c79-bcca-ed353e047f01", "source-a")], documents: docA },
    { integrations: () => [docDef("72cd2d55-5997-478a-b0fe-a13213f0b51a", "source-a")], documents: docB },
  ]), /two integrations declare the document driver of source-a/u);
  const mailB: MailboxDriver = { service: "mail-b", title: "Mail B", account_title: "Mail B account", origin: "https://mail-b.example.com/", readRecent: async () => [] };
  const multiMail = integrationDriverDirectory([{ mailbox: mailB }, { mailbox }]);
  assert.deepEqual(multiMail.mailboxes().map(driver => driver.service), ["mail-b", "mail-a"], "mailboxes stand in the order they are declared");
  assert.equal(multiMail.mailboxDriver("mail-a"), mailbox);
  assert.equal(multiMail.mailboxDriver("mail-b"), mailB);
  assert.equal(multiMail.mailboxDriver("mail-c"), undefined);
});

test("44C-2 PSD-08 retries only the failed built-in driver and releases its failed start", async t => {
  const original = IntegrationRegistry.prototype.enable;
  const starts: string[] = [], stops: string[] = [];
  let interrupted: string | undefined;
  t.mock.method(IntegrationRegistry.prototype, "enable", function (this: IntegrationRegistry, driver: Parameters<IntegrationRegistry["enable"]>[0]) {
    const id = driver.manifest.plugin_uuid;
    return original.call(this, { ...driver,
      execution: undefined,
      async start() {
        starts.push(id);
        if (starts.length === 2) { interrupted = id; throw new Error("temporary device failure"); }
        return {
          kind: "integration",
          bind: () => { throw new Error("unused"); },
          ...(driver.manifest.source_presentations?.length ? { presentSource: () => ({}) } : {}),
        };
      },
      async stop() { stops.push(id); },
    });
  });
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    assert.ok(interrupted);
    assert.deepEqual(stops, [interrupted]);
    assert.ok(starts.length > 2);
    const activeBefore = registry.listIntegrations().map(item => item.declaration.integration_id);
    assert.ok(activeBefore.length > 0);
    assert.equal(registry.pluginName(interrupted), undefined);
    const count = starts.length;
    const [first, concurrent] = await Promise.all([homeIntegrationRegistry(home.directory), homeIntegrationRegistry(home.directory)]);
    assert.equal(first, registry);
    assert.equal(concurrent, registry);
    assert.deepEqual(starts.slice(count), [interrupted]);
    assert.ok(registry.pluginName(interrupted));
    assert.ok(activeBefore.every(id => registry.integration(id)));
    assert.equal(await homeIntegrationRegistry(home.directory), registry);
    assert.equal(starts.length, count + 1);
  });
});
