import type { FeedSql } from "./sql.js";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { sourceDeletedAt } from "../contract/sources.js";
import { sourceTopics } from "../refresh.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { defineErrorCodes, RUN_MISSED_KEPT_MS } from "@molis-ai/molis-work-contracts/platform/actions";

import type {
  MissedPullRecord,
  SourceMissedPulls,
  SourceEvent,
  SourceHistoryDecision,
  SourceRecord,
  SourceSchedule,
  SourceStatus,
  SourcesApi,
  SourceSyncKind,
} from "../contract/sources.js";

export const sourceErrors = defineErrorCodes("sources", {
  not_found: "invalid",
  invalid_schedule: "invalid",
  invalid_transition: "invalid",
});

type Row = Record<string, unknown>;
const FEED_SOURCES_COLUMNS = `
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      definition_id TEXT,
      sync_kind TEXT NOT NULL DEFAULT 'manual' CHECK (sync_kind IN ('public_source', 'github', 'gmail', 'connector', 'manual')),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      item_count INTEGER NOT NULL DEFAULT 0,
      origin TEXT NOT NULL CHECK (origin = 'molis_work'),
      config_json TEXT NOT NULL DEFAULT '{}',
      schedule_json TEXT NOT NULL DEFAULT '{"mode":"manual"}',
      credential_ref TEXT,
      account_label TEXT,
      last_sync_at TEXT,
      last_outcome TEXT,
      last_error_code TEXT,
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id)
`;

/**
 * Source desired state in the `feed_sources` table, as one current schema the host composes into the project database
 * baseline. Cursor reads and writes belong to Listener Host.
 */
export const SOURCES_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS feed_sources (${FEED_SOURCES_COLUMNS});
    CREATE INDEX IF NOT EXISTS feed_sources_project_updated_idx
      ON feed_sources(updated_at DESC, source_id);

    CREATE TABLE IF NOT EXISTS source_events (
      event_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('source.created', 'source.updated', 'source.status_changed', 'source.retired')),
      payload_json TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS source_events_project_source_idx
      ON source_events(source_id, at, event_id);
`;

/** The pulls a source missed while Molis Work was not running, and the person's decision on each (`SourceMissedPulls`). */
export const FEED_MISSED_PULLS_COLUMNS = `feed_missed_pulls (
      run_id TEXT NOT NULL, source_id TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT NOT NULL, missed_at TEXT NOT NULL,
      decision TEXT CHECK (decision IN ('run_now', 'skip')), decided_at TEXT,
      PRIMARY KEY (run_id)
    )`;
export const FEED_MISSED_PULLS_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS ${FEED_MISSED_PULLS_COLUMNS};`;
/** Rows a month past their end are deleted: a decided one a month after the decision, an undecided one a month after it expired. */
const ENDED_KEPT_MS = 30 * 86_400_000;

export class SourcesModule implements SourcesApi {
  readonly query = {
    ids: () => this.db.all<{ source_id: string }>(`SELECT source_id FROM feed_sources
      WHERE COALESCE(json_extract(config_json, '$._molis_work_lifecycle.deleted_at'), '') = '' ORDER BY updated_at DESC, name COLLATE NOCASE, source_id`).map(row => row.source_id),
    list: (projectId: string) => this.list(projectId),
    get: (projectId: string, sourceId: string) => this.get(projectId, sourceId),
    find: (
      projectId: string,
      syncKind: SourceSyncKind,
      definitionId: string | null,
      configFingerprint?: string,
    ) => this.find(projectId, syncKind, definitionId, configFingerprint),
  };

  readonly commands = {
    save: (source: SourceRecord) => this.save(source),
    setEnabled: (projectId: string, sourceId: string, enabled: boolean, at?: string) =>
      this.setEnabled(projectId, sourceId, enabled, at),
    retire: (
      projectId: string,
      sourceId: string,
      historyDecision: SourceHistoryDecision,
      at?: string,
    ) => this.retire(projectId, sourceId, historyDecision, at),
  };

  readonly events = {
    list: (projectId: string, sourceId?: string) => this.listEvents(projectId, sourceId),
  };

