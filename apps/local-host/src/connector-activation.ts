import { cleanupConnectorInstallation } from "./connector-tool-cleanup.js";
import type { LocalMcpConfiguration } from "./connector-local-mcp.js";
import { connectionGenerationHolds, normalizeConnectorTokenInput, type ConnectionGeneration, type ConnectorConnectionDeclarer } from "@molis-ai/molis-work-service-connector-host";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { withConnectorConnections, type ConnectorConnectionStore } from "./connector-connection-store.js";
import { withConnectorProtocols, type ConnectorProtocolConfiguration } from "./connector-protocol-store.js";
import { connectionChanged } from "./connection-change-events.js";
import { connectionTenantOrigin, serviceTenant } from "./connector-request-credentials.js";
import type { OAuthServiceOwner } from "./integration-registry.js";
import type { McpSourceCheck, McpSourceSnapshot } from "./connector-mcp-configuration.js";
import type { McpConfiguration } from "./connector-mcp.js";
import { requiresMcpDeclaration } from "./connector-mcp-endpoint.js";

type Input<K extends "createToken" | "upsertOAuth" | "saveProtocol" | "saveCli"> = Parameters<ConnectorConnectionStore[K]>[0];
/**
 * The connection a completion writes over, and its generation when the wait began (`undefined`: it did not exist yet). A rename, or a
 * disable followed by enable, meanwhile still lets it write; a removal, disconnect, new authorization or a connection left disabled does not
 * (BM-1117; the user's 12-01 ruling 「推广，全部统一」).
 */
type Target = { connectionId: string; expected?: ConnectionGeneration;
  /** The name when the wait began: a new key renames the connection only to a name the person asked for, never back over a rename meanwhile. */
  name?: string };
function targetHolds(store: ConnectorConnectionStore, target: Target): boolean {
  const now = store.generation(target.connectionId);
  return target.expected ? connectionGenerationHolds(target.expected, now) : !now;
}
/** Private completion material. Stored only in the encrypted authorization record; never an action input or output. */
export type ConnectorActivation =
  /** `declarer`: the signed package that declared the service when this was prepared, which a new connection is pinned to (T-134). */
  | { kind: "token"; input: Input<"createToken">; target?: Target; declarer?: ConnectorConnectionDeclarer }
  | { kind: "oauth"; input: Input<"upsertOAuth">; target: Target; credentials: Record<string, string | null>; protocol?: ConnectorProtocolConfiguration;
    /** The generic flow's pins (W5-11 §3.2), judged again before a held result takes effect; never saved with the connection. */
    declaration?: { plugin: Omit<OAuthServiceOwner, "method" | "word">; fingerprint: string } }
  | { kind: "mcp"; input: Input<"saveProtocol">; target: Target; credentials: Record<string, string | null>; protocol: ConnectorProtocolConfiguration;
    declaration?: McpSourceSnapshot }
  | { kind: "cli"; input: Omit<Input<"saveCli">, "expectedGenerations">; generations: Array<[string, ConnectionGeneration]>; binary: string; fingerprint: string; installation_id?: string };

