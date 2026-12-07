import { existsSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { ActionError, defineErrorCodes, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { overviewReaderKind } from "@molis-ai/molis-work-service-search";
import { PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionDescription, type PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { IntegrationSourceReadMethod } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorRequestService } from "@molis-ai/molis-work-contracts/services/connector-host";
import { declaredRequestService } from "./integration-registry.js";
import { pluginBindingScope, type ConnectorConnectionStore } from "./connectors/index.js";
import { homeSqlitePath } from "@molis-ai/molis-work-storage";
import { assertSourceAccountMethod, currentPluginInvocation, type PluginConnectionDispatch, type PluginConnectionsPort, type PluginConnectionTarget, type SourceAccountPort } from "@molis-ai/molis-work-plugin-runtime";
import { resolveApiConnection } from "./connector-access.js";
import { lastConnectorCheck, withConnectorConnections } from "./connector-connection-store.js";
import { withConnectorRequest } from "./connector-lifecycle.js";
import { credentialHeader, gatewayUrl } from "./connector-request-credentials.js";
import { refreshRefused, shownState } from "./connector-refresh-refusals.js";
import { inRun, useOfError, useOfStatus, type ConnectionUse } from "./connector-failure-runs.js";
import { recordConnectionUse } from "./connector-call-observation.js";
import { withConnectorObservations } from "./connector-observations.js";
import { closeProjectMcpSessions } from "./connector-mcp.js";
import { sendPublicHttps, type PublicHttpsFailure, type PublicHttpsTestServer, type PublicLookup } from "./public-https.js";

// The Host's side of a plugin's `services.connections` (S0b-2, security invariants S-57 and S-69): which account a slot is bound to, the
// credential, the origins it may reach and the transport. The runtime client (packages/plugin-runtime `createPluginConnectionsClient`)
// has already checked the call, the permission, the slot and the request's shape before anything reaches here.

export const pluginRequestErrors = defineErrorCodes("connector.plugin_requests", {
  service_unknown: "invalid", origin_refused: "forbidden", connection_unavailable: "conflict",
  private_address: "forbidden", timeout: "timeout", too_large: "too_large", upstream: "upstream",
});

/**
 * The scope an installation slot's bindings live under (connector-host `pluginBindingScope` writes every plugin scope). `install_id` is
 * the installation identity (`installIdentity`: the plugin UUID), the same in every project and after a
 * reinstall, so a binding follows the plugin until it is unbound (the uninstall gap is listed under S-57); another plugin's claim to
 * the same plugin id never reads it.
 */
export function pluginSlotScope(install_id: string): string {
  return pluginBindingScope({ install_id });
}

/** A deleted project's `per_record` bindings, of every plugin (S-57 extension X4); a Home that never saved an account has none. */
export function forgetProjectConnectionBindings(home: string, project_id: string): void {
  void closeProjectMcpSessions(home, project_id); // Its open MCP sessions close with it (C-09).
  if (existsSync(homeSqlitePath(home, "connectors"))) withConnectorConnections(home, store => store.forgetProjectBindings(project_id));
}

/** An installation's `per_record` bindings in a project it is uninstalled from (S-57 extension X4). */
export function forgetInstallationProjectBindings(home: string, install_id: string, project_id: string): void {
  if (existsSync(homeSqlitePath(home, "connectors"))) withConnectorConnections(home, store => store.forgetInstallationProjectBindings(install_id, project_id));
}

/** Every binding of one installation, in every project: its installation slot's and all its `per_record` ones (BL-596). The accounts stay. */
export function forgetInstallationBindings(home: string, install_id: string): void {
  if (existsSync(homeSqlitePath(home, "connectors"))) withConnectorConnections(home, store => store.forgetInstallationBindings(install_id));
}

/** The installations that have any plugin binding at all (BL-596); none when the Home never saved an account. */
export function installationIdsWithBindings(home: string): string[] {
  return withConnectorConnections(home, store => [...new Set(store.pluginBindings().map(binding => binding.install_id))], true) ?? [];
}

/** A target's scope: an installation slot's, or a `per_record` slot's, which is also the call's project's and the record's (S-71 provisional). */
export function targetScope(target: Pick<PluginConnectionTarget, "install_id" | "project_id" | "record_key">): string {
  return target.project_id === undefined && target.record_key === undefined ? pluginSlotScope(target.install_id)
    : pluginBindingScope({ install_id: target.install_id, project_id: target.project_id!, record_key: target.record_key! });
}

/** Response headers a plugin may see: no cookies, nothing that names the credential. */
const VISIBLE = new Set(["content-type", "content-language", "etag", "last-modified", "location", "retry-after", "cache-control", "date", "link"]);
const visibleHeader = (name: string) => VISIBLE.has(name) || name.startsWith("x-ratelimit-");
const FAILURES: Record<PublicHttpsFailure, (detail: string) => Error> = {
  private_address: detail => pluginRequestErrors.private_address(detail), timeout: detail => pluginRequestErrors.timeout(detail),
  too_large: detail => pluginRequestErrors.too_large(detail), read: detail => pluginRequestErrors.upstream(detail), redirect: detail => pluginRequestErrors.upstream(detail),
  connect: detail => pluginRequestErrors.upstream(detail),
};

export interface PluginConnectionsPortOptions {
  /** Only for tests: how names resolve, which addresses a connection may use (a local server) and that server. */
  readonly lookup?: PublicLookup;
  allowAddress?(address: string): boolean;
  readonly testServer?: PublicHttpsTestServer;
  /** Optional override for resolving a service's Manifest request profile (used in tests). */
  resolveService?(serviceId: string): ConnectorRequestService | undefined;
}

/**
 * Requests reach only the slot's service origins, exactly; a tenant's service only the origin its bound connection was pinned to when it was
 * made (BL-595), never unbound. An unbound slot sends nothing but what the plugin wrote; a bound slot whose account is gone, disabled,
 * disconnected, of another service, made for another package's installation (T-134), pinned to another origin (or, for a tenant's service, to none), or of a kind whose secret the Host
 * cannot send, is refused rather than sent without it. The person's credential is added here and nowhere else, written as the registry
 * says for the kind of connection. A redirect is followed only where the request itself may go (`followWithin`), every hop checked again,
 * and the credential stays behind once a hop leaves the origin; one to anywhere else comes back as it is, unfollowed.
 * A 401 to a credential the Host can refresh (S-70 provisional: the service's `refresh: "host"` and real OAuth refresh material) is refreshed once
 * and the same request sent once more; a second 401 goes back to the plugin as it is, and so does the first one when there is no refresh
 * material. A failed refresh refuses the request. A GET or HEAD that hits a short break is sent again, at most twice (`send`).
 */
export function createPluginConnectionsPort(home: string, options: PluginConnectionsPortOptions = {}): PluginConnectionsPort {
  return {
    async request(target, dispatch) {
      const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
      if (!service) throw pluginRequestErrors.service_unknown(`平台没有登记服务 ${target.service_id} 的请求来源`);
      const what = `连接槽 ${target.slot_id}`, origin = reachable(service, dispatch.url, what);
      return sendThrough(home, target.service_id, service, boundConnection(home, target, service, origin), dispatch, what, options);
    },
    describe(target) {
      return describeBinding(home, target, options);
    },
    release(target) {
      if (existsSync(homeSqlitePath(home, "connectors"))) withConnectorConnections(home, store => store.unbind(targetScope(target), target.plugin_id, target.slot_id));
    },
  };
}

/** One source call's account as the Host read it when the call began (`connector-source-pull.ts`), and the registry's scope for it. */
export interface SourceAccountCall {
  readonly connection_id: string;
  readonly service_id: string;
  /** Manifest-declared request profile (`origins` / `tenant` / `request_credential` / `refresh`) of the declaring integration. */
  readonly requestService?: ConnectorRequestService;
  /** Convenience fallback for tests that pass only `origins`. */
  readonly origins?: readonly string[];
  /** Manifest-declared read-only HTTP methods allowed on this source (`GET` | `HEAD` | `POST`; defaults to `["GET", "HEAD"]`). */
  readonly readMethods?: readonly IntegrationSourceReadMethod[];
  /** The installation the call runs as; a connection pinned to another is refused (T-134). */
  readonly install_id: string | undefined;
  granted(permission: string): boolean;
}

/**
 * The Host's side of a source call's account (S-95, C7): the connection the person chose for the source, which the pull read when it
 * began; nothing is looked up by slot and nothing is bound. The service's allowed origins, tenant domain, credential format and refresh
 * policy come exclusively from the declaring integration's Manifest (C-04). Everything else is a slot's rule: only declared origins,
 * only public addresses, redirects followed only where the request itself may go, and a connection that is gone, disabled, disconnected,
 * of another service or pinned to another installation refused rather than sent without its credential. The integration's installation
 * must hold `connections:use`, asked on every use.
 */
export function sourceAccountRequests(home: string, call: SourceAccountCall, options: PluginConnectionsPortOptions = {}): SourceAccountPort {
  const service: ConnectorRequestService | undefined = options.resolveService
    ? options.resolveService(call.service_id)
    : call.requestService
      ?? (call.origins?.length ? { origins: [...call.origins], credential: { token: "bearer" }, refresh: "none" } : undefined);
  const allowedMethods = call.readMethods?.length ? new Set<string>(call.readMethods) : null;
  const granted = () => {
    if (!call.granted(PLUGIN_CONNECTIONS_PERMISSION)) throw new ActionError("actions.forbidden", "这个集成插件通过账号发请求的权限没有开启，可以在插件设置里打开",
      { details: { permissions: [PLUGIN_CONNECTIONS_PERMISSION] } });
  };
  const install_id = call.install_id ?? "";
  return {
    async request(dispatch) {
      granted();
      if (allowedMethods) {
        if (!allowedMethods.has(dispatch.method)) throw new ActionError("plugin.connections_read_only", `来源拉取只能发 ${[...allowedMethods].join("、")} 请求`);
      } else {
        assertSourceAccountMethod(dispatch.method);
      }
      if (!service) throw pluginRequestErrors.service_unknown(`服务 ${call.service_id} 的集成 Manifest 没有声明请求来源`);
      const what = "来源的账号", origin = reachable(service, dispatch.url, what);
      // A Home that has never saved an account has no connection to name; reading must not create its registry.
      if (!existsSync(homeSqlitePath(home, "connectors"))) throw pluginRequestErrors.connection_unavailable("来源的账号已不可用，请在来源上重新选择");
      const connection = withConnectorConnections(home, store => usableConnection(home, store, call.connection_id, call.service_id, service, origin, install_id));
      // The integration stopping (its instance let go, its permission turned off) is the call losing its authority, asked again at every
      // check the request makes after this, so a refresh still out when it stops keeps nothing of the answer (RAC-2463).
      const checked: PluginConnectionDispatch = { ...dispatch, current: () => { dispatch.current(); granted(); },
        beforeEffect: async () => { await dispatch.beforeEffect(); granted(); } };
      return sendThrough(home, call.service_id, service, connection, checked, what, options);
    },
    describe() {
      granted();
      if (!existsSync(homeSqlitePath(home, "connectors"))) return { bound: true, state: "disconnected" };
      return withConnectorConnections(home, store => {
        const connection = store.get(call.connection_id);
        if (!connection || pinnedToAnother(store, connection.connection_id, install_id)) return { bound: true, state: "disconnected" as const };
        const state = connection.service_id === call.service_id ? shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) : "disconnected";
        const origin = service?.tenant ? store.targetOrigin(connection.connection_id) : null;
        return { bound: true, display_name: connection.display_name, state, ...(origin ? { origin } : {}) };
      }, true) ?? { bound: true, state: "disconnected" };
    },
  };
}

/** The request's origin when the service may reach it; a tenant's service any of its own sites, the account's pinned one checked later. */
function reachable(service: ConnectorRequestService, url: URL, what: string): string {
  const origin = url.origin, tenant = service.tenant;
  if (tenant ? !origin.endsWith(`.${tenant.domain}`) : !service.origins.includes(origin)) {
    throw pluginRequestErrors.origin_refused(`${what}只能请求 ${tenant ? `所绑定账号的 ${tenant.domain} 站点` : service.origins.join("、")}`);
  }
  return origin;
}

/**
 * Where a redirect of a request sent to `sentTo` may lead (a refusal here means the redirect comes back as it is, unfollowed): for a tenant's service, or an account pinned to its site, nowhere but that same
 * origin (a gateway's included), so a redirect never widens the pin; otherwise any origin the service may reach.
 */
function followWithin(service: ConnectorRequestService, pinned: string | null, sentTo: URL, what: string): (next: URL) => void {
  return next => {
    if (service.tenant || pinned !== null) {
      if (next.origin !== sentTo.origin) throw pluginRequestErrors.origin_refused(`${what}只能请求 ${sentTo.origin}`);
    } else reachable(service, next, what);
  };
}

/** Sends with the connection's credential (refreshed once on a 401 the Host can refresh), or as the plugin wrote it when there is none. */
async function sendThrough(home: string, service_id: string, service: ConnectorRequestService, connection: UsableConnection | null,
  dispatch: PluginConnectionDispatch, what: string, options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  // Refuse plugin-supplied headers matching any custom `{ header }` credential scheme declared on this service, even on unbound
  // slots or alongside OAuth (C-02, S-57, S-69, S-95).
  const declaredCredentialHeaders = new Set<string>();
  for (const scheme of Object.values(service.credential)) {
    if (scheme && typeof scheme === "object" && "header" in scheme) {
      declaredCredentialHeaders.add(scheme.header.toLowerCase());
    }
  }
  if (declaredCredentialHeaders.size > 0) {
    for (const name of Object.keys(dispatch.headers)) {
      if (declaredCredentialHeaders.has(name.toLowerCase())) {
        throw new ActionError("plugin.connections_request_invalid", `请求头 ${name} 由宿主决定：凭据只来自人绑定的账号`);
      }
    }
  }
  const origin = dispatch.url.origin, tenant = service.tenant;
  if (connection === null) {
    if (tenant) throw pluginRequestErrors.origin_refused(`${what}要先由人选好账号，才知道请求哪个站点`);
    return send(dispatch, undefined, followWithin(service, null, dispatch.url, what), options);
  }
  const { connection_id, auth_method, revision, pinned } = connection, scheme = service.credential[auth_method]!;
  return withConnectorRequest(home, connection_id, dispatch.signal, async signal => {
    // The token, refreshed or not, stays here: a refusal names no credential, and the refreshed token is not in the answer.
    const current = () => { signal.throwIfAborted(); dispatch.current(); };
    const control = { signal, current, beforeEffect: async () => { current(); await dispatch.beforeEffect(); current(); } };
    let refused = false;
    const access = async <T>(read: Promise<T>): Promise<T> => {
      try { return await read; }
      catch {
        // The connection was usable when this request began (`usableConnection`), so a refresh refusal found now is this request's (S-70).
        refused = refreshRefused(home, { connection_id, updated_at: revision });
        await control.beforeEffect(); current(); throw pluginRequestErrors.connection_unavailable("所绑定的账号需要重新授权，请在设置里检查连接");
      }
    };
    // An OAuth connection to a gateway service goes to the gateway of the site it was authorized for; the credential as its scheme writes it.
    const sendWith = async ({ token, authExtras }: { token: string; authExtras?: Record<string, string> }) => {
      const url = tenant?.gateway && auth_method === "oauth" ? gatewayUrl(tenant, service_id, dispatch.url, origin, authExtras) : dispatch.url;
      let header: Record<string, string>;
      try { if (!url) throw new Error("no gateway"); header = credentialHeader(scheme, service_id, auth_method, token); }
      catch { throw pluginRequestErrors.connection_unavailable("所绑定的账号缺少发请求要用的信息，请在设置里重新连接"); }
      return send({ ...dispatch, ...control, url }, header, followWithin(service, pinned, url, what), options);
    };
    const answer = async (): Promise<PluginConnectionResponse> => {
      const first = await sendWith(await access(resolveApiConnection(home, connection_id, control, service_id, false, options)));
      if (first.status !== 401 || service.refresh !== "host" || auth_method !== "oauth") return first;
      const refreshed = await access(resolveApiConnection(home, connection_id, control, service_id, "if_available", options));
      if (refreshed === null) return first;
      // Once: the resend asks the call again after its own DNS (`beforeEffect`), so a call that ended meanwhile sends nothing more.
      return sendWith(refreshed);
    };
    let response: PluginConnectionResponse;
    try { response = await answer(); }
    catch (error) {
      await noteRequest(home, connection_id, revision, refused ? { kind: "failed", failure_class: "reauth" } : useOfError(error), "unknown", control);
      throw error;
    }
    await noteRequest(home, connection_id, revision, useOfStatus(response.status), response.status < 400 ? "succeeded" : "failed", control);
    return response;
  });
}

/**
 * A plugin's request is a use of the connection (ASC-58): a failure, or the first request that goes through after some, is remembered as
 * the connection's last call, named by the plugin action it runs in. One made outside a plugin action (a kept job, a scene callback, a
 * sandboxed pull answered through the broker) has no action to name and is not remembered. The call is asked again before anything is
 * written; one that ended meanwhile writes nothing, and nothing here changes what the plugin gets back.
 */
async function noteRequest(home: string, connection_id: string, revision: string, use: ConnectionUse, outcome: "succeeded" | "failed" | "unknown",
  control: { beforeEffect(): Promise<void> }): Promise<void> {
  if (use.kind === "skipped") return;
  const scope = currentPluginInvocation(), action = scope && "definition" in scope ? scope.caller.current_action : undefined;
  if (!scope || !action) return;
  try {
    if (use.kind !== "failed" && !inRun(withConnectorObservations(home, store => store.read(connection_id).call), revision)) return;
    await control.beforeEffect();
    recordConnectionUse(home, connection_id, revision, { action, actor_id: scope.caller.actor_id, project_id: scope.caller.project_id ?? null,
      ...(scope.caller.call_id ? { call_id: scope.caller.call_id } : {}) }, outcome, use, false);
  } catch { /* the call ended or its observation could not be written: the plugin's answer stays what it was */ }
}

/**
 * Whether the slot has an account, its name and how it stands, and for a tenant's service the origin its requests go to; never the
 * connection's id or anything about its credential.
 */
function describeBinding(home: string, target: PluginConnectionTarget, options: PluginConnectionsPortOptions = {}): PluginConnectionDescription {
  if (!existsSync(homeSqlitePath(home, "connectors"))) return { bound: false };
  const service = options.resolveService ? options.resolveService(target.service_id) : declaredRequestService(target.service_id, home);
  return withConnectorConnections(home, store => {
    const connection = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    if (!connection) return { bound: false };
    if (pinnedToAnother(store, connection.connection_id, target.install_id)) return { bound: true, state: "disconnected" };
    const state = connection.service_id === target.service_id ? shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) : "disconnected";
    const origin = service?.tenant ? store.targetOrigin(connection.connection_id) : null;
    const needsReconnect = state === "connected" && !origin && Boolean(service?.tenant);
    return { bound: true, display_name: connection.display_name, state: needsReconnect ? "reauth_required" : state, ...(origin ? { origin } : {}) };
  }, true) ?? { bound: false };
}

