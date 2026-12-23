import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { parseLocalDayBoundary } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { CallPrincipal } from "@molis-ai/molis-work-contracts/platform/permissions";
import type {
  ObservationCoverageState,
  ObservationDetail,
  ObservationEntry,
  ObservationOutcome,
  ObservationRecord,
  ObservationRecordKind,
  ObservationSourceClass,
} from "@molis-ai/molis-work-contracts/services/observation";
import type { DatabaseSync } from "node:sqlite";

/** Observation error codes: write admission (§4) and read/management gates (§16). */
export const observationErrors = defineErrorCodes("observation", {
  setting_invalid: "invalid",
  setting_conflict: "conflict",
  /** The fact's prefix is not the caller's own (a plugin's `plugin_id`, the shell's `ui`). */
  fact_not_owned: "forbidden",
  /** The caller cannot report at all: only the shell and plugins report. */
  reporter_unknown: "forbidden",
  /** The caller asked to read outside its project reach, or asked for a person-only read or management surface (S-observation-records, §16.3). */
  forbidden: "forbidden",
  /** The requested observation use (`assistant`, `evaluation`, `export`, `statistics`) is turned off (OCL-11). */
  use_disabled: "forbidden",
  /** No stored record matches the requested `record_id` (within the caller's reach). */
  not_found: "not_found",
  /** Query or clean-up parameters are inconsistent (an invalid ISO date, an empty custom span, or `since` after `until`). */
  invalid_query: "invalid",
  /** The observation SQLite library could not be opened for a read or management command. */
  store_unavailable: "unavailable",
});

/** Resolve a static value or lazy getter option supplied when constructing `ObservationLayer`. */
export const resolveOption = <T>(value: T | (() => T) | undefined): T | undefined =>
  typeof value === "function" ? (value as () => T)() : value;

/** A bare date denotes the whole local civil day; explicit instants retain their own offset. */
export function parseQueryTimestamp(raw: string, endOfDayForDateOnly = false): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    const iso = parseLocalDayBoundary(trimmed, endOfDayForDateOnly);
    if (iso === null) throw observationErrors.invalid_query("Invalid observation query date", { key: "workbench.observation.error.date-invalid", args: { value: raw } });
    return iso;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) throw observationErrors.invalid_query("Invalid observation query time", { key: "workbench.observation.error.time-invalid", args: { value: raw } });
  return new Date(ms).toISOString();
}

/** Parse optional `since`/`until` bounds and reject inverted ranges with `observation.invalid_query`. */
export function parseTimeBounds(
  since: string | undefined,
  until: string | undefined,
  orderMessage = "Observation query starts after its end",
): { readonly since?: string; readonly until?: string } {
  const sinceIso = since !== undefined ? parseQueryTimestamp(since, false) : undefined;
  const untilIso = until !== undefined ? parseQueryTimestamp(until, true) : undefined;
  if (sinceIso !== undefined && untilIso !== undefined && Date.parse(sinceIso) > Date.parse(untilIso)) {
    throw observationErrors.invalid_query(orderMessage, { key: "workbench.observation.error.time-order" });
  }
  return { ...(sinceIso === undefined ? {} : { since: sinceIso }), ...(untilIso === undefined ? {} : { until: untilIso }) };
}

/** Append an exact nullable `project_id` predicate when `projectId` is specified (`null` matches Home rows). */
export function pushProjectWhere(where: string[], params: (string | number)[], projectId: string | null | undefined): void {
  if (projectId === undefined) return;
  if (projectId === null) where.push("project_id IS NULL");
  else { where.push("project_id = ?"); params.push(projectId); }
}

/**
 * Package-internal reads of the library (contract-design §1): batch 29 turns these into read actions with their own audience rules. Until
 * then only tests call them; nothing here is offered to a plugin, an Agent or a page.
 */
interface RecordFilter {
  readonly project_id?: string | null;
  readonly fact?: string;
  readonly call_id?: string;
  readonly invocation_id?: string;
  readonly run_id?: string;
  readonly provider_id?: string;
  readonly limit?: number;
}

