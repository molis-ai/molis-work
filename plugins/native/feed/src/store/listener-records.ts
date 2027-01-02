import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RawEventAdapter } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorRawEvent } from "@molis-ai/molis-work-contracts/services/connector-host";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import type { ListenerCheckpoint, ListenerRunRecord } from "../contract/signals.js";
import { cursorPair } from "../page-schema.js";
import type { FeedSql } from "./sql.js";

type Row = Record<string, unknown>;

export const listenerErrors = defineErrorCodes("listener", {
  lease_busy: "invalid",
  delivery_failed: "invalid",
  connector_failed: "invalid",
});

export const listenerFailures = {
  "listener.lease_busy": listenerErrors.lease_busy,
  "listener.delivery_failed": listenerErrors.delivery_failed,
  "listener.connector_failed": listenerErrors.connector_failed,
};

/** What an adapter answers: the contract's draft. */
type SignalDraftPart = ReturnType<RawEventAdapter["toSignalDraft"]>;
/** An adapter the Feed's listener can use. The Runtime's asks the platform (`services.sourcePull.connector.adapt`), so it may answer later. */
export interface FeedRawEventAdapter {
  readonly adapter: RawEventAdapter["adapter"];
  toSignalDraft(event: ConnectorRawEvent, context: { project_id: string; source_id: string }): SignalDraftPart | Promise<SignalDraftPart>;
}

export interface Delivery {
  project_id: string;
  source_id: string;
  operation_id: string;
  delivery_scope: string | null;
  resolution: string | null;
  event: ConnectorRawEvent;
  state: "pending" | "retry_wait" | "accepted" | "quarantined";
  attempt: number;
}

/** The listener tables, as one current schema; the host composes them into the project database baseline. */
export const LISTENER_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS listener_instances (
      source_id TEXT NOT NULL,
      cursor_json TEXT NOT NULL DEFAULT '{}',
      state TEXT NOT NULL CHECK (state IN ('idle', 'listening', 'retry_wait', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      retry_at TEXT,
      last_error_code TEXT,
      lease_owner TEXT,
      lease_expires_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id)
    );

    CREATE TABLE IF NOT EXISTS listener_deliveries (
      source_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      raw_event_id TEXT NOT NULL,
      provider_dedupe_id TEXT NOT NULL,
      raw_event_json TEXT NOT NULL,
      cursor_after_json TEXT,
      adapter_plugin_id TEXT NOT NULL,
      delivery_scope TEXT,
      resolution TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending', 'retry_wait', 'accepted', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      signal_id TEXT,
      last_error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, raw_event_id, operation_id)
    );
    CREATE INDEX IF NOT EXISTS listener_deliveries_recovery_idx
      ON listener_deliveries(source_id, state, updated_at, raw_event_id);
    CREATE INDEX IF NOT EXISTS listener_deliveries_message_idx
      ON listener_deliveries(source_id, provider_dedupe_id);

    -- The run ledger belongs to Listener Host and names its Source by id only: the Source table is modules/sources' own, and
    -- a Source's runs are forgotten explicitly (deleteListenerSourceState), never through another owner's foreign key.
    CREATE TABLE IF NOT EXISTS feed_source_runs (
      run_id TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('running', 'terminal', 'interrupted')),
      outcome TEXT,
      empty INTEGER NOT NULL DEFAULT 0,
      error_code TEXT,
      receipt_json TEXT,
      created_count INTEGER NOT NULL DEFAULT 0,
      deduped_count INTEGER NOT NULL DEFAULT 0,
      recovery_count INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id),
      UNIQUE (operation_id)
    );
    CREATE INDEX IF NOT EXISTS feed_source_runs_project_source_idx
      ON feed_source_runs(source_id, started_at DESC);
