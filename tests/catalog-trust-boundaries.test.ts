import { connectorControl } from "./fixtures/connector-control.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import test from "node:test";
import { checkCandidateKey } from "../apps/local-host/dist/connectors/access.js";
import { connectionTenantOrigin } from "../apps/local-host/dist/connectors/oauth.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { DEMO_PROJECT_ID, homeIntegrationRegistry, resolveApiConnection, sourceAccountClientFor, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { catalogWhoami, createCatalogProvider } from "@molis-ai/molis-work-integration-catalog";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { bindLocalFeedSourceAccount } from "./fixtures/feed-library.js";
import { withIntegrationHome } from "./fixtures/integration-home.js";

const AT = "2026-08-30T10:00:00.000Z";
const FIXTURE = "dummy-fixture-token+/=?";
const json = (value: unknown, init?: ResponseInit) => new Response(JSON.stringify(value), init);
/** The service's provider over the credential its saved connection resolves to. */
const connected = (home: string, connectorId: string, connection: string, ports: Pick<Parameters<typeof createCatalogProvider>[0], "fetchImpl" | "now">) => createCatalogProvider({ connectorId, ...ports,
  resolveToken: async (forceRefresh, control) => (await resolveApiConnection(home, connection, control, connectorId, forceRefresh)).token });
const cloudAccount = (site: string) => ({ token: "host-account", authExtras: { site, instance: site } });
const tokenFor = (service: string, origin: string) => service === "salesforce" ? `${origin}|${FIXTURE}` : `${origin}|person@example.com|${FIXTURE}`;

test("W2-18-CATALOG-01 + W2-18-CATALOG-02: Host-managed token connections reject non-Cloud destinations before health, whoami or sync can dispatch", async t => {
  const sent = oauthNetwork(t, () => { throw new Error("invalid site reached the network"); });
  await withIntegrationHome(async home => {
    for (const service of ["jira", "confluence", "salesforce"]) {
      const suffix = service === "salesforce" ? "my.salesforce.com" : "atlassian.net";
      for (const origin of ["http://127.0.0.1", "http://cloud." + suffix, "https://localhost", "https://10.0.0.1", "https://[::1]",
        `https://cloud.${suffix}.evil.example`, `https://cloud.${suffix}@evil.example`, `https://evil.example@cloud.${suffix}`,
        `https://cloud.${suffix}:443`, `https://cloud.${suffix}/api`, `https://cloud.${suffix}?token=${FIXTURE}`, `https://cloud.${suffix}#x`,
        `https://cloud.${suffix}\\@evil.example`, `https://cloud.${suffix}.`, `https://-cloud.${suffix}`]) {
        let dispatched = 0;
        await assert.rejects(checkCandidateKey(home.directory, { serviceId: service, token: tokenFor(service, origin) }),
          error => error instanceof Error && "code" in error && error.code === "connector.connection.invalid"
            && !JSON.stringify([error.message, "details" in error ? error.details : undefined]).includes(FIXTURE), `${service}: ${origin}`);
        assert.deepEqual(sent, []);
        // The worker also refuses a malformed site, even if a handle describes one.
        const fetchImpl = async () => { dispatched++; return json({ displayName: "Should not dispatch", preferred_username: "fixture" }); };
        const account = { connectorId: service, ...cloudAccount(origin), fetchImpl };
        const port = createCatalogProvider(account);
        assert.equal((await port.health(connectorControl())).ok, false, `${service}: ${origin}`);
        const sync = await port.sync({ cursor: {} }, connectorControl()); assert.equal(sync.ok, false, `${service}: ${origin}`);
        const whoami = await catalogWhoami(account); assert.equal(whoami.ok, false);
        assert.equal(dispatched, 0, `${service}: rejected destination must receive neither a request nor its credential`);
      }
    }
  });
});

