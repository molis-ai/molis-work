import { acceptsAccounts, catalogLabel } from "../integration-declarations.js";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { ActionError, type ActionAccount, type ExactActionReference, LOCAL_PERSON_ACTOR_ID, defineErrorCodes, requireSynchronous, serviceOutcomeUnknown } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebSearchReaderResult } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { isGraphqlRead, CREDENTIAL_HEADERS, HEADER_NAME, HEADER_VALUE_INVALID, TRANSPORT_HEADERS, METHOD_OVERRIDE_HEADERS,
  PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionDescription, type PluginConnectionMethod, type PluginConnectionRequest, type PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { connectorRequestServiceFrom, type IntegrationSourceBinding, type IntegrationSourceReadMethod, type PluginConnectionServiceDeclaration, type PluginConnectionCredentialDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { type ConnectorCallControl, type ConnectorCheckObservation, type ConnectorConnectionRecord, type ConnectorRequestService, type SourceAccountClient, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isMaterialProxyConfigurationError } from "@molis-ai/molis-work-contracts/services/materials";
import type { ObservationOwnerSourceClass } from "@molis-ai/molis-work-contracts/services/observation";
import { type WebSearchQueryResponse, type WebSearchSettingsView, type WebSearchSourceView } from "@molis-ai/molis-work-contracts/services/web-search";
import { formatDate, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { dateTimeLocale } from "../web-locale.js";
import { readWorkbenchText } from "../ui-error-words.js";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { type PluginConnectionDispatch, type PluginConnectionTarget, type PluginConnectionsPort, type PluginConnectorPort, type SourceAccountPort, assertSourceAccountMethod, createSourceAccountClient, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { agentMcpEndpoint } from "../agent-connector-ports.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { type AccountIdentity, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { hostLog } from "../host-log.js";
import { type IntegrationRegistry, type RegisteredWebSearch, declaredRequestService, integrationRegistryFor, syncIntegrationRegistry, homeIntegrationRegistry } from "../integration-registry.js";
import { liveObservation } from "../observation-live.js";
import { DOCUMENT_RESPONSE_BYTES, type PublicHttpsFailure, type PublicHttpsTestServer, type PublicLookup, sendPublicHttps } from "../public-https.js";
import { type WebSearchDefault, readWebSearchDefault, readWebSearchLastUse, writeWebSearchDefault, writeWebSearchLastUse } from "../web-search-store.js";
import type { ManagedConnectorView } from "./actions.js";
import { accountText, credentialEcho } from "./account-identity.js";
import { cliConnectionApi, inspectCliConnection } from "./cli.js";
import type { ConnectorSetupCheckScope } from "./directory.js";
import { type StoredMcpConfiguration, closeProjectMcpSessions, inspectMcpConnection } from "./mcp-transport.js";
import { ApiOAuthError, type OAuthNetwork, apiOAuthConnectionId, apiOAuthContext, connectorAccountControl, oauthRefreshGuard, readApiOAuthAccount, resolveApiOAuthToken } from "./oauth.js";
import type { ConnectorMcpDirectory } from "./outbound-mcp.js";
import { CUSTOM_MCP_SERVICE, type ConnectionUse, type ConnectorConnectionStore, REPLACED_OAUTH_NOTE, SEARCH_AUTH_REFUSED, clearRefreshRefused, hasConnectorsStore, onConnectorResourcesClose, subscribeConnectorChanges, inRun, lastConnectorCheck, markRefreshRefused, pluginBindingScope, recordConnectionUse, refreshRefused, rememberConnectorCheck, replacedOAuthShape, shownState, useOfError, useOfStatus, withConnectorConnections, withConnectorObservations, withConnectorProtocols, withConnectorRequest } from "./store.js";
import { connectionTenantOrigin, credentialHeader, gatewayUrl, serviceTenant, tokenParts } from "./oauth.js";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable } from "../home-tables.js";

// ---------------------------------------------------------------------------
// connector-access.ts
// ---------------------------------------------------------------------------

/** The service, not the connection, said no for now: a check that ends this way is remembered with when to look again. */
export const connectorCheckErrors = defineErrorCodes("connector.check", { rate_limited: "rate_limited" });

/** The longest wait a service's `Retry-After` is taken at: a far-off time from outside would leave "check again" unusable for that long. */
const LONGEST_RETRY_WAIT_MS = 60 * 60 * 1000;

/** The time a service gave to come back, no later than an hour from now; none when it is unreadable or already past. */
export function boundedRetryAt(value: string | undefined, now = Date.now()): string | undefined {
  const at = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(at) && at > now ? new Date(Math.min(at, now + LONGEST_RETRY_WAIT_MS)).toISOString() : undefined;
}

/**
 * What the service did with a read (ASC-58 §13.2): it refused the key or permission, it could not be reached or failed, or it answered
 * for the read's own reason. The run of failures on the connection's last call is kept by these codes.
 */
export const connectorReadErrors = defineErrorCodes("connector.read", { refused: "upstream", unreachable: "upstream", answered: "upstream" });

/**
 * A failed identity, health or record read as the error a check remembers: a rate limit keeps the time the service gave, bounded; the
 * service's status, or the reader's failure kind when it has none, says which of the read errors it is (a reader's `provider` failure
 * without a status, such as GitHub's account read, is mostly a 5xx or an unreadable answer: the service failed). A failure that never
 * reached the service (no credential, no reader) is a connection refusal.
 */
export function connectorReadFailure(result: { failure?: string; retryAfterAt?: string; http_status?: number; httpStatus?: number }): ActionError {
  const retry_at = boundedRetryAt(result.retryAfterAt);
  if (result.failure === "rate_limited") return connectorCheckErrors.rate_limited("Service rate-limited the connector read", { key: "common.service.rate-limited" }, retry_at ? { retry_at } : undefined);
  if (result.failure === "configuration") return connectorErrors["connector.connection.invalid"]("Account read is not configured", { key: "workbench.connectors.error.configuration" });
  const status = result.http_status ?? result.httpStatus;
  const reason = status !== undefined && status >= 400
    ? status === 401 || status === 403 ? "refused" : status >= 500 ? "unreachable" : "answered"
    : result.failure === "needs_auth" ? "refused" : result.failure === "network" || result.failure === "provider" ? "unreachable"
      : result.failure === "stale_history" ? "answered" : undefined;
  if (reason === "refused") return connectorReadErrors.refused("Service refused account access", { key: "common.service.scope-required" });
  if (reason === "unreachable") return connectorReadErrors.unreachable("Account service unreachable", { key: "workbench.connectors-settings.can-t-reach-service-right-now-please-retry" });
  if (reason === "answered") return connectorReadErrors.answered("Service did not complete the read", { key: "common.service.upstream" });
  return connectorErrors["connector.connection.invalid"]("Account read is not configured", { key: "workbench.connectors.error.configuration" });
}

interface ApiConnectionAccess {
  connection: ConnectorConnectionRecord;
  cliAccount?: { login: string; account_id: string };
  token: string;
  authExtras: Record<string, string> | undefined;
  fetchImpl: typeof fetch | undefined;
}

/**
 * A plugin's 401 retry: `null` means no refresh material or refresh path, never a failed refresh. `network` is for tests only: where an
 * OAuth refresh of the generic flow resolves and connects (it is sent by `sendPublicHttps` either way).
 */
export function resolveApiConnection(home: string, id: string, control: ConnectorCallControl, service: string | undefined, forceRefresh: "if_available", network?: OAuthNetwork): Promise<ApiConnectionAccess | null>;
/** Single account-bound resolver for API readers. The existing boolean force-refresh contract is unchanged. */
export function resolveApiConnection(home: string, id: string, control: ConnectorCallControl, service?: string, forceRefresh?: boolean, network?: OAuthNetwork): Promise<ApiConnectionAccess>;
export async function resolveApiConnection(home: string, id: string, control: ConnectorCallControl, service?: string, forceRefresh: boolean | "if_available" = false,
  network?: OAuthNetwork): Promise<ApiConnectionAccess | null> {
  control.current();
  const connection = withConnectorConnections(home, store => store.require(id, service), "required");
  const accountCurrent = oauthRefreshGuard(home, id);
  const current = () => { control.current(); accountCurrent(); };
  if (!connection.enabled || connection.disconnected_at || connection.auth_method === "mcp" || connection.auth_method === "none") throw connectorErrors["connector.connection.invalid"]("Connection cannot read this API", { key: "workbench.connectors.error.api-account" });
  const refresh = forceRefresh !== false;
  // A refresh the token endpoint refuses marks the connection (`connector-refresh-refusals.ts`); a forced refresh that succeeds clears it.
  const refreshing = async <T>(run: () => Promise<T>, refusedBy: (error: unknown) => boolean): Promise<T> => {
    try { const value = await run(); await control.beforeEffect(); current(); if (refresh) clearRefreshRefused(home, connection); return value; }
    catch (error) { await control.beforeEffect(); current(); if (refusedBy(error)) markRefreshRefused(home, connection); throw error; }
  };
  return runWithMolisWorkHome(home, async () => {
    // An OAuth connection of the shape the generic flow replaced is not read: no request, no token branch (W5-11 §2.6, M4).
    if (replacedOAuthShape(connection)) {
      if (forceRefresh === "if_available") return null;
      throw new ApiOAuthError("Connection uses a retired authorization method", { key: "workbench.connectors.error.replaced-auth" }, connection.service_id, true);
    }
    if (forceRefresh === "if_available" && (connection.auth_method !== "oauth" || !connection.refresh_ref
      || !createFileSecretStore().get(connection.refresh_ref))) return null;
    if (connection.auth_method === "cli") {
      const api = await cliConnectionApi(home, id, connection.service_id);
      const { verified_account } = await inspectCliConnection(home, id, false, control.signal, control.beforeEffect);
      return { connection, ...api, authExtras: undefined, cliAccount: verified_account };
    }
    const oauthId = apiOAuthConnectionId(connection.credential_ref ?? undefined);
    if (oauthId) {
      const token = await refreshing(() => resolveApiOAuthToken(home, id, control, refresh, undefined, undefined, network),
        error => error instanceof ApiOAuthError && error.refused);
      return { connection, token, authExtras: apiOAuthContext(home, id), fetchImpl: undefined };
    }
    if (forceRefresh === "if_available") return null;
    const token = connection.credential_ref ? createFileSecretStore().get(connection.credential_ref) : null;
    if (!token) throw connectorErrors["connector.connection.disconnected"]("Missing connection credentials", { key: "workbench.connectors.error.reconnect" });
    return { connection, token, authExtras: undefined, fetchImpl: undefined };
  });
}

/** A worker gets a call-bound port. Neither a connection selector nor a key travels over the bridge. */
type AccountTarget = { kind: "candidate"; token: string; scopes?: string[] } | { kind: "saved"; connection: ConnectorConnectionRecord };
interface AccountAction {
  readonly declaration: ActionAccount;
  /** A confirmed request may be dispatched just once, even if the provider returns 401. */
  onDelivery?(): void;
  readonly upload?: Uint8Array;
  scopeRefused?(): never;
  readonly material?: (bytes: Buffer) => Promise<unknown>;
}

type AccountScope = Pick<SourceAccountCall, "readMethods" | "requestService"> &
  (Pick<SourceAccountCall, "granted"> & { identity?: true; action?: never } | { action: AccountAction; identity?: never });

/** The action has already bound its method, destination and payload to the reviewed proposal. */
export function actionAccountRequest(home: string, service: PluginConnectionServiceDeclaration, connection: ConnectorConnectionRecord,
  requestService: ConnectorRequestService, caller: ConnectorCallControl, request: PluginConnectionRequest, action: AccountAction) {
  return withConnectorRequest(home, connection.connection_id, caller.signal, signal => withAccount(home, service, { kind: "saved", connection },
    { requestService, action },
    { ...caller, signal }, call => call.account!.request(request)));
}

/** Hold the same provider through the caller's last wait before writing a check or an observation. */
export function accountProviderGuard(registry: IntegrationRegistry, connection: ConnectorConnectionRecord, preview = false) {
  const { service_id: id, auth_method: method } = connection;
  const reader = method === "cli" || method === "token" && registry.connectionService(id)?.declaration.account_reader
    ? registry.accountProvider(id) : undefined;
  const source = preview && method !== "cli" ? registry.accountSource(id) : undefined;
  const scope = source && registry.sourceAccount(source.integration_id);
  return () => {
    if (reader) {
      if (method === "cli") reader.current();
      else requireAccountGrant(reader);
    }
    if (scope) requireAccountGrant(scope);
  };
}

type ReaderTarget = { kind: "document_import" | "recent_mail"; access: ApiConnectionAccess };

export async function withAccount<T>(home: string, declaration: PluginConnectionServiceDeclaration, target: AccountTarget | ReaderTarget, scope: AccountScope,
  caller: ConnectorCallControl, read: (control: ConnectorCallControl) => Promise<T>): Promise<T> {
  const id = declaration.service_id;
  const reader = "access" in target ? target.kind : undefined;
  let access = "access" in target ? target.access : undefined;
  const connection = target.kind === "saved" ? target.connection : access?.connection;
  const exchange = declaration.card?.credential?.exchange;
  const service = scope.requestService;
  const action = scope.action, delivery = action?.declaration.send;
  const identity = scope.identity;
  if (!service) throw pluginRequestErrors.service_unknown("No request origin declared for account service", { key: "common.error.invalid" });
  const method = connection?.auth_method ?? "token";
  const cli = reader === "document_import" && method === "cli" && access?.fetchImpl;
  let refreshed = false;
  const scheme = method === "token" || method === "oauth" ? service.credential[method] : undefined;
  if (!cli && !scheme) throw pluginRequestErrors.connection_unavailable("Service does not support the account credential", { key: "workbench.connectors.error.credential-unsupported" });
  const pinned = target.kind === "candidate" ? connectionTenantOrigin(id, { token: target.token }, home)
    : withConnectorConnections(home, store => store.targetOrigin(connection!.connection_id), "required");
  const current = () => { lifetime.assertActive(); caller.current(); if ("granted" in scope) requireAccountGrant(scope); };
  const lifetime = createExecutionLifetime({ signal: caller.signal, watch: { check: current, subscribe: changed => onHomePermissionRevoked(home, changed) } });
  const control = { signal: lifetime.signal, current, beforeEffect: async () => { current(); await caller.beforeEffect(); current(); } };
  const port: SourceAccountPort = {
    describe: () => ({ bound: true, ...(pinned ? { origin: pinned } : {}),
      ...(reader === "recent_mail" ? { display_name: connection?.account_label ?? "" } : {}) }),
    async request(dispatch) {
      const origin = reachable(service, dispatch.url, "Account check");
      if ((service.tenant || pinned) && pinned !== origin) throw pluginRequestErrors.origin_refused("Account request origin mismatch", { key: "workbench.connectors.error.site-mismatch" });
      refuseCredentialHeaders(service, dispatch);
      const read = connection && !delivery && !action?.declaration.post;
      const checkRead = read ? checkAccountRead(home, { service_id: id, readMethods: scope.readMethods }, connection, dispatch) : undefined;
      if (cli) {
        const response = await cli(dispatch.url, { method: dispatch.method, signal: dispatch.signal });
        const body = await response.text();
        if (Buffer.byteLength(body) > DOCUMENT_RESPONSE_BYTES) throw pluginRequestErrors.too_large("Document exceeds the import limit", { key: "workbench.connectors.error.document-limit", args: { limit: DOCUMENT_RESPONSE_BYTES / 1024 / 1024 } });
        return { status: response.status, body, headers: {}, authenticated: true };
      }
      const sendWith = async ({ token, authExtras }: { token: string; authExtras?: Record<string, string> }) => {
        current();
        const url = service.tenant?.gateway && method === "oauth" ? gatewayUrl(service.tenant, id, dispatch.url, origin, authExtras) : dispatch.url;
        if (!url) throw pluginRequestErrors.origin_refused("Account request origin mismatch", { key: "workbench.connectors.error.site-mismatch" });
        const parts = method === "token" ? tokenParts(id, token, home) : { token };
        let exchanged: string | undefined;
        if (method === "token" && exchange) {
          const result = await exchangeCredential(home, connection?.connection_id, dispatch, exchange, parts.username!, parts.token, reader);
          if ("status" in result) {
            if (delivery) throw pluginRequestErrors.connection_unavailable("Application credential exchange failed", { key: "workbench.connectors.error.credential-exchange" });
            return result;
          }
          if (identity && !exchange.as_query) return { status: 200, body: JSON.stringify({ login: parts.username }), headers: {}, authenticated: true };
          exchanged = result.token;
          current();
        }
        const headers = exchanged && exchange?.as_query
          ? queryCredential(url, exchange.as_query, exchanged)
          : credentialHeader(scheme!, exchanged ? { token: exchanged } : parts);
        if (parts.header) {
          const { header, query, value } = parts.header;
          if (Object.hasOwn(dispatch.headers, header) || url.searchParams.has(query)) throw new ActionError("plugin.connections_request_invalid", "Account credential supplied by the caller", { text_key: "common.error.invalid" });
          headers[header] = value;
          url.searchParams.set(query, value);
        }
        const secrets = exchanged ? [parts.token, exchanged] : [parts.token];
        const signal = reader === "recent_mail" ? AbortSignal.any([dispatch.signal, AbortSignal.timeout(20_000)]) : dispatch.signal;
        // Only GET/HEAD actions may follow. Identity checks and declared POSTs stay at their exact destination.
        const redirect = action && read ? followWithin(service, pinned, url, "Service action", checkRead) : undefined;
        action?.onDelivery?.();
        const reply = await sendOnce({ ...dispatch, url, signal }, headers, redirect, {}, secrets, reader, action);
        if (identity && exchange?.as_query && reply.status === 200) {
          let result;
          try { result = JSON.parse(reply.body); } catch { return { ...reply, status: 502, body: "" }; }
          if (!result || typeof result !== "object" || Array.isArray(result)) return { ...reply, status: 502, body: "" };
          return { ...reply, body: JSON.stringify({ ...result, login: parts.username }) };
        }
        if (target.kind === "candidate" && declaration.additional_scopes && reply.status >= 200 && reply.status < 300) {
          const listed = reply.headers["x-oauth-scopes"]?.split(/[,\s]+/u);
          if (listed) {
            // Check both upgrade scopes (`additional_scopes`) and base OAuth method scopes so token-mode checks retain scopes
            // that initial OAuth already grants (e.g. Slack `channels:read`, `groups:read`) without inflating `missing_scopes`.
            const known = [...new Set([
              ...declaration.additional_scopes,
              ...declaration.auth.methods.flatMap(method =>
                method.kind === "oauth"
                  ? method.scopes.flatMap(entry => entry.split(/[,\s]+/u).filter(scope => scope && !/^\{.*\}$/u.test(scope)))
                  : []),
            ])];
            target.scopes = known.filter(scope => listed.includes(scope));
          }
        }
        return reply;
      };
      if (target.kind === "candidate") return sendWith(target);
      const connectionId = connection!.connection_id;
      const first = await sendWith(access ?? await resolveApiConnection(home, connectionId, control, id));
      // A document restarts the entire read on a structured refusal. Mail retries one request in the whole call.
      if (action?.onDelivery || first.status !== 401 || service.refresh !== "host" || method !== "oauth" || reader === "document_import" || refreshed) return first;
      refreshed = reader === "recent_mail";
      const next = await resolveApiConnection(home, connectionId, control, id, "if_available");
      if (!next) return first;
      if (reader) access = next;
      return sendWith(next);
    },
  };
  try {
    await lifetime.wait(control.beforeEffect());
    const account = createDeclaredSourceAccountClient(port, control, delivery ? [delivery.method] : action?.declaration.post ? ["POST"] : scope.readMethods ?? ["GET", "HEAD"], Boolean(service.tenant));
    try { return await lifetime.wait(read({ ...control, account })); }
    finally { await control.beforeEffect(); }
  } finally { lifetime.dispose(); }
}

function queryCredential(url: URL, field: string, token: string): Record<string, string> {
  if (url.searchParams.has(field)) throw pluginRequestErrors.origin_refused("Caller supplied a reserved credential parameter", { key: "common.error.forbidden" });
  url.searchParams.set(field, token);
  return {};
}

// Only saved connections can reuse a tenant token. The credential and its exchange reply stay in this process.
type TenantToken = { url: string; token: string; until: number; drop(): void };
const tenantTokens = homeSlot("connector-tenant-tokens", () => new Map<string, TenantToken>(), {
  release: held => { for (const entry of [...held.values()]) entry.drop(); },
});
onConnectorResourcesClose(async home => { dropHomeTable(home, tenantTokens); });

function holdTenantToken(home: string, id: string, url: string, token: string, until: number) {
  const held = homeTable(home, tenantTokens);
  held.get(id)?.drop();
  const drop = () => {
    clearTimeout(timer);
    unsubscribe();
    revoke();
    if (held.get(id) === entry) held.delete(id);
  };
  const timer = setTimeout(drop, until - Date.now()).unref();
  const unsubscribe = subscribeConnectorChanges(home, changed => { if (changed === id) drop(); });
  const revoke = onHomePermissionRevoked(home, drop);
  const entry: TenantToken = { url, token, until, drop };
  held.set(id, entry);
}

/** An application credential proves the application id. Neither the exchange reply nor its temporary key belongs to the reader. */
async function exchangeCredential(home: string, connectionId: string | undefined, dispatch: PluginConnectionDispatch, exchange: NonNullable<PluginConnectionCredentialDeclaration["exchange"]>,
  username: string, secret: string, reader?: ReaderTarget["kind"]): Promise<PluginConnectionResponse | { token: string }> {
  const url = new URL(exchange.url);
  if (url.origin !== dispatch.url.origin) throw pluginRequestErrors.origin_refused("Credential exchange origin mismatch", { key: "workbench.connectors.error.site-mismatch" });
  const stored = connectionId ? existingHomeTable(home, tenantTokens)?.get(connectionId) : undefined;
  const start = Date.now();
  if (stored && stored.url === exchange.url && stored.until > start) return { token: stored.token };
  const fields = { [exchange.username]: username, [exchange.secret]: secret };
  if (exchange.as_query) url.search = new URLSearchParams(fields).toString();
  const response = await sendOnce({ ...dispatch, url, headers: exchange.as_query ? {} : { "content-type": "application/json" },
    method: exchange.as_query ? "GET" : "POST", body: exchange.as_query ? undefined : JSON.stringify(fields) }, {}, undefined, {}, [], reader);
  const answer = (status: number, body = "") => ({ status, body, headers: {}, authenticated: true });
  if (response.status !== 200) return answer(response.status);
  let result;
  try { result = JSON.parse(response.body); } catch { return answer(502); }
  const token = result?.[exchange.result];
  if (reader === "document_import" && (typeof token !== "string" || !token || typeof result.code === "number" && result.code !== 0)) {
    // Only the service's numeric refusal may reach the worker. Keep the exchange body and token here.
    throw pluginRequestErrors.connection_unavailable("Application credential exchange failed", { key: "workbench.connectors.error.credential-exchange" }, {
      exchange_refused: true, ...typeof result?.code === "number" ? { provider_code: result.code } : {},
    });
  }
  if (typeof token !== "string" || !token) return answer(401);
  dispatch.current();
  const seconds = result[exchange.expires_in];
  // Leave a minute for clock skew and transit. No reported lifetime means no reuse.
  if (connectionId && Number.isFinite(seconds) && seconds > 60) {
    holdTenantToken(home, connectionId, exchange.url, token, start + (seconds - 60) * 1000);
  }
  return { token };
}

export async function readPluginIdentity(home: string, service: string, target: AccountTarget, control: ConnectorCallControl): Promise<AccountIdentity | null> {
  const registry = await homeIntegrationRegistry(home);
  const declaration = registry.connectionService(service)?.declaration;
  if (!declaration?.account_reader) return null;
  const scope = registry.accountProvider(service);
  const reader = scope.current().accounts?.[service];
  if (!reader) throw pluginErrors.integration_unavailable("Account reader is unavailable", { key: "common.error.unavailable" });
  const { origin, read_methods } = declaration.account_reader;
  const requestService = connectorRequestServiceFrom(origin ? { origins: [origin], request_credential: declaration.request_credential } : declaration);
  const result: AccountIdentity = await withAccount(home, declaration, target, { identity: true, granted: scope.granted, readMethods: read_methods, requestService },
    control, async call => {
      try { return await reader.identity(call); }
      catch { return { ok: false as const, failure: "network", message: "Account read failed" }; }
    });
  if (result?.ok !== true) return { ok: false, failure: result?.failure ?? "provider", message: "Account read failed",
    http_status: result?.http_status, retryAfterAt: result?.retryAfterAt };
  const { login, account_id, scopes } = result;
  if (!accountText(login) || account_id !== undefined && !accountText(account_id) || "label" in result && !accountText(result.label)
    || scopes !== undefined && (!Array.isArray(scopes) || scopes.some(value => typeof value !== "string")))
    throw connectorReadErrors.unreachable("Invalid account identity from reader", { key: "workbench.connectors.error.account-unreadable" });
  return { ok: true, login, account_id, scopes };
}

async function previewRead(home: string, connection: ConnectorConnectionRecord, control: ConnectorCallControl): Promise<{ record_count?: number; items?: unknown[] }> {
  const registry = await homeIntegrationRegistry(home);
  const service = connection.service_id, source = registry.accountSource(service);
  if (!source) return {};
  const scope = registry.sourceAccount(source.integration_id)!;
  const bound = await registry.bind(source.integration_id, "source", bindingOf(connection, "preview", undefined));
  const read = await withAccount(home, registry.connectionService(service)!.declaration, { kind: "saved", connection }, scope,
    control, call => bound.connector_driver.poll({ cursor: null }, call));
  assertProviderEvents(read);
  if (!read.ok) throw connectorReadFailure({ ...read, retryAfterAt: read.retry_after_at });
  return { record_count: read.events.length, items: read.events.map(event => event.payload) };
}

/** `oauthFetch` is for tests only: how an OAuth connection's identity request is sent, `sendPublicHttps` otherwise. */
export async function inspectApiConnection(home: string, id: string, preview = false, signal?: AbortSignal, beforeRead?: () => void | Promise<void>,
  oauthFetch?: typeof fetch, assertCurrent?: () => void) {
  return withConnectorRequest(home, id, signal, async signal => {
    const control = connectorAccountControl(home, id, { signal, beforeEffect: beforeRead, current: assertCurrent });
    const connection = withConnectorConnections(home, store => store.require(id), "required");
    const service = connection.service_id;
    let verified_account: { login: string; account_id?: string };
    if (apiOAuthConnectionId(connection.credential_ref ?? undefined)) {
      const account = await readApiOAuthAccount(home, id, control, async refresh =>
        (await resolveApiConnection(home, id, control, service, refresh)).token, { fetchImpl: oauthFetch });
      verified_account = { login: account.label, account_id: account.account_id };
    } else {
      const result = await readPluginIdentity(home, service, { kind: "saved", connection }, control);
      if (!result) throw connectorErrors["connector.connection.invalid"]("No standalone verification for this connection", { key: "workbench.connectors.error.check-in-use" });
      if (!result.ok) throw connectorReadFailure(result);
      verified_account = { login: result.login, ...(result.account_id ? { account_id: result.account_id } : {}) };
    }
    const records = preview ? await previewRead(home, connection, control) : {};
    control.current();
    return { ok: true, account: verified_account.login, verified_account, checked_at: new Date().toISOString(), ...records };
  });
}

// ---------------------------------------------------------------------------
// connector-candidate-check.ts
// ---------------------------------------------------------------------------

/**
 * A key checked before it is saved (§13.6 ④d, BL-1058): the key the person typed is asked of its service as it is, and nothing is written
 * until the service accepts it. A first key the service refuses leaves no connection; a replacement it refuses leaves the old key in use.
 * The candidate lives only in this request: it is not stored, logged, or kept with the check, and a refusal answers with the reader's code,
 * never the service's words (which could echo it back).
 */

/** The connection a replacement key is for, as read before the check: the check stops if it changes while the service answers. */
export interface CandidateTarget { connectionId: string; expectedRevision: string }

/** What a passed check read, kept with the connection once it is saved (the first check of that version, §13.2). */
export interface CandidateCheck { checked_at: string; scopes?: string[]; account?: { login: string; account_id?: string } }

/**
 * Where a replacement key may go (S-connector-candidate-key): a tenant's service is pinned to the site its connection was made for (BL-595), and a candidate
 * naming another site is refused here, before any request carries it. Read before the check sends anything.
 */
function assertCandidateDestination(home: string, serviceId: string, token: string, target: CandidateTarget | undefined): void {
  if (!target || !serviceTenant(serviceId, home)) return;
  const pinned = withConnectorConnections(home, store => {
    const row = store.require(target.connectionId, serviceId);
    if (row.updated_at !== target.expectedRevision) throw connectorErrors["connector.connection.invalid"]("Connection changed before key replacement", { key: "workbench.connectors.error.key-changed" });
    return store.targetOrigin(row.connection_id);
  });
  const named = connectionTenantOrigin(serviceId, { token }, home);
  if (!named) throw connectorErrors["connector.connection.invalid"]("Account site could not be verified", { key: "workbench.connectors.error.site-unconfirmed" });
  if (pinned && pinned !== named) throw connectorErrors["connector.connection.service_mismatch"]("Connection is pinned to another origin", { key: "workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", args: { pinned, origin: named } });
}

/**
 * Ask the service about a key that is not saved. Returns `null` for a key only the place that uses it can check (a model, image or MCP
 * bearer key). Throws the read's coded failure (`connector.read.*`, `connector.check.rate_limited`) when the service refuses the key,
 * fails, or asks to wait; the caller then writes nothing.
 */
export async function checkCandidateKey(home: string, input: { serviceId: string; token: string; target?: CandidateTarget },
  caller: { signal?: AbortSignal } = {}): Promise<CandidateCheck | null> {
  const { serviceId, token, target } = input;
  assertCandidateDestination(home, serviceId, token, target);
  const signal = caller.signal ?? new AbortController().signal;
  // A replacement stops when its connection changes (removed, renamed, another key put in) while the service is asked.
  const current = () => {
    signal.throwIfAborted();
    if (target && withConnectorConnections(home, store => store.get(target.connectionId), true)?.updated_at !== target.expectedRevision) {
      throw connectorErrors["connector.connection.invalid"]("Connection changed before key replacement", { key: "workbench.connectors.error.key-changed" });
    }
  };
  const control: ConnectorCallControl = { signal, current, beforeEffect: async () => current() };
  const candidate: AccountTarget = { kind: "candidate", token };
  const result = await readPluginIdentity(home, serviceId, candidate, control);
  current();
  if (!result) return null;
  if (!result.ok) throw connectorReadFailure(result);
  return { checked_at: new Date().toISOString(), ...(candidate.scopes ? { scopes: candidate.scopes } : {}), account: { login: result.login, ...(result.account_id ? { account_id: result.account_id } : {}) } };
}

/**
 * The passed check, kept as the first check of the version just saved, and the save's answer about it. Called right after the save, with
 * nothing awaited in between, so the version read is the one the check passed for.
 */
export function rememberCandidateCheck(home: string, connectionId: string, check: CandidateCheck) {
  const saved = withConnectorConnections(home, store => store.get(connectionId), true);
  if (saved?.auth_method === "token" && check.scopes) withConnectorProtocols(home, store => store.save({ connectionId, protocol: "token", serviceId: saved.service_id, grantedScopes: check.scopes }));
  const revision = saved?.updated_at;
  if (!revision || !rememberConnectorCheck(home, connectionId, { at: check.checked_at, revision, outcome: "connected", authorization: "verified",
    ...(check.account ? { account: check.account } : {}) })) return undefined;
  return { available: true as const, result: { connection_id: connectionId, ok: true, ...check } };
}

// ---------------------------------------------------------------------------
// connector-check-service.ts
// ---------------------------------------------------------------------------

interface ConnectorCheckControl { signal?: AbortSignal; beforeEffect?(): void | Promise<void>; assertCurrent?(): void }

/** All entrypoints verify through the protocol owner. Discovery never executes a business tool. */
export async function checkConnectorConnection(home: string, id: string, remember: ConnectorMcpDirectory["remember"], control: ConnectorCheckControl = {}) {
  const row = withConnectorConnections(home, store => store.require(id), "required");
  await control.beforeEffect?.(); requireSynchronous(control.assertCurrent?.()); control.signal?.throwIfAborted();
  // S-70: an account whose refresh the token endpoint refused stays marked until the person reconnects it or a forced refresh succeeds.
  // A check neither asks the service (the access token may still pass for a while, which would clear the mark) nor writes over the mark
  // when it fails for another reason; it answers that the account needs logging in again.
  if (row.auth_method === "oauth" && refreshRefused(home, row)) throw new ApiOAuthError("Account sign-in has expired", { key: "workbench.connectors.error.login-expired" }, row.service_id, true);
  const signal = control.signal;
  const provider = row.auth_method === "token" || row.auth_method === "cli" ? accountProviderGuard(await homeIntegrationRegistry(home), row) : undefined;
  const current = () => { requireSynchronous(control.assertCurrent?.()); signal?.throwIfAborted(); provider?.(); };
  current();
  let result: Awaited<ReturnType<typeof inspectMcpConnection | typeof inspectCliConnection | typeof inspectApiConnection>>;
  try {
    result = row.auth_method === "mcp"
      ? await inspectMcpConnection(home, id, { signal, beforeDispatch: control.beforeEffect, assertCurrent: control.assertCurrent })
      : row.auth_method === "cli"
        ? await inspectCliConnection(home, id, false, signal, control.beforeEffect)
        : await inspectApiConnection(home, id, false, signal, control.beforeEffect, undefined, current);
  } catch (error) {
    await control.beforeEffect?.(); current();
    // A refused refresh stays as it is whatever else went wrong: `rememberConnectorCheck` writes nothing over it (S-70).
    const retry_at = error instanceof ActionError && error.code === "connector.check.rate_limited" && typeof error.details?.retry_at === "string" ? error.details.retry_at : undefined;
    rememberConnectorCheck(home, id, { at: new Date().toISOString(), revision: row.updated_at, outcome: "failed",
      authorization: error instanceof ActionError && error.code === "connector.mcp.authorization" ? "required" : "unknown",
      ...(error instanceof ActionError ? { code: error.code } : {}), ...(retry_at ? { retry_at } : {}) });
    throw error;
  }
  await control.beforeEffect?.(); current();
  // A request elsewhere may have had its refresh refused while this check ran. `rememberConnectorCheck` below would already keep the mark;
  // asking again here is only so the person is told to log in again rather than seeing "检查期间连接已变化".
  if (row.auth_method === "oauth" && refreshRefused(home, row)) throw new ApiOAuthError("Account sign-in has expired", { key: "workbench.connectors.error.login-expired" }, row.service_id, true);
  const checked_at = new Date().toISOString();
  const protocol = row.auth_method === "mcp" ? withConnectorProtocols(home, store => store.get<StoredMcpConfiguration>(id), true) : null;
  if (!rememberConnectorCheck(home, id, { at: checked_at, revision: row.updated_at, outcome: "connected",
    authorization: row.auth_method === "none" || protocol?.mode === "none" ? "not-required" : "verified",
    ...("verified_account" in result ? { account: result.verified_account } : {}) })) throw connectorErrors["connector.connection.invalid"]("Connection changed during verification", { key: "workbench.connectors.error.check-changed" });
  if ("tools" in result) remember(id, result.tools, result.resources);
  return { connection_id: id, checked_at, ...result };
}

/** Enabling is already committed; an unsuccessful check must not pretend it undid that change. */
export async function verifyEnabledConnection(home: string, id: string, remember: ConnectorMcpDirectory["remember"], control: ConnectorCheckControl = {}) {
  try { return { available: true, result: await checkConnectorConnection(home, id, remember, control) }; }
  catch {
    control.signal?.throwIfAborted(); await control.beforeEffect?.(); requireSynchronous(control.assertCurrent?.());
    return { available: false, reason: readWorkbenchText("workbench.connectors.error.enabled-unverified") };
  }
}

// ---------------------------------------------------------------------------
// connector-plugin-requests.ts
// ---------------------------------------------------------------------------

// The Host's side of a plugin's `services.connections` (S0b-2, security invariants S-57 and S-69): which account a slot is bound to, the
// credential, the origins it may reach and the transport. The runtime client (packages/plugin-runtime `createPluginConnectionsClient`)
// has already checked the call, the permission, the slot and the request's shape before anything reaches here.

export const pluginRequestErrors = defineErrorCodes("connector.plugin_requests", {
  service_unknown: "invalid", origin_refused: "forbidden", connection_unavailable: "conflict",
  private_address: "forbidden", timeout: "timeout", too_large: "too_large", upstream: "upstream",
});

/**
 * The scope an installation slot's bindings live under (connector-host `pluginBindingScope` writes every plugin scope). `install_id` is
 * the installation identity (`installIdentity`: the plugin UUID), the same in every project and across uninstall/reinstall
 * (Decision 70 / SLIM-03), so a binding stays keyed to `plugin_uuid` until explicitly unbound by the person; another plugin never reads it.
 */
export function pluginSlotScope(install_id: string): string {
  return pluginBindingScope({ install_id });
}

/** A deleted project's `per_record` bindings, of every plugin (S-71); a Home that never saved an account has none. */
export function forgetProjectConnectionBindings(home: string, project_id: string): void {
  void closeProjectMcpSessions(home, project_id); // Its open MCP sessions close with it (C-09).
  if (hasConnectorsStore(home)) withConnectorConnections(home, store => store.forgetProjectBindings(project_id));
}

/** A target's scope: an installation slot's, or a `per_record` slot's, which is also the call's project's and the record's (S-71 provisional). */
export function targetScope(target: Pick<PluginConnectionTarget, "install_id" | "project_id" | "record_key">): string {
  return target.project_id === undefined && target.record_key === undefined ? pluginSlotScope(target.install_id)
    : pluginBindingScope({ install_id: target.install_id, project_id: target.project_id!, record_key: target.record_key! });
}

/** Response headers a plugin may see: no cookies, nothing that names the credential. */
const VISIBLE = new Set(["content-type", "content-language", "etag", "last-modified", "location", "retry-after", "cache-control", "date", "link"]);
const visibleHeader = (name: string) => VISIBLE.has(name) || name.startsWith("x-ratelimit-");
/** The refusals this Host made because an address resolved to this computer or a private network; a source pull reads them as setup (BL-1008). */
const privateAddressRefusals = new WeakSet<Error>();
const FAILURES: Record<PublicHttpsFailure, () => ActionError> = {
  private_address: () => {
    const error = pluginRequestErrors.private_address("Connection target is a private address", { key: "workbench.connectors.error.address-public" });
    privateAddressRefusals.add(error);
    return error;
  },
  timeout: () => pluginRequestErrors.timeout("Connection request timed out", { key: "common.error.timeout" }),
  too_large: () => pluginRequestErrors.too_large("Connection response exceeds the size limit", { key: "common.error.too-large" }),
  read: () => pluginRequestErrors.upstream("Connection response read failed", { key: "common.error.upstream" }),
  redirect: () => pluginRequestErrors.upstream("Connection redirect failed", { key: "common.error.upstream" }),
  connect: () => pluginRequestErrors.upstream("Account service connection failed", { key: "common.error.upstream" }),
};

export interface PluginConnectionsPortOptions {
  /** Only for tests: how names resolve, which addresses a connection may use (a local server) and that server. */
  readonly lookup?: PublicLookup;
  allowAddress?(address: string): boolean;
  readonly testServer?: PublicHttpsTestServer;
  /** Optional override for resolving a service's Manifest request profile (used in tests). */
  resolveService?(serviceId: string): ConnectorRequestService | undefined;
}

/**
 * Requests reach only the slot's service origins, exactly; a tenant's service only the origin its bound connection was pinned to when it was
 * made (BL-595), never unbound. An unbound slot sends nothing but what the plugin wrote; a bound slot whose account is gone, disabled,
 * disconnected, of another service, awaiting confirmation, pinned to another origin (or, for a tenant's service, to none), or of a kind whose secret the Host
 * cannot send, is refused rather than sent without it. The person's credential is added here and nowhere else, written as the registry
 * says for the kind of connection. A redirect is followed only where the request itself may go (`followWithin`), every hop checked again,
 * and the credential stays behind once a hop leaves the origin; one to anywhere else comes back as it is, unfollowed.
 * A 401 to a credential the Host can refresh (S-70 provisional: the service's `refresh: "host"` and real OAuth refresh material) is refreshed once
 * and the same request sent once more; a second 401 goes back to the plugin as it is, and so does the first one when there is no refresh
 * material. A failed refresh refuses the request. A GET or HEAD that hits a short break is sent again, at most twice (`send`).
 */
export function createPluginConnectionsPort(home: string, options: PluginConnectionsPortOptions = {}): PluginConnectionsPort {
  return {
    async request(target, dispatch) {
      if (target.service_kind === "source") throw pluginRequestErrors.service_unknown("Source slot is reserved for source reads", { key: "common.error.invalid" });
      const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
      if (!service) throw pluginRequestErrors.service_unknown("Service has no declared request origin", { key: "common.error.invalid" });
      const what = "Plugin slot", origin = reachable(service, dispatch.url, what);
      const connection = boundConnection(home, target, service, origin);
      return sendThrough(home, { service_id: target.service_id }, service, connection, dispatch, what, options);
    },
    describe(target) {
      if (target.service_kind === "source") return homeIntegrationRegistry(home).then(registry =>
        registry.hasSource(target.service_id) ? describeBinding(home, target, options) : { bound: false });
      return describeBinding(home, target, options);
    },
    release(target) {
      if (hasConnectorsStore(home)) withConnectorConnections(home, store => store.unbind(targetScope(target), target.plugin_id, target.slot_id));
    },
  };
}

/** One source call's account as the Host read it when the call began (`connector-source-pull.ts`), and the registry's scope for it. */
export interface SourceAccountCall {
  readonly connection_id: string;
  readonly service_id: string;
  /** Manifest-declared request profile (`origins` / `tenant` / `request_credential` / `refresh`) of the declaring integration. */
  readonly requestService?: ConnectorRequestService;
  /** Convenience fallback for tests that pass only `origins`. */
  readonly origins?: readonly string[];
  /** Manifest-declared read-only HTTP methods allowed on this source (`GET` | `HEAD` | `POST`; defaults to `["GET", "HEAD"]`). */
  readonly readMethods?: readonly IntegrationSourceReadMethod[];
  readonly install_id: string;
  granted(permission: string): boolean;
}

function requireAccountGrant(scope: Pick<SourceAccountCall, "granted">): void {
  if (!scope.granted(PLUGIN_CONNECTIONS_PERMISSION)) throw new ActionError("actions.forbidden", "Plugin lacks account request permission", { text_key: "workbench.connectors.error.account-grant", details: { permissions: [PLUGIN_CONNECTIONS_PERMISSION] } });
}

/**
 * The Host's side of a source call's account (S-95, C7): the connection the person chose for the source, which the pull read when it
 * began; nothing is looked up by slot and nothing is bound. The service's allowed origins, tenant domain, credential format and refresh
 * policy come exclusively from the declaring integration's Manifest (C-04). Everything else is a slot's rule: only declared origins,
 * only public addresses, redirects followed only where the request itself may go, and a connection that is gone, disabled, disconnected,
 * of another service or awaiting confirmation is refused. The integration's installation
 * must hold `connections:use`, asked on every use.
 */
export function sourceAccountRequests(home: string, call: SourceAccountCall, options: PluginConnectionsPortOptions = {}): SourceAccountPort {
  const service: ConnectorRequestService | undefined = options.resolveService
    ? options.resolveService(call.service_id)
    : call.requestService
      ?? (call.origins?.length ? { origins: [...call.origins], credential: { token: "bearer" }, refresh: "none" } : undefined);
  const allowedMethods = call.readMethods?.length ? new Set<string>(call.readMethods) : null;
  const granted = () => requireAccountGrant(call);
  return {
    async request(dispatch) {
      granted();
      if (allowedMethods) {
        if (!allowedMethods.has(dispatch.method)) throw new ActionError("plugin.connections_read_only", "Source request method is not allowed", { text_key: "common.error.forbidden" });
      } else {
        assertSourceAccountMethod(dispatch.method);
      }
      if (!service) throw pluginRequestErrors.service_unknown("Service has no declared request origin", { key: "common.error.invalid" });
      const what = "Source account", origin = reachable(service, dispatch.url, what);
      // A Home that has never saved an account has no connection to name; reading must not create its registry.
      if (!hasConnectorsStore(home)) throw pluginRequestErrors.connection_unavailable("Source account is unavailable", { key: "workbench.connectors.error.source-account" });
      const connection = withConnectorConnections(home, store => usableConnection(home, store, call.connection_id, call.service_id, service, origin));
      // The integration stopping (its instance let go, its permission turned off) is the call losing its authority, asked again at every
      // check the request makes after this, so a refresh still out when it stops keeps nothing of the answer (RAC-2463).
      const checked: PluginConnectionDispatch = { ...dispatch, current: () => { dispatch.current(); granted(); },
        beforeEffect: async () => { await dispatch.beforeEffect(); granted(); } };
      const lifetime = createExecutionLifetime({ signal: checked.signal,
        watch: { check: granted, subscribe: changed => onHomePermissionRevoked(home, changed) } });
      try {
        const response = await lifetime.wait(sendThrough(home, call, service, connection, { ...checked, signal: lifetime.signal }, what, options));
        lifetime.assertActive();
        checked.current();
        return response;
      } finally { lifetime.dispose(); }
    },
    describe() {
      granted();
      if (!hasConnectorsStore(home)) return { bound: true, state: "disconnected" };
      return withConnectorConnections(home, store => {
        const connection = store.get(call.connection_id);
        if (!connection || store.addressChange(connection)) return { bound: true, state: "disconnected" as const };
        const matchesService = connection.service_id === call.service_id;
        const state = matchesService ? shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) : "disconnected";
        const origin = matchesService && service?.tenant ? store.targetOrigin(connection.connection_id) : null;
        const isOAuth = matchesService && connection.auth_method === "oauth";
        const rawOAuthContext = isOAuth ? apiOAuthContext(home, connection.connection_id) : undefined;
        const safeContext = rawOAuthContext ? safePublicOAuthContext(rawOAuthContext) : undefined;
        return {
          bound: true, display_name: connection.display_name, state,
          ...(origin ? { origin } : {}),
          ...(isOAuth ? { auth_method: "oauth" as const } : {}),
          ...(safeContext ? { auth_context: safeContext } : {}),
        };
      }, true) ?? { bound: true, state: "disconnected" };
    },
  };
}

// 词表：守 C-02；仅作为单向过滤剔除敏感键名，从不放行凭据。
const SENSITIVE_OAUTH_CONTEXT_KEY = /(?:token|secret|password|passwd|credential|authorization|cookie|private[_-]?key|api[_-]?key)/iu;

/** Keep only non-secret OAuth routing metadata (e.g. `team_id`, `org`, `cloud_id`, `workspace_id`) for `control.account.describe()`. */
function safePublicOAuthContext(raw: Readonly<Record<string, string>>): Record<string, string> | undefined {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "auth_method" || typeof value !== "string" || !value || SENSITIVE_OAUTH_CONTEXT_KEY.test(key)) continue;
    safe[key] = value;
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

/** The request's origin when the service may reach it; a tenant's service any of its own sites, the account's pinned one checked later. */
function reachable(service: ConnectorRequestService, url: URL, what: string): string {
  const origin = url.origin, tenant = service.tenant;
  if (tenant ? !origin.endsWith(`.${tenant.domain}`) : !service.origins.includes(origin)) {
    throw pluginRequestErrors.origin_refused(`${what} request origin is not allowed`, tenant
      ? { key: "workbench.connectors.error.tenant-domain", args: { domain: tenant.domain } }
      : { key: "workbench.connectors.error.service-origins", args: { origins: listArg(service.origins) } });
  }
  return origin;
}

export function matchesDeliveryPath(template: string, url: URL): boolean {
  const segments = (path: string) => {
    try { return decodeURIComponent(path).replace(/\/$/u, "").split("/"); }
    catch { throw new ActionError("plugin.connections_read_only", "Invalid request path", { text_key: "common.service.forbidden" }); }
  };
  const parts = segments(url.pathname);
  // C-08: a different query cannot turn a delivery endpoint into a read.
  const expected = segments(template.split("?", 1)[0]!);
  return parts.length === expected.length && expected.every((segment, i) => segment.startsWith("{") || segment === parts[i]);
}

type AccountReader = Pick<SourceAccountCall, "service_id" | "readMethods">;

/** Identity and feed readers can share a GraphQL endpoint with actions. A slot has no reader grant. */
function readerQuery(reader: AccountReader, dispatch: PluginConnectionDispatch) {
  if (dispatch.method !== "POST" || !reader.readMethods?.includes("POST") || !dispatch.body) return false;
  let query: unknown;
  try { query = JSON.parse(dispatch.body)?.query; } catch { return false; }
  return isGraphqlRead(query) && dispatch.body === JSON.stringify({ query });
}

/** Slots cannot use an upgraded grant or a pasted token of unknown scope to write. */
function checkAccountRead(home: string, reader: AccountReader, connection: Pick<ConnectorConnectionRecord, "connection_id" | "auth_method">,
  dispatch: PluginConnectionDispatch) {
  const service = integrationRegistryFor(home).connectionService(reader.service_id);
  if (!service) return;
  const write = dispatch.method !== "GET" && dispatch.method !== "HEAD";
  const additional = service.declaration.additional_scopes;
  const tokenWrite = write && !reader.readMethods && connection.auth_method === "token";
  if (!additional?.length && !write) return;
  const granted = withConnectorProtocols(home, store => store.get(connection.connection_id)?.grantedScopes, true);
  const restricted = granted === undefined ? tokenWrite : granted.some(scope => additional?.includes(scope));
  if (!restricted && (!write || readerQuery(reader, dispatch))) return;
  const check = (url: URL) => {
    const delivery = service.sendRequests.some(({ method, path }) => method === dispatch.method && matchesDeliveryPath(path, url));
    if (restricted && write || delivery) {
      throw new ActionError("plugin.connections_read_only", "Use a confirmed action to write with this account", { text_key: "common.service.forbidden" });
    }
  };
  check(dispatch.url);
  return check;
}

/**
 * Where a redirect of a request sent to `sentTo` may lead (a refusal here means the redirect comes back as it is, unfollowed): for a tenant's service, or an account pinned to its site, nowhere but that same
 * origin (a gateway's included), so a redirect never widens the pin; otherwise any origin the service may reach.
 */
function followWithin(service: ConnectorRequestService, pinned: string | null, sentTo: URL, what: string, checkRead?: (url: URL) => void): (next: URL) => void {
  return next => {
    checkRead?.(next);
    if (service.tenant || pinned !== null) {
      if (next.origin !== sentTo.origin) throw pluginRequestErrors.origin_refused(`${what} redirect leaves the bound origin`, { key: "workbench.connectors.error.account-origin", args: { origin: sentTo.origin } });
    } else reachable(service, next, what);
  };
}

function refuseCredentialHeaders(service: ConnectorRequestService, dispatch: PluginConnectionDispatch) {
  // Refuse plugin-supplied headers matching any custom `{ header }` credential scheme declared on this service, even on unbound
  // slots or alongside OAuth (C-02, S-57, S-69, S-95).
  // A caller cannot change the method the Host approved for this credential.
  const reserved = new Set(METHOD_OVERRIDE_HEADERS);
  for (const scheme of Object.values(service.credential)) {
    if (scheme && typeof scheme === "object" && "header" in scheme) {
      reserved.add(scheme.header.toLowerCase());
    }
  }
  for (const name of Object.keys(dispatch.headers)) {
    if (reserved.has(name.toLowerCase())) throw new ActionError("plugin.connections_request_invalid", "Reserved request header supplied", { text_key: "common.error.invalid" });
  }
}

/** Sends with the connection's credential (refreshed once on a 401 the Host can refresh), or as the plugin wrote it when there is none. */
async function sendThrough(home: string, reader: AccountReader, service: ConnectorRequestService, connection: UsableConnection | null,
  dispatch: PluginConnectionDispatch, what: string, options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  refuseCredentialHeaders(service, dispatch);
  const { service_id } = reader;
  const origin = dispatch.url.origin, tenant = service.tenant;
  if (connection === null) {
    if (tenant) throw pluginRequestErrors.origin_refused("Tenant request requires an account", { key: "common.service.account-choice" });
    return send(dispatch, undefined, followWithin(service, null, dispatch.url, what), options, []);
  }
  const { connection_id, auth_method, revision, pinned } = connection, scheme = service.credential[auth_method]!;
  const checkRead = checkAccountRead(home, reader, connection, dispatch);
  const exchange = auth_method === "token" && integrationRegistryFor(home).connectionService(service_id)?.declaration.card?.credential?.exchange;
  return withConnectorRequest(home, connection_id, dispatch.signal, async signal => {
    // The token, refreshed or not, stays here: a refusal names no credential, and the refreshed token is not in the answer.
    const current = () => { signal.throwIfAborted(); dispatch.current(); };
    const control = { signal, current, beforeEffect: async () => { current(); await dispatch.beforeEffect(); current(); } };
    let refused = false;
    const access = async <T>(read: Promise<T>): Promise<T> => {
      try { return await read; }
      catch {
        // The connection was usable when this request began (`usableConnection`), so a refresh refusal found now is this request's (S-70).
        refused = refreshRefused(home, { connection_id, updated_at: revision });
        await control.beforeEffect(); current(); throw pluginRequestErrors.connection_unavailable("Bound account requires reauthorization", { key: "workbench.connectors.error.reconnect" });
      }
    };
    // An OAuth connection to a gateway service goes to the gateway of the site it was authorized for; the credential as its scheme writes it.
    const sendWith = async ({ token, authExtras }: { token: string; authExtras?: Record<string, string> }) => {
      const url = tenant?.gateway && auth_method === "oauth" ? gatewayUrl(tenant, service_id, dispatch.url, origin, authExtras) : dispatch.url;
      const attachPartsHeader = (target: URL, targetHeaders: Record<string, string>, parts: ReturnType<typeof tokenParts>) => {
        if (!parts.header) return;
        const { header: name, query, value } = parts.header;
        if (Object.hasOwn(dispatch.headers, name) || target.searchParams.has(query)) {
          throw new ActionError("plugin.connections_request_invalid", "Account credential supplied by the caller", { text_key: "common.error.invalid" });
        }
        targetHeaders[name] = value;
        target.searchParams.set(query, value);
      };
      if (exchange) {
        const parts = tokenParts(service_id, token, home);
        const result = await exchangeCredential(home, connection_id, { ...dispatch, ...control }, exchange, parts.username!, parts.token);
        if ("status" in result) return result;
        const target = new URL(dispatch.url);
        const header = exchange.as_query ? queryCredential(target, exchange.as_query, result.token) : credentialHeader(scheme, { token: result.token });
        attachPartsHeader(target, header, parts);
        return sendOnce({ ...dispatch, ...control, url: target }, header, undefined, options, [parts.token, result.token, ...(parts.header ? [parts.header.value] : [])]);
      }
      let header: Record<string, string>, parts: ReturnType<typeof tokenParts>, target: URL;
      try {
        if (!url) throw new Error("no gateway");
        parts = auth_method === "token" ? tokenParts(service_id, token, home) : { token };
        target = new URL(url);
        header = credentialHeader(scheme, parts);
      } catch { throw pluginRequestErrors.connection_unavailable("Bound account lacks required request metadata", { key: "workbench.connectors.error.reconnect" }); }
      attachPartsHeader(target, header, parts);
      return send({ ...dispatch, ...control, url: target }, header, followWithin(service, pinned, target, what, checkRead), options, [parts.token, ...(parts.header ? [parts.header.value] : [])]);
    };
    const answer = async (): Promise<PluginConnectionResponse> => {
      const first = await sendWith(await access(resolveApiConnection(home, connection_id, control, service_id, false, options)));
      if (first.status !== 401 || service.refresh !== "host" || auth_method !== "oauth") return first;
      const refreshed = await access(resolveApiConnection(home, connection_id, control, service_id, "if_available", options));
      if (refreshed === null) return first;
      // Once: the resend asks the call again after its own DNS (`beforeEffect`), so a call that ended meanwhile sends nothing more.
      return sendWith(refreshed);
    };
    let response: PluginConnectionResponse;
    try { response = await answer(); }
    catch (error) {
      await noteRequest(home, connection_id, revision, refused ? { kind: "failed", failure_class: "reauth" } : useOfError(error), "unknown", control);
      throw error;
    }
    await noteRequest(home, connection_id, revision, useOfStatus(response.status), response.status < 400 ? "succeeded" : "failed", control);
    return response;
  });
}

/**
 * A plugin's request is a use of the connection (ASC-58): a failure, or the first request that goes through after some, is remembered as
 * the connection's last call, named by the plugin action it runs in. One made outside a plugin action (a kept job, a scene callback, a
 * sandboxed pull answered through the broker) has no action to name and is not remembered. The call is asked again before anything is
 * written; one that ended meanwhile writes nothing, and nothing here changes what the plugin gets back.
 */
async function noteRequest(home: string, connection_id: string, revision: string, use: ConnectionUse, outcome: "succeeded" | "failed" | "unknown",
  control: { beforeEffect(): Promise<void> }): Promise<void> {
  if (use.kind === "skipped") return;
  const scope = currentPluginInvocation(), action = scope && "definition" in scope ? scope.caller.current_action : undefined;
  if (!scope || !action) return;
  try {
    if (use.kind !== "failed" && !inRun(withConnectorObservations(home, store => store.read(connection_id).call), revision)) return;
    await control.beforeEffect();
    recordConnectionUse(home, connection_id, revision, { action, actor_id: scope.caller.actor_id, project_id: scope.caller.project_id ?? null,
      ...(scope.caller.call_id ? { call_id: scope.caller.call_id } : {}) }, outcome, use, false);
  } catch { /* the call ended or its observation could not be written: the plugin's answer stays what it was */ }
}

/**
 * Whether the slot has an account, its name and how it stands, and for a tenant's service the origin its requests go to; never the
 * connection's id or anything about its credential.
 */
function describeBinding(home: string, target: PluginConnectionTarget, options: PluginConnectionsPortOptions = {}): PluginConnectionDescription {
  if (!hasConnectorsStore(home)) return { bound: false };
  const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    if (!connection) return { bound: false };
    if (store.addressChange(connection)) return { bound: true, state: "disconnected" };
    const state = connection.service_id === target.service_id ? shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) : "disconnected";
    const origin = service?.tenant ? store.targetOrigin(connection.connection_id) : null;
    const needsReconnect = state === "connected" && !origin && Boolean(service?.tenant);
    return { bound: true, display_name: connection.display_name, state: needsReconnect ? "reauth_required" : state, ...(origin ? { origin } : {}) };
  }, true) ?? { bound: false };
}

