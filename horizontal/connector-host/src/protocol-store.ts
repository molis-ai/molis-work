import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ConnectorMethodKind } from "@molis-ai/molis-work-contracts/services/connector-host";
type Database = Pick<DatabaseSync, "prepare" | "exec">;

export const CONNECTOR_AUTH_TTL_MS = 10 * 60_000;
export interface ConnectorProtocolConfiguration {
  connectionId: string;
  serviceId: string;
  /** A token connection keeps no protocol configuration: only the methods that run a protocol have one. */
  protocol: Exclude<ConnectorMethodKind, "token">;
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
    this.db.prepare("UPDATE connector_authorization_sessions SET configuration_json=? WHERE state=?").run(JSON.stringify(configuration), state);
  }
  discard(state: string): void {
    const row = this.db.prepare("DELETE FROM connector_authorization_sessions WHERE state=? RETURNING configuration_json").get(state) as { configuration_json: string } | undefined;
    if (row) this.clearStage(row.configuration_json);
  }
  /** A device authorization may be polled; only its final commit consumes the session. */
  read<T extends ConnectorProtocolConfiguration>(state: string, origin: string, now = Date.now()): ConnectorAuthorizationSession<T> {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(state)) throw new Error("授权状态无效，请重新连接");
    const row = this.db.prepare("SELECT created_at,configuration_json FROM connector_authorization_sessions WHERE state=? AND origin=?")
      .get(state, origin) as { created_at: number; configuration_json: string } | undefined;
    if (!row || now < row.created_at || now - row.created_at > CONNECTOR_AUTH_TTL_MS) throw new Error("授权会话不存在或已过期，请重新连接");
    return { state, origin, createdAt: row.created_at, configuration: JSON.parse(row.configuration_json) as T };
  }
  /** Atomic removal before exchanging a code makes callbacks one-use, including after a restart. */
  consume<T extends ConnectorProtocolConfiguration>(state: string, origin: string, now = Date.now()): ConnectorAuthorizationSession<T> {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(state)) throw new Error("授权状态无效，请重新连接");
    const row = this.db.prepare("DELETE FROM connector_authorization_sessions WHERE state=? AND origin=? RETURNING created_at,configuration_json")
      .get(state, origin) as { created_at: number; configuration_json: string } | undefined;
    if (!row) throw new Error("授权会话不存在或已使用，请重新连接");
    if (now < row.created_at || now - row.created_at > CONNECTOR_AUTH_TTL_MS) {
      this.clearStage(row.configuration_json);
      throw new Error("授权已过期，请重新连接");
    }
    return { state, origin, createdAt: row.created_at, configuration: JSON.parse(row.configuration_json) as T };
  }
  /**
   * Atomic removal by the state alone (W5-11 §3.3): the caller compares the origin afterwards, so a callback that reaches another
   * local origin still ends the record instead of leaving it to be tried again.
   */
  take<T extends ConnectorProtocolConfiguration>(state: string, now = Date.now()): ConnectorAuthorizationSession<T> {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(state)) throw new Error("授权状态无效，请重新连接");
    const row = this.db.prepare("DELETE FROM connector_authorization_sessions WHERE state=? RETURNING origin,created_at,configuration_json")
      .get(state) as { origin: string; created_at: number; configuration_json: string } | undefined;
    if (!row) throw new Error("授权会话不存在或已使用，请重新连接");
    if (now < row.created_at || now - row.created_at > CONNECTOR_AUTH_TTL_MS) {
      this.clearStage(row.configuration_json);
      throw new Error("授权已过期，请重新连接");
    }
    return { state, origin: row.origin, createdAt: row.created_at, configuration: JSON.parse(row.configuration_json) as T };
  }
}

