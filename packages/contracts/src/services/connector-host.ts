import { ACTION_ERROR_CODE, defineErrorCodes } from "../platform/action-errors-and-client.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { ACTION_REFERENCE_SCHEMA, type ActionDefinition, type ActionReference, type ActionSchema } from "../platform/actions.js";
import type { PluginConnectionServiceDeclaration, ConnectorAuthKind, ConnectorDirectoryGroupId, ConnectorCapability, ConnectorSetupLink, ConnectorMethodKind, ConnectorMethodSupport } from "../platform/plugin-integrations.js";
import type { McpWaits } from "../platform/mcp-connection.js";
import type { SourceHttpResponse } from "../platform/public-address.js";
import type { STATE_VOCABULARIES } from "../platform/state-vocabulary.js";
import type { PluginConnectionDescription, PluginConnectionRequest, PluginConnectionResponse } from "../platform/plugin-connections.js";

export type { ConnectorAuthKind, ConnectorDirectoryGroupId, ConnectorCapabilityFulfillment, ConnectorCapability, ConnectorSetupLink, ConnectorMethodKind, ConnectorMethodSupport } from "../platform/plugin-integrations.js";
export {
  connectorGatewayBase,
  connectorRequestServiceFrom,
  type ConnectorRequestCredential,
  type ConnectorRequestService,
  type ConnectorRequestTenant,
} from "../platform/plugin-integrations.js";

// ── connector-usages.ts ──

/** Each consumer reports its own live saved references; this is not a second binding store. */
export const CONNECTOR_USAGES_INPUT_TYPE = "molis.connector-usages.input.v1";
export const CONNECTOR_USAGES_OUTPUT_TYPE = "molis.connector-usages.output.v1";
export interface ConnectorUsagesInput { connection_id: string }
export interface ConnectorUsage {
  usage_id: string; title: string; detail?: string; enabled: boolean;
  /** Partial business input: object ids only, never credentials or trusted caller identity. */
  actions: Array<{ action: ActionReference; input: Record<string, unknown> }>;
}
const text = { type: "string", minLength: 1, maxLength: 1000 } as const;
const connectionId = { ...text, maxLength: 160 } as const;
export const CONNECTOR_USAGES_INPUT_SCHEMA = { type: "object", properties: { connection_id: connectionId }, required: ["connection_id"] } as const;
export const CONNECTOR_USAGE_SCHEMA = { type: "object", properties: { usage_id: text, title: text, detail: text, enabled: { type: "boolean" },
  actions: { type: "array", items: { type: "object", properties: { action: ACTION_REFERENCE_SCHEMA, input: { type: "object" } }, required: ["action", "input"] } } },
  required: ["usage_id", "title", "enabled", "actions"] };
export const CONNECTOR_USAGES_OUTPUT_SCHEMA = { type: "object", properties: { usages: { type: "array", items: CONNECTOR_USAGE_SCHEMA } }, required: ["usages"] };

/** A Home-wide usage list is the person's settings, not a space's: no plugin reads it through the agent route (batch 113 P3). */
export function defineConnectorUsagesAction(id: string, title: string, permissions: readonly string[], scope: "home" | "project"): ActionDefinition<ConnectorUsagesInput, { usages: ConnectorUsage[] }> {
  return { capability_id: id, operation: "query", action: { title, description: "List settings and operations in this module that use the chosen connection. Do not access credentials or contact the external service.", kind: "query", effect: "read", scope,
    audiences: ["user", "agent", "mcp"], ...(scope === "home" ? { space: "home" as const } : {}), permissions, subject_kinds: ["connector"], input_type: CONNECTOR_USAGES_INPUT_TYPE, output_type: CONNECTOR_USAGES_OUTPUT_TYPE,
    input_schema: inputSchemaFor<ConnectorUsagesInput>()(CONNECTOR_USAGES_INPUT_SCHEMA), output_schema: CONNECTOR_USAGES_OUTPUT_SCHEMA } };
}

/**
 * Move a consumer's live references from one connection of a service to another (spec assistant-service-connections §13.4).
 * Each consumer declares its own switch, paired with its usages read; `connectors.usages.switch@1` reaches it only as a
 * nested call carrying the person's own context. Only a person decides which account a plugin or model uses.
 */
export const CONNECTOR_USAGES_SWITCH_INPUT_TYPE = "molis.connector-usages-switch.input.v1";
export const CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE = "molis.connector-usages-switch.output.v1";
export interface ConnectorUsagesSwitchInput {
  from_connection_id: string; to_connection_id: string;
  /** `usage_id`s this consumer reported for `from_connection_id`; absent means all of them. */
  usage_ids?: string[];
}
export interface ConnectorUsagesSwitchResult {
  switched: string[];
  /** `code` is a stable `<owner>.<reason>` error code (`ACTION_ERROR_CODE`) the page words; never free text. */
  refused: Array<{ usage_id: string; code: string }>;
}
export const CONNECTOR_USAGES_SWITCH_INPUT_SCHEMA = { type: "object", properties: { from_connection_id: connectionId, to_connection_id: connectionId,
  usage_ids: { type: "array", items: text, minItems: 1, maxItems: 1000 } }, required: ["from_connection_id", "to_connection_id"] } as const;
