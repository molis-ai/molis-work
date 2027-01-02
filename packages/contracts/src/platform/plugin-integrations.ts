import type { JsonSchema } from "./json.js";
import type { UiIconDeclaration, TextRef } from "./ui-surface-types.js";

export type ConnectorAuthKind = "oauth" | "token" | "none";
/** R8 catalog data. Headings and order for the directory’s presentation kinds and ordinary service groups. */
export const CONNECTOR_DISPLAY_GROUPS = [
  { id: "code", title: "workbench.settings-connectors.code-projects", directory: ["code", "work"] },
  { id: "mail", title: "workbench.settings-connectors.mail-calendar", directory: ["mail"] },
  { id: "docs", title: "workbench.settings-connectors.documents-notes", directory: ["files"] },
  { id: "chat", title: "workbench.settings-connectors.messages", directory: ["chat", "social"] },
  { id: "design", title: "workbench.settings-connectors.design", directory: ["design"] },
  { id: "crm", title: "workbench.settings-connectors.customers-sales", directory: ["crm"] },
  { id: "search", title: "workbench.settings-connectors.web-search", directory: ["search"] },
] as const;
export type ConnectorDirectoryGroupId = (typeof CONNECTOR_DISPLAY_GROUPS)[number]["directory"][number];

export type ConnectorCapabilityFulfillment = "live" | "unfulfilled";

export interface ConnectorCapability {
  readonly label: string;
  readonly fulfillment: ConnectorCapabilityFulfillment;
}

/** Official page where a person creates the credential this Connector asks for. */
export interface ConnectorSetupLink {
  readonly label: string;
  readonly url: string;
}

export type ConnectorMethodKind = "oauth" | "cli" | "token" | "mcp";

/** A fixed label or sentence supplied by the declaring plugin. The directory projects it to a string for its reader. */
export type PluginConnectionWord = string | TextRef;
type WithConnectionLabel<T> = Omit<T, "label"> & { readonly label: PluginConnectionWord };
export type PluginConnectionLink = WithConnectionLabel<ConnectorSetupLink>;

export type ConnectorMethodSupport = "in_app" | "paste" | "external";
export interface IntegrationConnectionGuide {
  readonly kind: ConnectorMethodKind;
  readonly support: ConnectorMethodSupport;
  readonly note?: PluginConnectionWord;
  readonly connected_note?: PluginConnectionWord;
  readonly links: readonly PluginConnectionLink[];
}

