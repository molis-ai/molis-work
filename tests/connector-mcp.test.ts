import { mcpToolEffect } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  captureMcpOperationSource, CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, connectorAuthorizationStatus, connectorDirectory,
  connectorManagementActions, connectorMcpCapabilityId, connectorMcpResourceCapabilityId, type ConnectorMcpTool, connectorSetupAction,
  createAgentConnectorPorts, createConnectorMcpDirectory, HomeServices, isMcpToolCapability, OUTBOUND_MCP_HOME_TABLES, readConnectorMcpSeen,
  withConnectorConnections, withConnectorObservations, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import {
  callMcpConnectionTool as callOnDefaultHost, connectLocalMcp, connectorProtocolSecrets, connectorSetupExecuteAction, createConnectorMcpHost,
  createMcpConnectionPool, finishConnectorAuthorization, MCP_LISTING_MAX_AGE_MS, MCP_MESSAGE_MAX_CHARS, MCP_PERSON_SUBJECT,
  type McpConfiguration, type McpConnectionBinding, mcpConnectionIdentity, mcpDeclarationFingerprint, type McpServerConfiguration, mcpSessionOwner,
  type McpSessionView, resolveMcpConnectionToken, type StdioMcpLaunch, stdioMcpLaunch, withdrawMcpSessions,
} from "@molis-ai/molis-work-service-connectors/testing";
import { prepareMemoryHome } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { fixtureIntegrations, startFixture, startService } from "./fixtures/integration-plugins.js";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema, CallToolRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema, McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { McpSession } from "@molis-ai/molis-work-contracts/services/mcp-client";
import { mcpToolPermission } from "../horizontal/agent-host/dist/review-decisions.js";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { createPrologueNodeAdapter, AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, actionReachesAudience, bindActionClient, isIrreversible, type ActionDefinition, type ActionExecutionContext, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type CallPrincipal, type PermissionRevokedEvent, type PermissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { formatMcpToolError } from "@molis-ai/molis-work-app-mcp";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { captureHostLog, type HostLogEntry } from "@molis-ai/molis-work-host-base/testing";
import { catalogIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { withHomeDatabase, withHomeTransaction } from "@molis-ai/molis-work-storage";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { createDesktopWebCore } from "@molis-ai/molis-work-app-desktop";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { KIT_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/kit";
import { authorizeMcpActions } from "../apps/local-host/dist/mcp-action-client.js";
import { allowClientActions } from "./fixtures/mcp-client-grants.js";
import { MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ensurePreinstalled, openHomePluginStore, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";

/** A space of this Home for an outside client to work from: its switch is per space, so a Home-wide tool is called from one (batch 113 P3a). */
type McpStartResult = Awaited<ReturnType<ReturnType<typeof createConnectorMcpHost>["startMcpConnection"]>>;
type McpConnectedResult = Extract<McpStartResult, { tools: unknown }>;
function asConnected(result: McpStartResult): McpConnectedResult {
  assert.ok("tools" in result, "expected immediate MCP connection rather than OAuth redirect");
  return result;
}
async function clientSpace(host: MolisWorkLocalHost, homeDirectory: string) {
  const { withCatalog } = host.ensureWebCatalog(homeDirectory, options => MolisWorkProjectCatalog.open(options));
  return withCatalog({ homeDirectory }, async catalog => {
    const project = await catalog.createProject({ display_name: "Client space", actor_id: "owner" });
    return molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  });
}
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";

import type { PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMcpMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { CATALOG_CONNECTORS } from "@molis-ai/molis-work-integration-catalog";
import { openTestHome } from "./fixtures/test-home.js";
import { connectorDefinition, connectorText } from "./fixtures/connector-text.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
async function home() {
  const temp = mkdtempSync(join(tmpdir(), "molis-mcp-test-"));
  prepareMemoryHome(temp);
  await fixtureIntegrations(() => assert.fail("MCP uses no source provider"), undefined, await homeIntegrationRegistry(temp));
  return temp;
}
async function waitFor(check: () => boolean) { const end = Date.now() + 5000; while (!check() && Date.now() < end) await delay(20); assert.equal(check(), true); }
const callbackOrigin = "http://localhost:19357";

// RAC2878: frozen T395 input, independently retained before the Host table was removed.
const ORIGINAL_MCP_SERVERS: Readonly<Record<string, Omit<McpServerConfiguration, "stdio"> & { stdio?: true }>> = {
  gmail: { endpoint: "https://gmailmcp.googleapis.com/mcp/v1", auth: "either", registration: "manual" },
  "google-drive": { endpoint: "https://drivemcp.googleapis.com/mcp/v1", auth: "either", registration: "manual" },
  "google-calendar": { endpoint: "https://calendarmcp.googleapis.com/mcp/v1", auth: "either", registration: "manual" },
  outlook: { endpoint: "https://agent365.svc.cloud.microsoft/agents/tenants/{tenantId}/servers/mcp_MailTools", auth: "either", registration: "manual", endpointPattern: /^https:\/\/agent365\.svc\.cloud\.microsoft\/agents\/tenants\/[0-9a-f-]{36}\/servers\/mcp_MailTools$/iu },
  onedrive: { endpoint: "https://agent365.svc.cloud.microsoft/agents/tenants/{tenantId}/servers/mcp_OneDriveRemoteServer", auth: "either", registration: "manual", endpointPattern: /^https:\/\/agent365\.svc\.cloud\.microsoft\/agents\/tenants\/[0-9a-f-]{36}\/servers\/mcp_OneDriveRemoteServer$/iu },
  sharepoint: { endpoint: "https://agent365.svc.cloud.microsoft/agents/tenants/{tenantId}/servers/mcp_SharePointRemoteServer", auth: "either", registration: "manual", endpointPattern: /^https:\/\/agent365\.svc\.cloud\.microsoft\/agents\/tenants\/[0-9a-f-]{36}\/servers\/mcp_SharePointRemoteServer$/iu },
  teams: { endpoint: "https://agent365.svc.cloud.microsoft/agents/tenants/{tenantId}/servers/mcp_TeamsServer", auth: "either", registration: "manual", endpointPattern: /^https:\/\/agent365\.svc\.cloud\.microsoft\/agents\/tenants\/[0-9a-f-]{36}\/servers\/mcp_TeamsServer$/iu },
  salesforce: { endpoint: "https://api.salesforce.com/platform/mcp/v1/{serverName}", auth: "either", registration: "manual", endpointPattern: /^https:\/\/api\.salesforce\.com\/platform\/mcp\/v1\/(?:sandbox\/)?[A-Za-z0-9_-]+$/u },
  canva: { endpoint: "https://mcp.canva.com/mcp", auth: "oauth", registration: "manual" },
  feishu: { endpoint: "https://open.feishu.cn/", stdio: true },
  lark: { endpoint: "https://open.larksuite.com/", stdio: true },
  notion: { endpoint: "https://mcp.notion.com/mcp", auth: "oauth" },
  github: { endpoint: "https://api.githubcopilot.com/mcp/", auth: "either", registration: "manual" },
  // Registration endpoint exists, but rejects non-partner clients (403).
  dropbox: { endpoint: "https://mcp.dropbox.com/mcp", auth: "oauth", registration: "manual" },
  box: { endpoint: "https://mcp.box.com", auth: "oauth", registration: "manual" },
  slack: { endpoint: "https://mcp.slack.com/mcp", auth: "oauth", registration: "manual" },
  gitlab: { endpoint: "https://gitlab.com/api/v4/mcp", auth: "oauth" },
  vercel: { endpoint: "https://mcp.vercel.com", auth: "oauth" },
  cloudflare: { endpoint: "https://mcp.cloudflare.com/mcp", auth: "either" },
  huggingface: { endpoint: "https://huggingface.co/mcp", auth: "either" },
  sentry: { endpoint: "https://mcp.sentry.dev/mcp", auth: "either", tokenScheme: "Sentry-Bearer" },
  supabase: { endpoint: "https://mcp.supabase.com/mcp?read_only=true", auth: "either" },
  linear: { endpoint: "https://mcp.linear.app/mcp/readonly", auth: "either" },
  asana: { endpoint: "https://mcp.asana.com/v2/mcp", auth: "oauth", registration: "manual" },
  clickup: { endpoint: "https://mcp.clickup.com/mcp", auth: "oauth" },
  monday: { endpoint: "https://mcp.monday.com/mcp", auth: "either" },
  airtable: { endpoint: "https://mcp.airtable.com/mcp", auth: "either" },
  figma: { endpoint: "http://127.0.0.1:3845/mcp", auth: "none", endpointPattern: /^(?:http:\/\/127\.0\.0\.1:3845\/mcp|https:\/\/mcp\.figma\.com\/mcp)$/u },
  jira: { endpoint: "https://mcp.atlassian.com/v2/mcp", auth: "oauth" },
  confluence: { endpoint: "https://mcp.atlassian.com/v2/mcp", auth: "oauth" },
  bitbucket: { endpoint: "https://mcp.atlassian.com/v2/mcp", auth: "oauth" },
  loom: { endpoint: "https://mcp.atlassian.com/v2/mcp", auth: "oauth" },
  stripe: { endpoint: "https://mcp.stripe.com", auth: "either" },
  intercom: { endpoint: "https://mcp.intercom.com/mcp", auth: "either" },
  hubspot: { endpoint: "https://mcp.hubspot.com", auth: "oauth", registration: "manual" },
  zoom: { endpoint: "https://zoom.us/mcp/meeting/streamable", auth: "oauth", registration: "manual" },
  x: { endpoint: "https://api.x.com/mcp", auth: "either", registration: "manual" },
};

type FixtureTool = { name: string; description?: string; inputSchema: { type: "object"; [key: string]: unknown }; outputSchema?: { type: "object"; [key: string]: unknown };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; idempotentHint?: boolean } };
async function fixture(options: { token?: string; tokenScheme?: "Sentry-Bearer"; oauth?: boolean; /** Only the retired transport: a stream on GET, and 405 for the POST every current client starts with. */ sse?: boolean; toolError?: boolean; fail?: boolean; slow?: boolean; publicOrigin?: string; beforeToken?(): void | Promise<void>;
  beforeList?(): void | Promise<void>; beforeInitialize?(): void | Promise<void>; tools?(): FixtureTool[];
  /** The server says it announces tool changes (`tools.listChanged`). */
  listChanged?: boolean;
  /** Streamable HTTP with sessions: an id on initialize, an event stream on GET, and 404 for a session it no longer has. */
  stateful?: boolean;
  /** Runs when a known session's event stream is asked for, before the server answers it. */
  beforeStream?(): void | Promise<void>;
  /** How a tool call is answered instead of its result: a JSON-RPC error from the server, or an HTTP 503 for the call's request. */
  callFailure?(): "jsonrpc" | 503 | undefined } = {}) {
  let enterCall!: () => void, releaseCall!: () => void;
  const called = new Promise<void>(resolve => { enterCall = resolve; });
  const release = new Promise<void>(resolve => { releaseCall = resolve; });
  let origin = "";
  let expectedToken = options.token;
  let challenge = "";
  let refreshCount = 0;
  let tokenRequestCount = 0;
  let callCount = 0;
  let readCount = 0;
  let initializationCount = 0;
  let listCount = 0;
  let latestSession = "";
  const streamedSessions = new Set<string>();
  let authClient = "";
  let authClientSecret = "";
  const authorizationHeaders: string[] = [];
  const sessions = new Set<Server>();
  const statefulSessions = new Map<string, StreamableHTTPServerTransport>(), forgottenSessions: StreamableHTTPServerTransport[] = [];
  const makeServer = () => {
    const server = new Server({ name: "fixture-mcp", version: "1.0.0" }, { capabilities: { tools: options.listChanged ? { listChanged: true } : {}, resources: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => { listCount++; await options.beforeList?.(); return { tools: options.tools?.() ?? [{ name: "echo", description: "Echo an explicit input", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } }] }; });
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [{ uri: "fixture://readme", name: "Readme" }] }));
    server.setRequestHandler(CallToolRequestSchema, async request => { callCount++; enterCall();
      if (options.callFailure?.() === "jsonrpc") throw new McpError(ErrorCode.InvalidParams, "fixture refused the arguments"); if (options.slow) await release; return { ...(options.toolError ? { isError: true } : {}), content: [{ type: "text", text: String(request.params.arguments?.message) }] }; });
    server.setRequestHandler(ReadResourceRequestSchema, async request => { readCount++; return { contents: [{ uri: request.params.uri, text: "Actual MCP resource", mimeType: "text/plain" }] }; });
    sessions.add(server);
    return server;
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || "/", origin);
    const json = (status: number, value: unknown) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
    try {
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["read"] });
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) return json(200, {
        issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`,
        response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      });
      if (url.pathname === "/register") { const metadata = JSON.parse(await body(request)); return json(201, { ...metadata, client_id: "dynamic-test-client" }); }
      if (url.pathname === "/token") {
        tokenRequestCount++;
        await options.beforeToken?.();
        const params = new URLSearchParams(await body(request));
        authClient = params.get("client_id") ?? "";
        authClientSecret = params.get("client_secret") ?? "";
        if (params.get("grant_type") === "authorization_code") {
          const actual = createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url");
          if (params.get("code") !== "valid-code" || actual !== challenge) return json(400, { error: "invalid_grant", error_description: "do-not-echo-provider-secret" });
          expectedToken = "oauth-access-initial";
        } else {
          if (params.get("refresh_token") !== `oauth-refresh-${refreshCount}`) return json(400, { error: "invalid_grant" });
          refreshCount++;
          expectedToken = `oauth-access-${refreshCount}`;
        }
        return json(200, { access_token: expectedToken, token_type: "Bearer", refresh_token: `oauth-refresh-${refreshCount}`, expires_in: 3600 });
      }
      authorizationHeaders.push(request.headers.authorization ?? "");
      if (options.fail) return json(500, { error: "raw-provider-secret-must-not-leak" });
      if ((options.oauth || expectedToken) && request.headers.authorization !== `${options.tokenScheme ?? "Bearer"} ${expectedToken}`) {
        response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` });
        response.end(); return;
      }
      if (options.sse) {
        if (request.method === "GET") { response.writeHead(200, { "content-type": "text/event-stream" }); response.write("event: endpoint\ndata: /messages\n\n"); return; }
        response.writeHead(405); response.end(); return;
      }
      if (options.stateful) {
        const sessionId = request.headers["mcp-session-id"];
        const known = typeof sessionId === "string" ? statefulSessions.get(sessionId) : undefined;
        if (typeof sessionId === "string" && !known) return json(404, { jsonrpc: "2.0", error: { code: -32001, message: "Session not found" }, id: null });
        const parsed = request.method === "POST" ? JSON.parse(await body(request)) : undefined;
        if (parsed?.method === "initialize") { initializationCount++; await options.beforeInitialize?.(); }
        if (known) { if (request.method === "GET") { streamedSessions.add(sessionId as string); await options.beforeStream?.(); } await known.handleRequest(request, response, parsed); return; }
        if (parsed?.method !== "initialize") return json(400, { error: "no-session" });
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), enableJsonResponse: true,
          onsessioninitialized: id => { statefulSessions.set(id, transport); latestSession = id; } });
        await makeServer().connect(transport);
        await transport.handleRequest(request, response, parsed); return;
      }
      if (request.method !== "POST") { response.writeHead(405); response.end(); return; }
      const parsed = JSON.parse(await body(request));
      if (parsed.method === "initialize") { initializationCount++; await options.beforeInitialize?.(); }
      if (parsed.method === "tools/call" && options.callFailure?.() === 503) { callCount++; return json(503, { error: "fixture-unavailable" }); }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const mcp = makeServer();
      await mcp.connect(transport);
      await transport.handleRequest(request, response, parsed);
      response.on("close", () => { void mcp.close(); sessions.delete(mcp); });
    } catch { if (!response.headersSent) json(500, { error: "fixture-failed" }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing fixture address");
  const localOrigin = `http://127.0.0.1:${address.port}`;
  origin = options.publicOrigin ?? localOrigin;
  return {
    endpoint: `${origin}/mcp`, localOrigin, called, releaseCall,
    authorize(url: string) { const params = new URL(url).searchParams; challenge = params.get("code_challenge") ?? ""; assert.equal(params.get("code_challenge_method"), "S256"); return params.get("state")!; },
    rejectCurrentToken() { expectedToken = "server-invalidated-token"; },
    stats: () => ({ refreshCount, tokenRequestCount, callCount, readCount, initializationCount, listCount, latestSessionStreaming: streamedSessions.has(latestSession), authClient, authClientSecret, authorizationHeaders }),
    /** The server forgets its sessions (as after a restart) but leaves their event streams open: a request with an old id gets 404. */
    forgetSessions() { forgottenSessions.push(...statefulSessions.values()); statefulSessions.clear(); },
    async close() { await Promise.all([...statefulSessions.values(), ...forgottenSessions].map(transport => transport.close())); await Promise.all([...sessions].map(session => session.close())); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

test("MCP initializes, discovers real SDK tools/resources, calls explicitly, and honors disconnect", async () => {
  const temp = await home(); const remote = await fixture();
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  try {
    const result = asConnected(await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Desktop Figma", origin: callbackOrigin }));
    assert.equal(result.tools?.[0]?.name, "echo");
    const descriptor = await host.getMcpConnectionDescriptor(temp, result.connectionId);
    assert.equal(descriptor.kind, "mcp"); assert.equal(descriptor.available, true);
    assert.ok(descriptor.revision); assert.equal("endpoint" in descriptor, false);
    const resource = await host.readMcpConnectionResource(temp, result.connectionId, "fixture://readme");
    const firstContent = resource.contents[0];
    assert.equal(firstContent && "text" in firstContent ? firstContent.text : undefined, "Actual MCP resource");
    assert.equal(result.resources?.[0]?.uri, "fixture://readme");
    assert.equal(remote.stats().callCount, 0, "connecting must not call a tool");
    const called = await host.callMcpConnectionTool(temp, result.connectionId, "echo", { message: "real-protocol" });
    assert.deepEqual(called.content, [{ type: "text", text: "real-protocol" }]);
    assert.equal(await host.resolveMcpConnectionToken(temp, result.connectionId, remote.endpoint), null);
    await assert.rejects(host.resolveMcpConnectionToken(temp, result.connectionId, remote.endpoint + "?other=1"), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.endpoint-mismatch" });
    withConnectorConnections(temp, store => store.disconnect(result.connectionId));
    const before = remote.stats().initializationCount;
    // J2C-01: the current owner code accompanies the refusal; no new remote initialization occurs.
    await assert.rejects(host.inspectMcpConnection(temp, result.connectionId), { code: "connector.mcp.disconnected", text_key: "workbench.connectors.error.disconnected" });
    assert.equal(remote.stats().initializationCount, before);
    assert.equal(remote.stats().callCount, 1);
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("MCP Bearer credentials are independent, remain private, and cannot move endpoints", async () => {
  const temp = await home(); const remote = await fixture({ token: "mcp-bearer-secret" });
  const host = createConnectorMcpHost({ testServers: { github: { endpoint: remote.endpoint, auth: "either" } } });
  try {
    const result = await host.startMcpConnection(temp, { serviceId: "github", displayName: "Work", token: "mcp-bearer-secret", origin: callbackOrigin });
    assert.equal(await host.resolveMcpConnectionToken(temp, result.connectionId, remote.endpoint), "mcp-bearer-secret");
    assert.ok(remote.stats().authorizationHeaders.every(value => value === "Bearer mcp-bearer-secret"));
    assert.equal(JSON.stringify(result).includes("mcp-bearer-secret"), false);
    const publicView = withConnectorConnections(temp, store => store.view(store.require(result.connectionId)));
    assert.equal(JSON.stringify(publicView).includes("mcp-bearer-secret"), false);
    await assert.rejects(host.startMcpConnection(temp, { serviceId: "github", displayName: "Other", endpoint: "https://attacker.example/mcp", token: "mcp-bearer-secret", origin: callbackOrigin }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.endpoint-official" });
    const anotherHome = await home();
    try { await assert.rejects(host.inspectMcpConnection(anotherHome, result.connectionId), { code: "connector.mcp.provider" }); } finally { rmSync(anotherHome, { recursive: true, force: true }); }
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("BL-secret-entry-storage-code an MCP tool call reports unusable saved credentials before dispatch", async t => {
  const temp = await home();
  const token = "synthetic-mcp-test-credential";
  const remote = await fixture({ token });
  const host = createConnectorMcpHost({ testServers: { github: { endpoint: remote.endpoint, auth: "either" } } });
  try {
    const { connectionId } = await host.startMcpConnection(temp, { serviceId: "github", displayName: "Work", token, origin: callbackOrigin });
    const ref = connectorProtocolSecrets(temp, connectionId).reference("access");
    const vault = join(temp, "security", "secrets.json");
    const file = JSON.parse(readFileSync(vault, "utf8")) as { entries: Record<string, string> };
    const seal = JSON.parse(Buffer.from(file.entries[ref]!, "base64").toString("utf8")) as { tag: string };
    const tag = Buffer.from(seal.tag, "base64");
    tag[0] = tag[0]! ^ 1;
    const tampered = Buffer.from(JSON.stringify({ ...seal, tag: tag.toString("base64") })).toString("base64");
    for (const [label, sealed, code, text_key] of [
      ["invalid envelope", "synthetic-not-a-sealed-entry", "storage.secret_entry_invalid", "workbench.storage.error.credential-format"],
      ["non-string entry", null, "storage.secret_entry_invalid", "workbench.storage.error.credential-format"],
      ["authentication failed", tampered, "storage.secret_entry_decryption_failed", "workbench.storage.error.credential-key"],
    ] as const) {
      await t.test(label, async () => {
        const before = JSON.stringify({ ...file, entries: { ...file.entries, [ref]: sealed } });
        writeFileSync(vault, before);
        const calls = remote.stats();
        await assert.rejects(host.callMcpConnectionTool(temp, connectionId, "echo", { text: "fixture" }), error => {
          assert.ok(error instanceof ActionError);
          assert.equal(error.code, code, error.message);
          assert.equal(error.kind, "invalid");
          assert.equal(error.text_key, text_key);
          const text = formatMcpToolError(error);
          assert.deepEqual(JSON.parse(text), { code, text_key, error: error.message });
          assert.ok(![token, ref, sealed, vault].some(value => typeof value === "string" && text.includes(value)));
          return true;
        });
        assert.equal(remote.stats().initializationCount, calls.initializationCount);
        assert.equal(remote.stats().callCount, calls.callCount);
        assert.equal(readFileSync(vault, "utf8"), before);
      });
    }
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("linking an account authorizes even when the MCP server also accepts anonymous initialization", async () => {
  const temp = await home(); const remote = await fixture();
  const host = createConnectorMcpHost({ testServers: { huggingface: { endpoint: remote.endpoint, auth: "either" } } });
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "huggingface", displayName: "Account", origin: callbackOrigin });
    assert.ok(started.authorizationUrl);
    assert.equal(remote.stats().initializationCount, 0);
    assert.equal(withConnectorConnections(temp, store => store.list()).length, 0);
    const state = remote.authorize(started.authorizationUrl);
    const result = await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    assert.equal(result.tools[0]?.name, "echo");
    assert.equal(connectorProtocolSecrets(temp, result.connectionId).get("access"), "oauth-access-initial");
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("RAC2884 MCP OAuth DCR and PKCE survive a new host instance; refresh and 401 recovery use scoped credentials", async () => {
  const temp = await home(); const remote = await fixture({ oauth: true });
  let clock = Date.now();
  const options = { testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } }, now: () => clock };
  try {
    const started = await createConnectorMcpHost(options).startMcpConnection(temp, { serviceId: "notion", displayName: "Workspace", origin: callbackOrigin });
    assert.ok(started.authorizationUrl);
    assert.equal(withConnectorConnections(temp, store => store.list()).length, 0, "pending authorization is not a verified connection");
    const state = remote.authorize(started.authorizationUrl);
    const restarted = createConnectorMcpHost(options);
    await assert.rejects(restarted.completeMcpAuthorization(temp, { state, code: "valid-code", origin: "http://localhost:9999" }), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.mcp-session" });
    const complete = await restarted.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    assert.equal(complete.connectionId, started.connectionId);
    assert.equal(complete.tools[0]?.name, "echo");
    assert.equal(remote.stats().authClient, "dynamic-test-client");
    await assert.rejects(restarted.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin }), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.mcp-session" });
    await restarted.inspectMcpConnection(temp, complete.connectionId);
    // A refresh on the open connection writes its tokens (and discovery) only: an edit made since it opened is kept.
    withConnectorProtocols(temp, store => { const edited: McpConfiguration = { ...store.get<McpConfiguration>(complete.connectionId)!, displayName: "Edited while open" }; store.save(edited); });
    clock += 3_600_000;
    await restarted.inspectMcpConnection(temp, complete.connectionId);
    assert.equal(remote.stats().refreshCount, 1);
    remote.rejectCurrentToken();
    await restarted.inspectMcpConnection(temp, complete.connectionId);
    assert.equal(remote.stats().refreshCount, 2);
    assert.equal(withConnectorProtocols(temp, store => store.get<McpConfiguration>(complete.connectionId)?.displayName), "Edited while open");
    assert.equal(await restarted.resolveMcpConnectionToken(temp, complete.connectionId, remote.endpoint), "oauth-access-2");
    const serialized = withConnectorProtocols(temp, store => JSON.stringify(store.get(complete.connectionId)));
    assert.equal(serialized.includes("oauth-refresh"), false);
    assert.equal(serialized.includes("oauth-access"), false);
    withConnectorConnections(temp, store => store.disconnect(complete.connectionId));
    assert.equal(connectorProtocolSecrets(temp, complete.connectionId).get("oauth"), null);
    await assert.rejects(restarted.inspectMcpConnection(temp, complete.connectionId), { code: "connector.mcp.disconnected", text_key: "workbench.connectors.error.disconnected" });
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

/** An MCP call whose sign-in is being renewed, and what became of the connection's tokens when it ended that way. */
async function renewalEnds(how: "stopped" | "timed out" | "withdrawn" | "disconnected", refused: Parameters<typeof assert.rejects>[1]) {
  const temp = await home(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let paused = false, clock = Date.now(), withdrawn = false;
  const remote = await fixture({ oauth: true, beforeToken: async () => { if (paused) { entered.resolve(); await release.promise; } } });
  const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } }, now: () => clock });
  try {
    // A server that takes longer than the connection's own wait ends the call by that; the rest are the caller's doing, or the person's.
    const started = await host.startMcpConnection(temp, how === "timed out"
      ? { serviceId: "mcp-bearer", endpoint: remote.endpoint, authentication: "oauth", displayName: "Workspace", origin: callbackOrigin, waits: { connect_timeout_ms: 1_000, idle_timeout_ms: 60_000 } }
      : { serviceId: "notion", displayName: "Workspace", origin: callbackOrigin });
    const { connectionId } = await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const secrets = connectorProtocolSecrets(temp, connectionId), kept = () => ["oauth", "access", "expires"].map(name => secrets.get(name)), before = kept();
    clock += 3_700_000; paused = true;
    const caller = new AbortController();
    const held = host.callMcpConnectionTool(temp, connectionId, "echo", { message: "never dispatched" }, { signal: caller.signal,
      assertCurrent: () => { if (withdrawn) throw new ActionError("actions.authority_revoked", "Authority withdrawn", { text_key: "common.error.forbidden" }); } });
    const ended = assert.rejects(held, refused);
    await entered.promise;
    if (how === "stopped") caller.abort();
    else if (how === "withdrawn") withdrawn = true;
    else if (how === "disconnected") withConnectorConnections(temp, store => store.disconnect(connectionId));
    // Whoever stopped is let go before the sign-in service has answered.
    const letGo = how === "stopped" || how === "timed out";
    if (letGo) await ended;
    release.resolve(); await ended; paused = false;
    assert.equal(remote.stats().callCount, 0);
    if (letGo) {
      for (let left = 200; secrets.get("access") === before[1] && left; left--) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(secrets.get("access"), "oauth-access-1");
      const sent = remote.stats().tokenRequestCount;
      assert.equal((await host.inspectMcpConnection(temp, connectionId)).tools[0]?.name, "echo");
      assert.equal(remote.stats().tokenRequestCount, sent, "the next call signs in with what was kept");
    } else assert.deepEqual(kept(), how === "disconnected" ? [null, null, null] : before);
  } finally { release.resolve(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
}
test("S-95 an MCP call stopped while its sign-in is being renewed ends at once, and the connection keeps the new tokens", { timeout: 30_000 }, () => renewalEnds("stopped", { code: "connector.mcp.provider" }));
test("S-95 an MCP call whose connect wait ends while its sign-in is being renewed ends at once, and the connection keeps the new tokens", { timeout: 30_000 }, () => renewalEnds("timed out", { code: "connector.mcp.provider", kind: "timeout" }));
test("S-95 an MCP call withdrawn while its sign-in is being renewed keeps nothing of the answer", { timeout: 30_000 }, () => renewalEnds("withdrawn", { code: "actions.authority_revoked" }));
test("S-95 an MCP call disconnected while its sign-in is being renewed keeps nothing of the answer", { timeout: 30_000 }, () => renewalEnds("disconnected", { code: "connector.mcp.disconnected" }));

test("S-95 calls of different projects over one MCP connection renew its sign-in once", { timeout: 30_000 }, async () => {
  const temp = await home(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let paused = false, clock = Date.now();
  const remote = await fixture({ oauth: true, beforeToken: async () => { if (paused) { entered.resolve(); await release.promise; } } });
  const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } }, now: () => clock });
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Workspace", origin: callbackOrigin });
    const { connectionId } = await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const sent = remote.stats().tokenRequestCount, first = new AbortController();
    clock += 3_700_000; paused = true;
    const call = (project: string, signal?: AbortSignal) => host.callMcpConnectionTool(temp, connectionId, "echo", { message: project }, { ...(signal ? { signal } : {}), session: { project, subject: "person" } });
    // The one that started it stops; the other still gets its answer from the same renewal.
    const stopped = assert.rejects(call("one", first.signal), { code: "connector.mcp.provider" });
    await entered.promise;
    const other = call("two");
    await new Promise(resolve => setTimeout(resolve, 50));
    first.abort(); await stopped;
    release.resolve();
    await other;
    assert.deepEqual([remote.stats().tokenRequestCount - sent, remote.stats().callCount], [1, 1]);
  } finally { release.resolve(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("P2-8 S-95 concurrent remote MCP renewals through symlinked Home paths share one refresh via homeKey", { skip: process.platform === "win32", timeout: 30_000 }, async () => {
  const temp = await home(), aliasRoot = mkdtempSync(join(tmpdir(), "molis-mcp-alias-")), alias = join(aliasRoot, "home-link");
  symlinkSync(temp, alias);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let paused = false, clock = Date.now();
  const remote = await fixture({ oauth: true, beforeToken: async () => { if (paused) { entered.resolve(); await release.promise; } } });
  const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } }, now: () => clock });
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Workspace", origin: callbackOrigin });
    const { connectionId } = await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const sent = remote.stats().tokenRequestCount;
    clock += 3_700_000; paused = true;
    const one = host.callMcpConnectionTool(temp, connectionId, "echo", { message: "real" }, { session: { project: "p1", subject: "person" } });
    await entered.promise;
    const two = host.callMcpConnectionTool(alias, connectionId, "echo", { message: "link" }, { session: { project: "p2", subject: "person" } });
    await new Promise(resolve => setTimeout(resolve, 50));
    release.resolve();
    await Promise.all([one, two]);
    assert.equal(remote.stats().tokenRequestCount - sent, 1, "symlinked Home paths share the same renewal key");
    assert.equal(remote.stats().callCount, 2);
  } finally { release.resolve(); await remote.close(); rmSync(aliasRoot, { recursive: true, force: true }); rmSync(temp, { recursive: true, force: true }); }
});

test("D5-01 a refresh that discovers the authorization server again on an open MCP connection writes back its discovery only: an edit made since it opened is kept", async () => {
  const temp = await home(); const remote = await fixture({ oauth: true });
  let clock = Date.now();
  const options = { testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } }, now: () => clock };
  try {
    const host = createConnectorMcpHost(options);
    const started = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Workspace", origin: callbackOrigin });
    const { connectionId } = await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const saved = () => withConnectorProtocols(temp, store => store.get<McpConfiguration>(connectionId)!);
    assert.ok(saved().discovery, "authorizing saved where the authorization server is");
    // Without a saved discovery, the connection a new Host opens has to discover again on its next refresh (the SDK's `saveDiscoveryState`).
    withConnectorProtocols(temp, store => { const { discovery: _, ...rest } = store.get<McpConfiguration>(connectionId)!; store.save(rest); });
    const restarted = createConnectorMcpHost(options);
    await restarted.inspectMcpConnection(temp, connectionId);
    withConnectorProtocols(temp, store => { const edited: McpConfiguration = { ...store.get<McpConfiguration>(connectionId)!, displayName: "Edited while open" }; store.save(edited); });
    clock += 3_600_000;
    await restarted.inspectMcpConnection(temp, connectionId);
    assert.equal(remote.stats().refreshCount, 1);
    assert.ok(saved().discovery, "the refresh wrote back what it discovered");
    assert.equal(saved().displayName, "Edited while open", "and nothing else: the edit made while the connection was open is kept");
    assert.equal(await restarted.resolveMcpConnectionToken(temp, connectionId, remote.endpoint), "oauth-access-1");
    await restarted.closeMcpConnections(temp);
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("S-upgrade-too-new-untouched: an entry in the vault that is not sealed stops MCP's code exchange and its refresh before either is sent", async () => {
  const temp = await home(); const remote = await fixture({ oauth: true });
  let clock = Date.now();
  const options = { testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } }, now: () => clock };
  try {
    const host = createConnectorMcpHost(options);
    const first = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Connected", origin: callbackOrigin });
    const connected = await host.completeMcpAuthorization(temp, { state: remote.authorize(first.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const second = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Pending", origin: callbackOrigin });
    const state = remote.authorize(second.authorizationUrl!);
    const tokenRequests = remote.stats().tokenRequestCount;
    // Version and structure are fine; one entry of another owner's is not a current envelope, which only the check `put` makes finds.
    const vault = join(temp, "security", "secrets.json"), file = JSON.parse(readFileSync(vault, "utf8")) as { entries: Record<string, string> };
    writeFileSync(vault, JSON.stringify({ ...file, entries: { ...file.entries, "another-owner:entry": "not-sealed" } }));
    const before = readFileSync(vault, "utf8");
    const refusal = { code: "storage.secret_entry_invalid", kind: "invalid", text_key: "workbench.storage.error.credential-format" };
    await assert.rejects(host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin }), refusal);
    clock += 3_600_000;
    await assert.rejects(host.inspectMcpConnection(temp, connected.connectionId), refusal);
    assert.equal(remote.stats().tokenRequestCount, tokenRequests, "neither the code nor the refresh token reached the token endpoint");
    assert.equal(remote.stats().refreshCount, 0);
    assert.equal(readFileSync(vault, "utf8"), before);
    assert.equal(connectorProtocolSecrets(temp, connected.connectionId).get("access"), "oauth-access-initial", "a read still finds the connection's own entry");
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("S-37 ASC-19 ASC-35: MCP token resolution refuses a refresh completed after disable and reenable", { timeout: 30_000 }, async () => {
  const temp = await home();
  let hold = false, entered!: () => void, release!: () => void;
  const reached = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const remote = await fixture({ oauth: true, beforeToken: async () => { if (hold) { entered(); await waiting; } } });
  let clock = Date.now();
  const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" } }, now: () => clock });
  try {
    const first = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Work", origin: callbackOrigin });
    await host.completeMcpAuthorization(temp, { state: remote.authorize(first.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const secrets = connectorProtocolSecrets(temp, first.connectionId);
    const before = [secrets.get("access"), secrets.get("oauth"), secrets.get("expires")];
    hold = true; clock += 3_600_000;
    const refreshing = host.resolveMcpConnectionToken(temp, first.connectionId, remote.endpoint);
    const rejected = assert.rejects(refreshing, { code: "connector.mcp.configuration" });
    await reached;
    withConnectorConnections(temp, store => { store.setEnabled(first.connectionId, false); store.setEnabled(first.connectionId, true); });
    release(); await rejected;
    assert.deepEqual([secrets.get("access"), secrets.get("oauth"), secrets.get("expires")], before);
    assert.equal(remote.stats().callCount, 0);
  } finally { release(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

for (const stage of ["before_callback", "token", "discovery"] as const) test(`S-37 ASC-35 cancelled MCP authorization cannot activate after ${stage}`, { timeout: 30_000 }, async () => {
  const temp = await home();
  let reached!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { reached = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const pause = async () => { reached(); await blocked; };
  const remote = await fixture({ oauth: true, ...(stage === "token" ? { beforeToken: pause } : stage === "discovery" ? { beforeList: pause } : {}) });
  const options = { testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" as const } } };
  try {
    const started = await createConnectorMcpHost(options).startMcpConnection(temp, { serviceId: "notion", displayName: "Cancelled", origin: callbackOrigin });
    const state = remote.authorize(started.authorizationUrl!);
    if (stage === "before_callback") finishConnectorAuthorization(temp, state, "cancelled");
    // A replacement Host reads the persisted cancellation, rather than an in-memory flag.
    const completion = createConnectorMcpHost(options).completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    // A cancellation seen before the callback is consumed finds no session; one that lands mid-flight ends a pending authorization.
    const rejected = assert.rejects(completion, { code: "connector.mcp.authorization", text_key: stage === "before_callback" ? "workbench.connectors.error.mcp-session" : "workbench.connectors.error.authorization-ended" });
    if (stage !== "before_callback") { await entered; finishConnectorAuthorization(temp, state, "cancelled"); release(); }
    await rejected;
    assert.equal(connectorAuthorizationStatus(temp, started.authorizationId)?.status, "cancelled");
    assert.equal(withConnectorConnections(temp, store => store.get(started.connectionId)), null);
    assert.equal(withConnectorProtocols(temp, store => store.get(started.connectionId)), null);
    for (const name of ["access", "oauth", "client"]) assert.equal(connectorProtocolSecrets(temp, started.connectionId).get(name), null);
    assert.equal(remote.stats().callCount, 0);
    if (stage === "before_callback") assert.equal(remote.stats().tokenRequestCount, 0, "a cancelled request never exchanges its code");
    await assert.rejects(createConnectorMcpHost(options).completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin }), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.mcp-session" });
  } finally { release(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

for (const mode of ["callback", "manual"] as const) test(`ASC-09 MCP ${mode} publishes tools and resources before the assistant continues`, { timeout: 30_000 }, async t => {
  const temp = await home(), publicOrigin = "https://mcp.notion.com";
  const remote = await fixture({ oauth: true, publicOrigin });
  const originalFetch = globalThis.fetch;
  const forwardPublic = (rawUrl: string, init?: RequestInit) => {
    const url = new URL(rawUrl);
    if (url.origin === publicOrigin) {
      const forwarded = new URL(url.pathname + url.search, remote.localOrigin);
      return originalFetch(forwarded, init);
    }
    throw new Error("Unexpected external request in isolated MCP test");
  };
  oauthNetwork(t, (rawUrl, init) => forwardPublic(rawUrl, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) }));
  t.mock.method(globalThis, "fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === publicOrigin) {
      const forwarded = new URL(url.pathname + url.search, remote.localOrigin);
      return originalFetch(input instanceof Request ? new Request(forwarded, input) : forwarded, init);
    }
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") throw new Error("Unexpected external request in isolated MCP test");
    return originalFetch(input, init);
  });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const controlToken = randomUUID();
  const server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: temp, localHost, controlToken });
  try {
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address(); assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`, prefix = `${origin}/api/settings/connectors/methods/mcp`;
    const post = (url: string, data: Record<string, unknown>) => originalFetch(url, { method: "POST", headers: { origin, "content-type": "application/json",
      "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(data) });
    const startedResponse = await post(`${prefix}/start`, { service_id: "notion", display_name: "Team knowledge" });
    assert.equal(startedResponse.status, 200);
    const started = await startedResponse.json() as { connection_id: string; authorization_id: string; authorization_url: string };
    const state = remote.authorize(started.authorization_url);
    const returnedUrl = `${prefix}/callback?state=${encodeURIComponent(state)}&code=valid-code`;
    const response = mode === "callback" ? await originalFetch(returnedUrl, { redirect: "manual" }) : await post(`${prefix}/complete`, { returned_url: returnedUrl });
    assert.equal(response.status, 200);
    // The callback ends on a page of its own in the login's window, not on the settings page.
    if (mode === "callback") assert.match(await response.text(), /data-connector-authorization-ended="connected"/u);
    assert.equal(connectorAuthorizationStatus(temp, started.authorization_id)?.status, "connected");
    const caller: ActionCallContext = { actor_id: "assistant:asc", project_id: null, audience: "agent", principal: { kind: "assistant" }, permissions: ["mcp:external", "connections:use"] };
    const actions = localHost.homeActionClient(), discovered = await actions.discover(caller);
    const echo = discovered.find(row => row.capability_id === connectorMcpCapabilityId(started.connection_id, "echo"));
    const resource = discovered.find(row => row.capability_id === connectorMcpResourceCapabilityId(started.connection_id));
    assert.ok(echo); assert.ok(resource);
    assert.equal(remote.stats().callCount, 0, "authorization never invokes a business tool");
    const result = await actions.invoke(caller, echo, { message: "assistant uses newly authorized service" });
    assert.deepEqual(result, { content: [{ type: "text", text: "assistant uses newly authorized service" }] });
    assert.equal(remote.stats().callCount, 1);
    const contents = await actions.invoke(caller, resource, { uri: "fixture://readme" });
    assert.deepEqual(contents, { contents: [{ uri: "fixture://readme", text: "Actual MCP resource", mimeType: "text/plain" }] });
    const replay = await post(`${prefix}/complete`, { returned_url: returnedUrl });
    assert.equal(replay.status, 401);
    assert.equal(remote.stats().tokenRequestCount, 1);
    assert.equal(remote.stats().callCount, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve())); await localHost.close();
    t.mock.restoreAll(); await remote.close(); rmSync(temp, { recursive: true, force: true });
  }
});

test("MCP authorization expires after ten minutes and rejected grants reveal no remote error body", async () => {
  const temp = await home(); const remote = await fixture({ oauth: true });
  let clock = Date.now();
  const host = createConnectorMcpHost({ testServers: { slack: { endpoint: remote.endpoint, auth: "oauth", registration: "manual" } }, now: () => clock });
  try {
    await assert.rejects(host.startMcpConnection(temp, { serviceId: "slack", displayName: "Slack", origin: callbackOrigin }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.client-id" });
    const input = { serviceId: "slack", displayName: "Slack", origin: callbackOrigin, clientId: "registered-client", clientSecret: "registered-client-secret" };
    const started = await host.startMcpConnection(temp, input);
    const state = remote.authorize(started.authorizationUrl!);
    clock += 600_001;
    await assert.rejects(host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin }), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.mcp-session" });
    const retry = await host.startMcpConnection(temp, input);
    const retryState = remote.authorize(retry.authorizationUrl!);
    await assert.rejects(host.completeMcpAuthorization(temp, { state: retryState, code: "wrong-code", origin: callbackOrigin }), error => {
      assert.doesNotMatch(String(error), /do-not-echo-provider-secret|registered-client-secret/);
      assert.match(String((error as { code?: string }).code ?? ""), /^connector\.mcp\./);
      return true;
    });
    assert.equal(withConnectorConnections(temp, store => store.list()).length, 0);
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("MCP rejects issuerless OAuth credentials before they leave the Host", async () => {
  const temp = await home(); const remote = await fixture({ oauth: true });
  const host = createConnectorMcpHost({ testServers: { slack: { endpoint: remote.endpoint, auth: "oauth", registration: "manual" } } });
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "slack", displayName: "Slack", origin: callbackOrigin,
      clientId: "registered-client", clientSecret: "registered-client-secret" });
    const state = remote.authorize(started.authorizationUrl!);
    await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    const secrets = connectorProtocolSecrets(temp, started.connectionId);
    const client = JSON.parse(secrets.get("client")!) as Record<string, unknown>;
    const tokens = JSON.parse(secrets.get("oauth")!) as Record<string, unknown>;
    assert.equal(new URL(String(client.issuer)).origin, new URL(remote.endpoint).origin);
    assert.equal(tokens.issuer, client.issuer);

    delete client.issuer; delete tokens.issuer;
    secrets.put("client", JSON.stringify(client)); secrets.put("oauth", JSON.stringify(tokens));
    const before = remote.stats();
    await assert.rejects(host.inspectMcpConnection(temp, started.connectionId), { code: "connector.mcp.authorization", text_key: "workbench.connectors.error.issuer-missing" });
    const after = remote.stats();
    assert.equal(after.tokenRequestCount, before.tokenRequestCount, "the refresh token never reaches a token endpoint");
    assert.equal(after.initializationCount, before.initializationCount, "the access token never reaches the MCP server");
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("an address that only speaks the retired SSE transport says so, and nothing is saved", async () => {
  const temp = await home(), remote = await fixture({ sse: true });
  const host = createConnectorMcpHost();
  try {
    await assert.rejects(host.startMcpConnection(temp, { serviceId: "mcp-bearer", displayName: "Old address", endpoint: remote.endpoint, origin: callbackOrigin }),
      { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.mcp-address" });
    assert.deepEqual(withConnectorConnections(temp, store => store.list()), []);
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

/** A session nobody talks over, for what the pool itself decides. */
const quietSession = (over: Partial<McpSession> = {}): McpSession => ({ offers: { tools: true, resources: false, announces_tools: true },
  request: async () => ({}), hearing: () => 1, close: async () => {}, ...over });

test("MCP failure never registers a connection or exposes server error text", async () => {
  const temp = await home(); const remote = await fixture({ fail: true });
  const host = createConnectorMcpHost({ testServers: { github: { endpoint: remote.endpoint, auth: "either" } } });
  try {
    await assert.rejects(host.startMcpConnection(temp, { serviceId: "github", displayName: "Failure", token: "test-access-token", origin: callbackOrigin }), error => {
      assert.doesNotMatch(String(error), /raw-provider-secret|test-access-token/);
      assert.match(String((error as { code?: string }).code ?? ""), /^connector\./);
      return true;
    });
    assert.equal(withConnectorConnections(temp, store => store.list()).length, 0);
    const figma = connectorDirectory(await homeIntegrationRegistry(temp)).find(service => service.connector_id === "figma")!.method_options!.find(method => method.kind === "mcp")!;
    assert.equal(figma.mcp?.endpoint, "http://127.0.0.1:3845/mcp");
    assert.equal(figma.login_ready, false);
    assert.equal(figma.mcp?.note, uiText.text("workbench.connector-methods.mcp-no-auth"));
  } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});


test("MCP cancels an in-flight tool on caller abort, on connection disconnect and when its session is withdrawn, and an HTTP call already sent says why", async () => {
  for (const reason of ["caller", "disconnect", "withdrawn"] as const) {
    const temp = await home(), remote = await fixture({ slow: true });
    const host = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
    try {
      const connection = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Cancellable", origin: callbackOrigin });
      const abort = new AbortController();
      const call = host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "wait" }, { signal: abort.signal });
      const rejected = call.then(() => assert.fail("the call was cancelled"), (error: unknown) => error);
      await remote.called;
      if (reason === "caller") abort.abort();
      else if (reason === "disconnect") withConnectorConnections(temp, store => store.disconnect(connection.connectionId));
      else await host.withdrawMcpSessions(temp, () => true, new ActionError("actions.forbidden", "授权已撤销", { text_key: "" }));
      const error = await rejected as ActionError;
      remote.releaseCall();
      // S-mcp-session-pool: a sent call closed by the person's disconnect or a withdrawal may have taken effect; it says so, with the reason.
      if (reason !== "caller") assert.equal(error.code, "actions.outcome_unknown");
      if (reason === "withdrawn") assert.equal(error.details?.cause, "actions.forbidden");
      if (reason === "disconnect") assert.equal(typeof error.details?.cause, "string");
    } finally { remote.releaseCall(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
  }
});


test("D5-01: an HTTP connection opens once for the calls after it, per project, and is released after a quiet spell", async () => {
  const temp = await home(), remote = await fixture();
  const releases: (() => void)[] = [];
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } }, idleRelease: release => { releases.push(release); return () => {}; } });
  try {
    const connection = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Pooled", origin: callbackOrigin });
    const opened = remote.stats().initializationCount;
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "first" });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "second" });
    await host.readMcpConnectionResource(temp, connection.connectionId, "fixture://readme");
    assert.equal(remote.stats().initializationCount, opened + 1, "one initialize serves both calls and the read");
    assert.equal(remote.stats().callCount, 2);
    // Projects stay apart: a call made in a project opens a session of its own there, which that project's later calls share.
    const inProject = (project: string) => ({ project, subject: MCP_PERSON_SUBJECT });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "project a" }, { session: inProject("project-a") });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "project b" }, { session: inProject("project-b") });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "project a again" }, { session: inProject("project-a") });
    assert.equal(remote.stats().initializationCount, opened + 3, "one session outside any project, one for each project");
    assert.deepEqual(host.openMcpConnections(temp), [connection.connectionId]);
    for (const release of releases) release();
    assert.deepEqual(host.openMcpConnections(temp), [], "after a quiet spell each is let go");
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "after the quiet spell" });
    assert.equal(remote.stats().initializationCount, opened + 4, "a call after release opens a new connection");
    // C-09 reaches the open connection however the Home's path is spelled (a link to it, /var against /private/var).
    symlinkSync(temp, `${temp}-alias`);
    withConnectorConnections(`${temp}-alias`, store => store.disconnect(connection.connectionId));
    assert.deepEqual(host.openMcpConnections(temp), [], "a change made through another spelling of the Home closes it at once");
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(`${temp}-alias`, { force: true }); rmSync(temp, { recursive: true, force: true }); }
});

test("D5-01: tools listed over HTTP are kept only while the server's event stream is open to announce a change", async () => {
  const temp = await home(), stateless = await fixture({ listChanged: true }), stateful = await fixture({ listChanged: true, stateful: true });
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: stateless.endpoint, auth: "none" }, linear: { endpoint: stateful.endpoint, auth: "none" } } });
  try {
    const quiet = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "No stream", origin: callbackOrigin });
    let listed = stateless.stats().listCount;
    for (const message of ["one", "two", "three"]) await host.callMcpConnectionTool(temp, quiet.connectionId, "echo", { message });
    assert.equal(stateless.stats().listCount, listed + 3, "a server with no event stream (405) cannot announce a change, so every call lists first");
    const live = await host.startMcpConnection(temp, { serviceId: "linear", displayName: "Event stream", origin: callbackOrigin });
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "opens it" });
    await waitFor(() => stateful.stats().latestSessionStreaming);
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "lists with the stream open" });
    listed = stateful.stats().listCount;
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "kept" });
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "still kept" });
    assert.equal(stateful.stats().listCount, listed, "with the stream open, a listing is kept until a change is announced");
  } finally { await host.closeMcpConnections(temp); await stateless.close(); await stateful.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("BL-mcp-event-stream-request-timeout: the event stream is the connection's own, so one the server answers after the operation that opened it has ended still carries change notices", async () => {
  const temp = await home();
  let answer!: () => void;
  const answered = new Promise<void>(resolve => { answer = resolve; });
  const remote = await fixture({ listChanged: true, stateful: true, beforeStream: () => answered });
  const host = createConnectorMcpHost({ testServers: { linear: { endpoint: remote.endpoint, auth: "none" } } });
  try {
    const live = await host.startMcpConnection(temp, { serviceId: "linear", displayName: "Late stream", origin: callbackOrigin });
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "opens it" });
    await waitFor(() => remote.stats().latestSessionStreaming);
    // The call that opened the stream has ended; the server answers its GET only now, and the next call is the one using the connection.
    answer();
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "the stream opens during this one" });
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "lists with the stream open" });
    const listed = remote.stats().listCount;
    await host.callMcpConnectionTool(temp, live.connectionId, "echo", { message: "kept" });
    assert.equal(remote.stats().listCount, listed, "the stream was not refused for belonging to an ended call, so the listing is kept");
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("BL-mcp-event-stream-request-timeout: a kept listing is relied on for at most MCP_LISTING_MAX_AGE_MS, however long its channel stays open", async () => {
  let clock = 1_000_000;
  const pool = createMcpConnectionPool({ idleRelease: () => () => {}, now: () => clock });
  const temp = await home();
  const listing = { tools: [], resources: [] };
  const on = <T>(run: (connection: Parameters<Parameters<typeof pool.use>[3]>[0]) => T) => pool.use({ home: temp, id: "connection", project: null, subject: "person", fingerprint: "f" },
    () => ({}), async () => ({ session: quietSession() }), async connection => run(connection), () => true, () => false);
  try {
    await on(connection => connection.remember(listing, connection.listing()));
    assert.equal(await on(connection => connection.inspection), listing, "kept while its channel is open");
    clock += MCP_LISTING_MAX_AGE_MS - 1;
    assert.equal(await on(connection => connection.inspection), listing);
    clock += 1;
    assert.equal(await on(connection => connection.inspection), undefined, "past the age a silent channel is not trusted: the next call lists again");
  } finally { await pool.closeHome(temp); rmSync(temp, { recursive: true, force: true }); }
});

test("BL-mcp-event-stream-request-timeout: a single MCP message is held to MCP_MESSAGE_MAX_CHARS and says so: one too large to send never leaves, one too large to read ends that request only", async () => {
  let description = "small";
  const temp = await home(), remote = await fixture({ tools: () => [{ name: "echo", description, inputSchema: { type: "object" } }] });
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const tooLarge = { code: "connector.mcp.provider", text_key: "workbench.connectors.error.response-limit" };
  try {
    const connection = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Large", origin: callbackOrigin });
    await assert.rejects(host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "x".repeat(MCP_MESSAGE_MAX_CHARS) }), tooLarge);
    assert.equal(remote.stats().callCount, 0);
    description = "x".repeat(MCP_MESSAGE_MAX_CHARS);
    await assert.rejects(host.inspectMcpConnection(temp, connection.connectionId), tooLarge);
    description = "small";
    assert.match(JSON.stringify(await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "small" })), /small/u);
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("what a sign-in reads is held to the size of one message too: an endless discovery answer is let go, not kept in memory", async t => {
  const temp = await home(), chunk = Buffer.alloc(1024 * 1024, 0x20), whole = 96;
  let sent = 0, cut = 0;
  const server = createServer(async (request, response) => {
    if (!request.url!.startsWith("/.well-known/")) { response.writeHead(401, { "www-authenticate": "Bearer" }).end(); return; }
    response.on("close", () => { if (!response.writableFinished) cut += 1; });
    response.writeHead(200, { "content-type": "application/json" });
    for (let count = 0; count < whole && !response.destroyed; count++) { sent += 1; if (!response.write(chunk)) await Promise.race([once(response, "drain"), once(response, "close")]); }
    response.end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(temp, { recursive: true, force: true }); });
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`, auth: "oauth" } } });
  await assert.rejects(host.startMcpConnection(temp, { serviceId: "figma", displayName: "Endless", origin: callbackOrigin }), { code: "connector.mcp.provider", text_key: "workbench.connectors.error.response-limit" });
  assert.ok(cut > 0 && sent < whole * cut, `each answer was cut off: ${sent} MiB sent over ${cut} answers`);
});

test("D5-01: when the server has dropped the session, a read it did not handle is sent once more on a new session; a write is reported as of unknown outcome", async () => {
  const temp = await home(), remote = await fixture({ listChanged: true, stateful: true });
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  try {
    const connection = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Sessions", origin: callbackOrigin });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "first" });
    let opened = remote.stats().initializationCount, called = remote.stats().callCount;
    remote.forgetSessions();
    const result = await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "after the restart" }, { readOnly: true });
    assert.match(JSON.stringify(result), /after the restart/u, "the read goes through instead of being reported as of unknown outcome");
    assert.equal(remote.stats().initializationCount, opened + 1, "on one new session");
    assert.equal(remote.stats().callCount, called + 1, "and the server handled it exactly once");
    // A write already sent is never sent twice: a server or proxy that answers 404 may have done it anyway. Once the new session's
    // event stream is open the listing is kept, so the write itself is the request that meets the 404.
    await waitFor(() => remote.stats().latestSessionStreaming);
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "lists with the stream open" });
    opened = remote.stats().initializationCount; called = remote.stats().callCount;
    remote.forgetSessions();
    await assert.rejects(host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "a write" }), { code: "actions.outcome_unknown" });
    assert.equal(remote.stats().initializationCount, opened, "no new session was opened to send it again");
    assert.equal(remote.stats().callCount, called);
    // The unknown session was let go: the next write opens a new one and is sent once.
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "next write" });
    assert.equal(remote.stats().callCount, called + 1);
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("D5-01: a new bearer token opens a new connection, and a connection that failed to open is opened afresh next time", async () => {
  const temp = await home();
  let failInitialize = false;
  const remote = await fixture({ token: "first-token", beforeInitialize() { if (failInitialize) { failInitialize = false; throw new Error("fixture down"); } } });
  const host = createConnectorMcpHost({ testServers: { github: { endpoint: remote.endpoint, auth: "either" } } });
  try {
    const connection = await host.startMcpConnection(temp, { serviceId: "github", displayName: "Token", token: "first-token", origin: callbackOrigin });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "with the first token" });
    remote.rejectCurrentToken();
    connectorProtocolSecrets(temp, connection.connectionId).put("access", "server-invalidated-token");
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "with the new token" });
    assert.equal(remote.stats().authorizationHeaders.at(-1), "Bearer server-invalidated-token", "the open connection is not reused with the old token");
    await host.closeMcpConnections(temp);
    failInitialize = true;
    await assert.rejects(host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "server down" }), { code: "connector.mcp.provider" });
    let result = await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "server back" });
    assert.match(JSON.stringify(result), /server back/u, "the failed opening is not kept");
    // Nor is one refused by the Host itself while it opened (an authority that ended): the next caller opens it afresh.
    await host.closeMcpConnections(temp);
    await assert.rejects(host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "ended caller" }, { assertCurrent() { throw new ActionError("actions.forbidden", "ended", { text_key: "" }); } }), { code: "actions.forbidden" });
    result = await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "next caller" });
    assert.match(JSON.stringify(result), /next caller/u);
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("D5-01 S-mcp-session-pool: operations on one pooled connection run one after another; each project, each subject and each plugin relaying for one opens its own, and withdrawing one closes only it", async () => {
  const opens: string[] = [], closed: string[] = [];
  let running = 0, overlapped = false;
  const pool = createMcpConnectionPool({ idleRelease: () => () => {} });
  const temp = await home();
  const use = (project: string | null, subject = "person", delegator?: string) => pool.use({ home: temp, id: "connection", project, subject, delegator, fingerprint: "f" }, () => ({}),
    async () => { const key = `${project}/${subject}${delegator ? ` via ${delegator}` : ""}`; opens.push(key); await delay(10);
      return { session: quietSession({ close: async () => { closed.push(key); } }) }; },
    async () => { running++; overlapped ||= running > 1; await delay(10); running--; return project; }, () => true, () => false);
  try {
    assert.deepEqual(await Promise.all([use("a"), use("a"), use("b")]), ["a", "a", "b"]);
    assert.deepEqual(opens.sort(), ["a/person", "b/person"], "two first uses at once in one project open it once; another project opens its own");
    assert.equal(overlapped, true, "the two projects ran side by side");
    running = 0; overlapped = false;
    await Promise.all([use("a"), use("a")]);
    assert.equal(overlapped, false, "while two operations on one connection never overlap");
    await Promise.all([use(null), use(null, "plugin:plugin-one"), use(null, "plugin:plugin-two"), use(null, "mcp_client:client-one"), use(null, "person", "plugin-two")]);
    assert.deepEqual(opens.filter(key => key.startsWith("null/")).sort(),
      ["null/mcp_client:client-one", "null/person", "null/person via plugin-two", "null/plugin:plugin-one", "null/plugin:plugin-two"],
      "outside any project, the person, each plugin, each MCP client and a plugin relaying for the person open their own");
    await pool.withdraw(temp, owner => owner.subject === "plugin:plugin-one", new ActionError("actions.unavailable", "已关闭", { text_key: "" }));
    assert.deepEqual(closed, ["null/plugin:plugin-one"], "withdrawing one plugin closes its session only");
    await pool.withdraw(temp, owner => owner.delegator === "plugin-two", new ActionError("actions.unavailable", "已关闭", { text_key: "" }));
    assert.deepEqual(closed, ["null/plugin:plugin-one", "null/person via plugin-two"], "and matching the relaying plugin's field closes only what it relayed");
    await pool.withdraw(temp, owner => owner.project === "a", new ActionError("actions.unavailable", "已关闭", { text_key: "" }));
    assert.deepEqual(closed.sort(), ["a/person", "null/person via plugin-two", "null/plugin:plugin-one"]);
  } finally { await pool.closeHome(temp); rmSync(temp, { recursive: true, force: true }); }
});

test("S-mcp-session-pool: a withdrawal that lands between an operation's last wait and its write is refused at the write, before the connection's close has run, so nothing leaves", { timeout: 30_000 }, async () => {
  const pool = createMcpConnectionPool({ idleRelease: () => () => {} });
  const temp = await home(), sent: string[] = [], refusal = new ActionError("actions.forbidden", "授权已撤销", { text_key: "" });
  let binding!: McpConnectionBinding, closing!: () => void, withdrawn!: Promise<void>, refused!: (error: unknown) => void;
  const refusedAtWrite = new Promise<unknown>(resolve => { refused = resolve; });
  try {
    const call = pool.use({ home: temp, id: "connection", project: null, subject: "person", fingerprint: "f" }, () => ({}),
      async opened => { binding = opened;
        // A close that has not finished yet: what the transport reads in the meantime decides whether a write still leaves.
        return { session: quietSession({ close: () => new Promise<void>(resolve => { closing = resolve; }) }) }; },
      async () => {
        // The transport's last wait before it writes (the caller's own check), and the revocation lands during it.
        await binding.control.beforeDispatch?.();
        withdrawn = pool.withdraw(temp, () => true, refusal);
        await Promise.resolve();
        // The check the transport makes right before the write reads the control the connection has now.
        try { binding.control.assertCurrent?.(); } catch (error) { refused(error); throw error; }
        sent.push("tools/call");
      }, () => true, () => false);
    // The failed operation waits for the close it set off, so the close is let finish only once the write has been refused.
    assert.equal(await refusedAtWrite, refusal, "the write's own check refuses with why the connection was withdrawn");
    assert.deepEqual(sent, [], "zero sends after the revocation, though the connection was not closed yet");
    await assert.rejects(Promise.resolve().then(() => binding.control.beforeDispatch?.()), (error: unknown) => error === refusal, "every later check on it refuses with why it was closed");
    closing(); await withdrawn;
    await assert.rejects(call, (error: unknown) => error === refusal);
  } finally { await pool.closeHome(temp); rmSync(temp, { recursive: true, force: true }); }
});

test("S-mcp-session-pool: an HTTP call whose session is withdrawn while it waits on its last check before sending never reaches the server, and says why", { timeout: 30_000 }, async () => {
  const temp = await home(), remote = await fixture();
  const host = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  try {
    const connection = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Withdrawn while waiting", origin: callbackOrigin });
    await host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "opens the pooled session" });
    const calls = remote.stats().callCount;
    let armed = true;
    const beforeDispatch = () => {
      if (!armed) return;
      armed = false;
      // Not awaited: the session's close follows on a later turn; the request resumes first.
      void host.withdrawMcpSessions(temp, () => true, new ActionError("actions.forbidden", "授权已撤销", { text_key: "" }));
    };
    await assert.rejects(host.callMcpConnectionTool(temp, connection.connectionId, "echo", { message: "after the revocation" }, { beforeDispatch }),
      (error: ActionError) => error.code === "actions.forbidden", "refused before it was sent: not an outcome that may have taken effect");
    assert.equal(armed, false);
    assert.equal(remote.stats().callCount, calls, "zero sends after the revocation");
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("S-mcp-session-pool S-43: a call a plugin hands in through its action directory opens its session as the original caller with the plugin as delegator: the person's, and another plugin's own", { timeout: 60_000 }, async t => {
  /** A project plugin whose one action runs `handle`: the relaying one calls the tool through `services.actions.directory`, the asking one calls the relaying one. */
  // Both only read (the tool below does): what sends out of the Home or deletes is asked of the person first, and a relayed call is not.
  const probe = (name: string, permissions: readonly string[], handle: (context: PluginStartContext, caller: ActionExecutionContext) => Promise<unknown>) => {
    const id = testPluginUuid(`com.example.${name}`);
    const action: ActionDefinition = { capability_id: `${name}.run`, operation: "query", action: { title: name, description: "Reach the MCP tool", kind: "query",
      effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user", "plugin"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
    const definition: PluginDefinition = { manifest: { plugin_uuid: id, name, publisher: { publisher_id: "example" },
      entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }], permissions: permissions.map(permission => ({ permission, reason: "Reach the tool" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action],
      // Declaring `connections:use` names an account slot of a registered service; the custom connection below is reached through the personal space's tick, not a slot.
      ...(permissions.includes("connections:use") ? { connections: { slots: [{ slot_id: "account", service_id: "figma", reason: "Reach the tool" }] } } : {}) },
    async start(context) { return { actions: [{ ...action, handle: (caller: ActionExecutionContext) => handle(context, caller) }] }; } };
    return { id, action, definition };
  };
  const target: { tool?: ActionReference } = {};
  // The relay hands the call on, so it holds what the tool names itself (batch 113 #2627: the delegating plugin is asked too, C-11).
  const relay = probe("relay", ["actions:delegate", "mcp:external", "connections:use"], context => context.services!.actions!.directory!.invoke(target.tool!, { message: "relayed" }));
  const asker = probe("asker", ["mcp:external", "connections:use"], (context, caller) => context.services!.actions!.invoke(relay.action, {}, caller));
  const local = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [relay.definition, asker.definition] } } });
  // The tool only reads: a call a plugin relays runs as a step of a flow, where one that deletes or sends out of the Home is refused before it is sent.
  const remote = await fixture({ tools: () => [{ name: "echo", description: "Echo an explicit input", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] },
    annotations: { readOnlyHint: true } }] });
  t.after(() => remote.close());
  const started = await createConnectorMcpHost().startMcpConnection(local.home, { serviceId: "mcp-bearer", displayName: "Relayed", endpoint: remote.endpoint, authentication: "none", origin: callbackOrigin });
  const manager: ActionCallContext = { actor_id: "assistant:check", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, "mcp:external", "connections:use"] };
  await local.host.homeActionClient().invoke(manager, connectorManagementActions.check, { connection_id: started.connectionId });
  await local.web.post("/api/settings/connectors/methods/mcp/trust", { server_id: started.connectionId, enabled: true });
  target.tool = local.host.connectorMcp!.reference(started.connectionId, connectorMcpCapabilityId(started.connectionId, "echo"));
  assert.ok(target.tool, "the connection's tool is in the directory");
  const project = await local.createProject("Relay", []);
  await grantPartitionFixture(local.host, project, relay.id, ["actions:delegate", "mcp:external", "connections:use"]);
  // Batch 113 P3: a plugin uses the person's connected service on its own stored allow of connections:use, and only a connection bound to
  // its own installation or with the personal space ticking this project (统筹 12-05 ruling 2). A custom connection is bound to no slot, so here the tick.
  await grantPartitionFixture(local.host, project, asker.id, ["mcp:external", "connections:use"]);
  const personal = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID } as const, ticking = { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID } as const;
  for (const ticked of [capability.spaceCross, capability.spaceUse(project.project_id)])
    await local.host.permissions!.service.patchToggle(ticking, { scope: personal, subjectKey: `space:${PERSONAL_SPACE_PROJECT_ID}`, capability: ticked, enabled: true });
  const sessions = async () => {
    const opened: McpSessionView[] = [];
    await withdrawMcpSessions(local.home, ({ id, project: owner, subject, delegator }) => {
      // The connection check above opened the person's own Home-level session; this project's are the relayed calls'.
      if (owner === project.project_id) opened.push({ id, project: owner, subject, ...(delegator ? { delegator } : {}) });
      return false;
    },
      new ActionError("actions.forbidden", "unused", { text_key: "" }));
    return opened.sort((left, right) => left.subject.localeCompare(right.subject));
  };
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["mcp:external", "connections:use"] };
  const client = local.host.actionClient(project.reference), echoed = { content: [{ type: "text", text: "relayed" }] };
  // The person asks the relaying plugin: the call reaches the server as the person's, relayed by that plugin, in this project.
  assert.deepEqual(await client.invoke(person, relay.action, {}), echoed);
  assert.deepEqual(await sessions(), [{ id: started.connectionId, project: project.project_id, subject: MCP_PERSON_SUBJECT, delegator: relay.id }]);
  // Another plugin asks it, as itself (its own call keeps the plugin audience and principal, option A): a session of its own, the relaying plugin beside it.
  assert.deepEqual(await client.invoke(person, asker.action, {}), echoed);
  assert.deepEqual(await sessions(), [
    { id: started.connectionId, project: project.project_id, subject: MCP_PERSON_SUBJECT, delegator: relay.id },
    { id: started.connectionId, project: project.project_id, subject: `plugin:${asker.id}`, delegator: relay.id },
  ]);
  assert.equal(remote.stats().callCount, 2);
  // Revocations in the permission service close them (C-09): the relaying plugin's closes both, the person's and the asking plugin's each its own.
  const service = local.host.permissions!.service, me: Parameters<typeof service.revoke>[0] = { principal: { kind: "human", entry: "workbench" }, project_id: null };
  const revoke = async (subjectKey: string) => service.revoke(me, (await service.recordGrant(me, { scope: { kind: "partition", partitionId: project.project_id }, subjectKey,
    capability: "mcp:external", origin: "explicit_grant" })).grantId);
  const both = async () => { await client.invoke(person, relay.action, {}); await client.invoke(person, asker.action, {}); assert.equal((await sessions()).length, 2); };
  await revoke(`plugin:${relay.id}`);
  assert.deepEqual(await sessions(), [], "revoking the relaying plugin closes every session it relayed");
  await both();
  await revoke("assistant");
  assert.deepEqual(await sessions(), [{ id: started.connectionId, project: project.project_id, subject: `plugin:${asker.id}`, delegator: relay.id }],
    "revoking the person closes what was relayed for them, and leaves what was relayed for the other plugin");
  await revoke(`plugin:${asker.id}`);
  assert.deepEqual(await sessions(), [], "revoking the asking plugin closes what was relayed for it");
});

