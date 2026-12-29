import type { DatabaseSync } from "node:sqlite";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { sqlPlaceholders } from "@molis-ai/molis-work-storage";
import {
  type ObservationCoverageEntryView,
  type ObservationCoverageGapView,
  type ObservationCoverageGetInput,
  type ObservationCoverageGetOutput,
  type ObservationEvidence,
  type ObservationEvidenceGetInput,
  type ObservationEvidenceGetOutput,
  type ObservationEvidenceItemView,
  type ObservationEvidenceListInput,
  type ObservationEvidenceListOutput,
  type ObservationQueriedRecord,
  type ObservationQueryInput,
  type ObservationQueryOutput,
  type ObservationRecord,
  type ObservationSubject,
  type ObservationSubjectResolution,
  type ObservationSubjectResolutionStatus,
  type ObservationUse,
} from "@molis-ai/molis-work-contracts/services/observation";
import {
  assertEvidenceOwner,
  assertProjectReadable,
  assertReachCurrent,
  authorizeObservationScope,
  authorizeObservationUse,
  authorizeRecordProject,
  coverageOwner,
  coverageScopeFilter,
  expiryScopeFilter,
  isPersonCaller,
  recordsScopeFilter,
  resolveLiveReadableProjects,
} from "./access.js";
import { OBSERVATION_COVERAGE_PLAN, type CoveragePlanEntry } from "./coverage-plan.js";
import { snapshotText } from "./lifecycle.js";
import { readStoredSettings, recordingStateOf } from "./management-state.js";
import {
  classifyCoverageKind,
  classifyRecordKind,
  classifyScopeGroup,
  observationErrors,
  parseTimeBounds,
  recordOf,
  resolveOption,
  rowsAs,
  type CoverageGapRow,
  type CoverageRow,
  type RecordRowRead,
} from "./queries.js";
import type { ObservationEnvironment } from "./records.js";
import type { ObservationWriter } from "./writer.js";

export const SIMULATED_SOURCE_CLASSES = ["demo", "replay", "trial", "system_check"] as const;
const LATE_ARRIVAL_LAG_MS = 5_000;

export interface ReadActionDeps {
  readonly env: ObservationEnvironment;
  readonly writer: ObservationWriter;
  readonly extraCoverage?: readonly CoveragePlanEntry[] | (() => readonly CoveragePlanEntry[]);
  readonly flowOwners?: ReadonlySet<string> | (() => ReadonlySet<string>);
}

/**
 * Resolve subjects once per call: a page of records often carries the same object more than once,
 * and each resolution asks its owner. Reusing the promise also keeps one answer per (project, kind,
 * id, version) inside the call; across calls the owner is asked again.
 */
function subjectResolver(deps: ReadActionDeps, caller: ActionCallContext) {
  const seen = new Map<string, Promise<ObservationSubjectResolutionStatus>>();
  return (projectId: string | null, subject: ObservationSubject): Promise<ObservationSubjectResolutionStatus> => {
    const key = JSON.stringify([projectId, subject.kind, subject.id, subject.version ?? null]);
    let status = seen.get(key);
    if (!status) {
      status = Promise.resolve(deps.env.resolveSubject ? deps.env.resolveSubject(projectId, subject, caller) : "unverified");
      seen.set(key, status);
    }
    return status;
  };
}

/** A `WHERE` of the records one read may see: the caller's authorized projects first, then every filter the input gives. */
interface RecordFilters { readonly where: string[]; readonly params: (string | number)[]; readonly since?: string; readonly until?: string }

/**
 * The filters `records.query` and `records.summarize` share, so a count and the rows behind it are the same records. `simulated`: whether
 * trials, replays, demonstrations and self-checks are in when the input names no source class.
 */