/** The reads a plugin can declare. Site readers work on public pages without an account. */
export const INTEGRATION_KINDS = ["source", "document_import", "web_search", "recent_mail", "site_reader"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/**
 * One way to connect to a service. `token` carries its card text; `oauth` carries its whole flow as data (W5-11 §2.1), read by the
 * platform's one interpreter; an `mcp` can describe a remote server, a desktop app or a program the Host starts.
 */
export type PluginAuthMethodDeclaration =
  | { readonly kind: "token"; readonly label: PluginConnectionWord; readonly placeholder?: PluginConnectionWord }
  | PluginOAuthMethodDeclaration
  | PluginMcpMethodDeclaration
  | PluginCliMethodDeclaration
  | { readonly kind: "mcp" };

export interface PluginCliMethodDeclaration {
  readonly kind: "cli";
  readonly binary: string;
  readonly install: string;
  readonly login: readonly string[];
  readonly setup?: readonly string[];
  readonly version: readonly string[];
  readonly powershell_module?: string;
  readonly identity: readonly string[];
  /** First matching identity shape. Fields are JSON pointers or line:<label> for text clients. */
  readonly account: readonly {
    readonly when?: Readonly<Record<string, string | boolean | number>>;
    readonly label: readonly string[];
    readonly stable: readonly { from: readonly string[]; format?: "origin" | "lowercase" | "digits"; optional?: true }[];
    /** Exactly one row must match the label. Its id completes the fingerprint. */
    readonly follow_up?: { args: readonly string[]; match: string; id: string };
  }[];
  readonly read?: readonly string[];
  readonly verify_read?: true;
  readonly environment?: Readonly<Record<string, string>>;
  readonly login_environment?: readonly { name: string; label: PluginConnectionWord; secret: boolean }[];
  readonly note?: PluginConnectionWord;
  /** GET only. A whole argument is the path. When present, query parameters are one JSON argument. */
  readonly api?: { origin: string; paths: readonly string[]; args: readonly string[]; params: string };
}

export function declaredMcpMethod(method: PluginAuthMethodDeclaration): method is PluginMcpMethodDeclaration {
  return method.kind === "mcp" && ("endpoint" in method || "loopback" in method);
}

export interface PluginMcpStdioDeclaration {
  readonly package: string;
  readonly entry: string;
  readonly args: readonly string[];
  /** Values interpolate {client_id}, {client_secret}, {origin} and {access_token}. An absent token omits its variable. */
  readonly environment: Readonly<Record<string, string | { readonly with_token: string; readonly without_token: string }>>;
}

export type PluginMcpMethodDeclaration =
  | { readonly kind: "mcp"; readonly endpoint: string; readonly stdio: PluginMcpStdioDeclaration }
  | { readonly kind: "mcp"; readonly loopback: string }
  | PluginRemoteMcpMethodDeclaration;

/** A remote server may also offer a desktop app. Its fixed loopback address is the default unless HTTPS is requested. */
export interface PluginRemoteMcpMethodDeclaration {
  readonly loopback?: string;
  readonly kind: "mcp";
  readonly endpoint: string;
  readonly auth: "oauth" | "bearer" | "either" | "none";
  /** Additional exact HTTPS origins for OAuth discovery, registration, authorization and token exchange. */
  readonly oauth_origins?: readonly string[];
  /** Omitted means dynamic registration. */
  readonly registration?: "manual";
  /** The original complete-address expression, serialized without executable hooks. */
  readonly endpoint_pattern?: { readonly source: string; readonly flags: "u" | "iu" };
  readonly token_scheme?: "Sentry-Bearer";
}

/** `authorization_code`: the browser comes back to the Host's callback; `device`: the person types a code on the service's page. */
export const OAUTH_GRANTS = ["authorization_code", "device"] as const;
export type OAuthGrant = (typeof OAUTH_GRANTS)[number];
/** How the client proves itself to the token endpoint: HTTP Basic, in the form body, or not at all (a public client). */
export const OAUTH_CLIENT_AUTHS = ["basic", "post", "none"] as const;
export type OAuthClientAuth = (typeof OAUTH_CLIENT_AUTHS)[number];
/** What a setting the person fills in may change: a path segment of an endpoint, the scopes, the client auth, or the tenant origin. */
export const OAUTH_SETTING_USES = ["path", "scope", "client_auth", "tenant"] as const;
export type OAuthSettingUse = (typeof OAUTH_SETTING_USES)[number];
/** Parameters the platform writes on the authorization address; a declaration's `parameters` may not name them. */
export const OAUTH_RESERVED_PARAMETERS = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "response_type"] as const;
/** Headers the platform writes on an identity or context request, or that would carry a credential: a declaration never writes them. */
export const OAUTH_PLATFORM_HEADERS = ["authorization", "proxy-authorization", "cookie", "host", "content-length", "content-type", "transfer-encoding",
  "connection", "accept", "user-agent", "private-token", "x-figma-token"] as const;

/**
 * A request the Host sends with the access token. `url` is `{service}/path` (the one origin of the service's Manifest `origins`),
 * `{account}/path` (the one origin of the service's Manifest `account_origins`), a full `https://` address whose origin is one of
 * either, `{tenant}/path` (the tenant origin pinned to the connection) or `{gateway}/path`; the path may hold `{context.<key>}` and
 * `{setting.<key>}`. Header and query values are constants, `{client_id}` (adobe's API wants the public client id) or `{context.<key>}`.
 */
export interface OAuthTokenRequestDeclaration {
  readonly url: string;
  readonly method?: "GET" | "POST";
  /** A fixed JSON body, `POST` only, sent as written: nothing in it is expanded. */
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string>>;
}

/**
 * Where one value of the account comes from: `identity:/pointer` (the identity response, a JSON Pointer), `context:key` (the connection's
 * context) or `literal:text`. A value of the token response is first kept (`keep`) and then read as `context:`.
 */
export type OAuthValueSource = `identity:/${string}` | `context:${string}` | `literal:${string}`;

