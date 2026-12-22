import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { type ActionCallContext, ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { PluginOAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { type ConnectorCallControl, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { NO_FAVICON_LINK, escapeHtml, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFileSecretStore, readProductEnv, rollbackPreservingError, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { activeReleaseProfile } from "../active-release-profile.js";
import { connectionChanged } from "../periodic-tasks.js";
import { type ContextJourney, contextJourneyId, withContextJourneys } from "../context-onboarding-store.js";
import { builtinIntegrationDeclarations, homeIntegrationRegistry, syncIntegrationRegistry } from "../integration-registry.js";
import { platformChanged } from "../platform-sync-catalog.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { workbenchDisplayReader, workbenchPlatformText } from "../ui-text-provider.js";
import { currentLocale, htmlLang } from "../web-locale.js";
import type { LocalMcpLaunch, LocalMcpSetup, McpConfiguration, McpSourceCheck, McpSourceSnapshot } from "./mcp-transport.js";
import { connectionTenantOrigin, oauthSecretRequired, resolveOAuthSettings, serviceTenant } from "./oauth-declarations.js";
import {
  HomeServices,
  OAUTH_CALLBACK,
  bindConnectorAuthorizationProtocol,
  clearConnectorAuthorizationPresentation,
} from "./service-records.js";
import {
  CUSTOM_MCP_SERVICE,
  type ConnectorConnectionStore,
  type ConnectorProtocolConfiguration,
  connectionAuthorizationOf,
  hasConnectorsStore,
  inConnectorTransaction,
  invalidateConnectorRequests,
  normalizeConnectorTokenInput,
  readConnectorsStore,
  withConnectorConnections,
  withConnectorProtocols,
  withConnectorsStore,
} from "./store.js";

// ---------------------------------------------------------------------------
// Authorization request lifecycle & setup submission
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

export interface ConnectorSetupInitiator {
  actor_id: string;
  project_id: string | null;
  runtime_session_id?: string;
  service_generation?: string;
}

const TTL = 10 * 60_000;
const ACTIVE_AUTH_SQL = "(status IN ('prepared','pending') OR (status='failed' AND json_extract(setup_json,'$.method')='cli'))";
const hash = (state: string) => createHash("sha256").update(state).digest("hex");
const told = (home: string, changed: number | bigint) => { if (Number(changed) > 0) platformChanged(home, "connections"); };

/** Builds the initiator record stored with prepared connector setup requests. */
export function setupInitiatorOf(caller: Pick<ActionCallContext, "actor_id" | "project_id" | "runtime_session_id">): ConnectorSetupInitiator {
  return { actor_id: caller.actor_id, project_id: caller.project_id, ...(caller.runtime_session_id ? { runtime_session_id: caller.runtime_session_id } : {}) };
}

function endAuthorizations(home: string, rows: readonly { id: string }[]): void {
  for (const row of rows) {
    invalidateConnectorRequests(home, row.id);
    clearConnectorAuthorizationPresentation(home, row.id);
  }
  told(home, rows.length);
}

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
  endAuthorizations(home, superseded);
  bindConnectorAuthorizationProtocol(home, id, state, serviceId);
  return id;
}

/** Expires pending/prepared authorizations without creating a connectors store on a clean Home. */
export function expireConnectorAuthorizations(home: string, now = Date.now()): void {
  if (!hasConnectorsStore(home)) return;
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='expired' WHERE status IN ('prepared','pending') AND expires_at<? RETURNING id").all(now)) as Array<{ id: string }>;
  endAuthorizations(home, rows);
}

/** Marks mid-check CLI requests as failed on Host restart so the person can retry within their original lifetime. */
export function failInterruptedCliAuthorizations(home: string): void {
  if (!hasConnectorsStore(home)) return;
  const rows = withConnectorsStore(home, db => db.prepare("UPDATE connector_authorization_results SET status='failed' WHERE status='pending' AND json_extract(setup_json,'$.method')='cli' RETURNING id").all()) as Array<{ id: string }>;
  endAuthorizations(home, rows);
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
  const { changes } = withConnectorsStore(home, db => db.prepare(`UPDATE connector_authorization_results SET status='cancelled' WHERE id=? AND (? IS NULL OR status=?) AND ${ACTIVE_AUTH_SQL} AND expires_at>=?`)
    .run(id, expectedStatus ?? null, expectedStatus ?? null, Date.now()));
  if (connectorAuthorizationStatus(home, id)?.status === "cancelled") { invalidateConnectorRequests(home, id); clearConnectorAuthorizationPresentation(home, id); }
  told(home, changes);
  return connectorAuthorizationStatus(home, id);
}

/** Disconnect/remove withdraw every outstanding attempt for this exact connection, including consumed callbacks. */
export function cancelConnectorAuthorizationsForConnection(home: string, connectionId: string): void {
  const rows = withConnectorsStore(home, db => db.prepare(`UPDATE connector_authorization_results SET status='cancelled' WHERE connection_id=? AND ${ACTIVE_AUTH_SQL} RETURNING id`).all(connectionId)) as Array<{ id: string }>;
  endAuthorizations(home, rows);
}

/** Only unfinished authorizations belong to the installation. Connected accounts belong to the person. */
export function uninstallConnectionServices(home: string, pluginId: string): void {
  if (!hasConnectorsStore(home)) return;
  const states = withConnectorProtocols(home, store => store.sessionsForPlugin(pluginId), true) ?? [];
  const rows = withConnectorsStore(home, db => db.prepare(
    `UPDATE connector_authorization_results SET status='cancelled'
     WHERE service_id IN (SELECT service_id FROM connector_services WHERE plugin_id=?) AND ${ACTIVE_AUTH_SQL} RETURNING id`
  ).all(pluginId)) as Array<{ id: string }>;
  endAuthorizations(home, rows);
  for (const state of states) {
    finishConnectorAuthorization(home, state, "cancelled");
    withConnectorProtocols(home, store => store.discard(state));
  }
  new HomeServices(home).uninstall(pluginId);
}

/** Stopping one work withdraws only the unfinished requests it owns, never another session's independent request. */
export function cancelConnectorAuthorizationsForSession(home: string, sessionId: string, actorId: string): void {
  const rows = withConnectorsStore(home, db => db.prepare(`UPDATE connector_authorization_results SET status='cancelled' WHERE json_extract(initiator_json,'$.runtime_session_id')=? AND json_extract(initiator_json,'$.actor_id')=? AND ${ACTIVE_AUTH_SQL} RETURNING id`)
    .all(sessionId, actorId)) as Array<{ id: string }>;
  endAuthorizations(home, rows);
}

export function pendingConnectorAuthorizationsForSession(home: string, sessionId: string, actorId: string) {
  return readConnectorsStore(home, [], db => db.prepare("SELECT id FROM connector_authorization_results WHERE json_extract(initiator_json,'$.runtime_session_id')=? AND json_extract(initiator_json,'$.actor_id')=? AND status IN ('prepared','pending') AND expires_at>=?")
    .all(sessionId, actorId, Date.now())) as Array<{ id: string }>;
}

const failedCli = (setup: string | null) => setup !== null && (JSON.parse(setup) as { method?: string }).method === "cli";

export function connectorAuthorizationStatus(home: string, id: string, now = Date.now()) {
  return readConnectorsStore(home, null, db => {
    const row = db.prepare("SELECT id, connection_id, service_id, status, expires_at, setup_json FROM connector_authorization_results WHERE id=?").get(id) as
      { id: string; connection_id: string; service_id: string; status: ConnectorAuthorizationState; expires_at: number; setup_json: string | null } | undefined;
    if (!row) return null;
    const { setup_json, ...view } = row;
    return {
      ...view,
      status: now > row.expires_at && (["prepared", "pending"].includes(row.status) || row.status === "failed" && failedCli(setup_json)) ? "expired" as const : row.status,
      ...(setup_json ? { setup: JSON.parse(setup_json) as ConnectorSetupPlan } : {}),
    };
  });
}

/** Trusted request ownership for Host continuation checks; never protocol state or credential material. */
export function connectorAuthorizationInitiator(home: string, id: string): ConnectorSetupInitiator | undefined {
  return readConnectorsStore(home, undefined, db => {
    const row = db.prepare("SELECT initiator_json FROM connector_authorization_results WHERE id=?").get(id) as { initiator_json: string | null } | undefined;
    return row?.initiator_json ? JSON.parse(row.initiator_json) as ConnectorSetupInitiator : undefined;
  });
}

/** Verifies that an action continuing, reading, or cancelling a prepared request belongs to its original initiator. */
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
  const { id, created } = withConnectorsStore(home, db => inConnectorTransaction(db, () => {
    const plan = JSON.stringify(setup);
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
    return { id: key, created: !previous };
  }));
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

/** Reopens a failed CLI setup request for retry within its original lifetime. */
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

/** Every protocol finishes here and activates immediately once verified (action-as-grant, Decision 70 / SLIM-04). */
export function submitConnectorActivation(home: string, state: string, completion: ConnectorActivation, mcpCheck?: McpSourceCheck) {
  if (completion.kind === "token") completion = { ...completion, input: normalizeConnectorTokenInput(completion.input) };
  assertConnectorAuthorizationPending(home, state);
  assertMcpActivationSource(completion, mcpCheck);
  const connection = activateConnectorConnection(home, completion, mcpCheck);
  finishConnectorAuthorization(home, state, "connected", connection.connection_id);
  return { status: "connected" as const, connection };
}

const WORDS = {
  connected: "workbench.connector-oauth-callback.connected",
  cancelled: "workbench.connector-oauth-callback.cancelled",
  failed: "workbench.connector-oauth-callback.failed",
} as const;

/** Human-facing completion page for OAuth callbacks returning outside an onboarding journey. */
export function connectorAuthorizationEnded(response: ServerResponse, outcome: keyof typeof WORDS, ended: { service?: string; connection?: string } = {}): void {
  const word = workbenchDisplayReader(currentLocale()).text({ owner: workbenchPlatformText.owner, key: WORDS[outcome] });
  const named = (ended.service ? ` data-connector="${escapeHtml(ended.service)}"` : "") + (ended.connection ? ` data-connection="${escapeHtml(ended.connection)}"` : "");
  response.writeHead(outcome === "connected" ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'" });
  response.end(`<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">${NO_FAVICON_LINK}`
    + `<title>Molis Work</title></head><body style="margin:24px;font:14px/1.6 system-ui,sans-serif;color:CanvasText;background:Canvas">`
    + `<p data-connector-authorization-ended="${outcome}"${named}>${escapeHtml(word)}</p><script>window.close()</script></body></html>`);
}

/** Shared by protected HTTP forms and protocol owners; never takes identity or permissions from a form. */
export function checkConnectorSetupSubmission(home: string, requestId: string | undefined, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  if (!requestId) return;
  const plan = assertConnectorSetup(home, requestId, actual);
  if (plan.connection_id) withConnectorConnections(home, store => store.require(plan.connection_id!), "required");
}

/** Token and CLI submissions use the same cancellation gate, even though they have no OAuth state. */
export function startConnectorSetupSubmission(home: string, requestId: string | undefined, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  checkConnectorSetupSubmission(home, requestId, actual);
  if (!requestId) return undefined;
  const state = randomBytes(32).toString("base64url");
  beginConnectorAuthorization(home, state, actual.connection_id ?? "", actual.service_id, Date.now(), requestId);
  return {
    assertCurrent: () => assertConnectorAuthorizationPending(home, state),
    submit: (completion: ConnectorActivation) => submitConnectorActivation(home, state, completion),
    fail: () => finishConnectorAuthorization(home, state, "failed"),
  };
}

// ---------------------------------------------------------------------------
// Callback paths & account authorization guards
// ---------------------------------------------------------------------------

export type OAuthCallback = PluginOAuthMethodDeclaration["callback"];

export function matchesCallback(callback: OAuthCallback, path: string): boolean {
  return !!callback && (path === callback.path || !!callback.project && /^\/projects\/[^/]+(\/.*)$/u.exec(path)?.[1] === callback.path);
}

/** Route only declared addresses. The pending state, never this path, identifies the authorization. */
export async function isOAuthCallback(home: string, path: string): Promise<boolean> {
  if (path === OAUTH_CALLBACK) return true;
  if (!path.endsWith("/oauth/callback")) return false;
  return (await homeIntegrationRegistry(home)).connectionServices().some(({ declaration }) =>
    declaration.auth.methods.some(method => method.kind === "oauth" && matchesCallback(method.callback, path)));
}

export function oauthCallbackOrigin(callback: OAuthCallback, origin: string): string {
  if (callback?.host !== "localhost") return origin;
  const url = new URL(origin);
  if (!isLoopbackHttpOrigin(url)) return origin;
  url.hostname = callback.host;
  return url.origin;
}

/** Authorization generation of a connection (C-09, S-95, BM-1117). */
export function connectionAuthorization(home: string, connectionId: string): string | null {
  return readConnectorsStore(home, null, db => connectionAuthorizationOf(db, connectionId));
}

/** Guard ensuring a connection stays enabled, confirmed, and on the authorization generation a call started with (BM-1117). */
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
// Onboarding OAuth return & product OAuth configuration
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

export interface OAuthReturn {
  readonly onboarding?: { readonly id: string; readonly first_run?: true };
}

export function requestedOAuthReturn(home: string, body: { onboarding_id?: unknown; onboarding_first_run?: unknown }): OAuthReturn | undefined {
  if (typeof body.onboarding_id !== "string") return undefined;
  const onboarding = { id: contextJourneyId(body.onboarding_id), ...(body.onboarding_first_run === true ? { first_run: true as const } : {}) };
  withContextJourneys(home, store => { if (store.get(onboarding.id).phase !== "selecting") throw new ActionError("actions.conflict", "Onboarding is no longer selecting sources", { text_key: "workbench.connectors.error.restart-source" }); });
  return { onboarding };
}

export function beginOAuthReturn(home: string, back: OAuthReturn | undefined, state: string): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    journey.oauth_status = "pending"; journey.oauth_state = state; journey.oauth_expires_at = Date.now() + TTL; journey.error = null;
    journey.oauth_first_run = onboarding.first_run;
    store.save(journey);
  });
}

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

export function finishOAuthReturn(home: string, back: OAuthReturn | undefined, state: string, outcome: { connected: string; service?: string } | { ended: "cancelled" | "failed" }): void {
  const onboarding = back?.onboarding;
  if (!onboarding) return;
  withContextJourneys(home, store => {
    const journey = store.get(onboarding.id);
    if ((journey.oauth_state && journey.oauth_state !== state) || journey.oauth_status !== "pending") return;
    if ("connected" in outcome) {
      if (journey.phase !== "selecting") return;
      const mail = journey.sources.find(source => source.kind === "mail" && (!outcome.service || !source.service_id || source.service_id === outcome.service));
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

export function oauthReturnLocation(back: OAuthReturn | undefined, ended: "connected" | "cancelled" | "failed"): string | undefined {
  const onboarding = back?.onboarding;
  return onboarding ? `/onboarding?${onboarding.first_run ? "" : "mode=new-project&"}journey=${onboarding.id}&oauth=${ended}` : undefined;
}

/** Deployment configuration only. Never serialize this object into a settings response. */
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

export function productApiLoginReady(service: string, method: PluginOAuthMethodDeclaration): boolean {
  if (connectorBrokerOrigin(service)) return true;
  const config = connectorProductAuth(service, "oauth", (method.settings ?? []).map(setting => setting.key));
  if (!config) return false;
  try {
    return !oauthSecretRequired(method, resolveOAuthSettings(builtinIntegrationDeclarations().requestService(service), method, config.settings)) || Boolean(config.clientSecret);
  } catch { return false; }
}

export function productDeviceLoginReady(service: string): boolean {
  return Boolean(connectorProductAuth(service, "oauth")?.clientId);
}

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
// Connection activation (atomic vault write + store commit with rollback)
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
