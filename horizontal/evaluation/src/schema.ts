import type { HomeTables } from "@molis-ai/molis-work-storage";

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
    db.prepare("DELETE FROM evaluation_reviews WHERE run_id IN (SELECT run_id FROM evaluation_runs WHERE project_id = ?)").run(projectId);
    db.prepare("DELETE FROM evaluation_runs WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM evaluation_samples WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM improvement_experiments WHERE project_id = ?").run(projectId);
  } },
};
