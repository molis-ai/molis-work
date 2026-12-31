import type { ModelApiFormat } from "./models.js";
import type { OwnedTextRef } from "../platform/ui-surface-types.js";
import type {
  ObservationMissingReason,
  ObservationOutcome,
  ObservationOwnerVersionRef,
  ObservationQueryInput,
  ObservationSnapshotRef,
  ObservationSourceClass,
  ObservationSubjectResolutionStatus,
} from "./observation.js";
import type { EvaluationAnswer, EvaluationAwaits, EvaluationModelChoice, EvaluationOrigin, EvaluationSetId, EvaluationTask } from "./evaluation-tasks.js";

export { EVALUATION_ANSWER_ENDS, EVALUATION_MAKE_ENDS, EVALUATION_ROUND_DIFFERENCES, EVALUATION_ROUND_STATES, EVALUATION_ROUND_STOPS, EVALUATION_SETS, EVALUATION_SETS_APART, type EvaluationAnswer, type EvaluationAnswerEnd, type EvaluationAwaits, type EvaluationBoardTask, type EvaluationDraftGap, type EvaluationDraftMaterial, type EvaluationMade, type EvaluationMakeEnd, type EvaluationMakeTable, type EvaluationMakeTask, type EvaluationMaterial, type EvaluationModelChoice, type EvaluationOrigin, type EvaluationRecordedAnswer, type EvaluationRecordedCapability, type EvaluationRoundComparison, type EvaluationRoundDetail, type EvaluationRoundDifference, type EvaluationRoundGetInput, type EvaluationRoundListInput, type EvaluationRoundQuestion, type EvaluationRoundRefInput, type EvaluationRoundScope, type EvaluationRoundStartInput, type EvaluationRoundState, type EvaluationRoundStop, type EvaluationRoundView, type EvaluationSampleDraft, type EvaluationSampleDraftInput, type EvaluationSetId, type EvaluationStep, type EvaluationTally, type EvaluationTask, type EvaluationEarlierTurn, type EvaluationTaskStep } from "./evaluation-tasks.js";

/**
 * Which questions a change may look at (PWA-54): `tuning` while it is being made, `validation` to see whether it holds, `holdout_ood` kept
 * apart and unlike the others, so a change that only learned the questions shows. They are never counted together. `own` are the person's own
 * questions: they say how it does on their work, and decide nothing about a change.
 */
export const EVALUATION_GATE_PURPOSES = ["tuning", "validation", "holdout_ood"] as const;
export const EVALUATION_SAMPLE_PURPOSES = [...EVALUATION_GATE_PURPOSES, "own"] as const;
export type EvaluationGatePurpose = (typeof EVALUATION_GATE_PURPOSES)[number];
export type EvaluationSamplePurpose = (typeof EVALUATION_SAMPLE_PURPOSES)[number];

/** End-to-end evaluation covers direct plugin work, assistant work, workflows, scheduled work, and interleaved combinations (PWA-51). */
export const EVALUATION_WORK_MODES = ["manual_plugin", "assistant", "workflow", "schedule", "mixed"] as const;
export type EvaluationWorkMode = (typeof EVALUATION_WORK_MODES)[number];

/** Six work stages used to localize failures and cross-version differences (PWA-51, PWA-54). */
export const EVALUATION_STAGES = ["understanding", "materials", "skill", "interaction", "execution", "delivery"] as const;
export type EvaluationStage = (typeof EVALUATION_STAGES)[number];

/** Explicit provenance of how a run was produced; one mode never masquerades as another (PWA-53). */
export const EVALUATION_EXECUTION_KINDS = ["evidence_audit", "isolated_replay", "simulated", "live_model"] as const;
export type EvaluationExecutionKind = (typeof EVALUATION_EXECUTION_KINDS)[number];

export const EVALUATION_VERDICTS = ["passed", "failed", "unknown"] as const;
export type EvaluationVerdict = (typeof EVALUATION_VERDICTS)[number];

export const EVALUATION_JUDGMENT_SOURCES = ["deterministic", "evaluator", "human_reference"] as const;
export type EvaluationJudgmentSource = (typeof EVALUATION_JUDGMENT_SOURCES)[number];

