import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HomeTables } from "@molis-ai/molis-work-storage";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/** Evaluation error codes (evaluation-path-design §3, §5). */
export const evaluationErrors = defineErrorCodes("evaluation", {
  /** Only the non-delegated local person may register samples, execute evaluations, record human reviews, or read metrics. */
  forbidden: "forbidden",
  /** No stored sample, version, run, or expectation matches the requested identifier. */
  not_found: "not_found",
  /** Sample window, comparison arguments, or replay parameters are inconsistent. */
  invalid: "invalid",
  /** A frozen `(sample_id, version)` already exists with different expectations, conditions, or query filters (PWA-54). */
  sample_version_immutable: "conflict",
  /** `isolated_replay` was requested for a scenario that is not registered in this Host. */
  replay_unavailable: "unavailable",
  /** An isolated replay attempted an external write/send action outside local replay isolation (PWA-53). */
  replay_external_effect_blocked: "forbidden",
  /** One stored sample, run or experiment cannot be read back; the others can. */
  record_unreadable: "unavailable",
  /** The change did worse on questions it was not tuned on, and is being kept without saying why. */
  experiment_note_required: "conflict",
  /** What the sample tests is not built yet, so nothing can do its task. */
  not_ready: "unavailable",
  /** This Host has nowhere to do a question in. */
  bench_unavailable: "unavailable",
  /** No model is set up, or the one chosen gave no answer. */
  model_unavailable: "unavailable",
  /** One round runs at a time; another is under way. */
  round_running: "conflict",
  /** The evaluation SQLite library could not be opened. */
  store_unavailable: "unavailable",
});

const EVALUATION_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS evaluation_samples (
    sample_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    purpose TEXT NOT NULL,
    work_mode TEXT NOT NULL,
    project_id TEXT,
    frozen_digest TEXT NOT NULL,
    spec_json TEXT NOT NULL,
    hold_id TEXT,
    held_record_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (sample_id, version)
  );
  CREATE INDEX IF NOT EXISTS evaluation_samples_project ON evaluation_samples (project_id, purpose, work_mode);

  CREATE TABLE IF NOT EXISTS evaluation_runs (
    run_id TEXT PRIMARY KEY,
    sample_id TEXT NOT NULL,
    sample_version INTEGER NOT NULL,
    sample_purpose TEXT NOT NULL,
    work_mode TEXT NOT NULL,
    project_id TEXT,
    execution_kind TEXT NOT NULL,
    automated_verdict TEXT NOT NULL,
    effective_verdict TEXT NOT NULL,
    verdict_source TEXT NOT NULL,
    evaluated_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    outcome_counts TEXT NOT NULL DEFAULT '{}',
    run_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS evaluation_runs_sample ON evaluation_runs (sample_id, sample_version, evaluated_at DESC);
  CREATE INDEX IF NOT EXISTS evaluation_runs_project ON evaluation_runs (project_id, sample_purpose, evaluated_at DESC);

  -- The plugin a run had made. Apart from the run, which every list reads whole.
  CREATE TABLE IF NOT EXISTS evaluation_run_packages (
    run_id TEXT PRIMARY KEY,
    bundle_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS evaluation_reviews (
    review_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    expectation_id TEXT,
    reviewer_actor_id TEXT NOT NULL,
    verdict TEXT NOT NULL,
    stage TEXT,
    rationale TEXT NOT NULL,
    cited_record_ids TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS evaluation_reviews_run ON evaluation_reviews (run_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS improvement_experiments (
    experiment_id TEXT PRIMARY KEY,
    project_id TEXT,
    decision TEXT NOT NULL,
    created_at TEXT NOT NULL,
    experiment_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS improvement_experiments_project ON improvement_experiments (project_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS evaluation_rounds (
    round_id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    round_json TEXT NOT NULL
  );
`;

/** Deletes the runs `of` names, with what is kept beside each. Inside the caller's transaction. */
export function deleteRuns(db: DatabaseSync, of: string, ...params: readonly SQLInputValue[]): void {
  for (const beside of ["evaluation_reviews", "evaluation_run_packages"]) db.prepare(`DELETE FROM ${beside} WHERE run_id IN (SELECT run_id FROM evaluation_runs WHERE ${of})`).run(...params);
  db.prepare(`DELETE FROM evaluation_runs WHERE ${of}`).run(...params);
}

/**
 * The evaluation's tables in the Home's `observation` block (113-4 ②), next to the work records they are about: registered by the Host's
 * list, opened only through `withHomeDatabase`, no version, made when the Home first uses the evaluation (BLIND-26). A deleted project's samples, runs, reviews and
 * improvement experiments go in one transaction of the block. A round holds no content, only which questions it did: one whose question is gone reads without it.
 */
export const EVALUATION_HOME_TABLES: HomeTables = {
  block: "observation",
  owner: "horizontal/evaluation",
  on_demand: true,
  schema: EVALUATION_SCHEMA_SQL,
  forgetProject: { id: "evaluation", label: null, forget: (db, projectId) => {
    deleteRuns(db, "project_id = ?", projectId);
    db.prepare("DELETE FROM evaluation_samples WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM improvement_experiments WHERE project_id = ?").run(projectId);
  } },
};
