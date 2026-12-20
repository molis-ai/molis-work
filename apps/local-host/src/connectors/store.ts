import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { SQLITE_BUSY_TIMEOUT_MS } from "@molis-ai/molis-work-storage";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { readWorkbenchText, resolveActionErrorText } from "../ui-error-words.js";
import { type ActionCallContext, ActionError, type ActionHandlerBinding, type ActionReference, type ActionView, actionReachesAudience, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPluginConnectionRecordKey } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { type ConnectorAddressFacts, type ConnectorCallObservation, type ConnectorCheckObservation, type ConnectorConnectionAuthMethod, type ConnectorConnectionRecord, type ConnectorConnectionState, type ConnectorConnectionStatus, type ConnectorConnectionView, type ConnectorObservations, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { rollbackPreservingError } from "@molis-ai/molis-work-plugin-sdk";
import { type HomeTables, type SqliteBaseline, createFileSecretStore, idempotentSqliteSchema, type openHomeSqliteDatabase, registerHomeTables, runWithMolisWorkHome, withHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { personalSpacePluginAllowed } from "@molis-ai/molis-work-service-permissions";
import { CONNECTOR_MCP_CAPABILITY_PREFIX, CUSTOM_MCP_SERVICE, EXTERNAL_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION, isMcpToolCapability } from "../local-provider-permissions.js";
import { HOST_CORE_CONNECTION_SERVICES } from "../integration-declarations.js";
import { hostLog } from "../host-log.js";
import { setOffByPluginPage } from "../plugin-page-commands.js";
export {
  assertConnectorText,
  connectorLinks,
  connectorWords,
  literalConnectorWord,
  platformConnectorWords,
  type ConnectorTextSource,
  type ConnectorWordReader,
} from "../integration-declarations.js";

/** Assistant notice observer registered by `assistant/assistant-connection-notices.ts` so `connectors/store.ts` stays a pure acyclic storage leaf. */
export interface ConnectorNoticeCallbacks {
  raise(home: string, input: { connection_id: string; revision: string; failure_class: FailureClass; failing_since: string; name: string; settings_path: string }): boolean;
  settle(home: string, connectionId: string, keepRevision?: string): void;
}
let noticeCallbacks: ConnectorNoticeCallbacks | undefined;
export function registerConnectorNoticeCallbacks(callbacks: ConnectorNoticeCallbacks): void {
  noticeCallbacks = callbacks;
}

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

let nextConnectorSavepoint = 0;

/** Runs `work` as one write: all of it or none (uses a nested SAVEPOINT when `db` is already inside a transaction). */
export function inConnectorTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) {
    const savepoint = `molis_conn_sp_${++nextConnectorSavepoint}`;
    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = work();
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      rollbackPreservingError(error, () => {
        if (db.isOpen && db.isTransaction) db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
      });
      throw error;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    rollbackPreservingError(error, () => db.exec("ROLLBACK"));
    throw error;
  }
}

// ---------------------------------------------------------------------------
// connectors/connection-observations.ts
// ---------------------------------------------------------------------------

/** Latest technical facts, not configuration, grants, request bodies or business results. */
export const CONNECTOR_OBSERVATIONS_SCHEMA = `
  CREATE TABLE connector_observations (
    connection_id TEXT PRIMARY KEY,
    check_json TEXT,
    call_json TEXT
  );
`;

export class ConnectorObservationStore {
  constructor(private readonly db: Pick<DatabaseSync, "prepare">) {}
  read(id: string): ConnectorObservations {
    const row = this.db.prepare("SELECT check_json,call_json FROM connector_observations WHERE connection_id=?").get(id) as { check_json: string | null; call_json: string | null } | undefined;
    return { ...(row?.check_json ? { check: JSON.parse(row.check_json) as ConnectorCheckObservation } : {}),
      ...(row?.call_json ? { call: JSON.parse(row.call_json) as ConnectorCallObservation } : {}) };
  }
  check(id: string, value: ConnectorCheckObservation): void {
    this.db.prepare("INSERT INTO connector_observations(connection_id,check_json) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET check_json=excluded.check_json").run(id, JSON.stringify(value));
  }
  call(id: string, value: ConnectorCallObservation): void {
    this.db.prepare("INSERT INTO connector_observations(connection_id,call_json) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET call_json=excluded.call_json").run(id, JSON.stringify(value));
  }
}

// ---------------------------------------------------------------------------
// connectors/plugin-binding-scopes.ts
// ---------------------------------------------------------------------------

// The `scope_id` a plugin's connection slot binding lives under in `connector_bindings` (S-57 and its X2 extension; the hub decided
// on 2026-10-24 that the column keeps its meaning, an opaque scope key, with no change to the table). This file is the only place the string
// is written or read; nothing else builds one by hand.
//
//   installation slot:  plugin-installation:<install_id>
//   per_record slot:    plugin-installation:<install_id>/project:<project_id>/record:<record_key>
//
// None of the three parts may hold `/`, `:` or a control character, so each scope decodes to exactly one (installation, project,
// record), and a prefix anchored on a separator never reaches another installation's or project's bindings. Lookups match the
// whole scope exactly; removing an installation's or a project's bindings (X4) matches the anchored prefix with `substr`, never `LIKE`.
// The plugin gives only the record key; the installation and the project come from the trusted call.

export const pluginBindingErrors = defineErrorCodes("connector.plugin_bindings", { record_key_invalid: "invalid", scope_invalid: "invalid", account_bound: "conflict" });

const INSTALLATION = "plugin-installation:", PROJECT = "/project:", RECORD = "/record:";
const ID_MAX = 160;
const part = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= ID_MAX && !/[/:\u0000-\u001f\u007f]/u.test(value);

export interface PluginBindingTarget {
  readonly install_id: string;
  /** Both, for a `per_record` slot's binding; neither, for an installation slot's. */
  readonly project_id?: string;
  readonly record_key?: string;
}

/** The one place a binding scope is built. */
export function pluginBindingScope(target: PluginBindingTarget): string {
  if (!part(target.install_id)) throw pluginBindingErrors.scope_invalid("Invalid plugin installation ID", { key: "common.error.invalid" });
  if (target.project_id === undefined && target.record_key === undefined) return INSTALLATION + target.install_id;
  if (!part(target.project_id)) throw pluginBindingErrors.scope_invalid("A record binding needs a project", { key: "workbench.connectors.error.record-project" });
  if (!isPluginConnectionRecordKey(target.record_key)) throw pluginBindingErrors.record_key_invalid("Invalid plugin connection record key", { key: "common.error.invalid" });
  return INSTALLATION + target.install_id + PROJECT + target.project_id + RECORD + target.record_key;
}

/** Whether a scope is a plugin's, which only `pluginBindingScope` may have written. */
export const isPluginBindingScope = (scope: string): boolean => scope.startsWith(INSTALLATION);

/**
 * The `connector_bindings` rows of every `per_record` binding of one project: a plugin scope holding `/project:<project>/record:`.
 * Neither an installation id nor a project id holds `/` or `:`, so that occurs only as the scope's project part, and project
 * `p-1`'s never matches `p-10`'s. Compared with `substr` and `instr`, never `LIKE`. `null` for an id no scope can hold, which has none.
 */
export function projectBindingsWhere(project_id: string): { readonly where: string; readonly parameters: readonly (string | number)[] } | null {
  if (!part(project_id)) return null;
  return { where: "substr(scope_id, 1, ?) = ? AND instr(scope_id, ?) > 0", parameters: [INSTALLATION.length, INSTALLATION, PROJECT + project_id + RECORD] };
}

/** The one place a binding scope is read back; `null` for a scope that is not a plugin's (`home`, a built-in consumer's). */
export function parsePluginBindingScope(scope: string): PluginBindingTarget | null {
  if (!scope.startsWith(INSTALLATION)) return null;
  const [install_id, project, record, ...rest] = scope.slice(INSTALLATION.length).split("/");
  if (rest.length || !part(install_id)) return null;
  if (project === undefined && record === undefined) return { install_id };
  if (!project?.startsWith("project:") || !record?.startsWith("record:")) return null;
  const project_id = project.slice("project:".length), record_key = record.slice("record:".length);
  return part(project_id) && isPluginConnectionRecordKey(record_key) ? { install_id, project_id, record_key } : null;
}

// ---------------------------------------------------------------------------
// connectors/connection-store.ts
// ---------------------------------------------------------------------------

const SERVICE_ID = /^[a-z][a-z0-9-]*(?::[a-z0-9-]+)*$/u;
const EXTERNAL_CONNECTION_ID = /^external-[0-9a-f]{24}$/u;
/** A connection made here (`randomUUID()`), or one an outside account names (`external-` and a digest). */
const isConnectionId = (value: string): boolean => isUuid(value) || EXTERNAL_CONNECTION_ID.test(value);

type ConnectorProtocolConnectionInput = { connectionId: string; serviceId: string; displayName: string;
    credentialRef: string | null; refreshRef?: string | null; expiresRef?: string | null } &
    ({ endpoint: string; transport?: never } | { transport: "stdio"; endpoint?: never });

type Row = Record<string, unknown>;
export interface ConnectorConnectionSecrets {
  get(reference: string): string | null;
  put(reference: string, plaintext: string): void;
  delete(reference: string): void;
}

/** The exact owner key of one binding, not the account it happens to name. */
export interface ConnectorBindingKey {
  readonly scope_id: string;
  readonly plugin_id: string;
  readonly slot_id: string;
}



function connectionFromRow(row: Row): ConnectorConnectionRecord {
  return {
    connection_id: String(row.connection_id), service_id: String(row.service_id),
    display_name: String(row.display_name), account_label: row.account_label === null ? null : String(row.account_label),
    auth_method: row.auth_method as ConnectorConnectionAuthMethod,
    credential_ref: row.credential_ref === null ? null : String(row.credential_ref),
    refresh_ref: row.refresh_ref === null ? null : String(row.refresh_ref),
    expires_ref: row.expires_ref === null ? null : String(row.expires_ref),
    source: row.source as ConnectorConnectionRecord["source"],
    enabled: row.enabled === 1,
    disconnected_at: row.disconnected_at === null ? null : String(row.disconnected_at),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
  };
}

