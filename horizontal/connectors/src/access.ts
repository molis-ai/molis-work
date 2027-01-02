import { ActionError, LOCAL_PERSON_ACTOR_ID, defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { type AccountIdentity, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionDescription, PluginConnectionRequest, PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { type PluginConnectionServiceDeclaration, connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { type ConnectorCallControl, type ConnectorConnectionRecord, type ConnectorRequestService, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { type PluginConnectionTarget, type PluginConnectionsPort, type SourceAccountPort, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import { DOCUMENT_RESPONSE_BYTES, ProgramStopped, readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { assertProviderEvents, bindingOf } from "./access-sources.js";
import {
  type AccountAction, attachTokenPartsHeader, checkAccountRead, createDeclaredSourceAccountClient, exchangeCredential, exchangedTokenRefused, followWithin,
  type PluginConnectionsPortOptions, pluginRequestErrors, queryCredential, reachable, type ReaderTarget, refuseCredentialHeaders,
  requireAccountGrant, resolveApiConnection, sendOnce, sendThrough, type SourceAccountCall, targetScope, type UsableConnection, usableConnection,
} from "./access-transport.js";
import { accountText, ConnectorCliError, inspectCliConnection } from "./cli.js";
import { connectorHost, type ConnectorIntegrations, declaredRequestService } from "./connector-host.js";
import type { StoredMcpConfiguration } from "./mcp-pool.js";
import { closeProjectMcpSessions, inspectMcpConnection } from "./mcp-transport.js";
import { connectorAccountControl } from "./oauth-authorization.js";
import { connectionTenantOrigin, credentialHeader, gatewayUrl, serviceTenant, tokenParts } from "./oauth-declarations.js";
import { ApiOAuthError, readApiOAuthAccount } from "./oauth-refresh.js";
import type { ConnectorMcpDirectory } from "./outbound-mcp.js";
import {
  apiOAuthConnectionId, hasConnectorsStore, lastConnectorCheck, withConnectorConnections, withConnectorProtocols, withConnectorRequest,
} from "./store-lifecycle.js";
import { refreshRefused, rememberConnectorCheck, shownState } from "./store.js";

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

/** A deleted project's `per_record` bindings, of every plugin (S-71); a Home that never saved an account has none. */
export function forgetProjectConnectionBindings(home: string, project_id: string): void {
  void closeProjectMcpSessions(home, project_id); // Its open MCP sessions close with it (C-09).
  if (hasConnectorsStore(home)) withConnectorConnections(home, store => store.forgetProjectBindings(project_id));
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

function describeBinding(home: string, target: PluginConnectionTarget, options: PluginConnectionsPortOptions = {}): PluginConnectionDescription {
  if (!hasConnectorsStore(home)) return { bound: false };
  const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    if (!connection) return { bound: false };
    if (connection.service_id !== target.service_id || store.addressChange(connection)) return { bound: true, state: "disconnected" };
    const state = shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id));
    const origin = service?.tenant ? store.targetOrigin(connection.connection_id) : null;
    const needsReconnect = state === "connected" && !origin && Boolean(service?.tenant);
    return { bound: true, display_name: connection.display_name, state: needsReconnect ? "reauth_required" : state, ...(origin ? { origin } : {}) };
  }, true) ?? { bound: false };
}

function boundConnection(home: string, target: PluginConnectionTarget, service: ConnectorRequestService, origin: string): UsableConnection | null {
  if (target.project_id === undefined && target.record_key === undefined && !mayUseInstallationSlot(target.install_id))
    throw pluginRequestErrors.connection_unavailable("Personal connection is not available in this partition", { key: "workbench.connectors.error.personal-only" });
  if (!hasConnectorsStore(home)) return null;
  return withConnectorConnections(home, store => {
    const binding = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return binding ? usableConnection(home, store, binding.connection_id, target.service_id, service, origin) : null;
  }, true) ?? null;
}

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
      if (target.service_kind === "source") return connectorHost().integrations.running(home).then(registry =>
        registry.hasSource(target.service_id) ? describeBinding(home, target, options) : { bound: false });
      return describeBinding(home, target, options);
    },
    release(target) {
      if (hasConnectorsStore(home)) withConnectorConnections(home, store => store.unbind(targetScope(target), target.plugin_id, target.slot_id));
    },
  };
}

/** A worker gets a call-bound port. Neither a connection selector nor a key travels over the bridge. */
type AccountTarget = { kind: "candidate"; token: string; scopes?: string[] } | { kind: "saved"; connection: ConnectorConnectionRecord };