/**
 * Who may use an installation slot's account (S-71, specs/unified-partition-plugins §4.2 第 5 条, batch 108): the slot is the person's own,
 * the same in every partition, so only the person on this machine, the personal assistant acting for them, a workflow they run, and the
 * plugin's own work (its start, its background jobs, its own calls) use it. A project Agent, an MCP client, another plugin's call or a
 * delegated call is refused before the account is read; it binds an account in that partition's own record slot instead.
 */
export function mayUseInstallationSlot(install_id: string): boolean {
  const invocation = currentPluginInvocation();
  if (invocation === undefined || "job" in invocation) return true;
  const caller = invocation.caller;
  if (overviewReaderKind(caller) !== null) return true;
  if (caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.delegated_by !== undefined || caller.host_plugin || caller.calling_plugin_uuid) return false;
  return caller.audience === "workflow" || caller.audience === "plugin" && caller.plugin_install_id === install_id;
}

/** The connection bound to this installation's slot, `null` when none is; refuses one that cannot be used as it is. */
function boundConnection(home: string, target: PluginConnectionTarget, service: ConnectorRequestService, origin: string)
  : UsableConnection | null {
  if (target.project_id === undefined && target.record_key === undefined && !mayUseInstallationSlot(target.install_id))
    throw pluginRequestErrors.connection_unavailable("Personal connection is not available in this partition", { key: "workbench.connectors.error.personal-only" });
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!hasConnectorsStore(home)) return null;
  return withConnectorConnections(home, store => {
    const binding = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return binding ? usableConnection(home, store, binding.connection_id, target.service_id, service, origin) : null;
  }, true) ?? null;
}

