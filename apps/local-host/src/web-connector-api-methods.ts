import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { preparedCliRequest, connectPreparedCli } from "./connector-cli-setup.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readLocalWebBody, requestHost, sendLocalWebJson as json } from "./web-http.js";
import { startApiOAuth, completeApiOAuth, ApiOAuthError } from "./connector-api-oauth.js";
import { pollDeviceOAuth, startDeviceOAuth } from "./connector-device-oauth.js";
import { checkCli, cliAvailability, cliLoginJob, connectCli, ConnectorCliError, inspectCliConnection, startCliLogin } from "./connector-cli.js";
import { inspectApiConnection } from "./connector-access.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { inspectMcpConnection } from "./connector-mcp.js";
import { connectorAuthorizationEnded } from "./connector-authorization-return.js";
import type { ConnectorMcpDirectory, ConnectorMcpTool } from "./connector-mcp-actions.js";
import { connectorAuthorizationStatus } from "./connector-authorization-status.js";
import { saveConnectorAuthorizationPresentation } from "./connector-authorization-presentation.js";
import { startConnectorSetupSubmission } from "./connector-setup-submission.js";
import { OAUTH_CALLBACK, oauthCallbackAlias } from "./connector-oauth-callback-paths.js";
import { oauthReturnLocation, requestedOAuthReturn } from "./connector-oauth-return.js";

