import { randomUUID } from "node:crypto";
import { ActionError, type ExactActionReference, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { IntegrationSourceBinding, PluginMessageDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { WebSearchReaderResult } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type {
  ConnectorCallControl,
  ConnectorCheckObservation,
  ConnectorConnectionRecord,
  ConnectorDriver,
  ConnectorFailureKind,
  PollDetails,
  SourceAccountClient,
  SourceAttachmentLocation,
} from "@molis-ai/molis-work-contracts/services/connector-host";
import { isProxyConfigurationError } from "@molis-ai/molis-work-contracts/platform/public-address";
import type { ObservationOwnerSourceClass } from "@molis-ai/molis-work-contracts/services/observation";
import type {
  WebSearchQueryResponse,
  WebSearchSettingsView,
  WebSearchSourceView,
} from "@molis-ai/molis-work-contracts/services/web-search";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import {
  type AttachmentReceiver,
  type PluginConnectionTarget,
  type PluginConnectorPort,
  createSourceAccountClient,
} from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime, sameActionReference, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { formatDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { hostLog, readWorkbenchText, requestDateTimeLocale, untilAborted } from "@molis-ai/molis-work-host-base";
import {
  createDeclaredSourceAccountClient, type PluginConnectionsPortOptions, privateAddressRefusals, requireAccountGrant, sourceAccountRequests,
  targetScope,
} from "./access-transport.js";
import type { ManagedConnectorView } from "./actions.js";
import { agentMcpEndpoint } from "./agent-connector-ports.js";
import { base64Field, givenContent, withoutCredentials } from "./attachment-stream.js";
import { connectorHost, type ConnectorIntegrations, type RegisteredWebSearch } from "./connector-host.js";
import { CUSTOM_MCP_SERVICE } from "./connector-permissions.js";
import type { ConnectorSetupCheckScope } from "./directory.js";
import { acceptsAccounts, catalogLabel } from "./integration-declarations.js";
import type { StoredMcpConfiguration } from "./mcp-pool.js";
import type { ConnectorConnectionStore, ConnectorProtocolConfiguration } from "./store-connections.js";
import {
  connectorBindingUseId, hasConnectorsStore, lastConnectorCheck, replacedOAuthShape, withConnectorConnections, withConnectorObservations, withConnectorRequest,
} from "./store-lifecycle.js";
import { takeMessages } from "./service-messages.js";
import { rememberConnectorCheck, SEARCH_AUTH_REFUSED, shownState } from "./store.js";
import {
  readWebSearchDefault, readWebSearchLastUse, readWebSearchQuotaRefusals, type WebSearchDefault, writeWebSearchDefault, writeWebSearchLastUse,
  writeWebSearchQuotaRefusal,
} from "./web-search-store.js";


// ---------------------------------------------------------------------------
// Source pulls & account-bound source clients
// ---------------------------------------------------------------------------

// The Host's side of `services.sourcePull.connector` (FI-4 step 4c-4, S-97 provisional): the account of a source is the one the person bound
// to the plugin's `per_record` slot for that source, read here and nowhere else; the integration is the Home registry's. The integration
// sends through that account only with the call's own `control.account` (S-95, C7), the same object for a driver of the Host's build and
// an installed package: the Host adds the credential, the integration never holds it. The plugin gets the events the provider returned
// and never a connection or a reference.

export const connectorSourcePullErrors = defineErrorCodes("connector.source_pull", { integration_unavailable: "invalid", connection_changed: "conflict",
  provider_failed: "unavailable", provider_invalid: "invalid", account_unavailable: "conflict", attachment_gone: "not_found", attachment_refused: "upstream" });

export interface ConnectorSourcePortOptions {
  readonly partitionId?: string;
  readonly home: string;
  readonly registry: () => Promise<ConnectorIntegrations>;
  /** Only for tests: how the source account's requests resolve names and which local server they may reach. */
  readonly requests?: PluginConnectionsPortOptions;
}

/** The account-bound source adapters read a service through its API. A tool endpoint or CLI session uses another reader. */
export const supportsAccountSource = (account: Pick<ConnectorConnectionRecord, "auth_method">) =>
  account.auth_method === "token" || account.auth_method === "oauth";

/** What the registry is asked with when no account is involved: the adapter and the integration's identity do not depend on one. */
const noAccount = (source_id: string): IntegrationSourceBinding => ({ source_id, connection_id: null, credential_ref: null, config: {} });
/** Names the platform reads from the account; the Runtime client refuses them, and a Host asked anyway drops them. */
const RESERVED = new Set(["token_refs", "connection_id", "credential_ref", "config"]);

/** `waits`: for who waits alone. No plugin has a source of what is only waited for (`only_messages`). */
function requireAccountSource(registry: ConnectorIntegrations, integration_id: string, service_id: string, waits?: true): void {
  const entry = registry.integration(integration_id);
  if (!entry || entry.declaration.kind !== "source" || entry.declaration.setup || entry.declaration.service_id !== service_id || !waits && entry.declaration.only_messages
    || !acceptsAccounts(registry.connectionService(service_id))) {
    throw connectorSourcePullErrors.integration_unavailable("Integration is not a source for this slot", { key: "common.error.invalid" });
  }
}

type SourceRequest = { readonly integration_id: string; readonly settings?: Readonly<Record<string, string>> };
type SourceRun = Parameters<PluginConnectorPort["pull"]>[2];

/** Whose account a source is read with, asked each time it matters: what the person bound to a plugin's record, or one that the Assistant may use. */
interface AccountAsked {
  readonly service_id: string;
  /** The source as the integration is told of it. */
  readonly record: string;
  readonly partitionId?: string | undefined;
  account(): ConnectorConnectionRecord | null;
  /** The record's own binding; none for one of the Assistant's waits. */
  readonly binding?: Parameters<typeof withConnectorRequest>[4];
}
const boundTo = (home: string, target: PluginConnectionTarget): AccountAsked => ({ service_id: target.service_id, record: target.record_key!, partitionId: target.project_id ?? undefined,
  account: () => accountOf(home, target), binding: { scope_id: targetScope(target), plugin_id: target.plugin_id, slot_id: target.slot_id } });

/** One call on the account bound to a record, as `withAccountSource` hands it to the work it runs. */
interface AccountSourceCall {
  readonly connection_id: string;
  readonly registry: ConnectorIntegrations;
  readonly marker: string;
  /** What the integration says it tells of. */
  readonly messages: readonly PluginMessageDeclaration[] | undefined;
  readonly driver: ConnectorDriver;
  readonly signal: AbortSignal;
  readonly scope: NonNullable<ReturnType<ConnectorIntegrations["sourceAccount"]>>;
  /** The call's own checks: the plugin's, the binding's and the integration's. What they refuse is `own`. */
  readonly control: ConnectorCallControl;
  /** Asked before anything of an answer is kept. */
  current(): void;
  /**
   * Runs the provider's code. What the call's own checks refuse passes through as it is; anything else it throws is the provider's and may
   * carry what it was sent (a token, a URL with credentials), so it leaves only as a fixed failure (C-02).
   */
  provider<T>(step: () => Promise<T>): Promise<T>;
  /** The Host refused the declared origin because it resolves to this computer or a private network: the source's setup, not a passing fault (BL-1008). */
  privateAddress(): boolean;
  /** The Host could not use the account when the provider asked with it, however the provider then failed. */
  accountRefused(): boolean;
}

/** Runs `work` on the account the person bound to this record, or answers `unbound` when it has none that can be used as it is. */
async function withAccountSource<T>(options: ConnectorSourcePortOptions, target: AccountAsked, request: SourceRequest, run: SourceRun,
  unbound: () => T, work: (call: AccountSourceCall) => Promise<T>): Promise<T> {
  const { home } = options;
  const registry = await options.registry(), source_id = target.record, waits = target.binding ? undefined : true;
  requireAccountSource(registry, request.integration_id, target.service_id, waits);
  run.current();
  const account = target.account();
  if (!account) return unbound();
  const marker = markerOf(account);
  // Register synchronously after reading the binding, before the first wait. A slot's ABA cannot revive this controller.
  return withConnectorRequest(home, account.connection_id, run.signal, async signal => {
    // Pin the account rights to the same installation we are about to bind, across every subsequent await.
    const scope = registry.sourceAccount(request.integration_id, target.partitionId);
    if (!scope) throw connectorSourcePullErrors.integration_unavailable("Source integration is unavailable", { key: "workbench.connectors.error.source-unavailable" });
    const current = () => {
      signal.throwIfAborted(); run.current();
      requireAccountSource(registry, request.integration_id, target.service_id, waits);
      const now = target.account();
      if (!now || markerOf(now) !== marker) throw connectorSourcePullErrors.connection_changed("Account changed during source pull", { key: "workbench.connectors.error.source-changed" });
    };
    const integration = await registry.bind(request.integration_id, "source", bindingOf(account, source_id, request.settings), run.retainProvider, target.partitionId);
    // The provider's driver is called directly: the call's own signal ends it, and the Host adds no clock of its own. A cancelled pull
    // answers at once even when a driver is slow to notice its signal; whatever it returns later goes nowhere.
    const driver = integration.connector_driver;
    await run.beforeEffect(); current();
    const ours = new WeakSet<object>();
    const owned = <V>(step: () => V): V => {
      try {
        return step();
      } catch (error) {
        if (error && typeof error === "object") ours.add(error);
        throw error;
      }
    };
    const call = { signal, current: () => owned(current),
      beforeEffect: async () => {
        owned(current);
        try {
          await run.beforeEffect();
        } catch (error) {
          owned(() => { throw error; });
        }
        owned(current);
      } };
    const accountClient = sourceAccountClientForScope(home, scope, account.connection_id, call, options.requests);
    let privateAddress = false, accountRefused = false;
    const control: ConnectorCallControl = { ...call, account: Object.freeze({ ...accountClient,
      async request(input: Parameters<SourceAccountClient["request"]>[0]) {
        try {
          return await accountClient.request(input);
        } catch (error) {
          if (error instanceof Error && privateAddressRefusals.has(error)) privateAddress = true;
          if (error instanceof ActionError && error.code === "connector.plugin_requests.connection_unavailable") accountRefused = true;
          throw error;
        }
      } }) };
    return work({ connection_id: account.connection_id, registry, marker, messages: registry.integration(request.integration_id)?.declaration.messages, driver, signal, scope, control, current, privateAddress: () => privateAddress, accountRefused: () => accountRefused,
      async provider(step) {
        try { return await runWithMolisWorkHome(home, () => untilAborted(step(), signal)); }
        catch (error) {
          if (signal.aborted) throw signal.reason;
          if (error && typeof error === "object" && ours.has(error)) throw error;
          // The integration stopping while its code is out (switched off, uninstalled, its instance let go) ends the call as the integration
          // being gone, whichever way its driver then fails or answers: nothing of the answer is kept (RAC-2463).
          if (!scope.live()) throw sourceStopped();
          hostLog.warn("connections", "source_pull_provider_failed", undefined, { driver_id: driver.driver_id });
          throw connectorSourcePullErrors.provider_failed("Untrusted source pull result", { key: "workbench.connectors.error.source-failed" });
        }
      } });
  }, target.binding);
}

const sourceStopped = () => connectorSourcePullErrors.integration_unavailable("Source integration stopped during pull", { key: "workbench.connectors.error.source-stopped" });

const deliveryChanged = () => connectorSourcePullErrors.connection_changed("Source delivery scope changed", { key: "workbench.connectors.error.source-changed" });

/** A pending delivery is local to this record and grant. It confers no authority and contains no credential or account label. */
function holdDelivery(home: string, registry: ConnectorIntegrations, target: PluginConnectionTarget, request: SourceRequest,
  scope: AccountSourceCall["scope"], run: SourceRun, expected?: string): string {
  const binding = { scope_id: targetScope(target), plugin_id: target.plugin_id, slot_id: target.slot_id };
  const read = () => {
    if (!scope.live()) throw sourceStopped();
    requireAccountGrant(scope);
    requireAccountSource(registry, request.integration_id, target.service_id);
    const service = registry.connectionService(target.service_id)!;
    const account = accountOf(home, target);
    if (!account) throw connectorSourcePullErrors.account_unavailable("No usable account for delivery", { key: "workbench.connectors.error.source-unbound" });
    const id = account.connection_id;
    const grant = withConnectorConnections(home, (store, protocol) => {
      const authorized = store.authorizationGeneration(id);
      if (!authorized) throw deliveryChanged();
      const settings = protocol(id);
      return [id, authorized, settings?.grantedScopes?.slice().sort(), settings?.scopesAssumed];
    }, "required");
    const use = connectorBindingUseId(home, id, binding);
    const marker = sha256Json([binding, target.service_id, request.integration_id, scope.install_id, service.owner, service.installId,
      grant, scope.origins, scope.readMethods, scope.readPosts, Object.keys(request.settings ?? {}).sort().map(k => [k, request.settings![k]])]);
    return { marker, use };
  };
  const original = read();
  if (expected !== undefined && original.marker !== expected) throw deliveryChanged();
  // A stable grant can be used again after a restart. An in-flight commit also has to keep its exact uninterrupted binding.
  run.retainProvider(() => {
    const now = read();
    if (now.use !== original.use || now.marker !== original.marker) throw deliveryChanged();
  });
  return original.marker;
}

/** One request of a source for what is new since `cursor`, with its events checked; told apart is a setup that leads to this computer or a private network. */
async function pullOnce({ driver, scope, control, current, provider, privateAddress, messages }: AccountSourceCall, run: SourceRun, { cursor, intent }: { readonly cursor: unknown; readonly intent?: Readonly<Record<string, unknown>> | undefined },
  source: ObservationOwnerSourceClass | undefined): Promise<ConnectorPullReceipt> {
  const started_at = new Date().toISOString();
  const poll = () => driver.poll({ cursor: structuredClone(cursor), intent: { ...intent } }, control);
  const addressRefusal = (): Extract<ConnectorPullReceipt["result"], { ok: false }> =>
    ({ ok: false, mode: "live", failure: "configuration", message: readWorkbenchText("workbench.connectors.error.private-source"), action: readWorkbenchText("workbench.connectors.error.public-source") });
  let result: ConnectorPullReceipt["result"];
  try { result = await provider(() => source ? withObservationSource(source, poll) : poll()); }
  catch (error) {
    if (!privateAddress() || !(error instanceof ActionError) || error.code !== "connector.source_pull.provider_failed") throw error;
    result = addressRefusal();
  }
  await run.beforeEffect(); current();
  if (!scope.live()) throw sourceStopped();
  assertProviderEvents(result, messages);
  // Providers may return a failed result instead of throwing the account error. Keep the Host's reason in either case.
  if (!result.ok && privateAddress()) result = addressRefusal();
  return { receipt_id: `connector-receipt-${randomUUID()}`, driver_id: driver.driver_id, started_at, completed_at: new Date().toISOString(), result: structuredClone(result) };
}

async function pullAccountSource(
  options: ConnectorSourcePortOptions,
  target: PluginConnectionTarget,
  request: Parameters<PluginConnectorPort["pull"]>[1],
  run: SourceRun,
): Promise<ConnectorPullReceipt> {
  const { home } = options, source = pullClass(request.cursor, request.intent), by = `${targetScope(target)}\0${target.plugin_id}`;
  // A source that has no place of its own yet begins for itself.
  const own = source !== undefined || request.intent?.sync_mode === "preview" || isRecord(request.cursor) && !Object.keys(request.cursor).length;
  return withAccountSource(options, boundTo(home, target), request, run, () => {
    const receipt = refusal(request.integration_id);
    recordPull(home, target, null, request.integration_id, source, receipt);
    return receipt;
  }, async call => {
    const { connection_id, marker, current } = call;
    const receipt = await takeMessages({ home, connection_id, marker, integration_id: request.integration_id, settings: request.settings }, { cursor: request.cursor, by, own },
      cursor => pullOnce(call, run, { cursor, intent: request.intent }, source));
    // It may have waited for somebody else's pull, or been given what that one brought.
    await run.beforeEffect(); current();
    if (receipt.result.ok && run.onDeliveryScope && !call.accountRefused()) {
      run.onDeliveryScope(holdDelivery(home, call.registry, target, request, call.scope, run));
    }
    recordPull(home, target, connection_id, request.integration_id, source, receipt);
    return receipt;
  });
}

/** What is waited for through a source, and with which account. */
export interface MessagesAsked { readonly integration_id: string; readonly connection_id: string; readonly service_id: string; readonly settings?: Readonly<Record<string, string>>; readonly partitionId: string }
/**
 * Pulls what is new of it for one of the Assistant's waits (`by`), along with everybody else who takes it (S-97). `may` throws where the Assistant may not use that account
 * for it: asked before the request goes out, as it returns and before anything is handed over. `first`: it begins to wait, and hears what was there already.
 */
export async function pullMessages(options: ConnectorSourcePortOptions, { integration_id, connection_id, service_id, settings, partitionId }: MessagesAsked, { cursor, by, first }: { readonly cursor: unknown; readonly by: string; readonly first?: boolean },
  { signal, may }: { readonly signal: AbortSignal; may(): void }): Promise<ConnectorPullReceipt> {
  const { home } = options, current = () => { signal.throwIfAborted(); may(); };
  const run: SourceRun = { signal, current, beforeEffect: async () => current(), retainProvider: () => undefined };
  const account = () => withConnectorConnections(home, store => {
    const row = store.get(connection_id);
    return row && row.service_id === service_id && usableAccount(home, store, row) ? row : null;
  }, true) ?? null;
  return withAccountSource(options, { service_id, record: connection_id, partitionId, account }, { integration_id, ...(settings ? { settings } : {}) }, run, () => refusal(integration_id), async call => {
    const receipt = await takeMessages({ home, connection_id, marker: call.marker, integration_id, settings }, { cursor, by, own: first },
      from => pullOnce(call, run, { cursor: from, ...(first ? { intent: { sync_mode: "first_read" } } : {}) }, first ? "first_read" : undefined));
    current();
    return receipt;
  });
}

/**
 * One file of an item, from the service to the plugin's own files (`saveAttachment`). The provider only says where it is; the Host asks for
 * it on the declared origins with the account's credential, exactly as any source request (S-57, S-95), and hands `receive` the file as it
 * arrives. The plugin and the provider never see the bytes on the way.
 */
async function saveAccountAttachment(options: ConnectorSourcePortOptions, target: PluginConnectionTarget,
  request: Parameters<NonNullable<PluginConnectorPort["saveAttachment"]>>[1], run: SourceRun, receive: AttachmentReceiver): Promise<{ byte_length: number }> {
  const unbound = (): never => { throw connectorSourcePullErrors.account_unavailable("No usable account is bound to the source", { key: "workbench.connectors.error.source-unbound" }); };
  return withAccountSource<{ byte_length: number }>(options, boundTo(options.home, target), request, run, unbound, async ({ connection_id, driver, signal, scope, control, current, provider, accountRefused }) => {
    const { attachment } = driver;
    if (!attachment) throw connectorSourcePullErrors.integration_unavailable("Source has no attachments", { key: "workbench.connectors.error.source-unavailable" });
    const location = checkedLocation(await provider(() => attachment.call(driver, { item_id: request.item_id, attachment_id: request.attachment_id }, control))
      .catch((error: unknown) => { if (accountRefused() && error instanceof ActionError && error.code === "connector.source_pull.provider_failed") return unbound(); throw error; }));
    if ("refused" in location) return unbound();
    const kept = async () => { await run.beforeEffect(); current(); if (!scope.live()) throw sourceStopped(); };
    await kept();
    let saved: { byte_length: number } | undefined;
    if ("content_base64" in location) saved = await receive(givenContent(location.content_base64), kept);
    else {
      const { url, json_field } = location;
      const response = await sourceRequestsForScope(options.home, scope, connection_id, options.requests).request({
        url: new URL(url), method: "GET", headers: {}, signal, current: control.current, beforeEffect: control.beforeEffect,
        async receive(body, secrets) {
          const file = json_field ? base64Field(body, json_field.name, json_field.encoding) : body;
          saved = await receive(withoutCredentials(file, secrets), kept);
        } });
      if (response.status === 404 || response.status === 410) throw attachmentGone();
      if (response.status === 401) return unbound();
      if (!saved) throw connectorSourcePullErrors.attachment_refused("Service refused the attachment", { key: "workbench.connectors.error.attachment-refused", args: { status: response.status } }, { status: response.status });
    }
    return saved;
  });
}

const attachmentGone = () => connectorSourcePullErrors.attachment_gone("Attachment no longer exists at the service", { key: "workbench.connectors.error.attachment-gone" });

/** What the provider's code answered, held to the contract: the address goes through the same origin check as every request after this. */
function checkedLocation(value: SourceAttachmentLocation | null): SourceAttachmentLocation {
  if (value === null) throw attachmentGone();
  const text = (one: unknown): one is string => typeof one === "string" && one.length > 0;
  if (value && typeof value === "object") {
    if ("refused" in value && value.refused === "needs_auth") return { refused: "needs_auth" };
    if ("content_base64" in value && typeof value.content_base64 === "string") return { content_base64: value.content_base64 };
    if ("url" in value && text(value.url) && URL.canParse(value.url)) {
      const { url, json_field } = value;
      if (json_field === undefined) return { url };
      if (json_field && text(json_field.name) && (json_field.encoding === "base64" || json_field.encoding === "base64url")) return { url, json_field: { name: json_field.name, encoding: json_field.encoding } };
    }
  }
  throw connectorSourcePullErrors.provider_invalid("Invalid attachment location", { key: "workbench.connectors.error.source-failed" });
}

export function accountSources(options: ConnectorSourcePortOptions): Omit<PluginConnectorPort, "configure" | "pullConfigured"> {
  const { home } = options;
  return {
    async catalog() {
      const registry = await options.registry();
      return registry.listIntegrations("source", options.partitionId).flatMap(({ declaration: { integration_id, service_id, setup, title, presentation, only_messages } }) => {
        const service = registry.connectionService(service_id);
        if (!service || only_messages || (!setup && !acceptsAccounts(service))) return [];
        const { word } = service;
        return [{ ...catalogLabel(service), service_id, integration_id, category: service.declaration.category, presentation,
          title: word(title ?? service.declaration.title),
          ...(setup ? { setup: { target: setup.target, fields: setup.fields.map(field => ({ ...field, label: word(field.label) })),
            presets: setup.presets?.map(item => ({ id: item.id, values: item.values, label: word(item.label),
              group: item.group && word(item.group), limitations: item.limitations?.map(word) })) } } : {}) }];
      });
    },
    async open(service_id, integration_id) {
      const registry = await options.registry();
      requireAccountSource(registry, integration_id, service_id);
      return (await registry.bind(integration_id, "source", noAccount("-"), undefined, options.partitionId)).signal_adapter.adapter;
    },
    pull(target, request, run) {
      return pullAccountSource(options, target, request, run);
    },
    async verifyDelivery(target, request, run) {
      const registry = await options.registry();
      await run.beforeEffect();
      const scope = registry.sourceAccount(request.integration_id, target.project_id);
      if (!scope) throw sourceStopped();
      holdDelivery(home, registry, target, request, scope, run, request.delivery_scope);
    },
    saveAttachment(target, request, run, receive) {
      return saveAccountAttachment(options, target, request, run, receive);
    },
    async adapt(target, integration_id, event) {
      const registry = await options.registry();
      requireAccountSource(registry, integration_id, target.service_id);
      const adapter = (await registry.bind(integration_id, "source", noAccount(target.record_key!), undefined, target.project_id ?? undefined)).signal_adapter;
      return adapter.toSignalDraft(event, { project_id: target.project_id!, source_id: target.record_key! });
    },
    async accounts(service_ids) {
      const registry = await options.registry();
      const pullable = new Set(registry.listIntegrations("source", options.partitionId)
        .filter(({ declaration }) => !declaration.setup && !declaration.only_messages && acceptsAccounts(registry.connectionService(declaration.service_id)))
        .map(entry => entry.declaration.service_id));
      const bound = hasConnectorsStore(home)
        ? withConnectorConnections(home, store => new Set(service_ids.filter(id => pullable.has(id) && store.list(id).some(row => row.enabled
          && supportsAccountSource(row)
          && shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) === "connected"))), true) ?? new Set<string>()
        : new Set<string>();
      return Object.fromEntries(service_ids.map(id => {
        const service = registry.connectionService(id);
        return [id, { bound: bound.has(id), pullable: pullable.has(id), title: service ? service.word(service.declaration.title) : id }];
      }));
    },
  };
}

const failures: Record<ConnectorFailureKind, true> = {
  needs_auth: true, configuration: true, network: true, provider: true, rate_limited: true, stale_history: true,
};
const outcomes: Record<PollDetails["outcome"], true> = {
  completed: true, partial: true, failed: true, cancelled: true, reconciliation_required: true,
};

function validPollDetails(details: PollDetails): boolean {
  if (!isRecord(details) || typeof details.outcome !== "string" || !Object.hasOwn(outcomes, details.outcome)
    || typeof details.requirement_met !== "boolean" || !isRecord(details.budget)
    || !Array.isArray(details.receipts) || !Array.isArray(details.warnings)
    || details.error_code !== undefined && typeof details.error_code !== "string"
    || details.recovery !== undefined && details.recovery !== "fix_configuration" && details.recovery !== "retry") return false;
  for (const receipt of details.receipts) if (!isRecord(receipt)) return false;
  for (const warning of details.warnings) if (typeof warning !== "string") return false;
  return true;
}

/** A driver's answer is plugin output. Validate it before recording a failure, treating a page as empty or writing evidence. */
export function assertProviderEvents(result: ConnectorPullReceipt["result"], messages: readonly PluginMessageDeclaration[] = []): void {
  const invalid = () => connectorSourcePullErrors.provider_invalid("Invalid source pull result", { key: "workbench.connectors.error.source-failed" });
  if (!isRecord(result) || typeof result.ok !== "boolean" || result.details !== undefined && !validPollDetails(result.details)) throw invalid();
  if (!result.ok) {
    if (result.mode !== "live" || typeof result.failure !== "string" || !Object.hasOwn(failures, result.failure) || typeof result.message !== "string"
      || result.action !== undefined && typeof result.action !== "string"
      || result.http_status !== undefined && !Number.isInteger(result.http_status)
      || result.retry_after_at !== undefined && typeof result.retry_after_at !== "string") throw invalid();
    return;
  }
  if ((result.mode !== "live" && result.mode !== "fixture") || !Object.hasOwn(result, "cursor_after")
    || result.more !== undefined && typeof result.more !== "boolean" || !Array.isArray(result.events)) throw invalid();
  const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const when = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
  // The change register keeps what it says of a thing (S-97): only the kinds and the words the plugin declared.
  const tells = (message: unknown) => message === undefined || isRecord(message) && text(message.id) && (message.what === undefined || message.what === "made" || message.what === "gone") && (message.revision === undefined || text(message.revision))
    && messages.some(({ kind, states }) => kind === message.kind && (message.state === undefined || !!states?.includes(message.state as string)));
  for (const event of result.events) {
    if (!isRecord(event) || !text(event.raw_event_id) || !text(event.provider_dedupe_id) || !isRecord(event.payload) || !tells(event.message)
      || (event.occurred_at !== null && !when(event.occurred_at)) || !when(event.observed_at) || event.evidence !== undefined
      || event.version !== undefined && typeof event.version !== "string") throw invalid();
    const body = event.material;
    if (body !== undefined && (!isRecord(body) || typeof body.text !== "string" || typeof body.content_type !== "string"
      || !isRecord(body.provenance) || body.published_at !== undefined && typeof body.published_at !== "string")) throw invalid();
  }
}

/**
 * What a pull reads (design §3): with no cursor, what the account already held when the source was first connected; with a rebuilt cursor,
 * the changes a break missed, at their own times. Neither is new work done now, so neither may count as it. Any other pull is real. The later
 * batches of either say which they go on with, since the cursor by then does not.
 */
function pullClass(cursor: unknown, intent: Readonly<Record<string, unknown>> | undefined): ObservationOwnerSourceClass | undefined {
  if (cursor === null || cursor === undefined || intent?.sync_mode === "first_read") return "first_read";
  return intent?.sync_mode === "rebuild_cursor" || intent?.sync_mode === "catch_up" ? "catch_up" : undefined;
}

/** One pull from a bound account as a work record, in the call that asked for it; what the plugin made of the events is the plugin's. */
function recordPull(home: string, target: PluginConnectionTarget, connectionId: string | null, integrationId: string, source: ObservationOwnerSourceClass | undefined,
  receipt: Pick<ConnectorPullReceipt, "driver_id" | "started_at" | "completed_at" | "result">): void {
  const live = connectorHost().observation(home), call_id = currentCallId(), { result } = receipt;
  if (!live) return;
  try {
    live.sink("connections").bind({ kind: "background", entry: "background", actor_id: `plugin:${target.plugin_id}`, project_id: target.project_id ?? null,
      install_id: target.install_id, ...(call_id ? { call_id } : {}) }).record({ fact: "connections.pull", outcome: result.ok ? "succeeded" : "failed",
      occurred_at: receipt.started_at, ...(source ? { source_class: source } : {}),
      subjects: [{ kind: "source", id: target.record_key ?? "" }, ...(connectionId ? [{ kind: "connection", id: connectionId }] : [])],
      detail: { integration_id: integrationId, driver_id: receipt.driver_id, mode: result.mode, completed_at: receipt.completed_at,
        ...(result.ok ? { events: result.events.length } : { failure: result.failure }) } });
  } catch (error) { hostLog.warn("observation", "connector_pull_record_failed", error); }
}

/** Whether a source can be read with it as it is: enabled, connected, and by the service's API. */
const usableAccount = (home: string, store: ConnectorConnectionStore, row: ConnectorConnectionRecord): boolean => row.enabled && !row.disconnected_at && supportsAccountSource(row)
  && shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) === "connected";

/** The connection bound to this record's slot, when it can be used as it is: of the slot's service, enabled, connected. */
function accountOf(home: string, target: PluginConnectionTarget): ConnectorConnectionRecord | null {
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!hasConnectorsStore(home)) return null;
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return connection && connection.service_id === target.service_id && usableAccount(home, store, connection) ? connection : null;
  }, true) ?? null;
}

