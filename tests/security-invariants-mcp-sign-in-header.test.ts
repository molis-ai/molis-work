import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { validMcpSignInHeader } from "@molis-ai/molis-work-contracts/platform/mcp-connection";
import type { McpSession } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { createAgentConnectorPorts, withConnectorConnections, withConnectorProtocols } from "@molis-ai/molis-work-service-connectors";
import { createConnectorMcpHost, createMcpConnectionPool, guardConnectorMcpFetch, type McpConfiguration, resolveMcpConnectionToken } from "@molis-ai/molis-work-service-connectors/testing";
import { prepareMemoryHome } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { fixtureIntegrations } from "./fixtures/integration-plugins.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const origin = "http://localhost:19357";
const HEADER = "X-Venue-Key", VALUE = "Venue raw-value-1";

/** A venue service that signs in by its own header. `quiet` names a method it takes and never answers. */
async function venue(options: { header?: string; quiet?: string; registeredAppsOnly?: boolean; heard?(method: string): void } = {}) {
  const seen: { method: string; venue?: string; authorization?: string }[] = [];
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    if (options.registeredAppsOnly && request.url?.startsWith("/.well-known/oauth-authorization-server")) {
      const at = `http://${request.headers.host}`;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ issuer: at, authorization_endpoint: at + "/authorize", token_endpoint: at + "/token", response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] }));
      return;
    }
    if (options.registeredAppsOnly && request.url === "/token") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ access_token: "fixture-access", token_type: "Bearer", expires_in: 3600 }));
      return;
    }
    if (request.url !== "/mcp") { response.writeHead(404).end(); return; }
    if (request.method !== "POST") { response.writeHead(405).end(); return; }
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const message = JSON.parse(Buffer.concat(parts).toString()) as { id?: number; method: string; params: { protocolVersion: string } };
    const value = request.headers["x-venue-key"];
    seen.push({ method: message.method, ...(typeof value === "string" ? { venue: value } : {}), ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}) });
    options.heard?.(message.method);
    if (options.header !== undefined && value !== options.header && !(options.registeredAppsOnly && request.headers.authorization === "Bearer fixture-access")) { response.writeHead(401).end(); return; }
    if (message.method === options.quiet) return;
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    const result = message.method === "initialize" ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "venue", version: "1" } }
      : message.method === "tools/list" ? { tools: [{ name: "free_dates", inputSchema: { type: "object", properties: {} } }] }
      : { content: [{ type: "text", text: "Saturday" }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { endpoint: `http://127.0.0.1:${address.port}/mcp`, seen,
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

async function withVenue(options: Parameters<typeof venue>[0], run: (home: string, remote: Awaited<ReturnType<typeof venue>>, host: ReturnType<typeof createConnectorMcpHost>) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "molis-mcp-choices-"));
  prepareMemoryHome(home);
  await fixtureIntegrations(() => assert.fail("MCP uses no source provider"), undefined, await homeIntegrationRegistry(home));
  const remote = await venue(options), host = createConnectorMcpHost();
  try { await run(home, remote, host); }
  finally { await host.closeMcpConnections(home); await remote.close(); rmSync(home, { recursive: true, force: true }); }
}
const typed = (endpoint: string) => ({ serviceId: "mcp-bearer", displayName: "Venue", endpoint, origin });

test("S-mcp-sign-in-header: a typed sign-in header goes out as written, on the handshake and every call, and never as a bearer token", () =>
  withVenue({ header: VALUE }, async (home, remote, host) => {
    const { connectionId } = await host.startMcpConnection(home, { ...typed(remote.endpoint), signInHeader: HEADER, token: VALUE });
    const answer = await host.callMcpConnectionTool(home, connectionId, "free_dates", {});
    assert.deepEqual(answer.content, [{ type: "text", text: "Saturday" }]);
    assert.ok(remote.seen.some(row => row.method === "tools/call"));
    assert.ok(remote.seen.every(row => row.venue === VALUE && row.authorization === undefined));
    const saved = withConnectorProtocols(home, store => store.get<McpConfiguration>(connectionId));
    assert.equal(JSON.stringify(saved).includes(VALUE), false, "the configuration keeps the header's name; its value is in the secret store");
  }));

test("124-2: a refused header is named, and nothing is saved", () =>
  withVenue({ header: "another value" }, async (home, remote, host) => {
    await assert.rejects(host.startMcpConnection(home, { ...typed(remote.endpoint), signInHeader: HEADER, token: VALUE }),
      { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.header-refused", text_args: { header: HEADER, status: 401 } });
    assert.deepEqual(withConnectorConnections(home, store => store.list("mcp-bearer")), []);
  }));

test("S-mcp-sign-in-header: a header the transport owns cannot carry a sign-in", async () => {
  for (const name of ["X-Api-Key", "Authorization", "x-venue-key"]) assert.equal(validMcpSignInHeader(name), true, name);
  for (const name of ["", "Host", "Cookie", "Content-Length", "Mcp-Session-Id", "Proxy-Authorization", "Connection", "Last-Event-ID", "X Key", "X-Key\r\nHost"]) {
    assert.equal(validMcpSignInHeader(name), false, JSON.stringify(name));
  }
  await withVenue({}, async (home, remote, host) => {
    await assert.rejects(host.startMcpConnection(home, { ...typed(remote.endpoint), signInHeader: "Host", token: VALUE }), { text_key: "workbench.connectors.error.header-name" });
    await assert.rejects(host.startMcpConnection(home, { ...typed(remote.endpoint), signInHeader: HEADER }), { text_key: "workbench.connectors.error.header-value" });
    assert.deepEqual(remote.seen, [], "neither reaches the server");
  });
});

test("S-mcp-sign-in-header: the sign-in header stays behind when a redirect leaves the origin", async t => {
  const seen: [string, string | undefined][] = [];
  oauthNetwork(t, (url, { headers }) => {
    seen.push([url, Object.entries(headers).find(([name]) => name.toLowerCase() === "x-venue-key")?.[1]]);
    return url === "https://venue.example/mcp" ? new Response(null, { status: 302, headers: { location: "https://elsewhere.example/mcp" } })
      : new Response("{}", { headers: { "content-type": "application/json" } });
  });
  const config = { serviceId: "mcp-bearer", endpoint: "https://venue.example/mcp", mode: "bearer", signInHeader: HEADER } as McpConfiguration;
  const send = guardConnectorMcpFetch(config, { server: { endpoint: config.endpoint }, check() {}, commit() {} }, () => {}, (control => () => control)({}), false);
  assert.equal((await send(config.endpoint, { headers: { [HEADER]: VALUE } })).status, 200);
  assert.deepEqual(seen, [["https://venue.example/mcp", VALUE], ["https://elsewhere.example/mcp", undefined]]);
});

test("124-2: an address that lets everyone in connects without choosing how to sign in", () =>
  withVenue({}, async (home, remote, host) => {
    const { connectionId } = await host.startMcpConnection(home, typed(remote.endpoint));
    assert.equal(withConnectorProtocols(home, store => store.get<McpConfiguration>(connectionId))?.mode, "none");
    assert.deepEqual((await host.callMcpConnectionTool(home, connectionId, "free_dates", {})).content, [{ type: "text", text: "Saturday" }]);
  }));

test("124-2: an address that asks for a sign-in and offers no page says so, and nothing is saved", () =>
  withVenue({ header: VALUE }, async (home, remote, host) => {
    await assert.rejects(host.startMcpConnection(home, typed(remote.endpoint)), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.sign-in-needed" });
    assert.deepEqual(withConnectorConnections(home, store => store.list("mcp-bearer")), []);
  }));

test("124-2: an address whose sign-in page takes registered apps only asks for the app, not for a header", () =>
  withVenue({ header: VALUE, registeredAppsOnly: true }, async (home, remote, host) => {
    await assert.rejects(host.startMcpConnection(home, typed(remote.endpoint)), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.client-needed" });
    assert.deepEqual(withConnectorConnections(home, store => store.list("mcp-bearer")), []);
  }));

test("124-2: a connection made with a registered app signs in again with that app, without asking for it again", () =>
  withVenue({ header: VALUE, registeredAppsOnly: true }, async (home, remote, host) => {
    const input = { ...typed(remote.endpoint), authentication: "oauth" as const };
    const signIn = async (more: object) => {
      const page = new URL((await host.startMcpConnection(home, { ...input, ...more }) as { authorizationUrl: string }).authorizationUrl);
      return { app: page.searchParams.get("client_id"), done: await host.completeMcpAuthorization(home, { state: page.searchParams.get("state")!, code: "fixture-code", origin }) };
    };
    const first = await signIn({ clientId: "venue-app" });
    assert.equal(first.app, "venue-app");
    const { connectionId } = first.done, revision = () => withConnectorConnections(home, store => store.require(connectionId), "required").updated_at;
    const again = await signIn({ connectionId, expectedRevision: revision() });
    assert.deepEqual([again.app, again.done.connectionId], ["venue-app", connectionId]);
    assert.deepEqual((await host.callMcpConnectionTool(home, connectionId, "free_dates", {})).content, [{ type: "text", text: "Saturday" }]);
  }));

test("S-mcp-session-pool: a withdrawal that lands while the connection is still being opened stops the handshake at its next request", async () => {
  const options: { heard?(method: string): void } = {};
  await withVenue(options, async (home, remote, host) => {
    const { connectionId } = await host.startMcpConnection(home, { ...typed(remote.endpoint), authentication: "none" });
    remote.seen.length = 0;
    options.heard = method => {
      if (method === "initialize") void host.withdrawMcpSessions(home, () => true, new ActionError("actions.forbidden", "Withdrawn", { text_key: "common.error.unavailable" }));
    };
    await assert.rejects(host.callMcpConnectionTool(home, connectionId, "free_dates", {}), { code: "actions.forbidden" });
    assert.deepEqual(remote.seen.map(row => row.method), ["initialize"], "nothing is sent after the withdrawal");
  });
});

for (const quiet of ["initialize", "tools/list"]) test(`124-2 HP-15: a server that takes the connection and never answers ${quiet} fails after the chosen wait`, () =>
  withVenue({ quiet }, async (home, remote, host) => {
    await assert.rejects(host.startMcpConnection(home, { ...typed(remote.endpoint), authentication: "none", waits: { connect_timeout_ms: 1_000, idle_timeout_ms: 60_000 } }),
      { code: "connector.mcp.provider", text_key: "workbench.connectors.error.mcp-no-answer", text_args: { seconds: 1 } });
    assert.deepEqual(withConnectorConnections(home, store => store.list("mcp-bearer")), []);
  }));

test("124-2 HP-15: a saved connection that stops saying what it offers ends the check, and the next one is not held up", async () => {
  const options: { quiet?: string } = {};
  await withVenue(options, async (home, remote, host) => {
    const { connectionId } = await host.startMcpConnection(home, { ...typed(remote.endpoint), authentication: "none", waits: { connect_timeout_ms: 1_000, idle_timeout_ms: 60_000 } });
    options.quiet = "tools/list";
    await assert.rejects(host.inspectMcpConnection(home, connectionId), { text_key: "workbench.connectors.error.mcp-no-answer" });
    delete options.quiet;
    assert.equal((await host.inspectMcpConnection(home, connectionId)).tools.length, 1);
  });
});

test("124-2 HP-15: a call that hears nothing for the chosen time ends with its result unknown, never sent again", () =>
  withVenue({ quiet: "tools/call" }, async (home, remote, host) => {
    const { connectionId } = await host.startMcpConnection(home, { ...typed(remote.endpoint), authentication: "none", waits: { connect_timeout_ms: 5_000, idle_timeout_ms: 1_000 } });
    await assert.rejects(host.callMcpConnectionTool(home, connectionId, "free_dates", {}), { code: "actions.outcome_unknown" });
    assert.equal(remote.seen.filter(row => row.method === "tools/call").length, 1);
  }));

test("124-2: a quiet connection is let go after its own idle time", async () => {
  const waited: number[] = [], session: McpSession = { offers: { tools: true, resources: false, announces_tools: false }, request: async () => ({}), hearing: () => undefined, close: async () => {} };
  const pool = createMcpConnectionPool({ idleRelease: (_release, idleMs) => { waited.push(idleMs); return () => {}; } });
  const use = (id: string, idleMs?: number) => pool.use({ home: tmpdir(), id, project: null, subject: "person", fingerprint: id, ...(idleMs ? { idleMs } : {}) }, () => ({}),
    async () => ({ session }), async () => {}, () => true, () => false);
  await use("chosen", 60_000);
  await use("unset");
  assert.deepEqual(waited, [60_000, 300_000]);
  await pool.closeHome(tmpdir());
});

test("S-mcp-sign-in-header: a project MCP server signs in with the header of the account it uses, and keeps both waits", () =>
  withVenue({ header: VALUE }, async (home, remote, host) => {
    const { connectionId } = await host.startMcpConnection(home, { ...typed(remote.endpoint), signInHeader: HEADER, token: VALUE });
    remote.seen.length = 0;
    const ports = createAgentConnectorPorts(home, resolveMcpConnectionToken), permissions = testPermissionService(), owner = { project_id: "a", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
    const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, app: { appId: "io.molis.mcp-choices-test", appVersion: "1.0.0" },
      reviewQueue: new AgentReviewQueue({ permissions }), storageRoot: join(home, "runtime"), modelConfiguration: async () => null,
      resolveMcpConnection: ports.resolveMcpConnection, subscribeMcpConnections: ports.subscribeMcpConnections, resolveCredential: ref => ports.resolveMcpCredential(ref) });
    try {
      const library = adapter.mcpLibrary!, input = { expected_version: 0, label: "Venue", transport: "http" as const, enabled: true, endpoint: remote.endpoint };
      const saved = await library.save(owner, { ...input, connect_timeout_ms: 5_000, idle_timeout_ms: 60_000, auth: { kind: "connection", connection_id: connectionId } });
      assert.deepEqual([saved.connect_timeout_ms, saved.idle_timeout_ms], [5_000, 60_000]);
      await library.control(owner, saved.id, "connect");
      assert.equal((await library.list(owner))[0]?.health, "connected");
      assert.ok(remote.seen.length && remote.seen.every(row => row.venue === VALUE && row.authorization === undefined));
      assert.equal(JSON.stringify(await library.list(owner)).includes(VALUE), false);
    } finally { await adapter.close(); }
  }));
