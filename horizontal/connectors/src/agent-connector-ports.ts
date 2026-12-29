import { declaredMcpMethod, type PluginMcpMethodDeclaration, type PluginOAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { AgentMcpOperationControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ConnectorMethodOption, ConnectorSetupLink } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isDeclaredOAuth } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cliAvailability, connectorCli } from "./cli.js";
import type { McpServiceOwner } from "./connector-host.js";
import { CUSTOM_MCP_SERVICE } from "./connector-permissions.js";
import { connectorLinks, PLATFORM_OWNER, type RegisteredConnectionService } from "./integration-declarations.js";
import {
  captureMcpOperationSource, mcpCredentialBridge, type McpServerConfiguration, productMcpClientEligible, type StoredMcpConfiguration,
} from "./mcp-pool.js";
import { resolveMcpConnectionToken } from "./mcp-transport.js";
import { connectorProductAuth, oauthRefreshGuard, productApiLoginReady, productDeviceLoginReady } from "./oauth-authorization.js";
import { mcpServerFor, oauthMethodOption } from "./oauth-declarations.js";
import { connectorRequestErrors, subscribeConnectorChanges, withConnectorConnections, withConnectorProtocols } from "./store-lifecycle.js";

// ── Agent MCP connector ports ────────────────────────────────────────────────────────────────────────────────────────

export function agentMcpEndpoint(config: StoredMcpConfiguration | null | undefined): string | null {
  if (config?.protocol !== "mcp" || config.transport === "stdio" || !mcpCredentialBridge(config) || !config.endpoint || config.source?.stdio
    || (config.mode === "bearer" && config.tokenScheme) || (config.serviceId !== CUSTOM_MCP_SERVICE && !config.source)) return null;
  return config.endpoint;
}

/** Agent consumes Host references; the selected connection owns refresh and target validation. */
export function createAgentConnectorPorts(home: string, resolveToken: typeof resolveMcpConnectionToken = resolveMcpConnectionToken) {
  return {
    async saveMcpConnection(input: { label: string; endpoint: string; secret: string }, assertCurrent: () => void) {
      const connection = withConnectorConnections(home, store => {
        assertCurrent();
        const row = store.createToken({ serviceId: "mcp-bearer", displayName: input.label, token: input.secret });
        try { store.assertTarget(row.connection_id, "mcp-bearer", input.endpoint); return row; }
        catch (error) { store.remove(row.connection_id); throw error; }
      });
      return { connection_id: connection.connection_id, assertCurrent: oauthRefreshGuard(home, connection.connection_id),
        discard: () => { withConnectorConnections(home, store => store.remove(connection.connection_id)); } };
    },
    subscribeMcpConnections: (listener: (id: string) => void) => subscribeConnectorChanges(home, listener),
    async resolveMcpConnection(id: string, endpoint: string, control?: AgentMcpOperationControl) {
      const row = withConnectorConnections(home, store => store.require(id), "required");
      if (!row.enabled || row.disconnected_at) throw connectorRequestErrors.changed("Selected connector account changed or disconnected", { key: "workbench.agent-connector.error.reconnect" });
      if (row.auth_method === "mcp") {
        const config = withConnectorProtocols(home, store => store.get<StoredMcpConfiguration>(id), true);
        if (!config || config.transport === "stdio" || config.serviceId !== CUSTOM_MCP_SERVICE && !config.source)
          throw connectorRequestErrors.native_transport("Connector requires its native transport", { key: "workbench.agent-connector.error.native" });
        const { check, checkCredential, identity } = await captureMcpOperationSource(home, id);
        if (!agentMcpEndpoint(config)) throw connectorRequestErrors.native_transport("Connector requires its native transport", { key: "workbench.agent-connector.error.native" });
        const token = await resolveToken(home, id, endpoint, control);
        checkCredential();
        return { ...(token === null ? {} : { credentialRef: `connector-mcp:${id}`, ...(config.signInHeader ? { credentialHeader: config.signInHeader } : {}) }), revision: row.updated_at, identity,
          assertSourceCurrent: check, assertCurrent: checkCredential };
      }
      const assertCurrent = oauthRefreshGuard(home, id);
      await control?.beforeDispatch?.();
      return withConnectorConnections(home, store => {
        control?.signal?.throwIfAborted();
        control?.assertCurrent?.();
        assertCurrent();
        const connection = store.require(id, "mcp-bearer");
        if (store.state(connection) !== "connected") return null;
        store.assertTarget(id, "mcp-bearer", endpoint);
        const assertSourceCurrent = () => withConnectorConnections(home, current => {
          const active = current.require(id, "mcp-bearer");
          if (!active.enabled || active.disconnected_at || current.targetOrigin(id) !== new URL(endpoint).origin) {
            throw connectorRequestErrors.changed("Selected connector account changed or disconnected", { key: "workbench.agent-connector.error.reconnect" });
          }
        }, "required");
        return { credentialRef: connection.credential_ref ?? undefined, revision: connection.updated_at,
          identity: id, assertSourceCurrent, assertCurrent };
      });
    },
    async resolveMcpCredential(ref: string, control?: AgentMcpOperationControl): Promise<string | null> {
      const id = /^connector-mcp:(.+)$/u.exec(ref)?.[1];
      if (isUuid(id)) {
        const config = withConnectorProtocols(home, store => store.get<StoredMcpConfiguration>(id), true);
        if (config?.protocol !== "mcp" || config.transport === "stdio" || !config.endpoint) return null;
        if (!agentMcpEndpoint(config)) throw connectorRequestErrors.native_transport("Connector requires its native transport", { key: "workbench.agent-connector.error.native" });
        const { checkCredential } = await captureMcpOperationSource(home, id);
        const token = await resolveToken(home, id, config.endpoint, control);
        checkCredential(); return token;
      }
      return withConnectorConnections(home, store => {
        const row = store.list("mcp-bearer").find(item => item.credential_ref === ref);
        return row ? store.resolveToken(row.connection_id, "mcp-bearer") : null;
      }, true) ?? null;
    },
  };
}

