import { createHash, randomUUID } from "node:crypto";
import { type ActionCallContext, ActionError, type InferActionInput, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { type ConnectorCallObservation, type ConnectorCheckObservation, type ConnectorConnectionRecord, type ConnectorObservations, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { personalSpacePluginAllowed } from "@molis-ai/molis-work-service-permissions";
import { type HomeTables, SQLITE_BUSY_TIMEOUT_MS, type SqliteBaseline, createFileSecretStore, homeKey, idempotentSqliteSchema, registerHomeTables, runWithMolisWorkHome, withHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { CONNECTOR_MCP_CAPABILITY_PREFIX, CUSTOM_MCP_SERVICE, EXTERNAL_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION, isMcpToolCapability } from "../local-provider-permissions.js";
import { setOffByPluginPage } from "../plugin-page-commands.js";
import { CONNECTOR_CONNECTIONS_SCHEMA, CONNECTOR_PROTOCOLS_SCHEMA, type ConnectorBindingKey, type ConnectorConnectionSecrets, ConnectorConnectionStore, type ConnectorProtocolConfiguration, ConnectorProtocolStore, type ConnectorsDatabase, forgetPluginBindings, hasPluginBindings } from "./store-connections.js";

/** Latest technical facts, not configuration, grants, request bodies or business results. */
export const CONNECTOR_OBSERVATIONS_SCHEMA = `
  CREATE TABLE connector_observations (
    connection_id TEXT PRIMARY KEY,
    check_json TEXT,
    call_json TEXT
  );
`;

export class ConnectorObservationStore {
  constructor(private readonly db: Pick<ConnectorsDatabase, "prepare">) {}
  read(id: string): ConnectorObservations {
    const row = this.db.prepare("SELECT check_json,call_json FROM connector_observations WHERE connection_id=?").get(id) as { check_json: string | null; call_json: string | null } | undefined;
    return {
      ...(row?.check_json ? { check: JSON.parse(row.check_json) as ConnectorCheckObservation } : {}),
      ...(row?.call_json ? { call: JSON.parse(row.call_json) as ConnectorCallObservation } : {}),
    };
  }
  check(id: string, value: ConnectorCheckObservation): void {
    this.db.prepare("INSERT INTO connector_observations(connection_id,check_json) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET check_json=excluded.check_json").run(id, JSON.stringify(value));
  }
  call(id: string, value: ConnectorCallObservation): void {
    this.db.prepare("INSERT INTO connector_observations(connection_id,call_json) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET call_json=excluded.call_json").run(id, JSON.stringify(value));
  }
}

export type FailureClass = NonNullable<ConnectorCallObservation["failure_class"]>;

/** Assistant notice observer registered by `assistant/assistant-connection-notices.ts` so `connectors/store.ts` stays a pure acyclic storage leaf. */
export interface ConnectorNoticeCallbacks {
  raise(home: string, input: { connection_id: string; revision: string; failure_class: FailureClass; failing_since: string; name: string; settings_path: string }): boolean;
  settle(home: string, connectionId: string, keepRevision?: string): void;
}
let noticeCallbacks: ConnectorNoticeCallbacks | undefined;
export function registerConnectorNoticeCallbacks(callbacks: ConnectorNoticeCallbacks): void {
  noticeCallbacks = callbacks;
}
export function currentConnectorNoticeCallbacks(): ConnectorNoticeCallbacks | undefined {
  return noticeCallbacks;
}

const listeners = new Map<string, Set<(id: string) => void>>();
export function subscribeConnectorChanges(home: string, listener: (id: string) => void): () => void {
  const name = homeKey(home);
  const rows = listeners.get(name) ?? new Set();
  rows.add(listener);
  listeners.set(name, rows);
  return () => { rows.delete(listener); if (!rows.size) listeners.delete(name); };
}

// How many times each connection was invalidated since this Host first asked about its Home. A rename invalidates nothing, so it moves no
// mark; a disable, a removal, a new token or a new account does, and a mark that moved stays moved when the connection comes back.
const changeMarks = new Map<string, { counts: Map<string, number>; unsubscribe: () => void }>();
/** This connection's revocation count: work that read it before a model was sent reads it again before keeping the answer (C-09). */
export function connectorChangeMark(home: string, id: string): number {
  const name = homeKey(home);
  let entry = changeMarks.get(name);
  if (!entry) {
    const counts = new Map<string, number>();
    const unsubscribe = subscribeConnectorChanges(name, changed => { counts.set(changed, (counts.get(changed) ?? 0) + 1); });
    changeMarks.set(name, entry = { counts, unsubscribe });
  }
  return entry.counts.get(id) ?? 0;
}

const requests = new Map<string, Map<AbortController, { done: Promise<void>; binding?: string }>>();
const requestKey = (home: string, id: string) => JSON.stringify([homeKey(home), id]);
const bindingKey = (binding: ConnectorBindingKey) => JSON.stringify([binding.scope_id, binding.plugin_id, binding.slot_id]);

// A receipt can outlive its network request. Keep one marker per observed, bound slot until its connector or binding is invalidated.
const boundUses = new Map<string, Map<string, { connectionId: string; id: string }>>();
export function connectorBindingUseId(home: string, connectionId: string, binding: ConnectorBindingKey): string {
  const name = homeKey(home), slot = bindingKey(binding);
  const slots = boundUses.get(name) ?? new Map<string, { connectionId: string; id: string }>();
  const use = slots.get(slot);
  if (use?.connectionId === connectionId) return use.id;
  const id = randomUUID();
  slots.set(slot, { connectionId, id });
  boundUses.set(name, slots);
  return id;
}

/** Why a request still in flight was stopped: its connection changed under it (reauthorization, disconnect). Callers tell it by its code. */
export const connectorRequestErrors = defineErrorCodes("connector.request", { changed: "conflict", native_transport: "invalid" });

/** Reauthorization and disconnect invalidate work already using that connection. */
export function invalidateConnectorRequests(home: string, id: string): void {
  const name = homeKey(home), slots = boundUses.get(name);
  if (slots) for (const [slot, use] of slots) if (use.connectionId === id) slots.delete(slot);
  for (const listener of listeners.get(name) ?? []) listener(id);
  for (const controller of requests.get(requestKey(home, id))?.keys() ?? []) {
    controller.abort(connectorRequestErrors.changed("Connection changed during a request", { key: "workbench.connectors.error.request-changed" }));
  }
}

/** A binding change permanently cancels only requests using that exact slot, including A->B->A. */
export function invalidateConnectorBindingRequests(home: string, binding: ConnectorBindingKey): void {
  const name = homeKey(home), changed = bindingKey(binding);
  boundUses.get(name)?.delete(changed);
  for (const [connectionKey, pending] of requests) {
    if ((JSON.parse(connectionKey) as string[])[0] !== name) continue;
    for (const [controller, request] of pending) {
      if (request.binding === changed) controller.abort(connectorRequestErrors.changed("Account binding changed during a request", { key: "workbench.connectors.error.request-binding-changed" }));
    }
  }
}

export async function withConnectorRequest<T>(home: string, id: string, signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>, binding?: ConnectorBindingKey): Promise<T> {
  const controller = new AbortController();
  const connectionKey = requestKey(home, id);
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const pending = requests.get(connectionKey) ?? new Map<AbortController, { done: Promise<void>; binding?: string }>();
  pending.set(controller, { done, ...(binding ? { binding: bindingKey(binding) } : {}) });
  requests.set(connectionKey, pending);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try { combined.throwIfAborted(); const result = await run(combined); combined.throwIfAborted(); return result; }
  finally {
    controller.abort(new ActionError("actions.cancelled", "Connection request ended", { text_key: "workbench.connectors.error.request-ended" }));
    finish();
    pending.delete(controller);
    if (!pending.size) requests.delete(connectionKey);
  }
}

/** Per-(Home, id) serialized async queue where each operation only awaits completion order of the previous one. */
export function createSerializedQueue(mapError?: (error: unknown) => unknown) {
  const queues = new Map<string, Promise<unknown>>();
  return async <T>(home: string, id: string, run: () => Promise<T>): Promise<T> => {
    const key = requestKey(home, id);
    const previous = queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(run);
    queues.set(key, next);
    try { return await next; }
    catch (error) { throw mapError ? mapError(error) : error; }
    finally { if (queues.get(key) === next) queues.delete(key); }
  };
}

/** The pending call, or the signal's reason as soon as it is aborted. */
export function untilAborted<T>(pending: Promise<T>, signal: AbortSignal, fallbackReason?: () => unknown): Promise<T> {
  pending.catch(() => undefined);
  const reason = () => signal.reason ?? (fallbackReason ? fallbackReason() : signal.reason);
  if (signal.aborted) return Promise.reject(reason());
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(reason());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

const closers = new Set<(home: string) => Promise<void>>();
/** Something that keeps live resources for a Home (pooled MCP connections) and closes them when that Home's Host closes. */
export function onConnectorResourcesClose(closer: (home: string) => Promise<void>): void {
  closers.add(closer);
}

/** Stop only this Home's active operations and await their owned children before the Host releases its directory. */
export async function closeConnectorResources(home: string | undefined, directory: { close(): void } | undefined): Promise<void> {
  const name = home === undefined ? undefined : homeKey(home);
  if (name !== undefined) {
    boundUses.delete(name);
    const entry = changeMarks.get(name);
    if (entry) {
      entry.unsubscribe();
      changeMarks.delete(name);
    }
  }
  const closing = [...requests.entries()].filter(([connection]) => name !== undefined && (JSON.parse(connection) as string[])[0] === name).flatMap(([, pending]) => [...pending.entries()]);
  for (const [controller] of closing) controller.abort(new ActionError("actions.host_closed", "Host closed during connection setup", { text_key: "workbench.connectors.error.closed" }));
  await Promise.all(closing.map(([, request]) => request.done));
  if (name !== undefined) await Promise.all([...closers].map(close => close(name)));
  directory?.close();
}

/** The id of an OAuth connection of the generic flow, read from its access reference (`connector-protocol:<id>:access`). */
export function apiOAuthConnectionId(ref?: string): string | undefined {
  const id = ref ? /^connector-protocol:(.+):access$/u.exec(ref)?.[1] : undefined;
  return isUuid(id) ? id : undefined;
}

/** An OAuth connection made before its service joined the generic flow is not read, refreshed, or sent anywhere. */
export function replacedOAuthShape(connection: Pick<ConnectorConnectionRecord, "auth_method" | "credential_ref">): boolean {
  return connection.auth_method === "oauth" && !apiOAuthConnectionId(connection.credential_ref ?? undefined);
}

/** What the settings page tells the person about such a connection. */
export const REPLACED_OAUTH_NOTE = "workbench.connectors.error.replaced-auth";

const CONNECTORS_SCHEMA = idempotentSqliteSchema(`${CONNECTOR_CONNECTIONS_SCHEMA}${CONNECTOR_PROTOCOLS_SCHEMA}${CONNECTOR_OBSERVATIONS_SCHEMA}
  CREATE TABLE IF NOT EXISTS connector_authorization_results (
    id TEXT PRIMARY KEY, state_hash TEXT UNIQUE NOT NULL, connection_id TEXT NOT NULL,
    service_id TEXT NOT NULL, status TEXT NOT NULL, expires_at INTEGER NOT NULL,
    setup_json TEXT, initiator_json TEXT);
`);

/** Connections, protocols, observations, and authorization receipts in `home/home.db` (`SLIM-05`). */
export const CONNECTORS_BASELINE: SqliteBaseline = { version: 1, schema: CONNECTORS_SCHEMA };

export const CONNECTORS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: CONNECTORS_SCHEMA,
};

/** Set once on the held connection: every borrower waits for a busy file and keeps the bindings' foreign keys. */
const prepareConnectors = (db: ConnectorsDatabase) => db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON`);

/** Borrows the Home's held connection to `home/home.db`, applying the connectors tables idempotently when missing. */
export function withConnectorsStore<T>(home: string, work: (db: ConnectorsDatabase) => T): T;
export function withConnectorsStore<T>(home: string, work: (db: ConnectorsDatabase) => T, existingOnly: true): T | undefined;
export function withConnectorsStore<T>(home: string, work: (db: ConnectorsDatabase) => T, existingOnly = false): T | undefined {
  registerHomeTables(CONNECTORS_HOME_TABLES);
  if (existingOnly) {
    return withHeldHomeSqlite(home, CONNECTORS_HOME_TABLES.block, CONNECTORS_BASELINE, db => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_services'").get()) return undefined;
      return work(db);
    }, { prepare: prepareConnectors, existingOnly: true });
  }
  return withHeldHomeSqlite(home, CONNECTORS_HOME_TABLES.block, CONNECTORS_BASELINE, work, { prepare: prepareConnectors });
}

/** Pure queries leave an empty Home unchanged; the caller supplies its own empty result. */
export function readConnectorsStore<T>(home: string, empty: T, read: (db: ConnectorsDatabase) => T): T {
  return withConnectorsStore(home, read, true) ?? empty;
}

/** True only when `home/home.db` exists and already contains the connectors schema; never creates or writes. */
export function hasConnectorsStore(home: string): boolean {
  return readConnectorsStore(home, false, () => true);
}

export function withConnectorProtocols<T>(home: string, operation: (store: ConnectorProtocolStore) => T): T;
export function withConnectorProtocols<T>(home: string, operation: (store: ConnectorProtocolStore) => T, existingOnly: true): T | undefined;
export function withConnectorProtocols<T>(home: string, operation: (store: ConnectorProtocolStore) => T, existingOnly = false): T | undefined {
  const run = (db: ConnectorsDatabase) => operation(new ConnectorProtocolStore(db, sessionId => connectorProtocolSecrets(home, sessionId).clear()));
  return existingOnly ? withConnectorsStore(home, run, true) : withConnectorsStore(home, run);
}

/** These values never enter protocol JSON or HTTP responses. */
export function connectorProtocolSecrets(home: string, sessionId: string) {
  if (!isUuid(sessionId)) throw connectorErrors["connector.connection.invalid"]("Invalid credential session ID", { key: "common.error.invalid" });
  const reference = (name: string) => `connector-protocol:${sessionId}:${name}`;
  return {
    reference,
    get: (name: string) => runWithMolisWorkHome(home, () => createFileSecretStore().get(reference(name))),
    put: (name: string, value: string) => runWithMolisWorkHome(home, () => createFileSecretStore().put(reference(name), value)),
    delete: (name: string) => runWithMolisWorkHome(home, () => createFileSecretStore().delete(reference(name))),
    clear: () => runWithMolisWorkHome(home, () => {
      const store = createFileSecretStore();
      for (const name of ["access", "oauth", "expires", "client", "verifier", "environment", "device"]) store.delete(reference(name));
    }),
  };
}

type ReadProtocol = <T extends ConnectorProtocolConfiguration>(id: string) => T | null;

/** Each open store's checks, on the same database handle: the observations live in the same file, so a read inside needs no second open. */
const observationsOf = new WeakMap<ConnectorConnectionStore, ConnectorObservationStore>();

/** Borrows the Home's held connection to its registry for one synchronous operation. */
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T): T;
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T, existingOnly: true): T | undefined;
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T, existingOnly: "required"): T;
export function withConnectorConnections<T>(homeDirectory: string, operation: (store: ConnectorConnectionStore, readProtocol: ReadProtocol) => T, existingOnly: boolean | "required" = false): T | undefined {
  const run = (db: ConnectorsDatabase) => {
    const secrets: ConnectorConnectionSecrets = {
      get: (ref) => runWithMolisWorkHome(homeDirectory, () => createFileSecretStore().get(ref)),
      put: (ref, value) => runWithMolisWorkHome(homeDirectory, () => createFileSecretStore().put(ref, value)),
      delete: (ref) => runWithMolisWorkHome(homeDirectory, () => createFileSecretStore().delete(ref)),
    };
    const store = new ConnectorConnectionStore(db, secrets, undefined, id => { invalidateConnectorRequests(homeDirectory, id); noticeCallbacks?.settle(homeDirectory, id); },
      binding => invalidateConnectorBindingRequests(homeDirectory, binding));
    observationsOf.set(store, new ConnectorObservationStore(db));
    return operation(store, <Protocol extends ConnectorProtocolConfiguration>(id: string) => new ConnectorProtocolStore(db).get<Protocol>(id));
  };
  if (!existingOnly) return withConnectorsStore(homeDirectory, run);
  const found = withConnectorsStore(homeDirectory, db => ({ value: run(db) }), true);
  if (!found && existingOnly === "required") throw connectorErrors["connector.connection.not_found"]("Connection not found", { key: "workbench.connectors.error.missing" });
  return found?.value;
}

/** A connection's last check, read through the handle `store` holds (S-70). */
export function lastConnectorCheck(store: ConnectorConnectionStore, connectionId: string): ConnectorCheckObservation | null | undefined {
  const observations = observationsOf.get(store);
  return observations ? observations.read(connectionId).check ?? null : undefined;
}

/** Unbinds every slot one plugin name holds in one scope; the accounts stay. A Home without connectors is left as it is. */
export function forgetConnectorPluginBindings(homeDirectory: string, scopeId: string, pluginId: string): number {
  if (!hasConnectorsStore(homeDirectory)) return 0;
  return withConnectorsStore(homeDirectory, db => forgetPluginBindings(db, scopeId, pluginId, binding => invalidateConnectorBindingRequests(homeDirectory, binding)));
}

/** Whether a scope holds any binding of the plugin's slots; reads only. */
export function hasConnectorPluginBindings(homeDirectory: string, scopeId: string, pluginId: string): boolean {
  return readConnectorsStore(homeDirectory, false, db => hasPluginBindings(db, scopeId, pluginId));
}

function callerBindings(home: string, caller: ActionCallContext, connectionId: string) {
  const install = caller.host_plugin?.install_id;
  if (install === undefined) return [];
  return withConnectorConnections(home, store => store.pluginBindings(connectionId)
    .filter(row => row.install_id === install && (row.project_id === undefined || row.project_id === caller.project_id)), true) ?? [];
}

export function boundToCallingPlugin(home: string, caller: ActionCallContext, connectionId: string): boolean {
  return callerBindings(home, caller, connectionId).length > 0;
}

/** A plugin uses a Home connection only where bound to its own installation or shared with its project (C-09). */
export function connectionAccess(home: string, service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext,
  connectionId: string, capabilityId: string) {
  const participants = [...new Set([
    caller.principal?.kind === "plugin" ? caller.principal.plugin_uuid : undefined,
    caller.host_plugin?.plugin_id,
    caller.delegated_by,
    setOffByPluginPage(caller),
    ...(caller.enclosing_plugins ?? []),
  ])].filter((id): id is string => typeof id === "string" && id.length > 0);
  if (!participants.length) {
    return caller.audience === "plugin" ? undefined : [];
  }
  const bindings = callerBindings(home, caller, connectionId);
  if (participants.length === 1 && caller.host_plugin?.plugin_id === participants[0] && bindings.length > 0) return bindings;
  for (const pluginUuid of participants) {
    if (!personalSpacePluginAllowed(service, { pluginUuid, projectId: caller.project_id, callId: caller.call_id }, capabilityId, "tick_shared")) {
      return undefined;
    }
  }
  return bindings;
}

export function requireConnectionForCaller(home: string, service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext,
  connectionId: string, capabilityId: string): void {
  if (!connectionAccess(home, service, caller, connectionId, capabilityId)) {
    throw new ActionError("actions.forbidden", "Connection is neither bound to this plugin nor shared with its project", { text_key: "workbench.connectors.error.binding-required" });
  }
}

/** `requireConnectionForCaller` before the handler starts, and again inside every `beforeEffect` it returns (C-09). */
export function connectionEffectGuard(home: string, service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext & { beforeEffect(): Promise<void> },
  connectionId: string, capabilityId: string): () => Promise<void> {
  const check = () => requireConnectionForCaller(home, service, caller, connectionId, capabilityId);
  check();
  return async () => { await caller.beforeEffect(); check(); };
}

export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T): T;
export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T, existingOnly: true): T | undefined;
export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T, existingOnly = false): T | undefined {
  return existingOnly ? withConnectorsStore(home, db => operation(new ConnectorObservationStore(db)), true)
    : withConnectorsStore(home, db => operation(new ConnectorObservationStore(db)));
}

/** Shared connector action capability IDs and input schemas. */
export const CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID = "connectors.accounts.list";
export const authorizationInput = { type: "object", properties: { authorization_id: { type: "string", format: "uuid" } }, required: ["authorization_id"] } as const;

const localActionText = { type: "string", minLength: 1, maxLength: 4096 } as const;
export const localSetupInput = { type: "object", properties: {
  display_name: { type: "string", minLength: 1 },
  connection_id: { type: "string", format: "uuid", description: "For updates only, copy an existing connection ID from the query. Omit for new connections so the host generates it." },
  /** A program already on this machine: the person installs it themselves; the Host installs nothing. */
  source: { type: "object", properties: { kind: { const: "executable" }, executable: localActionText }, required: ["kind", "executable"] },
  args: { type: "array", maxItems: 64, items: { type: "string", maxLength: 8192 } },
  cwd: localActionText,
  environment_names: { type: "array", maxItems: 32, uniqueItems: true, items: { type: "string", pattern: "^[A-Z_][A-Z0-9_]{0,99}$" } },
}, required: ["display_name", "source", "args", "cwd", "environment_names"] } as const;
export type LocalMcpSetupInput = InferActionInput<typeof localSetupInput>;

export { CONNECTOR_MCP_CAPABILITY_PREFIX, CUSTOM_MCP_SERVICE, EXTERNAL_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION, isMcpToolCapability };
export const mcpInputFingerprint = (schema: Record<string, unknown>) =>
  createHash("sha256").update(canonicalJsonText(schema, "null")).digest("hex");
