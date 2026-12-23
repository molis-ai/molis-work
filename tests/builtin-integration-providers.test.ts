import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { IntegrationProviderPort } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationSourceBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { createGithubProvider } from "@molis-ai/molis-work-integration-catalog";
import { createGmailProvider } from "@molis-ai/molis-work-integration-catalog";
import { homeIntegrationRegistry, IntegrationRegistry } from "@molis-ai/molis-work-app-local-host";
import { completeApiOAuth, connectorDirectory, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { connectorProtocolSecrets, sourceAccountClientFor } from "@molis-ai/molis-work-service-connectors/testing";
import { catalogConnectorIds, createCatalogProvider } from "@molis-ai/molis-work-integration-catalog";
import { createFileSecretStore } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./fixtures/test-home.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";
import { oauthNetwork, type OAuthNetworkAnswer } from "./fixtures/oauth-network.js";

const FIXTURE = "dummy-fixture-token";
const BUILTIN_IDS = ["github", "gmail", ...catalogConnectorIds()];

/** The source ids the Host serves. A service may register without offering a feed. */
const served = (registry: IntegrationRegistry) => BUILTIN_IDS.filter(id => { const source = registry.integration(id); return source && !source.declaration.setup; });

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

test("a running source loses its in-flight and next request in the partition where the person withdrew its grant", async t => {
  const { host, home, createProject } = await openTestHome(t);
  const registry = await homeIntegrationRegistry(home);
  const project = await createProject("Source permission");
  await host.withProject(project.reference, () => {}, { activatePlugins: true });
  const id = registry.integration("github")!.plugin_id;
  const connection = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "Work", token: FIXTURE }));
  const client = (partitionId?: string) => sourceAccountClientFor(home, registry, "github", connection.connection_id, connectorControl(), { partitionId });
  const inProject = client(project.project_id), personal = client();
  const request = { url: "https://api.github.com/user" };
  const entered = Promise.withResolvers<AbortSignal | undefined>(), reply = Promise.withResolvers<void>();
  const sent = oauthNetwork(t, (_url, { signal }) => {
    entered.resolve(signal);
    return reply.promise.then(() => Response.json({ login: "owner" }));
  });
  const pending = inProject.request(request);
  try {
    const signal = await Promise.race([entered.promise, pending.then(() => assert.fail("the request must reach the transport"))]);
    await setServiceSwitch(host.permissions!.service, id, project.project_id, "connections:use", false);
    await assert.rejects(pending, { code: "actions.forbidden" });
    assert.equal(signal?.aborted, true);
    await assert.rejects(inProject.request(request), { code: "actions.forbidden" });
    assert.deepEqual(sent, [request.url]);
  } finally { reply.resolve(); }
  assert.equal((await personal.request(request)).status, 200);
  assert.deepEqual(sent, [request.url, request.url]);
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

test("RAC-2663 plugins-06 each shipped account source dispatches through ExtensionHost + control.account, and app-secret/non-source services declare source_available: false", async t => {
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
      .filter(item => item.declaration.kind === "source" && !item.declaration.setup)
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

test("the HubSpot source reads its latest contacts with the read-only search its Manifest declares", async t => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const { connection_id } = withConnectorConnections(home.directory, store =>
      store.createToken({ serviceId: "hubspot", displayName: "Work", token: FIXTURE }));
    const sent: unknown[] = [];
    oauthNetwork(t, (url, init) => {
      sent.push([init.method, url, ...(init.body ? [JSON.parse(init.body)] : [])]);
      return Response.json(url.endsWith("/me") ? { hub_domain: "fixture" } : { results: [{ id: "1", properties: { email: "ada@example.test" } }] });
    });
    const source = (await registry.bind("hubspot", "source", binding({ connection_id }))).connector_driver;
    const pulled = await source.poll({ cursor: null }, accountControl(home.directory, registry, "hubspot", connection_id));
    assert.ok(pulled.ok, JSON.stringify(pulled));
    assert.deepEqual(pulled.events.map(event => event.provider_dedupe_id), ["hubspot-1"]);
    // The declared method is not limited to one path by the Host: the source's own requests are these two, with nothing from the account or a person in them.
    assert.deepEqual(sent, [["GET", "https://api.hubapi.com/integrations/v1/me"], ["POST", "https://api.hubapi.com/crm/v3/objects/contacts/search",
      { sorts: [{ propertyName: "lastmodifieddate", direction: "DESCENDING" }], properties: ["email", "firstname", "lastname", "lastmodifieddate"], limit: 20 }]]);
  });
});