/** No await between the owner's final intent check and activation. A changed connection must be re-prepared. */
export function activateConnectorConnection(home: string, completion: ConnectorActivation, mcpCheck?: McpSourceCheck) {
  if (completion.kind === "token") completion = { ...completion, input: normalizeConnectorTokenInput(completion.input) };
  // A tenant's service is pinned to the tenant its credential was checked on (BL-595): a reauthorization on another tenant is refused
  // before anything is written, so plugin requests never take a credential to a tenant the connection was not made for.
  const tenantOrigin = completion.kind === "token" ? connectionTenantOrigin(completion.input.serviceId, { token: completion.input.token })
    : completion.kind === "oauth" ? connectionTenantOrigin(completion.input.serviceId, { context: (completion.protocol as { context?: Record<string, string> } | undefined)?.context }) : null;
  if (completion.kind !== "cli" && completion.target) {
    const { holds, pinned } = withConnectorConnections(home, store => {
      const previous = store.get(completion.target!.connectionId);
      return { holds: targetHolds(store, completion.target!), pinned: tenantOrigin && previous ? store.targetOrigin(previous.connection_id) : null };
    });
    if (!holds) throw changed();
    if ((completion.kind === "token" || completion.kind === "oauth") && serviceTenant(completion.input.serviceId) && !tenantOrigin) {
      throw connectorErrors["connector.connection.invalid"]("无法确认账号所属的站点，请在「服务连接」里重新连接");
    }
    if (pinned && pinned !== tenantOrigin) throw connectorErrors["connector.connection.service_mismatch"](`这条连接是 ${pinned} 的；要连 ${tenantOrigin}，请新增连接`);
  }
  assertMcpActivationSource(completion, mcpCheck);
  if (completion.kind === "oauth" || completion.kind === "mcp") {
    const prefix = completion.kind === "mcp" || completion.protocol ? "connector-protocol:" : "connector-connection:";
    runWithMolisWorkHome(home, () => {
      const secrets = createFileSecretStore();
      const entries = Object.entries(completion.credentials);
      if (entries.some(([ref]) => !ref.startsWith(`${prefix}${completion.target.connectionId}:`))) throw connectorErrors["connector.connection.invalid"]("授权凭据不属于所选连接");
      for (const [ref, value] of entries) { if (value === null) secrets.delete(ref); else secrets.put(ref, value); }
    });
  }
  const row = withConnectorConnections(home, store => {
    const saved = save(store);
    if (tenantOrigin) store.assertTarget(saved.connection_id, saved.service_id, tenantOrigin);
    return saved;
  });
  function save(store: ConnectorConnectionStore) {
    // Judged again in the same synchronous write as the save: nothing can change the connection between this check and the row.
    if (completion.kind !== "cli" && completion.target && !targetHolds(store, completion.target)) throw changed();
    if (completion.kind === "oauth") return store.upsertOAuth({ ...completion.input, displayName: nameToSave(store, completion.target, completion.input.displayName) });
    if (completion.kind === "mcp") return store.saveProtocol({ ...completion.input, displayName: nameToSave(store, completion.target, completion.input.displayName) });
    if (completion.kind === "cli") return store.saveCli({ ...completion.input, expectedGenerations: new Map(completion.generations) });
    // A package's service: the connection and its pin to the package that declared the service are written together (T-134). A new token for
    // a connection that is already made (`target`) never moves the pin.
    if (!completion.target) return store.createToken(completion.input, completion.declarer);
    const current = store.require(completion.target.connectionId, completion.input.serviceId);
    if (completion.input.accountLabel && current.account_label && completion.input.accountLabel !== current.account_label) throw connectorErrors["connector.connection.invalid"]("授权账号与原连接不同，请新增连接");
    const name = nameToSave(store, completion.target, completion.input.displayName);
    if (name !== current.display_name) store.rename(current.connection_id, name);
    return store.replaceToken(current.connection_id, completion.input.token);
  }
  const oldInstallation = completion.kind === "cli" || completion.kind === "mcp" ? withConnectorProtocols(home, store => store.get<LocalMcpConfiguration>(row.connection_id), true)?.installation_id : undefined;
  if (completion.kind === "cli") {
    const config = { connectionId: row.connection_id, serviceId: row.service_id, protocol: "cli" as const, binary: completion.binary, fingerprint: completion.fingerprint, ...(completion.installation_id ? { installation_id: completion.installation_id } : {}) };
    withConnectorProtocols(home, store => store.save(config));
  }
  if (completion.kind === "oauth" || completion.kind === "mcp") {
    if (completion.protocol) withConnectorProtocols(home, store => store.save(completion.protocol!));
  }
  const cleanup = cleanupConnectorInstallation(home, oldInstallation);
  connectionChanged(home, row.connection_id);
  return { ...withConnectorConnections(home, store => store.view(row)), ...(cleanup ? { cleanup } : {}) };
}

/** The name to save: the one the person asked for, or the connection's current one when they kept the name it had (a rename meanwhile stays). */
function nameToSave(store: ConnectorConnectionStore, target: Target, displayName: string): string {
  return target.name !== undefined && displayName === target.name ? store.get(target.connectionId)?.display_name ?? displayName : displayName;
}

function changed() {
  return connectorErrors["connector.connection.invalid"]("原连接在等待期间已变化，请重新准备接入");
}

/** Final synchronous check against the live registry object, including a held completion read after the last await. */
export function assertMcpActivationSource(completion: ConnectorActivation, check?: McpSourceCheck): void {
  if (completion.kind !== "mcp") return;
  const config = completion.protocol as McpConfiguration;
  if (requiresMcpDeclaration(config.serviceId, config.endpoint, config.transport) && !check) throw connectorErrors["connector.mcp.configuration"]("MCP 声明来源未经当前宿主核实，请重新连接");
  check?.(config, completion.declaration);
}
