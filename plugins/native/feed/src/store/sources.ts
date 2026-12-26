import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectReplicaDefinition, ProjectReplicaRow, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import {
  SOURCE_CONTENT_REPLICA_ID,
  sourceDeletedAt,
  type SourceEvent,
  type SourceHistoryDecision,
  type SourceRecord,
  type SourceSchedule,
  type SourceStatus,
  type SourcesApi,
  type SourceSyncKind,
} from "../contract/sources.js";
import { sourceBecame, sourceTopics } from "../application-support.js";
import { asText, optionalText, type Row } from "./items-model.js";
import type { FeedSql } from "./sql.js";

export { sourceDeletedAt } from "../contract/sources.js";

export const sourceErrors = defineErrorCodes("sources", {
  not_found: "invalid",
  invalid_schedule: "invalid",
  invalid_transition: "invalid",
});
const replicaErrors = defineErrorCodes("feed", { source_replica_invalid: "invalid" });

const FEED_SOURCES_COLUMNS = `
      source_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      definition_id TEXT,
      sync_kind TEXT NOT NULL DEFAULT 'manual' CHECK (sync_kind IN ('public_source', 'github', 'gmail', 'connector', 'manual')),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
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

/** Source desired state in the `feed_sources` table. Cursor reads and writes belong to Listener Host. */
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

export class SourcesModule implements SourcesApi {
  readonly query = {
    list: (projectId: string, includeDeleted = false) => this.list(projectId, includeDeleted),
    get: (projectId: string, sourceId: string) => this.get(projectId, sourceId),
  };

  readonly commands = {
    save: (source: SourceRecord) => this.save(source),
    setEnabled: (projectId: string, sourceId: string, enabled: boolean, at?: string) => this.setEnabled(projectId, sourceId, enabled, at),
    retire: (projectId: string, sourceId: string, historyDecision: SourceHistoryDecision, at?: string) => this.retire(projectId, sourceId, historyDecision, at),
  };

  readonly events = {
    list: (projectId: string, sourceId?: string) => this.listEvents(projectId, sourceId),
  };

  constructor(private readonly db: FeedSql) {}

  private list(projectId: string, includeDeleted: boolean): SourceRecord[] {
    return (this.db.all("SELECT * FROM feed_sources ORDER BY updated_at DESC, name COLLATE NOCASE, source_id") as Row[])
      .map(row => mapSource(row, projectId))
      .filter(source => includeDeleted || !sourceDeletedAt(source));
  }

  private get(projectId: string, sourceId: string): SourceRecord {
    const row = this.db.get("SELECT * FROM feed_sources WHERE source_id = ?", sourceId) as Row | undefined;
    if (!row) throw sourceErrors.not_found("Source not found", { key: "feed.error.source-not-found" });
    return mapSource(row, projectId);
  }

  private save(source: SourceRecord, forcedEventType?: SourceEvent["type"]): SourceRecord {
    assertSchedule(source.schedule);
    return this.db.transaction(() => {
      const current = this.db.get("SELECT * FROM feed_sources WHERE source_id = ?", source.source_id) as Row | undefined;
      const previous = current && mapSource(current, source.project_id);
      if (previous) assertStatusTransition(previous.status, source.status);
      this.db.run(`
        INSERT INTO feed_sources (
          source_id, kind, definition_id, sync_kind, name, description,
          status, enabled, origin, config_json, schedule_json,
          credential_ref, account_label, last_sync_at, last_outcome,
          last_error_code, imported_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      const eventType = forcedEventType ?? (current == null ? "source.created" : previous!.status !== source.status ? "source.status_changed" : "source.updated");
      this.appendEvent(source, eventType);
      const saved = this.get(source.project_id, source.source_id);
      if (this.db.changed && !isDeepStrictEqual(previous, saved)) this.db.changed("source", source.source_id, sourceTopics(previous, saved), sourceBecame(previous, saved));
      return saved;
    });
  }

  private setEnabled(projectId: string, sourceId: string, enabled: boolean, at?: string): SourceRecord {
    const source = this.get(projectId, sourceId);
    if (sourceDeletedAt(source)) throw sourceErrors.not_found("Source not found", { key: "feed.error.source-not-found" });
    return this.save({ ...source, enabled, status: enabled ? "active" : "paused", updated_at: at ?? new Date().toISOString() });
  }

  private retire(projectId: string, sourceId: string, historyDecision: SourceHistoryDecision, at?: string): SourceRecord {
    if (historyDecision !== "retain_history" && historyDecision !== "delete_local_history") {
      throw sourceErrors.invalid_transition("Source deletion needs a history decision", { key: "feed.ui.choose-what-do-local-history-either-option-stops" });
    }
    const source = this.get(projectId, sourceId);
    const retiredAt = at ?? new Date().toISOString();
    return this.save({
      ...source,
      status: "disconnected",
      enabled: false,
      config: { ...source.config, _molis_work_lifecycle: { deleted_at: retiredAt, history_decision: historyDecision } },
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
    return (rows as Row[]).map(row => ({
      event_id: asText(row.event_id),
      project_id: projectId,
      source_id: asText(row.source_id),
      type: asText(row.type) as SourceEvent["type"],
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
      at: asText(row.at),
    }));
  }

  private appendEvent(source: SourceRecord, type: SourceEvent["type"]): void {
    this.db.run("INSERT INTO source_events (event_id, source_id, type, payload_json, at) VALUES (?, ?, ?, ?, ?)",
      `source-event-${randomUUID()}`, source.source_id, type, JSON.stringify({ status: source.status, enabled: source.enabled }), source.updated_at);
  }
}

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
  if (schedule.mode !== "interval" || typeof schedule.enabled !== "boolean" || !Number.isInteger(schedule.interval_minutes)
    || schedule.interval_minutes < 1 || (schedule.next_pull_at !== null && !Number.isFinite(Date.parse(schedule.next_pull_at)))) {
    throw sourceErrors.invalid_schedule("Invalid source schedule", { key: "feed.error.source-schedule" });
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
    throw sourceErrors.invalid_transition(`Invalid source transition from ${current} to ${next}`, { key: "common.error.invalid" });
  }
}

