import type { ConnectorAuthKind, ConnectorDirectoryGroupId, ConnectorCapability, ConnectorSetupLink, ConnectorMethodKind } from "../platform/plugin-integrations.js";
import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
import type { PluginConnectionDescription, PluginConnectionRequest, PluginConnectionResponse } from "../platform/plugin-connections.js";
import { defineErrorCodes } from "../platform/action-errors.js";
import type { ContractDescriptor } from "../platform/package.js";
export type { ConnectorCheckObservation, ConnectorCallObservation, ConnectorObservations, ConnectorConnectionStatus } from "./connector-status.js";
export { defineConnectorUsagesAction, CONNECTOR_USAGES_INPUT_TYPE, CONNECTOR_USAGES_OUTPUT_TYPE, CONNECTOR_USAGES_INPUT_SCHEMA, CONNECTOR_USAGE_SCHEMA, CONNECTOR_USAGES_OUTPUT_SCHEMA,
  defineConnectorUsagesSwitchAction, CONNECTOR_USAGES_SWITCH_INPUT_TYPE, CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE, CONNECTOR_USAGES_SWITCH_INPUT_SCHEMA, CONNECTOR_USAGES_SWITCH_OUTPUT_SCHEMA } from "./connector-usages.js";
export type { ConnectorUsage, ConnectorUsagesInput, ConnectorUsagesSwitchInput, ConnectorUsagesSwitchResult } from "./connector-usages.js";

export const servicesConnectorHostContract = {
  contractId: "io.molis.work.service.connector-host.v1",
  kind: "service",
  schemaVersion: 1,
  maturity: "partial",
  ssot: "docs/horizontal/connector-host.md",
} as const satisfies ContractDescriptor;

/** The provider id the Host registers the person's own connection actions under: one name, shared by the Host and the AI kit's reporter table (`services/kit`). */
export const CONNECTOR_PROVIDER_ID = "system.connectors";

export interface ConnectorRawEvent {
  raw_event_id: string;
  provider_dedupe_id: string;
  occurred_at: string;
  observed_at: string;
  payload: Record<string, unknown>;
  /** Only set at a safe provider checkpoint; Listener advances it after Signal acceptance. */
  cursor_after?: unknown;
}

export interface ConnectorHealth {
  ok: boolean;
  status: "connected" | "disconnected" | "error" | "needs_auth";
  message: string;
  action?: string;
  /** Same meaning as on a failed poll result; a rate limit sets `rate_limited` and, when known, `retryAfterAt`. */
  failure?: ConnectorFailureKind;
  retryAfterAt?: string;
}

export type ConnectorFailureKind =
  | "needs_auth"
  | "configuration"
  | "network"
  | "provider"
  | "rate_limited"
  | "stale_history";

export type ConnectorPollResult =
  | {
      ok: true;
      mode: "live" | "fixture";
      events: ConnectorRawEvent[];
      cursor_after: unknown;
    }
  | {
      ok: false;
      mode: "live";
      failure: ConnectorFailureKind;
      message: string;
      action?: string;
      http_status?: number;
      retry_after_at?: string;
    };

/** One Host-issued call, passed as an argument through drivers, providers and credential refresh. Never serialized as plugin input. */
export interface ConnectorCallControl {
  readonly signal: AbortSignal;
  beforeEffect(): Promise<void>;
  /** Synchronous check after the last wait and immediately before dispatch or persistence. */
  current(): void;
  /**
   * The account the person chose for this source, for this call only. Present on a source's pull (its check gets it with N9); absent elsewhere.
   * Requests go out with the account's credential (never handed to the integration) and only GET/HEAD, only to the service's own
   * origins, only public addresses. The functions stop working when the call ends.
   */
  readonly account?: SourceAccountClient;
}

/**
 * Read-only requests through the account behind one source call. No slot, no record key, no connection id, no credential, and no signal
 * of the integration's own: the call's signal ends every request (an integration in the ExtensionHost could not hand one across anyway).
 */
export interface SourceAccountClient {
  request(request: Omit<PluginConnectionRequest, "record_key" | "signal">): Promise<PluginConnectionResponse>;
  describe(): Promise<PluginConnectionDescription>;
}

export interface ConnectorDriver {
  readonly driver_id: string;
  health(control: ConnectorCallControl): Promise<ConnectorHealth>;
  poll(input: { cursor: unknown; intent?: Record<string, unknown> }, control: ConnectorCallControl): Promise<ConnectorPollResult>;
}

export interface ConnectorReceipt {
  receipt_id: string;
  connection_id: string;
  driver_id: string;
  started_at: string;
  completed_at: string;
  result: ConnectorPollResult;
}