/** A bound account awaiting the person's confirmation cannot even send an anonymous request. */
function usableConnection(home: string, store: ConnectorConnectionStore, connection_id: string, service_id: string, service: ConnectorRequestService, origin: string)
  : UsableConnection {
  const connection = store.get(connection_id);
  const usable = connection && connection.service_id === service_id && shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) === "connected"
    && (connection.auth_method === "token" || connection.auth_method === "oauth") && service.credential[connection.auth_method] !== undefined;
  if (!usable) throw pluginRequestErrors.connection_unavailable("Bound account is no longer available", { key: "common.service.account-unavailable" });
  const pinned = store.targetOrigin(connection.connection_id);
  // A tenant's connection saved before its origin was pinned (BL-595) is usable again once the person connects it again.
  if (service.tenant && pinned === null) throw pluginRequestErrors.connection_unavailable("Bound account has no recorded site", { key: "workbench.connectors.error.site-unconfirmed" });
  if (pinned !== null && pinned !== origin) throw pluginRequestErrors.connection_unavailable("Request does not match the bound origin", { key: "workbench.connectors.error.account-origin", args: { origin: pinned } });
  return { connection_id: connection.connection_id, auth_method: connection.auth_method as "token" | "oauth", revision: connection.updated_at, pinned };
}