const REPLICA_COLUMNS = "source_id kind definition_id sync_kind name description status enabled origin config_json schedule_json credential_ref account_label last_sync_at last_outcome last_error_code imported_at updated_at".split(" ");
const LOCAL_FIELDS = ["status", "enabled", "schedule_json", "credential_ref", "account_label", "last_sync_at", "last_outcome", "last_error_code"] as const;
function invalidSourceReplica(): never {
  throw replicaErrors.source_replica_invalid("Invalid replicated source, ownership or history", { key: "common.error.invalid" });
}
function replicaObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidSourceReplica();
  return value as Record<string, unknown>;
}
function lifecycle(row: ProjectReplicaRow): Record<string, string> {
  const config = replicaObject(JSON.parse(String(row.config_json))), value = config._molis_work_lifecycle;
  if (value === undefined) return {};
  const entry = replicaObject(value);
  if (Object.keys(entry).some(k => !["deleted_at", "history_decision"].includes(k)) || typeof entry.deleted_at !== "string"
    || !Number.isFinite(Date.parse(entry.deleted_at)) || !["retain_history", "delete_local_history"].includes(String(entry.history_decision))) invalidSourceReplica();
  return { deleted_at: entry.deleted_at, history_decision: String(entry.history_decision) };
}
function portableSource(row: ProjectReplicaRow): ProjectReplicaRow {
  const retired = lifecycle(row), config = Object.keys(retired).length ? { _molis_work_lifecycle: retired } : {};
  return { ...row, status: "paused", enabled: 0, config_json: JSON.stringify(config), schedule_json: '{"mode":"manual"}', credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null };
}
function restoreSource(row: ProjectReplicaRow, local: ProjectReplicaRow | undefined): ProjectReplicaRow {
  const fresh = portableSource(row);
  if (!local) return fresh;
  const retired = lifecycle(row), before = lifecycle(local), result = { ...fresh };
  if (local.kind === row.kind && local.sync_kind === row.sync_kind && local.definition_id === row.definition_id) {
    const config = replicaObject(JSON.parse(String(local.config_json)));
    delete config._molis_work_lifecycle;
    if (Object.keys(retired).length) config._molis_work_lifecycle = retired;
    for (const key of LOCAL_FIELDS) result[key] = local[key]!;
    result.config_json = JSON.stringify(config);
    if (Object.keys(retired).length) Object.assign(result, { status: fresh.status, enabled: 0, schedule_json: fresh.schedule_json, credential_ref: null, last_error_code: null });
    else if (Object.keys(before).length) Object.assign(result, { status: fresh.status, enabled: 0 });
    if ((retired.history_decision ?? before.history_decision) === "delete_local_history") Object.assign(result, { last_sync_at: null, last_outcome: null });
  }
  result.updated_at = new Date(Math.max(Date.now(), Date.parse(String(row.updated_at)), Date.parse(String(local.updated_at)) + 1)).toISOString();
  return result;
}
function validateSourcesReplica(rows: ProjectReplicaRows): void {
  const ids = new Set<string>();
  for (const r of rows.feed_sources!) {
    if (typeof r.source_id !== "string" || !r.source_id || ids.has(r.source_id) || typeof r.kind !== "string" || !r.kind || typeof r.name !== "string" || !r.name || typeof r.description !== "string"
      || !["public_source", "github", "gmail", "connector", "manual"].includes(String(r.sync_kind)) || r.origin !== "molis_work" || r.status !== "paused" || r.enabled !== 0
      || r.credential_ref !== null || r.account_label !== null || r.last_sync_at !== null || r.last_outcome !== null || r.last_error_code !== null || r.schedule_json !== '{"mode":"manual"}') invalidSourceReplica();
    ids.add(r.source_id);
    if (JSON.stringify(replicaObject(JSON.parse(String(r.config_json)))) !== portableSource(r).config_json) invalidSourceReplica();
    if (!Number.isFinite(Date.parse(String(r.imported_at))) || !Number.isFinite(Date.parse(String(r.updated_at)))) invalidSourceReplica();
  }
  for (const e of rows.source_events!) {
    if (!["source.created", "source.updated", "source.status_changed", "source.retired"].includes(String(e.type)) || !Number.isFinite(Date.parse(String(e.at)))) invalidSourceReplica();
    const body = replicaObject(JSON.parse(String(e.payload_json)));
    if (Object.keys(body).sort().join(",") !== "enabled,status" || typeof body.enabled !== "boolean" || !["active", "paused", "error", "disconnected"].includes(String(body.status))) invalidSourceReplica();
  }
}