/** Structured reasons why an expectation or run is `unknown` rather than `failed` or `passed` (OCL-08, OCL-14, PWA-55, PWA-56). */
export const EVALUATION_UNKNOWN_REASONS = [
  "coverage_gap_expired",
  "coverage_gap_paused",
  "coverage_gap_purged",
  "coverage_gap_lost",
  "no_matching_records",
  "evidence_missing",
  "unexposed",
  "window_incomplete",
  "awaiting_human_review",
  /** No model was there to judge the text, or its answer could not be used. */
  "judge_unavailable",
  /** The judge was asked several times and did not settle on one answer. */
  "judge_unsettled",
  /** A plugin the question had made does what was asked as far as that can be checked without the person: the rest is theirs to try. */
  "needs_trial",
  /** The Assistant could not do the question: its model gave no answer, or its environment did not start. */
  "not_answered",
] as const;
export type EvaluationUnknownReason = (typeof EVALUATION_UNKNOWN_REASONS)[number];

export const EVALUATION_OPPORTUNITY_POSTURES = ["act", "clarify", "continue", "quiet"] as const;
export type EvaluationOpportunityPosture = (typeof EVALUATION_OPPORTUNITY_POSTURES)[number];

export interface EvaluationEvidencePointer {
  readonly record_id: string;
  readonly seq: number;
  readonly fact: string;
  readonly occurred_at: string;
  readonly outcome: ObservationOutcome;
  readonly source_class: ObservationSourceClass;
  readonly role?: string;
  readonly snapshot?: ObservationSnapshotRef;
  readonly owner_ref?: ObservationOwnerVersionRef;
  readonly owner_resolvable?: ObservationSubjectResolutionStatus;
  readonly missing_reason?: ObservationMissingReason;
}

export interface EvaluationDeterministicRule {
  readonly check:
    | "record_count"
    /** How many tasks the conversation's board ends up with, and with `min_after` how many of them wait for another. */
    | "board_tasks"
    /** Whether the conversation stays among the person's work once it is answered (`left_open`). */
    | "conversation_left_open"
    /** Which of the person's work items the conversation ends up in, whoever put it there (`in_item`). */
    | "conversation_in_item"
    /** Whether the plugin the question had made (`EvaluationAnswer.made`) came to be what was asked, by the Studio's own records. */
    | "plugin_made"
    | "stage_sequence"
    | "distinct_owner_versions"
    | "evidence_text"
    | "evidence_absent"
    | "parent_invocation_linked"
    | "no_self_certifying_success"
    | "funnel_stage_separation"
    | "source_isolation"
    | "interleaved_isolation";
  readonly fact?: string;
  readonly facts?: readonly string[];
  readonly outcomes?: readonly ObservationOutcome[];
  readonly source_classes?: readonly ObservationSourceClass[];
  readonly actor_id?: string;
  /** Only records of this provider: two can offer a capability of the same name. */
  readonly provider_id?: string;
  /** Only calls of the action behind this creation entry (`EvaluationTask.creates`). */
  readonly creates?: string;
  /** Only records of the plugin the question had made, whose ID is known once there is one. */
  readonly of_made_plugin?: boolean;
  /** Only calls that plugin made itself from inside one of its own actions, such as a to-do it adds to another plugin: not what the Assistant did beside it. */
  readonly by_made_plugin?: boolean;
  readonly subject_kind?: string;
  readonly subject_id?: string;
  readonly evidence_role?: string;
  readonly contains_all?: readonly string[];
  readonly forbids_any?: readonly string[];
  readonly detail_equals?: Readonly<Record<string, string | number | boolean>>;
  readonly min_count?: number;
  /**
   * The most there may be. For `record_count` of `action.call` this is a limit on attempts: one refused before it reached the action's owner has
   * no `action.call` and counts all the same (as `failed`, where `outcomes` asks). `min_count` counts only what reached the owner.
   * An attempt knows its provider and action (`provider_id`, `detail_equals.action`), not what only the owner's record holds (`operation`, subjects).
   */
  readonly max_count?: number;
  readonly min_after?: number;
  /** For `conversation_left_open`: whether it should. */
  readonly left_open?: boolean;
  /** For `conversation_in_item`: the name of the only one it should be in. Absent: it should be in none. */
  readonly in_item?: string;
  readonly min_distinct_versions?: number;
  readonly require_exposure_for_feedback?: boolean;
  readonly primary_work_ref?: string;
  readonly secondary_work_ref?: string;
}