/** A connection a request may use, and the version of it the request began with. */
interface UsableConnection { connection_id: string; auth_method: "token" | "oauth"; revision: string; pinned: string | null }

/**
 * A short break is ridden out (ASC-53) for a request that changes nothing: a GET or HEAD that could not connect, timed out, or got a 502, 503 or
 * 504 is sent again at most twice, after 0.5 s and then 2 s, one at a time. Each resend leaves only after `sendPublicHttps` has asked the call
 * again (`beforeEffect`), so a call cancelled, revoked or stopped meanwhile sends nothing more, and the wait itself ends with the call. A write
 * is never resent: whether it took effect may be unknown (`actions.outcome_unknown`), and that is for its caller to check first. A rate limit
 * (429) goes back to the plugin as it is, with the service's `retry-after`.
 */
const RESEND_AFTER_MS = [500, 2_000] as const;
const TRANSIENT_STATUS = new Set([502, 503, 504]);
const TRANSIENT_FAILURE = new Set(["connector.plugin_requests.timeout", "connector.plugin_requests.upstream", "actions.outcome_unknown"]);

async function send(dispatch: PluginConnectionDispatch, credential: Record<string, string> | undefined, check: (next: URL) => void,
  options: PluginConnectionsPortOptions, secrets: string[]): Promise<PluginConnectionResponse> {
  const resendable = dispatch.method === "GET" || dispatch.method === "HEAD";
  for (let attempt = 0; ; attempt++) {
    const wait = resendable ? RESEND_AFTER_MS[attempt] : undefined;
    try {
      const response = await sendOnce(dispatch, credential, check, options, secrets);
      if (wait === undefined || !TRANSIENT_STATUS.has(response.status)) return response;
    } catch (error) {
      if (wait === undefined || !(error instanceof ActionError && TRANSIENT_FAILURE.has(error.code))) throw error;
    }
    await pause(wait, undefined, { signal: dispatch.signal });
  }
}