test("a Gmail source that stopped at its batch limit says so across the extension process", async t => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const { connection_id } = withConnectorConnections(home.directory, store =>
      store.createToken({ serviceId: "gmail", displayName: "Work", token: FIXTURE }));
    const ids = Array.from({ length: 26 }, (_, index) => `m-${index + 1}`);
    oauthNetwork(t, url => {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/profile")) return Response.json({ historyId: "200", emailAddress: "me@example.test" });
      if (pathname.endsWith("/history")) return Response.json({ historyId: "200", history: [{ id: "101", messagesAdded: ids.map(id => ({ message: { id } })) }] });
      return Response.json({ id: pathname.split("/").at(-1), labelIds: ["INBOX", "UNREAD"], payload: { headers: [] } });
    });
    const source = (await registry.bind("gmail", "source", binding({ connection_id }))).connector_driver;
    const pulled = await source.poll({ cursor: { v: 1, historyId: "100", mode: "live", at: "2026-09-02T08:00:00.000Z", provenance: "full_sync", scope: "in:inbox is:unread" } },
      accountControl(home.directory, registry, "gmail", connection_id));
    assert.ok(pulled.ok, JSON.stringify(pulled));
    assert.deepEqual([pulled.events.length, pulled.more], [25, true]);
  });
});

test("GitHub notifications return an empty successful poll when the account answers 304", async t => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const { connection_id } = withConnectorConnections(home.directory, store =>
      store.createToken({ serviceId: "github", displayName: "Work", token: FIXTURE }));
    const modified = "Sun, 01 Nov 2026 12:00:00 GMT";
    const validators: (string | undefined)[] = [];
    oauthNetwork(t, (url, init) => {
      if (new URL(url).pathname === "/user") return accountResponse("github", url);
      validators.push(headerOf(init.headers, "if-modified-since"));
      if (validators.length > 1) return new Response(null, { status: 304 });
      const response = accountResponse("github", url);
      response.headers.set("last-modified", modified);
      return response;
    });
    const source = (await registry.bind("github", "source", binding({ connection_id }))).connector_driver;
    const poll = (cursor: unknown) => source.poll({ cursor }, accountControl(home.directory, registry, "github", connection_id));
    const first = await poll(null);
    assert.ok(first.ok && first.events.length > 0);
    assert.ok(first.cursor_after && typeof first.cursor_after === "object");
    const second = await poll({ ...first.cursor_after, next_poll_at: new Date(0).toISOString() });
    assert.deepEqual(validators, [undefined, modified]);
    assert.ok(second.ok);
    assert.deepEqual(second.events, []);
  });
});