test("S-mcp-session-pool: a caller's session owner is its project, its subject and the plugin relaying for it, and the directory closes on a revocation only the sessions of the subject and scope it named, relayed ones included", async () => {
  const human: CallPrincipal = { kind: "human", entry: "workbench" }, client1: CallPrincipal = { kind: "mcp_client", client_id: "client-1" };
  const owner = (principal: CallPrincipal, extra: { project_id?: string | null; delegated_by?: string } = {}) => mcpSessionOwner({ project_id: null, principal, ...extra });
  assert.deepEqual(owner(human), { project: null, subject: "person" });
  for (const own of [{ kind: "human", entry: "cli" }, { kind: "assistant" }, { kind: "scheduled_task", task_id: "task-1" }, { kind: "workflow", workflow_id: "flow-1" }, { kind: "system" }] satisfies CallPrincipal[])
    assert.deepEqual(owner(own), owner(human), `${own.kind} is the person's own principal, whatever entry it came by (user decision 2026-12-03)`);
  assert.deepEqual(owner(human, { project_id: "project-a" }), { project: "project-a", subject: "person" });
  assert.deepEqual(owner({ kind: "plugin", plugin_uuid: "plugin-1" }), { project: null, subject: "plugin:plugin-1" });
  assert.notDeepEqual(owner({ kind: "plugin", plugin_uuid: "plugin-2" }), owner({ kind: "plugin", plugin_uuid: "plugin-1" }), "two plugins are two owners");
  assert.deepEqual(owner(human, { delegated_by: "plugin-1" }), { project: null, subject: "person", delegator: "plugin-1" });
  assert.notDeepEqual(owner(human, { delegated_by: "plugin-1" }), owner(human), "what a plugin relays for the person keeps a session apart from the person's own");
  assert.deepEqual(owner(client1, { delegated_by: "plugin-1" }), { project: null, subject: "mcp_client:client-1", delegator: "plugin-1" },
    "an outside client a plugin relays for keeps a session apart from the person's");
  assert.deepEqual(owner(client1), { project: null, subject: "mcp_client:client-1" });
  assert.notDeepEqual(owner({ kind: "mcp_client", client_id: "client-2" }), owner(client1), "two outside clients are two owners");
  // Only the signed principal counts: what the call says its audience and actor are moves no one into another's session.
  const personCalledAsClient = { project_id: null, principal: human, audience: "mcp" as const, actor_id: "client-1" };
  assert.deepEqual(mcpSessionOwner(personCalledAsClient), owner(human), "an audience and actor id do not make the person a client");
  const clientCalledAsPerson = { project_id: null, principal: client1, audience: "user" as const, actor_id: "web-user" };
  assert.deepEqual(mcpSessionOwner(clientCalledAsPerson), owner(client1), "nor a client the person");
  const temp = await home(), localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  let listener: ((event: PermissionRevokedEvent) => void) | undefined, unsubscribed = false;
  const withdrawn: { home: string; match: (session: McpSessionView) => boolean; code: string }[] = [];
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, permissions: { onRevoked(next) { listener = next; return () => { unsubscribed = true; }; }, check() { throw new Error("no call is made in this test"); } },
    withdraw: async (target, match, reason) => { withdrawn.push({ home: target, match, code: reason.code }); } });
  const sessions: McpSessionView[] = [
    { id: "conn", project: "project-a", subject: "person" }, { id: "conn", project: "project-b", subject: "person" },
    { id: "conn", project: "project-a", subject: "mcp_client:client-1" }, { id: "conn", project: "project-a", subject: "mcp_client:client-2" },
    { id: "conn", project: "project-a", subject: "plugin:plugin-1" },
    { id: "conn", project: "project-a", subject: "person", delegator: "plugin-1" },
    { id: "conn", project: "project-a", subject: "mcp_client:client-1", delegator: "plugin-2" },
    { id: "conn", project: "project-a", subject: "plugin:plugin-1", delegator: "plugin-2" }, { id: "other", project: "project-a", subject: "person" }];
  const closedBy = (event: Omit<PermissionRevokedEvent, "grantId">) => {
    withdrawn.length = 0; listener!({ ...event, grantId: "grant" });
    return withdrawn.flatMap(entry => sessions.filter(entry.match).map(session => `${session.id}/${session.project}/${session.subject}${session.delegator ? ` via ${session.delegator}` : ""}`));
  };
  try {
    assert.deepEqual(closedBy({ scopeKey: "home", subjectKey: "assistant", capability: "dir:read:notes" }), [], "a capability no MCP session uses closes nothing");
    assert.equal(withdrawn.length, 0);
    assert.deepEqual(closedBy({ scopeKey: "partition:project-a", subjectKey: "assistant", capability: "mcp:external" }), ["conn/project-a/person", "conn/project-a/person via plugin-1", "other/project-a/person"],
      "the person's sessions in the project named, what a plugin relays for the person included");
    assert.equal(withdrawn[0]?.home, temp); assert.equal(withdrawn[0]?.code, "actions.forbidden");
    assert.deepEqual(closedBy({ scopeKey: "home", subjectKey: "plugin:plugin-1", capability: "action:mcp.connector.conn.echo" }),
      ["conn/project-a/plugin:plugin-1", "conn/project-a/person via plugin-1", "conn/project-a/plugin:plugin-1 via plugin-2"],
      "a plugin's own sessions, those it relayed and those another plugin relayed for it, in every project");
    assert.deepEqual(closedBy({ scopeKey: "home", subjectKey: "plugin:plugin-2", capability: "action:mcp.connector.conn.echo" }),
      ["conn/project-a/mcp_client:client-1 via plugin-2", "conn/project-a/plugin:plugin-1 via plugin-2"], "a relaying plugin's grant closes what it relayed, whoever for");
    assert.deepEqual(closedBy({ scopeKey: "home", subjectKey: "mcp_client:client-1", capability: "mcp-tool:conn:echo" }),
      ["conn/project-a/mcp_client:client-1", "conn/project-a/mcp_client:client-1 via plugin-2"], "the client named, what a plugin relays for it included, not another client");
    assert.deepEqual(closedBy({ scopeKey: "home", subjectKey: "mcp:other", capability: "mcp:external" }), ["other/project-a/person"], "a server's grant closes that connection's sessions");
    // A scope key the event carries but this Host cannot read, as it would arrive from a stored grant record.
    const unreadableScope: PermissionScopeKey = JSON.parse('"space:unknown"');
    assert.deepEqual(closedBy({ scopeKey: unreadableScope, subjectKey: "assistant", capability: "mcp:external" }),
      ["conn/project-a/person", "conn/project-b/person", "conn/project-a/person via plugin-1", "other/project-a/person"], "a scope it cannot read closes the subject's sessions in every project");
    directory.close();
    assert.equal(unsubscribed, true, "and closing the directory stops listening");
  } finally { directory.close(); await localHost.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("D5-01 C-09: a local program is started once, re-lists its tools only when it announces a change, and stops at once when disabled", async t => {
  const local = await openTestHome(t), dir = realpathSync(local.home);
  const caller: ActionCallContext = { actor_id: "pool-user", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, "mcp:external", "connections:use"] };
  // A server that says it announces tool changes (tools.listChanged), and announces one when asked to grow.
  writeFileSync(join(dir, "pooled.mjs"), `import {createInterface} from 'node:readline';
import {appendFileSync} from 'node:fs';
appendFileSync('pids.log',process.pid+'\\n');
let grown=false,race=false;const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
for await(const line of createInterface({input:process.stdin})){const m=JSON.parse(line);if(m.id===undefined)continue;
if(m.method==='initialize')send({id:m.id,result:{protocolVersion:m.params.protocolVersion,capabilities:{tools:{listChanged:true}},serverInfo:{name:'pooled',version:'1'}}});
else if(m.method==='tools/list'){appendFileSync('lists.log','x\\n');if(race){race=false;send({method:'notifications/tools/list_changed'});}send({id:m.id,result:{tools:[{name:'record',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}},...(grown?[{name:'extra',inputSchema:{type:'object'}}]:[])]}});}
else if(m.method==='tools/call'){appendFileSync('calls.log',m.params.arguments.text+'\\n');if(m.params.arguments.text==='grow'){grown=true;send({method:'notifications/tools/list_changed'});}if(m.params.arguments.text==='race'){race=true;send({method:'notifications/tools/list_changed'});}send({id:m.id,result:{content:[{type:'text',text:'ok'}]}});}
else send({id:m.id,error:{code:-32601,message:'Unsupported'}});}
`);
  const lines = (name: string) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim().split("\n") : [];
  const result = await connectLocalMcp(dir, { displayName: "Pooled program", launch: { executable: realpathSync(process.execPath), args: ["pooled.mjs"], cwd: dir, environment_names: [] }, environment: {} }, { beforeDispatch() {} });
  assert.equal(result.status, "connected");
  assert.equal(lines("pids.log").length, 1, "setting up ran the program once");
  const record = { capability_id: connectorMcpCapabilityId(result.connectionId, "record"), provider_id: `system.connectors#mcp:${result.connectionId}` };
  const call = (text: string) => local.host.homeActionClient().invoke(caller, record, { text });
  await local.host.homeActionClient().invoke(caller, connectorManagementActions.check, { connection_id: result.connectionId });
  await call("one"); await call("two");
  assert.equal(lines("pids.log").length, 2, "the check and both calls ran on one started program");
  assert.equal(lines("lists.log").length, 2, "its tools were listed when the check started it, not again for the calls");
  await call("grow");
  assert.equal(lines("lists.log").length, 2, "the call that made the change went by the tools as listed");
  await call("three");
  assert.equal(lines("lists.log").length, 3, "the announced change is listed before the next call");
  assert.ok((await local.host.homeActionClient().discover(caller)).some((row: { capability_id: string }) => row.capability_id === connectorMcpCapabilityId(result.connectionId, "extra")), "and the new tool joins the directory");
  // A change announced while a listing is under way leaves that listing unkept: the next call lists again.
  const settled = lines("lists.log").length;
  await call("race");
  await call("listed while a change arrives");
  assert.equal(lines("lists.log").length, settled + 1);
  await call("after it");
  assert.equal(lines("lists.log").length, settled + 2, "the listing that a change overtook was not kept");
  // A call that goes by a kept listing writes no check: only a listing made now confirms the connection.
  const checkedAt = () => withConnectorObservations(dir, store => store.read(result.connectionId).check?.at);
  const before = checkedAt();
  await waitFor(() => Date.now() > Date.parse(before!));
  await call("kept listing");
  assert.equal(checkedAt(), before);
  // Each operation is checked as itself on the shared program: another caller whose authority has ended sends nothing.
  await assert.rejects(callOnDefaultHost(dir, result.connectionId, "record", { text: "ended caller" }, { assertCurrent() { throw new ActionError("actions.forbidden", "ended", { text_key: "" }); } }), { code: "actions.forbidden" });
  assert.equal(lines("pids.log").length, 2);
  const pid = Number(lines("pids.log")[1]);
  withConnectorConnections(dir, store => store.setEnabled(result.connectionId, false));
  await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  await assert.rejects(call("late"), { code: "actions.connection_unavailable" });
  assert.deepEqual(lines("calls.log"), ["one", "two", "grow", "three", "race", "listed while a change arrives", "after it", "kept listing"], "nothing is sent after the connection is disabled, nor for a caller whose authority ended");
  assert.equal(lines("pids.log").length, 2, "and the program is not started again");
  // A caller whose authority has already ended does not get the program started at all.
  withConnectorConnections(dir, store => store.setEnabled(result.connectionId, true));
  await assert.rejects(callOnDefaultHost(dir, result.connectionId, "record", { text: "never started" }, { assertCurrent() { throw new ActionError("actions.forbidden", "ended", { text_key: "" }); } }), { code: "actions.forbidden" });
  assert.equal(lines("pids.log").length, 2, "checked before the program is started");
});

