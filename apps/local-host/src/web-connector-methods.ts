import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { handleConnectorLocalHttp } from "./web-connector-local.js";
import { mcpToolTarget } from "@molis-ai/molis-work-service-agent-host";
import { mcpToolEffect, type AgentMcpToolFacts } from "@molis-ai/molis-work-contracts/services/agent-host";
import { connectorErrors, type McpTrustDetails } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readLocalWebBody, requestAbortSignal, requestHost, respondLocalWebRefusal, sendLocalWebJson, writeLocalJson } from "./web-http.js";
import { capability, isDirectHuman, mcpReadTrust, permissionScopeKey, subjectKeyOf, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { captureMcpOperationSource, completeMcpAuthorization, inspectMcpConnection, startMcpConnection, type StartMcpConnectionInput } from "./connectors/mcp-transport.js";
import { handleConnectorApiMethodsHttp } from "./web-connector-api-methods.js";
import { connectorAuthorizationEnded } from "./connectors/oauth.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readConnectorMcpSeen, connectorMcpCapabilityId, connectorMcpResourceCapabilityId, type ConnectorMcpDirectory, type ConnectorMcpTool } from "./connectors/outbound-mcp.js";
import { EXTERNAL_MCP_PERMISSION } from "./connectors/outbound-mcp.js";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { bindLocalWebActions, localPersonCaller } from "./local-web-actions.js";

const PREFIX = "/api/settings/connectors/methods/mcp";
const CONNECTION = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/mcp$/u;

export async function handleConnectorMethodsHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string | undefined, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, assertAccountCurrent?: () => void): Promise<boolean> {
  const directory = localHost.connectorMcp;
  if (!home || !directory) return false;
  // Whenever the person lists a connection's tools, the shared directory follows what the server offers now.
  const remember = directory.remember;
  const sessionCurrent = captureWebSessionAuthority();
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Connection request cancelled", { text_key: "common.error.cancelled" }));
  // An installation keeps going after the page that started it closes (ASC-07): it checks the person and the Host, not this connection.
  const assertAuthorized = () => {
    sessionCurrent();
    assertAccountCurrent?.();
    if (localHost.lifecycle() !== "running") throw connectorErrors["connector.connection.invalid"]("Host closed during connection setup", { key: "workbench.connectors.error.closed" });
  };
  const assertCurrent = () => {
    disconnected.signal.throwIfAborted();
    assertAuthorized();
  };
  const mcpControl = { signal: disconnected.signal, beforeDispatch: assertCurrent, assertCurrent };
  try {
    if (await handleConnectorLocalHttp(request, response, url, home, remember, assertAuthorized)) return true;
    if (await handleConnectorApiMethodsHttp(request, response, url, home, remember, assertCurrent, { signal: disconnected.signal, assertCurrent })) return true;
    const item = CONNECTION.exec(url.pathname);
    if (url.pathname !== `${PREFIX}/start` && url.pathname !== `${PREFIX}/complete` && url.pathname !== `${PREFIX}/callback` && url.pathname !== `${PREFIX}/trust` && !item) return false;
    try {
      const host = requestHost(request);
      if (!host) throw connectorErrors["connector.mcp.configuration"]("Authorization callback requires a local origin", { key: "workbench.connectors.error.local-only" });
      const origin = `http://${host}`;
      if (url.pathname === `${PREFIX}/callback` && request.method === "GET") {
        assertCurrent();
        const result = await completeMcpAuthorization(home, { state: url.searchParams.get("state") ?? "", code: url.searchParams.get("code") ?? "", error: url.searchParams.get("error") ?? undefined, origin, callback: origin + url.pathname });
        remember(result.connectionId, result.tools, result.resources);
        connectorAuthorizationEnded(response, "connected", { service: result.serviceId, connection: result.connectionId });
        return true;
      }
      if (request.method !== "POST") { sendLocalWebJson(response, 405, { error: "Method not allowed" }); return true; }
      const body = await readLocalWebBody(request);
      assertCurrent();
      if (url.pathname === `${PREFIX}/trust`) {
        sendLocalWebJson(response, 200, await mcpTrustSetting(localHost, home, body, assertCurrent));
        return true;
      }
      if (url.pathname === `${PREFIX}/complete` && typeof body.returned_url === "string") {
        const result = await completeMcpAuthorization(home, { origin, returnedUrl: body.returned_url });
        remember(result.connectionId, result.tools, result.resources);
        sendLocalWebJson(response, 200, result);
        return true;
      }
      if (url.pathname === `${PREFIX}/start`) {
        const result = await startMcpConnection(home, {
          serviceId: typeof body.service_id === "string" ? body.service_id : "",
          displayName: typeof body.display_name === "string" ? body.display_name : "",
          endpoint: typeof body.endpoint === "string" ? body.endpoint : undefined,
          authentication: body.authentication as StartMcpConnectionInput["authentication"],
          transport: body.transport as StartMcpConnectionInput["transport"],
          clientId: typeof body.client_id === "string" ? body.client_id : undefined,
          clientSecret: typeof body.client_secret === "string" ? body.client_secret : undefined,
          token: typeof body.token === "string" ? body.token : undefined,
          connectionId: typeof body.connection_id === "string" ? body.connection_id : undefined,
          expectedRevision: typeof body.expected_revision === "string" ? body.expected_revision : undefined,
          setupId: typeof body.setup_id === "string" ? body.setup_id : undefined,
          redirectUri: typeof body.redirect_uri === "string" ? body.redirect_uri : undefined,
          origin,
        }, mcpControl);
        assertCurrent();
        if ("tools" in result && result.tools) remember(result.connectionId, result.tools as ConnectorMcpTool[], result.resources);
        sendLocalWebJson(response, 200, { connection_id: result.connectionId, authorization_id: result.authorizationId, authorization_url: result.authorizationUrl,
          ...("tools" in result ? { tools: result.tools, resources: result.resources } : {}) });
        return true;
      }
      if (item && body.action === "inspect") {
        const inspected = await inspectMcpConnection(home, item[1]!, mcpControl);
        assertCurrent();
        remember(item[1]!, inspected.tools as ConnectorMcpTool[], inspected.resources);
        sendLocalWebJson(response, 200, inspected);
        return true;
      }
      // Reading and calling run the same registered actions workflows, Agents and granted MCP clients use; connecting never calls tools.
      if (item && body.action === "read" && typeof body.uri === "string") {
        sendLocalWebJson(response, 200, await runThroughDirectory(localHost, directory, home, item[1]!, connectorMcpResourceCapabilityId(item[1]!), { uri: body.uri },
          () => connectorErrors["connector.mcp.configuration"]("No MCP resources available", { key: "workbench.connectors.error.resources-missing" }), mcpControl));
        return true;
      }
      if (item && body.action === "call" && typeof body.name === "string" && body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)) {
        sendLocalWebJson(response, 200, await runThroughDirectory(localHost, directory, home, item[1]!, connectorMcpCapabilityId(item[1]!, body.name), body.arguments as Record<string, unknown>,
          () => connectorErrors["connector.mcp.configuration"]("Selected MCP tool unavailable", { key: "workbench.connectors.error.tool-missing" }), mcpControl));
        return true;
      }
      throw connectorErrors["connector.mcp.configuration"]("Missing MCP operation or arguments", { key: "workbench.connectors.error.select-operation" });
    } catch (error) {
      if (request.method === "GET" && url.pathname === `${PREFIX}/callback`) {
        connectorAuthorizationEnded(response, url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed");
        return true;
      }
      const refusal = error instanceof ActionError && Object.hasOwn(connectorErrors, error.code) && !error.code.startsWith("connector.mcp.")
        ? connectorErrors["connector.mcp.provider"]("MCP connection failed", { key: "workbench.connectors.error.mcp-failed" }) : error;
      // A refusal keeps its own status, code and details (a changed MCP server or grant group is 409 `actions.provider_changed`, RB-P1-06);
      // only an authorization the page must redo answers 401 under the one code it reads.
      respondLocalWebRefusal({ respond: (status, body) => {
        const authorization = body.code === "actions.reauthorize" || body.code === "connector.mcp.authorization";
        writeLocalJson(response, authorization ? 401 : status, authorization ? { ...body, code: "connector.mcp.authorization" } : body);
      } }, refusal);
    }
    return true;
  } finally {
    disconnected.dispose();
  }
}

