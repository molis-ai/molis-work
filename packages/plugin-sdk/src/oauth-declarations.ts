import { isRecord } from "./json-value.js";
import {
  OAUTH_CLIENT_AUTHS,
  OAUTH_GRANTS,
  OAUTH_RESERVED_PARAMETERS,
  OAUTH_SETTING_USES,
  type ConnectorRequestService,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isSafeOAuthPattern } from "./oauth-pattern.js";
import {
  oauthDeclarableHeader,
  oauthKey,
  oauthLooksLikePlaceholder,
  oauthPathPlaceholders,
  oauthPlaceholder,
  oauthPublicHostName,
  oauthSettingValueFault,
  oauthUrlTemplate,
  oauthValueTemplate,
} from "./oauth.js";

// The shape of a `connection_services[].auth.methods` entry of `kind: "oauth"` that carries its flow as data (W5-11 §2.1, §2.1.1). Any
// problem fails the whole Manifest (M5). Where the access token may go is bounded by the service's own Manifest declarations (C-04):
// `{service}` only for a service with one declared `origins` entry, `{account}` only for one with one declared `account_origins` entry,
// a full address only on an origin of either, `{tenant}` and `{gateway}` only for a service declaring `tenant`. Endpoints receive no
// access token and are validated as public `https://` URLs.
// The template and value rules are `oauth.ts`, the `/oauth` subpath, the same ones the Host's interpreter reads by.

const METHOD_FIELDS = new Set(["kind", "grant", "callback", "authorize_url", "token_url", "refresh_url", "device_authorization_url", "issuer", "scopes", "granted_scopes",
  "pkce", "client_auth", "token_format", "client_secret", "parameters", "settings", "identity", "keep", "context", "quirks", "note"]);
const IDENTITY_FIELDS = new Set(["url", "method", "body", "headers", "query", "list", "account_id", "label", "label_prefix", "keep"]);
const REQUEST_FIELDS = new Set(["url", "method", "body", "headers", "query"]);
const CONTEXT_FIELDS = new Set([...REQUEST_FIELDS, "key", "pick"]);
const SETTING_FIELDS = new Set(["key", "label", "placeholder", "required", "default", "use", "pattern", "enum"]);
const KEEP_FIELDS = new Set(["key", "pointer", "check", "required"]);
const QUIRK_FIELDS = new Set(["refresh_redirect_uri", "omit_token_params", "expiry"]);
const ENDPOINTS = ["authorize_url", "token_url", "refresh_url", "device_authorization_url"] as const;
const POINTER = /^(?:\/(?:[^~/]|~[01])*)+$/u;
const SOURCE = /^(?:identity:(\/.*)|context:(.+)|literal:(.+))$/su;

type Settings = ReadonlyMap<string, Record<string, unknown>>;
interface Scope { readonly id: string; readonly service: ConnectorRequestService | undefined; readonly account: readonly string[]; readonly settings: Settings }