const ROOT = "/api/settings/connectors/methods";
/** Where the service came back to: the generic callback, or an alias the service's redirect URI was registered under (W5-11 §3.1). */
const isOAuthCallback = (pathname: string) => pathname === OAUTH_CALLBACK || oauthCallbackAlias(pathname) !== undefined;
const ITEM = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)\/(verify|preview)$/u;
export async function handleConnectorApiMethodsHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string | undefined,
  mcpTools: ConnectorMcpDirectory["remember"], beforeEffect: () => void | Promise<void>,
  control?: { signal?: AbortSignal; assertCurrent?: () => void }): Promise<boolean> {
  const item = ITEM.exec(url.pathname);
  if (!home || (!item && !isOAuthCallback(url.pathname) && !url.pathname.startsWith(`${ROOT}/oauth/`) && !url.pathname.startsWith(`${ROOT}/device/`) && !url.pathname.startsWith(`${ROOT}/cli/`))) return false;
  try {
    const host = requestHost(request);
    if (!host) throw new ApiOAuthError("连接操作必须来自本机应用");
    const origin = `http://${host}`;
    if (request.method === "GET" && isOAuthCallback(url.pathname)) {
      const result = await completeApiOAuth(home, { origin, callback: `${origin}${url.pathname}`, state: url.searchParams.get("state") || "",
        code: url.searchParams.get("code") || "", error: url.searchParams.get("error") || undefined, iss: url.searchParams.get("iss") ?? undefined });
      // A request held for the person's decision goes on in the connection settings; one the onboarding started returns there.
      const back = result.status === "pending" ? `/settings/connections?setup=${result.authorization_id}`
        : oauthReturnLocation("return_to" in result ? result.return_to : undefined, "connected");
      if (back) { response.writeHead(302, { location: back, "cache-control": "no-store", "referrer-policy": "no-referrer" }); response.end(); }
      else if (result.status !== "pending") connectorAuthorizationEnded(response, "connected", { service: result.service_id, connection: result.connection.connection_id });
      return true;
    }
    if (request.method !== "POST") { json(response, 405, { error: "请使用应用内连接操作" }); return true; }
    const body = await readLocalWebBody(request);
    const str = (key: string) => typeof body[key] === "string" ? body[key] as string : "";
    if (url.pathname === `${ROOT}/oauth/start`) {
      const settings: Record<string, string> = {};
      if (body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)) for (const [key, value] of Object.entries(body.settings)) if (typeof value === "string" && value.length < 2048) settings[key] = value;
      let returnTo: ReturnType<typeof requestedOAuthReturn>;
      try { returnTo = requestedOAuthReturn(home, body); } catch (refused) { throw new ApiOAuthError(refused instanceof Error ? refused.message : "请从来源清单重新发起连接"); }
      json(response, 200, await startApiOAuth(home, { serviceId: str("service_id"), displayName: str("display_name"), clientId: str("client_id"), clientSecret: str("client_secret"), settings, origin, redirectUri: str("redirect_uri"), connectionId: str("connection_id") || undefined, setupId: str("setup_id") || undefined, returnTo }));
    } else if (url.pathname === `${ROOT}/oauth/complete`) json(response, 200, await completeApiOAuth(home, { origin, returnedUrl: str("returned_url") }));
    else if (url.pathname === `${ROOT}/device/start`) json(response, 200, await startDeviceOAuth(home, { serviceId: str("service_id"), displayName: str("display_name"), clientId: str("client_id"), origin,
      connectionId: str("connection_id") || undefined, setupId: str("setup_id") || undefined }));
    else if (url.pathname === `${ROOT}/device/poll`) json(response, 200, await pollDeviceOAuth(home, { origin, state: str("state"), ...(control?.signal ? { signal: control.signal } : {}) }));
    // Reading what this computer has runs nothing; only the person's check runs the client.
    else if (url.pathname === `${ROOT}/cli/status`) json(response, 200, cliAvailability(str("service_id")));
    else if (url.pathname === `${ROOT}/cli/check`) {
      control?.assertCurrent?.();
      const call_id = currentCallId(), signal = control?.signal;
      json(response, 200, await checkCli(home, str("service_id"), { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user",
        principal: { kind: "human", entry: "workbench" }, permissions: [], ...(signal ? { signal } : {}), ...(call_id ? { call_id } : {}) }));
    }
    else if (url.pathname === `${ROOT}/cli/login`) {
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
      json(response, 200, started);
    }
    else if (url.pathname === `${ROOT}/cli/job`) json(response, 200, cliLoginJob(home, str("job_id"), typeof body.input === "string" ? body.input : undefined, body.cancel === true));
    else if (url.pathname === `${ROOT}/cli/connect`) {
      if (str("setup_id")) { json(response, 200, await connectPreparedCli(home, str("setup_id"), { beforeEffect, ...(control?.signal ? { signal: control.signal } : {}) }, str("service_id"))); return true; }
      const setup = startConnectorSetupSubmission(home, str("setup_id") || undefined, { service_id: str("service_id"), method: "cli" });
      try {
        const result = await connectCli(home, { serviceId: str("service_id"), displayName: str("display_name") }, control?.signal, beforeEffect, setup?.submit);
        json(response, "status" in result && result.status === "pending" ? 202 : 200, result);
      } catch (error) { setup?.fail(); throw error; }
    }
    else if (item) {
      await beforeEffect();
      control?.assertCurrent?.();
      const row = withConnectorConnections(home, store => store.require(item[1]!), "required");
      json(response, 200, row.auth_method === "mcp"
        ? await inspectMcpConnection(home, row.connection_id, { signal: control?.signal, beforeDispatch: beforeEffect, assertCurrent: control?.assertCurrent }).then(result => {
          control?.assertCurrent?.();
          mcpTools(row.connection_id, result.tools as ConnectorMcpTool[], result.resources);
          return result;
        })
        : row.auth_method === "cli"
          ? await inspectCliConnection(home, row.connection_id, item[2] === "preview", control?.signal, beforeEffect)
          : await inspectApiConnection(home, row.connection_id, item[2] === "preview", control?.signal, beforeEffect, undefined, control?.assertCurrent));
    } else json(response, 404, { error: "连接操作不存在" });
  } catch (error) {
    if (request.method === "GET" && isOAuthCallback(url.pathname)) {
      const cancelled = url.searchParams.get("error") === "access_denied";
      const back = error instanceof ApiOAuthError ? oauthReturnLocation(error.returnTo, cancelled ? "cancelled" : "failed") : undefined;
      if (back) { response.writeHead(302, { location: back, "cache-control": "no-store", "referrer-policy": "no-referrer" }); response.end(); }
      else connectorAuthorizationEnded(response, cancelled ? "cancelled" : "failed", { service: error instanceof ApiOAuthError ? error.serviceId : undefined });
      return true;
    }
    json(response, 400, { error: error instanceof ApiOAuthError || error instanceof ConnectorCliError || error instanceof ActionError || (item && error instanceof Error) ? error.message : "连接失败，请检查应用配置、回调地址及权限后重试" });
  }
  return true;
}
