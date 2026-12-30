import { ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionExecutionContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, isDirectHuman, mcpReadTrust, permissionScopeKey, subjectKeyOf, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { mcpToolEffect, type AgentMcpToolFacts } from "@molis-ai/molis-work-contracts/services/agent-host";
import { connectorErrors, type McpTrustDetails } from "@molis-ai/molis-work-contracts/services/connector-host";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { mcpToolTarget } from "@molis-ai/molis-work-service-agent-host";
import {
  captureMcpOperationSource, checkCli, cliAvailability, connectCli, connectPreparedCli, controlConnectorConnection,
  declaredMethod, mcpEndpointFor, mcpServerFor, mcpSourcePin, type OAuthConfiguration, oauthEndpointFingerprint,
  readConnectorMcpSeen, setLocalMcpIsolation, startConnectorSetupSubmission, type StoredMcpConfiguration, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { homeIntegrationRegistry, integrationRegistryFor } from "./integration-registry.js";
import { localPersonCaller } from "./local-web-actions.js";
import { settleConnectionNotices } from "./notifications/platform-notices.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

/** The card returns only versions. Endpoints, protocol bindings and credential schemes always come from the Home. */
export function confirmAddresses(home: string, id: string, revision: string, generation: string) {
  const registry = integrationRegistryFor(home);
  return withConnectorConnections(home, (store, read) => {
    const row = store.require(id);
    const config = read<OAuthConfiguration | StoredMcpConfiguration>(id);
    if (config?.protocol === "oauth") {
      const owner = registry.oauthOwner(row.service_id, config.grant);
      const method = declaredMethod(owner, row.service_id);
      config.binding = { plugin_id: owner!.plugin_id, endpoint: oauthEndpointFingerprint(method) };
    }
    if (config?.protocol === "mcp" && config.transport !== "stdio") {
      const owner = registry.mcpOwner(row.service_id);
      const server = mcpServerFor(owner?.method, config.endpoint);
      if (!owner || !server) throw connectorErrors["connector.connection.invalid"]("Connection method is no longer declared", { key: "workbench.connectors.error.method-unsupported" });
      const endpoint = mcpEndpointFor({ [row.service_id]: server }, row.service_id, server.endpointPattern ? config.endpoint : undefined);
      config.endpoint = endpoint;
      config.tokenScheme = server.tokenScheme;
      config.source = mcpSourcePin(owner, endpoint, config.mode);
      delete config.discovery;
    }
    store.confirmAddresses(id, revision, generation, config ?? undefined);
    return store.view(store.require(id));
  });
}

export interface ConnectorWebDoorEntry {
  readonly home: string;
  readonly host?: HostPersonEntry;
  readonly beforeEffect?: () => void | Promise<void>;
  readonly assertCurrent: () => void;
}

export interface ConnectorCliAvailabilityView {
  readonly state: string;
  readonly binary: string;
  readonly install_url: string;
  readonly powershell_module?: string | undefined;
  readonly module_command?: string | undefined;
  readonly version?: string | undefined;
  readonly setup_available: boolean;
  readonly environment_fields?: ReadonlyArray<{ readonly name: string; readonly label: string; readonly secret: boolean }> | undefined;
  readonly note?: string | undefined;
}

export const connectorWebDoor = webEntryDoor<ConnectorWebDoorEntry>("connectors");

export const connectorWebDoorActions = {
  mcpTrust: connectorWebDoor.define({
    capability_id: "connectors.mcp.trust.set",
    scope: "home",
    effect: "local_write",
    title: "Manage MCP tool trust settings",
    description: "Inspect or update read-only annotation trust and remembered tool approvals for one MCP server.",
    input_schema: {
      type: "object",
      properties: {
        server_id: { type: "string" },
        project_id: { type: "string" },
        enabled: { type: "boolean" },
        details: { type: "boolean" },
        identity: { type: "string" },
        revoke: { type: "string" },
        expired: { type: "boolean" },
        grants: { type: "array", items: { type: "string" } },
      },
    },
  }, async (entry, input, caller) => {
    if (!entry.host) throw new ActionError("actions.forbidden", "Only the person can change MCP trust", { text_key: "common.error.forbidden" });
    const check = () => {
      requireSynchronous(caller.assert_authority_current?.());
      caller.signal?.throwIfAborted();
      entry.assertCurrent();
    };
    return mcpTrustSetting(entry.host, entry.home, input as Record<string, unknown>, check, caller);
  }),
  updateConnection: connectorWebDoor.define({
    capability_id: "connectors.connection.update",
    scope: "home",
    effect: "local_write",
    title: "Update non-secret connection settings",
    description: "Rename a saved connection, toggle local MCP isolation, or confirm updated service addresses without handling credentials.",
    input_schema: {
      type: "object",
      properties: {
        connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" },
        display_name: { type: "string" },
        isolated: { type: "boolean" },
        confirm_addresses: { type: "string" },
        revision: { type: "string" },
      },
      required: ["connection_id"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    entry.assertCurrent();
    if (typeof input.isolated === "boolean") {
      setLocalMcpIsolation(entry.home, input.connection_id, input.isolated);
      return { connection_id: input.connection_id };
    }
    if (typeof input.confirm_addresses === "string" && typeof input.revision === "string") {
      return { connection: confirmAddresses(entry.home, input.connection_id, input.revision, input.confirm_addresses) };
    }
    const connection = withConnectorConnections(entry.home, store => {
      let updated = store.require(input.connection_id);
      if (typeof input.display_name === "string") updated = store.rename(updated.connection_id, input.display_name);
      return store.view(updated);
    });
    if (typeof input.display_name === "string") settleConnectionNotices(entry.home, input.connection_id);
    return { connection };
  }),
  disconnectConnection: connectorWebDoor.define({
    capability_id: "connectors.connection.disconnect",
    scope: "home",
    effect: "local_write",
    title: "Disconnect connection",
    description: "Disconnect a saved connection locally while retaining its record for reconnection.",
    input_schema: {
      type: "object",
      properties: { connection_id: { type: "string", pattern: "^[a-z0-9-]{1,100}$" } },
      required: ["connection_id"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    entry.assertCurrent();
    return controlConnectorConnection(entry.home, input.connection_id, "disconnect");
  }),
  cliStatus: connectorWebDoor.define({
    capability_id: "connectors.cli.status.read",
    scope: "home",
    effect: "read",
    title: "Read official CLI availability",
    description: "Inspect whether an official service CLI binary is installed on this computer without executing it.",
    input_schema: { type: "object", properties: { service_id: { type: "string" } }, required: ["service_id"] },
  }, async (entry, input, caller): Promise<ConnectorCliAvailabilityView> => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    entry.assertCurrent();
    return cliAvailability((await homeIntegrationRegistry(entry.home)).connectionService(input.service_id));
  }),
  cliCheck: connectorWebDoor.define({
    capability_id: "connectors.cli.check",
    scope: "home",
    effect: "exec",
    title: "Check official CLI installation",
    description: "Run the official service CLI version check on this computer without reading account credentials.",
    input_schema: { type: "object", properties: { service_id: { type: "string" } }, required: ["service_id"] },
  }, async (entry, input, caller): Promise<ConnectorCliAvailabilityView> => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    entry.assertCurrent();
    const call_id = currentCallId();
    return checkCli(entry.home, input.service_id, {
      actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user",
      principal: { kind: "human", entry: "workbench" }, permissions: [],
      ...(caller.signal ? { signal: caller.signal } : {}), ...(call_id ? { call_id } : {}),
    });
  }),
  cliConnect: connectorWebDoor.define({
    capability_id: "connectors.cli.connect.web",
    scope: "home",
    effect: "exec",
    title: "Complete official CLI connection",
    description: "Verify the signed-in official CLI account and save the connection without accepting secret parameters.",
    input_schema: {
      type: "object",
      properties: {
        service_id: { type: "string" },
        display_name: { type: "string" },
        setup_id: { type: "string" },
      },
      required: ["service_id"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    const beforeEffect = async () => {
      await caller.beforeEffect();
      requireSynchronous(caller.assert_authority_current?.());
      caller.signal?.throwIfAborted();
      entry.assertCurrent();
      await entry.beforeEffect?.();
    };
    if (input.setup_id) {
      return connectPreparedCli(entry.home, input.setup_id, { beforeEffect, ...(caller.signal ? { signal: caller.signal } : {}) }, input.service_id);
    }
    const setup = startConnectorSetupSubmission(entry.home, undefined, { service_id: input.service_id, method: "cli" });
    try {
      return await connectCli(entry.home, { serviceId: input.service_id, displayName: input.display_name ?? "" }, caller.signal, beforeEffect, setup?.submit);
    } catch (error) { setup?.fail(); throw error; }
  }),
};

export const connectorWebDoorProvider = (): ActionProviderRegistration =>
  webEntryProvider("system.connectors.web", "服务连接设置", Object.values(connectorWebDoorActions), { owner: "workbench", key: "workbench.provider.connectors" });

/** POST /trust reads without enabled. The authenticated settings entry supplies the person, never the body. */
async function mcpTrustSetting(host: HostPersonEntry, home: string, body: Record<string, unknown>, assertCurrent: () => void, executionCaller?: ActionExecutionContext) {
  const caller = executionCaller ?? localPersonCaller(undefined, []), permissions = host.permissions?.service;
  const { server_id: serverId, project_id: projectId, enabled, revoke } = body;
  if (!permissions || !isDirectHuman(caller) || (enabled !== undefined || revoke !== undefined) && caller.allowed_effects) {
    throw new ActionError("actions.forbidden", "Only the person can change MCP trust", { text_key: "common.error.forbidden" });
  }
  if (typeof serverId !== "string" || !serverId || serverId.includes(":")
    || projectId !== undefined && (typeof projectId !== "string" || !projectId)
    || enabled !== undefined && typeof enabled !== "boolean"
    || revoke !== undefined && (enabled !== undefined || typeof revoke !== "string" || !revoke || body.details !== true)) {
    throw connectorErrors["connector.mcp.configuration"]("Invalid MCP trust setting", { key: "common.error.invalid" });
  }
  const scope: PermissionScope = projectId ? { kind: "partition", partitionId: projectId } : { kind: "home" };
  const library = projectId ? await host.projectMcp.library() : undefined;
  const project = (await library?.catalog?.())?.find(
    row => row.owner.project_id === projectId && row.server.id === serverId);
  if (projectId && !project) throw connectorErrors["connector.mcp.configuration"]("Unknown project MCP server", { key: "workbench.connectors.error.project-missing" });
  const connector = project ? undefined : await captureMcpOperationSource(home, serverId);
  const identity = project ? project.server.connection_identity : connector!.identity;
  if (body.identity !== undefined && identity !== body.identity) throw new ActionError("actions.provider_changed", "MCP server changed", { text_key: "common.error.conflict" });
  const check = () => { assertCurrent(); connector?.check(); };
  check();
  if (enabled !== undefined) {
    await executionCaller?.beforeEffect();
    check();
    const input = { scope, subjectKey: subjectKeyOf({ kind: "mcp", serverId }), capability: capability.mcpTrustAnnotations };
    if (enabled) {
      await permissions.recordGrant(caller, { ...input, origin: "explicit_grant", source: "ui_toggle", coverage: { identity } }, check);
    } else {
      await permissions.patchToggle(caller, { ...input, enabled: false });
    }
    check();
    if (project) await host.projectMcp.refresh(project.owner);
    else host.connectorMcp!.sync();
    check();
  }
  const trusted = !!mcpReadTrust(permissions, scope, serverId, identity);
  if (body.details !== true) return { enabled: trusted };
  // Use the same local listings as discovery. Opening settings must never start a server or call a tool.
  const base = { server: serverId, scope, connection_identity: identity };
  const tools: AgentMcpToolFacts[] = project
    ? (await library?.tools?.(project.owner) ?? []).filter(tool => tool.server === serverId && tool.connection_identity === identity).map(tool => ({ ...tool, scope }))
    : (readConnectorMcpSeen(home)[serverId]?.tools ?? []).map(tool => ({ ...base, tool: tool.name, input_schema: tool.input_schema, annotations: tool.annotations }));
  check();
  const grants = permissions.listGrantsSync({ scopeKey: permissionScopeKey(scope), capabilityPrefix: capability.mcpTool(serverId, ""), effect: "allow" })
    .filter(grant => grant.source === "approval_card" && grant.coverage?.kind === "mcp-tool" && grant.coverage.server === serverId);
  const result: McpTrustDetails = { enabled: trusted, identity, reads: [], remembered: [], ask: [] };
  const targets = new Map(tools.map(facts => [facts.tool, mcpToolTarget(facts).key]));
  for (const grant of grants) {
    const tool = grant.coverage?.tool;
    if (typeof tool !== "string" || !tool) continue;
    const expired = grant.capability !== targets.get(tool);
    const group = result.remembered.find(row => row.tool === tool && !!row.expired === expired);
    if (group) group.grants.push(grant.grantId);
    else result.remembered.push({ tool, grants: [grant.grantId], ...(expired ? { expired: true } : {}) });
  }
  if (revoke !== undefined) {
    // Recheck the exact group shown. Revoking an old schema must leave a new approval for this name intact.
    const group = result.remembered.find(row => row.tool === revoke && !!row.expired === !!body.expired);
    if (!group || JSON.stringify(body.grants) !== JSON.stringify(group.grants)) throw new ActionError("actions.provider_changed", "MCP grants changed", { text_key: "common.error.conflict" });
    await executionCaller?.beforeEffect();
    for (const id of group.grants) { check(); await permissions.revoke(caller, id); }
    result.remembered.splice(result.remembered.indexOf(group), 1);
  }
  for (const { tool, annotations } of tools) {
    const read = mcpToolEffect(annotations, true) === "read";
    if (read) result.reads.push(tool);
    if ((!read || !trusted) && !result.remembered.some(row => row.tool === tool && !row.expired)) result.ask.push(tool);
  }
  check();
  return result;
}
