import type { EvaluationExecutionKind } from "@molis-ai/molis-work-contracts/services/evaluation";
import {
  CUI91_3_BASELINE_COMMIT,
  CUI91_3_BASELINE_OBSERVATIONS,
  CUI91_3_BASELINE_SUMMARY,
  CUI91_3_EVIDENCE_PATH,
  scoreCui91_3Bank,
  type Cui91_3BankScore,
  type Cui91_3Observation,
} from "./cui91-3-regression.js";
import {
  SKL17_BASELINE_OBSERVATIONS,
  SKL17_EVIDENCE_PATH,
  scoreSkl17Bank,
  type Skl17BankScore,
  type Skl17Observation,
} from "./skl17-regression.js";

/**
 * Hard pre-115/117 readiness gate (3C #24 / S4-8B-P1-02/03).
 * Prevents batches 115 and 117 from clearing on stub runs, missing observations,
 * or regressed SKL-17 / 91-3 baseline scores.
 */
export interface Pre115117LiveModelStatus {
  readonly status: "unrun" | "simulated" | "live_model";
  readonly reason_code: "no_api_key_and_product_home_forbidden" | "simulated_only" | "live_model_verified";
  readonly real_home_forbidden: true;
  readonly checked_env_vars: readonly string[];
  readonly note: string;
}

export const PRE_115_117_LIVE_MODEL_CHECKED_ENV_VARS = [
  "LIVE_KEY",
  "LIVE_BASE_URL",
  "LIVE_MODEL",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "MINIMAX_API_KEY",
  "GEMINI_API_KEY",
  "DEEPSEEK_API_KEY",
] as const;

/**
 * Honest HEAD rerun status in this environment: no live model API keys are configured
 * and reading `~/.molis-work` is strictly forbidden.
 */
export const PRE_115_117_LIVE_MODEL_STATUS: Pre115117LiveModelStatus = {
  status: "unrun",
  reason_code: "no_api_key_and_product_home_forbidden",
  real_home_forbidden: true,
  checked_env_vars: PRE_115_117_LIVE_MODEL_CHECKED_ENV_VARS,
  note: "Live-model HEAD rerun not executed: no real model API keys are configured in this environment, and reading ~/.molis-work is strictly forbidden.",
};

export interface Pre115117GateThresholds {
  readonly skl17_required_cases: number;
  readonly skl17_min_pass_rate: number;
  readonly skl17_min_receipts_valid_rate: number;
  readonly skl17_max_language_mismatches: number;
  readonly cui91_3_required_core_trials: number;
  readonly cui91_3_min_core_usable_rate: number;
  readonly cui91_3_min_weekly_report_usable_rate: number;
  readonly cui91_3_require_600px_weekly_report_usable: boolean;
  readonly cui91_3_max_wrong: number;
  readonly cui91_3_max_non_informative_paragraphs: number;
  readonly require_live_model: boolean;
}

export const PRE_115_117_GATE_THRESHOLDS: Pre115117GateThresholds = {
  skl17_required_cases: 10,
  skl17_min_pass_rate: 1.0,
  skl17_min_receipts_valid_rate: 1.0,
  skl17_max_language_mismatches: 0,
  cui91_3_required_core_trials: 27,
  cui91_3_min_core_usable_rate: 0.8,
  cui91_3_min_weekly_report_usable_rate: 0.75,
  cui91_3_require_600px_weekly_report_usable: true,
  cui91_3_max_wrong: 0,
  cui91_3_max_non_informative_paragraphs: 0,
  require_live_model: true,
};

export const PRE_115_117_BLOCKING_CODES = [
  "live_model_required",
  "skl17_incomplete",
  "skl17_pass_rate_below_threshold",
  "skl17_receipts_below_threshold",
  "skl17_language_mismatch",
  "cui91_3_incomplete",
  "cui91_3_core_trials_insufficient",
  "cui91_3_core_usable_below_threshold",
  "cui91_3_weekly_report_below_threshold",
  "cui91_3_600px_weekly_report_unusable",
  "cui91_3_wrong_outputs_present",
  "cui91_3_non_informative_paragraphs_present",
] as const;
export type Pre115117BlockingCode = (typeof PRE_115_117_BLOCKING_CODES)[number];

export interface Pre115117GateBlockingReason {
  readonly code: Pre115117BlockingCode;
  readonly measured: number | string;
  readonly required: number | string;
  readonly message: string;
}

export interface Pre115117ReadinessGateInput {
  readonly execution_kind: EvaluationExecutionKind | "unrun";
  readonly revision?: string;
  readonly model_id?: string;
  readonly skl17_observations: readonly Skl17Observation[];
  readonly cui91_3_observations: readonly Cui91_3Observation[];
  readonly cui91_3_recorded_non_informative_paragraphs?: number;
  readonly thresholds?: Pre115117GateThresholds;
}

