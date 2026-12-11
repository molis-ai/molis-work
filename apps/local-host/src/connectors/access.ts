import { catalogLabel } from "../integration-declarations.js";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { SearchError, type SearchProviderExecutionRequest } from "@adeptify/search-evidence-layer";
import { createAnySearchProvider } from "@adeptify/search-evidence-layer/providers/anysearch";
import { ActionError, type ExactActionReference, LOCAL_PERSON_ACTOR_ID, defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionDescription, type PluginConnectionMethod, type PluginConnectionRequest, type PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { IntegrationSourceBinding, IntegrationSourceReadMethod } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { type ConnectorCallControl, type ConnectorCheckObservation, type ConnectorConnectionRecord, type ConnectorRequestService, type SourceAccountClient, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isMaterialProxyConfigurationError } from "@molis-ai/molis-work-contracts/services/materials";
import type { ObservationOwnerSourceClass } from "@molis-ai/molis-work-contracts/services/observation";
import { WEB_SEARCH_BUILTIN_SOURCE, type WebSearchQueryResponse, type WebSearchResult, type WebSearchSettingsView, type WebSearchSourceView } from "@molis-ai/molis-work-contracts/services/web-search";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { type PluginConnectionDispatch, type PluginConnectionTarget, type PluginConnectionsPort, type PluginConnectorPort, type SourceAccountPort, assertSourceAccountMethod, createSourceAccountClient, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { controlledConnectorFetch } from "@molis-ai/molis-work-plugin-sdk";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { agentMcpEndpoint } from "../agent-connector-ports.js";
import { ANYSEARCH_TRANSPORT_PROFILE_ID, createAnySearchTransport } from "../anysearch-transport.js";
import { accountDriver, webSearchDriver } from "../builtin-drivers.js";
import { hostLog } from "../host-log.js";
import { type IntegrationRegistry, declaredRequestService, homeIntegrationRegistry } from "../integration-registry.js";
import { liveObservation } from "../observation-live.js";
import { type PublicHttpsFailure, type PublicHttpsTestServer, type PublicLookup, sendPublicHttps } from "../public-https.js";
import { readWebSearchDefault, readWebSearchLastUse, writeWebSearchDefault, writeWebSearchLastUse } from "../web-search-store.js";
import type { ManagedConnectorView } from "./actions.js";
import { cliConnectionApi, inspectCliConnection } from "./cli.js";
import type { ConnectorSetupCheckScope } from "./directory.js";
import { type StoredMcpConfiguration, closeProjectMcpSessions, inspectMcpConnection } from "./mcp-transport.js";
import { ApiOAuthError, type OAuthNetwork, apiOAuthConnectionId, apiOAuthContext, connectorAccountControl, oauthRefreshGuard, readApiOAuthAccount, resolveApiOAuthToken } from "./oauth.js";
import type { ConnectorMcpDirectory } from "./outbound-mcp.js";
import { CUSTOM_MCP_SERVICE, type ConnectionUse, type ConnectorConnectionStore, REPLACED_OAUTH_NOTE, SEARCH_AUTH_REFUSED, clearRefreshRefused, hasConnectorsStore, inRun, lastConnectorCheck, markRefreshRefused, pluginBindingScope, recordConnectionUse, refreshRefused, rememberConnectorCheck, replacedOAuthShape, shownState, useOfError, useOfStatus, withConnectorConnections, withConnectorObservations, withConnectorProtocols, withConnectorRequest } from "./store.js";
import { connectionTenantOrigin, credentialHeader, gatewayUrl, serviceTenant } from "./oauth.js";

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
 * reached the service (no credential, no reader) stays a plain error.
 */
export function connectorReadFailure(result: { message: string; failure?: string; retryAfterAt?: string; http_status?: number; httpStatus?: number }): Error {
  const retry_at = boundedRetryAt(result.retryAfterAt);
  if (result.failure === "rate_limited") return connectorCheckErrors.rate_limited(result.message, retry_at ? { retry_at } : undefined);
  const status = result.http_status ?? result.httpStatus;
  const reason = status !== undefined && status >= 400
    ? status === 401 || status === 403 ? "refused" : status >= 500 ? "unreachable" : "answered"
    : result.failure === "needs_auth" ? "refused" : result.failure === "network" || result.failure === "provider" ? "unreachable"
      : result.failure === "stale_history" ? "answered" : undefined;
  return reason ? connectorReadErrors[reason](result.message) : new Error(result.message);
}

interface ApiConnectionAccess {
  connection: ConnectorConnectionRecord;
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
  if (!connection.enabled || connection.disconnected_at || connection.auth_method === "mcp" || connection.auth_method === "none") throw new Error("所选连接不能用于此 API 读取，请选择有效的 API 账号");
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
      throw new ApiOAuthError(REPLACED_OAUTH_NOTE, connection.service_id, true);
    }
    if (forceRefresh === "if_available" && (connection.auth_method !== "oauth" || !connection.refresh_ref
      || !createFileSecretStore().get(connection.refresh_ref))) return null;
    if (connection.auth_method === "cli") {
      const api = cliConnectionApi(home, id, connection.service_id);
      await inspectCliConnection(home, id);
      return { connection, ...api, authExtras: undefined };
    }
    const oauthId = apiOAuthConnectionId(connection.credential_ref ?? undefined);
    if (oauthId) {
      const token = await refreshing(() => resolveApiOAuthToken(home, id, control, refresh, undefined, undefined, network),
        error => error instanceof ApiOAuthError && error.refused);
      return { connection, token, authExtras: apiOAuthContext(home, id), fetchImpl: undefined };
    }
    if (forceRefresh === "if_available") return null;
    const token = connection.credential_ref ? createFileSecretStore().get(connection.credential_ref) : null;
    if (!token) throw new Error("所选连接凭据缺失，请重新授权");
    return { connection, token, authExtras: undefined, fetchImpl: undefined };
  });
}

/** What a preview reads with the connection once its account is checked: the service's first page, if its reader has one. */
async function previewRead(home: string, service: string, access: ApiConnectionAccess, fetchImpl: typeof fetch, control: ConnectorCallControl,
  signal: AbortSignal, beforeRead?: () => void | Promise<void>): Promise<{ record_count?: number; items?: unknown[] }> {
  const driver = accountDriver(service);
  const provider = runWithMolisWorkHome(home, () => driver?.source?.({ token: access.token, context: access.authExtras, fetch: fetchImpl }));
  if (!provider) return {};
  await beforeRead?.(); signal.throwIfAborted();
  const read = await provider.sync({ cursor: null }, control);
  if (!read.ok) throw connectorReadFailure(read);
  return { record_count: read.items.length, items: read.items };
}