/** A value the connection keeps in its context: from the token response (`keep`) or the identity response (`identity.keep`). */
export interface OAuthKeepDeclaration {
  readonly key: string;
  readonly pointer: string;
  /** `tenant`: the kept value is an origin that must pass the platform's tenant check, and is pinned to the connection. */
  readonly check?: "tenant" | { readonly pattern: string };
  readonly required?: boolean;
}

/** How the connection's account is read after the token comes back (W5-11 §2.1.1). With no `url`, nothing is sent. */
export interface OAuthIdentityDeclaration extends Partial<OAuthTokenRequestDeclaration> {
  /** When the response is a list: the entry with the smallest value at `min_by` (sentry, for an account_id that stays put). Its only key. */
  readonly list?: { readonly min_by: string };
  /**
   * Segments joined with `:`; each takes its first non-empty source. An empty segment is always empty (no prefix). The first of several
   * segments may come out empty; any other segment that does fails the authorization.
   */
  readonly account_id: readonly (readonly OAuthValueSource[])[];
  /** The first non-empty source is the account's label. */
  readonly label: readonly OAuthValueSource[];
  /** Put before the label as written, never expanded (x's `@`). */
  readonly label_prefix?: string;
  readonly keep?: readonly OAuthKeepDeclaration[];
}

/**
 * One read-only request sent after the token comes back, each time the account is authorized and never on a check, an account read or a
 * refresh (those read what it left); its value goes into the context at `key`.
 */
export interface OAuthContextDeclaration extends OAuthTokenRequestDeclaration {
  readonly key: string;
  /**
   * `ids`: every value at `pointer` (`*` steps over each entry of a list), sorted and joined with `,`. `match_setting`: the entry whose
   * `match` value has the same origin as the setting, its `take` value checked against `pattern`.
   */
  readonly pick:
    | { readonly kind: "ids"; readonly pointer: string }
    | { readonly kind: "match_setting"; readonly setting: string; readonly match: string; readonly take: string; readonly pattern: string };
}

/** A field the person fills in on the settings page, and the one thing it may change. */
export interface OAuthSettingDeclaration {
  readonly key: string;
  readonly label: PluginConnectionWord;
  readonly placeholder?: PluginConnectionWord;
  readonly required?: boolean;
  /** Used when the person leaves the field empty. */
  readonly default?: string;
  readonly use: OAuthSettingUse;
  /** The whole value (each space-separated word, for `scope`) must match; or it must be one of `enum`. */
  readonly pattern?: string;
  readonly enum?: readonly string[];
}

/**
 * The OAuth flow of one service, all data (W5-11 §2.1). Endpoints are fixed `https://` addresses, or `{tenant}/path` from the one
 * setting of `use: "tenant"`; `{setting.<key>}` may stand for a path segment. Where the access token may go is the platform's.
 */
export interface PluginOAuthMethodDeclaration {
  readonly kind: "oauth";
  readonly grant: OAuthGrant;
  /** Registered return address for the code flow. Only a declared project path accepts a leading /projects/<segment>. */
  readonly callback?: { readonly path: string; readonly host?: "localhost"; readonly project?: true };
  readonly authorize_url?: string;
  readonly token_url: string;
  readonly refresh_url?: string;
  readonly device_authorization_url?: string;
  /** When written, the callback must carry the same `iss` (RFC 9207). */
  readonly issuer?: string;
  /** Joined with spaces; an entry may be `{setting.<key>}`, left out when that setting is empty. */
  readonly scopes: readonly string[];
  /**
   * Where the token answer lists what was granted, as a JSON Pointer to a string or a list. Default `/scope`. An answer without it grants what
   * was asked for (RFC 6749 §5.1).
   */
  readonly granted_scopes?: string;
  readonly pkce?: "S256";
  /** Default `post`; `{ setting }` names a setting of `use: "client_auth"`. */
  readonly client_auth?: OAuthClientAuth | { readonly setting: string };
  readonly token_format?: "form" | "json";
  /** Default `required`; never required when the client auth comes out `none`. */
  readonly client_secret?: "required" | "optional";
  readonly parameters?: Readonly<Record<string, string>>;
  readonly settings?: readonly OAuthSettingDeclaration[];
  readonly identity: OAuthIdentityDeclaration;
  readonly keep?: readonly OAuthKeepDeclaration[];
  /** On a service the platform reaches through a gateway (Atlassian), one of them is `cloud_id`: the site's id on the gateway. */
  readonly context?: readonly OAuthContextDeclaration[];
  /** The three known departures from the standard exchange. */
  readonly quirks?: {
    readonly refresh_redirect_uri?: true;
    readonly omit_token_params?: readonly ("grant_type" | "redirect_uri")[];
    readonly expiry?: "jwt_exp";
  };
  readonly note?: PluginConnectionWord;
}