export const CONNECTOR_USAGES_SWITCH_OUTPUT_SCHEMA = { type: "object", properties: { switched: { type: "array", items: text },
  refused: { type: "array", items: { type: "object", properties: { usage_id: text, code: { type: "string", maxLength: 200, pattern: ACTION_ERROR_CODE.source } }, required: ["usage_id", "code"] } } },
  required: ["switched", "refused"] };

export function defineConnectorUsagesSwitchAction(id: string, title: string, permissions: readonly string[], scope: "home" | "project"): ActionDefinition<ConnectorUsagesSwitchInput, ConnectorUsagesSwitchResult> {
  return { capability_id: id, operation: "command", action: { title, description: "Switch this module's uses of an account to another account on the same service. Report changed and unchanged uses separately. Leave the accounts themselves unchanged.", kind: "operation", effect: "local_write", scope,
    audiences: ["user"], permissions, subject_kinds: ["connector"], input_type: CONNECTOR_USAGES_SWITCH_INPUT_TYPE, output_type: CONNECTOR_USAGES_SWITCH_OUTPUT_TYPE,
    input_schema: inputSchemaFor<ConnectorUsagesSwitchInput>()(CONNECTOR_USAGES_SWITCH_INPUT_SCHEMA), output_schema: CONNECTOR_USAGES_SWITCH_OUTPUT_SCHEMA } };
}

// ── connector-host.ts ──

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

/** One file a source's item came with, as the pull lists it. Its bytes are read only when something asks for the file (`ConnectorDriver.attachment`). */
export interface SourceAttachment {
  /** The provider's own stable id within the item: the same file keeps it on every pull. */
  readonly attachment_id: string;
  /** The name the sender gave it. Shown to the person; never used as a path. */
  readonly name: string;
  readonly media_type: string;
  /** As the provider states it, before any download; `null` when it does not say. */
  readonly byte_length: number | null;
}

/**
 * Where the Host reads one file's bytes. The provider answers with an address of its declared origins and, for a service that wraps the
 * file in JSON, the top-level text field that holds it; the Host downloads and decodes. `content_base64` is for a file so small that the
 * service already sent it with the item. `refused` is the account being refused: the person has to connect it again.
 */
export type SourceAttachmentLocation =
  | { readonly url: string; readonly json_field?: { readonly name: string; readonly encoding: "base64" | "base64url" } }
  | { readonly content_base64: string }
  | { readonly refused: "needs_auth" };

export interface PollDetails {
  readonly outcome: "completed" | "partial" | "failed" | "cancelled" | "reconciliation_required";
  readonly requirement_met: boolean;
  readonly receipts: readonly Record<string, unknown>[];
  readonly budget: Record<string, unknown>;
  readonly warnings: readonly string[];
  readonly error_code?: string;
  readonly recovery?: "fix_configuration" | "retry";
}

/** What an event says became of one thing of the service, for who waits for it. Never what is in it, who sent it or whose account it is. */
export interface ConnectorMessage {
  /** One of the kinds the integration declares (`PluginMessageDeclaration`). */
  readonly kind: string;
  /** Its name in the service, the same each time. */
  readonly id: string;
  /** Left out: it changed. */
  readonly what?: "made" | "gone";
  /** Where it stands now, in one of the declared words. */
  readonly state?: string;
  readonly revision?: string;
  /** It stands on a list that is told of anew each time, and did not just happen: it is news to whoever was not told of it. */
  readonly listed?: true;
}

export interface ConnectorRawEvent {
  message?: ConnectorMessage;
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
      /** The provider stopped at its batch limit and has more from the returned cursor: the listener reads on in the same run. */
      more?: boolean;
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
export interface ConnectorCallControl {
  readonly limits?: import("../platform/plugin-source-pull.js").SourcePullLimits;
  snapshot?(): Promise<{ readonly revision: string; readText(path: string): Promise<string> }>;
  request?(validators?: { etag?: string; last_modified?: string }): Promise<SourceHttpResponse>;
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
  /** Present when the source's items can come with files. Says where one is; it never downloads it. `null` when the item or the file is gone. */
  attachment?(input: { item_id: string; attachment_id: string }, control: ConnectorCallControl): Promise<SourceAttachmentLocation | null>;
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
  /** Absent on a service the platform declares for its own use. */
  readonly does?: ConnectorDoes;
  /** What the card says or asks beyond the shared shape, in the page's language. */
  readonly card?: ConnectorCardView;
}

/** What an account of a service can do here: `verbs` from its plugin's actions and sources, the words from its `card.does`. */
export const CONNECTOR_VERBS = ["read", "find", "write", "watch"] as const;
export type ConnectorVerb = (typeof CONNECTOR_VERBS)[number];
export interface ConnectorDoes { readonly verbs: readonly ConnectorVerb[]; readonly things?: string; readonly writes?: string; readonly watches?: string }

/** The service's `card` declaration (`PluginConnectionCardDeclaration`) with its words read. */
export interface ConnectorCardView {
  readonly purpose?: string;
  readonly provider?: string;
  readonly preferred_method?: "cli" | "mcp" | "token";
  readonly credential?: { readonly separator: ":" | "|"; readonly fields: readonly { readonly label: string; readonly type: "text" | "email" | "url" | "password"; readonly placeholder?: string }[] };
  readonly own_app?: true;
  readonly client_note?: string;
}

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
    /** The name of the header the sign-in goes out in, never its value. */
    readonly mcp_sign_in_header?: string;
    readonly mcp_waits?: McpWaits;
    /** A program on this machine; the person can let one run outside the isolation. */
    readonly local_program?: { readonly isolated: boolean };
    readonly agent_available?: boolean;
  };

