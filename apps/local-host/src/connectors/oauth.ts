import { isIP } from "node:net";
import { oauthTenantSiteOrigin } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { publicAddress } from "../public-https.js";
import type { ConnectorRequestCredential, ConnectorRequestTenant } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginMcpMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { connectionChanged } from "../connection-change-events.js";
import type { McpConfiguration, McpServerConfiguration, McpSourceSnapshot, StartMcpConnectionInput } from "./mcp-transport.js";
import { CUSTOM_MCP_SERVICE, type ConnectorConnectionStore } from "./store.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type ActionCallContext, ActionError, type ActionErrorText, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { OAuthClientAuth, OAuthContextDeclaration, OAuthGrant, OAuthIdentityDeclaration, OAuthKeepDeclaration, OAuthTokenRequestDeclaration, OAuthValueSource, PluginOAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { type ConnectorCallControl, type ConnectorMethodOption, type ConnectorRequestService, connectorErrors, connectorGatewayBase } from "@molis-ai/molis-work-contracts/services/connector-host";
import { actionErrorKind, controlledConnectorFetch } from "@molis-ai/molis-work-plugin-sdk";
import { type OAuthPlaceholder, isDeclaredOAuth, oauthCodePointOrder, oauthDeclarableHeader, oauthFillPlaceholders, oauthPathPlaceholders, oauthPathSegment, oauthPlaceholder, oauthPointerTokens, oauthPublicHostName, oauthSettingValueFault, oauthTenantOriginUnder, oauthUrlTemplate, oauthValueTemplate } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { NO_FAVICON_LINK, escapeHtml, textArgs, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "../ui-error-words.js";
import { assertSecretStoreWritable, createFileSecretStore, readProductEnv, rollbackPreservingError, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { activeReleaseProfile } from "../active-release-profile.js";
import { type ContextJourney, contextJourneyId, withContextJourneys } from "../context-onboarding-store.js";
import { HomeServices } from "./service-records.js";
import { builtinIntegrationDeclarations, type OAuthServiceOwner, declaredRequestService, homeIntegrationRegistry, integrationRegistryFor, syncIntegrationRegistry } from "../integration-registry.js";
import type { PeriodicTasks } from "../periodic-tasks.js";
import { platformChanged } from "../platform-changes.js";
import { type PublicHttpsTestServer, type PublicLookup, sendPublicHttps } from "../public-https.js";
import { workbenchDisplayReader, workbenchPlatformText } from "../ui-text-provider.js";
import { currentLocale, htmlLang } from "../web-locale.js";
import {
  type ConnectorAuthorizationPresentation,
  bindConnectorAuthorizationProtocol,
  clearConnectorAuthorizationPresentation,
  readConnectorAuthorizationPresentation,
  saveConnectorAuthorizationPresentation,
} from "./authorization-presentation.js";
import { assertConnectorCredentialVault, OAUTH_CALLBACK } from "./install-auth.js";
import type { LocalMcpLaunch, LocalMcpSetup, McpSourceCheck } from "./mcp-transport.js";
import { type ConnectorAuthorizationSession, type ConnectorProtocolConfiguration, type ConnectorWordReader, connectorProtocolSecrets, hasConnectorsStore, inConnectorTransaction, invalidateConnectorRequests, literalConnectorWord, normalizeConnectorTokenInput, readConnectorsStore, rememberVerifiedAccount, tokenEndpointRefused, withConnectorConnections, withConnectorProtocols, withConnectorRequest, withConnectorsStore } from "./store.js";

export {
  type ConnectorAuthorizationPresentation,
  bindConnectorAuthorizationProtocol,
  clearConnectorAuthorizationPresentation,
  readConnectorAuthorizationPresentation,
  saveConnectorAuthorizationPresentation,
};

// ---------------------------------------------------------------------------
// connector-authorization-status.ts
// ---------------------------------------------------------------------------

const setupErrors = defineErrorCodes("connector.setup", { foreign_request: "forbidden" });

type ConnectorAuthorizationState = "prepared" | "pending" | "connected" | "cancelled" | "failed" | "expired";
export interface ConnectorSetupPlan {
  service_id: string;
  method: "token" | "oauth" | "mcp" | "cli";
  display_name: string;
  connection_id?: string;
  endpoint?: string;
  authentication?: "none" | "bearer" | "oauth";
  transport?: "http" | "sse" | "stdio";
  local_launch?: LocalMcpLaunch;
  local_setup?: LocalMcpSetup;
}
interface ConnectorSetupInitiator { actor_id: string; project_id: string | null; runtime_session_id?: string; service_generation?: string }
const TTL = 10 * 60_000;
const hash = (state: string) => createHash("sha256").update(state).digest("hex");
/**
 * A request's state changed: a page waiting on it (the 连接卡, the connections page) hears one `platform` frame on the Home's page bus
 * and reads that request again; nothing in the frame says which one.
 */
const told = (home: string, changed: number | bigint) => { if (Number(changed) > 0) platformChanged(home, "connections"); };
/** Public status and cancellation authority, separate from the one-use OAuth state and credentials. */
export function beginConnectorAuthorization(home: string, state: string, connectionId: string, serviceId: string, now = Date.now(), preparedId?: string, supersedePending = false) {
  expireConnectorAuthorizations(home, now);
  const id = preparedId ?? randomUUID();
  const { expired, superseded } = withConnectorsStore(home, db => inConnectorTransaction(db, () => {
    const expired = db.prepare("DELETE FROM connector_authorization_results WHERE setup_json IS NULL AND expires_at < ? RETURNING id").all(now - TTL);
    if (preparedId) {
      // A CLI retry keeps its original lifetime. Claiming a prepared request must succeed before it can supersede another one.
      const updated = db.prepare(`UPDATE connector_authorization_results SET state_hash=?, connection_id=?, status='pending',
        expires_at=CASE WHEN json_extract(setup_json,'$.method')='cli' THEN expires_at ELSE ? END
        WHERE id=? AND service_id=? AND status='prepared' AND expires_at>=?
          AND (json_extract(initiator_json,'$.service_generation') IS NULL
            OR json_extract(initiator_json,'$.service_generation')=(SELECT generation FROM connector_services WHERE service_id=?))`)
        .run(hash(state), connectionId, now + TTL, id, serviceId, now, serviceId);
      if (!updated.changes) throw connectorErrors["connector.connection.invalid"]("Setup request is no longer waiting for submission", { key: "workbench.connectors.error.setup-state" });
    } else {
      db.prepare("INSERT INTO connector_authorization_results (id,state_hash,connection_id,service_id,status,expires_at) VALUES (?, ?, ?, ?, 'pending', ?)").run(id, hash(state), connectionId, serviceId, now + TTL);
    }
    const superseded = supersedePending ? db.prepare("UPDATE connector_authorization_results SET status='failed' WHERE connection_id=? AND service_id=? AND id<>? AND status='pending' RETURNING id")
      .all(connectionId, serviceId, id) : [];
    return { expired: expired as Array<{ id: string }>, superseded: superseded as Array<{ id: string }> };
  }));
  for (const row of expired) clearConnectorAuthorizationPresentation(home, row.id);
  for (const row of superseded) {
    invalidateConnectorRequests(home, row.id);
    clearConnectorAuthorizationPresentation(home, row.id);
  }
  told(home, superseded.length);
  bindConnectorAuthorizationProtocol(home, id, state, serviceId);
  return id;
}
/**
 * Uses the existing protocol timer; terminal conversation receipts outlive their one-use credentials. A Home without connectors is
 * left as it is: the timer runs every two seconds from startup and must not create the store for a Home that never began a setup.
 */
export function expireConnectorAuthorizations(home: string, now = Date.now()): void {
  if (!hasConnectorsStore(home)) return;
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='expired' WHERE status IN ('prepared','pending') AND expires_at<? RETURNING id").all(now)) as Array<{ id: string }>;
  for (const row of rows) { invalidateConnectorRequests(home, row.id); clearConnectorAuthorizationPresentation(home, row.id); }
  told(home, rows.length);
}
/**
 * A CLI request that was mid-check when the Host stopped has no client left to finish it, and it keeps its original lifetime: at Host
 * start it reads as failed, so the person can retry it within that lifetime or start again instead of waiting for it to run out.
 */
export function failInterruptedCliAuthorizations(home: string): void {
  if (!hasConnectorsStore(home)) return;
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='failed' WHERE status='pending' AND json_extract(setup_json,'$.method')='cli' RETURNING id").all()) as Array<{ id: string }>;
  for (const row of rows) { invalidateConnectorRequests(home, row.id); clearConnectorAuthorizationPresentation(home, row.id); }
  told(home, rows.length);
}
export function finishConnectorAuthorization(home: string, state: string, status: "connected" | "cancelled" | "failed" | "expired", connectionId?: string) {
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status=?, connection_id=COALESCE(?,connection_id) WHERE state_hash=? AND status='pending' AND expires_at>=? RETURNING id").all(status, connectionId ?? null, hash(state), Date.now())) as Array<{ id: string }>;
  for (const row of rows) {
    if (status !== "connected") invalidateConnectorRequests(home, row.id);
    clearConnectorAuthorizationPresentation(home, row.id);
  }
  told(home, rows.length);
}
function pendingAuthorizationId(home: string, state: string, now: number): string | undefined {
  return readConnectorsStore(home, undefined, db => (db.prepare("SELECT id FROM connector_authorization_results WHERE state_hash=? AND status='pending' AND expires_at>=?")
    .get(hash(state), now) as { id: string } | undefined)?.id);
}
export function connectorAuthorizationPending(home: string, state: string, now = Date.now()): boolean {
  return pendingAuthorizationId(home, state, now) !== undefined;
}
/** The receipt owns in-flight requests. Check it again at every dispatch and immediately before activation. */
export function assertConnectorAuthorizationPending(home: string, state: string): string {
  const id = pendingAuthorizationId(home, state, Date.now());
  if (!id) throw connectorErrors["connector.connection.invalid"]("Authorization is no longer pending", { key: "workbench.connectors.error.authorization-ended" });
  return id;
}
/** A cancellation is accepted only while the owner has not committed. Never undo an established connection. */
export function cancelConnectorAuthorization(home: string, id: string, expectedStatus?: "prepared") {
  const { changes } = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='cancelled' WHERE id=? AND (? IS NULL OR status=?) AND (status IN ('prepared','pending') OR status='failed' AND json_extract(setup_json,'$.method')='cli') AND expires_at>=?")
    .run(id, expectedStatus ?? null, expectedStatus ?? null, Date.now()));
  if (connectorAuthorizationStatus(home, id)?.status === "cancelled") { invalidateConnectorRequests(home, id); clearConnectorAuthorizationPresentation(home, id); }
  told(home, changes);
  return connectorAuthorizationStatus(home, id);
}
/** Disconnect/remove withdraw every outstanding attempt for this exact connection, including consumed callbacks. */
export function cancelConnectorAuthorizationsForConnection(home: string, connectionId: string): void {
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='cancelled' WHERE connection_id=? AND (status IN ('prepared','pending') OR status='failed' AND json_extract(setup_json,'$.method')='cli') RETURNING id").all(connectionId)) as Array<{ id: string }>;
  for (const row of rows) { invalidateConnectorRequests(home, row.id); clearConnectorAuthorizationPresentation(home, row.id); }
  told(home, rows.length);
}
/** Only unfinished authorizations belong to the installation. Connected accounts belong to the person. */
export function uninstallConnectionServices(home: string, pluginId: string): void {
  if (!hasConnectorsStore(home)) return;
  const states = withConnectorProtocols(home, store => store.sessionsForPlugin(pluginId), true) ?? [];
  const rows = withConnectorsStore(home, db => db.prepare(
    `UPDATE connector_authorization_results SET status='cancelled'
     WHERE service_id IN (SELECT service_id FROM connector_services WHERE plugin_id=?)
       AND (status IN ('prepared','pending') OR (status='failed' AND json_extract(setup_json,'$.method')='cli'))
     RETURNING id`
  ).all(pluginId)) as Array<{ id: string }>;
  for (const row of rows) {
    invalidateConnectorRequests(home, row.id);
    clearConnectorAuthorizationPresentation(home, row.id);
  }
  told(home, rows.length);
  for (const state of states) {
    finishConnectorAuthorization(home, state, "cancelled");
    withConnectorProtocols(home, store => store.discard(state));
  }
  new HomeServices(home).uninstall(pluginId);
}
/** Stopping one work withdraws only the unfinished requests it owns, never another session's independent request. */
export function cancelConnectorAuthorizationsForSession(home: string, sessionId: string, actorId: string): void {
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='cancelled' WHERE json_extract(initiator_json,'$.runtime_session_id')=? AND json_extract(initiator_json,'$.actor_id')=? AND (status IN ('prepared','pending') OR status='failed' AND json_extract(setup_json,'$.method')='cli') RETURNING id")
    .all(sessionId, actorId)) as Array<{ id: string }>;
  for (const row of rows) { invalidateConnectorRequests(home, row.id); clearConnectorAuthorizationPresentation(home, row.id); }
  told(home, rows.length);
}
export function pendingConnectorAuthorizationsForSession(home: string, sessionId: string, actorId: string) {
  return readConnectorsStore(home, [], db => db.prepare("SELECT id FROM connector_authorization_results WHERE json_extract(initiator_json,'$.runtime_session_id')=? AND json_extract(initiator_json,'$.actor_id')=? AND status IN ('prepared','pending') AND expires_at>=?")
    .all(sessionId, actorId, Date.now())) as Array<{ id: string }>;
}
export function connectorAuthorizationStatus(home: string, id: string, now = Date.now()) {
  return readConnectorsStore(home, null, db => {
    const row = db.prepare("SELECT id, connection_id, service_id, status, expires_at, setup_json FROM connector_authorization_results WHERE id=?").get(id) as
      { id: string; connection_id: string; service_id: string; status: ConnectorAuthorizationState; expires_at: number; setup_json: string | null } | undefined;
    if (!row) return null;
    const { setup_json, ...view } = row;
    return { ...view, status: now > row.expires_at && (["prepared", "pending"].includes(row.status) || row.status === "failed" && failedCli(setup_json)) ? "expired" as const : row.status,
      ...(setup_json ? { setup: JSON.parse(setup_json) as ConnectorSetupPlan } : {}) };
  });
}

/** Trusted request ownership for Host continuation checks; never protocol state or credential material. */
export function connectorAuthorizationInitiator(home: string, id: string): ConnectorSetupInitiator | undefined {
  return readConnectorsStore(home, undefined, db => {
    const row = db.prepare("SELECT initiator_json FROM connector_authorization_results WHERE id=?").get(id) as { initiator_json: string | null } | undefined;
    return row?.initiator_json ? JSON.parse(row.initiator_json) as ConnectorSetupInitiator : undefined;
  });
}

/**
 * An action that continues, reads or cancels a prepared request (`connectors.setup.execute`, `connectors.local.execute`,
 * `connectors.cli.connect`, `connectors.authorization.read`, `connectors.authorization.cancel`) uses it only for
 * whoever prepared it: the same person, project and session. The person's own page continues, reads and cancels any request of theirs
 * through its own routes and is not asked.
 */
export function requireConnectorInitiator(home: string, id: string, caller: Pick<ActionCallContext, "actor_id" | "project_id" | "runtime_session_id">): void {
  const initiator = connectorAuthorizationInitiator(home, id);
  if (!initiator || initiator.actor_id !== caller.actor_id || initiator.project_id !== caller.project_id || initiator.runtime_session_id !== caller.runtime_session_id)
    throw setupErrors.foreign_request("Setup request belongs to another caller", { key: "workbench.connectors.error.foreign-request" });
}

/** Protocol recovery inspects active requests; this does not expose their one-use state. */
export function pendingConnectorAuthorizations(home: string, serviceId?: string) {
  return readConnectorsStore(home, [], db => (serviceId === undefined
    ? db.prepare("SELECT id FROM connector_authorization_results WHERE status='pending' AND expires_at>=?").all(Date.now())
    : db.prepare("SELECT id FROM connector_authorization_results WHERE service_id=? AND status='pending' AND expires_at>=?").all(serviceId, Date.now())) as Array<{ id: string }>);
}

/** The same authority record starts before the person enters a credential or an OAuth session exists. */
export function prepareConnectorAuthorization(home: string, setup: ConnectorSetupPlan, initiator: ConnectorSetupInitiator, now = Date.now()) {
  const { id, created } = withConnectorsStore(home, db => {
    const plan = JSON.stringify(setup);
    db.exec("BEGIN IMMEDIATE");
    try {
      const generation = (db.prepare("SELECT generation FROM connector_services WHERE service_id=?").get(setup.service_id) as { generation: string } | undefined)?.generation ?? null;
      const owner = JSON.stringify({ ...initiator, ...(generation !== null ? { service_generation: generation } : {}) });
      const previous = db.prepare(`SELECT id FROM connector_authorization_results
        WHERE setup_json=? AND json_extract(initiator_json,'$.actor_id')=? AND json_extract(initiator_json,'$.project_id') IS ?
          AND json_extract(initiator_json,'$.runtime_session_id') IS ? AND json_extract(initiator_json,'$.service_generation') IS ?
          AND status IN ('prepared','pending') AND expires_at>=? ORDER BY expires_at DESC LIMIT 1`)
        .get(plan, initiator.actor_id, initiator.project_id, initiator.runtime_session_id ?? null, generation, now) as { id: string } | undefined;
      const key = previous?.id ?? randomUUID();
      if (!previous) db.prepare("INSERT INTO connector_authorization_results (id,state_hash,connection_id,service_id,status,expires_at,setup_json,initiator_json) VALUES (?, ?, ?, ?, 'prepared', ?, ?, ?)")
        .run(key, hash(randomUUID()), setup.connection_id ?? "", setup.service_id, now + 24 * 60 * 60_000, plan, owner);
      db.exec("COMMIT"); return { id: key, created: !previous };
    } catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
  });
  return { ...connectorAuthorizationStatus(home, id, now)!, created };
}

