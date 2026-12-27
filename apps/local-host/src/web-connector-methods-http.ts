import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import {
  ApiOAuthError, checkCli, cliAvailability, cliLoginJob, completeApiOAuth, completeMcpAuthorization, connectCli,
  connectorAuthorizationEnded, connectorAuthorizationStatus, connectorMcpCapabilityId, type ConnectorMcpDirectory,
  connectorMcpResourceCapabilityId, type ConnectorMcpTool, connectPreparedCli, EXTERNAL_MCP_PERMISSION,
  inspectApiConnection, inspectCliConnection, inspectMcpConnection, isOAuthCallback, managementErrors, pollDeviceOAuth,
  preparedCliRequest, saveConnectorAuthorizationPresentation, startApiOAuth, startCliLogin, startConnectorSetupSubmission,
  startDeviceOAuth, startMcpConnection, type StartMcpConnectionInput, submitLocalMcpSetup, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { oauthReturnLocation, requestedOAuthReturn } from "./onboarding-sign-in.js";
import type { HostActionClients, HostPersonEntry } from "./project-host-ports.js";
import { connectorWebDoor, connectorWebDoorActions } from "./web-connector-door-actions.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { readLocalWebBody, requestAbortSignal, requestHost, respondLocalWebRefusal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

const METHOD_API_ROOT = "/api/settings/connectors/methods";
const METHOD_API_ITEM = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/(verify|preview)$/u;
const MCP_METHOD_PREFIX = "/api/settings/connectors/methods/mcp";
const MCP_CONNECTION_PATH = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/mcp$/u;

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
    } else if (url.pathname === `${METHOD_API_ROOT}/cli/login`) {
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
    } else if (url.pathname === `${METHOD_API_ROOT}/cli/job`) sendJson(response, 200, cliLoginJob(home, str("job_id"), typeof body.input === "string" ? body.input : undefined, body.cancel === true));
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
    } else if (item) {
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

function parseMcpTrustInput(body: Record<string, unknown>) {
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
  return {
    server_id: serverId,
    ...(projectId !== undefined ? { project_id: projectId } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
    ...(details !== undefined ? { details } : {}),
    ...(identity !== undefined ? { identity } : {}),
    ...(revoke !== undefined ? { revoke } : {}),
    ...(expired !== undefined ? { expired } : {}),
    ...(grants !== undefined ? { grants } : {}),
  };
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
        const result = await connectorWebDoor.invoke({
          host: localHost, request, entry: { home, host: localHost, assertCurrent }, signal: responseAbortSignal(response), assertCurrent,
        }, connectorWebDoorActions.mcpTrust.definition, parseMcpTrustInput(body));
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
