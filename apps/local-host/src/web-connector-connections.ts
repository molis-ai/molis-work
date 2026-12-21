import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { normalizeConnectorTokenInput } from "./connectors/store.js";
import { settleConnectionNotices } from "./assistant/assistant-connection-notices.js";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectorManagementActions, managementErrors } from "./connectors/actions.js";
import { handleConnectionActionsHttp } from "./web-connection-actions.js";
import { listConnectorConnectionViews } from "./connectors/access.js";
import { cancelConnectorAuthorization, connectorAuthorizationStatus } from "./connectors/oauth.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readLocalWebBody, respondLocalWebRefusal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { withConnectorConnections } from "./connectors/store.js";
import { controlConnectorConnection } from "./connectors/actions.js";
import { connectorMethodsOf } from "./host-connector-methods.js";
import { declaredMethod, mcpEndpointFor, mcpServerFor, oauthEndpointFingerprint, type OAuthConfiguration } from "./connectors/oauth.js";
import { mcpSourcePin, type StoredMcpConfiguration } from "./connectors/mcp-transport.js";
import { homeIntegrationRegistry, integrationRegistryFor } from "./integration-registry.js";
import { withConnectorProtocols } from "./connectors/store.js";
import { checkConnectorSetupSubmission, startConnectorSetupSubmission } from "./connectors/oauth.js";
import { activateConnectorConnection, type ConnectorActivation } from "./connectors/oauth.js";
import { verifyEnabledConnection } from "./connectors/access.js";
import { checkCandidateKey, rememberCandidateCheck, type CandidateCheck } from "./connectors/access.js";
import type { ConnectorMcpDirectory } from "./connectors/outbound-mcp.js";

const ITEM_PATH = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)$/u;

/** Why a key checked before saving was not saved, by the read's code (`connector-access.ts`); the page words each its own way. */
const CANDIDATE_FAILURES: Record<string, string> = {
  "connector.read.refused": "workbench.connectors.error.candidate-refused",
  "connector.read.unreachable": "workbench.connectors.error.candidate-unreachable",
  "connector.read.answered": "workbench.connectors.error.candidate-unconfirmed",
  "connector.check.rate_limited": "workbench.connectors.error.candidate-rate",
};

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

