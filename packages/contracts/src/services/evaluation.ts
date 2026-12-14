import type { ActionDefinition } from "../platform/actions.js";
import { inputSchemaFor } from "../platform/action-input.js";
import { objectSchema } from "../platform/object-schema.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES } from "../platform/refresh.js";
import { ALL_MODEL_API_FORMATS } from "../modules/model-providers.js";
import {
  OBSERVATION_OUTCOMES,
  OBSERVATION_QUERY_FIELDS,
  OBSERVATION_SOURCE_CLASSES,
} from "./observation-types.js";
import {
  EVALUATION_EXECUTION_KINDS,
  EVALUATION_OPPORTUNITY_POSTURES,
  EVALUATION_SAMPLE_PURPOSES,
  EVALUATION_STAGES,
  EVALUATION_UNKNOWN_REASONS,
  EVALUATION_VERDICTS,
  EVALUATION_WORK_MODES,
  type EvaluationMetricsSummarizeInput,
  type EvaluationMetricsSummary,
  type EvaluationReviewRecordInput,
  type EvaluationReviewRecordOutput,
  type EvaluationRunCompareInput,
  type EvaluationRunComparison,
  type EvaluationRunExecuteInput,
  type EvaluationRunGetInput,
  type EvaluationRunListInput,
  type EvaluationRunListOutput,
  type EvaluationRunView,
  type EvaluationSampleInput,
  type EvaluationSampleListInput,
  type EvaluationSampleListOutput,
  type EvaluationSamplePutOutput,
  type EvaluationSampleRemoveInput,
  type EvaluationSampleRemoveOutput,
} from "./evaluation-types.js";

export * from "./evaluation-types.js";

export const EVALUATION_PROVIDER_ID = "system.evaluation";

/** The revision of Evaluation's own rules (deterministic checks and human-reference guidance): the `rule_version` of their results. */
export const EVALUATION_RULES_REVISION = 1;

const token = { type: "string", minLength: 1 } as const;
const nullableToken = { type: ["string", "null"] } as const;
const shortText = { type: "string", minLength: 1 } as const;

const QUERY_FILTER_SCHEMA = objectSchema(OBSERVATION_QUERY_FIELDS, []);

const DETERMINISTIC_RULE_SCHEMA = objectSchema({
  check: {
    enum: [
      "record_count",
      "stage_sequence",
      "distinct_owner_versions",
      "evidence_text",
      "evidence_absent",
      "parent_invocation_linked",
      "no_self_certifying_success",
      "funnel_stage_separation",
      "source_isolation",
      "interleaved_isolation",
    ],
  },
  fact: token,
  facts: { type: "array", items: token },
  outcomes: { type: "array", items: { enum: OBSERVATION_OUTCOMES } },
  source_classes: { type: "array", items: { enum: OBSERVATION_SOURCE_CLASSES } },
  actor_id: token,
  subject_kind: token,
  subject_id: token,
  evidence_role: token,
  contains_all: { type: "array", items: shortText },
  forbids_any: { type: "array", items: shortText },
  detail_equals: {
    type: "object",
    additionalProperties: { type: ["string", "number", "boolean"] },
  },
  min_count: { type: "integer", minimum: 0 },
  max_count: { type: "integer", minimum: 0 },
  min_distinct_versions: { type: "integer", minimum: 1 },
  require_exposure_for_feedback: { type: "boolean" },
  primary_work_ref: token,
  secondary_work_ref: token,
}, ["check"]);

const EVALUATOR_RULE_SCHEMA = objectSchema({
  evaluator_id: token,
  evaluator_version: token,
  rubric: shortText,
  evidence_source: objectSchema({ fact: token, role: token }, ["fact", "role"]),
  expected_posture: { enum: EVALUATION_OPPORTUNITY_POSTURES },
  required_facts: { type: "array", items: token },
  required_skill_ids: { type: "array", items: token },
  required_evidence_terms: { type: "array", items: shortText },
  forbidden_evidence_terms: { type: "array", items: shortText },
  forbidden_facts: { type: "array", items: token },
  acceptable_outcomes: { type: "array", items: { enum: OBSERVATION_OUTCOMES } },
  allowed_variations: { type: "array", items: shortText },
}, ["evaluator_id", "evaluator_version", "rubric"]);