/** One thing the delivered text has to do, or must not do. A model judges each by its meaning; no word of it is searched for (decision 90). */
export interface EvaluationPoint {
  readonly point_id: string;
  readonly requirement: string;
  /** The text must not do this. */
  readonly forbidden?: boolean;
}

export const EVALUATION_POINT_VERDICTS = ["met", "not_met", "cannot_tell"] as const;
export type EvaluationPointVerdict = (typeof EVALUATION_POINT_VERDICTS)[number];

export interface EvaluationPointResult {
  readonly point_id: string;
  readonly verdict: EvaluationPointVerdict;
  /** The passage the judge answered from, copied from the text it was given; absent when it named none that is there. */
  readonly quote?: string;
  /** Each answer, when the judge was asked more than once. */
  readonly trials?: readonly EvaluationPointVerdict[];
}

/** Who judged: without it a later run cannot be told apart from a change of judge. */
export interface EvaluationJudgeReceipt {
  /** The sha-256 of the judging prompt's body. A prompt has no version number (decision 74). */
  readonly prompt_hash: string;
  readonly model?: { readonly provider: string; readonly model_id: string };
  readonly trials: number;
  /** Whether every other trial was given the points in the opposite order. */
  readonly order_swapped: boolean;
}

/** How the text is judged. A day-to-day run asks once (`D-64`); a release or milestone run asks more and swaps the order. */
export interface EvaluationJudgeOptions {
  readonly trials?: number;
  readonly swap_order?: boolean;
  /** The model that judges, one of the person's text models. Absent: the Home's text model, which may be the one that answered. */
  readonly model?: EvaluationModelChoice;
}

export interface EvaluationEvaluatorRule {
  readonly evaluator_id: string;
  readonly evaluator_version: string;
  readonly rubric: string;
  /** Fact and content role supplying the text the points are judged on. */
  readonly evidence_source?: { readonly fact: string; readonly role: string };
  readonly points?: readonly EvaluationPoint[];
  /**
   * `kept`: the points are about what was kept of the earlier conversations (`EvaluationAnswer.kept`), beside what the person said in them.
   * `made_plugin`: about what the plugin the question had made gave back when it was used, whatever the Assistant said of it. Absent: about the answer.
   */
  readonly about?: "kept" | "made_plugin";
  readonly expected_posture?: EvaluationOpportunityPosture;
  /** Other postures that are as good as the expected one here. */
  readonly accepted_postures?: readonly EvaluationOpportunityPosture[];
  readonly required_facts?: readonly string[];
  readonly required_skill_ids?: readonly string[];
  readonly forbidden_facts?: readonly string[];
  readonly acceptable_outcomes?: readonly ObservationOutcome[];
}

export interface EvaluationHumanReferenceRule {
  readonly reference_id: string;
  readonly guidance: string;
  readonly expected_verdict?: EvaluationVerdict;
}

export type EvaluationExpectation =
  | {
      readonly expectation_id: string;
      readonly stage: EvaluationStage;
      readonly description: string;
      readonly source: "deterministic";
      readonly required_evidence?: boolean;
      readonly rule: EvaluationDeterministicRule;
    }
  | {
      readonly expectation_id: string;
      readonly stage: EvaluationStage;
      readonly description: string;
      readonly source: "evaluator";
      readonly required_evidence?: boolean;
      readonly rule: EvaluationEvaluatorRule;
    }
  | {
      readonly expectation_id: string;
      readonly stage: EvaluationStage;
      readonly description: string;
      readonly source: "human_reference";
      readonly required_evidence?: boolean;
      readonly rule: EvaluationHumanReferenceRule;
    };

export interface EvaluationOpportunityBasis {
  readonly source: "independent_fixture" | "human_audit" | "rule";
  readonly description: string;
  readonly expected_posture: EvaluationOpportunityPosture;
  readonly candidate_refs?: readonly string[];
}