/** What makes an account the same account: any of these changing is the person changing it. */
const markerOf = (account: ConnectorConnectionRecord): string => [account.connection_id, account.updated_at, account.credential_ref, account.refresh_ref, account.expires_ref].join("\u0000");

export function bindingOf(account: ConnectorConnectionRecord, source_id: string, settings: Readonly<Record<string, string>> | undefined): IntegrationSourceBinding {
  const config: Record<string, unknown> = Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => !RESERVED.has(key)));
  return { source_id, connection_id: account.connection_id, credential_ref: account.credential_ref, config };
}

/** No usable account for this record: the source needs the person, as a provider answering 401 would say. Nothing was sent. */
function refusal(integration_id: string): ConnectorPullReceipt {
  const at = new Date().toISOString();
  return { receipt_id: `connector-receipt-${randomUUID()}`, driver_id: integration_id, started_at: at, completed_at: at,
    result: { ok: false, mode: "live", failure: "needs_auth", message: readWorkbenchText("workbench.connectors.error.source-unbound"), action: readWorkbenchText("workbench.connectors.error.select-source-account") } };
}

/**
 * Builds the Host-confined `SourceAccountClient` (`control.account`) for one call of `integrationId` against `connectionId`,
 * enforcing the integration's Manifest origins, credential scheme, refresh policy, and `read_methods` (C-02, C-04, S-69, S-95).
 */