/** Reopening is safe; starting the protocol must still claim this prepared record exactly once. */
export function assertConnectorSetup(home: string, id: string, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  const request = connectorAuthorizationStatus(home, id);
  if (!request?.setup || request.status !== "prepared") throw connectorErrors["connector.connection.invalid"]("Setup request is no longer waiting for submission", { key: "workbench.connectors.error.setup-state" });
  const serviceGeneration = connectorAuthorizationInitiator(home, id)?.service_generation;
  if (serviceGeneration !== undefined && new HomeServices(home).get(request.setup.service_id)?.generation !== serviceGeneration) {
    throw connectorErrors["connector.connection.invalid"]("Service declaration changed or was removed", { key: "workbench.connectors.error.service-changed" });
  }
  if (JSON.stringify(request.setup.local_setup) !== JSON.stringify(actual.local_setup)) throw connectorErrors["connector.connection.invalid"]("Submitted plan differs from prepared setup", { key: "workbench.connectors.error.setup-mismatch" });
  if (JSON.stringify(request.setup.local_launch) !== JSON.stringify(actual.local_launch)) throw connectorErrors["connector.connection.invalid"]("Submitted plan differs from prepared setup", { key: "workbench.connectors.error.setup-mismatch" });
  for (const key of ["service_id", "method", "connection_id", "endpoint", "authentication", "transport"] as const) {
    const expected = request.setup[key];
    if (expected !== actual[key] && (expected !== undefined || ["service_id", "method", "connection_id"].includes(key))) {
      throw connectorErrors["connector.connection.invalid"]("Submitted plan differs from prepared setup", { key: "workbench.connectors.error.setup-mismatch" });
    }
  }
  return request.setup;
}

/** The client stays on the person's machine, so a failed CLI check (usually a missing sign-in) reopens the same request for a retry,
 * only within the request's original lifetime; a failed CLI request past it reads as expired and is never extended. */
export function reopenFailedCliAuthorization(home: string, id: string): void {
  const changed = withConnectorsStore(home, db => db.prepare(
    `UPDATE connector_authorization_results SET status='prepared'
     WHERE id=? AND status='failed' AND json_extract(setup_json,'$.method')='cli' AND expires_at>=?
       AND (json_extract(initiator_json,'$.service_generation') IS NULL
         OR json_extract(initiator_json,'$.service_generation')=(SELECT generation FROM connector_services WHERE service_id=connector_authorization_results.service_id))`
  ).run(id, Date.now()));
  if (!changed.changes) throw connectorErrors["connector.connection.invalid"]("Setup request expired or changed", { key: "workbench.connectors.error.setup-changed" });
  told(home, changed.changes);
}
const failedCli = (setup: string | null) => setup !== null && (JSON.parse(setup) as { method?: string }).method === "cli";

// ---------------------------------------------------------------------------
// connector-authorization-commit.ts
// ---------------------------------------------------------------------------

/** Every protocol finishes here and activates immediately once verified (action-as-grant, Decision 70 / SLIM-04). */
export function submitConnectorActivation(home: string, state: string, completion: ConnectorActivation, mcpCheck?: McpSourceCheck) {
  if (completion.kind === "token") completion = { ...completion, input: normalizeConnectorTokenInput(completion.input) };
  assertConnectorAuthorizationPending(home, state);
  assertMcpActivationSource(completion, mcpCheck);
  const connection = activateConnectorConnection(home, completion, mcpCheck);
  finishConnectorAuthorization(home, state, "connected", connection.connection_id);
  return { status: "connected" as const, connection };
}

// ---------------------------------------------------------------------------
// connector-authorization-return.ts
// ---------------------------------------------------------------------------

const WORDS = {
  connected: "workbench.connector-oauth-callback.connected",
  cancelled: "workbench.connector-oauth-callback.cancelled",
  failed: "workbench.connector-oauth-callback.failed",
} as const;

/**
 * Where a service's login comes back to when no page asked to be returned to: the window the login opened (a window the page opened,
 * or the system browser). It says how it ended and closes itself where the browser lets it; the page that started the login already
 * heard it on the Home's event stream (`platform` frame, topic `connections`) and reads the request again. A human-facing page,
 * not a JSON body, and nothing of the callback's address (code, state) leaves it.
 */
export function connectorAuthorizationEnded(response: ServerResponse, outcome: keyof typeof WORDS, ended: { service?: string; connection?: string } = {}): void {
  // Which service's request this ended and the connection it made, named only when the callback found its request.
  const word = workbenchDisplayReader(currentLocale()).text({ owner: workbenchPlatformText.owner, key: WORDS[outcome] });
  const named = (ended.service ? ` data-connector="${escapeHtml(ended.service)}"` : "") + (ended.connection ? ` data-connection="${escapeHtml(ended.connection)}"` : "");
  response.writeHead(outcome === "connected" ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'" });
  response.end(`<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">${NO_FAVICON_LINK}`
    + `<title>Molis Work</title></head><body style="margin:24px;font:14px/1.6 system-ui,sans-serif;color:CanvasText;background:Canvas">`
    + `<p data-connector-authorization-ended="${outcome}"${named}>${escapeHtml(word)}</p><script>window.close()</script></body></html>`);
}

// ---------------------------------------------------------------------------
// connector-setup-submission.ts
// ---------------------------------------------------------------------------

/** Shared by protected HTTP forms and protocol owners; never takes identity or permissions from a form. */
export function checkConnectorSetupSubmission(home: string, requestId: string | undefined, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  if (!requestId) return;
  const plan = assertConnectorSetup(home, requestId, actual);
  // Reauthorizing a connection that was removed meanwhile is refused; anything else the person changed on it since is theirs (SUP-02).
  if (plan.connection_id) withConnectorConnections(home, store => store.require(plan.connection_id!), "required");
}

/** Token and CLI submissions use the same cancellation gate, even though they have no OAuth state. */
export function startConnectorSetupSubmission(home: string, requestId: string | undefined, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  checkConnectorSetupSubmission(home, requestId, actual);
  if (!requestId) return undefined;
  const state = randomBytes(32).toString("base64url");
  beginConnectorAuthorization(home, state, actual.connection_id ?? "", actual.service_id, Date.now(), requestId);
  return { assertCurrent: () => assertConnectorAuthorizationPending(home, state),
    submit: (completion: ConnectorActivation) => submitConnectorActivation(home, state, completion),
    fail: () => finishConnectorAuthorization(home, state, "failed") };
}

// ---------------------------------------------------------------------------
// connector-oauth-callback-paths.ts
// ---------------------------------------------------------------------------

/**
 * The addresses an OAuth authorization may come back to (W5-11 §3.1): the platform's generic callback, or the address a service declares
 * (`callback`) because its redirect URI is registered under it in the provider's console. Every path leads to the same handler, which
 * finds the pending record by its state and never by the path: a declared address is accepted only when the path, project segment
 * included, is exactly the `redirect_uri` the record saved.
 *
 * A declaration may also ask for the loopback name `localhost`, for a provider that takes no numeric IP in a redirect URI (Notion): an
 * authorization started at any loopback origin the Host accepts (`127.0.0.1:<port>` or `[::1]:<port>`) returns to `localhost:<port>`, the
 * same protocol and port, and to nothing else. The callback's own checks (rules 2 and 3) are what make an arrival elsewhere fail.
 */
export { OAUTH_CALLBACK } from "./install-auth.js";

type OAuthCallback = PluginOAuthMethodDeclaration["callback"];

function matchesCallback(callback: OAuthCallback, path: string): boolean {
  return !!callback && (path === callback.path || !!callback.project && /^\/projects\/[^/]+(\/.*)$/u.exec(path)?.[1] === callback.path);
}

/** Route only declared addresses. The pending state, never this path, identifies the authorization. */
export async function isOAuthCallback(home: string, path: string): Promise<boolean> {
  if (path === OAUTH_CALLBACK) return true;
  if (!path.endsWith("/oauth/callback")) return false;
  return (await homeIntegrationRegistry(home)).connectionServices().some(({ declaration }) =>
    declaration.auth.methods.some(method => method.kind === "oauth" && matchesCallback(method.callback, path)));
}

function oauthCallbackOrigin(callback: OAuthCallback, origin: string): string {
  if (callback?.host !== "localhost") return origin;
  const url = new URL(origin);
  if (!isLoopbackHttpOrigin(url)) return origin;
  url.hostname = callback.host;
  return url.origin;
}

// ---------------------------------------------------------------------------
// connector-oauth-targets.ts
// ---------------------------------------------------------------------------

/**
 * The authorization a call started on (`ConnectorConnectionStore.authorization`): it moves when the person authorizes the connection again
 * or disconnects it, and not when they rename, disable or enable it or a refresh rotates its tokens. Shared by account reads and by the
 * OAuth refresh write-back, so both are overtaken by the same changes and nothing else (C-09, S-95, BM-1117).
 */
export function connectionAuthorization(home: string, connectionId: string): string | null {
  return withConnectorConnections(home, store => store.authorization(connectionId), true) ?? null;
}

/**
 * An account-level read stays current while its connection is there, enabled, connected and on the authorization it started with. A
 * disconnect, or a new token or grant (even one that reconnects it), is the person withdrawing what the read used; a rename or a disable and
 * enable is not, and must not cost a refresh it started (BM-1117).
 */
export function oauthRefreshGuard(home: string, connectionId: string): () => void {
  const started = connectionAuthorization(home, connectionId);
  const usable = () => {
    const connection = withConnectorConnections(home, store => {
      const row = store.require(connectionId);
      if (store.addressChange(row)) throw connectorErrors["connector.connection.invalid"]("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" });
      return row;
    }, "required");
    if (!connection.enabled || connection.disconnected_at) throw connectorErrors["connector.connection.disconnected"]("Connection disabled or disconnected", { key: "workbench.connectors.error.disconnected" });
    if (connectionAuthorization(home, connectionId) !== started) throw new ActionError("actions.conflict", "Connection reauthorized or disconnected during use", { text_key: "workbench.connectors.error.reauthorized" });
  };
  usable();
  return usable;
}

/** An account-level reader's check that its connection is still usable, combined with its existing caller control when it has one. */
export function connectorAccountControl(home: string, connectionId: string,
  caller: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void>; current?: () => void } = {}): ConnectorCallControl {
  const signal = caller.signal ?? AbortSignal.any([]), accountCurrent = oauthRefreshGuard(home, connectionId);
  const current = () => { signal.throwIfAborted(); caller.current?.(); accountCurrent(); signal.throwIfAborted(); };
  return { signal, current, beforeEffect: async () => { current(); await caller.beforeEffect?.(); current(); } };
}

// ---------------------------------------------------------------------------
// connector-oauth-declarations.ts
// ---------------------------------------------------------------------------

// The platform's one reader of an `oauth` method declared in a plugin's Manifest (W5-11 §2.2). Everything here is a pure function: it
// turns the declaration, the settings the person filled in and what the connection already holds into addresses and request
// descriptions, and reads accounts out of responses. Nothing is sent here. Where an access token may go comes from the service's
// Manifest declarations (`origins`, `tenant`, `account_origins`); every address is checked again after its template is filled in
// (S-09, S-10), before anything could be sent to it. The template and value rules are the SDK's (the `/oauth` subpath, `src/oauth.ts`),
// the same ones the Manifest check reads by. The service supplies `account_origins` only for this OAuth flow:
// a plugin's `services.connections` request never reaches those origins (S-69, A2).

export const oauthDeclarationErrors = defineErrorCodes("connector.oauth_declarations", {
  setting_invalid: "invalid", template_invalid: "invalid", target_refused: "forbidden", account_missing: "upstream", context_missing: "upstream",
});

const USER_AGENT = "Molis-Work";

type OAuthDeclarationJson = Record<string, unknown>;

/** The settings of one authorization once checked: each declared key, its default filled in, and the tenant origin if there is one. */
export interface OAuthResolvedSettings {
  readonly values: Readonly<Record<string, string>>;
  readonly tenant?: string;
}