test("W2-18-CATALOG-02: the saved connection sends its credential only to the pinned Cloud site", async t => {
  await withIntegrationHome(async ({ directory }) => {
    const registry = await homeIntegrationRegistry(directory);
    const sites = { jira: "fixture.atlassian.net", confluence: "fixture.atlassian.net", salesforce: "fixture--dev.sandbox.my.salesforce.com" };
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${sites.jira}`,
      "-addext", `subjectAltName=DNS:${sites.jira},DNS:${sites.salesforce}`, "-keyout", "key.pem", "-out", "cert.pem"], { cwd: directory, stdio: "ignore" });
    const cert = readFileSync(join(directory, "cert.pem"));
    const seen: Array<{ host?: string; authorization?: string }> = [];
    const server = createServer({ key: readFileSync(join(directory, "key.pem")), cert }, (request, response) => {
      seen.push({ host: request.headers.host?.split(":")[0], authorization: request.headers.authorization });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ displayName: "Fixture", preferred_username: "fixture" }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
    const address = server.address(); assert.ok(address && typeof address !== "string");
    for (const [service, host] of Object.entries(sites)) {
      const token = tokenFor(service, host);
      const origin = connectionTenantOrigin(service, { token }, directory);
      assert.equal(origin, `https://${host}`);
      const connection = withConnectorConnections(directory, store => {
        const row = store.createToken({ serviceId: service, displayName: "Fixture", token });
        store.assertTarget(row.connection_id, service, origin);
        return row;
      });
      const control = connectorControl();
      const account = sourceAccountClientFor(directory, registry, service, connection.connection_id, control, { requests: {
        lookup: (_name, done) => done(null, [{ address: "127.0.0.1", family: 4 }]),
        allowAddress: ip => ip === "127.0.0.1", testServer: { port: address.port, ca: cert },
      } });
      const bound = await registry.bind(service, "source", { source_id: service, connection_id: connection.connection_id, credential_ref: null, config: {} });
      const received: unknown[] = [];
      const health = await bound.connector_driver.health({ ...control, account: {
        async describe() {
          const description = await account.describe();
          received.push(description);
          return description;
        },
        async request(input) {
          const response = await account.request(input);
          received.push(response);
          return response;
        },
      } });
      assert.equal(health.ok, true, service);
      const authorization = service === "salesforce" ? `Bearer ${FIXTURE}` : "Basic " + Buffer.from(`person@example.com:${FIXTURE}`).toString("base64");
      assert.deepEqual(seen.splice(0), [{ host, authorization }]);
      const visible = JSON.stringify(received);
      assert.ok(visible.includes(origin) && visible.includes("Fixture"), "the worker received the site and the account response");
      for (const value of [FIXTURE, encodeURIComponent(FIXTURE), authorization.split(" ")[1]!]) {
        assert.equal(visible.includes(value), false, "the worker cannot read the credential attached by the Host");
      }
    }
  });
});

test("W2-18-CATALOG-02: valid Cloud sites and the Host's current Atlassian OAuth base remain usable", async () => {
  for (const service of ["jira", "confluence", "salesforce"]) {
    const origin = service === "salesforce" ? "https://fixture--dev.sandbox.my.salesforce.com" : "https://fixture.atlassian.net";
    for (const supplied of [origin, origin.slice(8), origin + "/"]) {
      const urls: string[] = [];
      const result = await createCatalogProvider({ connectorId: service, ...cloudAccount(supplied), now: () => new Date(AT), fetchImpl: async (url, init) => {
        urls.push(url); assert.equal(new URL(url).origin, origin); assert.equal(init?.redirect, "error");
        return json(url.includes("userinfo") ? { preferred_username: "fixture" } : url.includes("myself") || url.includes("user/current") ? { displayName: "Fixture" }
          : service === "jira" ? { issues: [{ id: "one", key: "F-1", fields: { summary: "Literal issue", updated: AT } }] }
            : service === "confluence" ? { results: [{ id: "one", title: "Literal page", _links: { webui: "/one" } }] }
              : { records: [{ Id: "one", Subject: "Literal task", LastModifiedDate: AT }] });
      } }).sync({ cursor: {} }, connectorControl());
      assert.equal(result.ok, true, `${service}: ${supplied}`); if (result.ok) assert.equal(result.items.length, 1);
      assert.equal(urls.length, 2);
    }
  }
  const cloudId = "11111111-2222-3333-4444-555555555555";
  for (const service of ["jira", "confluence"]) {
    const base = `https://api.atlassian.com/ex/${service}/${cloudId}`, urls: string[] = [];
    const result = await createCatalogProvider({ connectorId: service, token: FIXTURE,
      authExtras: { auth_method: "oauth", site_url: "https://fixture.atlassian.net", cloud_id: cloudId, base },
      fetchImpl: async url => { urls.push(url); return json(url.includes("myself") || url.includes("user/current") ? { displayName: "Fixture" } : { issues: [], results: [] }); },
    }).sync({ cursor: {} }, connectorControl());
    assert.equal(result.ok, true); assert.equal(urls.every(url => url.startsWith(base + "/")), true);
    for (const invalidBase of ["https://evil.example/ex/" + service + "/" + cloudId, base + "/extra", base.replace(service, service === "jira" ? "confluence" : "jira")]) {
      let dispatched = 0;
      const invalid = await createCatalogProvider({ connectorId: service, token: FIXTURE,
        authExtras: { auth_method: "oauth", site_url: "https://fixture.atlassian.net", cloud_id: cloudId, base: invalidBase },
        fetchImpl: async () => { dispatched++; return json({ displayName: "Fixture" }); },
      }).sync({ cursor: {} }, connectorControl());
      assert.equal(invalid.ok, false); assert.equal(dispatched, 0);
    }
  }
});

