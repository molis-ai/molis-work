import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import { parseLocalDayBoundary } from "@molis-ai/molis-work-contracts/platform/local-date";
import type {
  EvaluationExperimentListInput,
  EvaluationExperimentView,
  EvaluationHumanReview,
  EvaluationMetricsSummarizeInput,
  EvaluationRecordedAnswer,
  EvaluationRunListInput,
  EvaluationRunView,
  EvaluationSampleInput,
  EvaluationSampleListInput,
  EvaluationSampleResult,
  EvaluationSamplePutOutput,
  EvaluationSampleView,
  EvaluationStage,
  EvaluationUnknownReason,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationOutcome } from "@molis-ai/molis-work-contracts/services/observation";
import { finishCursorPage, pageSize, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { canonicalJsonText, pageCursor, redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { homeSqlitePath, homeTablesExist, homeTransaction, withHomeDatabase, withHomeTransaction, type HomeDatabaseResult } from "@molis-ai/molis-work-storage";
import { sampleHoldTarget } from "./observation-bridge.js";
import { evaluationErrors } from "./errors.js";
import { EVALUATION_HOME_TABLES } from "./schema.js";

interface StoredSampleRow {
  readonly sample_id: string;
  readonly version: number;
  readonly purpose: string;
  readonly work_mode: string;
  readonly project_id: string | null;
  readonly frozen_digest: string;
  readonly spec_json: string;
  readonly hold_id: string | null;
  readonly held_record_count: number;
  readonly created_at: string;
}

/** The run history's default page; a reader asks for another size with `page_size`. */
const RUN_PAGE_SIZE = 50;

interface StoredRunRow {
  readonly run_id: string;
  readonly sample_id: string;
  readonly sample_version: number;
  readonly sample_purpose: string;
  readonly work_mode: string;
  readonly project_id: string | null;
  readonly execution_kind: string;
  readonly automated_verdict: EvaluationVerdict;
  readonly effective_verdict: EvaluationVerdict;
  readonly verdict_source: "automated" | "human_review";
  readonly evaluated_at: string;
  readonly duration_ms: number;
  readonly outcome_counts: string;
  readonly run_json: string;
}

interface StoredReviewRow {
  readonly review_id: string;
  readonly run_id: string;
  readonly expectation_id: string | null;
  readonly reviewer_actor_id: string;
  readonly verdict: EvaluationVerdict;
  readonly stage: EvaluationStage | null;
  readonly rationale: string;
  readonly cited_record_ids: string;
  readonly created_at: string;
}

interface StoredExperimentRow {
  readonly experiment_json: string;
  readonly created_at: string;
}

const experimentOf = (row: StoredExperimentRow) => JSON.parse(row.experiment_json) as EvaluationExperimentView;

export interface StoredRunWithOutcomes {
  readonly view: EvaluationRunView;
  readonly outcomeCounts: Readonly<Partial<Record<ObservationOutcome, number>>>;
}

/** What a listing could read, and how many rows it could not: one damaged row never takes the others with it, and is never passed over in silence. */
interface Readable<T> { readonly items: readonly T[]; readonly unreadable: number }

function readable<Row, T>(rows: readonly Row[], read: (row: Row) => T): Readable<T> {
  const items: T[] = [];
  for (const row of rows) try { items.push(read(row)); } catch { /* counted below */ }
  return { items, unreadable: rows.length - items.length };
}

function one<Row, T>(row: Row, read: (row: Row) => T): T {
  try { return read(row); }
  catch { throw evaluationErrors.record_unreadable("Stored evaluation row cannot be read", { key: "workbench.evaluation.error.unreadable" }); }
}

function rowsAs<T>(rows: readonly Record<string, SQLOutputValue>[]): T[] {
  return rows as T[];
}

function redactJsonLike(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (value === null || typeof value !== "object") return value;
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return value;
  const redacted = redactSecrets(serialized);
  if (redacted === serialized) return value;
  try {
    return JSON.parse(redacted) as unknown;
  } catch {
    return redacted;
  }
}

function redactWhen(when: EvaluationRecordedAnswer["when"]): EvaluationRecordedAnswer["when"] {
  if (!when) return when;
  const redacted = redactJsonLike(when);
  if (redacted && typeof redacted === "object" && !Array.isArray(redacted)) {
    return redacted as NonNullable<EvaluationRecordedAnswer["when"]>;
  }
  return Object.fromEntries(
    Object.entries(when).map(([key, value]) => [
      redactSecrets(key),
      typeof value === "string" ? redactSecrets(value) : value,
    ]),
  );
}

function redactStepInput(input: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const redacted = redactJsonLike(input);
  if (redacted && typeof redacted === "object" && !Array.isArray(redacted)) {
    return redacted as Readonly<Record<string, unknown>>;
  }
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => {
      const entry = redactJsonLike({ [key]: value });
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const pair = Object.entries(entry)[0];
        if (pair) return pair;
      }
      return [redactSecrets(key), redactJsonLike(value)];
    }),
  );
}