/**
 * How the Host writes the saved credential on a request: `bearer` (`Authorization: Bearer …`), `bot` (`Authorization: Bot …`), `bare`
 * (`Authorization: …`), `{ header }` (the token alone in a header of the service's own), or `basic` (`Authorization: Basic …`
 * of the email and the token saved together with the connection). Each is the one the service's own documentation asks for.
 */
export type ConnectorRequestCredential = "bearer" | "bot" | "bare" | "basic" | { readonly header: string };

/**
 * A service on each tenant's own origin (BL-595): a request goes only to the origin the bound connection was pinned to when it was made
 * (the tenant its credential was checked on, `connector_connection_targets`), an `https://` origin under `domain`. An unbound slot, or a
 * connection with no pinned origin, sends nothing. `site_keys` are the names its site is saved under, the first one there taken: in a
 * token (`instance|token`, `site|email|token`) or in what the Host read back when it was authorized. `gateway`: an OAuth token is not
 * accepted on the site itself, so the Host sends the same path to the service's gateway for the site it was authorized for, at `path`
 * with the service's id and the site's `cloud_id`; the plugin still writes the site's URL.
 */
export interface ConnectorRequestTenant {
  readonly domain: string;
  readonly site_keys: readonly string[];
  readonly gateway?: { readonly origin: string; readonly path: `${string}{service}${string}{cloud_id}${string}` };
}

/** The base of a site on its service's gateway. */
export const connectorGatewayBase = (gateway: NonNullable<ConnectorRequestTenant["gateway"]>, service_id: string, cloud_id: string): string =>
  `${gateway.origin}${gateway.path.replace("{service}", encodeURIComponent(service_id)).replace("{cloud_id}", encodeURIComponent(cloud_id))}`;

/**
 * How the Host sends a person's credential to one connection service for a plugin (`services.connections` & `sourceAccountRequests`,
 * Manifest-driven with C-04 origin/SSRF validation): the exact public `https://` origins it is sent to (or, for a tenant's service,
 * the origin pinned to the connection), how it is written for each kind of connection that holds a credential the Host can send, and
 * whether the Host may refresh that credential on 401.
 */
export interface ConnectorRequestService {
  /** Exact public `https://` origins (scheme, host, port): a request to any other is refused, bound or not. Empty for a tenant's service. */
  readonly origins: readonly string[];
  readonly tenant?: ConnectorRequestTenant;
  /** One entry per kind of connection the Host sends: a bound connection of another kind is refused, not sent without its credential. */
  readonly credential: { readonly token?: ConnectorRequestCredential; readonly oauth?: ConnectorRequestCredential };
  /** `host`: the Host has a refresh path for this service's OAuth connections and alone may use it; `none`: sent as saved. */
  readonly refresh: "host" | "none";
}

/** Allowed HTTP methods a source or web search integration may declare for read-only pulls (default `["GET", "HEAD"]`). */
export type IntegrationSourceReadMethod = "GET" | "HEAD" | "POST";

/** R8 catalog data. A service files incoming work under the same categories as a work event. */
export const CONNECTION_SERVICE_CATEGORIES = ["organization", "personal"] as const;
export type ConnectionServiceCategory = (typeof CONNECTION_SERVICE_CATEGORIES)[number];
/** R8 catalog data. This is the documented category of a service without an explicit declaration. */
export const DEFAULT_CONNECTION_SERVICE_CATEGORY = "personal" satisfies ConnectionServiceCategory;

