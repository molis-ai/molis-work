import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionExecutionContext, type ActionProviderRegistration, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, isDirectHuman, mcpReadTrust, permissionScopeKey, subjectKeyOf, type PermissionScope } from "@molis-ai/molis-work-contracts/platform/permissions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { mcpToolEffect, type AgentMcpToolFacts } from "@molis-ai/molis-work-contracts/services/agent-host";
import { connectorErrors, type McpTrustDetails } from "@molis-ai/molis-work-contracts/services/connector-host";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { mcpToolTarget } from "@molis-ai/molis-work-service-agent-host";
import { settleConnectionNotices } from "./notifications/platform-notices.js";
import {
  activateConnectorConnection, ApiOAuthError, cancelConnectorAuthorization, type CandidateCheck, captureMcpOperationSource, checkCandidateKey, checkCli,
  checkConnectorSetupSubmission, cliAvailability, cliLoginJob, completeApiOAuth, completeMcpAuthorization, connectCli, type ConnectorActivation,
  connectorAuthorizationEnded, connectorAuthorizationStatus, connectorManagementActions, connectorMcpCapabilityId, type ConnectorMcpDirectory,
  connectorMcpResourceCapabilityId, type ConnectorMcpTool, connectorMethodsOf, connectorUsagesAction, connectorUsagesSwitchAction, connectPreparedCli,
  controlConnectorConnection, declaredMethod, EXTERNAL_MCP_PERMISSION, inspectApiConnection, inspectCliConnection, inspectMcpConnection, isOAuthCallback,
  listConnectorConnectionViews, listConnectorSettingsCards, managementErrors, mcpEndpointFor, mcpServerFor, mcpSourcePin, normalizeConnectorTokenInput,
  type OAuthConfiguration, oauthEndpointFingerprint, pollDeviceOAuth, preparedCliRequest, readConnectorMcpSeen, rememberCandidateCheck,
  saveConnectorAuthorizationPresentation, startApiOAuth, startCliLogin, startConnectorSetupSubmission, startDeviceOAuth, startMcpConnection,
  type StartMcpConnectionInput, type StoredMcpConfiguration, setLocalMcpIsolation, submitLocalMcpSetup, verifyEnabledConnection, withConnectorConnections, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import { oauthReturnLocation, requestedOAuthReturn } from "./onboarding-sign-in.js";
import { homeIntegrationRegistry, integrationRegistryFor } from "./integration-registry.js";
import { bindLocalWebActions, localPersonCaller } from "./local-web-actions.js";
import type { HostActionClients, HostPersonEntry } from "./project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, requestAbortSignal, requestHost, respondLocalWebRefusal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

const CONNECTION_ITEM_PATH = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)$/u;
const METHOD_API_ROOT = "/api/settings/connectors/methods";
const METHOD_API_ITEM = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/(verify|preview)$/u;
const MCP_METHOD_PREFIX = "/api/settings/connectors/methods/mcp";
const MCP_CONNECTION_PATH = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/mcp$/u;

export async function handleLocalConnectorsSettingsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  homeDirectory: string | undefined,
): Promise<boolean> {
  if (!homeDirectory) return false;
  const method = request.method ?? "";
  if (method === "GET" && url.pathname === "/api/settings/connectors") {
    sendJson(response, 200, { connectors: await listConnectorSettingsCards(homeDirectory) });
    return true;
  }
  return false;
}

/**
 * Settings checks use the common owner action for both Home and project connections. Where a connection is used, and moving those uses
 * to another account of the service (ASC-59), are the same registered actions Agents and MCP see; the page adds no check of its own.
 */