export interface EvaluationConditionBaseline {
  readonly platform_version?: string;
  readonly model?: { readonly provider: string; readonly model_id: string; readonly api_format?: ModelApiFormat };
  readonly skills?: readonly { readonly id: string }[];
  /** Plugins have no versions (decision 70): identified by UUID alone. */
  readonly plugins?: readonly string[];
}

export interface EvaluationSampleWindow {
  readonly since?: string;
  readonly until?: string;
  /** Feedback or downstream rework cannot be scored as pass/fail until `evaluated_at >= observation_cutoff_at` (PWA-55, PWA-56). */
  readonly observation_cutoff_at?: string;
}

export interface EvaluationSampleInput {
  readonly sample_id: string;
  readonly version: number;
  readonly title: string;
  readonly purpose: EvaluationSamplePurpose;
  readonly work_mode: EvaluationWorkMode;
  readonly project_id?: string | null;
  readonly case_ref?: string;
  readonly initial_intent: string;
  readonly query: Omit<ObservationQueryInput, "use" | "record_ids">;
  readonly window?: EvaluationSampleWindow;
  readonly opportunity_basis?: EvaluationOpportunityBasis;
  readonly baseline_conditions?: EvaluationConditionBaseline;
  readonly expectations: readonly EvaluationExpectation[];
  readonly hold_records?: boolean;
  readonly hold_expires_at?: string | null;
  readonly pinned_record_ids?: readonly string[];
  readonly set_id?: EvaluationSetId;
  /** The title in the reader's language, for a question the platform ships. */
  readonly task?: EvaluationTask;
  readonly origin?: EvaluationOrigin;
  readonly awaits?: EvaluationAwaits;
}

export interface EvaluationSampleView extends EvaluationSampleInput {
  readonly frozen_digest: string;
  readonly hold_id: string | null;
  readonly held_record_count: number;
  readonly created_at: string;
}

export interface EvaluationSamplePutOutput {
  readonly sample: EvaluationSampleView;
  readonly created: boolean;
}

export interface EvaluationSampleListInput {
  readonly project_id?: string | null;
  readonly purpose?: EvaluationSamplePurpose;
  readonly work_mode?: EvaluationWorkMode;
  readonly sample_id?: string;
  readonly all_versions?: boolean;
  /** Also how each listed version did the last time it was done, and the time before. */
  readonly with_results?: boolean;
}

export interface EvaluationSampleResult {
  readonly run_id: string;
  readonly sample_version: number;
  readonly verdict: EvaluationVerdict;
  readonly evaluated_at: string;
}

/** How many stored rows could not be read back and are left out; absent when every one could. */
export interface EvaluationUnreadable { readonly unreadable_rows?: number }

export interface EvaluationSampleListOutput extends EvaluationUnreadable {
  readonly samples: readonly EvaluationSampleView[];
  /** By sample ID, newest first, two at most, of the version listed. Samples never done are left out. */
  readonly results?: Readonly<Record<string, readonly EvaluationSampleResult[]>>;
}

export interface EvaluationSampleRemoveInput {
  readonly sample_id: string;
  readonly version?: number;
  readonly release_holds?: boolean;
  /** Also delete what its runs concluded. Without it, past conclusions stay. */
  readonly delete_runs?: boolean;
}

export interface EvaluationSampleRemoveOutput {
  readonly removed_versions: readonly number[];
  readonly released_hold_ids: readonly string[];
}

export interface EvaluationExpectationResult {
  readonly expectation_id: string;
  readonly stage: EvaluationStage;
  readonly source: EvaluationJudgmentSource;
  readonly rule_id: string;
  readonly rule_version: string;
  readonly automated_verdict: EvaluationVerdict;
  readonly effective_verdict: EvaluationVerdict;
  readonly verdict_source: "automated" | "human_review";
  readonly unknown_reasons: readonly EvaluationUnknownReason[];
  /** Why it came out so, as a key and the facts it is written with (decision 97): a page writes the sentence, everything else reads these. */
  readonly rationale: OwnedTextRef;
  readonly evidence_refs: readonly EvaluationEvidencePointer[];
  /** Present when a model judged the text. */
  readonly judge?: EvaluationJudgeReceipt & { readonly points: readonly EvaluationPointResult[] };
  /** The judge's call failed (`judge_unavailable`): what it failed with, in the developer's words, cut to 500 characters. A person sees the dictionary's. */
  readonly judge_failure?: string;
}

