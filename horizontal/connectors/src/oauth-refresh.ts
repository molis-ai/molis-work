import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError, type ActionErrorText, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { OAuthGrant, OAuthTokenRequestDeclaration, PluginOAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { actionErrorKind, controlledConnectorFetch } from "@molis-ai/molis-work-plugin-sdk";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import { isDeclaredOAuth } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { assertSecretStoreWritable, homeKey } from "@molis-ai/molis-work-storage";
import { untilAborted } from "@molis-ai/molis-work-host-base";
import { connectorHost, type OAuthReturn, type OAuthServiceOwner } from "./connector-host.js";
import { assertConnectorAuthorizationPending, connectionAuthorization, type OAuthCallback, submitConnectorActivation } from "./oauth-authorization.js";
import {
  oauthAccount, oauthAccountRequest, oauthAuthorizationContext, oauthContextValue, oauthEndpointFingerprint, oauthExpiry, oauthGrantedScopes, oauthKept, oauthListKey,
  type OAuthNetwork, type OAuthRequestDescription, type OAuthRequestScope, type OAuthResolvedSettings, type OAuthSendChecks, oauthTokenRequest,
  oauthScope, publicOAuthFetch, requestedMethod, resolveOAuthSettings, scopeNames,
} from "./oauth-declarations.js";
import type { ConnectorProtocolConfiguration } from "./store-connections.js";
import { connectorProtocolSecrets, createSerializedQueue, withConnectorConnections, withConnectorProtocols, withConnectorRequest } from "./store-lifecycle.js";
import { rememberVerifiedAccount, tokenEndpointRefused } from "./store.js";

// ---------------------------------------------------------------------------
// Shared refresh coordination (RAC-1085, S-95, BM-1117)
// ---------------------------------------------------------------------------

/** What the answer of a sent refresh may write (`deliver`, `write_back`, or `discard`). */
export type SharedRefreshOutcome = "deliver" | "write_back" | "discard";

export interface SharedRefreshRun {
  readonly control: ConnectorCallControl;
  settle(): Promise<void>;
  outcome(): SharedRefreshOutcome;
}

export interface SharedRefresh<T> {
  readonly first: Promise<T>;
  readonly open: boolean;
  join(control: ConnectorCallControl): Promise<T>;
  readonly done: Promise<void>;
}

function cancelledBy(signal: AbortSignal): boolean {
  if (!signal.aborted) return false;
  const reason: unknown = signal.reason;
  if (isAbortError(reason)) return true;
  if (reason instanceof DOMException && reason.name === "TimeoutError") return true;
  const kind = actionErrorKind(reason);
  return kind === "cancelled" || kind === "timeout";
}

/** Starts `run` with `first` as its first participant; `first` must still be current. */
export function startSharedRefresh<T>(first: ConnectorCallControl, run: (refresh: SharedRefreshRun) => Promise<T>): SharedRefresh<T> {
  type Participant = { control: ConnectorCallControl; leave: (withdrawn: boolean) => void };
  const participants = new Set<Participant>();
  let withdrawn = false, discarded = false, closed = false;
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
      // Whoever joins while one is being asked is asked too: the set itself is walked, not a copy of it.
      for (const participant of participants) if (await checked(participant)) return;
      closed = true;
      throw new ActionError("actions.cancelled", "No caller is waiting for this refresh", { text_key: "common.error.cancelled" });
    },
    current() {
      for (const participant of [...participants]) if (live(participant)) return;
      closed = true;
      throw new ActionError("actions.cancelled", "No caller is waiting for this refresh", { text_key: "common.error.cancelled" });
    },
  };
  const outcome = (): SharedRefreshOutcome => {
    let delivered = false;
    for (const participant of [...participants]) if (live(participant)) delivered = true;
    if (!delivered && withdrawn) discarded = true;
    return delivered ? "deliver" : withdrawn ? "discard" : "write_back";
  };
  const settle = async (): Promise<void> => {
    for (const participant of [...participants]) await checked(participant);
  };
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
  const opening = enter(first);
  let result: Promise<T>;
  try { result = run({ control, settle, outcome }); }
  catch (error) { closed = true; result = Promise.reject(error); }
  const done = result.then(() => undefined, () => { closed = true; });
  const answer = answered(opening, result);
  answer.catch(() => {});
  return { first: answer, get open() { return !discarded && !closed; }, join: async call => answered(enter(call), result), done };
}

// ---------------------------------------------------------------------------
// OAuth configuration, errors, token commit, refresh & identity read
// ---------------------------------------------------------------------------

