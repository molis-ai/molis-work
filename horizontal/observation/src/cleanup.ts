import type { DatabaseSync } from "node:sqlite";
import { homeTransaction, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import {
  OBSERVATION_RECORD_KINDS,
  OBSERVATION_RETENTION_NEEDS,
  type ObservationCleanupPreview,
  type ObservationCleanupResult,
  type ObservationCleanupScopeInput,
  type ObservationRecordKind,
} from "@molis-ai/molis-work-contracts/services/observation";
import { classifyRecordKind } from "./classification.js";
import { observationErrors } from "./errors.js";
import { collectUnreferenced } from "./evidence.js";
import { readStoredSettings, retentionDaysOf, writeStoredSettings } from "./management-state.js";
import { BLOB_STORED_BYTES_SQL, RECORD_ROW_BYTES_SQL, rowsAs } from "./queries.js";

export { BLOB_STORED_BYTES_SQL, RECORD_ROW_BYTES_SQL };

const DAY_MS = 86_400_000;

function parseIsoTimestamp(raw: string, endOfDayForDateOnly = false): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    const expanded = endOfDayForDateOnly ? `${trimmed}T23:59:59.999Z` : `${trimmed}T00:00:00.000Z`;
    const ms = Date.parse(expanded);
    if (!Number.isFinite(ms)) throw observationErrors.invalid_query("日期格式无效");
    return new Date(ms).toISOString();
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) throw observationErrors.invalid_query("时间格式无效");
  return new Date(ms).toISOString();
}

interface ResolvedCleanupScope {
  readonly scope: ObservationCleanupPreview["scope"];
  readonly resolved_since?: string;
  readonly resolved_until: string;
  readonly inclusive_until: boolean;
  readonly kinds: readonly ObservationRecordKind[];
}

function resolveCleanupScope(input: ObservationCleanupScopeInput, now: Date): ResolvedCleanupScope {
  const nowMs = now.getTime();
  let resolved_since: string | undefined;
  let resolved_until: string;
  let inclusive_until = false;

  if (input.time_range === "before_90d") {
    resolved_until = new Date(nowMs - 90 * DAY_MS).toISOString();
  } else if (input.time_range === "before_30d") {
    resolved_until = new Date(nowMs - 30 * DAY_MS).toISOString();
  } else if (input.time_range === "before_7d") {
    resolved_until = new Date(nowMs - 7 * DAY_MS).toISOString();
  } else {
    if (input.since !== undefined || input.until !== undefined) {
      if (!input.until) throw observationErrors.invalid_query("自定义时间段需要指定结束时间");
      resolved_until = parseIsoTimestamp(input.until, true);
      inclusive_until = true;
      if (input.since !== undefined) {
        resolved_since = parseIsoTimestamp(input.since, false);
        if (Date.parse(resolved_since) > Date.parse(resolved_until)) {
          throw observationErrors.invalid_query("起始时间不能晚于结束时间");
        }
      }
    } else if (input.before !== undefined) {
      resolved_until = parseIsoTimestamp(input.before, false);
    } else {
      throw observationErrors.invalid_query("自定义清理范围需要提供 before 或 until");
    }
  }

  const kinds: readonly ObservationRecordKind[] = input.kinds === undefined
    ? [...OBSERVATION_RECORD_KINDS]
    : [...new Set(input.kinds)];

  return {
    resolved_since,
    resolved_until,
    inclusive_until,
    kinds,
    scope: {
      ...input,
      ...(resolved_since ? { resolved_since } : {}),
      resolved_until,
      kinds,
    },
  };
}

/**
 * Clean-up works in SQL over a temporary pick of `seq`s (2026-12-02 audit M11-05/M11-06): records are streamed, never the whole
 * register held in memory, and the retention sweep deletes at most `CLEANUP_BATCH_ROWS` records per transaction.
 */
export const CLEANUP_BATCH_ROWS = 500;

const PICK = "temp.observation_cleanup_pick";
const DIGESTS = "temp.observation_cleanup_digests";

