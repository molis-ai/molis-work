import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import {
  activateConnectorConnection, cancelConnectorAuthorization, type CandidateCheck, checkCandidateKey,
  checkConnectorSetupSubmission, type ConnectorActivation, connectorAuthorizationStatus, connectorManagementActions,
  type ConnectorMcpDirectory, connectorMethodsOf, connectorUsagesAction, connectorUsagesSwitchAction,
  controlConnectorConnection, listConnectorConnectionViews, listConnectorSettingsCards, managementErrors,
  normalizeConnectorTokenInput, rememberCandidateCheck, setLocalMcpIsolation, startConnectorSetupSubmission,
  verifyEnabledConnection, withConnectorConnections, withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import { openConfiguredModels } from "@molis-ai/molis-work-service-models";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { settleConnectionNotices } from "./notifications/platform-notices.js";
import type { HostActionClients } from "./project-host-ports.js";
import { confirmAddresses, connectorWebDoor, connectorWebDoorActions } from "./web-connector-door-actions.js";
import { readLocalWebBody, respondLocalWebRefusal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

export { connectorWebDoorActions, connectorWebDoorProvider, type ConnectorCliAvailabilityView } from "./web-connector-door-actions.js";
export { handleConnectorApiMethodsHttp, handleConnectorLocalHttp, handleConnectorMethodsHttp } from "./web-connector-methods-http.js";

const CONNECTION_ITEM_PATH = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)$/u;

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

const inUse = () => new ActionError("actions.conflict", "Connection is in use", { text_key: "workbench.connectors.error.connection-in-use" });

// The usage reports are asynchronous. Check the two owners of model keys again at
// the removal's synchronous effect boundary. A rename alone does not affect either.
function assertModelKeyUnused(home: string, id: string) {
  const ref = withConnectorConnections(home, store => {
    const key = store.get(id);
    if (key?.service_id !== "model-api") return;
    if (store.pluginBindings(id).length) throw inUse();
    return key.credential_ref;
  }, true);
  if (!ref) return;
  const catalog = openConfiguredModels(home);
  try {
    if (catalog?.store.list().some(provider => provider.credential_ref === ref)) throw inUse();
  } finally { catalog?.storage.close(); }
}

/**
 * Settings checks use the common owner action for both Home and project connections. Where a connection is used, and moving those uses
 * to another account of the service (ASC-59), are the same registered actions Agents and MCP see; the page adds no check of its own.
 */
export async function handleConnectionActionsHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: BoundActionClient, homeDirectory: string): Promise<boolean> {
  const match = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)(?:\/(verify|preview|manage|usages|switch))?$/.exec(url.pathname);
  if (!match || !match[1]!.startsWith("mcp-") && !["verify", "manage", "usages", "switch"].includes(match[2] ?? "")) return false;
  const connection_id = match[1]!;
  try {
    if (request.method === "POST" && match[2] === "verify") sendJson(response, 200, await actions.invoke(connectorManagementActions.check, { connection_id }));
    else if (request.method === "POST" && match[2] === "manage") {
      const body = await readLocalWebBody(request);
      // Another window can reuse a released key while the confirmation is open. A rename alone is immaterial.
      const onlyUnused = body.action === "remove" && body.only_if_unused === true;
      const stillUnused = () => assertModelKeyUnused(homeDirectory, connection_id);
      if (onlyUnused) {
        const read = await actions.invoke(connectorUsagesAction, { connection_id });
        if (!("usages" in read) || !Array.isArray(read.usages) || !("issues" in read) || !Array.isArray(read.issues) || read.issues.length)
          throw new ActionError("actions.unavailable", "Connection usages could not be verified", { text_key: "workbench.connectors-settings.couldn-t-check-everywhere" });
        if (read.usages.length) throw inUse();
      }
      sendJson(response, 200, body.action === "remove"
        ? await actions.invoke(connectorManagementActions.remove, { connection_id }, onlyUnused
          ? { beforeEffect: async () => stillUnused(), assert_authority_current: stillUnused } : undefined)
        : await actions.invoke(connectorManagementActions.control, { connection_id, action: body.action }));
    } else if (request.method === "GET" && match[2] === "usages") sendJson(response, 200, await actions.invoke(connectorUsagesAction, { connection_id }));
    // The connection in the address is the one switched to; the body names only the one switched from. Anything else in the body is
    // refused by the action's own input schema (S-108), never read as who is asking.
    else if (request.method === "POST" && match[2] === "switch") {
      const input = { ...await readLocalWebBody(request), to_connection_id: connection_id } as { from_connection_id: string; to_connection_id: string };
      sendJson(response, 200, await actions.invoke(connectorUsagesSwitchAction, input));
    } else if (request.method === "GET" && !match[2] || request.method === "POST" && match[2] === "preview") {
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
  if (actions && await handleConnectionActionsHttp(request, response, url, actions, homeDirectory)) return true;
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