const HUMAN_REFERENCE_RULE_SCHEMA = objectSchema({
  reference_id: token,
  guidance: shortText,
  expected_verdict: { enum: EVALUATION_VERDICTS },
}, ["reference_id", "guidance"]);

const EXPECTATION_SCHEMA = {
  oneOf: [
    objectSchema({
      expectation_id: token,
      stage: { enum: EVALUATION_STAGES },
      description: shortText,
      source: { const: "deterministic" },
      required_evidence: { type: "boolean" },
      rule: DETERMINISTIC_RULE_SCHEMA,
    }, ["expectation_id", "stage", "description", "source", "rule"]),
    objectSchema({
      expectation_id: token,
      stage: { enum: EVALUATION_STAGES },
      description: shortText,
      source: { const: "evaluator" },
      required_evidence: { type: "boolean" },
      rule: EVALUATOR_RULE_SCHEMA,
    }, ["expectation_id", "stage", "description", "source", "rule"]),
    objectSchema({
      expectation_id: token,
      stage: { enum: EVALUATION_STAGES },
      description: shortText,
      source: { const: "human_reference" },
      required_evidence: { type: "boolean" },
      rule: HUMAN_REFERENCE_RULE_SCHEMA,
    }, ["expectation_id", "stage", "description", "source", "rule"]),
  ],
} as const;

const MODEL_RUN_INFO_SCHEMA = objectSchema({
  mode: { enum: ["none", "stand_in", "live"] },
  provider: token,
  model_id: token,
  api_format: { enum: ALL_MODEL_API_FORMATS },
}, ["mode"]);