export function sourceAccountClientFor(
  home: string,
  registry: ConnectorIntegrations,
  integrationId: string,
  connectionId: string,
  call: ConnectorCallControl,
  options?: { readonly partitionId?: string; readonly requests?: PluginConnectionsPortOptions },
): SourceAccountClient {
  const scope = registry.sourceAccount(integrationId, options?.partitionId);
  if (!scope) throw connectorSourcePullErrors.integration_unavailable("Source integration is unavailable", { key: "workbench.connectors.error.source-unavailable" });
  return sourceAccountClientForScope(home, scope, connectionId, call, options?.requests);
}

function sourceAccountClientForScope(
  home: string,
  scope: NonNullable<ReturnType<ConnectorIntegrations["sourceAccount"]>>,
  connectionId: string,
  call: ConnectorCallControl,
  requests?: PluginConnectionsPortOptions,
): SourceAccountClient {
  const sending = sourceRequestsForScope(home, scope, connectionId, requests);
  // A detached installation's account handle loses its grant even if the catalog now names a replacement for the same source.
  const accountCall = { ...call, current() { requireAccountGrant(scope); call.current(); } };
  const allowPost = scope.readMethods?.includes("POST") === true;
  const includeOrigin = Boolean(scope.requestService?.tenant);
  return allowPost || includeOrigin || scope.oauthRoute
    ? createDeclaredSourceAccountClient(sending, accountCall, scope.readMethods ?? ["GET", "HEAD"], includeOrigin)
    : createSourceAccountClient(sending, accountCall);
}

