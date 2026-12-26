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
    problems.push("source_presentations 必须是不为空且不重复的集成名字列表");
  }
  /** Each declared service with the kinds of the ways it declares to connect. */
  const serviceIds = new Map<string, ReadonlySet<string>>();
  if (services !== undefined) {
    if (!Array.isArray(services) || services.length === 0) problems.push("connection_services 必须是至少一项的数组");
    else for (const service of services) problems.push(...serviceProblems(service, serviceIds, word));
  }
  if (integrations !== undefined) {
    if (!Array.isArray(integrations) || integrations.length === 0) problems.push("integrations 必须是至少一项的数组");
    else {
      const seen = new Set<string>();
      for (const integration of integrations) {
        problems.push(...integrationProblems(integration, serviceIds, ownOrigins(services, integration), sendPaths(manifest.actions, integration), seen, word));
        if (!isRecord(integration)) continue;
        const permission = integration.kind === "site_reader" ? "materials:fetch" : integration.kind === "recent_mail" ? "connections:use" : undefined;
        if (permission && (!Array.isArray(manifest.permissions) || !manifest.permissions.some(item => item?.permission === permission))) {
          problems.push(`集成 ${integration.integration_id} 须声明 ${permission}`);
        }
        if (integration.presentation !== undefined && (integration.kind !== "source" || !Array.isArray(presentations) || !presentations.includes(integration.presentation))) {
          problems.push("来源的 presentation 必须在 source_presentations 声明");
        }
        const service = Array.isArray(services) && services.find(item => item?.service_id === integration.service_id);
        if (integration.setup !== undefined) {
          if (integration.kind !== "source" || integration.read_methods !== undefined || service?.auth_kind !== "none" || service.auth?.methods?.length !== 0
            || !validSetup(integration.setup, service.origins ?? [], word)) problems.push("setup 必须声明无账号来源的字段、预设和请求地址");
          const permission = isRecord(integration.setup) && isRecord(integration.setup.target) && integration.setup.target.transport === "git" ? "sources:read_repository" : "sources:pull_public_feed";
          if (!Array.isArray(manifest.permissions) || !manifest.permissions.some(item => item?.permission === permission)) problems.push("来源须声明 " + permission);
        } else if (integration.kind === "source" && service?.auth_kind === "none" && service.auth?.methods?.length === 0
          && (service.origins !== undefined || service.tenant !== undefined || integration.read_methods !== undefined)) {
          problems.push("由宿主代发请求的无账号来源必须声明 setup");
        }
      }
    }
  }
  return problems;
}

type WordCheck = (input: unknown, optionalEmpty?: boolean) => boolean;

