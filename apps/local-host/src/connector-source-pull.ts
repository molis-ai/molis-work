import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { currentCallId } from "@molis-ai/molis-work-kernel";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { PluginConnectionDescription, PluginConnectionMethod, PluginConnectionRequest, PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { ConnectorCallControl, ConnectorConnectionRecord, SourceAccountClient } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ObservationOwnerSourceClass } from "@molis-ai/molis-work-contracts/services/observation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import type { IntegrationSourceBinding, IntegrationSourceReadMethod } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { homeSqlitePath, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { createSourceAccountClient, type PluginConnectionTarget, type PluginConnectorPort, type SourceAccountPort } from "@molis-ai/molis-work-plugin-runtime";
import { lastConnectorCheck, withConnectorConnections } from "./connector-connection-store.js";
import { withConnectorRequest } from "./connector-lifecycle.js";
import { sourceAccountRequests, targetScope, type PluginConnectionsPortOptions } from "./connector-plugin-requests.js";
import { shownState } from "./connector-refresh-refusals.js";
import type { IntegrationRegistry } from "./integration-registry.js";
import { hostLog } from "./host-log.js";
import { liveObservation } from "./observation-live.js";

// The Host's side of `services.sourcePull.connector` (FI-4 step 4c-4, S-97 provisional): the account of a source is the one the person bound
// to the plugin's `per_record` slot for that source, read here and nowhere else; the integration is the Home registry's. The integration
// sends through that account only with the call's own `control.account` (S-95, C7), the same object for a driver of the Host's build and
// an installed package: the Host adds the credential, the integration never holds it. The plugin gets the events the provider returned
// and never a connection or a reference.

export const connectorSourcePullErrors = defineErrorCodes("connector.source_pull", { integration_unavailable: "invalid", connection_changed: "conflict",
  provider_failed: "unavailable", provider_invalid: "invalid" });