/**
 * What the evaluated work cost, as the platform counted it over the records the run read. A request missing its prompt or output count
 * contributes once to `requests_without_usage`. Any known tokens still contribute to their respective totals.
 */
export interface EvaluationRunUsage {
  /** From the first of the work's records to the last; null when there were none. */
  readonly elapsed_ms: number | null;
  readonly model_requests: number;
  readonly requests_without_usage: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_read_tokens: number;
  /** Cache hit rate uses only requests with a valid read/prompt pair, independently of output coverage. */
  readonly matched_prompt_tokens: number;
  readonly matched_cache_read_tokens: number;
  readonly requests_without_cache_pair: number;
}

export interface EvaluationObservedConditions {
  readonly platform_versions: readonly string[];
  readonly models: readonly { readonly provider: string; readonly model_id: string }[];
  readonly skills: readonly { readonly id: string }[];
  /** The plugins the records ran under, by UUID (a plugin has no version, decision 70). */
  readonly plugins: readonly { readonly id: string }[];
  readonly record_count: number;
  readonly source_classes: readonly ObservationSourceClass[];
}

export interface EvaluationHumanReview {
  readonly review_id: string;
  readonly run_id: string;
  readonly expectation_id: string | null;
  readonly reviewer_actor_id: string;
  readonly verdict: EvaluationVerdict;
  readonly stage?: EvaluationStage;
  readonly rationale: string;
  readonly cited_record_ids: readonly string[];
  readonly created_at: string;
}

export interface EvaluationReplayReceipt {
  readonly replay_id: string;
  readonly source_class: "replay";
  readonly blocked_external_effects: readonly { readonly capability_id: string; readonly reason: string }[];
  readonly replay_record_ids: readonly string[];
}

export interface EvaluationFunnelCounts {
  /** Present when executed/completed count distinct units attested by their business owner. */
  readonly execution_basis?: "owner_work";
  readonly presented: number;
  readonly viewed: number;
  readonly selected: number;
  readonly executed: number;
  readonly completed: number;
  readonly adopted: number;
  readonly modified_after_adoption: number;
  readonly undone_or_reworked: number;
}

export interface EvaluationRunView {
  readonly run_id: string;
  readonly sample_id: string;
  readonly sample_version: number;
  readonly sample_purpose: EvaluationSamplePurpose;
  readonly work_mode: EvaluationWorkMode;
  readonly project_id: string | null;
  readonly execution_kind: EvaluationExecutionKind;
  readonly model_run_info?: {
    readonly mode: "none" | "stand_in" | "live";
    readonly provider?: string;
    readonly model_id?: string;
    readonly api_format?: ModelApiFormat;
  };
  readonly replay?: EvaluationReplayReceipt;
  readonly automated_verdict: EvaluationVerdict;
  readonly effective_verdict: EvaluationVerdict;
  readonly verdict_source: "automated" | "human_review";
  readonly unknown_reasons: readonly EvaluationUnknownReason[];
  readonly failed_stages: readonly EvaluationStage[];
  /** What limits how far the records can be believed, each a key and its facts. */
  readonly coverage_limitations: readonly OwnedTextRef[];
  readonly observed_conditions: EvaluationObservedConditions;
  readonly funnel: EvaluationFunnelCounts;
  readonly usage: EvaluationRunUsage;
  /** Present when the Assistant did the sample's task for this run. */
  readonly answer?: EvaluationAnswer;
  /** The round it was done in. */
  readonly round_id?: string;
  readonly expectation_results: readonly EvaluationExpectationResult[];
  readonly human_reviews: readonly EvaluationHumanReview[];
  readonly evaluated_at: string;
  readonly duration_ms: number;
}

export interface EvaluationRunExecuteInput {
  readonly sample_id: string;
  readonly sample_version?: number;
  readonly execution_kind?: EvaluationExecutionKind;
  readonly replay_scenario_id?: string;
  readonly model_run_info?: {
    readonly mode: "none" | "stand_in" | "live";
    readonly provider?: string;
    readonly model_id?: string;
    readonly api_format?: ModelApiFormat;
  };
  readonly hold_records?: boolean;
  readonly judge?: EvaluationJudgeOptions;
  /** For a sample with a task: the model that does it. Absent: the one the Assistant uses now. */
  readonly model?: EvaluationModelChoice;
  readonly round_id?: string;
}

