import { objectSchema } from "../platform/shared-helpers.js";
import type { ActionDefinition } from "../platform/actions.js";
import type { PluginPackageBundle } from "../platform/plugin-core-specs.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { NEXT_CURSOR_SCHEMA, PAGE_REQUEST_PROPERTIES } from "../platform/refresh.js";
import { ALL_MODEL_API_FORMATS } from "./models.js";
import { EFFECT_CLASSES } from "../platform/permissions.js";
import { OWNED_TEXT_REF_SCHEMA } from "../platform/ui-surface-types.js";
import { EVALUATION_JUDGE_OPTIONS_SCHEMA, EVALUATION_MODEL_CHOICE_SCHEMA, evaluationRoundActions } from "./evaluation-tasks.js";
import { OBSERVATION_OUTCOMES, OBSERVATION_QUERY_FIELDS, OBSERVATION_SOURCE_CLASSES } from "./observation-parts.js";
import { OBSERVATION_FAILURE_CLASSES } from "./observation.js";
import { EVALUATION_CHANGE_KINDS, EVALUATION_EXECUTION_KINDS, EVALUATION_EXPERIMENT_DECISIONS, EVALUATION_OPPORTUNITY_POSTURES, EVALUATION_SAMPLE_PURPOSES, EVALUATION_SETS, EVALUATION_STAGES, EVALUATION_UNKNOWN_REASONS, EVALUATION_VERDICTS, EVALUATION_WORK_MODES, type EvaluationExperimentDecideInput, type EvaluationExperimentListInput, type EvaluationExperimentListOutput, type EvaluationExperimentRecordInput, type EvaluationExperimentView, type EvaluationMetricsSummarizeInput, type EvaluationMetricsSummary, type EvaluationReviewRecordInput, type EvaluationReviewRecordOutput, type EvaluationRunCompareInput, type EvaluationRunComparison, type EvaluationRunExecuteInput, type EvaluationRunGetInput, type EvaluationRunListInput, type EvaluationRunListOutput, type EvaluationRunView, type EvaluationSampleInput, type EvaluationSampleListInput, type EvaluationSampleListOutput, type EvaluationSamplePutOutput, type EvaluationSampleRemoveInput, type EvaluationSampleRemoveOutput } from "./evaluation-types.js";

export * from "./evaluation-types.js";
export { evaluationRoundActions, type EvaluationRoundListOutput } from "./evaluation-tasks.js";

export const EVALUATION_PROVIDER_ID = "system.evaluation";

/**
 * The revision of Evaluation's own rules (deterministic checks and human-reference guidance): the `rule_version` of their results.
 * Revision 2: the most calls a `record_count` allows (`max_count`) also counts the attempts refused before they reached the action's owner.
 */
export const EVALUATION_RULES_REVISION = 2;

const token = { type: "string", minLength: 1 } as const;
const nullableToken = { type: ["string", "null"] } as const;
const shortText = { type: "string", minLength: 1 } as const;

const UNREADABLE_ROWS = { type: "integer", minimum: 1 } as const;

const QUERY_FILTER_SCHEMA = objectSchema(OBSERVATION_QUERY_FIELDS, []);