/**
 * Who may use an installation slot's account (S-71, specs/unified-partition-plugins §4.2 第 5 条, batch 108): the slot is the person's own,
 * the same in every partition, so only the person on this machine, the personal assistant acting for them, a workflow they run, and the
 * plugin's own work (its start, its background jobs, its own calls) use it. A project Agent, an MCP client, another plugin's call or a
 * delegated call is refused before the account is read; it binds an account in that partition's own record slot instead.
 */
export function mayUseInstallationSlot(install_id: string): boolean {
  const invocation = currentPluginInvocation();
  if (invocation === undefined || "job" in invocation) return true;
  const caller = invocation.caller;
  if (overviewReaderKind(caller) !== null) return true;
  if (caller.actor_id !== LOCAL_PERSON_ACTOR_ID || caller.delegated_by !== undefined || caller.host_plugin || caller.calling_plugin_uuid) return false;
  return caller.audience === "workflow" || caller.audience === "plugin" && caller.plugin_install_id === install_id;
}

/** The connection bound to this installation's slot, `null` when none is; refuses one that cannot be used as it is. */
function boundConnection(home: string, target: PluginConnectionTarget, service: ConnectorRequestService, origin: string)
  : UsableConnection | null {
  if (target.project_id === undefined && target.record_key === undefined && !mayUseInstallationSlot(target.install_id))
    throw pluginRequestErrors.connection_unavailable("本人的连接只给本人、个人助理和本人的工作流用；这个调用方要在所在分区单独绑定账号");
  // A Home that has never saved an account has bound nothing; reading must not create its registry.
  if (!existsSync(homeSqlitePath(home, "connectors"))) return null;
  return withConnectorConnections(home, store => {
    const binding = store.binding(targetScope(target), target.plugin_id, target.slot_id);
    return binding ? usableConnection(home, store, binding.connection_id, target.service_id, service, origin, target.install_id) : null;
  }, true) ?? null;
}