/** A request the Host will send; `body` is already encoded. */
export interface OAuthRequestDescription {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/**
 * What the settings page shows for the method (`ConnectorMethodOption.oauth`): the fields to fill in, whether a client secret is asked
 * for (not when the client auth is or may be set to `none`), and the note.
 */
export function oauthMethodOption(method: PluginOAuthMethodDeclaration, word = literalConnectorWord): NonNullable<ConnectorMethodOption["oauth"]> {
  const auth = method.client_auth ?? "post";
  const mayBePublic = typeof auth === "string" ? auth === "none" : (method.settings ?? []).find(setting => setting.key === auth.setting)?.enum?.includes("none") === true;
  return {
    client_secret_required: (method.client_secret ?? "required") === "required" && !mayBePublic,
    fields: (method.settings ?? []).map(setting => ({ key: setting.key, label: word(setting.label),
      ...(setting.placeholder !== undefined ? { placeholder: word(setting.placeholder) } : {}), ...(setting.required ? { required: true } : {}) })),
    ...(method.note !== undefined ? { note: word(method.note) } : {}),
  };
}

/**
 * A tenant's origin, as the platform's request table bounds it: `https://`, no credentials, port, path, query or fragment, a public
 * name equal to or under the table's `tenant.domain`.
 */
export function oauthTenantOrigin(service: ConnectorRequestService | undefined, raw: string): string {
  const domain = service?.tenant?.domain;
  if (!domain) throw oauthDeclarationErrors.target_refused("Service has no tenant domain", { key: "common.error.forbidden" });
  const origin = oauthTenantOriginUnder(domain, raw);
  if (!origin) throw oauthDeclarationErrors.target_refused("Invalid tenant origin", { key: "workbench.connectors.error.tenant-domain", args: { domain } });
  return origin;
}

/** The person's settings checked against the declaration: required, default, `pattern` or `enum`, path-safe, the tenant bounded. */
export function resolveOAuthSettings(service: ConnectorRequestService | undefined, method: PluginOAuthMethodDeclaration, raw: Readonly<Record<string, string>>, word: ConnectorWordReader = literalConnectorWord): OAuthResolvedSettings {
  const values: Record<string, string> = {};
  let tenant: string | undefined;
  for (const setting of method.settings ?? []) {
    const value = (raw[setting.key] ?? "").trim() || setting.default || "";
    if (!value) {
      if (setting.required) throw oauthDeclarationErrors.setting_invalid("Required OAuth setting missing", { key: "workbench.connector-oauth.setting-required", args: { label: word(setting.label) } });
      values[setting.key] = "";
      continue;
    }
    switch (oauthSettingValueFault(setting, value, service?.tenant?.domain)) {
      case "enum": throw oauthDeclarationErrors.setting_invalid("OAuth setting is not an allowed value", { key: "workbench.connector-oauth.setting-enum", args: { label: word(setting.label), values: listArg(setting.enum!) } });
      case "pattern": throw oauthDeclarationErrors.setting_invalid("OAuth setting does not match the pattern", { key: "workbench.connector-oauth.setting-pattern", args: { label: word(setting.label) } });
      case "path": throw oauthDeclarationErrors.setting_invalid("Invalid OAuth path segment", { key: "workbench.connector-oauth.setting-path", args: { label: word(setting.label) } });
      case "tenant": throw oauthDeclarationErrors.target_refused("Invalid OAuth tenant setting", { key: "workbench.connector-oauth.setting-tenant", args: { label: word(setting.label) } });
      case undefined: break;
    }
    // The switch above refused a tenant value off the table's domain, so this is its origin.
    if (setting.use === "tenant") tenant = oauthTenantOriginUnder(service!.tenant!.domain, value);
    values[setting.key] = setting.use === "tenant" ? tenant! : value;
  }
  for (const key of Object.keys(raw)) if (!Object.hasOwn(values, key)) throw oauthDeclarationErrors.setting_invalid("Undeclared OAuth setting", { key: "workbench.connector-oauth.setting-unknown", args: { field: key } });
  return { values, ...(tenant ? { tenant } : {}) };
}

/** An endpoint with its template filled in: `{tenant}` from the tenant setting, `{setting.<key>}` as one encoded path segment. */
export function oauthEndpoint(template: string, settings: OAuthResolvedSettings): string {
  const parts = oauthUrlTemplate(template);
  if (!parts || ("name" in parts && parts.head !== "tenant")) throw oauthDeclarationErrors.template_invalid("Invalid OAuth endpoint template", { key: "common.error.invalid" });
  let origin: string | undefined;
  if ("name" in parts) {
    if (!settings.tenant) throw oauthDeclarationErrors.template_invalid("Missing tenant address", { key: "workbench.connectors.error.site-required" });
    origin = settings.tenant;
  }
  const filled = fillPath(parts.path, placeholder => {
    if (placeholder?.kind !== "setting") throw oauthDeclarationErrors.template_invalid("Unknown OAuth endpoint placeholder", { key: "common.error.invalid" });
    return settings.values[placeholder.key];
  });
  const url = checkedUrl(`${origin ?? ("origin" in parts ? parts.origin : "")}${filled}`);
  if (origin && url.origin !== origin) throw oauthDeclarationErrors.target_refused("OAuth endpoint is outside the tenant origin", { key: "workbench.connectors.error.site-mismatch" });
  return url.href;
}

export function oauthClientAuth(method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings): OAuthClientAuth {
  const declared = method.client_auth ?? "post";
  if (typeof declared === "string") return declared;
  const value = settings.values[declared.setting];
  return value === "basic" || value === "post" || value === "none" ? value : "post";
}

/** Whether the person must give a client secret: never for a public client (`client_auth` comes out `none`). */
export function oauthSecretRequired(method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings): boolean {
  return oauthClientAuth(method, settings) !== "none" && (method.client_secret ?? "required") === "required";
}

function scopeNames(value: string): string[] {
  return [...new Set(value.split(/[,\s]+/u).filter(Boolean))];
}

/** A reconnect may retain existing declared grants. Only the person's request adds another one. */
function scopeRequest(owner: OAuthServiceOwner, previous: OAuthConfiguration | null | undefined, extra?: string[]) {
  const allowed = owner.additionalScopes ?? [];
  if (extra !== undefined && (!previous || !Array.isArray(extra) || !extra.length || extra.some(scope => !allowed.includes(scope))))
    throw new ApiOAuthError("Invalid additional authorization scopes", { key: "workbench.connectors.error.scopes-invalid" });
  return [...new Set([...previous?.grantedScopes?.filter(scope => allowed.includes(scope)) ?? [], ...extra ?? []])];
}

function requestedMethod(method: PluginOAuthMethodDeclaration, extra: string[]) {
  if (!extra.length) return method;
  const requested = [...method.scopes, ...extra];
  const scopes = method.scopes.some(scope => scope.includes(",")) ? [requested.join(",")] : requested;
  return { ...method, scopes };
}

export function oauthScope(method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings): string {
  return method.scopes
    .map(scope => {
      const placeholder = scope.startsWith("{") && scope.endsWith("}") ? oauthPlaceholder(scope.slice(1, -1)) : undefined;
      return placeholder?.kind === "setting" ? settings.values[placeholder.key] ?? "" : scope;
    })
    .filter(Boolean)
    .join(" ");
}

/** The address the browser is sent to. The platform alone writes the client, the callback, the state and the PKCE challenge. */
export function oauthAuthorizationUrl(method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings, input: {
  clientId: string; redirectUri: string; state: string; codeChallenge: string;
}): string {
  if (method.grant !== "authorization_code" || !method.authorize_url) throw oauthDeclarationErrors.template_invalid("OAuth method does not support browser authorization", { key: "common.error.invalid" });
  const url = new URL(oauthEndpoint(method.authorize_url, settings));
  for (const [key, value] of Object.entries(method.parameters ?? {})) url.searchParams.set(key, value);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", input.state);
  const scope = oauthScope(method, settings);
  if (scope) url.searchParams.set("scope", scope);
  if (method.pkce === "S256") {
    url.searchParams.set("code_challenge", input.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  return url.href;
}

/** The token request: the code exchange or a refresh, the client written the way `client_auth` says, the three quirks applied. */
export function oauthTokenRequest(method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings, input: {
  clientId: string; clientSecret: string; redirectUri: string;
} & ({ code: string; verifier: string } | { refreshToken: string } | { deviceCode: string })): OAuthRequestDescription {
  const body: Record<string, string> = "refreshToken" in input ? { grant_type: "refresh_token", refresh_token: input.refreshToken }
    : "deviceCode" in input ? { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: input.deviceCode }
      : { grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri };
  if ("code" in input && method.pkce === "S256") body.code_verifier = input.verifier;
  if ("refreshToken" in input && method.quirks?.refresh_redirect_uri) body.redirect_uri = input.redirectUri;
  const headers: Record<string, string> = { accept: "application/json", "user-agent": USER_AGENT };
  const auth = oauthClientAuth(method, settings);
  if (auth === "basic" && input.clientSecret) headers.authorization = `Basic ${Buffer.from(`${input.clientId}:${input.clientSecret}`).toString("base64")}`;
  else {
    body.client_id = input.clientId;
    if (auth !== "none" && input.clientSecret) body.client_secret = input.clientSecret;
  }
  for (const omitted of method.quirks?.omit_token_params ?? []) delete body[omitted];
  const json = method.token_format === "json";
  headers["content-type"] = json ? "application/json" : "application/x-www-form-urlencoded";
  const endpoint = "refreshToken" in input && method.refresh_url ? method.refresh_url : method.token_url;
  return { url: oauthEndpoint(endpoint, settings), method: "POST", headers, body: json ? JSON.stringify(body) : new URLSearchParams(body).toString() };
}

/** The device authorization request (RFC 8628): the client and the scopes, nothing secret. */
export function oauthDeviceRequest(method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings, clientId: string): OAuthRequestDescription {
  if (method.grant !== "device" || !method.device_authorization_url) throw oauthDeclarationErrors.template_invalid("OAuth method does not support device authorization", { key: "common.error.invalid" });
  const body: Record<string, string> = { client_id: clientId };
  const scope = oauthScope(method, settings);
  if (scope) body.scope = scope;
  return { url: oauthEndpoint(method.device_authorization_url, settings), method: "POST",
    headers: { accept: "application/json", "user-agent": USER_AGENT, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() };
}

/** When the access token runs out: `expires_in`, or the token's own `exp` for `quirks.expiry: "jwt_exp"`; `null` when neither says. */
export function oauthExpiry(method: PluginOAuthMethodDeclaration, token: OAuthDeclarationJson, now: number): number | null {
  const seconds = Number(token.expires_in);
  if (Number.isFinite(seconds) && seconds > 0) return now + seconds * 1000;
  if (method.quirks?.expiry !== "jwt_exp" || typeof token.access_token !== "string") return null;
  const payload = token.access_token.split(".")[1] ?? "";
  try {
    const exp = Number((JSON.parse(Buffer.from(payload, "base64url").toString()) as OAuthDeclarationJson).exp);
    return exp > 0 ? exp * 1000 : null;
  } catch { return null; }
}

/**
 * What an authorization adds to the connection's context besides what it keeps and picks, so the platform's request check
 * (`connectionTenantOrigin`, `gatewayUrl`) finds the site it was authorized for: the tenant setting's origin under the setting's own key
 * when no `check: "tenant"` keep pins the tenant, and on a gateway service the site's base on the gateway, worked out from `cloud_id`.
 */
export function oauthAuthorizationContext({ serviceId, requestService }: Pick<OAuthRequestScope, "serviceId" | "requestService">, method: PluginOAuthMethodDeclaration, settings: OAuthResolvedSettings,
  context: Readonly<Record<string, string>>): Record<string, string> {
  const added: Record<string, string> = {};
  const tenantKept = [...method.keep ?? [], ...method.identity.keep ?? []].some(keep => keep.check === "tenant");
  const setting = (method.settings ?? []).find(entry => entry.use === "tenant");
  if (setting && settings.tenant && !tenantKept) added[setting.key] = settings.tenant;
  const gateway = requestService?.tenant?.gateway;
  if (gateway) {
    const cloudId = context.cloud_id ?? "";
    if (!oauthPathSegment(cloudId)) throw oauthDeclarationErrors.context_missing("Missing gateway site ID", { key: "workbench.connectors.error.site-unconfirmed" });
    added.base = connectorGatewayBase(gateway, serviceId, cloudId);
  }
  return added;
}

/**
 * The values a connection keeps from a response. `check: "tenant"` bounds an origin by the platform's table (it is then the connection's
 * pinned tenant), `{ pattern }` the whole value; a `required` value that is missing fails the authorization.
 */
export function oauthKept(service: ConnectorRequestService | undefined, keeps: readonly OAuthKeepDeclaration[] | undefined, response: unknown): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const keep of keeps ?? []) {
    const value = textAt(response, keep.pointer);
    if (!value) {
      if (keep.required) throw oauthDeclarationErrors.account_missing(`Missing required OAuth account field ${keep.key}`, { key: "workbench.connectors.error.auth-permissions" });
      continue;
    }
    if (keep.check === "tenant") kept[keep.key] = oauthTenantOrigin(service, value);
    else if (keep.check && !new RegExp(`^(?:${keep.check.pattern})$`, "u").test(value)) throw oauthDeclarationErrors.account_missing(`Invalid OAuth account field ${keep.key}`, { key: "common.error.upstream" });
    else kept[keep.key] = value;
  }
  return kept;
}

/** What a request with the access token may fill in: the connection's context so far (kept values included) and the settings. */
export interface OAuthRequestScope extends Pick<OAuthServiceOwner, "requestService" | "accountOrigins"> {
  readonly serviceId: string;
  readonly method: PluginOAuthMethodDeclaration;
  readonly accessToken: string;
  readonly clientId: string;
  readonly context: Readonly<Record<string, string>>;
  readonly settings: OAuthResolvedSettings;
}

/**
 * The tenant origin a request with the access token goes to, worked out here and never by the caller: the value kept by the method's one
 * `check: "tenant"` keep, checked against the platform's table again, else the tenant setting. A token-response keep is there once the
 * authorization passed (it is `required`), so its absence is refused, not filled from the setting. An `identity.keep` one falls back to the
 * setting whenever the context lacks it: this function cannot tell the identity request from a later one, and the two only agree because
 * the keep is `required`, so the authorization fails rather than store a connection without it. No service declares one today.
 */
export function oauthPinnedTenant(scope: Pick<OAuthRequestScope, "requestService" | "method" | "context" | "settings">): string | undefined {
  const keep = (scope.method.keep ?? []).find(entry => entry.check === "tenant");
  const identityKeep = (scope.method.identity.keep ?? []).find(entry => entry.check === "tenant");
  const kept = (scope.context[(keep ?? identityKeep)?.key ?? ""] ?? "").trim();
  if (kept) return oauthTenantOrigin(scope.requestService, kept);
  if (keep) throw oauthDeclarationErrors.target_refused("Missing retained OAuth account field", { key: "workbench.connectors.error.reconnect" });
  return scope.settings.tenant;
}

/**
 * An identity or context request: sent only to an origin of the platform's request table or account table for the service, the pinned
 * tenant origin, or the service's gateway; the credential written the way the table says for an OAuth connection.
 */
export function oauthAccountRequest(request: OAuthTokenRequestDeclaration, scope: OAuthRequestScope): OAuthRequestDescription {
  const { requestService: entry, accountOrigins: account = [] } = scope;
  const parts = oauthUrlTemplate(request.url);
  if (!parts) throw oauthDeclarationErrors.template_invalid("Invalid OAuth request template", { key: "common.error.invalid" });
  const tenant = "name" in parts && parts.head === "tenant" && entry?.tenant ? oauthPinnedTenant(scope) : undefined;
  let allowed: readonly string[];
  if ("origin" in parts) allowed = [...entry?.origins ?? [], ...account];
  else if (parts.head === "service" && entry?.origins.length === 1) allowed = entry.origins;
  else if (parts.head === "account" && account.length === 1) allowed = account;
  else if (parts.head === "tenant" && tenant) allowed = [tenant];
  else if (parts.head === "gateway" && entry?.tenant?.gateway) allowed = [entry.tenant.gateway.origin];
  else throw oauthDeclarationErrors.template_invalid("OAuth request origin is unavailable", { key: "common.error.invalid" });
  const address = `${"origin" in parts ? parts.origin : allowed[0]}${fillPath(parts.path, placeholder => {
    if (placeholder?.kind === "context") return scope.context[placeholder.key];
    if (placeholder?.kind === "setting") return scope.settings.values[placeholder.key];
    throw oauthDeclarationErrors.template_invalid("Unknown OAuth request placeholder", { key: "common.error.invalid" });
  })}`;
  const url = checkedUrl(address);
  if (!allowed.includes(url.origin)) throw oauthDeclarationErrors.target_refused("OAuth request origin is not allowed", { key: "common.error.forbidden" });
  for (const [key, template] of Object.entries(request.query ?? {})) {
    const value = fillValue(template, scope);
    if (value) url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = {};
  for (const [name, template] of Object.entries(request.headers ?? {})) {
    if (!oauthDeclarableHeader(name)) throw oauthDeclarationErrors.template_invalid("Forbidden OAuth header declaration", { key: "common.error.invalid" });
    const value = fillValue(template, scope);
    if (value) headers[name.toLowerCase()] = value;
  }
  Object.assign(headers, { accept: "application/json", "user-agent": USER_AGENT }, oauthCredentialHeader(entry, scope.accessToken));
  const method = request.method ?? "GET";
  if (method === "GET" || request.body === undefined) return { url: url.href, method, headers };
  return { url: url.href, method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(request.body) };
}

/** An OAuth connection's token on a request: the table's `credential.oauth`, `bearer` for a service the table does not have. */
function oauthCredentialHeader(entry: ConnectorRequestService | undefined, token: string): Record<string, string> {
  const scheme = entry?.credential.oauth ?? "bearer";
  if (typeof scheme === "object") return { [scheme.header]: token };
  switch (scheme) {
    case "bearer": return { authorization: `Bearer ${token}` };
    case "bot": return { authorization: `Bot ${token}` };
    case "bare": return { authorization: token.replace(/^Bearer\s+/iu, "") };
    case "basic": throw oauthDeclarationErrors.template_invalid("OAuth token cannot use basic authentication", { key: "common.error.invalid" });
  }
}

/**
 * The account read from the identity response and the connection's context (the token response's values reach it only through `keep`,
 * so an authorization and a later check read the same way): `account_id` segment by segment, the label with its prefix as written, and
 * what `identity.keep` keeps. For a list response, the entry with the smallest `list.min_by`.
 */
export function oauthAccount(service: ConnectorRequestService | undefined, identity: OAuthIdentityDeclaration, responses: {
  identity?: unknown; context: Readonly<Record<string, string>>;
}): { account_id: string; label: string; kept: Record<string, string> } {
  const entry = identity.list ? listEntry(identity.list.min_by, responses.identity) : responses.identity;
  const read = (source: OAuthValueSource) => sourceValue(source, entry, responses.context);
  const segments = identity.account_id.map(segment => segment.map(read).find(Boolean) ?? "");
  segments.forEach((value, index) => {
    const prefix = index === 0 && segments.length > 1;
    if (!value && !prefix && identity.account_id[index]!.length > 0) throw oauthDeclarationErrors.account_missing("Service returned no stable account identity", { key: "workbench.connectors.error.auth-permissions" });
  });
  const label = identity.label.map(read).find(Boolean);
  if (!label) throw oauthDeclarationErrors.account_missing("Missing OAuth account label", { key: "workbench.connectors.error.account-unreadable" });
  return { account_id: segments.join(":"), label: `${identity.label_prefix ?? ""}${label}`, kept: oauthKept(service, identity.keep, entry) };
}

/**
 * The value a context request contributes: the ids of a list in code-point order, or the id of the entry matching the tenant setting's
 * origin. An empty list fails the authorization (W5-11 §2.1.1): the account has nothing yet to authorize, and the message says what to do.
 */
export function oauthContextValue(pick: OAuthContextDeclaration["pick"], response: unknown, settings: OAuthResolvedSettings): string {
  if (pick.kind === "ids") {
    const ids = valuesAt(response, oauthPointerTokens(pick.pointer));
    if (ids === null) throw oauthDeclarationErrors.context_missing("Service returned no workspace list", { key: "common.error.upstream" });
    if (ids.length === 0) throw oauthDeclarationErrors.context_missing("Account has no eligible workspace", { key: "workbench.connectors.error.workspace-required" });
    return ids.sort(oauthCodePointOrder).join(",");
  }
  const origin = settings.tenant;
  if (!origin) throw oauthDeclarationErrors.setting_invalid("Missing tenant address", { key: "workbench.connectors.error.site-required" });
  const rows = Array.isArray(response) ? response : [];
  const match = rows.find(row => textAt(row, pick.match).replace(/\/$/u, "") === origin);
  const value = match === undefined ? "" : textAt(match, pick.take);
  if (!value || !new RegExp(`^(?:${pick.pattern})$`, "u").test(value)) throw oauthDeclarationErrors.context_missing("Site is outside the authorization grant", { key: "workbench.connectors.error.site-unauthorized" });
  return value;
}

/**
 * Who the connection's tokens belong to (W5-11 §2.6): a hash of the token and refresh endpoints as written (a `{tenant}` endpoint keeps
 * its template; the tenant origin is pinned apart), the client auth and the token format.
 */
export function oauthEndpointFingerprint(method: PluginOAuthMethodDeclaration): string {
  const canonical = JSON.stringify([method.token_url, method.refresh_url ?? null, method.client_auth ?? "post", method.token_format ?? "form"]);
  return createHash("sha256").update(canonical).digest("hex");
}

function listEntry(minBy: string, response: unknown): unknown {
  const rows = Array.isArray(response) ? response : [];
  return rows.slice().sort((a, b) => oauthCodePointOrder(textAt(a, minBy), textAt(b, minBy)))[0];
}

function sourceValue(source: OAuthValueSource, identity: unknown, context: Readonly<Record<string, string>>): string {
  if (source.startsWith("identity:")) return textAt(identity, source.slice("identity:".length));
  if (source.startsWith("context:")) return (context[source.slice("context:".length)] ?? "").trim();
  return source.slice("literal:".length);
}

/** The value at a JSON Pointer as text: a trimmed string or a finite number; anything else is empty. */
function textAt(value: unknown, pointer: string): string {
  let current = value;
  for (const token of oauthPointerTokens(pointer)) {
    if (Array.isArray(current) && /^\d+$/u.test(token)) current = current[Number(token)];
    else if (current && typeof current === "object" && !Array.isArray(current) && Object.hasOwn(current, token)) current = (current as OAuthDeclarationJson)[token];
    else return "";
  }
  if (typeof current === "string") return current.trim();
  return typeof current === "number" && Number.isFinite(current) ? String(current) : "";
}

/** Every text value along a pointer where `*` steps over each entry of a list; `null` when a `*` meets something that is not a list. */
function valuesAt(value: unknown, path: readonly string[]): string[] | null {
  if (path.length === 0) {
    const one = textAt(value, "");
    return one ? [one] : [];
  }
  const [head, ...rest] = path as [string, ...string[]];
  if (head === "*") {
    if (!Array.isArray(value)) return null;
    const all: string[] = [];
    for (const item of value) all.push(...(valuesAt(item, rest) ?? []));
    return all;
  }
  const next = value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, head) ? (value as OAuthDeclarationJson)[head] : undefined;
  return next === undefined ? null : valuesAt(next, rest);
}

/** A path with each placeholder filled in as one encoded segment, the value `fill` gives for what the grammar reads it as. */
function fillPath(path: string, fill: (placeholder: OAuthPlaceholder | undefined) => string | undefined): string {
  if (!oauthPathPlaceholders(path)) throw oauthDeclarationErrors.template_invalid("Invalid OAuth path placeholder", { key: "common.error.invalid" });
  return oauthFillPlaceholders(path, name => {
    const value = fill(oauthPlaceholder(name));
    if (!value || !oauthPathSegment(value)) throw oauthDeclarationErrors.template_invalid("Invalid OAuth path segment", { key: "common.error.invalid" });
    return encodeURIComponent(value);
  });
}

/** A header or query value: a constant, `{client_id}` or `{context.<key>}`. */
function fillValue(template: string, scope: OAuthRequestScope): string {
  const value = oauthValueTemplate(template);
  if (!value) throw oauthDeclarationErrors.template_invalid("Unresolved OAuth header or query parameter", { key: "common.error.invalid" });
  if (value.kind === "client_id") return scope.clientId;
  return value.kind === "context" ? scope.context[value.key] ?? "" : value.value;
}

/** A filled-in address checked again (S-09, S-10): `https://`, a public name, no credentials, port or fragment. */
function checkedUrl(address: string): URL {
  let url: URL | undefined;
  try { url = new URL(address); } catch { url = undefined; }
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash || !oauthPublicHostName(url.hostname)) {
    throw oauthDeclarationErrors.target_refused("Expanded OAuth URL is not a valid HTTPS target", { key: "common.error.forbidden" });
  }
  return url;
}

// ---------------------------------------------------------------------------
// connector-oauth-send.ts
// ---------------------------------------------------------------------------

// How the OAuth flow's requests leave the Host (W5-11 §2.2「请求都走一条路」): token, refresh, identity and context requests all go
// through `sendPublicHttps`, so the address is pinned once resolved, never a private one, and the call's checks run
// again after the name resolves and right before the connection opens (S-10). The flow reads the answer the way it reads a `fetch`
// answer, so the sender takes that shape. A redirect comes back as it is and is never followed (`redirect: 'manual'`): token, refresh
// and identity endpoints do not redirect (RFC 6749, RFC 8414), and following a 307 would carry the client secret in the body to the next address.

/** The checks a request runs once its address is known: the authorization still pending, the method still declared, the call current. */
export interface OAuthSendChecks {
  beforeEffect?(): Promise<void>;
  current(): void;
}

/** Only for tests: how names resolve and which local server stands in for the site. */
export interface OAuthNetwork {
  readonly lookup?: PublicLookup;
  allowAddress?(address: string): boolean;
  readonly testServer?: PublicHttpsTestServer;
}

const NO_BODY = new Set([101, 204, 205, 304]);

/** A `fetch` for the OAuth flow, each request sent by `sendPublicHttps` with these checks. Only a string body is sent. */
export function publicOAuthFetch(checks: OAuthSendChecks, network: OAuthNetwork = {}): typeof fetch {
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (init.body !== undefined && init.body !== null && typeof init.body !== "string") throw connectorErrors["connector.connection.invalid"]("OAuth request body must be text", { key: "common.error.invalid" });
    const response = await sendPublicHttps({
      url, method: init.method ?? "GET", headers: Object.fromEntries(new Headers(init.headers).entries()),
      ...(typeof init.body === "string" ? { body: init.body } : {}),
      signal: init.signal ?? AbortSignal.any([]),
      ...(checks.beforeEffect ? { beforeEffect: () => checks.beforeEffect!() } : {}),
      current: () => checks.current(),
      redirect: "manual",
      ...(network.lookup ? { lookup: network.lookup } : {}),
      ...(network.allowAddress ? { allowAddress: (address: string) => network.allowAddress!(address) } : {}),
      ...(network.testServer ? { testServer: network.testServer } : {}),
      failure: reason => new Error(`OAuth transport failed: ${reason}`),
    });
    const contentType = response.headers["content-type"];
    return new Response(NO_BODY.has(response.status) ? null : response.body, {
      status: response.status, headers: typeof contentType === "string" ? { "content-type": contentType } : {},
    });
  };
}