export interface Pre115117ReadinessGateResult {
  readonly gate_id: "pre-115-117-readiness";
  readonly decision_ref: "3C #24 (S4-8B-P1-02/03)";
  readonly target_batches: readonly ["115", "117"];
  readonly status: "ready" | "blocked";
  readonly ready: boolean;
  readonly execution_kind: EvaluationExecutionKind | "unrun";
  readonly revision: string | null;
  readonly model_id: string | null;
  readonly live_model_status: Pre115117LiveModelStatus;
  readonly thresholds: Pre115117GateThresholds;
  readonly blocking_reasons: readonly Pre115117GateBlockingReason[];
  readonly skl17: Skl17BankScore;
  readonly cui91_3: Cui91_3BankScore;
  readonly evidence_refs: readonly string[];
}

function liveStatusFor(executionKind: EvaluationExecutionKind | "unrun"): Pre115117LiveModelStatus {
  if (executionKind === "live_model") {
    return {
      status: "live_model",
      reason_code: "live_model_verified",
      real_home_forbidden: true,
      checked_env_vars: PRE_115_117_LIVE_MODEL_CHECKED_ENV_VARS,
      note: "Live-model observations supplied for gate evaluation.",
    };
  }
  if (executionKind === "unrun") return PRE_115_117_LIVE_MODEL_STATUS;
  return {
    status: "simulated",
    reason_code: "simulated_only",
    real_home_forbidden: true,
    checked_env_vars: PRE_115_117_LIVE_MODEL_CHECKED_ENV_VARS,
    note: `Run execution kind "${executionKind}" is non-live and cannot clear the pre-115/117 readiness gate.`,
  };
}

/**
 * Evaluate the hard pre-115/117 readiness gate over frozen SKL-17 and 91-3 observations.
 * Returns `status: "blocked"` whenever live-model evidence is absent or any required threshold fails.
 */