/** The problems of one `oauth` method; a bare `{ kind: "oauth" }` has its whole flow missing. */
export function oauthMethodProblems(
  id: string,
  method: Record<string, unknown>,
  word: (value: unknown, optionalEmpty?: boolean) => boolean,
  declared?: { readonly service?: ConnectorRequestService; readonly account?: readonly string[] },
): string[] {
  const where = `Connection service ${id}: oauth method`;
  if (Object.keys(method).length === 1) return [`${where} must write the authorization flow as data (grant, token_url, scopes, identity and so on), not only kind`];
  const unknown = Object.keys(method).filter(field => !METHOD_FIELDS.has(field));
  if (unknown.length > 0) return [`${where} does not accept these fields: ${unknown.join(", ")}`];
  const service = declared?.service;
  const problems: string[] = [];
  const settings = settingMap(where, method.settings, service, problems, word);
  const account = declared?.account ?? [];
  const scope: Scope = { id, service, account, settings };
  problems.push(...grantProblems(where, method));
  const callback = method.callback;
  if (callback !== undefined && (method.grant !== "authorization_code" || !isRecord(callback)
    || Object.keys(callback).some(key => key !== "path" && key !== "host" && key !== "project")
    || typeof callback.path !== "string" || !/^\/api(?:\/[a-z0-9-]+)+\/oauth\/callback$/u.test(callback.path)
    || !callback.path.endsWith(`/connectors/${id}/oauth/callback`) || callback.host !== undefined && callback.host !== "localhost"
    || callback.project !== undefined && callback.project !== true)) {
    problems.push(`${where}: callback is only for authorization codes, path must end with /connectors/${id}/oauth/callback, host can only be localhost, and project can only be true`);
  }
  for (const field of ENDPOINTS) {
    if (method[field] !== undefined) problems.push(...endpointProblems(`${where} ${field}`, method[field], scope));
  }
  if (method.issuer !== undefined && !fixedHttps(method.issuer)) problems.push(`${where}: issuer must be an https address without username, password, port, query or fragment`);
  problems.push(...scopeProblems(where, method.scopes, settings));
  if (method.granted_scopes !== undefined && (typeof method.granted_scopes !== "string" || !POINTER.test(method.granted_scopes))) problems.push(`${where}: granted_scopes must be a JSON Pointer`);
  if (method.pkce !== undefined && method.pkce !== "S256") problems.push(`${where}: pkce only accepts S256`);
  problems.push(...clientAuthProblems(where, method.client_auth, settings));
  if (method.token_format !== undefined && method.token_format !== "form" && method.token_format !== "json") problems.push(`${where}: token_format can only be form or json`);
  if (method.client_secret !== undefined && method.client_secret !== "required" && method.client_secret !== "optional") problems.push(`${where}: client_secret can only be required or optional`);
  problems.push(...parameterProblems(where, method.parameters));
  const tenantSetting = [...settings.values()].some(setting => setting.use === "tenant");
  const tenantKeeps = tenantKeepCount(method.keep);
  const identityTenantKeeps = isRecord(method.identity) ? tenantKeepCount(method.identity.keep) : 0;
  if (tenantKeeps + identityTenantKeeps > 1) problems.push(`${where}: keep and identity.keep can have at most one entry with check: tenant`);
  // The interpreter pins the tenant to a kept `check: "tenant"` value, else the tenant setting: `{tenant}` needs one of them first.
  problems.push(...identityProblems(where, method.identity, scope, tenantSetting || tenantKeeps > 0));
  if (method.keep !== undefined) problems.push(...keepProblems(`${where} keep`, method.keep, service));
  if (method.context !== undefined) problems.push(...contextProblems(where, method.context, scope, tenantSetting || tenantKeeps + identityTenantKeeps > 0));
  // The platform works out the gateway base of the site from it, as its request check does.
  if (service?.tenant?.gateway && !(Array.isArray(method.context) && method.context.some(entry => isRecord(entry) && entry.key === "cloud_id"))) {
    problems.push(`${where}: the service is reached through a gateway, so context must keep cloud_id`);
  }
  if (method.quirks !== undefined) problems.push(...quirkProblems(where, method.quirks));
  if (method.note !== undefined && !word(method.note)) problems.push(`${where}: note must be non-empty text`);
  return problems;
}

function grantProblems(where: string, method: Record<string, unknown>): string[] {
  if (!(OAUTH_GRANTS as readonly unknown[]).includes(method.grant)) return [`${where}: grant must be one of ${OAUTH_GRANTS.join(", ")}`];
  const problems: string[] = [];
  if (method.token_url === undefined) problems.push(`${where} needs token_url`);
  if (method.grant === "authorization_code") {
    if (method.authorize_url === undefined) problems.push(`${where} needs authorize_url`);
    if (method.device_authorization_url !== undefined) problems.push(`${where}: authorization_code takes no device_authorization_url`);
  } else {
    if (method.device_authorization_url === undefined) problems.push(`${where}: device needs device_authorization_url`);
    if (method.authorize_url !== undefined) problems.push(`${where}: device takes no authorize_url`);
  }
  return problems;
}