/** `oauthFetch` is for tests only: how an OAuth connection's identity request is sent, `sendPublicHttps` otherwise. */
export async function inspectApiConnection(home: string, id: string, preview = false, signal?: AbortSignal, beforeRead?: () => void | Promise<void>,
  oauthFetch?: typeof fetch, assertCurrent?: () => void) {
  return withConnectorRequest(home, id, signal, async signal => {
  const control = connectorAccountControl(home, id, { signal, beforeEffect: beforeRead, current: assertCurrent });
  let access = await resolveApiConnection(home, id, control);
  const fetchImpl: typeof fetch = controlledConnectorFetch((input, init) => (access.fetchImpl ?? globalThis.fetch)(input, init), control);
  const service = access.connection.service_id;
  // An OAuth connection of the generic flow is read by its declaration, the way its authorization read it (W5-11 §2.2).
  if (apiOAuthConnectionId(access.connection.credential_ref ?? undefined)) {
    const account = await readApiOAuthAccount(home, id, control, async refresh => {
      if (refresh) access = await resolveApiConnection(home, id, control, service, true);
      return access.token;
    }, { fetchImpl: oauthFetch });
    const verified = { ok: true, account: account.label, verified_account: { login: account.label, account_id: account.account_id }, checked_at: new Date().toISOString() };
    if (!preview) return verified;
    return { ...verified, ...await previewRead(home, service, access, fetchImpl, control, signal, beforeRead) };
  }
  const driver = accountDriver(service), identity = driver?.check === "identity" ? driver.identity : undefined;
  if (identity) {
    let result = await identity({ token: access.token, context: access.authExtras, fetch: fetchImpl });
    await control.beforeEffect(); control.current();
    if (!result.ok && result.http_status === 401 && access.connection.auth_method === "oauth") {
      access = await resolveApiConnection(home, id, control, service, true);
      result = await identity({ token: access.token, context: access.authExtras, fetch: fetchImpl });
      await control.beforeEffect(); control.current();
    }
    if (!result.ok) throw connectorReadFailure(result);
    const verified = { ok: true, account: result.login, verified_account: { login: result.login, ...(result.account_id ? { account_id: result.account_id } : {}) }, checked_at: new Date().toISOString() };
    if (!preview) return verified;
    return { ...verified, ...await previewRead(home, service, access, fetchImpl, control, signal, beforeRead) };
  }
  const provider = runWithMolisWorkHome(home, () => driver?.source?.({ token: access.token, fetch: fetchImpl }));
  if (!provider) throw new Error("请在使用此连接的功能里运行一次，验证目标服务");
  const health = await provider.health(control);
  if (!health.ok) throw connectorReadFailure(health);
  if (!preview) return { ...health, checked_at: new Date().toISOString() };
  return { ...health, ...await previewRead(home, service, access, fetchImpl, control, signal, beforeRead), checked_at: new Date().toISOString() };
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
export interface CandidateCheck { checked_at: string; account?: { login: string; account_id?: string } }

/**
 * Where a replacement key may go (S-connector-candidate-key): a tenant's service is pinned to the site its connection was made for (BL-595), and a candidate
 * naming another site is refused here, before any request carries it. Read before the check sends anything.
 */
function assertCandidateDestination(home: string, serviceId: string, token: string, target: CandidateTarget | undefined): void {
  if (!target || !serviceTenant(serviceId)) return;
  const pinned = withConnectorConnections(home, store => {
    const row = store.require(target.connectionId, serviceId);
    if (row.updated_at !== target.expectedRevision) throw connectorErrors["connector.connection.invalid"]("原连接已变化，请刷新后再换密钥");
    return store.targetOrigin(row.connection_id);
  });
  const named = connectionTenantOrigin(serviceId, { token });
  if (!named) throw connectorErrors["connector.connection.invalid"]("无法确认账号所属的站点，请在「服务连接」里重新连接");
  if (pinned && pinned !== named) throw connectorErrors["connector.connection.service_mismatch"](`这条连接是 ${pinned} 的；要连 ${named}，请新增连接`);
}

/**
 * Ask the service about a key that is not saved. Returns `null` for a key only the place that uses it can check (a model, image or MCP
 * bearer key). Throws the read's coded failure (`connector.read.*`, `connector.check.rate_limited`) when the service refuses the key,
 * fails, or asks to wait; the caller then writes nothing.
 */
export async function checkCandidateKey(home: string, input: { serviceId: string; token: string; target?: CandidateTarget },
  caller: { signal?: AbortSignal } = {}): Promise<CandidateCheck | null> {
  const { serviceId, token, target } = input;
  const driver = accountDriver(serviceId);
  if (!driver) return null;
  assertCandidateDestination(home, serviceId, token, target);
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(caller.signal ? [caller.signal] : [])]);
  // A replacement stops when its connection changes (removed, renamed, another key put in) while the service is asked.
  const current = () => {
    signal.throwIfAborted();
    if (target && withConnectorConnections(home, store => store.get(target.connectionId), true)?.updated_at !== target.expectedRevision) {
      throw connectorErrors["connector.connection.invalid"]("原连接已变化，请刷新后再换密钥");
    }
  };
  const control: ConnectorCallControl = { signal, current, beforeEffect: async () => current() };
  const fetchImpl: typeof fetch = controlledConnectorFetch((request, init) => globalThis.fetch(request, init), control);
  const checked_at = () => new Date().toISOString();
  if (driver.check === "identity" && driver.identity) {
    const result = await driver.identity({ token, fetch: fetchImpl });
    current();
    if (!result.ok) throw connectorReadFailure(result);
    return { checked_at: checked_at(), account: { login: result.login, ...(result.account_id ? { account_id: result.account_id } : {}) } };
  }
  const provider = runWithMolisWorkHome(home, () => driver.source?.({ token, fetch: fetchImpl }));
  if (!provider) throw connectorErrors["connector.connection.invalid"]("这个服务的密钥要在使用它的地方检查");
  const health = await provider.health(control);
  current();
  if (!health.ok) throw connectorReadFailure(health);
  return { checked_at: checked_at(), ...(health.account ? { account: health.account } : {}) };
}

/**
 * The passed check, kept as the first check of the version just saved, and the save's answer about it. Called right after the save, with
 * nothing awaited in between, so the version read is the one the check passed for.
 */
export function rememberCandidateCheck(home: string, connectionId: string, check: CandidateCheck) {
  const revision = withConnectorConnections(home, store => store.get(connectionId), true)?.updated_at;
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
  if (row.auth_method === "oauth" && refreshRefused(home, row)) throw new ApiOAuthError("这个账号的登录已失效，请重新登录", row.service_id, true);
  const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(control.signal ? [control.signal] : [])]);
  let result: Awaited<ReturnType<typeof inspectMcpConnection | typeof inspectCliConnection | typeof inspectApiConnection>>;
  try {
    result = row.auth_method === "mcp"
      ? await inspectMcpConnection(home, id, { signal, beforeDispatch: control.beforeEffect, assertCurrent: control.assertCurrent })
      : row.auth_method === "cli"
        ? await inspectCliConnection(home, id, false, signal, control.beforeEffect)
        : await inspectApiConnection(home, id, false, signal, control.beforeEffect, undefined, control.assertCurrent);
  } catch (error) {
    await control.beforeEffect?.(); requireSynchronous(control.assertCurrent?.()); control.signal?.throwIfAborted();
    // A refused refresh stays as it is whatever else went wrong: `rememberConnectorCheck` writes nothing over it (S-70).
    const retry_at = error instanceof ActionError && error.code === "connector.check.rate_limited" && typeof error.details?.retry_at === "string" ? error.details.retry_at : undefined;
    rememberConnectorCheck(home, id, { at: new Date().toISOString(), revision: row.updated_at, outcome: "failed",
      authorization: error instanceof ActionError && error.code === "connector.mcp.authorization" ? "required" : "unknown",
      ...(error instanceof ActionError ? { code: error.code } : {}), ...(retry_at ? { retry_at } : {}) });
    throw error;
  }
  await control.beforeEffect?.(); requireSynchronous(control.assertCurrent?.()); control.signal?.throwIfAborted();
  // A request elsewhere may have had its refresh refused while this check ran. `rememberConnectorCheck` below would already keep the mark;
  // asking again here is only so the person is told to log in again rather than seeing "检查期间连接已变化".
  if (row.auth_method === "oauth" && refreshRefused(home, row)) throw new ApiOAuthError("这个账号的登录已失效，请重新登录", row.service_id, true);
  const checked_at = new Date().toISOString();
  const protocol = row.auth_method === "mcp" ? withConnectorProtocols(home, store => store.get<StoredMcpConfiguration>(id), true) : null;
  if (!rememberConnectorCheck(home, id, { at: checked_at, revision: row.updated_at, outcome: "connected",
    authorization: row.auth_method === "none" || protocol?.mode === "none" ? "not-required" : "verified",
    ...("verified_account" in result ? { account: result.verified_account } : "account" in result && typeof result.account === "object" ? { account: result.account } : {}) })) throw connectorErrors["connector.connection.invalid"]("检查期间连接已变化，请重新检查");
  if ("tools" in result) remember(id, result.tools, result.resources);
  return { connection_id: id, checked_at, ...result };
}