function sourceRequestsForScope(home: string, scope: NonNullable<ReturnType<ConnectorIntegrations["sourceAccount"]>>, connectionId: string,
  requests?: PluginConnectionsPortOptions) {
  return sourceAccountRequests(home, {
    connection_id: connectionId,
    service_id: scope.service_id,
    ...(scope.origins ? { origins: scope.origins } : {}),
    ...(scope.requestService ? { requestService: scope.requestService } : {}),
    ...(scope.readMethods ? { readMethods: scope.readMethods } : {}),
    ...(scope.readPosts ? { readPosts: scope.readPosts } : {}),
    ...(scope.oauthRoute ? { oauthRoute: scope.oauthRoute } : {}),
    install_id: scope.install_id,
    granted: permission => scope.granted(permission),
  }, requests);
}

// ---------------------------------------------------------------------------
// Connection views
// ---------------------------------------------------------------------------

function connectionViewOf(
  homeDirectory: string,
  store: ConnectorConnectionStore,
  readProtocol: <T extends ConnectorProtocolConfiguration = ConnectorProtocolConfiguration>(id: string) => T | null,
  check: ConnectorCheckObservation | null,
  row: ConnectorConnectionRecord,
) {
  const protocol = row.auth_method === "mcp" ? readProtocol<StoredMcpConfiguration>(row.connection_id) : null;
  const endpoint = agentMcpEndpoint(protocol);
  const custom = protocol?.protocol === "mcp" && protocol.transport !== "stdio" && protocol.serviceId === CUSTOM_MCP_SERVICE && row.service_id === CUSTOM_MCP_SERVICE ? protocol : undefined;
  const granted = readProtocol(row.connection_id)?.grantedScopes;
  const service = row.auth_method === "oauth" ? connectorHost().integrations.known(homeDirectory)?.connectionService(row.service_id) : undefined;
  // A permission only actions for a pasted key need is of no use to a signed-in account, and the service would not give it.
  // Only the service's declared scopes count after JSON decoding.
  const missing = service?.declaration.additional_scopes?.filter(scope => !granted?.includes(scope)
    && (!Object.hasOwn(service.actionScopes, scope) || service.actionScopes[scope]!.includes("oauth")));
  const view = { ...store.view(row), ...(missing?.length ? { missing_scopes: missing, scope_upgrade: service?.declaration.scope_upgrade } : {}), state: shownState(homeDirectory, row, store.state(row), check), ...(protocol?.protocol === "mcp" && protocol.transport === "stdio" ? { local_program: { isolated: protocol.launch.isolation !== "off" } } : {}),
    ...(row.auth_method === "mcp" ? { agent_available: Boolean(endpoint), ...(endpoint ? { mcp_endpoint: endpoint } : {}) } : {}),
    ...(custom ? { mcp_authentication: custom.mode, mcp_endpoint: custom.endpoint,
      ...(custom.signInHeader ? { mcp_sign_in_header: custom.signInHeader } : {}), ...(custom.waits ? { mcp_waits: custom.waits } : {}) } : {}),
    ...(replacedOAuthShape(row) ? { reauth_note: readWorkbenchText("workbench.connectors.error.replaced-auth") } : {}) };
  if (row.source !== "external" || !row.enabled || row.disconnected_at) return view;
  // A CLI account stays usable while the CLI configuration that verified it is still there.
  const configuration = readProtocol(row.connection_id);
  return configuration?.protocol === "cli" && configuration.serviceId === row.service_id ? view : { ...view, state: "reauth_required" as const };
}

