import { platformRefusal } from "./plugin-refusal-door.js";
import type { ConnectorCallControl, SourceAccountClient } from "@molis-ai/molis-work-contracts/services/connector-host";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  CREDENTIAL_HEADERS, HEADER_NAME, HEADER_VALUE_INVALID, TRANSPORT_HEADERS,
  isPluginConnectionRecordKey, matchPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionDescription, type PluginConnectionMethod, type PluginConnectionRequest,
  type PluginConnectionResponse, type PluginConnectionsClient, type MatchedPluginConnectionSlot,
} from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { assertCapturedPluginActionCurrent, currentPluginInvocation, inPluginInstance, pluginInvocationReadOnly, type PluginInstance } from "./action-scope.js";

const errors = defineErrorCodes("plugin", {
  connections_call_required: "forbidden", connections_permission_undeclared: "forbidden", connections_action_not_concurrent: "forbidden",
  connections_slot_undeclared: "invalid", connections_request_invalid: "invalid", connections_read_only: "forbidden",
  connections_record_key_invalid: "invalid", connections_project_required: "forbidden", connections_release_unsupported: "invalid",
});

const METHODS: readonly PluginConnectionMethod[] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
const MAX_URL = 8 * 1024, MAX_HEADERS = 32, MAX_HEADER_VALUE = 8 * 1024;
/**
 * An in-process plugin's own signal for one request, as the platform reads a caller leaving (a sandboxed integration's request carries the
 * broker's lifetime of the call instead, a platform reason that is not read here): whatever reason the plugin aborts it for, it is a
 * cancellation (`actions.cancelled`) while the call still has its authority (`authority` passes), and the authority's own error once it
 * has lost it. A refresh shared by the request then keeps its rotated tokens only for a cancellation, and a call whose authority is gone
 * cannot make its abort one (S-95, T-218). `done` takes the listener off the plugin's signal when the request ends.
 */
function ownSignal(signal: AbortSignal | undefined, authority: () => void): { signal?: AbortSignal; done(): void } {
  if (signal === undefined) return { done() {} };
  const plugin = AbortSignal.any([signal]), own = new AbortController();
  const left = () => {
    try { authority(); } catch (error) { own.abort(error); return; }
    own.abort(new ActionError("actions.cancelled", "The plugin cancelled its request", { text_key: "common.error.cancelled" }));
  };
  if (plugin.aborted) left(); else plugin.addEventListener("abort", left, { once: true });
  return { signal: own.signal, done: () => plugin.removeEventListener("abort", left) };
}

/** One request as the Host's side receives it: checked, with only the fields it may send. */
export interface PluginConnectionDispatch {
  readonly url: URL;
  readonly method: PluginConnectionMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
  /** Recheck right before the request leaves (after its address is known) and before its answer is handed back. */
  beforeEffect(): Promise<void>;
  current(): void;
}

/**
 * Which slot of which installation a request is for. The Host reads the binding under exactly this. A `per_record` slot's target also
 * names the project, always the call's own, and the plugin's record key; an installation slot's names neither.
 */
export interface PluginConnectionTarget {
  readonly plugin_id: string;
  readonly install_id: string;
  readonly slot_id: string;
  readonly service_id: string;
  readonly service_kind?: "source";
  readonly project_id?: string;
  readonly record_key?: string;
}

/** The Host's side: binding, credential, origin and transport. No plugin code chooses any of them. */
export interface PluginConnectionsPort {
  request(target: PluginConnectionTarget, request: PluginConnectionDispatch): Promise<PluginConnectionResponse>;
  describe(target: PluginConnectionTarget): PluginConnectionDescription | Promise<PluginConnectionDescription>;
  /** Removes a `per_record` binding; it never adds or widens one. */
  release(target: PluginConnectionTarget): void;
}

export interface PluginConnectionsGate extends PluginInstance {
  /** The project this activation belongs to, when it belongs to one: a call from another project may not use its `per_record` slots. */
  readonly project_id?: string;
  assertActive(): void;
  requireGrant(permission: string): void;
}

/**
 * The client a plugin's `services.connections` is. Authority comes from the call the plugin's code is running in, never from an
 * argument: this instance's own action declaring `connections:use` (with `scheduling: "concurrent"` to send a request), or one of its
 * kept jobs declaring it. A route, `start`, `stop`, a timer outside every call, a scene and another installation's call are all refused,
 * and so is any method but GET and HEAD, and `release`, inside a read-only call. A `per_record` slot's record is the call's project's.
 */