function serviceProblems(value: unknown, seen: Map<string, ReadonlySet<string>>, word: WordCheck): string[] {
  if (!isRecord(value) || typeof value.service_id !== "string" || !SERVICE_ID.test(value.service_id)) {
    return ["连接服务的 service_id 必须是小写字母开头、只含小写字母、数字和连字符、至多 64 个字符的名字"];
  }
  const id = value.service_id;
  if (seen.has(id)) return [`连接服务重复：${id}`];
  seen.set(id, new Set(isRecord(value.auth) && Array.isArray(value.auth.methods)
    ? value.auth.methods.flatMap(method => isRecord(method) && typeof method.kind === "string" ? [method.kind] : []) : []));
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !SERVICE_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`连接服务 ${id} 不认这些字段：${unknown.join("、")}`);
  if (value.additional_scopes !== undefined || value.scope_upgrade !== undefined) {
    if (!Array.isArray(value.additional_scopes) || !value.additional_scopes.length ||
      value.additional_scopes.some(scope => typeof scope !== "string" || !/^[^,\s]+$/u.test(scope)) ||
      (value.scope_upgrade !== "incremental" && value.scope_upgrade !== "reconnect")) problems.push(`Invalid scope upgrade for ${id}`);
  }
  if (value.mark !== undefined) {
    if (!isRecord(value.mark)) problems.push(`连接服务 ${id} 的 mark 必须是包内图标 { svg_path }`);
    else problems.push(...uiIconDeclarationProblems(value.mark, `连接服务 ${id} 的 mark`));
  }
  if (!word(value.title)) problems.push(`连接服务 ${id} 的 title 要写原文、通用键或本插件的无参键`);
  if (!word(value.summary)) problems.push(`连接服务 ${id} 的 summary 要写原文、通用键或本插件的无参键`);
  if (typeof value.group_id !== "string" || !GROUPS.has(value.group_id)) problems.push(`连接服务 ${id} 的 group_id 不是目录里的分组`);
  if (typeof value.auth_kind !== "string" || !AUTH_KINDS.has(value.auth_kind)) problems.push(`连接服务 ${id} 的 auth_kind 不合法`);
  if (value.origins !== undefined) problems.push(...originProblems(id, value.origins, "origins"));
  if (value.account_origins !== undefined) problems.push(...originProblems(id, value.account_origins, "account_origins"));
  if (value.tenant !== undefined) problems.push(...tenantProblems(id, value.tenant, value.origins));
  if (value.request_credential !== undefined) problems.push(...requestCredentialProblems(id, value.request_credential));
  if (value.parameter_headers !== undefined && (!Array.isArray(value.parameter_headers) ||
    !value.parameter_headers.every(actionHeader(value.request_credential))))
    problems.push("Invalid parameter headers for " + id);
  if (value.refresh !== undefined && value.refresh !== "host" && value.refresh !== "none") {
    problems.push(`连接服务 ${id} 的 refresh 只能是 host 或 none`);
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
    })) problems.push(`连接服务 ${id} 的 guides 要为每种方式声明一次说明和 HTTPS 链接`);
  }
  if (value.auth_help !== undefined && !word(value.auth_help)) problems.push(`连接服务 ${id} 的 auth_help 必须是非空文字`);
  problems.push(...capabilityProblems(id, value.capabilities, word));
  if (value.outbound_note !== undefined && !word(value.outbound_note)) problems.push(`连接服务 ${id} 的 outbound_note 必须是非空文字`);
  if (value.setup_links !== undefined) problems.push(...linkProblems(id, value.setup_links, word));
  if (value.categories !== undefined) problems.push(...categoryProblems(id, value.categories));
  if (value.category !== undefined && !(CONNECTION_SERVICE_CATEGORIES as readonly unknown[]).includes(value.category)) {
    problems.push(`连接服务 ${id} 的 category 只能是 ${CONNECTION_SERVICE_CATEGORIES.join("、")}`);
  }
  if (value.ui_kind !== undefined && (typeof value.ui_kind !== "string" || !SERVICE_ID.test(value.ui_kind))) {
    problems.push(`连接服务 ${id} 的 ui_kind 要符合 service_id 的命名格式`);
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
  if (!isRecord(value) || Object.keys(value).length === 0) return [`连接服务 ${id} 的 card 必须是至少一项的对象`];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !CARD_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`连接服务 ${id} 的 card 不认这些字段：${unknown.join("、")}`);
  for (const field of ["purpose", "provider", "client_note"] as const) {
    if (value[field] !== undefined && !word(value[field])) problems.push(`连接服务 ${id} 的 card.${field} 要写原文、通用键或本插件的无参键`);
  }
  const does = value.does;
  if (does !== undefined && (!isRecord(does) || Object.keys(does).length === 0 || Object.entries(does).some(([field, said]) => !DOES_FIELDS.has(field) || !word(said)))) {
    problems.push(`连接服务 ${id} 的 card.does 只收 things、writes、watches，每项写原文、通用键或本插件的无参键`);
  }
  const methods = isRecord(auth) && Array.isArray(auth.methods) ? auth.methods.flatMap(method => isRecord(method) ? [method.kind] : []) : [];
  const preferred = value.preferred_method;
  if (preferred !== undefined && (preferred !== "cli" && preferred !== "mcp" && preferred !== "token" || !methods.includes(preferred))) {
    problems.push(`连接服务 ${id} 的 card.preferred_method 必须是 cli，或本服务声明过的 mcp、token`);
  }
  if (value.own_app !== undefined && value.own_app !== true) problems.push(`连接服务 ${id} 的 card.own_app 只可写 true`);
  if (value.credential !== undefined) {
    const credential = value.credential;
    if (!methods.includes("token")) problems.push(`连接服务 ${id} 没有 token 接入方式，不能写 card.credential`);
    if (!isRecord(credential) || Object.keys(credential).some(key => key !== "separator" && key !== "fields" && key !== "exchange") || credential.separator !== ":" && credential.separator !== "|"
      || !Array.isArray(credential.fields) || credential.fields.length < 2 || credential.fields.length > 4) problems.push(`连接服务 ${id} 的 card.credential 必须是 { separator: ":" 或 "|", fields: 2 到 4 项 }`);
    else if (credential.fields.some(field => !isRecord(field) || Object.keys(field).some(key => !CREDENTIAL_FIELDS.has(key)) || !word(field.label)
      || !validRole(field.role) || typeof field.type !== "string" || !CREDENTIAL_TYPES.has(field.type) || field.placeholder !== undefined && !text(field.placeholder))) {
      problems.push(`连接服务 ${id} 的 card.credential 每项要有 label 和 type（text、email、url、password），placeholder 是非空原文`);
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
    || new Set(value).size !== value.length) return [`连接服务 ${id} 的 categories 必须是至少一个、不重复的小写类别（如 project-tracker）`];
  return [];
}