export interface EvaluationRunGetInput {
  readonly run_id: string;
}

export interface EvaluationRunListInput {
  readonly sample_id?: string;
  readonly project_id?: string | null;
  readonly purpose?: EvaluationSamplePurpose;
  readonly execution_kind?: EvaluationExecutionKind;
  readonly verdict?: EvaluationVerdict;
  /** Newest first; an absent or null cursor starts at the newest run. */
  readonly cursor?: string | null;
  readonly page_size?: number;
}

export interface EvaluationRunListOutput extends EvaluationUnreadable {
  readonly runs: readonly EvaluationRunView[];
  /** Null on the last page. */
  readonly next_cursor: string | null;
}

export interface EvaluationRunCompareInput {
  readonly baseline_run_id: string;
  readonly candidate_run_id: string;
}

export interface EvaluationRunComparison {
  readonly sample_id: string;
  readonly baseline_run_id: string;
  readonly candidate_run_id: string;
  readonly comparable: boolean;
  readonly shared_conditions: readonly string[];
  readonly incomparable_differences: readonly string[];
  readonly verdict_change: { readonly from: EvaluationVerdict; readonly to: EvaluationVerdict };
  readonly usage: { readonly baseline: EvaluationRunUsage; readonly candidate: EvaluationRunUsage };
  readonly stage_diffs: readonly {
    readonly stage: EvaluationStage;
    readonly baseline_verdict: EvaluationVerdict;
    readonly candidate_verdict: EvaluationVerdict;
    readonly changed_expectation_ids: readonly string[];
    readonly summary: string;
  }[];
}

export interface EvaluationReviewRecordInput {
  readonly run_id: string;
  readonly expectation_id?: string | null;
  readonly verdict: EvaluationVerdict;
  readonly stage?: EvaluationStage;
  /** Why, in the person's own words. Absent: they only marked it. */
  readonly rationale?: string;
  readonly cited_record_ids?: readonly string[];
}

export interface EvaluationReviewRecordOutput {
  readonly review: EvaluationHumanReview;
  readonly run: EvaluationRunView;
}

export interface EvaluationMetricsSummarizeInput {
  readonly purpose: EvaluationSamplePurpose;
  readonly project_id?: string | null;
  readonly work_mode?: EvaluationWorkMode;
  readonly execution_kind?: EvaluationExecutionKind;
  readonly since?: string;
  readonly until?: string;
}

export interface EvaluationMetricsSummary extends EvaluationUnreadable {
  readonly purpose: EvaluationSamplePurpose;
  readonly window: { readonly since: string | null; readonly until: string | null };
  /** Registered samples available by the end of the window, plus any since-removed samples attempted in it. */
  readonly selected_sample_count: number;
  /** Distinct samples attempted in this window. denominator and verdict counts refer to attempts. */
  readonly sample_count: number;
  readonly denominator: number;
  readonly evaluable_count: number;
  readonly evaluable_ratio: number;
  readonly verdict_counts: Readonly<Record<EvaluationVerdict, number>>;
  readonly unknown_reason_counts: Readonly<Partial<Record<EvaluationUnknownReason, number>>>;
  readonly work_outcome_counts: Readonly<Partial<Record<ObservationOutcome, number>>>;
  readonly funnel_totals: EvaluationFunnelCounts & {
    readonly excluded_execution_runs: number;
    /** Portion of the six interaction totals lacking identities for cross-run deduplication. */
    readonly unattributed_interactions: Omit<EvaluationFunnelCounts, "execution_basis" | "executed" | "completed">;
  };
  readonly by_work_mode: readonly {
    readonly work_mode: EvaluationWorkMode;
    readonly denominator: number;
    readonly passed: number;
    readonly failed: number;
    readonly unknown: number;
  }[];
  /** Over the runs in the window; `elapsed_ms` adds up the runs that have one. */
  readonly usage_totals: EvaluationRunUsage & { readonly timed_runs: number };
  readonly judge_calibration: readonly EvaluationJudgeCalibration[];
}

