import type { PluginConnectionServiceDeclaration, ConnectorAuthKind, ConnectorDirectoryGroupId, ConnectorCapability, ConnectorSetupLink, ConnectorMethodKind, ConnectorMethodSupport } from "../platform/plugin-integrations.js";
import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
import type { PluginConnectionDescription, PluginConnectionRequest, PluginConnectionResponse } from "../platform/plugin-connections.js";
import { defineErrorCodes } from "../platform/action-errors.js";
export type { ConnectorCheckObservation, ConnectorCallObservation, ConnectorObservations, ConnectorConnectionStatus } from "./connector-status.js";
export { defineConnectorUsagesAction, CONNECTOR_USAGES_INPUT_TYPE, CONNECTOR_USAGES_OUTPUT_TYPE, CONNECTOR_USAGES_INPUT_SCHEMA, CONNECTOR_USAGE_SCHEMA, CONNECTOR_USAGES_OUTPUT_SCHEMA,
  defineConnectorUsagesSwitchAction, CONNECTOR_USAGES_SWITCH_INPUT_TYPE, CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE, CONNECTOR_USAGES_SWITCH_INPUT_SCHEMA, CONNECTOR_USAGES_SWITCH_OUTPUT_SCHEMA } from "./connector-usages.js";
export type { ConnectorUsage, ConnectorUsagesInput, ConnectorUsagesSwitchInput, ConnectorUsagesSwitchResult } from "./connector-usages.js";

/** The provider id the Host registers the person's own connection actions under: one name, shared by the Host and the AI kit's reporter table (`services/kit`). */
export const CONNECTOR_PROVIDER_ID = "system.connectors";
/** The Host registers each Home MCP connection as its own provider so reviews resolve the original connection. */
export const CONNECTOR_MCP_PROVIDER_PREFIX = CONNECTOR_PROVIDER_ID + "#mcp:";

/** Person-only view of one MCP connection. Tool names come from the published catalog, never from a grant id. */
export interface McpTrustDetails {
  enabled: boolean;
  identity: string;
  reads: string[];
  /** Grants for the current tool and obsolete required shapes are independently revocable. */
  remembered: { tool: string; grants: string[]; expired?: true }[];
  ask: string[];
}

export interface SourceMaterial {
  readonly text: string;
  readonly content_type: string;
  readonly provenance: Record<string, unknown>;
  readonly published_at?: string;
}

export interface PollDetails {
  readonly outcome: "completed" | "partial" | "failed" | "cancelled" | "reconciliation_required";
  readonly requirement_met: boolean;
  readonly receipts: readonly Record<string, unknown>[];
  readonly budget: Record<string, unknown>;
  readonly warnings: readonly string[];
  readonly error_code?: string;
  readonly recovery?: "fix_configuration" | "retry";
}

export interface ConnectorRawEvent {
  material?: SourceMaterial;
  version?: string;
  /** Set only by the Host after holding and sealing the body. */
  evidence?: import("../platform/plugin-source-pull.js").SourcePullMaterial;
  raw_event_id: string;
  provider_dedupe_id: string;
  /** Provider event time. A poll without source time still has an observation timestamp. */
  occurred_at: string | null;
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

export type ConnectorPollResult = { details?: PollDetails } & (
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
      cursor_after?: unknown;
    });

/** One Host-issued call, passed as an argument through drivers, providers and credential refresh. Never serialized as plugin input. */
export interface SourceResponse {
  readonly status: number;
  readonly final_url: string;
  readonly content_type?: string;
  readonly etag?: string;
  readonly last_modified?: string;
  readonly body: string;
}

export interface ConnectorCallControl {
  readonly limits?: import("../platform/plugin-source-pull.js").SourcePullLimits;
  snapshot?(): Promise<{ readonly revision: string; readText(path: string): Promise<string> }>;
  request?(validators?: { etag?: string; last_modified?: string }): Promise<SourceResponse>;
  readonly signal: AbortSignal;
  beforeEffect(): Promise<void>;
  /** Synchronous check after the last wait and immediately before dispatch or persistence. */
  current(): void;
  /**
   * The account selected for this read, for this call only. The Host attaches its credential after checking the
   * current grant, declared read method and public destination. The functions stop working when the call ends.
   */
  readonly account?: SourceAccountClient;
}

/**
 * Read-only requests through the account behind one call. No slot, no record key, no connection id, no credential, and no signal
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
export type { ConnectorAuthKind, ConnectorDirectoryGroupId, ConnectorCapabilityFulfillment, ConnectorCapability, ConnectorSetupLink, ConnectorMethodKind, ConnectorMethodSupport } from "../platform/plugin-integrations.js";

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

export interface ConnectorDirectoryEntry extends Pick<PluginConnectionServiceDeclaration, "category" | "ui_kind"> {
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

export {
  connectorGatewayBase,
  connectorRequestServiceFrom,
  type ConnectorRequestCredential,
  type ConnectorRequestService,
  type ConnectorRequestTenant,
} from "../platform/plugin-integrations.js";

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

/** Public declaration fields only. No account values, saved client settings or credentials. */
export interface ConnectorAddressFacts {
  readonly origins: readonly string[];
  readonly account_origins: readonly string[];
  readonly tenant: readonly string[];
  readonly credential: readonly string[];
  readonly oauth: readonly string[];
  readonly mcp: readonly string[];
}

/** Safe for settings and plugin selectors. */
export type ConnectorConnectionView = Pick<ConnectorConnectionRecord,
  "connection_id" | "service_id" | "display_name" | "account_label" | "auth_method" | "source" | "enabled"> & {
    readonly state: ConnectorConnectionState;
    readonly target_origin?: string;
    readonly missing_scopes?: readonly string[];
    readonly scope_upgrade?: "incremental" | "reconnect";
    /** Only settings can accept the displayed service addresses, for this revision and service generation. */
    readonly confirmation?: { readonly revision: string; readonly generation: string; readonly previous: ConnectorAddressFacts | null; readonly current: ConnectorAddressFacts };
    readonly mcp_endpoint?: string;
    readonly mcp_authentication?: "oauth" | "bearer" | "none";
    readonly agent_available?: boolean;
  };

const connectionFailures = defineErrorCodes("connector.connection", {
  disconnected: "invalid",
  invalid: "invalid",
  not_found: "not_found",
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