test("W2-18-CATALOG-ERROR-01: every business-error family produces a closed failure through Connector, Listener, Signals, Feed and journal", async () => {
  await withIntegrationHome(async home => {
    const encoded = Buffer.from(`person@example.com:${FIXTURE}`).toString("base64"), uri = encodeURIComponent(FIXTURE), quoted = JSON.stringify({ access_token: FIXTURE });
    const echo = `${FIXTURE}|${encoded}|${uri}|${quoted}`;
    const failures: Array<{ service: string; token: string; body: unknown; auth?: boolean }> = [
      { service: "slack", token: FIXTURE, body: { ok: false, error: echo } },
      { service: "slack", token: FIXTURE, auth: true, body: { ok: false, error: "invalid_auth", message: echo } },
      { service: "slack", token: FIXTURE, body: { errcode: 50000, errmsg: echo } },
      { service: "slack", token: FIXTURE, body: { code: 999999, msg: echo } },
      { service: "cloudflare", token: FIXTURE, body: { success: false, errors: [{ message: echo }] } },
      { service: "monday", token: FIXTURE, body: { errors: [{ message: echo }], data: null } },
    ];
    for (const [index, fixture] of failures.entries()) {
      const connection = withConnectorConnections(home.directory, store => store.createToken({ serviceId: fixture.service, displayName: "Fixture", token: fixture.token }));
      const port = connected(home.directory, fixture.service, connection.connection_id, { now: () => new Date(AT), fetchImpl: async () => json(fixture.body) });
      const chain = home.chain(port), source = chain.feed.sources.upsert(accountSourceRecord("github", { source_id: `catalog-${index}`, kind: fixture.service,
        definition_id: fixture.service, sync_kind: "connector", name: fixture.service, status: "active" }));
      bindLocalFeedSourceAccount(home.directory, source, connection.connection_id);
      const before = source.cursor;
      let publicFailure: unknown;
      await assert.rejects(chain.sync.sync(source.source_id, { idempotencyKey: `catalog-closed-${index}` }), error => {
        publicFailure = error;
        return error instanceof Error && (error as { code?: string }).code === "feed.connector_failed";
      });
      const durable = chain.feed.sources.get(DEMO_PROJECT_ID, source.source_id), snapshot = chain.feed.snapshot(DEMO_PROJECT_ID);
      assert.deepEqual(durable.cursor, before); assert.equal(durable.last_error_code, fixture.auth ? "connector.needs_auth" : "connector.provider");
      assert.equal(snapshot.feed_items.some(item => item.source_id === source.source_id), false);
      assert.ok(snapshot.runs.some(run => run.source_id === source.source_id && run.outcome === "failed"));
      assert.equal(snapshot.attention_entries.some(entry => entry.subject_type === "source_fault" && entry.subject_id === source.source_id), fixture.auth === true);
      const error = publicFailure as { message: string; details?: unknown };
      const publicViews = JSON.stringify([error.message, error.details, await port.health(connectorControl()), await catalogWhoami({ connectorId: fixture.service, token: fixture.token, fetchImpl: async () => json(fixture.body) }), snapshot, withConnectorConnections(home.directory, store => store.list())]);
      // Read every stored cell in this temporary project, including receipt/checkpoint error text, rather than assuming its table name.
      const tables = home.store().db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
      const stored = tables.map(({ name }) => home.store().db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all());
      for (const value of [FIXTURE, encoded, uri, quoted]) {
        assert.equal(publicViews.includes(value), false, `${fixture.service}: public failure must not echo credentials`);
        assert.equal(JSON.stringify(stored).includes(value), false, `${fixture.service}: no persisted failure may echo credentials`);
      }
    }
    // Non-feed services that exchange app secrets on Host still keep closed whoami failures with zero credential echo.
    for (const fixture of [
      { service: "wechat", token: `fixture-corp:${FIXTURE}`, body: { errcode: 50000, errmsg: echo } },
      { service: "lark", token: `fixture-app:${FIXTURE}`, body: { code: 999999, msg: echo } },
    ]) {
      const whoami = await catalogWhoami({ connectorId: fixture.service, token: fixture.token, fetchImpl: async () => json(fixture.body) });
      assert.equal(whoami.ok, false, fixture.service);
      if (!whoami.ok) assert.equal(whoami.failure, "provider", fixture.service);
      for (const value of [FIXTURE, encoded, uri, quoted]) {
        assert.equal(JSON.stringify(whoami).includes(value), false, `${fixture.service}: whoami failure must not echo credentials`);
      }
    }
  });
});

test("W2-18-CATALOG-ERROR-01: known authentication codes and HTTP 429 keep actionable classification without remote error text", async () => {
  for (const body of [{ ok: false, error: "invalid_auth" }, { errcode: 40014, errmsg: FIXTURE }, { code: 99991663, msg: FIXTURE }]) {
    const result = await createCatalogProvider({ connectorId: "slack", token: FIXTURE, fetchImpl: async () => json(body) }).sync({ cursor: {} }, connectorControl());
    assert.equal(result.ok, false); if (!result.ok) assert.equal(result.failure, "needs_auth");
    assert.equal(JSON.stringify(result).includes(FIXTURE), false);
  }
  const result = await createCatalogProvider({ connectorId: "slack", token: FIXTURE, now: () => new Date(AT),
    fetchImpl: async () => json({ message: FIXTURE }, { status: 429, headers: { "retry-after": "120" } }),
  }).sync({ cursor: {} }, connectorControl());
  assert.equal(result.ok, false); if (!result.ok) { assert.equal(result.failure, "rate_limited"); assert.equal(result.retryAfterAt, "2026-08-30T10:02:00.000Z"); }
  assert.equal(JSON.stringify(result).includes(FIXTURE), false);
});