/** POST /trust reads without enabled. The authenticated settings entry supplies the person, never the body. */
async function mcpTrustSetting(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, home: string, body: Record<string, unknown>, assertCurrent: () => void) {
  const caller = localPersonCaller(undefined, []), permissions = host.permissions?.service;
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

/** A connection never listed before is listed once, then used through the directory like any other. */
async function runThroughDirectory(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, directory: ConnectorMcpDirectory, home: string, connectionId: string, capabilityId: string,
  input: Record<string, unknown>, missing: () => ActionError, control: { signal: AbortSignal; beforeDispatch: () => void; assertCurrent: () => void }): Promise<unknown> {
  const actions = bindLocalWebActions(localHost, undefined, [EXTERNAL_MCP_PERMISSION, PLUGIN_CONNECTIONS_PERMISSION], { signal: control.signal, assertCurrent: control.assertCurrent });
  let reference = directory.reference(connectionId, capabilityId);
  if (!reference) {
    const inspected = await inspectMcpConnection(home, connectionId, control);
    control.assertCurrent();
    directory.remember(connectionId, inspected.tools as ConnectorMcpTool[], inspected.resources);
    reference = directory.reference(connectionId, capabilityId);
  }
  if (!reference) throw missing();
  const view = await actions.discoverOne(reference);
  if (!view) throw missing();
  return actions.invoke(view, input);
}