export interface ConnectorSourcePortOptions {
  readonly home: string;
  readonly registry: () => Promise<IntegrationRegistry>;
  /** Each service's name as the person reads it (the service directory's titles); a service without one is named by its id. */
  readonly titles?: () => Promise<ReadonlyMap<string, string>>;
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

export function createConnectorSourcePort(options: ConnectorSourcePortOptions): PluginConnectorPort {
  const { home } = options;
  const integrationOf = async (integration_id: string, service_id: string) => {
    const registry = await options.registry(), entry = registry.integration(integration_id);
    if (!entry || entry.declaration.kind !== "source" || entry.declaration.service_id !== service_id) {
      throw connectorSourcePullErrors.integration_unavailable(`集成 ${integration_id} 不是连接槽所用服务 ${service_id} 的账号来源`);
    }
    return registry;
  };
  return {
    async open(service_id, integration_id) {
      const registry = await integrationOf(integration_id, service_id);
      return (await registry.bind(integration_id, "source", noAccount("-"))).signal_adapter.adapter;
    },
    async pull(target, request, run) {
      const registry = await integrationOf(request.integration_id, target.service_id), source_id = target.record_key!;
      run.current();
      const source = pullClass(request.cursor, request.intent);
      const account = accountOf(home, target);
      if (!account) {
        const receipt = refusal(request.integration_id);
        recordPull(home, target, null, request.integration_id, source, receipt);
        return receipt;
      }
      const marker = markerOf(account);
      // Register synchronously after reading the binding, before the first wait. A slot's ABA cannot revive this controller.
      return withConnectorRequest(home, account.connection_id, run.signal, async signal => {
        const current = () => {
          signal.throwIfAborted(); run.current();
          const now = accountOf(home, target);
          if (!now || markerOf(now) !== marker) throw connectorSourcePullErrors.connection_changed("账号连接已断开或改变，请重新确认来源账号后拉取");
        };
        const integration = await registry.bind(request.integration_id, "source", bindingOf(account, source_id, request.settings), run.retainProvider, target.project_id ?? undefined);
        // The provider's driver is called directly: the call's own signal ends it, and the Host adds no clock of its own. A cancelled pull
        // answers at once even when a driver is slow to notice its signal; whatever it returns later goes nowhere.
        const driver = integration.connector_driver, started_at = new Date().toISOString();
        await run.beforeEffect(); current();
        // What the call's own checks refuse passes through as it is; anything else a driver throws is the provider's and may carry what it
        // was sent (a token, a URL with credentials), so it leaves only as a fixed failure (C-02).
        const ours = new WeakSet<object>();
        const owned = <T>(step: () => T): T => {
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
        // The account's scope is the registry's, read now for the instance this pull goes through; nothing of it comes from the integration.
        const scope = registry.sourceAccount(request.integration_id, target.project_id ?? undefined);
        if (!scope) throw connectorSourcePullErrors.integration_unavailable(`集成 ${request.integration_id} 不可用`);
        const accountClient = sourceAccountClientForScope(home, scope, account.connection_id, call, options.requests);
        const control = { ...call, account: accountClient };
        const poll = () => runWithMolisWorkHome(home, () => untilAborted(driver.poll({ cursor: structuredClone(request.cursor), intent: { ...request.intent } }, control), signal));
        // The integration stopping while the pull is out (switched off, uninstalled, its instance let go) ends the pull as the integration
        // being gone, whichever way its driver then fails or answers: nothing of the answer is kept (RAC-2463).
        const stopped = () => connectorSourcePullErrors.integration_unavailable(`集成 ${request.integration_id} 在这次拉取进行中停了，这次拉取没有采用`);
        let result: ConnectorPullReceipt["result"];
        try { result = source ? await withObservationSource(source, poll) : await poll(); }
        catch (error) {
          if (signal.aborted) throw signal.reason;
          if (error && typeof error === "object" && ours.has(error)) throw error;
          if (!scope.live()) throw stopped();
          hostLog.warn("connections", "source_pull_provider_failed", undefined, { driver_id: driver.driver_id });
          throw connectorSourcePullErrors.provider_failed("来源没有取得可信结果，这次拉取没有采用");
        }
        await run.beforeEffect(); current();
        if (!scope.live()) throw stopped();
        assertProviderEvents(result);
        const receipt: ConnectorPullReceipt = { receipt_id: `connector-receipt-${randomUUID()}`, driver_id: driver.driver_id, started_at, completed_at: new Date().toISOString(),
          result: structuredClone(result) };
        recordPull(home, target, account.connection_id, request.integration_id, source, receipt);
        return receipt;
      }, { scope_id: targetScope(target), plugin_id: target.plugin_id, slot_id: target.slot_id });
    },
    async adapt(target, integration_id, event) {
      const registry = await integrationOf(integration_id, target.service_id);
      const adapter = (await registry.bind(integration_id, "source", noAccount(target.record_key!), undefined, target.project_id ?? undefined)).signal_adapter;
      return adapter.toSignalDraft(event, { project_id: target.project_id!, source_id: target.record_key! });
    },
    async accounts(service_ids) {
      const [registry, titles] = await Promise.all([options.registry(), options.titles?.() ?? Promise.resolve(new Map<string, string>())]);
      // Pullable as the account source pulls it: the source integration whose id is the service's (the slot), not merely one for that service.
      const pullable = new Set(registry.listIntegrations("source").filter(entry => entry.declaration.integration_id === entry.declaration.service_id)
        .map(entry => entry.declaration.service_id));
      const bound = existsSync(homeSqlitePath(home, "connectors"))
        ? withConnectorConnections(home, store => new Set(service_ids.filter(id => pullable.has(id) && store.list(id).some(row => row.enabled
          && supportsAccountSource(row) && shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) === "connected"))), true) ?? new Set<string>()
        : new Set<string>();
      return Object.fromEntries(service_ids.map(id => [id, { bound: bound.has(id), pullable: pullable.has(id), title: titles.get(id) ?? id }]));
    },
  };
}

/** A provider's events are plugin code's output: each must name itself and its times and carry an object, or the whole pull is not taken. */
function assertProviderEvents(result: ConnectorPullReceipt["result"]): void {
  if (!result || typeof result !== "object") throw connectorSourcePullErrors.provider_invalid("来源没有返回可用的结果，这次拉取没有采用");
  if (!result.ok) return;
  const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const when = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
  if (!Array.isArray(result.events) || !result.events.every(event => event && typeof event === "object" && text(event.raw_event_id) && text(event.provider_dedupe_id)
    && when(event.occurred_at) && when(event.observed_at) && event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload))) {
    throw connectorSourcePullErrors.provider_invalid("来源返回的事件不符合约定，这次拉取没有采用");
  }
}