// ---------------------------------------------------------------------------
// connector-oauth-return.ts
// ---------------------------------------------------------------------------

/** A named service or account stays selected even if another mailbox connects. */
export function selectedMailbox(home: string, source?: ContextJourney["sources"][number]) {
  const boxes = syncIntegrationRegistry(home)?.mailboxes() ?? [];
  if (source?.service_id) return boxes.find(box => box.service_id === source.service_id);
  const matches = withConnectorConnections(home, store => boxes.filter(box => store.list(box.service_id).some(row =>
    source?.connection_id ? row.connection_id === source.connection_id : store.state(row) === "connected")), true) ?? [];
  return matches.length === 1 ? matches[0] : !source?.connection_id && boxes.length === 1 ? boxes[0] : undefined;
}

export function expiredMailOAuthMessage(home: string, journey: Pick<ContextJourney, "sources">): string {
  const mailSource = journey.sources.find(source => source.kind === "mail");
  const driver = selectedMailbox(home, mailSource);
  return driver ? readWorkbenchText("workbench.connectors.error.mail-expired", undefined, textArgs({ account: driver.account_title, title: driver.title }))
    : readWorkbenchText("workbench.connectors.error.mail-expired-default");
}

/**
 * Where an OAuth authorization returns the person to (W5-11 §2.4). The entry that starts it writes this into the pending record; the
 * plugin writes nothing of it. Without `onboarding` the person returns to the connection settings.
 */
export interface OAuthReturn {
  /** `first_run`: the journey was in the first run when the person left it, and that is where they come back. */
  readonly onboarding?: { readonly id: string; readonly first_run?: true };
}

const TTL_MS = 10 * 60_000;

/** A return the start request asks for: the onboarding journey it names must still be choosing sources. */
export function requestedOAuthReturn(home: string, body: { onboarding_id?: unknown; onboarding_first_run?: unknown }): OAuthReturn | undefined {
  if (typeof body.onboarding_id !== "string") return undefined;
  const onboarding = { id: contextJourneyId(body.onboarding_id), ...(body.onboarding_first_run === true ? { first_run: true as const } : {}) };
  withContextJourneys(home, store => { if (store.get(onboarding.id).phase !== "selecting") throw new ActionError("actions.conflict", "Onboarding is no longer selecting sources", { text_key: "workbench.connectors.error.restart-source" }); });
  return { onboarding };
}

/** The authorization is under way: the journey waits for this state, and a newer start takes its place. */
export function beginOAuthReturn(home: string, back: OAuthReturn | undefined, state: string): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    journey.oauth_status = "pending"; journey.oauth_state = state; journey.oauth_expires_at = Date.now() + TTL_MS; journey.error = null;
    journey.oauth_first_run = onboarding.first_run;
    store.save(journey);
  });
}

/** The callback's check before any request: this is still the authorization the journey waits for. */
export function assertOAuthReturnPending(home: string, back: OAuthReturn | undefined, state: string): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    if (journey.phase !== "selecting" || journey.oauth_status !== "pending" || (journey.oauth_state && journey.oauth_state !== state)) {
      throw new ActionError("actions.conflict", "Onboarding authorization is no longer pending", { text_key: "workbench.connectors.error.authorization-ended" });
    }
  });
}

/** The authorization ended; the journey changes only while it still waits for this state. */
export function finishOAuthReturn(home: string, back: OAuthReturn | undefined, state: string, outcome: { connected: string; service?: string } | { ended: "cancelled" | "failed" }): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    if ((journey.oauth_state && journey.oauth_state !== state) || journey.oauth_status !== "pending") return;
    if ("connected" in outcome) {
      if (journey.phase !== "selecting") return;
      const mail = journey.sources.find(source =>
        source.kind === "mail" && (!outcome.service || !source.service_id || source.service_id === outcome.service));
      if (mail) {
        mail.connection_id = outcome.connected;
        if (outcome.service && !mail.service_id) mail.service_id = outcome.service;
      }
      journey.oauth_status = "connected";
    } else {
      journey.auto_start = false;
      journey.oauth_status = outcome.ended;
    }
    store.save(journey);
  });
}

/**
 * A callback whose record is gone, because it waited longer than the record lives: the journey that was waiting for that state (and is
 * itself past its time) ends as failed, and the person returns to it. A state that is unknown or already used ends nothing.
 */
export function expiredOAuthReturn(home: string, state: string): OAuthReturn | undefined {
  return withContextJourneys(home, store => {
    const journey = store.waitingForOAuth(state);
    if (!journey || (journey.oauth_expires_at ?? 0) > Date.now()) return undefined;
    journey.auto_start = false;
    journey.oauth_status = "failed";
    journey.error = expiredMailOAuthMessage(home, journey);
    store.save(journey);
    return { onboarding: { id: journey.id, ...(journey.oauth_first_run ? { first_run: true } : {}) } };
  });
}

/** The onboarding page the person returns to, `undefined` when the authorization came from the connection settings. */
export function oauthReturnLocation(back: OAuthReturn | undefined, ended: "connected" | "cancelled" | "failed"): string | undefined {
  const onboarding = back?.onboarding;
  return onboarding ? `/onboarding?${onboarding.first_run ? "" : "mode=new-project&"}journey=${onboarding.id}&oauth=${ended}` : undefined;
}

// ---------------------------------------------------------------------------
// connector-product-auth.ts
// ---------------------------------------------------------------------------

/**
 * Deployment configuration only. Never serialize this object into a settings response. `settingKeys` are the settings the declared
 * method has; each is read from `<PREFIX>_<KEY>`.
 */
export function connectorProductAuth(service: string, protocol: "oauth" | "mcp", settingKeys: readonly string[] = []) {
  if (!/^[a-z][a-z0-9-]*$/u.test(service)) return undefined;
  const prefix = `CONNECTOR_${service.replaceAll("-", "_").toUpperCase()}_${protocol.toUpperCase()}`;
  const clientId = readProductEnv(`${prefix}_CLIENT_ID`)?.trim();
  if (!clientId) return undefined;
  const clientSecret = readProductEnv(`${prefix}_CLIENT_SECRET`)?.trim();
  const settings: Record<string, string> = {};
  for (const key of settingKeys) {
    const value = readProductEnv(`${prefix}_${key.toUpperCase()}`)?.trim();
    if (value) settings[key] = value;
  }
  return { clientId, clientSecret, settings };
}

/** Whether the product's own client can sign in to the service as its method is declared: a broker, or a client the declaration accepts. */
export function productApiLoginReady(service: string, method: PluginOAuthMethodDeclaration): boolean {
  if (connectorBrokerOrigin(service)) return true;
  const config = connectorProductAuth(service, "oauth", (method.settings ?? []).map(setting => setting.key));
  if (!config) return false;
  try {
    return !oauthSecretRequired(method, resolveOAuthSettings(builtinIntegrationDeclarations().requestService(service), method, config.settings)) || Boolean(config.clientSecret);
  } catch { return false; }
}

/** Whether the product's own client can start a device authorization for the service: it needs the client's id alone, and no broker takes part. */
export function productDeviceLoginReady(service: string): boolean {
  return Boolean(connectorProductAuth(service, "oauth")?.clientId);
}

/** Explicit deployment allowlist; do not advertise an unconfigured cloud app. The caller has the service's declared `oauth` method. */
export function connectorBrokerOrigin(service: string): string | undefined {
  const profile = activeReleaseProfile().connectors;
  const services = readProductEnv("CONNECTOR_BROKER_SERVICES")?.split(",").map(name => name.trim()) ?? Object.keys(profile.applicationRefs);
  if (!services.includes(service)) return undefined;
  try {
    const url = new URL(readProductEnv("CONNECTOR_BROKER_ORIGIN") ?? profile.brokerOrigin ?? "");
    if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url.origin;
  } catch { /* Not deployed/configured yet. */ }
  return undefined;
}

// ---------------------------------------------------------------------------
// connector-shared-refresh.ts
// ---------------------------------------------------------------------------

// One refresh of a connection's tokens at a time, shared by the calls waiting on it (W5-11 §2.6, RAC-1085). It belongs to its
// participants, never to the call that started it: a participant whose call ends only takes itself out. Before the request is sent at
// least one participant must still be current, or it is not sent. Once sent it is not aborted because the participants left, only its
// own time limit ends it: a service that rotates its refresh token (Microsoft, Atlassian, X…) may already have retired the old one.
// What the answer may then write is `outcome`'s to say, asked after `settle` and the caller's own last `await`, right before it writes:
// a participant that passed its check may lose its authority while another's check is awaited, or while the caller awaits its own.

/**
 * What the answer of a sent refresh may write: `deliver`, everything as usual, while at least one participant is still current; `write_back`,
 * only the rotated credentials of the connection, every participant having left by cancellation (the user's decision of 2026-10-27,
 * "只存新令牌"); `discard`, nothing, no participant current and at least one having left because its call lost its authority
 * (`cancelledBy` says which is which; a cancellation and a lost authority together are `discard`).
 */
export type SharedRefreshOutcome = "deliver" | "write_back" | "discard";

export interface SharedRefreshRun {
  /** The checks of the refresh's own request, before it is sent: one participant still current. It never aborts the sent request. */
  readonly control: ConnectorCallControl;
  /**
   * After the answer: each remaining participant's `beforeEffect`, one after another, leaving the ones that no longer pass. It says
   * nothing of what may be written: a participant that passed may lose its authority while a later one's check is out, and a withdrawal
   * already queued runs before the caller resumes, so the caller asks `outcome` after its own last `await` (S-95, #1479 统筹裁定 T-063).
   */
  settle(): Promise<void>;
  /**
   * What may be written now: every remaining participant's `current`, synchronously. The caller asks it after its own last `await` and
   * writes in the same synchronous run, so no participant can lose its authority between this answer and the write (S-95).
   */
  outcome(): SharedRefreshOutcome;
}

export interface SharedRefresh<T> {
  /** The first participant's answer: the refresh's result once its own call passes its checks again. */
  readonly first: Promise<T>;
  /**
   * Whether it still takes participants. Once `outcome` has said `discard` its answer is dropped for everyone in it, so a call arriving
   * after that waits for a refresh of its own instead of being answered "authority lost" (second review of #1479).
   */
  readonly open: boolean;
  /** One more participant, answered the same way. Only while `open`. */
  join(control: ConnectorCallControl): Promise<T>;
  /** Settles when the refresh itself has ended, whatever the participants did. */
  readonly done: Promise<void>;
}


/**
 * Whether a call that ended was cancelled: aborted for `cancelled` or `timeout` (the action gateway when its caller goes, a time limit),
 * or with an `AbortError` or `TimeoutError`. The platform also withdraws a call by aborting it (a plugin instance stopped, an authority
 * the call's monitor saw lost, a connection changed under it), so any other reason, and a failed check with no abort, is a withdrawal
 * (second review of #1479).
 */
function cancelledBy(signal: AbortSignal): boolean {
  if (!signal.aborted) return false;
  const reason: unknown = signal.reason;
  if (reason instanceof DOMException) return reason.name === "AbortError" || reason.name === "TimeoutError";
  const kind = actionErrorKind(reason);
  return kind === "cancelled" || kind === "timeout";
}

/** Starts `run` with `first` as its first participant; `first` must still be current. */
export function startSharedRefresh<T>(first: ConnectorCallControl, run: (refresh: SharedRefreshRun) => Promise<T>): SharedRefresh<T> {
  type Participant = { control: ConnectorCallControl; leave: (withdrawn: boolean) => void };
  const participants = new Set<Participant>();
  let withdrawn = false, discarded = false;
  // A participant is still current when its call is not aborted and still has its authority; one that is not leaves, as a withdrawal
  // unless it was cancelled.
  const ended = (participant: Participant): false => { participant.leave(!cancelledBy(participant.control.signal)); return false; };
  const live = (participant: Participant): boolean => {
    if (participant.control.signal.aborted) return ended(participant);
    try { participant.control.current(); return true; } catch { return ended(participant); }
  };
  const checked = async (participant: Participant): Promise<boolean> => {
    try { await participant.control.beforeEffect(); } catch { return ended(participant); }
    return live(participant);
  };
  const control: ConnectorCallControl = {
    signal: new AbortController().signal,
    async beforeEffect() {
      for (const participant of [...participants]) if (await checked(participant)) return;
      throw new ActionError("actions.cancelled", "No caller is waiting for this refresh", { text_key: "common.error.cancelled" });
    },
    current() {
      for (const participant of [...participants]) if (live(participant)) return;
      throw new ActionError("actions.cancelled", "No caller is waiting for this refresh", { text_key: "common.error.cancelled" });
    },
  };
  // Every participant still in is asked again, each check leaving the ones that no longer pass; then whoever is left decides.
  const outcome = (): SharedRefreshOutcome => {
    let delivered = false;
    for (const participant of [...participants]) if (live(participant)) delivered = true;
    if (!delivered && withdrawn) discarded = true;
    return delivered ? "deliver" : withdrawn ? "discard" : "write_back";
  };
  // A participant that passed its `beforeEffect` may lose its authority while the next one's is awaited: none of these answers counts
  // until `outcome` asks them all again, in the caller's write's own synchronous run.
  const settle = async (): Promise<void> => {
    for (const participant of [...participants]) await checked(participant);
  };
  // A participant leaves when its call is aborted; it is answered once the refresh ends, and then by its own checks first.
  const enter = (call: ConnectorCallControl): Participant => {
    call.signal.throwIfAborted(); call.current();
    const participant: Participant = { control: call, leave: byWithdrawal => {
      if (!participants.delete(participant)) return;
      call.signal.removeEventListener("abort", aborted);
      if (byWithdrawal) withdrawn = true;
    } };
    const aborted = () => participant.leave(!cancelledBy(call.signal));
    participants.add(participant);
    call.signal.addEventListener("abort", aborted, { once: true });
    return participant;
  };
  const answered = async (participant: Participant, result: Promise<T>): Promise<T> => {
    const call = participant.control;
    try {
      const value = await result;
      await call.beforeEffect(); call.current(); call.signal.throwIfAborted();
      return value;
    } catch (error) {
      await call.beforeEffect(); call.current(); call.signal.throwIfAborted();
      throw error;
    } finally { participant.leave(false); }
  };
  // The first participant is in before the run starts, so the run's first check already has it.
  const opening = enter(first);
  const result = run({ control, settle, outcome });
  const answer = answered(opening, result);
  // The first caller may leave before it awaits its answer; the refresh's own failure is its participants' to see.
  answer.catch(() => {});
  return { first: answer, get open() { return !discarded; }, join: async call => answered(enter(call), result), done: result.then(() => undefined, () => undefined) };
}

// ---------------------------------------------------------------------------
// connector-api-oauth.ts
// ---------------------------------------------------------------------------