function settingMap(where: string, value: unknown, service: ConnectorRequestService | undefined, problems: string[], word: (input: unknown, optionalEmpty?: boolean) => boolean): Settings {
  const settings = new Map<string, Record<string, unknown>>();
  if (value === undefined) return settings;
  if (!Array.isArray(value)) { problems.push(`${where}: settings must be an array`); return settings; }
  for (const setting of value) {
    if (!isRecord(setting) || !oauthKey(setting.key)) { problems.push(`${where}: each setting needs a lowercase key`); continue; }
    const at = `${where} setting ${setting.key}`;
    if (settings.has(setting.key)) { problems.push(`${at} is repeated`); continue; }
    settings.set(setting.key, setting);
    const unknown = Object.keys(setting).filter(field => !SETTING_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`${at} does not accept these fields: ${unknown.join(", ")}`);
    if (!word(setting.label)) problems.push(`${at} needs label`);
    if (setting.placeholder !== undefined && !word(setting.placeholder, true)) problems.push(`${at}: placeholder must be text`);
    if (setting.default !== undefined && typeof setting.default !== "string") problems.push(`${at}: default must be text`);
    if (typeof setting.default === "string" && setting.default.trim() !== "") problems.push(...defaultProblems(at, setting, setting.default.trim(), service));
    if (setting.required !== undefined && typeof setting.required !== "boolean") problems.push(`${at}: required must be true or false`);
    if (!(OAUTH_SETTING_USES as readonly unknown[]).includes(setting.use)) problems.push(`${at}: use must be one of ${OAUTH_SETTING_USES.join(", ")}`);
    if (setting.use === "tenant" && !service?.tenant) problems.push(`${at} has use: tenant, but the platform's request table does not put this service on a tenant origin`);
    if (setting.pattern !== undefined && setting.enum !== undefined) problems.push(`${at}: give only one of pattern and enum`);
    if (setting.pattern !== undefined && !compiles(setting.pattern)) problems.push(`${at}: pattern is not a regular expression`);
    if (setting.enum !== undefined && (!Array.isArray(setting.enum) || setting.enum.length === 0 || !setting.enum.every(text))) problems.push(`${at}: enum must be a non-empty array of text`);
    if (setting.use === "path" && setting.pattern === undefined && setting.enum === undefined) problems.push(`${at} is used in a path, so it needs pattern or enum`);
    if (setting.use === "client_auth" && !(Array.isArray(setting.enum) && setting.enum.every(entry => (OAUTH_CLIENT_AUTHS as readonly unknown[]).includes(entry)))) {
      problems.push(`${at}: enum can only take ${OAUTH_CLIENT_AUTHS.join(", ")}`);
    }
  }
  if ([...settings.values()].filter(setting => setting.use === "tenant").length > 1) problems.push(`${where}: at most one setting can have use: tenant`);
  return settings;
}

/** A `default` is held to its setting's own rules, as a value the person typed would be; a setting whose rules are broken is reported apart. */
function defaultProblems(at: string, setting: Record<string, unknown>, value: string, service: ConnectorRequestService | undefined): string[] {
  if (typeof setting.use !== "string" || (setting.pattern !== undefined && !compiles(setting.pattern))) return [];
  if (setting.enum !== undefined && !(Array.isArray(setting.enum) && setting.enum.every(entry => typeof entry === "string"))) return [];
  const fault = oauthSettingValueFault({ use: setting.use, ...(typeof setting.pattern === "string" ? { pattern: setting.pattern } : {}),
    ...(Array.isArray(setting.enum) ? { enum: setting.enum.filter(entry => typeof entry === "string") } : {}) }, value, service?.tenant?.domain);
  return fault ? [`${at}: default does not meet this setting's own rules (${fault})`] : [];
}

function tenantKeepCount(keeps: unknown): number {
  return Array.isArray(keeps) ? keeps.filter(keep => isRecord(keep) && keep.check === "tenant").length : 0;
}

/**
 * An endpoint: a fixed `https://` address of a public name, no credentials, port, query or fragment, `{setting.<key>}` only as a path
 * segment of a `use: "path"` setting; or `{tenant}/path` when the method has a `use: "tenant"` setting.
 */
function endpointProblems(where: string, value: unknown, scope: Scope): string[] {
  if (typeof value !== "string") return [`${where} must be text`];
  const template = oauthUrlTemplate(value);
  if (template && "name" in template) {
    if (template.head !== "tenant") return [`${where} can only start with {tenant}, not {${template.name}}`];
    if (![...scope.settings.values()].some(setting => setting.use === "tenant")) return [`${where} uses {tenant}, but no setting has use: tenant`];
    return pathPlaceholderProblems(where, template.path, scope, ["setting"]);
  }
  const url = template ? parse(template.origin) : undefined;
  if (!template || !url || !fixedHttps(template.origin) || !oauthPublicHostName(url.hostname)) {
    return [`${where} must be an https address whose host is a public name, without username, password, port, query or fragment; {setting} can only appear in the path`];
  }
  return pathPlaceholderProblems(where, template.path, scope, ["setting"]);
}

