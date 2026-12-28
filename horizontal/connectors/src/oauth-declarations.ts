import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type {
  OAuthClientAuth,
  OAuthContextDeclaration,
  OAuthIdentityDeclaration,
  OAuthKeepDeclaration,
  OAuthTokenRequestDeclaration,
  OAuthValueSource,
  PluginMcpMethodDeclaration,
  PluginOAuthMethodDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import {
  type ConnectorMethodOption,
  type ConnectorRequestCredential,
  type ConnectorRequestService,
  type ConnectorRequestTenant,
  connectorErrors,
  connectorGatewayBase,
} from "@molis-ai/molis-work-contracts/services/connector-host";
import {
  type OAuthPlaceholder,
  oauthCodePointOrder,
  oauthDeclarableHeader,
  oauthFillPlaceholders,
  oauthPathPlaceholders,
  oauthPathSegment,
  oauthPlaceholder,
  oauthPointerTokens,
  oauthPublicHostName,
  oauthSettingValueFault,
  oauthTenantOriginUnder,
  oauthTenantSiteOrigin,
  oauthUrlTemplate,
  oauthValueTemplate,
} from "@molis-ai/molis-work-plugin-sdk/oauth";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { type PublicHttpsTestServer, type PublicLookup, publicAddress, sendPublicHttps } from "@molis-ai/molis-work-host-base";
import { connectorHost, declaredRequestService, type OAuthServiceOwner } from "./connector-host.js";
import { CUSTOM_MCP_SERVICE } from "./connector-permissions.js";
import { type ConnectorWordReader, literalConnectorWord } from "./integration-declarations.js";
import type { McpServerConfiguration } from "./mcp-pool.js";
import type { StartMcpConnectionInput } from "./mcp-transport.js";

// The platform's one reader of an `oauth` method declared in a plugin's Manifest (W5-11 §2.2). Pure functions that turn
// declarations, settings, and context into verified URLs/requests and read accounts out of responses (S-09, S-10, S-69).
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

/** What the settings page shows for the method (`ConnectorMethodOption.oauth`). */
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

/** A tenant's origin, bounded to `https://` under the service's declared `tenant.domain`. */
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

export function scopeNames(value: string): string[] {
  return [...new Set(value.split(/[,\s]+/u).filter(Boolean))];
}

export function requestedMethod(method: PluginOAuthMethodDeclaration, extra: string[]) {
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

/**
 * What a token answer says was granted, or `undefined` when it says nothing. RFC 6749 §5.1: a service leaves the scope out when it granted
 * exactly what was asked for, and must name it otherwise.
 */
export function oauthGrantedScopes(method: PluginOAuthMethodDeclaration, token: OAuthDeclarationJson): string[] | undefined {
  let value: unknown = token;
  for (const part of oauthPointerTokens(method.granted_scopes ?? "/scope")) {
    value = value && typeof value === "object" && Object.hasOwn(value, part) ? (value as OAuthDeclarationJson)[part] : undefined;
  }
  if (Array.isArray(value)) return scopeNames(value.filter(scope => typeof scope === "string").join(" "));
  return typeof value === "string" ? scopeNames(value) : undefined;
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

/** The token request: the code exchange, device exchange, or refresh, with `client_auth` and declared quirks applied. */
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

/** Adds tenant setting origin and gateway base (derived from `cloud_id`) to the connection's context for later request checks. */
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

/** The values a connection keeps from a response (`check: "tenant"` or `{ pattern }`). */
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

/** The tenant origin a request with the access token goes to, checked against the service's tenant domain. */
export function oauthPinnedTenant(scope: Pick<OAuthRequestScope, "requestService" | "method" | "context" | "settings">): string | undefined {
  const keep = (scope.method.keep ?? []).find(entry => entry.check === "tenant");
  const identityKeep = (scope.method.identity.keep ?? []).find(entry => entry.check === "tenant");
  const kept = (scope.context[(keep ?? identityKeep)?.key ?? ""] ?? "").trim();
  if (kept) return oauthTenantOrigin(scope.requestService, kept);
  if (keep) throw oauthDeclarationErrors.target_refused("Missing retained OAuth account field", { key: "workbench.connectors.error.reconnect" });
  return scope.settings.tenant;
}

/** An identity or context request: sent only to declared service/account/tenant/gateway origins with the OAuth credential header. */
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

/** An OAuth connection's token on a request: the declaration's `credential.oauth`, `bearer` when absent. */
function oauthCredentialHeader(entry: ConnectorRequestService | undefined, token: string): Record<string, string> {
  const scheme = entry?.credential.oauth ?? "bearer";
  if (scheme === "basic") throw oauthDeclarationErrors.template_invalid("OAuth token cannot use basic authentication", { key: "common.error.invalid" });
  if (scheme === "bot") return { authorization: `Bot ${token}` };
  return credentialHeader(scheme, { token });
}

/** A required copy of the list's stable ID is a route for this account, not a label or the full user identity. */
export function oauthListKey(identity: OAuthIdentityDeclaration): string | undefined {
  const min = identity.list?.min_by;
  if (!min || !identity.account_id.some(segment => segment.some(source => source === `identity:${min}`))) return undefined;
  return identity.keep?.find(keep => keep.required && keep.pointer === min)?.key;
}

/** The account read from the identity response and the connection's context. */
export function oauthAccount(service: ConnectorRequestService | undefined, identity: OAuthIdentityDeclaration, responses: {
  identity?: unknown; context: Readonly<Record<string, string>>;
}): { account_id: string; label: string; kept: Record<string, string> } {
  const entry = identity.list ? listEntry(identity.list.min_by, responses.identity, oauthListKey(identity), responses.context) : responses.identity;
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

/** The value a context request contributes (`ids` in code-point order or `match` against the tenant setting). */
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

/** Hash of token/refresh endpoints, client auth, and token format binding a connection's tokens to its method (W5-11 §2.6). */
export function oauthEndpointFingerprint(method: PluginOAuthMethodDeclaration): string {
  const canonical = JSON.stringify([method.token_url, method.refresh_url ?? null, method.client_auth ?? "post", method.token_format ?? "form"]);
  return createHash("sha256").update(canonical).digest("hex");
}

function listEntry(minBy: string, response: unknown, key: string | undefined, context: Readonly<Record<string, string>>): unknown {
  const rows = Array.isArray(response) ? response : [];
  if (key && context.account_id) {
    const id = context[key];
    const matches = id ? rows.filter(row => textAt(row, minBy) === id) : [];
    if (matches.length !== 1) throw oauthDeclarationErrors.account_missing("Cannot confirm the selected OAuth account", { key: "workbench.connectors.error.account-unreadable" });
    return matches[0];
  }
  return rows.slice().sort((a, b) => oauthCodePointOrder(textAt(a, minBy), textAt(b, minBy)))[0];
}

function sourceValue(source: OAuthValueSource, identity: unknown, context: Readonly<Record<string, string>>): string {
  if (source.startsWith("identity:")) return textAt(identity, source.slice("identity:".length));
  if (source.startsWith("context:")) return (context[source.slice("context:".length)] ?? "").trim();
  return source.slice("literal:".length);
}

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

function fillPath(path: string, fill: (placeholder: OAuthPlaceholder | undefined) => string | undefined): string {
  if (!oauthPathPlaceholders(path)) throw oauthDeclarationErrors.template_invalid("Invalid OAuth path placeholder", { key: "common.error.invalid" });
  return oauthFillPlaceholders(path, name => {
    const value = fill(oauthPlaceholder(name));
    if (!value || !oauthPathSegment(value)) throw oauthDeclarationErrors.template_invalid("Invalid OAuth path segment", { key: "common.error.invalid" });
    return encodeURIComponent(value);
  });
}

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
// Public HTTPS sender for OAuth flows (`sendPublicHttps`, `redirect: "manual"`)
// ---------------------------------------------------------------------------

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

/** A `fetch` for the OAuth flow, each request sent by `sendPublicHttps` with these checks and never following redirects. */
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
// Request credential formatting, tenant origins, and MCP endpoint declarations
// ---------------------------------------------------------------------------

/** Split only at declared field boundaries: a secret may itself contain the separator. */
export function tokenParts(serviceId: string, secret: string, home?: string) {
  const form = (home ? connectorHost().integrations.of(home) : connectorHost().integrations.built()).connectionService(serviceId)?.declaration.card?.credential;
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

/** The tenant origin a new or reauthorized connection is checked on (BL-595), `null` for fixed-origin services. */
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

/** Where an OAuth connection's request is sent on a gateway service, bound to the pinned site. */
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
  return {
    endpoint: method.endpoint, auth: method.auth, ...(method.registration ? { registration: method.registration } : {}),
    ...(method.token_scheme ? { tokenScheme: method.token_scheme } : {}),
    ...(method.endpoint_pattern ? { endpointPattern: new RegExp(method.endpoint_pattern.source, method.endpoint_pattern.flags) } : {}),
  };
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