export interface RecordRowRead {
  seq: number; record_id: string; owner_kind: "plugin" | "service" | "shell"; owner_id: string | null; fact: string; provider_id: string | null; stage: string | null;
  outcome: ObservationOutcome; actor_id: string; principal_kind: CallPrincipal["kind"] | null; audience: string; delegated_by: string | null; entry: ObservationEntry;
  project_id: string | null; install_id: string | null; occurred_at: string; received_at: string; clock_adjusted: number; call_id: string | null;
  invocation_id: string | null; parent_invocation_id: string | null; runtime_session_id: string | null; run_id: string | null; work_ref: string | null;
  source_class: ObservationSourceClass; subjects: string; conditions: string; detail: string; evidence: string; coalesced_count: number | null; coalesced_last_at: string | null;
}

/** SQLite hands back loosely typed rows; the columns read here are this package's own (`lifecycle.ts`). */
export const rowsAs = <T>(rows: readonly unknown[]): T[] => rows as T[];

export const RECORD_ROW_BYTES_SQL = `
  (64
   + LENGTH(CAST(record_id AS BLOB))
   + LENGTH(CAST(fact AS BLOB))
   + LENGTH(CAST(subjects AS BLOB))
   + LENGTH(CAST(conditions AS BLOB))
   + LENGTH(CAST(detail AS BLOB))
   + LENGTH(CAST(evidence AS BLOB)))
`;

export const BLOB_STORED_BYTES_SQL = `(32 + LENGTH(CAST(digest AS BLOB)) + LENGTH(body))`;

const optional = <K extends string, V>(key: K, value: V | null): { [P in K]?: V } => (value === null ? {} : { [key]: value }) as { [P in K]?: V };

export function recordOf(row: RecordRowRead): ObservationRecord {
  // Whose delivery a reference names is kept beside the other small values and given back where the writer said it.
  const { confirmed_by_owner: owner, confirmed_by_work_ref: work_ref, ...detail } = JSON.parse(row.detail) as ObservationDetail;
  return {
    record_id: row.record_id,
    owner: row.owner_kind === "shell" ? { kind: "shell" } : { kind: row.owner_kind, id: row.owner_id! } as ObservationRecord["owner"],
    fact: row.fact, ...optional("stage", row.stage), outcome: row.outcome,
    actor: { actor_id: row.actor_id, principal_kind: row.principal_kind, audience: row.audience, ...optional("delegated_by", row.delegated_by) },
    entry: row.entry, project_id: row.project_id, ...optional("install_id", row.install_id),
    subjects: JSON.parse(row.subjects), occurred_at: row.occurred_at, received_at: row.received_at, ...(row.clock_adjusted ? { clock_adjusted: true as const } : {}),
    work: { call_id: row.call_id, ...optional("invocation_id", row.invocation_id), ...optional("parent_invocation_id", row.parent_invocation_id),
      ...optional("runtime_session_id", row.runtime_session_id), ...optional("run_id", row.run_id), ...optional("work_ref", row.work_ref),
      ...(owner === undefined ? {} : { confirmed_by: { owner: String(owner), work_ref: String(work_ref) } }) },
    source_class: row.source_class, conditions: JSON.parse(row.conditions), detail, evidence: JSON.parse(row.evidence),
    ...(row.coalesced_count ? { coalesced: { count: row.coalesced_count, last_at: row.coalesced_last_at! } } : {}),
  };
}

/** Records in the order they were written, filtered by exact values. */
export function readRecords(db: DatabaseSync, filter: RecordFilter = {}): ObservationRecord[] {
  const where: string[] = [], values: (string | number)[] = [];
  for (const key of ["fact", "call_id", "invocation_id", "run_id", "provider_id"] as const) {
    const value = filter[key];
    if (value !== undefined) { where.push(`${key} = ?`); values.push(value); }
  }
  pushProjectWhere(where, values, filter.project_id);
  const sql = `SELECT * FROM records ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq LIMIT ?`;
  return rowsAs<RecordRowRead>(db.prepare(sql).all(...values, filter.limit ?? 1000)).map(recordOf);
}

export interface CoverageRow {
  readonly owner: string; readonly fact: string; readonly entry: string; readonly project_id: string; readonly state: ObservationCoverageState;
  readonly since: string; readonly since_version: string; readonly reason: string | null; readonly truncated: number; readonly redacted: number; readonly by_rule: number;
}
export interface CoverageGapRow {
  readonly owner: string; readonly fact: string; readonly entry: string; readonly project_id: string; readonly state: ObservationCoverageState;
  readonly started_at: string; readonly ended_at: string; readonly count: number; readonly reason: string;
}