/** An active evaluation hold covers the record (`?` = now). The records row is `records`. */
const ACTIVE_HOLD_SQL = `EXISTS (SELECT 1 FROM evaluation_hold_records hr JOIN evaluation_holds h ON h.hold_id = hr.hold_id
  WHERE hr.seq = records.seq AND hr.record_id = records.record_id AND (h.expires_at IS NULL OR h.expires_at > ?))`;

function resetPick(db: DatabaseSync): void {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS observation_cleanup_pick (seq INTEGER PRIMARY KEY); DELETE FROM ${PICK};`);
}

/** The scope's `WHERE` over `records` and its parameters. */
function scopeWhere(resolved: ResolvedCleanupScope): { readonly sql: string; readonly params: readonly (string | number)[] } {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (resolved.resolved_since !== undefined) {
    where.push("occurred_at >= ?");
    params.push(resolved.resolved_since);
  }
  where.push(resolved.inclusive_until ? "occurred_at <= ?" : "occurred_at < ?");
  params.push(resolved.resolved_until);
  if (resolved.scope.project_id !== undefined) {
    if (resolved.scope.project_id === null) where.push("project_id IS NULL");
    else { where.push("project_id = ?"); params.push(resolved.scope.project_id); }
  }
  return { sql: where.join(" AND "), params };
}

/** Classify one streamed `records` row into its kind (a kind subset cannot be asked in SQL). */
function kindOf(row: ClassifiedRow, flowOwners?: ReadonlySet<string>): ObservationRecordKind {
  return classifyRecordKind({
    owner_kind: row.owner_kind,
    owner_id: row.owner_id,
    fact: row.fact,
    entry: row.entry,
    audience: row.audience,
    source_class: row.source_class,
    provider_id: row.provider_id,
    ...(row.operation ? { operation: row.operation } : {}),
  }, flowOwners);
}

const CLASSIFIED_COLUMNS = `seq, owner_kind, owner_id, fact, entry, audience, source_class, provider_id,
  json_extract(detail, '$.operation') AS operation, ${ACTIVE_HOLD_SQL} AS held`;

interface ClassifiedRow {
  readonly seq: number;
  readonly owner_kind: "plugin" | "service" | "shell";
  readonly owner_id: string | null;
  readonly fact: string;
  readonly entry: string;
  readonly audience: string;
  readonly source_class: string;
  readonly provider_id: string | null;
  readonly operation: string | null;
  readonly held: number;
}

/**
 * Put the records the scope matches and no active hold keeps into the pick (inside the caller's write transaction). With every kind it
 * is one statement; a kind subset is classified row by row while streaming. Stops after `limit` picked records and says whether more match.
 */
function pickMatching(
  db: DatabaseSync,
  resolved: ResolvedCleanupScope,
  nowIso: string,
  options: { readonly flowOwners?: ReadonlySet<string>; readonly limit?: number } = {},
): { readonly more: boolean } {
  resetPick(db);
  if (resolved.kinds.length === 0) return { more: false };
  const scope = scopeWhere(resolved);
  const limit = options.limit ?? Number.POSITIVE_INFINITY;

  if (resolved.kinds.length === OBSERVATION_RECORD_KINDS.length) {
    const bounded = Number.isFinite(limit);
    const picked = Number(db.prepare(`INSERT INTO ${PICK} (seq) SELECT seq FROM records WHERE ${scope.sql} AND NOT ${ACTIVE_HOLD_SQL} ORDER BY seq LIMIT ?`)
      .run(...scope.params, nowIso, bounded ? limit + 1 : -1).changes);
    if (!bounded || picked <= limit) return { more: false };
    db.prepare(`DELETE FROM ${PICK} WHERE seq = (SELECT MAX(seq) FROM ${PICK})`).run();
    return { more: true };
  }

  const kindSet = new Set<ObservationRecordKind>(resolved.kinds);
  const pick = db.prepare(`INSERT INTO ${PICK} (seq) VALUES (?)`);
  let picked = 0;
  for (const raw of db.prepare(`SELECT ${CLASSIFIED_COLUMNS} FROM records WHERE ${scope.sql} ORDER BY seq`).iterate(nowIso, ...scope.params)) {
    const row = raw as unknown as ClassifiedRow;
    if (row.held || !kindSet.has(kindOf(row, options.flowOwners))) continue;
    if (picked === limit) return { more: true };
    pick.run(row.seq);
    picked += 1;
  }
  return { more: false };
}

/**
 * The records a preview matches, as `picked(seq)` (deletable) and `held(seq)` (kept by an active hold) for a `WITH`, read only: the
 * preview neither opens a write transaction nor fills a temporary table. Every kind is one `SELECT`; a kind subset is classified while
 * streaming and only the matched `seq`s are kept, passed back as JSON.
 */
function previewMatching(db: DatabaseSync, resolved: ResolvedCleanupScope, nowIso: string, flowOwners?: ReadonlySet<string>):
  { readonly with: string; readonly params: readonly (string | number)[] } {
  const scope = scopeWhere(resolved);
  if (resolved.kinds.length === OBSERVATION_RECORD_KINDS.length) {
    return {
      with: `WITH scoped AS MATERIALIZED (SELECT seq, ${ACTIVE_HOLD_SQL} AS held FROM records WHERE ${scope.sql}),
        picked(seq) AS (SELECT seq FROM scoped WHERE NOT held), held(seq) AS (SELECT seq FROM scoped WHERE held)`,
      params: [nowIso, ...scope.params],
    };
  }
  const kindSet = new Set<ObservationRecordKind>(resolved.kinds);
  const picked: number[] = [];
  const held: number[] = [];
  if (kindSet.size > 0) {
    for (const raw of db.prepare(`SELECT ${CLASSIFIED_COLUMNS} FROM records WHERE ${scope.sql} ORDER BY seq`).iterate(nowIso, ...scope.params)) {
      const row = raw as unknown as ClassifiedRow;
      if (!kindSet.has(kindOf(row, flowOwners))) continue;
      (row.held ? held : picked).push(row.seq);
    }
  }
  return {
    with: "WITH picked(seq) AS (SELECT value FROM json_each(?)), held(seq) AS (SELECT value FROM json_each(?))",
    params: [JSON.stringify(picked), JSON.stringify(held)],
  };
}

interface PickMeasure { readonly count: number; readonly bytes: number; readonly earliest: string | null; readonly latest: string | null }

function measurePick(db: DatabaseSync): PickMeasure {
  const row = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(${RECORD_ROW_BYTES_SQL}), 0) AS bytes, MIN(occurred_at) AS earliest, MAX(occurred_at) AS latest
    FROM records WHERE seq IN (SELECT seq FROM ${PICK})`).get() as { count: number; bytes: number; earliest: string | null; latest: string | null };
  return { count: Number(row.count), bytes: Number(row.bytes), earliest: row.earliest, latest: row.latest };
}

