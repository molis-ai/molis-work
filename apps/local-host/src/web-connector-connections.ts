import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { normalizeConnectorTokenInput } from "./connectors/store.js";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { settleConnectionNotices } from "./assistant/assistant-connection-notices.js";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { connectorManagementActions } from "./connectors/actions.js";
import { handleConnectionActionsHttp } from "./web-connection-actions.js";
import { listConnectorConnectionViews } from "./connectors/access.js";
import { cancelConnectorAuthorization, connectorAuthorizationStatus } from "./connectors/oauth.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readLocalWebBody, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import { captureWebSessionAuthority } from "./web-sessions.js";
import { withConnectorConnections } from "./connectors/store.js";
import { controlConnectorConnection } from "./connectors/actions.js";
import { connectorDirectory } from "./connectors/directory.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { withConnectorProtocols } from "./connectors/store.js";
import { checkConnectorSetupSubmission, startConnectorSetupSubmission } from "./connectors/oauth.js";
import { activateConnectorConnection, type ConnectorActivation } from "./connectors/oauth.js";
import { verifyEnabledConnection } from "./connectors/access.js";
import { checkCandidateKey, rememberCandidateCheck, type CandidateCheck } from "./connectors/access.js";
import type { ConnectorMcpDirectory } from "./connectors/outbound-mcp.js";

const ITEM_PATH = /^\/api\/settings\/connectors\/connections\/([a-z0-9-]+)$/u;

/** Why a key checked before saving was not saved, by the read's code (`connector-access.ts`); the page words each its own way. */
const CANDIDATE_FAILURES: Record<string, string> = {
  "connector.read.refused": "服务拒绝了这把密钥，没有保存",
  "connector.read.unreachable": "暂时连不上服务，密钥没有保存",
  "connector.read.answered": "服务没有确认这把密钥，没有保存",
  "connector.check.rate_limited": "服务那边请求太多，密钥没有保存",
};

/** A key the service accepted before it was saved: that check is the first one of the version just written (§13.2). */
function passedCheck(home: string, connectionId: string, checked: CandidateCheck | null) {
  return checked ? rememberCandidateCheck(home, connectionId, checked) : undefined;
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
    sendJson(response, result ? 200 : 404, result ?? { error: "授权记录已失效，请重新登录" });
    return true;
  }
  const collection = url.pathname === "/api/settings/connectors/connections";
  const item = url.pathname.match(ITEM_PATH);
  if (!collection && !item) return false;
  // A page that goes away while its key is being checked is a cancelled call: the check stops, and nothing is written after it (AGENTS.md).
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "这次设置操作已经结束"));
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
      // The card and the package behind it are read from one registry with nothing awaited between them: a package detached in between
      // would leave a card with no declarer, and a connection made unpinned that a different plugin could then use (T-134).
      const registry = await homeIntegrationRegistry(homeDirectory);
      assertCurrent();
      const service = connectorDirectory(registry).find(entry => entry.connector_id === body.service_id);
      if (!service?.method_options?.some(method => method.kind === "token" && method.support === "paste")) throw connectorErrors["connector.connection.invalid"]("此服务不提供可粘贴的 API 凭据，请使用列出的连接方式");
      // A package's service: the new connection is pinned to the package that declares it now, read from the Home's registry, never from the body (T-134).
      const declarer = registry.connectionDeclarer(service.connector_id);
      const setupId = typeof body.setup_id === "string" ? body.setup_id : undefined, plan = { service_id: body.service_id as string, method: "token" as const };
      // The key is checked before anything is written (§13.6 ④d): a key the service refuses leaves no connection, and a prepared request
      // stays open for another try. The request is begun only after the check, so a refusal does not end it.
      checkConnectorSetupSubmission(homeDirectory, setupId, plan);
      const completion: ConnectorActivation = { kind: "token", input: normalizeConnectorTokenInput({
        serviceId: body.service_id as string, displayName: body.display_name as string,
        token: body.token as string, accountLabel: typeof body.account_label === "string" ? body.account_label : null,
      }), ...(declarer ? { declarer } : {}) };
      const checked = await checkCandidateKey(homeDirectory, { serviceId: completion.input.serviceId, token: completion.input.token }, { signal: controller.signal });
      assertCurrent();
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
      const completion: ConnectorActivation | undefined = typeof body.token === "string" ? withConnectorConnections(homeDirectory, store => {
        const current = store.require(item[1]!);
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
    sendJson(response, 405, { error: "不支持的连接操作" });
  } catch (error) {
    // A key the check before saving did not pass (§13.6 ④d): nothing was written, and the answer says why by the read's code, in the Host's
    // words. The service's own words stay out of it, since a service can echo back the key it was given.
    const unchecked = error instanceof ActionError && Object.hasOwn(CANDIDATE_FAILURES, error.code) ? error : undefined;
    if (unchecked) {
      const retry_at = typeof unchecked.details?.retry_at === "string" ? unchecked.details.retry_at : undefined;
      sendJson(response, actionHttpStatus(unchecked), { error: CANDIDATE_FAILURES[unchecked.code], code: unchecked.code, saved: false, ...(retry_at ? { details: { retry_at } } : {}) });
      return true;
    }
    if (error instanceof ActionError && (error.code === "actions.cancelled" || error.code === "actions.forbidden" || error.code.startsWith("account."))) {
      sendLocalWebRefusal(response, error);
      return true;
    }
    const known = (error instanceof ActionError && ["connector.connection.invalid","connector.connection.not_found","connector.connection.service_mismatch","connector.connection.disconnected"].includes(error.code));
    sendJson(response, known && error.code === "connector.connection.not_found" ? 404 : 400, {
      error: known ? error.message : "连接操作失败，请检查本机凭据存储和输入",
      ...(known ? { code: error.code } : {}),
    });
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
  return true;
}