test("Cloudflare and Hugging Face sources read with both OAuth and token connections", async t => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const origin = "http://127.0.0.1:19404";
    const sent = oauthNetwork(t, (url, init) => {
      if (url.endsWith("/token")) return Response.json({ access_token: "fixture-access" });
      if (url === "https://dash.cloudflare.com/oauth2/userinfo") return Response.json({ sub: "cf-user", email: "ada@example.test" });
      if (url === "https://huggingface.co/oauth/userinfo") return Response.json({ sub: "hf-user", preferred_username: "ada" });
      assert.equal(headerOf(init.headers, "authorization"), "Bearer fixture-access");
      if (url === "https://api.cloudflare.com/client/v4/zones?per_page=20") return Response.json({ success: true, result: [{ id: "zone", name: "example.org", status: "active" }] });
      if (url === "https://huggingface.co/api/whoami-v2") return Response.json({ name: "ada" });
      if (url === "https://huggingface.co/api/models?author=ada&limit=20") return Response.json([{ id: "ada/demo" }]);
      throw new Error("unexpected request " + url);
    });
    for (const serviceId of ["cloudflare", "huggingface"]) {
      const started = await startApiOAuth(home.directory, { serviceId, displayName: "Work", clientId: "app", clientSecret: "fixture-secret", origin,
        ...(serviceId === "cloudflare" && { settings: { api_scopes: "zone.read", client_auth: "basic" } }) });
      await completeApiOAuth(home.directory, { state: new URL(started.authorization_url).searchParams.get("state")!, code: "fixture-code", origin });
      const pasted = withConnectorConnections(home.directory, store => store.createToken({ serviceId, displayName: "Personal", token: "fixture-access" }));
      for (const connection_id of [started.connection_id, pasted.connection_id]) {
        const source = (await registry.bind(serviceId, "source", binding({ connection_id }))).connector_driver;
        const control = () => accountControl(home.directory, registry, serviceId, connection_id);
        assert.ok((await source.health(control())).ok);
        sent.length = 0;
        const result = await source.poll({ cursor: null }, control());
        assert.ok(result.ok && result.events.length === 1);
        assert.deepEqual(sent.map(url => new URL(url).pathname), serviceId === "cloudflare" ? ["/client/v4/zones"] : ["/api/whoami-v2", "/api/models"]);
      }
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
    // Creating the accounts confirms the addresses each Home has registered for the service.
    await Promise.all([homeIntegrationRegistry(first.directory), homeIntegrationRegistry(second.directory)]);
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

test("P1-82 non-source catalog services report live capabilities without false unfulfilled rows", async () => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const directory = connectorDirectory(registry);
    for (const id of ["feishu", "lark", "figma", "loom", "adobe", "linkedin"]) {
      const card = directory.find(entry => entry.connector_id === id);
      assert.ok(card, id);
      assert.equal(card.capabilities.some(cap => cap.fulfillment !== "live"), false, `${id} has non-live capability: ${JSON.stringify(card.capabilities)}`);
      assert.ok(card.capabilities.length >= 1, id);
      if (id === "feishu" || id === "lark") {
        assert.doesNotMatch(card.capabilities[0]!.label, /Feed/u, id);
      }
      if (id === "adobe" || id === "linkedin") {
        assert.equal(card.capabilities.length, 1, `${id} should not duplicate check-current-account`);
      }
    }
  });
});

test("P1-83 in_app guide hints surface via oauth.note/cli.note and zero dead guide note keys remain", async () => {
  await withIntegrationHome(async home => {
    const registry = await homeIntegrationRegistry(home.directory);
    const directory = connectorDirectory(registry);
    for (const [id, expected] of [
      ["github", /Device Flow/u],
      ["gmail", /Google Cloud/u],
      ["notion", /Public connection/u],
    ] as const) {
      const oauth = directory.find(entry => entry.connector_id === id)?.method_options?.find(m => m.kind === "oauth");
      assert.ok(oauth?.oauth?.note && expected.test(oauth.oauth.note), `${id} oauth.note missing hint: ${oauth?.oauth?.note}`);
    }
    const feishuCli = directory.find(entry => entry.connector_id === "feishu")?.method_options?.find(m => m.kind === "cli");
    assert.ok(feishuCli?.cli?.note && /lark-cli config init/u.test(feishuCli.cli.note) && /CLI/u.test(feishuCli.cli.note) && feishuCli.cli.note.length > 60, `feishu cli.note missing merged hint: ${feishuCli?.cli?.note}`);
    for (const service of registry.connectionServices()) {
      for (const guide of service.declaration.guides ?? []) {
        if (guide.support === "in_app") {
          assert.equal(guide.note, undefined, `${service.declaration.service_id} ${guide.kind} should not keep swallowed guide.note`);
        }
      }
    }
  });
});