export async function handleConnectionActionsHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: BoundActionClient): Promise<boolean> {
  const match = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)(?:\/(verify|preview|manage|usages|switch))?$/.exec(url.pathname);
  if (!match || !match[1]!.startsWith("mcp-") && !["verify", "manage", "usages", "switch"].includes(match[2] ?? "")) return false;
  const connection_id = match[1]!;
  try {
    if (request.method === "POST" && match[2] === "verify") sendJson(response, 200, await actions.invoke(connectorManagementActions.check, { connection_id }));
    else if (request.method === "POST" && match[2] === "manage") {
      const body = await readLocalWebBody(request);
      sendJson(response, 200, body.action === "remove"
        ? await actions.invoke(connectorManagementActions.remove, { connection_id })
        : await actions.invoke(connectorManagementActions.control, { connection_id, action: body.action }));
    } else if (request.method === "GET" && match[2] === "usages") sendJson(response, 200, await actions.invoke(connectorUsagesAction, { connection_id }));
    // The connection in the address is the one switched to; the body names only the one switched from. Anything else in the body is
    // refused by the action's own input schema (S-108), never read as who is asking.
    else if (request.method === "POST" && match[2] === "switch") {
      const input = { ...await readLocalWebBody(request), to_connection_id: connection_id } as { from_connection_id: string; to_connection_id: string };
      sendJson(response, 200, await actions.invoke(connectorUsagesSwitchAction, input));
    }
    else if (request.method === "GET" && !match[2] || request.method === "POST" && match[2] === "preview") {
      const connection = (await actions.invoke(connectorManagementActions.list, {})).connections.find(row => row.connection_id === connection_id);
      if (!connection) throw new ActionError("actions.missing", "Project MCP connection not found", { text_key: "workbench.web.error.connection-missing" });
      sendJson(response, 200, { connection, ...(connection.source === "project_mcp" ? { tools: connection.tools } : {}) });
    } else writeLocalJson(response, 405, { error: "Method not allowed" });
  } catch (error) { sendLocalWebRefusal(response, error); }
  return true;
}

/** Why a key checked before saving was not saved, by the read's code (`connector-access.ts`); the page words each its own way. */
function candidateFailureRefusal(error: unknown): ActionError | undefined {
  if (!(error instanceof ActionError)) return undefined;
  const retry_at = typeof error.details?.retry_at === "string" ? error.details.retry_at : undefined;
  const options = { kind: error.kind, details: retry_at ? { retry_at } : undefined };
  if (error.code === "connector.read.refused") return new ActionError(error.code, "Candidate key check failed", { ...options, text_key: "workbench.connectors.error.candidate-refused" });
  if (error.code === "connector.read.unreachable") return new ActionError(error.code, "Candidate key check failed", { ...options, text_key: "workbench.connectors.error.candidate-unreachable" });
  if (error.code === "connector.read.answered") return new ActionError(error.code, "Candidate key check failed", { ...options, text_key: "workbench.connectors.error.candidate-unconfirmed" });
  if (error.code === "connector.check.rate_limited") return new ActionError(error.code, "Candidate key check failed", { ...options, text_key: "workbench.connectors.error.candidate-rate" });
  return undefined;
}

/** A key the service accepted before it was saved: that check is the first one of the version just written (§13.2). */
function passedCheck(home: string, connectionId: string, checked: CandidateCheck | null) {
  return checked ? rememberCandidateCheck(home, connectionId, checked) : undefined;
}