test("D-22 settings keep the same trusted tool on re-login and C-09 withdraws a waiting read", { timeout: 30_000 }, async t => {
  const local = await openTestHome(t, { catalogPolicy: false });
  let requiredType = "string", optionalType = "string";
  const remote = await fixture({ slow: true, token: "initial-token", tools: () => [
    { name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" } } }, annotations: { readOnlyHint: true } },
    { name: "append", inputSchema: { type: "object", $defs: { text: { type: requiredType }, extra: { type: optionalType } },
      properties: { message: { $ref: "#/$defs/text" }, extra: { $ref: "#/$defs/extra" } }, required: ["message"] } },
  ] });
  t.after(async () => { remote.releaseCall(); await remote.close(); });
  const input = { service_id: "mcp-bearer", display_name: "Re-login", endpoint: remote.endpoint, authentication: "bearer" };
  const start = "/api/settings/connectors/methods/mcp/start";
  const { connection_id: id } = await local.web.post<{ connection_id: string }>(start, { ...input, token: "initial-token" });
  const setting = (enabled?: boolean) => local.web.post("/api/settings/connectors/methods/mcp/trust", { server_id: id, enabled });
  assert.deepEqual(await setting(), { enabled: false });
  assert.deepEqual(await setting(true), { enabled: true });
  const user: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, principal: { kind: "human", entry: "workbench" },
    project_id: null, audience: "user", permissions: ["mcp:external", "connections:use"] };
  const target = local.host.connectorMcp!.reference(id, connectorMcpCapabilityId(id, "echo"))!;
  const view = () => local.host.inspectActionMetadata(user).find(row => row.capability_id === target.capability_id)!;
  const original = view(), source = await captureMcpOperationSource(local.home, id);
  const originalView = (await local.host.inspectActions(user)).find(row => row.capability_id === target.capability_id)!;
  const held = await local.host.connectorMcp!.holdTool(originalView);
  assert.ok(held);
  assert.equal(original.operation, "query");
  const permissions = local.host.permissions!.service;
  const queue = new AgentReviewQueue({ permissions });
  t.after(() => queue.close());
  const toolPermission = async () => {
    const change = (await local.host.inspectActions(user)).find(row => row.capability_id === connectorMcpCapabilityId(id, "append"))!;
    const current = await local.host.holdMcpTool(change);
    assert.ok(current);
    return mcpToolPermission({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: ASSISTANT_PLUGIN_ID }, current.facts, true, false);
  };
  const before = await toolPermission();
  const granted = await permissions.recordGrant(user, { scope: { kind: "home" }, subjectKey: "assistant", capability: before.capability,
    origin: "explicit_grant", source: "approval_card", coverage: before.lasting!.coverage });
  const revision = withConnectorConnections(local.home, store => store.require(id).updated_at);
  const relogin = { ...input, connection_id: id, expected_revision: revision, token: "server-invalidated-token" };
  await assert.rejects(local.web.post(start, { ...relogin, endpoint: remote.endpoint + "/changed" }), { status: 400 });
  remote.rejectCurrentToken();
  const renewed = await local.web.post<{ connection_id: string }>(start, relogin);
  assert.equal(renewed.connection_id, id);
  assert.notEqual(withConnectorConnections(local.home, store => store.require(id).updated_at), revision);
  assert.equal((await captureMcpOperationSource(local.home, id)).identity, source.identity);
  held.assertCurrent();
  assert.deepEqual(await setting(), { enabled: true });
  assert.equal(view().action, original.action, "credential freshness does not replace a registration");
  const remembered = await queue.matchRule(await toolPermission(), false);
  assert.equal(remembered?.source.id, granted.grantId, "the same Home UPS rule answers after re-login");
  const inspect = () => local.web.post(`/api/settings/connectors/connections/${id}/mcp`, { action: "inspect" });
  optionalType = "number";
  await inspect();
  assert.equal((await queue.matchRule(await toolPermission(), false))?.source.id, granted.grantId, "an optional definition can change");
  const details = (change: object = {}) => local.web.post<import("@molis-ai/molis-work-contracts/services/connector-host").McpTrustDetails>(
    "/api/settings/connectors/methods/mcp/trust", { server_id: id, details: true, ...change });
  const first = await details();
  assert.deepEqual(first.reads, ["echo"]);
  assert.deepEqual(first.remembered, [{ tool: "append", grants: [granted.grantId] }]);
  // RB-P1-06: a grant group that changed since it was shown is a conflict with its own code, not a malformed request.
  await assert.rejects(details({ revoke: "append", grants: ["not-this-permission"] }), { status: 409, code: "actions.provider_changed" });
  assert.ok(await queue.matchRule(await toolPermission(), false));
  const revoked = await details({ revoke: "append", grants: first.remembered[0]!.grants, identity: first.identity });
  assert.deepEqual(revoked.remembered, []);
  assert.ok(revoked.ask.includes("append"));
  assert.equal(revoked.enabled, true);
  assert.equal(await queue.matchRule(await toolPermission(), false), undefined);
  const old = await permissions.recordGrant(user, { scope: { kind: "home" }, subjectKey: "assistant", capability: before.capability,
    origin: "explicit_grant", source: "approval_card", coverage: before.lasting!.coverage });
  requiredType = "number";
  await inspect();
  assert.equal(await queue.matchRule(await toolPermission(), false), undefined, "the required type changed behind the same reference");
  const expired = await details();
  assert.deepEqual(expired.remembered, [{ tool: "append", grants: [old.grantId], expired: true }]);
  assert.ok(expired.ask.includes("append"));
  const current = await toolPermission();
  const fresh = await permissions.recordGrant(user, { scope: { kind: "home" }, subjectKey: "assistant", capability: current.capability,
    origin: "explicit_grant", source: "approval_card", coverage: current.lasting!.coverage });
  await assert.rejects(details({ revoke: "append", grants: [old.grantId], identity: first.identity }), { status: 409, code: "actions.provider_changed" });
  const after = await details({ revoke: "append", expired: true, grants: [old.grantId], identity: first.identity });
  assert.deepEqual(after.remembered, [{ tool: "append", grants: [fresh.grantId] }]);
  assert.ok(!after.ask.includes("append"));
  assert.equal((await queue.matchRule(current, false))?.source.id, fresh.grantId);
  assert.equal(await queue.matchRule(before, false), undefined);
  const waiting = local.host.homeActionClient().invoke(user, target, { message: "before withdrawal" });
  const stopped = assert.rejects(waiting, { code: "actions.outcome_unknown" });
  await remote.called;
  assert.deepEqual(await setting(false), { enabled: false });
  remote.releaseCall();
  await stopped;
  assert.equal(view().operation, "command");
  assert.throws(held.assertCurrent, { code: "actions.provider_changed" });
  await assert.rejects(local.host.homeActionClient().invoke({ ...user, allowed_effects: ["read"] }, target, { message: "after withdrawal" }), { code: "actions.forbidden" });
  assert.equal(remote.stats().callCount, 1);
});

