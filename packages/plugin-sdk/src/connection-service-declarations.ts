import { isGraphqlRead, CREDENTIAL_HEADERS, HEADER_NAME, HEADER_VALUE_INVALID, TRANSPORT_HEADERS, METHOD_OVERRIDE_HEADERS } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { ACCOUNT_READ_AUDIENCES, type ActionAccount, SERVICE_SEND_FAILURES, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { isNonBlankText as text, isRecord } from "./json-value.js";
import { isLocalOnlyHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  CONNECTION_SERVICE_CATEGORIES,
  CONNECTOR_DISPLAY_GROUPS,
  connectorRequestServiceFrom,
  type PluginConnectionServiceDeclaration,
  type ConnectorRequestCredential,
  type ConnectorRequestService,
  type ConnectorRequestTenant,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { uiIconDeclarationProblems } from "./view-placement-declarations.js";

export type WordCheck = (input: unknown, optionalEmpty?: boolean) => boolean;

export type ServiceAuthMethodCheck = (
  id: string,
  auth: unknown,
  word: WordCheck,
  declared?: { readonly service?: ConnectorRequestService; readonly account?: readonly string[] },
) => string[];

export type ServiceProjectHintCheck = (id: string, value: unknown) => string[];

export const SERVICE_ID = /^[a-z][a-z0-9-]{0,63}$/u;
export const METHOD_KINDS = new Set(["oauth", "cli", "token", "mcp"]);
export const SOURCE_READ_METHODS = new Set(["GET", "HEAD", "POST"]);
export const IP_LITERAL = /^(?:\d+\.){3}\d+$|^\[/u;
/** A DNS name of letters, digits and hyphens: no wildcard, no underscore. */
export const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

const GROUPS = new Set<string>(CONNECTOR_DISPLAY_GROUPS.flatMap(group => [...group.directory]));
const AUTH_KINDS = new Set(["oauth", "token", "none"]);
const FULFILLMENTS = new Set(["live", "unfulfilled"]);
const SERVICE_FIELDS = new Set([
  "service_id", "title", "group_id", "summary", "auth_kind", "auth", "auth_help", "capabilities",
  "outbound_note", "setup_links", "additional_scopes", "scope_upgrade", "account_reader", "origins", "account_origins", "tenant", "request_credential", "parameter_headers", "tells_of", "refresh",
  "categories", "category", "ui_kind", "mark", "project_hints", "card", "guides",
]);
const CARD_FIELDS = new Set(["purpose", "provider", "preferred_method", "credential", "own_app", "client_note", "does"]);
const DOES_FIELDS = new Set(["things", "writes", "watches"]);
const CREDENTIAL_FIELDS = new Set(["label", "type", "placeholder", "role"]);
const CREDENTIAL_TYPES = new Set(["text", "email", "url", "password"]);
const CREDENTIAL_SCHEMES = new Set(["bearer", "bot", "bare", "basic"]);
const FORBIDDEN_CREDENTIAL_HEADERS = new Set(["host", "cookie", "content-length", "content-type", "transfer-encoding", "connection", "proxy-authorization"]);
const HEADER_TOKEN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const CATEGORY = /^[a-z][a-z0-9-]{0,47}$/u;
const GATEWAY_PATH_SEGMENT = /^(?:\{service\}|\{cloud_id\}|[A-Za-z0-9._-]+)$/u;

export function fixedPath(path: unknown): path is string {
  return typeof path === "string" && /^\/(?!\/)[^?#\\\s\p{Cc}]+$/u.test(path) &&
    !path.split("/").some(segment => /^(?:\.|%2e){1,2}$/iu.test(segment));
}

function actionHeader(credential: unknown) {
  const reserved = new Set([...CREDENTIAL_HEADERS, ...TRANSPORT_HEADERS, ...METHOD_OVERRIDE_HEADERS,
    "x-original-url", "x-rewrite-url", "forwarded", "content-encoding",
    "set-cookie", "x-api-key", "x-auth-token", "x-access-token", "proxy-authenticate", "www-authenticate", "link", "location", "content-type"]);
  for (const scheme of Object.values(isRecord(credential) ? credential : {})) {
    if (isRecord(scheme) && typeof scheme.header === "string") reserved.add(scheme.header.toLowerCase());
  }
  return (key: unknown) => typeof key === "string" && HEADER_NAME.test(key.toLowerCase()) &&
    !reserved.has(key.toLowerCase()) && !key.toLowerCase().startsWith("x-forwarded-");
}

function validActionTransport(account: ActionAccount, service: PluginConnectionServiceDeclaration) {
  const header = actionHeader(service.request_credential);
  const parameter = (name: string) => Array.isArray(service.parameter_headers) &&
    service.parameter_headers.some(key => typeof key === "string" && key.toLowerCase() === name.toLowerCase());
  const { headers, cursor, response, response_header } = account;
  if (headers !== undefined && (!isRecord(headers) || !Object.entries(headers).every(([key, value]) =>
    header(key) && !parameter(key) && typeof value === "string" && !HEADER_VALUE_INVALID.test(value)))) return false;
  const argument = account.send?.upload?.json_header ?? (account.post?.graphql === undefined ? account.post?.json_header : undefined);
  if (argument !== undefined && (!header(argument) || !parameter(argument))) return false;
  if (response_header !== undefined && !header(response_header)) return false;
  if (cursor !== undefined && (!isRecord(cursor) || Object.keys(cursor).length !== 1 ||
    !("link" in cursor ? text(cursor.link) : header(cursor.header)))) return false;
  return response === undefined || response === "text" || response === "empty" ||
    isRecord(response) && text(response.material) && !/[\\/\p{Cc}]/u.test(response.material) && ![".", ".."].includes(response.material);
}

function validPost(post: NonNullable<ActionAccount["post"]>, query: unknown) {
  if (!Array.isArray(post.parameters) ||
    !post.parameters.every(name => typeof name === "string" && /^[_a-zA-Z][_a-zA-Z0-9]*$/u.test(name))) return false;
  if (post.graphql !== undefined) {
    return post.fixed === undefined && isGraphqlRead(post.graphql);
  }
  if (post.cursor_path !== undefined && (!fixedPath(post.cursor_path) || /[{}]/u.test(post.cursor_path) ||
    post.cursor_path === post.path || post.json_header !== undefined)) return false;
  if (post.cursor_parameter !== undefined && (post.cursor_path !== undefined || typeof post.cursor_parameter !== "string" ||
    !/^\w+(?:\.\w+)?$/u.test(post.cursor_parameter) || !post.parameters.includes(post.cursor_parameter.split(".")[0]!))) return false;
  // C-08: a search term or filter must come from the action input, never a worker-supplied document.
  if (post.parameters.includes("query") && (!isRecord(query) || query.type !== "string" && query.type !== "object")) return false;
  return isRecord(post.fixed) && !Object.hasOwn(post.fixed, "query") && post.parameters.every(key => !Object.hasOwn(post.fixed, key)) &&
    [...Object.keys(post.fixed), ...post.parameters].every(key => !["operationName", "extensions", "_method"].includes(key));
}

/** One text field of the input, a mark to put in front, and the marks it is put in front of, each named once. */
function validEscape(escape: unknown, properties: Record<string, unknown>) {
  if (!isRecord(escape) || Object.keys(escape).some(key => !["field", "prefix", "characters", "before_word"].includes(key))) return false;
  const field = typeof escape.field === "string" && Object.hasOwn(properties, escape.field) ? properties[escape.field] : undefined;
  const marks = (value: unknown) => typeof value === "string" && value !== "" && !/[\p{L}\p{N}\s\p{Cc}]/u.test(value) && new Set(value).size === [...value].length;
  return isRecord(field) && field.type === "string" && marks(escape.prefix) && marks(escape.characters) &&
    (escape.before_word === undefined || marks(escape.before_word) && marks(escape.characters as string + escape.before_word));
}

/** Only a service's own plugin can provide its account actions. Writes identify the reviewed request up front. */
export function validServiceAction(definition: ActionDefinition, services: readonly PluginConnectionServiceDeclaration[] | undefined) {
  const { account, input_schema: input, permissions, effect, scheduling } = definition.action;
  if (!account || !Array.isArray(services) || !Array.isArray(permissions) || !permissions.includes("connections:use") || scheduling !== "concurrent") return false;
  const service: PluginConnectionServiceDeclaration | undefined = services.find(entry => entry?.service_id === account.service_id);
  if (!service || service.auth_kind === "none" || !service.origins?.length && !service.tenant) return false;
  if (!Array.isArray(account.methods) || !account.methods.length || account.methods.some((method: unknown) =>
    method !== "oauth" && method !== "token" || service.request_credential && !service.request_credential[method])) return false;
  if (input?.type !== "object" || !isRecord(input.properties) || !isRecord(input.properties.account) ||
    input.properties.account.type !== "string" || Array.isArray(input.required) && input.required.includes("account")) return false;
  const declared = new Set<string>(Array.isArray(service.additional_scopes) ? service.additional_scopes : []);
  for (const method of Array.isArray(service.auth?.methods) ? service.auth.methods : []) {
    if (method?.kind !== "oauth" || !Array.isArray(method.scopes)) continue;
    for (const value of method.scopes) if (typeof value === "string") for (const scope of value.split(/[,\s]+/u)) declared.add(scope);
  }
  if (account.scopes !== undefined && (!Array.isArray(account.scopes) || account.scopes.some(scope => !declared.has(scope)))) return false;
  if (!validActionTransport(account, service)) return false;
  const { send, post } = account;
  const { properties, required } = input;
  const field = (name: string) => name !== "account" && Object.hasOwn(properties, name) && Array.isArray(required) && required.includes(name);
  const request = send ?? post;
  let parts: string[] = [];
  if (request !== undefined) {
    if (!isRecord(request) || typeof request.path !== "string" ||
      request.origin !== undefined && !service.origins?.includes(request.origin)) return false;
    const [path, query, extra] = request.path.split("?");
    if (!fixedPath(path) || extra !== undefined) return false;
    parts = path.split("/");
    if (query !== undefined) {
      if (!send) return false;
      for (const parameter of query.split("&")) {
        const value = /^[\w.@%~-]+=([^=#\\\s\p{Cc}]+)$/u.exec(parameter)?.[1];
        if (!value) return false;
        parts.push(value);
      }
    }
  }
  for (const part of parts) {
    if (!/[{}]/u.test(part)) continue;
    const name = /^\{([a-zA-Z_]\w*)\}$/u.exec(part)?.[1];
    if (!name || !field(name)) return false;
    const schema = properties[name];
    if (!isRecord(schema) || schema.type !== "string" && schema.type !== "integer") return false;
  }
  if (!send) return send === undefined && (post === undefined || validPost(post, field("query") && properties.query)) &&
    effect === "read" && definition.operation === "query" && Array.isArray(definition.action.audiences) &&
    definition.action.audiences.every(audience => ACCOUNT_READ_AUDIENCES.some(allowed => allowed === audience));
  if (post !== undefined || !account.scopes || declared.size && !account.scopes.length) return false;
  if (send.encoding !== undefined && (send.encoding !== "rfc5322" || send.upload !== undefined ||
    !["to", "subject", "text"].every(field) || Object.hasOwn(properties, "raw") ||
    Object.values(properties).some(schema => !isRecord(schema) || schema.type !== "string"))) return false;
  if (Object.keys(send).some(key => !["method", "path", "origin", "encoding", "escape", "graphql", "upload", "definite_failures"].includes(key))) return false;
  if (send.escape !== undefined && !validEscape(send.escape, properties)) return false;
  if (send.escape !== undefined && (send.encoding !== undefined || send.graphql !== undefined || send.upload !== undefined || parts.includes("{" + send.escape.field + "}"))) return false;
  if (send.graphql !== undefined && (send.method !== "POST" || send.encoding !== undefined || send.upload !== undefined || typeof send.graphql !== "string" || !/^mutation\b/u.test(send.graphql))) return false;
  const file = send.upload;
  if (file !== undefined && (!isRecord(file) || typeof file.field !== "string" || !field(file.field) || typeof file.content_type !== "string" ||
    !/^[\w.+-]+\/[\w.+-]+$/u.test(file.content_type) ||
    file.metadata_part !== undefined && (file.json_header !== undefined || (typeof file.metadata_part === "string"
      ? !/^\w+$/u.test(file.metadata_part) || file.metadata_part === file.field
      : !isRecord(file.metadata_part) || typeof file.metadata_part.filename !== "string" ||
        !/^\w+$/u.test(file.metadata_part.filename) || Object.hasOwn(properties, file.metadata_part.filename))) ||
    file.metadata_part === undefined && file.json_header === undefined && Object.keys(properties).some(name =>
      name !== "account" && name !== file.field && !parts.includes("{" + name + "}")))) return false;
  return effect === "external_send" && definition.operation === "command" &&
    (send.definite_failures === undefined || isRecord(send.definite_failures) && Object.values(send.definite_failures).every(reason => SERVICE_SEND_FAILURES.includes(reason))) &&
    ["POST", "PUT", "PATCH"].includes(send.method);
}

export function serviceProblems(
  value: unknown,
  seen: Map<string, ReadonlySet<string>>,
  word: WordCheck,
  checkAuth: ServiceAuthMethodCheck,
  checkProjectHints: ServiceProjectHintCheck,
): string[] {
  if (!isRecord(value) || typeof value.service_id !== "string" || !SERVICE_ID.test(value.service_id)) {
    return ["A connection service's service_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens, at most 64 characters"];
  }
  const id = value.service_id;
  if (seen.has(id)) return [`Connection service is repeated: ${id}`];
  seen.set(id, new Set(isRecord(value.auth) && Array.isArray(value.auth.methods)
    ? value.auth.methods.flatMap(method => isRecord(method) && typeof method.kind === "string" ? [method.kind] : []) : []));
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !SERVICE_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Connection service ${id} does not accept these fields: ${unknown.join(", ")}`);
  if (value.additional_scopes !== undefined || value.scope_upgrade !== undefined) {
    if (!Array.isArray(value.additional_scopes) || !value.additional_scopes.length ||
      value.additional_scopes.some(scope => typeof scope !== "string" || !/^[^,\s]+$/u.test(scope)) ||
      (value.scope_upgrade !== "incremental" && value.scope_upgrade !== "reconnect")) problems.push(`Invalid scope upgrade for ${id}`);
  }
  if (value.mark !== undefined) {
    if (!isRecord(value.mark)) problems.push(`Connection service ${id}: mark must be an in-package icon { svg_path }`);
    else problems.push(...uiIconDeclarationProblems(value.mark, `Connection service ${id}: mark`));
  }
  if (!word(value.title)) problems.push(`Connection service ${id}: title must be literal text, a shared key or a key of this plugin without arguments`);
  if (!word(value.summary)) problems.push(`Connection service ${id}: summary must be literal text, a shared key or a key of this plugin without arguments`);
  if (typeof value.group_id !== "string" || !GROUPS.has(value.group_id)) problems.push(`Connection service ${id}: group_id is not a group in the directory`);
  if (typeof value.auth_kind !== "string" || !AUTH_KINDS.has(value.auth_kind)) problems.push(`Connection service ${id}: invalid auth_kind`);
  if (value.origins !== undefined) problems.push(...originProblems(id, value.origins, "origins"));
  if (value.account_origins !== undefined) problems.push(...originProblems(id, value.account_origins, "account_origins"));
  if (value.tenant !== undefined) problems.push(...tenantProblems(id, value.tenant, value.origins));
  if (value.request_credential !== undefined) problems.push(...requestCredentialProblems(id, value.request_credential));
  if (value.parameter_headers !== undefined && (!Array.isArray(value.parameter_headers) ||
    !value.parameter_headers.every(actionHeader(value.request_credential))))
    problems.push("Invalid parameter headers for " + id);
  if (value.tells_of !== undefined && (!Array.isArray(value.tells_of) || !value.tells_of.every(permission => typeof permission === "string" && permission)))
    problems.push(`Connection service ${id}: tells_of must list permissions`);
  if (value.refresh !== undefined && value.refresh !== "host" && value.refresh !== "none") {
    problems.push(`Connection service ${id}: refresh can only be host or none`);
  }
  const declaredService = validDeclaredRequestService(value);
  const reader = value.account_reader;
  if (reader !== undefined) {
    if (!isRecord(reader) || Object.keys(reader).some(key => key !== "origin" && key !== "read_methods")
      || (reader.origin !== undefined) === Boolean(declaredService)
      || reader.read_methods !== undefined && (!Array.isArray(reader.read_methods) || !reader.read_methods.length
        || reader.read_methods.some(method => !SOURCE_READ_METHODS.has(method)))) problems.push(`Invalid account_reader for ${id}`);
    else if (reader.origin !== undefined) problems.push(...originProblems(id, [reader.origin], "account_reader.origin"));
  }
  const declaredAccount = Array.isArray(value.account_origins) && value.account_origins.every((entry): entry is string => typeof entry === "string")
    ? value.account_origins : [];
  problems.push(...checkAuth(id, value.auth, word, { service: declaredService, account: declaredAccount }));
  if (value.guides !== undefined) {
    const kinds = new Set<string>();
    if (!Array.isArray(value.guides) || value.guides.some(guide => {
      if (!isRecord(guide) || typeof guide.kind !== "string" || !METHOD_KINDS.has(guide.kind) || kinds.has(guide.kind)
        || !["external", "in_app", "paste"].includes(String(guide.support)) || (guide.note !== undefined && !word(guide.note))
        || (guide.connected_note !== undefined && !word(guide.connected_note)) || linkProblems(id, guide.links, word).length) return true;
      kinds.add(guide.kind);
      return false;
    })) problems.push(`Connection service ${id}: guides must give instructions and an HTTPS link once for each auth method`);
  }
  if (value.auth_help !== undefined && !word(value.auth_help)) problems.push(`Connection service ${id}: auth_help must be non-empty text`);
  problems.push(...capabilityProblems(id, value.capabilities, word));
  if (value.outbound_note !== undefined && !word(value.outbound_note)) problems.push(`Connection service ${id}: outbound_note must be non-empty text`);
  if (value.setup_links !== undefined) problems.push(...linkProblems(id, value.setup_links, word));
  if (value.categories !== undefined) problems.push(...categoryProblems(id, value.categories));
  if (value.category !== undefined && !(CONNECTION_SERVICE_CATEGORIES as readonly unknown[]).includes(value.category)) {
    problems.push(`Connection service ${id}: category can only be ${CONNECTION_SERVICE_CATEGORIES.join(", ")}`);
  }
  if (value.ui_kind !== undefined && (typeof value.ui_kind !== "string" || !SERVICE_ID.test(value.ui_kind))) {
    problems.push(`Connection service ${id}: ui_kind must follow the service_id naming format`);
  }
  if (value.project_hints !== undefined) problems.push(...checkProjectHints(id, value.project_hints));
  if (value.card !== undefined) problems.push(...cardProblems(id, value.card, value.auth, word));
  const form = isRecord(value.card) && value.card.credential;
  if (isRecord(form) && Array.isArray(form.fields) && form.fields.some(field => isRecord(field) && isRecord(field.role))
    && (!isRecord(reader) || typeof reader.origin !== "string")) problems.push(`Extra credential header requires the identity origin of ${id}`);
  if (isRecord(form) && form.exchange !== undefined) {
    const url = isRecord(form.exchange) && form.exchange.url;
    const origins = declaredService?.origins ?? (isRecord(reader) ? [reader.origin] : []);
    if (!isRecord(reader) || typeof url !== "string" || !origins.some(origin => typeof origin === "string" && url.startsWith(origin + "/")))
      problems.push(`Credential exchange must use the identity origin of ${id}`);
  }
  return problems;
}

/** What a card says beyond the shared shape; what it prefers or asks for is of a way the service declares. */
function cardProblems(id: string, value: unknown, auth: unknown, word: WordCheck): string[] {
  if (!isRecord(value) || Object.keys(value).length === 0) return [`Connection service ${id}: card must be an object with at least one entry`];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !CARD_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Connection service ${id}: card does not accept these fields: ${unknown.join(", ")}`);
  for (const field of ["purpose", "provider", "client_note"] as const) {
    if (value[field] !== undefined && !word(value[field])) problems.push(`Connection service ${id}: card.${field} must be literal text, a shared key or a key of this plugin without arguments`);
  }
  const does = value.does;
  if (does !== undefined && (!isRecord(does) || Object.keys(does).length === 0 || Object.entries(does).some(([field, said]) => !DOES_FIELDS.has(field) || !word(said)))) {
    problems.push(`Connection service ${id}: card.does only takes things, writes and watches, each entry literal text, a shared key or a key of this plugin without arguments`);
  }
  const methods = isRecord(auth) && Array.isArray(auth.methods) ? auth.methods.flatMap(method => isRecord(method) ? [method.kind] : []) : [];
  const preferred = value.preferred_method;
  if (preferred !== undefined && (preferred !== "cli" && preferred !== "mcp" && preferred !== "token" || !methods.includes(preferred))) {
    problems.push(`Connection service ${id}: card.preferred_method must be cli, or mcp or token declared by this service`);
  }
  if (value.own_app !== undefined && value.own_app !== true) problems.push(`Connection service ${id}: card.own_app can only be true`);
  if (value.credential !== undefined) {
    const credential = value.credential;
    if (!methods.includes("token")) problems.push(`Connection service ${id} has no token auth method, so it cannot declare card.credential`);
    if (!isRecord(credential) || Object.keys(credential).some(key => key !== "separator" && key !== "fields" && key !== "exchange") || credential.separator !== ":" && credential.separator !== "|"
      || !Array.isArray(credential.fields) || credential.fields.length < 2 || credential.fields.length > 4) problems.push(`Connection service ${id}: card.credential must be { separator: ":" or "|", fields: 2 to 4 entries }`);
    else if (credential.fields.some(field => !isRecord(field) || Object.keys(field).some(key => !CREDENTIAL_FIELDS.has(key)) || !word(field.label)
      || !validRole(field.role) || typeof field.type !== "string" || !CREDENTIAL_TYPES.has(field.type) || field.placeholder !== undefined && !text(field.placeholder))) {
      problems.push(`Connection service ${id}: each card.credential entry needs label and type (text, email, url, password), and placeholder is non-empty literal text`);
    } else {
      const roles = credential.fields.map(field => typeof field.role === "string" ? field.role : "header");
      if (!["site,username,secret", "site,secret", "username,secret", "header,secret"].includes(roles.join())) problems.push(`Invalid credential roles for ${id}`);
      if (credential.exchange !== undefined) {
        const exchange = credential.exchange;
        if (!isRecord(exchange) || roles.join() !== "username,secret" || Object.keys(exchange).some(key => !["url", "username", "secret", "result", "expires_in", "as_query", "expired"].includes(key))
          || ![exchange.username, exchange.secret, exchange.result, exchange.expires_in, exchange.as_query === undefined ? "token" : exchange.as_query].every(key => typeof key === "string" && /^[a-z][a-z0-9_]*$/u.test(key))
          || exchange.expired !== undefined && (!isRecord(exchange.expired) || Object.keys(exchange.expired).sort().join() !== "codes,field"
            || typeof exchange.expired.field !== "string" || !/^[a-z][a-z0-9_]*$/u.test(exchange.expired.field)
            || !Array.isArray(exchange.expired.codes) || !exchange.expired.codes.length || !exchange.expired.codes.every(Number.isSafeInteger))
          || exchange.username === exchange.secret || typeof exchange.url !== "string" || !/^https:\/\/[^/]+\/[A-Za-z0-9_/-]+$/u.test(exchange.url))
          problems.push(`Invalid credential exchange for ${id}`);
      }
    }
  }
  return problems;
}

/** The same words a skill's `connector_categories` takes, so one names the other exactly. */
function categoryProblems(id: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(entry => typeof entry !== "string" || !CATEGORY.test(entry))
    || new Set(value).size !== value.length) return [`Connection service ${id}: categories must be at least one distinct lowercase category (such as project-tracker)`];
  return [];
}

/**
 * A service's own origins (C-04, S-69, S-95): each exactly `https://host[:port]`, written as the URL parser writes it back, with a
 * public-looking name: no address literal, no loopback, no single-label or local name. The Host still refuses a private address after DNS resolution.
 */
export function originProblems(id: string, value: unknown, field = "origins"): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`Connection service ${id}: ${field} needs at least one origin`];
  const problems: string[] = [];
  for (const origin of value) {
    let url: URL | undefined;
    try { url = typeof origin === "string" ? new URL(origin) : undefined; } catch { url = undefined; }
    const host = url?.hostname ?? "";
    if (!url || url.protocol !== "https:" || url.origin !== origin) problems.push(`Connection service ${id}: origin ${String(origin)} must be exactly https://host[:port]`);
    else if (IP_LITERAL.test(host) || isLocalOnlyHostname(host) || !HOST_NAME.test(host)) problems.push(`Connection service ${id}: origin ${origin} must be a public domain name, not an address, this machine or a LAN name`);
  }
  if (new Set(value).size !== value.length) problems.push(`Connection service ${id}: ${field} has duplicates`);
  return problems;
}

function isValidGatewayPath(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 256) return false;
  const segments = value.slice(1).split("/");
  if (segments.length === 0) return false;
  let hasService = false;
  let hasCloudId = false;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || !GATEWAY_PATH_SEGMENT.test(segment)) return false;
    if (segment === "{service}") hasService = true;
    if (segment === "{cloud_id}") hasCloudId = true;
  }
  return hasService && hasCloudId;
}