export function createPluginConnectionsClient(manifest: PluginManifest, port: PluginConnectionsPort, gate: PluginConnectionsGate): PluginConnectionsClient {
  const enter = (slot_id: unknown, record_key: unknown, sends: boolean, releases = false) => {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, gate) || "scene" in scope) throw errors.connections_call_required("Connections require an action or job of this plugin", { key: "common.error.forbidden" });
    if ("definition" in scope) {
      if (!scope.definition.action.permissions.includes(PLUGIN_CONNECTIONS_PERMISSION)) throw errors.connections_permission_undeclared(`Action ${scope.definition.capability_id} does not declare ${PLUGIN_CONNECTIONS_PERMISSION}`, { key: "common.error.forbidden" });
      if (sends && scope.definition.action.scheduling !== "concurrent") throw errors.connections_action_not_concurrent("A connection request requires a concurrent action", { key: "common.error.forbidden" });
    }
    if (!scope.caller.permissions.includes(PLUGIN_CONNECTIONS_PERMISSION)) throw errors.connections_permission_undeclared(`Caller lacks ${PLUGIN_CONNECTIONS_PERMISSION}`, { key: "common.error.forbidden" });
    const slot = matchPluginConnectionSlot(manifest.connections, slot_id);
    // C-02 / E2: a catalog source slot allows the source driver to pull, never a general HTTP request.
    if (!slot || (sends && slot.service_kind === "source")) throw errors.connections_slot_undeclared("Connection slot is not declared for this operation", { key: "common.error.invalid" });
    if (releases && slot.binding !== "per_record") throw platformRefusal(errors.connections_release_unsupported(`Slot ${slot.slot_id} is bound to the installation`, { key: "workbench.plugin-runtime.error.disconnect-in-settings" }));
    return { scope, slot, target: slotTarget(manifest, gate, slot, record_key, scope.caller.project_id) };
  };
  const authorityOf = (scope: NonNullable<ReturnType<typeof currentPluginInvocation>>) => () => {
    gate.assertActive(); gate.requireGrant(PLUGIN_CONNECTIONS_PERMISSION); assertCapturedPluginActionCurrent(scope, gate);
  };
  const currentFor = (scope: NonNullable<ReturnType<typeof currentPluginInvocation>>, signal?: AbortSignal) => () => {
    signal?.throwIfAborted(); authorityOf(scope)(); signal?.throwIfAborted();
  };
  return Object.freeze({
    async request(slot_id: string, request: PluginConnectionRequest): Promise<PluginConnectionResponse> {
      const { scope, target } = enter(slot_id, request?.record_key, true);
      const checked = connectionRequest(request);
      if (pluginInvocationReadOnly(scope) && checked.method !== "GET" && checked.method !== "HEAD") throw errors.connections_read_only("Read-only calls can send only GET or HEAD requests", { key: "common.error.forbidden" });
      const own = ownSignal(request?.signal, authorityOf(scope));
      try {
        const signal = AbortSignal.any([scope.signal, own.signal].filter(item => item !== undefined));
        const current = currentFor(scope, signal);
        const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
        await beforeEffect();
        const response = await port.request(target, { ...checked, signal, beforeEffect, current });
        await beforeEffect();
        return response;
      } finally { own.done(); }
    },
    async describe(slot_id: string, record_key?: string): Promise<PluginConnectionDescription> {
      const { scope, target } = enter(slot_id, record_key, false);
      const current = currentFor(scope, scope.signal);
      current();
      // Rebuilt from the three fields, so nothing else the Host's side might carry reaches the plugin.
      const { bound, display_name, state } = await port.describe(target);
      current();
      return bound ? { bound, ...(display_name === undefined ? {} : { display_name }), ...(state === undefined ? {} : { state }) } : { bound };
    },
    async release(slot_id: string, record_key: string): Promise<void> {
      const { scope, target } = enter(slot_id, record_key, false, true);
      if (pluginInvocationReadOnly(scope)) throw errors.connections_read_only("A read-only call cannot release a connection", { key: "common.error.forbidden" });
      const current = currentFor(scope, scope.signal);
      current();
      if ("definition" in scope) await scope.caller.beforeEffect();
      current();
      port.release(target);
    },
  });
}

/** The Host's side of one source call's account: the connection the person chose for the source, its credential, the origins and the transport. */
export interface SourceAccountPort {
  request(request: PluginConnectionDispatch): Promise<PluginConnectionResponse>;
  describe(): PluginConnectionDescription;
}

/**
 * A source call's account is read-only (S-95, C7): a pull changes nothing at the service, so only GET and HEAD leave. Asked by the
 * integration's client and again by the Host's side that sends (`sourceAccountRequests`), so neither relies on the other.
 */
export function assertSourceAccountMethod(method: string | undefined): void {
  if (method !== "GET" && method !== "HEAD") throw errors.connections_read_only("Source pulls can send only GET or HEAD requests", { key: "common.error.forbidden" });
}

/**
 * The account one source call hands its integration (`ConnectorCallControl.account`, S-95): read-only (GET and HEAD: a pull changes
 * nothing at the service), checked as a slot's request is, and only while the call lasts. A call that has ended refuses with its own
 * reason (the pull cancelled, the integration switched off or removed); the integration learns whether the source has an account, its
 * name and how it stands, never which connection.
 */