function connectionViews(homeDirectory: string, rows: (store: ConnectorConnectionStore) => readonly ConnectorConnectionRecord[]) {
  // One read of the last checks for the whole list, not one per connection.
  return withConnectorConnections(homeDirectory, (store, readProtocol) => withConnectorObservations(homeDirectory, (observations) =>
    rows(store).map((row) => connectionViewOf(homeDirectory, store, readProtocol, observations.read(row.connection_id).check ?? null, row))), true) ?? [];
}

/** Single-pass read of all `model-api` connection views, records, observations, bindings and origins for settings rendering. */
export function readModelApiConnectorData(homeDirectory: string) {
  return withConnectorConnections(homeDirectory, (store, readProtocol) => {
    const records = store.list("model-api");
    const checks = new Map<string, ConnectorCheckObservation | undefined>();
    const refs = new Map<string | null, string>();
    const revisions = new Map<string, string>();
    const targetOrigins = new Map<string, string | null>();
    const pluginKeys: string[] = [];
    const views = records.map(row => {
      const check = lastConnectorCheck(store, row.connection_id) ?? undefined;
      checks.set(row.connection_id, check);
      if (row.credential_ref) refs.set(row.credential_ref, row.connection_id);
      if (store.pluginBindings(row.connection_id).length) pluginKeys.push(row.connection_id);
      revisions.set(row.connection_id, row.updated_at);
      targetOrigins.set(row.connection_id, store.targetOrigin(row.connection_id));
      return connectionViewOf(homeDirectory, store, readProtocol, check ?? null, row);
    });
    return { views, records, checks, refs, revisions, pluginKeys, targetOrigins };
  }, true) ?? {
    views: [], records: [], checks: new Map<string, ConnectorCheckObservation | undefined>(),
    refs: new Map<string | null, string>(), revisions: new Map<string, string>(), pluginKeys: [],
    targetOrigins: new Map<string, string | null>(),
  };
}