export function recordFilters(input: Omit<ObservationQueryInput, "kinds" | "after_seq" | "limit" | "resolve_subjects" | "newest_first">,
  projFilter: ReturnType<typeof recordsScopeFilter>, simulated: boolean): RecordFilters {
  const { since: sinceIso, until: untilIso } = parseTimeBounds(input.since, input.until);

  const baseWhere: string[] = [];
  const baseParams: (string | number)[] = [];
  if (projFilter.sql) { baseWhere.push(projFilter.sql); baseParams.push(...projFilter.params); }

  if (input.record_ids) {
    baseWhere.push("record_id IN (SELECT value FROM json_each(?))");
    baseParams.push(JSON.stringify(input.record_ids));
  }

  for (const key of ["work_ref", "call_id", "invocation_id", "runtime_session_id", "run_id", "fact", "provider_id", "owner_kind", "owner_id", "entry", "actor_id"] as const) {
    const val = input[key];
    if (val !== undefined) { baseWhere.push(`${key} = ?`); baseParams.push(val); }
  }
  if (input.tool_call_id !== undefined) {
    baseWhere.push("json_extract(detail, '$.tool_call_id') = ?");
    baseParams.push(input.tool_call_id);
  }
  if (input.outcomes && input.outcomes.length > 0) {
    baseWhere.push(`outcome IN (${sqlPlaceholders(input.outcomes.length)})`);
    baseParams.push(...input.outcomes);
  }
  if (input.source_classes && input.source_classes.length > 0) {
    baseWhere.push(`source_class IN (${sqlPlaceholders(input.source_classes.length)})`);
    baseParams.push(...input.source_classes);
  }
  if (input.use === "statistics" || (!simulated && !input.source_classes?.length)) {
    baseWhere.push(`source_class NOT IN (${sqlPlaceholders(SIMULATED_SOURCE_CLASSES.length)})`);
    baseParams.push(...SIMULATED_SOURCE_CLASSES);
  }
  if (sinceIso !== undefined) { baseWhere.push("occurred_at >= ?"); baseParams.push(sinceIso); }
  if (untilIso !== undefined) { baseWhere.push("occurred_at <= ?"); baseParams.push(untilIso); }
  if (input.replay_id !== undefined) {
    baseWhere.push("source_class = 'replay' AND json_extract(detail, '$.evaluation_replay_id') = ?");
    baseParams.push(input.replay_id);
  }
  if (input.platform_version !== undefined) {
    baseWhere.push("json_extract(conditions, '$.platform_version') = ?");
    baseParams.push(input.platform_version);
  }
  if (input.subject !== undefined) {
    const subConds = ["json_extract(s.value, '$.kind') = ?"];
    const subParams: (string | number)[] = [input.subject.kind];
    if (input.subject.id !== undefined) {
      subConds.push("json_extract(s.value, '$.id') = ?");
      subParams.push(input.subject.id);
    }
    if (input.subject.version !== undefined) {
      subConds.push("CAST(json_extract(s.value, '$.version') AS TEXT) = ?");
      subParams.push(String(input.subject.version));
    }
    baseWhere.push(`EXISTS (SELECT 1 FROM json_each(records.subjects) AS s WHERE ${subConds.join(" AND ")})`);
    baseParams.push(...subParams);
  }
  return { where: baseWhere, params: baseParams, ...(sinceIso === undefined ? {} : { since: sinceIso }), ...(untilIso === undefined ? {} : { until: untilIso }) };
}

type RetainedRecord = Pick<RecordRowRead, "record_id" | "project_id" | "subjects" | "evidence">;