const DETERMINISTIC_RULE_SCHEMA = objectSchema({
  check: {
    enum: [
      "record_count",
      "board_tasks",
      "conversation_left_open",
      "conversation_in_item",
      "plugin_made",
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
  provider_id: token,
  creates: token,
  of_made_plugin: { type: "boolean" },
  by_made_plugin: { type: "boolean" },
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
  min_after: { type: "integer", minimum: 1 },
  left_open: { type: "boolean" },
  in_item: token,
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
  points: { type: "array", minItems: 1, items: objectSchema({
    point_id: token,
    requirement: shortText,
    forbidden: { type: "boolean" },
  }, ["point_id", "requirement"]) },
  about: { enum: ["kept", "made_plugin"] },
  expected_posture: { enum: EVALUATION_OPPORTUNITY_POSTURES },
  accepted_postures: { type: "array", items: { enum: EVALUATION_OPPORTUNITY_POSTURES } },
  required_facts: { type: "array", items: token },
  required_skill_ids: { type: "array", items: token },
  forbidden_facts: { type: "array", items: token },
  acceptable_outcomes: { type: "array", items: { enum: OBSERVATION_OUTCOMES } },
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

const SCALAR = { type: ["string", "number", "boolean"] } as const;
const TASK_SCHEMA = objectSchema({
  turns: { type: "array", minItems: 1, items: shortText },
  materials: { type: "array", items: objectSchema({ title: shortText, text: { type: "string" } }) },
  capabilities: { type: "array", items: objectSchema({
    capability_id: token,
    provider_id: token,
    provider_title: shortText,
    title: shortText,
    description: shortText,
    effect: { enum: EFFECT_CLASSES },
    input_schema: { type: "object" },
    answers: { type: "array", items: objectSchema({ when: { type: "object", additionalProperties: SCALAR }, output: {}, failure_class: { enum: OBSERVATION_FAILURE_CLASSES } }, []) },
  }) },
  plugins: { type: "array", items: token },
  creates: { type: "array", items: token },
  setup: { type: "array", items: { oneOf: [objectSchema({ capability_id: token, provider_id: token, input: { type: "object" } }), objectSchema({ creates: token, input: { type: "object" } })] } },
  before: { type: "array", items: objectSchema({ turns: { type: "array", minItems: 1, items: objectSchema({ text: shortText, incognito: { const: true } }, ["text"]) } }) },
  make: objectSchema({ words: shortText, locale: token,
    tables: { type: "array", items: objectSchema({ file_name: token, rows: { type: "array", minItems: 1, items: { type: "array", items: { type: ["string", "number"] } } } }) } }, ["words", "locale"]),
}, ["turns"]);
const ORIGIN_SCHEMA = { oneOf: [
  objectSchema({ kind: { const: "written" } }),
  objectSchema({ kind: { const: "work" }, work_id: token, run_id: token, at: token }),
] } as const;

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
          plugins: { type: "array", items: token },
        }, []),
        expectations: { type: "array", minItems: 1, items: EXPECTATION_SCHEMA },
        hold_records: { type: "boolean" },
        hold_expires_at: nullableToken,
        pinned_record_ids: { type: "array", items: token },
        set_id: { enum: EVALUATION_SETS },
        task: TASK_SCHEMA,
        origin: ORIGIN_SCHEMA,
        awaits: objectSchema({ batch: token, what: shortText }),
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
        with_results: { type: "boolean" },
      }, [])),
      output_schema: objectSchema({
        samples: { type: "array" },
        results: { type: "object" },
        unreadable_rows: UNREADABLE_ROWS,
      }, ["samples"]),
    },
  } as ActionDefinition<EvaluationSampleListInput, EvaluationSampleListOutput>,

  samplesRemove: {
    capability_id: "evaluation.samples.remove",
    operation: "command",
    action: {
      title: "Remove an evaluation sample",
      description: "Remove a sample or a specific version and optionally release its observation hold. Keeps the conclusions of past evaluations unless told to delete them too.",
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
        delete_runs: { type: "boolean" },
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
      description: "Evaluate the frozen sample against actual work records and evidence snapshots or a controlled isolated replay. A sample with a task is done by the Assistant in a temporary environment and scored on that. Retain failures and reasons for unknown results without rewriting history.",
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
        judge: EVALUATION_JUDGE_OPTIONS_SCHEMA,
        model: EVALUATION_MODEL_CHOICE_SCHEMA,
        round_id: token,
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
        coverage_limitations: { type: "array", items: OWNED_TEXT_REF_SCHEMA },
        observed_conditions: { type: "object" },
        funnel: { type: "object" },
        usage: { type: "object" },
        answer: { type: "object" },
        round_id: token,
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
        "usage",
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

  runsPackage: {
    capability_id: "evaluation.runs.package",
    operation: "query",
    action: {
      title: "Read the plugin a question made",
      description: "Read the package of the plugin the Studio made for one evaluation question, for the person to install and try.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationRunGetInput>()(objectSchema({
        run_id: token,
      })),
      output_schema: { type: "object", properties: { bundle: { type: "object" } }, required: ["bundle"] },
    },
  } as ActionDefinition<EvaluationRunGetInput, { readonly bundle: PluginPackageBundle }>,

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
        unreadable_rows: UNREADABLE_ROWS,
      }, ["runs", "next_cursor"]),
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
        usage: { type: "object" },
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
      }, ["run_id", "verdict"])),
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
        usage_totals: { type: "object" },
        judge_calibration: { type: "array" },
        unreadable_rows: UNREADABLE_ROWS,
      }, ["purpose", "window", "sample_count", "selected_sample_count", "denominator", "evaluable_count", "evaluable_ratio", "verdict_counts", "unknown_reason_counts",
        "work_outcome_counts", "funnel_totals", "by_work_mode", "usage_totals", "judge_calibration"]),
    },
  } as ActionDefinition<EvaluationMetricsSummarizeInput, EvaluationMetricsSummary>,

  experimentsRecord: {
    capability_id: "evaluation.experiments.record",
    operation: "command",
    action: {
      title: "Record an improvement experiment",
      description: "Keep what was changed, why it should help, and its scores before and after on each layer of questions. Questions the change made worse are listed. Stays on this computer.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationExperimentRecordInput>()(objectSchema({
        title: shortText,
        hypothesis: shortText,
        changes: { type: "array", minItems: 1, items: objectSchema({
          kind: { enum: EVALUATION_CHANGE_KINDS },
          id: token,
          before: token,
          after: token,
        }, ["kind", "id"]) },
        baseline_run_ids: { type: "array", minItems: 1, items: token },
        candidate_run_ids: { type: "array", minItems: 1, items: token },
        project_id: nullableToken,
      }, ["title", "hypothesis", "changes", "baseline_run_ids", "candidate_run_ids"])),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationExperimentRecordInput, EvaluationExperimentView>,

  experimentsDecide: {
    capability_id: "evaluation.experiments.decide",
    operation: "command",
    action: {
      title: "Decide on an improvement experiment",
      description: "Keep the change, drop it or leave it open. Keeping one that did worse on questions it was not tuned on needs a note saying why. Scores are not changed.",
      kind: "operation",
      scope: "home",
      effect: "local_write",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationExperimentDecideInput>()(objectSchema({
        experiment_id: token,
        decision: { enum: EVALUATION_EXPERIMENT_DECISIONS },
        note: shortText,
      }, ["experiment_id", "decision"])),
      output_schema: { type: "object" },
    },
  } as ActionDefinition<EvaluationExperimentDecideInput, EvaluationExperimentView>,

  experimentsList: {
    capability_id: "evaluation.experiments.list",
    operation: "query",
    action: {
      title: "List improvement experiments",
      description: "Read past changes with the idea behind each, its scores before and after, and what was decided. Newest first.",
      kind: "query",
      scope: "home",
      effect: "read",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: inputSchemaFor<EvaluationExperimentListInput>()(objectSchema({
        project_id: nullableToken,
        decision: { enum: EVALUATION_EXPERIMENT_DECISIONS },
        ...PAGE_REQUEST_PROPERTIES,
      }, [])),
      output_schema: objectSchema({
        experiments: { type: "array" },
        next_cursor: NEXT_CURSOR_SCHEMA,
        unreadable_rows: UNREADABLE_ROWS,
      }, ["experiments", "next_cursor"]),
    },
  } as ActionDefinition<EvaluationExperimentListInput, EvaluationExperimentListOutput>,

  ...evaluationRoundActions,
};