/** Counts UTF-16 units, unless told otherwise: ids a port admits by characters (`bind`) must be counted the same way here. */
function requiredText(value: unknown, field: "name" | "token" | "service" | "scope" | "plugin" | "slot", max?: number, counted: "units" | "characters" = "units"): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw connectorErrors["connector.connection.invalid"](`Missing connection ${field}`,
    { key: field === "name" ? "workbench.connectors.error.name-required" : field === "token" ? "workbench.connectors.error.token-required" : "common.error.invalid" });
  if (max !== undefined && (counted === "characters" ? [...text].length : text.length) > max) {
    throw connectorErrors["connector.connection.invalid"](`Connection ${field} exceeds its length limit`,
      field === "token" ? { key: "workbench.connectors.error.key-limit", args: { limit: max } } : { key: "common.error.invalid" });
  }
  return text;
}

export type ConnectorTokenInput = { serviceId: string; displayName: string; token: string; accountLabel?: string | null; authMethod?: "token" | "oauth" };
function tokenValue(value: string): string {
  const token = requiredText(value, "token", 16_384);
  if (token.length < 8 || /[\r\n]/u.test(token)) throw connectorErrors["connector.connection.invalid"]("Invalid connection token format", { key: "workbench.connectors.error.key-invalid" });
  return token;
}
/** The same validation applies before private staging and before creating a live token connection. */
export function normalizeConnectorTokenInput(input: ConnectorTokenInput): ConnectorTokenInput {
  const serviceId = requiredText(input.serviceId, "service", 100);
  if (!SERVICE_ID.test(serviceId)) throw connectorErrors["connector.connection.invalid"]("Invalid service ID", { key: "common.error.invalid" });
  return { ...input, serviceId, displayName: requiredText(input.displayName, "name"), token: tokenValue(input.token) };
}

/** Consumers use updated_at as a revision: two writes in one clock tick must still differ. */
function nextChange(db: DatabaseSync, id: string, now: Date): string {
  const row = db.prepare("SELECT updated_at FROM connector_connections WHERE connection_id=?").get(id) as { updated_at: string } | undefined;
  return new Date(Math.max(now.getTime(), row ? Date.parse(row.updated_at) + 1 : 0)).toISOString();
}

/**
 * The connection tables, for the Home connectors store's baseline to include (repository-anti-corruption §4.1).
 * `connector_bindings.scope_id` is an opaque scope key: `home`, a built-in consumer's, or a plugin installation's. A plugin's is
 * `plugin-installation:<install>` for an installation slot and `plugin-installation:<install>/project:<project>/record:<key>` for a
 * `per_record` slot, built and read only in plugin-binding-scopes.ts (S-57 extension X2, the hub's 2026-10-24 decision ①).
 */
export const CONNECTOR_CONNECTIONS_SCHEMA = `
  CREATE TABLE connector_connections (
    connection_id TEXT PRIMARY KEY,
    service_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    account_label TEXT,
    auth_method TEXT NOT NULL,
    credential_ref TEXT,
    refresh_ref TEXT,
    expires_ref TEXT,
    source TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    removed_at TEXT,
    disconnected_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    authorized_at TEXT NOT NULL
  );
  CREATE INDEX connector_connections_service_idx
    ON connector_connections(service_id, created_at);
  CREATE UNIQUE INDEX connector_connections_credential_idx
    ON connector_connections(credential_ref) WHERE credential_ref IS NOT NULL;
  CREATE TABLE connector_bindings (
    scope_id TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    slot_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(scope_id, plugin_id, slot_id),
    FOREIGN KEY(connection_id) REFERENCES connector_connections(connection_id)
  );
  CREATE TABLE connector_connection_targets (
    connection_id TEXT PRIMARY KEY,
    origin TEXT NOT NULL,
    FOREIGN KEY(connection_id) REFERENCES connector_connections(connection_id)
  );
  CREATE TABLE connector_services (
    service_id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    install_id TEXT NOT NULL,
    generation TEXT NOT NULL,
    installed INTEGER NOT NULL,
    declaration TEXT NOT NULL,
    facts TEXT NOT NULL,
    words TEXT NOT NULL,
    mark TEXT
  );
  CREATE TABLE connector_connection_confirmations (
    connection_id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    facts TEXT NOT NULL,
    FOREIGN KEY(connection_id) REFERENCES connector_connections(connection_id)
  );
`;

/** Home-scoped metadata over the connectors store's baseline tables. Secret values only live in the existing SecretStore. */
export class ConnectorConnectionStore {
  constructor(private readonly db: DatabaseSync, private readonly secrets: ConnectorConnectionSecrets,
    private readonly now = () => new Date(), private readonly onChange?: (connectionId: string) => void,
    private readonly onBindingChange?: (binding: ConnectorBindingKey) => void) {}

  list(serviceId?: string): ConnectorConnectionRecord[] {
    const sql = serviceId
      ? "SELECT * FROM connector_connections WHERE removed_at IS NULL AND service_id = ? ORDER BY created_at, connection_id"
      : "SELECT * FROM connector_connections WHERE removed_at IS NULL ORDER BY service_id, created_at, connection_id";
    return (serviceId ? this.db.prepare(sql).all(serviceId) : this.db.prepare(sql).all())
      .map((row) => connectionFromRow(row as Row));
  }

  /**
   * The connection's authorization generation: it moves when the connection is authorized (created, a token or OAuth grant saved, a CLI
   * account saved) or disconnected, and not when it is renamed, disabled or enabled, or when a refresh rotates its tokens. A call that
   * started on one generation and finds another was overtaken by the person authorizing or revoking it meanwhile (C-09, BM-1117).
   */
  authorization(connectionId: string): string | null {
    if (!isConnectionId(connectionId)) return null;
    const row = this.db.prepare("SELECT authorized_at FROM connector_connections WHERE connection_id = ? AND removed_at IS NULL").get(connectionId) as { authorized_at: string } | undefined;
    return row?.authorized_at ?? null;
  }

  get(connectionId: string): ConnectorConnectionRecord | null {
    if (!isConnectionId(connectionId)) return null;
    const row = this.db.prepare("SELECT * FROM connector_connections WHERE connection_id = ? AND removed_at IS NULL").get(connectionId) as Row | undefined;
    return row ? connectionFromRow(row) : null;
  }

  require(connectionId: string, serviceId?: string): ConnectorConnectionRecord {
    const connection = this.get(connectionId);
    if (!connection) throw connectorErrors["connector.connection.not_found"]("Connection not found", { key: "workbench.connectors.error.missing" });
    if (serviceId && connection.service_id !== serviceId) throw connectorErrors["connector.connection.service_mismatch"]("Connection belongs to a different service", { key: "workbench.connectors.error.service-mismatch" });
    return connection;
  }