`;

/**
 * Messages set aside after failing to be read in, as `held`. One whose newer version has since come in is no longer missing: reading the
 * old one in now would take the item back.
 */
const SET_ASIDE_SQL = `listener_deliveries AS held WHERE held.state = 'quarantined' AND held.resolution IS NOT 'superseded'`;

// Count and retry the same messages, once per original scope. Acceptance settles only earlier versions from that scope.
const MISSING_SQL = `listener_deliveries AS held WHERE held.state IN ('pending', 'retry_wait') AND held.resolution IS NOT 'superseded' AND NOT EXISTS (
  SELECT 1 FROM listener_deliveries AS newer WHERE newer.source_id = held.source_id
    AND newer.provider_dedupe_id = held.provider_dedupe_id AND newer.delivery_scope IS held.delivery_scope AND newer.rowid > held.rowid)`;

// A collision is with this account's message, not only one revision of it. A fresh event id must still
// leave the other account's accepted item and this account's pending original alone.
type EventKey = Pick<ConnectorRawEvent, "raw_event_id" | "provider_dedupe_id">;
const SAME_EVENT_SQL = `(source_id = ? AND raw_event_id = ? AND (delivery_scope IS ? OR state = 'accepted' OR resolution = 'superseded'))
  OR (source_id = ? AND provider_dedupe_id = ? AND delivery_scope IS ? AND resolution = 'conflict')`;
const deliveryKey = (source: string, event: EventKey, scope?: string | null) =>
  [source, event.raw_event_id, scope ?? null, source, event.provider_dedupe_id, scope ?? null];
const INSERT_LISTENER_DELIVERY_SQL = `
  INSERT OR IGNORE INTO listener_deliveries (
    source_id, operation_id, raw_event_id, provider_dedupe_id,
    raw_event_json, cursor_after_json, adapter_plugin_id, delivery_scope,
    state, attempt, signal_id, last_error_code, created_at, updated_at
  ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, NULL, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM listener_deliveries WHERE ${SAME_EVENT_SQL})
