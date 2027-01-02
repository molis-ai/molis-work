import type { DatabaseSync } from "node:sqlite";
import type { ActionAvailability, ActionCallContext, ActionExecutionContext, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { compareCodeUnits, type JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import {
  OBSERVATION_PROVIDER_ID,
  OBSERVATION_RECORD_KINDS,
  OBSERVATION_RETENTION_MODES,
  OBSERVATION_RETENTION_NEEDS,
  type ObservationCleanupPreview,
  type ObservationCleanupResult,
  type ObservationCleanupScopeInput,
  type ObservationHoldListInput,
  type ObservationHoldListOutput,
  type ObservationHoldPutInput,
  type ObservationHoldPutResult,
  type ObservationHoldReleaseInput,
  type ObservationHoldReleaseResult,
  type ObservationHoldView,
  type ObservationRecordKind,
  type ObservationRetentionMode,
  type ObservationSettingsUpdateInput,
  type ObservationSettingsView,
  type ObservationSpaceView,
} from "@molis-ai/molis-work-contracts/services/observation";
import {
  bindSettingsHandlers,
  defineSettingsActions,
  type SettingSnapshot,
  type SettingsOwner,
  type SettingsOwnerScope,
  type SettingsRequestIdentity,
  type SettingsTransaction,
} from "@molis-ai/molis-work-plugin-sdk";
import { homeTransaction, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { assertPersonCaller, assertProjectReadable, authorizeObservationUse, resolveLiveReadableProjects } from "./access.js";
import { applyCleanup, previewCleanup, sweepExpiredRecords } from "./cleanup.js";
import { holdsKept } from "./lifecycle.js";
import {
  DEFAULT_RETENTION_MODE,
  preferenceLayer,
  readStoredSettings,
  setWriterState,
  settingsViewOf,
  writeStoredSettings,
  type StoredObservationSettings,
} from "./management-state.js";
import {
  BLOB_STORED_BYTES_SQL,
  RECORD_ROW_BYTES_SQL,
  classifyRecordKind,
  observationErrors,
  parseQueryTimestamp,
  pushProjectWhere,
  resolveOption,
  rowsAs,
} from "./queries.js";
import type { ObservationEnvironment } from "./records.js";
import type { ObservationWriter } from "./writer.js";

const DAY_MS = 86_400_000;
const NEAR_REMINDER_RATIO = 0.85;
const DEFAULT_RETENTION_DAYS = OBSERVATION_RETENTION_NEEDS.evaluation_samples;
const WRITE_LOSS_WHERE = "state = 'lost' AND reason IN ('write_failed', 'store_unavailable', 'queue_full')";

export const RETENTION_KEY = "observation.retention";
const SPACE_KEY = "observation.space_reminder";

export const retentionActions = defineSettingsActions({
  scope: "home",
  read: {
    capability_id: "observation.preferences.read",
    title: "Read work record preferences",
    description: "Read retention periods and space alerts, including their sources and revisions.",
    permissions: [],
  },
  write: {
    capability_id: "observation.preferences.write",
    effect: "destructive",
    title: "Update work record preferences",
    description: "Update the retention period or storage alert using the revision viewed by the person.",
    permissions: [],
  },
});

const declaration: SettingsDeclaration = {
  entries: [
    {
      key: RETENTION_KEY,
      title: { key: "workbench.scene.retention" },
      summary: { key: "workbench.scene.retention-effect" },
      layers: ["personal"],
      schema: { type: "string", enum: [...OBSERVATION_RETENTION_MODES] },
      consequence: ["reach", "schedule"],
    },
    {
      key: SPACE_KEY,
      title: { key: "workbench.settings-work-records.rem-row-title" },
      summary: { key: "workbench.settings-work-records.rem-note-on" },
      layers: ["personal"],
      schema: { type: "object", required: [], properties: { bytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } } },
    },
  ],
  read: { capability_id: retentionActions.read.capability_id },
  write: { capability_id: retentionActions.write.capability_id },
};

export const observationSettingOwner = { provider_id: OBSERVATION_PROVIDER_ID, settings_entries: declaration };

interface ManagementActionDeps {
  readonly env: ObservationEnvironment;
  readonly writer: ObservationWriter;
  readonly flowOwners?: ReadonlySet<string> | (() => ReadonlySet<string>);
  readonly onSettingsChanged?: () => void;
}

interface SpaceRecordRow {
  readonly seq: number;
  readonly project_id: string | null;
  readonly owner_kind: "plugin" | "service" | "shell";
  readonly owner_id: string | null;
  readonly fact: string;
  readonly entry: string;
  readonly audience: string;
  readonly source_class: string;
  readonly provider_id: string | null;
  readonly operation: string | null;
  readonly row_bytes: number;
}

/**
 * Inspect actual space used by stored work records and sealed evidence snapshots (contract-design §16.2, OCL-12).
 * Reaching or passing `space_reminder_bytes` reports `"near"` or `"exceeded"`, never deleting records or blocking writes.
 */
function computeObservationSpace(db: DatabaseSync, flowOwners?: ReadonlySet<string>): ObservationSpaceView {
  const stored = readStoredSettings(db);
  const kindTotals = new Map<ObservationRecordKind, { bytes: number; count: number }>(
    OBSERVATION_RECORD_KINDS.map((kind) => [kind, { bytes: 0, count: 0 }]),
  );
  const projectTotals = new Map<string, { bytes: number; count: number }>();
  const seqProject = new Map<number, string>();

  const rows = rowsAs<SpaceRecordRow>(db.prepare(`
    SELECT seq, project_id, owner_kind, owner_id, fact, entry, audience, source_class, provider_id,
           json_extract(detail, '$.operation') AS operation, ${RECORD_ROW_BYTES_SQL} AS row_bytes
    FROM records
  `).all());

  for (const row of rows) {
    const bucket = kindTotals.get(classifyRecordKind(row, flowOwners))!;
    bucket.bytes += row.row_bytes;
    bucket.count += 1;
    if (row.project_id !== null) {
      seqProject.set(row.seq, row.project_id);
      const proj = projectTotals.get(row.project_id) ?? { bytes: 0, count: 0 };
      proj.bytes += row.row_bytes;
      proj.count += 1;
      projectTotals.set(row.project_id, proj);
    }
  }

  const blobs = rowsAs<{ digest: string; stored_bytes: number }>(
    db.prepare(`SELECT digest, ${BLOB_STORED_BYTES_SQL} AS stored_bytes FROM evidence_blobs`).all(),
  );
  const total_snapshots = blobs.length;
  let filesBytes = 0;

  if (blobs.length > 0) {
    const refsStmt = db.prepare("SELECT seq FROM record_evidence WHERE digest = ?");
    for (const blob of blobs) {
      filesBytes += blob.stored_bytes;
      const refs = rowsAs<{ seq: number }>(refsStmt.all(blob.digest));
      const projects = [...new Set(refs.map((ref) => seqProject.get(ref.seq)).filter((id): id is string => id !== undefined))];
      if (projects.length > 0) {
        const share = Math.floor(blob.stored_bytes / projects.length);
        let remainder = blob.stored_bytes - share * projects.length;
        for (const projectId of projects) {
          const proj = projectTotals.get(projectId) ?? { bytes: 0, count: 0 };
          proj.bytes += share + (remainder > 0 ? 1 : 0);
          if (remainder > 0) remainder -= 1;
          projectTotals.set(projectId, proj);
        }
      }
    }
  }

  const by_kind: ObservationSpaceView["by_kind"] = [
    ...OBSERVATION_RECORD_KINDS.map((kind) => ({ kind, ...kindTotals.get(kind)! })),
    { kind: "files", bytes: filesBytes, count: total_snapshots },
  ];
  const total_bytes = by_kind.reduce((sum, item) => sum + item.bytes, 0);
  const by_project = [...projectTotals.entries()]
    .map(([project_id, stat]) => ({ project_id, bytes: stat.bytes, count: stat.count }))
    .sort((a, b) => b.bytes - a.bytes || compareCodeUnits(a.project_id, b.project_id));

  const reminder_bytes = stored.space_reminder_bytes;
  const reminder_status: ObservationSpaceView["reminder_status"] = reminder_bytes === null
    ? "none"
    : total_bytes >= reminder_bytes ? "exceeded" : total_bytes >= reminder_bytes * NEAR_REMINDER_RATIO ? "near" : "ok";

  const lossAgg = db.prepare(`SELECT COALESCE(SUM(count), 0) AS lost_count, COUNT(*) AS rows FROM coverage_gaps WHERE ${WRITE_LOSS_WHERE}`)
    .get() as { lost_count: number; rows: number };
  const lastLoss = db.prepare(`SELECT reason, ended_at FROM coverage_gaps WHERE ${WRITE_LOSS_WHERE} ORDER BY gap_id DESC LIMIT 1`)
    .get() as { reason: string; ended_at: string } | undefined;

  return {
    total_bytes,
    total_records: rows.length,
    total_snapshots,
    by_kind,
    by_project,
    reminder_bytes,
    reminder_status,
    write_failure: {
      has_recent_loss: lossAgg.rows > 0,
      lost_count: Math.max(lossAgg.lost_count, lossAgg.rows),
      ...(lastLoss ? { last_reason: lastLoss.reason, last_at: lastLoss.ended_at } : {}),
    },
  };
}

interface StoredHoldRow {
  readonly hold_id: string;
  readonly owner: string;
  readonly sample_id: string;
  readonly project_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly expires_at: string | null;
  readonly note: string | null;
}

interface HoldRecordJoinRow {
  readonly record_id: string;
  readonly seq: number | null;
  readonly live_seq: number | null;
}

function normalizeExpiresAt(raw: string | null | undefined, now: Date): string | null {
  if (raw === null) return null;
  return raw === undefined ? new Date(now.getTime() + DEFAULT_RETENTION_DAYS * DAY_MS).toISOString() : parseQueryTimestamp(raw, true);
}

function measureSeqsBytes(db: DatabaseSync, seqs: readonly number[]): number {
  if (seqs.length === 0) return 0;
  const rowStmt = db.prepare(`SELECT ${RECORD_ROW_BYTES_SQL} AS row_bytes FROM records WHERE seq = ?`);
  const refStmt = db.prepare("SELECT digest FROM record_evidence WHERE seq = ?");
  const blobStmt = db.prepare(`SELECT ${BLOB_STORED_BYTES_SQL} AS stored_bytes FROM evidence_blobs WHERE digest = ?`);
  let bytes = 0;
  const digests = new Set<string>();
  for (const seq of new Set(seqs)) {
    const rec = rowStmt.get(seq) as { row_bytes: number } | undefined;
    if (rec) bytes += rec.row_bytes;
    for (const ref of rowsAs<{ digest: string }>(refStmt.all(seq))) digests.add(ref.digest);
  }
  for (const digest of digests) {
    const blob = blobStmt.get(digest) as { stored_bytes: number } | undefined;
    if (blob) bytes += blob.stored_bytes;
  }
  return bytes;
}

function computeEvaluationHoldsSummary(
  db: DatabaseSync,
  nowIso: string,
  readableProjects?: ReadonlySet<string>,
): { readonly count: number; readonly bytes: number; readonly retention_days: number } {
  if (!holdsKept(db)) return { count: 0, bytes: 0, retention_days: DEFAULT_RETENTION_DAYS };
  const rows = rowsAs<{ sample_id: string; seq: number; project_id: string | null }>(db.prepare(`
    SELECT h.sample_id AS sample_id, r.seq AS seq, r.project_id AS project_id
    FROM evaluation_holds h
    JOIN evaluation_hold_records hr ON hr.hold_id = h.hold_id
    JOIN records r ON r.seq = hr.seq AND r.record_id = hr.record_id
    WHERE (h.expires_at IS NULL OR h.expires_at > ?)
      AND (h.project_id IS NULL OR r.project_id = h.project_id)
  `).all(nowIso));

  const samples = new Set<string>();
  const seqs: number[] = [];
  for (const row of rows) {
    if (readableProjects && row.project_id !== null && !readableProjects.has(row.project_id)) continue;
    samples.add(row.sample_id);
    seqs.push(row.seq);
  }
  return { count: samples.size, bytes: measureSeqsBytes(db, seqs), retention_days: DEFAULT_RETENTION_DAYS };
}

function buildHoldView(db: DatabaseSync, row: StoredHoldRow, nowIso: string): ObservationHoldView {
  const recRows = rowsAs<HoldRecordJoinRow>(db.prepare(`
    SELECT hr.record_id AS record_id, hr.seq AS seq, r.seq AS live_seq
    FROM evaluation_hold_records hr
    LEFT JOIN records r ON r.seq = hr.seq AND r.record_id = hr.record_id
    WHERE hr.hold_id = ?
    ORDER BY hr.rowid
  `).all(row.hold_id));
  const liveSeqs = recRows.map((item) => item.live_seq).filter((seq): seq is number => typeof seq === "number");
  const missingIds = recRows.filter((item) => item.live_seq === null).map((item) => item.record_id);
  const expired = row.expires_at !== null && row.expires_at <= nowIso;
  return {
    hold_id: row.hold_id,
    owner: row.owner,
    sample_id: row.sample_id,
    project_id: row.project_id,
    record_ids: recRows.map((item) => item.record_id),
    ...(missingIds.length ? { missing_record_ids: missingIds } : {}),
    active_record_count: expired ? 0 : liveSeqs.length,
    bytes: measureSeqsBytes(db, liveSeqs),
    created_at: row.created_at,
    updated_at: row.updated_at,
    expires_at: row.expires_at,
    expired,
    ...(row.note !== null ? { note: row.note } : {}),
  };
}

function holdsInVersionSeries(db: DatabaseSync, series: NonNullable<ObservationHoldReleaseInput["version_series"]>) {
  const rows = rowsAs<Pick<StoredHoldRow, "owner" | "sample_id" | "hold_id">>(db.prepare(`
    SELECT owner, sample_id, hold_id FROM evaluation_holds
    WHERE owner = ? AND instr(sample_id, ?) = 1 AND instr(hold_id, ?) = 1
  `).all(series.owner, series.sample_id_prefix, series.hold_id_prefix));
  return rows.filter((row) => {
    const suffix = row.sample_id.slice(series.sample_id_prefix.length);
    const version = Number(suffix);
    return Number.isInteger(version) && version > 0 && String(version) === suffix && row.hold_id === series.hold_id_prefix + suffix;
  });
}

function preferenceSnapshot(db: DatabaseSync, key: string): SettingSnapshot {
  const reminder = key === SPACE_KEY;
  const layer = preferenceLayer(db, reminder ? "space-reminder" : "retention");
  const stored = readStoredSettings(db);
  const value: JsonValue = reminder ? (stored.space_reminder_bytes === null ? {} : { bytes: stored.space_reminder_bytes }) : stored.retention_mode;
  return {
    key,
    state: "ok",
    revision: String(layer.revision),
    layer_revisions: { personal: String(layer.revision) },
    layers: { provider_default: reminder ? {} : DEFAULT_RETENTION_MODE, ...(layer.explicit && { personal: value }) },
  };
}

export function retentionSettingHandlers(deps: ManagementActionDeps) {
  const owner: SettingsOwner = {
    owner_id: OBSERVATION_PROVIDER_ID,
    errors: observationErrors,
    read(_scope, keys) {
      return deps.writer.withDatabaseForAction((db) => keys.map((key) => preferenceSnapshot(db, key)), { flushPending: false });
    },
    transaction<R>(scope: SettingsOwnerScope, run: (transaction: SettingsTransaction) => R): R {
      const receiptKey = ({ key, layer, request_id }: SettingsRequestIdentity) =>
        "settings.receipt:" + JSON.stringify([scope.actor_id, key, layer, request_id]);
      let retentionChanged = false;
      const result = deps.writer.withDatabaseForAction((db) => homeTransaction(db, () => run({
        readCurrent: (key) => preferenceSnapshot(db, key),
        readReceipt(identity) {
          const row = db.prepare("SELECT value FROM writer_state WHERE key=?").get(receiptKey(identity));
          return row && JSON.parse(String(row.value));
        },
        writeChange({ key, change }) {
          if (key === SPACE_KEY) {
            const bytes = "set" in change ? (change.set as { bytes?: number }).bytes : undefined;
            writeStoredSettings(db, { ...readStoredSettings(db), space_reminder_bytes: bytes ?? null }, { "space-reminder": "set" in change });
            return;
          }
          const value = "set" in change ? change.set : DEFAULT_RETENTION_MODE;
          if (!OBSERVATION_RETENTION_MODES.includes(value as ObservationRetentionMode)) {
            throw observationErrors.setting_invalid("Invalid retention period", { key: "workbench.observation.error.retention-invalid" });
          }
          writeStoredSettings(db, { ...readStoredSettings(db), retention_mode: value as ObservationRetentionMode }, { retention: "set" in change });
          retentionChanged = true;
        },
        saveReceipt(identity, receipt) {
          setWriterState(db, receiptKey(identity), JSON.stringify(receipt));
        },
      }) as HomeDatabaseResult<R>, "horizontal/observation") as HomeDatabaseResult<R>);
      if (retentionChanged) {
        const swept = deps.writer.withDatabaseForAction((db) => sweepExpiredRecords(db, deps.env.now(), { batches: 1 }), { flushPending: false });
        if ((swept?.result.deleted_records ?? 0) > 0) deps.writer.clearFolds();
        if (swept?.more) deps.writer.continueRetentionSweep();
      }
      deps.onSettingsChanged?.();
      return result;
    },
  };
  const bound = bindSettingsHandlers(retentionActions, declaration, owner);
  const refusal = observationErrors.forbidden("Observation management requires the direct user", { key: "workbench.observation.error.manage-person-only" });
  const denied = { available: false, code: refusal.code, kind: refusal.kind, reason: refusal.message, text_key: refusal.text_key } as const;
  const availability = (caller: ActionCallContext): ActionAvailability => {
    try { assertPersonCaller(caller); return { available: true }; } catch { return denied; }
  };
  const forPerson = (binding: ActionHandlerBinding): ActionHandlerBinding => ({
    ...binding,
    availability,
    handle(caller, input) {
      assertPersonCaller(caller);
      return binding.handle(caller, input);
    },
  });
  return { read: forPerson(bound.read), write: forPerson(bound.write) };
}

export async function handleSettingsGet(deps: ManagementActionDeps, caller: ActionCallContext): Promise<ObservationSettingsView> {
  assertPersonCaller(caller);
  const readable = await resolveLiveReadableProjects(deps.env);
  const nowIso = deps.env.now().toISOString();
  return deps.writer.withDatabaseForAction((db) => settingsViewOf(db, readStoredSettings(db), readable, computeEvaluationHoldsSummary(db, nowIso, readable)));
}

export async function handleSettingsSet(
  deps: ManagementActionDeps,
  caller: ActionExecutionContext,
  input: ObservationSettingsUpdateInput,
): Promise<ObservationSettingsView> {
  assertPersonCaller(caller);
  const readable = await resolveLiveReadableProjects(deps.env);
  await caller.beforeEffect();
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  // Flush queued records BEFORE applying a pause so everything that occurred prior to pausing is preserved.
  return deps.writer.withDatabaseForAction((db) => {
    const nowIso = deps.env.now().toISOString();
    const previous = readStoredSettings(db);
    const nextPaused = input.paused !== undefined ? input.paused : previous.paused;
    const nextPausedAt = nextPaused ? (previous.paused ? previous.paused_at ?? nowIso : nowIso) : undefined;
    const next: StoredObservationSettings = {
      paused: nextPaused,
      ...(nextPausedAt ? { paused_at: nextPausedAt } : {}),
      uses: {
        assistant: input.uses?.assistant !== undefined ? input.uses.assistant : previous.uses.assistant,
        evaluation: input.uses?.evaluation !== undefined ? input.uses.evaluation : previous.uses.evaluation,
        export: input.uses?.export !== undefined ? input.uses.export : previous.uses.export,
        statistics: input.uses?.statistics !== undefined ? input.uses.statistics : previous.uses.statistics,
      },
      retention_mode: previous.retention_mode,
      space_reminder_bytes: previous.space_reminder_bytes,
      ...(previous.last_cleanup ? { last_cleanup: previous.last_cleanup } : {}),
    };
    homeTransaction(db, () => {
      writeStoredSettings(db, next);
      if (previous.paused && !nextPaused) {
        db.prepare(
          "INSERT INTO coverage_gaps (owner, fact, entry, project_id, state, started_at, ended_at, count, reason) VALUES ('observation', '*', 'workbench', '', 'by_rule', ?, ?, 0, 'recording_paused')",
        ).run(previous.paused_at ?? nowIso, nowIso);
      }
    }, "horizontal/observation");
    deps.writer.setPaused(nextPaused);
    deps.onSettingsChanged?.();
    return settingsViewOf(db, readStoredSettings(db), readable, computeEvaluationHoldsSummary(db, nowIso, readable));
  });
}

export function handleSpaceGet(deps: ManagementActionDeps, caller: ActionCallContext): ObservationSpaceView {
  assertPersonCaller(caller);
  return deps.writer.withDatabaseForAction((db) => computeObservationSpace(db, resolveOption(deps.flowOwners)));
}

export async function handleCleanupPreview(
  deps: ManagementActionDeps,
  caller: ActionCallContext,
  input: ObservationCleanupScopeInput,
): Promise<ObservationCleanupPreview> {
  assertPersonCaller(caller);
  if (typeof input.project_id === "string") assertProjectReadable(await resolveLiveReadableProjects(deps.env), input.project_id);
  const flowOwners = resolveOption(deps.flowOwners);
  return deps.writer.withDatabaseForAction((db) => previewCleanup(db, input, deps.env.now(), flowOwners));
}

export async function handleCleanupApply(
  deps: ManagementActionDeps,
  caller: ActionExecutionContext,
  input: ObservationCleanupScopeInput,
): Promise<ObservationCleanupResult> {
  assertPersonCaller(caller);
  if (typeof input.project_id === "string") assertProjectReadable(await resolveLiveReadableProjects(deps.env), input.project_id);
  await caller.beforeEffect?.();
  // A project can close while the host revalidates this destructive operation.
  if (typeof input.project_id === "string") assertProjectReadable(await resolveLiveReadableProjects(deps.env), input.project_id);
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  const flowOwners = resolveOption(deps.flowOwners);
  const result = deps.writer.withDatabaseForAction((db) => applyCleanup(db, input, deps.env.now(), flowOwners));
  if (result.deleted_records > 0) {
    deps.writer.clearFolds();
    deps.onSettingsChanged?.();
  }
  return result;
}

export async function handleHoldsPut(
  deps: ManagementActionDeps,
  caller: ActionExecutionContext,
  input: ObservationHoldPutInput,
): Promise<ObservationHoldPutResult> {
  assertPersonCaller(caller);
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  const initial = await resolveLiveReadableProjects(deps.env);
  if (typeof input.project_id === "string") assertProjectReadable(initial, input.project_id);
  await caller.beforeEffect?.();
  // A hold can span projects even when the caller did not name one.
  const readable = await resolveLiveReadableProjects(deps.env);
  if (typeof input.project_id === "string") assertProjectReadable(readable, input.project_id);
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();

  deps.writer.openHolds();
  const result = deps.writer.withDatabaseForAction((db) => {
    const now = deps.env.now();
    const nowIso = now.toISOString();
    const expiresAt = normalizeExpiresAt(input.expires_at, now);
    const owner = (input.owner ?? "system.evaluation").trim();
    const recordIds = [...new Set(input.record_ids)];
    const held_record_ids: string[] = [];
    const missing_record_ids: string[] = [];
    const resolvedRecords: { readonly record_id: string; readonly seq: number | null }[] = [];
    const seenProjects = new Set<string | null>();

    homeTransaction(db, () => {
      authorizeObservationUse(caller, "evaluation", readStoredSettings(db));
      const findRecord = db.prepare("SELECT seq, project_id FROM records WHERE record_id = ?");
      for (const recordId of recordIds) {
        const found = findRecord.get(recordId) as { seq: number; project_id: string | null } | undefined;
        if (!found) {
          missing_record_ids.push(recordId);
          resolvedRecords.push({ record_id: recordId, seq: null });
          continue;
        }
        if (found.project_id !== null) assertProjectReadable(readable, found.project_id, "Held record project deleted or closing");
        if (input.project_id !== undefined && found.project_id !== input.project_id) {
          throw observationErrors.forbidden("Record outside hold scope", { key: "workbench.observation.error.outside-scope" });
        }
        seenProjects.add(found.project_id);
        held_record_ids.push(recordId);
        resolvedRecords.push({ record_id: recordId, seq: found.seq });
      }
      const existing = db.prepare("SELECT created_at, owner, sample_id, project_id FROM evaluation_holds WHERE hold_id = ?")
        .get(input.hold_id) as Pick<StoredHoldRow, "created_at" | "owner" | "sample_id" | "project_id"> | undefined;
      if ((input.require_same_identity || input.append_records) && existing && (existing.owner !== owner || existing.sample_id !== input.sample_id)) {
        throw observationErrors.invalid_query("Hold ID belongs to another owner or sample version", { key: "common.error.invalid" });
      }
      if (input.append_records && existing) {
        if (existing.project_id !== null) assertProjectReadable(readable, existing.project_id, "Hold project deleted or closing");
        if (input.project_id !== undefined && existing.project_id !== input.project_id) {
          throw observationErrors.forbidden("Appended records would change hold scope", { key: "workbench.observation.error.outside-scope" });
        }
        seenProjects.add(existing.project_id);
      }
      const resolvedProjectId = input.project_id !== undefined ? input.project_id : seenProjects.size === 1 ? [...seenProjects][0]! : null;
      db.prepare(`
        INSERT INTO evaluation_holds (hold_id, owner, sample_id, project_id, created_at, updated_at, expires_at, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (hold_id) DO UPDATE SET
          owner = excluded.owner, sample_id = excluded.sample_id, project_id = excluded.project_id,
          updated_at = excluded.updated_at, expires_at = excluded.expires_at, note = excluded.note
      `).run(input.hold_id, owner, input.sample_id, resolvedProjectId, existing?.created_at ?? nowIso, nowIso, expiresAt, input.note ?? null);

      if (!input.append_records) db.prepare("DELETE FROM evaluation_hold_records WHERE hold_id = ?").run(input.hold_id);
      const insertRec = db.prepare(`INSERT INTO evaluation_hold_records (hold_id, record_id, seq) VALUES (?, ?, ?)
        ON CONFLICT(hold_id, record_id) DO UPDATE SET seq = excluded.seq WHERE seq IS NOT excluded.seq`);
      for (const item of resolvedRecords) insertRec.run(input.hold_id, item.record_id, item.seq);
    }, "horizontal/observation");

    const storedRow = rowsAs<StoredHoldRow>(db.prepare("SELECT * FROM evaluation_holds WHERE hold_id = ?").all(input.hold_id))[0]!;
    return { hold: buildHoldView(db, storedRow, nowIso), held_record_ids, missing_record_ids };
  });
  deps.onSettingsChanged?.();
  return result;
}

export async function handleHoldsRelease(
  deps: ManagementActionDeps,
  caller: ActionExecutionContext,
  input: ObservationHoldReleaseInput,
): Promise<ObservationHoldReleaseResult> {
  assertPersonCaller(caller);
  if (input.hold_id === undefined && input.sample_id === undefined && input.targets === undefined && input.version_series === undefined) {
    throw observationErrors.invalid_query("Hold release requires an explicit target", { key: "common.error.invalid" });
  }
  await caller.beforeEffect?.();
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  if (!deps.writer.hasDatabase()) return { released_hold_ids: [], released_record_count: 0 };
  const result = deps.writer.withDatabaseForAction((db) => {
    if (!holdsKept(db)) return { released_hold_ids: [], released_record_count: 0 };
    const where: string[] = [];
    const params: string[] = [];
    if (input.hold_id !== undefined) { where.push("hold_id = ?"); params.push(input.hold_id); }
    if (input.sample_id !== undefined) { where.push("sample_id = ?"); params.push(input.sample_id); }
    let released_record_count = 0;
    const released_hold_ids: string[] = [];
    homeTransaction(db, () => {
      if (input.targets !== undefined || input.version_series) {
        const seriesTargets = input.version_series ? holdsInVersionSeries(db, input.version_series) : [];
        where.push(`(hold_id, owner, sample_id) IN (
          SELECT json_extract(value, '$.hold_id'), json_extract(value, '$.owner'), json_extract(value, '$.sample_id')
          FROM json_each(?)
        )`);
        params.push(JSON.stringify([...(input.targets ?? []), ...seriesTargets]));
      }
      const targets = rowsAs<{ hold_id: string }>(
        db.prepare(`SELECT hold_id FROM evaluation_holds WHERE ${where.join(" AND ")} ORDER BY hold_id`).all(...params),
      );
      const delRecs = db.prepare("DELETE FROM evaluation_hold_records WHERE hold_id = ?");
      const delHold = db.prepare("DELETE FROM evaluation_holds WHERE hold_id = ?");
      for (const target of targets) {
        released_record_count += Number(delRecs.run(target.hold_id).changes);
        delHold.run(target.hold_id);
        released_hold_ids.push(target.hold_id);
      }
    }, "horizontal/observation");
    return { released_hold_ids, released_record_count };
  });
  if (result.released_hold_ids.length > 0) deps.onSettingsChanged?.();
  return result;
}

export async function handleHoldsList(
  deps: ManagementActionDeps,
  caller: ActionCallContext,
  input: ObservationHoldListInput,
): Promise<ObservationHoldListOutput> {
  assertPersonCaller(caller);
  deps.writer.withDatabaseForAction((db) => { authorizeObservationUse(caller, "evaluation", readStoredSettings(db)); });
  const readable = await resolveLiveReadableProjects(deps.env);
  if (typeof input.project_id === "string") assertProjectReadable(readable, input.project_id);

  const nowIso = deps.env.now().toISOString();
  const where: string[] = [];
  const params: (string | number)[] = [];
  pushProjectWhere(where, params, input.project_id);
  if (input.sample_id !== undefined) { where.push("sample_id = ?"); params.push(input.sample_id); }
  if (input.include_expired !== true) { where.push("(expires_at IS NULL OR expires_at > ?)"); params.push(nowIso); }

  return deps.writer.withDatabaseForAction((db) => {
    const rows = !holdsKept(db) ? [] : rowsAs<StoredHoldRow>(
      db.prepare(`SELECT * FROM evaluation_holds ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, hold_id ASC`).all(...params),
    ).filter((row) => !(readable && row.project_id !== null && !readable.has(row.project_id)));
    return {
      holds: rows.map((row) => buildHoldView(db, row, nowIso)),
      summary: computeEvaluationHoldsSummary(db, nowIso, readable),
    };
  }, { flushPending: false });
}
