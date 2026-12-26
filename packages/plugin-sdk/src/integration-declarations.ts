import { isGraphqlRead, CREDENTIAL_HEADERS, HEADER_NAME, HEADER_VALUE_INVALID, TRANSPORT_HEADERS, METHOD_OVERRIDE_HEADERS } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { ACCOUNT_READ_AUDIENCES, type ActionAccount, SERVICE_SEND_FAILURES, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { isForbiddenDeclaredEnvKey, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import { isSafeOAuthPattern } from "./oauth-pattern.js";
import { assertJsonSchema } from "./json-schema.js";
import { isRecord } from "./json-value.js";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { isLocalOnlyHostname, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import {
  CONNECTION_SERVICE_CATEGORIES,
  CONNECTOR_DISPLAY_GROUPS,
  connectorRequestServiceFrom,
  INTEGRATION_KINDS,
  type PluginConnectionServiceDeclaration,
  type ConnectorRequestCredential,
  type ConnectorRequestService,
  type ConnectorRequestTenant,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { uiIconDeclarationProblems } from "./view-placement-declarations.js";
import { oauthMethodProblems } from "./oauth-declarations.js";
import { regexPatternSafetyProblem } from "./oauth-pattern.js";
import { tryOwnedTextRef } from "./ui/text-lookup.js";
import { draftTextOwner } from "./ui/text-lookup.js";

// The shape of a Manifest's `connection_services` and `integrations` (PG-046): the services a plugin works with, the cards shown for
// them, and what it does with each. Only the shape and the references between the two lists are checked here; whether an id is taken
// by another plugin is for the Home's registry when the plugin is enabled. `parsePluginManifest` is the one caller.

const SERVICE_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const INTEGRATION_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const DOCUMENT_SOURCE = /^[a-z][a-z0-9-]{0,63}$/u;
const GROUPS = new Set<string>(CONNECTOR_DISPLAY_GROUPS.flatMap(group => [...group.directory]));
const AUTH_KINDS = new Set(["oauth", "token", "none"]);
const METHOD_KINDS = new Set(["oauth", "cli", "token", "mcp"]);
const FULFILLMENTS = new Set(["live", "unfulfilled"]);
const SERVICE_FIELDS = new Set([
  "service_id", "title", "group_id", "summary", "auth_kind", "auth", "auth_help", "capabilities",
  "outbound_note", "setup_links", "additional_scopes", "scope_upgrade", "account_reader", "origins", "account_origins", "tenant", "request_credential", "parameter_headers", "refresh",
  "categories", "category", "ui_kind", "mark", "project_hints", "card", "guides",
]);
const CARD_FIELDS = new Set(["purpose", "provider", "preferred_method", "credential", "own_app", "client_note", "does"]);
const DOES_FIELDS = new Set(["things", "writes", "watches"]);
const CREDENTIAL_FIELDS = new Set(["label", "type", "placeholder", "role"]);
const CREDENTIAL_TYPES = new Set(["text", "email", "url", "password"]);
const INTEGRATION_FIELDS = new Set(["integration_id", "kind", "service_id", "document_source", "title", "connection_methods", "read_methods", "read_posts", "max_query_characters", "setup", "presentation", "hosts"]);
const SOURCE_READ_METHODS = new Set(["GET", "HEAD", "POST"]);
const CREDENTIAL_SCHEMES = new Set(["bearer", "bot", "bare", "basic"]);
const FORBIDDEN_CREDENTIAL_HEADERS = new Set(["host", "cookie", "content-length", "content-type", "transfer-encoding", "connection", "proxy-authorization"]);
const HEADER_TOKEN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const TOKEN_FIELDS = new Set(["kind", "label", "placeholder"]);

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

function fixedPath(path: unknown): path is string {
  return typeof path === "string" && /^\/(?!\/)[^?#\\\s\p{Cc}]+$/u.test(path) &&
    !path.split("/").some(segment => /^(?:\.|%2e){1,2}$/iu.test(segment));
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
  const { account, input_schema: input, permissions, effect, scheduling, delegation } = definition.action;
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
  return effect === "external_send" && definition.operation === "command" && delegation === "confirmation-only" &&
    (send.definite_failures === undefined || isRecord(send.definite_failures) && Object.values(send.definite_failures).every(reason => SERVICE_SEND_FAILURES.includes(reason))) &&
    ["POST", "PUT", "PATCH"].includes(send.method);
}

export function integrationDeclarationProblems(manifest: { actions?: unknown; permissions?: unknown; plugin_uuid?: unknown; ui?: { locales?: unknown }; connection_services?: unknown; integrations?: unknown; source_presentations?: unknown }): string[] {
  const { connection_services: services, integrations, source_presentations: presentations } = manifest;
  if (services === undefined && integrations === undefined && presentations === undefined) return [];
  const problems: string[] = [];
  const word = (input: unknown, optionalEmpty = false) => {
    if (typeof input === "string") return optionalEmpty || text(input);
    const owner = draftTextOwner(manifest);
    if (owner === null) return false;
    const ref = tryOwnedTextRef(input, owner);
    return ref !== null && ("literal" in ref ? ref.literal.trim() !== ""
      : ref.args === undefined && ref.fallback === undefined && (ref.key.startsWith("common.") || manifest.ui?.locales !== undefined));
  };
  if (presentations !== undefined && (!Array.isArray(presentations) || !presentations.length
    || presentations.some(id => typeof id !== "string" || !INTEGRATION_ID.test(id)) || new Set(presentations).size !== presentations.length)) {
    problems.push("source_presentations must be a non-empty list of integration names without duplicates");
  }
  /** Each declared service with the kinds of the ways it declares to connect. */
  const serviceIds = new Map<string, ReadonlySet<string>>();
  if (services !== undefined) {
    if (!Array.isArray(services) || services.length === 0) problems.push("connection_services must be an array with at least one entry");
    else for (const service of services) problems.push(...serviceProblems(service, serviceIds, word));
  }
  if (integrations !== undefined) {
    if (!Array.isArray(integrations) || integrations.length === 0) problems.push("integrations must be an array with at least one entry");
    else {
      const seen = new Set<string>();
      for (const integration of integrations) {
        problems.push(...integrationProblems(integration, serviceIds, ownOrigins(services, integration), sendPaths(manifest.actions, integration), seen, word));
        if (!isRecord(integration)) continue;
        const permission = integration.kind === "site_reader" ? "materials:fetch" : integration.kind === "recent_mail" ? "connections:use" : undefined;
        if (permission && (!Array.isArray(manifest.permissions) || !manifest.permissions.some(item => item?.permission === permission))) {
          problems.push(`Integration ${integration.integration_id} must declare ${permission}`);
        }
        if (integration.presentation !== undefined && (integration.kind !== "source" || !Array.isArray(presentations) || !presentations.includes(integration.presentation))) {
          problems.push("A source's presentation must be declared in source_presentations");
        }
        const service = Array.isArray(services) && services.find(item => item?.service_id === integration.service_id);
        if (integration.setup !== undefined) {
          if (integration.kind !== "source" || integration.read_methods !== undefined || service?.auth_kind !== "none" || service.auth?.methods?.length !== 0
            || !validSetup(integration.setup, service.origins ?? [], word)) problems.push("setup must declare the fields, presets and request address of a source without an account");
          const permission = isRecord(integration.setup) && isRecord(integration.setup.target) && integration.setup.target.transport === "git" ? "sources:read_repository" : "sources:pull_public_feed";
          if (!Array.isArray(manifest.permissions) || !manifest.permissions.some(item => item?.permission === permission)) problems.push("A source must declare " + permission);
        } else if (integration.kind === "source" && service?.auth_kind === "none" && service.auth?.methods?.length === 0
          && (service.origins !== undefined || service.tenant !== undefined || integration.read_methods !== undefined)) {
          problems.push("A source without an account whose requests the host sends must declare setup");
        }
      }
    }
  }
  return problems;
}

type WordCheck = (input: unknown, optionalEmpty?: boolean) => boolean;

function serviceProblems(value: unknown, seen: Map<string, ReadonlySet<string>>, word: WordCheck): string[] {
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
  problems.push(...methodProblems(id, value.auth, word, { service: declaredService, account: declaredAccount }));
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
  if (value.project_hints !== undefined) problems.push(...projectHintProblems(id, value.project_hints));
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

const CATEGORY = /^[a-z][a-z0-9-]{0,47}$/u;
const HINT_KEYS = new Set(["git_hosts", "files", "dependencies"]);
const HINT_FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*\/?$/u;
const HINT_DEPENDENCY = /^(?:@[a-z0-9][a-z0-9._-]*\/(?:\*|[a-z0-9][a-z0-9._-]*)|[a-z0-9][a-z0-9._-]*)$/u;

/** The same words a skill's `connector_categories` takes, so one names the other exactly. */
function categoryProblems(id: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(entry => typeof entry !== "string" || !CATEGORY.test(entry))
    || new Set(value).size !== value.length) return [`Connection service ${id}: categories must be at least one distinct lowercase category (such as project-tracker)`];
  return [];
}

/** Hints are matched as written: a public host name, a relative path inside the project, a package name. */
function projectHintProblems(id: string, value: unknown): string[] {
  if (!isRecord(value) || Object.keys(value).length === 0 || Object.keys(value).some(key => !HINT_KEYS.has(key))) return [`Connection service ${id}: project_hints can only have git_hosts, files and dependencies`];
  const problems: string[] = [];
  const list = (key: string, valid: (entry: string) => boolean, what: string) => {
    const entries = value[key];
    if (entries === undefined) return;
    if (!Array.isArray(entries) || entries.length === 0 || entries.some(entry => typeof entry !== "string" || !valid(entry))
      || new Set(entries).size !== entries.length) problems.push(`Connection service ${id}: project_hints.${key} must be at least one distinct ${what}`);
  };
  list("git_hosts", host => HOST_NAME.test(host) && !isLocalOnlyHostname(host), "public host name");
  list("files", file => file.length <= 128 && HINT_FILE.test(file), "relative path in the project");
  list("dependencies", name => name.length <= 128 && HINT_DEPENDENCY.test(name), "package name");
  return problems;
}

const IP_LITERAL = /^(?:\d+\.){3}\d+$|^\[/u;
/** A DNS name of letters, digits and hyphens: no wildcard, no underscore. */
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/**
 * A service's own origins (C-04, S-69, S-95): each exactly `https://host[:port]`, written as the URL parser writes it back, with a
 * public-looking name: no address literal, no loopback, no single-label or local name. The Host still refuses a private address after DNS resolution.
 */
function originProblems(id: string, value: unknown, field = "origins"): string[] {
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

const GATEWAY_PATH_SEGMENT = /^(?:\{service\}|\{cloud_id\}|[A-Za-z0-9._-]+)$/u;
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

const CLI_FIELDS = new Set(["kind", "binary", "install", "login", "setup", "version", "identity", "read", "verify_read", "account",
  "environment", "login_environment", "powershell_module", "note", "api"]);

function cliProblems(id: string, method: Record<string, unknown>, word: WordCheck): string[] {
  const problems: string[] = [];
  const command = (args: unknown) => Array.isArray(args) && args.length > 0 && args.every(arg => typeof arg === "string" && !arg.includes("\0"));
  const name = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value);
  // C-06: module names also appear in the PowerShell command the person copies.
  if (method.powershell_module !== undefined && !name(method.powershell_module)) problems.push(`the CLI of ${id} declares a PowerShell module that is not a plain module name`);
  const install = typeof method.install === "string" ? URL.parse(method.install) : null;
  if (Object.keys(method).some(key => !CLI_FIELDS.has(key)) || !name(method.binary) || install?.protocol !== "https:" || install.username || install.password
    || !command(method.login) || !command(method.identity) || !command(method.version) || [method.read, method.setup].some(args => args !== undefined && !command(args))
    || method.verify_read !== undefined && (method.verify_read !== true || !method.read)
    || method.note !== undefined && !word(method.note)
    || !Array.isArray(method.account) || !method.account.length || method.account.some(shape => {
      const field = (value: unknown) => typeof value === "string" && (value.startsWith("/") || value.startsWith("line:"));
      const fields = (value: unknown) => Array.isArray(value) && value.length && value.every(field);
      if (!isRecord(shape) || !fields(shape.label) || !Array.isArray(shape.stable)) return true;
      const follow = shape.follow_up;
      return Object.keys(shape).some(key => !["when", "label", "stable", "follow_up"].includes(key))
        || shape.when !== undefined && (!isRecord(shape.when) || Object.entries(shape.when).some(([key, value]) => !field(key) || !["string", "boolean", "number"].includes(typeof value)))
        || shape.stable.some(part => !isRecord(part) || !fields(part.from) || part.optional !== undefined && part.optional !== true
          || part.format !== undefined && (typeof part.format !== "string" || !["origin", "lowercase", "digits"].includes(part.format)))
        || (follow === undefined ? !shape.stable.some(part => !part.optional)
          : !isRecord(follow) || !command(follow.args) || !field(follow.match) || !field(follow.id));
    })) {
    problems.push(`Invalid cli command declaration for ${id}`);
  }
  // C-06: a declared child environment cannot reroute requests, weaken TLS/CA trust, or overwrite Host/shell settings.
  const variable = (key: unknown) => typeof key === "string" && /^[A-Z_][A-Z0-9_]*$/u.test(key) && !isForbiddenDeclaredEnvKey(key) && key !== "PATH";
  const fields = method.login_environment;
  if (method.environment !== undefined && (!isRecord(method.environment) || Object.entries(method.environment).some(([key, value]) =>
    !variable(key) || typeof value !== "string" || value.includes("\0")))
    || fields !== undefined && (!Array.isArray(fields) || fields.some(field => !isRecord(field) || Object.keys(field).length !== 3
      || !variable(field.name) || !word(field.label) || typeof field.secret !== "boolean")
      || new Set(fields.map(field => field.name)).size !== fields.length)) problems.push(`Invalid cli environment for ${id}`);
  const api = method.api;
  if (api !== undefined) {
    if (!isRecord(api) || Object.keys(api).length !== 4 || !Array.isArray(api.paths) || !api.paths.length
      || !api.paths.every(path => isSafeOAuthPattern(path) && path.startsWith("/"))
      || !Array.isArray(api.args) || !command(api.args) || !api.args.includes("GET") || !api.args.includes("{path}")
      || typeof api.params !== "string" || !/^--[a-z-]+$/u.test(api.params)) problems.push(`Invalid cli GET bridge for ${id}`);
    else problems.push(...originProblems(id, [api.origin], "cli.api.origin"));
  }
  return problems;
}

function methodProblems(
  id: string,
  auth: unknown,
  word: WordCheck,
  declared?: { readonly service?: ConnectorRequestService; readonly account?: readonly string[] },
): string[] {
  if (!isRecord(auth) || Object.keys(auth).some(field => field !== "methods") || !Array.isArray(auth.methods)) {
    return [`Connection service ${id}: auth must be { methods: [...] }`];
  }
  const problems: string[] = [];
  const kinds = new Set<string>();
  for (const method of auth.methods) {
    if (!isRecord(method) || typeof method.kind !== "string" || !METHOD_KINDS.has(method.kind)) {
      problems.push(`Connection service ${id}: the auth method kind must be one of oauth, cli, token, mcp`);
      continue;
    }
    // An `oauth` method is one per grant (the web flow and the device grant side by side); every other kind is once.
    const slot = method.kind === "oauth" ? `oauth:${method.grant === "device" ? "device" : "authorization_code"}` : method.kind;
    if (kinds.has(slot)) { problems.push(`Connection service ${id}: auth method is repeated: ${slot === "oauth:device" ? "oauth (device)" : method.kind}`); continue; }
    kinds.add(slot);
    if (method.kind === "cli") { problems.push(...cliProblems(id, method, word)); continue; }
    if (method.kind === "oauth") { problems.push(...oauthMethodProblems(id, method, word, declared)); continue; }
    if (method.kind === "mcp" && Object.keys(method).length > 1) { problems.push(...mcpMethodProblems(id, method)); continue; }
    if (method.kind !== "token") {
      if (Object.keys(method).length !== 1) problems.push(`Connection service ${id}: the ${method.kind} auth method only takes kind for now; its data is still in the platform's table`);
      continue;
    }
    const unknown = Object.keys(method).filter(field => !TOKEN_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`Connection service ${id}: the token auth method does not accept these fields: ${unknown.join(", ")}`);
    if (!word(method.label)) problems.push(`Connection service ${id}: the token auth method needs label`);
    if (method.placeholder !== undefined && !word(method.placeholder, true)) problems.push(`Connection service ${id}: token.placeholder must be text`);
  }
  return problems;
}

function mcpEnvironmentValue(value: unknown): boolean {
  const template = (item: unknown) => typeof item === "string" && !/[{}\0]/u.test(item.replace(/\{(?:client_id|client_secret|origin|access_token)\}/gu, ""));
  return template(value) || isRecord(value) && Object.keys(value).length === 2 && template(value.with_token) && template(value.without_token);
}

/** C-06: `PATH` overrides in stdio declarations may only list fixed absolute directories (no `.`, `..`, empty, relative, or templated entries). */
function isSafeStdioPathValue(value: unknown): boolean {
  const check = (raw: unknown): boolean => {
    if (typeof raw !== "string" || !raw || /[{}]/u.test(raw)) return false;
    const segments = raw.split(/[:;]/u);
    return segments.length > 0 && segments.every(segment => {
      if (!segment || segment === "." || segment === ".." || /(?:^|[\\/])\.\.?(?:[\\/]|$)/u.test(segment)) return false;
      return segment.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(segment);
    });
  };
  return typeof value === "string" ? check(value) : isRecord(value) && check(value.with_token) && check(value.without_token);
}

const MAX_ENDPOINT_PATTERN_CHARS = 256;

function stdioProblems(id: string, method: Record<string, unknown>): string[] {
  const { stdio } = method;
  const url = typeof method.endpoint === "string" ? URL.parse(method.endpoint) : null;
  if (!url || url.protocol !== "https:" || url.origin + "/" !== method.endpoint || Object.keys(method).some(key => !["kind", "endpoint", "stdio"].includes(key))) {
    return [`Connection service ${id}: stdio only takes kind, endpoint (HTTPS origin plus /) and stdio`];
  }
  if (!isRecord(stdio) || Object.keys(stdio).some(key => !["package", "entry", "args", "environment"].includes(key))
    || typeof stdio.package !== "string" || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(stdio.package)
    || typeof stdio.entry !== "string" || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/u.test(stdio.entry)
    || !Array.isArray(stdio.args) || stdio.args.some(arg => typeof arg !== "string" || arg.includes("\0"))
    || !isRecord(stdio.environment) || Object.entries(stdio.environment).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || !mcpEnvironmentValue(value))) {
    return [`Connection service ${id}: stdio needs a package name, an entry inside the package, an argument array and a valid environment variable template`];
  }
  const problems: string[] = [];
  for (const [key, value] of Object.entries(stdio.environment)) {
    if (isStartupCodeVariable(key)) {
      problems.push(`Connection service ${id}: stdio.environment cannot set the startup injection environment variable ${key}`);
    } else if (isForbiddenDeclaredEnvKey(key)) {
      problems.push(`Connection service ${id}: stdio.environment cannot override the proxy, TLS/certificate, Shell or Host environment variable ${key}`);
    } else if (key.toUpperCase() === "PATH" && !isSafeStdioPathValue(value)) {
      problems.push(`Connection service ${id}: stdio.environment cannot set PATH to a relative path or a template value`);
    }
  }
  return problems;
}

function mcpMethodProblems(id: string, method: Record<string, unknown>): string[] {
  if ("stdio" in method) return stdioProblems(id, method);
  const problems: string[] = [];
  if ("loopback" in method) {
    const url = typeof method.loopback === "string" ? URL.parse(method.loopback) : null;
    if (!url || !isLoopbackHttpUrl(url) || url.href !== method.loopback || url.username || url.password || url.search || url.hash) {
      problems.push(`Connection service ${id}: mcp.loopback must be a fixed local HTTP address without credentials, query or fragment`);
    }
    if (Object.keys(method).length === 2) return problems;
  }
  const fields = new Set(["kind", "endpoint", "auth", "registration", "endpoint_pattern", "token_scheme", "oauth_origins", "loopback"]);
  const unknown = Object.keys(method).filter(field => !fields.has(field));
  if (unknown.length) problems.push(`Connection service ${id}: the mcp auth method does not accept these fields: ${unknown.join(", ")}`);
  let endpoint: URL | undefined;
  try { endpoint = typeof method.endpoint === "string" && method.endpoint.length <= 4096 ? new URL(method.endpoint) : undefined; } catch { endpoint = undefined; }
  // 词表：守 C-02；命中只拒绝凭据型查询参数，从不放行。
  if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash ||
    [...endpoint.searchParams.keys()].some(key => /^(auth|authorization|password|secret|token|access_token|refresh_token|api[_-]?key)$/iu.test(key))) {
    problems.push(`Connection service ${id}: mcp.endpoint must be an HTTPS address without credentials`);
  }
  if (typeof method.auth !== "string" || !["oauth", "bearer", "either", "none"].includes(method.auth)) problems.push(`Connection service ${id}: mcp.auth must be oauth, bearer, either or none`);
  if (method.oauth_origins !== undefined && (!Array.isArray(method.oauth_origins) || method.oauth_origins.some(value => {
    const origin = typeof value === "string" ? URL.parse(value) : null;
    return !origin || origin.protocol !== "https:" || origin.origin !== value;
  }))) problems.push(`Connection service ${id}: mcp.oauth_origins must be a list of HTTPS origins (without paths or credentials)`);
  if (method.registration !== undefined && method.registration !== "manual") problems.push(`Connection service ${id}: mcp.registration can only be manual; leaving it out means dynamic`);
  if (method.token_scheme !== undefined && method.token_scheme !== "Sentry-Bearer") problems.push(`Connection service ${id}: mcp.token_scheme can only be Sentry-Bearer`);
  if (method.endpoint_pattern !== undefined) {
    const pattern = method.endpoint_pattern;
    if (!isRecord(pattern) || Object.keys(pattern).some(key => key !== "source" && key !== "flags") || typeof pattern.source !== "string" ||
      pattern.source.length > MAX_ENDPOINT_PATTERN_CHARS || !pattern.source.startsWith("^") || !pattern.source.endsWith("$") || typeof pattern.flags !== "string" || !["u", "iu"].includes(pattern.flags)) {
      problems.push(`Connection service ${id}: mcp.endpoint_pattern must be { source, flags: u or iu } for the whole address`);
    } else {
      const unsafe = regexPatternSafetyProblem(pattern.source, { maxLength: MAX_ENDPOINT_PATTERN_CHARS });
      if (unsafe) problems.push(`Connection service ${id}: mcp.endpoint_pattern ${unsafe}`);
      else {
        try { new RegExp(pattern.source, pattern.flags); } catch { problems.push(`Connection service ${id}: mcp.endpoint_pattern cannot be compiled`); }
      }
    }
  }
  return problems;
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

function integrationProblems(value: unknown, serviceIds: ReadonlyMap<string, ReadonlySet<string>>, origins: readonly string[], sends: readonly string[], seen: Set<string>, word: WordCheck): string[] {
  if (!isRecord(value) || typeof value.integration_id !== "string" || !INTEGRATION_ID.test(value.integration_id)) {
    return ["An integration's integration_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens, at most 64 characters"];
  }
  const id = value.integration_id;
  if (seen.has(id)) return [`Integration is repeated: ${id}`];
  seen.add(id);
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !INTEGRATION_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Integration ${id} does not accept these fields: ${unknown.join(", ")}`);
  if (typeof value.kind !== "string" || !(INTEGRATION_KINDS as readonly string[]).includes(value.kind)) {
    problems.push(`Integration ${id}: kind must be one of ${INTEGRATION_KINDS.join(", ")}`);
  }
  if (value.kind === "site_reader") {
    if (value.service_id !== undefined || !Array.isArray(value.hosts) || !value.hosts.length || value.hosts.some(host => {
      if (typeof host !== "string") return true;
      const name = host.startsWith("*.") ? host.slice(2) : host;
      return !HOST_NAME.test(name) || IP_LITERAL.test(name) || isLocalOnlyHostname(name) || URL.parse("https://" + name)?.hostname !== name;
    })) problems.push(`Website reading integration ${id} only takes public domain names or *.domain names, not service_id`);
  } else if (typeof value.service_id !== "string" || !SERVICE_ID.test(value.service_id)) {
    problems.push(`Integration ${id}: service_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens, at most 64 characters`);
  } else if (value.kind === "document_import" && !serviceIds.has(value.service_id)) {
    problems.push(`Document import integration ${id}: service_id must be a service declared in this Manifest's connection_services`);
  }
  if (value.kind !== "site_reader" && value.hosts !== undefined) problems.push(`Integration ${id}: only website reading takes hosts`);
  if (value.kind === "recent_mail" && (typeof value.service_id !== "string" || !serviceIds.has(value.service_id))) {
    problems.push(`Recent mail integration ${id} must use a service declared by this plugin`);
  }
  const documentSource = value.document_source;
  if (value.kind === "document_import") {
    if (typeof documentSource !== "string" || !DOCUMENT_SOURCE.test(documentSource)) problems.push(`Document import integration ${id} needs document_source`);
    if (value.title !== undefined && !word(value.title)) problems.push(`Document import integration ${id}: title must be literal text, a shared key or a key of this plugin without arguments`);
    problems.push(...connectionMethodProblems(id, value.connection_methods, typeof value.service_id === "string" ? serviceIds.get(value.service_id) : undefined));
  } else {
    if (documentSource !== undefined) problems.push(`Integration ${id}: only document import takes document_source`);
    if (value.connection_methods !== undefined) problems.push(`Integration ${id}: only document import takes connection_methods`);
    if (value.title !== undefined && (value.kind !== "source" || !word(value.title))) problems.push("Only sources and document imports can have title, and it must be a short line without arguments");
  }
  const limit = value.max_query_characters;
  if (limit !== undefined) {
    if (value.kind !== "web_search") problems.push(`Integration ${id}: only web search takes max_query_characters`);
    else if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0) problems.push(`Integration ${id}: max_query_characters must be a positive integer`);
  }
  if (value.read_methods !== undefined) {
    if (value.kind !== "source" && value.kind !== "web_search") problems.push(`Integration ${id}: only sources and web search take read_methods`);
    else if (!Array.isArray(value.read_methods) || value.read_methods.length === 0
      || value.read_methods.some(method => typeof method !== "string" || !SOURCE_READ_METHODS.has(method))
      || new Set(value.read_methods).size !== value.read_methods.length) {
      problems.push(`Source integration ${id}: read_methods can only be distinct GET, HEAD, POST`);
    }
  }
  if (value.read_posts !== undefined && (value.kind !== "source" || !Array.isArray(value.read_methods) || !value.read_methods.includes("POST")
    || !Array.isArray(value.read_posts) || !value.read_posts.length || !value.read_posts.every(post => validReadPost(post, origins, sends)))) {
    problems.push(`来源集成 ${id} 的 read_posts 每项要有本插件服务的完整地址和写死形状的 body，并在 read_methods 里写 POST`);
  }
  return problems;
}

/** The fixed origins of the integration's service, when this Manifest declares that service. */
function ownOrigins(services: unknown, integration: unknown): readonly string[] {
  const service = Array.isArray(services) && isRecord(integration) ? services.find(entry => isRecord(entry) && entry.service_id === integration.service_id) : undefined;
  return isRecord(service) && Array.isArray(service.origins) ? service.origins : [];
}

/** Where the plugin's actions send by POST through the integration's service. */
function sendPaths(actions: unknown, integration: unknown): readonly string[] {
  if (!Array.isArray(actions) || !isRecord(integration)) return [];
  return actions.flatMap(entry => {
    const account = isRecord(entry) && isRecord(entry.action) ? entry.action.account : undefined;
    const send = isRecord(account) && account.service_id === integration.service_id ? account.send : undefined;
    return isRecord(send) && send.method === "POST" && typeof send.path === "string" ? [send.path] : [];
  });
}

const READ_POST_FORBIDDEN_FIELDS = new Set(["operationName", "extensions", "_method"]);

function normalizedPathSegments(path: string): string[] | null {
  try { return decodeURIComponent(path).replace(/\/+$/u, "").split("/"); }
  catch { return null; }
}

function isGraphqlReadPostBody(schema: JsonSchema): boolean {
  if (!("type" in schema) || schema.type !== "object") return false;
  const query = schema.properties.query;
  if (!query || !("type" in query) || query.type !== "string" || typeof query.const !== "string" || !isGraphqlRead(query.const)) return false;
  if (!Array.isArray(schema.required) || !schema.required.includes("query")) return false;
  return Object.keys(schema.properties).every(key => key === "query" || key === "variables");
}

/** A read by POST: an exact address of the plugin's own service, and a body with nothing left open but the values of named fields. */
function validReadPost(post: unknown, origins: readonly string[], sends: readonly string[]) {
  if (!isRecord(post) || Object.keys(post).sort().join() !== "body,url" || typeof post.url !== "string") return false;
  const url = URL.parse(post.url);
  if (!url || url.href !== post.url || url.search || url.hash || !origins.includes(url.origin) || !fixedPath(url.pathname)) return false;
  try { assertJsonSchema(post.body, () => { throw null; }); } catch { return false; }
  if (!("type" in post.body) || post.body.type !== "object" && post.body.type !== "null" || !closedShape(post.body)) return false;
  if (post.body.type === "object" && Object.keys(post.body.properties).some(key => READ_POST_FORBIDDEN_FIELDS.has(key))) return false;
  // Where the plugin's own actions send, only a closed GraphQL read envelope (`{ query, variables? }`) is a read (S-69).
  const parts = normalizedPathSegments(url.pathname);
  if (!parts) return false;
  return isGraphqlReadPostBody(post.body) || !sends.some(path => {
    const sent = normalizedPathSegments(path.split("?", 1)[0]!);
    if (!sent) return true;
    return sent.length === parts.length && sent.every((part, index) => part.startsWith("{") || part === parts[index]);
  });
}

function closedShape(schema: JsonSchema): boolean {
  if ("anyOf" in schema) return schema.anyOf.every(closedShape);
  if (schema.type === "array") return closedShape(schema.items);
  if (schema.type !== "object") return true;
  if (schema.additionalProperties !== false) return false;
  const query = schema.properties.query;
  if (query !== undefined) {
    // C-08: what a service may run as a document is written here, never by the worker; a GraphQL read envelope cannot mix REST fields.
    if (!("type" in query) || (query.type !== "object" && !isGraphqlReadPostBody(schema))) return false;
  }
  return Object.values(schema.properties).every(closedShape);
}

function connectionMethodProblems(id: string, value: unknown, declared: ReadonlySet<string> | undefined): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`Document import integration ${id} needs connection_methods: which kinds of auth method connections it can read documents with`];
  if (value.some(method => typeof method !== "string" || !METHOD_KINDS.has(method))) return [`Document import integration ${id}: connection_methods can only be oauth, cli, token, mcp`];
  if (new Set(value).size !== value.length) return [`Document import integration ${id}: connection_methods has duplicates`];
  const undeclared = declared ? value.filter(method => !declared.has(method)) : [];
  return undeclared.length ? [`Document import integration ${id}: connection_methods has auth methods the service does not declare: ${undeclared.join(", ")}`] : [];
}

function text(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function validSetup(value: unknown, origins: unknown, word: WordCheck): boolean {
  const only = (item: Record<string, unknown>, ...keys: string[]) => Object.keys(item).every(key => keys.includes(key));
  if (!isRecord(value) || !only(value, "fields", "presets", "target") || !Array.isArray(value.fields) || !value.fields.length || value.fields.length > 8) return false;
  const fields = new Map<string, RegExp | undefined>();
  for (const field of value.fields) {
    if (!isRecord(field) || !only(field, "key", "label", "pattern", "default", "editable") || !word(field.label)
      || typeof field.key !== "string" || !/^[a-z][a-z0-9_]{0,31}$/u.test(field.key) || fields.has(field.key)
      || field.editable !== undefined && typeof field.editable !== "boolean"
      || field.pattern !== undefined && !isSafeOAuthPattern(field.pattern)) return false;
    const pattern = field.pattern ? new RegExp(field.pattern, "u") : undefined;
    if (field.default !== undefined && (typeof field.default !== "string" || !field.default.trim() || pattern && !pattern.test(field.default))) return false;
    fields.set(field.key, pattern);
  }
  const declared = (address: string) => {
    const url = URL.parse(address);
    return url !== null && !url.username && !url.password && !url.port && !url.hash && Array.isArray(origins) && origins.includes(url.origin);
  };
  const target = value.target;
  if (!isRecord(target)) return false;
  if (target.transport === "git") {
    return only(target, "transport", "origin", "repository_field") && typeof target.origin === "string" && declared(target.origin)
      && typeof target.repository_field === "string" && fields.has(target.repository_field) && value.presets === undefined;
  }
  if (target.transport !== "https") return false;
  if (typeof target.url_field === "string") {
    if (!only(target, "transport", "url_field", "reads_feeds") || !fields.has(target.url_field)) return false;
    // A feed's address is all its consumer knows: with another field to fill in, the source could not be added from it.
    if (target.reads_feeds !== undefined && (target.reads_feeds !== true || fields.size !== 1)) return false;
  } else {
    if (!only(target, "transport", "url_template") || typeof target.url_template !== "string" || !declared(target.url_template)) return false;
    const template = target.url_template.replace(/([/=])\{([a-z0-9_]+)\}(?=[/?&]|$)/gu, (all, prefix, key) => fields.has(key) ? prefix + "x" : all);
    if (/[{}]/u.test(template)) return false;
  }
  if (value.presets === undefined) return true;
  const ids = new Set<string>();
  if (!Array.isArray(value.presets)) return false;
  for (const item of value.presets) {
    if (!isRecord(item) || !only(item, "id", "label", "values", "group", "limitations") || typeof item.id !== "string"
      || !/^[a-zA-Z0-9_.-]{1,100}$/u.test(item.id) || ids.has(item.id) || !word(item.label)
      || item.group !== undefined && !word(item.group) || item.limitations !== undefined && (!Array.isArray(item.limitations) || !item.limitations.every(v => word(v)))
      || !isRecord(item.values) || Object.keys(item.values).length !== fields.size) return false;
    ids.add(item.id);
    for (const [key, pattern] of fields) {
      const entry = item.values[key];
      if (typeof entry !== "string" || !entry.trim() || entry.length > 2048 || pattern && !pattern.test(entry) || key === target.url_field && !declared(entry)) return false;
    }
  }
  return true;
}