/** The card returns only versions. Endpoints, protocol bindings and credential schemes always come from the Home. */
function confirmAddresses(home: string, id: string, revision: string, generation: string) {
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

async function createTokenConnection(
  request: IncomingMessage,
  response: ServerResponse,
  homeDirectory: string,
  signal: AbortSignal,
  assertCurrent: () => void,
): Promise<void> {
  assertCurrent();
  const body = await readLocalWebBody(request);
  assertCurrent();
  const registry = await homeIntegrationRegistry(homeDirectory);
  assertCurrent();
  const currentService = () => {
    const service = typeof body.service_id === "string" ? registry.connectionService(body.service_id) : undefined;
    if (service?.generation !== body.generation) throw connectorErrors["connector.connection.invalid"]("Service generation changed", { key: "workbench.connectors.error.address-changed" });
    return service;
  };
  const service = currentService();
  if (!service || !connectorMethodsOf(service, registry.mcpOwner(service.declaration.service_id)).some(method => method.kind === "token" && method.support === "paste")) {
    throw connectorErrors["connector.connection.invalid"]("No pasteable credentials for this service", { key: "workbench.connectors.error.paste-unsupported" });
  }
  const setupId = typeof body.setup_id === "string" ? body.setup_id : undefined, plan = { service_id: service.declaration.service_id, method: "token" as const };
  // The key is checked before anything is written (§13.6 ④d): a key the service refuses leaves no connection, and a prepared request
  // stays open for another try. The request is begun only after the check, so a refusal does not end it.
  checkConnectorSetupSubmission(homeDirectory, setupId, plan);
  const completion: ConnectorActivation = { kind: "token", input: normalizeConnectorTokenInput({
    serviceId: plan.service_id, displayName: body.display_name as string,
    token: body.token as string, accountLabel: typeof body.account_label === "string" ? body.account_label : null,
  }) };
  const checked = await checkCandidateKey(homeDirectory, { serviceId: completion.input.serviceId, token: completion.input.token }, { signal });
  assertCurrent();
  currentService();
  const setup = startConnectorSetupSubmission(homeDirectory, setupId, plan);
  try {
    assertCurrent();
    setup?.assertCurrent();
    const result = setup ? setup.submit(completion) : { connection: activateConnectorConnection(homeDirectory, completion) };
    const verification = passedCheck(homeDirectory, result.connection.connection_id, checked);
    sendJson(response, 201, { ...result, ...(verification ? { verification } : {}) });
  } catch (error) { setup?.fail(); throw error; }
}

interface ConnectorWebDoorEntry {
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

const connectorWebDoor = webEntryDoor<ConnectorWebDoorEntry>("connectors");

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

async function patchConnectorConnection(
  request: IncomingMessage,
  response: ServerResponse,
  homeDirectory: string,
  connectionId: string,
  remember: ConnectorMcpDirectory["remember"] | undefined,
  signal: AbortSignal,
  assertCurrent: () => void,
  actions?: BoundActionClient,
  host?: Pick<HostActionClients, "actionClient" | "homeActionClient">,
): Promise<void> {
  assertCurrent();
  const body = await readLocalWebBody(request);
  assertCurrent();
  const doorCall = host ? { host, request, entry: { home: homeDirectory, assertCurrent }, signal, assertCurrent } : undefined;
  if (typeof body.isolated === "boolean") {
    const result = doorCall
      ? await connectorWebDoor.invoke(doorCall, connectorWebDoorActions.updateConnection.definition, { connection_id: connectionId, isolated: body.isolated })
      : (setLocalMcpIsolation(homeDirectory, connectionId, body.isolated), { connection_id: connectionId });
    assertCurrent();
    sendJson(response, 200, result);
    return;
  }
  if (typeof body.confirm_addresses === "string" && typeof body.revision === "string") {
    const result = doorCall
      ? await connectorWebDoor.invoke(doorCall, connectorWebDoorActions.updateConnection.definition, { connection_id: connectionId, confirm_addresses: body.confirm_addresses, revision: body.revision })
      : { connection: confirmAddresses(homeDirectory, connectionId, body.revision, body.confirm_addresses) };
    assertCurrent();
    sendJson(response, 200, result);
    return;
  }
  // C-02: token replacement stays direct so secrets never enter ActionService or ActionCallLog.
  if (typeof body.token !== "string") {
    let renamed: { connection: unknown } | undefined;
    if (typeof body.display_name === "string") {
      renamed = doorCall
        ? await connectorWebDoor.invoke(doorCall, connectorWebDoorActions.updateConnection.definition, { connection_id: connectionId, display_name: body.display_name }) as { connection: unknown }
        : (() => {
          const updated = withConnectorConnections(homeDirectory, store => store.view(store.rename(store.require(connectionId).connection_id, body.display_name as string)));
          settleConnectionNotices(homeDirectory, connectionId);
          return { connection: updated };
        })();
    }
    if (typeof body.enabled === "boolean") {
      assertCurrent();
      if (actions) {
        const result = await actions.invoke(connectorManagementActions.control, { connection_id: connectionId, action: body.enabled ? "enable" : "disable" });
        assertCurrent();
        sendJson(response, 200, result);
        return;
      }
      const result = controlConnectorConnection(homeDirectory, connectionId, body.enabled ? "enable" : "disable");
      const verification = body.enabled && remember ? await verifyEnabledConnection(homeDirectory, connectionId, remember) : undefined;
      assertCurrent();
      sendJson(response, 200, { ...result, ...(verification ? { verification } : {}) });
      return;
    }
    const connection = renamed ? renamed.connection : withConnectorConnections(homeDirectory, store => store.view(store.require(connectionId)));
    assertCurrent();
    sendJson(response, 200, { connection });
    return;
  }
  const completion: ConnectorActivation = withConnectorConnections(homeDirectory, store => {
    const current = store.require(connectionId);
    if (store.addressChange(current)) throw connectorErrors["connector.connection.invalid"]("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" });
    return { kind: "token", input: normalizeConnectorTokenInput({ serviceId: current.service_id, displayName: typeof body.display_name === "string" ? body.display_name : current.display_name, token: body.token as string }),
      target: { connectionId: current.connection_id, expectedRevision: current.updated_at } };
  }, "required");
  const setupId = typeof body.setup_id === "string" ? body.setup_id : undefined;
  const plan = { service_id: completion.input.serviceId, method: "token" as const, connection_id: connectionId };
  // A new key replaces the old one only once the service accepts it (§13.6 ④d): until then, and when it is refused, the old key stays.
  // The check is held to the version of the connection read above, and the save compares that version again.
  checkConnectorSetupSubmission(homeDirectory, setupId, plan);
  const checked = completion.target?.expectedRevision ? await checkCandidateKey(homeDirectory, { serviceId: completion.input.serviceId,
    token: completion.input.token, target: { connectionId: completion.target.connectionId, expectedRevision: completion.target.expectedRevision } }, { signal }) : null;
  assertCurrent();
  const setup = startConnectorSetupSubmission(homeDirectory, setupId, plan);
  if (setup) {
    try {
      assertCurrent();
      const result = setup.submit(completion);
      const verification = passedCheck(homeDirectory, connectionId, checked);
      sendJson(response, 200, { ...result, ...(verification ? { verification } : {}) });
      return;
    } catch (error) { setup.fail(); throw error; }
  }
  const connection = activateConnectorConnection(homeDirectory, completion);
  // A replaced key was checked before it went in.
  const verification = passedCheck(homeDirectory, connectionId, checked);
  sendJson(response, 200, { connection, ...(verification ? { verification } : {}) });
}

export async function handleConnectorConnectionsHttp(
  request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory?: string,
  remember?: ConnectorMcpDirectory["remember"],
  actions?: BoundActionClient,
  accountCurrent?: () => void,
  host?: Pick<HostActionClients, "actionClient" | "homeActionClient">,
): Promise<boolean> {
  if (!homeDirectory) return false;
  if (actions && await handleConnectionActionsHttp(request, response, url, actions)) return true;
  const sessionCurrent = captureWebSessionAuthority();
  const authorization = /^\/api\/settings\/connectors\/authorizations\/([^/]+)$/u.exec(url.pathname);
  if (authorization && isUuid(authorization[1]) && ["GET", "DELETE"].includes(request.method ?? "")) {
    if (request.method === "DELETE") {
      try {
        sessionCurrent();
        accountCurrent?.();
      } catch (error) {
        sendLocalWebRefusal(response, error);
        return true;
      }
    }
    const result = request.method === "DELETE" ? cancelConnectorAuthorization(homeDirectory, authorization[1]!) : connectorAuthorizationStatus(homeDirectory, authorization[1]!);
    if (result) sendJson(response, 200, result);
    else sendLocalWebRefusal(response, managementErrors.authorization_unknown("Authorization record not found", { key: "workbench.connectors.error.authorization-missing" }));
    return true;
  }
  const collection = url.pathname === "/api/settings/connectors/connections";
  const item = url.pathname.match(CONNECTION_ITEM_PATH);
  if (!collection && !item) return false;
  // A page that goes away while its key is being checked is a cancelled call: the check stops, and nothing is written after it (AGENTS.md).
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Settings request ended", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  const assertCurrent = () => {
    controller.signal.throwIfAborted();
    sessionCurrent();
    accountCurrent?.();
  };
  request.once("aborted", cancel); response.once("close", disconnected);
  try {
    if (request.method === "GET" && collection) {
      const serviceId = url.searchParams.get("service_id") || undefined;
      const connections = actions ? (await actions.invoke(connectorManagementActions.list, { service_id: serviceId })).connections : listConnectorConnectionViews(homeDirectory, serviceId);
      sendJson(response, 200, { connections });
    } else if (request.method === "GET" && item) {
      const result = withConnectorConnections(homeDirectory, store => {
        const row = store.require(item[1]!);
        const protocol = withConnectorProtocols(homeDirectory, protocols => protocols.get(row.connection_id), true);
        return { connection: store.view(row), revision: row.updated_at,
          authorization_flow: protocol?.protocol === "oauth" ? "oauth" : "account" };
      }, "required");
      sendJson(response, 200, result);
    } else if (request.method === "POST" && collection) {
      await createTokenConnection(request, response, homeDirectory, controller.signal, assertCurrent);
    } else if (item && request.method === "PATCH") {
      await patchConnectorConnection(request, response, homeDirectory, item[1]!, remember, controller.signal, assertCurrent, actions, host);
    } else if (item && request.method === "DELETE") {
      assertCurrent();
      const result = host
        ? await connectorWebDoor.invoke({ host, request, entry: { home: homeDirectory, assertCurrent }, signal: controller.signal, assertCurrent },
          connectorWebDoorActions.disconnectConnection.definition, { connection_id: item[1]! })
        : controlConnectorConnection(homeDirectory, item[1]!, "disconnect");
      assertCurrent();
      sendJson(response, 200, result);
    } else {
      sendJson(response, 405, { error: "Method not allowed" });
    }
  } catch (error) {
    // A key the check before saving did not pass (§13.6 ④d): nothing was written, and the answer says why by the read's code, in the Host's
    // words. The service's own words stay out of it, since a service can echo back the key it was given.
    const refusal = candidateFailureRefusal(error);
    if (refusal) {
      respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status, { ...body, saved: false }) }, refusal);
      return true;
    }
    respondLocalWebRefusal({ respond: (status, body) =>
      writeLocalJson(response, body.code === "connector.connection.not_found" ? 404 : status, body) }, error);
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
  return true;
}

