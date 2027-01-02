import { isSubjectReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { isGraphqlRead } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { isForbiddenDeclaredEnvKey, isStartupCodeVariable } from "@molis-ai/molis-work-contracts/platform/local-process";
import { isSafeOAuthPattern, regexPatternSafetyProblem } from "./oauth-pattern.js";
import { OBJECT_STATE_WORD } from "@molis-ai/molis-work-contracts/services/scheduler";
import { assertJsonSchema } from "./json-schema.js";
import { isNonBlankText as text, isPositiveSafeInteger, isRecord } from "./json-value.js";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { isLocalOnlyHostname, isLoopbackHttpUrl, urlCarriesCredentials } from "@molis-ai/molis-work-contracts/platform/loopback";
import { INTEGRATION_KINDS, type ConnectorRequestService } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { oauthMethodProblems } from "./oauth-declarations.js";
import { PLUGIN_ICON_NAMES } from "./ui/html.js";
import { draftTextOwner, tryOwnedTextRef } from "./ui/text-lookup.js";
import {
  fixedPath,
  HOST_NAME,
  IP_LITERAL,
  METHOD_KINDS,
  originProblems,
  SERVICE_ID,
  serviceProblems,
  SOURCE_READ_METHODS,
  type WordCheck,
} from "./connection-service-declarations.js";

export { validServiceAction } from "./connection-service-declarations.js";

// The shape of a Manifest's `connection_services` and `integrations` (PG-046): the services a plugin works with, the cards shown for
// them, and what it does with each. Only the shape and the references between the two lists are checked here; whether an id is taken
// by another plugin is for the Home's registry when the plugin is enabled. `parsePluginManifest` is the one caller.

const INTEGRATION_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const DOCUMENT_SOURCE = /^[a-z][a-z0-9-]{0,63}$/u;
const INTEGRATION_FIELDS = new Set(["integration_id", "kind", "service_id", "document_source", "title", "connection_methods", "read_methods", "read_posts", "max_query_characters", "setup", "presentation", "hosts", "messages", "only_messages"]);
const TOKEN_FIELDS = new Set(["kind", "label", "placeholder"]);
const HINT_KEYS = new Set(["git_hosts", "files", "dependencies"]);
const HINT_FILE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*\/?$/u;
const HINT_DEPENDENCY = /^(?:@[a-z0-9][a-z0-9._-]*\/(?:\*|[a-z0-9][a-z0-9._-]*)|[a-z0-9][a-z0-9._-]*)$/u;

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
    else for (const service of services) problems.push(...serviceProblems(service, serviceIds, word, methodProblems, projectHintProblems));
  }
  if (integrations !== undefined) {
    if (!Array.isArray(integrations) || integrations.length === 0) problems.push("integrations must be an array with at least one entry");
    else {
      const seen = new Set<string>(), told = new Set<unknown>();
      for (const integration of integrations) {
        problems.push(...integrationProblems(integration, serviceIds, ownOrigins(services, integration), sendPaths(manifest.actions, integration), seen, word));
        if (!isRecord(integration)) continue;
        // What is waited for is read with the same account by the plugin's own reader of that kind, or nobody could tell whether it is the one.
        const unread = Array.isArray(integration.messages) ? integration.messages.filter(message => isRecord(message) && !(Array.isArray(manifest.actions) && manifest.actions.some(({ action }) =>
          action?.account?.service_id === integration.service_id && isSubjectReader(action) && action.subject_kinds.includes(String(message.kind))))) : [];
        for (const message of Array.isArray(integration.messages) ? integration.messages : []) {
          const kind = isRecord(message) ? message.kind : undefined;
          if (told.has(kind)) problems.push(`Two integrations tell of ${String(kind)}`);
          told.add(kind);
        }
        if (unread.length) problems.push(`Integration ${integration.integration_id}: no subject reader with the service's account reads ${unread.map(({ kind }) => String(kind)).join(", ")}`);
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
  if (!endpoint || endpoint.protocol !== "https:" || urlCarriesCredentials(endpoint) || endpoint.hash) {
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
    else if (!isPositiveSafeInteger(limit)) problems.push(`Integration ${id}: max_query_characters must be a positive integer`);
  }
  if (value.read_methods !== undefined) {
    if (value.kind !== "source" && value.kind !== "web_search") problems.push(`Integration ${id}: only sources and web search take read_methods`);
    else if (!Array.isArray(value.read_methods) || value.read_methods.length === 0
      || value.read_methods.some(method => typeof method !== "string" || !SOURCE_READ_METHODS.has(method))
      || new Set(value.read_methods).size !== value.read_methods.length) {
      problems.push(`Source integration ${id}: read_methods can only be distinct GET, HEAD, POST`);
    }
  }
  if (value.messages !== undefined && !(value.kind === "source" && value.setup === undefined && typeof value.service_id === "string" && serviceIds.has(value.service_id) && validMessages(value.messages))) {
    problems.push(`Source integration ${id}: messages takes distinct kinds with target, states and scopes, on an account service this plugin declares`);
  }
  if (value.only_messages !== undefined && (value.only_messages !== true || value.messages === undefined)) problems.push(`Source integration ${id}: only_messages needs messages`);
  if (value.read_posts !== undefined && (value.kind !== "source" || !Array.isArray(value.read_methods) || !value.read_methods.includes("POST")
    || !Array.isArray(value.read_posts) || !value.read_posts.length || !value.read_posts.every(post => validReadPost(post, origins, sends)))) {
    problems.push(`Source integration ${id}: each read_posts entry must declare a full URL on this plugin's service with a fixed-shape body, and read_methods must include POST`);
  }
  return problems;
}

const MESSAGE_KIND = /^[a-z][a-z0-9_]{0,63}$/u, MESSAGE_FIELDS = new Set(["kind", "target", "settings", "states", "state_words", "icon", "scopes", "private_scopes"]), scopeName = (scope: string) => scope.length <= 200 && !/\s/u.test(scope);
function validMessages(value: unknown): boolean {
  const words = (list: unknown, one: (word: string) => boolean) => list === undefined || Array.isArray(list) && list.length > 0 && list.every(word => typeof word === "string" && one(word)) && new Set(list).size === list.length;
  return Array.isArray(value) && value.length > 0 && value.every(entry => isRecord(entry) && Object.keys(entry).every(key => MESSAGE_FIELDS.has(key)) && typeof entry.kind === "string" && MESSAGE_KIND.test(entry.kind)
    && (entry.target === undefined || entry.target === true) && (entry.settings === undefined || entry.target === undefined && isRecord(entry.settings) && Object.entries(entry.settings).every(([name, setting]) => name.length <= 200 && typeof setting === "string" && setting.length <= 200)) && words(entry.states, word => OBJECT_STATE_WORD.test(word)) && (entry.state_words === undefined || isRecord(entry.state_words) && Object.entries(entry.state_words).every(([state, word]) => Array.isArray(entry.states) && entry.states.includes(state) && (typeof word === "string" ? word.trim() !== "" : isRecord(word) && typeof word.key === "string"))) && (entry.icon === undefined || (PLUGIN_ICON_NAMES as readonly unknown[]).includes(entry.icon)) && words(entry.scopes, scopeName) && words(entry.private_scopes, scopeName))
    && new Set(value.map(entry => (entry as { kind: string }).kind)).size === value.length;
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
