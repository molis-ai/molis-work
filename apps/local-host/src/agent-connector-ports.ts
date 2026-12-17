import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { AgentMcpOperationControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { captureMcpOperationSource, mcpCredentialBridge, resolveMcpConnectionToken, type StoredMcpConfiguration } from "./connectors/mcp-transport.js";
import { oauthRefreshGuard } from "./connectors/oauth.js";
import { connectorRequestErrors, CUSTOM_MCP_SERVICE, subscribeConnectorChanges, withConnectorConnections, withConnectorProtocols } from "./connectors/store.js";

export function agentMcpEndpoint(config: StoredMcpConfiguration | null | undefined): string | null {
  if (config?.protocol !== "mcp" || config.transport === "stdio" || !mcpCredentialBridge(config) || !config.endpoint || config.transport === "sse" || config.source?.stdio ||
    (config.mode === "bearer" && config.tokenScheme) || (config.serviceId !== CUSTOM_MCP_SERVICE && !config.source)) return null;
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
        return { ...(token === null ? {} : { credentialRef: `connector-mcp:${id}` }), revision: row.updated_at, identity,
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