export function evaluatePre115117ReadinessGate(input: Pre115117ReadinessGateInput): Pre115117ReadinessGateResult {
  const thresholds = input.thresholds ?? PRE_115_117_GATE_THRESHOLDS;
  const skl17 = scoreSkl17Bank(input.skl17_observations);
  const cui91_3 = scoreCui91_3Bank(
    input.cui91_3_observations,
    input.cui91_3_recorded_non_informative_paragraphs !== undefined
      ? { recorded_non_informative_paragraphs: input.cui91_3_recorded_non_informative_paragraphs }
      : undefined,
  );
  const live_model_status = liveStatusFor(input.execution_kind);
  const blocking_reasons: Pre115117GateBlockingReason[] = [];

  if (thresholds.require_live_model && input.execution_kind !== "live_model") {
    blocking_reasons.push({
      code: "live_model_required",
      measured: input.execution_kind,
      required: "live_model",
      message: live_model_status.note,
    });
  }

  if (skl17.observed_cases < thresholds.skl17_required_cases || skl17.missing_sample_ids.length > 0) {
    blocking_reasons.push({
      code: "skl17_incomplete",
      measured: skl17.observed_cases,
      required: thresholds.skl17_required_cases,
      message: `SKL-17 coverage incomplete: ${skl17.observed_cases}/${thresholds.skl17_required_cases} cases observed.`,
    });
  }
  if (skl17.pass_rate < thresholds.skl17_min_pass_rate) {
    blocking_reasons.push({
      code: "skl17_pass_rate_below_threshold",
      measured: skl17.pass_rate,
      required: thresholds.skl17_min_pass_rate,
      message: `SKL-17 pass rate ${skl17.passed_count}/${skl17.total_cases} is below required ${thresholds.skl17_min_pass_rate}.`,
    });
  }
  if (skl17.receipts_valid_rate < thresholds.skl17_min_receipts_valid_rate) {
    blocking_reasons.push({
      code: "skl17_receipts_below_threshold",
      measured: skl17.receipts_valid_rate,
      required: thresholds.skl17_min_receipts_valid_rate,
      message: `SKL-17 valid receipt rate ${skl17.receipts_valid_count}/${skl17.total_cases} is below required ${thresholds.skl17_min_receipts_valid_rate}.`,
    });
  }
  if (skl17.language_mismatch_count > thresholds.skl17_max_language_mismatches) {
    blocking_reasons.push({
      code: "skl17_language_mismatch",
      measured: skl17.language_mismatch_count,
      required: thresholds.skl17_max_language_mismatches,
      message: `SKL-17 recorded ${skl17.language_mismatch_count} prompt/response language mismatch(es).`,
    });
  }

  if (cui91_3.missing_sample_ids.length > 0 || cui91_3.unknown_case_count > 0) {
    blocking_reasons.push({
      code: "cui91_3_incomplete",
      measured: cui91_3.observed_cases,
      required: cui91_3.total_cases,
      message: `91-3 coverage incomplete: ${cui91_3.observed_cases}/${cui91_3.total_cases} cases observed (${cui91_3.unknown_case_count} unknown).`,
    });
  }
  if (cui91_3.core_trials < thresholds.cui91_3_required_core_trials) {
    blocking_reasons.push({
      code: "cui91_3_core_trials_insufficient",
      measured: cui91_3.core_trials,
      required: thresholds.cui91_3_required_core_trials,
      message: `91-3 core trials ${cui91_3.core_trials} below required ${thresholds.cui91_3_required_core_trials}.`,
    });
  }
  if (cui91_3.core_usable_rate < thresholds.cui91_3_min_core_usable_rate) {
    blocking_reasons.push({
      code: "cui91_3_core_usable_below_threshold",
      measured: cui91_3.core_usable_rate,
      required: thresholds.cui91_3_min_core_usable_rate,
      message: `91-3 core usable rate ${cui91_3.core_usable}/${cui91_3.core_trials} is below required ${thresholds.cui91_3_min_core_usable_rate}.`,
    });
  }
  if (cui91_3.weekly_report_usable_rate < thresholds.cui91_3_min_weekly_report_usable_rate) {
    blocking_reasons.push({
      code: "cui91_3_weekly_report_below_threshold",
      measured: cui91_3.weekly_report_usable_rate,
      required: thresholds.cui91_3_min_weekly_report_usable_rate,
      message: `91-3 weekly report usable rate ${cui91_3.weekly_report_usable}/${cui91_3.weekly_report_trials} is below required ${thresholds.cui91_3_min_weekly_report_usable_rate}.`,
    });
  }
  if (
    thresholds.cui91_3_require_600px_weekly_report_usable &&
    (!cui91_3.weekly_report_600px_observed || cui91_3.weekly_report_600px_usable < cui91_3.weekly_report_600px_trials)
  ) {
    blocking_reasons.push({
      code: "cui91_3_600px_weekly_report_unusable",
      measured: `${cui91_3.weekly_report_600px_usable}/${cui91_3.weekly_report_600px_trials}`,
      required: "100% usable",
      message: "91-3 600px split-pane weekly report did not produce a usable draft with verifiable citations.",
    });
  }
  if (cui91_3.total_wrong > thresholds.cui91_3_max_wrong) {
    blocking_reasons.push({
      code: "cui91_3_wrong_outputs_present",
      measured: cui91_3.total_wrong,
      required: thresholds.cui91_3_max_wrong,
      message: `91-3 recorded ${cui91_3.total_wrong} wrong output(s), exceeding limit ${thresholds.cui91_3_max_wrong}.`,
    });
  }
  if (cui91_3.total_non_informative_paragraphs > thresholds.cui91_3_max_non_informative_paragraphs) {
    blocking_reasons.push({
      code: "cui91_3_non_informative_paragraphs_present",
      measured: cui91_3.total_non_informative_paragraphs,
      required: thresholds.cui91_3_max_non_informative_paragraphs,
      message: `91-3 recorded ${cui91_3.total_non_informative_paragraphs} non-informative paragraph(s), exceeding limit ${thresholds.cui91_3_max_non_informative_paragraphs}.`,
    });
  }

  const ready = blocking_reasons.length === 0;
  return {
    gate_id: "pre-115-117-readiness",
    decision_ref: "3C #24 (S4-8B-P1-02/03)",
    target_batches: ["115", "117"],
    status: ready ? "ready" : "blocked",
    ready,
    execution_kind: input.execution_kind,
    revision: input.revision ?? null,
    model_id: input.model_id ?? null,
    live_model_status,
    thresholds,
    blocking_reasons,
    skl17,
    cui91_3,
    evidence_refs: [SKL17_EVIDENCE_PATH, CUI91_3_EVIDENCE_PATH],
  };
}

/**
 * Frozen baseline readiness record before any live-model HEAD rerun occurs.
 * Batches 115 and 117 remain hard-blocked until a live-model rerun satisfies all thresholds.
 */
export const PRE_115_117_BASELINE_GATE_RECORD: Pre115117ReadinessGateResult = evaluatePre115117ReadinessGate({
  execution_kind: "unrun",
  revision: CUI91_3_BASELINE_COMMIT,
  model_id: "MiniMax-M3 / minimax-m4 (historical baselines)",
  skl17_observations: SKL17_BASELINE_OBSERVATIONS,
  cui91_3_observations: CUI91_3_BASELINE_OBSERVATIONS,
  cui91_3_recorded_non_informative_paragraphs: CUI91_3_BASELINE_SUMMARY.non_informative_paragraphs,
});
