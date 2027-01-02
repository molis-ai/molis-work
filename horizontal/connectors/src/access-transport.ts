import { setTimeout as pause } from "node:timers/promises";
import { ActionError, type ActionAccount, defineErrorCodes, serviceOutcomeUnknown } from "@molis-ai/molis-work-contracts/platform/actions";
import { CREDENTIAL_HEADERS, HEADER_NAME, HEADER_VALUE_INVALID, METHOD_OVERRIDE_HEADERS, PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionDescription, type PluginConnectionMethod, type PluginConnectionRequest, type PluginConnectionResponse, TRANSPORT_HEADERS, isGraphqlRead } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { IntegrationSourceReadMethod, PluginConnectionCredentialDeclaration, SourceReadPost } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { type ConnectorCallControl, type ConnectorConnectionRecord, type ConnectorRequestService, type SourceAccountClient, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { type PluginConnectionDispatch, type PluginConnectionTarget, type SourceAccountPort, assertSourceAccountMethod, currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { assertJsonMatches, createExecutionLifetime, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { oauthValueTemplate } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import {
  dropHomeTable, existingHomeTable, homeSlot, homeTable, type PublicHttpsFailure, type PublicHttpsTestServer, type PublicLookup, sendPublicHttps, sendPublicHttpsResponse,
} from "@molis-ai/molis-work-host-base";
import { cliConnectionApi, credentialEcho, inspectCliConnection } from "./cli.js";
import { connectorHost, type SourceAccountScope } from "./connector-host.js";
import { oauthRefreshGuard } from "./oauth-authorization.js";
import { credentialHeader, gatewayUrl, oauthListKey, type OAuthNetwork, tokenParts } from "./oauth-declarations.js";
import { apiOAuthContext, ApiOAuthError, boundMethod, type OAuthConfiguration, resolveApiOAuthToken } from "./oauth-refresh.js";
import { type ConnectorConnectionStore, pluginBindingScope } from "./store-connections.js";
import {
  apiOAuthConnectionId, hasConnectorsStore, lastConnectorCheck, onConnectorResourcesClose, replacedOAuthShape, subscribeConnectorChanges,
  withConnectorConnections, withConnectorObservations, withConnectorProtocols, withConnectorRequest,
} from "./store-lifecycle.js";
import {
  clearRefreshRefused, type ConnectionUse, inRun, markRefreshRefused, recordConnectionUse, refreshRefused, shownState, useOfError, useOfStatus,
} from "./store.js";

export interface ApiConnectionAccess {
  connection: ConnectorConnectionRecord;
  cliAccount?: { login: string; account_id: string };
  token: string;
  authExtras: Record<string, string> | undefined;
  fetchImpl: typeof fetch | undefined;
}

export interface AccountAction {
  readonly declaration: ActionAccount;
  /** A confirmed request may be dispatched just once, even if the provider returns 401. */
  onDelivery?(): void;
  readonly upload?: Uint8Array;
  scopeRefused?(): never;
  readonly material?: (bytes: Buffer) => Promise<unknown>;
}

export type ReaderTarget = { kind: "document_import" | "recent_mail"; access: ApiConnectionAccess };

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
  const current = (observe: boolean) => {
    // A rename can advance the revision while the refresh is in flight (BM-1117).
    // Check the original authorization after reading the row and before writing any observation.
    control.current();
    const latest = observe ? withConnectorConnections(home, store => store.require(id, service), "required") : connection;
    accountCurrent();
    return latest;
  };
  if (!connection.enabled || connection.disconnected_at || connection.auth_method === "mcp" || connection.auth_method === "none") throw connectorErrors["connector.connection.invalid"]("Connection cannot read this API", { key: "workbench.connectors.error.api-account" });
  const refresh = forceRefresh !== false;
  // A refresh the token endpoint refuses marks the current authorization. A successful forced refresh clears that mark.
  const refreshing = async <T>(run: () => Promise<T>, refusedBy: (error: unknown) => boolean): Promise<T> => {
    let value: T;
    try { value = await run(); }
    catch (error) {
      await control.beforeEffect();
      const refused = refusedBy(error);
      const latest = current(refused);
      if (refused) markRefreshRefused(home, latest);
      throw error;
    }
    await control.beforeEffect();
    const latest = current(refresh);
    if (refresh) clearRefreshRefused(home, latest);
    return value;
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

// ---------------------------------------------------------------------------
// Plugin connection requests, tenant token exchange & public HTTPS transport
// ---------------------------------------------------------------------------

// The Host's side of a plugin's `services.connections` (S0b-2, security invariants S-57 and S-69): which account a slot is bound to, the
// credential, the origins it may reach and the transport. The runtime client (packages/plugin-runtime `createPluginConnectionsClient`)
// has already checked the call, the permission, the slot and the request's shape before anything reaches here.

export const pluginRequestErrors = defineErrorCodes("connector.plugin_requests", {
  service_unknown: "invalid", origin_refused: "forbidden", connection_unavailable: "conflict",
  private_address: "forbidden", timeout: "timeout", too_large: "too_large", upstream: "upstream",
  /** What arrived is not to be kept, and would not be the next time either: unlike `upstream`, it is not asked for again. */
  content_refused: "upstream",
});

/**
 * The scope an installation slot's bindings live under (connector-host `pluginBindingScope` writes every plugin scope). `install_id` is
 * the installation identity (`installIdentity`: the plugin UUID), the same in every project and across uninstall/reinstall
 * (Decision 70 / SLIM-03), so a binding stays keyed to `plugin_uuid` until explicitly unbound by the person; another plugin never reads it.
 */
export function pluginSlotScope(install_id: string): string {
  return pluginBindingScope({ install_id });
}

/** A target's scope: an installation slot's, or a `per_record` slot's, which is also the call's project's and the record's (S-71 provisional). */
export function targetScope(target: Pick<PluginConnectionTarget, "install_id" | "project_id" | "record_key">): string {
  return target.project_id === undefined && target.record_key === undefined ? pluginSlotScope(target.install_id)
    : pluginBindingScope({ install_id: target.install_id, project_id: target.project_id!, record_key: target.record_key! });
}

/** Response headers a plugin may see: no cookies, nothing that names the credential. */
const VISIBLE = new Set(["content-type", "content-language", "etag", "last-modified", "location", "retry-after", "cache-control", "date", "link", "x-poll-interval"]);
const visibleHeader = (name: string) => VISIBLE.has(name) || name.startsWith("x-ratelimit-");

/** The refusals this Host made because an address resolved to this computer or a private network; a source pull reads them as setup (BL-1008). */
export const privateAddressRefusals = new WeakSet<Error>();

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

/** A request whose 200 is a file: `receive` takes it as it arrives, from the start again when it is resent, with the secrets no file may repeat. */
export interface AccountDispatch extends PluginConnectionDispatch {
  receive?(body: AsyncIterable<Uint8Array>, secrets: readonly string[]): Promise<void>;
}

/** How long a download may bring nothing before it counts as a broken connection. Not a limit on the whole: one that keeps coming goes on. */
const SILENT_MS = 60_000;

export interface PluginConnectionsPortOptions {
  /** Only for tests: `SILENT_MS`. */
  readonly silentMs?: number;
  /** Only for tests: how names resolve, which addresses a connection may use (a local server) and that server. */
  readonly lookup?: PublicLookup;
  allowAddress?(address: string): boolean;
  readonly testServer?: PublicHttpsTestServer;
  /** Optional override for resolving a service's Manifest request profile (used in tests). */
  resolveService?(serviceId: string): ConnectorRequestService | undefined;
}

export function queryCredential(url: URL, field: string, token: string): Record<string, string> {
  if (url.searchParams.has(field)) throw pluginRequestErrors.origin_refused("Caller supplied a reserved credential parameter", { key: "common.error.forbidden" });
  url.searchParams.set(field, token);
  return {};
}

export function attachTokenPartsHeader(
  dispatchHeaders: Readonly<Record<string, string>>,
  target: URL,
  targetHeaders: Record<string, string>,
  parts: ReturnType<typeof tokenParts>,
): void {
  if (!parts.header) return;
  const { header: name, query, value } = parts.header;
  if (Object.hasOwn(dispatchHeaders, name) || target.searchParams.has(query)) {
    throw new ActionError("plugin.connections_request_invalid", "Account credential supplied by the caller", { text_key: "common.error.invalid" });
  }
  targetHeaders[name] = value;
  target.searchParams.set(query, value);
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
  const revoke = connectorHost().onPermissionRevoked(home, drop);
  const entry: TenantToken = { url, token, until, drop };
  held.set(id, entry);
}

/** An application credential proves the application id. Neither the exchange reply nor its temporary key belongs to the reader. */
export async function exchangeCredential(home: string, connectionId: string | undefined, dispatch: PluginConnectionDispatch, exchange: NonNullable<PluginConnectionCredentialDeclaration["exchange"]>,
  username: string, secret: string, reader?: ReaderTarget["kind"]): Promise<PluginConnectionResponse | { token: string; kept?: true }> {
  const url = new URL(exchange.url);
  if (url.origin !== dispatch.url.origin) throw pluginRequestErrors.origin_refused("Credential exchange origin mismatch", { key: "workbench.connectors.error.site-mismatch" });
  const stored = connectionId ? existingHomeTable(home, tenantTokens)?.get(connectionId) : undefined;
  const start = Date.now();
  if (stored && stored.url === exchange.url && stored.until > start) return { token: stored.token, kept: true };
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

/**
 * Whether an answer refuses the exchanged token itself. A service may end one before its time (WeCom says so), and the application credential is
 * still good then: the token kept for the connection is let go, so the next request exchanges again.
 */
export function exchangedTokenRefused(home: string, connectionId: string | undefined, exchange: NonNullable<PluginConnectionCredentialDeclaration["exchange"]>,
  token: string, response: PluginConnectionResponse): boolean {
  if (!exchange.expired) return false;
  let code: unknown;
  try { code = JSON.parse(response.body)?.[exchange.expired.field]; } catch { return false; }
  if (typeof code !== "number" || !exchange.expired.codes.includes(code)) return false;
  const kept = connectionId ? existingHomeTable(home, tenantTokens)?.get(connectionId) : undefined;
  if (kept?.token === token) kept.drop();
  return true;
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
  /** Manifest-declared reads by POST, each with its exact address and the closed shape of its body. */
  readonly readPosts?: readonly SourceReadPost[];
  readonly oauthRoute?: SourceAccountScope["oauthRoute"];
  readonly install_id: string;
  granted(permission: string): boolean;
}

export function requireAccountGrant(scope: Pick<SourceAccountCall, "granted">): void {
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
export function sourceAccountRequests(home: string, call: SourceAccountCall, options: PluginConnectionsPortOptions = {}):
  Pick<SourceAccountPort, "describe"> & { request(dispatch: AccountDispatch): Promise<PluginConnectionResponse> } {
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
      const checked: AccountDispatch = { ...dispatch, current: () => { dispatch.current(); granted(); },
        beforeEffect: async () => { await dispatch.beforeEffect(); granted(); } };
      const lifetime = createExecutionLifetime({ signal: checked.signal,
        watch: { check: granted, subscribe: changed => connectorHost().onPermissionRevoked(home, changed) } });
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
      return withConnectorConnections(home, (store, readProtocol) => {
        const connection = store.get(call.connection_id);
        if (!connection || connection.service_id !== call.service_id || store.addressChange(connection)) return { bound: true, state: "disconnected" as const };
        const state = shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id));
        const origin = service?.tenant ? store.targetOrigin(connection.connection_id) : null;
        const isOAuth = connection.auth_method === "oauth";
        const rawOAuthContext = !isOAuth ? undefined : call.oauthRoute
          ? selectedRoute(call, readProtocol<OAuthConfiguration>(connection.connection_id))
          : apiOAuthContext(home, connection.connection_id);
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

/** For an ordinary GET source, return only the selected list key or a kept identity query parameter. */
function selectedRoute(call: SourceAccountCall, config: OAuthConfiguration | null | undefined): Record<string, string> {
  const owner = call.oauthRoute?.(config?.grant);
  if (!config || config.protocol !== "oauth" || config.serviceId !== call.service_id || owner?.install_id !== call.install_id) {
    throw pluginRequestErrors.connection_unavailable("Source OAuth route is unavailable", { key: "workbench.connectors.error.source-account" });
  }
  const method = boundMethod(config, owner), { identity } = method;
  const keys = new Set<string>(), sources: readonly string[] = identity.account_id.flat();
  const selected = oauthListKey(identity);
  if (selected) keys.add(selected);
  for (const value of Object.values(identity.query ?? {})) {
    const query = oauthValueTemplate(value);
    if (query?.kind === "context" && sources.includes(`context:${query.key}`) && method.keep?.some(kept => kept.key === query.key)) keys.add(query.key);
  }
  keys.delete("client_id");
  keys.delete("account_id");
  return Object.fromEntries(Object.entries(config.context).filter(([key]) => keys.has(key)));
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
export function reachable(service: ConnectorRequestService, url: URL, what: string): string {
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
    try { return decodeURIComponent(path).replace(/\/+$/u, "").split("/"); }
    catch { throw new ActionError("plugin.connections_read_only", "Invalid request path", { text_key: "common.service.forbidden" }); }
  };
  const parts = segments(url.pathname);
  // C-08: a different query cannot turn a delivery endpoint into a read.
  const expected = segments(template.split("?", 1)[0]!);
  return parts.length === expected.length && expected.every((segment, i) => segment.startsWith("{") || segment === parts[i]);
}

type AccountReader = Pick<SourceAccountCall, "service_id" | "readMethods" | "readPosts">;

/** Identity and feed readers can share a GraphQL endpoint with actions. A slot has no reader grant. */
function readerQuery(reader: AccountReader, dispatch: PluginConnectionDispatch) {
  if (dispatch.method !== "POST" || !reader.readMethods?.includes("POST") || !dispatch.body) return false;
  let query: unknown;
  try { query = JSON.parse(dispatch.body)?.query; } catch { return false; }
  return isGraphqlRead(query) && dispatch.body === JSON.stringify({ query });
}

const READ_POST_FORBIDDEN_FIELDS = new Set(["operationName", "extensions", "_method"]);

function isGraphqlReadBody(body: Record<string, unknown>): boolean {
  return typeof body.query === "string"
    && isGraphqlRead(body.query)
    && Object.keys(body).every(key => key === "query" || key === "variables");
}

function isGraphqlReadSchema(schema: SourceReadPost["body"]): boolean {
  if (!("type" in schema) || schema.type !== "object") return false;
  const query = schema.properties.query;
  return Boolean(
    query
    && "type" in query
    && query.type === "string"
    && typeof query.const === "string"
    && isGraphqlRead(query.const)
    && Array.isArray(schema.required)
    && schema.required.includes("query")
    && Object.keys(schema.properties).every(key => key === "query" || key === "variables"),
  );
}

/**
 * Whether a source's POST is one of the reads its Manifest declares: the exact address, and a body of the declared shape written the one way
 * JSON.stringify writes it, so no repeated key says something else to the service. An address the service's sends go to is a write whatever the
 * Manifest calls it, unless the body carries a closed GraphQL read envelope (`{ query, variables? }`) whose `query` is required in the schema.
 */
function declaredRead(reader: AccountReader, dispatch: PluginConnectionDispatch, delivery: boolean) {
  if (dispatch.method !== "POST" || !dispatch.body) return false;
  let body: unknown;
  try { body = JSON.parse(dispatch.body); } catch { return false; }
  if (dispatch.body !== JSON.stringify(body)) return false;
  const bodyRecord = isRecord(body) ? body : null;
  if (bodyRecord && Object.keys(bodyRecord).some(key => READ_POST_FORBIDDEN_FIELDS.has(key))) return false;
  const hasStringQuery = bodyRecord !== null && typeof bodyRecord.query === "string";
  if (hasStringQuery && !isGraphqlReadBody(bodyRecord)) return false;
  if (delivery && !hasStringQuery) return false;
  return reader.readPosts?.some(post => {
    if (post.url !== dispatch.url.href) return false;
    if (hasStringQuery && !isGraphqlReadSchema(post.body)) return false;
    try { assertJsonMatches(post.body, body, () => { throw null; }); return true; } catch { return false; }
  }) === true;
}

/** Slots cannot use an upgraded grant or a pasted token of unknown scope to write. */
export function checkAccountRead(home: string, reader: AccountReader, connection: Pick<ConnectorConnectionRecord, "connection_id" | "auth_method">,
  dispatch: PluginConnectionDispatch) {
  const integrations = connectorHost().integrations.of(home);
  const service = integrations.connectionService(reader.service_id);
  if (!service) return;
  const write = dispatch.method !== "GET" && dispatch.method !== "HEAD";
  const additional = service.declaration.additional_scopes;
  // S-69: a declared read stays a read after the person lets the account write. It goes to its own address or nowhere.
  const isDelivery = (url: URL) => service.sendRequests.some(({ method, path }) => method === dispatch.method && matchesDeliveryPath(path, url));
  if (write && reader.readPosts && declaredRead(reader, dispatch, isDelivery(dispatch.url))) return () => {
    throw new ActionError("plugin.connections_read_only", "A declared read is not redirected", { text_key: "common.service.forbidden" });
  };
  // Web search services (e.g. Tavily, DeepSeek Search) declare read_methods: ["POST"] without read_posts, sources, or write actions.
  const webSearchPost = dispatch.method === "POST"
    && reader.readMethods?.includes("POST") === true
    && !reader.readPosts
    && !additional?.length
    && service.sendRequests.length === 0
    && !integrations.listIntegrations("source").some(entry => entry.declaration.service_id === reader.service_id)
    && integrations.listIntegrations("web_search").some(entry => entry.declaration.service_id === reader.service_id && entry.declaration.read_methods?.includes("POST"));
  if (webSearchPost) return;
  const tokenWrite = write && connection.auth_method === "token";
  if (!additional?.length && !write) return;
  const granted = withConnectorProtocols(home, store => store.get(connection.connection_id)?.grantedScopes, true);
  const restricted = granted === undefined ? tokenWrite : granted.some(scope => additional?.includes(scope));
  if (!restricted && (!write || readerQuery(reader, dispatch))) return;
  const undeclaredSourceWrite = write && Boolean(reader.readMethods) && !readerQuery(reader, dispatch);
  const check = (url: URL) => {
    if ((restricted || undeclaredSourceWrite) && write || isDelivery(url)) {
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
export function followWithin(service: ConnectorRequestService, pinned: string | null, sentTo: URL, what: string, checkRead?: (url: URL) => void): (next: URL) => void {
  return next => {
    checkRead?.(next);
    if (service.tenant || pinned !== null) {
      if (next.origin !== sentTo.origin) throw pluginRequestErrors.origin_refused(`${what} redirect leaves the bound origin`, { key: "workbench.connectors.error.account-origin", args: { origin: sentTo.origin } });
    } else reachable(service, next, what);
  };
}

export function refuseCredentialHeaders(service: ConnectorRequestService, dispatch: PluginConnectionDispatch) {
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
export async function sendThrough(home: string, reader: AccountReader, service: ConnectorRequestService, connection: UsableConnection | null,
  dispatch: AccountDispatch, what: string, options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  refuseCredentialHeaders(service, dispatch);
  const { service_id } = reader;
  const origin = dispatch.url.origin, tenant = service.tenant;
  if (connection === null) {
    if (tenant) throw pluginRequestErrors.origin_refused("Tenant request requires an account", { key: "common.service.account-choice" });
    return send(dispatch, undefined, followWithin(service, null, dispatch.url, what), options, []);
  }
  const { connection_id, auth_method, revision, pinned } = connection, scheme = service.credential[auth_method]!;
  const checkRead = checkAccountRead(home, reader, connection, dispatch);
  const exchange = auth_method === "token" && connectorHost().integrations.of(home).connectionService(service_id)?.declaration.card?.credential?.exchange;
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
    const sendWith = async (access: { token: string; authExtras?: Record<string, string> }): Promise<PluginConnectionResponse> => {
      const { token, authExtras } = access;
      const url = tenant?.gateway && auth_method === "oauth" ? gatewayUrl(tenant, service_id, dispatch.url, origin, authExtras) : dispatch.url;
      if (exchange) {
        const parts = tokenParts(service_id, token, home);
        const result = await exchangeCredential(home, connection_id, { ...dispatch, ...control }, exchange, parts.username!, parts.token);
        if ("status" in result) return result;
        const target = new URL(dispatch.url);
        const header = exchange.as_query ? queryCredential(target, exchange.as_query, result.token) : credentialHeader(scheme, { token: result.token });
        attachTokenPartsHeader(dispatch.headers, target, header, parts);
        const sent = { ...dispatch, ...control, url: target }, secrets = [parts.token, result.token, ...(parts.header ? [parts.header.value] : [])];
        if (sent.receive) return receiveOnce(sent, sent.receive, header, undefined, options, secrets);
        const reply = await sendOnce(sent, header, undefined, options, secrets);
        // Only a read is asked again, and only when it went out with a kept token: a new one the service refuses is the person's to look at.
        const again = exchangedTokenRefused(home, connection_id, exchange, result.token, reply) && result.kept && (dispatch.method === "GET" || dispatch.method === "HEAD");
        return again ? sendWith(access) : reply;
      }
      let header: Record<string, string>, parts: ReturnType<typeof tokenParts>, target: URL;
      try {
        if (!url) throw new Error("no gateway");
        parts = auth_method === "token" ? tokenParts(service_id, token, home) : { token };
        target = new URL(url);
        header = credentialHeader(scheme, parts);
      } catch { throw pluginRequestErrors.connection_unavailable("Bound account lacks required request metadata", { key: "workbench.connectors.error.reconnect" }); }
      attachTokenPartsHeader(dispatch.headers, target, header, parts);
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

/** A bound account awaiting the person's confirmation cannot even send an anonymous request. */
export function usableConnection(home: string, store: ConnectorConnectionStore, connection_id: string, service_id: string, service: ConnectorRequestService, origin: string)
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
export interface UsableConnection { connection_id: string; auth_method: "token" | "oauth"; revision: string; pinned: string | null }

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

async function send(dispatch: AccountDispatch, credential: Record<string, string> | undefined, check: (next: URL) => void,
  options: PluginConnectionsPortOptions, secrets: string[]): Promise<PluginConnectionResponse> {
  const resendable = dispatch.method === "GET" || dispatch.method === "HEAD";
  for (let attempt = 0; ; attempt++) {
    const wait = resendable ? RESEND_AFTER_MS[attempt] : undefined;
    try {
      const response = await (dispatch.receive ? receiveOnce(dispatch, dispatch.receive, credential, check, options, secrets)
        : sendOnce(dispatch, credential, check, options, secrets));
      if (wait === undefined || !TRANSIENT_STATUS.has(response.status)) return response;
    } catch (error) {
      if (wait === undefined || !(error instanceof ActionError && TRANSIENT_FAILURE.has(error.code))) throw error;
    }
    await pause(wait, undefined, { signal: dispatch.signal });
  }
}

export async function sendOnce(dispatch: PluginConnectionDispatch, credential: Record<string, string> | undefined, check: ((next: URL) => void) | undefined,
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

/**
 * One download of an account source's file (S-57): the same door as `sendOnce` with its answer streamed. A 200 goes to `receive` as it
 * arrives; any other answer is a status and nothing more. It asks for no encoding, so what arrives is the file (or its declared JSON) itself.
 */
async function receiveOnce(dispatch: PluginConnectionDispatch, receive: NonNullable<AccountDispatch["receive"]>, credential: Record<string, string> | undefined,
  check: ((next: URL) => void) | undefined, options: PluginConnectionsPortOptions, secrets: readonly string[]): Promise<PluginConnectionResponse> {
  const response = await sendPublicHttpsResponse({ url: dispatch.url, method: dispatch.method,
    headers: { "user-agent": "Molis-Work", ...dispatch.headers, "accept-encoding": "identity", ...credential },
    signal: dispatch.signal, beforeEffect: dispatch.beforeEffect, current: dispatch.current, redirect: check ? { check, credentials: Object.keys(credential ?? {}) } : "manual",
    timeoutMs: options.silentMs ?? SILENT_MS,
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.allowAddress ? { allowAddress: options.allowAddress } : {}), ...(options.testServer ? { testServer: options.testServer } : {}),
    failure: reason => FAILURES[reason]() });
  const answer = { status: response.status, headers: {}, body: "", authenticated: credential !== undefined };
  const { body } = response;
  if (response.status !== 200 || !body) { await body?.cancel(); return answer; }
  const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") { await body.cancel(); throw FAILURES.read(); }
  const sent = [...secrets, ...Object.values(credential ?? {}).map(value => value.replace(/^(?:Basic|Bearer|Bot) /u, ""))];
  async function* arriving(): AsyncGenerator<Uint8Array> {
    const parts = body!.getReader();
    try {
      for (;;) {
        // A connection lost halfway reads as the service's failure, so a file that changes nothing is asked for again (`send`).
        // So does one that says nothing any more: a computer that slept, or a network that changed, leaves it open with nobody at the other end.
        let silent: NodeJS.Timeout | undefined;
        const next = await Promise.race([parts.read(), new Promise<never>((_, reject) => { silent = setTimeout(() => reject(new Error("silent")), options.silentMs ?? SILENT_MS); })])
          .catch(() => { throw dispatch.signal.aborted ? dispatch.signal.reason : FAILURES.read(); }).finally(() => clearTimeout(silent));
        if (next.done) return;
        dispatch.current();
        yield next.value;
      }
    } finally { await parts.cancel().catch(() => {}); }
  }
  await receive(arriving(), sent);
  return answer;
}

/** Source account client for integrations whose Manifest declares `read_methods` (e.g. GraphQL/RPC `POST`) or `tenant` origin. */
export function createDeclaredSourceAccountClient(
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
      if (typeof request.url !== "string") throw new ActionError("plugin.connections_request_invalid", "Expected a source URL", { text_key: "common.error.invalid" });
      let url: URL;
      try { url = new URL(request.url); } catch { throw new ActionError("plugin.connections_request_invalid", "Invalid source request URL", { text_key: "common.error.invalid" }); }
      if (url.protocol !== "https:" || url.username || url.password || url.hash) {
        throw new ActionError("plugin.connections_request_invalid", "Source request requires HTTPS without credentials or fragment", { text_key: "common.error.invalid" });
      }
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        const key = name.toLowerCase();
        if (CREDENTIAL_HEADERS.has(key)) throw new ActionError("plugin.connections_request_invalid", "Source supplied a credential header", { text_key: "common.error.invalid" });
        if (TRANSPORT_HEADERS.has(key) || !HEADER_NAME.test(key)) throw new ActionError("plugin.connections_request_invalid", "Disallowed source request header", { text_key: "common.error.invalid" });
        if (typeof value !== "string" || HEADER_VALUE_INVALID.test(value)) {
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