export interface ConnectorHostApi {
  registerDriver(driver: ConnectorDriver): void;
  connect(input: { connection_id: string; driver_id: string }): void;
  test(connectionId: string, control: ConnectorCallControl): Promise<ConnectorHealth>;
  invoke(input: {
    connection_id: string;
    cursor: unknown;
    intent?: Record<string, unknown>;
  }, control: ConnectorCallControl): Promise<ConnectorReceipt>;
  revoke(connectionId: string): void;
}

export type ConnectorDirectoryAvailability = "live" | "placeholder";
export type { ConnectorAuthKind, ConnectorDirectoryGroupId, ConnectorCapabilityFulfillment, ConnectorCapability, ConnectorSetupLink, ConnectorMethodKind } from "../platform/plugin-integrations.js";
export type ConnectorMethodSupport = "in_app" | "paste" | "external";

/** A provider-supported route, with an independent statement of current app support. */
export interface ConnectorMethodOption {
  /** Host can start this method without asking a user for app credentials. Not proof of provider approval. */
  readonly login_ready?: boolean;
  readonly kind: ConnectorMethodKind;
  readonly support: ConnectorMethodSupport;
  readonly note: string;
  readonly links: readonly ConnectorSetupLink[];
  readonly mcp?: { readonly endpoint: string; readonly client_registration?: "dynamic" | "manual"; readonly note?: string };
  readonly oauth?: { readonly client_secret_required: boolean; readonly fields: readonly { key: string; label: string; placeholder?: string; required?: boolean }[]; readonly note?: string; /** The local path the sign-in returns to by default; absent for the generic callback. */ readonly callback_path?: string; /** The loopback name that address is registered under, for a provider that takes no numeric IP (the page shows `http://<host>:<port><path>`). */ readonly callback_host?: string; /** Present when the service also declares the device grant: the person types a code on the service's page, and `login_ready` says whether the product has a client for it. */ readonly device?: { readonly login_ready: boolean } };
  /**
   * The service's official client, only ever the one already on this machine: the Host never downloads or installs it (D5-04). `state` is
   * `ready`, or what the person still has to install (`missing_program`: the program from `install_url`; `missing_module`: the PowerShell
   * module with `module_command`), `unchecked` for a client that needs a module the person has not asked to check, or `check_failed` when
   * that check ran but could not tell (a crash, a timeout, a blocked script). Reading a method or `methods/cli/status` never runs the client;
   * only the person's `methods/cli/check` runs this check (signing in runs the client's own login command, never the check). `version` is
   * the first line its version command printed, after a check.
   */
  readonly cli?: { readonly binary: string; readonly state: "ready" | "missing_program" | "missing_module" | "unchecked" | "check_failed"; readonly install_url: string; readonly powershell_module?: string; readonly module_command?: string; readonly version?: string; readonly setup_available?: boolean; readonly environment_fields?: readonly { readonly name: string; readonly label: string; readonly secret: boolean }[]; readonly note?: string };
}

/**
 * What a service's account can be used for, each read from what is declared (§13.7): an integration of kind `source` (Feed),
 * `document_import` (the 成果库) or `web_search` (the default web search), a fixed record reader (`connectors.records.read@1`, the
 * assistant), or `categories` a skill can name.
 */
export const CONNECTOR_USES = ["source_pull", "document_import", "assistant_read", "web_search", "category"] as const;
export type ConnectorUse = (typeof CONNECTOR_USES)[number];

export interface ConnectorDirectoryEntry {
  readonly connector_id: string;
  readonly title: string;
  readonly availability: ConnectorDirectoryAvailability;
  readonly auth_kind: ConnectorAuthKind;
  readonly group_id: ConnectorDirectoryGroupId;
  readonly summary: string;
  readonly source_available?: boolean;
  readonly capabilities: readonly ConnectorCapability[];
  readonly unavailable_reason?: string;
  readonly outbound_note?: string;
  readonly token_label?: string;
  readonly token_placeholder?: string;
  readonly auth_help?: string;
  readonly setup_links?: readonly ConnectorSetupLink[];
  readonly method_options?: readonly ConnectorMethodOption[];
  /** What it can be used for, in `CONNECTOR_USES` order; absent on a service the platform declares for its own use. */
  readonly uses?: readonly ConnectorUse[];
  /** The categories the service declares (`category` is in `uses` exactly when there are some). */
  readonly categories?: readonly string[];
  /** What the card says or asks beyond the shared shape, in the page's language. */
  readonly card?: ConnectorCardView;
}

