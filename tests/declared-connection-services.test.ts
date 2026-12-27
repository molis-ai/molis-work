import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { startService } from "./fixtures/integration-plugins.js";
import {
  activeMcpOperation, connectorProtocolSecrets, createConnectorMcpHost, type McpConfiguration, resolveMcpServer, withConnectorsStore,
} from "@molis-ai/molis-work-service-connectors/testing";
import { installedAuthPins, startApiOAuth, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { PLUGIN_PACKAGE_FILES, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginAuthMethodDeclaration, PluginOAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { catalogIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { parsePluginManifest, svgIconToDataUri } from "@molis-ai/molis-work-plugin-sdk";
import { payloadOf } from "./fixtures/code-package.js";
import { callbackEnding } from "./fixtures/connector-callback-page.js";
import { integrationCode, integrationPackage } from "./fixtures/home-upgrade-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { createPackageProject, openTestHome, type TestHome } from "./fixtures/test-home.js";

const serviceId = "example-feed";
const path = "/api/settings/connectors/example-feed/oauth/callback";
const provider = "https://api.example-feed.com";
const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#fa6049"/></svg>';
const oauth: PluginOAuthMethodDeclaration = {
  kind: "oauth", grant: "authorization_code", authorize_url: provider + "/authorize", token_url: provider + "/token",
  pkce: "S256", scopes: ["read"], identity: { account_id: [["literal:work"]], label: ["literal:Work account"] }, callback: { path },
};

function bundle(method: PluginAuthMethodDeclaration, file = mark): PluginPackageBundle {
  const base = integrationPackage().payload.manifest;
  const service = { ...base.connection_services![0]!, mark: { svg_path: "assets/brand.svg" }, auth_kind: "oauth" as const, auth: { methods: [method] } };
  const manifest = { ...base, connection_services: [service] };
  return { payload: payloadOf(manifest, { [PLUGIN_PACKAGE_FILES.entry]: integrationCode(manifest), "assets/brand.svg": file }) };
}

async function installSheet(h: TestHome) {
  const project = await createPackageProject(h, "Service declarations");
  const root = `/projects/${project.project_id}/api/plugin-trust/install`;
  return {
    preview: (bundle: PluginPackageBundle) => h.web.post<{ preview_id: string; auth_pins: { method: string; addresses: string[] }[] }>(root + "/preview", { bundle }),
    installed: () => h.web.get<{ plugins: { plugin_id: string; mark_uri?: string }[] }>(`/projects/${project.project_id}/api/plugin-trust/overview`),
    confirm: (preview_id: string, consent: boolean) => h.web.post(root + "/confirm", { preview_id, consent }),
  };
}

test("an installed service presents its packaged mark and accepts only the return URI pinned to this authorization", async t => {
  const h = await openTestHome(t), sheet = await installSheet(h);
  await assert.rejects(sheet.preview(bundle(oauth, "not an SVG")), { code: "plugin.declaration_invalid" });
  const preview = await sheet.preview(bundle(oauth));
  assert.ok(preview.auth_pins.some(pin => pin.addresses.includes("http://<local-host>:<port>" + path)));
  await sheet.confirm(preview.preview_id, true);
  assert.ok((await sheet.installed()).plugins.some(plugin => plugin.mark_uri === svgIconToDataUri(mark)), "the plugin is shown with its service's own mark");
  const start = (redirectUri?: string) => startApiOAuth(h.home, {
    origin: h.origin, serviceId, displayName: "Feed account", clientId: "fixture-client", clientSecret: "fixture-secret", redirectUri,
  });
  const generic = h.origin + "/api/settings/connectors/methods/oauth/callback";
  const visits = oauthNetwork(t, (url, request) => {
    assert.equal(url, provider + "/token");
    assert.equal(new URLSearchParams(request.body).get("redirect_uri"), h.origin + path);
    return Response.json({ access_token: "fixture-feed-access", expires_in: 3600 });
  });
  const finish = async (address: string, authorization: string) => {
    const state = new URL(authorization).searchParams.get("state")!;
    const response = await fetch(address + "?" + new URLSearchParams({ state, code: "fixture-code" }));
    return callbackEnding(await response.text());
  };
  await assert.rejects(start(generic), { code: "connector.connection.invalid", text_key: "workbench.connectors.error.redirect-local" });
  const wrong = await start();
  assert.equal((await finish(generic, wrong.authorization_url))?.[0], "failed");
  assert.equal((await finish(h.origin + path, wrong.authorization_url))?.[0], "failed");
  assert.deepEqual(visits, []);
  const attempt = await start();
  assert.equal(new URL(attempt.authorization_url).searchParams.get("redirect_uri"), h.origin + path);
  assert.deepEqual(await finish(h.origin + path, attempt.authorization_url), ["connected", serviceId, attempt.connection_id]);
  assert.deepEqual(visits, [provider + "/token"]);
});

test("a package cannot claim a different service's callback, another route or another host", () => {
  const pins = (callback: object) => installedAuthPins(parsePluginManifest(bundle({ ...oauth, callback } as PluginOAuthMethodDeclaration).payload.manifest));
  assert.throws(() => pins({ path: "/api/settings/connectors/notion/oauth/callback" }), declarationRefusal(/callback/u));
  assert.throws(() => pins({ path: "/api/feed/connectors/example-feed/oauth/callback" }), { code: "plugin.declaration_invalid", text_key: "common.error.invalid" });
  assert.throws(() => pins({ path, project: true }), { code: "plugin.declaration_invalid", text_key: "common.error.invalid" });
  assert.throws(() => pins({ path, host: "example.com" }), declarationRefusal(/localhost/u));
  assert.ok(pins({ path, host: "localhost" })[0]!.addresses.includes("http://localhost:<port>" + path));
});

test("an installed local program requires consent to the Host's pinned launch, including its destination and environment", async t => {
  const h = await openTestHome(t), sheet = await installSheet(h);
  const method = catalogIntegrationManifest("feishu").connection_services![0]!.auth.methods.find(method => "stdio" in method);
  assert.ok(method && "stdio" in method);
  const { stdio } = method;
  for (const change of [{ package: "another-program" }, { entry: "other.js" }, { args: ["other"] }, { environment: { NODE_OPTIONS: "{client_secret}" } }]) {
    await assert.rejects(sheet.preview(bundle({ ...method, stdio: { ...stdio, ...change } })), { code: "plugin.declaration_invalid" });
  }
  await assert.rejects(sheet.preview(bundle({ ...method, endpoint: provider + "/" })), { code: "plugin.declaration_invalid" });
  assert.throws(() => parsePluginManifest(bundle({ ...method, stdio: { ...stdio, environment: { APP_ID: "{unknown}" } } }).payload.manifest), declarationRefusal(/stdio/u));
  const preview = await sheet.preview(bundle(method));
  const program = preview.auth_pins.find(pin => pin.addresses.includes([`${stdio.package}/${stdio.entry}`, ...stdio.args].join(" ")));
  assert.ok(program?.method && program.addresses.includes(method.endpoint));
  await assert.rejects(sheet.confirm(preview.preview_id, false), { code: "plugin.consent_required" });
  assert.equal((await homeIntegrationRegistry(h.home)).mcpOwner(serviceId), undefined);
  await sheet.confirm(preview.preview_id, true);
  const server = await resolveMcpServer(h.home, serviceId);
  assert.deepEqual(server.server.stdio, stdio);
  assert.ok(server.owner?.installation_generation);
  const client = createConnectorMcpHost();
  try {
    const connected = await client.startMcpConnection(h.home, {
      serviceId, displayName: "Feed tools", clientId: "cli_test_app", clientSecret: "fixture-secret", origin: h.origin,
    });
    assert.ok("tools" in connected && connected.tools.length > 0);
    assert.deepEqual(readdirSync(join(h.home, "mcp-programs", "own")), [connected.connectionId], "what it keeps goes with its connection");
  } finally { await client.closeMcpConnections(h.home); }
});

test("an installed desktop MCP server can only use its declared loopback address", async t => {
  const h = await openTestHome(t), sheet = await installSheet(h);
  const loopback = "http://127.0.0.1:3827/mcp";
  for (const address of ["http://example.com/mcp", "http://user@localhost/mcp", loopback + "?token=secret"]) {
    assert.throws(() => parsePluginManifest(bundle({ kind: "mcp", loopback: address }).payload.manifest), declarationRefusal(/loopback/u));
  }
  const preview = await sheet.preview(bundle({ kind: "mcp", loopback }));
  assert.ok(preview.auth_pins.some(pin => pin.addresses.includes(loopback)));
  await sheet.confirm(preview.preview_id, true);
  assert.equal((await resolveMcpServer(h.home, serviceId)).endpoint, loopback);
  await assert.rejects(resolveMcpServer(h.home, serviceId, loopback + "/other"), { code: "connector.mcp.configuration" });
  await assert.rejects(resolveMcpServer(h.home, serviceId, provider), { code: "connector.mcp.configuration" });
});

test("S-104 confirming existing desktop and local program accounts restores their MCP source without another login", async t => {
  const h = await openTestHome(t);
  for (const serviceId of ["feishu", "lark", "figma"]) {
    await startService(h.home, serviceId);
    const { endpoint, server } = await resolveMcpServer(h.home, serviceId);
    const connectionId = randomUUID(), displayName = "Workspace";
    const config: McpConfiguration = { protocol: "mcp", serviceId, connectionId, displayName, endpoint,
      mode: "none", transport: "http", redirectUri: "", sessionId: randomUUID() };
    const secrets = connectorProtocolSecrets(h.home, connectionId);
    if (server.stdio) secrets.put("client", "fixture-application");
    withConnectorConnections(h.home, store => store.saveProtocol({ connectionId, displayName, serviceId, endpoint, credentialRef: null }, config));
    withConnectorsStore(h.home, db => db.prepare("DELETE FROM connector_connection_confirmations WHERE connection_id=?").run(connectionId));
    await assert.rejects(activeMcpOperation(h.home, connectionId), { code: "connector.mcp.configuration" });
    const path = "/api/settings/connectors/connections/" + connectionId;
    const { connection: { confirmation } } = await h.web.get<{ connection: { confirmation: { generation: string; revision: string } } }>(path);
    const response = await fetch(h.origin + path, { method: "PATCH",
      headers: { origin: h.origin, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": h.controlToken, "content-type": "application/json" },
      body: JSON.stringify({ confirm_addresses: confirmation.generation, revision: confirmation.revision }),
    });
    assert.ok(response.ok, await response.text());
    const operation = await activeMcpOperation(h.home, connectionId);
    operation.authority.check();
    assert.equal(operation.authority.source?.endpoint, endpoint);
    if (server.stdio) assert.equal(secrets.get("client"), "fixture-application");
  }
});