export function listConnectorConnectionViews(homeDirectory: string, serviceId?: string) {
  return connectionViews(homeDirectory, store => store.list(serviceId));
}

export function readConnectorConnectionView(homeDirectory: string, connectionId: string) {
  return connectionViews(homeDirectory, store => { const row = store.get(connectionId); return row ? [row] : []; })[0];
}

// ---------------------------------------------------------------------------
// Web search
// ---------------------------------------------------------------------------

/**
 * The platform's web search (specs/assistant-service-connections §8.2, §13.7; ASC-54～55): the sources a person can pick, the one
 * default, and a search through it. The sources come only from declarations (integrations of kind `web_search`) plus the built-in
 * AnySearch; nothing names a service here. A default that cannot be used stops the search with its reason and is never swapped.
 */
export const webSearchErrors = defineErrorCodes("connector.web_search", {
  source_unknown: "invalid",
  source_unusable: "unavailable",
  needs_auth: "unavailable",
  rate_limited: "rate_limited",
  // The built-in source's free quota. Not `rate_limited`: that sort says to wait and try again, and waiting is not what brings this one back.
  quota_exhausted: "unavailable",
  provider: "upstream",
  network: "upstream",
  changed: "conflict",
  query_invalid: "invalid",
}, { needs_auth: "reconnect", quota_exhausted: "reconnect" });

/** A source with no quota left is still asked: its answer is the only sign that the quota is back. */
const searchable = (view: WebSearchSourceView) => view.state === "ready" || view.state === "quota_exhausted";

interface SearchSource {
  readonly view: WebSearchSourceView;
  readonly provider: RegisteredWebSearch;
}

function searchSources(home: string, registry: ConnectorIntegrations, chosen: WebSearchDefault | null, partitionId?: string): SearchSource[] {
  const sources: SearchSource[] = [];
  const accounts = listConnectorConnectionViews(home).filter(row => row.auth_method === "token" || row.auth_method === "oauth");
  const refusals = readWebSearchQuotaRefusals(home);
  for (const provider of registry.webSearchProviders(partitionId)) {
    const { id, title } = provider;
    if (!provider.account) {
      const refused_at = refusals.get(id);
      sources.push({ provider, view: { source_id: id, kind: "builtin", title, ...(refused_at ? { state: "quota_exhausted", refused_at } : { state: "ready" }), is_default: chosen?.source_id === id } });
      continue;
    }
    const rows = accounts.filter(row => row.service_id === id);
    for (const row of rows) {
      const label = row.display_name !== id && row.display_name !== title ? row.display_name : row.account_label;
      sources.push({ provider, view: { source_id: row.connection_id, kind: "connection", service_id: id, title, account_label: label ?? null,
        state: row.enabled && row.state === "connected" ? "ready" : "needs_attention", is_default: chosen?.source_id === row.connection_id && chosen.install_id === provider.account.install_id } });
    }
    if (!rows.length) sources.push({ provider, view: { source_id: `service:${id}`, kind: "service", service_id: id, title, state: "not_connected", is_default: false } });
  }
  return sources;
}