/** Enabling is already committed; an unsuccessful check must not pretend it undid that change. */
export async function verifyEnabledConnection(home: string, id: string, remember: ConnectorMcpDirectory["remember"], control: ConnectorCheckControl = {}) {
  try { return { available: true, result: await checkConnectorConnection(home, id, remember, control) }; }
  catch {
    control.signal?.throwIfAborted(); await control.beforeEffect?.(); requireSynchronous(control.assertCurrent?.());
    return { available: false, reason: "连接已启用，但尚未通过检查；请检查账号授权，通用密钥需在使用它的服务中验证" };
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
const FAILURES: Record<PublicHttpsFailure, (detail: string) => Error> = {
  private_address: detail => { const error = pluginRequestErrors.private_address(detail); privateAddressRefusals.add(error); return error; }, timeout: detail => pluginRequestErrors.timeout(detail),
  too_large: detail => pluginRequestErrors.too_large(detail), read: detail => pluginRequestErrors.upstream(detail), redirect: detail => pluginRequestErrors.upstream(detail),
  connect: detail => pluginRequestErrors.upstream(detail),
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
 * disconnected, of another service, made for another package's installation (T-134), pinned to another origin (or, for a tenant's service, to none), or of a kind whose secret the Host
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
      if (target.service_kind === "source") throw pluginRequestErrors.service_unknown("来源目录连接槽仅供账号来源拉取");
      const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
      if (!service) throw pluginRequestErrors.service_unknown(`平台没有登记服务 ${target.service_id} 的请求来源`);
      const what = `连接槽 ${target.slot_id}`, origin = reachable(service, dispatch.url, what);
      return sendThrough(home, target.service_id, service, boundConnection(home, target, service, origin), dispatch, what, options);
    },
    describe(target) {
      if (target.service_kind === "source") return homeIntegrationRegistry(home).then(registry =>
        registry.hasSource(target.service_id) ? describeBinding(home, target, options, registry) : { bound: false });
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
  /** The installation the call runs as; a connection pinned to another is refused (T-134). */
  readonly install_id: string | undefined;
  granted(permission: string): boolean;
}

/**
 * The Host's side of a source call's account (S-95, C7): the connection the person chose for the source, which the pull read when it
 * began; nothing is looked up by slot and nothing is bound. The service's allowed origins, tenant domain, credential format and refresh
 * policy come exclusively from the declaring integration's Manifest (C-04). Everything else is a slot's rule: only declared origins,
 * only public addresses, redirects followed only where the request itself may go, and a connection that is gone, disabled, disconnected,
 * of another service or pinned to another installation refused rather than sent without its credential. The integration's installation
 * must hold `connections:use`, asked on every use.
 */
export function sourceAccountRequests(home: string, call: SourceAccountCall, options: PluginConnectionsPortOptions = {}): SourceAccountPort {
  const service: ConnectorRequestService | undefined = options.resolveService
    ? options.resolveService(call.service_id)
    : call.requestService
      ?? (call.origins?.length ? { origins: [...call.origins], credential: { token: "bearer" }, refresh: "none" } : undefined);
  const allowedMethods = call.readMethods?.length ? new Set<string>(call.readMethods) : null;
  const granted = () => {
    if (!call.granted(PLUGIN_CONNECTIONS_PERMISSION)) throw new ActionError("actions.forbidden", "这个集成插件通过账号发请求的权限没有开启，可以在插件设置里打开",
      { details: { permissions: [PLUGIN_CONNECTIONS_PERMISSION] } });
  };
  const install_id = call.install_id ?? "";
  return {
    async request(dispatch) {
      granted();
      if (allowedMethods) {
        if (!allowedMethods.has(dispatch.method)) throw new ActionError("plugin.connections_read_only", `来源拉取只能发 ${[...allowedMethods].join(", ")} 请求`);
      } else {
        assertSourceAccountMethod(dispatch.method);
      }
      if (!service) throw pluginRequestErrors.service_unknown(`服务 ${call.service_id} 的集成 Manifest 没有声明请求来源`);
      const what = "来源的账号", origin = reachable(service, dispatch.url, what);
      // A Home that has never saved an account has no connection to name; reading must not create its registry.
      if (!hasConnectorsStore(home)) throw pluginRequestErrors.connection_unavailable("来源的账号已不可用，请在来源上重新选择");
      const connection = withConnectorConnections(home, store => usableConnection(home, store, call.connection_id, call.service_id, service, origin, install_id));
      // The integration stopping (its instance let go, its permission turned off) is the call losing its authority, asked again at every
      // check the request makes after this, so a refresh still out when it stops keeps nothing of the answer (RAC-2463).
      const checked: PluginConnectionDispatch = { ...dispatch, current: () => { dispatch.current(); granted(); },
        beforeEffect: async () => { await dispatch.beforeEffect(); granted(); } };
      return sendThrough(home, call.service_id, service, connection, checked, what, options);
    },
    describe() {
      granted();
      if (!hasConnectorsStore(home)) return { bound: true, state: "disconnected" };
      return withConnectorConnections(home, store => {
        const connection = store.get(call.connection_id);
        if (!connection || pinnedToAnother(store, connection.connection_id, install_id)) return { bound: true, state: "disconnected" as const };
        const state = connection.service_id === call.service_id ? shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) : "disconnected";
        const origin = service?.tenant ? store.targetOrigin(connection.connection_id) : null;
        return { bound: true, display_name: connection.display_name, state, ...(origin ? { origin } : {}) };
      }, true) ?? { bound: true, state: "disconnected" };
    },
  };
}