/** Two devices touched one source: what each logged is kept, and a source described differently on each is left for the person. Removed on both the same way, it was removed when the first did. */
function mergeSourceRecord(a: ProjectReplicaRows, b: ProjectReplicaRows): ProjectReplicaRows | null {
  const left = a.feed_sources![0], right = b.feed_sources![0];
  if (!left || !right) return null;
  const goneA = lifecycle(left), goneB = lifecycle(right), gone = goneA.deleted_at && goneA.history_decision === goneB.history_decision;
  if (REPLICA_COLUMNS.some(column => column !== "updated_at" && !(gone && column === "config_json") && left[column] !== right[column])) return null;
  const latest = String(left.updated_at) >= String(right.updated_at) ? left : right;
  return { feed_sources: [gone ? { ...latest, config_json: (goneA.deleted_at! <= goneB.deleted_at! ? left : right).config_json! } : latest],
    source_events: [...new Map([...a.source_events!, ...b.source_events!].map(row => [row.event_id, row])).values()] };
}

/** Only saved business descriptions and retirement cross devices. Connection setup is this device's own fact. */
export function sourceContentReplicationDefinition(): ProjectReplicaDefinition {
  return {
    id: SOURCE_CONTENT_REPLICA_ID,
    assetKind: "project_sources",
    tables: [
      { name: "feed_sources", columns: REPLICA_COLUMNS, keys: ["source_id"], record: ["source_id"] },
      { name: "source_events", columns: ["event_id", "source_id", "type", "payload_json", "at"], keys: ["event_id"], record: ["source_id"] },
    ],
    journalTypes: [],
    receiptOperations: [],
    sequenceFields: [],
    project: (rows) => ({ ...rows, feed_sources: rows.feed_sources!.map(row => portableSource(row)) }),
    restore: (rows, local) => {
      const existing = new Map(local.feed_sources!.map(r => [r.source_id, r]));
      return { ...rows, feed_sources: rows.feed_sources!.map(row => restoreSource(row, existing.get(row.source_id))) };
    },
    validate: validateSourcesReplica,
    merge: mergeSourceRecord,
  };
}