export interface OAuthConfiguration extends ConnectorProtocolConfiguration {
  protocol: "oauth";
  /** The grant the connection was authorized with, the method it is judged against ever after; the authorization code when left out. */
  grant?: OAuthGrant;
  requestedScopes?: string[];
  callback?: OAuthCallback;
  sessionId: string;
  displayName: string;
  clientId: string;
  redirectUri: string;
  settings: Record<string, string>;
  context: Record<string, string>;
  previousRevision?: string;
  /** Where the person returns to once the authorization ends; never saved with the connection. */
  returnTo?: OAuthReturn;
  brokerOrigin?: string;
  clientSource?: "product" | "custom";
  /**
   * Who declared the method when the authorization started, and what it declared (W5-11 §3.2). Checked again on callback before commit
   * (`assertStillDeclared`); never saved with the connection.
   */
  plugin?: Pick<OAuthServiceOwner, "plugin_id" | "install_id" | "installation_generation">;
  fingerprint?: string;
  /** RFC 9207: the callback must name this issuer when the declaration gives one. */
  issuer?: string;
  /** A refresh may only use the method confirmed with this account. */
  binding?: { plugin_id: string; endpoint: string };
}
/** Refusals of an OAuth connection's use. */
export const oauthConnectionErrors = defineErrorCodes("connector.oauth", { method_unavailable: "unavailable" });
/** Who declares a service's OAuth method now: the Home's integration registry unless a test brings its own. */
export type OAuthOwners = (serviceId: string, grant?: OAuthGrant) => Promise<OAuthServiceOwner | undefined>;
export const registryOwners = (home: string): OAuthOwners => async (serviceId, grant) => (await homeIntegrationRegistry(home)).oauthOwner(serviceId, grant);
/** The method as declared now: the Manifest's `oauth` method, all of it data (W5-11 slice 4). */
export function methodFingerprint(owner: OAuthServiceOwner): string {
  return createHash("sha256").update(JSON.stringify([owner.method, owner.requestService, owner.accountOrigins])).digest("hex");
}
/** The service's `oauth` method as the enabled plugin declares it now; a service with none has no OAuth connection. */
export function declaredMethod(owner: OAuthServiceOwner | undefined, serviceId: string): PluginOAuthMethodDeclaration {
  if (!owner?.method || !isDeclaredOAuth(owner.method)) throw new ApiOAuthError("No enabled provider for this OAuth method", { key: "workbench.connectors.error.oauth-unavailable" }, serviceId);
  return owner.method;
}
/** Deployment credentials may be used only with the exact OAuth declaration they were provisioned for. */
function productOAuth(serviceId: string, method: PluginOAuthMethodDeclaration): boolean {
  const service = builtinIntegrationDeclarations().connectionService(serviceId);
  return Boolean(service?.declaration.auth.methods.some(entry => isDeepStrictEqual(entry, method)));
}

function boundMethod(config: OAuthConfiguration, owner: OAuthServiceOwner | undefined): PluginOAuthMethodDeclaration {
  if (!owner?.method || !isDeclaredOAuth(owner.method)) {
    throw oauthConnectionErrors.method_unavailable("No enabled provider for this OAuth method", { key: "workbench.connectors.error.oauth-unavailable" });
  }
  if ((config.clientSource === "product" || config.brokerOrigin) && !productOAuth(config.serviceId, owner.method))
    throw new ApiOAuthError("Product OAuth configuration changed", { key: "workbench.connectors.error.app-changed" }, config.serviceId, true);
  const binding = config.binding;
  if (!binding || binding.plugin_id !== owner.plugin_id || binding.endpoint !== oauthEndpointFingerprint(owner.method)) {
    throw new ApiOAuthError("OAuth method changed", { key: "workbench.connectors.error.oauth-changed" }, config.serviceId, true);
  }
  return owner.method;
}
/** The interpreter's answer, its refusal said to the person as the flow's own error. */
export function declared<T>(run: () => T, serviceId?: string): T {
  try { return run(); } catch (error) {
    if (error instanceof ApiOAuthError) throw error;
    const failure = new ApiOAuthError("Cannot resolve OAuth declaration", error instanceof ActionError && error.text_key
      ? { key: error.text_key, args: error.text_args } : { key: "common.error.invalid" }, serviceId);
    if (error instanceof ActionError) failure.cause = error;
    throw failure;
  }
}
export function settingsOf(serviceId: string, method: PluginOAuthMethodDeclaration, raw: Record<string, string>, owner: OAuthServiceOwner | undefined): OAuthResolvedSettings {
  return declared(() => resolveOAuthSettings(owner?.requestService, method, raw, owner?.word), serviceId);
}
type OAuthSource = Pick<OAuthConfiguration, "serviceId" | "grant" | "plugin" | "fingerprint">;

/** The callback's rules 6 and 7 (W5-11 §3.3): the Home still holds this declaration and its method is unchanged. */
function assertOAuthSource(config: OAuthSource, owner: OAuthServiceOwner | undefined): void {
  if (!owner || !config.plugin || owner.plugin_id !== config.plugin.plugin_id || owner.install_id !== config.plugin.install_id ||
    owner.installation_generation !== config.plugin.installation_generation) {
    throw new ApiOAuthError("OAuth provider changed during authorization", { key: "workbench.connectors.error.oauth-owner" });
  }
  if (methodFingerprint(owner) !== config.fingerprint) throw new ApiOAuthError("OAuth method changed", { key: "workbench.connectors.error.oauth-changed" });
}
export async function assertStillDeclared(config: OAuthSource, owners: OAuthOwners): Promise<void> {
  assertOAuthSource(config, await owners(config.serviceId, config.grant));
}
function assertOAuthCurrent(home: string, config: OAuthSource): void {
  assertOAuthSource(config, syncIntegrationRegistry(home)?.oauthOwner(config.serviceId, config.grant));
}
function pendingOAuthChecks(home: string, state: string, config: OAuthSource, owners: OAuthOwners): OAuthSendChecks {
  return { beforeEffect: () => assertStillDeclared(config, owners), current: () => {
    assertConnectorAuthorizationPending(home, state);
    assertOAuthCurrent(home, config);
  } };
}
export class ApiOAuthError extends ActionError {
  declare readonly text_key: string;
  /** `refused`: the token endpoint said no (`tokenEndpointRefused`), not a network failure or a 5xx. `status`: the service's HTTP answer. */
  constructor(message: string, text: ActionErrorText, readonly serviceId?: string, readonly refused = false, readonly status?: number) {
    super("connector.connection.invalid", message, { kind: "invalid", text_key: text.key, text_args: text.args });
  }
  /** Set once the callback's record is known: where the person returns to, for the page that answers the callback. */
  returnTo?: OAuthReturn;
}
export type ApiOAuthJson = Record<string, unknown>;
export function object(value: unknown): ApiOAuthJson { return value && typeof value === "object" && !Array.isArray(value) ? value as ApiOAuthJson : {}; }
export function text(value: unknown): string { return typeof value === "string" ? value : ""; }
export function localOrigin(raw: string): string {
  const url = new URL(raw);
  if (!isLoopbackHttpOrigin(url)) throw new ApiOAuthError("OAuth must start from a loopback origin", { key: "workbench.connectors.error.local-only" });
  return url.origin;
}
/** A JSON answer the service did not refuse: a 2xx whose object, if it is one, carries no `error`, `ok: false` or non-zero `code`. */
export async function answer(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<{ body: unknown }> {
  const response = await fetchImpl(url, { ...init, redirect: "error" });
  let body: unknown;
  try { body = await response.json(); } catch { body = undefined; }
  const json = object(body);
  if (!response.ok || body === undefined || json.error || json.ok === false || (typeof json.code === "number" && json.code !== 0)) {
    throw new ApiOAuthError(`OAuth service refused the request (HTTP ${response.status})`, { key: "workbench.connectors.error.oauth-refused" }, undefined, tokenEndpointRefused(response.status, json.error), response.status);
  }
  return { body };
}
async function jsonRequest(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<ApiOAuthJson> {
  return object((await answer(fetchImpl, url, init)).body);
}
async function described(fetchImpl: typeof fetch, request: OAuthRequestDescription): Promise<unknown> {
  return (await answer(fetchImpl, request.url, { method: request.method, headers: request.headers, ...(request.body === undefined ? {} : { body: request.body }) })).body;
}
/** The flow's own sender unless a test brings one: `sendPublicHttps` with the checks of this step. */
export function sender(fetchImpl: typeof fetch | undefined, checks: OAuthSendChecks, network?: OAuthNetwork): typeof fetch {
  return fetchImpl ?? publicOAuthFetch(checks, network);
}

/** All requests in this step belong to the authorization receipt, including the response body and any account lookups. */
function withAuthorizationSender<T>(home: string, id: string, fetchImpl: typeof fetch | undefined, checks: OAuthSendChecks,
  run: (send: typeof fetch) => Promise<T>): Promise<T> {
  const send = sender(fetchImpl, checks);
  return withConnectorRequest(home, id, undefined, signal => run((url, init) => {
    signal.throwIfAborted();
    checks.current();
    return send(url, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
  }));
}
const queues = new Map<string, Promise<unknown>>();
export async function serialized<T>(home: string, id: string, run: () => Promise<T>): Promise<T> {
  const key = `${resolve(home)}:${id}`;
  const previous = queues.get(key) ?? Promise.resolve();
  // Only the order is chained: the previous refresh's failure was already answered to its own caller.
  const next = previous.catch(() => {}).then(run);
  queues.set(key, next);
  try { return await next; } finally { if (queues.get(key) === next) queues.delete(key); }
}
function configured(home: string, id: string): OAuthConfiguration {
  const connection = withConnectorConnections(home, store => {
    const row = store.require(id);
    if (store.addressChange(row)) throw new ApiOAuthError("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" }, row.service_id, true);
    return row;
  }, "required");
  if (!connection.enabled || connection.disconnected_at) throw new ApiOAuthError("OAuth connection disconnected", { key: "workbench.connectors.error.disconnected" });
  const config = withConnectorProtocols(home, store => store.get<OAuthConfiguration>(id), true);
  if (!config || config.protocol !== "oauth" || config.serviceId !== connection.service_id) throw new ApiOAuthError("Missing or mismatched OAuth configuration", { key: "workbench.connectors.error.reconnect" });
  return config;
}
export function apiOAuthContext(home: string, id: string): Record<string, string> | undefined {
  const config = withConnectorProtocols(home, store => store.get<OAuthConfiguration>(id), true);
  return config?.protocol === "oauth" ? { ...config.context, auth_method: "oauth" } : undefined;
}
function oauthForReauthorization(home: string, connectionId: string, serviceId: string) {
  return withConnectorConnections(home, (store, readProtocol) => {
    const row = store.require(connectionId, serviceId);
    if (row.auth_method !== "oauth") throw new ApiOAuthError("Expected an OAuth connection", { key: "workbench.connectors.error.original-method" });
    if (store.addressChange(row)) throw new ApiOAuthError("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" });
    const config = readProtocol<OAuthConfiguration>(connectionId);
    if (config && (config.protocol !== "oauth" || config.serviceId !== serviceId)) throw new ApiOAuthError("Missing or mismatched OAuth configuration", { key: "workbench.connectors.error.reconnect" }, serviceId);
    return { revision: row.updated_at, displayName: row.display_name, config };
  }, "required");
}
export async function startApiOAuth(home: string, input: {
  serviceId: string; displayName: string; clientId: string; clientSecret?: string; settings?: Record<string, string>;
  origin: string; redirectUri?: string; connectionId?: string; setupId?: string; returnTo?: OAuthReturn; additionalScopes?: string[];
}, fetchImpl?: typeof fetch, owners: OAuthOwners = registryOwners(home)) {
  const origin = localOrigin(input.origin);
  checkConnectorSetupSubmission(home, input.setupId, { service_id: input.serviceId, method: "oauth", connection_id: input.connectionId });
  const owner = await owners(input.serviceId);
  const method = declaredMethod(owner, input.serviceId);
  assertConnectorCredentialVault(home);
  const settingKeys = (method.settings ?? []).map(setting => setting.key);
  let brokerOrigin: string | undefined;
  let clientSource: "product" | "custom" = "custom";
  // Reauthorization keeps this account's app settings on the host. Never send a
  // saved client secret back to the browser or borrow another account's client.
  const connectionId = input.connectionId || randomUUID();
  const existing = input.connectionId ? oauthForReauthorization(home, input.connectionId, input.serviceId) : undefined;
  const previous = existing?.config;
  const requestedScopes = scopeRequest(owner!, previous, input.additionalScopes);
  if (input.additionalScopes && (input.clientId.trim() || input.clientSecret || input.setupId)) throw new ApiOAuthError("Scope upgrade requires the original client", { key: "workbench.connectors.error.scope-app" });
  if (previous) {
    boundMethod(previous, owner);
    if (!input.clientId.trim()) {
      const secret = object(JSON.parse(connectorProtocolSecrets(home, connectionId).get("client") || "{}"));
      input = { ...input, clientId: previous.clientId, clientSecret: text(secret.clientSecret),
        settings: previous.settings, redirectUri: input.redirectUri || (previous.redirectUri.startsWith("https:") ? previous.redirectUri : undefined) };
      brokerOrigin = previous.brokerOrigin;
      clientSource = previous.clientSource ?? "custom";
      if (!brokerOrigin && !input.clientSecret && clientSource === "product") {
        const product = connectorProductAuth(input.serviceId, "oauth", settingKeys);
        if (!product || product.clientId !== previous.clientId || JSON.stringify(product.settings ?? {}) !== JSON.stringify(previous.settings)) {
          throw new ApiOAuthError("Product OAuth configuration changed", { key: "workbench.connectors.error.app-changed" }, input.serviceId);
        }
        input = { ...input, clientSecret: product.clientSecret };
      }
      if (!brokerOrigin && !input.clientSecret && oauthSecretRequired(method, settingsOf(input.serviceId, method, previous.settings, owner))) {
        throw new ApiOAuthError("Custom client secret was removed on disconnect", { key: "workbench.connectors.error.app-removed" }, input.serviceId);
      }
    }
  }
  // A custom client never inherits a product secret. Reauthorization above has
  // priority, even when deployment configuration changes between sessions. A connection with no generic configuration (made before
  // its service joined the generic flow) chooses its client as a new one does, and ends at the callback's rule 8.
  if (productOAuth(input.serviceId, method) && !previous && !input.clientId.trim() && !input.clientSecret?.trim() && !input.redirectUri?.trim()) {
    brokerOrigin = connectorBrokerOrigin(input.serviceId);
    if (brokerOrigin) input = { ...input, clientId: "broker", settings: {} };
    const product = connectorProductAuth(input.serviceId, "oauth", settingKeys);
    if (!brokerOrigin && product) { input = { ...input, ...product }; clientSource = "product"; }
  }
  const settings = { ...input.settings };
  // A broker flow's settings are the broker's, checked once it answers.
  const resolved = brokerOrigin ? undefined : settingsOf(input.serviceId, method, settings, owner);
  if (!input.clientId.trim() || input.clientId.length > 512 || /[\r\n]/u.test(input.clientId)) throw new ApiOAuthError("Invalid OAuth client ID", { key: "workbench.connectors.error.client-id" });
  if (resolved && oauthSecretRequired(method, resolved) && !input.clientSecret?.trim()) throw new ApiOAuthError("Missing OAuth client secret", { key: "workbench.connectors.error.client-secret" });
  if (!input.displayName.trim()) throw new ApiOAuthError("Missing connection name", { key: "workbench.connectors.error.name-required" });
  // The service's registered alias is for a client the person registered; the broker's own callback sends the browser on to the generic one.
  const callback = brokerOrigin ? undefined : method.callback;
  const callbackOrigin = oauthCallbackOrigin(callback, origin);
  const registered = callbackOrigin + (callback?.path ?? OAUTH_CALLBACK);
  const redirectUri = input.redirectUri?.trim() || registered;
  if (redirectUri !== registered && !productOAuth(input.serviceId, method)) throw new ApiOAuthError("OAuth requires the registered local redirect", { key: "workbench.connectors.error.redirect-local" });
  const redirect = new URL(redirectUri);
  const local = redirectUri === `${origin}${OAUTH_CALLBACK}` || redirectUri.startsWith(callbackOrigin) && matchesCallback(callback, redirectUri.slice(callbackOrigin.length));
  if (redirect.username || redirect.password || redirect.hash || redirect.search || (redirect.protocol !== "https:" && !local)) throw new ApiOAuthError("Invalid OAuth redirect URI", { key: "workbench.connectors.error.redirect-invalid" });
  const sessionId = randomUUID();
  const configuration: OAuthConfiguration = { connectionId, serviceId: input.serviceId, protocol: "oauth", sessionId, requestedScopes,
    ...(callback ? { callback } : {}), clientSource, displayName: input.additionalScopes ? existing!.displayName : input.displayName.trim(), clientId: input.clientId.trim(), redirectUri, settings,
    context: { auth_method: "oauth", client_id: input.clientId.trim() }, previousRevision: existing?.revision, ...(input.returnTo ? { returnTo: input.returnTo } : {}), ...(brokerOrigin ? { brokerOrigin } : {}),
    plugin: { plugin_id: owner!.plugin_id, install_id: owner!.install_id, installation_generation: owner!.installation_generation },
    fingerprint: methodFingerprint(owner!), ...(method.issuer ? { issuer: method.issuer } : {}) };
  const secrets = connectorProtocolSecrets(home, sessionId);
  const verifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
  const state = withConnectorProtocols(home, store => store.begin(origin, configuration));
  try {
    secrets.put("client", JSON.stringify({ clientSecret: input.clientSecret?.trim() ?? "" }));
    secrets.put("verifier", verifier);
    const authorizationId = beginConnectorAuthorization(home, state, connectionId, input.serviceId, Date.now(), input.setupId, Boolean(input.connectionId));
    let href: string;
    if (brokerOrigin) {
      const result = await withAuthorizationSender(home, authorizationId, fetchImpl, { current: () => assertConnectorAuthorizationPending(home, state) }, send =>
        jsonRequest(send, `${brokerOrigin}/start`, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ service_id: input.serviceId, return_uri: redirectUri, state, code_challenge: codeChallenge, ...(requestedScopes.length ? { additional_scopes: requestedScopes } : {}) }) }));
      assertConnectorAuthorizationPending(home, state);
      const authorize = new URL(text(result.authorization_url));
      if (authorize.protocol !== "https:" || authorize.username || authorize.password || !text(result.client_id)) throw new ApiOAuthError("Invalid product OAuth client configuration", { key: "common.error.invalid" });
      configuration.clientId = text(result.client_id);
      configuration.context.client_id = configuration.clientId;
      configuration.settings = Object.fromEntries(Object.entries(object(result.settings)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      settingsOf(input.serviceId, method, configuration.settings, owner);
      withConnectorProtocols(home, store => store.update(state, configuration));
      href = authorize.href;
    } else {
      href = declared(() => oauthAuthorizationUrl(requestedMethod(method, requestedScopes), resolved!, { clientId: configuration.clientId, redirectUri, state, codeChallenge }), input.serviceId);
    }
    saveConnectorAuthorizationPresentation(home, authorizationId, { authorization_url: href });
    beginOAuthReturn(home, input.returnTo, state);
    return { authorization_id: authorizationId, connection_id: connectionId, authorization_url: href, redirect_uri: redirectUri, manual_callback: !brokerOrigin && !local };
  } catch (error) {
    finishConnectorAuthorization(home, state, "failed");
    withConnectorProtocols(home, store => store.discard(state)); secrets.clear();
    throw error;
  }
}
async function exchange(home: string, config: OAuthConfiguration, method: PluginOAuthMethodDeclaration, input: { code?: string; refreshToken?: string },
  fetchImpl: typeof fetch, owner: OAuthServiceOwner): Promise<ApiOAuthJson> {
  // A code is spent and a refresh token rotated by this request: the vault that keeps the answer is asked before it goes.
  assertSecretStoreWritable(home);
  if (config.brokerOrigin) {
    return jsonRequest(fetchImpl, `${config.brokerOrigin}/token`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ service_id: config.serviceId, ...(input.refreshToken ? { grant_type: "refresh_token", refresh_token: input.refreshToken }
        : { grant_type: "authorization_code", code: input.code, code_verifier: connectorProtocolSecrets(home, config.sessionId).get("verifier") }) }) });
  }
  const secrets = connectorProtocolSecrets(home, config.sessionId);
  const client = { clientId: config.clientId, clientSecret: text(object(JSON.parse(secrets.get("client") || "{}")).clientSecret), redirectUri: config.redirectUri };
  const request = declared(() => oauthTokenRequest(method, resolveOAuthSettings(owner.requestService, method, config.settings, owner.word),
    input.refreshToken ? { ...client, refreshToken: input.refreshToken } : { ...client, code: input.code!, verifier: secrets.get("verifier") || "" }), config.serviceId);
  return object(await described(fetchImpl, request));
}
/**
 * What an authorization reads after the token comes back (W5-11 §2.1.1): the token response's kept values, each context request, the
 * site the platform's request check needs, then the account from the identity request. All of it lands in the connection's context.
 */
