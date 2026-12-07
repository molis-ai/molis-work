import { CONNECTOR_CONNECTIONS_SCHEMA, CONNECTOR_PROTOCOLS_SCHEMA, CONNECTOR_OBSERVATIONS_SCHEMA } from "./connectors/index.js";
import { idempotentSqliteSchema, registerHomeTables, withHeldHomeSqlite, type openHomeSqliteDatabase, type SqliteBaseline, type HomeStoreDeclaration, type HomeTables } from "@molis-ai/molis-work-storage";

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

const prepareConnectors = (db: ConnectorsDatabase) => db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");

export function withConnectorsStore<T>(home: string, work: (db: ConnectorsDatabase) => T): T;
export function withConnectorsStore<T>(home: string, work: (db: ConnectorsDatabase) => T, existingOnly: true): T | undefined;
export function withConnectorsStore<T>(home: string, work: (db: ConnectorsDatabase) => T, existingOnly = false): T | undefined {
  registerHomeTables(CONNECTORS_HOME_TABLES);
  if (existingOnly) {
    return withHeldHomeSqlite(home, CONNECTORS_HOME_TABLES.block, CONNECTORS_BASELINE, db => {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_authorization_results'").get()) return undefined;
      return work(db);
    }, { prepare: prepareConnectors, existingOnly: true });
  }
  return withHeldHomeSqlite(home, CONNECTORS_HOME_TABLES.block, CONNECTORS_BASELINE, work, { prepare: prepareConnectors });
}

export const CONNECTORS_HOME_STORE: HomeStoreDeclaration = { path: "home", library: { baseline: CONNECTORS_BASELINE } };

/** Pure queries leave an empty Home unchanged; the caller supplies its own empty result. */
export function readConnectorsStore<T>(home: string, empty: T, read: (db: ConnectorsDatabase) => T): T {
  return withConnectorsStore(home, read, true) ?? empty;
}

/** True only when `home/home.db` exists and already contains the connectors schema; never creates or writes. */
export function hasConnectorsStore(home: string): boolean {
  return readConnectorsStore(home, false, () => true);
}
