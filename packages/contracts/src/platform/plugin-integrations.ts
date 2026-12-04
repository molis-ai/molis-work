import type { TextRef } from "./ui-text.js";

export type ConnectorAuthKind = "oauth" | "feishu" | "token" | "none";
export type ConnectorDirectoryGroupId =
  | "mail"
  | "files"
  | "chat"
  | "code"
  | "work"
  | "design"
  | "crm"
  | "social"
  /** Web search services (§13.7): an account a person can make the default web search source. */
  | "search";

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

/**
 * What a plugin says about the accounts it works with and what it does with them (PG-046, specs/archive/repository-anti-corruption/slices/
 * feed-inbox-integration-registry.md). The platform builds one registry per Home from the declarations of the plugins installed in it;
 * nothing else names a service or an integration. Declaring a service gives no right to any connection: connections are granted per
 * installation (S-57), and a binding carries only the references of the connection a source already holds.
 */

/**
 * What an integration does with a service's account: a Feed pulls from it, the 成果库 imports a document through it, or the platform's
 * web search (`web_search.query@1`, specs/assistant-service-connections §13.7) asks it when the person made it the default source.
 */
export const INTEGRATION_KINDS = ["source", "document_import", "web_search"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

/**
 * One way to connect to a service. `token` carries its card text; `oauth` carries its whole flow as data (W5-11 §2.1), read by the
 * platform's one interpreter; a remote `mcp` carries its server configuration. Local `mcp` and `cli` remain slots.
 */
export type PluginAuthMethodDeclaration =
  | { readonly kind: "token"; readonly label: PluginConnectionWord; readonly placeholder?: PluginConnectionWord }
  | PluginOAuthMethodDeclaration
  | PluginMcpMethodDeclaration
  | { readonly kind: "cli" | "mcp" };

/** A remote MCP server, all data. Only Host-built integrations may currently carry this method. */
export interface PluginMcpMethodDeclaration {
  readonly kind: "mcp";
  readonly endpoint: string;
  readonly auth: "oauth" | "bearer" | "either" | "none";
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
 * A request the Host sends with the access token. `url` is `{service}/path` (the one origin of the platform's request table),
 * `{account}/path` (the one origin of its account table, `CONNECTOR_ACCOUNT_ORIGINS`), a full `https://` address whose origin is one of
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
  readonly authorize_url?: string;
  readonly token_url: string;
  readonly refresh_url?: string;
  readonly device_authorization_url?: string;
  /** When written, the callback must carry the same `iss` (RFC 9207). */
  readonly issuer?: string;
  /** Joined with spaces; an entry may be `{setting.<key>}`, left out when that setting is empty. */
  readonly scopes: readonly string[];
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

/** A service the plugin works with and the card shown for it where a person connects accounts. The declaring plugin owns the card. */
export interface PluginConnectionServiceDeclaration {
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
  readonly setup_links?: readonly PluginConnectionLink[];
  /**
   * Only in an installed integration package: the exact `https://` origins its source's requests with the person's account
   * (`ConnectorCallControl.account`) may reach (S-95, C7). They count only for a service the platform's request table
   * (`CONNECTOR_REQUEST_SERVICES`) does not have; a service the table has always uses the table's. The person sees them on the install
   * form, and they stay with that installation. A plugin the Host builds never writes them.
   */
  readonly origins?: readonly string[];
  /**
   * The kinds of work the service stands in for, written as a skill's `connector_categories` (`project-tracker`, `chat`, `calendar`): a
   * skill that names one is resolved to a connected account of a service that declares it (§13.7, ASC-38～40). At most 8.
   */
  readonly categories?: readonly string[];
  /**
   * What in a project says the person works with this service, read by the project's automation suggestions (specs/automation-recommender
   * §7): a Git remote on one of `git_hosts`, a file or folder at one of `files` (a relative path, `/` at the end for a folder), or a
   * dependency named in `dependencies` (a package name; `@scope/*` matches the scope). Each list at most 16 entries.
   */
  readonly project_hints?: PluginServiceProjectHints;
  /** What the service's card says or asks beyond the shared shape; absent where the shared shape is enough. */
  readonly card?: PluginConnectionCardDeclaration;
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
}

export interface PluginConnectionCredentialDeclaration {
  readonly separator: ":" | "|";
  /** In the order they are joined, 2 to 4. */
  readonly fields: readonly { readonly label: PluginConnectionWord; readonly type: "text" | "email" | "url" | "password"; readonly placeholder?: string }[];
}

export interface PluginServiceProjectHints {
  readonly git_hosts?: readonly string[];
  readonly files?: readonly string[];
  readonly dependencies?: readonly string[];
}

/** One thing the plugin does with a service of its own `connection_services`. */
export interface PluginIntegrationDeclaration {
  /** Unique across the Home's registry. */
  readonly integration_id: string;
  readonly kind: IntegrationKind;
  /** A `connection_services` entry of the same Manifest. */
  readonly service_id: string;
  /** Only `document_import`: the name of the document source it reads, such as `google-docs`. */
  readonly document_source?: string;
  /** Only `document_import`: what the source is called where a person picks it; the service's title without it. */
  readonly title?: PluginConnectionWord;
  /**
   * Only `document_import`, and required there: the ways of connecting to the service its reading works with. The import takes a
   * connection only when the connection's way is one of these.
   */
  readonly connection_methods?: readonly ConnectorMethodKind[];
}

/**
 * How a source's account reads after a pull, as its integration plugin says: the label shown for the source, and any other fields the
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
 * What the platform gives an integration plugin for one source: references only, never a secret. The connection is the one the source
 * already holds, never one looked up by `service_id`. An installed package learns only whether the source has an account (`has_account`):
 * the registry hands it `connection_id` and `credential_ref` as `null` and its pulls reach the account through `ConnectorCallControl.account`
 * (S-95, C7). The Host's own drivers still read the two references until their `ConnectorSourceAccount.credential()` goes (N9); then every
 * driver gets the same binding without them.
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