// A purge can keep the action row but remove its subjects and evidence. The snapshot itself may still
// serve a different project. Check the original links again after every wait, before returning this page or opening a body.
function assertRetained(db: DatabaseSync, rows: readonly RetainedRecord[]): void {
  if (!rows.length) return;
  const live = rowsAs<RetainedRecord>(db.prepare(
    "SELECT record_id, project_id, subjects, evidence FROM records WHERE record_id IN (SELECT value FROM json_each(?))",
  ).all(JSON.stringify(rows.map(row => row.record_id))));
  const kept = new Map(live.map(row => [row.record_id, row]));
  for (const row of rows) {
    const current = kept.get(row.record_id);
    if (!current) throw observationErrors.not_found("Observation record not found", { key: "workbench.observation.error.record-missing" });
    if (row.project_id !== current.project_id || row.evidence !== current.evidence || row.subjects !== current.subjects) {
      throw observationErrors.forbidden("Work record contents were cleared during the read", { key: "common.error.conflict" });
    }
  }
}

export async function handleRecordsQuery(
  deps: ReadActionDeps,
  caller: ActionCallContext,
  input: ObservationQueryInput,
): Promise<ObservationQueryOutput> {
  // Read the settings and check the use in one borrow, wait for the scope outside it, then borrow again to read the page.
  const effectiveUse = deps.writer.withDatabaseForAction(db => authorizeObservationUse(caller, input.use, readStoredSettings(db)));
  const scope = await authorizeObservationScope(deps.env, caller, input);
  const projFilter = recordsScopeFilter(scope);

  const { where: baseWhere, params: baseParams } = recordFilters(input, projFilter, input.include_simulated === true || (input.include_simulated === undefined && effectiveUse === "lookback"));

  const limit = Math.max(input.limit ?? 100, 1), newest = input.newest_first === true;
  const kindFilter = input.kinds && input.kinds.length > 0 ? new Set(input.kinds) : undefined;
  const emptyKinds = input.kinds !== undefined && input.kinds.length === 0;

  const flowOwners = resolveOption(deps.flowOwners);
  const { collected, recording } = deps.writer.withDatabaseForAction(db => {
    const stored = readStoredSettings(db);
    authorizeObservationUse(caller, effectiveUse, stored);
    let maxSeenOccurredAt: string | null = null;
    // Going back in time, a record that happened before the one just read is in its place, not late.
    if (!newest && input.after_seq !== undefined && input.after_seq > 0) {
      const prevWhere = projFilter.sql ? `WHERE seq <= ? AND ${projFilter.sql}` : "WHERE seq <= ?";
      maxSeenOccurredAt = (db.prepare(`SELECT MAX(occurred_at) AS latest FROM records ${prevWhere}`)
        .get(input.after_seq, ...projFilter.params) as { latest: string | null } | undefined)?.latest ?? null;
    }

    const collected: Array<{ row: RecordRowRead; base: ObservationRecord; kind: ObservationQueriedRecord["kind"]; late: boolean }> = [];
    if (!emptyKinds) {
      let cursor = input.after_seq ?? (newest ? Number.MAX_SAFE_INTEGER : 0);
      const batchSize = kindFilter ? Math.max(limit * 2, 200) : limit + 1;
      while (collected.length <= limit) {
        const stepWhere = [newest ? "seq < ?" : "seq > ?", ...baseWhere];
        const rows = rowsAs<RecordRowRead>(
          db.prepare(`SELECT * FROM records WHERE ${stepWhere.join(" AND ")} ORDER BY seq ${newest ? "DESC" : "ASC"} LIMIT ?`).all(cursor, ...baseParams, batchSize),
        );
        if (rows.length === 0) break;
        for (const row of rows) {
          cursor = row.seq;
          const base = recordOf(row);
          const operation = typeof base.detail.operation === "string" ? base.detail.operation : undefined;
          const kind = classifyRecordKind({ ...row, operation }, flowOwners);
          const lagLate = Date.parse(row.received_at) - Date.parse(row.occurred_at) > LATE_ARRIVAL_LAG_MS;
          const outOfOrderLate = !newest && maxSeenOccurredAt !== null && row.occurred_at < maxSeenOccurredAt;
          if (maxSeenOccurredAt === null || row.occurred_at > maxSeenOccurredAt) maxSeenOccurredAt = row.occurred_at;
          if (kindFilter && !kindFilter.has(kind)) continue;
          collected.push({ row, base, kind, late: lagLate || outOfOrderLate });
          if (collected.length > limit) break;
        }
        if (rows.length < batchSize) break;
      }
    }
    return { collected, recording: recordingStateOf(db, stored, projFilter, expiryScopeFilter(scope)) };
  }, { flushPending: false });

  const has_more = collected.length > limit;
  const page = has_more ? collected.slice(0, limit) : collected;
  const next_seq = page.length > 0 ? page.at(-1)!.row.seq : null;

  const records: ObservationQueriedRecord[] = [];
  const resolve = subjectResolver(deps, caller);
  for (const item of page) {
    let subject_status: ObservationSubjectResolution[] | undefined;
    if (input.resolve_subjects === true) {
      subject_status = [];
      for (const subject of item.base.subjects) {
        subject_status.push({ ...subject, status: await resolve(item.row.project_id, subject) });
      }
    }
    records.push({
      ...item.base,
      ...(item.row.provider_id ? { provider_id: item.row.provider_id } : {}),
      seq: item.row.seq,
      kind: item.kind,
      late: item.late,
      ...(subject_status ? { subject_status } : {}),
    });
  }

  if (input.resolve_subjects) {
    // The page, cursor and recording window all came from this scope. A project can start
    // closing while its owner answers, before any of its records have been cleared.
    if (scope.kind !== "home_only") {
      const live = await resolveLiveReadableProjects(deps.env, effectiveUse);
      if (scope.kind === "single") assertProjectReadable(live, scope.project_id);
      else if (scope.kind === "projects_and_home") {
        for (const id of scope.project_ids) assertProjectReadable(live, id);
      } else if (live) {
        throw observationErrors.forbidden("Work record scope changed during the read", { key: "common.error.forbidden" });
      }
    }
    deps.writer.withDatabaseForAction(db => {
      authorizeObservationUse(caller, effectiveUse, readStoredSettings(db));
      assertReachCurrent(deps.env, caller, scope);
      assertRetained(db, page.map(item => item.row));
    });
  }
  return {
    records,
    next_seq,
    has_more,
    recording,
  };
}