/** A service the plugin registers in the Home, including its connection methods and the words shown in settings. This grants no account access. */
export interface PluginConnectionServiceDeclaration {
  /** Extra OAuth scopes the person can grant on an existing account. */
  readonly additional_scopes?: readonly string[];
  readonly scope_upgrade?: "incremental" | "reconnect";
  readonly mark?: Exclude<UiIconDeclaration, string>;
  readonly service_id: string;
  readonly title: PluginConnectionWord;
  readonly group_id: ConnectorDirectoryGroupId;
  readonly summary: PluginConnectionWord;
  /** Which sign-in flow the settings page starts for this service. */
  readonly auth_kind: ConnectorAuthKind;
  readonly auth: { readonly methods: readonly PluginAuthMethodDeclaration[] };
  /** What the account needs and how to fill in the card, for whichever way of connecting a person picks. */
  readonly auth_help?: PluginConnectionWord;
  /** What the account is used for, in and out; `fulfillment` says what works today. */
  readonly capabilities: readonly WithConnectionLabel<ConnectorCapability>[];
  readonly outbound_note?: PluginConnectionWord;
  readonly guides?: readonly IntegrationConnectionGuide[];
  readonly setup_links?: readonly PluginConnectionLink[];
  /**
   * Exact public `https://` origins this service's requests with the person's account may reach (C-04, S-69, S-95).
   * Declared in Manifest equally by official, studio, and installed integrations; omitted for tenant services or services without direct HTTP requests.
   */
  readonly origins?: readonly string[];
  /**
   * Separate public `https://` origins used ONLY by Host OAuth identity/context requests (`{account}`): never reachable by plugin
   * `services.connections` requests (S-69, RAC-1082).
   */
  readonly account_origins?: readonly string[];
  /** Identity checks use the service profile, or a separate exact origin for an identity-only service. */
  readonly account_reader?: { readonly origin?: string; readonly read_methods?: readonly IntegrationSourceReadMethod[] };
  /** Per-tenant origin configuration (e.g. Salesforce, Atlassian sites & gateway); mutually exclusive with `origins`. */
  readonly tenant?: ConnectorRequestTenant;
  /** Request headers reserved for action JSON parameters. */
  readonly parameter_headers?: readonly string[];
  /** The person's own content that what is read from an account tells of, as an action says it (`tells_of`): a mailbox's, their letters. */
  readonly tells_of?: readonly string[];
  /** How the Host attaches saved credentials on outbound requests. Defaults to `{ token: "bearer", oauth: "bearer" }`. */
  readonly request_credential?: { readonly token?: ConnectorRequestCredential; readonly oauth?: ConnectorRequestCredential };
  /** Whether the Host may refresh OAuth credentials on 401 (`"host"` or `"none"`, default `"none"`). */
  readonly refresh?: "host" | "none";
  /**
   * The kinds of work the service stands in for, written as a skill's `connector_categories` (`project-tracker`, `chat`, `calendar`): a
   * skill that names one is resolved to a connected account of a service that declares it (§13.7, ASC-38～40).
   */
  readonly categories?: readonly string[];
  /**
   * Whose work an account of this service brings in: `organization` (what reaches the person from an organization or other people,
   * such as notifications and mail) or `personal` (the person's own). Readers that file what a source of this service brings in, such
   * as a work event's `category`, read it here instead of keeping their own list of services. Absent means `personal`.
   */
  readonly category?: ConnectionServiceCategory;
  /** Optional presentation identifier for a connection card, using the service-id syntax. An absent or unknown kind uses the ordinary card. */
  readonly ui_kind?: string;
  /**
   * What in a project says the person works with this service, read by the project's automation suggestions (specs/automation-recommender
   * §7): a Git remote on one of `git_hosts`, a file or folder at one of `files` (a relative path, `/` at the end for a folder), or a
   * dependency named in `dependencies` (a package name; `@scope/*` matches the scope).
   */
  readonly project_hints?: PluginServiceProjectHints;
  /** What the service's card says or asks beyond the shared shape; absent where the shared shape is enough. */
  readonly card?: PluginConnectionCardDeclaration;
}

/** Derives the Manifest-declared HTTP request profile for a connection service, or `undefined` if it declares no origins or tenant. */
export function connectorRequestServiceFrom(
  declaration: Pick<PluginConnectionServiceDeclaration, "origins" | "tenant" | "request_credential" | "refresh">,
): ConnectorRequestService | undefined {
  if (!declaration.origins?.length && !declaration.tenant) return undefined;
  return {
    origins: declaration.origins ? [...declaration.origins] : [],
    ...(declaration.tenant ? { tenant: declaration.tenant } : {}),
    credential: declaration.request_credential ?? { token: "bearer", oauth: "bearer" },
    refresh: declaration.refresh ?? "none",
  };
}