async function sendOnce(dispatch: PluginConnectionDispatch, credential: Record<string, string> | undefined, check: ((next: URL) => void) | undefined,
  options: PluginConnectionsPortOptions, secrets: string[], reader?: ReaderTarget["kind"], action?: AccountAction): Promise<PluginConnectionResponse> {
  const headers = { "user-agent": "Molis-Work", ...dispatch.headers, ...credential };
  const body = action?.upload ?? dispatch.body;
  const response = await sendPublicHttps({ url: dispatch.url, method: dispatch.method, headers, body,
    signal: dispatch.signal, beforeEffect: dispatch.beforeEffect, current: dispatch.current, redirect: check ? { check, credentials: Object.keys(credential ?? {}) } : "manual",
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.allowAddress ? { allowAddress: options.allowAddress } : {}), ...(options.testServer ? { testServer: options.testServer } : {}),
    failure: (reason, _detail, outcome) => {
      if (outcome === "unknown" && (check || dispatch.method !== "GET" && dispatch.method !== "HEAD")) {
        return check ? new ActionError("actions.outcome_unknown", "Account request dispatched without a reliable result", { text_key: "common.service.unknown" })
          : serviceOutcomeUnknown();
      }
      return FAILURES[reason]();
    } }, action?.material ? "material" : reader);
  const declaration = action?.declaration;
  const cursor = declaration?.cursor;
  const cursorHeader = cursor && "header" in cursor ? cursor.header.toLowerCase() : undefined;
  const visible: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) if (typeof value === "string" && (visibleHeader(name) || !check && name === "x-oauth-scopes" || name === declaration?.response_header?.toLowerCase() || name === cursorHeader)) visible[name] = value;
  const sent = [...secrets, ...Object.values(credential ?? {}).map(value => value.replace(/^(?:Basic|Bearer|Bot) /u, ""))];
  if (sent.some(secret => [response.body, ...Object.values(visible)].some(value => credentialEcho(value, secret))))
    throw pluginRequestErrors.upstream("Service response contains credentials", { key: "common.error.upstream" });
  // RFC 6750 §3.1. A generic 403 alone says nothing about the missing grant.
  if (response.status === 403 && action?.scopeRefused) {
    const challenge = response.headers["www-authenticate"];
    if (typeof challenge === "string" && /^Bearer\s/iu.test(challenge) && /(?:\s|,)error="insufficient_scope"(?:\s|,|$)/u.test(challenge)) action.scopeRefused();
  }
  let result = response.body;
  if (response.status >= 200 && response.status < 300) {
    if (action?.material) {
      // Only a complete download is an original. A pending or partial response is not a file.
      if (response.status !== 200) throw pluginRequestErrors.upstream("Expected a complete file", { key: "common.error.upstream" });
      result = JSON.stringify(await action.material(response.bytes!));
    } else if (declaration?.response === "text") result = JSON.stringify(result);
    else if (declaration?.response === "empty") {
      if (result) throw pluginRequestErrors.upstream("Expected an empty response", { key: "common.error.upstream" });
      result = "null";
    }
  }
  return { status: response.status, headers: visible, body: result, authenticated: credential !== undefined };
}