/** The request's origin when the service may reach it; a tenant's service any of its own sites, the account's pinned one checked later. */
function reachable(service: ConnectorRequestService, url: URL, what: string): string {
  const origin = url.origin, tenant = service.tenant;
  if (tenant ? !origin.endsWith(`.${tenant.domain}`) : !service.origins.includes(origin)) {
    throw pluginRequestErrors.origin_refused(`${what}只能请求 ${tenant ? `所绑定账号的 ${tenant.domain} 站点` : service.origins.join("、")}`);
  }
  return origin;
}

/**
 * Where a redirect of a request sent to `sentTo` may lead (a refusal here means the redirect comes back as it is, unfollowed): for a tenant's service, or an account pinned to its site, nowhere but that same
 * origin (a gateway's included), so a redirect never widens the pin; otherwise any origin the service may reach.
 */
function followWithin(service: ConnectorRequestService, pinned: string | null, sentTo: URL, what: string): (next: URL) => void {
  return next => {
    if (service.tenant || pinned !== null) {
      if (next.origin !== sentTo.origin) throw pluginRequestErrors.origin_refused(`${what}只能请求 ${sentTo.origin}`);
    } else reachable(service, next, what);
  };
}

/** Sends with the connection's credential (refreshed once on a 401 the Host can refresh), or as the plugin wrote it when there is none. */
async function sendThrough(home: string, service_id: string, service: ConnectorRequestService, connection: UsableConnection | null,
  dispatch: PluginConnectionDispatch, what: string, options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  // Refuse plugin-supplied headers matching any custom `{ header }` credential scheme declared on this service, even on unbound
  // slots or alongside OAuth (C-02, S-57, S-69, S-95).
  const declaredCredentialHeaders = new Set<string>();
  for (const scheme of Object.values(service.credential)) {
    if (scheme && typeof scheme === "object" && "header" in scheme) {
      declaredCredentialHeaders.add(scheme.header.toLowerCase());
    }
  }
  if (declaredCredentialHeaders.size > 0) {
    for (const name of Object.keys(dispatch.headers)) {
      if (declaredCredentialHeaders.has(name.toLowerCase())) {
        throw new ActionError("plugin.connections_request_invalid", `请求头 ${name} 由宿主决定：凭据只来自人绑定的账号`);
      }
    }
  }
  const origin = dispatch.url.origin, tenant = service.tenant;
  if (connection === null) {
    if (tenant) throw pluginRequestErrors.origin_refused(`${what}要先由人选好账号，才知道请求哪个站点`);
    return send(dispatch, undefined, followWithin(service, null, dispatch.url, what), options);
  }
  const { connection_id, auth_method, revision, pinned } = connection, scheme = service.credential[auth_method]!;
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
        await control.beforeEffect(); current(); throw pluginRequestErrors.connection_unavailable("所绑定的账号需要重新授权，请在设置里检查连接");
      }
    };
    // An OAuth connection to a gateway service goes to the gateway of the site it was authorized for; the credential as its scheme writes it.
    const sendWith = async ({ token, authExtras }: { token: string; authExtras?: Record<string, string> }) => {
      const url = tenant?.gateway && auth_method === "oauth" ? gatewayUrl(tenant, service_id, dispatch.url, origin, authExtras) : dispatch.url;
      let header: Record<string, string>;
      try { if (!url) throw new Error("no gateway"); header = credentialHeader(scheme, service_id, auth_method, token); }
      catch { throw pluginRequestErrors.connection_unavailable("所绑定的账号缺少发请求要用的信息，请在设置里重新连接"); }
      return send({ ...dispatch, ...control, url }, header, followWithin(service, pinned, url, what), options);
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
function describeBinding(home: string, target: PluginConnectionTarget, options: PluginConnectionsPortOptions = {}, sourceRegistry?: IntegrationRegistry): PluginConnectionDescription {
  if (!hasConnectorsStore(home)) return { bound: false };
  const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    if (!connection) return { bound: false };
    const accountOwner = sourceRegistry ? sourceRegistry.connectionDeclarer(target.service_id)?.install_id : target.install_id;
    if (pinnedToAnother(store, connection.connection_id, accountOwner)) return { bound: true, state: "disconnected" };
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
    throw pluginRequestErrors.connection_unavailable("本人的连接只给本人、个人助理和本人的工作流用；这个调用方要在所在分区单独绑定账号");
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!hasConnectorsStore(home)) return null;
  return withConnectorConnections(home, store => {
    const binding = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return binding ? usableConnection(home, store, binding.connection_id, target.service_id, service, origin, target.install_id) : null;
  }, true) ?? null;
}

/** A connection bound to a plugin UUID may be used only by that installation (S-104). */
export function pinnedToAnother(store: ConnectorConnectionStore, connection_id: string, install_id: string | undefined): boolean {
  const pin = store.declarers.get(connection_id);
  return pin !== null && pin.install_id !== install_id;
}

/**
 * A connection that can send to `origin` for `service_id` as it is, to the installation `install_id` the request runs as; any other is
 * refused, not sent without its credential. A pin to another installation is refused before anything of the credential is read (S-104).
 */
function usableConnection(home: string, store: ConnectorConnectionStore, connection_id: string, service_id: string, service: ConnectorRequestService, origin: string, install_id: string)
  : UsableConnection {
  const connection = store.get(connection_id);
  if (connection && pinnedToAnother(store, connection.connection_id, install_id)) throw pluginRequestErrors.connection_unavailable("所绑定的账号不是为这个插件建的，请在设置里为它新建连接");
  const usable = connection && connection.service_id === service_id && shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) === "connected"
    && (connection.auth_method === "token" || connection.auth_method === "oauth") && service.credential[connection.auth_method] !== undefined;
  if (!usable) throw pluginRequestErrors.connection_unavailable("所绑定的账号已不可用，请在设置里重新选择或解除绑定");
  const pinned = store.targetOrigin(connection.connection_id);
  // A tenant's connection saved before its origin was pinned (BL-595) is usable again once the person connects it again.
  if (service.tenant && pinned === null) throw pluginRequestErrors.connection_unavailable("所绑定的账号还没记下它的站点，请在设置的「服务连接」里重新连接这个账号，插件才能用它");
  if ((pinned ?? origin) !== origin) throw pluginRequestErrors.connection_unavailable(`所绑定的账号只能请求 ${pinned}`);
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
  options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  const resendable = dispatch.method === "GET" || dispatch.method === "HEAD";
  for (let attempt = 0; ; attempt++) {
    const wait = resendable ? RESEND_AFTER_MS[attempt] : undefined;
    try {
      const response = await sendOnce(dispatch, credential, check, options);
      if (wait === undefined || !TRANSIENT_STATUS.has(response.status)) return response;
    } catch (error) {
      if (wait === undefined || !(error instanceof ActionError && TRANSIENT_FAILURE.has(error.code))) throw error;
    }
    await pause(wait, undefined, { signal: dispatch.signal });
  }
}