export async function handleConnectorConnectionsHttp(
  request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory?: string,
  remember?: ConnectorMcpDirectory["remember"],
  actions?: BoundActionClient,
  accountCurrent?: () => void,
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
  const item = url.pathname.match(ITEM_PATH);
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
      return true;
    }
    if (request.method === "GET" && item) {
      const result = withConnectorConnections(homeDirectory, store => {
        const row = store.require(item[1]!);
        const protocol = withConnectorProtocols(homeDirectory, protocols => protocols.get(row.connection_id), true);
        return { connection: store.view(row), revision: row.updated_at,
          authorization_flow: protocol?.protocol === "oauth" ? "oauth" : "account" };
      }, "required");
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "POST" && collection) {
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
      const checked = await checkCandidateKey(homeDirectory, { serviceId: completion.input.serviceId, token: completion.input.token }, { signal: controller.signal });
      assertCurrent();
      currentService();
      const setup = startConnectorSetupSubmission(homeDirectory, setupId, plan);
      try {
        assertCurrent();
        setup?.assertCurrent();
        const result = setup ? setup.submit(completion) : { connection: activateConnectorConnection(homeDirectory, completion) };
        const saved = result.connection.connection_id;
        const verification = passedCheck(homeDirectory, saved, checked);
        sendJson(response, 201, { ...result, ...(verification ? { verification } : {}) });
      } catch (error) { setup?.fail(); throw error; }
      return true;
    }
    if (item && request.method === "PATCH") {
      assertCurrent();
      const body = await readLocalWebBody(request);
      assertCurrent();
      if (typeof body.confirm_addresses === "string" && typeof body.revision === "string") {
        const connection = confirmAddresses(homeDirectory, item[1]!, body.revision, body.confirm_addresses);
        sendJson(response, 200, { connection });
        return true;
      }
      const completion: ConnectorActivation | undefined = typeof body.token === "string" ? withConnectorConnections(homeDirectory, store => {
        const current = store.require(item[1]!);
        if (store.addressChange(current)) throw connectorErrors["connector.connection.invalid"]("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" });
        return { kind: "token", input: normalizeConnectorTokenInput({ serviceId: current.service_id, displayName: typeof body.display_name === "string" ? body.display_name : current.display_name, token: body.token as string }),
          target: { connectionId: current.connection_id, expectedRevision: current.updated_at } };
      }, "required") : undefined;
      const setupId = typeof body.setup_id === "string" ? body.setup_id : undefined;
      const plan = completion ? { service_id: completion.input.serviceId, method: "token" as const, connection_id: item[1]! } : undefined;
      // A new key replaces the old one only once the service accepts it (§13.6 ④d): until then, and when it is refused, the old key stays.
      // The check is held to the version of the connection read above, and the save compares that version again.
      if (plan) checkConnectorSetupSubmission(homeDirectory, setupId, plan);
      const checked = completion?.target?.expectedRevision ? await checkCandidateKey(homeDirectory, { serviceId: completion.input.serviceId,
        token: completion.input.token, target: { connectionId: completion.target.connectionId, expectedRevision: completion.target.expectedRevision } }, { signal: controller.signal }) : null;
      assertCurrent();
      const setup = plan ? startConnectorSetupSubmission(homeDirectory, setupId, plan) : undefined;
      if (setup && completion) {
        try {
          assertCurrent();
          const result = setup.submit(completion);
          const verification = passedCheck(homeDirectory, item[1]!, checked);
          sendJson(response, 200, { ...result, ...(verification ? { verification } : {}) }); return true;
        } catch (error) { setup.fail(); throw error; }
      }
      const connection = completion ? activateConnectorConnection(homeDirectory, completion) : withConnectorConnections(homeDirectory, (store) => {
        let updated = store.require(item[1]!);
        if (typeof body.display_name === "string") updated = store.rename(updated.connection_id, body.display_name);
        return store.view(updated);
      });
      // A rename is a new version of the connection (`updated_at`): the notices of the old one are settled, and a run starts again (ASC-58).
      if (!completion && typeof body.display_name === "string") settleConnectionNotices(homeDirectory, item[1]!);
      if (typeof body.enabled === "boolean") {
        assertCurrent();
        const result = controlConnectorConnection(homeDirectory, item[1]!, body.enabled ? "enable" : "disable");
        const verification = body.enabled && remember ? await verifyEnabledConnection(homeDirectory, item[1]!, remember) : undefined;
        assertCurrent();
        sendJson(response, 200, { ...result, ...(verification ? { verification } : {}) }); return true;
      }
      // A replaced key was checked before it went in; a rename is not a change to check.
      const verification = completion ? passedCheck(homeDirectory, item[1]!, checked) : undefined;
      sendJson(response, 200, { connection, ...(verification ? { verification } : {}) });
      return true;
    }
    if (item && request.method === "DELETE") {
      assertCurrent();
      sendJson(response, 200, controlConnectorConnection(homeDirectory, item[1]!, "disconnect"));
      return true;
    }
    sendJson(response, 405, { error: "Method not allowed" });
  } catch (error) {
    // A key the check before saving did not pass (§13.6 ④d): nothing was written, and the answer says why by the read's code, in the Host's
    // words. The service's own words stay out of it, since a service can echo back the key it was given.
    const unchecked = error instanceof ActionError && Object.hasOwn(CANDIDATE_FAILURES, error.code) ? error : undefined;
    if (unchecked) {
      const retry_at = typeof unchecked.details?.retry_at === "string" ? unchecked.details.retry_at : undefined;
      const refusal = new ActionError(unchecked.code, "Candidate key check failed", { kind: unchecked.kind,
        text_key: CANDIDATE_FAILURES[unchecked.code], details: retry_at ? { retry_at } : undefined });
      respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status, { ...body, saved: false }) }, refusal);
      return true;
    }
    respondLocalWebRefusal({ respond: (status, body) =>
      writeLocalJson(response, body.code === "connector.connection.not_found" ? 404 : status, body) }, error);
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
  return true;
}