/** Values go straight from the authenticated local page to the secret owner, never through an action ledger. */
export async function handleConnectorLocalHttp(
  request: IncomingMessage, response: ServerResponse, url: URL, home: string,
  remember: ConnectorMcpDirectory["remember"], beforeEffect: () => void,
) {
  if (url.pathname !== "/api/settings/connectors/methods/local/connect") return false;
  try {
    if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    const body = await readLocalWebBody(request);
    if (typeof body.setup_id !== "string" || !body.environment || typeof body.environment !== "object" || Array.isArray(body.environment) || Object.keys(body).some(key => !["setup_id", "environment", "isolated"].includes(key)) || body.isolated !== undefined && typeof body.isolated !== "boolean") {
      throw connectorErrors["connector.mcp.configuration"]("Invalid local setup submission", { key: "workbench.connectors.error.submit-local" });
    }
    sendJson(response, 200, await submitLocalMcpSetup(home, body.setup_id, body.environment as Record<string, string>, remember, { beforeEffect }, body.isolated !== false));
  } catch (error) { sendLocalWebRefusal(response, error); }
  return true;
}

export async function handleConnectorApiMethodsHttp(
  request: IncomingMessage, response: ServerResponse, url: URL, home: string | undefined,
  mcpTools: ConnectorMcpDirectory["remember"], beforeEffect: () => void | Promise<void>,
  control?: { signal?: AbortSignal; assertCurrent?: () => void; host?: Pick<HostActionClients, "actionClient" | "homeActionClient"> },
): Promise<boolean> {
  const item = METHOD_API_ITEM.exec(url.pathname);
  if (!home) return false;
  const callback = await isOAuthCallback(home, url.pathname);
  if (!item && !callback && !url.pathname.startsWith(`${METHOD_API_ROOT}/oauth/`) && !url.pathname.startsWith(`${METHOD_API_ROOT}/device/`) && !url.pathname.startsWith(`${METHOD_API_ROOT}/cli/`)) return false;
  try {
    const host = requestHost(request);
    if (!host) throw new ApiOAuthError("Connection flow requires a local origin", { key: "workbench.connectors.error.local-only" });
    const origin = `http://${host}`;
    if (request.method === "GET" && callback) {
      const result = await completeApiOAuth(home, { origin, callback: `${origin}${url.pathname}`, state: url.searchParams.get("state") || "",
        code: url.searchParams.get("code") || "", error: url.searchParams.get("error") || undefined, iss: url.searchParams.get("iss") ?? undefined });
      const back = oauthReturnLocation(result.return_to, "connected");
      if (back) { response.writeHead(302, { location: back, "cache-control": "no-store", "referrer-policy": "no-referrer" }); response.end(); }
      else connectorAuthorizationEnded(response, "connected", { service: result.service_id, connection: result.connection.connection_id });
      return true;
    }
    if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
    const body = await readLocalWebBody(request);
    const str = (key: string) => typeof body[key] === "string" ? body[key] as string : "";
    const additionalScopes = body.additional_scopes;
    if (additionalScopes !== undefined && (!Array.isArray(additionalScopes) || !additionalScopes.every(scope => typeof scope === "string")))
      throw new ApiOAuthError("Invalid additional authorization scopes", { key: "workbench.connectors.error.scopes-invalid" });
    if (url.pathname === `${METHOD_API_ROOT}/oauth/start`) {
      const settings: Record<string, string> = {};
      if (body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)) for (const [key, value] of Object.entries(body.settings)) if (typeof value === "string" && value.length < 2048) settings[key] = value;
      let returnTo: ReturnType<typeof requestedOAuthReturn>;
      try { returnTo = requestedOAuthReturn(home, body); } catch { throw new ApiOAuthError("Invalid onboarding return", { key: "workbench.connectors.error.restart-source" }); }
      sendJson(response, 200, await startApiOAuth(home, { additionalScopes, serviceId: str("service_id"), displayName: str("display_name"), clientId: str("client_id"), clientSecret: str("client_secret"), settings, origin, redirectUri: str("redirect_uri"), connectionId: str("connection_id") || undefined, setupId: str("setup_id") || undefined, returnTo }));
    } else if (url.pathname === `${METHOD_API_ROOT}/oauth/complete`) sendJson(response, 200, await completeApiOAuth(home, { origin, returnedUrl: str("returned_url") }));
    else if (url.pathname === `${METHOD_API_ROOT}/device/start`) sendJson(response, 200, await startDeviceOAuth(home, { additionalScopes, serviceId: str("service_id"), displayName: str("display_name"), clientId: str("client_id"), origin,
      connectionId: str("connection_id") || undefined, setupId: str("setup_id") || undefined, signal: control?.signal }));
    else if (url.pathname === `${METHOD_API_ROOT}/device/poll`) sendJson(response, 200, await pollDeviceOAuth(home, { origin, state: str("state"), ...(control?.signal ? { signal: control.signal } : {}) }));
    // Reading what this computer has runs nothing; only the person's check runs the client.
    else if (url.pathname === `${METHOD_API_ROOT}/cli/status`) {
      const result = control?.host
        ? await connectorWebDoor.invoke({ host: control.host, request, entry: { home, assertCurrent: () => control.assertCurrent?.() }, signal: control.signal, assertCurrent: control.assertCurrent },
          connectorWebDoorActions.cliStatus.definition, { service_id: str("service_id") })
        : cliAvailability((await homeIntegrationRegistry(home)).connectionService(str("service_id")));
      sendJson(response, 200, result);
    } else if (url.pathname === `${METHOD_API_ROOT}/cli/check`) {
      control?.assertCurrent?.();
      const result = control?.host
        ? await connectorWebDoor.invoke({ host: control.host, request, entry: { home, assertCurrent: () => control.assertCurrent?.() }, signal: control.signal, assertCurrent: control.assertCurrent },
          connectorWebDoorActions.cliCheck.definition, { service_id: str("service_id") })
        : await (() => {
          const call_id = currentCallId(), signal = control?.signal;
          return checkCli(home, str("service_id"), { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user",
            principal: { kind: "human", entry: "workbench" }, permissions: [], ...(signal ? { signal } : {}), ...(call_id ? { call_id } : {}) });
        })();
      sendJson(response, 200, result);
    }
    else if (url.pathname === `${METHOD_API_ROOT}/cli/login`) {
      const id = str("setup_id"), service = str("service_id");
      const environment: Record<string, string> = {};
      if (body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)) for (const [name, value] of Object.entries(body.settings)) if (typeof value === "string" && value) environment[name] = value;
      const configure = body.configure === true;
      const started = await startCliLogin(home, service, { id: id || undefined, configure, environment,
        beforeEffect: async () => { await beforeEffect(); if (id) preparedCliRequest(home, id, service); },
        ...(id ? { complete: async (signal: AbortSignal) => {
          if (!configure) return connectPreparedCli(home, id, { signal, beforeEffect }, service);
          await beforeEffect(); signal.throwIfAborted(); preparedCliRequest(home, id, service);
          saveConnectorAuthorizationPresentation(home, id, { cli_job: undefined });
        } } : {}),
      });
      if (id && cliLoginJob(home, started.job_id).status === "running" && ["prepared", "failed"].includes(connectorAuthorizationStatus(home, id)?.status ?? "")) saveConnectorAuthorizationPresentation(home, id, { cli_job: started.job_id });
      sendJson(response, 200, started);
    }
    else if (url.pathname === `${METHOD_API_ROOT}/cli/job`) sendJson(response, 200, cliLoginJob(home, str("job_id"), typeof body.input === "string" ? body.input : undefined, body.cancel === true));
    else if (url.pathname === `${METHOD_API_ROOT}/cli/connect`) {
      if (control?.host) {
        const result = await connectorWebDoor.invoke({
          host: control.host, request,
          entry: { home, beforeEffect, assertCurrent: () => control.assertCurrent?.() },
          signal: control.signal, assertCurrent: control.assertCurrent,
        }, connectorWebDoorActions.cliConnect.definition, {
          service_id: str("service_id"),
          ...(str("display_name") ? { display_name: str("display_name") } : {}),
          ...(str("setup_id") ? { setup_id: str("setup_id") } : {}),
        });
        sendJson(response, 200, result);
        return true;
      }
      if (str("setup_id")) { sendJson(response, 200, await connectPreparedCli(home, str("setup_id"), { beforeEffect, ...(control?.signal ? { signal: control.signal } : {}) }, str("service_id"))); return true; }
      const setup = startConnectorSetupSubmission(home, str("setup_id") || undefined, { service_id: str("service_id"), method: "cli" });
      try {
        const result = await connectCli(home, { serviceId: str("service_id"), displayName: str("display_name") }, control?.signal, beforeEffect, setup?.submit);
        sendJson(response, 200, result);
      } catch (error) { setup?.fail(); throw error; }
    }
    else if (item) {
      await beforeEffect();
      control?.assertCurrent?.();
      const row = withConnectorConnections(home, store => store.require(item[1]!), "required");
      sendJson(response, 200, row.auth_method === "mcp"
        ? await inspectMcpConnection(home, row.connection_id, { signal: control?.signal, beforeDispatch: beforeEffect, assertCurrent: control?.assertCurrent }).then(result => {
          control?.assertCurrent?.();
          mcpTools(row.connection_id, result.tools as ConnectorMcpTool[], result.resources);
          return result;
        })
        : row.auth_method === "cli"
          ? await inspectCliConnection(home, row.connection_id, item[2] === "preview", control?.signal, beforeEffect)
          : await inspectApiConnection(home, row.connection_id, item[2] === "preview", control?.signal, beforeEffect, undefined, control?.assertCurrent));
    } else throw managementErrors.operation_unknown("Unknown connector operation", { key: "common.error.not-found" });
  } catch (error) {
    if (request.method === "GET" && callback) {
      const cancelled = url.searchParams.get("error") === "access_denied";
      const back = error instanceof ApiOAuthError ? oauthReturnLocation(error.returnTo, cancelled ? "cancelled" : "failed") : undefined;
      if (back) { response.writeHead(302, { location: back, "cache-control": "no-store", "referrer-policy": "no-referrer" }); response.end(); }
      else connectorAuthorizationEnded(response, cancelled ? "cancelled" : "failed", { service: error instanceof ApiOAuthError ? error.serviceId : undefined });
      return true;
    }
    sendLocalWebRefusal(response, error);
  }
  return true;
}