function tenantProblems(id: string, value: unknown, origins: unknown): string[] {
  if (!isRecord(value)) return [`Connection service ${id}: tenant must be an object`];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(key => key !== "domain" && key !== "site_keys" && key !== "gateway");
  if (unknown.length > 0) problems.push(`Connection service ${id}: tenant does not accept these fields: ${unknown.join(", ")}`);
  if (typeof value.domain !== "string" || IP_LITERAL.test(value.domain) || isLocalOnlyHostname(value.domain)
    || !HOST_NAME.test(value.domain)) {
    problems.push(`Connection service ${id}: tenant.domain must be a public domain name`);
  }
  if (!Array.isArray(value.site_keys) || value.site_keys.length === 0 || !value.site_keys.every(text)) {
    problems.push(`Connection service ${id}: tenant.site_keys must be an array of non-empty text`);
  }
  if (Array.isArray(origins) && origins.length > 0) {
    problems.push(`Connection service ${id}: a tenant service cannot also declare fixed origins`);
  }
  if (value.gateway !== undefined) {
    const gateway = value.gateway;
    if (!isRecord(gateway) || Object.keys(gateway).some(key => key !== "origin" && key !== "path")) {
      problems.push(`Connection service ${id}: tenant.gateway can only contain origin and path`);
    } else {
      problems.push(...originProblems(id, [gateway.origin], "tenant.gateway.origin"));
      if (!isValidGatewayPath(gateway.path)) {
        problems.push(`Connection service ${id}: tenant.gateway.path must be a clean / path template containing {service} and {cloud_id}`);
      }
    }
  }
  return problems;
}