const connectionFailures = /* @__PURE__ */ defineErrorCodes("connector.connection", {
  disconnected: "invalid",
  invalid: "invalid",
  not_found: "invalid",
  service_mismatch: "invalid",
});
const mcpFailures = /* @__PURE__ */ defineErrorCodes("connector.mcp", {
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

// ── connector-status.ts ──

/** Technical observations carry no credentials, arguments, response body or business content. */
export interface ConnectorCheckObservation {
  at: string; revision: string; outcome: "connected" | "failed";
  authorization: "verified" | "not-required" | "unknown" | "required";
  scopes?: string[]; code?: string; account?: { login: string; account_id?: string };
  /** The service asked to be left alone until then (HTTP 429 with `Retry-After`); the connection is not at fault. */
  retry_at?: string;
  /**
   * What was checked when it is not the connection alone: a model provider checks its own address and model with the connection's key.
   * Such a check counts toward the connection's own state only when it passed or the key was refused; any other failure is the provider's.
   */
  subject?: { kind: "model-provider"; id: string; revision: string };
}
export interface ConnectorCallObservation {
  at: string; revision: string; outcome: "succeeded" | "failed" | "unknown";
  action: ActionReference; actor_id: string; project_id: string | null; call_id?: string;
  /**
   * How many uses of this connection version in a row have failed for the same `failure_class`. Absent once a use succeeds or the version
   * changes (a passing check ends a `reauth` or `unavailable` run, not a `denied` one); a failure of another class, or one more than a day after the run's last recorded
   * use, starts a new run at 1. Only failures that are the connection's or the service's count. A use that reached the service and was
   * answered for its own reason (400, 404, 409, 422, an MCP tool's `isError` or a JSON-RPC error) does not count and ends the run;
   * its `outcome` is still `failed`, which is the call's result, not part of the run. A request refused before it was sent (connection
   * disabled, disconnected, unbound, wrong origin, call cancelled) or rate limited (429) neither counts nor ends a run: when such a use writes
   * this observation it carries the run's three fields over unchanged, so they then describe the run, not this call. Counted by the Host;
   * it decides when the person is told (ASC-58), not this field.
   */
  failures?: number;
  /** When the first failure of the current run happened; unchanged while the run lasts, so one run is one problem. Set with `failures`. */
  failing_since?: string;
  /**
   * What the run is: `reauth` the account must be logged in again (its refresh was refused), `denied` the service refused the key or the
   * permission (401 after any refresh, or 403), `unavailable` the service could not be reached or kept failing (timeout, no connection, 5xx,
   * each after the read resends). Set with `failures`.
   */
  failure_class?: "reauth" | "denied" | "unavailable";
}
export interface ConnectorObservations { check?: ConnectorCheckObservation; call?: ConnectorCallObservation }

/** A projection for one caller and configuration revision, not a second connection record. */
export interface ConnectorConnectionStatus {
  configuration: { state: "complete" | "incomplete"; enabled: boolean; revision: string; source: string };
  connectivity: {
    state: "disconnected" | "unchecked" | "connected" | "failed" | "unknown";
    source: string; observed_at?: string; last_check?: ConnectorCheckObservation; current?: boolean;
    /**
     * Set while the service is rate limiting this connection: the check failed for the service's reason, and is worth trying again after
     * this time. Projected from `last_check.retry_at` (at most an hour ahead), not written apart.
     */
    retry_at?: string;
  };
  authorization: {
    service: { state: ConnectorCheckObservation["authorization"]; scopes: string[] | null; scope_state: "reported" | "unknown" };
    work: { state: "allowed" | "partial" | "blocked" | "unknown"; missing_permissions: string[]; source: string; note: string };
  };
  capabilities: {
    state: "none-discovered" | "callable" | "partial" | "blocked";
    entries: Array<{ capability_id: string; provider_id: string; title: string; operation: string;
      input_schema: ActionSchema; permissions: readonly string[]; available: boolean; reason?: string }>;
    coverage: string; note: string;
  };
  last_call?: ConnectorCallObservation & { current_revision: boolean };
}