/** Snapshots only the records in `picked` point at: they go with them. `picked` is the pick table or a preview's `WITH`. */
function unreferencedBlobsSql(picked: string): string {
  return `SELECT COUNT(*) AS count, COALESCE(SUM(${BLOB_STORED_BYTES_SQL}), 0) AS bytes FROM evidence_blobs
    WHERE digest IN (SELECT re.digest FROM record_evidence re WHERE re.seq IN (SELECT seq FROM ${picked}))
      AND NOT EXISTS (SELECT 1 FROM record_evidence other WHERE other.digest = evidence_blobs.digest AND other.seq NOT IN (SELECT seq FROM ${picked}))`;
}

function measureUnreferencedBlobs(db: DatabaseSync): { count: number; bytes: number } {
  const row = db.prepare(unreferencedBlobsSql(PICK)).get() as { count: number; bytes: number };
  return { count: Number(row.count), bytes: Number(row.bytes) };
}

/** Inside the caller's transaction when one is open, else in one of its own. */
function inTransaction<T>(db: DatabaseSync, run: () => HomeDatabaseResult<T>): T {
  return db.isTransaction ? run() as T : homeTransaction<T>(db, run, "horizontal/observation");
}

export function previewCleanup(db: DatabaseSync, input: ObservationCleanupScopeInput, now: Date, flowOwners?: ReadonlySet<string>): ObservationCleanupPreview {
  const resolved = resolveCleanupScope(input, now);
  const nowIso = now.toISOString();
  const query = previewMatching(db, resolved, nowIso, flowOwners);
  const matchingRow = db.prepare(`${query.with} SELECT COUNT(*) AS count, COALESCE(SUM(${RECORD_ROW_BYTES_SQL}), 0) AS bytes FROM records
    WHERE seq IN (SELECT seq FROM picked)`).get(...query.params) as { count: number; bytes: number };
  const matching = { count: Number(matchingRow.count), bytes: Number(matchingRow.bytes) };
  const unrefRow = db.prepare(`${query.with} ${unreferencedBlobsSql("picked")}`).get(...query.params) as { count: number; bytes: number };
  const unref = { count: Number(unrefRow.count), bytes: Number(unrefRow.bytes) };
  const heldSamples = Number((db.prepare(`${query.with} SELECT COUNT(DISTINCT h.sample_id) AS n
    FROM evaluation_holds h
    JOIN evaluation_hold_records hr ON hr.hold_id = h.hold_id
    JOIN records r ON r.seq = hr.seq AND r.record_id = hr.record_id
    WHERE (h.expires_at IS NULL OR h.expires_at > ?) AND r.seq IN (SELECT seq FROM held)`).get(...query.params, nowIso) as { n: number }).n);
  const stored = readStoredSettings(db);
  const compareCutoffMs = now.getTime() - OBSERVATION_RETENTION_NEEDS.cross_period_compare * DAY_MS;
  const comparisonAffected = matching.count > 0 && Date.parse(resolved.resolved_until) > compareCutoffMs;

  return {
    scope: resolved.scope,
    matching_records: matching.count,
    estimated_freed_bytes: matching.bytes + unref.bytes,
    unreferenced_snapshots: unref.count,
    preserved: {
      business_objects: true,
      pages_versions: true,
      saved_briefs: true,
      evaluation_samples_count: heldSamples,
    },
    impacts: [
      { impact: "timeline_expired_gap", affected: matching.count > 0 },
      { impact: "comparison_basis_lost", affected: comparisonAffected },
      { impact: "evaluation_samples_kept", affected: stored.uses.evaluation || heldSamples > 0 },
    ],
  };
}