export async function handleEvidenceGet(
  deps: ReadActionDeps,
  caller: ActionCallContext,
  input: ObservationEvidenceGetInput,
): Promise<ObservationEvidenceGetOutput> {
  const [record] = await readEvidence(deps, caller, [input.record_id], input.role, input.use);
  return record!;
}

/** The batched read of BL-evaluation-read-cost: every record passes the same checks as `evidence.get`, and one refusal refuses the call. */
export async function handleEvidenceList(
  deps: ReadActionDeps,
  caller: ActionCallContext,
  input: ObservationEvidenceListInput,
): Promise<ObservationEvidenceListOutput> {
  return { records: await readEvidence(deps, caller, [...new Set(input.record_ids)], input.role, input.use) };
}

type EvidenceRow = RetainedRecord & Pick<RecordRowRead, "owner_kind" | "owner_id" | "source_class">;

async function readEvidence(
  deps: ReadActionDeps,
  caller: ActionCallContext,
  recordIds: readonly string[],
  role: string | undefined,
  use: ObservationUse | undefined,
): Promise<ObservationEvidenceGetOutput[]> {
  // Check the use and read the records in one borrow, wait for the project checks and the owners outside it, then borrow again for the snapshots.
  const { effectiveUse, rows } = deps.writer.withDatabaseForAction(db => {
    const stored = readStoredSettings(db);
    const effectiveUse = authorizeObservationUse(caller, use, stored);
    const isPerson = isPersonCaller(caller);
    if (!isPerson && caller.project_id === null) {
      throw observationErrors.forbidden("Evidence read requires a project", { key: "common.error.forbidden" });
    }
    const found = new Map((db.prepare(`SELECT record_id, owner_kind, owner_id, project_id, source_class, subjects, evidence FROM records WHERE record_id IN (${sqlPlaceholders(recordIds.length)})`)
      .all(...recordIds) as EvidenceRow[]).map(row => [row.record_id, row]));
    const rows = recordIds.map(id => {
      const row = found.get(id);
      if (!row) throw observationErrors.not_found("Observation record not found", { key: "workbench.observation.error.record-missing" });
      return row;
    });
    assertEvidenceOwner(deps.env, caller, rows);
    return { effectiveUse, rows };
  });
  const projects = new Set(rows.map(row => row.project_id));
  for (const projectId of projects) await authorizeRecordProject(deps.env, caller, projectId, effectiveUse);
  if ((effectiveUse === "assistant" || effectiveUse === "statistics") && rows.some(row => (SIMULATED_SOURCE_CLASSES as readonly string[]).includes(row.source_class))) {
    throw observationErrors.forbidden("This use cannot access simulated evidence", {
      key: effectiveUse === "assistant" ? "workbench.observation.error.simulated-evidence" : "common.error.forbidden",
    });
  }

  const resolve = subjectResolver(deps, caller);
  const records = rows.map(row => {
    const parsed = JSON.parse(row.evidence) as readonly ObservationEvidence[];
    return { row, evidence: role !== undefined ? parsed.filter((item) => item.role === role) : parsed };
  });
  const owners = new Map<ObservationEvidence, Awaited<ReturnType<typeof resolve>>>();
  for (const { row, evidence } of records) {
    for (const item of evidence) {
      if (item.ref.kind === "owner") owners.set(item, await resolve(row.project_id, { kind: item.ref.owner, id: item.ref.id, version: item.ref.version }));
    }
  }

  // After resolving an owner or checking another project, validate the batch against one live list.
  if (owners.size || projects.size > 1) {
    const live = await resolveLiveReadableProjects(deps.env, effectiveUse);
    for (const id of projects) if (id !== null) assertProjectReadable(live, id);
  }
  return deps.writer.withDatabaseForAction((db, keys) => {
    authorizeObservationUse(caller, effectiveUse, readStoredSettings(db));
    assertEvidenceOwner(deps.env, caller, rows);
    assertRetained(db, rows);
    return records.map(({ row, evidence }) => ({
      record_id: row.record_id,
      items: evidence.map((item): ObservationEvidenceItemView => {
        if (item.ref.kind === "missing") return { role: item.role, status: "missing", reason: item.ref.reason, ref: item.ref };
        if (item.ref.kind === "owner") return { role: item.role, status: "owner_ref", ref: item.ref, owner_resolvable: owners.get(item)! };
        // `snapshot`:
        const hasBlob = db.prepare("SELECT 1 FROM evidence_blobs WHERE digest = ?").get(item.ref.digest) !== undefined;
        if (!hasBlob) return { role: item.role, status: "missing", reason: "expired", ref: item.ref };
        try {
          const text = snapshotText(db, keys, item.ref.digest);
          if (text === undefined) return { role: item.role, status: "missing", reason: "expired", ref: item.ref };
          return {
            role: item.role,
            status: "available",
            ref: item.ref,
            text,
            media_type: item.ref.media_type,
            bytes: item.ref.bytes,
            ...(item.ref.redacted ? { redacted: true as const } : {}),
          };
        } catch {
          return { role: item.role, status: "missing", reason: "not_obtained", ref: item.ref };
        }
      }),
    }));
  }, { flushPending: false });
}