// ── Host connector setup method projection ───────────────────────────────────────────────────────────────────────────

function setupLink(label: string, url: string): ConnectorSetupLink {
  if (!url.startsWith("https://")) throw new Error(`connector_method_link_must_be_https:${url}`);
  return { label, url };
}

/** The provider editor and the one-time key request share the same official destinations. */
const modelKeyPages = [
  { template: "openai", provider: "OpenAI", url: "https://platform.openai.com/api-keys" },
  { template: "anthropic", provider: "Anthropic", url: "https://console.anthropic.com/settings/keys" },
];

function modelKeyLink({ provider, url }: typeof modelKeyPages[number]): ConnectorSetupLink {
  return setupLink(t.text("workbench.connector-methods.api-keys", { provider }), url);
}

export function modelKeyPage(template?: string): ConnectorSetupLink | undefined {
  const page = modelKeyPages.find(page => page.template === template);
  return page && modelKeyLink(page);
}

function platformMethods(id: string): readonly ConnectorMethodOption[] {
  switch (id) {
    case "model-api": return [{ kind: "token", support: "paste", note: t.text("workbench.connector-methods.model-api"),
      links: modelKeyPages.map(modelKeyLink) }];
    case "mcp-bearer": return [
      { kind: "token", support: "paste", note: t.text("workbench.connector-methods.mcp-bearer"),
        links: [setupLink(t.text("workbench.connector-methods.mcp-auth-link"), "https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization")] },
      { kind: "mcp", support: "in_app", note: t.text("workbench.connector-methods.remote-mcp"),
        mcp: { endpoint: "", client_registration: "dynamic" },
        links: [setupLink(t.text("workbench.connector-methods.mcp-clients-link"), "https://modelcontextprotocol.io/docs/learn/client-concepts")] },
    ];
    default: return [];
  }
}

/** Methods come from this service's registration, not another service of the same id or an older installation. */
export function connectorMethodsOf(service: RegisteredConnectionService, owner?: McpServiceOwner): readonly ConnectorMethodOption[] {
  const { declaration } = service;
  const oauth = (grant: PluginOAuthMethodDeclaration["grant"]) => declaration.auth.methods.find((method): method is PluginOAuthMethodDeclaration => isDeclaredOAuth(method) && method.grant === grant);
  return projectMethods(service, oauth("authorization_code"), oauth("device"), declaration.auth.methods.find(declaredMcpMethod), owner);
}