function validRole(role: unknown): boolean {
  return role === "site" || role === "username" || role === "secret" || isRecord(role)
    && Object.keys(role).length === 2 && role.header === "x-api-key" && role.query === "client_id";
}

function isValidCredentialScheme(value: unknown): value is ConnectorRequestCredential {
  if (typeof value === "string") return CREDENTIAL_SCHEMES.has(value);
  if (isRecord(value) && Object.keys(value).length === 1 && typeof value.header === "string") {
    return HEADER_TOKEN.test(value.header) && !FORBIDDEN_CREDENTIAL_HEADERS.has(value.header);
  }
  return false;
}

function requestCredentialProblems(id: string, value: unknown): string[] {
  if (!isRecord(value) || Object.keys(value).length === 0) return [`Connection service ${id}: request_credential must be an object with at least one entry`];
  const problems: string[] = [];
  for (const [key, scheme] of Object.entries(value)) {
    if (key !== "token" && key !== "oauth") {
      problems.push(`Connection service ${id}: request_credential does not accept field ${key}`);
      continue;
    }
    if (!isValidCredentialScheme(scheme)) {
      problems.push(`Connection service ${id}: invalid request_credential.${key}`);
    }
  }
  return problems;
}

function validDeclaredRequestService(value: Record<string, unknown>): ConnectorRequestService | undefined {
  const origins = Array.isArray(value.origins) && value.origins.every((entry): entry is string => typeof entry === "string") ? value.origins : undefined;
  const tenant = isRecord(value.tenant) && typeof value.tenant.domain === "string" && Array.isArray(value.tenant.site_keys)
    ? value.tenant as unknown as ConnectorRequestTenant : undefined;
  const request_credential = isRecord(value.request_credential)
    ? value.request_credential as { readonly token?: ConnectorRequestCredential; readonly oauth?: ConnectorRequestCredential } : undefined;
  const refresh = value.refresh === "host" || value.refresh === "none" ? value.refresh : undefined;
  return connectorRequestServiceFrom({ origins, tenant, request_credential, refresh });
}

function capabilityProblems(id: string, value: unknown, word: WordCheck): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`Connection service ${id} needs capabilities`];
  const bad = value.some(entry => !isRecord(entry) || !word(entry.label) || typeof entry.fulfillment !== "string" || !FULFILLMENTS.has(entry.fulfillment));
  return bad ? [`Connection service ${id}: each capabilities entry needs label and fulfillment (live or unfulfilled)`] : [];
}

function linkProblems(id: string, value: unknown, word: WordCheck): string[] {
  if (!Array.isArray(value)) return [`Connection service ${id}: setup_links must be an array`];
  const bad = value.some(link => {
    if (!isRecord(link) || !word(link.label) || typeof link.url !== "string") return true;
    const parsed = URL.parse(link.url);
    return !parsed || parsed.protocol !== "https:" || Boolean(parsed.username || parsed.password);
  });
  return bad ? [`Connection service ${id}: each setup_links entry needs label and an https address`] : [];
}