/** The service's `card` declaration (`PluginConnectionCardDeclaration`) with its words read. */
export interface ConnectorCardView {
  readonly purpose?: string;
  readonly provider?: string;
  readonly preferred_method?: "cli" | "mcp" | "token";
  readonly credential?: { readonly separator: ":" | "|"; readonly fields: readonly { readonly label: string; readonly type: "text" | "email" | "url" | "password"; readonly placeholder?: string }[] };
  readonly own_app?: true;
  readonly client_note?: string;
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
 * How the Host sends a person's credential to one connection service for a plugin (`services.connections`, S-57, S-69): the exact
 * origins it is sent to (for a tenant's service, the origin pinned to the connection), how it is written for each kind of connection that
 * holds a credential the Host can send (a CLI login keeps its secret in the CLI), and whether the Host may refresh that credential. A
 * plugin names the service; all of this is the platform's.
 */
export interface ConnectorRequestService {
  /** Exact origins (scheme, host, port): a request to any other is refused, bound or not. Empty for a tenant's service. */
  readonly origins: readonly string[];
  readonly tenant?: ConnectorRequestTenant;
  /** One entry per kind of connection the Host sends: a bound connection of another kind is refused, not sent without its credential. */
  readonly credential: { readonly token?: ConnectorRequestCredential; readonly oauth?: ConnectorRequestCredential };
  /** `host`: the Host has a refresh path for this service's OAuth connections and alone may use it; `none`: sent as saved. */
  readonly refresh: "host" | "none";
}

const BEARER = { token: "bearer", oauth: "bearer" } as const;
const ATLASSIAN_SITE: ConnectorRequestTenant = { domain: "atlassian.net", site_keys: ["site_url", "site"], gateway: { origin: "https://api.atlassian.com", path: "/ex/{service}/{cloud_id}" } };

/**
 * The services a plugin's connection slot may name (spec repository-anti-corruption S0b-2, user decision 2026-10-20; extended by slice
 * s57-connections-extension X1, user decision 2026-10-24; tenants' services and the other ways of writing a credential, BL-595 and that
 * slice's §4.1). A service that signs requests, exchanges an app credential for its token first, or is reached through a CLI is not here.
 */
export const CONNECTOR_REQUEST_SERVICES: Readonly<Record<string, ConnectorRequestService>> = {
  github: { origins: ["https://api.github.com"], credential: BEARER, refresh: "host" },
  gmail: { origins: ["https://gmail.googleapis.com"], credential: BEARER, refresh: "host" },
  "google-calendar": { origins: ["https://www.googleapis.com"], credential: BEARER, refresh: "host" },
  "google-drive": { origins: ["https://www.googleapis.com"], credential: BEARER, refresh: "host" },
  outlook: { origins: ["https://graph.microsoft.com"], credential: BEARER, refresh: "host" },
  onedrive: { origins: ["https://graph.microsoft.com"], credential: BEARER, refresh: "host" },
  sharepoint: { origins: ["https://graph.microsoft.com"], credential: BEARER, refresh: "host" },
  teams: { origins: ["https://graph.microsoft.com"], credential: BEARER, refresh: "host" },
  dropbox: { origins: ["https://api.dropboxapi.com"], credential: BEARER, refresh: "host" },
  box: { origins: ["https://api.box.com"], credential: BEARER, refresh: "host" },
  notion: { origins: ["https://api.notion.com"], credential: BEARER, refresh: "host" },
  slack: { origins: ["https://slack.com"], credential: BEARER, refresh: "host" },
  zoom: { origins: ["https://api.zoom.us"], credential: BEARER, refresh: "host" },
  vercel: { origins: ["https://api.vercel.com"], credential: BEARER, refresh: "host" },
  // An OAuth connection reads its account on the dashboard origin; a token reads it on the API origin.
  cloudflare: { origins: ["https://api.cloudflare.com", "https://dash.cloudflare.com"], credential: BEARER, refresh: "host" },
  huggingface: { origins: ["https://huggingface.co"], credential: BEARER, refresh: "host" },
  sentry: { origins: ["https://sentry.io"], credential: BEARER, refresh: "host" },
  supabase: { origins: ["https://api.supabase.com"], credential: BEARER, refresh: "host" },
  asana: { origins: ["https://app.asana.com"], credential: BEARER, refresh: "host" },
  airtable: { origins: ["https://api.airtable.com"], credential: BEARER, refresh: "host" },
  canva: { origins: ["https://api.canva.com"], credential: BEARER, refresh: "host" },
  hubspot: { origins: ["https://api.hubapi.com"], credential: BEARER, refresh: "host" },
  intercom: { origins: ["https://api.intercom.io"], credential: BEARER, refresh: "host" },
  stripe: { origins: ["https://api.stripe.com"], credential: BEARER, refresh: "host" },
  x: { origins: ["https://api.x.com"], credential: BEARER, refresh: "host" },
  linkedin: { origins: ["https://api.linkedin.com"], credential: BEARER, refresh: "host" },
  // On the tenant's own origin, pinned when the connection is made (BL-595); a token connection saves `instance|token` or `site|email|token`.
  salesforce: { origins: [], tenant: { domain: "salesforce.com", site_keys: ["instance"] }, credential: BEARER, refresh: "host" },
  jira: { origins: [], tenant: ATLASSIAN_SITE, credential: { token: "basic", oauth: "bearer" }, refresh: "host" },
  confluence: { origins: [], tenant: ATLASSIAN_SITE, credential: { token: "basic", oauth: "bearer" }, refresh: "host" },
  // A token written another way than `Bearer` (s57-connections-extension §4.1); the same service's OAuth connection as its documentation asks.
  discord: { origins: ["https://discord.com"], credential: { token: "bot", oauth: "bearer" }, refresh: "host" },
  gitlab: { origins: ["https://gitlab.com"], credential: { token: { header: "private-token" }, oauth: "bearer" }, refresh: "host" },
  figma: { origins: ["https://api.figma.com"], credential: { token: { header: "x-figma-token" }, oauth: "bearer" }, refresh: "host" },
  linear: { origins: ["https://api.linear.app"], credential: { token: "bare", oauth: "bearer" }, refresh: "host" },
  clickup: { origins: ["https://api.clickup.com"], credential: { token: "bare", oauth: "bearer" }, refresh: "host" },
  monday: { origins: ["https://api.monday.com"], credential: { token: "bare", oauth: "bare" }, refresh: "host" },
};

/**
 * The origins the platform reads an OAuth connection's account and authorization context on, beyond the service's request origins
 * (W5-11 §2.1, §2.1.1): Google's userinfo, Atlassian's accessible-resources before a site is known, and the identity origins of four
 * services the request table does not have. Only the platform's own identity and context requests reach them (`{account}` in a
 * declaration); a plugin's request through `services.connections` never does (S-69, A2). A table of its own so it cannot be read
 * into a request service's origins.
 */
export const CONNECTOR_ACCOUNT_ORIGINS: Readonly<Record<string, readonly string[]>> = {
  gmail: ["https://openidconnect.googleapis.com"],
  "google-calendar": ["https://openidconnect.googleapis.com"],
  "google-drive": ["https://openidconnect.googleapis.com"],
  jira: ["https://api.atlassian.com"],
  confluence: ["https://api.atlassian.com"],
  feishu: ["https://open.feishu.cn"],
  lark: ["https://open.larksuite.com"],
  bitbucket: ["https://api.bitbucket.org"],
  adobe: ["https://ims-na1.adobelogin.com"],
};

/** A single account or API credential managed at Home scope. Never contains plaintext. */
export type ConnectorConnectionAuthMethod = "oauth" | "token" | "cli" | "mcp" | "none";
export type ConnectorConnectionState = keyof typeof STATE_VOCABULARIES.connectorConnection.states;

export interface ConnectorConnectionRecord {
  readonly connection_id: string;
  readonly service_id: string;
  readonly display_name: string;
  readonly account_label: string | null;
  readonly auth_method: ConnectorConnectionAuthMethod;
  readonly credential_ref: string | null;
  readonly refresh_ref: string | null;
  readonly expires_ref: string | null;
  /** Managed: the key is in the Home's secret store. External: the account lives in an official CLI. */
  readonly source: "managed" | "external";
  readonly enabled: boolean;
  readonly disconnected_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** Safe for settings and plugin selectors. */
export type ConnectorConnectionView = Pick<ConnectorConnectionRecord,
  "connection_id" | "service_id" | "display_name" | "account_label" | "auth_method" | "source" | "enabled"> & {
    readonly state: ConnectorConnectionState;
    readonly target_origin?: string;
    /** The installed package a connection for its service was made for, and only it may use (T-134); none for a built-in or platform service. */
    readonly declared_by?: { readonly plugin_id: string; readonly title: string };
    readonly mcp_endpoint?: string;
    readonly mcp_authentication?: "oauth" | "bearer" | "none";
    readonly agent_available?: boolean;
  };

const connectionFailures = defineErrorCodes("connector.connection", {
  disconnected: "invalid",
  invalid: "invalid",
  not_found: "invalid",
  service_mismatch: "invalid",
});
const mcpFailures = defineErrorCodes("connector.mcp", {
  authorization: "invalid",
  configuration: "invalid",
  disconnected: "invalid",
  provider: "invalid",
});

/** One current refusal declaration shared by the Connector service and the Host's MCP edge. */
export const connectorErrors = {
  "connector.connection.disconnected": connectionFailures.disconnected,
  "connector.connection.invalid": connectionFailures.invalid,
  "connector.connection.not_found": connectionFailures.not_found,
  "connector.connection.service_mismatch": connectionFailures.service_mismatch,
  "connector.mcp.authorization": mcpFailures.authorization,
  "connector.mcp.configuration": mcpFailures.configuration,
  "connector.mcp.disconnected": mcpFailures.disconnected,
  "connector.mcp.provider": mcpFailures.provider,
};
