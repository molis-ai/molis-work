import { createHash, randomBytes, randomUUID } from "node:crypto";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isPluginConnectionRecordKey } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { type ConnectorAddressFacts, type ConnectorConnectionAuthMethod, type ConnectorConnectionRecord, type ConnectorConnectionState, type ConnectorConnectionView, connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { rollbackPreservingError } from "@molis-ai/molis-work-plugin-sdk";
import { homeTransaction, type openHomeSqliteDatabase, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { HOST_CORE_CONNECTION_SERVICES } from "./integration-declarations.js";

export type ConnectorsDatabase = ReturnType<typeof openHomeSqliteDatabase>;
type Database = Pick<ConnectorsDatabase, "prepare" | "exec">;
type Row = Record<string, unknown>;

let nextConnectorSavepoint = 0;

/** Runs `work` as one write: all of it or none (uses a nested SAVEPOINT when `db` is already inside a transaction). */
export function inConnectorTransaction<T>(db: ConnectorsDatabase, work: () => T): T {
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
  return homeTransaction(db, work as () => HomeDatabaseResult<T>, "Connections");
}

// The `scope_id` a plugin's connection slot binding lives under in `connector_bindings` (S-57 and its X2 extension):
//   installation slot:  plugin-installation:<install_id>
//   per_record slot:    plugin-installation:<install_id>/project:<project_id>/record:<record_key>
// None of the three parts may hold `/`, `:` or a control character. Lookups match exact scope; removals use `substr`/`instr`, never `LIKE`.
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

/** `connector_bindings` rows of every `per_record` binding of one project (anchored `substr`/`instr`, never `LIKE`). */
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

const SERVICE_ID = /^[a-z][a-z0-9-]*(?::[a-z0-9-]+)*$/u;
const EXTERNAL_CONNECTION_ID = /^external-[0-9a-f]{24}$/u;
/** A connection made here (`randomUUID()`), or one an outside account names (`external-` and a digest). */
const isConnectionId = (value: string): boolean => isUuid(value) || EXTERNAL_CONNECTION_ID.test(value);

type ConnectorProtocolConnectionInput = {
  connectionId: string;
  serviceId: string;
  displayName: string;
  credentialRef: string | null;
  refreshRef?: string | null;
  expiresRef?: string | null;
} & ({ endpoint: string; transport?: never } | { transport: "stdio"; endpoint?: never });

type OAuthUpsertInput = {
  connectionId: string;
  serviceId: string;
  displayName: string;
  accountLabel?: string | null;
  accessRef: string;
  refreshRef: string | null;
  expiresRef?: string | null;
  stableAccountValidated?: boolean;
};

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
function nextChange(db: ConnectorsDatabase, id: string, now: Date): string {
  const row = db.prepare("SELECT updated_at FROM connector_connections WHERE connection_id=?").get(id) as { updated_at: string } | undefined;
  return new Date(Math.max(now.getTime(), row ? Date.parse(row.updated_at) + 1 : 0)).toISOString();
}

function rememberAddresses(db: ConnectorsDatabase, id: string, service: string): void {
  db.prepare(`INSERT OR REPLACE INTO connector_connection_confirmations(connection_id,plugin_id,facts)
    SELECT ?,plugin_id,facts FROM connector_services WHERE service_id=?`).run(id, service);
}

/** The connection tables, for the Home connectors store's baseline to include. */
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

/** The origin a connection may be pinned to: HTTPS, or HTTP on this computer, with no user name or password. */
function pinnableOrigin(address: string): string {
  let endpoint: URL;
  try { endpoint = new URL(address); } catch { throw connectorErrors["connector.connection.invalid"]("Invalid service address", { key: "workbench.connectors.error.address-invalid" }); }
  if ((!isLoopbackHttpUrl(endpoint) && endpoint.protocol !== "https:") || endpoint.username || endpoint.password) {
    throw connectorErrors["connector.connection.invalid"]("Unsupported service address", { key: "workbench.connectors.error.address-invalid" });
  }
  return endpoint.origin;
}

/** The binding rows of one connection, or of every one. */
function connectorBindingRows(db: ConnectorsDatabase, connectionId?: string): Array<{ scope_id: string; plugin_id: string; slot_id: string }> {
  return (connectionId === undefined
    ? db.prepare("SELECT scope_id, plugin_id, slot_id FROM connector_bindings ORDER BY scope_id, plugin_id, slot_id").all()
    : db.prepare("SELECT scope_id, plugin_id, slot_id FROM connector_bindings WHERE connection_id = ? ORDER BY scope_id, plugin_id, slot_id").all(connectionId)) as Array<{ scope_id: string; plugin_id: string; slot_id: string }>;
}

/** Read-only connection queries, address confirmation, and target origin pinning for `ConnectorConnectionStore`. */
class ConnectorConnectionReadStore {
  constructor(
    protected readonly db: ConnectorsDatabase,
    protected readonly secrets: ConnectorConnectionSecrets,
    protected readonly now = () => new Date(),
    protected readonly onChange?: (connectionId: string) => void,
    protected readonly onBindingChange?: (binding: ConnectorBindingKey) => void,
    private readonly refreshRefused?: (connection: ConnectorConnectionRecord) => boolean,
  ) {}

  list(serviceId?: string): ConnectorConnectionRecord[] {
    const sql = serviceId
      ? "SELECT * FROM connector_connections WHERE removed_at IS NULL AND service_id = ? ORDER BY created_at, connection_id"
      : "SELECT * FROM connector_connections WHERE removed_at IS NULL ORDER BY service_id, created_at, connection_id";
    return (serviceId ? this.db.prepare(sql).all(serviceId) : this.db.prepare(sql).all())
      .map((row) => connectionFromRow(row as Row));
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

  /** Consent follows the service owner across installations. A new owner needs consent even for identical addresses. */
  addressChange(connection: ConnectorConnectionRecord) {
    if (connection.disconnected_at || HOST_CORE_CONNECTION_SERVICES.some(service => service.service_id === connection.service_id)) return;
    const row = this.db.prepare(`SELECT s.generation, s.facts, c.facts AS previous, s.plugin_id=c.plugin_id AS same_owner FROM connector_services s
      LEFT JOIN connector_connection_confirmations c ON c.connection_id=? WHERE s.service_id=?`)
      .get(connection.connection_id, connection.service_id) as { generation: string; facts: string; previous: string | null; same_owner: number | null } | undefined;
    if (!row) return "missing" as const;
    if (row.same_owner && row.facts === row.previous) return;
    return {
      revision: connection.updated_at, generation: row.generation,
      previous: row.previous === null ? null : JSON.parse(row.previous) as ConnectorAddressFacts,
      current: JSON.parse(row.facts) as ConnectorAddressFacts,
    };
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
      rememberAddresses(this.db, id, connection.service_id);
      const now = nextChange(this.db, id, this.now());
      this.db.prepare("UPDATE connector_connections SET updated_at=?,authorized_at=? WHERE connection_id=?").run(now, now, id);
    });
    this.onChange?.(id);
  }

  state(connection: ConnectorConnectionRecord): ConnectorConnectionState {
    const state = this.configurationState(connection);
    return state === "connected" && connection.auth_method === "oauth" && this.refreshRefused?.(connection)
      ? "reauth_required" : state;
  }

  /** Whether the configuration is complete is separate from the service accepting its authorization. */
  configurationState(connection: ConnectorConnectionRecord): ConnectorConnectionState {
    if (!connection.enabled || connection.disconnected_at) return "disconnected";
    if (this.addressChange(connection)) return "reauth_required";
    if (connection.auth_method === "none" || (connection.auth_method === "mcp" && !connection.credential_ref)) return "connected";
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

  /** Prevent an API or MCP key, or a tenant's service account (BL-595), from silently being sent to a different host. */
  assertTarget(connectionId: string, serviceId: string, address: string): string {
    this.require(connectionId, serviceId);
    const origin = pinnableOrigin(address);
    const previous = this.targetOrigin(connectionId);
    if (previous && previous !== origin) throw connectorErrors["connector.connection.service_mismatch"]("Connection is pinned to another origin", { key: "workbench.model-provider-setup.connection-bound-pinned-reach-origin-create-new-connection", args: { pinned: previous, origin } });
    this.db.prepare("INSERT OR IGNORE INTO connector_connection_targets (connection_id,origin) VALUES (?,?)").run(connectionId, origin);
    if (this.targetOrigin(connectionId) !== origin) throw connectorErrors["connector.connection.service_mismatch"]("Connection origin changed", { key: "workbench.connectors.error.different-site" });
    return origin;
  }

  /** Move a connection's pin to another origin (only for unheld connections on explicit user settings change, decision 108). */
  retarget(connectionId: string, serviceId: string, address: string, expectedRevision?: string): string {
    let changed = false;
    const origin = inConnectorTransaction(this.db, () => {
      const row = this.require(connectionId, serviceId);
      if (expectedRevision !== undefined && row.updated_at !== expectedRevision) {
        throw connectorErrors["connector.connection.invalid"]("Connection changed before retargeting", { key: "workbench.connectors.error.key-changed" });
      }
      const nextOrigin = pinnableOrigin(address);
      if (this.targetOrigin(connectionId) === nextOrigin) return nextOrigin;
      if (this.db.prepare("SELECT 1 FROM connector_bindings WHERE connection_id = ? LIMIT 1").get(connectionId) !== undefined) {
        throw connectorErrors["connector.connection.service_mismatch"]("Connection is in use elsewhere", { key: "workbench.connectors.error.site-in-use", args: { origin: nextOrigin } });
      }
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
}

/** Shared managed upsert for MCP (`saveProtocol`) and OAuth (`upsertOAuth`) connections inside one transaction. */
function upsertManagedRow(
  db: ConnectorsDatabase,
  nowFn: () => Date,
  spec: {
    connectionId: string; serviceId: string; displayName: string; authMethod: "mcp" | "oauth";
    credentialRef: string | null; refreshRef: string | null; expiresRef: string | null;
    accountLabel?: string | null; updateAccountLabel: boolean; mismatchMessage: string;
    validateExisting?(existing: ConnectorConnectionRecord | null): void;
    afterUpsert(existing: ConnectorConnectionRecord | null): void;
  },
): boolean {
  return inConnectorTransaction(db, () => {
    const raw = db.prepare("SELECT * FROM connector_connections WHERE connection_id = ?").get(spec.connectionId) as Row | undefined;
    if (raw && raw.removed_at !== null) throw connectorErrors["connector.connection.invalid"]("Cannot reuse a removed connection", { key: "workbench.connectors.error.removed" });
    const existing = raw ? connectionFromRow(raw) : null;
    if (existing && (existing.service_id !== spec.serviceId || existing.auth_method !== spec.authMethod)) {
      throw connectorErrors["connector.connection.service_mismatch"](spec.mismatchMessage, { key: "workbench.connectors.error.service-mismatch" });
    }
    spec.validateExisting?.(existing);
    const now = nextChange(db, spec.connectionId, nowFn());
    const label = spec.updateAccountLabel ? (spec.accountLabel?.trim() || existing?.account_label || null) : null;
    const labelUpdate = spec.updateAccountLabel ? "account_label=excluded.account_label," : "";
    db.prepare(`INSERT INTO connector_connections
      (connection_id,service_id,display_name,account_label,auth_method,credential_ref,refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(connection_id) DO UPDATE SET
        display_name=excluded.display_name,${labelUpdate}
        credential_ref=excluded.credential_ref,refresh_ref=excluded.refresh_ref,expires_ref=excluded.expires_ref,
        disconnected_at=NULL,updated_at=excluded.updated_at,authorized_at=excluded.authorized_at`)
      .run(spec.connectionId, spec.serviceId, spec.displayName, label, spec.authMethod,
        spec.credentialRef, spec.refreshRef, spec.expiresRef, "managed", null, existing?.created_at ?? now, now, now);
    rememberAddresses(db, spec.connectionId, spec.serviceId);
    spec.afterUpsert(existing);
    return Boolean(existing);
  });
}

function bindConnectionSlot(
  store: ConnectorConnectionStore,
  db: ConnectorsDatabase,
  nowFn: () => Date,
  input: { scopeId: string; pluginId: string; slotId: string; serviceId: string; connectionId: string; expectedConnectionId?: string; onlyIfUnbound?: boolean },
  onBindingChange?: (binding: ConnectorBindingKey) => void,
): void {
  const connection = store.require(input.connectionId, input.serviceId);
  if (store.state(connection) !== "connected") throw connectorErrors["connector.connection.disconnected"]("Connection requires authorization", { key: "workbench.connectors.error.reconnect" });
  const scope = typeof input.scopeId === "string" && isPluginBindingScope(input.scopeId) ? input.scopeId : requiredText(input.scopeId, "scope", 512);
  const target = parsePluginBindingScope(scope);
  if (isPluginBindingScope(scope) && !target) throw pluginBindingErrors.scope_invalid("Invalid plugin binding scope", { key: "common.error.invalid" });
  const plugin = requiredText(input.pluginId, "plugin", 160, "characters");
  const slot = requiredText(input.slotId, "slot", 160, "characters");
  const now = nowFn().toISOString();
  if (input.expectedConnectionId === connection.connection_id) {
    if (store.binding(scope, plugin, slot)?.connection_id === connection.connection_id) return;
    throw pluginBindingErrors.account_bound("Bound account changed before the switch", { key: "workbench.connectors.error.binding-changed" });
  }
  if (input.expectedConnectionId !== undefined) {
    const updated = db.prepare(`UPDATE connector_bindings SET connection_id=?, updated_at=?
      WHERE scope_id=? AND plugin_id=? AND slot_id=? AND connection_id=?`).run(connection.connection_id, now, scope, plugin, slot, input.expectedConnectionId);
    if (!updated.changes) throw pluginBindingErrors.account_bound("Bound account changed before the switch", { key: "workbench.connectors.error.binding-changed" });
  } else if (target?.record_key !== undefined || input.onlyIfUnbound) {
    // Two cards may have read the same empty slot. Only the original choice can be repeated.
    const inserted = inConnectorTransaction(db, () => {
      const result = db.prepare(`INSERT INTO connector_bindings (scope_id,plugin_id,slot_id,connection_id,updated_at)
        VALUES (?,?,?,?,?) ON CONFLICT(scope_id,plugin_id,slot_id) DO NOTHING`).run(scope, plugin, slot, connection.connection_id, now);
      if (!result.changes && store.binding(scope, plugin, slot)?.connection_id !== connection.connection_id)
        throw pluginBindingErrors.account_bound("A slot already has an account", { key: target?.record_key !== undefined
          ? "workbench.connectors.error.already-bound" : "workbench.connectors.error.binding-changed" });
      return result.changes;
    });
    if (!inserted) return;
  } else {
    db.prepare(`INSERT INTO connector_bindings (scope_id,plugin_id,slot_id,connection_id,updated_at)
      VALUES (?,?,?,?,?) ON CONFLICT(scope_id,plugin_id,slot_id) DO UPDATE SET connection_id=excluded.connection_id,updated_at=excluded.updated_at`)
      .run(scope, plugin, slot, connection.connection_id, now);
  }
  onBindingChange?.({ scope_id: scope, plugin_id: plugin, slot_id: slot });
}

/** Home-scoped metadata over the connectors store's baseline tables. Secret values only live in the existing SecretStore. */
export class ConnectorConnectionStore extends ConnectorConnectionReadStore {
  /** Whether any binding (a plugin's slot or a built-in consumer's) holds the connection; reads only. */
  held(connectionId: string): boolean {
    return this.db.prepare("SELECT 1 FROM connector_bindings WHERE connection_id = ? LIMIT 1").get(connectionId) !== undefined;
  }

  /** Keep the token and its authorization together. The vault is separate, so a failed final COMMIT needs its own undo. */
  private saveToken(ref: string, token: string, writeConnection: () => void): void {
    let undo: (() => void) | undefined;
    try {
      inConnectorTransaction(this.db, () => {
        writeConnection();
        const previous = this.secrets.get(ref);
        // A durable write can fail after the vault file was already replaced.
        undo = () => {
          if (this.secrets.get(ref) !== token || previous === token) return;
          if (previous === null) this.secrets.delete(ref);
          else this.secrets.put(ref, previous);
        };
        this.secrets.put(ref, token);
      });
    } catch (error) {
      if (undo) rollbackPreservingError(error, undo);
      throw error;
    }
  }

  createToken(input: ConnectorTokenInput, tenantOrigin?: string | null): ConnectorConnectionRecord {
    const { serviceId, displayName, token } = normalizeConnectorTokenInput(input);
    const connectionId = randomUUID();
    const ref = `connector-connection:${connectionId}:token`;
    const now = this.now().toISOString();
    this.saveToken(ref, token, () => {
      this.db.prepare(`INSERT INTO connector_connections
        (connection_id,service_id,display_name,account_label,auth_method,credential_ref,refresh_ref,expires_ref,source,disconnected_at,created_at,updated_at,authorized_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(connectionId, serviceId, displayName,
        input.accountLabel?.trim() || null, input.authMethod ?? "token", ref, null, null, "managed", null, now, now, now);
      rememberAddresses(this.db, connectionId, serviceId);
      if (tenantOrigin) this.assertTarget(connectionId, serviceId, tenantOrigin);
    });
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
    const hadExisting = upsertManagedRow(this.db, this.now, {
      connectionId: input.connectionId, serviceId: input.serviceId, displayName, authMethod: "mcp",
      credentialRef: input.credentialRef, refreshRef: input.refreshRef ?? null, expiresRef: input.expiresRef ?? null,
      updateAccountLabel: false, mismatchMessage: "Connection belongs to a different service",
      afterUpsert: () => {
        if (endpoint) this.db.prepare("INSERT INTO connector_connection_targets(connection_id,origin) VALUES (?,?) ON CONFLICT(connection_id) DO UPDATE SET origin=excluded.origin").run(input.connectionId, endpoint.origin);
        else this.db.prepare("DELETE FROM connector_connection_targets WHERE connection_id=?").run(input.connectionId);
        if (protocol) new ConnectorProtocolStore(this.db).save(protocol);
      },
    });
    if (hadExisting) this.onChange?.(input.connectionId);
    return this.require(input.connectionId);
  }

  /** OAuth writes scoped secrets first; this registers their stable references and account identity. */
  upsertOAuth(input: OAuthUpsertInput, protocol?: ConnectorProtocolConfiguration, tenantOrigin?: string | null): ConnectorConnectionRecord {
    if (!isConnectionId(input.connectionId) || !SERVICE_ID.test(input.serviceId)) {
      throw connectorErrors["connector.connection.invalid"]("Invalid OAuth connection ID", { key: "common.error.invalid" });
    }
    const displayName = requiredText(input.displayName, "name");
    if (!this.secrets.get(input.accessRef)?.trim() || (input.refreshRef && !this.secrets.get(input.refreshRef)?.trim())) {
      throw connectorErrors["connector.connection.disconnected"]("Connection credentials are incomplete", { key: "workbench.connectors.error.credentials-missing" });
    }
    const hadExisting = upsertManagedRow(this.db, this.now, {
      connectionId: input.connectionId, serviceId: input.serviceId, displayName, authMethod: "oauth",
      accountLabel: input.accountLabel, credentialRef: input.accessRef, refreshRef: input.refreshRef, expiresRef: input.expiresRef ?? null,
      updateAccountLabel: true, mismatchMessage: "OAuth grant belongs to a different service",
      validateExisting: existing => {
        if (!input.stableAccountValidated && existing?.account_label && input.accountLabel && existing.account_label !== input.accountLabel.trim()) {
          throw connectorErrors["connector.connection.service_mismatch"]("OAuth account differs from the connected account", { key: "workbench.connectors.error.account-mismatch" });
        }
      },
      afterUpsert: () => {
        if (tenantOrigin) this.assertTarget(input.connectionId, input.serviceId, tenantOrigin);
        if (protocol) new ConnectorProtocolStore(this.db).save(protocol);
      },
    });
    if (hadExisting) this.onChange?.(input.connectionId);
    return this.require(input.connectionId);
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
      rememberAddresses(this.db, connectionId, input.serviceId);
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

  /** How its program runs is part of what the connection is now: a new revision, so that whatever still runs the old way stops. */
  saveProgram(connectionId: string, protocol: ConnectorProtocolConfiguration): ConnectorConnectionRecord {
    this.require(connectionId);
    inConnectorTransaction(this.db, () => {
      this.db.prepare("UPDATE connector_connections SET updated_at = ? WHERE connection_id = ?").run(nextChange(this.db, connectionId, this.now()), connectionId);
      new ConnectorProtocolStore(this.db).save(protocol);
    });
    this.onChange?.(connectionId);
    return this.require(connectionId);
  }

  replaceToken(connectionId: string, token: string, activation?: { displayName: string; expectedRevision: string | undefined; tenantOrigin: string | null }): ConnectorConnectionRecord {
    const connection = this.require(connectionId);
    if (!(["token", "oauth"] as string[]).includes(connection.auth_method) || !connection.credential_ref) throw connectorErrors["connector.connection.invalid"]("Connection does not support token updates", { key: "workbench.connectors.error.key-unsupported" });
    const name = activation ? requiredText(activation.displayName, "name") : connection.display_name;
    this.saveToken(connection.credential_ref, tokenValue(token), () => {
      const revision = activation ? activation.expectedRevision : connection.updated_at;
      if (this.require(connectionId).updated_at !== revision) throw connectorErrors["connector.connection.invalid"]("Connection changed before activation", { key: "workbench.connectors.error.setup-changed" });
      if (activation?.tenantOrigin) this.assertTarget(connectionId, connection.service_id, activation.tenantOrigin);
      if (connection.auth_method === "token") new ConnectorProtocolStore(this.db).remove(connectionId);
      const now = nextChange(this.db, connectionId, this.now());
      this.db.prepare("UPDATE connector_connections SET display_name = ?, disconnected_at = NULL, updated_at = ?, authorized_at = ? WHERE connection_id = ?").run(name, now, now, connectionId);
    });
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

  bind(input: { scopeId: string; pluginId: string; slotId: string; serviceId: string; connectionId: string; expectedConnectionId?: string; onlyIfUnbound?: boolean }): void {
    bindConnectionSlot(this, this.db, this.now, input, this.onBindingChange);
  }

  binding(scopeId: string, pluginId: string, slotId: string): ConnectorConnectionRecord | null {
    const row = this.db.prepare(`SELECT c.* FROM connector_bindings b JOIN connector_connections c USING(connection_id)
      WHERE b.scope_id = ? AND b.plugin_id = ? AND b.slot_id = ?`).get(scopeId, pluginId, slotId) as Row | undefined;
    return row ? connectionFromRow(row) : null;
  }

  /** A connection card must still refer to this exact installation slot or record, even if other records use the account too. */
  isBoundHere(place: PluginBindingTarget, pluginId: string, slotId: string, connectionId: string): boolean {
    return this.binding(pluginBindingScope(place), pluginId, slotId)?.connection_id === connectionId;
  }

  /** A deleted project's `per_record` bindings, of every plugin (S-71); the accounts themselves stay. */
  forgetProjectBindings(projectId: string): number {
    return forgetBindings(this.db, projectBindingsWhere(projectId), this.onBindingChange);
  }

  /** The plugins' bindings, each read back from its scope (installation slots and `per_record` ones). */
  pluginBindings(connectionId?: string): Array<PluginBindingTarget & { plugin_id: string; slot_id: string }> {
    return connectorBindingRows(this.db, connectionId).flatMap(row => {
      const target = parsePluginBindingScope(row.scope_id);
      return target ? [{ ...target, plugin_id: row.plugin_id, slot_id: row.slot_id }] : [];
    });
  }

  unbind(scopeId: string, pluginId: string, slotId: string): void {
    const result = this.db.prepare("DELETE FROM connector_bindings WHERE scope_id = ? AND plugin_id = ? AND slot_id = ?")
      .run(scopeId, pluginId, slotId);
    if (result.changes) this.onBindingChange?.({ scope_id: scopeId, plugin_id: pluginId, slot_id: slotId });
  }
}

/** The connection's authorization generation: moves on authorization or disconnect, not on rename/enable/disable/refresh (C-09, BM-1117). */
export function connectionAuthorizationOf(db: ConnectorsDatabase, connectionId: string): string | null {
  if (!isConnectionId(connectionId)) return null;
  const row = db.prepare("SELECT authorized_at FROM connector_connections WHERE connection_id = ? AND removed_at IS NULL").get(connectionId) as { authorized_at: string } | undefined;
  return row?.authorized_at ?? null;
}

/** Current revisions for every CLI connection of `serviceId`. */
export function cliConnectionRevisions(db: ConnectorsDatabase, serviceId: string): ReadonlyMap<string, string> {
  const rows = db.prepare("SELECT connection_id,updated_at FROM connector_connections WHERE service_id=? AND auth_method='cli'").all(serviceId) as Array<{ connection_id: string; updated_at: string }>;
  return new Map(rows.map(row => [row.connection_id, row.updated_at]));
}

/** Deletes the bindings `match` selects and tells `onBindingChange` about each one that went. */
function forgetBindings(db: ConnectorsDatabase, match: { readonly where: string; readonly parameters: readonly (string | number)[] } | null,
  onBindingChange?: (binding: ConnectorBindingKey) => void): number {
  if (!match) return 0;
  const bindings = db.prepare(`SELECT scope_id,plugin_id,slot_id FROM connector_bindings WHERE ${match.where}`).all(...match.parameters)
    .map(row => ({ scope_id: String(row.scope_id), plugin_id: String(row.plugin_id), slot_id: String(row.slot_id) }));
  const result = db.prepare(`DELETE FROM connector_bindings WHERE ${match.where}`).run(...match.parameters);
  for (const binding of bindings) onBindingChange?.(binding);
  return Number(result.changes);
}

export const CONNECTOR_AUTH_TTL_MS = 10 * 60_000;
export interface ConnectorProtocolConfiguration {
  connectionId: string;
  serviceId: string;
  protocol: "mcp" | "oauth" | "cli" | "token";
  grantedScopes?: string[];
  /** The sign-in's answer named no permission, so `grantedScopes` are the ones asked for: a service may still refuse one of them. */
  scopesAssumed?: true;
}
export interface ConnectorAuthorizationSession<T extends ConnectorProtocolConfiguration> {
  state: string;
  origin: string;
  createdAt: number;
  configuration: T;
}

/** The protocol tables, for the Home connectors store's baseline to include. */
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