async function authorizedAccount(config: OAuthConfiguration, method: PluginOAuthMethodDeclaration, tokens: ApiOAuthJson, token: string, fetchImpl: typeof fetch, owner: OAuthServiceOwner): Promise<string> {
  const settings = settingsOf(config.serviceId, method, config.settings, owner);
  Object.assign(config.context, declared(() => oauthKept(owner.requestService, method.keep, tokens), config.serviceId));
  const scope = { ...owner, serviceId: config.serviceId, method, accessToken: token, clientId: config.clientId, context: config.context, settings };
  for (const entry of method.context ?? []) {
    const response = await described(fetchImpl, declared(() => oauthAccountRequest(entry, scope), config.serviceId));
    config.context[entry.key] = declared(() => oauthContextValue(entry.pick, response, settings), config.serviceId);
  }
  Object.assign(config.context, declared(() => oauthAuthorizationContext(scope, method, settings, config.context), config.serviceId));
  const account = await identityOf(scope, fetchImpl);
  Object.assign(config.context, account.kept, { account_id: account.account_id });
  return account.label;
}
/** The account the identity request answers for, read from it and the connection's context; with no `url`, from the context alone. */
async function identityOf(scope: OAuthRequestScope, fetchImpl: typeof fetch): Promise<ReturnType<typeof oauthAccount>> {
  const identity = scope.method.identity;
  const response = identity.url === undefined ? undefined : await described(fetchImpl, declared(() => oauthAccountRequest(identity as OAuthTokenRequestDeclaration, scope), scope.serviceId));
  return declared(() => oauthAccount(scope.requestService, identity, { identity: response, context: scope.context }), scope.serviceId);
}
/**
 * The callback, judged in the order of W5-11 §3.3. The Host comes first (`localOrigin`), with the store untouched; then the record is
 * taken by its state, and from there every refusal ends it. Rules 1–7 refuse before any request,
 * rules 8 and 9 after the token request, and what those exchanged is never staged or committed. A refusal writes only what §3.4
 * allows: the taken record, the authorization's failed or cancelled status and the cleared stage.
 */
export async function completeApiOAuth(home: string, input: { origin: string; state?: string; code?: string; returnedUrl?: string; error?: string; iss?: string; callback?: string },
  fetchImpl?: typeof fetch, owners: OAuthOwners = registryOwners(home)) {
  const origin = localOrigin(input.origin);
  const returned = input.returnedUrl ? new URL(input.returnedUrl) : null;
  const state = returned?.searchParams.get("state") || input.state || "";
  const error = input.error || returned?.searchParams.get("error") || undefined;
  const ended = (config: OAuthConfiguration) => {
    const how = error === "access_denied" ? "cancelled" : "failed";
    finishConnectorAuthorization(home, state, how);
    finishOAuthReturn(home, config.returnTo, state, { ended: how });
  };
  // Rule 1: a state that is malformed, unknown, used or expired; an expired record is taken all the same. A used state ends nothing:
  // the callback that took it may still be exchanging its code.
  let session: ConnectorAuthorizationSession<OAuthConfiguration>;
  try { session = withConnectorProtocols(home, store => store.take<OAuthConfiguration>(state, Date.now(), "oauth")); } catch (refused) {
    const failure = new ApiOAuthError("Cannot consume OAuth session", refused instanceof ActionError && refused.text_key
      ? { key: refused.text_key, args: refused.text_args } : { key: "workbench.connectors.error.state-invalid" });
    failure.returnTo = expiredOAuthReturn(home, state);
    throw failure;
  }
  const config = session.configuration;
  const staged = config.protocol === "oauth" ? connectorProtocolSecrets(home, config.sessionId) : null;
  try {
    if (config.protocol !== "oauth") throw new ApiOAuthError("OAuth callback protocol mismatch", { key: "workbench.connectors.error.authorization-method" });
    // Rule 2: the local origin the authorization started from, or the host its service's registered address names on the same port (Notion's
    // `localhost`). A service whose alias names no host has only the first; what came back to the host is then judged by rule 3.
    if (session.origin !== origin && oauthCallbackOrigin(config.callback, session.origin) !== origin) throw new ApiOAuthError("OAuth callback origin differs from start", { key: "workbench.connectors.error.redirect-origin" });
    // Rule 3: the address the service came back to is the one registered for this authorization.
    const callback = returned ? `${returned.origin}${returned.pathname}` : input.callback ?? (oauthCallbackOrigin(config.callback, origin) + (config.callback?.path ?? OAUTH_CALLBACK));
    if (callback !== config.redirectUri || returned?.username || returned?.password || returned?.hash) throw new ApiOAuthError("OAuth redirect URI mismatch", { key: "workbench.connectors.error.redirect-mismatch" });
    // Rule 4: the service said no, or gave no code. The onboarding journey, if the authorization came from one, must still wait for it.
    assertOAuthReturnPending(home, config.returnTo, state);
    if (error) throw new ApiOAuthError("OAuth authorization cancelled or refused", { key: "workbench.connectors.error.authorization-denied" });
    const code = returned?.searchParams.get("code") || input.code;
    if (!code || code.length > (config.brokerOrigin ? 16000 : 4096)) throw new ApiOAuthError("Missing or invalid authorization code", { key: "workbench.connectors.error.code-missing" });
    // Rule 5 (RFC 9207): a declared issuer must come back named.
    if (config.issuer && (returned?.searchParams.get("iss") ?? input.iss) !== config.issuer) throw new ApiOAuthError("OAuth issuer mismatch", { key: "workbench.connectors.error.issuer-mismatch" });
    // Rules 6 and 7: the declaring plugin and its method, as they were when the authorization started. Judged again once the
    // connection's queue lets this callback go: another callback or a refresh may have held it meanwhile.
    await assertStillDeclared(config, owners);
    return await serialized(home, config.connectionId, async () => {
      await assertStillDeclared(config, owners);
      const owner = await owners(config.serviceId, config.grant), method = declaredMethod(owner, config.serviceId);
      const id = assertConnectorAuthorizationPending(home, state);
      return withAuthorizationSender(home, id, fetchImpl, pendingOAuthChecks(home, state, config, owners), async send => {
        const tokens = await exchange(home, config, method, { code }, send, owner!);
        return commitApiOAuth(home, state, config, method, tokens, send, owners, staged!, owner!);
      });
    });
  } catch (refused) {
    const failure = refused instanceof ApiOAuthError
      ? new ApiOAuthError("OAuth callback refused", { key: refused.text_key, args: refused.text_args }, config.serviceId)
      : connectorAuthorizationPending(home, state)
        ? new ApiOAuthError("OAuth callback failed", { key: "workbench.connectors.error.authorization-incomplete" }, config.serviceId)
        : new ApiOAuthError("OAuth callback superseded", { key: "workbench.connectors.error.authorization-ended" }, config.serviceId);
    ended(config);
    if (refused instanceof ApiOAuthError) failure.cause = refused;
    failure.returnTo = config.returnTo;
    throw failure;
  } finally {
    withConnectorProtocols(home, store => store.discard(state));
  }
}
/**
 * What follows the service's answer with its tokens, for the callback and for a device authorization alike (W5-11 §3.3 rules 8 and 9 and
 * the commit): the account is read, the declaration and the authorization are judged once more, a reauthorization must land on the
 * revision and the account it started from, and only then is the connection committed. A refusal writes nothing of the tokens.
 */
export async function commitApiOAuth(home: string, state: string, config: OAuthConfiguration, method: PluginOAuthMethodDeclaration, tokens: ApiOAuthJson,
  send: typeof fetch, owners: OAuthOwners, staged: ReturnType<typeof connectorProtocolSecrets>, owner: OAuthServiceOwner) {
  const token = text(tokens.access_token);
  if (!token) throw new ApiOAuthError("OAuth response has no access token", { key: "workbench.connectors.error.auth-permissions" });
  const label = await authorizedAccount(config, method, tokens, token, send, owner);
  const clientSecret = text(object(JSON.parse(staged.get("client") || "{}")).clientSecret);
  const credentialsToHide = [token, text(tokens.refresh_token), clientSecret].filter(Boolean);
  const declaredScopes = new Set([...scopeNames(method.scopes.join(" ")), ...owner.additionalScopes ?? []]);
  const grantedScopes = scopeNames(text(tokens.scope)).filter(scope => declaredScopes.has(scope));
  if (grantedScopes.some(scope => credentialsToHide.some(secret => scope.includes(secret))) ||
      config.requestedScopes?.some(scope => !owner.additionalScopes?.includes(scope) || !grantedScopes.includes(scope)))
    throw new ApiOAuthError("OAuth service did not confirm required scopes", { key: "workbench.connectors.error.scope-missing" }, config.serviceId);
  if ([label, ...Object.values(config.context)].some(value => credentialsToHide.some(secret => value.includes(secret)))) {
    throw new ApiOAuthError("OAuth account data contained credentials", { key: "workbench.connectors.error.profile-unsafe" }, config.serviceId);
  }
  // Rule 9: cancelled or revoked while waiting, or rules 6 and 7 no longer hold.
  await assertStillDeclared(config, owners);
  assertOAuthCurrent(home, config);
  assertConnectorAuthorizationPending(home, state);
  // Rule 8: a reauthorization lands on the revision and the account it started from.
  if (config.previousRevision) {
    const { revision, config: earlier } = oauthForReauthorization(home, config.connectionId, config.serviceId);
    if (revision !== config.previousRevision) throw new ApiOAuthError("Connection changed during authorization", { key: "workbench.connectors.error.authorization-changed" });
    if (config.requestedScopes?.length && (earlier?.clientId !== config.clientId || earlier.brokerOrigin !== config.brokerOrigin ||
        !isDeepStrictEqual(earlier.settings, config.settings))) throw new ApiOAuthError("Original OAuth client changed", { key: "workbench.connectors.error.oauth-changed" });
    const previousContext = earlier?.context;
    if (!previousContext?.account_id || previousContext.account_id !== config.context.account_id) throw new ApiOAuthError("Cannot verify original OAuth account", { key: "workbench.connectors.error.account-unconfirmed" });
  }
  const secrets = connectorProtocolSecrets(home, config.connectionId);
  const refreshToken = text(tokens.refresh_token) || (config.requestedScopes?.length ? secrets.get("oauth") : null);
  const expires = oauthExpiry(method, tokens, Date.now());
  const credentials = { [secrets.reference("client")]: staged.get("client") || "{}", [secrets.reference("access")]: token,
    [secrets.reference("oauth")]: refreshToken || null, [secrets.reference("expires")]: expires ? String(expires) : null };
  const saved: OAuthConfiguration = { ...config, grantedScopes, sessionId: config.connectionId,
    binding: { plugin_id: config.plugin!.plugin_id, endpoint: oauthEndpointFingerprint(method) } };
  delete saved.requestedScopes; delete saved.previousRevision; delete saved.plugin; delete saved.fingerprint; delete saved.issuer; delete saved.callback; delete saved.returnTo;
  const result = submitConnectorActivation(home, state, { kind: "oauth", target: { connectionId: config.connectionId, expectedRevision: config.previousRevision },
    credentials, protocol: saved, input: { connectionId: config.connectionId, serviceId: config.serviceId,
      displayName: config.displayName, accountLabel: label, accessRef: secrets.reference("access"),
      refreshRef: refreshToken ? secrets.reference("oauth") : null, expiresRef: expires ? secrets.reference("expires") : null, stableAccountValidated: true } });
  rememberVerifiedAccount(home, config.connectionId, { login: label, ...(config.context.account_id ? { account_id: config.context.account_id } : {}) });
  finishOAuthReturn(home, config.returnTo, state, { connected: config.connectionId, service: config.serviceId });
  return { service_id: config.serviceId, ...result, ...(config.returnTo ? { return_to: config.returnTo } : {}) };
}
const refreshes = new Map<string, SharedRefresh<string>>();
const pendingRefreshes = new Map<string, Promise<SharedRefresh<string> | null>>();

async function waitForPendingRefresh(ready: Promise<SharedRefresh<string> | null>, control: ConnectorCallControl): Promise<SharedRefresh<string> | null> {
  control.signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(control.signal.reason ?? new ActionError("actions.cancelled", "OAuth refresh cancelled", { text_key: "common.error.cancelled" }));
    control.signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try { return await Promise.race([ready, aborted]); }
  finally { control.signal.removeEventListener("abort", onAbort); }
}

/**
 * A connection's access token, refreshed when asked, when it is about to expire or when only the refresh token is left. Each use checks
 * the connection's binding first (`boundMethod`). One refresh per connection at a time, shared by the calls that need it (RAC-1085,
 * `connector-shared-refresh.ts`): a call arriving while one is in flight joins it. A refresh starts in the connection's queue, behind a
 * callback or another refresh, and holds it until it ends; a call that left while queued starts nothing. `network` is how the refresh
 * leaves by `sendPublicHttps` (a test's name resolution); its checks are the refresh's own, never the caller's.
 */
export async function resolveApiOAuthToken(home: string, id: string, control: ConnectorCallControl, forceRefresh = false, fetchImpl?: typeof fetch,
  owners: OAuthOwners = registryOwners(home), network?: OAuthNetwork): Promise<string> {
  const key = `${resolve(home)}:${id}`;
  while (true) {
    await control.beforeEffect(); control.current();
    const inFlight = refreshes.get(key);
    if (inFlight?.open) return inFlight.join(control);
    const pending = pendingRefreshes.get(key);
    if (pending) {
      const started = await waitForPendingRefresh(pending, control);
      await control.beforeEffect(); control.current();
      if (started?.open) return started.join(control);
      continue;
    }
    let resolvePending!: (started: SharedRefresh<string> | null) => void;
    const ready = new Promise<SharedRefresh<string> | null>(resolved => { resolvePending = resolved; });
    pendingRefreshes.set(key, ready);
    let resolveTurn!: (decided: string | SharedRefresh<string>) => void, rejectTurn!: (error: unknown) => void;
    const turn = new Promise<string | SharedRefresh<string>>((resolved, rejected) => { resolveTurn = resolved; rejectTurn = rejected; });
    const releasePending = (started: SharedRefresh<string> | null) => {
      if (pendingRefreshes.get(key) === ready) pendingRefreshes.delete(key);
      resolvePending(started);
    };
    void serialized(home, id, async () => {
      let started: SharedRefresh<string> | undefined;
      try {
        control.signal.throwIfAborted(); await control.beforeEffect(); control.current();
        // The configuration and the authorization the refresh holds to are read together, before the first wait (S-95).
        const config = configured(home, id), authorization = connectionAuthorization(home, id);
        const owner = await owners(config.serviceId, config.grant);
        const method = boundMethod(config, owner);
        const secrets = connectorProtocolSecrets(home, id);
        const token = secrets.get("access");
        const expires = Number(secrets.get("expires"));
        if (token && !forceRefresh && (!expires || expires > Date.now() + 60_000)) {
          releasePending(null);
          resolveTurn(token);
          return;
        }
        if (!secrets.get("oauth")) throw new ApiOAuthError("OAuth access token missing or expired", { key: "workbench.connectors.error.reconnect" });
        started = startSharedRefresh(control, refresh => renewed(home, id, { config, owner: owner!, method, authorization }, refresh, { fetchImpl, network }, owners));
        refreshes.set(key, started);
        releasePending(started);
        resolveTurn(started);
        await started.done;
      } catch (error) {
        releasePending(null);
        rejectTurn(error);
      } finally {
        releasePending(null);
        if (started && refreshes.get(key) === started) refreshes.delete(key);
      }
    });
    const decided = await turn;
    return typeof decided === "string" ? decided : decided.first;
  }
}
/**
 * One refresh of a connection, as `startSharedRefresh` runs it. Its request is checked before it is sent, never after (a sent refresh is
 * not abandoned: `connector-shared-refresh.ts`). The last check (W5-11 §2.6, N2(a)) comes after the answer and before anything is written:
 * the Home still holding the same service declaration, the connection still enabled and connected, and
 * still holding the refresh token and the protocol configuration this refresh read (no new authorization meanwhile). Other changes to the connection meanwhile (a rename, a disable and enable) do not
 * cost the rotated token (BM-1117): a one-time refresh token dropped here would leave the connection unusable. After `settle` and the last `await`, `outcome` says what may be written: everything to the participants still
 * waiting; only the rotated credentials when every participant cancelled; nothing when one lost its authority.
 */