/** A connection bound to a plugin UUID may be used only by that installation. */
export function pinnedToAnother(store: ConnectorConnectionStore, connection_id: string, install_id: string): boolean {
  const pin = store.declarers.get(connection_id);
  return pin !== null && pin.install_id !== install_id;
}

/**
 * A connection that can send to `origin` for `service_id` as it is, to the installation `install_id` the request runs as; any other is
 * refused, not sent without its credential. A pin to another installation is refused before anything of the credential is read.
 */
function usableConnection(home: string, store: ConnectorConnectionStore, connection_id: string, service_id: string, service: ConnectorRequestService, origin: string, install_id: string)
  : UsableConnection {
  const connection = store.get(connection_id);
  if (connection && pinnedToAnother(store, connection.connection_id, install_id)) throw pluginRequestErrors.connection_unavailable("所绑定的账号不是为这个插件建的，请在设置里为它新建连接");
  const usable = connection && connection.service_id === service_id && shownState(home, connection, store.state(connection), lastConnectorCheck(store, connection.connection_id)) === "connected"
    && (connection.auth_method === "token" || connection.auth_method === "oauth") && service.credential[connection.auth_method] !== undefined;
  if (!usable) throw pluginRequestErrors.connection_unavailable("所绑定的账号已不可用，请在设置里重新选择或解除绑定");
  const pinned = store.targetOrigin(connection.connection_id);
  // A tenant's connection saved before its origin was pinned (BL-595) is usable again once the person connects it again.
  if (service.tenant && pinned === null) throw pluginRequestErrors.connection_unavailable("所绑定的账号还没记下它的站点，请在设置的「服务连接」里重新连接这个账号，插件才能用它");
  if ((pinned ?? origin) !== origin) throw pluginRequestErrors.connection_unavailable(`所绑定的账号只能请求 ${pinned}`);
  return { connection_id: connection.connection_id, auth_method: connection.auth_method as "token" | "oauth", revision: connection.updated_at, pinned };
}