export function createSourceAccountClient(port: SourceAccountPort, call: ConnectorCallControl): SourceAccountClient {
  const current = () => { call.signal.throwIfAborted(); call.current(); call.signal.throwIfAborted(); };
  const beforeEffect = async () => { current(); await call.beforeEffect(); current(); };
  return Object.freeze({
    async request(request: Omit<PluginConnectionRequest, "record_key" | "signal">): Promise<PluginConnectionResponse> {
      current();
      // Only the fields a source request has: a record key or a signal of the integration's own is not read.
      const checked = connectionRequest({ url: request?.url, ...(request?.method === undefined ? {} : { method: request.method }),
        ...(request?.headers === undefined ? {} : { headers: request.headers }), ...(request?.body === undefined ? {} : { body: request.body }) } as PluginConnectionRequest);
      assertSourceAccountMethod(checked.method);
      await beforeEffect();
      const response = await port.request({ ...checked, signal: call.signal, beforeEffect, current });
      await beforeEffect();
      return response;
    },
    async describe(): Promise<PluginConnectionDescription> {
      current();
      // Rebuilt from the three fields, so nothing else the Host's side might carry reaches the integration.
      const { bound, display_name, state } = port.describe();
      return bound ? { bound, ...(display_name === undefined ? {} : { display_name }), ...(state === undefined ? {} : { state }) } : { bound };
    },
  });
}

/** The binding a call reaches: an installation slot takes no record key; a `per_record` slot needs one, and the call's own project. */
export function slotTarget(manifest: PluginManifest, gate: PluginConnectionsGate, slot: MatchedPluginConnectionSlot, record_key: unknown,
  project_id: string | null): PluginConnectionTarget {
  const target = { plugin_id: manifest.plugin_uuid, install_id: gate.install_id, slot_id: slot.slot_id, service_id: slot.service_id,
    ...(slot.service_kind ? { service_kind: slot.service_kind } : {}) };
  if (slot.binding !== "per_record") {
    if (record_key !== undefined) throw errors.connections_record_key_invalid(`Installation-bound slot ${slot.slot_id} does not take a record key`, { key: "common.error.invalid" });
    return target;
  }
  if (!isPluginConnectionRecordKey(record_key)) throw errors.connections_record_key_invalid(`Invalid record key for per-record slot ${slot.slot_id}`, { key: "common.error.invalid" });
  if (!project_id || (gate.project_id !== undefined && gate.project_id !== project_id)) throw errors.connections_project_required(`Per-record slot ${slot.slot_id} requires a call in this project`, { key: "common.error.forbidden" });
  return { ...target, project_id, record_key };
}

/** The request's shape, settled once before anything reaches the Host: an https address and the headers a plugin may write. */
function connectionRequest(request: PluginConnectionRequest): Omit<PluginConnectionDispatch, "signal" | "beforeEffect" | "current"> {
  if (!request || typeof request !== "object") throw errors.connections_request_invalid("Connection request must be an object", { key: "common.error.invalid" });
  const method = request.method ?? "GET";
  if (!METHODS.includes(method)) throw errors.connections_request_invalid("Unsupported connection request method", { key: "common.error.invalid" });
  if (typeof request.url !== "string" || request.url.length > MAX_URL) throw errors.connections_request_invalid("Connection URL must be text of at most 8 KB", { key: "common.error.invalid" });
  let url: URL;
  try { url = new URL(request.url); } catch { throw errors.connections_request_invalid("Invalid connection URL", { key: "common.error.invalid" }); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw errors.connections_request_invalid("Connection URL must use HTTPS without credentials or a fragment", { key: "common.error.invalid" });
  const headers: Record<string, string> = {};
  const entries = Object.entries(request.headers ?? {});
  if (entries.length > MAX_HEADERS) throw errors.connections_request_invalid(`Connection request exceeds ${MAX_HEADERS} headers`, { key: "common.error.invalid" });
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    if (CREDENTIAL_HEADERS.has(key)) throw errors.connections_request_invalid("Credential headers must come from the bound account", { key: "common.error.invalid" });
    if (TRANSPORT_HEADERS.has(key) || !HEADER_NAME.test(key)) throw errors.connections_request_invalid("Invalid or reserved request header", { key: "common.error.invalid" });
    if (typeof value !== "string" || value.length > MAX_HEADER_VALUE || HEADER_VALUE_INVALID.test(value)) throw errors.connections_request_invalid("Invalid request header value", { key: "common.error.invalid" });
    headers[key] = value;
  }
  if (request.body !== undefined) {
    if (method === "GET" || method === "HEAD") throw errors.connections_request_invalid(`${method} request cannot have a body`, { key: "common.error.invalid" });
    if (typeof request.body !== "string") throw errors.connections_request_invalid("Connection request body must be text", { key: "common.error.invalid" });
  }
  return { url, method, headers, ...(request.body === undefined ? {} : { body: request.body }) };
}