// ---------------------------------------------------------------------------
// connector-source-pull.ts
// ---------------------------------------------------------------------------

// The Host's side of `services.sourcePull.connector` (FI-4 step 4c-4, S-97 provisional): the account of a source is the one the person bound
// to the plugin's `per_record` slot for that source, read here and nowhere else; the integration is the Home registry's. The integration
// sends through that account only with the call's own `control.account` (S-95, C7), the same object for a driver of the Host's build and
// an installed package: the Host adds the credential, the integration never holds it. The plugin gets the events the provider returned
// and never a connection or a reference.

export const connectorSourcePullErrors = defineErrorCodes("connector.source_pull", { integration_unavailable: "invalid", connection_changed: "conflict",
  provider_failed: "unavailable", provider_invalid: "invalid" });

export interface ConnectorSourcePortOptions {
  readonly partitionId?: string;
  readonly home: string;
  readonly registry: () => Promise<IntegrationRegistry>;
  /** Only for tests: how the source account's requests resolve names and which local server they may reach. */
  readonly requests?: PluginConnectionsPortOptions;
}

/** The account-bound source adapters read a service through its API. A tool endpoint or CLI session uses another reader. */
export const supportsAccountSource = (account: Pick<ConnectorConnectionRecord, "auth_method">) =>
  account.auth_method === "token" || account.auth_method === "oauth";

/** What the registry is asked with when no account is involved: the adapter and the integration's identity do not depend on one. */
const noAccount = (source_id: string): IntegrationSourceBinding => ({ source_id, connection_id: null, credential_ref: null, config: {} });
/** Names the platform reads from the account; the Runtime client refuses them, and a Host asked anyway drops them. */
const RESERVED = new Set(["token_refs", "connection_id", "credential_ref", "config"]);

export function accountSources(options: ConnectorSourcePortOptions): Omit<PluginConnectorPort, "configure" | "pullConfigured"> {
  const { home } = options;
  const requireSource = (registry: IntegrationRegistry, integration_id: string, service_id: string) => {
    const entry = registry.integration(integration_id);
    if (!entry || entry.declaration.kind !== "source" || entry.declaration.setup || entry.declaration.service_id !== service_id
      || !acceptsAccounts(registry.connectionService(service_id))) {
      throw connectorSourcePullErrors.integration_unavailable("Integration is not a source for this slot", { key: "common.error.invalid" });
    }
  };
  return {
    async catalog() {
      const registry = await options.registry();
      return registry.listIntegrations("source", options.partitionId).flatMap(({ declaration: { integration_id, service_id, setup, title, presentation } }) => {
        const service = registry.connectionService(service_id);
        if (!service || (!setup && !acceptsAccounts(service))) return [];
        const { word } = service;
        return [{ ...catalogLabel(service), service_id, integration_id, category: service.declaration.category, presentation,
          title: word(title ?? service.declaration.title),
          ...(setup ? { setup: { target: setup.target, fields: setup.fields.map(field => ({ ...field, label: word(field.label) })),
            presets: setup.presets?.map(item => ({ id: item.id, values: item.values, label: word(item.label),
              group: item.group && word(item.group), limitations: item.limitations?.map(word) })) } } : {}) }];
      });
    },
    async open(service_id, integration_id) {
      const registry = await options.registry();
      requireSource(registry, integration_id, service_id);
      return (await registry.bind(integration_id, "source", noAccount("-"), undefined, options.partitionId)).signal_adapter.adapter;
    },
    async pull(target, request, run) {
      const registry = await options.registry(), source_id = target.record_key!;
      requireSource(registry, request.integration_id, target.service_id);
      run.current();
      const source = pullClass(request.cursor, request.intent);
      const account = accountOf(home, target);
      if (!account) {
        const receipt = refusal(request.integration_id);
        recordPull(home, target, null, request.integration_id, source, receipt);
        return receipt;
      }
      const marker = markerOf(account);
      // Register synchronously after reading the binding, before the first wait. A slot's ABA cannot revive this controller.
      return withConnectorRequest(home, account.connection_id, run.signal, async signal => {
        // Pin the account rights to the same installation we are about to bind, across every subsequent await.
        const scope = registry.sourceAccount(request.integration_id, target.project_id ?? undefined);
        if (!scope) throw connectorSourcePullErrors.integration_unavailable("Source integration is unavailable", { key: "workbench.connectors.error.source-unavailable" });
        const current = () => {
          signal.throwIfAborted(); run.current();
          requireSource(registry, request.integration_id, target.service_id);
          const now = accountOf(home, target);
          if (!now || markerOf(now) !== marker) throw connectorSourcePullErrors.connection_changed("Account changed during source pull", { key: "workbench.connectors.error.source-changed" });
        };
        const integration = await registry.bind(request.integration_id, "source", bindingOf(account, source_id, request.settings), run.retainProvider, target.project_id ?? undefined);
        // The provider's driver is called directly: the call's own signal ends it, and the Host adds no clock of its own. A cancelled pull
        // answers at once even when a driver is slow to notice its signal; whatever it returns later goes nowhere.
        const driver = integration.connector_driver, started_at = new Date().toISOString();
        await run.beforeEffect(); current();
        // What the call's own checks refuse passes through as it is; anything else a driver throws is the provider's and may carry what it
        // was sent (a token, a URL with credentials), so it leaves only as a fixed failure (C-02).
        const ours = new WeakSet<object>();
        const owned = <T>(step: () => T): T => {
          try {
            return step();
          } catch (error) {
            if (error && typeof error === "object") ours.add(error);
            throw error;
          }
        };
        const call = { signal, current: () => owned(current),
          beforeEffect: async () => {
            owned(current);
            try {
              await run.beforeEffect();
            } catch (error) {
              owned(() => { throw error; });
            }
            owned(current);
          } };
        const accountClient = sourceAccountClientForScope(home, scope, account.connection_id, call, options.requests);
        // The Host refusing the declared origin because it resolves to this computer or a private network is the source's setup, not a
        // passing fault: noted here, on the Host's own side of the account, however the driver then fails (BL-1008).
        let addressRefusal: Extract<ConnectorPullReceipt["result"], { ok: false }> | undefined;
        const control = { ...call, account: Object.freeze({ ...accountClient,
          async request(input: Parameters<SourceAccountClient["request"]>[0]) {
            try {
              return await accountClient.request(input);
            } catch (error) {
              if (error instanceof Error && privateAddressRefusals.has(error)) {
                addressRefusal = { ok: false, mode: "live", failure: "configuration", message: readWorkbenchText("workbench.connectors.error.private-source"), action: readWorkbenchText("workbench.connectors.error.public-source") };
              }
              throw error;
            }
          } }) };
        const poll = () => runWithMolisWorkHome(home, () => untilAborted(driver.poll({ cursor: structuredClone(request.cursor), intent: { ...request.intent } }, control), signal));
        // The integration stopping while the pull is out (switched off, uninstalled, its instance let go) ends the pull as the integration
        // being gone, whichever way its driver then fails or answers: nothing of the answer is kept (RAC-2463).
        const stopped = () => connectorSourcePullErrors.integration_unavailable("Source integration stopped during pull", { key: "workbench.connectors.error.source-stopped" });
        let result: ConnectorPullReceipt["result"];
        try { result = source ? await withObservationSource(source, poll) : await poll(); }
        catch (error) {
          if (signal.aborted) throw signal.reason;
          if (error && typeof error === "object" && ours.has(error)) throw error;
          if (!scope.live()) throw stopped();
          if (!addressRefusal) {
            hostLog.warn("connections", "source_pull_provider_failed", undefined, { driver_id: driver.driver_id });
            throw connectorSourcePullErrors.provider_failed("Untrusted source pull result", { key: "workbench.connectors.error.source-failed" });
          }
          result = addressRefusal;
        }
        await run.beforeEffect(); current();
        if (!scope.live()) throw stopped();
        assertProviderEvents(result);
        // Providers may return a failed result instead of throwing the account error. Keep the Host's reason in either case.
        if (!result.ok && addressRefusal) result = addressRefusal;
        const receipt: ConnectorPullReceipt = { receipt_id: `connector-receipt-${randomUUID()}`, driver_id: driver.driver_id, started_at, completed_at: new Date().toISOString(),
          result: structuredClone(result) };
        recordPull(home, target, account.connection_id, request.integration_id, source, receipt);
        return receipt;
      }, { scope_id: targetScope(target), plugin_id: target.plugin_id, slot_id: target.slot_id });
    },
    async adapt(target, integration_id, event) {
      const registry = await options.registry();
      requireSource(registry, integration_id, target.service_id);
      const adapter = (await registry.bind(integration_id, "source", noAccount(target.record_key!), undefined, target.project_id ?? undefined)).signal_adapter;
      return adapter.toSignalDraft(event, { project_id: target.project_id!, source_id: target.record_key! });
    },
    async accounts(service_ids) {
      const registry = await options.registry();
      const pullable = new Set(registry.listIntegrations("source", options.partitionId)
        .filter(({ declaration }) => !declaration.setup && acceptsAccounts(registry.connectionService(declaration.service_id)))
        .map(entry => entry.declaration.service_id));
      const bound = hasConnectorsStore(home)
        ? withConnectorConnections(home, store => new Set(service_ids.filter(id => pullable.has(id) && store.list(id).some(row => row.enabled
          && supportsAccountSource(row)
          && shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) === "connected"))), true) ?? new Set<string>()
        : new Set<string>();
      return Object.fromEntries(service_ids.map(id => {
        const service = registry.connectionService(id);
        return [id, { bound: bound.has(id), pullable: pullable.has(id), title: service ? service.word(service.declaration.title) : id }];
      }));
    },
  };
}

/** A provider's events are plugin code's output: each must name itself and its times and carry an object, or the whole pull is not taken. */
export function assertProviderEvents(result: ConnectorPullReceipt["result"]): void {
  if (!result || typeof result !== "object") throw connectorSourcePullErrors.provider_invalid("Missing source pull result", { key: "workbench.connectors.error.source-failed" });
  if (!result.ok) return;
  const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const when = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
  if (!Array.isArray(result.events) || !result.events.every(event => event && typeof event === "object" && text(event.raw_event_id) && text(event.provider_dedupe_id)
    && (event.occurred_at === null || when(event.occurred_at)) && when(event.observed_at) && event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload))) {
    throw connectorSourcePullErrors.provider_invalid("Invalid events in source pull result", { key: "workbench.connectors.error.source-failed" });
  }
}