/** The placeholders of a path: each fills a whole segment, and names a setting of `use: "path"` or a context key. */
function pathPlaceholderProblems(where: string, path: string, scope: Scope, kinds: readonly ("setting" | "context")[]): string[] {
  const found = oauthPathPlaceholders(path);
  if (!found) return [`${where}: the path takes no query or fragment, braces must be paired, and each placeholder fills a whole path segment`];
  const problems: string[] = [];
  for (const { name, placeholder } of found) {
    if (placeholder?.kind === "setting" && kinds.includes("setting") && scope.settings.get(placeholder.key)?.use === "path") continue;
    if (placeholder?.kind === "context" && kinds.includes("context")) continue;
    problems.push(`${where} has an unknown placeholder {${name}}`);
  }
  return problems;
}

function scopeProblems(where: string, value: unknown, settings: Settings): string[] {
  if (!Array.isArray(value)) return [`${where}: scopes must be an array of text`];
  const problems: string[] = [];
  for (const entry of value) {
    if (!text(entry)) { problems.push(`${where}: each scopes entry must be non-empty text`); continue; }
    if (!/[{}]/u.test(entry)) continue;
    const placeholder = entry.startsWith("{") && entry.endsWith("}") ? oauthPlaceholder(entry.slice(1, -1)) : undefined;
    if (placeholder?.kind !== "setting" || settings.get(placeholder.key)?.use !== "scope") problems.push(`${where}: ${entry} in scopes must be exactly a {setting.<key>} with use: scope`);
  }
  return problems;
}

function clientAuthProblems(where: string, value: unknown, settings: Settings): string[] {
  if (value === undefined || (OAUTH_CLIENT_AUTHS as readonly unknown[]).includes(value)) return [];
  if (isRecord(value) && Object.keys(value).length === 1 && typeof value.setting === "string" && settings.get(value.setting)?.use === "client_auth") return [];
  return [`${where}: client_auth must be one of ${OAUTH_CLIENT_AUTHS.join(", ")}, or { setting } pointing to a setting with use: client_auth`];
}

function parameterProblems(where: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || !Object.values(value).every(entry => typeof entry === "string")) return [`${where}: parameters keys and values must be text`];
  const reserved = Object.keys(value).filter(key => (OAUTH_RESERVED_PARAMETERS as readonly string[]).includes(key));
  return reserved.length > 0 ? [`${where}: parameters cannot set the parameters the platform sets: ${reserved.join(", ")}`] : [];
}

function identityProblems(where: string, value: unknown, scope: Scope, tenantSource: boolean): string[] {
  const at = `${where} identity`;
  if (!isRecord(value)) return [`${at} must be an object`];
  const unknown = Object.keys(value).filter(field => !IDENTITY_FIELDS.has(field));
  if (unknown.length > 0) return [`${at} does not accept these fields: ${unknown.join(", ")}`];
  const problems: string[] = [];
  const sends = value.url !== undefined;
  if (sends) problems.push(...requestProblems(at, value, scope, tenantSource));
  else if (["method", "body", "headers", "query", "list", "keep"].some(field => value[field] !== undefined)) problems.push(`${at}: without url no request is sent, so method, body, headers, query, list and keep cannot be given`);
  if (value.list !== undefined && !(isRecord(value.list) && Object.keys(value.list).length === 1 && pointer(value.list.min_by))) problems.push(`${at}: list can only be { min_by: pointer }`);
  const segments = value.account_id;
  if (!Array.isArray(segments) || segments.length === 0 || !segments.every(Array.isArray)) problems.push(`${at}: account_id must be an array of at least one segment, each a group of sources`);
  else {
    if (segments.length === 1 && segments[0].length === 0) problems.push(`${at}: account_id cannot be an empty segment when it has only one`);
    for (const segment of segments as unknown[][]) problems.push(...sourceProblems(`${at} account_id`, segment, sends));
  }
  if (!Array.isArray(value.label) || value.label.length === 0) problems.push(`${at}: label must be an array of at least one source`);
  else problems.push(...sourceProblems(`${at} label`, value.label, sends));
  if (value.label_prefix !== undefined && (typeof value.label_prefix !== "string" || oauthLooksLikePlaceholder(value.label_prefix))) problems.push(`${at}: label_prefix must be text; placeholders are not expanded`);
  if (value.keep !== undefined) problems.push(...keepProblems(`${at} keep`, value.keep, scope.service));
  return problems;
}