export async function webSearchSettings(home: string, partitionId?: string): Promise<WebSearchSettingsView> {
  const registry = await connectorHost().integrations.running(home);
  const chosen = readWebSearchDefault(home);
  const sources = searchSources(home, registry, chosen, partitionId).map(entry => entry.view);
  return { default_source: chosen.source_id, default_unusable: !sources.some(view => view.is_default && view.state === "ready"), sources, last_use: readWebSearchLastUse(home) };
}

export async function setWebSearchDefault(home: string, sourceId: string, beforeEffect: () => Promise<void>, partitionId?: string): Promise<WebSearchSettingsView> {
  const registry = await connectorHost().integrations.running(home);
  await beforeEffect();
  const source = searchSources(home, registry, null, partitionId).find(({ view }) => view.kind !== "service" && view.source_id === sourceId);
  if (!source) throw webSearchErrors.source_unknown("Search source has no connected account", { key: "workbench.connectors.error.search-connect" });
  if (!searchable(source.view)) throw webSearchErrors.source_unusable("Search account is not ready", { key: "workbench.connectors.error.search-account" });
  writeWebSearchDefault(home, { source_id: sourceId, install_id: source.provider.account?.install_id ?? null });
  // No search asks the source left behind, so nothing would ever take its refusal back; chosen again, its next search says how it stands.
  for (const refused of readWebSearchQuotaRefusals(home).keys()) if (refused !== sourceId) writeWebSearchQuotaRefusal(home, refused, null);
  return webSearchSettings(home, partitionId);
}

interface SearchInput { query: string; count?: number }
interface SearchCall {
  readonly signal: AbortSignal; readonly audience: string; readonly partitionId?: string; beforeEffect(): Promise<void>;
}

/** ASC-55: the Host wakes the provider asynchronously. Capture the choice and its account revision before that wait. */
export function prepareWebSearch(home: string, input: SearchInput, call: SearchCall) {
  const chosen = readWebSearchDefault(home);
  const account = withConnectorConnections(home, store => store.get(chosen.source_id), true);
  const revision = account?.updated_at;
  return { service: account?.service_id, run: () => runWebSearch(home, input, call, chosen, revision) };
}

/** Resolve the advertised provider once. Its account, instance and caller must still be current when the result is recorded. */
async function runWebSearch(home: string, input: SearchInput, call: SearchCall, chosen: WebSearchDefault, revision: string | undefined): Promise<WebSearchQueryResponse> {
  const query = input.query;
  if (!query.trim()) throw webSearchErrors.query_invalid("Empty search query", { key: "workbench.connectors.error.search-empty" });
  call.signal.throwIfAborted();
  const registry = await connectorHost().integrations.running(home);
  const selected = searchSources(home, registry, chosen, call.partitionId).find(({ view }) => view.is_default);
  if (!selected || !searchable(selected.view)) throw webSearchErrors.source_unusable("Default web search source is unavailable", { key: "workbench.connectors.error.search-default" });
  const { view: source, provider } = selected;
  await call.beforeEffect();
  call.signal.throwIfAborted();
  const limit = provider.max_query_characters;
  if (limit !== undefined && [...query].length > limit) {
    throw webSearchErrors.query_invalid("Query exceeds the search provider limit", { key: "workbench.connectors.error.search-limit", args: { source: source.title, limit } });
  }
  const driver = await provider.resolve();

  async function search(signal: AbortSignal): Promise<WebSearchQueryResponse> {
    const scope = provider.account;
    // The account is read before the stop signal: a change to it aborts the request too (connector.request.changed), and the search
    // says that change as its own (connector.web_search.changed), not as the request's generic stop.
    const current = () => {
      if (scope) {
        if (!scope.live()) throw webSearchErrors.source_unusable("Web search provider stopped or changed", { key: "workbench.connectors.error.search-changed" });
        requireAccountGrant(scope);
        const row = withConnectorConnections(home, store => store.get(source.source_id), true);
        if (!row || row.service_id !== provider.id || !row.enabled || row.disconnected_at || row.updated_at !== revision) throw webSearchErrors.changed("Search account changed during query", { key: "workbench.connectors.error.search-again" });
      }
      signal.throwIfAborted();
    };
    const lifetime = createExecutionLifetime({ signal, ...(scope ? { watch: { check: current, subscribe: changed => connectorHost().onPermissionRevoked(home, changed) } } : {}) });
    const check = () => { current(); lifetime.assertActive(); };
    const control = { signal: lifetime.signal, current: check, beforeEffect: async () => { check(); await call.beforeEffect(); check(); } };
    try {
      await control.beforeEffect();
      const client = scope ? sourceAccountClientForScope(home, scope, source.source_id, control) : undefined;
      let accountUnauthorized = false, accountUnavailable = false;
      const account: SourceAccountClient | undefined = client && { ...client, async request(request) {
        try {
          const response = await client.request(request);
          if (response.status === 401) accountUnauthorized = true;
          return response;
        } catch (error) {
          if (error instanceof ActionError && error.code === "connector.plugin_requests.connection_unavailable") accountUnavailable = true;
          throw error;
        }
      } };
      let outcome: WebSearchReaderResult;
      try {
        outcome = await lifetime.wait(driver.search({ query, count: input.count ?? 5 }, { ...control, ...(account ? { account } : {}) }));
      } catch (error) {
        await control.beforeEffect();
        if (!scope && isProxyConfigurationError(error)) throw error;
        throw webSearchErrors.network("Web search provider unreachable", { key: "workbench.connectors.error.search-network", args: { source: source.title } });
      }
      await control.beforeEffect();
      if (accountUnavailable) throw webSearchErrors.needs_auth("Search account unavailable", { key: "workbench.connectors.error.search-reconnect", args: { source: source.title } });
      if (outcome?.ok === false) {
        // Only the Host's own HTTP exchange can change the account's authorization state (C-02).
        if (accountUnauthorized && outcome.kind === "needs_auth" && revision !== undefined) {
          rememberConnectorCheck(home, source.source_id, { at: new Date().toISOString(), revision, outcome: "failed", authorization: "required", code: SEARCH_AUTH_REFUSED });
        }
        // Kept for the built-in source only: an account may be topped up or given a new key at any time, and its own page says how it stands.
        // Not once the person has moved to another source while this search was out.
        if (!scope && outcome.kind === "quota_exhausted" && readWebSearchDefault(home).source_id === source.source_id) writeWebSearchQuotaRefusal(home, source.source_id, new Date().toISOString());
        throw searchFailure(source, outcome);
      }
      if (outcome?.ok !== true || !Array.isArray(outcome.results)) throw webSearchErrors.provider("Invalid web search results", { key: "workbench.connectors.error.search-invalid", args: { source: source.title } });
      const results = outcome.results.map(row => {
        if (typeof row?.title !== "string" || typeof row.url !== "string" || !/^https?:\/\//iu.test(row.url) || typeof row.snippet !== "string") {
          throw webSearchErrors.provider("Invalid web search results", { key: "workbench.connectors.error.search-invalid", args: { source: source.title } });
        }
        return { title: row.title, url: row.url, snippet: row.snippet, ...(typeof row.site === "string" ? { site: row.site } : {}),
          ...(typeof row.published === "string" ? { published: row.published } : {}) };
      });
      const used = { source_id: source.source_id, title: source.title, ...(scope ? { service_id: provider.id, account_label: source.account_label ?? null } : {}) };
      const searched_at = new Date().toISOString();
      writeWebSearchLastUse(home, { ...used, account_label: used.account_label ?? null, used_at: searched_at, audience: call.audience });
      if (source.state === "quota_exhausted") writeWebSearchQuotaRefusal(home, source.source_id, null);
      return { source: used, results, searched_at };
    } finally { lifetime.dispose(); }
  }
  return provider.account ? withConnectorRequest(home, source.source_id, call.signal, search) : search(call.signal);
}