async function sendOnce(dispatch: PluginConnectionDispatch, credential: Record<string, string> | undefined, check: (next: URL) => void,
  options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  const headers = { "user-agent": "Molis-Work", ...dispatch.headers, ...credential };
  const response = await sendPublicHttps({ url: dispatch.url, method: dispatch.method, headers, ...(dispatch.body === undefined ? {} : { body: dispatch.body }),
    signal: dispatch.signal, beforeEffect: dispatch.beforeEffect, current: dispatch.current, redirect: { check, credentials: Object.keys(credential ?? {}) },
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.allowAddress ? { allowAddress: options.allowAddress } : {}), ...(options.testServer ? { testServer: options.testServer } : {}),
    failure: (reason, detail, outcome) => outcome === 'unknown' ? new ActionError('actions.outcome_unknown', detail + '；请求已发出，结果尚未确认，请先核对再决定是否重试') : FAILURES[reason](detail) });
  const visible: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) if (typeof value === "string" && visibleHeader(name)) visible[name] = value;
  return { status: response.status, headers: visible, body: response.body, authenticated: credential !== undefined };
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
  readonly home: string;
  readonly registry: () => Promise<IntegrationRegistry>;
  /** Each service's name as the person reads it (the service directory's titles); a service without one is named by its id. */
  readonly titles?: () => Promise<ReadonlyMap<string, string>>;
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

export function createConnectorSourcePort(options: ConnectorSourcePortOptions): PluginConnectorPort {
  const { home } = options;
  const requireSource = (registry: IntegrationRegistry, integration_id: string, service_id: string) => {
    const entry = registry.integration(integration_id);
    if (!entry || entry.declaration.kind !== "source" || entry.declaration.service_id !== service_id) {
      throw connectorSourcePullErrors.integration_unavailable(`集成 ${integration_id} 不是连接槽所用服务 ${service_id} 的账号来源`);
    }
  };
  return {
    async catalog() {
      const registry = await options.registry();
      return registry.listIntegrations("source").flatMap(({ declaration: { integration_id, service_id } }) => {
        const service = registry.connectionService(service_id);
        return service ? [{ ...catalogLabel(service), service_id, integration_id, category: service.declaration.category }] : [];
      });
    },
    async open(service_id, integration_id) {
      const registry = await options.registry();
      requireSource(registry, integration_id, service_id);
      return (await registry.bind(integration_id, "source", noAccount("-"))).signal_adapter.adapter;
    },
    async pull(target, request, run) {
      const registry = await options.registry(), source_id = target.record_key!;
      requireSource(registry, request.integration_id, target.service_id);
      run.current();
      const source = pullClass(request.cursor, request.intent);
      const account = accountOf(home, target, registry);
      if (!account) {
        const receipt = refusal(request.integration_id);
        recordPull(home, target, null, request.integration_id, source, receipt);
        return receipt;
      }
      const marker = markerOf(account);
      // Register synchronously after reading the binding, before the first wait. A slot's ABA cannot revive this controller.
      return withConnectorRequest(home, account.connection_id, run.signal, async signal => {
        const current = () => {
          signal.throwIfAborted(); run.current();
          requireSource(registry, request.integration_id, target.service_id);
          const now = accountOf(home, target, registry);
          if (!now || markerOf(now) !== marker) throw connectorSourcePullErrors.connection_changed("账号连接已断开或改变，请重新确认来源账号后拉取");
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
        // The account's scope is the registry's, read now for the instance this pull goes through; nothing of it comes from the integration.
        const scope = registry.sourceAccount(request.integration_id, target.project_id ?? undefined);
        if (!scope) throw connectorSourcePullErrors.integration_unavailable(`集成 ${request.integration_id} 不可用`);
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
                addressRefusal = { ok: false, mode: "live", failure: "configuration", message: "这个来源的地址解析到本机或内网，宿主不会访问", action: "请改用可从公网访问的地址" };
              }
              throw error;
            }
          } }) };
        const poll = () => runWithMolisWorkHome(home, () => untilAborted(driver.poll({ cursor: structuredClone(request.cursor), intent: { ...request.intent } }, control), signal));
        // The integration stopping while the pull is out (switched off, uninstalled, its instance let go) ends the pull as the integration
        // being gone, whichever way its driver then fails or answers: nothing of the answer is kept (RAC-2463).
        const stopped = () => connectorSourcePullErrors.integration_unavailable(`集成 ${request.integration_id} 在这次拉取进行中停了，这次拉取没有采用`);
        let result: ConnectorPullReceipt["result"];
        try { result = source ? await withObservationSource(source, poll) : await poll(); }
        catch (error) {
          if (signal.aborted) throw signal.reason;
          if (error && typeof error === "object" && ours.has(error)) throw error;
          if (!scope.live()) throw stopped();
          if (!addressRefusal) {
            hostLog.warn("connections", "source_pull_provider_failed", undefined, { driver_id: driver.driver_id });
            throw connectorSourcePullErrors.provider_failed("来源没有取得可信结果，这次拉取没有采用");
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
      const [registry, titles] = await Promise.all([options.registry(), options.titles?.() ?? Promise.resolve(new Map<string, string>())]);
      const pullable = new Set(registry.listIntegrations("source").map(entry => entry.declaration.service_id));
      const bound = hasConnectorsStore(home)
        ? withConnectorConnections(home, store => new Set(service_ids.filter(id => pullable.has(id) && store.list(id).some(row => row.enabled
          && supportsAccountSource(row) && !pinnedToAnother(store, row.connection_id, registry.connectionDeclarer(id)?.install_id)
          && shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) === "connected"))), true) ?? new Set<string>()
        : new Set<string>();
      return Object.fromEntries(service_ids.map(id => [id, { bound: bound.has(id), pullable: pullable.has(id), title: titles.get(id) ?? id }]));
    },
  };
}

/** A provider's events are plugin code's output: each must name itself and its times and carry an object, or the whole pull is not taken. */
function assertProviderEvents(result: ConnectorPullReceipt["result"]): void {
  if (!result || typeof result !== "object") throw connectorSourcePullErrors.provider_invalid("来源没有返回可用的结果，这次拉取没有采用");
  if (!result.ok) return;
  const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const when = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
  if (!Array.isArray(result.events) || !result.events.every(event => event && typeof event === "object" && text(event.raw_event_id) && text(event.provider_dedupe_id)
    && when(event.occurred_at) && when(event.observed_at) && event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload))) {
    throw connectorSourcePullErrors.provider_invalid("来源返回的事件不符合约定，这次拉取没有采用");
  }
}