/** Each part is optional; the card is drawn the shared way wherever a part is absent. */
export interface PluginConnectionCardDeclaration {
  /** What connecting the service is for, in place of its summary where a person connects it. */
  readonly purpose?: PluginConnectionWord;
  /** Whose account a person signs in with, when that is not the service's own (a Google account for Gmail). */
  readonly provider?: PluginConnectionWord;
  /** The way shown first. `cli`: whenever its official client is installed; `mcp`, `token`: when no way signs in with one click. */
  readonly preferred_method?: "cli" | "mcp" | "token";
  /** The parts a pasted credential is made of, joined with `separator` into the token that is saved. */
  readonly credential?: PluginConnectionCredentialDeclaration;
  /** Its tool service needs an app or an organization's setting of the person's own before it can be authorized. */
  readonly own_app?: true;
  /** What signing in through its official client does, in place of the shared sentence. */
  readonly client_note?: PluginConnectionWord;
  readonly does?: PluginConnectionDoesDeclaration;
}

/**
 * The words of the one line that says what an account does here. Whether it reads, searches, writes or is watched comes from the plugin's
 * actions (`effect`, `finds`) and sources; these only name what, as short phrases that fit "reads and searches {things}",
 * "asks before {writes}" and "brings {watches} into the feed". A part without words is said without naming what.
 */
export interface PluginConnectionDoesDeclaration {
  readonly things?: PluginConnectionWord;
  readonly writes?: PluginConnectionWord;
  readonly watches?: PluginConnectionWord;
}

export interface PluginConnectionCredentialDeclaration {
  readonly separator: ":" | "|";
  readonly exchange?: { readonly url: string; readonly username: string; readonly secret: string; readonly result: string; readonly expires_in: string; readonly as_query?: string;
    /** How an answer says the exchanged token no longer holds: the field of its JSON body and the codes. The Host then drops the token it kept. */
    readonly expired?: { readonly field: string; readonly codes: readonly number[] } };
  /** In the order they are joined, 2 to 4. */
  readonly fields: readonly { readonly role: "site" | "username" | "secret" | { header: "x-api-key"; query: "client_id" };
    readonly label: PluginConnectionWord; readonly type: "text" | "email" | "url" | "password"; readonly placeholder?: string }[];
}

export interface PluginServiceProjectHints {
  readonly git_hosts?: readonly string[];
  readonly files?: readonly string[];
  readonly dependencies?: readonly string[];
}

/** A source describes its inputs and the one destination a pull can reach. */
export interface SourceSetup<Word = PluginConnectionWord> {
  readonly fields: readonly {
    readonly key: string;
    readonly label: Word;
    readonly pattern?: string;
    readonly default?: string;
    readonly editable?: boolean;
  }[];
  readonly presets?: readonly {
    readonly id: string;
    readonly label: Word;
    readonly values: Readonly<Record<string, string>>;
    readonly group?: Word;
    readonly limitations?: readonly Word[];
  }[];
  readonly target: {
    readonly transport: "https";
    readonly url_field: string;
    /**
     * The source reads any RSS or Atom feed from its address alone, so `url_field` is its only field. A consumer that knows nothing but a
     * feed's address may add it here; without the mark, taking an address says nothing about what the source can read at it.
     */
    readonly reads_feeds?: true;
  }
    | { readonly transport: "https"; readonly url_template: string }
    | { readonly transport: "git"; readonly origin: string; readonly repository_field: string };
}

/** One read a service takes by POST: its exact address, and the closed shape of its body. A text field named `query` is always the same text. */
export interface SourceReadPost {
  readonly url: string;
  readonly body: JsonSchema;
}

/**
 * One kind of thing a source tells of, so that it can be waited for (120-4, S-97): a pull gives `ConnectorRawEvent.message` for each of them that something became of since
 * its cursor, and not for what it only lists once more. What is in it is read by the same plugin's subject reader of that kind (`serviceSubject`), with the account and the
 * permission of whoever reads.
 */