/** A connection a request may use, and the version of it the request began with. */
interface UsableConnection { connection_id: string; auth_method: "token" | "oauth"; revision: string; pinned: string | null }

/**
 * A short break is ridden out (ASC-53) for a request that changes nothing: a GET or HEAD that could not connect, timed out, or got a 502, 503 or
 * 504 is sent again at most twice, after 0.5 s and then 2 s, one at a time. Each resend leaves only after `sendPublicHttps` has asked the call
 * again (`beforeEffect`), so a call cancelled, revoked or stopped meanwhile sends nothing more, and the wait itself ends with the call. A write
 * is never resent: whether it took effect may be unknown (`actions.outcome_unknown`), and that is for its caller to check first. A rate limit
 * (429) goes back to the plugin as it is, with the service's `retry-after`.
 */
const RESEND_AFTER_MS = [500, 2_000] as const;
const TRANSIENT_STATUS = new Set([502, 503, 504]);
const TRANSIENT_FAILURE = new Set(["connector.plugin_requests.timeout", "connector.plugin_requests.upstream", "actions.outcome_unknown"]);

async function send(dispatch: PluginConnectionDispatch, credential: Record<string, string> | undefined, check: (next: URL) => void,
  options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  const resendable = dispatch.method === "GET" || dispatch.method === "HEAD";
  for (let attempt = 0; ; attempt++) {
    const wait = resendable ? RESEND_AFTER_MS[attempt] : undefined;
    try {
      const response = await sendOnce(dispatch, credential, check, options);
      if (wait === undefined || !TRANSIENT_STATUS.has(response.status)) return response;
    } catch (error) {
      if (wait === undefined || !(error instanceof ActionError && TRANSIENT_FAILURE.has(error.code))) throw error;
    }
    await pause(wait, undefined, { signal: dispatch.signal });
  }
}

async function sendOnce(dispatch: PluginConnectionDispatch, credential: Record<string, string> | undefined, check: (next: URL) => void,
  options: PluginConnectionsPortOptions): Promise<PluginConnectionResponse> {
  const headers = { "user-agent": "Molis-Work", ...dispatch.headers, ...credential };
  const response = await sendPublicHttps({ url: dispatch.url, method: dispatch.method, headers, ...(dispatch.body === undefined ? {} : { body: dispatch.body }),
    signal: dispatch.signal, beforeEffect: dispatch.beforeEffect, current: dispatch.current, redirect: { check, credentials: Object.keys(credential ?? {}) },
    ...(options.lookup ? { lookup: options.lookup } : {}),
    ...(options.allowAddress ? { allowAddress: options.allowAddress } : {}), ...(options.testServer ? { testServer: options.testServer } : {}),
    failure: (reason, detail, outcome) => outcome === 'unknown' ? new ActionError('actions.outcome_unknown', detail + '；请求已发出，结果尚未确认，请先核对再决定是否重试') : FAILURES[reason](detail) });
  const visible: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) if (typeof value === "string" && visibleHeader(name)) visible[name] = value;
  return { status: response.status, headers: visible, body: response.body, authenticated: credential !== undefined };
}
