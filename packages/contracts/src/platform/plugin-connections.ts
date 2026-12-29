import { ACTION_RECOVERY_SETTINGS } from "./action-errors-and-client.js";

/** Pick the settings page that owns this service before opening a link or issuing a notice. */
export function connectionSettingsPath(serviceId?: string, projectId?: string | null): string {
  const model = serviceId === "model-api";
  const page = model ? ACTION_RECOVERY_SETTINGS.open_model_settings : ACTION_RECOVERY_SETTINGS.reconnect;
  const query = new URLSearchParams();
  if (serviceId && !model) query.set("connector", serviceId);
  if (projectId) query.set("project", projectId);
  return query.size ? `${page}?${query}` : page;
}

/** The permission an installation holds to send requests through the person's connections (`services.connections`). */
export const PLUGIN_CONNECTIONS_PERMISSION = "connections:use";

/**
 * One place where a plugin may use an account the person chooses: a slot. The person binds a connection of `service_id` to it in
 * settings; until then, and whenever they unbind it, the plugin's requests go out without credentials. `service_id` names a declared
 * connection service whose allowed origins come from its Manifest (C-04): the consuming plugin never names the origin its requests reach.
 */
export interface PluginConnectionSlotDeclaration {
  readonly slot_id: string;
  readonly service_id: string;
  readonly service_kind?: never;
  /** Shown to the person where they choose the account: `reason_text`, a key in the plugin's own language files, or these words when it has none. */
  readonly reason: string;
  readonly reason_text?: { readonly key: string };
  /**
   * `installation` (the default): one account for the installation, in every project. `per_record`: the person chooses an account for
   * each of the plugin's records in a project (a Feed source, say), and the plugin names the record with `record_key` when it sends.
   */
  readonly binding?: PluginConnectionBinding;
}

export type PluginConnectionBinding = "installation" | "per_record";

/** E2 (2026-12-10), S-71/S-97. Each catalog source service has a record slot named for its service id. */
export interface PluginCatalogSourceSlotDeclaration {
  readonly service_kind: "source";
  readonly binding: "per_record";
  readonly reason: string;
  readonly reason_text?: { readonly key: string };
  readonly slot_id?: never;
  readonly service_id?: never;
}

/** A `per_record` slot's record key: up to 128 characters, none of them `/`, `:` or a control character. */
export const PLUGIN_CONNECTION_RECORD_KEY_MAX = 128;
export const isPluginConnectionRecordKey = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= PLUGIN_CONNECTION_RECORD_KEY_MAX && !/[/:\u0000-\u001f\u007f]/u.test(value);

export interface PluginConnectionsDeclaration {
  readonly slots: readonly (PluginConnectionSlotDeclaration | PluginCatalogSourceSlotDeclaration)[];
}

/** R8 C-02/S-71. Slot ids in binding keys use the Manifest's closed 1–64 character service-id format. */
export const isPluginConnectionSlotId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(id);

/** Matches the declaration only. A catalog slot also needs the Host's live source check before use. */
export function matchPluginConnectionSlot(connections: PluginConnectionsDeclaration | undefined, slot_id: unknown) {
  if (!isPluginConnectionSlotId(slot_id)) return undefined;
  const named = connections?.slots.find(slot => slot.slot_id === slot_id);
  if (named?.service_id !== undefined) return named;
  const catalog = connections?.slots.find(slot => slot.service_kind === "source");
  if (catalog) return { ...catalog, slot_id, service_id: slot_id };
  return undefined;
}

export type MatchedPluginConnectionSlot = NonNullable<ReturnType<typeof matchPluginConnectionSlot>>;

export type PluginConnectionMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * The person's credential is the Host's to add; a plugin cannot write one of its own beside or instead of it, in any header a service
 * takes it in (`ConnectorRequestCredential`).
 */
export const CREDENTIAL_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "private-token", "x-figma-token"]);
/** Headers the connection itself owns. */
export const TRANSPORT_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "upgrade", "keep-alive", "te", "trailer", "proxy-connection", "expect"]);
export const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/u;
/** Node's own rule for a header value: one it would throw on is refused here, as the plugin's error, before anything is sent. */
export const HEADER_VALUE_INVALID = /[^\t\x20-\x7e\x80-\xff]/u;

export const METHOD_OVERRIDE_HEADERS = new Set(["x-http-method-override", "x-http-method", "x-method-override"]);