async function renewed(home: string, id: string, read: { config: OAuthConfiguration; owner: OAuthServiceOwner; method: PluginOAuthMethodDeclaration; authorization: string | null },
  refresh: SharedRefreshRun, { fetchImpl, network }: { fetchImpl?: typeof fetch; network?: OAuthNetwork }, owners: OAuthOwners): Promise<string> {
  const { config, method } = read;
  const secrets = connectorProtocolSecrets(home, id);
  const checks = { ...refresh.control, current: () => {
    refresh.control.current();
    const owner = syncIntegrationRegistry(home)?.oauthOwner(config.serviceId, config.grant);
    boundMethod(config, owner);
    if (owner?.installation_generation !== read.owner.installation_generation) throw new ApiOAuthError("OAuth provider changed during refresh", { key: "workbench.connectors.error.refresh-owner" });
  } };
  const transport = sender(fetchImpl, checks, network);
  const send: typeof fetch = async (input, init) => {
    if (fetchImpl) { await checks.beforeEffect(); checks.current(); }
    // RAC-2538: once sent, a rotating refresh has its own transport deadline even if all its participants leave.
    return transport(input, { ...init, signal: AbortSignal.timeout(25_000) });
  };
  const sentRefreshToken = secrets.get("oauth")!;
  const json = await exchange(home, config, method, { refreshToken: sentRefreshToken }, send, read.owner);
  const next = text(json.access_token);
  if (!next) throw new ApiOAuthError("OAuth access token missing or expired", { key: "workbench.connectors.error.reconnect" });
  // A refresh sends no context request; it keeps what the token response says again, and what it leaves out stays as it was.
  const kept = declared(() => oauthKept(read.owner.requestService, method.keep?.map(keep => ({ ...keep, required: false })), json), config.serviceId);
  await refresh.settle();
  if (refresh.outcome() === "discard") throw new ApiOAuthError("Refresh callers lost authorization", { key: "workbench.connectors.error.refresh-withdrawn" });
  const owner = await owners(config.serviceId, config.grant);
  // The last await: from here to the write nothing yields, so the participants are asked once more now (S-95).
  const outcome = refresh.outcome();
  if (outcome === "discard") throw new ApiOAuthError("Refresh callers lost authorization", { key: "workbench.connectors.error.refresh-withdrawn" });
  if (!owner || owner.install_id !== read.owner.install_id || owner.installation_generation !== read.owner.installation_generation) throw new ApiOAuthError("OAuth provider changed during refresh", { key: "workbench.connectors.error.refresh-owner" });
  boundMethod(config, owner);
  // A disconnect or disable during the network request must win over a token refresh, and so must a new authorization (S-95): another
  // refresh token than the one sent, or the connection authorized again (or disconnected and reconnected) since the refresh started, even
  // with the same refresh token for a service that does not rotate it, or another protocol configuration than the one the refresh read.
  // A rename or a disable and enable is none of these (BM-1117).
  // The protocol configuration is compared too, by value: a refresh writes it back only from what it read.
  const now = configured(home, id);
  if (secrets.get("oauth") !== sentRefreshToken || connectionAuthorization(home, id) !== read.authorization || !isDeepStrictEqual(now, config)) {
    throw new ApiOAuthError("Connection reauthorized during refresh", { key: "workbench.connectors.error.reauthorized" });
  }
  secrets.put("access", next);
  if (text(json.refresh_token)) secrets.put("oauth", text(json.refresh_token));
  const nextExpiry = oauthExpiry(method, json, Date.now());
  if (nextExpiry) secrets.put("expires", String(nextExpiry)); else secrets.delete("expires");
  if (outcome === "deliver") {
    const saved: OAuthConfiguration = { ...config, context: { ...config.context, ...kept },
      ...(typeof json.scope === "string" ? { grantedScopes: scopeNames(json.scope).filter(scope => config.grantedScopes?.includes(scope)) } : {}) };
    withConnectorProtocols(home, store => store.save(saved));
  }
  return next;
}
/**
 * The account behind an OAuth connection of the generic flow, read the way its authorization read it (W5-11 §2.2「检查连接和读账号」):
 * the declaration's identity request with the context the connection holds, and no context request. A 401 takes a forced refresh
 * (`token(true)`) and one more read; a second refusal is `refused`.
 */
export async function readApiOAuthAccount(home: string, id: string, control: ConnectorCallControl, token: (refresh: boolean) => Promise<string>,
  options: { fetchImpl?: typeof fetch; owners?: OAuthOwners } = {}): Promise<{ account_id: string; label: string }> {
  const config = configured(home, id);
  const owner = await (options.owners ?? registryOwners(home))(config.serviceId, config.grant);
  const method = boundMethod(config, owner);
  const settings = settingsOf(config.serviceId, method, config.settings, owner);
  const send = controlledConnectorFetch(sender(options.fetchImpl, control), control);
  const read = async (refresh: boolean) => identityOf({ ...owner, serviceId: config.serviceId, method, settings, clientId: config.clientId, context: config.context, accessToken: await token(refresh) }, send);
  let account: Awaited<ReturnType<typeof read>>;
  try { account = await read(false); } catch (error) {
    if (!(error instanceof ApiOAuthError && error.status === 401)) throw error;
    try { account = await read(true); } catch (again) {
      throw again instanceof ApiOAuthError && (again.status === 401 || again.status === 403)
        ? new ApiOAuthError("Service refused OAuth token", { key: "workbench.connectors.error.token-refused" }, config.serviceId, true, again.status) : again;
    }
  }
  await control.beforeEffect(); control.current();
  return { account_id: account.account_id, label: account.label };
}

// ---------------------------------------------------------------------------
// connector-device-oauth.ts
// ---------------------------------------------------------------------------

// The device authorization grant of the generic OAuth flow (RFC 8628, W5-11 §2.5). The service's declaration says where to ask for the
// code and where to poll; the platform does the rest: it keeps the device code, rate-limits the polling itself, and judges the
// declaring plugin and the authorization on every poll, the way a callback does (S-101, S-106). The page gets the user code, the
// address to type it at and a state to poll with, never the device code.

/** A pending device authorization: the OAuth configuration of a callback flow plus what polling needs. */
interface DeviceConfiguration extends OAuthConfiguration {
  grant: "device";
  /** The earliest the service may be asked again; every authorization has its own, and `slow_down` moves only that one. */
  nextPollAt: number;
  interval: number;
}
const MIN_INTERVAL_SECONDS = 5, MAX_INTERVAL_SECONDS = 60, SLOW_DOWN_SECONDS = 5, MAX_EXPIRES_SECONDS = 600;
const USER_CODE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/u;
const MAX_ADDRESS_LENGTH = 2048;

/**
 * The address the person types the code at: https, no account or port, and exactly the origin the device authorization request went
 * to. Compared as parsed origins, so a lookalike, a subdomain or another port is not it. A page that fails this ends the authorization.
 */
function verificationAddress(raw: unknown, requestUrl: string): string {
  const value = text(raw);
  if (value.length > MAX_ADDRESS_LENGTH) throw new ApiOAuthError("Invalid device verification URL", { key: "workbench.connectors.error.device-address" });
  let url: URL;
  try { url = new URL(value); } catch { throw new ApiOAuthError("Invalid device verification URL", { key: "workbench.connectors.error.device-address" }); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || url.origin !== new URL(requestUrl).origin) {
    throw new ApiOAuthError("Invalid device verification URL", { key: "workbench.connectors.error.device-address" });
  }
  return url.href;
}
function seconds(value: unknown, fallback: number, least: number, most: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(most, Math.max(least, Math.floor(parsed))) : fallback;
}
function deviceMethod(method: PluginOAuthMethodDeclaration, serviceId: string): PluginOAuthMethodDeclaration {
  if (method.grant !== "device") throw new ApiOAuthError("Device authorization is not declared", { key: "workbench.connectors.error.device-unsupported" }, serviceId);
  return method;
}

/** Starts a device authorization: asks the service for a code, keeps the device code, hands the page what the person needs. */
export async function startDeviceOAuth(home: string, input: { serviceId: string; displayName: string; origin: string; clientId?: string; connectionId?: string; setupId?: string; signal?: AbortSignal; additionalScopes?: string[] },
  fetchImpl?: typeof fetch, owners: OAuthOwners = registryOwners(home)) {
  const origin = localOrigin(input.origin);
  const setup = { service_id: input.serviceId, method: "oauth" as const, connection_id: input.connectionId };
  checkConnectorSetupSubmission(home, input.setupId, setup);
  const owner = await owners(input.serviceId, "device");
  const method = deviceMethod(declaredMethod(owner, input.serviceId), input.serviceId);
  const settings = settingsOf(input.serviceId, method, {}, owner);
  if (!input.displayName.trim()) throw new ApiOAuthError("Missing connection name", { key: "workbench.connectors.error.name-required" });
  const existing = input.connectionId ? oauthForReauthorization(home, input.connectionId, input.serviceId) : undefined;
  const previousRevision = existing?.revision;
  let clientId = input.clientId?.trim() ?? "";
  if (existing?.config) {
    const before = existing.config;
    if (before.grant !== "device") throw new ApiOAuthError("Original OAuth grant is not a device grant", { key: "workbench.connectors.error.device-new" }, input.serviceId);
    boundMethod(before, owner);
    if (!clientId) clientId = before.clientId;
  }
  if (!clientId && productOAuth(input.serviceId, method)) clientId = connectorProductAuth(input.serviceId, "oauth")?.clientId ?? "";
  if (!clientId || clientId.length > 512 || /[\r\n]/u.test(clientId)) throw new ApiOAuthError("Invalid OAuth client ID", { key: "workbench.connectors.error.client-id" });
  // The device code is the vault's to keep: a vault this build cannot write is found before the service is asked for one.
  assertSecretStoreWritable(home);
  assertConnectorCredentialVault(home);
  const requestedScopes = scopeRequest(owner!, existing?.config, input.additionalScopes);
  if (input.additionalScopes && (input.clientId || input.setupId)) throw new ApiOAuthError("Scope upgrade requires the original client", { key: "workbench.connectors.error.scope-app" });
  const request = declared(() => oauthDeviceRequest(requestedMethod(method, requestedScopes), settings, clientId), input.serviceId);
  const source = { serviceId: input.serviceId, grant: "device" as const, fingerprint: methodFingerprint(owner!),
    plugin: { plugin_id: owner!.plugin_id, install_id: owner!.install_id, installation_generation: owner!.installation_generation } };
  const currentSource = () => assertStillDeclared(source, owners);
  const send = sender(fetchImpl, { beforeEffect: currentSource, current: () => {
    checkConnectorSetupSubmission(home, input.setupId, setup);
    assertOAuthCurrent(home, source);
  } });
  const sessionId = randomUUID();
  let started: ApiOAuthJson;
  try {
    started = await withConnectorRequest(home, input.setupId ?? sessionId, input.signal, async signal => {
      const response = await send(request.url, { method: request.method, headers: request.headers, body: request.body, redirect: "error", signal });
      const result = object(await response.json().catch(() => undefined));
      if (!response.ok || result.error) throw new ApiOAuthError("Device authorization could not start", { key: "workbench.connectors.error.device-failed" });
      return result;
    });
  } catch { throw new ApiOAuthError("Device authorization could not start", { key: "workbench.connectors.error.device-failed" }, input.serviceId); }
  assertOAuthCurrent(home, source);
  // A cancelled preparation cannot be claimed after the service's answer returns.
  checkConnectorSetupSubmission(home, input.setupId, setup);
  const deviceCode = text(started.device_code), userCode = text(started.user_code);
  if (!deviceCode || deviceCode.length > 4096 || !USER_CODE.test(userCode)) throw new ApiOAuthError("Missing or invalid device code", { key: "workbench.connectors.error.device-code" }, input.serviceId);
  const verification = verificationAddress(started.verification_uri, request.url);
  const complete = started.verification_uri_complete === undefined ? undefined : verificationAddress(started.verification_uri_complete, request.url);
  const interval = seconds(started.interval, MIN_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS);
  const configuration: DeviceConfiguration = { protocol: "oauth", requestedScopes, connectionId: input.connectionId ?? randomUUID(), sessionId,
    clientSource: input.clientId?.trim() ? "custom" : "product", displayName: input.additionalScopes ? existing!.displayName : input.displayName.trim(), clientId, redirectUri: "", settings: {},
    context: { auth_method: "oauth", client_id: clientId }, ...(previousRevision ? { previousRevision } : {}),
    ...source,
    interval: interval * 1000, nextPollAt: Date.now() + interval * 1000 };
  const secrets = connectorProtocolSecrets(home, sessionId);
  const state = withConnectorProtocols(home, store => store.begin(origin, configuration));
  try {
    secrets.put("client", JSON.stringify({ clientSecret: "" }));
    secrets.put("device", deviceCode);
    const authorizationId = beginConnectorAuthorization(home, state, configuration.connectionId, input.serviceId, Date.now(), input.setupId, Boolean(input.connectionId));
    saveConnectorAuthorizationPresentation(home, authorizationId, { authorization_url: complete ?? verification, user_code: userCode, device_state: state, origin });
    return { state, authorization_id: authorizationId, connection_id: configuration.connectionId, user_code: userCode, verification_uri: complete ?? verification,
      expires_in: seconds(started.expires_in, MAX_EXPIRES_SECONDS, 1, MAX_EXPIRES_SECONDS), interval };
  } catch (error) { withConnectorProtocols(home, store => store.discard(state)); secrets.clear(); throw error; }
}

/**
 * One poll. The service is asked only once the authorization's own interval has passed; a poll that comes early answers `pending` and
 * sends nothing. The record is read again inside the connection's queue, so a poll that waited behind another one sees the interval that
 * one set. Before every request and again before the connection is committed the authorization is judged as a callback is: still
 * pending, the declaring plugin and its method unchanged. Only an explicit error code from the service ends the authorization with a
 * status; a request that cannot be made or answered (no connection, a timeout, an answer with no code in it) is tried again after a
 * longer wait, until the authorization expires (RFC 8628 §3.5).
 */
const activeDevicePolls = new Map<string, Promise<unknown>>();

export async function pollDeviceOAuth(home: string, input: { origin: string; state: string; signal?: AbortSignal }, fetchImpl?: typeof fetch, owners: OAuthOwners = registryOwners(home)) {
  const origin = localOrigin(input.origin), state = input.state;
  const pollKey = `${resolve(home)}:${state}`;
  const executePoll = async () => {
    const read = () => {
      const session = withConnectorProtocols(home, store => store.read<DeviceConfiguration>(state, origin), true);
      if (!session) throw new ApiOAuthError("Device authorization expired", { key: "workbench.connectors.error.expired" });
      const config = session.configuration;
      if (config.protocol !== "oauth" || config.grant !== "device") throw new ApiOAuthError("OAuth callback protocol mismatch", { key: "workbench.connectors.error.authorization-method" });
      return config;
    };
    const first = read();
    const secrets = connectorProtocolSecrets(home, first.sessionId);
    let ownsSession = false;
    let terminal = false;
    try {
      return await serialized(home, first.connectionId, async () => {
        if (input.signal?.aborted) return { status: "pending" as const };
        const config = read();
        const authorizationId = assertConnectorAuthorizationPending(home, state);
        ownsSession = true;
        if (Date.now() < config.nextPollAt) return { status: "pending" as const };
        const later = () => {
          config.interval = Math.min(MAX_INTERVAL_SECONDS * 1000, config.interval + SLOW_DOWN_SECONDS * 1000);
          config.nextPollAt = Date.now() + config.interval;
          withConnectorProtocols(home, store => store.update(state, config));
          return { status: "pending" as const };
        };
        // Whatever the service answers, nobody asks it again before the interval has run: a poll that fails keeps the record from being hit twice.
        config.nextPollAt = Date.now() + config.interval;
        withConnectorProtocols(home, store => store.update(state, config));
        await assertStillDeclared(config, owners);
        const owner = await owners(config.serviceId, "device");
        const method = deviceMethod(declaredMethod(owner, config.serviceId), config.serviceId);
        const deviceCode = secrets.get("device");
        if (!deviceCode) throw new ApiOAuthError("Device authorization expired", { key: "workbench.connectors.error.expired" }, config.serviceId);
        // A token the service hands over is claimed once: the vault that keeps it is asked before the poll goes.
        assertSecretStoreWritable(home);
        const checks = pendingOAuthChecks(home, state, config, owners);
        const request = declared(() => oauthTokenRequest(method, settingsOf(config.serviceId, method, config.settings, owner), { clientId: config.clientId, clientSecret: "", redirectUri: "", deviceCode }), config.serviceId);
        let tokens: ApiOAuthJson;
        try {
          tokens = await withAuthorizationSender(home, authorizationId, fetchImpl, checks, async send => {
            const response = await send(request.url, { method: request.method, headers: request.headers, body: request.body, redirect: "error", signal: input.signal });
            return object(await response.json().catch(() => undefined));
          });
        } catch (error) {
          // The checks that run around the request refuse with the flow's own errors; anything else is the network.
          if (error instanceof ActionError) throw error;
          // The Host stopping is not the service failing: nothing is written for it.
          return input.signal?.aborted ? { status: "pending" as const } : later();
        }
        assertConnectorAuthorizationPending(home, state);
        if (!text(tokens.access_token)) {
          const reason = text(tokens.error);
          if (reason === "authorization_pending") return { status: "pending" as const };
          if (!reason || reason === "slow_down") return later();
          terminal = true;
          const status = reason === "expired_token" ? "expired" as const : reason === "access_denied" ? "cancelled" as const : "failed" as const;
          finishConnectorAuthorization(home, state, status);
          return { status };
        }
        // The token is claimed once: a second poll finds the record taken.
        withConnectorProtocols(home, store => store.consume(state, origin, Date.now(), "device")); terminal = true;
        const result = await withAuthorizationSender(home, authorizationId, fetchImpl, checks, send =>
          commitApiOAuth(home, state, config, method, tokens, send, owners, secrets, owner!));
        return { status: "authorized" as const, connection_id: result.connection.connection_id };
      });
    } catch (error) {
      if (ownsSession) {
        terminal = true;
        finishConnectorAuthorization(home, state, "failed");
      }
      throw error instanceof ApiOAuthError ? error : new ApiOAuthError("Device authorization incomplete", { key: "workbench.connectors.error.authorization-incomplete" }, first.serviceId);
    } finally { if (terminal && ownsSession) { withConnectorProtocols(home, store => store.discard(state)); secrets.clear(); } }
  };
  const existing = activeDevicePolls.get(pollKey);
  if (existing) {
    if (!input.signal) return existing as ReturnType<typeof executePoll>;
    if (input.signal.aborted) return { status: "pending" as const };
    let onAbort!: () => void;
    const cancelled = new Promise<{ status: "pending" }>(done => {
      onAbort = () => done({ status: "pending" as const });
      input.signal!.addEventListener("abort", onAbort, { once: true });
    });
    try { return await Promise.race([existing as ReturnType<typeof executePoll>, cancelled]); }
    finally { input.signal.removeEventListener("abort", onAbort); }
  }
  const task = executePoll();
  activeDevicePolls.set(pollKey, task);
  try { return await task; }
  finally { if (activeDevicePolls.get(pollKey) === task) activeDevicePolls.delete(pollKey); }
}

