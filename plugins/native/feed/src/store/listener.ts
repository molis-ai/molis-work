import type { FeedSql } from "./sql.js";
import { cursorPair } from "../page-schema.js";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";

import type { SignalCommands, SignalReceipt } from "../contract/signals.js";
import type {
  ConnectorHostApi,
  ConnectorRawEvent,
  ConnectorReceipt,
} from "@molis-ai/molis-work-contracts/services/connector-host";
import type {
  ListenerCheckpoint,
  ListenerHostApi,
  ListenerRunReceipt,
  ListenerRunRecord,
} from "../contract/signals.js";
import type { RawEventAdapter } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";

type Row = Record<string, unknown>;
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const listenerErrors = defineErrorCodes("listener", {
  lease_busy: "invalid",
  delivery_failed: "invalid",
  connector_failed: "invalid",
});

const listenerFailures = {
  "listener.lease_busy": listenerErrors.lease_busy,
  "listener.delivery_failed": listenerErrors.delivery_failed,
  "listener.connector_failed": listenerErrors.connector_failed,
};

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
      state TEXT NOT NULL CHECK (state IN ('pending', 'retry_wait', 'accepted', 'quarantined')),
      attempt INTEGER NOT NULL DEFAULT 0,
      signal_id TEXT,
      last_error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, raw_event_id)
    );
    CREATE INDEX IF NOT EXISTS listener_deliveries_recovery_idx
      ON listener_deliveries(source_id, state, updated_at, raw_event_id);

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

/**
 * Messages set aside after failing to be read in, as `held`. One whose newer version has since come in is no longer missing: reading the
 * old one in now would take the item back.
 */
const SET_ASIDE_SQL = `listener_deliveries AS held WHERE held.state = 'quarantined' AND NOT EXISTS (SELECT 1 FROM listener_deliveries AS newer
  WHERE newer.source_id = held.source_id AND newer.provider_dedupe_id = held.provider_dedupe_id AND newer.state = 'accepted' AND newer.rowid > held.rowid)`;

