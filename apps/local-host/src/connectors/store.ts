import { type ActionCallContext, ActionError, type ActionHandlerBinding, type ActionReference, type ActionView, actionReachesAudience, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { type ConnectorCallObservation, type ConnectorCheckObservation, type ConnectorConnectionRecord, type ConnectorConnectionState, type ConnectorConnectionStatus, type ConnectorObservations, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { hostLog } from "../host-log.js";
import { readWorkbenchText, resolveActionErrorText } from "../ui-error-words.js";
import { type FailureClass, currentConnectorNoticeCallbacks, lastConnectorCheck, replacedOAuthShape, withConnectorConnections, withConnectorObservations } from "./store-lifecycle.js";

export { assertConnectorText, connectorLinks, connectorWords, literalConnectorWord, platformConnectorWords, type ConnectorTextSource, type ConnectorWordReader } from "../integration-declarations.js";
export {
  CONNECTOR_AUTH_TTL_MS, CONNECTOR_CONNECTIONS_SCHEMA, CONNECTOR_PROTOCOLS_SCHEMA, type ConnectorAuthorizationSession,
  type ConnectorBindingKey, type ConnectorConnectionSecrets, ConnectorConnectionStore, type ConnectorProtocolConfiguration,
  ConnectorProtocolStore, type ConnectorTokenInput, type ConnectorsDatabase, type PluginBindingTarget, cliConnectionRevisions,
  connectionAuthorizationOf, forgetPluginBindings, hasPluginBindings, inConnectorTransaction, isPluginBindingScope,
  normalizeConnectorTokenInput, parsePluginBindingScope, pluginBindingErrors, pluginBindingScope, projectBindingsWhere,
} from "./store-connections.js";
export {
  CONNECTORS_BASELINE, CONNECTORS_HOME_TABLES, CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID, CONNECTOR_MCP_CAPABILITY_PREFIX,
  CONNECTOR_OBSERVATIONS_SCHEMA, CUSTOM_MCP_SERVICE, EXTERNAL_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION,
  type ConnectorNoticeCallbacks, ConnectorObservationStore, type FailureClass, type LocalMcpSetupInput, REPLACED_OAUTH_NOTE,
  apiOAuthConnectionId, authorizationInput, boundToCallingPlugin, closeConnectorResources, connectionAccess, connectionEffectGuard,
  connectorBindingUseId, connectorChangeMark, connectorProtocolSecrets, connectorRequestErrors, createSerializedQueue,
  forgetConnectorPluginBindings, hasConnectorPluginBindings, hasConnectorsStore, invalidateConnectorBindingRequests,
  invalidateConnectorRequests, isMcpToolCapability, lastConnectorCheck, localSetupInput, mcpInputFingerprint,
  onConnectorResourcesClose, readConnectorsStore, registerConnectorNoticeCallbacks, replacedOAuthShape, requireConnectionForCaller,
  subscribeConnectorChanges, untilAborted, withConnectorConnections, withConnectorObservations, withConnectorProtocols,
  withConnectorRequest, withConnectorsStore,
} from "./store-lifecycle.js";

/** Whether `caller` holds audience, permissions, and optional allowlist access for `view`. */
export function actionAllowedForCaller(view: ActionView, caller: ActionCallContext): boolean {
  return actionReachesAudience(view.action, caller.audience)
    && view.action.permissions.every(permission => caller.permissions.includes(permission))
    && (!caller.allowed_actions || caller.allowed_actions.some(ref => ref.capability_id === view.capability_id && (!ref.provider_id || ref.provider_id === view.provider.provider_id)));
}

/**
 * What a check says about the connection itself. A model provider's check (`subject`) speaks for the key when it passed or the key was
 * refused, leaving provider-side model or address faults out of the connection's own status.
 */
function connectionCheck(check: ConnectorCheckObservation | undefined): ConnectorCheckObservation | undefined {
  return !check?.subject || check.outcome === "connected" || check.authorization === "required" ? check : undefined;
}

/** Only owner facts and the actual caller's directory determine this view. */
export function projectConnectorStatus(input: {
  revision: string; configured: boolean; enabled: boolean; active: boolean; source: string;
  observations: ConnectorObservations; actions: readonly ActionView[]; caller: ActionCallContext;
  noAuthentication: boolean; live?: boolean; now?: number;
}): ConnectorConnectionStatus {
  const { observations, revision, actions, caller, active } = input;
  const last = connectionCheck(observations.check);
  const check = last?.revision === revision ? last : undefined;
  const failing = observations.call?.revision === revision && observations.call.failures ? observations.call : undefined;
  const run = failing?.failure_class === "unavailable" && failing.outcome === "unknown" && failing.failures === 1 ? undefined : failing?.failure_class;
  const recentCall = failing ?? (observations.call?.revision === revision && (!check || observations.call.at > check.at) ? observations.call : undefined);
  const connectivity = !active ? "disconnected" : input.live === false ? check?.outcome === "failed" ? "failed" : "disconnected"
    : recentCall ? run === "unavailable" ? "failed" : recentCall.outcome === "unknown" ? "unknown" : "connected" : check?.outcome ?? (input.live ? "connected" : "unchecked");
  const authorized = (view: ActionView) => actionAllowedForCaller(view, caller);
  const entries = actions.map(view => ({
    capability_id: view.capability_id, provider_id: view.provider.provider_id,
    title: view.action.title, operation: view.operation, input_schema: view.action.input_schema, permissions: view.action.permissions,
    available: view.availability.available && authorized(view) && connectivity === "connected",
    ...(!view.availability.available ? { reason: resolveActionErrorText(view.availability) ?? view.availability.reason }
      : !authorized(view) ? { reason: readWorkbenchText("common.error.forbidden") }
      : !active ? { reason: readWorkbenchText("workbench.connectors.error.disconnected") }
      : connectivity !== "connected" ? { reason: readWorkbenchText("workbench.connectors.error.check-required") } : {}),
  }));
  const callable = entries.filter(entry => entry.available).length, granted = actions.filter(authorized).length;
  return {
    configuration: { state: input.configured ? "complete" : "incomplete", enabled: input.enabled, revision, source: input.source },
    connectivity: {
      state: connectivity, source: input.live !== undefined ? "connection-owner-live" : recentCall ? "business-call" : "connection-check",
      ...(recentCall || check ? { observed_at: recentCall?.at ?? check!.at } : {}),
      ...(last ? { last_check: last, current: last.revision === revision && active } : {}),
      ...(check?.outcome === "failed" && check.retry_at && connectivity === "failed" && Date.parse(check.retry_at) > (input.now ?? Date.now()) ? { retry_at: check.retry_at } : {}),
    },
    authorization: {
      service: {
        state: input.noAuthentication ? "not-required" : run === "denied" || run === "reauth" ? "required" : check?.authorization ?? (input.live ? "verified" : "unknown"),
        scopes: check?.scopes ?? null, scope_state: check?.scopes ? "reported" : "unknown",
      },
      work: {
        state: !actions.length ? "unknown" : granted === actions.length ? "allowed" : granted ? "partial" : "blocked",
        missing_permissions: [...new Set(actions.flatMap(view => view.action.permissions.filter(permission => !caller.permissions.includes(permission))))],
        source: "current-caller-authority", note: readWorkbenchText("workbench.connectors.status.work-note"),
      },
    },
    capabilities: {
      state: !entries.length ? "none-discovered" : callable === entries.length ? "callable" : callable ? "partial" : "blocked",
      entries, coverage: "direct-connection-actions", note: readWorkbenchText("workbench.connectors.status.capabilities-note"),
    },
    ...(observations.call ? { last_call: { ...observations.call, current_revision: observations.call.revision === revision } } : {}),
  };
}

export type RunFields = Pick<ConnectorCallObservation, "failures" | "failing_since" | "failure_class">;

/** Outcome of one connection use for failure-run tracking (`ASC-53`, `ASC-58`). */
export type ConnectionUse = { kind: "succeeded" | "ended" | "skipped" } | { kind: "failed"; failure_class: FailureClass };

const SUCCEEDED = { kind: "succeeded" } as const, ENDED = { kind: "ended" } as const, SKIPPED = { kind: "skipped" } as const;
const failed = (failure_class: FailureClass): ConnectionUse => ({ kind: "failed", failure_class });

/** A service's answer to a request sent with the connection's credential (after any refresh and the read resends). */
export function useOfStatus(status: number): ConnectionUse {
  if (status === 429) return SKIPPED;
  if (status === 401 || status === 403) return failed("denied");
  if (status >= 500) return failed("unavailable");
  return status >= 400 ? ENDED : SUCCEEDED;
}

const UNAVAILABLE = new Set(["connector.plugin_requests.timeout", "connector.plugin_requests.upstream", "connector.read.unreachable"]);

function useOfMcp(details: Readonly<Record<string, unknown>> | undefined): ConnectionUse {
  if (typeof details?.http_status === "number") return useOfStatus(details.http_status);
  if (typeof details?.jsonrpc_code === "number") return ENDED;
  return failed("unavailable");
}

/** A request that threw. A refused refresh (`reauth`) is found by the caller, which knows whether the mark was there before. */
export function useOfError(error: unknown): ConnectionUse {
  if (error instanceof ActionError) {
    if (UNAVAILABLE.has(error.code)) return failed("unavailable");
    if (error.code === "connector.mcp.provider" || error.code === "actions.outcome_unknown") return useOfMcp(error.details);
    if (error.code === "connector.mcp.authorization" || error.code === "connector.read.refused") return failed("denied");
    if (error.code === "connector.read.answered") return ENDED;
    return SKIPPED;
  }
  return error instanceof Error && error.name === "TimeoutError" ? failed("unavailable") : SKIPPED;
}

const RUN_GAP_MS = 24 * 60 * 60 * 1000;

export function nextRun(previous: ConnectorCallObservation | undefined, revision: string, use: ConnectionUse, at: string): RunFields {
  const run = previous?.revision === revision && previous.failures && previous.failing_since && previous.failure_class
    && Date.parse(at) - Date.parse(previous.at) <= RUN_GAP_MS
    ? { failures: previous.failures, failing_since: previous.failing_since, failure_class: previous.failure_class } : undefined;
  if (use.kind === "skipped") return run ?? {};
  if (use.kind !== "failed") return {};
  return run?.failure_class === use.failure_class ? { ...run, failures: run.failures + 1 } : { failures: 1, failing_since: at, failure_class: use.failure_class };
}

export const inRun = (observation: ConnectorCallObservation | undefined, revision: string): boolean =>
  observation?.revision === revision && Boolean(observation.failures);

/** R8 product preset (ASC-58): at least ten minutes between the first and latest failure of an unreachable service. */
const UNAVAILABLE_SPAN_MS = 10 * 60 * 1000;

export function remindable(run: RunFields, at: string): boolean {
  if (!run.failures || !run.failure_class || !run.failing_since) return false;
  if (run.failure_class === "reauth") return true;
  if (run.failure_class === "denied") return run.failures >= 2;
  return run.failures >= 3 && Date.parse(at) - Date.parse(run.failing_since) >= UNAVAILABLE_SPAN_MS;
}

export function afterPassedCheck(observation: ConnectorCallObservation, whileCalling = false): ConnectorCallObservation {
  if (observation.failure_class !== "reauth" && (observation.failure_class !== "unavailable" || whileCalling)) return observation;
  const { failures: _failures, failing_since: _since, failure_class: _class, ...call } = observation;
  return call;
}

/** The code a connection's last check carries while the token endpoint has refused its refresh (S-70). */
export const REFRESH_REFUSED = "connector.refresh_refused";
export const SEARCH_AUTH_REFUSED = "connector.web_search.needs_auth";

/**
 * Records a check for an active matching revision while preserving S-70 refresh-refusal marks until explicitly cleared or reconnected.
 * Passing checks also end `reauth` (and `unavailable` outside `listedBeforeCall`) runs and settle notices (ASC-58).
 */
export function rememberConnectorCheck(home: string, id: string, value: ConnectorCheckObservation, options: { clearsRefreshRefusal?: boolean; listedBeforeCall?: boolean } = {}): boolean {
  const current = withConnectorConnections(home, store => store.get(id), true);
  if (!current?.enabled || current.disconnected_at || current.updated_at !== value.revision) return false;
  const ended = withConnectorObservations(home, store => {
    const { check: last, call } = store.read(id);
    if (last?.code === REFRESH_REFUSED && last.revision === value.revision && value.code !== REFRESH_REFUSED && !options.clearsRefreshRefusal) return undefined;
    store.check(id, value);
    const after = call && value.outcome === "connected" ? afterPassedCheck(call, options.listedBeforeCall) : call;
    if (!call?.failures || after === call) return false;
    store.call(id, after!);
    return true;
  });
  if (ended === undefined) return false;
  if (ended) currentConnectorNoticeCallbacks()?.settle(home, id);
  return true;
}

/** Remembers an identity read performed immediately before commit as the connection's first check (ASC-45). */
export function rememberVerifiedAccount(home: string, id: string, account: { login: string; account_id?: string }): void {
  const row = withConnectorConnections(home, store => store.get(id), true);
  if (row) rememberConnectorCheck(home, id, { at: new Date().toISOString(), revision: row.updated_at, outcome: "connected", authorization: "verified", account });
}

type Revisioned = Pick<ConnectorConnectionRecord, "connection_id" | "updated_at">;

/** The token endpoint said no: OAuth `invalid_grant` or `invalid_client`, or HTTP 400 or 401. */
export function tokenEndpointRefused(status: number | undefined, error?: unknown): boolean {
  return status === 400 || status === 401 || error === "invalid_grant" || error === "invalid_client";
}

export function markRefreshRefused(home: string, connection: Revisioned): void {
  rememberConnectorCheck(home, connection.connection_id, { at: new Date().toISOString(), revision: connection.updated_at, outcome: "failed",
    authorization: "required", code: REFRESH_REFUSED });
}

/** A forced refresh went through: if the connection was marked, its last check now says the account is authorized again. */
export function clearRefreshRefused(home: string, connection: Revisioned): void {
  if (!refreshRefused(home, connection)) return;
  rememberConnectorCheck(home, connection.connection_id, { at: new Date().toISOString(), revision: connection.updated_at, outcome: "connected",
    authorization: "verified" }, { clearsRefreshRefusal: true });
}

/** Whether this revision of the connection had its refresh refused (S-70). */
export function refreshRefused(home: string, connection: Revisioned, check?: ConnectorCheckObservation | null): boolean {
  const last = check === undefined ? withConnectorObservations(home, store => store.read(connection.connection_id).check) : check;
  return last?.code === REFRESH_REFUSED && last.revision === connection.updated_at;
}

/** The state to show for a connection, reflecting S-70 refresh refusals, retired OAuth shapes, and refused search keys. */
export function shownState(home: string, connection: Pick<ConnectorConnectionRecord, "connection_id" | "updated_at" | "auth_method" | "service_id" | "credential_ref">,
  state: ConnectorConnectionState, check?: ConnectorCheckObservation | null): ConnectorConnectionState {
  return state === "connected" && (replacedOAuthShape(connection) || connection.auth_method === "oauth" && refreshRefused(home, connection, check)
    || check?.code === SEARCH_AUTH_REFUSED && check.revision === connection.updated_at) ? "reauth_required" : state;
}

type Caller = Parameters<ActionHandlerBinding["handle"]>[0];
type CallIdentity = Omit<ConnectorCallObservation, "at" | "revision" | "outcome" | "failures" | "failing_since" | "failure_class">;

/** Where a connection's notice opens: the connection settings of its service. */
export const connectionSettingsPath = (serviceId: string) => `/settings/connectors?connector=${encodeURIComponent(serviceId)}`;

/** Records one connection use, updating failure-run state and raising/settling assistant notices (ASC-58). */
export function recordConnectionUse(home: string, id: string, revision: string, identity: CallIdentity, outcome: ConnectorCallObservation["outcome"],
  use: ConnectionUse, always: boolean): void {
  const at = new Date().toISOString();
  const row = withConnectorConnections(home, store => store.get(id), true);
  if (!row || row.updated_at !== revision) return;
  const { previous, run } = withConnectorObservations(home, store => {
    const previous = store.read(id).call, run = nextRun(previous, revision, use, at);
    const ending = use.kind !== "skipped" && use.kind !== "failed" && previous?.revision === revision && Boolean(previous.failures);
    if (always || use.kind === "failed" || ending) store.call(id, { at, revision, outcome, ...identity, ...run });
    return { previous, run };
  });
  const notices = currentConnectorNoticeCallbacks();
  if (use.kind === "failed") {
    if (remindable(run, at)) notices?.raise(home, { connection_id: id, revision, failure_class: use.failure_class, failing_since: run.failing_since!,
      name: row.display_name, settings_path: connectionSettingsPath(row.service_id) });
  } else if (use.kind !== "skipped" && previous?.failures) notices?.settle(home, id);
}

/** Records only the attempted business operation; discovery and refusal before dispatch do not replace its receipt. */
export async function observeConnectorCall<T>(home: string, id: string, action: ActionReference, caller: Caller,
  run: (dispatched: () => void) => Promise<T>): Promise<T> {
  const revision = () => withConnectorConnections(home, store => {
    const row = store.get(id); return row?.enabled && !row.disconnected_at ? row.updated_at : undefined;
  });
  const markedBefore = () => withConnectorConnections(home, store => { const row = store.get(id); return row ? refreshRefused(home, row, lastConnectorCheck(store, id)) : false; });
  const wasMarked = markedBefore();
  return observeConnectionCall(home, id, action, caller, revision, run, (outcome, error) => {
    if (outcome === "succeeded") return { kind: "succeeded" };
    if (error === undefined) return { kind: "ended" };
    return !wasMarked && markedBefore() ? { kind: "failed", failure_class: "reauth" } : useOfError(error);
  });
}

/** Project MCP keeps its configuration in the SDK; it supplies a live revision reader instead of copying that record. */
export async function observeConnectionCall<T>(home: string, id: string, action: ActionReference, caller: Caller,
  revision: () => string | undefined | Promise<string | undefined>,
  run: (dispatched: () => void, result: (outcome: ConnectorCallObservation["outcome"]) => void) => Promise<T>,
  useOf?: (outcome: ConnectorCallObservation["outcome"], error: unknown) => ConnectionUse): Promise<T> {
  const initial = await revision();
  let dispatched = false;
  let known: ConnectorCallObservation["outcome"] | undefined;
  const settle = async (outcome: ConnectorCallObservation["outcome"], error?: unknown) => {
    if (!dispatched) return;
    await caller.beforeEffect(); caller.signal?.throwIfAborted();
    if (!initial || await revision() !== initial) throw connectorErrors["connector.connection.invalid"]("Connection changed before the result could be used", { key: "workbench.connectors.error.result-changed" });
    await caller.beforeEffect(); caller.signal?.throwIfAborted();
    const identity: CallIdentity = { action, actor_id: caller.actor_id, project_id: caller.project_id, ...(caller.call_id ? { call_id: caller.call_id } : {}) };
    try {
      if (useOf) recordConnectionUse(home, id, initial, identity, outcome, useOf(outcome, error), true);
      else withConnectorObservations(home, store => store.call(id, { at: new Date().toISOString(), revision: initial, outcome, ...identity }));
    } catch (failure) { hostLog.warn("connections", "call_observation_unwritten", failure, { connection_id: id }); }
  };
  let result: T;
  try { result = await run(() => { dispatched = true; }, outcome => { known = outcome; }); }
  catch (error) { await settle(known ?? "unknown", error).catch(() => undefined); throw error; }
  await settle(known ?? (result && typeof result === "object" && "isError" in result && result.isError === true ? "failed" : "succeeded"));
  return result;
}

export const connectionSwitchErrors = defineErrorCodes("connector.switch", {
  same_connection: "invalid", connection_missing: "not_found", service_mismatch: "invalid", target_unavailable: "conflict", consumer_unavailable: "conflict", consumer_failed: "conflict",
  consumer_unsupported: "forbidden",
});

/** Validates the two accounts for a same-service switch (S-70, S-108). */
export function switchTarget(home: string, fromId: string, toId: string): { from: ConnectorConnectionRecord; to: ConnectorConnectionRecord } {
  if (fromId === toId) throw connectionSwitchErrors.same_connection("Switch target is the current account", { key: "workbench.connectors.error.same-account" });
  return withConnectorConnections(home, store => {
    const from = store.get(fromId), to = store.get(toId);
    if (!from || !to) throw connectionSwitchErrors.connection_missing("Switch account not found", { key: "workbench.connectors.error.account-missing" });
    if (from.service_id !== to.service_id) throw connectionSwitchErrors.service_mismatch("Accounts belong to different services", { key: "workbench.connectors.error.switch-service" });
    if (shownState(home, to, store.state(to), lastConnectorCheck(store, to.connection_id)) !== "connected") throw connectionSwitchErrors.target_unavailable("Switch target is unavailable", { key: "workbench.connectors-settings.new-connection-isn-t-available-right-now-check" });
    return { from, to };
  });
}

/** The stable code of a refusal, never its words: the page says it in the person's language. */
export function refusalCode(error: unknown, fallback: (message: string, text: { key: string }) => ActionError): string {
  return error instanceof ActionError ? error.code : fallback("Account switch failed", { key: "common.error.conflict" }).code;
}

export type { ConnectorCheckObservation, ConnectorCallObservation, ConnectorObservations } from "@molis-ai/molis-work-contracts/services/connector-host";