  private rememberAddresses(id: string, service: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO connector_connection_confirmations(connection_id,plugin_id,facts)
      SELECT ?,plugin_id,facts FROM connector_services WHERE service_id=?`).run(id, service);
  }

  /** Consent follows the service owner across installations. A new owner needs consent even for identical addresses. */
  addressChange(connection: ConnectorConnectionRecord) {
    if (connection.disconnected_at || HOST_CORE_CONNECTION_SERVICES.some(service => service.service_id === connection.service_id)) return;
    const row = this.db.prepare(`SELECT s.generation, s.facts, c.facts AS previous, s.plugin_id=c.plugin_id AS same_owner FROM connector_services s
      LEFT JOIN connector_connection_confirmations c ON c.connection_id=? WHERE s.service_id=?`)
      .get(connection.connection_id, connection.service_id) as { generation: string; facts: string; previous: string | null; same_owner: number | null } | undefined;
    if (!row) return "missing" as const;
    if (row.same_owner && row.facts === row.previous) return;
    return { revision: connection.updated_at, generation: row.generation,
      previous: row.previous === null ? null : JSON.parse(row.previous) as ConnectorAddressFacts, current: JSON.parse(row.facts) as ConnectorAddressFacts };
  }

  confirmAddresses(id: string, revision: string, generation: string, protocol?: ConnectorProtocolConfiguration): void {
    inConnectorTransaction(this.db, () => {
      const connection = this.require(id), change = this.addressChange(connection);
      if (!change || change === "missing" || revision !== change.revision || generation !== change.generation)
        throw connectorErrors["connector.connection.invalid"]("Connection or service changed", { key: "workbench.connectors.error.changed" });
      if (protocol) {
        new ConnectorProtocolStore(this.db).save(protocol);
        if (protocol.protocol === "mcp" && "endpoint" in protocol && typeof protocol.endpoint === "string") {
          this.db.prepare("INSERT OR REPLACE INTO connector_connection_targets(connection_id,origin) VALUES (?,?)")
            .run(id, new URL(protocol.endpoint).origin);
        }
      }
      this.rememberAddresses(id, connection.service_id);
      const now = nextChange(this.db, id, this.now());
      this.db.prepare("UPDATE connector_connections SET updated_at=?,authorized_at=? WHERE connection_id=?").run(now, now, id);
    });
    this.onChange?.(id);
  }

  state(connection: ConnectorConnectionRecord): ConnectorConnectionState {
    if (!connection.enabled) return "disconnected";
    if (connection.disconnected_at) return "disconnected";
    if (this.addressChange(connection)) return "reauth_required";
    if (connection.auth_method === "none") return "connected";
    if (connection.auth_method === "mcp" && !connection.credential_ref) return "connected";
    if (connection.auth_method === "cli") return connection.account_label ? "connected" : "reauth_required";
    if (!connection.credential_ref) return "reauth_required";
    try {
      if (this.secrets.get(connection.credential_ref)?.trim()) return "connected";
    } catch { /* Unreadable secrets require repair. */ }
    return "reauth_required";
  }

  view(connection: ConnectorConnectionRecord): ConnectorConnectionView {
    const targetOrigin = this.targetOrigin(connection.connection_id), confirmation = this.addressChange(connection);
    return {
      connection_id: connection.connection_id, service_id: connection.service_id,
      display_name: connection.display_name, account_label: connection.account_label,
      auth_method: connection.auth_method, source: connection.source, enabled: connection.enabled, state: this.state(connection),
      ...(targetOrigin ? { target_origin: targetOrigin } : {}),
      ...(confirmation && confirmation !== "missing" ? { confirmation } : {}),
    };
  }

  targetOrigin(connectionId: string): string | null {
    this.require(connectionId);
    const row = this.db.prepare("SELECT origin FROM connector_connection_targets WHERE connection_id = ?")
      .get(connectionId) as { origin: string } | undefined;
    return row?.origin ?? null;
  }

  /** Prevent an API or MCP key, or a tenant's service account (BL-595), from silently being sent to a different host. The caller names the service whose connection is pinned; this store names none. */
  assertTarget(connectionId: string, serviceId: string, address: string): string {
    this.require(connectionId, serviceId);
    const origin = pinnableOrigin(address);
    const previous = this.targetOrigin(connectionId);
    if (previous && previous !== origin) throw connectorErrors["connector.connection.service_mismatch"]("Connection is pinned to another origin", { key: "workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", args: { pinned: previous, origin } });
    this.db.prepare("INSERT OR IGNORE INTO connector_connection_targets (connection_id,origin) VALUES (?,?)").run(connectionId, origin);
    if (this.targetOrigin(connectionId) !== origin) throw connectorErrors["connector.connection.service_mismatch"]("Connection origin changed", { key: "workbench.connectors.error.different-site" });
    return origin;
  }

  /**
   * Move a connection's pin to another origin. Only the person's own entry may call it: the model settings page, when the person
   * changes the address of the provider whose key the connection holds (user decision 108, 2026-12-04). `assertTarget` stays the rule
   * for everyone else. A connection any binding holds (a plugin slot, a built-in consumer) keeps its pin: moving it would carry a key
   * someone else relies on to an address they never saw. The caller also refuses one another provider uses; this store does not know
   * the providers.
   */
  retarget(connectionId: string, serviceId: string, address: string, expectedRevision?: string): string {
    let changed = false;
    const origin = inConnectorTransaction(this.db, () => {
      const row = this.require(connectionId, serviceId);
      if (expectedRevision !== undefined && row.updated_at !== expectedRevision) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before retargeting", { key: "workbench.connectors.error.key-changed" });
      }
      const nextOrigin = pinnableOrigin(address);
      if (this.targetOrigin(connectionId) === nextOrigin) return nextOrigin;
      if (this.held(connectionId)) throw connectorErrors["connector.connection.service_mismatch"]("Connection is in use elsewhere", { key: "workbench.connectors.error.site-in-use", args: { origin: nextOrigin } });
      const now = nextChange(this.db, connectionId, this.now());
      const updated = this.db.prepare("UPDATE connector_connections SET updated_at = ? WHERE connection_id = ? AND updated_at = ?").run(now, connectionId, row.updated_at) as { changes?: number | bigint };
      if (Number(updated.changes ?? 0) !== 1) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before retargeting", { key: "workbench.connectors.error.key-changed" });
      }
      this.db.prepare("INSERT INTO connector_connection_targets(connection_id,origin) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET origin=excluded.origin").run(connectionId, nextOrigin);
      changed = true;
      return nextOrigin;
    });
    if (changed) this.onChange?.(connectionId);
    return origin;
  }

  /** Whether any binding (a plugin's slot or a built-in consumer's) holds the connection; reads only. */
  held(connectionId: string): boolean {
    return this.db.prepare("SELECT 1 FROM connector_bindings WHERE connection_id = ? LIMIT 1").get(connectionId) !== undefined;
  }

  createToken(input: ConnectorTokenInput): ConnectorConnectionRecord {
    const { serviceId, displayName, token } = normalizeConnectorTokenInput(input);
    const connectionId = randomUUID();
    const ref = `connector-connection:${connectionId}:token`;
    const now = this.now().toISOString();
    this.secrets.put(ref, token);
    try {
      inConnectorTransaction(this.db, () => {
        this.db.prepare(`INSERT INTO connector_connections
          (connection_id,service_id,display_name,account_label,auth_method,credential_ref,refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(connectionId, serviceId, displayName,
          input.accountLabel?.trim() || null, input.authMethod ?? "token", ref, null, null, "managed", null, now, now, now);
        this.rememberAddresses(connectionId, serviceId);
      });
    } catch (error) {
      this.secrets.delete(ref);
      throw error;
    }
    return this.require(connectionId);
  }

  /** Register only after the protocol adapter has completed its real handshake. */
  saveProtocol(input: ConnectorProtocolConnectionInput, protocol?: ConnectorProtocolConfiguration): ConnectorConnectionRecord {
    if (!isConnectionId(input.connectionId) || !SERVICE_ID.test(input.serviceId)) throw connectorErrors["connector.connection.invalid"]("Invalid connection or service ID", { key: "common.error.invalid" });
    const displayName = requiredText(input.displayName, "name");
    let endpoint: URL | null = null;
    if (input.transport !== "stdio") {
      try { endpoint = new URL(input.endpoint); } catch { throw connectorErrors["connector.connection.invalid"]("Invalid MCP endpoint", { key: "workbench.connectors.error.endpoint-invalid" }); }
    }
    if (endpoint && (endpoint.username || endpoint.password || endpoint.hash || (endpoint.protocol !== "https:" && !isLoopbackHttpUrl(endpoint)))) throw connectorErrors["connector.connection.invalid"]("Invalid MCP endpoint", { key: "workbench.connectors.error.endpoint-invalid" });
    for (const ref of [input.credentialRef, input.refreshRef, input.expiresRef]) {
      if (ref && !ref.startsWith(`connector-protocol:${input.connectionId}:`)) throw connectorErrors["connector.connection.invalid"]("Invalid MCP credential reference", { key: "common.error.invalid" });
    }
    if (input.credentialRef && !this.secrets.get(input.credentialRef)?.trim()) throw connectorErrors["connector.connection.disconnected"]("Connection credentials are incomplete", { key: "workbench.connectors.error.credentials-missing" });
    const hadExisting = inConnectorTransaction(this.db, () => {
      const raw = this.db.prepare("SELECT * FROM connector_connections WHERE connection_id = ?").get(input.connectionId) as Row | undefined;
      if (raw && raw.removed_at !== null) throw connectorErrors["connector.connection.invalid"]("Cannot reuse a removed connection", { key: "workbench.connectors.error.removed" });
      const existing = raw ? connectionFromRow(raw) : null;
      if (existing && (existing.service_id !== input.serviceId || existing.auth_method !== "mcp")) throw connectorErrors["connector.connection.service_mismatch"]("Connection belongs to a different service", { key: "workbench.connectors.error.service-mismatch" });
      const now = nextChange(this.db, input.connectionId, this.now());
      this.db.prepare(`INSERT INTO connector_connections
        (connection_id,service_id,display_name,account_label,auth_method,credential_ref,refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(connection_id) DO UPDATE SET
        display_name=excluded.display_name,credential_ref=excluded.credential_ref,refresh_ref=excluded.refresh_ref,
        expires_ref=excluded.expires_ref,disconnected_at=NULL,updated_at=excluded.updated_at,authorized_at=excluded.authorized_at`)
        .run(input.connectionId, input.serviceId, displayName, null, "mcp", input.credentialRef,
          input.refreshRef ?? null, input.expiresRef ?? null, "managed", null, existing?.created_at ?? now, now, now);
      this.rememberAddresses(input.connectionId, input.serviceId);
      if (endpoint) this.db.prepare("INSERT INTO connector_connection_targets(connection_id,origin) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET origin=excluded.origin").run(input.connectionId, endpoint.origin);
      else this.db.prepare("DELETE FROM connector_connection_targets WHERE connection_id=?").run(input.connectionId);
      if (protocol) new ConnectorProtocolStore(this.db).save(protocol);
      return Boolean(existing);
    });
    if (hadExisting) this.onChange?.(input.connectionId);
    return this.require(input.connectionId);
  }

  /** OAuth writes scoped secrets first; this registers their stable references and account identity. */
  upsertOAuth(input: {
    connectionId: string; serviceId: string; displayName: string; accountLabel?: string | null;
    accessRef: string; refreshRef: string | null; expiresRef?: string | null;
    stableAccountValidated?: boolean;
  }, protocol?: ConnectorProtocolConfiguration, tenantOrigin?: string | null): ConnectorConnectionRecord {
    if (!isConnectionId(input.connectionId) || !SERVICE_ID.test(input.serviceId)) {
      throw connectorErrors["connector.connection.invalid"]("Invalid OAuth connection ID", { key: "common.error.invalid" });
    }
    const displayName = requiredText(input.displayName, "name");
    if (!this.secrets.get(input.accessRef)?.trim() || (input.refreshRef && !this.secrets.get(input.refreshRef)?.trim())) {
      throw connectorErrors["connector.connection.disconnected"]("Connection credentials are incomplete", { key: "workbench.connectors.error.credentials-missing" });
    }
    const hadExisting = inConnectorTransaction(this.db, () => {
      const raw = this.db.prepare("SELECT * FROM connector_connections WHERE connection_id = ?").get(input.connectionId) as Row | undefined;
      if (raw && raw.removed_at !== null) {
        throw connectorErrors["connector.connection.invalid"]("Cannot reuse a removed connection", { key: "workbench.connectors.error.removed" });
      }
      const existing = raw ? connectionFromRow(raw) : null;
      if (existing && (existing.service_id !== input.serviceId || existing.auth_method !== "oauth")) {
        throw connectorErrors["connector.connection.service_mismatch"]("OAuth grant belongs to a different service", { key: "workbench.connectors.error.service-mismatch" });
      }
      if (!input.stableAccountValidated && existing?.account_label && input.accountLabel && existing.account_label !== input.accountLabel.trim()) {
        throw connectorErrors["connector.connection.service_mismatch"]("OAuth account differs from the connected account", { key: "workbench.connectors.error.account-mismatch" });
      }
      const now = nextChange(this.db, input.connectionId, this.now());
      this.db.prepare(`INSERT INTO connector_connections
        (connection_id,service_id,display_name,account_label,auth_method,credential_ref,refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(connection_id) DO UPDATE SET
          display_name=excluded.display_name,account_label=excluded.account_label,
          credential_ref=excluded.credential_ref,refresh_ref=excluded.refresh_ref,expires_ref=excluded.expires_ref,
          disconnected_at=NULL,updated_at=excluded.updated_at,authorized_at=excluded.authorized_at`)
        .run(input.connectionId, input.serviceId, displayName,
          input.accountLabel?.trim() || existing?.account_label || null, "oauth",
          input.accessRef, input.refreshRef, input.expiresRef ?? null, "managed", null,
          existing?.created_at ?? now, now, now);
      this.rememberAddresses(input.connectionId, input.serviceId);
      if (tenantOrigin) this.assertTarget(input.connectionId, input.serviceId, tenantOrigin);
      if (protocol) new ConnectorProtocolStore(this.db).save(protocol);
      return Boolean(existing);
    });
    if (hadExisting) this.onChange?.(input.connectionId);
    return this.require(input.connectionId);
  }

  /** CLI secrets stay in the official CLI; this records its verified current account under one stable id per CLI account. */
  cliRevisions(serviceId: string): ReadonlyMap<string, string> {
    const rows = this.db.prepare("SELECT connection_id,updated_at FROM connector_connections WHERE service_id=? AND auth_method='cli'").all(serviceId) as Array<{ connection_id: string; updated_at: string }>;
    return new Map(rows.map(row => [row.connection_id, row.updated_at]));
  }

  saveCli(input: { serviceId: string; displayName: string; externalId: string; accountLabel: string; expectedRevisions?: ReadonlyMap<string, string> }): ConnectorConnectionRecord {
    if (!SERVICE_ID.test(input.serviceId) || !input.externalId.trim()) throw connectorErrors["connector.connection.invalid"]("Invalid external connection ID", { key: "common.error.invalid" });
    const connectionId = `external-${createHash("sha256").update(input.serviceId).update("\0external\0").update(input.externalId).digest("hex").slice(0, 24)}`;
    const existing = this.db.prepare("SELECT updated_at,removed_at FROM connector_connections WHERE connection_id=?").get(connectionId) as { updated_at: string; removed_at: string | null } | undefined;
    if (input.expectedRevisions ? input.expectedRevisions.get(connectionId) !== existing?.updated_at : existing) throw connectorErrors["connector.connection.invalid"]("Connection changed during CLI verification", { key: "workbench.connectors.error.check-changed" });
    const now = nextChange(this.db, connectionId, this.now());
    inConnectorTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO connector_connections
        (connection_id,service_id,display_name,account_label,auth_method,credential_ref,refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at)
        VALUES (?,?,?,?,'cli',NULL,NULL,NULL,'external',NULL,?,?,?)
        ON CONFLICT(connection_id) DO UPDATE SET display_name=excluded.display_name,account_label=excluded.account_label,
          disconnected_at=NULL,removed_at=NULL,enabled=1,updated_at=excluded.updated_at,authorized_at=excluded.authorized_at`)
        .run(connectionId, input.serviceId, requiredText(input.displayName, "name"), input.accountLabel, now, now, now);
      this.rememberAddresses(connectionId, input.serviceId);
    });
    if (existing) this.onChange?.(connectionId);
    return this.require(connectionId);
  }

  rename(connectionId: string, displayName: string): ConnectorConnectionRecord {
    this.require(connectionId);
    this.db.prepare("UPDATE connector_connections SET display_name = ?, updated_at = ? WHERE connection_id = ?")
      .run(requiredText(displayName, "name"), nextChange(this.db, connectionId, this.now()), connectionId);
    return this.require(connectionId);
  }

  replaceToken(connectionId: string, token: string): ConnectorConnectionRecord {
    const connection = this.require(connectionId);
    if (!(["token", "oauth"] as string[]).includes(connection.auth_method) || !connection.credential_ref) throw connectorErrors["connector.connection.invalid"]("Connection does not support token updates", { key: "workbench.connectors.error.key-unsupported" });
    const value = tokenValue(token);
    this.secrets.put(connection.credential_ref, value);
    if (connection.auth_method === "token") new ConnectorProtocolStore(this.db).remove(connectionId);
    const now = nextChange(this.db, connectionId, this.now());
    this.db.prepare("UPDATE connector_connections SET disconnected_at = NULL, updated_at = ?, authorized_at = ? WHERE connection_id = ?").run(now, now, connectionId);
    this.onChange?.(connectionId);
    return this.require(connectionId);
  }

  setEnabled(connectionId: string, enabled: boolean): ConnectorConnectionRecord {
    this.require(connectionId);
    this.db.prepare("UPDATE connector_connections SET enabled = ?, updated_at = ? WHERE connection_id = ?")
      .run(enabled ? 1 : 0, nextChange(this.db, connectionId, this.now()), connectionId);
    this.onChange?.(connectionId);
    return this.require(connectionId);
  }

  remove(connectionId: string): void {
    this.disconnect(connectionId);
    this.db.prepare("UPDATE connector_connections SET removed_at = ? WHERE connection_id = ?").run(this.now().toISOString(), connectionId);
    this.onChange?.(connectionId);
  }

  disconnect(connectionId: string): ConnectorConnectionRecord {
    const connection = this.require(connectionId);
    // Leave the row in place so plugin bindings can show the missing account.
    if (connection.credential_ref && connection.source !== "external") { this.secrets.delete(connection.credential_ref); this.secrets.delete(`${connection.credential_ref}:client`); }
    if (connection.refresh_ref && connection.source !== "external") this.secrets.delete(connection.refresh_ref);
    if (connection.expires_ref && connection.source !== "external") this.secrets.delete(connection.expires_ref);
    if (isUuid(connectionId)) for (const name of ["access", "oauth", "expires", "client", "verifier", "environment"]) this.secrets.delete(`connector-protocol:${connectionId}:${name}`);
    const now = nextChange(this.db, connectionId, this.now());
    this.db.prepare("UPDATE connector_connections SET disconnected_at = ?, updated_at = ?, authorized_at = ? WHERE connection_id = ?")
      .run(now, now, now, connectionId);
    this.db.prepare(`DELETE FROM connector_services WHERE service_id=? AND installed=0 AND NOT EXISTS
      (SELECT 1 FROM connector_connections WHERE service_id=? AND disconnected_at IS NULL AND removed_at IS NULL)`)
      .run(connection.service_id, connection.service_id);
    this.onChange?.(connectionId);
    return this.require(connectionId);
  }

  resolveToken(connectionId: string, serviceId: string): string {
    const connection = this.require(connectionId, serviceId);
    if (!connection.enabled || connection.disconnected_at || this.addressChange(connection) || !connection.credential_ref) throw connectorErrors["connector.connection.disconnected"]("Selected connection is disconnected or unconfirmed", { key: "workbench.connectors.error.disconnected" });
    const token = this.secrets.get(connection.credential_ref)?.trim();
    if (!token) throw connectorErrors["connector.connection.disconnected"]("Connection requires authorization", { key: "workbench.connectors.error.reconnect" });
    return token;
  }

  bind(input: { scopeId: string; pluginId: string; slotId: string; serviceId: string; connectionId: string; expectedConnectionId?: string }): void {
    const connection = this.require(input.connectionId, input.serviceId);
    if (this.state(connection) !== "connected") throw connectorErrors["connector.connection.disconnected"]("Connection requires authorization", { key: "workbench.connectors.error.reconnect" });
    // A plugin's scope is written only by `pluginBindingScope` (plugin-binding-scopes.ts, where the encoding is described):
    // `plugin-installation:<install>`, or `…/project:<project>/record:<key>` for a `per_record` slot. One that does not read back is refused.
    const scope = typeof input.scopeId === "string" && isPluginBindingScope(input.scopeId) ? input.scopeId : requiredText(input.scopeId, "scope", 512);
    const target = parsePluginBindingScope(scope);
    if (isPluginBindingScope(scope) && !target) throw pluginBindingErrors.scope_invalid("Invalid plugin binding scope", { key: "common.error.invalid" });
    const plugin = requiredText(input.pluginId, "plugin", 160, "characters");
    const slot = requiredText(input.slotId, "slot", 160, "characters");
    const now = this.now().toISOString();
    if (input.expectedConnectionId === connection.connection_id) {
      if (this.binding(scope, plugin, slot)?.connection_id === connection.connection_id) return;
      throw pluginBindingErrors.account_bound("Bound account changed before the switch", { key: "workbench.connectors.error.binding-changed" });
    }
    if (input.expectedConnectionId !== undefined) {
      const updated = this.db.prepare(`UPDATE connector_bindings SET connection_id=?, updated_at=?
        WHERE scope_id=? AND plugin_id=? AND slot_id=? AND connection_id=?`).run(connection.connection_id, now, scope, plugin, slot, input.expectedConnectionId);
      if (!updated.changes) throw pluginBindingErrors.account_bound("Bound account changed before the switch", { key: "workbench.connectors.error.binding-changed" });
    } else if (target?.record_key !== undefined) {
      const inserted = inConnectorTransaction(this.db, () => {
        const result = this.db.prepare(`INSERT INTO connector_bindings (scope_id,plugin_id,slot_id,connection_id,updated_at)
          VALUES (?,?,?,?,?) ON CONFLICT(scope_id,plugin_id,slot_id) DO NOTHING`).run(scope, plugin, slot, connection.connection_id, now);
        if (!result.changes && this.binding(scope, plugin, slot)?.connection_id !== connection.connection_id)
          throw pluginBindingErrors.account_bound("A record already has an account", { key: "workbench.connectors.error.already-bound" });
        return result.changes;
      });
      if (!inserted) return;
    } else {
      this.db.prepare(`INSERT INTO connector_bindings (scope_id,plugin_id,slot_id,connection_id,updated_at)
        VALUES (?,?,?,?,?) ON CONFLICT(scope_id,plugin_id,slot_id) DO UPDATE SET connection_id=excluded.connection_id,updated_at=excluded.updated_at`)
        .run(scope, plugin, slot, connection.connection_id, now);
    }
    this.onBindingChange?.({ scope_id: scope, plugin_id: plugin, slot_id: slot });
  }

  binding(scopeId: string, pluginId: string, slotId: string): ConnectorConnectionRecord | null {
    const row = this.db.prepare(`SELECT c.* FROM connector_bindings b JOIN connector_connections c USING(connection_id)
      WHERE b.scope_id = ? AND b.plugin_id = ? AND b.slot_id = ?`).get(scopeId, pluginId, slotId) as Row | undefined;
    return row ? connectionFromRow(row) : null;
  }

  /** A deleted project's `per_record` bindings, of every plugin (S-71); the accounts themselves stay. */
  forgetProjectBindings(projectId: string): number {
    const match = projectBindingsWhere(projectId);
    return forgetBindings(this.db, match, this.onBindingChange);
  }

  /**
   * The plugins' bindings, each read back from its scope: installation slots and `per_record` ones, of every connection or of one. A caller
   * asks what one connection is bound to, which the platform reports as its uses (`connectors.plugin_slot.usages`, T-121). A scope that is
   * not a plugin's is a built-in consumer's, not listed.
   */
  pluginBindings(connectionId?: string): Array<PluginBindingTarget & { plugin_id: string; slot_id: string }> {
    return connectorBindingRows(this.db, connectionId).flatMap(row => { const target = parsePluginBindingScope(row.scope_id); return target ? [{ ...target, plugin_id: row.plugin_id, slot_id: row.slot_id }] : []; });
  }

  unbind(scopeId: string, pluginId: string, slotId: string): void {
    const result = this.db.prepare("DELETE FROM connector_bindings WHERE scope_id = ? AND plugin_id = ? AND slot_id = ?")
      .run(scopeId, pluginId, slotId);
    if (result.changes) this.onBindingChange?.({ scope_id: scopeId, plugin_id: pluginId, slot_id: slotId });
  }
}

/** The origin a connection may be pinned to: HTTPS, or HTTP on this computer, with no user name or password. */
function pinnableOrigin(address: string): string {
  let endpoint: URL;
  try { endpoint = new URL(address); } catch { throw connectorErrors["connector.connection.invalid"]("Invalid service address", { key: "workbench.connectors.error.address-invalid" }); }
  if ((!isLoopbackHttpUrl(endpoint) && endpoint.protocol !== "https:") || endpoint.username || endpoint.password) {
    throw connectorErrors["connector.connection.invalid"]("Unsupported service address", { key: "workbench.connectors.error.address-invalid" });
  }
  return endpoint.origin;
}

/** The binding rows of one connection, or of every one: one statement, kept out of the class so the store stays inside its size limit. */
function connectorBindingRows(db: DatabaseSync, connectionId?: string): Array<{ scope_id: string; plugin_id: string; slot_id: string }> {
  return (connectionId === undefined
    ? db.prepare("SELECT scope_id, plugin_id, slot_id FROM connector_bindings ORDER BY scope_id, plugin_id, slot_id").all()
    : db.prepare("SELECT scope_id, plugin_id, slot_id FROM connector_bindings WHERE connection_id = ? ORDER BY scope_id, plugin_id, slot_id").all(connectionId)) as Array<{ scope_id: string; plugin_id: string; slot_id: string }>;
}

/**
 * Every binding under one plugin name of one scope, such as the image namespace the Host derives for a sandboxed installation (BL-491); the accounts stay.
 * A function over the connection, not a method, so the store stays inside its size limit.
 */
export function forgetPluginBindings(db: DatabaseSync, scopeId: string, pluginId: string, onBindingChange?: (binding: ConnectorBindingKey) => void): number {
  return forgetBindings(db, { where: "scope_id = ? AND plugin_id = ?", parameters: [scopeId, pluginId] }, onBindingChange);
}

/** Whether a scope holds any binding of the plugin's slots; reads only. */
export function hasPluginBindings(db: DatabaseSync, scopeId: string, pluginId: string): boolean {
  return db.prepare("SELECT 1 FROM connector_bindings WHERE scope_id = ? AND plugin_id = ? LIMIT 1").get(scopeId, pluginId) !== undefined;
}


/** Deletes the bindings `match` selects and tells `onBindingChange` about each one that went. */
function forgetBindings(db: DatabaseSync, match: { readonly where: string; readonly parameters: readonly (string | number)[] } | null,
  onBindingChange?: (binding: ConnectorBindingKey) => void): number {
  if (!match) return 0;
  const bindings = db.prepare(`SELECT scope_id,plugin_id,slot_id FROM connector_bindings WHERE ${match.where}`).all(...match.parameters)
    .map(row => ({ scope_id: String(row.scope_id), plugin_id: String(row.plugin_id), slot_id: String(row.slot_id) }));
  const result = db.prepare(`DELETE FROM connector_bindings WHERE ${match.where}`).run(...match.parameters);
  for (const binding of bindings) onBindingChange?.(binding);
  return Number(result.changes);
}

// ---------------------------------------------------------------------------
// connectors/protocol-store.ts
// ---------------------------------------------------------------------------

type Database = Pick<DatabaseSync, "prepare" | "exec">;

export const CONNECTOR_AUTH_TTL_MS = 10 * 60_000;
export interface ConnectorProtocolConfiguration {
  connectionId: string;
  serviceId: string;
  protocol: "mcp" | "oauth" | "cli" | "token";
  grantedScopes?: string[];
}
export interface ConnectorAuthorizationSession<T extends ConnectorProtocolConfiguration> {
  state: string;
  origin: string;
  createdAt: number;
  configuration: T;
}

/** The protocol tables, for the Home connectors store's baseline to include (repository-anti-corruption §4.1). */
export const CONNECTOR_PROTOCOLS_SCHEMA = `
  CREATE TABLE connector_protocols (connection_id TEXT PRIMARY KEY, configuration_json TEXT NOT NULL);
  CREATE TABLE connector_authorization_sessions
    (state TEXT PRIMARY KEY, origin TEXT NOT NULL, created_at INTEGER NOT NULL, configuration_json TEXT NOT NULL);
`;

export class ConnectorProtocolStore {
  /** Over the connectors store's baseline tables. */
  constructor(private readonly db: Database, private readonly discardStage?: (sessionId: string) => void) {}
  private clearStage(configuration: string): void {
    const config = JSON.parse(configuration) as { sessionId?: string; connectionId: string };
    if (config.sessionId && config.sessionId !== config.connectionId) this.discardStage?.(config.sessionId);
  }
  get<T extends ConnectorProtocolConfiguration>(id: string): T | null {
    const row = this.db.prepare("SELECT configuration_json FROM connector_protocols WHERE connection_id=?").get(id) as { configuration_json: string } | undefined;
    return row ? JSON.parse(row.configuration_json) as T : null;
  }
  save(configuration: ConnectorProtocolConfiguration): void {
    this.db.prepare("INSERT INTO connector_protocols(connection_id,configuration_json) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET configuration_json=excluded.configuration_json")
      .run(configuration.connectionId, JSON.stringify(configuration));
  }
  discardConnectionSessions(connectionId: string): void {
    const rows = this.db.prepare("DELETE FROM connector_authorization_sessions WHERE json_extract(configuration_json, '$.connectionId')=? RETURNING configuration_json")
      .all(connectionId) as Array<{ configuration_json: string }>;
    for (const row of rows) this.clearStage(row.configuration_json);
  }
  remove(connectionId: string): void {
    this.discardConnectionSessions(connectionId);
    this.db.prepare("DELETE FROM connector_protocols WHERE connection_id=?").run(connectionId);
  }
  begin<T extends ConnectorProtocolConfiguration>(origin: string, configuration: T, now = Date.now()): string {
    const expired = this.db.prepare("DELETE FROM connector_authorization_sessions WHERE created_at<? OR created_at>? RETURNING configuration_json")
      .all(now - CONNECTOR_AUTH_TTL_MS, now) as Array<{ configuration_json: string }>;
    for (const row of expired) this.clearStage(row.configuration_json);
    const state = randomBytes(32).toString("base64url");
    this.db.prepare("INSERT INTO connector_authorization_sessions(state,origin,created_at,configuration_json) VALUES (?,?,?,?)")
      .run(state, origin, now, JSON.stringify(configuration));
    return state;
  }
  update(state: string, configuration: ConnectorProtocolConfiguration): void {
    this.db.prepare("UPDATE connector_authorization_sessions SET configuration_json=CASE WHEN json_extract(configuration_json,'$.claimed')=1 THEN json_set(?,'$.claimed',1) ELSE ? END WHERE state=?")
      .run(JSON.stringify(configuration), JSON.stringify(configuration), state);
  }
  sessionsForPlugin(pluginId: string): string[] {
    const rows = this.db.prepare(`SELECT state FROM connector_authorization_sessions
      WHERE json_extract(configuration_json,'$.serviceId') IN (SELECT service_id FROM connector_services WHERE plugin_id=?)`)
      .all(pluginId) as Array<{ state: string }>;
    return rows.map(row => row.state);
  }
  discard(state: string): void {
    const row = this.db.prepare("SELECT configuration_json FROM connector_authorization_sessions WHERE state=?").get(state) as { configuration_json: string } | undefined;
    if (row) this.clearStage(row.configuration_json);
    this.db.prepare("DELETE FROM connector_authorization_sessions WHERE state=?").run(state);
  }
  /** A device authorization may be polled; only its final commit consumes the session. */
  read<T extends ConnectorProtocolConfiguration>(state: string, origin: string, now = Date.now()): ConnectorAuthorizationSession<T> {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(state)) throw connectorErrors["connector.connection.invalid"]("Invalid authorization state", { key: "workbench.connectors.error.state-invalid" });
    const row = this.db.prepare("SELECT created_at,configuration_json FROM connector_authorization_sessions WHERE state=? AND origin=? AND COALESCE(json_extract(configuration_json, '$.claimed'),0)=0")
      .get(state, origin) as { created_at: number; configuration_json: string } | undefined;
    if (!row || now < row.created_at || now - row.created_at > CONNECTOR_AUTH_TTL_MS) throw connectorErrors["connector.connection.invalid"]("Authorization session missing or expired", { key: "workbench.connectors.error.session-expired" });
    return { state, origin, createdAt: row.created_at, configuration: JSON.parse(row.configuration_json) as T };
  }
  /** Consume only the matching method, with its original origin for MCP and device authorization. */
  consume<T extends ConnectorProtocolConfiguration>(state: string, origin: string, now = Date.now(), method?: "mcp" | "device"): ConnectorAuthorizationSession<T> {
    return this.claim(state, now, origin, method);
  }
  /** The OAuth callback checks its origin after taking the state (S-101). */
  take<T extends ConnectorProtocolConfiguration>(state: string, now = Date.now(), method?: "oauth"): ConnectorAuthorizationSession<T> {
    return this.claim(state, now, null, method);
  }
  private claim<T extends ConnectorProtocolConfiguration>(state: string, now: number, origin: string | null, method?: "oauth" | "mcp" | "device"): ConnectorAuthorizationSession<T> {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(state)) throw connectorErrors["connector.connection.invalid"]("Invalid authorization state", { key: "workbench.connectors.error.state-invalid" });
    const match = `state=? AND (? IS NULL OR origin=?) AND (? IS NULL OR
      CASE WHEN json_extract(configuration_json, '$.grant')='device' THEN 'device' ELSE json_extract(configuration_json, '$.protocol') END=?)
      AND COALESCE(json_extract(configuration_json, '$.claimed'),0)=0`;
    // An uninstall can still find and cancel a claimed session while its token exchange is in flight.
    const row = this.db.prepare(`UPDATE connector_authorization_sessions SET configuration_json=json_set(configuration_json,'$.claimed',1)
      WHERE ${match} RETURNING origin,created_at,configuration_json`).get(state, origin, origin, method ?? null, method ?? null) as
      { origin: string; created_at: number; configuration_json: string } | undefined;
    if (!row) throw connectorErrors["connector.connection.invalid"]("Authorization session missing or already used", { key: "workbench.connectors.error.session-used" });
    if (now < row.created_at || now - row.created_at > CONNECTOR_AUTH_TTL_MS) {
      this.discard(state);
      throw connectorErrors["connector.connection.invalid"]("Authorization expired", { key: "workbench.connectors.error.expired" });
    }
    const { claimed: _, ...configuration } = JSON.parse(row.configuration_json);
    return { state, origin: row.origin, createdAt: row.created_at, configuration: configuration as T };
  }

}

// ---------------------------------------------------------------------------
// connector-status-projection.ts
// ---------------------------------------------------------------------------

/**
 * What a check says about the connection itself. A model provider's check (`subject`) uses the connection's key with the provider's own
 * address and model: it speaks for the key when it passed or the key was refused, but a wrong model name or an unreachable address is the
 * provider's fault, so it leaves the connection as it was rather than showing every use of the same key as failed.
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
  // A run of failures on this version's last call (ASC-58) says what the calls found, and stands until it ends (a call that goes through;
  // a passing check ends `reauth` and `unavailable`, not `denied`, as an account read passes while a call's permission is gone): a service that could not be reached is not
  // "connected", and a refused key or a login that ran out is an authorization to give again. One lost result alone stays "unknown"
  // (ASC-16): the service is taken as unreachable once it answered with a failure or failed more than once.
  const failing = observations.call?.revision === revision && observations.call.failures ? observations.call : undefined;
  const run = failing?.failure_class === "unavailable" && failing.outcome === "unknown" && failing.failures === 1 ? undefined : failing?.failure_class;
  const recentCall = failing ?? (observations.call?.revision === revision && (!check || observations.call.at > check.at) ? observations.call : undefined);
  const connectivity = !active ? "disconnected" : input.live === false ? check?.outcome === "failed" ? "failed" : "disconnected"
    : recentCall ? run === "unavailable" ? "failed" : recentCall.outcome === "unknown" ? "unknown" : "connected" : check?.outcome ?? (input.live ? "connected" : "unchecked");
  const authorized = (view: ActionView) => view.action.permissions.every(permission => caller.permissions.includes(permission))
    && actionReachesAudience(view.action, caller.audience)
    && (!caller.allowed_actions || caller.allowed_actions.some(ref => ref.capability_id === view.capability_id && (!ref.provider_id || ref.provider_id === view.provider.provider_id)));
  const entries = actions.map(view => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id,
    title: view.action.title, operation: view.operation, input_schema: view.action.input_schema, permissions: view.action.permissions,
    available: view.availability.available && authorized(view) && connectivity === "connected",
    ...(!view.availability.available ? { reason: resolveActionErrorText(view.availability) ?? view.availability.reason } : !authorized(view) ? { reason: readWorkbenchText("common.error.forbidden") }
      : !active ? { reason: readWorkbenchText("workbench.connectors.error.disconnected") } : connectivity !== "connected" ? { reason: readWorkbenchText("workbench.connectors.error.check-required") } : {}) }));
  const callable = entries.filter(entry => entry.available).length, granted = actions.filter(authorized).length;
  return {
    configuration: { state: input.configured ? "complete" : "incomplete", enabled: input.enabled, revision, source: input.source },
    connectivity: { state: connectivity, source: input.live !== undefined ? "connection-owner-live" : recentCall ? "business-call" : "connection-check",
      ...(recentCall || check ? { observed_at: recentCall?.at ?? check!.at } : {}),
      ...(last ? { last_check: last, current: last.revision === revision && active } : {}),
      // Projected from the check, not kept apart: the service is rate limiting, and the time it gave has not passed yet.
      ...(check?.outcome === "failed" && check.retry_at && connectivity === "failed" && Date.parse(check.retry_at) > (input.now ?? Date.now()) ? { retry_at: check.retry_at } : {}) },
    authorization: {
      service: { state: input.noAuthentication ? "not-required" : run === "denied" || run === "reauth" ? "required" : check?.authorization ?? (input.live ? "verified" : "unknown"),
        scopes: check?.scopes ?? null, scope_state: check?.scopes ? "reported" : "unknown" },
      work: { state: !actions.length ? "unknown" : granted === actions.length ? "allowed" : granted ? "partial" : "blocked",
        missing_permissions: [...new Set(actions.flatMap(view => view.action.permissions.filter(permission => !caller.permissions.includes(permission))))],
        source: "current-caller-authority", note: readWorkbenchText("workbench.connectors.status.work-note") },
    },
    capabilities: { state: !entries.length ? "none-discovered" : callable === entries.length ? "callable" : callable ? "partial" : "blocked",
      entries, coverage: "direct-connection-actions", note: readWorkbenchText("workbench.connectors.status.capabilities-note") },
    ...(observations.call ? { last_call: { ...observations.call, current_revision: observations.call.revision === revision } } : {}),
  };
}

// ---------------------------------------------------------------------------
// connector-lifecycle.ts
// ---------------------------------------------------------------------------

/**
 * One name per Home, however it was spelled: a change noticed through `/var/...` must reach the work running under `/private/var/...`.
 * A Home that does not exist yet keeps its resolved path.
 */
export function connectorHomeKey(home: string): string {
  const path = resolve(home);
  try { return realpathSync.native(path); } catch { return path; }
}

const listeners = new Map<string, Set<(id: string) => void>>();
export function subscribeConnectorChanges(home: string, listener: (id: string) => void): () => void {
  const name = connectorHomeKey(home); const rows = listeners.get(name) ?? new Set(); rows.add(listener); listeners.set(name, rows);
  return () => { rows.delete(listener); if (!rows.size) listeners.delete(name); };
}

// How many times each connection was invalidated since this Host first asked about its Home. A rename invalidates nothing, so it moves no
// mark; a disable, a removal, a new token or a new account does, and a mark that moved stays moved when the connection comes back.
const changeMarks = new Map<string, { counts: Map<string, number>; unsubscribe: () => void }>();
/** This connection's revocation count: work that read it before a model was sent reads it again before keeping the answer (C-09). */
export function connectorChangeMark(home: string, id: string): number {
  const name = connectorHomeKey(home);
  let entry = changeMarks.get(name);
  if (!entry) {
    const counts = new Map<string, number>();
    const unsubscribe = subscribeConnectorChanges(name, changed => { counts.set(changed, (counts.get(changed) ?? 0) + 1); });
    changeMarks.set(name, entry = { counts, unsubscribe });
  }
  return entry.counts.get(id) ?? 0;
}

const requests = new Map<string, Map<AbortController, { done: Promise<void>; binding?: string }>>();
const key = (home: string, id: string) => JSON.stringify([connectorHomeKey(home), id]);
const bindingKey = (binding: ConnectorBindingKey) => JSON.stringify([binding.scope_id, binding.plugin_id, binding.slot_id]);

// A receipt can outlive its network request. Keep one marker per observed, bound slot until its connector or binding is invalidated.
const boundUses = new Map<string, Map<string, { connectionId: string; id: string }>>();
export function connectorBindingUseId(home: string, connectionId: string, binding: ConnectorBindingKey): string {
  const name = connectorHomeKey(home), slot = bindingKey(binding);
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
  const name = connectorHomeKey(home), slots = boundUses.get(name);
  if (slots) for (const [slot, use] of slots) if (use.connectionId === id) slots.delete(slot);
  for (const listener of listeners.get(name) ?? []) listener(id);
  for (const controller of requests.get(key(home, id))?.keys() ?? []) controller.abort(connectorRequestErrors.changed("Connection changed during a request", { key: "workbench.connectors.error.request-changed" }));
}

/** A binding change permanently cancels only requests using that exact slot, including A→B→A. */
export function invalidateConnectorBindingRequests(home: string, binding: ConnectorBindingKey): void {
  const name = connectorHomeKey(home), changed = bindingKey(binding);
  boundUses.get(name)?.delete(changed);
  for (const [connectionKey, pending] of requests) {
    if ((JSON.parse(connectionKey) as string[])[0] !== name) continue;
    for (const [controller, request] of pending) if (request.binding === changed) controller.abort(connectorRequestErrors.changed("Account binding changed during a request", { key: "workbench.connectors.error.request-binding-changed" }));
  }
}

export async function withConnectorRequest<T>(home: string, id: string, signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>, binding?: ConnectorBindingKey): Promise<T> {
  const controller = new AbortController();
  const connectionKey = key(home, id);
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const pending = requests.get(connectionKey) ?? new Map<AbortController, { done: Promise<void>; binding?: string }>();
  pending.set(controller, { done, ...(binding ? { binding: bindingKey(binding) } : {}) });
  requests.set(connectionKey, pending);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try { combined.throwIfAborted(); const result = await run(combined); combined.throwIfAborted(); return result; }
  finally { controller.abort(new ActionError("actions.cancelled", "Connection request ended", { text_key: "workbench.connectors.error.request-ended" })); finish(); pending.delete(controller); if (!pending.size) requests.delete(connectionKey); }
}

const closers = new Set<(home: string) => Promise<void>>();
/** Something that keeps live resources for a Home (pooled MCP connections) and closes them when that Home's Host closes. */
export function onConnectorResourcesClose(closer: (home: string) => Promise<void>): void {
  closers.add(closer);
}

/** Stop only this Home's active operations and await their owned children before the Host releases its directory. */
export async function closeConnectorResources(home: string | undefined, directory: { close(): void } | undefined): Promise<void> {
  const name = home === undefined ? undefined : connectorHomeKey(home);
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

// ---------------------------------------------------------------------------
// connector-oauth-shape.ts
// ---------------------------------------------------------------------------

/** The id of an OAuth connection of the generic flow, read from its access reference (`connector-protocol:<id>:access`). */
export function apiOAuthConnectionId(ref?: string): string | undefined {
  const id = ref ? /^connector-protocol:(.+):access$/u.exec(ref)?.[1] : undefined;
  return isUuid(id) ? id : undefined;
}

/**
 * An OAuth connection made before its service joined the generic flow (Gmail, Notion, GitHub's device authorization): `auth_method: "oauth"` with
 * credentials that are not the generic flow's. It is not read, not refreshed and not sent anywhere; the person adds a new connection (user decision of 2026-10-27, Q2).
 */
export function replacedOAuthShape(connection: Pick<ConnectorConnectionRecord, "auth_method" | "credential_ref">): boolean {
  return connection.auth_method === "oauth" && !apiOAuthConnectionId(connection.credential_ref ?? undefined);
}

/** What the settings page tells the person about such a connection. */
export const REPLACED_OAUTH_NOTE = "workbench.connectors.error.replaced-auth";

// ---------------------------------------------------------------------------
// connectors-store.ts
// ---------------------------------------------------------------------------

/** The connection the connectors store is used through: the Home store connection the storage package opens. */
export type ConnectorsDatabase = ReturnType<typeof openHomeSqliteDatabase>;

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

/**
 * Runs `work` on the Home's one held connection to `home/home.db`, applying the connectors tables idempotently when missing; the caller
 * borrows it synchronously and never closes it. `existingOnly`: a Home without the connectors tables answers `undefined` and stays without them.
 */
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

// ---------------------------------------------------------------------------
// connector-protocol-store.ts
// ---------------------------------------------------------------------------

export function withConnectorProtocols<T>(home: string, operation: (store: ConnectorProtocolStore) => T): T;
export function withConnectorProtocols<T>(home: string, operation: (store: ConnectorProtocolStore) => T, existingOnly: true): T | undefined;
export function withConnectorProtocols<T>(home: string, operation: (store: ConnectorProtocolStore) => T, existingOnly = false): T | undefined {
  const run = (db: Parameters<Parameters<typeof withConnectorsStore>[1]>[0]) => operation(new ConnectorProtocolStore(db, sessionId => connectorProtocolSecrets(home, sessionId).clear()));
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

// ---------------------------------------------------------------------------
// connector-connection-store.ts
// ---------------------------------------------------------------------------

type ReadProtocol = <T extends ConnectorProtocolConfiguration>(id: string) => T | null;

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
    // A reconnect, a replaced key, enabling or disabling, disconnecting or removing ends whatever the connection's notices said (ASC-58).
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

/** Each open store's checks, on the same database handle: the observations live in the same file, so a read inside needs no second open. */
const observationsOf = new WeakMap<ConnectorConnectionStore, ConnectorObservationStore>();

/**
 * A connection's last check, read through the handle `store` holds (S-70 reads it on every plugin request). `undefined` for a store this
 * module did not open, so the caller reads it itself rather than taking "no check" for "not refused".
 */
export function lastConnectorCheck(store: ConnectorConnectionStore, connectionId: string): ConnectorCheckObservation | null | undefined {
  const observations = observationsOf.get(store);
  return observations ? observations.read(connectionId).check ?? null : undefined;
}

/** Unbinds every slot one plugin name holds in one scope (a sandboxed installation's image namespace, BL-491); the accounts stay. A Home without connectors is left as it is. */
export function forgetConnectorPluginBindings(homeDirectory: string, scopeId: string, pluginId: string): number {
  if (!hasConnectorsStore(homeDirectory)) return 0;
  return withConnectorsStore(homeDirectory, db => forgetPluginBindings(db, scopeId, pluginId, binding => invalidateConnectorBindingRequests(homeDirectory, binding)));
}

/** Whether a scope holds any binding of the plugin's slots; reads only (a Home that never saved an account has none). */
export function hasConnectorPluginBindings(homeDirectory: string, scopeId: string, pluginId: string): boolean {
  return readConnectorsStore(homeDirectory, false, db => hasPluginBindings(db, scopeId, pluginId));
}

/**
 * Whether this connection is bound to the calling plugin's own installation: its installation slot, or a record slot in the space it runs in.
 * The installation is the one the Host issued the call for (`host_plugin`, S-15), never one a caller carried in.
 */
function callerBindings(home: string, caller: ActionCallContext, connectionId: string) {
  const install = caller.host_plugin?.install_id;
  if (install === undefined) return [];
  return withConnectorConnections(home, store => store.pluginBindings(connectionId)
    .filter(row => row.install_id === install && (row.project_id === undefined || row.project_id === caller.project_id)), true) ?? [];
}

export function boundToCallingPlugin(home: string, caller: ActionCallContext, connectionId: string): boolean {
  return callerBindings(home, caller, connectionId).length > 0;
}

/**
 * Batch 113 P3 (统筹 12-05 ruling c): the person's connected services are Home-wide. A plugin uses one (its records, its MCP tools and
 * resources) only where the connection is bound to that plugin's own installation, or where the personal space ticks the space the plugin
 * runs in (the switch's reverse direction names connected services); the personal space's own plugins and the person are not narrowed.
 * Holding `connections:use` is asked separately, by the permission service, before the handler runs.
 */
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
  if (!connectionAccess(home, service, caller, connectionId, capabilityId)) throw new ActionError("actions.forbidden", "Connection is neither bound to this plugin nor shared with its project", { text_key: "workbench.connectors.error.binding-required" });
}

/**
 * `requireConnectionForCaller` before the handler starts, and again inside every `beforeEffect` it returns (C-09): the person unbinding the
 * connection or unticking the space in the personal space's settings stops the call before its next effect, with nothing written after.
 */
export function connectionEffectGuard(home: string, service: Pick<UnifiedPermissionService, "check"> | undefined, caller: ActionCallContext & { beforeEffect(): Promise<void> },
  connectionId: string, capabilityId: string): () => Promise<void> {
  const check = () => requireConnectionForCaller(home, service, caller, connectionId, capabilityId);
  check();
  return async () => { await caller.beforeEffect(); check(); };
}

// ---------------------------------------------------------------------------
// connector-failure-runs.ts
// ---------------------------------------------------------------------------

/**
 * A connection's run of failures (ASC-53, ASC-58; spec §13.2 「反复失败合并提醒」): what one use of a connection says about it, how the
 * run on its last call goes on, and when the person is told. Pure: the caller reads and writes the observation.
 */

export type FailureClass = NonNullable<ConnectorCallObservation["failure_class"]>;
export type RunFields = Pick<ConnectorCallObservation, "failures" | "failing_since" | "failure_class">;

/**
 * - `succeeded`: the service did what was asked; the run is over.
 * - `ended`: the request reached the service and was answered for its own reason (a 400, 404, 409 or 422, an MCP tool's `isError`): the
 *   connection works, so the run is over, though the call failed.
 * - `skipped`: says nothing about the connection (refused before it was sent, cancelled, a rate limit, an error of unknown kind): the run
 *   stays as it was.
 * - `failed`: a failure that is the connection's or the service's.
 */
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

/**
 * The service could not be reached or did not answer: a timeout, no connection or an unreadable answer (each after the read resends),
 * a write whose outcome is unknown, a record read that found no service. A write or an MCP call that times out counts too: nothing is
 * resent for it, and it says the service is not answering just the same.
 */
const UNAVAILABLE = new Set(["connector.plugin_requests.timeout", "connector.plugin_requests.upstream", "connector.read.unreachable"]);

/**
 * An MCP failure by what the server did: an HTTP status is read like any other answer.
 * A JSON-RPC error frame was matched to the original request, so the run ends.
 */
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

/** Failures this far apart are not one problem: a failure a day after the run's last recorded use starts a new run at 1. */
const RUN_GAP_MS = 24 * 60 * 60 * 1000;

/**
 * The run of a use, from the last call of the same connection version: a failure of the same class adds one, another class starts at 1,
 * and so does one more than a day after the run's last recorded use (`previous.at`, a failure or a use that carried the run on).
 */
export function nextRun(previous: ConnectorCallObservation | undefined, revision: string, use: ConnectionUse, at: string): RunFields {
  const run = previous?.revision === revision && previous.failures && previous.failing_since && previous.failure_class
    && Date.parse(at) - Date.parse(previous.at) <= RUN_GAP_MS
    ? { failures: previous.failures, failing_since: previous.failing_since, failure_class: previous.failure_class } : undefined;
  if (use.kind === "skipped") return run ?? {};
  if (use.kind !== "failed") return {};
  return run?.failure_class === use.failure_class ? { ...run, failures: run.failures + 1 } : { failures: 1, failing_since: at, failure_class: use.failure_class };
}

/** Whether a run on this call carries on (`skipped`) or holds the fields of a run at all. */
export const inRun = (observation: ConnectorCallObservation | undefined, revision: string): boolean =>
  observation?.revision === revision && Boolean(observation.failures);

/** R8 product preset (ASC-58 §13.2 ⑫): at least ten minutes between the first and the latest failure of a service that could not be reached. */
const UNAVAILABLE_SPAN_MS = 10 * 60 * 1000;

/**
 * R8 product preset (ASC-58 §13.2 ⑫). When the person is told: logging in again at once, a refused key or permission twice in a row, a service that could not be reached
 * three times in a row over at least ten minutes (each read already resent twice, so one short break never gets here).
 */
export function remindable(run: RunFields, at: string): boolean {
  if (!run.failures || !run.failure_class || !run.failing_since) return false;
  if (run.failure_class === "reauth") return true;
  if (run.failure_class === "denied") return run.failures >= 2;
  return run.failures >= 3 && Date.parse(at) - Date.parse(run.failing_since) >= UNAVAILABLE_SPAN_MS;
}

/**
 * What a check that went through leaves of the last call (ASC-58 §13.2 ⑫): it ends a run of `reauth` (the account answers again) and
 * one of `unavailable` (the service answers again), but not one of `denied`: an account read passes while the permission a call needs
 * is gone, so only a call that goes through ends that. `whileCalling` is the tool listing an MCP call makes just before its call: that
 * the list came back says nothing about the calls that keep failing, so it ends only `reauth`.
 */
export function afterPassedCheck(observation: ConnectorCallObservation, whileCalling = false): ConnectorCallObservation {
  if (observation.failure_class !== "reauth" && (observation.failure_class !== "unavailable" || whileCalling)) return observation;
  const { failures: _failures, failing_since: _since, failure_class: _class, ...call } = observation;
  return call;
}

// ---------------------------------------------------------------------------
// connector-observations.ts
// ---------------------------------------------------------------------------

export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T): T;
export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T, existingOnly: true): T | undefined;
export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T, existingOnly = false): T | undefined {
  return existingOnly ? withConnectorsStore(home, db => operation(new ConnectorObservationStore(db)), true)
    : withConnectorsStore(home, db => operation(new ConnectorObservationStore(db)));
}

/** The code a connection's last check carries while the token endpoint has refused its refresh (S-70, `connector-refresh-refusals.ts`). */
export const REFRESH_REFUSED = "connector.refresh_refused";
export const SEARCH_AUTH_REFUSED = "connector.web_search.needs_auth";

/**
 * A check cannot make a changed or disabled connection look current. The caller separately rechecks its authority. Every entry that
 * writes a check comes through here, so S-70 holds in this one place: while this revision's last check is a refused refresh, no other
 * check is written over it (a read that still passes on the old access token, a check that failed for another reason); only a forced
 * refresh that went through clears it (`clearsRefreshRefusal`), and reconnecting changes the revision. A check that went through also ends
 * a run of `reauth` or `unavailable` on the last call and settles its notice; a run of `denied` only a call that goes through ends, and
 * the tool listing an MCP call makes before it (`listedBeforeCall`) ends only `reauth` (ASC-58 §13.2 ⑫).
 */
export function rememberConnectorCheck(home: string, id: string, value: ConnectorCheckObservation, options: { clearsRefreshRefusal?: boolean; listedBeforeCall?: boolean } = {}): boolean {
  const current = withConnectorConnections(home, store => store.get(id), true);
  if (!current?.enabled || current.disconnected_at || current.updated_at !== value.revision) return false;
  const ended = withConnectorObservations(home, store => {
    const { check: last, call } = store.read(id);
    if (last?.code === REFRESH_REFUSED && last.revision === value.revision && value.code !== REFRESH_REFUSED && !options.clearsRefreshRefusal) return undefined;
    store.check(id, value);
    // A check that went through ends a run of `reauth` or `unavailable` on the last call (ASC-58): the call stays, its run goes.
    const after = call && value.outcome === "connected" ? afterPassedCheck(call, options.listedBeforeCall) : call;
    if (!call?.failures || after === call) return false;
    store.call(id, after!); return true;
  });
  if (ended === undefined) return false;
  if (ended) noticeCallbacks?.settle(home, id);
  return true;
}

/**
 * A connection just committed from an account the service named moments before (an OAuth return reads the identity before it commits):
 * that read is the connection's first check, remembered with its time, so the page shows when it was last confirmed (ASC-45, PF-A04)
 * without sending another request.
 */
export function rememberVerifiedAccount(home: string, id: string, account: { login: string; account_id?: string }): void {
  const row = withConnectorConnections(home, store => store.get(id), true);
  if (row) rememberConnectorCheck(home, id, { at: new Date().toISOString(), revision: row.updated_at, outcome: "connected", authorization: "verified", account });
}

// ---------------------------------------------------------------------------
// connector-refresh-refusals.ts
// ---------------------------------------------------------------------------

// Connections whose token endpoint refused a refresh (S-70; slice s57-connections-extension X3, hub ruling 2026-10-24; kept across a restart
// since batch 13, ASC-49). The mark is the connection's last check, remembered like any other: `failed`, authorization `required`, code
// `connector.refresh_refused`. It is tied to the connection's revision, so reconnecting (which changes `updated_at`) leaves it behind, and a
// refresh that succeeds replaces it with a passing check; no other check is written over it (`rememberConnectorCheck`). Until one of
// those, the requests that read this mark are refused before they are sent and the token endpoint is not asked again, restart or not:
// a plugin's `services.connections`, a source's pull with its own account and the slot reads. The Host's own readers of an API
// account (`resolveApiConnection` for settings and previews) are not gated by it: a 401 there may still ask the token endpoint once.


type Revisioned = Pick<ConnectorConnectionRecord, "connection_id" | "updated_at">;

/** The token endpoint said no: OAuth `invalid_grant` or `invalid_client`, or HTTP 400 or 401. A network error, a timeout or a 5xx is not this. */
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

/** Whether this revision of the connection had its refresh refused. `check` is the connection's last check, when the caller already read it. */
export function refreshRefused(home: string, connection: Revisioned, check?: ConnectorCheckObservation | null): boolean {
  const last = check === undefined ? withConnectorObservations(home, store => store.read(connection.connection_id).check) : check;
  return last?.code === REFRESH_REFUSED && last.revision === connection.updated_at;
}

/**
 * The state to show for a connection: one whose refresh was refused needs the person to reconnect it, and so does an OAuth connection
 * of the shape the generic flow replaced (`replacedOAuthShape`), which is not read at all.
 */
export function shownState(home: string, connection: Pick<ConnectorConnectionRecord, "connection_id" | "updated_at" | "auth_method" | "service_id" | "credential_ref">,
  state: ConnectorConnectionState, check?: ConnectorCheckObservation | null): ConnectorConnectionState {
  return state === "connected" && (replacedOAuthShape(connection) || connection.auth_method === "oauth" && refreshRefused(home, connection, check)
    || check?.code === SEARCH_AUTH_REFUSED && check.revision === connection.updated_at) ? "reauth_required" : state;
}

// ---------------------------------------------------------------------------
// connector-call-observation.ts
// ---------------------------------------------------------------------------

type Caller = Parameters<ActionHandlerBinding["handle"]>[0];
type CallIdentity = Omit<ConnectorCallObservation, "at" | "revision" | "outcome" | "failures" | "failing_since" | "failure_class">;

/** Where a connection's notice opens: the connection settings of its service (the page has no address for one account of it). */
export const connectionSettingsPath = (serviceId: string) => `/settings/connectors?connector=${encodeURIComponent(serviceId)}`;

/**
 * Remember one use of a connection of the registry as its last call, with the run of failures it carries on (ASC-58), and tell the person
 * or stop telling them. `always: false` writes only what changes something: a failure, or the end of a run (a plugin's request that went
 * through, where nothing was written before either). The caller has already asked the call again (`beforeEffect`); a revision that moved
 * meanwhile writes nothing.
 */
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
  if (use.kind === "failed") {
    if (remindable(run, at)) noticeCallbacks?.raise(home, { connection_id: id, revision, failure_class: use.failure_class, failing_since: run.failing_since!,
      name: row.display_name, settings_path: connectionSettingsPath(row.service_id) });
  } else if (use.kind !== "skipped" && previous?.failures) noticeCallbacks?.settle(home, id);
}

/** Records only the attempted business operation; discovery and refusal before dispatch do not replace its receipt. */
export async function observeConnectorCall<T>(home: string, id: string, action: ActionReference, caller: Caller,
  run: (dispatched: () => void) => Promise<T>): Promise<T> {
  const revision = () => withConnectorConnections(home, store => {
    const row = store.get(id); return row?.enabled && !row.disconnected_at ? row.updated_at : undefined;
  });
  // A refresh the token endpoint refused during this call (S-70) is a run of `reauth`; one refused before it is not this call's.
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
  /** For a connection of the registry: what the use says about the connection, so its run of failures is kept (ASC-58). */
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
  // Observation cannot replace the original dispatch failure (including the SDK's cancellation/error contract).
  catch (error) { await settle(known ?? "unknown", error).catch(() => undefined); throw error; }
  await settle(known ?? (result && typeof result === "object" && "isError" in result && result.isError === true ? "failed" : "succeeded"));
  return result;
}

// ---------------------------------------------------------------------------
// connector-mcp-endpoint.ts & switch helpers
// ---------------------------------------------------------------------------

/** Calling a tool of an external MCP server; granted like any other action. */
export { CONNECTOR_MCP_CAPABILITY_PREFIX, CUSTOM_MCP_SERVICE, EXTERNAL_MCP_CAPABILITY_PREFIX, EXTERNAL_MCP_PERMISSION, isMcpToolCapability };
export const mcpInputFingerprint = (schema: Record<string, unknown>) =>
  createHash("sha256").update(canonicalJsonText(schema, "null")).digest("hex");

export const connectionSwitchErrors = defineErrorCodes("connector.switch", {
  same_connection: "invalid", connection_missing: "not_found", service_mismatch: "invalid", target_unavailable: "conflict", consumer_unavailable: "conflict", consumer_failed: "conflict",
  consumer_unsupported: "forbidden",
});

/**
 * The two connections a switch moves between, checked as it is now: both there, two different accounts of one service, and the one switched
 * to connected (not disabled, disconnected, nor waiting for the person to log in again, S-70). Every consumer asks again before it writes.
 */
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

/** The stable code of a refusal, never its words: the page says it in the person's language (§13.4). */
export function refusalCode(error: unknown, fallback: (message: string, text: { key: string }) => ActionError): string {
  return error instanceof ActionError ? error.code : fallback("Account switch failed", { key: "common.error.conflict" }).code;
}

export type { ConnectorCheckObservation, ConnectorCallObservation, ConnectorObservations } from "@molis-ai/molis-work-contracts/services/connector-host";