/**
 * Redacts secrets in task materials, recorded capability answers, and setup step inputs before digesting or storing (`C-02`, `batches/63.md`).
 * The person's own words (`task.turns`) are never altered (Decision 91).
 */
export function redactSampleSecrets(input: EvaluationSampleInput): EvaluationSampleInput {
  const task = input.task;
  if (!task || (!task.materials?.length && !task.capabilities?.length && !task.setup?.length)) return input;
  return {
    ...input,
    task: {
      ...task,
      ...(task.materials ? {
        materials: task.materials.map(material => ({
          ...material,
          title: redactSecrets(material.title),
          text: redactSecrets(material.text),
        })),
      } : {}),
      ...(task.capabilities ? {
        capabilities: task.capabilities.map(capability => ({
          ...capability,
          answers: capability.answers.map(answer => ({
            ...answer,
            ...(answer.when !== undefined ? { when: redactWhen(answer.when) } : {}),
            ...(answer.output !== undefined ? { output: redactJsonLike(answer.output) } : {}),
          })),
        })),
      } : {}),
      ...(task.setup ? {
        setup: task.setup.map(step => ({
          ...step,
          input: redactStepInput(step.input),
        })),
      } : {}),
    },
  };
}

export function frozenDigestOfSample(sample: EvaluationSampleInput): string {
  const payload = canonicalJsonText({
    sample_id: sample.sample_id,
    version: sample.version,
    title: sample.title,
    purpose: sample.purpose,
    work_mode: sample.work_mode,
    project_id: sample.project_id ?? null,
    case_ref: sample.case_ref ?? null,
    initial_intent: sample.initial_intent,
    query: sample.query,
    pinned_record_ids: sample.pinned_record_ids ?? null,
    window: sample.window ?? null,
    opportunity_basis: sample.opportunity_basis ?? null,
    baseline_conditions: sample.baseline_conditions ?? null,
    expectations: sample.expectations,
    ...(sample.set_id ? { set_id: sample.set_id } : {}),
    ...(sample.task ? { task: sample.task } : {}),
    ...(sample.origin ? { origin: sample.origin } : {}),
    ...(sample.awaits ? { awaits: sample.awaits } : {}),
  }, "omit") ?? "{}";
  return createHash("sha256").update(payload).digest("hex");
}

function sampleViewOf(row: StoredSampleRow): EvaluationSampleView {
  const spec = JSON.parse(row.spec_json) as EvaluationSampleInput;
  return {
    ...spec,
    frozen_digest: row.frozen_digest,
    hold_id: row.hold_id,
    held_record_count: Number(row.held_record_count),
    created_at: row.created_at,
  };
}

function reviewViewOf(row: StoredReviewRow): EvaluationHumanReview {
  return {
    review_id: row.review_id,
    run_id: row.run_id,
    expectation_id: row.expectation_id,
    reviewer_actor_id: row.reviewer_actor_id,
    verdict: row.verdict,
    ...(row.stage ? { stage: row.stage } : {}),
    rationale: row.rationale,
    cited_record_ids: JSON.parse(row.cited_record_ids) as readonly string[],
    created_at: row.created_at,
  };
}