export interface PluginMessageDeclaration {
  /** As the plugin's subject reader names it. */
  readonly kind: string;
  /** One of them is waited for by its name in the service, and only that one is asked about: the pull gets the settings `kind` and `target`, and a first one says where it stands now. None: whatever of the kind the account is told of. */
  readonly target?: true;
  /** Without `target`: the settings the source is pulled with for who waits, where it has some. Whoever pulls it with the same is told by the same request. */
  readonly settings?: Readonly<Record<string, string>>;
  /** The plain words for where one can stand, when it has any. */
  readonly states?: readonly string[];
  /** The same for the person: what each of `states` is called where they read of it. */
  readonly state_words?: Readonly<Record<string, PluginConnectionWord>>;
  /** The SDK icon it is shown with. */
  readonly icon?: string;
  /** What the account must have granted for it. */
  readonly scopes?: readonly string[];
  /** What it must have granted besides for one that is not open to everybody: without it the service only says that there is none. Asked for once one is not found. */
  readonly private_scopes?: readonly string[];
}

/** A site reader claims public hostnames. Document and mail readers use a service of their own. */
export type PluginIntegrationDeclaration = {
  readonly integration_id: string;
  /** Only `document_import`: the name of the document source it reads, such as `google-docs`. */
  readonly document_source?: string;
  readonly setup?: SourceSetup;
  readonly presentation?: string;
  /** What the source is called where a person picks it; the service's title without it. */
  readonly title?: PluginConnectionWord;
  /**
   * Only `document_import`, and required there: the ways of connecting to the service its reading works with. The import takes a
   * connection only when the connection's way is one of these.
   */
  readonly connection_methods?: readonly ConnectorMethodKind[];
  /** For a source or web search: optional read-only HTTP methods allowed on `control.account.request` (defaults to `["GET", "HEAD"]`). */
  readonly read_methods?: readonly IntegrationSourceReadMethod[];
  /**
   * Only `source`, and only on a service this Manifest declares: the reads that service takes by POST. Once an account may write, these are the
   * only POSTs its sources may still send. `read_methods` must name `POST`.
   */
  readonly read_posts?: readonly SourceReadPost[];
  /** Only `source`, and only on a service this Manifest declares: what can be waited for through it. */
  readonly messages?: readonly PluginMessageDeclaration[];
  /** Only `source` with `messages`: it is pulled for who waits alone, and is no source a person adds. */
  readonly only_messages?: true;
  /** Only `web_search`: maximum query length in Unicode code points. */
  readonly max_query_characters?: number;
} & (
  | { readonly kind: "site_reader"; readonly hosts: readonly string[]; readonly service_id?: never }
  | { readonly kind: Exclude<IntegrationKind, "site_reader">; readonly service_id: string; readonly hosts?: never }
);

/**
 * How a source's account reads after a pull, as its plugin says: the label shown for the source, and any other fields the
 * plugin keeps in the source's configuration (Gmail's scope and authorization). The Feed writes them; the Host names no integration.
 */
export interface IntegrationAccountPresentation {
  readonly account_label: string | null;
  readonly [field: string]: unknown;
}

/** Pure source display data, supplied by the integration that declares the presentation id. No account or transport is provided. */
export interface SourcePresentationInput {
  readonly cursor?: unknown;
}
export interface SourcePresentation {
  readonly scope_options?: readonly { readonly value: string; readonly label: string }[];
  readonly conditional_request?: "etag" | "last-modified" | "unvalidated" | "not-fetched";
  readonly home_url?: string | null;
}

/**
 * A plugin learns only whether the person bound an account. Both references are null (S-95, C7).
 * The call's ConnectorCallControl.account is the only way to use the selected account.
 */
export interface IntegrationBinding {
  readonly source_id: string;
  readonly connection_id: string | null;
  readonly credential_ref: string | null;
  /** Whether the person bound an account to this source; set by the registry from the binding it was given. */
  readonly has_account: boolean;
  readonly config: Readonly<Record<string, unknown>>;
}

/** A source's binding as the Host's callers name it; the registry works out `has_account` and what each driver may see of it. */
export type IntegrationSourceBinding = Omit<IntegrationBinding, "has_account">;