type AccountScope = Pick<SourceAccountCall, "readMethods" | "readPosts" | "requestService"> &
  (Pick<SourceAccountCall, "granted"> & { identity?: true; action?: never } | { action: AccountAction; identity?: never });

/** The action has already bound its method, destination and payload to the reviewed proposal. */
export function actionAccountRequest(home: string, service: PluginConnectionServiceDeclaration, connection: ConnectorConnectionRecord,
  requestService: ConnectorRequestService, caller: ConnectorCallControl, request: PluginConnectionRequest, action: AccountAction) {
  return withConnectorRequest(home, connection.connection_id, caller.signal, signal => withAccount(home, service, { kind: "saved", connection },
    { requestService, action },
    { ...caller, signal }, call => call.account!.request(request)));
}

/** Hold the same provider through the caller's last wait before writing a check or an observation. */
export function accountProviderGuard(registry: ConnectorIntegrations, connection: ConnectorConnectionRecord, preview = false) {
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
  const lifetime = createExecutionLifetime({ signal: caller.signal, watch: { check: current, subscribe: changed => connectorHost().onPermissionRevoked(home, changed) } });
  const control = { signal: lifetime.signal, current, beforeEffect: async () => { current(); await caller.beforeEffect(); current(); } };
  const port: SourceAccountPort = {
    describe: () => ({ bound: true, ...(pinned ? { origin: pinned } : {}),
      ...(reader === "recent_mail" ? { display_name: connection?.account_label ?? "" } : {}) }),
    async request(dispatch) {
      const origin = reachable(service, dispatch.url, "Account check");
      if ((service.tenant || pinned) && pinned !== origin) throw pluginRequestErrors.origin_refused("Account request origin mismatch", { key: "workbench.connectors.error.site-mismatch" });
      refuseCredentialHeaders(service, dispatch);
      const readOnly = connection && !delivery && !action?.declaration.post;
      const checkRead = readOnly ? checkAccountRead(home, { service_id: id, readMethods: scope.readMethods, readPosts: scope.readPosts }, connection, dispatch) : undefined;
      if (cli) {
        const tooLarge = () => pluginRequestErrors.too_large("Document exceeds the import limit", { key: "workbench.connectors.error.document-limit", args: { limit: DOCUMENT_RESPONSE_BYTES / 1024 / 1024 } });
        const response = await cli(dispatch.url, { method: dispatch.method, signal: dispatch.signal }).catch(error => {
          if (error instanceof ProgramStopped && error.reason === "output_limit") throw tooLarge();
          // The client's own trouble (another account, not installed) keeps its sentence: to a reader, an invalid connection is a wrong key.
          if (error instanceof ConnectorCliError) throw pluginRequestErrors.connection_unavailable(error.message, { key: error.text_key!, args: error.text_args });
          throw error;
        });
        const body = await response.text();
        if (Buffer.byteLength(body) > DOCUMENT_RESPONSE_BYTES) throw tooLarge();
        return { status: response.status, body, headers: {}, authenticated: true };
      }
      const sendWith = async (account: { token: string; authExtras?: Record<string, string> }): Promise<PluginConnectionResponse> => {
        const { token, authExtras } = account;
        current();
        const url = service.tenant?.gateway && method === "oauth" ? gatewayUrl(service.tenant, id, dispatch.url, origin, authExtras) : new URL(dispatch.url);
        if (!url) throw pluginRequestErrors.origin_refused("Account request origin mismatch", { key: "workbench.connectors.error.site-mismatch" });
        const parts = method === "token" ? tokenParts(id, token, home) : { token };
        let exchanged: string | undefined, kept = false;
        if (method === "token" && exchange) {
          const result = await exchangeCredential(home, connection?.connection_id, dispatch, exchange, parts.username!, parts.token, reader);
          if ("status" in result) {
            if (delivery) throw pluginRequestErrors.connection_unavailable("Application credential exchange failed", { key: "workbench.connectors.error.credential-exchange" });
            return result;
          }
          if (identity && !exchange.as_query) return { status: 200, body: JSON.stringify({ login: parts.username }), headers: {}, authenticated: true };
          exchanged = result.token;
          kept = result.kept === true;
          current();
        }
        const headers = exchanged && exchange?.as_query
          ? queryCredential(url, exchange.as_query, exchanged)
          : credentialHeader(scheme!, exchanged ? { token: exchanged } : parts);
        attachTokenPartsHeader(dispatch.headers, url, headers, parts);
        const secrets = exchanged ? [parts.token, exchanged] : [parts.token];
        const signal = reader === "recent_mail" ? AbortSignal.any([dispatch.signal, AbortSignal.timeout(20_000)]) : dispatch.signal;
        // Only GET/HEAD actions may follow. Identity checks and declared POSTs stay at their exact destination.
        const redirect = action && readOnly ? followWithin(service, pinned, url, "Service action", checkRead) : undefined;
        action?.onDelivery?.();
        const reply = await sendOnce({ ...dispatch, url, signal }, headers, redirect, {}, secrets, reader, action);
        // A send goes out once whatever its answer. A read that went out with a kept token is asked again with a new one.
        if (exchanged && exchangedTokenRefused(home, connection?.connection_id, exchange!, exchanged, reply) && kept && !action?.onDelivery) return sendWith(account);
        if (identity && exchange?.as_query && reply.status === 200) {
          let result;
          try { result = JSON.parse(reply.body); } catch { return { ...reply, status: 502, body: "" }; }
          if (!isRecord(result)) return { ...reply, status: 502, body: "" };
          return { ...reply, body: JSON.stringify({ ...result, login: parts.username }) };
        }
        if (target.kind === "candidate" && declaration.additional_scopes && reply.status >= 200 && reply.status < 300) {
          const listed = reply.headers["x-oauth-scopes"]?.split(/[,\s]+/u);
          if (listed) {
            // Check both upgrade scopes (`additional_scopes`) and base OAuth method scopes so token-mode checks retain scopes
            // that initial OAuth already grants (e.g. Slack `channels:read`, `groups:read`) without inflating `missing_scopes`.
            const known = [...new Set([
              ...declaration.additional_scopes,
              ...declaration.auth.methods.flatMap(entry =>
                entry.kind === "oauth"
                  ? entry.scopes.flatMap(value => value.split(/[,\s]+/u).filter(scopeName => scopeName && !/^\{.*\}$/u.test(scopeName)))
                  : []),
            ])];
            target.scopes = known.filter(scopeName => listed.includes(scopeName));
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

export async function readPluginIdentity(home: string, service: string, target: AccountTarget, control: ConnectorCallControl): Promise<AccountIdentity | null> {
  const registry = await connectorHost().integrations.running(home);
  const declaration = registry.connectionService(service)?.declaration;
  if (!declaration?.account_reader) return null;
  const scope = registry.accountProvider(service);
  const reader = scope.current().accounts?.[service];
  if (!reader) throw pluginErrors.integration_unavailable("Account reader is unavailable", { key: "common.error.unavailable" });
  const { origin, read_methods } = declaration.account_reader;
  // The account request of a service that takes it by POST is one of its source's declared reads.
  const source = registry.accountSource(service), readPosts = source && registry.sourceAccount(source.integration_id)?.readPosts;
  const requestService = connectorRequestServiceFrom(origin ? { origins: [origin], request_credential: declaration.request_credential } : declaration);
  const result: AccountIdentity = await withAccount(home, declaration, target, { identity: true, granted: scope.granted, readMethods: read_methods, readPosts, requestService },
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
  const registry = await connectorHost().integrations.running(home);
  const service = connection.service_id, source = registry.accountSource(service);
  if (!source) return {};
  const scope = registry.sourceAccount(source.integration_id)!;
  const bound = await registry.bind(source.integration_id, "source", bindingOf(connection, "preview", undefined));
  const read = await withAccount(home, registry.connectionService(service)!.declaration, { kind: "saved", connection }, scope,
    control, call => bound.connector_driver.poll({ cursor: null, intent: { sync_mode: "preview" } }, call));
  assertProviderEvents(read, source.messages);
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
// Candidate key check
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
// Connection check service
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
  const provider = row.auth_method === "token" || row.auth_method === "cli" ? accountProviderGuard(await connectorHost().integrations.running(home), row) : undefined;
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
  catch (error) {
    control.signal?.throwIfAborted(); await control.beforeEffect?.(); requireSynchronous(control.assertCurrent?.());
    const reason = resolveActionErrorText(error);
    return { available: false, reason: reason ? readWorkbenchText("workbench.connectors.error.enabled-unverified", undefined, textArgs({ reason })) : readWorkbenchText("workbench.connectors.error.enabled-failed") };
  }
}