function mergeCoverageEntries(
  measuredRows: readonly (CoverageRow & { updated_at: string })[],
  platformVersionFilter: string | undefined,
  currentPlatformVersion: string,
  baselineSince: string,
  defaultProjectId: string,
  extraCoverage: readonly CoveragePlanEntry[] = [],
  flowOwners?: ReadonlySet<string>,
): ObservationCoverageEntryView[] {
  const seenKeys = new Set<string>();
  const entries: ObservationCoverageEntryView[] = [];
  const toEntry = (
    owner: string,
    fact: string,
    entry: string,
    project_id: string,
    rest: Omit<ObservationCoverageEntryView, "owner" | "fact" | "entry" | "project_id" | "kind" | "scope_group">,
  ): ObservationCoverageEntryView => ({
    owner,
    fact,
    entry,
    project_id,
    kind: classifyCoverageKind(owner, fact, entry, flowOwners),
    scope_group: classifyScopeGroup(owner, entry, flowOwners),
    ...rest,
  });
  for (const row of measuredRows) {
    seenKeys.add(`${row.owner}\u0000${row.fact}\u0000${row.entry}`);
    entries.push(toEntry(row.owner, row.fact, row.entry, row.project_id, {
      state: row.state, since: row.since, since_version: row.since_version, reason: row.reason,
      truncated: row.truncated, redacted: row.redacted, by_rule: row.by_rule, updated_at: row.updated_at,
    }));
  }

  if (platformVersionFilter === undefined || platformVersionFilter === currentPlatformVersion) {
    for (const plan of [...OBSERVATION_COVERAGE_PLAN, ...extraCoverage]) {
      for (const entry of plan.entries) {
        if (seenKeys.has(`${plan.owner}\u0000${plan.fact}\u0000${entry}`)) continue;
        entries.push(toEntry(plan.owner, plan.fact, entry, defaultProjectId, {
          state: plan.state, since: baselineSince, since_version: currentPlatformVersion, reason: plan.reason ?? null,
          truncated: 0, redacted: 0, by_rule: 0, updated_at: baselineSince,
        }));
      }
    }
  }
  return entries;
}