function sourceProblems(where: string, sources: unknown[], identitySent: boolean): string[] {
  const problems: string[] = [];
  for (const source of sources) {
    const match = typeof source === "string" ? SOURCE.exec(source) : null;
    if (!match || (match[1] !== undefined && !pointer(match[1])) || (match[2] !== undefined && !oauthKey(match[2]))) {
      // The token response reaches account_id and the label only through `keep`, as `context:`, so a check reads them the same way.
      problems.push(`${where}: source ${String(source)} must be identity:/pointer, context:key or literal:text; values in the token response go into the context through keep first`);
    } else if (!identitySent && match[1] !== undefined && String(source).startsWith("identity:")) problems.push(`${where} takes from the identity response, but identity has no url`);
  }
  return problems;
}

function keepProblems(where: string, value: unknown, service: ConnectorRequestService | undefined): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`${where} must be a non-empty array`];
  const problems: string[] = [];
  for (const keep of value) {
    if (!isRecord(keep) || !oauthKey(keep.key) || !pointer(keep.pointer)) { problems.push(`${where}: each entry needs a lowercase key and a pointer`); continue; }
    const unknown = Object.keys(keep).filter(field => !KEEP_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`${where}: ${keep.key} does not accept these fields: ${unknown.join(", ")}`);
    if (keep.required !== undefined && typeof keep.required !== "boolean") problems.push(`${where}: ${keep.key}.required must be true or false`);
    const check = keep.check;
    if (check === "tenant") {
      if (!service?.tenant) problems.push(`${where}: ${keep.key} has check: tenant, but the platform's request table does not put this service on a tenant origin`);
      // Where later requests go must not quietly fall back to the login origin when the response leaves the tenant out.
      if (keep.required !== true) problems.push(`${where}: ${keep.key} has check: tenant, so it also needs required: true`);
    }
    else if (check !== undefined && !(isRecord(check) && Object.keys(check).length === 1 && compiles(check.pattern))) problems.push(`${where}: ${keep.key}.check can only be tenant or { pattern }`);
  }
  return problems;
}

function contextProblems(where: string, value: unknown, scope: Scope, tenantSource: boolean): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`${where}: context must be a non-empty array`];
  const problems: string[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || !oauthKey(entry.key)) { problems.push(`${where}: each context entry needs a lowercase key`); continue; }
    const at = `${where} context ${entry.key}`;
    const unknown = Object.keys(entry).filter(field => !CONTEXT_FIELDS.has(field));
    if (unknown.length > 0) { problems.push(`${at} does not accept these fields: ${unknown.join(", ")}`); continue; }
    problems.push(...requestProblems(at, entry, scope, tenantSource));
    const pick = entry.pick;
    if (isRecord(pick) && pick.kind === "ids" && Object.keys(pick).length === 2 && pointer(String(pick.pointer).replaceAll("/*", "/x"))) continue;
    // The interpreter reads the matched setting as an origin, so it can only be the tenant setting.
    if (isRecord(pick) && pick.kind === "match_setting" && Object.keys(pick).length === 5 && typeof pick.setting === "string" && scope.settings.get(pick.setting)?.use === "tenant"
      && pointer(pick.match) && pointer(pick.take) && compiles(pick.pattern)) continue;
    problems.push(`${at}: pick can only be { kind: ids, pointer } or { kind: match_setting, setting, match, take, pattern }, with setting pointing to a setting with use: tenant`);
  }
  return problems;
}

/**
 * A request that carries the access token (identity, context): where it may go is the platform's request and account tables, the
 * Manifest only picks which of their origins and the path.
 */