/** The pending call, or the signal's reason as soon as it is aborted. */
export function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  pending.catch(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

/**
 * What a pull reads (design §3): with no cursor, what the account already held when the source was first connected; with a rebuilt cursor,
 * the changes a break missed, at their own times. Neither is new work done now, so neither may count as it. Any other pull is real.
 */
function pullClass(cursor: unknown, intent: Readonly<Record<string, unknown>> | undefined): ObservationOwnerSourceClass | undefined {
  if (cursor === null || cursor === undefined) return "first_read";
  return intent?.sync_mode === "rebuild_cursor" ? "catch_up" : undefined;
}

/** One pull from a bound account as a work record, in the call that asked for it; what the plugin made of the events is the plugin's. */
function recordPull(home: string, target: PluginConnectionTarget, connectionId: string | null, integrationId: string, source: ObservationOwnerSourceClass | undefined,
  receipt: Pick<ConnectorPullReceipt, "driver_id" | "started_at" | "completed_at" | "result">): void {
  const live = liveObservation(home), call_id = currentCallId(), { result } = receipt;
  if (!live) return;
  try {
    live.sink("connections").bind({ kind: "background", entry: "background", actor_id: `plugin:${target.plugin_id}`, project_id: target.project_id ?? null,
      install_id: target.install_id, ...(call_id ? { call_id } : {}) }).record({ fact: "connections.pull", outcome: result.ok ? "succeeded" : "failed",
      occurred_at: receipt.started_at, ...(source ? { source_class: source } : {}),
      subjects: [{ kind: "source", id: target.record_key ?? "" }, ...(connectionId ? [{ kind: "connection", id: connectionId }] : [])],
      detail: { integration_id: integrationId, driver_id: receipt.driver_id, mode: result.mode, completed_at: receipt.completed_at,
        ...(result.ok ? { events: result.events.length } : { failure: result.failure }) } });
  } catch (error) { hostLog.warn("observation", "connector_pull_record_failed", error); }
}

/** The connection bound to this record's slot, when it can be used as it is: of the slot's service, enabled, connected. */
function accountOf(home: string, target: PluginConnectionTarget): ConnectorConnectionRecord | null {
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!hasConnectorsStore(home)) return null;
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return connection && connection.service_id === target.service_id && connection.enabled && !connection.disconnected_at
      && supportsAccountSource(connection)
      && shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) === "connected" ? connection : null;
  }, true) ?? null;
}

/** What makes an account the same account: any of these changing is the person changing it. */
const markerOf = (account: ConnectorConnectionRecord): string => [account.connection_id, account.updated_at, account.credential_ref, account.refresh_ref, account.expires_ref].join("\u0000");

function bindingOf(account: ConnectorConnectionRecord, source_id: string, settings: Readonly<Record<string, string>> | undefined): IntegrationSourceBinding {
  const config: Record<string, unknown> = Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => !RESERVED.has(key)));
  return { source_id, connection_id: account.connection_id, credential_ref: account.credential_ref, config };
}

/** No usable account for this record: the source needs the person, as a provider answering 401 would say. Nothing was sent. */
function refusal(integration_id: string): ConnectorPullReceipt {
  const at = new Date().toISOString();
  return { receipt_id: `connector-receipt-${randomUUID()}`, driver_id: integration_id, started_at: at, completed_at: at,
    result: { ok: false, mode: "live", failure: "needs_auth", message: readWorkbenchText("workbench.connectors.error.source-unbound"), action: readWorkbenchText("workbench.connectors.error.select-source-account") } };
}

/**
 * Builds the Host-confined `SourceAccountClient` (`control.account`) for one call of `integrationId` against `connectionId`,
 * enforcing the integration's Manifest origins, credential scheme, refresh policy, and `read_methods` (C-02, C-04, S-69, S-95).
 */
export function sourceAccountClientFor(
  home: string,
  registry: IntegrationRegistry,
  integrationId: string,
  connectionId: string,
  call: ConnectorCallControl,
  options?: { readonly partitionId?: string; readonly requests?: PluginConnectionsPortOptions },
): SourceAccountClient {
  const scope = registry.sourceAccount(integrationId, options?.partitionId);
  if (!scope) throw connectorSourcePullErrors.integration_unavailable("Source integration is unavailable", { key: "workbench.connectors.error.source-unavailable" });
  return sourceAccountClientForScope(home, scope, connectionId, call, options?.requests);
}

function sourceAccountClientForScope(
  home: string,
  scope: NonNullable<ReturnType<IntegrationRegistry["sourceAccount"]>>,
  connectionId: string,
  call: ConnectorCallControl,
  requests?: PluginConnectionsPortOptions,
): SourceAccountClient {
  const sending = sourceAccountRequests(home, {
    connection_id: connectionId,
    service_id: scope.service_id,
    ...(scope.origins ? { origins: scope.origins } : {}),
    ...(scope.requestService ? { requestService: scope.requestService } : {}),
    ...(scope.readMethods ? { readMethods: scope.readMethods } : {}),
    install_id: scope.install_id,
    granted: permission => scope.granted(permission),
  }, requests);
  // A detached installation's account handle loses its grant even if the catalog now names a replacement for the same source.
  const accountCall = { ...call, current() { requireAccountGrant(scope); call.current(); } };
  const allowPost = scope.readMethods?.includes("POST") === true;
  const includeOrigin = Boolean(scope.requestService?.tenant);
  return allowPost || includeOrigin
    ? createDeclaredSourceAccountClient(sending, accountCall, scope.readMethods ?? ["GET", "HEAD"], includeOrigin)
    : createSourceAccountClient(sending, accountCall);
}

/** Source account client for integrations whose Manifest declares `read_methods` (e.g. GraphQL/RPC `POST`) or `tenant` origin. */
function createDeclaredSourceAccountClient(
  port: SourceAccountPort,
  call: ConnectorCallControl,
  readMethods: readonly PluginConnectionMethod[],
  includeOrigin: boolean,
): SourceAccountClient {
  const allowed = new Set<string>(readMethods);
  const current = () => { call.signal.throwIfAborted(); call.current(); call.signal.throwIfAborted(); };
  const beforeEffect = async () => { current(); await call.beforeEffect(); current(); };
  return Object.freeze({
    async request(request: Omit<PluginConnectionRequest, "record_key" | "signal">): Promise<PluginConnectionResponse> {
      current();
      if (!request || typeof request !== "object") throw new ActionError("plugin.connections_request_invalid", "Source request must be an object", { text_key: "common.error.invalid" });
      const method = (request.method ?? "GET") as PluginConnectionMethod;
      if (!allowed.has(method)) throw new ActionError("plugin.connections_read_only", "Source request method is not allowed", { text_key: "common.error.forbidden" });
      if (typeof request.url !== "string" || request.url.length > 8 * 1024) throw new ActionError("plugin.connections_request_invalid", "Expected a source URL of at most 8 KB", { text_key: "common.error.invalid" });
      let url: URL;
      try { url = new URL(request.url); } catch { throw new ActionError("plugin.connections_request_invalid", "Invalid source request URL", { text_key: "common.error.invalid" }); }
      if (url.protocol !== "https:" || url.username || url.password || url.hash) {
        throw new ActionError("plugin.connections_request_invalid", "Source request requires HTTPS without credentials or fragment", { text_key: "common.error.invalid" });
      }
      const headers: Record<string, string> = {};
      const entries = Object.entries(request.headers ?? {});
      if (entries.length > 32) throw new ActionError("plugin.connections_request_invalid", "Too many source request headers", { text_key: "common.error.invalid" });
      for (const [name, value] of entries) {
        const key = name.toLowerCase();
        if (CREDENTIAL_HEADERS.has(key)) throw new ActionError("plugin.connections_request_invalid", "Source supplied a credential header", { text_key: "common.error.invalid" });
        if (TRANSPORT_HEADERS.has(key) || !HEADER_NAME.test(key)) throw new ActionError("plugin.connections_request_invalid", "Disallowed source request header", { text_key: "common.error.invalid" });
        if (typeof value !== "string" || value.length > 8 * 1024 || HEADER_VALUE_INVALID.test(value)) {
          throw new ActionError("plugin.connections_request_invalid", "Invalid source request header value", { text_key: "common.error.invalid" });
        }
        headers[key] = value;
      }
      if (request.body !== undefined) {
        if (method === "GET" || method === "HEAD") throw new ActionError("plugin.connections_request_invalid", "GET or HEAD request includes a body", { text_key: "common.error.invalid" });
        if (typeof request.body !== "string") throw new ActionError("plugin.connections_request_invalid", "Source request body must be text", { text_key: "common.error.invalid" });
      }
      await beforeEffect();
      const response = await port.request({ url, method, headers, ...(request.body === undefined ? {} : { body: request.body }), signal: call.signal, beforeEffect, current });
      await beforeEffect();
      return response;
    },
    async describe(): Promise<PluginConnectionDescription> {
      current();
      const { bound, display_name, state, origin, auth_method, auth_context } = port.describe();
      return bound
        ? {
            bound,
            ...(display_name === undefined ? {} : { display_name }),
            ...(state === undefined ? {} : { state }),
            ...(includeOrigin && origin ? { origin } : {}),
            ...(auth_method === "oauth" ? { auth_method } : {}),
            ...(auth_context ? { auth_context } : {}),
          }
        : { bound };
    },
  });
}

// ---------------------------------------------------------------------------
// connector-connection-views.ts
// ---------------------------------------------------------------------------

function connectionViews(homeDirectory: string, rows: (store: ConnectorConnectionStore) => readonly ConnectorConnectionRecord[]) {
  // One read of the last checks for the whole list, not one per connection.
  return withConnectorConnections(homeDirectory, (store, readProtocol) => withConnectorObservations(homeDirectory, (observations) => rows(store).map((row) => {
    const protocol = row.auth_method === "mcp" ? readProtocol<StoredMcpConfiguration>(row.connection_id) : null;
    const endpoint = agentMcpEndpoint(protocol);
    const custom = protocol?.protocol === "mcp" && protocol.transport !== "stdio" && protocol.serviceId === CUSTOM_MCP_SERVICE && row.service_id === CUSTOM_MCP_SERVICE ? protocol : undefined;
    const granted = readProtocol(row.connection_id)?.grantedScopes;
    const service = row.auth_method === "oauth" ? syncIntegrationRegistry(homeDirectory)?.connectionService(row.service_id)?.declaration : undefined;
    const missing = row.auth_method === "token" && !granted ? undefined : service?.additional_scopes?.filter(scope => !granted?.includes(scope));
    const view = { ...store.view(row), ...(missing?.length ? { missing_scopes: missing, scope_upgrade: service?.scope_upgrade } : {}), state: shownState(homeDirectory, row, store.state(row), observations.read(row.connection_id).check ?? null), ...(row.auth_method === "mcp" ? { agent_available: Boolean(endpoint), ...(endpoint ? { mcp_endpoint: endpoint } : {}) } : {}),
      ...(custom ? { mcp_authentication: custom.mode, mcp_endpoint: custom.endpoint } : {}),
      ...(replacedOAuthShape(row) ? { reauth_note: readWorkbenchText(REPLACED_OAUTH_NOTE) } : {}) };
    if (row.source !== "external" || !row.enabled || row.disconnected_at) return view;
    // A CLI account stays usable while the CLI configuration that verified it is still there.
    const configuration = readProtocol(row.connection_id);
    return configuration?.protocol === "cli" && configuration.serviceId === row.service_id ? view : { ...view, state: "reauth_required" as const };
  })), true) ?? [];
}

export function listConnectorConnectionViews(homeDirectory: string, serviceId?: string) {
  return connectionViews(homeDirectory, store => store.list(serviceId));
}

export function readConnectorConnectionView(homeDirectory: string, connectionId: string) {
  return connectionViews(homeDirectory, store => { const row = store.get(connectionId); return row ? [row] : []; })[0];
}

// ---------------------------------------------------------------------------
// connector-web-search.ts
// ---------------------------------------------------------------------------

/**
 * The platform's web search (specs/assistant-service-connections §8.2, §13.7; ASC-54～55): the sources a person can pick, the one
 * default, and a search through it. The sources come only from declarations (integrations of kind `web_search`) plus the built-in
 * AnySearch; nothing names a service here. A default that cannot be used stops the search with its reason and is never swapped.
 */
export const webSearchErrors = defineErrorCodes("connector.web_search", {
  source_unknown: "invalid",
  source_unusable: "unavailable",
  needs_auth: "unavailable",
  rate_limited: "rate_limited",
  provider: "upstream",
  network: "upstream",
  changed: "conflict",
  query_invalid: "invalid",
}, { needs_auth: "reconnect" });

interface SearchSource {
  readonly view: WebSearchSourceView;
  readonly provider: RegisteredWebSearch;
}