export function applyReviewsToRun(base: EvaluationRunView, reviews: readonly EvaluationHumanReview[]): EvaluationRunView {
  if (reviews.length === 0) return { ...base, human_reviews: [] };
  const byExpectation = new Map<string, EvaluationHumanReview>();
  let latestRunReview: EvaluationHumanReview | undefined;
  for (const review of reviews) {
    if (review.expectation_id === null) latestRunReview = review;
    else byExpectation.set(review.expectation_id, review);
  }
  const seen = new Set<string>();
  for (const item of base.expectation_results) {
    if (seen.has(item.expectation_id)) byExpectation.delete(item.expectation_id);
    seen.add(item.expectation_id);
  }
  const expectationResults = base.expectation_results.map((item) => {
    const override = byExpectation.get(item.expectation_id);
    if (!override) return item;
    const unknownReasons: readonly EvaluationUnknownReason[] = override.verdict === "unknown"
      ? (item.unknown_reasons.length > 0 ? item.unknown_reasons : ["awaiting_human_review"])
      : [];
    return {
      ...item,
      effective_verdict: override.verdict,
      verdict_source: "human_review" as const,
      unknown_reasons: unknownReasons,
    };
  });
  const nonReviewRunUnknowns = base.unknown_reasons.filter((reason) => reason !== "awaiting_human_review");
  if (latestRunReview) {
    const failedStages = latestRunReview.verdict === "failed"
      ? Array.from(
          new Set([
            ...expectationResults.filter((r) => r.effective_verdict === "failed").map((r) => r.stage),
            ...(latestRunReview.stage ? [latestRunReview.stage] : base.failed_stages),
          ]),
        )
      : [];
    const expUnknowns = expectationResults.flatMap((r) => (r.effective_verdict === "unknown" ? r.unknown_reasons : []));
    const preservedUnknowns = Array.from(new Set<EvaluationUnknownReason>([...base.unknown_reasons, ...expUnknowns]));
    const unknownReasons: readonly EvaluationUnknownReason[] = latestRunReview.verdict === "unknown"
      ? (preservedUnknowns.length > 0 ? preservedUnknowns : ["awaiting_human_review"])
      : [];
    return {
      ...base,
      effective_verdict: latestRunReview.verdict,
      verdict_source: "human_review",
      failed_stages: failedStages,
      unknown_reasons: unknownReasons,
      expectation_results: expectationResults,
      human_reviews: reviews,
    };
  }
  const expUnknowns = expectationResults.flatMap((r) => (r.effective_verdict === "unknown" ? r.unknown_reasons : []));
  const mergedUnknowns = Array.from(new Set<EvaluationUnknownReason>([...nonReviewRunUnknowns, ...expUnknowns]));
  const failedStages = Array.from(new Set(expectationResults.filter((r) => r.effective_verdict === "failed").map((r) => r.stage)));
  const effectiveVerdict: EvaluationVerdict = failedStages.length > 0
    ? "failed"
    : mergedUnknowns.length > 0 || expectationResults.some((r) => r.effective_verdict === "unknown")
      ? "unknown"
      : "passed";
  return {
    ...base,
    effective_verdict: effectiveVerdict,
    verdict_source: "human_review",
    failed_stages: failedStages,
    unknown_reasons: mergedUnknowns,
    expectation_results: expectationResults,
    human_reviews: reviews,
  };
}

function normalizeMetricsTimestamp(raw: string, endOfDay: boolean): string {
  const invalid = () => evaluationErrors.invalid("Invalid metrics timestamp", {
    key: endOfDay ? "workbench.evaluation.error.end-invalid" : "workbench.evaluation.error.start-invalid", args: { value: raw },
  });
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    const iso = parseLocalDayBoundary(trimmed, endOfDay);
    if (iso === null) {
      throw invalid();
    }
    return iso;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw invalid();
  }
  return new Date(ms).toISOString();
}

export function normalizeMetricsWindow(input: EvaluationMetricsSummarizeInput): EvaluationMetricsSummarizeInput {
  const since = input.since !== undefined ? normalizeMetricsTimestamp(input.since, false) : undefined;
  const until = input.until !== undefined ? normalizeMetricsTimestamp(input.until, true) : undefined;
  if (since !== undefined && until !== undefined && Date.parse(since) > Date.parse(until)) {
    throw evaluationErrors.invalid("Metrics window starts after its end", { key: "workbench.observation.error.time-order" });
  }
  return {
    ...input,
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
  };
}

/**
 * The evaluation's samples, runs, reviews and improvement experiments in the Home's `observation` block (113-4 ②). Nothing is opened when the store is made: each
 * call borrows the block for its synchronous work and gives it back, so a Host that never evaluates never opens it for evaluation.
 */
export class EvaluationStore {
  private closed = false;

  constructor(private readonly home: string) {}

  /** Whether the block was ever made: a store with nothing to read answers without making it. */
  private exists(): boolean {
    return existsSync(homeSqlitePath(this.home, EVALUATION_HOME_TABLES.block));
  }

  /** Borrows the block for one synchronous piece of work. For this package's own stores only. */
  use<T>(work: (db: DatabaseSync) => HomeDatabaseResult<T>): T {
    if (this.closed) throw evaluationErrors.store_unavailable("Evaluation store closed", { key: "common.error.unavailable" });
    let reached = false;
    try {
      return withHomeDatabase<T>(this.home, EVALUATION_HOME_TABLES, ({ writer }) => {
        reached = true;
        return work(writer);
      });
    } catch (error) {
      if (reached) throw error;
      throw evaluationErrors.store_unavailable("Failed to open evaluation store", { key: "common.error.unavailable" });
    }
  }