export const evaluationActions = {
  samplesPut: {
    capability_id: "evaluation.samples.put",
    operation: "command",
    action: {
      title: "Register an evaluation sample",
      description: "Freeze one version of an end-to-end sample with expectations and its tuning or independent validation purpose. Optionally retain the sample's observation records.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      scheduling: "concurrent",
      input_schema: inputSchemaFor<EvaluationSampleInput>()(objectSchema({
        sample_id: token,
        version: { type: "integer", minimum: 1 },
        title: shortText,
        purpose: { enum: EVALUATION_SAMPLE_PURPOSES },
        work_mode: { enum: EVALUATION_WORK_MODES },
        project_id: nullableToken,
        case_ref: token,
        initial_intent: shortText,
        query: QUERY_FILTER_SCHEMA,
        window: objectSchema({
          since: { type: "string" },
          until: { type: "string" },
          observation_cutoff_at: { type: "string" },
        }, []),
        opportunity_basis: objectSchema({
          source: { enum: ["independent_fixture", "human_audit", "rule"] },
          description: shortText,
          expected_posture: { enum: EVALUATION_OPPORTUNITY_POSTURES },
          candidate_refs: { type: "array", items: token },
        }, ["source", "description", "expected_posture"]),
        baseline_conditions: objectSchema({
          platform_version: token,
          model: objectSchema({
            provider: token,
            model_id: token,
            api_format: { enum: ALL_MODEL_API_FORMATS },
          }, ["provider", "model_id"]),
          skills: { type: "array", items: objectSchema({ id: token }) },
          plugins: { type: "object", additionalProperties: token },
        }, []),
        allowed_variations: { type: "array", items: shortText },
        expectations: { type: "array", minItems: 1, items: EXPECTATION_SCHEMA },
        hold_records: { type: "boolean" },
        hold_expires_at: nullableToken,
        pinned_record_ids: { type: "array", items: token },
      }, ["sample_id", "version", "title", "purpose", "work_mode", "initial_intent", "query", "expectations"])),
      output_schema: objectSchema({
        sample: { type: "object" },
        created: { type: "boolean" },
      }),
    },
  } as ActionDefinition<EvaluationSampleInput, EvaluationSamplePutOutput>,

  samplesList: {
    capability_id: "evaluation.samples.list",
    operation: "query",
    action: {
      title: "List evaluation samples",
      description: "Find frozen samples by project, tuning or independent validation purpose, or work mode.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationSampleListInput>()(objectSchema({
        project_id: nullableToken,
        purpose: { enum: EVALUATION_SAMPLE_PURPOSES },
        work_mode: { enum: EVALUATION_WORK_MODES },
        sample_id: token,
        all_versions: { type: "boolean" },
      }, [])),
      output_schema: objectSchema({
        samples: { type: "array" },
      }),
    },
  } as ActionDefinition<EvaluationSampleListInput, EvaluationSampleListOutput>,

  samplesRemove: {
    capability_id: "evaluation.samples.remove",
    operation: "command",
    action: {
      title: "Remove an evaluation sample",
      description: "Remove a sample or a specific version and optionally release its observation hold. Preserve conclusions of past evaluations.",
      kind: "operation",
      scope: "home",
      effect: "destructive",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      scheduling: "concurrent",
      // Closed on purpose (batch 113 W1-b keeps this one refusing): `version` narrows the removal to one version and a missing one
      // means every version, and `release_holds` releases unless it is exactly false, so a misspelled field dropped as undeclared
      // would delete every version and release the holds (C-08).
      input_schema: inputSchemaFor<EvaluationSampleRemoveInput>()({ ...objectSchema({
        sample_id: token,
        version: { type: "integer", minimum: 1 },
        release_holds: { type: "boolean" },
      }, ["sample_id"]), additionalProperties: false } as const),
      output_schema: objectSchema({
        removed_versions: { type: "array", items: { type: "integer" } },
        released_hold_ids: { type: "array", items: token },
      }),
    },
  } as ActionDefinition<EvaluationSampleRemoveInput, EvaluationSampleRemoveOutput>,

  runsExecute: {
    capability_id: "evaluation.runs.execute",
    operation: "command",
    action: {
      title: "Run an end-to-end evaluation",
      description: "Evaluate the frozen sample against actual work records and evidence snapshots or a controlled isolated replay. Retain failures and reasons for unknown results without rewriting history.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      scheduling: "concurrent",
      input_schema: inputSchemaFor<EvaluationRunExecuteInput>()(objectSchema({
        sample_id: token,
        sample_version: { type: "integer", minimum: 1 },
        execution_kind: { enum: EVALUATION_EXECUTION_KINDS },
        replay_scenario_id: token,
        model_run_info: MODEL_RUN_INFO_SCHEMA,
        hold_records: { type: "boolean" },
      }, ["sample_id"])),
      output_schema: objectSchema({
        run_id: token,
        sample_id: token,
        sample_version: { type: "integer", minimum: 1 },
        sample_purpose: { enum: EVALUATION_SAMPLE_PURPOSES },
        work_mode: { enum: EVALUATION_WORK_MODES },
        project_id: nullableToken,
        execution_kind: { enum: EVALUATION_EXECUTION_KINDS },
        model_run_info: MODEL_RUN_INFO_SCHEMA,
        replay: { type: "object" },
        automated_verdict: { enum: EVALUATION_VERDICTS },
        effective_verdict: { enum: EVALUATION_VERDICTS },
        verdict_source: { enum: ["automated", "human_review"] },
        unknown_reasons: { type: "array", items: { enum: EVALUATION_UNKNOWN_REASONS } },
        failed_stages: { type: "array", items: { enum: EVALUATION_STAGES } },
        coverage_limitations: { type: "array", items: { type: "string" } },
        observed_conditions: { type: "object" },
        funnel: { type: "object" },
        expectation_results: { type: "array" },
        human_reviews: { type: "array" },
        evaluated_at: { type: "string" },
        duration_ms: { type: "integer", minimum: 0 },
      }, [
        "run_id",
        "sample_id",
        "sample_version",
        "sample_purpose",
        "work_mode",
        "project_id",
        "execution_kind",
        "automated_verdict",
        "effective_verdict",
        "verdict_source",
        "unknown_reasons",
        "failed_stages",
        "coverage_limitations",
        "observed_conditions",
        "funnel",
        "expectation_results",
        "human_reviews",
        "evaluated_at",
        "duration_ms",
      ]),
    },
  } as ActionDefinition<EvaluationRunExecuteInput, EvaluationRunView>,

  runsGet: {
    capability_id: "evaluation.runs.get",
    operation: "query",
    action: {
      title: "Read evaluation run details",
      description: "Read individual verdicts, evidence references, coverage limits, automatic findings and the sequence of human corrections.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRunGetInput>()(objectSchema({
        run_id: token,
      })),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationRunGetInput, EvaluationRunView>,

  runsList: {
    capability_id: "evaluation.runs.list",
    operation: "query",
    action: {
      title: "Find past evaluations",
      description: "List runs by sample, project, tuning or independent validation purpose, environment or verdict.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRunListInput>()(objectSchema({
        sample_id: token,
        project_id: nullableToken,
        purpose: { enum: EVALUATION_SAMPLE_PURPOSES },
        execution_kind: { enum: EVALUATION_EXECUTION_KINDS },
        verdict: { enum: EVALUATION_VERDICTS },
        ...PAGE_REQUEST_PROPERTIES,
      }, [])),
      output_schema: objectSchema({
        runs: { type: "array" },
        next_cursor: NEXT_CURSOR_SCHEMA,
      }),
    },
  } as ActionDefinition<EvaluationRunListInput, EvaluationRunListOutput>,

  runsCompare: {
    capability_id: "evaluation.runs.compare",
    operation: "query",
    action: {
      title: "Compare evaluation runs",
      description: "Compare two runs on the same sample before and after a change to the platform, model, skill or plugin. Report shared conditions, incomparable differences and findings for the six stages.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRunCompareInput>()(objectSchema({
        baseline_run_id: token,
        candidate_run_id: token,
      })),
      output_schema: objectSchema({
        sample_id: token,
        baseline_run_id: token,
        candidate_run_id: token,
        comparable: { type: "boolean" },
        shared_conditions: { type: "array", items: { type: "string" } },
        incomparable_differences: { type: "array", items: { type: "string" } },
        verdict_change: objectSchema({
          from: { enum: EVALUATION_VERDICTS },
          to: { enum: EVALUATION_VERDICTS },
        }),
        stage_diffs: { type: "array" },
      }),
    },
  } as ActionDefinition<EvaluationRunCompareInput, EvaluationRunComparison>,

  reviewsRecord: {
    capability_id: "evaluation.reviews.record",
    operation: "command",
    action: {
      title: "Record an evaluation correction",
      description: "Append a human review or correction to a run or expectation. Retain the evidence and original automatic verdict. Leave work records and business data unchanged.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationReviewRecordInput>()(objectSchema({
        run_id: token,
        expectation_id: nullableToken,
        verdict: { enum: EVALUATION_VERDICTS },
        stage: { enum: EVALUATION_STAGES },
        rationale: shortText,
        cited_record_ids: { type: "array", items: token },
      }, ["run_id", "verdict", "rationale"])),
      output_schema: objectSchema({
        review: { type: "object" },
        run: { type: "object" },
      }),
    },
  } as ActionDefinition<EvaluationReviewRecordInput, EvaluationReviewRecordOutput>,

  metricsSummarize: {
    capability_id: "evaluation.metrics.summarize",
    operation: "query",
    action: {
      title: "Summarize evaluation metrics",
      description: "Report sample size, denominators, evaluable fraction, unknowns, reasons for missing evidence, work outcomes and stage counts from display to adoption, separately for tuning and independent validation.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationMetricsSummarizeInput>()(objectSchema({
        purpose: { enum: EVALUATION_SAMPLE_PURPOSES },
        project_id: nullableToken,
        work_mode: { enum: EVALUATION_WORK_MODES },
        execution_kind: { enum: EVALUATION_EXECUTION_KINDS },
        since: { type: "string" },
        until: { type: "string" },
      }, ["purpose"])),
      output_schema: objectSchema({
        purpose: { enum: EVALUATION_SAMPLE_PURPOSES },
        window: objectSchema({
          since: { type: ["string", "null"] },
          until: { type: ["string", "null"] },
        }),
        sample_count: { type: "integer", minimum: 0 },
        selected_sample_count: { type: "integer", minimum: 0 },
        denominator: { type: "integer", minimum: 0 },
        evaluable_count: { type: "integer", minimum: 0 },
        evaluable_ratio: { type: "number", minimum: 0, maximum: 1 },
        verdict_counts: { type: "object" },
        unknown_reason_counts: { type: "object" },
        work_outcome_counts: { type: "object" },
        funnel_totals: { type: "object" },
        by_work_mode: { type: "array" },
      }),
    },
  } as ActionDefinition<EvaluationMetricsSummarizeInput, EvaluationMetricsSummary>,
};