export async function handleConnectorMethodsHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string | undefined, localHost: HostPersonEntry, assertAccountCurrent?: () => void): Promise<boolean> {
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
    if (await handleConnectorApiMethodsHttp(request, response, url, home, remember, assertCurrent, { signal: disconnected.signal, assertCurrent, host: localHost })) return true;
    const item = MCP_CONNECTION_PATH.exec(url.pathname);
    if (url.pathname !== `${MCP_METHOD_PREFIX}/start` && url.pathname !== `${MCP_METHOD_PREFIX}/complete` && url.pathname !== `${MCP_METHOD_PREFIX}/callback` && url.pathname !== `${MCP_METHOD_PREFIX}/trust` && !item) return false;
    try {
      const host = requestHost(request);
      if (!host) throw connectorErrors["connector.mcp.configuration"]("Authorization callback requires a local origin", { key: "workbench.connectors.error.local-only" });
      const origin = `http://${host}`;
      if (url.pathname === `${MCP_METHOD_PREFIX}/callback` && request.method === "GET") {
        assertCurrent();
        const result = await completeMcpAuthorization(home, { state: url.searchParams.get("state") ?? "", code: url.searchParams.get("code") ?? "", error: url.searchParams.get("error") ?? undefined, origin, callback: origin + url.pathname });
        remember(result.connectionId, result.tools, result.resources);
        connectorAuthorizationEnded(response, "connected", { service: result.serviceId, connection: result.connectionId });
        return true;
      }
      if (request.method !== "POST") { sendJson(response, 405, { error: "Method not allowed" }); return true; }
      const body = await readLocalWebBody(request);
      assertCurrent();
      if (url.pathname === `${MCP_METHOD_PREFIX}/trust`) {
        const { server_id: serverId, project_id: projectId, enabled, details, identity, revoke, expired, grants } = body;
        if (typeof serverId !== "string" || !serverId || serverId.includes(":")
          || (projectId !== undefined && (typeof projectId !== "string" || !projectId))
          || (enabled !== undefined && typeof enabled !== "boolean")
          || (details !== undefined && typeof details !== "boolean")
          || (identity !== undefined && typeof identity !== "string")
          || (revoke !== undefined && (enabled !== undefined || typeof revoke !== "string" || !revoke || details !== true))
          || (expired !== undefined && typeof expired !== "boolean")
          || (grants !== undefined && (!Array.isArray(grants) || !grants.every(item => typeof item === "string")))) {
          throw connectorErrors["connector.mcp.configuration"]("Invalid MCP trust setting", { key: "common.error.invalid" });
        }
        const trustInput = {
          server_id: serverId,
          ...(projectId !== undefined ? { project_id: projectId } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          ...(details !== undefined ? { details } : {}),
          ...(identity !== undefined ? { identity } : {}),
          ...(revoke !== undefined ? { revoke } : {}),
          ...(expired !== undefined ? { expired } : {}),
          ...(grants !== undefined ? { grants } : {}),
        };
        const result = await connectorWebDoor.invoke({
          host: localHost,
          request,
          entry: { home, host: localHost, assertCurrent },
          signal: responseAbortSignal(response),
          assertCurrent,
        }, connectorWebDoorActions.mcpTrust.definition, trustInput);
        assertCurrent();
        sendJson(response, 200, result);
        return true;
      }
      if (url.pathname === `${MCP_METHOD_PREFIX}/complete` && typeof body.returned_url === "string") {
        const result = await completeMcpAuthorization(home, { origin, returnedUrl: body.returned_url });
        remember(result.connectionId, result.tools, result.resources);
        sendJson(response, 200, result);
        return true;
      }
      if (url.pathname === `${MCP_METHOD_PREFIX}/start`) {
        const result = await startMcpConnection(home, {
          serviceId: typeof body.service_id === "string" ? body.service_id : "",
          displayName: typeof body.display_name === "string" ? body.display_name : "",
          endpoint: typeof body.endpoint === "string" ? body.endpoint : undefined,
          authentication: (body.authentication || undefined) as StartMcpConnectionInput["authentication"],
          signInHeader: typeof body.sign_in_header === "string" ? body.sign_in_header : undefined,
          waits: body.connect_timeout_ms === undefined && body.idle_timeout_ms === undefined ? undefined
            : { connect_timeout_ms: Number(body.connect_timeout_ms), idle_timeout_ms: Number(body.idle_timeout_ms) },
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
        sendJson(response, 200, { connection_id: result.connectionId, authorization_id: result.authorizationId, authorization_url: result.authorizationUrl,
          ...("tools" in result ? { tools: result.tools, resources: result.resources } : {}) });
        return true;
      }
      if (item && body.action === "inspect") {
        const inspected = await inspectMcpConnection(home, item[1]!, mcpControl);
        assertCurrent();
        remember(item[1]!, inspected.tools as ConnectorMcpTool[], inspected.resources);
        sendJson(response, 200, inspected);
        return true;
      }
      // Reading and calling run the same registered actions workflows, Agents and granted MCP clients use; connecting never calls tools.
      if (item && body.action === "read" && typeof body.uri === "string") {
        sendJson(response, 200, await runThroughDirectory(localHost, directory, home, item[1]!, connectorMcpResourceCapabilityId(item[1]!), { uri: body.uri },
          () => connectorErrors["connector.mcp.configuration"]("No MCP resources available", { key: "workbench.connectors.error.resources-missing" }), mcpControl));
        return true;
      }
      if (item && body.action === "call" && typeof body.name === "string" && body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)) {
        sendJson(response, 200, await runThroughDirectory(localHost, directory, home, item[1]!, connectorMcpCapabilityId(item[1]!, body.name), body.arguments as Record<string, unknown>,
          () => connectorErrors["connector.mcp.configuration"]("Selected MCP tool unavailable", { key: "workbench.connectors.error.tool-missing" }), mcpControl));
        return true;
      }
      throw connectorErrors["connector.mcp.configuration"]("Missing MCP operation or arguments", { key: "workbench.connectors.error.select-operation" });
    } catch (error) {
      if (request.method === "GET" && url.pathname === `${MCP_METHOD_PREFIX}/callback`) {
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

/** A connection never listed before is listed once, then used through the directory like any other. */
async function runThroughDirectory(
  localHost: HostPersonEntry, directory: ConnectorMcpDirectory, home: string, connectionId: string, capabilityId: string,
  input: Record<string, unknown>, missing: () => ActionError, control: { signal: AbortSignal; beforeDispatch: () => void; assertCurrent: () => void },
): Promise<unknown> {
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