function requestProblems(where: string, request: Record<string, unknown>, scope: Scope, tenantSource: boolean): string[] {
  const problems = urlProblems(`${where} url`, request.url, scope, tenantSource);
  if (request.method !== undefined && request.method !== "GET" && request.method !== "POST") problems.push(`${where}: method can only be GET or POST`);
  if (request.body !== undefined && request.method !== "POST") problems.push(`${where}: only POST takes body`);
  if (request.body !== undefined && texts(request.body).some(oauthLooksLikePlaceholder)) problems.push(`${where}: body is fixed JSON; placeholders are not expanded`);
  if (request.headers !== undefined) {
    if (!isRecord(request.headers)) problems.push(`${where}: headers must be an object`);
    else for (const [name, header] of Object.entries(request.headers)) {
      if (!oauthDeclarableHeader(name)) problems.push(`${where} cannot set request header ${name}`);
      problems.push(...valueProblems(`${where} request header ${name}`, header));
    }
  }
  if (request.query !== undefined) {
    if (!isRecord(request.query)) problems.push(`${where}: query must be an object`);
    else for (const [name, query] of Object.entries(request.query)) problems.push(...valueProblems(`${where} query parameter ${name}`, query));
  }
  return problems;
}

function urlProblems(where: string, value: unknown, scope: Scope, tenantSource: boolean): string[] {
  if (typeof value !== "string") return [`${where} must be text`];
  const tenant = scope.service?.tenant;
  const template = oauthUrlTemplate(value);
  if (template && "name" in template) {
    const base = template.head;
    if (base === "service" && scope.service?.origins.length !== 1) return [`${where}: {service} is only for services with a single origin in the platform's request table; with several origins write the full address`];
    if (base === "account" && scope.account.length !== 1) return [`${where}: {account} is only for services with a single origin in the platform's account origin table; with several origins write the full address`];
    if (base === "tenant" && !tenant) return [`${where}: {tenant} is only for services the platform's request table puts on a tenant origin`];
    if (base === "tenant" && !tenantSource) return [`${where} uses {tenant}, but this method has neither a setting with use: tenant nor a check: tenant value kept before this`];
    if (base === "gateway" && !tenant?.gateway) return [`${where}: {gateway} is only for services with a gateway in the platform's request table`];
    if (!base) return [`${where} has an unknown placeholder {${template.name}}`];
    return pathPlaceholderProblems(where, template.path, scope, ["setting", "context"]);
  }
  const url = template ? parse(template.origin) : undefined;
  if (!template || !url || !fixedHttps(template.origin) || !(scope.service?.origins.includes(url.origin) || scope.account.includes(url.origin))) {
    return [`${where}: when the full address is written, its origin must be one of this service's origins in the platform's request table or account origin table`];
  }
  return pathPlaceholderProblems(where, template.path, scope, ["setting", "context"]);
}

/** A header or query value: a constant, or exactly `{client_id}` or `{context.<key>}`. */
function valueProblems(where: string, value: unknown): string[] {
  if (typeof value !== "string") return [`${where} must be text`];
  return oauthValueTemplate(value) ? [] : [`${where} can only be fixed text, {client_id} or {context.<key>}`];
}

function quirkProblems(where: string, value: unknown): string[] {
  if (!isRecord(value) || Object.keys(value).some(field => !QUIRK_FIELDS.has(field))) return [`${where}: quirks only accepts ${[...QUIRK_FIELDS].join(", ")}`];
  const problems: string[] = [];
  if (value.refresh_redirect_uri !== undefined && value.refresh_redirect_uri !== true) problems.push(`${where}: quirks.refresh_redirect_uri can only be true`);
  const omit = value.omit_token_params;
  if (omit !== undefined && !(Array.isArray(omit) && omit.length > 0 && new Set(omit).size === omit.length && omit.every(entry => entry === "grant_type" || entry === "redirect_uri"))) {
    problems.push(`${where}: quirks.omit_token_params can only take grant_type, redirect_uri`);
  }
  if (value.expiry !== undefined && value.expiry !== "jwt_exp") problems.push(`${where}: quirks.expiry can only be jwt_exp`);
  return problems;
}

/** `https://`, no credentials, port, query or fragment. */
function fixedHttps(value: unknown): boolean {
  if (typeof value !== "string" || /[?#]/u.test(value)) return false;
  const url = parse(value);
  return !!url && url.protocol === "https:" && !url.username && !url.password && !url.port;
}

function parse(value: string): URL | undefined {
  try { return new URL(value); } catch { return undefined; }
}

function compiles(value: unknown): boolean {
  return isSafeOAuthPattern(value);
}

function pointer(value: unknown): value is string {
  return typeof value === "string" && POINTER.test(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Every string in a JSON value, keys included. */
function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(texts);
  if (isRecord(value)) return Object.entries(value).flatMap(([key, entry]) => [key, ...texts(entry)]);
  return [];
}