interface CleanupOptions {
  readonly project_id: string;
  /** The stretch the gap covers, from what was picked. */
  readonly stretch: (picked: PickMeasure) => { readonly started_at: string; readonly ended_at: string };
  readonly reason: "manual_cleanup" | "retention_expired" | "disk_cap";
  readonly entry: "workbench" | "host";
  readonly cleaned_at: string;
}

/** Delete what the pick holds, collect snapshots nothing points at any more, and record the `expired` stretch. Runs in a transaction. */
function deletePicked(db: DatabaseSync, options: CleanupOptions): ObservationCleanupResult {
  const picked = measurePick(db);
  if (picked.count === 0) {
    return { deleted_records: 0, deleted_snapshots: 0, freed_bytes: 0, gap_recorded: false, cleaned_at: options.cleaned_at };
  }
  // Only snapshots the picked records point at can be left unreferenced, so a batch counts and collects those through the digest
  // index and never scans the whole snapshot store (strays from elsewhere are collected by the disk cap).
  const unref = measureUnreferencedBlobs(db);
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS observation_cleanup_digests (digest TEXT PRIMARY KEY); DELETE FROM ${DIGESTS};`);
  db.prepare(`INSERT OR IGNORE INTO ${DIGESTS} (digest) SELECT re.digest FROM record_evidence re JOIN ${PICK} p ON p.seq = re.seq`).run();
  db.prepare(`DELETE FROM record_evidence WHERE seq IN (SELECT seq FROM ${PICK})`).run();
  db.prepare(`DELETE FROM records WHERE seq IN (SELECT seq FROM ${PICK})`).run();
  db.prepare(`DELETE FROM evidence_blobs WHERE digest IN (SELECT digest FROM ${DIGESTS})
    AND NOT EXISTS (SELECT 1 FROM record_evidence WHERE record_evidence.digest = evidence_blobs.digest)`).run();
  db.prepare(`DELETE FROM ${DIGESTS}`).run();
  const deleted_snapshots = unref.count;
  const freed_bytes = picked.bytes + unref.bytes;
  const stretch = options.stretch(picked);

  db.prepare(
    "INSERT INTO coverage_gaps (owner, fact, entry, project_id, state, started_at, ended_at, count, reason) VALUES ('observation', '*', ?, ?, 'expired', ?, ?, ?, ?)",
  ).run(options.entry, options.project_id, stretch.started_at, stretch.ended_at, picked.count, options.reason);

  const currentSettings = readStoredSettings(db);
  writeStoredSettings(db, {
    ...currentSettings,
    last_cleanup: { at: options.cleaned_at, deleted_records: picked.count, freed_bytes },
  });
  db.prepare(`DELETE FROM ${PICK}`).run();
  return { deleted_records: picked.count, deleted_snapshots, freed_bytes, gap_recorded: true, cleaned_at: options.cleaned_at };
}

export function applyCleanup(db: DatabaseSync, input: ObservationCleanupScopeInput, now: Date, flowOwners?: ReadonlySet<string>): ObservationCleanupResult {
  const resolved = resolveCleanupScope(input, now);
  const cleaned_at = now.toISOString();
  return inTransaction(db, () => {
    pickMatching(db, resolved, cleaned_at, flowOwners ? { flowOwners } : {});
    return deletePicked(db, {
      project_id: input.project_id ?? "",
      stretch: picked => ({
        started_at: resolved.resolved_since ?? (picked.earliest !== null && picked.earliest < resolved.resolved_until ? picked.earliest : resolved.resolved_until),
        ended_at: resolved.resolved_until,
      }),
      reason: "manual_cleanup",
      entry: "workbench",
      cleaned_at,
    });
  });
}

/** One retention sweep: what it removed, and whether expired records are left for a later batch. */
export interface RetentionSweep {
  readonly result: ObservationCleanupResult;
  readonly more: boolean;
}

/**
 * Automatic retention sweep (OCL-12): when `retention_mode` is a day period (`365`, `180`, `90`, `30`), remove expired records
 * not protected by active evaluation holds, collect unreferenced snapshots, and record an `expired` stretch (`retention_expired`)
 * for each batch. A batch is at most `CLEANUP_BATCH_ROWS` records in one transaction of its own (the caller's when one is open); `batches`
 * bounds how many run now, and `more` says expired records are left. Never runs for `keep` or `manual`.
 */
export function sweepExpiredRecords(db: DatabaseSync, now: Date, options: { readonly batches?: number } = {}): RetentionSweep | null {
  const stored = readStoredSettings(db);
  const days = retentionDaysOf(stored.retention_mode);
  if (days === null) return null;
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString();
  const resolved: ResolvedCleanupScope = {
    resolved_until: cutoff,
    inclusive_until: false,
    kinds: [...OBSERVATION_RECORD_KINDS],
    scope: { time_range: "custom", before: cutoff, resolved_until: cutoff, kinds: [...OBSERVATION_RECORD_KINDS] },
  };
  const batches = options.batches ?? Number.POSITIVE_INFINITY;
  let total: ObservationCleanupResult | null = null;
  let more = false;
  for (let batch = 0; batch < batches; batch += 1) {
    const step = inTransaction(db, () => {
      const picked = pickMatching(db, resolved, nowIso, { limit: CLEANUP_BATCH_ROWS });
      const result = deletePicked(db, {
        project_id: "",
        stretch: measure => ({ started_at: measure.earliest ?? cutoff, ended_at: cutoff }),
        reason: "retention_expired",
        entry: "host",
        cleaned_at: nowIso,
      });
      return { result, more: picked.more };
    });
    if (step.result.deleted_records > 0) {
      total = total === null ? step.result : {
        deleted_records: total.deleted_records + step.result.deleted_records,
        deleted_snapshots: total.deleted_snapshots + step.result.deleted_snapshots,
        freed_bytes: total.freed_bytes + step.result.freed_bytes,
        gap_recorded: true,
        cleaned_at: nowIso,
      };
    }
    more = step.more;
    if (!more) break;
  }
  return total === null ? null : { result: total, more };
}

/** Measure total stored bytes across `records` and `evidence_blobs` using the same byte formulas as `space.ts`. */
export function measureStoredBytes(db: DatabaseSync): number {
  const rec = db.prepare(`SELECT COALESCE(SUM(${RECORD_ROW_BYTES_SQL}), 0) AS bytes FROM records`).get() as { bytes: number };
  const blob = db.prepare(`SELECT COALESCE(SUM(${BLOB_STORED_BYTES_SQL}), 0) AS bytes FROM evidence_blobs`).get() as { bytes: number };
  return Number(rec.bytes) + Number(blob.bytes);
}

/**
 * Total observation store disk rolling cap (`L5-15`, Decision 87 `A4-1`): when stored `records` + `evidence_blobs` bytes
 * exceed `maxDiskBytes` (`64 MiB` by default), reclaim any unreferenced snapshots first and then roll off the oldest
 * non-held records (`ORDER BY occurred_at ASC, seq ASC`) in one transaction until stored bytes fit within `maxDiskBytes`
 * (or only active evaluation-held records remain), recording an `expired` coverage gap (`disk_cap`). Records are streamed
 * oldest first and only the snapshots they touch are counted, so nothing reads the whole register into memory.
 */
export function enforceDiskCap(
  db: DatabaseSync,
  maxDiskBytes: number,
  now: Date,
): { readonly result: ObservationCleanupResult | null; readonly stored_bytes: number } {
  let totalBytes = measureStoredBytes(db);
  if (!(maxDiskBytes > 0) || totalBytes <= maxDiskBytes) return { result: null, stored_bytes: totalBytes };

  collectUnreferenced(db);
  totalBytes = measureStoredBytes(db);
  if (totalBytes <= maxDiskBytes) return { result: null, stored_bytes: totalBytes };

  const nowIso = now.toISOString();
  const result = inTransaction(db, () => {
    resetPick(db);
    const pick = db.prepare(`INSERT INTO ${PICK} (seq) VALUES (?)`);
    const links = db.prepare("SELECT digest FROM record_evidence WHERE seq = ?");
    const references = db.prepare("SELECT COUNT(*) AS n FROM record_evidence WHERE digest = ?");
    const blobSize = db.prepare(`SELECT ${BLOB_STORED_BYTES_SQL} AS bytes FROM evidence_blobs WHERE digest = ?`);
    /** References left on the snapshots the picked records touch, and their size. */
    const touched = new Map<string, { refs: number; bytes: number }>();
    let remainingBytes = totalBytes;
    for (const raw of db.prepare(`SELECT seq, ${RECORD_ROW_BYTES_SQL} AS row_bytes FROM records WHERE NOT ${ACTIVE_HOLD_SQL} ORDER BY occurred_at ASC, seq ASC`).iterate(nowIso)) {
      if (remainingBytes <= maxDiskBytes) break;
      const row = raw as unknown as { seq: number; row_bytes: number };
      pick.run(row.seq);
      remainingBytes -= Number(row.row_bytes);
      for (const { digest } of rowsAs<{ digest: string }>(links.all(row.seq))) {
        let blob = touched.get(digest);
        if (!blob) {
          blob = {
            refs: Number((references.get(digest) as { n: number }).n),
            bytes: Number((blobSize.get(digest) as { bytes: number } | undefined)?.bytes ?? 0),
          };
          touched.set(digest, blob);
        }
        blob.refs -= 1;
        if (blob.refs === 0) remainingBytes -= blob.bytes;
      }
    }
    return deletePicked(db, {
      project_id: "",
      stretch: picked => ({ started_at: picked.earliest ?? nowIso, ended_at: picked.latest ?? nowIso }),
      reason: "disk_cap",
      entry: "host",
      cleaned_at: nowIso,
    });
  });
  if (!result.gap_recorded) return { result: null, stored_bytes: totalBytes };
  return { result, stored_bytes: measureStoredBytes(db) };
}