  assertSampleImmutable(input: EvaluationSampleInput): void {
    if (!this.exists()) return;
    const sanitized = redactSampleSecrets(input);
    this.use(db => {
      const existing = rowsAs<Pick<StoredSampleRow, "frozen_digest">>(
        db.prepare("SELECT frozen_digest FROM evaluation_samples WHERE sample_id = ? AND version = ?").all(sanitized.sample_id, sanitized.version),
      )[0];
      if (existing && existing.frozen_digest !== frozenDigestOfSample(sanitized)) {
        throw evaluationErrors.sample_version_immutable("Evaluation sample version is immutable", { key: "workbench.evaluation.error.frozen", args: { version: sanitized.version } });
      }
    });
  }

  putSample(input: EvaluationSampleInput, hold: { readonly holdId: string | null; readonly heldCount: number }, now: string): EvaluationSamplePutOutput {
    const sanitized = redactSampleSecrets(input);
    return this.use(db => {
      const digest = frozenDigestOfSample(sanitized);
      const existing = rowsAs<StoredSampleRow>(
        db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? AND version = ?").all(sanitized.sample_id, sanitized.version),
      )[0];
      if (existing) {
        if (existing.frozen_digest !== digest) {
          throw evaluationErrors.sample_version_immutable("Evaluation sample version is immutable", { key: "workbench.evaluation.error.frozen", args: { version: sanitized.version } });
        }
        if (hold.holdId !== null && (existing.hold_id !== hold.holdId || existing.held_record_count !== hold.heldCount)) {
          db.prepare("UPDATE evaluation_samples SET hold_id = ?, held_record_count = ? WHERE sample_id = ? AND version = ?")
            .run(hold.holdId, hold.heldCount, sanitized.sample_id, sanitized.version);
          const refreshed = rowsAs<StoredSampleRow>(
            db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? AND version = ?").all(sanitized.sample_id, sanitized.version),
          )[0]!;
          return { sample: one(refreshed, sampleViewOf), created: false };
        }
        return { sample: one(existing, sampleViewOf), created: false };
      }
      db.prepare(
        `INSERT INTO evaluation_samples (
          sample_id, version, purpose, work_mode, project_id, frozen_digest, spec_json, hold_id, held_record_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        sanitized.sample_id,
        sanitized.version,
        sanitized.purpose,
        sanitized.work_mode,
        sanitized.project_id ?? null,
        digest,
        JSON.stringify(sanitized),
        hold.holdId,
        hold.heldCount,
        now,
      );
      const inserted = rowsAs<StoredSampleRow>(
        db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? AND version = ?").all(sanitized.sample_id, sanitized.version),
      )[0]!;
      return { sample: sampleViewOf(inserted), created: true };
    });
  }

  getSample(sampleId: string, version?: number): EvaluationSampleView | null {
    if (!this.exists()) return null;
    return this.use(db => {
      const row = version !== undefined
        ? rowsAs<StoredSampleRow>(db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? AND version = ?").all(sampleId, version))[0]
        : rowsAs<StoredSampleRow>(db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? ORDER BY version DESC LIMIT 1").all(sampleId))[0];
      return row ? one(row, sampleViewOf) : null;
    });
  }

  listSamples(filter: EvaluationSampleListInput): Readable<EvaluationSampleView> {
    return this.use(db => {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (filter.project_id === null) clauses.push("project_id IS NULL");
      else if (typeof filter.project_id === "string") { clauses.push("project_id = ?"); params.push(filter.project_id); }
      if (filter.purpose) { clauses.push("purpose = ?"); params.push(filter.purpose); }
      if (filter.work_mode) { clauses.push("work_mode = ?"); params.push(filter.work_mode); }
      if (filter.sample_id) { clauses.push("sample_id = ?"); params.push(filter.sample_id); }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = rowsAs<StoredSampleRow>(
        db.prepare(`SELECT * FROM evaluation_samples ${where} ORDER BY sample_id ASC, version DESC`).all(...params),
      );
      const seen = new Set<string>();
      return readable(filter.all_versions === true ? rows : rows.filter(row => !seen.has(row.sample_id) && seen.add(row.sample_id)), sampleViewOf);
    });
  }

  inspectSampleRemoval(sampleId: string, version?: number): { readonly versions: readonly number[]; readonly targets: readonly ReturnType<typeof sampleHoldTarget>[] } {
    if (!this.exists()) {
      return { versions: [], targets: [] };
    }
    return this.use(db => {
      const rows = version !== undefined
        ? rowsAs<StoredSampleRow>(db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? AND version = ?").all(sampleId, version))
        : rowsAs<StoredSampleRow>(db.prepare("SELECT * FROM evaluation_samples WHERE sample_id = ? ORDER BY version ASC").all(sampleId));
      // Historical runs survive deleting a sample row and still identify sample versions whose holds
      // may need an explicit cleanup retry (e.g. after a revoked or interrupted hold release).
      const versionRuns = db.prepare("SELECT DISTINCT sample_version FROM evaluation_runs WHERE sample_id = ? AND (? IS NULL OR sample_version = ?)").all(sampleId, version ?? null, version ?? null);
      const targets = new Map<number, ReturnType<typeof sampleHoldTarget>>();
      for (const run of versionRuns) {
        const runVersion = Number(run.sample_version);
        targets.set(runVersion, sampleHoldTarget(sampleId, runVersion));
      }
      for (const row of rows) {
        // Revocation may stop both the first receipt and its compensation. The live version still owns that exact hold.
        targets.set(row.version, sampleHoldTarget(sampleId, row.version, row.hold_id ?? undefined));
      }
      return { versions: rows.map(row => row.version), targets: [...targets.values()] };
    });
  }

  removeSample(sampleId: string, version?: number, withRuns = false): void {
    const of = version === undefined ? "sample_id = ?" : "sample_id = ? AND sample_version = ?", params: SQLInputValue[] = version === undefined ? [sampleId] : [sampleId, version];
    this.use(db => homeTransaction(db, () => {
      db.prepare(`DELETE FROM evaluation_samples WHERE ${of.replace("sample_version", "version")}`).run(...params);
      if (!withRuns) return;
      db.prepare(`DELETE FROM evaluation_reviews WHERE run_id IN (SELECT run_id FROM evaluation_runs WHERE ${of})`).run(...params);
      db.prepare(`DELETE FROM evaluation_runs WHERE ${of}`).run(...params);
    }, EVALUATION_HOME_TABLES.owner));
  }

  /** How each of these samples did the last two times, at the version given. */
  lastResults(samples: readonly EvaluationSampleView[]): Readonly<Record<string, readonly EvaluationSampleResult[]>> {
    return this.use(db => {
      const read = db.prepare("SELECT run_id, sample_version, effective_verdict, evaluated_at FROM evaluation_runs WHERE sample_id = ? AND sample_version = ? ORDER BY evaluated_at DESC, rowid DESC LIMIT 2");
      return Object.fromEntries(samples.flatMap(sample => {
        const rows = rowsAs<Pick<StoredRunRow, "run_id" | "sample_version" | "effective_verdict" | "evaluated_at">>(read.all(sample.sample_id, sample.version));
        return rows.length ? [[sample.sample_id, rows.map(row => ({ run_id: row.run_id, sample_version: row.sample_version, verdict: row.effective_verdict, evaluated_at: row.evaluated_at }))]] : [];
      }));
    });
  }

  /** The verdicts these runs have now, reviews counted in; a run that is gone has none. */
  verdictsOf(runIds: readonly string[]): ReadonlyMap<string, EvaluationVerdict> {
    return this.use(db => {
      const read = db.prepare("SELECT effective_verdict FROM evaluation_runs WHERE run_id = ?");
      return new Map(runIds.flatMap(runId => {
        const row = rowsAs<Pick<StoredRunRow, "effective_verdict">>(read.all(runId))[0];
        return row ? [[runId, row.effective_verdict] as const] : [];
      }));
    });
  }

  insertRun(run: EvaluationRunView, outcomeCounts: StoredRunWithOutcomes["outcomeCounts"], hold: { holdId: string | null; heldCount: number }): void {
    this.use(db => {
      homeTransaction(db, () => {
        if (hold.holdId) db.prepare("UPDATE evaluation_samples SET hold_id = ?, held_record_count = ? WHERE sample_id = ? AND version = ?")
          .run(hold.holdId, hold.heldCount, run.sample_id, run.sample_version);
        this.writeRun(db, run, outcomeCounts);
      }, EVALUATION_HOME_TABLES.owner);
    });
  }

  private writeRun(db: DatabaseSync, run: EvaluationRunView, outcomeCounts: StoredRunWithOutcomes["outcomeCounts"]): void {
    db.prepare(
      `INSERT INTO evaluation_runs (
        run_id, sample_id, sample_version, sample_purpose, work_mode, project_id, execution_kind,
        automated_verdict, effective_verdict, verdict_source, evaluated_at, duration_ms, outcome_counts, run_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.run_id,
      run.sample_id,
      run.sample_version,
      run.sample_purpose,
      run.work_mode,
      run.project_id,
      run.execution_kind,
      run.automated_verdict,
      run.effective_verdict,
      run.verdict_source,
      run.evaluated_at,
      run.duration_ms,
      JSON.stringify(outcomeCounts),
      JSON.stringify(run),
    );
  }

  /** The reviews of the given runs, read together. A run with a review that cannot be read is itself unreadable: its verdict may have been changed by it. */
  private reviewsOf(db: DatabaseSync, runIds: readonly string[]): (runId: string) => readonly EvaluationHumanReview[] {
    const grouped = new Map<string, StoredReviewRow[]>(), chunkSize = 400;
    for (let offset = 0; offset < runIds.length; offset += chunkSize) {
      const chunk = runIds.slice(offset, offset + chunkSize);
      for (const row of rowsAs<StoredReviewRow>(db.prepare(`SELECT * FROM evaluation_reviews WHERE run_id IN (${chunk.map(() => "?").join(", ")}) ORDER BY created_at ASC, rowid ASC`).all(...chunk))) {
        const held = grouped.get(row.run_id);
        if (held) held.push(row); else grouped.set(row.run_id, [row]);
      }
    }
    return runId => (grouped.get(runId) ?? []).map(reviewViewOf);
  }

  private hydrateRun(db: DatabaseSync, row: StoredRunRow): EvaluationRunView {
    return one(row, () => applyReviewsToRun(JSON.parse(row.run_json) as EvaluationRunView, rowsAs<StoredReviewRow>(
      db.prepare("SELECT * FROM evaluation_reviews WHERE run_id = ? ORDER BY created_at ASC, rowid ASC").all(row.run_id),
    ).map(reviewViewOf)));
  }

  getRun(runId: string): EvaluationRunView | null {
    return this.use(db => {
      const row = rowsAs<StoredRunRow>(db.prepare("SELECT * FROM evaluation_runs WHERE run_id = ?").all(runId))[0];
      return row ? this.hydrateRun(db, row) : null;
    });
  }

  /** Newest first, one page at a time; the cursor is bound to the reader and the filter it was issued for. */
  listRuns(reader: string, filter: EvaluationRunListInput): Page<EvaluationRunView> & { readonly unreadable: number } {
    const { cursor, page_size, ...criteria } = filter;
    const size = pageSize(page_size, RUN_PAGE_SIZE);
    const position = pageCursor(["text", "integer"], reader, ["evaluation.runs", canonicalJsonText(criteria)]);
    const after = position.decode(cursor);
    return this.use(db => {
      const clauses: string[] = [];
      const params: SQLInputValue[] = [];
      if (filter.sample_id) { clauses.push("sample_id = ?"); params.push(filter.sample_id); }
      if (filter.project_id === null) clauses.push("project_id IS NULL");
      else if (typeof filter.project_id === "string") { clauses.push("project_id = ?"); params.push(filter.project_id); }
      if (filter.purpose) { clauses.push("sample_purpose = ?"); params.push(filter.purpose); }
      if (filter.execution_kind) { clauses.push("execution_kind = ?"); params.push(filter.execution_kind); }
      if (filter.verdict) { clauses.push("effective_verdict = ?"); params.push(filter.verdict); }
      if (after) { clauses.push("(evaluated_at < ? OR (evaluated_at = ? AND rowid < ?))"); params.push(after[0], after[0], after[1]); }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = rowsAs<StoredRunRow & { readonly row_position: number }>(
        db.prepare(`SELECT *, rowid AS row_position FROM evaluation_runs ${where} ORDER BY evaluated_at DESC, rowid DESC LIMIT ?`).all(...params, BigInt(size) + 1n),
      );
      const page = finishCursorPage(rows, size, last => position.encode(last.evaluated_at, Number(last.row_position)));
      const reviewsByRun = this.reviewsOf(db, page.items.map((row) => row.run_id));
      return { ...readable(page.items, row => applyReviewsToRun(JSON.parse(row.run_json) as EvaluationRunView, reviewsByRun(row.run_id))), next_cursor: page.next_cursor };
    });
  }

  queryRunsForMetrics(filter: EvaluationMetricsSummarizeInput): {
    readonly runs: readonly StoredRunWithOutcomes[];
    readonly sampleCount: number;
    readonly unreadable: number;
  } {
    const normalized = normalizeMetricsWindow(filter);
    return this.use(db => {
      const clauses = ["sample_purpose = ?"];
      const params: SQLInputValue[] = [normalized.purpose];
      if (normalized.project_id === null) clauses.push("project_id IS NULL");
      else if (typeof normalized.project_id === "string") { clauses.push("project_id = ?"); params.push(normalized.project_id); }
      if (normalized.work_mode) { clauses.push("work_mode = ?"); params.push(normalized.work_mode); }
      if (normalized.execution_kind) { clauses.push("execution_kind = ?"); params.push(normalized.execution_kind); }
      if (normalized.since) { clauses.push("evaluated_at >= ?"); params.push(normalized.since); }
      if (normalized.until) { clauses.push("evaluated_at <= ?"); params.push(normalized.until); }
      const rows = rowsAs<StoredRunRow>(
        db.prepare(`SELECT * FROM evaluation_runs WHERE ${clauses.join(" AND ")} ORDER BY evaluated_at ASC, rowid ASC`).all(...params),
      );
      const reviewsByRun = this.reviewsOf(db, rows.map((row) => row.run_id));
      const { items: runs, unreadable } = readable(rows, row => ({
        view: applyReviewsToRun(JSON.parse(row.run_json) as EvaluationRunView, reviewsByRun(row.run_id)),
        outcomeCounts: JSON.parse(row.outcome_counts) as StoredRunWithOutcomes["outcomeCounts"],
      }));
      const selectedClauses = ["purpose = ?"];
      const selectedParams: SQLInputValue[] = [normalized.purpose];
      if (normalized.project_id === null) selectedClauses.push("project_id IS NULL");
      else if (normalized.project_id !== undefined) {
        selectedClauses.push("project_id = ?");
        selectedParams.push(normalized.project_id);
      }
      if (normalized.work_mode) {
        selectedClauses.push("work_mode = ?");
        selectedParams.push(normalized.work_mode);
      }
      if (normalized.until) {
        selectedClauses.push("created_at <= ?");
        selectedParams.push(normalized.until);
      }
      const selected = db.prepare(`SELECT DISTINCT sample_id FROM evaluation_samples WHERE ${selectedClauses.join(" AND ")}`).all(...selectedParams);
      const ids = new Set(rows.map(row => row.sample_id));
      for (const row of selected) ids.add(String(row.sample_id));
      return { runs, sampleCount: ids.size, unreadable };
    });
  }

  appendReview(review: EvaluationHumanReview): EvaluationRunView {
    return this.use(db => {
      const row = rowsAs<StoredRunRow>(db.prepare("SELECT * FROM evaluation_runs WHERE run_id = ?").all(review.run_id))[0];
      if (!row) throw evaluationErrors.not_found(`Evaluation run not found: ${review.run_id}`, { key: "workbench.evaluation.error.run-missing" });
      const base = one(row, () => JSON.parse(row.run_json) as EvaluationRunView);
      if (review.expectation_id !== null) {
        const matches = base.expectation_results.filter(exp => exp.expectation_id === review.expectation_id);
        if (matches.length > 1) throw evaluationErrors.invalid("Duplicate expectation IDs in review", { key: "workbench.evaluation.error.review-ambiguous" });
        if (!matches.length) throw evaluationErrors.not_found(`Expectation ${review.expectation_id} missing from run ${review.run_id}`, { key: "workbench.evaluation.error.expectation-missing" });
      }
      return homeTransaction(db, () => {
        db.prepare(
          `INSERT INTO evaluation_reviews (
            review_id, run_id, expectation_id, reviewer_actor_id, verdict, stage, rationale, cited_record_ids, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          review.review_id,
          review.run_id,
          review.expectation_id,
          review.reviewer_actor_id,
          review.verdict,
          review.stage ?? null,
          review.rationale,
          JSON.stringify(review.cited_record_ids),
          review.created_at,
        );
        const updated = this.hydrateRun(db, row);
        db.prepare("UPDATE evaluation_runs SET effective_verdict = ?, verdict_source = ? WHERE run_id = ?")
          .run(updated.effective_verdict, updated.verdict_source, review.run_id);
        return updated;
      }, EVALUATION_HOME_TABLES.owner);
    });
  }

  /** The named runs with their reviews, in the order asked; a run that is gone is refused, since a score over the rest would be another score. */
  getRuns(runIds: readonly string[]): readonly EvaluationRunView[] {
    return runIds.map(runId => {
      const run = this.getRun(runId);
      if (!run) throw evaluationErrors.not_found(`Evaluation run not found: ${runId}`, { key: "workbench.evaluation.error.run-missing" });
      return run;
    });
  }

  putExperiment(view: EvaluationExperimentView): void {
    this.use(db => {
      db.prepare(`INSERT INTO improvement_experiments (experiment_id, project_id, decision, created_at, experiment_json) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (experiment_id) DO UPDATE SET decision = excluded.decision, experiment_json = excluded.experiment_json`)
        .run(view.experiment_id, view.project_id, view.decision, view.created_at, JSON.stringify(view));
    });
  }

  getExperiment(experimentId: string): EvaluationExperimentView {
    return this.use(db => {
      const row = rowsAs<StoredExperimentRow>(db.prepare("SELECT * FROM improvement_experiments WHERE experiment_id = ?").all(experimentId))[0];
      if (!row) throw evaluationErrors.not_found("Improvement experiment not found", { key: "workbench.evaluation.error.experiment-missing" });
      return one(row, experimentOf);
    });
  }

  /** Newest first, one page at a time, as `listRuns`. */
  listExperiments(reader: string, filter: EvaluationExperimentListInput): Page<EvaluationExperimentView> & { readonly unreadable: number } {
    const { cursor, page_size, ...criteria } = filter, size = pageSize(page_size, RUN_PAGE_SIZE);
    const position = pageCursor(["text", "integer"], reader, ["evaluation.experiments", canonicalJsonText(criteria)]), after = position.decode(cursor);
    return this.use(db => {
      const clauses: string[] = [], params: SQLInputValue[] = [];
      if (filter.project_id === null) clauses.push("project_id IS NULL");
      else if (typeof filter.project_id === "string") { clauses.push("project_id = ?"); params.push(filter.project_id); }
      if (filter.decision) { clauses.push("decision = ?"); params.push(filter.decision); }
      if (after) { clauses.push("(created_at < ? OR (created_at = ? AND rowid < ?))"); params.push(after[0], after[0], after[1]); }
      const rows = rowsAs<StoredExperimentRow & { readonly row_position: number }>(db.prepare(`SELECT *, rowid AS row_position FROM improvement_experiments
        ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(...params, BigInt(size) + 1n));
      const page = finishCursorPage(rows, size, last => position.encode(last.created_at, Number(last.row_position)));
      return { ...readable(page.items, experimentOf), next_cursor: page.next_cursor };
    });
  }

  close(): void {
    this.closed = true;
  }
}

/**
 * The person cleared a plugin's data (observation §6): a question that holds what one of its providers gave back (`task.capabilities`) goes, and so
 * do its runs, whose steps show those answers. `project_id`: a project-level installation; a question kept outside any project goes as well, as it
 * may hold that project's answers. Nothing is made in a Home that never used the evaluation.
 */
export function forgetPluginQuestions(home: string, purge: { readonly provider_ids: readonly string[]; readonly project_id?: string }): void {
  if (!purge.provider_ids.length || !homeTablesExist(home, EVALUATION_HOME_TABLES)) return;
  const providers = new Set(purge.provider_ids);
  withHomeTransaction(home, EVALUATION_HOME_TABLES, db => {
    const rows = rowsAs<Pick<StoredSampleRow, "sample_id" | "version" | "project_id" | "spec_json">>(db.prepare("SELECT sample_id, version, project_id, spec_json FROM evaluation_samples").all());
    for (const row of rows) {
      if (purge.project_id !== undefined && row.project_id !== null && row.project_id !== purge.project_id) continue;
      let spec: Pick<EvaluationSampleInput, "task"> | null;
      try { spec = JSON.parse(row.spec_json) as Pick<EvaluationSampleInput, "task"> | null; }
      catch { continue; }
      if (!Array.isArray(spec?.task?.capabilities) || !spec.task.capabilities.some(capability => providers.has(capability?.provider_id))) continue;
      db.prepare("DELETE FROM evaluation_reviews WHERE run_id IN (SELECT run_id FROM evaluation_runs WHERE sample_id = ? AND sample_version = ?)").run(row.sample_id, row.version);
      db.prepare("DELETE FROM evaluation_runs WHERE sample_id = ? AND sample_version = ?").run(row.sample_id, row.version);
      db.prepare("DELETE FROM evaluation_samples WHERE sample_id = ? AND version = ?").run(row.sample_id, row.version);
    }
  });
}