function searchSources(home: string, registry: IntegrationRegistry, chosen: WebSearchDefault | null, partitionId?: string): SearchSource[] {
  const sources: SearchSource[] = [];
  const accounts = listConnectorConnectionViews(home).filter(row => row.auth_method === "token" || row.auth_method === "oauth");
  for (const provider of registry.webSearchProviders(partitionId)) {
    const { id, title } = provider;
    if (!provider.account) {
      sources.push({ provider, view: { source_id: id, kind: "builtin", title, state: "ready", is_default: chosen?.source_id === id } });
      continue;
    }
    const rows = accounts.filter(row => row.service_id === id);
    for (const row of rows) {
      const label = row.display_name !== id && row.display_name !== title ? row.display_name : row.account_label;
      sources.push({ provider, view: { source_id: row.connection_id, kind: "connection", service_id: id, title, account_label: label ?? null,
        state: row.enabled && row.state === "connected" ? "ready" : "needs_attention", is_default: chosen?.source_id === row.connection_id && chosen.install_id === provider.account.install_id } });
    }
    if (!rows.length) sources.push({ provider, view: { source_id: `service:${id}`, kind: "service", service_id: id, title, state: "not_connected", is_default: false } });
  }
  return sources;
}

export async function webSearchSettings(home: string, partitionId?: string): Promise<WebSearchSettingsView> {
  const registry = await homeIntegrationRegistry(home);
  const chosen = readWebSearchDefault(home);
  const sources = searchSources(home, registry, chosen, partitionId).map(entry => entry.view);
  return { default_source: chosen.source_id, default_unusable: !sources.some(view => view.is_default && view.state === "ready"), sources, last_use: readWebSearchLastUse(home) };
}

export async function setWebSearchDefault(home: string, sourceId: string, beforeEffect: () => Promise<void>, partitionId?: string): Promise<WebSearchSettingsView> {
  const registry = await homeIntegrationRegistry(home);
  await beforeEffect();
  const source = searchSources(home, registry, null, partitionId).find(({ view }) => view.kind !== "service" && view.source_id === sourceId);
  if (!source) throw webSearchErrors.source_unknown("Search source has no connected account", { key: "workbench.connectors.error.search-connect" });
  if (source.view.state !== "ready") throw webSearchErrors.source_unusable("Search account is not ready", { key: "workbench.connectors.error.search-account" });
  writeWebSearchDefault(home, { source_id: sourceId, install_id: source.provider.account?.install_id ?? null });
  return webSearchSettings(home, partitionId);
}

interface SearchCall {
  readonly signal: AbortSignal; readonly audience: string; readonly partitionId?: string; beforeEffect(): Promise<void>;
}

/** Resolve the advertised provider once. Its account, instance and caller must still be current when the result is recorded. */
export async function runWebSearch(home: string, input: { query: string; count?: number }, call: SearchCall): Promise<WebSearchQueryResponse> {
  const query = input.query;
  if (!query.trim()) throw webSearchErrors.query_invalid("Empty search query", { key: "workbench.connectors.error.search-empty" });
  const chosen = readWebSearchDefault(home);
  const registry = await homeIntegrationRegistry(home);
  const selected = searchSources(home, registry, chosen, call.partitionId).find(({ view }) => view.is_default);
  if (!selected || selected.view.state !== "ready") throw webSearchErrors.source_unusable("Default web search source is unavailable", { key: "workbench.connectors.error.search-default" });
  const { view: source, provider } = selected;
  const revision = provider.account ? withConnectorConnections(home, store => store.require(source.source_id, provider.id).updated_at, "required") : undefined;
  await call.beforeEffect();
  call.signal.throwIfAborted();
  const limit = provider.max_query_characters;
  if (limit !== undefined && [...query].length > limit) {
    throw webSearchErrors.query_invalid("Query exceeds the search provider limit", { key: "workbench.connectors.error.search-limit", args: { source: source.title, limit } });
  }
  const driver = await provider.resolve();

  async function search(signal: AbortSignal): Promise<WebSearchQueryResponse> {
    const scope = provider.account;
    // The account is read before the stop signal: a change to it aborts the request too (connector.request.changed), and the search
    // says that change as its own (connector.web_search.changed), not as the request's generic stop.
    const current = () => {
      if (scope) {
        if (!scope.live()) throw webSearchErrors.source_unusable("Web search provider stopped or changed", { key: "workbench.connectors.error.search-changed" });
        requireAccountGrant(scope);
        const row = withConnectorConnections(home, store => store.get(source.source_id), true);
        if (!row || !row.enabled || row.disconnected_at || row.updated_at !== revision) throw webSearchErrors.changed("Search account changed during query", { key: "workbench.connectors.error.search-again" });
      }
      signal.throwIfAborted();
    };
    const lifetime = createExecutionLifetime({ signal, ...(scope ? { watch: { check: current, subscribe: changed => onHomePermissionRevoked(home, changed) } } : {}) });
    const check = () => { current(); lifetime.assertActive(); };
    const control = { signal: lifetime.signal, current: check, beforeEffect: async () => { check(); await call.beforeEffect(); check(); } };
    try {
      await control.beforeEffect();
      const client = scope ? sourceAccountClientForScope(home, scope, source.source_id, control) : undefined;
      let accountUnauthorized = false, accountUnavailable = false;
      const account: SourceAccountClient | undefined = client && { ...client, async request(request) {
        try {
          const response = await client.request(request);
          if (response.status === 401) accountUnauthorized = true;
          return response;
        } catch (error) {
          if (error instanceof ActionError && error.code === "connector.plugin_requests.connection_unavailable") accountUnavailable = true;
          throw error;
        }
      } };
      let outcome: WebSearchReaderResult;
      try {
        outcome = await lifetime.wait(driver.search({ query, count: input.count ?? 5 }, { ...control, ...(account ? { account } : {}) }));
      } catch (error) {
        await control.beforeEffect();
        if (!scope && isMaterialProxyConfigurationError(error)) throw error;
        throw webSearchErrors.network("Web search provider unreachable", { key: "workbench.connectors.error.search-network", args: { source: source.title } });
      }
      await control.beforeEffect();
      if (accountUnavailable) throw webSearchErrors.needs_auth("Search account unavailable", { key: "workbench.connectors.error.search-reconnect", args: { source: source.title } });
      if (outcome?.ok === false) {
        // Only the Host's own HTTP exchange can change the account's authorization state (C-02).
        if (accountUnauthorized && outcome.kind === "needs_auth" && revision !== undefined) {
          rememberConnectorCheck(home, source.source_id, { at: new Date().toISOString(), revision, outcome: "failed", authorization: "required", code: SEARCH_AUTH_REFUSED });
        }
        throw searchFailure(source, outcome);
      }
      if (outcome?.ok !== true || !Array.isArray(outcome.results)) throw webSearchErrors.provider("Invalid web search results", { key: "workbench.connectors.error.search-invalid", args: { source: source.title } });
      const results = outcome.results.map(row => {
        if (typeof row?.title !== "string" || typeof row.url !== "string" || !/^https?:\/\//iu.test(row.url) || typeof row.snippet !== "string") {
          throw webSearchErrors.provider("Invalid web search results", { key: "workbench.connectors.error.search-invalid", args: { source: source.title } });
        }
        return { title: row.title, url: row.url, snippet: row.snippet, ...(typeof row.site === "string" ? { site: row.site } : {}),
          ...(typeof row.published === "string" ? { published: row.published } : {}) };
      });
      const used = { source_id: source.source_id, title: source.title, ...(scope ? { service_id: provider.id, account_label: source.account_label ?? null } : {}) };
      const searched_at = new Date().toISOString();
      writeWebSearchLastUse(home, { ...used, account_label: used.account_label ?? null, used_at: searched_at, audience: call.audience });
      return { source: used, results, searched_at };
    } finally { lifetime.dispose(); }
  }
  return provider.account ? withConnectorRequest(home, source.source_id, call.signal, search) : search(call.signal);
}

function searchFailure(source: WebSearchSourceView, failure: Extract<WebSearchReaderResult, { ok: false }>) {
  if (failure.kind === "needs_auth") {
    return webSearchErrors.needs_auth("Search provider refused the key", { key: "workbench.connectors.error.search-key", args: { source: source.title } });
  }
  if (failure.kind === "rate_limited") {
    const retry = Date.parse(failure.retryAfterAt ?? "");
    return webSearchErrors.rate_limited("Search provider rate limit reached", Number.isFinite(retry)
      ? { key: "workbench.connectors.error.search-retry-at", args: { source: source.title, time: formatDate(new Date(retry).toISOString(), "datetime-with-seconds", dateTimeLocale()) } }
      : { key: "workbench.connectors.error.search-rate", args: { source: source.title } });
  }
  if (failure.status === 402) return webSearchErrors.provider("Insufficient search provider balance", { key: "workbench.connectors.error.search-balance", args: { source: source.title } });
  if (failure.kind === "network") return webSearchErrors.network("Web search provider unreachable", { key: "workbench.connectors.error.search-network", args: { source: source.title } });
  return webSearchErrors.provider("Web search failed", { key: "workbench.connectors.error.search-failed", args: { source: source.title } });
}

// ---------------------------------------------------------------------------
// connector-ready-checker.ts
// ---------------------------------------------------------------------------

type Checker = NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]>[number];
type ReadyParams = { connection_id: string; expected_account: ConnectorCheckObservation["account"] | null; required_actions: ExactActionReference[] };
type ReadConnections = (scope: ConnectorSetupCheckScope, signal?: AbortSignal) => Promise<{ connections: ManagedConnectorView[]; paused: boolean }>;
const string = { type: "string", minLength: 1, maxLength: 300 };
const params = { type: "object", properties: {
  connection_id: { type: "string", minLength: 1, maxLength: 100 },
  expected_account: { anyOf: [{ type: "null" }, { type: "object", properties: { login: string, account_id: string }, required: ["login"] }] },
  required_actions: { type: "array", minItems: 1, maxItems: 32, items: { type: "object", properties: {
    capability_id: string, provider_id: string, 
  }, required: ["capability_id", "provider_id"] } },
}, required: ["connection_id", "expected_account", "required_actions"] };

/** Watches existing owner facts; it never repairs, enables, checks a remote account or calls a business action. */
export function connectorReadyChecker(read: ReadConnections): Checker {
  const connection = (scope: ConnectorSetupCheckScope, rows: ManagedConnectorView[], input: ReadyParams) => {
    const row = rows.find(entry => entry.connection_id === input.connection_id);
    if (row && "project_id" in row && row.project_id !== scope.project_id) throw new ActionError("actions.forbidden", "Connection belongs to another project", { text_key: "workbench.connectors.error.project-mismatch" });
    return row;
  };
  return { id: "molis.connection-ready", params,
    checkParams: input => validParams(input) ? undefined : params.required.map(field => `$.${field}`).join(", "),
    authorize: async (scope, input) => {
      if (!connection(scope, (await read(scope)).connections, input as ReadyParams)) throw new ActionError("actions.forbidden", "Selected connection cannot be verified in this work", { text_key: "workbench.connectors.error.not-visible" });
    },
    read: async (scope, input, signal) => {
      const expected = input as ReadyParams, result = await read(scope, signal);
      signal.throwIfAborted();
      const row = connection(scope, result.connections, expected), source = { ref: `connector:${expected.connection_id}` };
      const pending = (note: string) => ({ status: "pending" as const, source, note });
      if (!row) return { status: "failed", source, note: readWorkbenchText("workbench.connectors.error.wait-removed") };
      if (result.paused) return pending(readWorkbenchText("workbench.connectors.ready.paused"));
      const status = row.status;
      if (!row.enabled || status.configuration.state !== "complete" || status.connectivity.state !== "connected") return pending(readWorkbenchText("workbench.connectors.ready.needs-check"));
      const check = status.connectivity.last_check;
      if (!status.connectivity.current || check?.outcome !== "connected") return pending(readWorkbenchText("workbench.connectors.ready.check-pending"));
      if (expected.expected_account) {
        const account = check.account, wanted = expected.expected_account;
        if (!account || (wanted.account_id ? account.account_id !== wanted.account_id : account.login !== wanted.login)) return pending(readWorkbenchText("workbench.connectors.ready.account-mismatch"));
      }
      if (!expected.required_actions.every(ref => status.capabilities.entries.some(entry => entry.capability_id === ref.capability_id && entry.provider_id === ref.provider_id && entry.available))) return pending(readWorkbenchText("workbench.connectors.ready.capabilities-missing"));
      return { status: "satisfied", source, note: readWorkbenchText("workbench.connectors.ready.satisfied") };
    } };
}

function validParams(input: unknown): input is ReadyParams {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const value = input as Record<string, unknown>, text = (entry: unknown): entry is string => typeof entry === "string" && entry.length > 0 && entry.length <= 300;
  if (Object.keys(value).length !== 3 || typeof value.connection_id !== "string" || !/^[a-z0-9-]{1,100}$/.test(value.connection_id)) return false;
  const account = value.expected_account;
  if (account !== null) {
    if (!account || typeof account !== "object" || Array.isArray(account)) return false;
    const fields = account as Record<string, unknown>;
    if (!text(fields.login) || Object.keys(fields).some(key => !["login", "account_id"].includes(key)) || fields.account_id !== undefined && !text(fields.account_id)) return false;
  }
  return Array.isArray(value.required_actions) && value.required_actions.length > 0 && value.required_actions.length <= 32 && value.required_actions.every(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const ref = entry as Record<string, unknown>;
    return Object.keys(ref).length === 2 && text(ref.capability_id) && text(ref.provider_id);
  });
}