/** The pending call, or the signal's reason as soon as it is aborted. */
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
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
function accountOf(home: string, target: PluginConnectionTarget, registry: IntegrationRegistry): ConnectorConnectionRecord | null {
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!hasConnectorsStore(home)) return null;
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    if (connection && target.service_kind === "source" && pinnedToAnother(store, connection.connection_id, registry.connectionDeclarer(target.service_id)?.install_id)) return null;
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
    result: { ok: false, mode: "live", failure: "needs_auth", message: "这个来源还没有选好可用的账号连接", action: "请在设置的“服务连接”里为这个来源选择账号" } };
}

const SOURCE_CREDENTIAL_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "private-token", "x-figma-token"]);
const SOURCE_TRANSPORT_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "upgrade", "keep-alive", "te", "trailer", "proxy-connection", "expect"]);
const SOURCE_HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/u;
const SOURCE_HEADER_VALUE_INVALID = /[^\t\x20-\x7e\x80-\xff]/u;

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
  if (!scope) throw connectorSourcePullErrors.integration_unavailable(`集成 ${integrationId} 不可用`);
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
  const allowPost = scope.readMethods?.includes("POST") === true;
  const includeOrigin = Boolean(scope.requestService?.tenant);
  return allowPost || includeOrigin
    ? createDeclaredSourceAccountClient(sending, call, scope.readMethods ?? ["GET", "HEAD"], includeOrigin)
    : createSourceAccountClient(sending, call);
}