export interface OAuthConfiguration extends ConnectorProtocolConfiguration {
  protocol: "oauth";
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
  returnTo?: OAuthReturn;
  brokerOrigin?: string;
  clientSource?: "product" | "custom";
  plugin?: Pick<OAuthServiceOwner, "plugin_id" | "install_id" | "installation_generation">;
  fingerprint?: string;
  issuer?: string;
  binding?: { plugin_id: string; endpoint: string };
}

export const oauthConnectionErrors = defineErrorCodes("connector.oauth", { method_unavailable: "unavailable" });
export type OAuthOwners = (serviceId: string, grant?: OAuthGrant) => Promise<OAuthServiceOwner | undefined>;
export const registryOwners = (home: string): OAuthOwners => async (serviceId, grant) => (await connectorHost().integrations.running(home)).oauthOwner(serviceId, grant);

export function methodFingerprint(owner: OAuthServiceOwner): string {
  return createHash("sha256").update(JSON.stringify([owner.method, owner.requestService, owner.accountOrigins])).digest("hex");
}

export function declaredMethod(owner: OAuthServiceOwner | undefined, serviceId: string): PluginOAuthMethodDeclaration {
  if (!owner?.method || !isDeclaredOAuth(owner.method)) throw new ApiOAuthError("No enabled provider for this OAuth method", { key: "workbench.connectors.error.oauth-unavailable" }, serviceId);
  return owner.method;
}

/** Deployment credentials may be used only with the exact OAuth declaration they were provisioned for. */
export function productOAuth(serviceId: string, method: PluginOAuthMethodDeclaration): boolean {
  const service = connectorHost().integrations.built().connectionService(serviceId);
  return Boolean(service?.declaration.auth.methods.some(entry => isDeepStrictEqual(entry, method)));
}