/** C-08. Top-level lexical scan: every depth-0 GraphQL definition must be a `query` (or anonymous `{...}` shorthand), never a mutation, subscription, or malformed document. */
export function isGraphqlRead(document: unknown): document is string {
  if (typeof document !== "string") return false;
  let i = 0, depth = 0, parenDepth = 0, definitions = 0, expectingHeader = false, sawOperation = false;
  const n = document.length;
  const isNameStart = (ch: string) => /[A-Za-z_]/u.test(ch);
  const isNameChar = (ch: string) => /[A-Za-z0-9_]/u.test(ch);
  while (i < n) {
    const ch = document[i]!;
    // Whitespace, commas, and BOM are ignored tokens in GraphQL.
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "," || ch === "\ufeff") { i++; continue; }
    // Line comment.
    if (ch === "#") { while (i < n && document[i] !== "\n" && document[i] !== "\r") i++; continue; }
    // Block string or quoted string literal.
    if (ch === "\"") {
      if (document.startsWith("\"\"\"", i)) {
        i += 3;
        let closed = false;
        while (i < n) {
          if (document.startsWith("\\\"\"\"", i)) { i += 4; continue; }
          if (document.startsWith("\"\"\"", i)) { i += 3; closed = true; break; }
          i++;
        }
        if (!closed) return false;
        continue;
      }
      i++;
      let closed = false;
      while (i < n) {
        const c = document[i++]!;
        if (c === "\\") { if (i >= n) return false; i++; continue; }
        if (c === "\n" || c === "\r") return false;
        if (c === "\"") { closed = true; break; }
      }
      if (!closed) return false;
      continue;
    }
    if (ch === "(") { parenDepth++; i++; continue; }
    if (ch === ")") { if (parenDepth === 0) return false; parenDepth--; i++; continue; }
    if (parenDepth > 0) { i++; continue; }
    if (ch === "{") {
      if (depth === 0) {
        if (!expectingHeader) { definitions++; sawOperation = true; }
        expectingHeader = false;
      }
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      if (depth === 0) return false;
      depth--;
      i++;
      continue;
    }
    if (depth === 0) {
      if (isNameStart(ch)) {
        let end = i + 1;
        while (end < n && isNameChar(document[end]!)) end++;
        const word = document.slice(i, end);
        i = end;
        if (!expectingHeader) {
          if (word === "query") { definitions++; sawOperation = true; expectingHeader = true; continue; }
          if (word === "fragment") { definitions++; expectingHeader = true; continue; }
          return false;
        }
        continue;
      }
      if (expectingHeader && (ch === ":" || ch === "=" || ch === "$" || ch === "@" || ch === "[" || ch === "]" || ch === "!" || ch === "." || /[0-9-]/u.test(ch))) {
        i++;
        continue;
      }
      return false;
    }
    i++;
  }
  return depth === 0 && parenDepth === 0 && !expectingHeader && definitions > 0 && sawOperation;
}

export interface PluginConnectionRequest {
  /** An https address on the slot's service origin. */
  readonly url: string;
  /** Which record's account, on a `per_record` slot (and only there). */
  readonly record_key?: string;
  readonly method?: PluginConnectionMethod;
  /** Credential, cookie and hop-by-hop headers are the Host's and are refused here. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

export interface PluginConnectionResponse {
  readonly status: number;
  /** Only the response headers a plugin may see (no cookies, no credentials). */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Whether the Host added the bound account's credential; `false` means the request went out anonymously. */
  readonly authenticated: boolean;
}

/**
 * Requests through the account the person bound to a slot. The plugin never receives the credential and cannot send it elsewhere:
 * only the service's own origin is reachable, only public addresses, redirects are returned and never followed, and only from this
 * instance's own running action or kept job that declares `connections:use`, the grant checked on every call.
 */
export interface PluginConnectionsClient {
  request(slot_id: string, request: PluginConnectionRequest): Promise<PluginConnectionResponse>;
  /** Whether the slot (the record's, on a `per_record` slot) has an account, its name and state; never which connection or a credential. */
  describe(slot_id: string, record_key?: string): Promise<PluginConnectionDescription>;
  /** Unbinds a record's account on a `per_record` slot, when the plugin removes the record: its requests go out without credentials again. */
  release(slot_id: string, record_key: string): Promise<void>;
}

/** What a plugin may know about the account behind a slot. */
export interface PluginConnectionDescription {
  readonly bound: boolean;
  /** The account's display name, when bound. */
  readonly display_name?: string;
  readonly state?: "connected" | "reauth_required" | "disconnected";
  /** For a service on each tenant's own origin (Salesforce, Jira, Confluence): the origin the account's requests go to, when bound. */
  readonly origin?: string;
  /** Non-secret auth method when an OAuth account requires method-aware endpoint or header routing (e.g. Cloudflare, HuggingFace, GitLab). */
  readonly auth_method?: "oauth";
  /** Non-secret OAuth routing context captured during authorization (e.g. `team_id`, `org`, `cloud_id`, `workspace_id`); never credentials. */
  readonly auth_context?: Readonly<Record<string, string>>;
}