`;

export function readListenerCheckpoint(
  db: FeedSql,
  projectId: string,
  sourceId: string,
  at = new Date().toISOString(),
): ListenerCheckpoint {
  const row = db.get(`
    SELECT * FROM listener_instances WHERE source_id = ?
  `, sourceId) as Row | undefined;
  // A read writes nothing: a source nobody has listened to has the idle checkpoint the first write would make (a Runtime Feed reads through
  // a client that cannot write, and a listing of sources is not a reason to open a transaction).
  return mapCheckpoint(row ?? { source_id: sourceId, cursor_json: "{}", state: "idle", attempt: 0, retry_at: null,
    last_error_code: null, updated_at: at }, projectId);
}

export function writeListenerCursor(
  db: FeedSql,
  projectId: string,
  sourceId: string,
  cursor: unknown,
  at = new Date().toISOString(),
): ListenerCheckpoint {
  ensureCheckpointRow(db, sourceId, at);
  const value = JSON.stringify(cursor ?? {});
  const previous = db.changed && db.get<{ cursor_json: string }>("SELECT cursor_json FROM listener_instances WHERE source_id = ?", sourceId);
  db.run(`
    UPDATE listener_instances SET cursor_json = ?, updated_at = ?
    WHERE source_id = ?
  `, value, at, sourceId);
  if (previous && previous.cursor_json !== value) db.changed?.("source", sourceId, ["self"], "same");
  return readListenerCheckpoint(db, projectId, sourceId, at);
}

/** How many messages of each source are set aside. */
export function countSetAsideDeliveries(db: FeedSql): Record<string, number> {
  return Object.fromEntries(db.all<{ source_id: string; total: number }>(`SELECT held.source_id AS source_id, COUNT(*) AS total FROM ${SET_ASIDE_SQL} GROUP BY held.source_id`)
    .map(row => [row.source_id, Number(row.total)]));
}

export function countMissingDeliveries(db: FeedSql): Record<string, number> {
  return Object.fromEntries(db.all<{ source_id: string; total: number }>(`SELECT held.source_id, COUNT(*) AS total FROM ${MISSING_SQL} GROUP BY held.source_id`)
    .map(row => [row.source_id, Number(row.total)]));
}

export function deleteListenerSourceState(
  db: FeedSql,
  sourceId: string,
): void {
  db.run("DELETE FROM listener_deliveries WHERE source_id = ?", sourceId);
  db.run("DELETE FROM feed_source_runs WHERE source_id = ?", sourceId);
  db.run("DELETE FROM listener_instances WHERE source_id = ?", sourceId);
}

export function getListenerRunByOperationId(
  db: FeedSql,
  projectId: string,
  operationId: string,
): ListenerRunRecord | null {
  const row = db.get(`
    SELECT * FROM feed_source_runs WHERE operation_id = ?
  `, operationId) as Row | undefined;
  return row ? mapRun(row, projectId) : null;
}

export function listListenerRuns(
  db: FeedSql,
  projectId: string,
  page?: { source_id?: string; after_id?: string; cursor?: string | null; limit: number; summaries?: boolean },
): ListenerRunRecord[] {
  // The page only needs the retry time, the HTTP status and the web search used from a receipt.
  if (page?.summaries) {
    const where: string[] = [], args: string[] = [];
    if (page.source_id) { where.push("source_id = ?"); args.push(page.source_id); }
    if (page.cursor != null) {
      const [started, id] = cursorPair(page.cursor);
      where.push("(started_at < ? OR (started_at = ? AND run_id > ?))"); args.push(started, started, id);
    }
    return (db.all(`SELECT run_id,source_id,operation_id,phase,outcome,empty,error_code,
    json_object('retry_after_at',json_extract(receipt_json,'$.retry_after_at'),'http_status',json_extract(receipt_json,'$.http_status'),'search',json_extract(receipt_json,'$.search')) AS receipt_json,
    created_count,deduped_count,recovery_count,started_at,completed_at,updated_at FROM
    feed_source_runs${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY started_at DESC, run_id LIMIT ?`, ...args, page.limit) as Row[]).map(row => mapRun(row, projectId));
  }
  if (page) {
    const where = [...(page.source_id ? ["source_id = ?"] : []), ...(page.after_id ? ["run_id > ?"] : [])];
    return (db.all(`SELECT * FROM feed_source_runs${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY run_id LIMIT ?`,
      ...(page.source_id ? [page.source_id] : []), ...(page.after_id ? [page.after_id] : []), Math.max(1, page.limit)) as Row[]).map(row => mapRun(row, projectId));
  }
  return (db.all("SELECT * FROM feed_source_runs ORDER BY started_at DESC, run_id") as Row[]).map(row => mapRun(row, projectId));
}

export function saveListenerRun(
  db: FeedSql,
  run: ListenerRunRecord,
): ListenerRunRecord {
  const current = getListenerRunByOperationId(db, run.project_id, run.operation_id);
  if (current) assertRunTransition(current.phase, run.phase);
  db.run(`
    INSERT INTO feed_source_runs (
      run_id, operation_id, source_id, phase, outcome, empty,
      error_code, receipt_json, created_count, deduped_count, recovery_count,
      started_at, completed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      phase = excluded.phase,
      outcome = excluded.outcome,
      empty = excluded.empty,
      error_code = excluded.error_code,
      receipt_json = excluded.receipt_json,
      created_count = excluded.created_count,
      deduped_count = excluded.deduped_count,
      recovery_count = excluded.recovery_count,
      completed_at = excluded.completed_at,
      updated_at = excluded.updated_at
  `, run.run_id, run.operation_id, run.source_id, run.phase, run.outcome, run.empty ? 1 : 0, run.error_code, run.connector_receipt == null ? null : JSON.stringify(run.connector_receipt), run.created_count, run.deduped_count, run.recovery_count, run.started_at, run.completed_at, run.updated_at);
  const saved = getListenerRunByOperationId(db, run.project_id, run.operation_id)!;
  if (db.changed && !isDeepStrictEqual(current, saved)) db.changed("source", run.source_id, ["self"], "same");
  return saved;
}

export function recoverInterruptedListenerRuns(
  db: FeedSql,
  at = new Date().toISOString(),
): number {
  const sources = db.changed ? db.all<{ source_id: string }>(`SELECT source_id FROM feed_source_runs WHERE phase = 'running'
    UNION SELECT source_id FROM listener_instances WHERE state = 'listening'`) : [];
  const result = db.run(`
    UPDATE feed_source_runs
    SET phase = 'interrupted', error_code = 'listener.process_interrupted', updated_at = ?
    WHERE phase = 'running' AND started_at <= ?
  `, at, at);
  db.run(`
    UPDATE listener_instances
    SET state = 'retry_wait', attempt = attempt + 1,
        last_error_code = 'listener.process_interrupted', lease_owner = NULL,
        lease_expires_at = NULL, updated_at = ?
    WHERE state = 'listening' AND updated_at <= ?
  `, at, at);
  for (const source of sources) db.changed?.("source", source.source_id, ["self"], "same");
  return Number(result.changes);
}

// A batch shares a timestamp. Its insertion order, not the provider's opaque event ids, orders revisions and cursors.
export function readPendingDeliveries(db: FeedSql, projectId: string, sourceId: string, operationId: string): Delivery[] {
  return (db.all(`
    SELECT * FROM listener_deliveries
    WHERE source_id = ? AND operation_id = ?
      AND state IN ('pending', 'retry_wait') AND resolution IS NULL
    ORDER BY rowid
  `, sourceId, operationId) as Row[]).map(row => mapDelivery(row, projectId));
}

/** Only references and scope checks up front. The raw bodies stay in the database until a verified retry takes them one at a time. */
export function missingDeliveries(db: FeedSql, sourceId: string, operationId?: string) {
  return db.all<EventKey & { delivery_scope: string | null; resolution: string | null }>(`SELECT held.raw_event_id, held.provider_dedupe_id, held.delivery_scope, held.resolution FROM ${MISSING_SQL}
    AND held.source_id = ?${operationId === undefined ? "" : " AND held.operation_id = ?"} ORDER BY held.rowid`,
    sourceId, ...(operationId === undefined ? [] : [operationId]));
}

export function stillMissing(db: FeedSql, delivery: Delivery): boolean {
  return !!db.get(`SELECT 1 FROM ${MISSING_SQL} AND held.source_id = ? AND held.raw_event_id = ? AND held.operation_id = ?`,
    delivery.source_id, delivery.event.raw_event_id, delivery.operation_id);
}

export function readSetAsideDeliveries(db: FeedSql, projectId: string, sourceId: string): Delivery[] {
  return (db.all(`SELECT held.* FROM ${SET_ASIDE_SQL} AND held.source_id = ? ORDER BY held.rowid`, sourceId) as Row[])
    .map(row => mapDelivery(row, projectId));
}

export function readDelivery(db: FeedSql, projectId: string, sourceId: string, event: EventKey, scope?: string | null): Delivery {
  const row = db.get(`SELECT * FROM listener_deliveries WHERE ${SAME_EVENT_SQL} ORDER BY state = 'accepted' DESC LIMIT 1`,
    ...deliveryKey(sourceId, event, scope));
  if (!row) throw listenerErrors.delivery_failed("Raw event was not persisted", { key: "common.error.invalid" });
  return mapDelivery(row, projectId);
}

export function persistListenerDeliveries(
  db: FeedSql,
  now: () => Date,
  input: {
    project_id: string;
    source_id: string;
    operation_id: string;
    adapter: FeedRawEventAdapter;
  },
  events: ConnectorRawEvent[],
  scope?: string,
): Set<string> {
  const at = now().toISOString();
  return db.transaction(() => {
    const added = new Set<string>();
    for (const event of events) {
      const result = db.run(INSERT_LISTENER_DELIVERY_SQL,
        input.source_id,
        input.operation_id,
        event.raw_event_id,
        event.provider_dedupe_id,
        JSON.stringify(event),
        event.cursor_after === undefined ? null : JSON.stringify(event.cursor_after),
        input.adapter.adapter.plugin_id,
        scope ?? null,
        at,
        at,
        ...deliveryKey(input.source_id, event, scope),
      );
      if (result.changes) added.add(event.raw_event_id);
    }
    return added;
  });
}

export function markDeliveryAccepted(
  db: FeedSql,
  delivery: Delivery,
  signalId: string,
  event: ConnectorRawEvent,
  at: string,
): void {
  const { source_id: sourceId, operation_id, delivery_scope } = delivery;
  // Compare scopes while both are known. A different account's original stays available and cannot replace the received message.
  db.run(`
    UPDATE listener_deliveries SET resolution = CASE WHEN delivery_scope IS ? THEN 'superseded' ELSE 'conflict' END,
      delivery_scope = CASE WHEN delivery_scope IS ? THEN NULL ELSE delivery_scope END
    WHERE source_id = ? AND provider_dedupe_id = ? AND state <> 'accepted' AND resolution IS NOT 'superseded'
      AND (delivery_scope IS NOT ? OR rowid < (
        SELECT rowid FROM listener_deliveries WHERE source_id = ? AND raw_event_id = ? AND operation_id = ?))
  `, delivery_scope, delivery_scope, sourceId, event.provider_dedupe_id, delivery_scope, sourceId, event.raw_event_id, operation_id);
  db.run(`
    UPDATE listener_deliveries
    SET state = 'accepted', attempt = attempt + 1, signal_id = ?, raw_event_json = ?, delivery_scope = NULL,
        last_error_code = NULL, updated_at = ?
    WHERE source_id = ? AND raw_event_id = ? AND operation_id = ?
  `, signalId, JSON.stringify(event), at, sourceId, event.raw_event_id, operation_id);
  db.changed?.("source", sourceId, ["self"], "same");
}

export function markDeliveryFailed(
  db: FeedSql,
  delivery: Delivery,
  quarantined: boolean,
  attempt: number,
  at: string,
): void {
  db.run(`
    UPDATE listener_deliveries
    SET state = ?, attempt = ?, last_error_code = ?, updated_at = ?
    WHERE source_id = ? AND raw_event_id = ? AND operation_id = ?
  `, quarantined ? "quarantined" : "retry_wait", attempt, quarantined ? "listener.delivery_quarantined" : "listener.delivery_failed", at,
  delivery.source_id, delivery.event.raw_event_id, delivery.operation_id);
  if (quarantined) db.changed?.("source", delivery.source_id, ["self"], "same");
}

export function acquireListenerLease(
  db: FeedSql,
  sourceId: string,
  operationId: string,
  at: Date,
  options: { leaseMs?: number; ownsSourceLease?: boolean },
): void {
  ensureCheckpointRow(db, sourceId, at.toISOString());
  const expiresAt = new Date(at.getTime() + (options.leaseMs ?? 60_000)).toISOString();
  const result = options.ownsSourceLease
    ? db.run(`
      UPDATE listener_instances
      SET state = 'listening', lease_owner = ?, lease_expires_at = ?, updated_at = ?
      WHERE source_id = ?
    `, operationId, expiresAt, at.toISOString(), sourceId)
    : db.run(`
      UPDATE listener_instances
      SET state = 'listening', lease_owner = ?, lease_expires_at = ?, updated_at = ?
      WHERE source_id = ?
        AND (lease_owner IS NULL OR lease_owner = ? OR lease_expires_at <= ?)
    `, operationId, expiresAt, at.toISOString(), sourceId, operationId, at.toISOString());
  if (Number(result.changes) !== 1) {
    throw listenerErrors.lease_busy("Listener already holds the source lease", { key: "feed.error.pull-busy" });
  }
}

export function releaseListenerLease(db: FeedSql, sourceId: string, operationId: string): void {
  db.run(`
    UPDATE listener_instances
    SET lease_owner = NULL, lease_expires_at = NULL
    WHERE source_id = ? AND lease_owner = ?
  `, sourceId, operationId);
}

export function resetListenerCheckpoint(db: FeedSql, sourceId: string, at: string): void {
  db.run(`
    UPDATE listener_instances
    SET state = 'idle', attempt = 0, retry_at = NULL, last_error_code = NULL, updated_at = ?
    WHERE source_id = ?
  `, at, sourceId);
}

export function updateListenerCheckpointFailure(
  db: FeedSql,
  projectId: string,
  sourceId: string,
  errorCode: string,
  retryAt: string | null,
  state: ListenerCheckpoint["state"],
  at: Date,
): void {
  ensureCheckpointRow(db, sourceId, at.toISOString());
  const checkpoint = readListenerCheckpoint(db, projectId, sourceId, at.toISOString());
  const computedRetry = retryAt ?? new Date(
    at.getTime() + Math.min(300_000, 1_000 * (2 ** Math.min(checkpoint.attempt, 8))),
  ).toISOString();
  db.run(`
    UPDATE listener_instances
    SET state = ?, attempt = attempt + 1, retry_at = ?, last_error_code = ?, updated_at = ?
    WHERE source_id = ?
  `, state, state === "retry_wait" ? computedRetry : null, errorCode, at.toISOString(), sourceId);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function mapDelivery(row: Row, projectId: string): Delivery {
  return {
    project_id: projectId,
    source_id: text(row.source_id),
    operation_id: text(row.operation_id),
    delivery_scope: optionalText(row.delivery_scope),
    resolution: optionalText(row.resolution),
    event: parseJson<ConnectorRawEvent>(row.raw_event_json, {
      raw_event_id: text(row.raw_event_id),
      provider_dedupe_id: text(row.provider_dedupe_id),
      occurred_at: "",
      observed_at: "",
      payload: {},
    }),
    state: text(row.state) as Delivery["state"],
    attempt: Number(row.attempt ?? 0),
  };
}

function mapCheckpoint(row: Row, projectId: string): ListenerCheckpoint {
  return {
    project_id: projectId,
    source_id: text(row.source_id),
    cursor: parseJson<unknown>(row.cursor_json, {}),
    state: text(row.state) as ListenerCheckpoint["state"],
    attempt: Number(row.attempt ?? 0),
    retry_at: optionalText(row.retry_at),
    last_error_code: optionalText(row.last_error_code),
    updated_at: text(row.updated_at),
  };
}

function mapRun(row: Row, projectId: string): ListenerRunRecord {
  return {
    run_id: text(row.run_id),
    operation_id: text(row.operation_id),
    project_id: projectId,
    source_id: text(row.source_id),
    phase: text(row.phase) as ListenerRunRecord["phase"],
    outcome: optionalText(row.outcome) as ListenerRunRecord["outcome"],
    created_count: Number(row.created_count ?? 0),
    deduped_count: Number(row.deduped_count ?? 0),
    recovery_count: Number(row.recovery_count ?? 0),
    empty: Number(row.empty ?? 0) === 1,
    error_code: optionalText(row.error_code),
    connector_receipt: row.receipt_json == null
      ? null
      : parseJson<Record<string, unknown>>(row.receipt_json, {}),
    started_at: text(row.started_at),
    completed_at: optionalText(row.completed_at),
    updated_at: text(row.updated_at),
  };
}

function assertRunTransition(
  current: ListenerRunRecord["phase"],
  next: ListenerRunRecord["phase"],
): void {
  if (current === next) return;
  const allowed: Record<ListenerRunRecord["phase"], readonly ListenerRunRecord["phase"][]> = {
    running: ["terminal", "interrupted"],
    interrupted: ["running", "terminal"],
    terminal: [],
  };
  if (!allowed[current].includes(next)) {
    throw listenerErrors.delivery_failed(`Invalid listener run transition from ${current} to ${next}`, { key: "common.error.invalid" });
  }
}

function ensureCheckpointRow(
  db: FeedSql,
  sourceId: string,
  at: string,
): void {
  db.run(`
    INSERT OR IGNORE INTO listener_instances (
      source_id, cursor_json, state, attempt, retry_at,
      last_error_code, lease_owner, lease_expires_at, updated_at
    ) VALUES (?, '{}', 'idle', 0, NULL, NULL, NULL, NULL, ?)
  `, sourceId, at);
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function optionalText(value: unknown): string | null {
  const result = text(value);
  return result || null;
}