  readonly missed: SourceMissedPulls = {
    record: (entry) => this.db.transaction(() => {
      const at = Date.parse(entry.missed_at);
      const expiredBefore = new Date(at - ENDED_KEPT_MS - RUN_MISSED_KEPT_MS).toISOString();
      const forgotten = this.db.changed ? this.db.all<{ source_id: string }>("SELECT DISTINCT source_id FROM feed_missed_pulls WHERE decision IS NULL AND due_at < ?", expiredBefore) : [];
      this.db.run(`DELETE FROM feed_missed_pulls WHERE ((decision IS NOT NULL AND decided_at < ?) OR (decision IS NULL AND due_at < ?))`, new Date(at - ENDED_KEPT_MS).toISOString(), expiredBefore);
      for (const row of forgotten) this.db.changed?.("source", row.source_id, ["overview"]);
      const inserted = this.db.run(`INSERT INTO feed_missed_pulls (run_id, source_id, title, due_at, missed_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO NOTHING`, entry.run_id, entry.source_id, entry.title, entry.due_at, entry.missed_at);
      if (inserted.changes) this.db.changed?.("source", entry.source_id, ["overview"]);
    }),
    list: (limit, keptAfter) => (this.db.all("SELECT * FROM feed_missed_pulls WHERE decision IS NULL AND due_at > ? ORDER BY due_at DESC, run_id LIMIT ?",
      keptAfter, limit) as Row[]).map(row => missedPull(row)),
    expired: (bounds) => Number((this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM feed_missed_pulls
      WHERE decision IS NULL AND due_at <= ? AND (? IS NULL OR due_at > ? OR missed_at > ?)`,
    bounds.listed_after, bounds.told_at, bounds.counted_after, bounds.told_at))?.n ?? 0),
    get: (runId) => {
      const row = this.db.get("SELECT * FROM feed_missed_pulls WHERE run_id = ?", runId) as Row | undefined;
      return row ? missedPull(row) : null;
    },
    decide: (runId, decision, at) => {
      const result = this.db.run("UPDATE feed_missed_pulls SET decision = ?, decided_at = ? WHERE run_id = ? AND decision IS NULL", decision, at, runId);
      if (result.changes && this.db.changed) this.db.changed("source", this.missed.get(runId)!.source_id, ["overview"]);
    },
  };

  constructor(private readonly db: FeedSql) {}

  private list(projectId: string): SourceRecord[] {
    return (this.db.all("SELECT * FROM feed_sources ORDER BY updated_at DESC, name COLLATE NOCASE, source_id") as Row[]).map(row => mapSource(row, projectId)).filter((source) => sourceDeletedAt(source) === null);
  }

  private get(projectId: string, sourceId: string): SourceRecord {
    const row = this.db.get("SELECT * FROM feed_sources WHERE source_id = ?", sourceId) as Row | undefined;
    if (!row) throw sourceErrors.not_found("找不到这个来源");
    return mapSource(row, projectId);
  }

  private find(
    projectId: string,
    syncKind: SourceSyncKind,
    definitionId: string | null,
    configFingerprint?: string,
  ): SourceRecord | null {
    const rows = this.db.all("SELECT * FROM feed_sources WHERE sync_kind = ?", syncKind) as Row[];
    return rows.map(row => mapSource(row, projectId)).filter((source) => sourceDeletedAt(source) === null).find((source) => {
      if (definitionId !== null && source.definition_id !== definitionId) return false;
      return configFingerprint == null || source.config.config_fingerprint === configFingerprint;
    }) ?? null;
  }

  private save(
    source: SourceRecord,
    forcedEventType?: SourceEvent["type"],
  ): SourceRecord {
    assertSchedule(source.schedule);
    return this.db.transaction(() => {
      const current = this.db.get("SELECT * FROM feed_sources WHERE source_id = ?", source.source_id) as Row | undefined;
      const previous = current && mapSource(current, source.project_id);
      if (previous) assertStatusTransition(previous.status, source.status);
      this.db.run(`
      INSERT INTO feed_sources (
        source_id, kind, definition_id, sync_kind, name, description,
        status, enabled, item_count, origin, config_json, schedule_json,
        credential_ref, account_label, last_sync_at, last_outcome,
        last_error_code, imported_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id) DO UPDATE SET
        kind = excluded.kind,
        definition_id = excluded.definition_id,
        sync_kind = excluded.sync_kind,
        name = excluded.name,
        description = excluded.description,
        status = excluded.status,
        enabled = excluded.enabled,
        origin = excluded.origin,
        config_json = excluded.config_json,
        schedule_json = excluded.schedule_json,
        credential_ref = excluded.credential_ref,
        account_label = excluded.account_label,
        last_sync_at = excluded.last_sync_at,
        last_outcome = excluded.last_outcome,
        last_error_code = excluded.last_error_code,
        updated_at = excluded.updated_at
      `, source.source_id, source.kind, source.definition_id, source.sync_kind, source.name, source.description, source.status, source.enabled ? 1 : 0, "molis_work", JSON.stringify(source.config), JSON.stringify(source.schedule), source.connection_ref, source.account_label, source.last_sync_at, source.last_outcome, source.last_error_code, source.imported_at, source.updated_at);
      const eventType = forcedEventType
        ?? (current == null
          ? "source.created"
          : previous!.status !== source.status
            ? "source.status_changed"
            : "source.updated");
      this.appendEvent(source, eventType);
      const saved = this.get(source.project_id, source.source_id);
      if (this.db.changed && !isDeepStrictEqual(previous, saved)) this.db.changed("source", source.source_id, sourceTopics(previous, saved));
      return saved;
    });
  }

  private setEnabled(projectId: string, sourceId: string, enabled: boolean, at?: string): SourceRecord {
    const source = this.get(projectId, sourceId);
    if (sourceDeletedAt(source)) throw sourceErrors.not_found("找不到这个来源");
    return this.save({
      ...source,
      enabled,
      status: enabled ? "active" : "paused",
      updated_at: at ?? new Date().toISOString(),
    });
  }

  private retire(
    projectId: string,
    sourceId: string,
    historyDecision: SourceHistoryDecision,
    at?: string,
  ): SourceRecord {
    if (historyDecision !== "retain_history" && historyDecision !== "delete_local_history") {
      throw sourceErrors.invalid_transition("删除来源前必须选择如何处理本地历史");
    }
    const source = this.get(projectId, sourceId);
    const retiredAt = at ?? new Date().toISOString();
    return this.save({
      ...source,
      status: "disconnected",
      enabled: false,
      config: {
        ...source.config,
        _molis_work_lifecycle: { deleted_at: retiredAt, history_decision: historyDecision },
      },
      schedule: { mode: "manual" },
      connection_ref: null,
      last_error_code: null,
      updated_at: retiredAt,
    }, "source.retired");
  }

  private listEvents(projectId: string, sourceId?: string): SourceEvent[] {
    const rows = sourceId == null
      ? this.db.all("SELECT * FROM source_events ORDER BY at, event_id")
      : this.db.all("SELECT * FROM source_events WHERE source_id = ? ORDER BY at, event_id", sourceId);
    return (rows as Row[]).map((row) => ({
      event_id: asText(row.event_id),
      project_id: projectId,
      source_id: asText(row.source_id),
      type: asText(row.type) as SourceEvent["type"],
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
      at: asText(row.at),
    }));
  }

  private appendEvent(source: SourceRecord, type: SourceEvent["type"]): void {
    this.db.run(`
      INSERT INTO source_events (event_id, source_id, type, payload_json, at)
      VALUES (?, ?, ?, ?, ?)
    `, `source-event-${randomUUID()}`, source.source_id, type, JSON.stringify({ status: source.status, enabled: source.enabled }), source.updated_at);
  }
}

export { sourceDeletedAt } from "../contract/sources.js";
export {sourceContentReplicationDefinition} from './sources-replication.js';

function mapSource(row: Row, projectId: string): SourceRecord {
  const schedule = parseJson<SourceSchedule>(row.schedule_json, { mode: "manual" });
  assertSchedule(schedule);
  return {
    project_id: projectId,
    source_id: asText(row.source_id),
    kind: asText(row.kind),
    definition_id: optionalText(row.definition_id),
    sync_kind: (asText(row.sync_kind) || "manual") as SourceSyncKind,
    name: asText(row.name),
    description: asText(row.description),
    status: asText(row.status) as SourceStatus,
    enabled: Number(row.enabled ?? 0) === 1,
    origin: "molis_work",
    config: parseJson<Record<string, unknown>>(row.config_json, {}),
    schedule,
    connection_ref: optionalText(row.credential_ref),
    account_label: optionalText(row.account_label),
    last_sync_at: optionalText(row.last_sync_at),
    last_outcome: optionalText(row.last_outcome),
    last_error_code: optionalText(row.last_error_code),
    imported_at: asText(row.imported_at),
    updated_at: asText(row.updated_at),
  };
}

function assertSchedule(schedule: SourceSchedule): void {
  if (schedule.mode === "manual") return;
  if (
    schedule.mode !== "interval"
    || typeof schedule.enabled !== "boolean"
    || !Number.isInteger(schedule.interval_minutes)
    || schedule.interval_minutes < 5
    || schedule.interval_minutes > 10_080
    || (schedule.next_pull_at !== null && !Number.isFinite(Date.parse(schedule.next_pull_at)))
  ) {
    throw sourceErrors.invalid_schedule("来源计划不合法");
  }
}

function assertStatusTransition(current: SourceStatus, next: SourceStatus): void {
  if (current === next) return;
  const allowed: Record<SourceStatus, readonly SourceStatus[]> = {
    active: ["paused", "error", "disconnected"],
    paused: ["active", "error", "disconnected"],
    error: ["active", "paused", "disconnected"],
    disconnected: ["active", "paused", "error"],
  };
  if (!allowed[current]?.includes(next)) {
    throw sourceErrors.invalid_transition(`来源不能从 ${current} 变成 ${next}`);
  }
}

function asText(value: unknown): string {
  return value == null ? "" : String(value);
}

function optionalText(value: unknown): string | null {
  const valueText = asText(value);
  return valueText || null;
}

function missedPull(row: Row): MissedPullRecord {
  const decision = row.decision === "run_now" || row.decision === "skip" ? row.decision : null;
  return { run_id: String(row.run_id), source_id: String(row.source_id), title: String(row.title), due_at: String(row.due_at), missed_at: String(row.missed_at), decision };
}
