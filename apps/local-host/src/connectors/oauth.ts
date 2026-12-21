import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginOAuthMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { assertSecretStoreWritable, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import type { PeriodicTasks } from "../periodic-tasks.js";
import {
  type OAuthReturn, assertConnectorAuthorizationPending, assertOAuthReturnPending, beginConnectorAuthorization, beginOAuthReturn,
  checkConnectorSetupSubmission, connectorAuthorizationPending, connectorBrokerOrigin, connectorProductAuth,
  expireConnectorAuthorizations, expiredOAuthReturn, finishConnectorAuthorization, finishOAuthReturn, matchesCallback,
  oauthCallbackOrigin, pendingConnectorAuthorizations,
} from "./oauth-authorization.js";
import { oauthAuthorizationUrl, oauthDeviceRequest, oauthSecretRequired, oauthTokenRequest, requestedMethod } from "./oauth-declarations.js";
import {
  ApiOAuthError, type ApiOAuthJson, type OAuthConfiguration, type OAuthOwners, assertOAuthCurrent, assertStillDeclared,
  boundMethod, commitApiOAuth, declared, declaredMethod, exchange, jsonRequest, localOrigin, methodFingerprint,
  oauthForReauthorization, object, pendingOAuthChecks, productOAuth, registryOwners, scopeRequest, sender, serialized,
  settingsOf, text, withAuthorizationSender,
} from "./oauth-refresh.js";
import { OAUTH_CALLBACK, assertConnectorCredentialVault, readConnectorAuthorizationPresentation, saveConnectorAuthorizationPresentation } from "./service-records.js";
import { type ConnectorAuthorizationSession, connectorProtocolSecrets, withConnectorProtocols, withConnectorRequest } from "./store.js";

export { type ConnectorAuthorizationPresentation, OAUTH_CALLBACK, bindConnectorAuthorizationProtocol, clearConnectorAuthorizationPresentation, readConnectorAuthorizationPresentation, saveConnectorAuthorizationPresentation } from "./service-records.js";
export { apiOAuthConnectionId } from "./store.js";
export {
  type OAuthNetwork, type OAuthRequestDescription, type OAuthRequestScope, type OAuthResolvedSettings, type OAuthSendChecks,
  connectionTenantOrigin, credentialHeader, gatewayUrl, mcpAuthentication, mcpEndpointFor, mcpServerFor, oauthAccount,
  oauthAccountRequest, oauthAuthorizationContext, oauthAuthorizationUrl, oauthClientAuth, oauthContextValue, oauthDeclarationErrors,
  oauthDeviceRequest, oauthEndpoint, oauthEndpointFingerprint, oauthExpiry, oauthKept, oauthMethodOption, oauthPinnedTenant,
  oauthScope, oauthSecretRequired, oauthTenantOrigin, oauthTokenRequest, publicOAuthFetch, resolveOAuthSettings, serviceTenant, tokenParts,
} from "./oauth-declarations.js";
export {
  type ConnectorActivation, type ConnectorSetupPlan, type OAuthReturn, activateConnectorConnection, assertConnectorAuthorizationPending,
  assertConnectorSetup, assertMcpActivationSource, assertOAuthReturnPending, beginConnectorAuthorization, beginOAuthReturn,
  cancelConnectorAuthorization, cancelConnectorAuthorizationsForConnection, cancelConnectorAuthorizationsForSession,
  checkConnectorSetupSubmission, connectionAuthorization, connectorAccountControl, connectorAuthorizationEnded,
  connectorAuthorizationInitiator, connectorAuthorizationPending, connectorAuthorizationStatus, connectorBrokerOrigin,
  connectorProductAuth, expireConnectorAuthorizations, expiredMailOAuthMessage, expiredOAuthReturn, failInterruptedCliAuthorizations,
  finishConnectorAuthorization, finishOAuthReturn, isOAuthCallback, oauthRefreshGuard, oauthReturnLocation,
  pendingConnectorAuthorizations, pendingConnectorAuthorizationsForSession, prepareConnectorAuthorization, productApiLoginReady,
  productDeviceLoginReady, reopenFailedCliAuthorization, requestedOAuthReturn, requireConnectorInitiator, selectedMailbox,
  startConnectorSetupSubmission, submitConnectorActivation, uninstallConnectionServices,
} from "./oauth-authorization.js";
export {
  ApiOAuthError, type ApiOAuthJson, type OAuthConfiguration, type OAuthOwners, type SharedRefresh, type SharedRefreshOutcome,
  type SharedRefreshRun, answer, apiOAuthContext, assertStillDeclared, commitApiOAuth, declared, declaredMethod, localOrigin,
  methodFingerprint, oauthConnectionErrors, object, readApiOAuthAccount, registryOwners, resolveApiOAuthToken, sender, serialized,
  settingsOf, startSharedRefresh, text,
} from "./oauth-refresh.js";

// ---------------------------------------------------------------------------
// Authorization-code OAuth entrypoints (startApiOAuth / completeApiOAuth)
// ---------------------------------------------------------------------------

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
  if (productOAuth(input.serviceId, method) && !previous && !input.clientId.trim() && !input.clientSecret?.trim() && !input.redirectUri?.trim()) {
    brokerOrigin = connectorBrokerOrigin(input.serviceId);
    if (brokerOrigin) input = { ...input, clientId: "broker", settings: {} };
    const product = connectorProductAuth(input.serviceId, "oauth", settingKeys);
    if (!brokerOrigin && product) { input = { ...input, ...product }; clientSource = "product"; }
  }
  const settings = { ...input.settings };
  const resolved = brokerOrigin ? undefined : settingsOf(input.serviceId, method, settings, owner);
  if (!input.clientId.trim() || input.clientId.length > 512 || /[\r\n]/u.test(input.clientId)) throw new ApiOAuthError("Invalid OAuth client ID", { key: "workbench.connectors.error.client-id" });
  if (resolved && oauthSecretRequired(method, resolved) && !input.clientSecret?.trim()) throw new ApiOAuthError("Missing OAuth client secret", { key: "workbench.connectors.error.client-secret" });
  if (!input.displayName.trim()) throw new ApiOAuthError("Missing connection name", { key: "workbench.connectors.error.name-required" });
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

/** OAuth callback handler judged in strict W5-11 §3.3 order (S-101). */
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
    if (session.origin !== origin && oauthCallbackOrigin(config.callback, session.origin) !== origin) throw new ApiOAuthError("OAuth callback origin differs from start", { key: "workbench.connectors.error.redirect-origin" });
    const callback = returned ? `${returned.origin}${returned.pathname}` : input.callback ?? (oauthCallbackOrigin(config.callback, origin) + (config.callback?.path ?? OAUTH_CALLBACK));
    if (callback !== config.redirectUri || returned?.username || returned?.password || returned?.hash) throw new ApiOAuthError("OAuth redirect URI mismatch", { key: "workbench.connectors.error.redirect-mismatch" });
    assertOAuthReturnPending(home, config.returnTo, state);
    if (error) throw new ApiOAuthError("OAuth authorization cancelled or refused", { key: "workbench.connectors.error.authorization-denied" });
    const code = returned?.searchParams.get("code") || input.code;
    if (!code || code.length > (config.brokerOrigin ? 16000 : 4096)) throw new ApiOAuthError("Missing or invalid authorization code", { key: "workbench.connectors.error.code-missing" });
    if (config.issuer && (returned?.searchParams.get("iss") ?? input.iss) !== config.issuer) throw new ApiOAuthError("OAuth issuer mismatch", { key: "workbench.connectors.error.issuer-mismatch" });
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

// ---------------------------------------------------------------------------
// Device authorization grant (RFC 8628, S-106)
// ---------------------------------------------------------------------------

interface DeviceConfiguration extends OAuthConfiguration {
  grant: "device";
  nextPollAt: number;
  interval: number;
}

const MIN_INTERVAL_SECONDS = 5, MAX_INTERVAL_SECONDS = 60, SLOW_DOWN_SECONDS = 5, MAX_EXPIRES_SECONDS = 600;
const USER_CODE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/u;
const MAX_ADDRESS_LENGTH = 2048;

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
  assertSecretStoreWritable(home);
  assertConnectorCredentialVault(home);
  const requestedScopes = scopeRequest(owner!, existing?.config, input.additionalScopes);
  if (input.additionalScopes && (input.clientId || input.setupId)) throw new ApiOAuthError("Scope upgrade requires the original client", { key: "workbench.connectors.error.scope-app" });
  const request = declared(() => oauthDeviceRequest(requestedMethod(method, requestedScopes), settings, clientId), input.serviceId);
  const source = { serviceId: input.serviceId, grant: "device" as const, fingerprint: methodFingerprint(owner!),
    plugin: { plugin_id: owner!.plugin_id, install_id: owner!.install_id, installation_generation: owner!.installation_generation } };
  const send = sender(fetchImpl, { beforeEffect: () => assertStillDeclared(source, owners), current: () => {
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
  checkConnectorSetupSubmission(home, input.setupId, setup);
  const deviceCode = text(started.device_code), userCode = text(started.user_code);
  if (!deviceCode || deviceCode.length > 4096 || !USER_CODE.test(userCode)) throw new ApiOAuthError("Missing or invalid device code", { key: "workbench.connectors.error.device-code" }, input.serviceId);
  const verification = verificationAddress(started.verification_uri, request.url);
  const complete = started.verification_uri_complete === undefined ? undefined : verificationAddress(started.verification_uri_complete, request.url);
  const interval = seconds(started.interval, MIN_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS);
  const configuration: DeviceConfiguration = { protocol: "oauth", requestedScopes, connectionId: input.connectionId ?? randomUUID(), sessionId,
    clientSource: input.clientId?.trim() ? "custom" : "product", displayName: input.additionalScopes ? existing!.displayName : input.displayName.trim(), clientId, redirectUri: "", settings: {},
    context: { auth_method: "oauth", client_id: clientId }, ...(previousRevision ? { previousRevision } : {}),
    ...source, interval: interval * 1000, nextPollAt: Date.now() + interval * 1000 };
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
        config.nextPollAt = Date.now() + config.interval;
        withConnectorProtocols(home, store => store.update(state, config));
        await assertStillDeclared(config, owners);
        const owner = await owners(config.serviceId, "device");
        const method = deviceMethod(declaredMethod(owner, config.serviceId), config.serviceId);
        const deviceCode = secrets.get("device");
        if (!deviceCode) throw new ApiOAuthError("Device authorization expired", { key: "workbench.connectors.error.expired" }, config.serviceId);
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
          if (error instanceof ActionError) throw error;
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

/** Registers periodic RFC 8628 device-authorization polling on the Host's timer registry. */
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
