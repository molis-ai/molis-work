import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { deferSqliteAfterCommit, openSqliteConnection, type SqliteDatabase } from "./sqlite-connection.js";
export type { SqliteDatabase } from "./sqlite-connection.js";
type Row = Record<string, unknown>;

function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function number(value: unknown): number {
  return Number(value ?? 0);
}

/** An event of one owner: its type and its object type both begin with the namespace (bound four times: the text and its length, for each column). */
const OWNED = "substr(type, 1, length(?)) = ? AND substr(object_type, 1, length(?)) = ?";

/** Who hears that a project's journal gained an event (the Host's change word to its pages, WLN-27). */
const APPENDED = new Set<(projectId: string) => void>();

/** Hear every event appended to any project's journal in this process, by project id. A listener never fails a write. */
export function onEventAppended(listener: (projectId: string) => void): () => void {
  APPENDED.add(listener);
  return () => { APPENDED.delete(listener); };
}

/** Minimal synchronous SQLite statement handle needed by `LocalSqliteJournal` (satisfied by both `SqliteDatabase` and `node:sqlite` `DatabaseSync`). */
export interface JournalSqliteDatabase {
  prepare(sql: string): {
    get(...args: any[]): unknown;
    all(...args: any[]): unknown[];
    run(...args: any[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  };
  transaction?: SqliteDatabase["transaction"];
}

/** The existing local connection and journal primitives; no Module business queries. */
export class LocalSqliteJournal<Db extends JournalSqliteDatabase = SqliteDatabase> {
  constructor(readonly db: Db) {}

  

  immediate<T>(fn: () => T): T {
    if (!this.db.transaction) throw new Error("LocalSqliteJournal.immediate requires a SqliteDatabase connection");
    return this.db.transaction(fn).immediate();
  }

  eventCursor(projectId: string, objectType?: string): number {
    const row = objectType === undefined
      ? this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS cursor FROM events WHERE project_id = ?").get(projectId) as Row
      : this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS cursor FROM events WHERE project_id = ? AND object_type = ?")
        .get(projectId, objectType) as Row;
    return number(row.cursor);
  }

  readEventsDescending(projectId: string) {
    return this.eventsOf(this.db.prepare("SELECT * FROM events WHERE project_id = ? ORDER BY seq DESC").all(projectId) as Row[]);
  }

  /**
   * The events one owner wrote, newest first: those whose type and whose object type both begin with `namespace` (a plugin's id and a
   * dot, PG-094 S9-0). An event of any other name is not in the answer, so an owner cannot read what another one logged.
   */
  readOwnedEventsDescending(projectId: string, namespace: string) {
    return this.eventsOf(this.db.prepare(`SELECT * FROM events WHERE project_id = ? AND ${OWNED} ORDER BY seq DESC`)
      .all(projectId, namespace, namespace, namespace, namespace) as Row[]);
  }

  /** Where one owner's log ends: the greatest `seq` among its own events (of `objectType`, which is already in its namespace, when given). */
  ownedEventCursor(projectId: string, namespace: string, objectType?: string): number {
    const sql = `SELECT COALESCE(MAX(seq), 0) AS cursor FROM events WHERE project_id = ? AND ${OWNED}`;
    const row = (objectType === undefined
      ? this.db.prepare(sql).get(projectId, namespace, namespace, namespace, namespace)
      : this.db.prepare(`${sql} AND object_type = ?`).get(projectId, namespace, namespace, namespace, namespace, objectType)) as Row;
    return number(row.cursor);
  }

  private eventsOf(rows: Row[]) {
    return rows.map(row => ({
      seq: number(row.seq), event_id: text(row.event_id), actor_id: text(row.actor_id),
      type: text(row.type), object_type: text(row.object_type), object_id: text(row.object_id),
      reason: text(row.reason), payload: parseJson<unknown>(row.payload_json, null), at: text(row.at),
    }));
  }

  appendEvent(input: {
    eventId: string;
    projectId: string;
    actorId: string;
    type: string;
    objectType: string;
    objectId: string;
    reason: string;
    payload: unknown;
    at: string;
  }): number {
    const result = this.db
      .prepare(`
        INSERT INTO events (
          event_id, project_id, actor_id, type, object_type, object_id, reason, payload_json, at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.eventId,
        input.projectId,
        input.actorId,
        input.type,
        input.objectType,
        input.objectId,
        input.reason,
        json(input.payload),
        input.at,
      );
    const emitAppended = () => {
      for (const listener of APPENDED) {
        try {
          listener(input.projectId);
        } catch {
          /* a listener never fails a write */
        }
      }
    };
    if (!deferSqliteAfterCommit(this.db, emitAppended)) {
      if ("isTransaction" in this.db && (this.db as { isTransaction?: boolean }).isTransaction === true) {
        const rawDb = this.db as JournalSqliteDatabase & { isOpen?: boolean; isTransaction?: boolean };
        queueMicrotask(() => {
          if (rawDb.isOpen === false || rawDb.isTransaction === true) return;
          try {
            const exists = rawDb.prepare("SELECT 1 FROM events WHERE event_id = ?").get(input.eventId);
            if (exists) emitAppended();
          } catch {
            // Connection closed or row rolled back.
          }
        });
      } else {
        emitAppended();
      }
    }
    return Number(result.lastInsertRowid);
  }

  getIdempotency(
    projectId: string,
    actorId: string,
    operation: string,
    key: string,
  ): { request_hash: string; outcome: unknown } | null {
    const row = this.db
      .prepare(`
        SELECT request_hash, outcome_json FROM idempotency_records
        WHERE project_id = ? AND actor_id = ? AND operation = ? AND idempotency_key = ?
      `)
      .get(projectId, actorId, operation, key) as Row | undefined;
    if (!row) return null;
    return {
      request_hash: text(row.request_hash),
      outcome: parseJson(row.outcome_json, null),
    };
  }

  /** Those of `keys` that have a record, asked in one statement. */
  recordedKeys(projectId: string, actorId: string, operation: string, keys: readonly string[]): string[] {
    const found = new Set((this.db
      .prepare(`
        SELECT idempotency_key FROM idempotency_records
        WHERE project_id = ? AND actor_id = ? AND operation = ? AND idempotency_key IN (SELECT value FROM json_each(?))
      `)
      .all(projectId, actorId, operation, JSON.stringify(keys)) as Row[]).map(row => text(row.idempotency_key)));
    return keys.filter(key => found.has(key));
  }

  /** The keys recorded under `operation` since the record `mark` was. A table's rows keep their order, a `VACUUM` in between or not. */
  keysSince(projectId: string, actorId: string, operation: string, mark: { readonly operation: string; readonly key: string }): string[] {
    return (this.db.prepare(`SELECT idempotency_key FROM idempotency_records WHERE project_id = ? AND actor_id = ? AND operation = ? AND rowid > (${MARK})`)
      .all(projectId, actorId, operation, projectId, actorId, mark.operation, mark.key) as Row[]).map(row => text(row.idempotency_key));
  }

  /** What was done since `mark` under these operations counts as not done. */
  forgetSince(projectId: string, actorId: string, operations: readonly string[], mark: { readonly operation: string; readonly key: string }): void {
    this.db.prepare(`DELETE FROM idempotency_records WHERE project_id = ? AND actor_id = ? AND operation IN (SELECT value FROM json_each(?)) AND rowid > (${MARK})`)
      .run(projectId, actorId, JSON.stringify(operations), projectId, actorId, mark.operation, mark.key);
  }

  forgetIdempotency(projectId: string, actorId: string, operation: string, key: string): void {
    this.db.prepare("DELETE FROM idempotency_records WHERE project_id = ? AND actor_id = ? AND operation = ? AND idempotency_key = ?").run(projectId, actorId, operation, key);
  }

  putIdempotency(input: {
    projectId: string;
    actorId: string;
    operation: string;
    key: string;
    requestHash: string;
    outcome: unknown;
    at: string;
  }): void {
    this.db
      .prepare(`
        INSERT INTO idempotency_records (
          project_id, actor_id, operation, idempotency_key, request_hash, outcome_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.projectId,
        input.actorId,
        input.operation,
        input.key,
        input.requestHash,
        json(input.outcome),
        input.at,
      );
  }
}

const MARK = "SELECT rowid FROM idempotency_records WHERE project_id = ? AND actor_id = ? AND operation = ? AND idempotency_key = ?";

export const LOCAL_JOURNAL_SCHEMA_SQL = `
        CREATE TABLE idempotency_records (
          project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          operation TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          outcome_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (project_id, actor_id, operation, idempotency_key)
        );

        CREATE TABLE events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          type TEXT NOT NULL,
          object_type TEXT NOT NULL,
          object_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          at TEXT NOT NULL
        );
        CREATE INDEX events_project_idx ON events(project_id, seq);
`;

/** The same journal tables for a plugin's own partition library (`<partition>/libraries/<plugin_uuid>.db`), where there is no `project_root`. */
export const PLUGIN_JOURNAL_SCHEMA_SQL = `
        CREATE TABLE IF NOT EXISTS idempotency_records (
          project_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          operation TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_hash TEXT NOT NULL,
          outcome_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (project_id, actor_id, operation, idempotency_key)
        );

        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL UNIQUE,
          project_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          type TEXT NOT NULL,
          object_type TEXT NOT NULL,
          object_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS events_project_idx ON events(project_id, seq);
`;

export class LocalSqliteStorage extends LocalSqliteJournal {
  constructor(readonly path: string, options: { readonly?: boolean; fileMustExist?: boolean; journalMode?: "preserve" } = {}) {
    const db = openSqliteConnection(path, { fileMustExist: options.fileMustExist ?? false, ...(options.readonly ? { readonly: true, fileMustExist: true } : {}) });
    try {
      if (!options.readonly) {
        const { journalMode } = options;
        const mode = db.pragma(journalMode === "preserve" ? "journal_mode" : "journal_mode=WAL", { simple: true });
        db.pragma(mode === "delete" ? "synchronous = EXTRA" : "synchronous = NORMAL");
        db.pragma("foreign_keys = ON");
      }
    } catch (error) { db.close(); throw error; }
    super(db);
  }
  checkpoint(): void { this.db.pragma("wal_checkpoint(TRUNCATE)"); }
  integrityCheck(): boolean {
    const rows = this.db.pragma("integrity_check") as Array<Record<string, unknown>>;
    return rows.every(row => Object.values(row).every(value => value === "ok"));
  }
  close(): void {
    this.db.close();
  }
}

/**
 * The project journal's own read and replace port for sync (110-2 ⑥): storage creates `events` and `idempotency_records`, so the
 * sync engine copies a project's journal families through these functions instead of writing the tables itself. Callers pass the
 * exact event-type patterns (`LIKE`) and receipt operations the business owners declared; nothing else is read or replaced.
 */
export const PROJECT_JOURNAL_EVENT_COLUMNS = ['event_id', 'project_id', 'actor_id', 'type', 'object_type', 'object_id', 'reason', 'payload_json', 'at'] as const;
export const PROJECT_JOURNAL_RECEIPT_COLUMNS = ['project_id', 'actor_id', 'operation', 'idempotency_key', 'request_hash', 'outcome_json', 'created_at'] as const;

export interface ProjectJournalFamilies { readonly types: readonly string[]; readonly operations: readonly string[] }

const typeCondition = (types: readonly string[]) => types.length ? types.map(() => 'type LIKE ?').join(' OR ') : '0';
const operationCondition = (operations: readonly string[]) => `operation IN (${operations.map(() => '?').join(',')})`;

/** The project's journal events of the given families, with their local `seq`, in order. */
export function readProjectJournalEvents(db: ReplicaDatabase, projectId: string, types: readonly string[]): Record<string, unknown>[] {
  return db.prepare(`SELECT seq,${PROJECT_JOURNAL_EVENT_COLUMNS.join(',')} FROM events WHERE project_id=? AND (${typeCondition(types)}) ORDER BY seq`).all(projectId, ...types);
}

/** The project's idempotency receipts for the given operations. */
export function readProjectJournalReceipts(db: ReplicaDatabase, projectId: string, operations: readonly string[]): Record<string, unknown>[] {
  return db.prepare(`SELECT ${PROJECT_JOURNAL_RECEIPT_COLUMNS.join(',')} FROM idempotency_records WHERE project_id=? AND ${operationCondition(operations)} ORDER BY actor_id,operation,idempotency_key`).all(projectId, ...operations);
}

/** Which project and type an event id already belongs to on this device, if any. */
export function projectJournalEventOwner(db: ReplicaDatabase, eventId: string): { readonly project_id: unknown; readonly type: unknown } | undefined {
  const row = db.prepare('SELECT project_id,type FROM events WHERE event_id=?').get(eventId);
  return row && { project_id: row.project_id, type: row.type };
}

/** Removes the project's events and receipts of the given families before a copy is applied. */
export function clearProjectJournalFamilies(db: ReplicaDatabase, projectId: string, families: ProjectJournalFamilies): void {
  db.prepare(`DELETE FROM events WHERE project_id=? AND (${typeCondition(families.types)})`).run(projectId, ...families.types);
  db.prepare(`DELETE FROM idempotency_records WHERE project_id=? AND ${operationCondition(families.operations)}`).run(projectId, ...families.operations);
}

/** Appends one copied event and returns the fresh local `seq` it was given. */
export function insertProjectJournalEvent(db: ReplicaDatabase, row: ProjectReplicaRow): number {
  db.prepare(`INSERT INTO events (${PROJECT_JOURNAL_EVENT_COLUMNS.join(',')}) VALUES (${PROJECT_JOURNAL_EVENT_COLUMNS.map(() => '?').join(',')})`).run(...PROJECT_JOURNAL_EVENT_COLUMNS.map(c => row[c]));
  return Number(db.prepare('SELECT seq FROM events WHERE event_id=?').get(String(row.event_id))!.seq);
}

/** Rewrites a copied event's payload once its sequence references are mapped to this device. */
export function setProjectJournalEventPayload(db: ReplicaDatabase, eventId: string, payloadJson: string): void {
  db.prepare('UPDATE events SET payload_json=? WHERE event_id=?').run(payloadJson, eventId);
}

/** Inserts one copied idempotency receipt. */
export function insertProjectJournalReceipt(db: ReplicaDatabase, row: ProjectReplicaRow): void {
  db.prepare(`INSERT INTO idempotency_records (${PROJECT_JOURNAL_RECEIPT_COLUMNS.join(',')}) VALUES (${PROJECT_JOURNAL_RECEIPT_COLUMNS.map(() => '?').join(',')})`).run(...PROJECT_JOURNAL_RECEIPT_COLUMNS.map(c => row[c]));
}