/**
 * Device polling is protocol work on the Host's timer registry, independent of any open page or model; it covers every service that
 * declares the grant. Each authorization polls on its own: a tick starts the ones not already in flight and does not wait for them, so
 * a service whose endpoint hangs holds up only its own authorization. Stopping the timer registry aborts the requests in flight and
 * waits for those polls to finish, so nothing is committed or written once `stop()` has returned.
 */
export function registerConnectorDevicePolling(home: string, periodic: PeriodicTasks): void {
  const inFlight = new Map<string, Promise<unknown>>();
  const stopping = new AbortController();
  periodic.every({ id: "connector-device-authorization", title: { key: "workbench.periodic-tasks.connector-device-authorization" }, owner: "connectors", intervalMs: 2000,
    run: () => runWithMolisWorkHome(home, async () => {
      if (stopping.signal.aborted) return;
      expireConnectorAuthorizations(home);
      for (const request of pendingConnectorAuthorizations(home)) {
        const ui = readConnectorAuthorizationPresentation(home, request.id);
        if (!ui?.device_state || !ui.origin || inFlight.has(ui.device_state)) continue;
        const { device_state: state, origin } = ui;
        inFlight.set(state, runWithMolisWorkHome(home, () => pollDeviceOAuth(home, { state, origin, signal: stopping.signal })).catch(() => undefined).finally(() => inFlight.delete(state)));
      }
    }),
    onStop: () => { stopping.abort(); return Promise.all(inFlight.values()); },
  });
}

export { apiOAuthConnectionId } from "./store.js";

// ---------------------------------------------------------------------------
// connector-request-credentials.ts
// ---------------------------------------------------------------------------

// How a bound connection's credential goes on a plugin's request (`services.connections`, S-69): written the way the platform's registry
// says for the kind of connection (s57-connections-extension §4.1), and, for a service on each tenant's own origin, the tenant origin the
// connection was checked on, pinned when it was made (BL-595). A token connection's secret is saved as the catalog's connect form wrote it
// (`instance|token`, `site|email|token`), so it is read back with the same parser.

/** Split only at declared field boundaries: a secret may itself contain the separator. */
export function tokenParts(serviceId: string, secret: string, home?: string) {
  const form = (home ? integrationRegistryFor(home) : builtinIntegrationDeclarations()).connectionService(serviceId)?.declaration.card?.credential;
  const parts: { token: string; site?: string; username?: string; header?: { header: string; query: string; value: string } } = { token: secret };
  if (!form) return parts;
  for (const { role } of form.fields) {
    const index = role === "secret" ? secret.length : secret.indexOf(form.separator);
    const value = secret.slice(0, index).trim();
    if (index < 0 || !value) throw connectorErrors["connector.connection.invalid"]("Invalid composite credential format", { key: "workbench.connectors.error.key-format" });
    if (role === "secret") parts.token = value;
    else if (typeof role === "object") parts.header = { ...role, value };
    else parts[role] = value;
    secret = secret.slice(index + form.separator.length);
  }
  return parts;
}

export function credentialHeader(scheme: ConnectorRequestCredential, { token, username }: ReturnType<typeof tokenParts>): Record<string, string> {
  if (typeof scheme === "object") return { [scheme.header]: token };
  switch (scheme) {
    case "bearer": return { authorization: `Bearer ${token}` };
    case "bot": return { authorization: token.startsWith("Bot ") ? token : `Bot ${token}` };
    case "bare": return { authorization: token.replace(/^Bearer\s+/iu, "") };
    case "basic":
      if (!username) throw connectorErrors["connector.connection.invalid"]("Missing account email", { key: "workbench.connectors.error.email-required" });
      return { authorization: `Basic ${Buffer.from(`${username}:${token}`).toString("base64")}` };
  }
}

/** A tenant's service's Manifest entry, `undefined` for a service on fixed origins. */
export function serviceTenant(service_id: string, home?: string): ConnectorRequestTenant | undefined {
  return declaredRequestService(service_id, home)?.tenant;
}

/**
 * The tenant origin a new or reauthorized connection is checked on, `null` for a service on fixed origins or when the connection names
 * no origin. Malformed material is refused through the connection owner's error contract. A token connection names it in its secret; an OAuth connection
 * in what the Host read back when it was authorized.
 */
export function connectionTenantOrigin(service_id: string, connection: { token: string } | { context?: Record<string, string> }, home?: string): string | null {
  const tenant = serviceTenant(service_id, home);
  if (!tenant) return null;
  try {
    const named = "token" in connection ? tokenParts(service_id, connection.token, home).site
      : tenant.site_keys.map(key => connection.context?.[key]).find(value => value !== undefined);
    if (!named) return null;
    const origin = oauthTenantSiteOrigin(tenant.domain, named);
    if (!origin) throw new Error("site outside the service's domain");
    return origin;
  } catch { throw connectorErrors["connector.connection.invalid"]("Connection tenant could not be verified", { key: "workbench.connectors.error.site-unconfirmed" }); }
}

/**
 * Where an OAuth connection's request is sent on a gateway service: the same path and query on the gateway of the site the connection was
 * authorized for, which must be the pinned site. `null` when the Host has no such gateway for the connection.
 */
export function gatewayUrl(tenant: ConnectorRequestTenant, service_id: string, url: URL, pinned: string, context: Record<string, string> | undefined): URL | null {
  if (!tenant.gateway || !context) return null;
  const { cloud_id = "", base = "", site_url = "" } = context;
  if (oauthTenantSiteOrigin(tenant.domain, site_url) !== pinned || !/^[a-zA-Z0-9-]{1,128}$/u.test(cloud_id) || base !== connectorGatewayBase(tenant.gateway, service_id, cloud_id)) return null;
  return new URL(`${base}${url.pathname}${url.search}`);
}

/** The one compilation point for a validated, serialized complete-address pattern. */
export function mcpServerFor(method?: PluginMcpMethodDeclaration, requested?: string): McpServerConfiguration | undefined {
  if (!method) return undefined;
  if ("stdio" in method) return { endpoint: method.endpoint, stdio: method.stdio };
  if (method.loopback && (!requested || /^http:/iu.test(requested.trim()))) return { endpoint: method.loopback, auth: "none", loopback: true };
  if (!("endpoint" in method)) return undefined;
  return { endpoint: method.endpoint, auth: method.auth, ...(method.registration ? { registration: method.registration } : {}),
    ...(method.token_scheme ? { tokenScheme: method.token_scheme } : {}),
    ...(method.endpoint_pattern ? { endpointPattern: new RegExp(method.endpoint_pattern.source, method.endpoint_pattern.flags) } : {}) };
}

export function mcpEndpointFor(servers: Readonly<Record<string, McpServerConfiguration>>, serviceId: string, requested?: string, testing = false): string {
  const custom = serviceId === CUSTOM_MCP_SERVICE, server = Object.hasOwn(servers, serviceId) ? servers[serviceId] : undefined;
  if (!custom && !server) throw connectorErrors["connector.mcp.configuration"]("No official MCP endpoint", { key: "workbench.connectors.error.endpoint-missing" });
  if (custom && !requested?.trim()) throw connectorErrors["connector.mcp.configuration"]("Missing custom MCP endpoint", { key: "workbench.connectors.error.endpoint-required" });
  let endpoint: URL;
  try { endpoint = new URL(requested || server!.endpoint); } catch { throw connectorErrors["connector.mcp.configuration"]("Invalid MCP endpoint", { key: "workbench.connectors.error.endpoint-invalid" }); }
  if (endpoint.username || endpoint.password || endpoint.hash || [...endpoint.searchParams.keys()].some(key => /^(auth|authorization|password|secret|token|access_token|refresh_token|api[_-]?key)$/i.test(key))) throw connectorErrors["connector.mcp.configuration"]("MCP endpoint includes credentials", { key: "workbench.connectors.error.endpoint-credentials" });
  if (!custom && (server!.endpointPattern ? !server!.endpointPattern.test(endpoint.href) : endpoint.href !== new URL(server!.endpoint).href)) throw connectorErrors["connector.mcp.configuration"]("MCP endpoint differs from the declared endpoint", { key: "workbench.connectors.error.endpoint-official" });
  if (server?.endpointPattern && endpoint.origin !== new URL(server.endpoint).origin) throw connectorErrors["connector.mcp.configuration"]("MCP endpoint origin differs from the confirmed origin", { key: "workbench.connectors.error.endpoint-origin" });
  const localAllowed = isLoopbackHttpUrl(endpoint) && (custom || testing || server?.loopback === true);
  if (endpoint.protocol !== "https:" && !localAllowed) throw connectorErrors["connector.mcp.configuration"]("MCP transport requires HTTPS or local HTTP", { key: "workbench.connectors.error.address-invalid" });
  const host = endpoint.hostname.replace(/^\[|\]$/gu, "");
  if (endpoint.protocol === "https:" && !testing && isIP(host) && !publicAddress(host)) throw connectorErrors["connector.mcp.configuration"]("Remote MCP endpoint is private", { key: "workbench.connectors.error.address-public" });
  return endpoint.href;
}
export function mcpAuthentication(input: StartMcpConnectionInput, server: McpServerConfiguration): "none" | "bearer" | "oauth" {
  const token = input.token?.trim();
  if (input.authentication !== undefined && !["none", "bearer", "oauth"].includes(input.authentication)) throw connectorErrors["connector.mcp.configuration"]("Unsupported MCP authentication mode", { key: "workbench.connectors.error.auth-unsupported" });
  const expected = server.stdio ? (token ? "bearer" : "none") : server.auth === "none" ? "none" : token ? "bearer" : "oauth";
  const mode = input.serviceId === CUSTOM_MCP_SERVICE ? input.authentication ?? expected : expected;
  if (input.authentication !== undefined && input.authentication !== mode) throw connectorErrors["connector.mcp.configuration"]("Unsupported MCP authentication mode", { key: "workbench.connectors.error.auth-unsupported" });
  if (token && (mode !== "bearer" || server.auth === "oauth" || server.auth === "none")) throw connectorErrors["connector.mcp.configuration"]("Bearer token supplied for an incompatible method", { key: "workbench.connectors.error.token-unsupported" });
  if (mode === "bearer" && !token) throw connectorErrors["connector.mcp.configuration"]("Missing MCP bearer token", { key: "workbench.connectors.error.token-required" });
  return mode;
}

// ---------------------------------------------------------------------------
// connector-activation.ts
// ---------------------------------------------------------------------------

type Input<K extends "createToken" | "upsertOAuth" | "saveProtocol" | "saveCli"> = Parameters<ConnectorConnectionStore[K]>[0];
type Target = { connectionId: string; expectedRevision?: string };
/** Private completion material. Stored only in the encrypted authorization record; never an action input or output. */
export type ConnectorActivation =
  | { kind: "token"; input: Input<"createToken">; target?: Target }
  | { kind: "oauth"; input: Input<"upsertOAuth">; target: Target; credentials: Record<string, string | null>; protocol?: ConnectorProtocolConfiguration }
  | { kind: "mcp"; input: Input<"saveProtocol">; target: Target; credentials: Record<string, string | null>; protocol: ConnectorProtocolConfiguration;
    declaration?: McpSourceSnapshot }
  | { kind: "cli"; input: Omit<Input<"saveCli">, "expectedRevisions">; revisions: Array<[string, string]>; binary: string; fingerprint: string };

/** No await between the owner's final intent check and activation. A changed connection must be re-prepared. */
export function activateConnectorConnection(home: string, completion: ConnectorActivation, mcpCheck?: McpSourceCheck) {
  if (completion.kind === "token") completion = { ...completion, input: normalizeConnectorTokenInput(completion.input) };
  // A tenant's service is pinned to the tenant its credential was checked on (BL-595): a reauthorization on another tenant is refused
  // before anything is written, so plugin requests never take a credential to a tenant the connection was not made for.
  const tenantOrigin = completion.kind === "token" ? connectionTenantOrigin(completion.input.serviceId, { token: completion.input.token }, home)
    : completion.kind === "oauth" ? connectionTenantOrigin(completion.input.serviceId, { context: (completion.protocol as { context?: Record<string, string> } | undefined)?.context }, home) : null;
  if (completion.kind !== "cli" && completion.target) {
    const { previous, pinned } = withConnectorConnections(home, store => {
      const previous = store.get(completion.target!.connectionId);
      return { previous, pinned: tenantOrigin && previous ? store.targetOrigin(previous.connection_id) : null };
    });
    if (previous?.updated_at !== completion.target.expectedRevision) throw connectorErrors["connector.connection.invalid"]("Original connection changed before activation", { key: "workbench.connectors.error.setup-changed" });
    if ((completion.kind === "token" || completion.kind === "oauth") && serviceTenant(completion.input.serviceId, home) && !tenantOrigin) {
      throw connectorErrors["connector.connection.invalid"]("Connection tenant could not be verified", { key: "workbench.connectors.error.site-unconfirmed" });
    }
    if (tenantOrigin && pinned && pinned !== tenantOrigin) throw connectorErrors["connector.connection.service_mismatch"]("Connection is pinned to another origin", { key: "workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", args: { pinned, origin: tenantOrigin } });
  }
  assertMcpActivationSource(completion, mcpCheck);
  const register = () => withConnectorConnections(home, store => {
    const saved = save(store);
    if (completion.kind === "token" && tenantOrigin) store.assertTarget(saved.connection_id, saved.service_id, tenantOrigin);
    return saved;
  });
  const row = completion.kind === "oauth" || completion.kind === "mcp" ? saveAuthorizedConnection(completion) : register();

  function saveAuthorizedConnection(authorized: Extract<ConnectorActivation, { kind: "oauth" | "mcp" }>) {
    const prefix = authorized.protocol ? "connector-protocol:" : "connector-connection:";
    return runWithMolisWorkHome(home, () => {
      const vault = createFileSecretStore(), entries = Object.entries(authorized.credentials);
      if (entries.some(([ref]) => !ref.startsWith(`${prefix}${authorized.target.connectionId}:`))) {
        throw connectorErrors["connector.connection.invalid"]("OAuth credential does not belong to the selected connection", { key: "common.error.invalid" });
      }
      const previous = entries.map(([ref]) => [ref, vault.get(ref)] as const);
      const write = ([ref, value]: readonly [string, string | null]) => value === null ? vault.delete(ref) : vault.put(ref, value);
      try {
        entries.forEach(write);
        // The store commits the account, pins and protocol together before notifying observers on other database connections.
        return register();
      } catch (error) {
        rollbackPreservingError(error, () => previous.forEach(write));
        throw error;
      }
    });
  }
  function save(store: ConnectorConnectionStore) {
    if (completion.kind === "oauth") return store.upsertOAuth(completion.input, completion.protocol, tenantOrigin);
    if (completion.kind === "mcp") return store.saveProtocol(completion.input, completion.protocol);
    if (completion.kind === "cli") return store.saveCli({ ...completion.input, expectedRevisions: new Map(completion.revisions) });
    if (!completion.target) return store.createToken(completion.input);
    const current = store.require(completion.target.connectionId, completion.input.serviceId);
    if (completion.input.accountLabel && current.account_label && completion.input.accountLabel !== current.account_label) throw connectorErrors["connector.connection.invalid"]("Authorized account differs from the connected account", { key: "workbench.connectors.error.account-mismatch" });
    if (completion.input.displayName !== current.display_name) store.rename(current.connection_id, completion.input.displayName);
    return store.replaceToken(current.connection_id, completion.input.token);
  }
  if (completion.kind === "cli") {
    const config = { connectionId: row.connection_id, serviceId: row.service_id, protocol: "cli" as const, binary: completion.binary, fingerprint: completion.fingerprint };
    withConnectorProtocols(home, store => store.save(config));
  }
  connectionChanged(home, row.connection_id);
  return withConnectorConnections(home, store => store.view(row));
}

/** Final synchronous check against the live registry object, including a held completion read after the last await. */
export function assertMcpActivationSource(completion: ConnectorActivation, check?: McpSourceCheck): void {
  if (completion.kind !== "mcp") return;
  const config = completion.protocol as McpConfiguration;
  if (config.serviceId !== CUSTOM_MCP_SERVICE && !check) throw connectorErrors["connector.mcp.configuration"]("MCP source was not verified", { key: "workbench.connectors.error.mcp-owner" });
  check?.(config, completion.declaration);
}