/** How many messages of each source are set aside. */
export function countSetAsideDeliveries(db: FeedSql): Record<string, number> {
  return Object.fromEntries(db.all<{ source_id: string; total: number }>(`SELECT held.source_id AS source_id, COUNT(*) AS total FROM ${SET_ASIDE_SQL} GROUP BY held.source_id`)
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

/** What an adapter answers: the contract's draft. */
type SignalDraftPart = ReturnType<RawEventAdapter["toSignalDraft"]>;
/** An adapter the Feed's listener can use. The Runtime's asks the platform (`services.sourcePull.connector.adapt`), so it may answer later. */
export interface FeedRawEventAdapter {
  readonly adapter: RawEventAdapter["adapter"];
  toSignalDraft(event: ConnectorRawEvent, context: { project_id: string; source_id: string }): SignalDraftPart | Promise<SignalDraftPart>;
}

/** `ListenerHostApi.run`'s input, with an adapter that may answer later. */
interface ListenerRunInput {
  project_id: string;
  source_id: string;
  connection_id: string;
  operation_id: string;
  adapter: FeedRawEventAdapter;
  intent?: Record<string, unknown>;
  signal?: AbortSignal;
  beforeEffect?(): Promise<void>;
  /** The person asked to try the messages set aside again, before this pull asks for new ones. */
  retry_set_aside?: boolean;
}

interface ListenerHostOptions {
  now?: () => Date;
  leaseMs?: number;
  maxDeliveryAttempts?: number;
  /**
   * True when the caller already holds the single-process `FeedSourceSyncLease` for this source, so any stale
   * DB lease left behind by a cancelled or revoked pull can be taken over immediately without a 60s dead zone.
   */
  ownsSourceLease?: boolean;
  /**
   * The Runtime Feed's commit: a write after an `await` is one commit of the call's own, which re-asks the call's authority first. Absent
   * (the Host), a write is the synchronous statement it always was. With a commit, `afterSignalAccepted` runs inside it and must be synchronous.
   */
  commit?: <T>(operation: () => T) => Promise<T>;
  afterSignalAccepted?: (
    event: ConnectorRawEvent,
    receipt: SignalReceipt,
  ) => void | Promise<void>;
}

export class ListenerHost implements ListenerHostApi {
  constructor(
    private readonly db: FeedSql,
    readonly connector: ConnectorHostApi,
    private readonly signals: SignalCommands,
    private readonly options: ListenerHostOptions = {},
  ) {}

  checkpoint(projectId: string, sourceId: string): ListenerCheckpoint {
    return readListenerCheckpoint(this.db, projectId, sourceId, this.now().toISOString());
  }

  getRunByOperationId(projectId: string, operationId: string): ListenerRunRecord | null {
    return getListenerRunByOperationId(this.db, projectId, operationId);
  }

  listRuns(projectId: string, page?: { source_id?: string; after_id?: string; cursor?: string | null; limit: number; summaries?: boolean }): ListenerRunRecord[] {
    return listListenerRuns(this.db, projectId, page);
  }

  saveRun(run: ListenerRunRecord): ListenerRunRecord {
    return saveListenerRun(this.db, run);
  }

  recoverInterruptedRuns(): number {
    return recoverInterruptedListenerRuns(this.db, this.now().toISOString());
  }

  async run(input: ListenerRunInput): Promise<ListenerRunReceipt> {
    const beforeEffect = async () => { await input.beforeEffect?.(); input.signal?.throwIfAborted(); };
    await beforeEffect();
    const prior = this.getRunByOperationId(input.project_id, input.operation_id);
    if (prior?.phase === "terminal") return { ...prior, replayed: true, accepted: [] };

    const startedAt = prior?.started_at ?? this.now().toISOString();
    let run: ListenerRunRecord = {
      run_id: prior?.run_id ?? `listener-run-${sha256(`${input.project_id}\u0000${input.operation_id}`).slice(0, 32)}`,
      operation_id: input.operation_id,
      project_id: input.project_id,
      source_id: input.source_id,
      phase: "running",
      outcome: null,
      created_count: prior?.created_count ?? 0,
      deduped_count: prior?.deduped_count ?? 0,
      recovery_count: prior ? prior.recovery_count + 1 : 0,
      empty: false,
      error_code: null,
      connector_receipt: prior?.connector_receipt ?? null,
      started_at: startedAt,
      completed_at: null,
      updated_at: this.now().toISOString(),
    };
    // The lease and the running record are one write: a lease without a run, or a run without its lease, is not a state anyone reads.
    run = await this.write(() => { this.acquireLease(input.source_id, input.operation_id); return this.saveRun(run); });
    let leased = true;
    const accepted: ListenerRunReceipt["accepted"] = [];

    /** Reads one delivery in; one that has now failed too often is set aside and the pull goes on. */
    const take = async (delivery: Delivery): Promise<void> => {
      const processed = await this.acceptDelivery(delivery, input.adapter, beforeEffect);
      if (!processed) return;
      accepted.push(processed);
      if (processed.receipt.created) run.created_count += 1;
      else run.deduped_count += 1;
    };

    try {
      if (input.retry_set_aside) {
        // The cursor is already past these: a retried one must not move it back.
        for (const delivery of this.setAsideDeliveries(input.project_id, input.source_id)) {
          await take({ ...delivery, event: { ...delivery.event, cursor_after: undefined } });
        }
      }
      for (const delivery of this.pendingDeliveries(input.project_id, input.source_id, input.operation_id)) await take(delivery);

      // A provider that stops at its batch limit says `more`. The next batch is read in this run, after this one is committed with its
      // cursor, so a failure or a cancel between batches keeps what was read.
      let connectorReceipt: Awaited<ReturnType<ConnectorHostApi["invoke"]>>, cursorAfter: unknown, read = 0;
      let first: boolean | undefined;
      for (let intent = input.intent; ; intent = first ? { sync_mode: "first_read" } : input.intent?.sync_mode === "rebuild_cursor" ? { sync_mode: "catch_up" } : undefined) {
        await beforeEffect();
        const checkpoint = this.checkpoint(input.project_id, input.source_id);
        first ??= !checkpoint.cursor || Object.keys(checkpoint.cursor).length === 0;
        connectorReceipt = await this.connector.invoke({
          connection_id: input.connection_id,
          cursor: checkpoint.cursor,
          intent,
        }, { signal: input.signal ?? AbortSignal.any([]), beforeEffect, current: () => input.signal?.throwIfAborted() });
        await beforeEffect();
        run.connector_receipt = summarizeConnectorReceipt(connectorReceipt);
        if (!connectorReceipt.result.ok) {
          const failure = connectorReceipt.result;
          const completedAt = this.now().toISOString();
          const failed = await this.write(() => {
            const saved = this.saveRun({
              ...run,
              phase: "terminal",
              outcome: "failed",
              error_code: `connector.${failure.failure}`,
              connector_receipt: summarizeConnectorReceipt(connectorReceipt),
              completed_at: completedAt,
              updated_at: completedAt,
            });
            this.updateCheckpointFailure(
              input.project_id,
              input.source_id,
              saved.error_code!,
              failure.retry_after_at ?? null,
              failure.failure === "rate_limited" ? "retry_wait" : "idle",
            );
            this.releaseLease(input.source_id, input.operation_id);
            leased = false;
            return saved;
          });
          return { ...failed, replayed: false, accepted };
        }

        const { events, cursor_after, more } = connectorReceipt.result;
        cursorAfter = cursor_after;
        read += events.length;
        await this.write(() => this.persistDeliveries(input, events));
        for (const event of events) {
          const delivery = this.delivery(input.project_id, input.source_id, event.raw_event_id);
          // Read in already, or set aside: a pull tries neither again, and the cursor passes both.
          if (delivery.state === "accepted" || delivery.state === "quarantined") {
            if (delivery.state === "accepted") run.deduped_count += 1;
            if (event.cursor_after !== undefined) await this.write(() => this.advanceCursor(input.project_id, input.source_id, event.cursor_after));
            continue;
          }
          await take(delivery);
        }
        if (!more || isDeepStrictEqual(cursor_after, checkpoint.cursor)) break;
        await this.write(() => this.advanceCursor(input.project_id, input.source_id, cursor_after));
      }
      await beforeEffect();
      const completedAt = this.now().toISOString();
      const completed = await this.write(() => {
        this.advanceCursor(input.project_id, input.source_id, cursorAfter);
        const saved = this.saveRun({
          ...run,
          phase: "terminal",
          outcome: "completed",
          empty: read === 0,
          connector_receipt: { ...summarizeConnectorReceipt(connectorReceipt), event_count: read },
          completed_at: completedAt,
          updated_at: completedAt,
        });
        this.resetCheckpoint(input.source_id, completedAt);
        this.releaseLease(input.source_id, input.operation_id);
        leased = false;
        return saved;
      });
      return { ...completed, replayed: false, accepted };
    } catch (error) {
      await beforeEffect();
      const code = error instanceof ActionError && Object.hasOwn(listenerFailures, error.code) ? error.code : "listener.connector_failed";
      const interruptedAt = this.now().toISOString();
      await this.write(() => {
        this.saveRun({
          ...run,
          phase: "interrupted",
          outcome: null,
          error_code: code,
          updated_at: interruptedAt,
        });
        this.updateCheckpointFailure(input.project_id, input.source_id, code, null, "retry_wait");
        this.releaseLease(input.source_id, input.operation_id);
        leased = false;
      });
      throw listenerFailures[code === "listener.delivery_failed" ? code : "listener.connector_failed"](
        "Listener ended without a confirmed result", { key: "feed.error.pull-interrupted" });
    } finally {
      // The terminal writes release the lease themselves. A run that never reached one lost its authority, and a commit would need it:
      // there the lease expires by itself, and this operation can take it again.
      if (leased && !this.options.commit) this.releaseLease(input.source_id, input.operation_id);
    }
  }

  /** One write: the Runtime's commit when the Feed has one, otherwise the synchronous statement it always was. */
  private async write<T>(operation: () => T): Promise<T> {
    return this.options.commit ? await this.options.commit(operation) : operation();
  }

  private acceptDelivery(
    delivery: Delivery,
    adapter: FeedRawEventAdapter,
    beforeEffect: () => Promise<void>,
  ): Promise<{ event: ConnectorRawEvent; receipt: SignalReceipt } | null> {
    return acceptListenerDelivery({
      db: this.db,
      signals: this.signals,
      options: this.options,
      now: () => this.now(),
      write: operation => this.write(operation),
      advanceCursor: (projectId, sourceId, cursor) => this.advanceCursor(projectId, sourceId, cursor),
    }, delivery, adapter, beforeEffect);
  }

  private persistDeliveries(
    input: {
      project_id: string;
      source_id: string;
      operation_id: string;
      adapter: FeedRawEventAdapter;
    },
    events: ConnectorRawEvent[],
  ): void {
    return persistListenerDeliveries(this.db, () => this.now(), input, events);
  }

  private pendingDeliveries(projectId: string, sourceId: string, operationId: string): Delivery[] {
    return (this.db.all(`
      SELECT * FROM listener_deliveries
      WHERE source_id = ? AND operation_id = ?
        AND state IN ('pending', 'retry_wait')
      ORDER BY created_at, raw_event_id
    `, sourceId, operationId) as Row[]).map(row => mapDelivery(row, projectId));
  }

  private setAsideDeliveries(projectId: string, sourceId: string): Delivery[] {
    return (this.db.all(`SELECT held.* FROM ${SET_ASIDE_SQL} AND held.source_id = ? ORDER BY held.created_at, held.raw_event_id`, sourceId) as Row[])
      .map(row => mapDelivery(row, projectId));
  }

  private delivery(projectId: string, sourceId: string, rawEventId: string): Delivery {
    const row = this.db.get(`
      SELECT * FROM listener_deliveries
      WHERE source_id = ? AND raw_event_id = ?
    `, sourceId, rawEventId) as Row | undefined;
    if (!row) throw listenerErrors.delivery_failed("Raw event was not persisted", { key: "common.error.invalid" });
    return mapDelivery(row, projectId);
  }

  private acquireLease(sourceId: string, operationId: string): void {
    const at = this.now();
    ensureCheckpointRow(this.db, sourceId, at.toISOString());
    const expiresAt = new Date(at.getTime() + (this.options.leaseMs ?? 60_000)).toISOString();
    const result = this.options.ownsSourceLease
      ? this.db.run(`
        UPDATE listener_instances
        SET state = 'listening', lease_owner = ?, lease_expires_at = ?, updated_at = ?
        WHERE source_id = ?
      `, operationId, expiresAt, at.toISOString(), sourceId)
      : this.db.run(`
        UPDATE listener_instances
        SET state = 'listening', lease_owner = ?, lease_expires_at = ?, updated_at = ?
        WHERE source_id = ?
          AND (lease_owner IS NULL OR lease_owner = ? OR lease_expires_at <= ?)
      `, operationId, expiresAt, at.toISOString(), sourceId, operationId, at.toISOString());
    if (Number(result.changes) !== 1) {
      throw listenerErrors.lease_busy("Listener already holds the source lease", { key: "feed.error.pull-busy" });
    }
  }

  private releaseLease(sourceId: string, operationId: string): void {
    this.db.run(`
      UPDATE listener_instances
      SET lease_owner = NULL, lease_expires_at = NULL
      WHERE source_id = ? AND lease_owner = ?
    `, sourceId, operationId);
  }

  private advanceCursor(projectId: string, sourceId: string, cursor: unknown): void {
    writeListenerCursor(this.db, projectId, sourceId, cursor, this.now().toISOString());
  }

  private resetCheckpoint(sourceId: string, at: string): void {
    this.db.run(`
      UPDATE listener_instances
      SET state = 'idle', attempt = 0, retry_at = NULL, last_error_code = NULL, updated_at = ?
      WHERE source_id = ?
    `, at, sourceId);
  }

  private updateCheckpointFailure(
    projectId: string,
    sourceId: string,
    errorCode: string,
    retryAt: string | null,
    state: ListenerCheckpoint["state"],
  ): void {
    ensureCheckpointRow(this.db, sourceId, this.now().toISOString());
    const checkpoint = this.checkpoint(projectId, sourceId);
    const computedRetry = retryAt ?? new Date(
      this.now().getTime() + Math.min(300_000, 1_000 * (2 ** Math.min(checkpoint.attempt, 8))),
    ).toISOString();
    this.db.run(`
      UPDATE listener_instances
      SET state = ?, attempt = attempt + 1, retry_at = ?, last_error_code = ?, updated_at = ?
      WHERE source_id = ?
    `, state, state === "retry_wait" ? computedRetry : null, errorCode, this.now().toISOString(), sourceId);
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }
}

interface Delivery {
  project_id: string;
  source_id: string;
  operation_id: string;
  event: ConnectorRawEvent;
  state: "pending" | "retry_wait" | "accepted" | "quarantined";
  attempt: number;
}

function mapDelivery(row: Row, projectId: string): Delivery {
  return {
    project_id: projectId,
    source_id: text(row.source_id),
    operation_id: text(row.operation_id),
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

function summarizeConnectorReceipt(receipt: ConnectorReceipt): Record<string, unknown> {
  const common = {
    schema: "molis-work-connector-receipt-v1",
    receipt_id: receipt.receipt_id,
    connection_id: receipt.connection_id,
    driver_id: receipt.driver_id,
    started_at: receipt.started_at,
    completed_at: receipt.completed_at,
    mode: receipt.result.mode,
  };
  if (receipt.result.ok) {
    return { ...common, event_count: receipt.result.events.length };
  }
  return {
    ...common,
    failure: receipt.result.failure,
    message: receipt.result.message,
    ...(receipt.result.action ? { recovery_action: receipt.result.action } : {}),
    ...(receipt.result.http_status == null ? {} : { http_status: receipt.result.http_status }),
    ...(receipt.result.retry_after_at ? { retry_after_at: receipt.result.retry_after_at } : {}),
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

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function optionalText(value: unknown): string | null {
  const result = text(value);
  return result || null;
}


/**
 * An item's text is kept once, on the message. The signal, its revisions and the delivery that brought it keep its digest: enough to tell a
 * changed text from the same one, and no further copy to store and to sync each time a label changes.
 */
function withoutText(payload: Record<string, unknown>): Record<string, unknown> {
  const { body, ...rest } = payload;
  return typeof body === "string" && body ? { ...rest, body_sha256: sha256(body) } : payload;
}

async function acceptListenerDelivery(
  dependencies: {
    db: FeedSql;
    signals: SignalCommands;
    options: ListenerHostOptions;
    now: () => Date;
    write: <T>(operation: () => T) => Promise<T>;
    advanceCursor: (projectId: string, sourceId: string, cursor: unknown) => void;
  },
  delivery: Delivery,
  adapter: FeedRawEventAdapter,
  beforeEffect: () => Promise<void>,
): Promise<{ event: ConnectorRawEvent; receipt: SignalReceipt } | null> {
  const { db, signals, options, now, write, advanceCursor } = dependencies;
  try {
    await beforeEffect();
    const partial = await adapter.toSignalDraft(delivery.event, {
      project_id: delivery.project_id,
      source_id: delivery.source_id,
    });
    const kept = withoutText(partial.payload);
    const submit = () => signals.submitDraft({
      ...partial,
      payload: kept,
      project_id: delivery.project_id,
      source_id: delivery.source_id,
      provider_dedupe_id: delivery.event.provider_dedupe_id,
      raw_event_id: delivery.event.raw_event_id,
      adapter: adapter.adapter,
      provenance: {
        ...partial.provenance,
        listener_operation_id: delivery.operation_id,
        raw_event_id: delivery.event.raw_event_id,
      },
    });
    const read = { ...delivery.event, payload: withoutText(delivery.event.payload) };
    const accepted = (receipt: SignalReceipt) => {
      const at = now().toISOString();
      db.run(`
        UPDATE listener_deliveries
        SET state = 'accepted', attempt = attempt + 1, signal_id = ?, raw_event_json = ?,
            last_error_code = NULL, updated_at = ?
        WHERE source_id = ? AND raw_event_id = ?
      `, receipt.signal.signal_id, JSON.stringify(read), at, delivery.source_id, delivery.event.raw_event_id);
      if (delivery.event.cursor_after !== undefined) {
        advanceCursor(delivery.project_id, delivery.source_id, delivery.event.cursor_after);
      }
      return { event: read, receipt };
    };
    if (options.commit) {
      // The signal, what the Feed makes of it, the delivery's state and the cursor are one commit, so a signal without its item is not a state.
      return await options.commit(() => {
        const receipt = submit();
        if (isThenable(options.afterSignalAccepted?.(delivery.event, receipt))) throw listenerErrors.delivery_failed("afterSignalAccepted must be synchronous in a commit", { key: "common.error.invalid" });
        return accepted(receipt);
      });
    }
    const receipt = submit();
    await options.afterSignalAccepted?.(delivery.event, receipt);
    await beforeEffect();
    return accepted(receipt);
  } catch (error) {
    await beforeEffect();
    const nextAttempt = delivery.attempt + 1;
    const quarantined = nextAttempt >= (options.maxDeliveryAttempts ?? 5);
    const at = now().toISOString();
    await write(() => {
      db.run(`
        UPDATE listener_deliveries
        SET state = ?, attempt = ?, last_error_code = ?, updated_at = ?
        WHERE source_id = ? AND raw_event_id = ?
      `, quarantined ? "quarantined" : "retry_wait", nextAttempt, quarantined ? "listener.delivery_quarantined" : "listener.delivery_failed", at, delivery.source_id, delivery.event.raw_event_id);
      // Set aside (its raw event kept), it holds the source no longer: the cursor passes it and the messages after it come in.
      if (quarantined && delivery.event.cursor_after !== undefined) advanceCursor(delivery.project_id, delivery.source_id, delivery.event.cursor_after);
    });
    if (quarantined) return null;
    throw listenerErrors.delivery_failed("No signal receipt for the raw event", { key: "common.error.invalid" });
  }
}

const isThenable = (value: unknown): boolean => typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";

const INSERT_LISTENER_DELIVERY_SQL = `
  INSERT OR IGNORE INTO listener_deliveries (
    source_id, operation_id, raw_event_id, provider_dedupe_id,
    raw_event_json, cursor_after_json, adapter_plugin_id,
    state, attempt, signal_id, last_error_code, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, NULL, ?, ?)
`;

function persistListenerDeliveries(
  db: FeedSql,
  now: () => Date,
  input: {
    project_id: string;
    source_id: string;
    operation_id: string;
    adapter: FeedRawEventAdapter;
  },
  events: ConnectorRawEvent[],
): void {
  const at = now().toISOString();
  db.transaction(() => {
    for (const event of events) {
      db.run(INSERT_LISTENER_DELIVERY_SQL,
        input.source_id,
        input.operation_id,
        event.raw_event_id,
        event.provider_dedupe_id,
        JSON.stringify(event),
        event.cursor_after === undefined ? null : JSON.stringify(event.cursor_after),
        input.adapter.adapter.plugin_id,
        at,
        at,
      );
    }
  });
}