export async function handleCoverageGet(
  deps: ReadActionDeps,
  caller: ActionCallContext,
  input: ObservationCoverageGetInput,
): Promise<ObservationCoverageGetOutput> {
  deps.writer.withDatabaseForAction(db => authorizeObservationUse(caller, input.use, readStoredSettings(db)));
  const scope = await authorizeObservationScope(deps.env, caller, input);
  const extraCoverage = resolveOption(deps.extraCoverage) ?? [];
  const flowOwners = resolveOption(deps.flowOwners);
  return deps.writer.withDatabaseForAction(db => {
    const stored = readStoredSettings(db);
    authorizeObservationUse(caller, input.use, stored);
    const covFilter = coverageScopeFilter(scope), owner = coverageOwner(scope);
    const recFilter = recordsScopeFilter(scope);
    const { since: sinceIso, until: untilIso } = parseTimeBounds(input.since, input.until);

    const covWhere: string[] = [];
    const covParams: (string | number)[] = [];
    if (covFilter.sql) { covWhere.push(covFilter.sql); covParams.push(...covFilter.params); }
    if (input.platform_version !== undefined) { covWhere.push("since_version = ?"); covParams.push(input.platform_version); }

    const measuredRows = rowsAs<CoverageRow & { updated_at: string }>(
      db.prepare(`
        SELECT owner, fact, entry, project_id, state, since, since_version, reason, truncated, redacted, by_rule, updated_at
        FROM coverage
        ${covWhere.length ? `WHERE ${covWhere.join(" AND ")}` : ""}
        ORDER BY owner, fact, entry, project_id
      `).all(...covParams),
    );

    const recording = recordingStateOf(db, stored, recFilter, expiryScopeFilter(scope));
    const nowIso = deps.env.now().toISOString();
    const baselineSince = recording.complete_since ?? recording.earliest_record_at ?? nowIso;
    const defaultProjectId = scope.kind === "single" ? scope.project_id : "";
    const entries = mergeCoverageEntries(
      measuredRows,
      input.platform_version,
      deps.env.platformVersion,
      baselineSince,
      defaultProjectId,
      extraCoverage,
      flowOwners,
    ).filter(entry => owner === undefined || entry.owner === owner);

    const gapWhere: string[] = [];
    const gapParams: (string | number)[] = [];
    if (covFilter.sql) { gapWhere.push(covFilter.sql); gapParams.push(...covFilter.params); }
    if (sinceIso !== undefined) { gapWhere.push("ended_at >= ?"); gapParams.push(sinceIso); }
    if (untilIso !== undefined) { gapWhere.push("started_at <= ?"); gapParams.push(untilIso); }

    const gapRows = rowsAs<CoverageGapRow & { gap_id: number }>(
      db.prepare(`
        SELECT gap_id, owner, fact, entry, project_id, state, started_at, ended_at, count, reason
        FROM coverage_gaps
        ${gapWhere.length ? `WHERE ${gapWhere.join(" AND ")}` : ""}
        ORDER BY gap_id DESC
      `).all(...gapParams),
    );

    const allGaps: ObservationCoverageGapView[] = gapRows.map((row) => ({
      gap_id: row.gap_id,
      owner: row.owner,
      fact: row.fact,
      entry: row.entry,
      project_id: row.project_id,
      kind: classifyCoverageKind(row.owner, row.fact, row.entry, flowOwners),
      scope_group: classifyScopeGroup(row.owner, row.entry, flowOwners),
      state: row.state,
      started_at: row.started_at,
      ended_at: row.ended_at,
      count: row.count,
      reason: row.reason,
    }));

    const scopeFilter = input.scope_filter && input.scope_filter !== "all" ? input.scope_filter : undefined;
    const filteredEntries = scopeFilter ? entries.filter((item) => item.scope_group === scopeFilter) : entries;
    const filteredGaps = scopeFilter
      ? allGaps.filter((item) => item.owner === "observation" && item.fact === "*" || item.scope_group === scopeFilter)
      : allGaps;

    const actWhere: string[] = [];
    const actParams: (string | number)[] = [];
    if (recFilter.sql) { actWhere.push(recFilter.sql); actParams.push(...recFilter.params); }
    if (sinceIso !== undefined) { actWhere.push("occurred_at >= ?"); actParams.push(sinceIso); }
    if (untilIso !== undefined) { actWhere.push("occurred_at <= ?"); actParams.push(untilIso); }
    if (input.platform_version !== undefined) {
      actWhere.push("json_extract(conditions, '$.platform_version') = ?");
      actParams.push(input.platform_version);
    }
    const totalRecords = (db.prepare(`SELECT COUNT(*) AS count FROM records ${actWhere.length ? `WHERE ${actWhere.join(" AND ")}` : ""}`)
      .get(...actParams) as { count: number } | undefined)?.count ?? 0;

    const recCountSql = recFilter.sql ? `WHERE ${recFilter.sql}` : "";
    const covVersionFilter = coverageScopeFilter(scope, true);
    const covVersionRows = rowsAs<{ v: string | null }>(
      db.prepare(`SELECT DISTINCT since_version AS v FROM coverage ${covVersionFilter.sql ? `WHERE ${covVersionFilter.sql}` : ""}`).all(...covVersionFilter.params),
    );
    const recVersionRows = rowsAs<{ v: string | null }>(
      db.prepare(`SELECT DISTINCT json_extract(conditions, '$.platform_version') AS v FROM records ${recCountSql}`).all(...recFilter.params),
    );
    const versionSet = new Set<string>();
    for (const row of [...covVersionRows, ...recVersionRows]) if (row.v) versionSet.add(row.v);
    if (versionSet.size === 0 || scope.kind !== "single") versionSet.add(deps.env.platformVersion);

    return {
      recording,
      entries: filteredEntries,
      gaps: filteredGaps,
      versions: [...versionSet].sort(),
      activity_summary: {
        has_records: totalRecords > 0,
        total_records: totalRecords,
        has_gaps: filteredGaps.length > 0,
      },
    };
  }, { flushPending: false });
}