/** Hints are matched as written: a public host name, a relative path inside the project, a package name. */
function projectHintProblems(id: string, value: unknown): string[] {
  if (!isRecord(value) || Object.keys(value).length === 0 || Object.keys(value).some(key => !HINT_KEYS.has(key))) return [`连接服务 ${id} 的 project_hints 只能写 git_hosts、files、dependencies`];
  const problems: string[] = [];
  const list = (key: string, valid: (entry: string) => boolean, what: string) => {
    const entries = value[key];
    if (entries === undefined) return;
    if (!Array.isArray(entries) || entries.length === 0 || entries.some(entry => typeof entry !== "string" || !valid(entry))
      || new Set(entries).size !== entries.length) problems.push(`连接服务 ${id} 的 project_hints.${key} 必须是至少一个、不重复的${what}`);
  };
  list("git_hosts", host => HOST_NAME.test(host) && !isLocalOnlyHostname(host), "公开主机名");
  list("files", file => file.length <= 128 && HINT_FILE.test(file), "项目里的相对路径");
  list("dependencies", name => name.length <= 128 && HINT_DEPENDENCY.test(name), "包名");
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
  if (!Array.isArray(value) || value.length === 0) return [`连接服务 ${id} 的 ${field} 至少要有一个来源`];
  const problems: string[] = [];
  for (const origin of value) {
    let url: URL | undefined;
    try { url = typeof origin === "string" ? new URL(origin) : undefined; } catch { url = undefined; }
    const host = url?.hostname ?? "";
    if (!url || url.protocol !== "https:" || url.origin !== origin) problems.push(`连接服务 ${id} 的来源 ${String(origin)} 必须正好是 https://主机[:端口]`);
    else if (IP_LITERAL.test(host) || isLocalOnlyHostname(host) || !HOST_NAME.test(host)) problems.push(`连接服务 ${id} 的来源 ${origin} 必须是公开的域名，不能是地址、本机或局域网名字`);
  }
  if (new Set(value).size !== value.length) problems.push(`连接服务 ${id} 的 ${field} 有重复`);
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
  if (!isRecord(value)) return [`连接服务 ${id} 的 tenant 必须是对象`];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(key => key !== "domain" && key !== "site_keys" && key !== "gateway");
  if (unknown.length > 0) problems.push(`连接服务 ${id} 的 tenant 不认这些字段：${unknown.join("、")}`);
  if (typeof value.domain !== "string" || IP_LITERAL.test(value.domain) || isLocalOnlyHostname(value.domain)
    || !HOST_NAME.test(value.domain)) {
    problems.push(`连接服务 ${id} 的 tenant.domain 必须是公开的域名`);
  }
  if (!Array.isArray(value.site_keys) || value.site_keys.length === 0 || !value.site_keys.every(text)) {
    problems.push(`连接服务 ${id} 的 tenant.site_keys 必须是非空文字数组`);
  }
  if (Array.isArray(origins) && origins.length > 0) {
    problems.push(`连接服务 ${id} 的 tenant 服务不能同时声明固定 origins`);
  }
  if (value.gateway !== undefined) {
    const gateway = value.gateway;
    if (!isRecord(gateway) || Object.keys(gateway).some(key => key !== "origin" && key !== "path")) {
      problems.push(`连接服务 ${id} 的 tenant.gateway 只能包含 origin 和 path`);
    } else {
      problems.push(...originProblems(id, [gateway.origin], "tenant.gateway.origin"));
      if (!isValidGatewayPath(gateway.path)) {
        problems.push(`连接服务 ${id} 的 tenant.gateway.path 必须是干净的 / 路径模板并包含 {service} 与 {cloud_id}`);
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
  if (!isRecord(value) || Object.keys(value).length === 0) return [`连接服务 ${id} 的 request_credential 必须是至少一项的对象`];
  const problems: string[] = [];
  for (const [key, scheme] of Object.entries(value)) {
    if (key !== "token" && key !== "oauth") {
      problems.push(`连接服务 ${id} 的 request_credential 不认字段 ${key}`);
      continue;
    }
    if (!isValidCredentialScheme(scheme)) {
      problems.push(`连接服务 ${id} 的 request_credential.${key} 不合法`);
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
    return [`连接服务 ${id} 的 auth 必须是 { methods: [...] }`];
  }
  const problems: string[] = [];
  const kinds = new Set<string>();
  for (const method of auth.methods) {
    if (!isRecord(method) || typeof method.kind !== "string" || !METHOD_KINDS.has(method.kind)) {
      problems.push(`连接服务 ${id} 的接入方式 kind 必须是 oauth、cli、token、mcp 之一`);
      continue;
    }
    // An `oauth` method is one per grant (the web flow and the device grant side by side); every other kind is once.
    const slot = method.kind === "oauth" ? `oauth:${method.grant === "device" ? "device" : "authorization_code"}` : method.kind;
    if (kinds.has(slot)) { problems.push(`连接服务 ${id} 的接入方式重复：${slot === "oauth:device" ? "oauth（device）" : method.kind}`); continue; }
    kinds.add(slot);
    if (method.kind === "cli") { problems.push(...cliProblems(id, method, word)); continue; }
    if (method.kind === "oauth") { problems.push(...oauthMethodProblems(id, method, word, declared)); continue; }
    if (method.kind === "mcp" && Object.keys(method).length > 1) { problems.push(...mcpMethodProblems(id, method)); continue; }
    if (method.kind !== "token") {
      if (Object.keys(method).length !== 1) problems.push(`连接服务 ${id} 的 ${method.kind} 接入方式现在只写 kind，数据仍在平台的表里`);
      continue;
    }
    const unknown = Object.keys(method).filter(field => !TOKEN_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`连接服务 ${id} 的 token 接入方式不认这些字段：${unknown.join("、")}`);
    if (!word(method.label)) problems.push(`连接服务 ${id} 的 token 接入方式要写 label`);
    if (method.placeholder !== undefined && !word(method.placeholder, true)) problems.push(`连接服务 ${id} 的 token.placeholder 必须是文字`);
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
    return [`连接服务 ${id} 的 stdio 只写 kind、endpoint（HTTPS 源站加 /）和 stdio`];
  }
  if (!isRecord(stdio) || Object.keys(stdio).some(key => !["package", "entry", "args", "environment"].includes(key))
    || typeof stdio.package !== "string" || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(stdio.package)
    || typeof stdio.entry !== "string" || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/u.test(stdio.entry)
    || !Array.isArray(stdio.args) || stdio.args.some(arg => typeof arg !== "string" || arg.includes("\0"))
    || !isRecord(stdio.environment) || Object.entries(stdio.environment).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || !mcpEnvironmentValue(value))) {
    return [`连接服务 ${id} 的 stdio 需要包名、包内入口、参数数组和有效的环境变量模板`];
  }
  const problems: string[] = [];
  for (const [key, value] of Object.entries(stdio.environment)) {
    if (isStartupCodeVariable(key)) {
      problems.push(`连接服务 ${id} 的 stdio.environment 不能设置启动注入环境变量 ${key}`);
    } else if (isForbiddenDeclaredEnvKey(key)) {
      problems.push(`连接服务 ${id} 的 stdio.environment 不能覆盖代理、TLS/证书、Shell 或 Host 环境变量 ${key}`);
    } else if (key.toUpperCase() === "PATH" && !isSafeStdioPathValue(value)) {
      problems.push(`连接服务 ${id} 的 stdio.environment 不能将 PATH 设为相对路径或模板值`);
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
      problems.push(`连接服务 ${id} 的 mcp.loopback 必须是无凭据、查询或片段的固定本机 HTTP 地址`);
    }
    if (Object.keys(method).length === 2) return problems;
  }
  const fields = new Set(["kind", "endpoint", "auth", "registration", "endpoint_pattern", "token_scheme", "oauth_origins", "loopback"]);
  const unknown = Object.keys(method).filter(field => !fields.has(field));
  if (unknown.length) problems.push(`连接服务 ${id} 的 mcp 接入方式不认这些字段：${unknown.join("、")}`);
  let endpoint: URL | undefined;
  try { endpoint = typeof method.endpoint === "string" && method.endpoint.length <= 4096 ? new URL(method.endpoint) : undefined; } catch { endpoint = undefined; }
  // 词表：守 C-02；命中只拒绝凭据型查询参数，从不放行。
  if (!endpoint || endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash ||
    [...endpoint.searchParams.keys()].some(key => /^(auth|authorization|password|secret|token|access_token|refresh_token|api[_-]?key)$/iu.test(key))) {
    problems.push(`连接服务 ${id} 的 mcp.endpoint 必须是无凭据的 HTTPS 地址`);
  }
  if (typeof method.auth !== "string" || !["oauth", "bearer", "either", "none"].includes(method.auth)) problems.push(`连接服务 ${id} 的 mcp.auth 必须是 oauth、bearer、either 或 none`);
  if (method.oauth_origins !== undefined && (!Array.isArray(method.oauth_origins) || method.oauth_origins.some(value => {
    const origin = typeof value === "string" ? URL.parse(value) : null;
    return !origin || origin.protocol !== "https:" || origin.origin !== value;
  }))) problems.push(`连接服务 ${id} 的 mcp.oauth_origins 必须是 HTTPS 源站列表（无路径及凭据）`);
  if (method.registration !== undefined && method.registration !== "manual") problems.push(`连接服务 ${id} 的 mcp.registration 只可写 manual；省略表示 dynamic`);
  if (method.token_scheme !== undefined && method.token_scheme !== "Sentry-Bearer") problems.push(`连接服务 ${id} 的 mcp.token_scheme 只可写 Sentry-Bearer`);
  if (method.endpoint_pattern !== undefined) {
    const pattern = method.endpoint_pattern;
    if (!isRecord(pattern) || Object.keys(pattern).some(key => key !== "source" && key !== "flags") || typeof pattern.source !== "string" ||
      pattern.source.length > MAX_ENDPOINT_PATTERN_CHARS || !pattern.source.startsWith("^") || !pattern.source.endsWith("$") || typeof pattern.flags !== "string" || !["u", "iu"].includes(pattern.flags)) {
      problems.push(`连接服务 ${id} 的 mcp.endpoint_pattern 必须是完整地址的 { source, flags: u 或 iu }`);
    } else {
      const unsafe = regexPatternSafetyProblem(pattern.source, { maxLength: MAX_ENDPOINT_PATTERN_CHARS });
      if (unsafe) problems.push(`连接服务 ${id} 的 mcp.endpoint_pattern ${unsafe}`);
      else {
        try { new RegExp(pattern.source, pattern.flags); } catch { problems.push(`连接服务 ${id} 的 mcp.endpoint_pattern 无法编译`); }
      }
    }
  }
  return problems;
}

function capabilityProblems(id: string, value: unknown, word: WordCheck): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`连接服务 ${id} 要写 capabilities`];
  const bad = value.some(entry => !isRecord(entry) || !word(entry.label) || typeof entry.fulfillment !== "string" || !FULFILLMENTS.has(entry.fulfillment));
  return bad ? [`连接服务 ${id} 的 capabilities 每项要有 label 和 fulfillment（live 或 unfulfilled）`] : [];
}

function linkProblems(id: string, value: unknown, word: WordCheck): string[] {
  if (!Array.isArray(value)) return [`连接服务 ${id} 的 setup_links 必须是数组`];
  const bad = value.some(link => {
    if (!isRecord(link) || !word(link.label) || typeof link.url !== "string") return true;
    const parsed = URL.parse(link.url);
    return !parsed || parsed.protocol !== "https:" || Boolean(parsed.username || parsed.password);
  });
  return bad ? [`连接服务 ${id} 的 setup_links 每项要有 label 和 https 地址`] : [];
}

function integrationProblems(value: unknown, serviceIds: ReadonlyMap<string, ReadonlySet<string>>, origins: readonly string[], sends: readonly string[], seen: Set<string>, word: WordCheck): string[] {
  if (!isRecord(value) || typeof value.integration_id !== "string" || !INTEGRATION_ID.test(value.integration_id)) {
    return ["集成的 integration_id 必须是小写字母开头、只含小写字母、数字和连字符、至多 64 个字符的名字"];
  }
  const id = value.integration_id;
  if (seen.has(id)) return [`集成重复：${id}`];
  seen.add(id);
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !INTEGRATION_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`集成 ${id} 不认这些字段：${unknown.join("、")}`);
  if (typeof value.kind !== "string" || !(INTEGRATION_KINDS as readonly string[]).includes(value.kind)) {
    problems.push(`集成 ${id} 的 kind 必须是 ${INTEGRATION_KINDS.join("、")} 之一`);
  }
  if (value.kind === "site_reader") {
    if (value.service_id !== undefined || !Array.isArray(value.hosts) || !value.hosts.length || value.hosts.some(host => {
      if (typeof host !== "string") return true;
      const name = host.startsWith("*.") ? host.slice(2) : host;
      return !HOST_NAME.test(name) || IP_LITERAL.test(name) || isLocalOnlyHostname(name) || URL.parse("https://" + name)?.hostname !== name;
    })) problems.push(`网站读取集成 ${id} 只写公开域名或 *.域名，不写 service_id`);
  } else if (typeof value.service_id !== "string" || !SERVICE_ID.test(value.service_id)) {
    problems.push(`集成 ${id} 的 service_id 必须是小写字母开头、只含小写字母、数字和连字符、至多 64 个字符的名字`);
  } else if (value.kind === "document_import" && !serviceIds.has(value.service_id)) {
    problems.push(`文档导入集成 ${id} 的 service_id 必须是本 Manifest 的 connection_services 里声明的服务`);
  }
  if (value.kind !== "site_reader" && value.hosts !== undefined) problems.push(`集成 ${id} 只有网站读取才写 hosts`);
  if (value.kind === "recent_mail" && (typeof value.service_id !== "string" || !serviceIds.has(value.service_id))) {
    problems.push(`最近邮件集成 ${id} 必须使用本插件声明的服务`);
  }
  const documentSource = value.document_source;
  if (value.kind === "document_import") {
    if (typeof documentSource !== "string" || !DOCUMENT_SOURCE.test(documentSource)) problems.push(`文档导入集成 ${id} 要写 document_source`);
    if (value.title !== undefined && !word(value.title)) problems.push(`文档导入集成 ${id} 的 title 要写原文、通用键或本插件的无参键`);
    problems.push(...connectionMethodProblems(id, value.connection_methods, typeof value.service_id === "string" ? serviceIds.get(value.service_id) : undefined));
  } else {
    if (documentSource !== undefined) problems.push(`集成 ${id} 只有文档导入才写 document_source`);
    if (value.connection_methods !== undefined) problems.push(`集成 ${id} 只有文档导入才写 connection_methods`);
    if (value.title !== undefined && (value.kind !== "source" || !word(value.title))) problems.push("只有来源与文档导入可写 title，须为无参短句");
  }
  const limit = value.max_query_characters;
  if (limit !== undefined) {
    if (value.kind !== "web_search") problems.push(`集成 ${id} 只有网页搜索才写 max_query_characters`);
    else if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit <= 0) problems.push(`集成 ${id} 的 max_query_characters 必须是正整数`);
  }
  if (value.read_methods !== undefined) {
    if (value.kind !== "source" && value.kind !== "web_search") problems.push(`集成 ${id} 只有来源和网页搜索才写 read_methods`);
    else if (!Array.isArray(value.read_methods) || value.read_methods.length === 0
      || value.read_methods.some(method => typeof method !== "string" || !SOURCE_READ_METHODS.has(method))
      || new Set(value.read_methods).size !== value.read_methods.length) {
      problems.push(`来源集成 ${id} 的 read_methods 只能是不重复的 GET、HEAD、POST`);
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

/** A read by POST: an exact address of the plugin's own service, and a body with nothing left open but the values of named fields. */
function validReadPost(post: unknown, origins: readonly string[], sends: readonly string[]) {
  if (!isRecord(post) || Object.keys(post).sort().join() !== "body,url" || typeof post.url !== "string") return false;
  const url = URL.parse(post.url);
  if (!url || url.href !== post.url || url.search || url.hash || !origins.includes(url.origin) || !fixedPath(url.pathname)) return false;
  try { assertJsonSchema(post.body, () => { throw null; }); } catch { return false; }
  if (!("type" in post.body) || post.body.type !== "object" && post.body.type !== "null" || !closedShape(post.body)) return false;
  // Where the plugin's own actions send, only a document that reads is a read (S-69).
  const parts = url.pathname.split("/"), query = post.body.type === "object" ? post.body.properties.query : undefined;
  return query && "const" in query && isGraphqlRead(query.const) || !sends.some(path => {
    const sent = path.split("?", 1)[0]!.split("/");
    return sent.length === parts.length && sent.every((part, index) => part.startsWith("{") || part === parts[index]);
  });
}

function closedShape(schema: JsonSchema): boolean {
  if ("anyOf" in schema) return schema.anyOf.every(closedShape);
  if (schema.type === "array") return closedShape(schema.items);
  if (schema.type !== "object") return true;
  return schema.additionalProperties === false && Object.entries(schema.properties).every(([name, field]) =>
    // C-08: what a service may run as a document is written here, never by the worker.
    (name !== "query" || "type" in field && (field.type === "object" || typeof field.const === "string")) && closedShape(field));
}

function connectionMethodProblems(id: string, value: unknown, declared: ReadonlySet<string> | undefined): string[] {
  if (!Array.isArray(value) || value.length === 0) return [`文档导入集成 ${id} 要写 connection_methods：它能用哪几种接入方式的连接读文档`];
  if (value.some(method => typeof method !== "string" || !METHOD_KINDS.has(method))) return [`文档导入集成 ${id} 的 connection_methods 只能是 oauth、cli、token、mcp`];
  if (new Set(value).size !== value.length) return [`文档导入集成 ${id} 的 connection_methods 有重复`];
  const undeclared = declared ? value.filter(method => !declared.has(method)) : [];
  return undeclared.length ? [`文档导入集成 ${id} 的 connection_methods 有服务没声明的接入方式：${undeclared.join("、")}`] : [];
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