function searchFailure(source: WebSearchSourceView, failure: Extract<WebSearchReaderResult, { ok: false }>) {
  if (failure.kind === "needs_auth") {
    return webSearchErrors.needs_auth("Search provider refused the key", { key: "workbench.connectors.error.search-key", args: { source: source.title } });
  }
  if (failure.kind === "quota_exhausted" && source.kind === "builtin") {
    return webSearchErrors.quota_exhausted("Built-in search free quota exhausted", { key: "workbench.connectors.error.search-free-quota" });
  }
  if (failure.kind === "rate_limited") {
    const retry = Date.parse(failure.retryAfterAt ?? "");
    return webSearchErrors.rate_limited("Search provider rate limit reached", Number.isFinite(retry)
      ? { key: "workbench.connectors.error.search-retry-at", args: { source: source.title, time: formatDate(new Date(retry).toISOString(), "datetime-with-seconds", requestDateTimeLocale()) } }
      : { key: "workbench.connectors.error.search-rate", args: { source: source.title } });
  }
  if (failure.status === 402 || failure.kind === "quota_exhausted") return webSearchErrors.provider("Insufficient search provider balance", { key: "workbench.connectors.error.search-balance", args: { source: source.title } });
  if (failure.kind === "network") return webSearchErrors.network("Web search provider unreachable", { key: "workbench.connectors.error.search-network", args: { source: source.title } });
  return webSearchErrors.provider("Web search failed", { key: "workbench.connectors.error.search-failed", args: { source: source.title } });
}

// ---------------------------------------------------------------------------
// Connection ready checker
// ---------------------------------------------------------------------------

type Checker = NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]>[number];
type ReadyParams = { connection_id: string; expected_account: ConnectorCheckObservation["account"] | null; required_actions: ExactActionReference[] };
type ReadConnections = (scope: ConnectorSetupCheckScope, signal?: AbortSignal) => Promise<{ connections: ManagedConnectorView[]; paused: boolean }>;
/** The shape a model reads with every round; how long each may be is `validParams`' to say. */
const string = { type: "string" };
const params = { type: "object", properties: {
  connection_id: string,
  expected_account: { anyOf: [{ type: "null" }, { type: "object", properties: { login: string, account_id: string }, required: ["login"] }] },
  required_actions: { type: "array", minItems: 1, maxItems: 32, items: { type: "object", properties: {
    capability_id: string, provider_id: string,
  }, required: ["capability_id", "provider_id"] } },
}, required: ["connection_id", "expected_account", "required_actions"] };

/** Watches existing owner facts; it never repairs, enables, checks a remote account or calls a business action. */
export function connectorReadyChecker(read: ReadConnections): Checker {
  const connection = (scope: ConnectorSetupCheckScope, rows: ManagedConnectorView[], input: ReadyParams) => {
    const row = rows.find(entry => entry.connection_id === input.connection_id);
    if (row && "project_id" in row && row.project_id !== scope.project_id) throw new ActionError("actions.forbidden", "Connection belongs to another project", { text_key: "workbench.connectors.error.project-mismatch" });
    return row;
  };
  return { id: "molis.connection-ready", params,
    checkParams: input => validParams(input) ? undefined : params.required.map(field => `$.${field}`).join(", "),
    authorize: async (scope, input) => {
      if (!connection(scope, (await read(scope)).connections, input as ReadyParams)) throw new ActionError("actions.forbidden", "Selected connection cannot be verified in this work", { text_key: "workbench.connectors.error.not-visible" });
    },
    read: async (scope, input, signal) => {
      const expected = input as ReadyParams, result = await read(scope, signal);
      signal.throwIfAborted();
      const row = connection(scope, result.connections, expected), source = { ref: `connector:${expected.connection_id}` };
      const pending = (note: string) => ({ status: "pending" as const, source, note });
      if (!row) return { status: "failed", source, note: readWorkbenchText("workbench.connectors.error.wait-removed") };
      if (result.paused) return pending(readWorkbenchText("workbench.connectors.ready.paused"));
      const status = row.status;
      if (!row.enabled || status.configuration.state !== "complete" || status.connectivity.state !== "connected") return pending(readWorkbenchText("workbench.connectors.ready.needs-check"));
      const check = status.connectivity.last_check;
      if (!status.connectivity.current || check?.outcome !== "connected") return pending(readWorkbenchText("workbench.connectors.ready.check-pending"));
      if (expected.expected_account) {
        const account = check.account, wanted = expected.expected_account;
        if (!account || (wanted.account_id ? account.account_id !== wanted.account_id : account.login !== wanted.login)) return pending(readWorkbenchText("workbench.connectors.ready.account-mismatch"));
      }
      if (!expected.required_actions.every(ref => status.capabilities.entries.some(entry => sameActionReference(entry, ref) && entry.available))) return pending(readWorkbenchText("workbench.connectors.ready.capabilities-missing"));
      return { status: "satisfied", source, note: readWorkbenchText("workbench.connectors.ready.satisfied") };
    } };
}

function validParams(input: unknown): input is ReadyParams {
  if (!isRecord(input)) return false;
  const value = input as Record<string, unknown>, text = (entry: unknown): entry is string => typeof entry === "string" && entry.length > 0 && entry.length <= 300;
  if (Object.keys(value).length !== 3 || typeof value.connection_id !== "string" || !/^[a-z0-9-]{1,100}$/.test(value.connection_id)) return false;
  const account = value.expected_account;
  if (account !== null) {
    if (!isRecord(account)) return false;
    const fields = account as Record<string, unknown>;
    if (!text(fields.login) || Object.keys(fields).some(key => !["login", "account_id"].includes(key)) || fields.account_id !== undefined && !text(fields.account_id)) return false;
  }
  return Array.isArray(value.required_actions) && value.required_actions.length > 0 && value.required_actions.length <= 32 && value.required_actions.every(entry => {
    if (!isRecord(entry)) return false;
    const ref = entry as Record<string, unknown>;
    return Object.keys(ref).length === 2 && text(ref.capability_id) && text(ref.provider_id);
  });
}