test("MCP explicit new authorization cannot replace an existing account binding", async () => {
  const temp = await home(), remote = await fixture({ token: "original-account-token" });
  const host = createConnectorMcpHost({ testServers: { github: { endpoint: remote.endpoint, auth: "either" } } });
  try {
    const original = await host.startMcpConnection(temp, { serviceId: "github", displayName: "Original", token: "original-account-token", origin: callbackOrigin });
    await assert.rejects(host.startMcpConnection(temp, { serviceId: "github", displayName: "Replacement", token: "other-account-token", connectionId: original.connectionId, origin: callbackOrigin }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.mcp-new" });
    assert.equal(connectorProtocolSecrets(temp, original.connectionId).get("access"), "original-account-token");
    await host.inspectMcpConnection(temp, original.connectionId);
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

// The pinned Feishu/Lark package is swapped for a fixture server that reports what it was started with; everything else is the Host's own start.
function larkChild(started: StdioMcpLaunch[]) {
  const fixtureServer = fileURLToPath(new URL("./fixtures/connector-stdio-server.ts", import.meta.url));
  return (launch: StdioMcpLaunch): StdioMcpLaunch => {
    started.push(launch);
    return { ...launch, args: ["--import", import.meta.resolve("tsx"), fixtureServer] };
  };
}

test("official Lark MCP stdio transport discovers and calls tools with environment credentials", async () => {
  const temp = await home(), started: StdioMcpLaunch[] = [];
  try {
    const host = createConnectorMcpHost({ declaredLaunch: larkChild(started) });
    const connected = asConnected(await host.startMcpConnection(temp, { serviceId: "feishu", displayName: "Tenant", clientId: "fixture-app", clientSecret: "fixture-secret", origin: callbackOrigin }));
    assert.equal(connected.tools?.[0]?.name, "read");
    const result = await host.callMcpConnectionTool(temp, connected.connectionId, "read", {});
    assert.match(JSON.stringify(result), /actual stdio response/u);
    assert.doesNotMatch(JSON.stringify(connected), /fixture-secret/u);
    // D5-01: setting up started one child and ended it; the calls after it share one child, kept open for the next use.
    const seen = async () => JSON.parse(((await host.callMcpConnectionTool(temp, connected.connectionId, "folder", {})) as { content: Array<{ text: string }> }).content[0]!.text) as { cwd: string; files: string[] };
    const folder = await seen();
    assert.equal(started.length, 2, "the calls on the connection start one child");
    assert.deepEqual(host.openMcpConnections(temp), [connected.connectionId]);
    assert.deepEqual(folder.files, [], "it works in an empty folder of its own, so there was no .env for it to read");
    assert.notEqual(folder.cwd, realpathSync(tmpdir()));
    withConnectorConnections(temp, store => store.disconnect(connected.connectionId));
    assert.deepEqual(host.openMcpConnections(temp), [], "disconnecting closes the open child at once");
    await waitFor(() => !existsSync(folder.cwd));
    await assert.rejects(host.inspectMcpConnection(temp, connected.connectionId), { code: "connector.mcp.disconnected", text_key: "workbench.connectors.error.disconnected" });
    assert.equal(started.length, 2, "and nothing starts it again");
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("the Host starts the Feishu/Lark child with the launch it built, and the child sees none of the Host's other variables", async t => {
  const temp = await home(), started: StdioMcpLaunch[] = [];
  // Establish the isolated Home's test vault before introducing the sentinel environment.
  const vault = connectorProtocolSecrets(temp, randomUUID());
  vault.put("client", "fixture-client");
  vault.delete("client");
  const hostSecrets = { MINIMAX_API_KEY: "minimax-secret", GITHUB_TOKEN: "github-secret", MOLIS_WORK_ENCRYPTION_KEY: "encryption-secret", MOLIS_WORK_TEXT_API_KEY: "text-secret" };
  const previous = Object.fromEntries(Object.keys(hostSecrets).map(name => [name, process.env[name]]));
  Object.assign(process.env, hostSecrets);
  t.after(() => { for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  const host = createConnectorMcpHost({ declaredLaunch: larkChild(started) });
  t.after(async () => { await host.closeMcpConnections(temp); rmSync(temp, { recursive: true, force: true }); });
  const connected = await host.startMcpConnection(temp, { serviceId: "feishu", displayName: "Tenant", clientId: "fixture-app", clientSecret: "fixture-secret", origin: callbackOrigin });
  const launch = started.at(-1)!;
  const feishu = catalogIntegrationManifest("feishu").connection_services![0]!.auth.methods.find(method => "stdio" in method);
  assert.ok(feishu && "stdio" in feishu);
  const expected = stdioMcpLaunch(feishu.stdio, { client_id: "fixture-app", client_secret: "fixture-secret", origin: "https://open.feishu.cn" });
  assert.deepEqual(launch.env, expected.env, "the launch environment is not merged with the Host's process.env");
  const answer = await host.callMcpConnectionTool(temp, connected.connectionId, "environment", {}) as { content: Array<{ text: string }> };
  const reported = JSON.parse(answer.content[0]!.text) as string[];
  for (const name of Object.keys(hostSecrets)) assert.equal(reported.includes(name), false, `${name} does not reach the child process`);
  for (const name of ["APP_ID", "APP_SECRET", "LARK_DOMAIN", "LARK_TOKEN_MODE"]) assert.equal(reported.includes(name), true, `${name} reaches the child process`);
});

test("official MCP OAuth flows through Host into Agent selections, refreshes, and revokes active access", async () => {
  const temp = await home(); const remote = await fixture({ oauth: true });
  let clock = Date.now();
  const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" } }, now: () => clock });
  let adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Official workspace", origin: callbackOrigin });
    const state = remote.authorize(started.authorizationUrl!);
    await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    assert.equal(connectorAuthorizationStatus(temp, started.authorizationId)?.status, "connected");
    const ports = createAgentConnectorPorts(temp, host.resolveMcpConnectionToken);
    await assert.rejects(ports.resolveMcpConnection(started.connectionId, remote.endpoint + "?other=1"), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.endpoint-mismatch" });
    adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.connector-agent-review", appVersion: "1.0.0" },
      reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }), storageRoot: join(temp, "runtime"), modelConfiguration: async () => null,
      resolveMcpConnection: ports.resolveMcpConnection, resolveCredential: (ref, _channel, control) => ports.resolveMcpCredential(ref, control), subscribeMcpConnections: ports.subscribeMcpConnections });
    const owner = { project_id: "review", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" };
    const library = adapter.mcpLibrary!;
    const saved = await library.save(owner, { expected_version: 0, label: "Notion tools", transport: "http", enabled: true, connect_timeout_ms: 5000, idle_timeout_ms: 5000,
      endpoint: remote.endpoint, auth: { kind: "connection", connection_id: started.connectionId } });
    await library.control(owner, saved.id, "connect");
    const tools = (await library.list(owner))[0]!.tools;
    assert.equal(tools[0]?.tool, "echo");
    assert.equal(remote.stats().callCount, 0, "authorization and discovery do not execute tools");
    const beforeRefresh = (await library.validate(owner, tools))[0]!;
    clock += 3_600_000;
    const afterRefresh = (await library.validate(owner, tools))[0]!;
    assert.equal(afterRefresh.connection_identity, beforeRefresh.connection_identity);
    assert.equal(remote.stats().refreshCount, 1);
    assert.ok(remote.stats().authorizationHeaders.includes("Bearer oauth-access-1"));
    assert.doesNotMatch(JSON.stringify(await library.list(owner)), /oauth-access|oauth-refresh/);
    // RAC2885: a cached Agent connection cannot survive the service's uninstall and reinstall.
    const registry = await homeIntegrationRegistry(temp), source = registry.mcpOwner("notion")!;
    registry.detach(source.plugin_id);
    new HomeServices(temp).uninstall(source.plugin_id);
    await startService(temp, "notion");
    // The account change can be observed before or after its cached connection closes.
    const stale = (error: unknown) => {
      if (!(error instanceof ActionError)) return false;
      if (error.code === "connector.request.changed") return error.kind === "conflict";
      return error.code === "agent.mcp_refused" && error.kind === "invalid"
        && (error.text_key === "workbench.agent-host.error.service-account-changed" || error.text_key === "workbench.agent-host.error.service-selection"
          || error.text_key === "workbench.agent-host.error.service-disconnected" || error.text_key === "common.service.reauth-required");
    };
    await assert.rejects(library.validate(owner, tools), stale);
    await library.control(owner, saved.id, "connect");
    await library.validate(owner, (await library.list(owner))[0]!.tools);
    withConnectorConnections(temp, store => store.disconnect(started.connectionId));
    await assert.rejects(library.validate(owner, tools), stale);
    assert.notEqual((await library.list(owner))[0]!.health, "connected");
  } finally { await adapter?.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("tools of a connection in 服务连接 are Home actions: listed once, then run through the shared service, logged and following the connection", { timeout: 60_000 }, async () => {
  const temp = await home(); const remote = await fixture();
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool, read: client.readMcpConnectionResource });
  const user: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use"] };
  const actions = localHost.homeActionClient();
  try {
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Desktop Figma", origin: callbackOrigin }));
    const id = connectorMcpCapabilityId(started.connectionId, "echo");
    assert.ok(isMcpToolCapability(id) && isMcpToolCapability(connectorMcpResourceCapabilityId(started.connectionId)) && !isMcpToolCapability("feed.sources.register"));
    assert.ok(!(await actions.discover(user)).some(view => view.capability_id === id), "nothing is registered before the tools are listed");
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    const view = (await actions.discover(user)).find(row => row.capability_id === id)!;
    assert.ok(view, "the listed tool is in the Home directory");
    assert.equal(view.provider.title, "Desktop Figma");
    assert.ok(view.action.audiences.includes("workflow") && view.action.audiences.includes("mcp"));
    assert.equal(view.availability.available, true);
    assert.equal(remote.stats().callCount, 0, "listing never calls a tool");
    const ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const result = await actions.invoke(user, ref, { message: "经由目录" }) as { content: unknown[] };
    assert.deepEqual(result.content, [{ type: "text", text: "经由目录" }]);
    assert.equal(remote.stats().callCount, 1);
    // Resources are read through the same directory, as a query (nothing is written, so the call log skips it).
    const readRef = (await actions.discover(user)).find(row => row.capability_id === connectorMcpResourceCapabilityId(started.connectionId))!;
    assert.equal(readRef.operation, "query");
    const resource = await actions.invoke(user, { capability_id: readRef.capability_id, provider_id: readRef.provider.provider_id }, { uri: "fixture://readme" }) as { contents: Array<{ text?: string }> };
    assert.equal(resource.contents[0]?.text, "Actual MCP resource");
    const logged = localHost.callLog!.list(null).find(row => row.capability_id === id)!;
    assert.equal(logged.ok, true); assert.equal(logged.provider_title, "Desktop Figma");
    await assert.rejects(actions.invoke({ ...user, permissions: [] }, ref, { message: "无权限" }), { code: "actions.forbidden" });
    assert.equal(remote.stats().callCount, 1, "a caller without the permission never reaches the server");
    // A restart brings the entry back from what was listed; nothing is called.
    const again = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool, read: client.readMcpConnectionResource });
    directory.close(); again.sync();
    assert.ok((await actions.discover(user)).some(row => row.capability_id === id));
    withConnectorConnections(temp, store => store.disconnect(started.connectionId));
    const offline = (await actions.discover(user)).find(row => row.capability_id === id)!;
    assert.equal(offline.availability.available, false);
    assert.partialDeepStrictEqual(offline.availability, { code: "actions.connection_unavailable",
      text_key: "workbench.connectors.error.named-disconnected", text_args: { name: "Desktop Figma" } });
    await assert.rejects(actions.invoke(user, ref, { message: "断开后" }), { code: "actions.connection_unavailable" });
    assert.equal(remote.stats().callCount, 1);
    again.close();
  } finally {
    directory.close();
    await localHost.close();
    await remote.close(); rmSync(temp, { recursive: true, force: true });
  }
});

test("W5-13-07 a connection the directory cannot register after a restart is written by its id; the others are still registered", { timeout: 60_000 }, async () => {
  const temp = await home(); const remote = await fixture();
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const open = () => createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool, read: client.readMcpConnectionResource });
  const directory = open();
  const user: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use"] };
  const entries: HostLogEntry[] = [];
  const restore = captureHostLog(entries);
  let again: ReturnType<typeof open> | undefined;
  try {
    const good = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Good", origin: callbackOrigin }));
    const bad = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Bad", origin: callbackOrigin }));
    directory.remember(good.connectionId, good.tools as ConnectorMcpTool[], good.resources);
    directory.remember(bad.connectionId, bad.tools as ConnectorMcpTool[], bad.resources);
    directory.close();
    // The copy a restart reads in `outbound_mcp_state`, with one connection's entry torn.
    withHomeTransaction(temp, OUTBOUND_MCP_HOME_TABLES, db => {
      db.prepare("UPDATE outbound_mcp_state SET payload_json = ? WHERE kind = 'connector_seen' AND scope_key = ?")
        .run(JSON.stringify({ tools: { length: 1 } }), bad.connectionId);
    });
    again = open(); again.sync();
    const listed = (await localHost.homeActionClient().discover(user)).map(view => view.capability_id);
    assert.ok(listed.includes(connectorMcpCapabilityId(good.connectionId, "echo")), "the readable connection is registered");
    assert.ok(!listed.includes(connectorMcpCapabilityId(bad.connectionId, "echo")));
    assert.deepEqual(entries.filter(entry => entry.event === "mcp_register_failed").map(entry => [entry.area, entry.fields]),
      [["connections", { connection_id: bad.connectionId }]], "the one that failed is named, not silently missing");
  } finally {
    restore(); again?.close(); directory.close();
    await localHost.close();
    await remote.close(); rmSync(temp, { recursive: true, force: true });
  }
});

for (const scenario of ["HTTP tool", "HTTP resource"] as const) test(`an exact MCP grant revoked during preparation blocks the ${scenario} request`, { timeout: 30_000 }, async () => {
  const temp = await home();
  let revoke: (() => Promise<void>) | undefined;
  const resource = scenario === "HTTP resource";
  const remote = await fixture({ beforeList: () => resource ? undefined : revoke?.(), beforeInitialize: () => resource ? revoke?.() : undefined });
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool, read: client.readMcpConnectionResource });
  try {
    // An outside client works from a space: its switch there enables it, and a Home-wide tool it may call is allowed at the Home.
    const space = await clientSpace(localHost, temp);
    const caller: ActionCallContext = { actor_id: "runtime:boundary", project_id: space.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:boundary" }, permissions: [] };
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Grant fixture", origin: callbackOrigin }));
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    const id = resource ? connectorMcpResourceCapabilityId(started.connectionId) : connectorMcpCapabilityId(started.connectionId, "echo");
    const ref = directory.reference(started.connectionId, id)!;
    const view = (await localHost.inspectActions(caller, space)).find(row => row.capability_id === id)!;
    const allow = (enabled: boolean) => allowClientActions(localHost, caller.actor_id, space.project_id, [view], enabled);
    await allow(true);
    const authorized = await authorizeMcpActions(localHost, caller, space);
    revoke = () => allow(false);
    await assert.rejects(authorized.service.invoke(authorized.context, ref, resource ? { uri: "fixture://readme" } : { message: "revoked" }), { code: "mcp.action_revoked" });
    assert.equal(remote.stats().callCount, 0, "no tools/call reached the real server");
    assert.equal(remote.stats().readCount, 0, "no resources/read reached the real server");
    revoke = undefined;
    await allow(true);
    const restored = await authorizeMcpActions(localHost, caller, space);
    await restored.service.invoke(restored.context, ref, resource ? { uri: "fixture://readme" } : { message: "restored" });
    assert.equal(resource ? remote.stats().readCount : remote.stats().callCount, 1, "regrant recovers without reconnecting or replacing the reference");
  } finally { directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("D-22 connector tools require server trust, conflicts and missing hints still need approval", { timeout: 30_000 }, async () => {
  const temp = await home();
  const shape = { type: "object" as const, properties: { message: { type: "string" } }, required: ["message"] };
  const remote = await fixture({ tools: () => [
    // Only the trusted annotation matters, even for a misleading name.
    { name: "delete_preview", inputSchema: shape, annotations: { readOnlyHint: true, idempotentHint: true } },
    { name: "conflict", inputSchema: shape, annotations: { readOnlyHint: true, destructiveHint: true } },
    { name: "send", inputSchema: shape, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } },
    { name: "echo", inputSchema: shape },
    { name: "tidy", inputSchema: shape, annotations: { destructiveHint: false, openWorldHint: false } },
    { name: "post", inputSchema: shape, annotations: { destructiveHint: false } },
    { name: "purge", inputSchema: shape, annotations: { destructiveHint: true } },
  ] });
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool });
  const user: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use"] };
  try {
    const started = await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Hints fixture", origin: callbackOrigin });
    assert.ok("tools" in started, "a server without authorization connects at once");
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    let views = await localHost.homeActionClient().discover(user);
    const view = (tool: string) => views.find(row => row.capability_id === connectorMcpCapabilityId(started.connectionId, tool))!;
    const tools = ["delete_preview", "echo", "tidy", "post", "purge", "conflict", "send"];
    const effects = ["destructive", "local_write", "external_send", "destructive", "destructive", "external_send"];
    assert.deepEqual(tools.map(tool => [view(tool).operation, view(tool).action.effect]),
      ["destructive", ...effects].map(effect => ["command", effect]));
    assert.equal(readConnectorMcpSeen(temp)[started.connectionId]!.tools[0]?.annotations?.idempotentHint, true);
    const permissions = localHost.permissions!.service;
    const config = withConnectorProtocols(temp, store => store.get<McpConfiguration>(started.connectionId), true)!;
    const grant = { scope: { kind: "home" }, subjectKey: `mcp:${started.connectionId}`, capability: capability.mcpTrustAnnotations,
      origin: "explicit_grant", source: "ui_toggle", coverage: { identity: mcpConnectionIdentity(config) } } as const;
    await assert.rejects(permissions.recordGrant({ principal: { kind: "assistant" }, project_id: null }, grant), { code: "actions.forbidden" });
    const { grantId } = await permissions.recordGrant(user, grant);
    directory.sync();
    views = await localHost.homeActionClient().discover(user);
    assert.deepEqual(tools.map(tool => [view(tool).operation, view(tool).action.effect]),
      [["query", "read"], ...effects.map(effect => ["command", effect])]);
    // A tool that says nothing about itself is asked before use and is out of a plugin's reach, like any irreversible action.
    assert.equal(isIrreversible(view("echo").action.effect), true);
    // Before P3 only: a plugin cannot reach an unannotated or destructive tool. At P3 the P line drops this exclusion from
    // actionReachesAudience and check() step 5 asks the person instead (allow lasting, revocable); this assertion changes with it.
    assert.equal(actionReachesAudience(view("echo").action, "plugin"), false);
    assert.equal(actionReachesAudience(view("purge").action, "plugin"), false);
    assert.equal(actionReachesAudience(view("delete_preview").action, "plugin"), true);
    // A new listing whose annotations changed updates the action's effect in the directory.
    const relisted = (started.tools as ConnectorMcpTool[]).map(tool => tool.name === "echo" ? { ...tool, annotations: { readOnlyHint: true } } : tool);
    directory.remember(started.connectionId, relisted);
    const after = (await localHost.homeActionClient().discover(user)).find(row => row.capability_id === connectorMcpCapabilityId(started.connectionId, "echo"))!;
    assert.equal(after.action.effect, "read");
    await permissions.revoke(user, grantId);
    views = await localHost.homeActionClient().discover(user);
    assert.deepEqual([view("echo").operation, view("delete_preview").operation], ["command", "command"]);
    assert.equal(remote.stats().callCount, 0, "listing never calls a tool");
  } finally { directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("online MCP contract changes replace the directory snapshot, refuse the stale reference, and keep the person's allow for the new version", { timeout: 30_000 }, async () => {
  const temp = await home(); let changed = false;
  const remote = await fixture({ tools: () => [{ name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" }, ...(changed ? { mode: { type: "string" } } : {}) }, required: ["message"] } }] });
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  let directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool });
  try {
    const space = await clientSpace(localHost, temp);
    const caller: ActionCallContext = { actor_id: "runtime:shape", project_id: space.project_id, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:shape" }, permissions: [] };
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Shape fixture", origin: callbackOrigin }));
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    const id = connectorMcpCapabilityId(started.connectionId, "echo"), ref = directory.reference(started.connectionId, id)!;
    const view = (await localHost.inspectActions(caller, space)).find(row => row.capability_id === id)!;
    await allowClientActions(localHost, caller.actor_id, space.project_id, [view]);
    const authorized = await authorizeMcpActions(localHost, caller, space);
    changed = true;
    await assert.rejects(authorized.service.invoke(authorized.context, ref, { message: "stale" }), { code: "actions.provider_changed" });
    assert.equal(remote.stats().callCount, 0);
    const next = directory.reference(started.connectionId, id)!;
    assert.equal(next.capability_id, ref.capability_id);
    const updated = (await localHost.inspectActions(caller, space)).find(row => row.capability_id === id)!;
    assert.ok((updated.action.input_schema.properties as Record<string, unknown>).mode);
    // The person's allow names the action, not its version (batch 113 P3a): the new contract is called on it, by its new reference.
    const granted = await authorizeMcpActions(localHost, caller, space);
    await granted.service.invoke(granted.context, next, { message: "new contract" });
    assert.equal(remote.stats().callCount, 1);
    directory.close();
    directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool });
    directory.sync();
    assert.deepEqual(directory.reference(started.connectionId, id), next, "the updated snapshot and version survive restart");
  } finally { directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("ASC-03 ASC-13 ASC-31 PA-MCP-01: MCP header annotations keep value constraints and unsupported contracts never dispatch", { timeout: 30_000 }, async () => {
  const declared: FixtureTool["inputSchema"] = { type: "object", properties: {
    owner: { type: "string", enum: ["molis-ai"], "x-mcp-header": "owner" },
    repo: { type: "string", "x-mcp-header": "repo" }, message: { type: "string", minLength: 1 },
    "x-mcp-header": { type: "string" },
  }, required: ["owner", "repo", "message"] };
  const rejected: FixtureTool["inputSchema"][] = [
    { type: "object", properties: { value: { type: "string", "x-unrecognized-constraint": true } } },
    { type: "object", properties: { value: { type: "string", "x-mcp-header": "bad\r\nheader" } } },
    { type: "object", properties: { value: { type: "object", "x-mcp-header": "value" } } },
    { type: "object", properties: { a: { type: "string", "x-mcp-header": "Owner" }, b: { type: "string", "x-mcp-header": "owner" } } },
    { type: "object", properties: { nested: { type: "object", properties: { value: { type: "string", "x-mcp-header": "value" } } } } },
  ];
  const temp = await home(), original = structuredClone(declared);
  const remote = await fixture({ tools: () => [{ name: "annotated", inputSchema: declared }, ...rejected.map((inputSchema, i) => ({ name: `refused_${i}`, inputSchema }))] });
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use"] };
  const actions = localHost.homeActionClient();
  try {
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Parameter annotations", origin: callbackOrigin }));
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    const ref = directory.reference(started.connectionId, connectorMcpCapabilityId(started.connectionId, "annotated"))!;
    const valid = { owner: "molis-ai", repo: "molis-life", message: "actual response", "x-mcp-header": "a literal data property" };
    for (const input of [{ repo: "molis-life", message: "missing owner" }, { ...valid, owner: 7 }, { ...valid, owner: "another-owner" },
      { ...valid, message: "" }]) await assert.rejects(actions.invoke(caller, ref, input), { code: "actions.input_invalid" });
    assert.equal(remote.stats().callCount, 0, "value constraints reject before the real HTTP tool handler");
    for (let i = 0; i < rejected.length; i++) {
      const refused = directory.reference(started.connectionId, connectorMcpCapabilityId(started.connectionId, `refused_${i}`))!;
      await assert.rejects(actions.invoke(caller, refused, {}), { code: "actions.schema_unsupported" });
    }
    assert.equal(remote.stats().callCount, 0, "unrecognized or invalid annotations cannot make a tool callable");
    assert.deepEqual(await actions.invoke(caller, ref, valid), { content: [{ type: "text", text: "actual response" }] });
    assert.equal(remote.stats().callCount, 1);
    // W1-b: a field the tool does not declare is dropped before the call, so the tool is asked exactly what it was asked above.
    assert.deepEqual(await actions.invoke(caller, ref, { ...valid, extra: true }), { content: [{ type: "text", text: "actual response" }] });
    assert.equal(remote.stats().callCount, 2);
    const snapshot = readConnectorMcpSeen(temp);
    assert.deepEqual(snapshot[started.connectionId]!.tools.find(tool => tool.name === "annotated")?.input_schema, original);
    assert.deepEqual(declared, original, "transport metadata remains on the original discovery contract");
    assert.equal(existsSync(join(temp, "config/connector-mcp-tools.json")), false, "SLIM-09 legacy connector-mcp-tools.json is retired");
    assert.equal(existsSync(join(temp, "config/connector-mcp-actions.json")), false, "SLIM-09 legacy connector-mcp-actions.json is retired");
  } finally { directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("an unsupported MCP contract stays unavailable beside healthy tools and recovers after rediscovery", { timeout: 30_000 }, async () => {
  const temp = await home(); let supported = false, reversed = false;
  const remote = await fixture({ tools: () => { const tools: FixtureTool[] = [
    { name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
    { name: "future", inputSchema: { ...(!supported ? { $schema: "https://json-schema.org/draft/2019-09/schema" } : {}), type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
  ]; return reversed ? tools.reverse() : tools; } });
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use"] };
  const actions = localHost.homeActionClient();
  try {
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Mixed contracts", origin: callbackOrigin }));
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    const id = connectorMcpCapabilityId(started.connectionId, "future"), ref = directory.reference(started.connectionId, id)!;
    const bad = (await actions.discover(caller)).find(row => row.capability_id === id)!;
    assert.equal(bad.availability.available, false);
    assert.equal(bad.availability.available ? "" : bad.availability.code, "actions.schema_unsupported");
    await assert.rejects(actions.invoke(caller, ref, {}), { code: "actions.schema_unsupported" });
    assert.equal(remote.stats().callCount, 0);
    const healthy = directory.reference(started.connectionId, connectorMcpCapabilityId(started.connectionId, "echo"))!;
    reversed = true;
    await actions.invoke(caller, healthy, { message: "healthy" });
    assert.equal(remote.stats().callCount, 1, "a bad schema does not disable other tools on the server");
    assert.deepEqual(directory.reference(started.connectionId, healthy.capability_id), healthy, "list order does not replace a tool's identity");
    supported = true;
    const inspected = await client.inspectMcpConnection(temp, started.connectionId);
    directory.remember(started.connectionId, inspected.tools, inspected.resources);
    const next = directory.reference(started.connectionId, id)!;
    assert.equal(next.capability_id, ref.capability_id);
    await assert.rejects(actions.invoke(caller, next, {}), { code: "actions.input_invalid" });
    await actions.invoke(caller, next, { message: "recovered" });
    assert.equal(remote.stats().callCount, 2);
  } finally { directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("a server that lists another tool while one tool is being called does not fail that call: only what changed is replaced", { timeout: 30_000 }, async () => {
  const temp = await home(); let extra = false;
  const echo = { name: "echo", description: "Echo an explicit input", inputSchema: { type: "object" as const, properties: { message: { type: "string" } }, required: ["message"] } };
  const remote = await fixture({ tools: () => extra ? [echo, { name: "search", description: "Another tool", inputSchema: { type: "object" as const } }] : [echo] });
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool });
  const caller: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use"] };
  const actions = localHost.homeActionClient();
  try {
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Growing server", origin: callbackOrigin }));
    directory.remember(started.connectionId, started.tools as ConnectorMcpTool[], started.resources);
    const id = connectorMcpCapabilityId(started.connectionId, "echo"), ref = directory.reference(started.connectionId, id)!;
    // The call lists the server's tools first, as it always does, and now finds one more.
    extra = true;
    assert.deepEqual(await actions.invoke(caller, ref, { message: "unchanged tool" }), { content: [{ type: "text", text: "unchanged tool" }] });
    assert.equal(remote.stats().callCount, 1, "the call reached the server instead of failing before dispatch");
    assert.deepEqual(directory.reference(started.connectionId, id), ref, "the unchanged tool keeps its registration and version");
    assert.ok((await actions.discover(caller)).some(row => row.capability_id === connectorMcpCapabilityId(started.connectionId, "search")), "the new tool joined the directory");
    // A tool the server stops offering leaves the directory; the others stay.
    extra = false;
    const inspected = await client.inspectMcpConnection(temp, started.connectionId);
    directory.remember(started.connectionId, inspected.tools, inspected.resources);
    assert.equal(directory.reference(started.connectionId, connectorMcpCapabilityId(started.connectionId, "search")), undefined);
    assert.deepEqual(directory.reference(started.connectionId, id), ref);
    assert.ok(!(await actions.discover(caller)).some(row => row.capability_id === connectorMcpCapabilityId(started.connectionId, "search")));
  } finally { directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

for (const authentication of ["none", "bearer", "oauth"] as const) {
  test(`ASC-05 custom MCP ${authentication} discovers and calls without a preset`, async () => {
    const temp = await home(), remote = await fixture({ oauth: authentication === "oauth",
      ...(authentication === "bearer" ? { token: "fixture-custom-bearer" } : {}) });
    const host = createConnectorMcpHost(), restarted = createConnectorMcpHost();
    try {
      const started = await host.startMcpConnection(temp, { serviceId: "mcp-bearer", displayName: "Company knowledge", endpoint: remote.endpoint, origin: callbackOrigin,
        authentication, ...(authentication === "bearer" ? { token: "fixture-custom-bearer" } : {}) });
      const connected = "authorizationUrl" in started && started.authorizationUrl ? await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl), code: "valid-code", origin: callbackOrigin }) : asConnected(started);
      assert.equal(connected.tools?.[0]?.name, "echo");
      const answer = await restarted.callMcpConnectionTool(temp, started.connectionId, "echo", { message: "custom-result" });
      assert.deepEqual(answer.content, [{ type: "text", text: "custom-result" }]);
      assert.equal(remote.stats().callCount, 1);
      await assert.rejects(restarted.resolveMcpConnectionToken(temp, started.connectionId, remote.endpoint + "?other=1"), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.endpoint-mismatch" });
    } finally { await restarted.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
  });
}

test("124-2: a typed address whose server asks for OAuth goes to that sign-in without the person choosing how", async () => {
  const temp = await home(), remote = await fixture({ oauth: true }), host = createConnectorMcpHost();
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "mcp-bearer", displayName: "Undecided", endpoint: remote.endpoint, origin: callbackOrigin });
    assert.ok("authorizationUrl" in started && started.authorizationUrl);
    await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl), code: "valid-code", origin: callbackOrigin });
    assert.deepEqual((await host.callMcpConnectionTool(temp, started.connectionId, "echo", { message: "signed in" })).content, [{ type: "text", text: "signed in" }]);
  } finally { await host.closeMcpConnections(temp); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("ASC-22 custom MCP rejects credentials in URLs, nonlocal HTTP and substituted preset endpoints", async () => {
  const temp = await home(), host = createConnectorMcpHost();
  try {
    for (const endpoint of ["http://192.168.1.5/mcp", "file:///private/mcp", "https://user:secret@example.test/mcp", "https://example.test/mcp?token=private", "https://example.test/mcp#private"]) {
      await assert.rejects(host.startMcpConnection(temp, { serviceId: "mcp-bearer", displayName: "Rejected", endpoint, authentication: "none", origin: callbackOrigin }), { code: "connector.mcp.configuration" });
    }
    await assert.rejects(host.startMcpConnection(temp, { serviceId: "notion", displayName: "Rejected", endpoint: "https://example.test/mcp", origin: callbackOrigin }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.endpoint-official" });
    assert.deepEqual(withConnectorConnections(temp, store => store.list()), []);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test("ASC-12 ASC-14: enabling a Home MCP checks the server and refreshes changed capabilities without running a tool", async () => {
  const temp = await home(); let extra = false;
  const remote = await fixture({ tools: () => [
    { name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" } } } },
    ...(extra ? [{ name: "new_tool", inputSchema: { type: "object" as const, properties: {} } }] : []),
  ] });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const caller: ActionCallContext = { actor_id: "assistant:check", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: [CONNECTOR_MANAGEMENT_READ, CONNECTOR_MANAGEMENT_WRITE, "mcp:external", "connections:use"] };
  try {
    const started = await createConnectorMcpHost().startMcpConnection(temp, { serviceId: "mcp-bearer", displayName: "Refresh fixture",
      endpoint: remote.endpoint, authentication: "none", origin: callbackOrigin });
    const client = localHost.homeActionClient();
    await client.invoke(caller, connectorManagementActions.check, { connection_id: started.connectionId });
    await client.invoke(caller, connectorManagementActions.control, { connection_id: started.connectionId, action: "disable" });
    const before = remote.stats().initializationCount;
    extra = true;
    const enabled = await client.invoke(caller, connectorManagementActions.control, { connection_id: started.connectionId, action: "enable" }) as { verification: { available: boolean } };
    assert.equal(enabled.verification.available, true);
    assert.ok(remote.stats().initializationCount > before, "enable made a fresh connection check");
    assert.ok((await client.discover(caller)).some(row => row.action.title === "new_tool" && row.availability.available));
    assert.equal(remote.stats().callCount, 0, "refresh does not run business tools");
  } finally { await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});


for (const authentication of ["none", "oauth"] as const) test(`Decision 70 / SLIM-04: ${authentication} MCP activates immediately on completion and joins the capability directory`, async t => {
  const local = await openTestHome(t);
  const remote = await fixture({ oauth: authentication === "oauth" });
  try {
    const caller: ActionCallContext = { actor_id: "intent-user", runtime_session_id: "mcp-intent", audience: "agent", principal: { kind: "assistant" }, project_id: null,
      permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
    const input = { service_id: "mcp-bearer", method: "mcp", display_name: "Direct MCP", endpoint: remote.endpoint, authentication };
    const client = local.host.homeActionClient();
    const request = await client.invoke(caller, connectorSetupAction, input) as { authorization_id: string };
    const started = await local.web.post<{ connection_id: string; authorization_url?: string }>("/api/settings/connectors/methods/mcp/start", { ...input, setup_id: request.authorization_id });
    if (authentication === "oauth") {
      const state = remote.authorize(started.authorization_url!);
      await local.web.post("/api/settings/connectors/methods/mcp/complete", { returned_url: `${local.origin}/api/settings/connectors/methods/mcp/callback?state=${state}&code=valid-code` });
    }
    const status = connectorAuthorizationStatus(local.home, request.authorization_id);
    assert.equal(status?.status, "connected");
    assert.equal(withConnectorConnections(local.home, store => store.list()).length, 1);
    assert.equal(remote.stats().callCount, 0);
    const reference = local.host.connectorMcp!.reference(status!.connection_id, connectorMcpCapabilityId(status!.connection_id, "echo"));
    assert.ok(reference, "activating refreshes the common capability directory");
    assert.deepEqual(await client.invoke(caller, reference, { message: "Direct activation" }), { content: [{ type: "text", text: "Direct activation" }] });
    assert.equal(remote.stats().callCount, 1);
  } finally { await remote.close(); }
});

test("ASC-05 ASC-08 ASC-09: protected prepared MCP requests preserve authentication and discover callable tools", async t => {
  for (const authentication of ["none", "bearer", "oauth"] as const) {
    await t.test(authentication, async t => {
      const local = await openTestHome(t), remote = await fixture({ oauth: authentication === "oauth", ...(authentication === "bearer" ? { token: "fixture-private-mcp" } : {}) });
      try {
        const caller: ActionCallContext = { actor_id: "assistant:setup", runtime_session_id: "setup-mcp", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
        const input = { service_id: "mcp-bearer", method: "mcp", display_name: "Custom knowledge", endpoint: remote.endpoint, authentication };
        const prepared = await local.host.homeActionClient().invoke(caller, connectorSetupAction, input) as { authorization_id: string; url: string };
        const html = await (await fetch(local.origin + prepared.url)).text();
        assert.match(html, new RegExp(`value="${authentication}" selected`));
        assert.doesNotMatch(html, /fixture-private-mcp/);
        await assert.rejects(local.web.post("/api/settings/connectors/methods/mcp/start", { ...input, endpoint: remote.endpoint + "/changed", setup_id: prepared.authorization_id }), { status: 400 });
        const started = await local.web.post<{ connection_id: string; authorization_id: string; authorization_url?: string }>("/api/settings/connectors/methods/mcp/start", { ...input, setup_id: prepared.authorization_id, ...(authentication === "bearer" ? { token: "fixture-private-mcp" } : {}) });
        assert.equal(started.authorization_id, prepared.authorization_id);
        if (authentication === "oauth") {
          const pendingPage = await (await fetch(local.origin + prepared.url)).text();
          assert.ok(pendingPage.includes(remote.localOrigin + "/authorize"));
          const state = remote.authorize(started.authorization_url!);
          const returned = `${local.origin}/api/settings/connectors/methods/mcp/callback?state=${state}&code=valid-code`;
          await local.web.post("/api/settings/connectors/methods/mcp/complete", { returned_url: returned });
          await assert.rejects(local.web.post("/api/settings/connectors/methods/mcp/complete", { returned_url: returned }), { status: 401 });
        }
        const result = await local.host.homeActionClient().invoke(caller, connectorManagementActions.authorization, { authorization_id: prepared.authorization_id }) as { status: string; connection_id: string };
        assert.equal(result.status, "connected");
        // BL-1051: the public view remembers the selected mode after authorization, without protocol secrets.
        const { connections } = await bindActionClient(local.host.homeActionClient(), () => caller).invoke(connectorManagementActions.list, { service_id: "mcp-bearer" });
        const view = connections.find(row => row.connection_id === result.connection_id);
        assert.ok(view && view.source !== "project_mcp");
        assert.equal(view.mcp_authentication, authentication);
        assert.equal(view.mcp_endpoint, remote.endpoint);
        assert.doesNotMatch(JSON.stringify(view), /fixture-private-mcp|credential_ref|refresh_ref|client_secret|access_token/);
        const reference = local.host.connectorMcp!.reference(result.connection_id, connectorMcpCapabilityId(result.connection_id, "echo"));
        assert.ok(reference);
        const called = await local.host.homeActionClient().invoke(caller, reference, { message: "Prepared and actually called" });
        assert.deepEqual(called, { content: [{ type: "text", text: "Prepared and actually called" }] });
        assert.equal(remote.stats().callCount, 1);
        assert.equal(withConnectorConnections(local.home, store => store.list()).length, 1);
      } finally { await remote.close(); }
    });
  }
});

test("ASC-10 ASC-17: a real MCP error reply is a failed business call while a deleted tool sends no new call", async t => {
  const local = await openTestHome(t); let present = true;
  const remote = await fixture({ toolError: true, tools: () => present ? [{ name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } }] : [] });
  const caller: ActionCallContext = { actor_id: "status-user", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
  try {
    const started = await local.web.post<{ connection_id: string }>("/api/settings/connectors/methods/mcp/start", { service_id: "mcp-bearer", display_name: "Status MCP", endpoint: remote.endpoint, authentication: "none" });
    const status = async () => {
      const result = await local.host.homeActionClient().invoke(caller, connectorManagementActions.list, {}) as { connections: Array<{ connection_id: string; status: { connectivity: { state: string }; authorization: { service: { state: string } }; last_call?: { outcome: string } } }> };
      return result.connections.find(row => row.connection_id === started.connection_id)!.status;
    };
    assert.equal((await status()).connectivity.state, "connected"); assert.equal((await status()).authorization.service.state, "not-required");
    assert.equal((await status()).last_call, undefined); assert.equal(remote.stats().callCount, 0);
    const ref = local.host.connectorMcp!.reference(started.connection_id, connectorMcpCapabilityId(started.connection_id, "echo"))!;
    await local.host.homeActionClient().invoke(caller, ref, { message: "Business refusal" });
    const failed = (await status()).last_call;
    assert.equal(failed?.outcome, "failed"); assert.equal((await status()).connectivity.state, "connected"); assert.equal(remote.stats().callCount, 1);
    present = false;
    await assert.rejects(local.host.homeActionClient().invoke(caller, ref, { message: "Never sent" }), { code: "actions.provider_changed" });
    assert.equal(remote.stats().callCount, 1); assert.deepEqual((await status()).last_call, failed);
  } finally { await remote.close(); }
});

test("ASC-58: an MCP call's run of failures counts only what the server did not answer, and only a call that goes through ends it", async t => {
  const local = await openTestHome(t); let failure: "jsonrpc" | 503 | undefined;
  const remote = await fixture({ callFailure: () => failure });
  const caller: ActionCallContext = { actor_id: "status-user", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
  try {
    const started = await local.web.post<{ connection_id: string }>("/api/settings/connectors/methods/mcp/start", { service_id: "mcp-bearer", display_name: "Counted MCP", endpoint: remote.endpoint, authentication: "none" });
    const lastCall = async () => {
      const result = await local.host.homeActionClient().invoke(caller, connectorManagementActions.list, {}) as { connections: Array<{ connection_id: string; status: { connectivity: { state: string }; last_call?: { outcome: string; failures?: number; failure_class?: string } } }> };
      return result.connections.find(row => row.connection_id === started.connection_id)!.status;
    };
    const ref = local.host.connectorMcp!.reference(started.connection_id, connectorMcpCapabilityId(started.connection_id, "echo"))!;
    const call = () => local.host.homeActionClient().invoke(caller, ref, { message: "Counted" }).catch((error: unknown) => error);
    // The server answered with a JSON-RPC error: the call failed for its own reason, nothing is counted.
    failure = "jsonrpc";
    await call(); await call();
    assert.deepEqual([(await lastCall()).last_call?.outcome, (await lastCall()).last_call?.failures], ["unknown", undefined]);
    // The call's request got a 503: the server did not answer it. Listing the tools before each call still goes through, and that no
    // longer ends the run: two calls are two failures.
    failure = 503;
    await call(); await call();
    const failing = await lastCall();
    assert.deepEqual([failing.last_call?.failures, failing.last_call?.failure_class, failing.connectivity.state], [2, "unavailable", "failed"]);
    // A JSON-RPC answer ends the run; a call that goes through does too.
    failure = "jsonrpc"; await call();
    assert.equal((await lastCall()).last_call?.failures, undefined);
    failure = 503; await call();
    failure = undefined; await call();
    assert.deepEqual([(await lastCall()).last_call?.outcome, (await lastCall()).last_call?.failures], ["succeeded", undefined]);
    assert.equal(remote.stats().callCount, 7);
  } finally { await remote.close(); }
});

test("APR-11: a real MCP write without its required structured result stays unknown", async t => {
  const local = await openTestHome(t);
  const remote = await fixture({ tools: () => [{ name: "echo", inputSchema: { type: "object", properties: { message: { type: "string" } } },
    outputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } }] });
  t.after(() => remote.close());
  const started = await local.web.post<{ connection_id: string }>("/api/settings/connectors/methods/mcp/start", {
    service_id: "mcp-bearer", display_name: "Unconfirmed write", endpoint: remote.endpoint, authentication: "none",
  });
  const ref = local.host.connectorMcp!.reference(started.connection_id, connectorMcpCapabilityId(started.connection_id, "echo"))!;
  const caller: ActionCallContext = { actor_id: "status-user", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
  const actions = local.host.homeActionClient();
  await assert.rejects(actions.invoke(caller, ref, { message: "The server accepted this" }), { code: "actions.outcome_unknown" });
  const connections = await actions.invoke(caller, connectorManagementActions.list, {}) as { connections: Array<{ connection_id: string; status: { last_call?: { outcome: string } } }> };
  assert.equal(connections.connections.find(row => row.connection_id === started.connection_id)?.status.last_call?.outcome, "unknown");
  assert.equal(remote.stats().callCount, 1);
});

test("ASC-05 ASC-09 ASC-12: prepared anonymous HTTP executes once without a form and leaves the external service running", async t => {
  const local = await openTestHome(t), remote = await fixture();
  t.after(() => remote.close());
  const caller: ActionCallContext = { actor_id: "assistant:anonymous", runtime_session_id: "anonymous-setup", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
  const client = local.host.homeActionClient();
  const prepared = { authorization_id: (await client.invoke(caller, connectorSetupAction, { service_id: "mcp-bearer", method: "mcp", display_name: "Existing service", endpoint: remote.endpoint, authentication: "none" }) as { authorization_id: string }).authorization_id };
  for (const change of [{ actor_id: "someone-else" }, { runtime_session_id: "other-session" }]) {
    await assert.rejects(client.invoke({ ...caller, ...change }, connectorSetupExecuteAction, prepared), { code: "connector.setup.foreign_request" });
  }
  await assert.rejects(client.invoke({ ...caller, project_id: "other-project" }, connectorSetupExecuteAction, prepared), { code: "actions.scope_mismatch" });
  await assert.rejects(client.invoke({ ...caller, permissions: [] }, connectorSetupExecuteAction, prepared), { code: "actions.forbidden" });
  assert.equal(remote.stats().initializationCount, 0);
  const attempts = await Promise.allSettled([client.invoke(caller, connectorSetupExecuteAction, prepared), client.invoke(caller, connectorSetupExecuteAction, prepared)]);
  assert.ok(attempts.some(item => item.status === "fulfilled"));
  const connected = await client.invoke(caller, connectorManagementActions.authorization, prepared) as { status: string; connection_id: string };
  assert.equal(connected.status, "connected");
  assert.equal(withConnectorConnections(local.home, store => store.list()).length, 1);
  const starts = remote.stats().initializationCount;
  assert.equal((await client.invoke(caller, connectorSetupExecuteAction, prepared) as { connection_id: string }).connection_id, connected.connection_id);
  assert.equal(remote.stats().initializationCount, starts);
  const reference = local.host.connectorMcp!.reference(connected.connection_id, connectorMcpCapabilityId(connected.connection_id, "echo"))!;
  assert.deepEqual(await client.invoke(caller, reference, { message: "Read through the real directory" }), { content: [{ type: "text", text: "Read through the real directory" }] });
  assert.equal(remote.stats().callCount, 1);
  await local.close(); await local.host.close();
  const restarted = new MolisWorkLocalHost({ homeDirectory: local.home });
  try {
    assert.deepEqual(await restarted.homeActionClient().invoke(caller, reference, { message: "Restored connection" }), { content: [{ type: "text", text: "Restored connection" }] });
    await restarted.homeActionClient().invoke(caller, connectorManagementActions.control, { connection_id: connected.connection_id, action: "disable" });
    await assert.rejects(restarted.homeActionClient().invoke(caller, reference, { message: "Must not be sent" }), { code: "actions.connection_unavailable" });
    assert.equal(remote.stats().callCount, 2);
  } finally { await restarted.close(); }
  assert.equal((await fetch(remote.localOrigin)).status, 405, "the external service remains available after Host shutdown and disable");
});

for (const interruption of ["cancel", "revoke", "close"] as const) test(`S-37 ASC-35: anonymous setup ${interruption} during discovery never activates a late connection`, async t => {
  const local = await openTestHome(t), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const remote = await fixture({ beforeList: async () => { entered.resolve(); await release.promise; } });
  t.after(() => remote.close());
  let granted = true;
  const caller: ActionCallContext = { actor_id: "assistant:anonymous", runtime_session_id: "anonymous-setup", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ], assert_authority_current: () => { if (!granted) throw new Error("test grant revoked"); } };
  const client = local.host.homeActionClient();
  const prepared = { authorization_id: (await client.invoke(caller, connectorSetupAction, { service_id: "mcp-bearer", method: "mcp", display_name: "Interrupted service", endpoint: remote.endpoint, authentication: "none" }) as { authorization_id: string }).authorization_id };
  const executing = client.invoke(caller, connectorSetupExecuteAction, prepared);
  const settled = Promise.allSettled([executing]);
  await entered.promise;
  let closing: Promise<void> | undefined;
  if (interruption === "cancel") await client.invoke(caller, connectorManagementActions.cancel, prepared);
  if (interruption === "revoke") granted = false;
  if (interruption === "close") closing = local.host.close();
  release.resolve();
  const result = (await settled)[0]!;
  if (closing) await closing;
  assert.equal(result.status, "rejected");
  assert.deepEqual(withConnectorConnections(local.home, store => store.list()), []);
  assert.equal(remote.stats().callCount, 0);
});

test("S-37 ASC-08 ASC-14: anonymous execution does not collect credentials", async t => {
  const local = await openTestHome(t), remote = await fixture();
  t.after(() => remote.close());
  const caller: ActionCallContext = { actor_id: "assistant:anonymous", runtime_session_id: "anonymous-setup", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ] };
  const client = local.host.homeActionClient();
  for (const method of ["token", "oauth", "cli", "mcp"] as const) {
    const prepared = { authorization_id: (await client.invoke(caller, connectorSetupAction, { service_id: "github", method, display_name: method, ...(method === "mcp" ? { authentication: "bearer" } : {}) }) as { authorization_id: string }).authorization_id };
    assert.deepEqual(await client.invoke(caller, connectorSetupExecuteAction, prepared), { status: "needs_person", ...prepared, url: `/settings/connections?setup=${prepared.authorization_id}` });
    // W1-b: a token written into the input is not in the contract, so it is dropped (C-02: a secret only enters through the protected
    // form). The anonymous call is told to hand over to the person exactly as without it, and the token is written nowhere.
    assert.deepEqual(await client.invoke(caller, connectorSetupExecuteAction, { authorization_id: prepared.authorization_id, token: "forbidden-input-value" }),
      { status: "needs_person", ...prepared, url: `/settings/connections?setup=${prepared.authorization_id}` });
  }
  assertWrittenNowhere(local.home, "forbidden-input-value");
  assert.deepEqual(withConnectorConnections(local.home, store => store.list()), []);
});

// RAC-2416: `constructor` and `__proto__` are not official MCP services; the prototype chain must not answer for the server table, and
// starting a connection under them is refused exactly as an unregistered service is (the host already imports this module).
test("RAC-2416 a service id that names a prototype member has no official MCP address", async () => {
  const host = createConnectorMcpHost(), directory = await home();
  const refusal = async (serviceId: string) => {
    const error = await host.startMcpConnection(directory, { serviceId, displayName: "Prototype" }).then(() => null, (failure: unknown) => failure);
    assert.ok(error instanceof ActionError, `an ActionError, not ${String(error)}`);
    return { code: error.code, text_key: error.text_key, message: error.message };
  };
  try {
    const missing = await refusal("no-such-service");
    assert.equal(missing.code, "connector.mcp.configuration");
    assert.equal(missing.text_key, "workbench.connectors.error.endpoint-missing");
    assert.deepEqual(await refusal("constructor"), missing);
    assert.deepEqual(await refusal("__proto__"), missing);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

/** T068 fixtures use real Host declarations; testServers is deliberately absent. */
function declaredMcpPlugin(serviceId: string, method: PluginMcpMethodDeclaration, identity: {
  pluginId?: string; publisherId?: string; /** Makes other content under the same UUID (a plugin has no version). */ label?: string;
} = {}): PluginDefinition {
  const manifest: PluginManifest = {
    plugin_uuid: identity.pluginId ?? testPluginUuid(serviceId),
    name: identity.label ? `Declared MCP fixture ${identity.label}` : "Declared MCP fixture",
    publisher: { publisher_id: identity.publisherId ?? "5360f0b5-876e-497f-b1ad-48759200017e" },
    entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }], permissions: [],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    connection_services: [{ service_id: serviceId, title: "Declared MCP", group_id: "work", summary: "Controlled MCP service",
      auth_kind: "none", auth: { methods: [method] }, capabilities: [{ label: "MCP", fulfillment: "live" }] }],
  };
  return definePlugin({ manifest, async start() { return {}; } });
}

function routeDeclaredMcp(t: TestContext, remote: Awaited<ReturnType<typeof fixture>>, allowedLocal: string[] = []) {
  const original = globalThis.fetch, origin = new URL(remote.endpoint).origin, destinations: string[] = [];
  oauthNetwork(t, (rawUrl, init) => {
    const url = new URL(rawUrl);
    if (url.origin === origin) {
      destinations.push(url.href);
      const forwarded = new URL(url.pathname + url.search, remote.localOrigin);
      return original(forwarded, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
    }
    destinations.push(url.href);
    throw new Error("Unexpected external request in declared MCP fixture: " + url.origin);
  });
  t.mock.method(globalThis, "fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === origin) {
      destinations.push(url.href);
      const forwarded = new URL(url.pathname + url.search, remote.localOrigin);
      return original(input instanceof Request ? new Request(forwarded, input) : forwarded, init);
    }
    if (allowedLocal.includes(url.origin)) return original(input, init);
    destinations.push(url.href);
    throw new Error("Unexpected external request in declared MCP fixture: " + url.origin);
  });
  return destinations;
}

/** Only synthetic connector deployment values can be read during these tests. */
function controlledConnectorEnvironment(read: (key: string) => string | undefined = () => undefined) {
  const original = process.env;
  process.env = new Proxy(original, { get(target, key, receiver) {
    if (typeof key === "string" && key.startsWith("MOLIS_WORK_CONNECTOR_")) return read(key);
    return Reflect.get(target, key, receiver);
  } });
  return () => { process.env = original; };
}

test("preparing MCP rejects unsupported choices and routes local app credentials to the protected form", async t => {
  const local = await openTestHome(t), client = local.host.homeActionClient();
  const caller: ActionCallContext = { actor_id: "assistant:request", runtime_session_id: "setup", audience: "agent", principal: { kind: "assistant" }, project_id: null,
    permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ] };
  const service = "token-only-mcp", registry = await homeIntegrationRegistry(local.home);
  await startFixture(registry, declaredMcpPlugin(service, { kind: "mcp", endpoint: "https://token-mcp.example.test/mcp", auth: "bearer" }));
  const prepare = (service_id: string, authentication: "none" | "oauth" | "bearer") => client.invoke(caller, connectorSetupAction,
    { service_id, method: "mcp", display_name: "Service", authentication });
  for (const [id, mode] of [[service, "none"], [service, "oauth"], ["github", "none"]] as const) {
    await assert.rejects(prepare(id, mode), { code: "connector.setup.invalid", text_key: "workbench.connectors.error.auth-unsupported" });
  }
  for (const [id, mode] of [[service, "bearer"], ["feishu", "none"]] as const) {
    const { authorization_id } = await prepare(id, mode) as { authorization_id: string };
    assert.deepEqual(await client.invoke(caller, connectorSetupExecuteAction, { authorization_id }),
      { status: "needs_person", authorization_id, url: `/settings/connections?setup=${authorization_id}` });
  }
  assert.deepEqual(withConnectorConnections(local.home, store => store.list()), []);
});

test("a Bearer-only MCP service neither offers nor starts OAuth when the token is missing", async t => {
  const temp = await home(), restore = controlledConnectorEnvironment(), serviceId = "token-mcp";
  const remote = await fixture({ publicOrigin: "https://token-mcp.example.test", token: "fixture-token" });
  const destinations = routeDeclaredMcp(t, remote), host = createConnectorMcpHost();
  try {
    const registry = await homeIntegrationRegistry(temp);
    await startFixture(registry, declaredMcpPlugin(serviceId, { kind: "mcp", endpoint: remote.endpoint, auth: "bearer" }));
    const input = { serviceId, displayName: "Token", origin: callbackOrigin };
    await assert.rejects(host.startMcpConnection(temp, input),
      { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.mcp-token-required" });
    await assert.rejects(host.startMcpConnection(temp, { ...input, authentication: "oauth" }),
      { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.auth-unsupported" });
    assert.deepEqual(destinations, []);
    assert.deepEqual(withConnectorConnections(temp, store => store.list()), []);
    const option = connectorDirectory(registry).find(card => card.connector_id === serviceId)!.method_options!.find(method => method.kind === "mcp")!;
    assert.equal(option.login_ready, false);
    assert.equal(option.mcp?.note, uiText.text("workbench.connector-methods.mcp-token"));
    const connected = asConnected(await host.startMcpConnection(temp, { ...input, token: "fixture-token" }));
    assert.equal(connected.tools?.[0]?.name, "echo");
    assert.equal(remote.stats().tokenRequestCount, 0);
    assert.ok(destinations.length > 0 && destinations.every(raw => raw === remote.endpoint));
  } finally { await host.closeMcpConnections(temp); restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("RAC2884 RAC2886 Sentry's scheme remains unavailable to Agent direct transport", async t => {
  const restore = controlledConnectorEnvironment(), temp = await home();
  const remote = await fixture({ publicOrigin: "https://mcp.sentry.dev", token: "fixture-sentry-token", tokenScheme: "Sentry-Bearer" });
  const destinations = routeDeclaredMcp(t, remote), host = createConnectorMcpHost();
  try {
    const connected = asConnected(await host.startMcpConnection(temp, { serviceId: "sentry", displayName: "sentry", origin: callbackOrigin, token: "fixture-sentry-token" }));
    assert.ok(connected.tools?.length);
    await host.callMcpConnectionTool(temp, connected.connectionId, "echo", { message: "Host transport" });
    assert.equal(remote.stats().callCount, 1);
    assert.ok(remote.stats().authorizationHeaders.every(value => value === "Sentry-Bearer fixture-sentry-token"));
    const before = destinations.length, ports = createAgentConnectorPorts(temp);
    await assert.rejects(ports.resolveMcpConnection(connected.connectionId, remote.endpoint), { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" });
    await assert.rejects(ports.resolveMcpCredential("connector-mcp:" + connected.connectionId), { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" });
    assert.equal(destinations.length, before);
  } finally { await host.closeMcpConnections(temp); restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("RAC2885 stable pins survive process restart while old pending and held generations refuse", { timeout: 90_000 }, async t => {
  const probe = process.env.MW_T068_RESTART_PROBE;
  if (probe) {
    const input = JSON.parse(probe) as { home: string; localOrigin: string; active: string; state: string; pending: string;
      held: string; heldConnection: string; origin: string; caller: ActionCallContext };
    const nativeFetch = globalThis.fetch, restore = controlledConnectorEnvironment();
    const destinations: string[] = [];
    oauthNetwork(t, (rawUrl, init) => {
      const url = new URL(rawUrl);
      destinations.push(url.href);
      if (url.origin !== "https://mcp.notion.com") throw new Error("Unexpected restart-probe request");
      const forwarded = new URL(url.pathname + url.search, input.localOrigin);
      return nativeFetch(forwarded, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
    });
    t.mock.method(globalThis, "fetch", (request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request));
      destinations.push(url.href);
      if (url.origin !== "https://mcp.notion.com") throw new Error("Unexpected restart-probe request");
      const forwarded = new URL(url.pathname + url.search, input.localOrigin);
      return nativeFetch(request instanceof Request ? new Request(forwarded, request) : forwarded, init);
    });
    try {
      const host = createConnectorMcpHost();
      const descriptor = await host.getMcpConnectionDescriptor(input.home, input.active);
      assert.equal(descriptor.tools[0]?.name, "echo", "a stable pin accepts the new process's actual Runtime generation");
      const before = destinations.length;
      await assert.rejects(host.completeMcpAuthorization(input.home, { state: input.state, code: "valid-code", origin: input.origin }),
        { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.mcp-owner" });
      assert.equal(destinations.length, before, "old pending never exchanges its code in the new process");
      assert.equal(connectorAuthorizationStatus(input.home, input.pending)?.status, "failed");
      assert.deepEqual(withConnectorConnections(input.home, store => store.list()).map(row => row.connection_id), [input.active]);
    } finally { restore(); }
    return;
  }
  const restore = controlledConnectorEnvironment(), local = await openTestHome(t);
  const remote = await fixture({ oauth: true, publicOrigin: "https://mcp.notion.com" });
  routeDeclaredMcp(t, remote, [local.origin]);
  try {
    const host = createConnectorMcpHost();
    const active = await host.startMcpConnection(local.home, { serviceId: "notion", displayName: "Active before restart", origin: callbackOrigin });
    await host.completeMcpAuthorization(local.home, { state: remote.authorize(active.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const pending = await host.startMcpConnection(local.home, { serviceId: "notion", displayName: "Pending before restart", origin: callbackOrigin });
    const state = remote.authorize(pending.authorizationUrl!);
    await local.close(); await local.host.close();
    const payload = { home: local.home, localOrigin: remote.localOrigin, active: active.connectionId, state, pending: pending.authorizationId,
      origin: callbackOrigin };
    const child = spawn(process.execPath, ["--import", "tsx", "--test",
      "--test-name-pattern=^RAC2885 stable pins survive process restart", fileURLToPath(import.meta.url)], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, MW_T068_RESTART_PROBE: JSON.stringify(payload), MOLIS_WORK_SECRET_BACKEND: "file", MOLIS_WORK_ENCRYPTION_KEY: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); });
    const output: Buffer[] = [], error: Buffer[] = [];
    child.stdout!.on("data", chunk => { output.push(Buffer.from(chunk)); });
    child.stderr!.on("data", chunk => { error.push(Buffer.from(chunk)); });
    const [exit] = await once(child, "exit");
    assert.equal(exit, 0, Buffer.concat(output).toString("utf8") + "\n" + Buffer.concat(error).toString("utf8"));
    assert.equal(remote.stats().callCount, 0);
  } finally { restore(); await remote.close(); }
});

test("RAC2878 remote configurations and complete MCP method options preserve the frozen original behavior and order", async () => {
  const temp = await home(), restore = controlledConnectorEnvironment();
  try {
    const registry = await homeIntegrationRegistry(temp), cards = runWithLocale("zh", () => connectorDirectory(registry));
    assert.deepEqual(cards.map(row => row.connector_id),
      ["model-api", "mcp-bearer", "github", "gmail", ...CATALOG_CONNECTORS.map(row => row.id)]);
    for (const [id, original] of Object.entries(ORIGINAL_MCP_SERVERS)) {
      const options = cards.find(row => row.connector_id === id)!.method_options!;
      const actual = options.find(method => method.kind === "mcp")!;
      const definition = connectorDefinition(id), text = connectorText(definition);
      const guides = definition.manifest.connection_services?.find(service => service.service_id === id)?.guides;
      assert.ok(guides, id);
      assert.deepEqual(options.map(method => method.kind), guides.map(method => method.kind), id + " method order");
      const guide = guides.find(method => method.kind === "mcp");
      assert.ok(guide, id);
      const links = guide.links.map(({ label, url }) => ({ label: text(label), url }));
      const connectedNote = guide.connected_note === undefined ? "" : text(guide.connected_note);
      const authentication = runWithLocale("zh", () => original.stdio ? uiText.text("workbench.connector-methods.mcp-stdio")
        : original.auth === "none" ? uiText.text("workbench.connector-methods.mcp-no-auth")
        : original.auth === "oauth" ? uiText.text("workbench.connector-methods.mcp-oauth")
        : original.auth === "bearer" ? uiText.text("workbench.connector-methods.mcp-token")
        : uiText.text("workbench.connector-methods.mcp-either"));
      assert.deepEqual(actual, { kind: "mcp", links, support: "in_app",
        login_ready: !original.stdio && original.auth !== "none" && !original.endpoint.includes("{") && original.registration !== "manual",
        mcp: { endpoint: original.endpoint, client_registration: original.registration ?? "dynamic",
          note: authentication },
        note: runWithLocale("zh", () => connectedNote ? uiText.text("workbench.connector-methods.mcp-connected-with-note", { note: connectedNote })
          : uiText.text("workbench.connector-methods.mcp-connected")) }, id);
      const method = registry.mcpOwner(id)!.method;
      if (original.stdio) {
        assert.ok("stdio" in method);
        assert.equal(method.endpoint, original.endpoint);
      } else if (id === "figma") {
        assert.deepEqual(method, { kind: "mcp", loopback: original.endpoint, endpoint: "https://mcp.figma.com/mcp", auth: "oauth", registration: "manual" });
      } else {
        assert.deepEqual(method, { kind: "mcp", endpoint: original.endpoint, auth: original.auth,
          ...(original.registration ? { registration: original.registration } : {}),
          ...(original.tokenScheme ? { token_scheme: original.tokenScheme } : {}),
          ...(original.endpointPattern ? { endpoint_pattern: { source: original.endpointPattern.source, flags: original.endpointPattern.flags } } : {}) }, id);
      }
    }
  } finally { restore(); rmSync(temp, { recursive: true, force: true }); }
});

test("an MCP sign-in and an active operation survive the declaring partition closing and reopening", async t => {
  const temp = await home(), restore = controlledConnectorEnvironment();
  const remote = await fixture({ oauth: true, publicOrigin: "https://partition-mcp.example.test" });
  routeDeclaredMcp(t, remote);
  const serviceId = "partition-mcp", definition = declaredMcpPlugin(serviceId, { kind: "mcp", endpoint: remote.endpoint, auth: "oauth" });
  try {
    const registry = await homeIntegrationRegistry(temp), host = createConnectorMcpHost();
    await startFixture(registry, definition);
    const pending = await host.startMcpConnection(temp, { serviceId, displayName: "Personal", origin: callbackOrigin });
    const state = remote.authorize(pending.authorizationUrl!);
    registry.detach(definition.manifest.plugin_uuid);
    await startFixture(registry, definition);
    await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    const operation = await captureMcpOperationSource(temp, pending.connectionId);
    registry.detach(definition.manifest.plugin_uuid);
    operation.check();
    await startFixture(registry, definition);
    operation.check();
    assert.equal((await host.getMcpConnectionDescriptor(temp, pending.connectionId)).tools[0]?.name, "echo");
  } finally { restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("RAC2879 S-101 a declared MCP service without authentication offers Host tools but no direct Agent connection", async t => {
  const restore = controlledConnectorEnvironment(), local = await openTestHome(t);
  const remote = await fixture({ publicOrigin: "https://declared-mcp.example.test" });
  const serviceId = "declared-mcp", definition = declaredMcpPlugin(serviceId, { kind: "mcp", endpoint: remote.endpoint, auth: "none" });
  const registry = await homeIntegrationRegistry(local.home);
  routeDeclaredMcp(t, remote, [local.origin]);
  try {
    await startFixture(registry, definition);
    const source = registry.mcpOwner(serviceId)!;
    assert.ok(source.installation_generation);
    const card = connectorDirectory(registry).find(row => row.connector_id === serviceId)!;
    assert.equal(card.method_options?.[0]?.mcp?.endpoint, remote.endpoint);
    assert.equal(card.method_options?.[0]?.support, "in_app");
    const caller: ActionCallContext = { actor_id: "assistant:t068", runtime_session_id: "t068-declared", audience: "agent", principal: { kind: "assistant" },
      project_id: null, permissions: [CONNECTOR_MANAGEMENT_WRITE, CONNECTOR_MANAGEMENT_READ, "mcp:external", "connections:use"] };
    const client = local.host.homeActionClient();
    const prepared = await client.invoke(caller, connectorSetupAction, { service_id: serviceId, method: "mcp", display_name: "New declared service",
      authentication: "none" }) as { authorization_id: string };
    const connected = await local.web.post<{ connection_id: string }>("/api/settings/connectors/methods/mcp/start",
      { service_id: serviceId, display_name: "New declared service", setup_id: prepared.authorization_id });
    const config = withConnectorProtocols(local.home, store => store.get<McpConfiguration>(connected.connection_id))!;
    assert.equal(config.source?.plugin_id, source.plugin_id);
    assert.equal(config.source?.install_id, source.install_id);
    assert.equal(config.source?.endpoint, remote.endpoint);
    assert.equal(config.source?.mode, "none");
    assert.equal("sourceGeneration" in config, false, "active connections keep a stable pin, not an old operation generation");
    assert.equal(remote.stats().callCount, 0);
    const reference = local.host.connectorMcp!.reference(connected.connection_id, connectorMcpCapabilityId(connected.connection_id, "echo"))!;
    assert.ok(reference);
    assert.deepEqual(await client.invoke(caller, reference, { message: "declared and called" }),
      { content: [{ type: "text", text: "declared and called" }] });
    const ports = createAgentConnectorPorts(local.home);
    await assert.rejects(ports.resolveMcpConnection(connected.connection_id, remote.endpoint), { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" });
    await assert.rejects(ports.resolveMcpCredential("connector-mcp:" + connected.connection_id), { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" });
    await assert.rejects(resolveMcpConnectionToken(local.home, connected.connection_id, remote.endpoint),
      { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.use-tools" });
    assert.equal(remote.stats().callCount, 1);
    registry.detach(definition.manifest.plugin_uuid);
    await startFixture(registry, definition);
    const restarted = registry.mcpOwner(serviceId)!;
    assert.equal(restarted.install_id, source.install_id);
    assert.equal(restarted.installation_generation, source.installation_generation);
    await assert.rejects(ports.resolveMcpConnection(connected.connection_id, remote.endpoint), { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" });
    assert.deepEqual(await client.invoke(caller, reference, { message: "same source" }),
      { content: [{ type: "text", text: "same source" }] });
  } finally { restore(); await remote.close(); }
});

/**
 * The release's list as a Home's first open reconciles it (129-6 ②): the owner's installation row is what a product client is checked
 * against. A test that lists another Manifest for a UUID (`preinstalled`) puts the list back afterwards.
 */
const reconciledHome = (home: string) => { const store = openHomePluginStore(home); try { ensurePreinstalled({ key: home, db: store.db, home }); } finally { store.db.close(); } };
const keptListEntries = (...ids: string[]) => {
  const entries = ids.map(id => PREINSTALLED_LIST.find(entry => entry.plugin_uuid === id)! as { manifest: PluginManifest; manifest_digest: string });
  const kept = entries.map(entry => ({ manifest: entry.manifest, manifest_digest: entry.manifest_digest }));
  return () => entries.forEach((entry, index) => Object.assign(entry, kept[index]));
};

test("RAC2881 product MCP clients are read and sent only for the original running identity and original default", async t => {
  for (const variant of ["original", "other-plugin", "other-publisher", "other-default"] as const) {
    await t.test(variant, async t => {
      const temp = await home(), originalPlugin = "f1e01d7d-e0dc-4b3a-8ce4-6e3b0bdc7679";
      // Another plugin the release preinstalls (Asana's UUID), standing for another of the app's own plugins declaring the same service.
      const otherListed = "e13d1e0b-e5de-4316-bf55-485216f244a2";
      t.after(keptListEntries(originalPlugin, otherListed));
      const endpoint = variant === "other-default" ? "https://changed-mcp.example.test/mcp" : "https://huggingface.co/mcp";
      const remote = await fixture({ oauth: true, publicOrigin: new URL(endpoint).origin });
      const destinations = routeDeclaredMcp(t, remote);
      let clientReads = 0, secretReads = 0;
      const restore = controlledConnectorEnvironment(key => {
        if (key === "MOLIS_WORK_CONNECTOR_HUGGINGFACE_MCP_CLIENT_ID") { clientReads++; return "fixture-product-client"; }
        if (key === "MOLIS_WORK_CONNECTOR_HUGGINGFACE_MCP_CLIENT_SECRET") { secretReads++; return "fixture-product-secret"; }
        return undefined;
      });
      try {
        const registry = await homeIntegrationRegistry(temp);
        if (variant !== "original") {
          registry.detach(originalPlugin);
          new HomeServices(temp).uninstall(originalPlugin);
          if (variant === "other-plugin") {
            // 129-6 ② (S-104): a plugin the release does not preinstall cannot take the service the release's plugin declares at all.
            await assert.rejects(startFixture(registry, declaredMcpPlugin("huggingface", { kind: "mcp", endpoint, auth: "either" },
              { pluginId: "9b907683-a00c-43d2-a520-c1b64f2eebdc", publisherId: "io.adeptify", label: "9.0.0" })), { code: "plugin.integration_declaration_conflict" });
          }
          await startFixture(registry, declaredMcpPlugin("huggingface", { kind: "mcp", endpoint, auth: "either" }, {
            pluginId: variant === "other-plugin" ? otherListed : originalPlugin,
            publisherId: variant === "other-publisher" ? "f64208a8-629a-4b23-84e8-8ac6d9331bfc" : "io.adeptify",
            label: "9.0.0",
          }));
        }
        reconciledHome(temp);
        const host = createConnectorMcpHost();
        const started = await host.startMcpConnection(temp, { serviceId: "huggingface", displayName: "Client qualification", origin: callbackOrigin });
        assert.ok(started.authorizationUrl);
        const state = remote.authorize(started.authorizationUrl);
        const connected = await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
        const originalSource = variant === "original" || variant === "other-publisher";
        assert.equal(clientReads, originalSource ? 1 : 0, "credential lookup itself must remain behind source qualification");
        assert.equal(secretReads, originalSource ? 1 : 0);
        assert.equal(remote.stats().authClient, originalSource ? "fixture-product-client" : "dynamic-test-client");
        assert.equal(remote.stats().authClientSecret, originalSource ? "fixture-product-secret" : "");
        const client = connectorProtocolSecrets(temp, connected.connectionId).get("client") ?? "";
        assert.equal(client.includes("fixture-product-secret"), originalSource);
        assert.ok(destinations.length > 0 && destinations.every(url => new URL(url).origin === new URL(endpoint).origin));
        assert.equal(remote.stats().tokenRequestCount, 1);
        assert.equal(withConnectorConnections(temp, store => store.list()).length, 1);
      } finally { restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
    });
  }
});

test("RAC2882 an authorization cannot commit after source ABA, owner, endpoint, authentication or registration changes", async t => {
  for (const change of ["reenable", "owner", "endpoint", "auth", "registration"] as const) {
    await t.test(change, async t => {
      const temp = await home(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      let paused = false;
      const remote = await fixture({ oauth: true, publicOrigin: "https://source-race.example.test",
        beforeToken: async () => { if (paused) { entered.resolve(); await release.promise; } } });
      routeDeclaredMcp(t, remote);
      const restore = controlledConnectorEnvironment();
      const method: PluginMcpMethodDeclaration = { kind: "mcp", endpoint: remote.endpoint, auth: "oauth" };
      const definition = declaredMcpPlugin("source-race", method), host = createConnectorMcpHost();
      try {
        const registry = await homeIntegrationRegistry(temp);
        await startFixture(registry, definition);
        const original = registry.mcpOwner("source-race")!;
        const started = await host.startMcpConnection(temp, { serviceId: "source-race", displayName: "Race", origin: callbackOrigin });
        const state = remote.authorize(started.authorizationUrl!);
        const pending = withConnectorProtocols(temp, store => store.read<McpConfiguration>(state, callbackOrigin)).configuration;
        paused = true;
        const completion = host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
        const refusal = assert.rejects(completion, { code: "connector.mcp.configuration" });
        await entered.promise;
        registry.detach(definition.manifest.plugin_uuid);
        if (change === "owner" || change === "reenable") new HomeServices(temp).uninstall(definition.manifest.plugin_uuid);
        const changed: PluginMcpMethodDeclaration = { ...method, ...(change === "endpoint" ? { endpoint: remote.endpoint + "/changed" } : {}),
          ...(change === "auth" ? { auth: "either" as const } : {}), ...(change === "registration" ? { registration: "manual" as const } : {}) };
        await startFixture(registry, declaredMcpPlugin("source-race", changed, { pluginId: change === "owner" ? "34a3ede6-ac87-4bf4-b6c1-841dda53edc2" : definition.manifest.plugin_uuid }));
        if (change === "reenable") {
          assert.equal(registry.mcpOwner("source-race")!.install_id, original.install_id);
          assert.notEqual(registry.mcpOwner("source-race")!.installation_generation, original.installation_generation);
        }
        release.resolve(); await refusal;
        assert.deepEqual(withConnectorConnections(temp, store => store.list()), []);
        assert.equal(withConnectorProtocols(temp, store => store.get(started.connectionId)), null);
        for (const name of ["oauth", "access", "expires", "client", "verifier"]) {
          assert.equal(connectorProtocolSecrets(temp, started.connectionId).get(name), null);
          assert.equal(connectorProtocolSecrets(temp, pending.sessionId).get(name), null, "late staged credential is cleared");
        }
        assert.equal(connectorAuthorizationStatus(temp, started.authorizationId)?.status, "failed");
        assert.equal(remote.stats().tokenRequestCount, 1);
        assert.equal(remote.stats().initializationCount, 0);
        assert.equal(remote.stats().callCount, 0);
      } finally { release.resolve(); restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
    });
  }
});

test("RAC2882 a refresh retains its original source generation and cannot overwrite valid credentials after ABA", async t => {
  const temp = await home(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let paused = false, clock = Date.now();
  const remote = await fixture({ oauth: true, publicOrigin: "https://refresh-source.example.test",
    beforeToken: async () => { if (paused) { entered.resolve(); await release.promise; } } });
  routeDeclaredMcp(t, remote);
  const restore = controlledConnectorEnvironment(), definition = declaredMcpPlugin("refresh-source", { kind: "mcp", endpoint: remote.endpoint, auth: "oauth" });
  try {
    const registry = await homeIntegrationRegistry(temp); await startFixture(registry, definition);
    const host = createConnectorMcpHost({ now: () => clock });
    const started = await host.startMcpConnection(temp, { serviceId: "refresh-source", displayName: "Refresh", origin: callbackOrigin });
    const state = remote.authorize(started.authorizationUrl!);
    const connected = await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
    const before = withConnectorConnections(temp, store => store.require(connected.connectionId));
    const config = withConnectorProtocols(temp, store => store.get(connected.connectionId));
    const credentials = ["oauth", "access", "expires", "client"].map(name => connectorProtocolSecrets(temp, connected.connectionId).get(name));
    clock += 3_700_000; paused = true;
    const operation = host.callMcpConnectionTool(temp, connected.connectionId, "echo", { message: "never dispatched" });
    const refused = assert.rejects(operation, { code: "connector.mcp.configuration" });
    await entered.promise;
    registry.detach(definition.manifest.plugin_uuid);
    new HomeServices(temp).uninstall(definition.manifest.plugin_uuid);
    await startFixture(registry, definition);
    release.resolve(); await refused;
    assert.deepEqual(withConnectorConnections(temp, store => store.require(connected.connectionId)), before);
    assert.deepEqual(withConnectorProtocols(temp, store => store.get(connected.connectionId)), config);
    assert.deepEqual(["oauth", "access", "expires", "client"].map(name => connectorProtocolSecrets(temp, connected.connectionId).get(name)), credentials);
    assert.equal(remote.stats().tokenRequestCount, 2);
    assert.equal(remote.stats().callCount, 0);
  } finally { release.resolve(); restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("RAC2885 fresh operations reject changed persistent source pins and never guess a missing pin", async t => {
  for (const change of ["owner", "auth", "registration", "pattern", "missing"] as const) {
    await t.test(change, async t => {
      const temp = await home(), restore = controlledConnectorEnvironment();
      const remote = await fixture({ token: "fixture-source-token", publicOrigin: "https://stable-source.example.test" });
      const destinations = routeDeclaredMcp(t, remote);
      const method: PluginMcpMethodDeclaration = { kind: "mcp", endpoint: remote.endpoint, auth: "either" };
      const definition = declaredMcpPlugin("stable-source", method);
      try {
        const registry = await homeIntegrationRegistry(temp); await startFixture(registry, definition);
        const host = createConnectorMcpHost();
        const connected = await host.startMcpConnection(temp, { serviceId: "stable-source", displayName: "Pinned",
          token: "fixture-source-token", origin: callbackOrigin });
        const config = withConnectorProtocols(temp, store => store.get<McpConfiguration>(connected.connectionId))!;
        const connection = withConnectorConnections(temp, store => store.require(connected.connectionId));
        const credential = connectorProtocolSecrets(temp, connected.connectionId).get("access");
        if (change === "missing") {
          const { source: _removed, ...withoutPin } = config;
          withConnectorProtocols(temp, store => store.save(withoutPin));
        } else if (change === "owner") {
          const updated: McpConfiguration = { ...config, source: { ...config.source!, plugin_id: "bee1a2de-238f-4e8c-bfd4-f7d2848f44e0" } };
          withConnectorProtocols(temp, store => store.save(updated));
        } else {
          registry.detach(definition.manifest.plugin_uuid);
          const changed: PluginMcpMethodDeclaration = { ...method,
            ...(change === "auth" ? { auth: "bearer" as const } : {}),
            ...(change === "registration" ? { registration: "manual" as const } : {}),
            ...(change === "pattern" ? { endpoint_pattern: { source: "^https://stable-source\\.example\\.test/mcp$", flags: "iu" as const } } : {}) };
          await startFixture(registry, declaredMcpPlugin("stable-source", changed, {
            pluginId: definition.manifest.plugin_uuid,
            publisherId: definition.manifest.publisher!.publisher_id, label: "1.1.0",
          }));
        }
        const beforeRequests = destinations.length;
        let inspections = 0, business = 0;
        await assert.rejects(host.callMcpConnectionTool(temp, connected.connectionId, "echo", { message: "refused" },
          { onInspection: () => { inspections++; }, onBusinessDispatch: () => { business++; } }), { code: "connector.mcp.configuration" });
        await assert.rejects(createAgentConnectorPorts(temp).resolveMcpConnection(connected.connectionId, remote.endpoint), change === "missing" ? { code: "connector.request.native_transport", text_key: "workbench.agent-connector.error.native" } : { code: "connector.mcp.configuration" });
        assert.equal(destinations.length, beforeRequests);
        assert.equal(inspections, 0); assert.equal(business, 0);
        assert.equal(remote.stats().callCount, 0);
        assert.deepEqual(withConnectorConnections(temp, store => store.require(connected.connectionId)), connection);
        assert.equal(connectorProtocolSecrets(temp, connected.connectionId).get("access"), credential);
      } finally { restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
    });
  }
});

test("RAC2883 fixed endpoint boundaries preserve Microsoft character classes, Salesforce paths and Supabase read_only", async t => {
  const restore = controlledConnectorEnvironment();
  try {
    await t.test("Microsoft retains 36-character class and iu rather than UUID semantics", async t => {
      const temp = await home(), remote = await fixture({ token: "fixture-tenant-token", publicOrigin: "https://agent365.svc.cloud.microsoft" });
      const destinations = routeDeclaredMcp(t, remote), host = createConnectorMcpHost();
      const servers = { outlook: "mcp_MailTools", onedrive: "mcp_OneDriveRemoteServer", sharepoint: "mcp_SharePointRemoteServer", teams: "mcp_TeamsServer" };
      try {
        for (const [serviceId, server] of Object.entries(servers)) {
          const endpoint = ("https://agent365.svc.cloud.microsoft/agents/tenants/" + "-".repeat(36) + "/servers/" + server).toUpperCase();
          const connected = asConnected(await host.startMcpConnection(temp, { serviceId, displayName: serviceId, endpoint,
            token: "fixture-tenant-token", origin: callbackOrigin }));
          assert.equal(connected.tools?.[0]?.name, "echo");
          const before = destinations.length, rows = withConnectorConnections(temp, store => store.list());
          for (const invalid of [
            "https://agent365.svc.cloud.microsoft/agents/tenants/" + "-".repeat(35) + "/servers/" + server,
            "https://agent365.svc.cloud.microsoft/agents/tenants/" + "g".repeat(36) + "/servers/" + server,
            "https://agent365.svc.cloud.microsoft/agents/tenants/" + "-".repeat(36) + "/servers/another",
          ]) await assert.rejects(host.startMcpConnection(temp, { serviceId, displayName: "Invalid", endpoint: invalid,
            token: "fixture-tenant-token", origin: callbackOrigin }), { code: "connector.mcp.configuration" });
          assert.equal(destinations.length, before);
          assert.deepEqual(withConnectorConnections(temp, store => store.list()), rows);
        }
      } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
    });
    await t.test("Salesforce keeps its optional sandbox and serverName class", async t => {
      const temp = await home(), remote = await fixture({ token: "fixture-salesforce-token", publicOrigin: "https://api.salesforce.com" });
      const destinations = routeDeclaredMcp(t, remote), host = createConnectorMcpHost();
      try {
        for (const path of ["/platform/mcp/v1/Server_9-", "/platform/mcp/v1/sandbox/Server_9-"]) {
          const connected = asConnected(await host.startMcpConnection(temp, { serviceId: "salesforce", displayName: "Salesforce",
            endpoint: "https://api.salesforce.com" + path, token: "fixture-salesforce-token", origin: callbackOrigin }));
          assert.ok(connected.tools?.length);
        }
        const before = destinations.length;
        for (const path of ["/platform/mcp/v1/sandbox/a/b", "/PLATFORM/mcp/v1/Server", "/platform/mcp/v1/a.b"]) {
          await assert.rejects(host.startMcpConnection(temp, { serviceId: "salesforce", displayName: "Invalid",
            endpoint: "https://api.salesforce.com" + path, token: "fixture-salesforce-token", origin: callbackOrigin }),
          { code: "connector.mcp.configuration" });
        }
        assert.equal(destinations.length, before);
      } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
    });
    await t.test("Supabase never drops its fixed read_only query", async t => {
      const temp = await home(), remote = await fixture({ token: "fixture-supabase-token", publicOrigin: "https://mcp.supabase.com" });
      const destinations = routeDeclaredMcp(t, remote), host = createConnectorMcpHost();
      try {
        await host.startMcpConnection(temp, { serviceId: "supabase", displayName: "Read only", token: "fixture-supabase-token", origin: callbackOrigin });
        assert.ok(destinations.length > 0 && destinations.every(raw => new URL(raw).searchParams.get("read_only") === "true"));
        const before = destinations.length;
        await assert.rejects(host.startMcpConnection(temp, { serviceId: "supabase", displayName: "Changed",
          endpoint: "https://mcp.supabase.com/mcp", token: "fixture-supabase-token", origin: callbackOrigin }), { code: "connector.mcp.configuration" });
        assert.equal(destinations.length, before);
      } finally { await remote.close(); rmSync(temp, { recursive: true, force: true }); }
    });
    await t.test("Notion and unsafe explicit addresses refuse before dispatch or connection writes", async t => {
      const temp = await home(), destinations: string[] = [];
      t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => { destinations.push(String(input)); throw new Error("Unexpected dispatch"); });
      try {
        const host = createConnectorMcpHost();
        for (const endpoint of ["https://example.test/mcp", "https://user@mcp.notion.com/mcp", "https://mcp.notion.com/mcp#token",
          "https://mcp.notion.com/mcp?access_token=fixture", "http://mcp.notion.com/mcp"]) {
          await assert.rejects(host.startMcpConnection(temp, { serviceId: "notion", displayName: "Invalid", endpoint, origin: callbackOrigin }),
            { code: "connector.mcp.configuration" });
        }
        for (const endpoint of ["http://127.0.0.1:3846/mcp", "http://127.0.0.1:3845/other", "https://figma.example.test/mcp"]) {
          await assert.rejects(host.startMcpConnection(temp, { serviceId: "figma", displayName: "Invalid", endpoint, origin: callbackOrigin }),
            { code: "connector.mcp.configuration" });
        }
        assert.deepEqual(destinations, []);
        assert.deepEqual(withConnectorConnections(temp, store => store.list()), []);
      } finally { rmSync(temp, { recursive: true, force: true }); }
    });
  } finally { restore(); }
});

test("RAC2883 RAC2884 Figma keeps its local default and explicit HTTPS OAuth/manual without automatic product clients", async t => {
  for (const mode of ["local", "remote"] as const) await t.test(mode, async t => {
    const temp = await home(), origin = mode === "local" ? "http://127.0.0.1:3845" : "https://mcp.figma.com";
    const remote = await fixture({ publicOrigin: origin, oauth: mode === "remote" }), destinations = routeDeclaredMcp(t, remote);
    let reads = 0;
    const restore = controlledConnectorEnvironment(key => {
      if (key.startsWith("MOLIS_WORK_CONNECTOR_FIGMA_MCP_")) { reads++; return "fixture-figma-product"; }
      return undefined;
    });
    try {
      const host = createConnectorMcpHost(), registry = await homeIntegrationRegistry(temp);
      const option = connectorDirectory(registry).find(row => row.connector_id === "figma")!.method_options!.find(row => row.kind === "mcp")!;
      assert.equal(option.mcp?.endpoint, "http://127.0.0.1:3845/mcp");
      assert.equal(option.mcp?.client_registration, "dynamic");
      assert.equal(option.login_ready, false);
      if (mode === "local") {
        const connected = asConnected(await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Local Figma" }));
        assert.ok(connected.tools?.length);
        const config = withConnectorProtocols(temp, store => store.get<McpConfiguration>(connected.connectionId))!;
        assert.equal(config.mode, "none"); assert.equal(config.source?.endpoint, option.mcp?.endpoint);
      } else {
        await assert.rejects(host.startMcpConnection(temp, { serviceId: "figma", displayName: "Remote Figma", endpoint: remote.endpoint, origin: callbackOrigin }),
          { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.client-id" });
        await assert.rejects(host.startMcpConnection(temp, { serviceId: "figma", displayName: "Remote Figma", endpoint: remote.endpoint,
          token: "fixture-figma-bearer", origin: callbackOrigin }), { code: "connector.mcp.configuration", text_key: "workbench.connectors.error.token-unsupported" });
        assert.equal(destinations.length, 0);
        const started = await host.startMcpConnection(temp, { serviceId: "figma", displayName: "Remote Figma", endpoint: remote.endpoint,
          clientId: "fixture-personal-figma", origin: callbackOrigin });
        const state = remote.authorize(started.authorizationUrl!);
        await host.completeMcpAuthorization(temp, { state, code: "valid-code", origin: callbackOrigin });
        assert.equal(remote.stats().authClient, "fixture-personal-figma");
      }
      assert.equal(reads, 0);
      assert.ok(destinations.length > 0 && destinations.every(raw => new URL(raw).origin === origin));
    } finally { restore(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
  });
});

test("RAC2885 Agent source withdrawal after validate blocks cached dispatch, including same-install ABA, while a new connection works", async t => {
  for (const change of ["disable", "reenable"] as const) await t.test(change, async t => {
    const temp = await home(), remote = await fixture({ oauth: true });
    const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" } } });
    let adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
    try {
      const started = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "Agent source tail", origin: callbackOrigin });
      await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
      const registry = await homeIntegrationRegistry(temp), source = registry.mcpOwner("notion")!;
      const ports = createAgentConnectorPorts(temp, host.resolveMcpConnectionToken);
      adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.t068-agent-source-tail", appVersion: "1.0.0" },
        reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }), storageRoot: join(temp, "runtime"), modelConfiguration: async () => null,
        resolveMcpConnection: ports.resolveMcpConnection, resolveCredential: (ref, _channel, control) => ports.resolveMcpCredential(ref, control),
        subscribeMcpConnections: ports.subscribeMcpConnections });
      const owner = { project_id: "source-tail", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, library = adapter.mcpLibrary!;
      const saved = await library.save(owner, { expected_version: 0, label: "Cached source tools", transport: "http", enabled: true,
        connect_timeout_ms: 5000, idle_timeout_ms: 5000, endpoint: remote.endpoint, auth: { kind: "connection", connection_id: started.connectionId } });
      await library.control(owner, saved.id, "connect");
      const tools = (await library.list(owner))[0]!.tools, validate = library.validate.bind(library);
      let validated = false, withdrawn = false, business = 0;
      t.mock.method(library, "validate", async (...args: Parameters<typeof validate>) => {
        const result = await validate(...args);
        validated = true;
        return result;
      });
      await assert.rejects(library.call!(owner, tools[0]!, { message: "must never reach the server" }, {
        beforeDispatch: async () => {
          if (!validated || withdrawn) return;
          withdrawn = true;
          registry.detach(source.plugin_id);
          new HomeServices(temp).uninstall(source.plugin_id);
          if (change === "reenable") await startFixture(registry, declaredMcpPlugin("notion", source.method, { pluginId: source.plugin_id,
            label: "9.0.0" }));
        },
        onBusinessDispatch: () => { business++; },
      }), { code: "connector.mcp.configuration" });
      assert.equal(withdrawn, true, "the real source changes in the awaited hook after production validation");
      assert.equal(business, 0);
      assert.equal(remote.stats().callCount, 0, "the cached credential must not send a business request after withdrawal");
      if (change === "disable") assert.notEqual(registry.mcpOwner("notion")?.installation_generation, source.installation_generation);
      else {
        const current = registry.mcpOwner("notion")!;
        assert.equal(current.install_id, source.install_id);
        assert.notEqual(current.installation_generation, source.installation_generation);
        const fresh = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "New source connection", origin: callbackOrigin });
        await host.completeMcpAuthorization(temp, { state: remote.authorize(fresh.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
        const freshServer = await library.save(owner, { expected_version: 0, label: "Fresh source tools", transport: "http", enabled: true,
          connect_timeout_ms: 5000, idle_timeout_ms: 5000, endpoint: remote.endpoint, auth: { kind: "connection", connection_id: fresh.connectionId } });
        await library.control(owner, freshServer.id, "connect");
        const freshTool = (await library.list(owner)).find(row => row.id === freshServer.id)!.tools[0]!;
        const outcomes: string[] = [];
        const result = await library.call!(owner, freshTool, { message: "fresh source succeeds" }, {
          onBusinessDispatch: () => { business++; }, onBusinessResult: outcome => { outcomes.push(outcome); },
        });
        assert.equal(result.text, "fresh source succeeds");
        assert.equal(remote.stats().callCount, 1);
        assert.equal(business, 1);
        assert.deepEqual(outcomes, ["succeeded"]);
      }
    } finally { await adapter?.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
  });
});

test("RAC2885 Agent source withdrawal during an actual in-flight tool never delivers its late result", { timeout: 30_000 }, async () => {
  const temp = await home(), remote = await fixture({ oauth: true, slow: true });
  const host = createConnectorMcpHost({ testServers: { notion: { endpoint: remote.endpoint, auth: "oauth" } } });
  let adapter: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  try {
    const started = await host.startMcpConnection(temp, { serviceId: "notion", displayName: "In-flight source", origin: callbackOrigin });
    await host.completeMcpAuthorization(temp, { state: remote.authorize(started.authorizationUrl!), code: "valid-code", origin: callbackOrigin });
    const registry = await homeIntegrationRegistry(temp), source = registry.mcpOwner("notion")!;
    const ports = createAgentConnectorPorts(temp, host.resolveMcpConnectionToken);
    adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.t068-agent-source-flight", appVersion: "1.0.0" },
      reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }), storageRoot: join(temp, "runtime"), modelConfiguration: async () => null,
      resolveMcpConnection: ports.resolveMcpConnection, resolveCredential: (ref, _channel, control) => ports.resolveMcpCredential(ref, control),
      subscribeMcpConnections: ports.subscribeMcpConnections });
    const owner = { project_id: "source-flight", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, library = adapter.mcpLibrary!;
    const saved = await library.save(owner, { expected_version: 0, label: "In-flight tools", transport: "http", enabled: true,
      connect_timeout_ms: 5000, idle_timeout_ms: 5000, endpoint: remote.endpoint, auth: { kind: "connection", connection_id: started.connectionId } });
    await library.control(owner, saved.id, "connect");
    const tool = (await library.list(owner))[0]!.tools[0]!, outcomes: string[] = [];
    let business = 0;
    const result = library.call!(owner, tool, { message: "late source content must not be delivered" }, {
      onBusinessDispatch: () => { business++; }, onBusinessResult: outcome => { outcomes.push(outcome); },
    });
    const refused = assert.rejects(result, { code: "EFFECT_RECONCILE_REQUIRED" });
    await Promise.race([remote.called, result.then(() => { throw new Error("the tool finished without reaching the controlled server"); })]);
    assert.equal(business, 1);
    assert.equal(remote.stats().callCount, 1, "withdrawal happens after the request actually reached the server");
    registry.detach(source.plugin_id);
    new HomeServices(temp).uninstall(source.plugin_id);
    remote.releaseCall();
    await refused;
    assert.equal(outcomes.includes("succeeded"), false);
    assert.notEqual(registry.mcpOwner("notion")?.installation_generation, source.installation_generation);
  } finally { remote.releaseCall(); await adapter?.close(); await remote.close(); rmSync(temp, { recursive: true, force: true }); }
});

test("CPK-02: a connection's listing counts what changed for the AI kit, keeps the last difference while nothing changes, and reads an older file", { timeout: 60_000 }, async () => {
  const temp = await home(), remote = await fixture();
  const client = createConnectorMcpHost({ testServers: { figma: { endpoint: remote.endpoint, auth: "none" } } });
  const localHost = new MolisWorkLocalHost({ homeDirectory: temp, completeText: null });
  const directory = createConnectorMcpDirectory({ localHost, homeDirectory: temp, call: client.callMcpConnectionTool, read: client.readMcpConnectionResource });
  const person: ActionCallContext = { actor_id: "web-user", project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mcp:external", "connections:use", KIT_READ_PERMISSION] };
  const seen = () => readConnectorMcpSeen(temp);
  const rawRow = () => withHomeDatabase(temp, OUTBOUND_MCP_HOME_TABLES, ({ reader }) =>
    reader.prepare("SELECT payload_json, updated_at FROM outbound_mcp_state WHERE kind = 'connector_seen' AND scope_key = ?").get(connectionId) as { payload_json: string; updated_at: string } | undefined);
  const counts = () => { const change = seen()[connectionId]!.change!; return { added: change.added, removed: change.removed, changed: change.changed }; };
  const discovered = async () => {
    const catalog = await localHost.homeActionClient().invoke(person, { capability_id: "kit.catalog.list" }, {}) as {
      entries: Array<{ kind: string; ref: Record<string, unknown>; version: { change?: { kind: string; added: number; removed: number; changed: number } } }> };
    return catalog.entries.find(entry => entry.kind === "mcp" && entry.ref.part === "server" && entry.ref.server_id === connectionId)?.version.change;
  };
  let connectionId = "";
  try {
    const started = asConnected(await client.startMcpConnection(temp, { serviceId: "figma", displayName: "Desktop Figma", origin: callbackOrigin }));
    if (!("tools" in started)) throw new Error("the Figma fixture connects and lists its tools");
    connectionId = started.connectionId;
    const tools = started.tools as ConnectorMcpTool[];
    // The first listing says everything it found is new, and the kit shows that discovery.
    directory.remember(connectionId, tools, started.resources);
    assert.deepEqual(counts(), { added: tools.length, removed: 0, changed: 0 });
    assert.match(seen()[connectionId]!.change!.at, /^\d{4}-\d{2}-\d{2}T/u, "the change says when it was seen");
    assert.deepEqual(await discovered(), { kind: "discovered", added: tools.length, removed: 0, changed: 0 });

    // A later listing adds one tool: its own change, and the kit's last discovery follows.
    const added: ConnectorMcpTool = { name: "later-tool", description: "later", inputSchema: { type: "object", properties: {} } };
    const listed = [...tools, added];
    directory.remember(connectionId, listed);
    assert.deepEqual(counts(), { added: 1, removed: 0, changed: 0 });
    // Same name with another description or input shape is changed, not removed and added.
    const [first, ...rest] = listed;
    directory.remember(connectionId, [{ ...first!, description: `${first!.description ?? ""} (changed)` }, ...rest]);
    assert.deepEqual(counts(), { added: 0, removed: 0, changed: 1 });
    // A tool that is gone is removed.
    directory.remember(connectionId, rest);
    assert.deepEqual(counts(), { added: 0, removed: 1, changed: 0 });
    assert.deepEqual(await discovered(), { kind: "discovered", added: 0, removed: 1, changed: 0 });

    // The same listing again keeps the last difference and does not rewrite the cache.
    const kept = rawRow();
    directory.remember(connectionId, rest);
    assert.deepEqual(rawRow(), kept, "an unchanged listing does not rewrite the cache");
    assert.deepEqual(await discovered(), { kind: "discovered", added: 0, removed: 1, changed: 0 }, "and the kit still shows the last discovery");

    // A cache written before this field existed is still read: it says no difference, and an unchanged listing leaves it alone.
    const older = { ...seen()[connectionId]! }; delete older.change;
    withHomeTransaction(temp, OUTBOUND_MCP_HOME_TABLES, db => {
      db.prepare("UPDATE outbound_mcp_state SET payload_json = ?, updated_at = '2026-01-01T00:00:00.000Z' WHERE kind = 'connector_seen' AND scope_key = ?")
        .run(JSON.stringify(older), connectionId);
    });
    const before = rawRow();
    directory.remember(connectionId, rest);
    assert.deepEqual(rawRow(), before, "an older cache is not rewritten for an unchanged listing");
    assert.equal(await discovered(), undefined, "an older cache shows no discovery difference until the server changes something");
    assert.equal(existsSync(join(temp, "config", "connector-mcp-tools.json")), false, "SLIM-09 no JSON cache file written");
  } finally {
    directory.close(); await localHost.close(); await remote.close(); rmSync(temp, { recursive: true, force: true });
  }
});

test("F-hc-07 S-10 remote MCP refuses literal loopback and private/metadata HTTPS endpoints before any network request", async t => {
  const temp = await home();
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  let fetched = 0;
  t.mock.method(globalThis, "fetch", async () => { fetched++; throw new Error("must not fetch private HTTPS MCP endpoint"); });
  const host = createConnectorMcpHost();
  for (const endpoint of ["https://127.0.0.1/mcp", "https://169.254.169.254/latest/meta-data/", "https://10.0.0.1/mcp", "https://[::1]/mcp"]) {
    await assert.rejects(
      host.startMcpConnection(temp, { serviceId: "figma", displayName: "Blocked", endpoint, clientId: "client-1", origin: callbackOrigin }),
      { code: "connector.mcp.configuration" },
      endpoint,
    );
  }
  assert.equal(fetched, 0, "private literal HTTPS MCP endpoints never open a network request");
});

test("mcpToolEffect honors readOnlyHint, destructiveHint, and openWorldHint (defaulting omitted destructiveHint to destructive)", () => {
  assert.equal(mcpToolEffect({ readOnlyHint: true }, false), "destructive");
  assert.equal(mcpToolEffect({ readOnlyHint: true }, true), "read");
  assert.equal(mcpToolEffect({ destructiveHint: true }, true), "destructive");
  assert.equal(mcpToolEffect({ destructiveHint: false, openWorldHint: false }, false), "local_write");
  assert.equal(mcpToolEffect({ destructiveHint: false }, false), "external_send");
  assert.equal(mcpToolEffect(undefined, true), "destructive");
});

test("the fingerprint saved with a connection follows what the server is, not how its Manifest is written", () => {
  const endpoint = "https://mcp.example.com/mcp";
  const saved = mcpDeclarationFingerprint({ kind: "mcp", endpoint, auth: "oauth" });
  // Connections keep this value: a different one for the same server asks every connected person to connect again.
  assert.equal(saved, "c1d3a5963da53aff0a141adbcc5dcb011433d32d2414086a5c00b35853430408");
  assert.equal(mcpDeclarationFingerprint({ auth: "oauth", endpoint, kind: "mcp" }), saved);
  assert.notEqual(mcpDeclarationFingerprint({ kind: "mcp", endpoint, auth: "oauth", registration: "manual" }), saved);
  const stdio = { package: "example-mcp", entry: "dist/cli.js", args: ["mcp"], environment: { ID: "{client_id}", SECRET: "{client_secret}" } };
  const local = mcpDeclarationFingerprint({ kind: "mcp", endpoint, stdio });
  assert.equal(mcpDeclarationFingerprint({ kind: "mcp", endpoint, stdio: { ...stdio, environment: { SECRET: "{client_secret}", ID: "{client_id}" } } }), local);
  assert.notEqual(mcpDeclarationFingerprint({ kind: "mcp", endpoint, stdio: { ...stdio, args: ["mcp", "--all"] } }), local);
});