/** The pending call, or the signal's reason as soon as it is aborted. */
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  pending.catch(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

/**
 * What a pull reads (design §3): with no cursor, what the account already held when the source was first connected; with a rebuilt cursor,
 * the changes a break missed, at their own times. Neither is new work done now, so neither may count as it. Any other pull is real.
 */
function pullClass(cursor: unknown, intent: Readonly<Record<string, unknown>> | undefined): ObservationOwnerSourceClass | undefined {
  if (cursor === null || cursor === undefined) return "first_read";
  return intent?.sync_mode === "rebuild_cursor" ? "catch_up" : undefined;
}

/** One pull from a bound account as a work record, in the call that asked for it; what the plugin made of the events is the plugin's. */
function recordPull(home: string, target: PluginConnectionTarget, connectionId: string | null, integrationId: string, source: ObservationOwnerSourceClass | undefined,
  receipt: Pick<ConnectorPullReceipt, "driver_id" | "started_at" | "completed_at" | "result">): void {
  const live = liveObservation(home), call_id = currentCallId(), { result } = receipt;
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

/** The connection bound to this record's slot, when it can be used as it is: of the slot's service, enabled, connected. */
function accountOf(home: string, target: PluginConnectionTarget): ConnectorConnectionRecord | null {
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!existsSync(homeSqlitePath(home, "connectors"))) return null;
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return connection && connection.service_id === target.service_id && connection.enabled && !connection.disconnected_at
      && supportsAccountSource(connection)
      && shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) === "connected" ? connection : null;
  }, true) ?? null;
}

/** What makes an account the same account: any of these changing is the person changing it. */
const markerOf = (account: ConnectorConnectionRecord): string => [account.connection_id, account.updated_at, account.credential_ref, account.refresh_ref, account.expires_ref].join("\u0000");

function bindingOf(account: ConnectorConnectionRecord, source_id: string, settings: Readonly<Record<string, string>> | undefined): IntegrationSourceBinding {
  const config: Record<string, unknown> = Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => !RESERVED.has(key)));
  return { source_id, connection_id: account.connection_id, credential_ref: account.credential_ref, config };
}

/** No usable account for this record: the source needs the person, as a provider answering 401 would say. Nothing was sent. */
function refusal(integration_id: string): ConnectorPullReceipt {
  const at = new Date().toISOString();
  return { receipt_id: `connector-receipt-${randomUUID()}`, driver_id: integration_id, started_at: at, completed_at: at,
    result: { ok: false, mode: "live", failure: "needs_auth", message: "这个来源还没有选好可用的账号连接", action: "请在设置的“服务连接”里为这个来源选择账号" } };
}

const SOURCE_CREDENTIAL_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "private-token", "x-figma-token"]);
const SOURCE_TRANSPORT_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "upgrade", "keep-alive", "te", "trailer", "proxy-connection", "expect"]);
const SOURCE_HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/u;
const SOURCE_HEADER_VALUE_INVALID = /[^\t\x20-\x7e\x80-\xff]/u;

/**
 * Builds the Host-confined `SourceAccountClient` (`control.account`) for one call of `integrationId` against `connectionId`,
 * enforcing the integration's Manifest origins, credential scheme, refresh policy, and `read_methods` (C-02, C-04, S-69, S-95).
 */
export function sourceAccountClientFor(
  home: string,
  registry: IntegrationRegistry,
  integrationId: string,
  connectionId: string,
  call: ConnectorCallControl,
  options?: { readonly partitionId?: string; readonly requests?: PluginConnectionsPortOptions },
): SourceAccountClient {
  const scope = registry.sourceAccount(integrationId, options?.partitionId);
  if (!scope) throw connectorSourcePullErrors.integration_unavailable(`集成 ${integrationId} 不可用`);
  return sourceAccountClientForScope(home, scope, connectionId, call, options?.requests);
}