export const readCoverage = (db: DatabaseSync): CoverageRow[] =>
  rowsAs<CoverageRow>(db.prepare("SELECT owner, fact, entry, project_id, state, since, since_version, reason, truncated, redacted, by_rule FROM coverage ORDER BY owner, fact, entry, project_id").all());

export const readCoverageGaps = (db: DatabaseSync): CoverageGapRow[] =>
  rowsAs<CoverageGapRow>(db.prepare("SELECT owner, fact, entry, project_id, state, started_at, ended_at, count, reason FROM coverage_gaps ORDER BY gap_id").all());

interface ClassificationShape {
  readonly owner_kind: "plugin" | "service" | "shell";
  readonly owner_id: string | null;
  readonly fact: string;
  readonly entry: ObservationEntry | string;
  readonly audience?: string;
  readonly source_class?: ObservationSourceClass | string;
  readonly provider_id?: string | null;
  readonly operation?: string | null;
}

// The platform services whose records are flows; a plugin's are flows when its Manifest says so (`flowOwners`, 44C: no plugin is named here).
const FLOW_SERVICES = new Set(["scheduler", "connections"]);

/**
 * Map one stored record to its user-facing record kind (`present`, `flow`, `ai`, `content`, `user`) so space breakdown,
 * query filtering, and manual clean-up agree on every row (contract-design §16.1).
 */
export function classifyRecordKind(row: ClassificationShape, flowOwners?: ReadonlySet<string>): ObservationRecordKind {
  const { owner_kind, owner_id, fact, entry, audience, source_class, provider_id, operation } = row;
  if (
    fact === "ui.candidates" || fact.startsWith("ui.candidates.")
    || owner_id === "assistant" || fact.startsWith("assistant.")
    || fact.startsWith("present.")
  ) {
    return "present";
  }
  if (
    entry === "workflow" || entry === "schedule" || entry === "background"
    || (owner_id !== null && (FLOW_SERVICES.has(owner_id) || Boolean(flowOwners?.has(owner_id))))
    || fact.startsWith("scheduler.") || fact.startsWith("connections.")
    || (owner_kind === "plugin" && fact.endsWith(".step"))
  ) {
    return "flow";
  }
  if (
    owner_id === "agent" || fact.startsWith("agent.")
    || entry === "agent" || entry === "mcp"
    || audience === "agent" || audience === "mcp"
  ) {
    return "ai";
  }
  if (
    owner_kind === "plugin"
    || source_class === "first_read" || source_class === "catch_up" || source_class === "imported"
    || (fact === "action.call" && operation === "command" && provider_id !== null && provider_id !== undefined && !provider_id.startsWith("system."))
  ) {
    return "content";
  }
  return "user";
}

/** Classify a coverage row or gap (`owner` formatted as `"shell" | "service:<id>" | "plugin:<id>" | "observation"`). */
export function classifyCoverageKind(owner: string, fact: string, entry: string, flowOwners?: ReadonlySet<string>): ObservationRecordKind {
  const owner_kind = owner === "shell" ? "shell" : owner.startsWith("plugin:") ? "plugin" : "service";
  const owner_id = owner.includes(":") ? owner.slice(owner.indexOf(":") + 1) : null;
  return classifyRecordKind({ owner_kind, owner_id, fact, entry }, flowOwners);
}

/** Group a coverage entry or gap into the UI's three filter buckets (`entry`, `plugin`, `flow`). */
export function classifyScopeGroup(owner: string, entry: string, flowOwners?: ReadonlySet<string>): "entry" | "plugin" | "flow" {
  const colon = owner.indexOf(":");
  const prefix = colon >= 0 ? owner.slice(0, colon) : owner;
  const ownerId = colon >= 0 ? owner.slice(colon + 1) : null;
  if (
    entry === "schedule" || entry === "workflow" || entry === "background"
    || (prefix === "service" && ownerId !== null && FLOW_SERVICES.has(ownerId))
    || (prefix === "plugin" && ownerId !== null && Boolean(flowOwners?.has(ownerId)))
  ) {
    return "flow";
  }
  return prefix === "plugin" ? "plugin" : "entry";
}