/** Source account client for integrations whose Manifest declares `read_methods` (e.g. GraphQL/RPC `POST`) or `tenant` origin. */
function createDeclaredSourceAccountClient(
  port: SourceAccountPort,
  call: ConnectorCallControl,
  readMethods: readonly IntegrationSourceReadMethod[],
  includeOrigin: boolean,
): SourceAccountClient {
  const allowed = new Set<string>(readMethods);
  const current = () => { call.signal.throwIfAborted(); call.current(); call.signal.throwIfAborted(); };
  const beforeEffect = async () => { current(); await call.beforeEffect(); current(); };
  return Object.freeze({
    async request(request: Omit<PluginConnectionRequest, "record_key" | "signal">): Promise<PluginConnectionResponse> {
      current();
      if (!request || typeof request !== "object") throw new ActionError("plugin.connections_request_invalid", "请求必须是对象");
      const method = (request.method ?? "GET") as PluginConnectionMethod;
      if (!allowed.has(method)) throw new ActionError("plugin.connections_read_only", `来源拉取只能发 ${[...allowed].join(", ")} 请求`);
      if (typeof request.url !== "string" || request.url.length > 8 * 1024) throw new ActionError("plugin.connections_request_invalid", "网址必须是 8 KB 以内的文字");
      let url: URL;
      try { url = new URL(request.url); } catch { throw new ActionError("plugin.connections_request_invalid", "网址无效"); }
      if (url.protocol !== "https:" || url.username || url.password || url.hash) {
        throw new ActionError("plugin.connections_request_invalid", "只能请求不带账号密码和片段的 https 网址");
      }
      const headers: Record<string, string> = {};
      const entries = Object.entries(request.headers ?? {});
      if (entries.length > 32) throw new ActionError("plugin.connections_request_invalid", "请求头至多 32 个");
      for (const [name, value] of entries) {
        const key = name.toLowerCase();
        if (SOURCE_CREDENTIAL_HEADERS.has(key)) throw new ActionError("plugin.connections_request_invalid", `请求头 ${name} 由宿主决定：凭据只来自人绑定的账号`);
        if (SOURCE_TRANSPORT_HEADERS.has(key) || !SOURCE_HEADER_NAME.test(key)) throw new ActionError("plugin.connections_request_invalid", `不能设置请求头 ${name}`);
        if (typeof value !== "string" || value.length > 8 * 1024 || SOURCE_HEADER_VALUE_INVALID.test(value)) {
          throw new ActionError("plugin.connections_request_invalid", `请求头 ${name} 的值无效`);
        }
        headers[key] = value;
      }
      if (request.body !== undefined) {
        if (method === "GET" || method === "HEAD") throw new ActionError("plugin.connections_request_invalid", `${method} 请求不能带内容`);
        if (typeof request.body !== "string") throw new ActionError("plugin.connections_request_invalid", "请求内容必须是文字");
      }
      await beforeEffect();
      const response = await port.request({ url, method, headers, ...(request.body === undefined ? {} : { body: request.body }), signal: call.signal, beforeEffect, current });
      await beforeEffect();
      return response;
    },
    async describe(): Promise<PluginConnectionDescription> {
      current();
      const { bound, display_name, state, origin } = port.describe();
      return bound
        ? { bound, ...(display_name === undefined ? {} : { display_name }), ...(state === undefined ? {} : { state }), ...(includeOrigin && origin ? { origin } : {}) }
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
    const view = { ...store.view(row), state: shownState(homeDirectory, row, store.state(row), observations.read(row.connection_id).check ?? null), ...(row.auth_method === "mcp" ? { agent_available: Boolean(endpoint), ...(endpoint ? { mcp_endpoint: endpoint } : {}) } : {}),
      ...(custom ? { mcp_authentication: custom.mode, mcp_endpoint: custom.endpoint } : {}),
      ...(replacedOAuthShape(row) ? { reauth_note: REPLACED_OAUTH_NOTE } : {}) };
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
});

const builtin: WebSearchSourceView = { source_id: WEB_SEARCH_BUILTIN_SOURCE, kind: "builtin", title: "AnySearch", state: "ready", is_default: false };
const ANYSEARCH_PROVIDER = createAnySearchProvider();

/** The services that declare a web search, with their titles as the directory gives them in the reader's language. */
async function searchServices(home: string): Promise<Map<string, string>> {
  const registry = await homeIntegrationRegistry(home);
  const declared = new Set(registry.listIntegrations("web_search").map(entry => entry.declaration.service_id));
  return new Map(registry.connectionServices().flatMap(({ declaration, word }) => declared.has(declaration.service_id)
    ? [[declaration.service_id, word(declaration.title)] as const] : []));
}

type AccountView = ReturnType<typeof listConnectorConnectionViews>[number];
const hasSearchMethod = (row: AccountView) => row.auth_method === "token" || row.auth_method === "oauth";
function accountSource(row: AccountView, title: string, chosen: string): WebSearchSourceView {
  const name = row.display_name !== row.service_id && row.display_name !== title ? row.display_name : row.account_label;
  return { source_id: row.connection_id, kind: "connection", service_id: row.service_id, title, account_label: name ?? null,
    state: row.enabled && row.state === "connected" ? "ready" : "needs_attention", is_default: chosen === row.connection_id };
}

function findSource(home: string, chosen: string, services: Map<string, string>): WebSearchSourceView | undefined {
  if (chosen === WEB_SEARCH_BUILTIN_SOURCE) return { ...builtin, is_default: true };
  const row = readConnectorConnectionView(home, chosen);
  const title = row && services.get(row.service_id);
  return row && title && hasSearchMethod(row) ? accountSource(row, title, chosen) : undefined;
}

/** Every source in the order a person reads them: the built-in one, then each service's accounts, then services with none. */
export async function webSearchSettings(home: string): Promise<WebSearchSettingsView> {
  const services = await searchServices(home);
  const chosen = readWebSearchDefault(home);
  const connections = listConnectorConnectionViews(home).filter(hasSearchMethod);
  const sources: WebSearchSourceView[] = [{ ...builtin, is_default: chosen === WEB_SEARCH_BUILTIN_SOURCE }];
  for (const [serviceId, title] of services) {
    const accounts = connections.filter(row => row.service_id === serviceId);
    for (const row of accounts) sources.push(accountSource(row, title, chosen));
    if (!accounts.length) sources.push({ source_id: `service:${serviceId}`, kind: "service", service_id: serviceId, title, state: "not_connected", is_default: false });
  }
  const current = sources.find(source => source.source_id === chosen);
  return { default_source: chosen, default_unusable: !current || current.state !== "ready", sources, last_use: readWebSearchLastUse(home) };
}

/** Makes a source the default for later searches: the built-in one or a usable account of a declared search service. */
export async function setWebSearchDefault(home: string, sourceId: string, beforeEffect: () => Promise<void>): Promise<WebSearchSettingsView> {
  const services = await searchServices(home);
  await beforeEffect();
  const source = findSource(home, sourceId, services);
  if (!source) throw webSearchErrors.source_unknown("这个来源不能设为默认：先连上它的账号");
  if (source.state !== "ready") throw webSearchErrors.source_unusable("这个账号现在用不了，先在服务连接里修好再设为默认");
  writeWebSearchDefault(home, sourceId);
  return webSearchSettings(home);
}

interface SearchCall {
  readonly signal: AbortSignal; readonly audience: string; beforeEffect(): Promise<void>;
}

/**
 * A search through the default source as it is when the search starts. Every source is searched by a `WebSearchDriver` with the same
 * ports and its refusal said the same way: the built-in AnySearch driver needs no account; a connected account's driver is first given
 * its key, and the account must stay as it was for the whole search.
 */
export async function runWebSearch(home: string, input: { query: string; count?: number }, call: SearchCall): Promise<WebSearchQueryResponse> {
  const query = input.query.trim();
  if (query.length < 2) throw webSearchErrors.query_invalid("搜索词至少两个字");
  // How many results is the caller's to say; the platform cuts nothing. A service whose own API returns fewer is answered with what it returned.
  const count = Math.max(1, Math.trunc(input.count ?? 5));
  const chosen = readWebSearchDefault(home);
  const source = chosen === WEB_SEARCH_BUILTIN_SOURCE ? builtin : findSource(home, chosen, await searchServices(home));
  if (!source) throw webSearchErrors.source_unusable("默认的网页搜索来源已经不在了：去设置的「网页搜索」换一个，不会自动改用别的来源");
  if (source.state !== "ready") throw webSearchErrors.source_unusable(`默认的网页搜索来源 ${source.title} 现在用不了：去服务连接修好，或在「网页搜索」换一个；不会自动改用别的来源`);
  const driver = source.kind === "builtin" ? anySearchDriver(() => call.beforeEffect()) : webSearchDriver(source.service_id!);
  if (!driver) throw webSearchErrors.source_unusable(`${source.title} 的搜索还不能由平台调用`);
  const maximum = driver.max_query_characters;
  if (maximum && [...query].length > maximum) throw webSearchErrors.query_invalid(`${source.title} 每次最多搜索 ${maximum} 个字符，请缩短搜索词`);
  if (source.kind === "builtin") {
    const current = () => call.signal.throwIfAborted();
    return searchThrough(home, source, driver, { query, count, fetch: noFetch }, call, current);
  }
  return connectedSearch(home, source, driver, { query, count }, call);
}

async function finishSearch(home: string, source: WebSearchSourceView, results: WebSearchResult[], call: SearchCall, current: () => void): Promise<WebSearchQueryResponse> {
  const searchedAt = new Date().toISOString();
  await call.beforeEffect(); call.signal.throwIfAborted();
  current();
  const used = { source_id: source.source_id, ...(source.service_id ? { service_id: source.service_id } : {}), title: source.title, ...(source.kind === "connection" ? { account_label: source.account_label ?? null } : {}) };
  writeWebSearchLastUse(home, { source_id: source.source_id, title: source.title, account_label: source.account_label ?? null, used_at: searchedAt, audience: call.audience });
  return { source: used, results, searched_at: searchedAt };
}

/** One search through a driver, and its failure in the person's words. `revision` is the account's, when the source is one. */
async function searchThrough(home: string, source: WebSearchSourceView, driver: WebSearchDriver,
  ports: { readonly query: string; readonly count: number; readonly token?: string; readonly fetch: typeof fetch }, call: SearchCall, current: () => void, revision?: string): Promise<WebSearchQueryResponse> {
  let results: WebSearchResult[];
  try {
    results = await driver.search({ ...ports, signal: call.signal });
  } catch (error) {
    // A call stopped or no longer allowed fails inside the service's request too, which reads it as a network failure: say it as it is.
    current(); await call.beforeEffect(); call.signal.throwIfAborted(); current();
    if (isMaterialProxyConfigurationError(error)) throw error;
    const failure = driver.failure(error);
    if (!failure) throw webSearchErrors.network(`没连上 ${source.title}，稍后再试`);
    if (failure.kind === "needs_auth") {
      if (failure.status === 401 && revision !== undefined) rememberConnectorCheck(home, source.source_id, { at: new Date().toISOString(), revision, outcome: "failed",
        authorization: "required", code: SEARCH_AUTH_REFUSED });
      throw webSearchErrors.needs_auth(`${source.title} 拒绝了这把密钥（${failure.status ?? ""}），请在服务连接里换一把`);
    }
    if (failure.kind === "rate_limited") throw webSearchErrors.rate_limited(`${source.title} 说查得太快了${failure.retryAfterAt ? `，${failure.retryAfterAt} 之后再试` : "，稍后再试"}`);
    if (failure.status === 402) throw webSearchErrors.provider(`${source.title} 账户余额不足，充值后再搜`);
    if (failure.kind === "network") throw webSearchErrors.network(`没连上 ${source.title}${failure.status ? `（${failure.status}）` : ""}，稍后再试`);
    throw webSearchErrors.provider(`${source.title} 没能完成这次搜索${failure.status ? `（${failure.status}）` : ""}，稍后再试`);
  }
  return finishSearch(home, source, results, call, current);
}

/** A connected account's search: its key, its guarded fetch, and the account unchanged from the start of the search to its last use. */
async function connectedSearch(home: string, source: WebSearchSourceView, driver: WebSearchDriver, request: { query: string; count: number }, call: SearchCall): Promise<WebSearchQueryResponse> {
  const id = source.source_id, serviceId = source.service_id!;
  const revision = withConnectorConnections(home, store => store.require(id, serviceId).updated_at, "required");
  const current = () => {
    call.signal.throwIfAborted();
    const row = withConnectorConnections(home, store => store.get(id), true);
    if (!row || !row.enabled || row.disconnected_at || row.updated_at !== revision) throw webSearchErrors.changed("搜索期间这个账号变了，请重新搜索");
  };
  const control = { signal: call.signal, beforeEffect: () => call.beforeEffect(), current };
  return withConnectorRequest(home, id, call.signal, async signal => {
    const access = await resolveApiConnection(home, id, { ...control, signal }, serviceId).catch(async error => {
      await call.beforeEffect();
      signal.throwIfAborted();
      current();
      if (
        (error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "actions.cancelled"))
        || (error instanceof Error && error.name === "AbortError")
      ) {
        throw error;
      }
      throw webSearchErrors.needs_auth(`${source.title} 的密钥用不了，请在服务连接里换一把`);
    });
    if (!access) throw webSearchErrors.needs_auth(`${source.title} 的密钥用不了，请在服务连接里换一把`);
    return searchThrough(home, source, driver, { ...request, token: access.token, fetch: controlledConnectorFetch(access.fetchImpl ?? globalThis.fetch, { ...control, signal }) },
      { ...call, signal }, current, revision);
  });
}

/** The built-in source's `fetch` port: AnySearch is reached only through its one transport, so a request through this port is refused. */
const noFetch: typeof fetch = () => Promise.reject(new Error("AnySearch is reached only through anysearch-transport.ts"));

/**
 * The built-in source's driver: one AnySearch `search` call through the one AnySearch transport (`anysearch-transport.ts`, S-10), read
 * with the search layer's own AnySearch adapter. It needs no key, and it is given a `fetch` that refuses (`noFetch`): AnySearch is reached
 * only through that transport, which pins the public address it resolved. A caller with no signal gets a search it cannot stop. `beforeDispatch` is the call's own check, run before anything is
 * sent. Nothing is stored and no result page is fetched: the snippet is the one AnySearch returns.
 */
function anySearchDriver(beforeDispatch: () => Promise<void>): WebSearchDriver {
  return {
    async search({ query, count, signal = new AbortController().signal }) {
      let proxyError: ActionError | undefined;
      const transport = createAnySearchTransport({
        beforeDispatch: async () => { await beforeDispatch(); signal.throwIfAborted(); }, assertCurrent: () => signal.throwIfAborted(),
        onProxyError: error => { proxyError = error; },
      });
      const execute = (request: SearchProviderExecutionRequest) => transport.execute({ appId: "molis-work", signal,
        binding: { providerId: "anysearch", providerVersion: ANYSEARCH_PROVIDER.descriptor.version, bindingRevision: 1, transportProfileFingerprint: ANYSEARCH_TRANSPORT_PROFILE_ID,
          transportProfileId: ANYSEARCH_TRANSPORT_PROFILE_ID },
        request: { providerId: request.providerId, operation: request.operation, body: request.body } });
      try {
        const { candidates } = await ANYSEARCH_PROVIDER.search!({ lane: { id: "web", query }, limit: count, signal }, { execute });
        return candidates.filter(item => /^https?:\/\//iu.test(item.url)).slice(0, count)
          .map(item => ({ title: item.title, url: item.url, snippet: snippetOf(item.snippet, query) }));
      } catch (error) {
        throw proxyError ?? error;
      } finally {
        await transport.shutdown?.().catch(() => undefined);
      }
    },
    // The adapter turns whatever the transport throws into its own error; a refusal of the call is found again by the caller's own check.
    // Not reaching AnySearch (no connection, a timeout, an error status) is said as such, with the status when there was one.
    failure: error => {
      if (!(error instanceof SearchError)) return null;
      const status = error.safeContext?.status;
      if (error.code === "rate_limited") return { kind: "rate_limited" };
      if (error.code === "provider_unavailable" || error.code === "deadline_exceeded") return { kind: "network", ...(status ? { status } : {}) };
      return { kind: "provider", ...(status ? { status } : {}) };
    },
  };
}

/** The paragraph of the result text that says most about the query, without images, link targets or headings marks; at most 300 characters. */
function snippetOf(markdown: string, query: string): string {
  const text = markdown.replace(/!\[[^\]]*\]\([^)]*\)/gu, "").replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/^[ \t]*#{1,6}[ \t]*/gmu, "");
  const terms = new Set(query.toLowerCase().match(/[a-z][a-z0-9+-]{2,}/gu) ?? []);
  for (const phrase of query.match(/[\p{Script=Han}]+/gu) ?? []) for (let index = 0; index + 1 < phrase.length; index++) terms.add(phrase.slice(index, index + 2));
  const paragraphs = text.split(/\n\s*\n/gu).map((body, index) => ({ body: body.replace(/\s+/gu, " ").trim(), index })).filter(item => item.body.length >= 40);
  const best = paragraphs.map(item => ({ ...item, score: [...terms].filter(term => item.body.toLowerCase().includes(term)).length }))
    .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.body ?? text.replace(/\s+/gu, " ").trim();
  return cutWithEllipsis(best, 300);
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
    if (row && "project_id" in row && row.project_id !== scope.project_id) throw new ActionError("actions.forbidden", "连接不属于当前工作项目");
    return row;
  };
  return { id: "molis.connection-ready", version: "1", params,
    checkParams: input => validParams(input) ? undefined : "需要所选连接、真实账号或空值，以及任务所需的精确能力引用",
    authorize: async (scope, input) => { connection(scope, (await read(scope)).connections, input as ReadyParams); },
    read: async (scope, input, signal) => {
      const expected = input as ReadyParams, result = await read(scope, signal);
      signal.throwIfAborted();
      const row = connection(scope, result.connections, expected), source = { ref: `connector:${expected.connection_id}` };
      const pending = (note: string) => ({ status: "pending" as const, source, note });
      if (!row) return { status: "failed", source, note: "所选连接已移除，请明确选择连接后重新等待" };
      if (result.paused) return pending("工作已暂停，连接修复不会自动启动它");
      const status = row.status;
      if (!row.enabled || status.configuration.state !== "complete" || status.connectivity.state !== "connected") return pending("所选连接仍需启用、修复或检查");
      const check = status.connectivity.last_check;
      if (!status.connectivity.current || check?.outcome !== "connected") return pending("当前配置尚未通过连接检查");
      if (expected.expected_account) {
        const account = check.account, wanted = expected.expected_account;
        if (!account || (wanted.account_id ? account.account_id !== wanted.account_id : account.login !== wanted.login)) return pending("当前检查尚未确认所选账号，请核对账号后重试");
      }
      if (!expected.required_actions.every(ref => status.capabilities.entries.some(entry => entry.capability_id === ref.capability_id && entry.provider_id === ref.provider_id && entry.available))) return pending("原任务需要的能力或当前助理权限尚未全部满足");
      return { status: "satisfied", source, note: "所选连接、账号要求和必要能力已通过当前检查；按最新任务继续，派出时仍复核授权" };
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