function projectMethods(service: RegisteredConnectionService,
  oauth: PluginOAuthMethodDeclaration | undefined, device: PluginOAuthMethodDeclaration | undefined, declaredMcp: PluginMcpMethodDeclaration | undefined,
  owner?: McpServiceOwner): readonly ConnectorMethodOption[] {
  const { declaration, owner: declarer, word } = service;
  const id = declaration.service_id;
  const cli = connectorCli(service);
  const cliOption = (links: readonly ConnectorSetupLink[]): ConnectorMethodOption => ({
    kind: "cli", support: "in_app", links, note: t.text("workbench.connector-methods.cli-sign-in"), cli: cliAvailability(service),
  });
  if (declarer === PLATFORM_OWNER) return platformMethods(id);
  const mcp = mcpServerFor(declaredMcp);
  const oauthOption = (method: PluginOAuthMethodDeclaration, links: readonly ConnectorSetupLink[]): ConnectorMethodOption => ({
    kind: "oauth", support: "in_app", links, login_ready: productApiLoginReady(id, method),
    note: t.text("workbench.connector-methods.oauth-official"),
    oauth: { ...oauthMethodOption(method, word), ...(method.callback ? { callback_path: method.callback.path } : {}),
      ...(method.callback?.host ? { callback_host: method.callback.host } : {}),
      ...(device ? { device: { login_ready: productDeviceLoginReady(id) } } : {}) },
  });
  if (declaration.guides?.length) return declaration.guides.map(guide => {
    const { kind, support } = guide;
    const links = connectorLinks(guide.links, word);
    if (kind === "oauth" && oauth) return oauthOption(oauth, links);
    if (kind === "cli" && cli) return cliOption(links);
    if (kind === "mcp" && mcp) return mcpOption(id, links, guide.connected_note !== undefined ? word(guide.connected_note)
      : support === "in_app" && guide.note !== undefined ? word(guide.note) : "", mcp, owner);
    // A guide can describe an external method. Only a declared credential path can accept credentials.
    const canPaste = kind === "token" && (declaration.request_credential?.token !== undefined || declaration.auth.methods.some(method => method.kind === "token"));
    return { kind, support: canPaste && support === "paste" ? "paste" : "external", links, note: guide.note === undefined ? "" : word(guide.note) };
  });
  const note = declaration.auth_help === undefined ? "" : word(declaration.auth_help);
  const links = connectorLinks(declaration.setup_links ?? [], word);
  const methods: ConnectorMethodOption[] = declaration.auth.methods.some(method => method.kind === "token") ? [{ kind: "token", support: "paste", note, links }] : [];
  if (oauth) methods.push(oauthOption(oauth, links));
  if (cli) methods.push(cliOption(links));
  if (mcp) methods.push(mcpOption(id, links, note, mcp, owner));
  return methods;
}

function mcpOption(connectorId: string, links: readonly ConnectorSetupLink[], note: string, mcp: McpServerConfiguration, owner?: McpServiceOwner): ConnectorMethodOption {
  const auth = mcp.stdio ? t.text("workbench.connector-methods.mcp-stdio")
    : mcp.auth === "none" ? t.text("workbench.connector-methods.mcp-no-auth")
    : mcp.auth === "oauth" ? t.text("workbench.connector-methods.mcp-oauth")
    : mcp.auth === "bearer" ? t.text("workbench.connector-methods.mcp-token")
    : t.text("workbench.connector-methods.mcp-either");
  return { kind: "mcp", support: "in_app", links,
    login_ready: !mcp.stdio && (mcp.auth === "oauth" || mcp.auth === "either") && !mcp.endpoint.includes("{") &&
      (mcp.registration !== "manual" || productMcpClientEligible(connectorId, owner) && Boolean(connectorProductAuth(connectorId, "mcp"))),
    mcp: { endpoint: mcp.endpoint, client_registration: mcp.registration ?? "dynamic", note: auth },
    note: note ? t.text("workbench.connector-methods.mcp-connected-with-note", { note }) : t.text("workbench.connector-methods.mcp-connected") };
}