function sourceAccountClientForScope(
  home: string,
  scope: NonNullable<ReturnType<IntegrationRegistry["sourceAccount"]>>,
  connectionId: string,
  call: ConnectorCallControl,
  requests?: PluginConnectionsPortOptions,
): SourceAccountClient {
  const sending = sourceAccountRequests(home, {
    connection_id: connectionId,
    service_id: scope.service_id,
    ...(scope.origins ? { origins: scope.origins } : {}),
    ...(scope.requestService ? { requestService: scope.requestService } : {}),
    ...(scope.readMethods ? { readMethods: scope.readMethods } : {}),
    install_id: scope.install_id,
    granted: permission => scope.granted(permission),
  }, requests);
  const allowPost = scope.readMethods?.includes("POST") === true;
  const includeOrigin = Boolean(scope.requestService?.tenant);
  return allowPost || includeOrigin
    ? createDeclaredSourceAccountClient(sending, call, scope.readMethods ?? ["GET", "HEAD"], includeOrigin)
    : createSourceAccountClient(sending, call);
}

/** Source account client for integrations whose Manifest declares `read_methods` (e.g. GraphQL/RPC `POST`) or `tenant` origin. */
function createDeclaredSourceAccountClient(
  port: SourceAccountPort,
  call: ConnectorCallControl,
  readMethods: readonly IntegrationSourceReadMethod[],
  includeOrigin: boolean,
): SourceAccountClient {
  const allowed = new Set<string>(readMethods);
  const current = () => { call.signal.throwIfAborted(); call.current(); call.signal.throwIfAborted(); };
  const beforeEffect = async () => { current(); await call.beforeEffect(); current(); };
  return Object.freeze({
    async request(request: Omit<PluginConnectionRequest, "record_key" | "signal">): Promise<PluginConnectionResponse> {
      current();
      if (!request || typeof request !== "object") throw new ActionError("plugin.connections_request_invalid", "请求必须是对象");
      const method = (request.method ?? "GET") as PluginConnectionMethod;
      if (!allowed.has(method)) throw new ActionError("plugin.connections_read_only", `来源拉取只能发 ${[...allowed].join("、")} 请求`);
      if (typeof request.url !== "string" || request.url.length > 8 * 1024) throw new ActionError("plugin.connections_request_invalid", "网址必须是 8 KB 以内的文字");
      let url: URL;
      try { url = new URL(request.url); } catch { throw new ActionError("plugin.connections_request_invalid", "网址无效"); }
      if (url.protocol !== "https:" || url.username || url.password || url.hash) {
        throw new ActionError("plugin.connections_request_invalid", "只能请求不带账号密码和片段的 https 网址");
      }
      const headers: Record<string, string> = {};
      const entries = Object.entries(request.headers ?? {});
      if (entries.length > 32) throw new ActionError("plugin.connections_request_invalid", "请求头至多 32 个");
      for (const [name, value] of entries) {
        const key = name.toLowerCase();
        if (SOURCE_CREDENTIAL_HEADERS.has(key)) throw new ActionError("plugin.connections_request_invalid", `请求头 ${name} 由宿主决定：凭据只来自人绑定的账号`);
        if (SOURCE_TRANSPORT_HEADERS.has(key) || !SOURCE_HEADER_NAME.test(key)) throw new ActionError("plugin.connections_request_invalid", `不能设置请求头 ${name}`);
        if (typeof value !== "string" || value.length > 8 * 1024 || SOURCE_HEADER_VALUE_INVALID.test(value)) {
          throw new ActionError("plugin.connections_request_invalid", `请求头 ${name} 的值无效`);
        }
        headers[key] = value;
      }
      if (request.body !== undefined) {
        if (method === "GET" || method === "HEAD") throw new ActionError("plugin.connections_request_invalid", `${method} 请求不能带内容`);
        if (typeof request.body !== "string") throw new ActionError("plugin.connections_request_invalid", "请求内容必须是文字");
      }
      await beforeEffect();
      const response = await port.request({ url, method, headers, ...(request.body === undefined ? {} : { body: request.body }), signal: call.signal, beforeEffect, current });
      await beforeEffect();
      return response;
    },
    async describe(): Promise<PluginConnectionDescription> {
      current();
      const { bound, display_name, state, origin } = port.describe();
      return bound
        ? { bound, ...(display_name === undefined ? {} : { display_name }), ...(state === undefined ? {} : { state }), ...(includeOrigin && origin ? { origin } : {}) }
        : { bound };
    },
  });
}