export function boundMethod(config: OAuthConfiguration, owner: OAuthServiceOwner | undefined): PluginOAuthMethodDeclaration {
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

export function scopeRequest(owner: OAuthServiceOwner, previous: OAuthConfiguration | null | undefined, extra?: string[]) {
  const allowed = owner.additionalScopes ?? [];
  if (extra !== undefined && (!previous || !Array.isArray(extra) || !extra.length || extra.some(scope => !allowed.includes(scope))))
    throw new ApiOAuthError("Invalid additional authorization scopes", { key: "workbench.connectors.error.scopes-invalid" });
  return [...new Set([...previous?.grantedScopes?.filter(scope => allowed.includes(scope)) ?? [], ...extra ?? []])];
}

export type OAuthSource = Pick<OAuthConfiguration, "serviceId" | "grant" | "plugin" | "fingerprint">;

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

export function assertOAuthCurrent(home: string, config: OAuthSource): void {
  assertOAuthSource(config, connectorHost().integrations.known(home)?.oauthOwner(config.serviceId, config.grant));
}

export function pendingOAuthChecks(home: string, state: string, config: OAuthSource, owners: OAuthOwners): OAuthSendChecks {
  return {
    beforeEffect: () => assertStillDeclared(config, owners),
    current: () => {
      assertConnectorAuthorizationPending(home, state);
      assertOAuthCurrent(home, config);
    },
  };
}

export class ApiOAuthError extends ActionError {
  declare readonly text_key: string;
  constructor(message: string, text: ActionErrorText, readonly serviceId?: string, readonly refused = false, readonly status?: number) {
    super("connector.connection.invalid", message, { kind: "invalid", text_key: text.key, text_args: text.args });
  }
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

export async function jsonRequest(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<ApiOAuthJson> {
  return object((await answer(fetchImpl, url, init)).body);
}

async function described(fetchImpl: typeof fetch, request: OAuthRequestDescription): Promise<unknown> {
  return (await answer(fetchImpl, request.url, { method: request.method, headers: request.headers, ...(request.body === undefined ? {} : { body: request.body }) })).body;
}

export function sender(fetchImpl: typeof fetch | undefined, checks: OAuthSendChecks, network?: OAuthNetwork): typeof fetch {
  return fetchImpl ?? publicOAuthFetch(checks, network);
}

export function withAuthorizationSender<T>(home: string, id: string, fetchImpl: typeof fetch | undefined, checks: OAuthSendChecks,
  run: (send: typeof fetch) => Promise<T>): Promise<T> {
  const send = sender(fetchImpl, checks);
  return withConnectorRequest(home, id, undefined, signal => run((url, init) => {
    signal.throwIfAborted();
    checks.current();
    return send(url, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
  }));
}

export const serialized = createSerializedQueue();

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

export function oauthForReauthorization(home: string, connectionId: string, serviceId: string) {
  return withConnectorConnections(home, (store, readProtocol) => {
    const row = store.require(connectionId, serviceId);
    if (row.auth_method !== "oauth") throw new ApiOAuthError("Expected an OAuth connection", { key: "workbench.connectors.error.original-method" });
    if (store.addressChange(row)) throw new ApiOAuthError("Service address confirmation required", { key: "workbench.connectors.error.confirm-address" });
    const config = readProtocol<OAuthConfiguration>(connectionId);
    if (config && (config.protocol !== "oauth" || config.serviceId !== serviceId)) throw new ApiOAuthError("Missing or mismatched OAuth configuration", { key: "workbench.connectors.error.reconnect" }, serviceId);
    return { revision: row.updated_at, displayName: row.display_name, config };
  }, "required");
}

export async function exchange(home: string, config: OAuthConfiguration, method: PluginOAuthMethodDeclaration, input: { code?: string; refreshToken?: string },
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

async function identityOf(scope: OAuthRequestScope, fetchImpl: typeof fetch): Promise<ReturnType<typeof oauthAccount>> {
  const identity = scope.method.identity;
  const response = identity.url === undefined ? undefined : await described(fetchImpl, declared(() => oauthAccountRequest(identity as OAuthTokenRequestDeclaration, scope), scope.serviceId));
  return declared(() => oauthAccount(scope.requestService, identity, { identity: response, context: scope.context }), scope.serviceId);
}

/** Verifies rules 8 and 9 and commits an OAuth connection for callback and device flows alike (W5-11 §3.3). */
export async function commitApiOAuth(home: string, state: string, config: OAuthConfiguration, method: PluginOAuthMethodDeclaration, tokens: ApiOAuthJson,
  send: typeof fetch, owners: OAuthOwners, staged: ReturnType<typeof connectorProtocolSecrets>, owner: OAuthServiceOwner) {
  const token = text(tokens.access_token);
  if (!token) throw new ApiOAuthError("OAuth response has no access token", { key: "workbench.connectors.error.auth-permissions" });
  const label = await authorizedAccount(config, method, tokens, token, send, owner);
  const clientSecret = text(object(JSON.parse(staged.get("client") || "{}")).clientSecret);
  const credentialsToHide = [token, text(tokens.refresh_token), clientSecret].filter(Boolean);
  const declaredScopes = new Set([...scopeNames(method.scopes.join(" ")), ...owner.additionalScopes ?? []]);
  const named = oauthGrantedScopes(method, tokens);
  const answered = named ?? scopeNames(oauthScope(requestedMethod(method, config.requestedScopes ?? []), settingsOf(config.serviceId, method, config.settings, owner)));
  const grantedScopes = answered.filter(scope => declaredScopes.has(scope));
  if (grantedScopes.some(scope => credentialsToHide.some(secret => scope.includes(secret))) ||
      config.requestedScopes?.some(scope => !owner.additionalScopes?.includes(scope) || !grantedScopes.includes(scope)))
    throw new ApiOAuthError("OAuth service did not confirm required scopes", { key: "workbench.connectors.error.scope-missing" }, config.serviceId);
  if ([label, ...Object.values(config.context)].some(value => credentialsToHide.some(secret => value.includes(secret)))) {
    throw new ApiOAuthError("OAuth account data contained credentials", { key: "workbench.connectors.error.profile-unsafe" }, config.serviceId);
  }
  await assertStillDeclared(config, owners);
  assertOAuthCurrent(home, config);
  assertConnectorAuthorizationPending(home, state);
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
  const saved: OAuthConfiguration = { ...config, grantedScopes, scopesAssumed: named ? undefined : true, sessionId: config.connectionId,
    binding: { plugin_id: config.plugin!.plugin_id, endpoint: oauthEndpointFingerprint(method) } };
  delete saved.requestedScopes; delete saved.previousRevision; delete saved.plugin; delete saved.fingerprint; delete saved.issuer; delete saved.callback; delete saved.returnTo;
  const result = submitConnectorActivation(home, state, { kind: "oauth", target: { connectionId: config.connectionId, expectedRevision: config.previousRevision },
    credentials, protocol: saved, input: { connectionId: config.connectionId, serviceId: config.serviceId,
      displayName: config.displayName, accountLabel: label, accessRef: secrets.reference("access"),
      refreshRef: refreshToken ? secrets.reference("oauth") : null, expiresRef: expires ? secrets.reference("expires") : null, stableAccountValidated: true } });
  rememberVerifiedAccount(home, config.connectionId, { login: label, ...(config.context.account_id ? { account_id: config.context.account_id } : {}) });
  connectorHost().signInReturns.finish(home, config.returnTo, state, { connected: config.connectionId, service: config.serviceId });
  return { service_id: config.serviceId, ...result, ...(config.returnTo ? { return_to: config.returnTo } : {}) };
}

const refreshes = new Map<string, SharedRefresh<string>>();
const pendingRefreshes = new Map<string, Promise<SharedRefresh<string> | null>>();

/** Resolves an OAuth access token, sharing one in-flight refresh per connection across callers (RAC-1085, S-95). */
export async function resolveApiOAuthToken(home: string, id: string, control: ConnectorCallControl, forceRefresh = false, fetchImpl?: typeof fetch,
  owners: OAuthOwners = registryOwners(home), network?: OAuthNetwork): Promise<string> {
  const key = JSON.stringify([homeKey(home), id]);
  while (true) {
    await control.beforeEffect(); control.current();
    const inFlight = refreshes.get(key);
    if (inFlight?.open) return inFlight.join(control);
    const pending = pendingRefreshes.get(key);
    if (pending) {
      const started = await untilAborted(pending, control.signal, () => new ActionError("actions.cancelled", "OAuth refresh cancelled", { text_key: "common.error.cancelled" }));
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

async function renewed(home: string, id: string, read: { config: OAuthConfiguration; owner: OAuthServiceOwner; method: PluginOAuthMethodDeclaration; authorization: string | null },
  refresh: SharedRefreshRun, { fetchImpl, network }: { fetchImpl?: typeof fetch; network?: OAuthNetwork }, owners: OAuthOwners): Promise<string> {
  const { config, method } = read;
  const secrets = connectorProtocolSecrets(home, id);
  const checks = { ...refresh.control, current: () => {
    refresh.control.current();
    const owner = connectorHost().integrations.known(home)?.oauthOwner(config.serviceId, config.grant);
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
  const previous = method.keep?.length
    ? [text(secrets.get("access")), sentRefreshToken, text(object(JSON.parse(secrets.get("client") || "{}")).clientSecret)] : [];
  const json = await exchange(home, config, method, { refreshToken: sentRefreshToken }, send, read.owner);
  const next = text(json.access_token);
  if (!next) throw new ApiOAuthError("OAuth access token missing or expired", { key: "workbench.connectors.error.reconnect" });
  const kept = declared(() => oauthKept(read.owner.requestService, method.keep?.map(keep => ({ ...keep, required: false })), json), config.serviceId);
  // A provider may omit identity fields on refresh. Supplying one for a different account is not a rotation of this connection.
  const identity = method.identity.account_id.flat(), listKey = oauthListKey(method.identity);
  const credentialsToHide = [...previous, next, text(json.refresh_token)].filter(Boolean);
  for (const [key, value] of Object.entries(kept)) {
    if ((key === "account_id" || key === listKey || identity.includes(`context:${key}`)) && value !== config.context[key]) {
      throw new ApiOAuthError("Refresh returned a different account", { key: "workbench.connectors.error.account-mismatch" }, config.serviceId, true);
    }
    // Keep the signed-in value when optional metadata echoes a credential. Do not discard a valid one-time rotation.
    if (credentialsToHide.some(secret => value.includes(secret))) delete kept[key];
  }
  await refresh.settle();
  if (refresh.outcome() === "discard") throw new ApiOAuthError("Refresh callers lost authorization", { key: "workbench.connectors.error.refresh-withdrawn" });
  const owner = await owners(config.serviceId, config.grant);
  const outcome = refresh.outcome();
  if (outcome === "discard") throw new ApiOAuthError("Refresh callers lost authorization", { key: "workbench.connectors.error.refresh-withdrawn" });
  if (!owner || owner.install_id !== read.owner.install_id || owner.installation_generation !== read.owner.installation_generation) throw new ApiOAuthError("OAuth provider changed during refresh", { key: "workbench.connectors.error.refresh-owner" });
  boundMethod(config, owner);
  const now = configured(home, id);
  if (secrets.get("oauth") !== sentRefreshToken || connectionAuthorization(home, id) !== read.authorization || !isDeepStrictEqual(now, config)) {
    throw new ApiOAuthError("Connection reauthorized during refresh", { key: "workbench.connectors.error.reauthorized" });
  }
  secrets.put("access", next);
  if (text(json.refresh_token)) secrets.put("oauth", text(json.refresh_token));
  const nextExpiry = oauthExpiry(method, json, Date.now());
  if (nextExpiry) secrets.put("expires", String(nextExpiry)); else secrets.delete("expires");
  if (outcome === "deliver") {
    const answered = oauthGrantedScopes(method, json);
    const saved: OAuthConfiguration = { ...config, context: { ...config.context, ...kept },
      ...(answered ? { grantedScopes: answered.filter(scope => config.grantedScopes?.includes(scope)), scopesAssumed: undefined } : {}) };
    withConnectorProtocols(home, store => store.save(saved));
  }
  return next;
}

/** Reads the account behind an OAuth connection using its declaration's identity request (retries once after forced refresh on 401). */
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