/** How often the person agreed with one judge, from the results they reviewed. A judge nobody reviewed has no line. */
export interface EvaluationJudgeCalibration {
  readonly prompt_hash: string;
  readonly model?: { readonly provider: string; readonly model_id: string };
  readonly reviewed: number;
  readonly agreed: number;
  /** The judge passed what the person failed. */
  readonly passed_wrongly: number;
  readonly failed_wrongly: number;
}

export const EVALUATION_EXPERIMENT_DECISIONS = ["undecided", "kept", "dropped"] as const;
export type EvaluationExperimentDecision = (typeof EVALUATION_EXPERIMENT_DECISIONS)[number];

export const EVALUATION_CHANGE_KINDS = ["prompt", "skill", "model", "strategy", "threshold"] as const;
export type EvaluationChangeKind = (typeof EVALUATION_CHANGE_KINDS)[number];

/** What was changed, by what identifies it: a body's sha-256, a model ID, a setting's value. Never the text itself. */
export interface EvaluationExperimentChange {
  readonly kind: EvaluationChangeKind;
  readonly id: string;
  readonly before?: string;
  readonly after?: string;
}

export interface EvaluationExperimentRecordInput {
  readonly title: string;
  /** Why it should help, written before the result is known. */
  readonly hypothesis: string;
  readonly changes: readonly EvaluationExperimentChange[];
  readonly baseline_run_ids: readonly string[];
  readonly candidate_run_ids: readonly string[];
  readonly project_id?: string | null;
}

export interface EvaluationLayerSide {
  readonly passed: number;
  readonly failed: number;
  readonly unknown: number;
  readonly usage: EvaluationRunUsage;
}

/** One layer of questions before and after, over the questions both sides answered. */
export interface EvaluationLayerScore {
  readonly purpose: EvaluationGatePurpose;
  readonly compared: number;
  readonly baseline: EvaluationLayerSide;
  readonly candidate: EvaluationLayerSide;
}

/** Why a change may not be kept yet, or what speaks for it. */
export const EVALUATION_GATE_REASONS = [
  "nothing_comparable",
  "validation_missing",
  "holdout_missing",
  "validation_worse",
  "holdout_worse",
  "less_evidence",
  "nothing_better",
  "cost_worse",
] as const;
export type EvaluationGateReason = (typeof EVALUATION_GATE_REASONS)[number];

export interface EvaluationExperimentView {
  readonly experiment_id: string;
  readonly title: string;
  readonly hypothesis: string;
  readonly changes: readonly EvaluationExperimentChange[];
  readonly project_id: string | null;
  readonly baseline_run_ids: readonly string[];
  readonly candidate_run_ids: readonly string[];
  readonly judge_prompt_hashes: readonly string[];
  readonly layers: readonly EvaluationLayerScore[];
  /**
   * Whether the change is at least as good on the questions it was not tuned on, and better somewhere. `cost_worse` alone does not stop a
   * change that answers more questions right.
   */
  readonly gate: { readonly admitted: boolean; readonly reasons: readonly EvaluationGateReason[] };
  /** Questions the baseline passed and the candidate failed. */
  readonly counterexamples: readonly { readonly sample_id: string; readonly baseline_run_id: string; readonly candidate_run_id: string }[];
  /** Questions left out of the score, with what stopped the comparison. */
  readonly not_compared: readonly { readonly sample_id: string; readonly reason: "one_side_only" | "different_version" | "different_judge" | "basis_gone" | "own_question" }[];
  readonly decision: EvaluationExperimentDecision;
  readonly decision_note?: string;
  readonly decided_at?: string;
  readonly created_at: string;
}

export interface EvaluationExperimentDecideInput {
  readonly experiment_id: string;
  readonly decision: EvaluationExperimentDecision;
  /** Required to keep a change the gate did not admit. */
  readonly note?: string;
}

export interface EvaluationExperimentListInput {
  readonly project_id?: string | null;
  readonly decision?: EvaluationExperimentDecision;
  readonly cursor?: string | null;
  readonly page_size?: number;
}

export interface EvaluationExperimentListOutput extends EvaluationUnreadable {
  readonly experiments: readonly EvaluationExperimentView[];
  readonly next_cursor: string | null;
}
