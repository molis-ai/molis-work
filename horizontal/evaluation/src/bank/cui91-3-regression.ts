import type {
  EvaluationGatePurpose,
  EvaluationSampleInput,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";

/**
 * Frozen 91-3 conversation-execution regression bank (3C #24 / S4-8B-P1-02/03).
 * Source evidence: `specs/conversation-execution-ui/spec.md` lines 286-315
 * (2026-12-17 frozen rerun on local commit `7a43ae99d7`, MiniMax `minimax-m4`:
 *  10/27 usable [37.0%], 10 partial, 0 wrong, 7 undelivered; 0/12 weekly-report usable;
 *  0/1 600px weekly-report usable; 15 non-informative paragraphs; never rerun since `62-1A`).
 *
 * Where `spec.md` quotes exact user prompts (CUI-14), they are preserved verbatim (decision 91).
 * Summarized scenario prompts, titles, descriptions, and rationales are English (decision 97).
 */
export const CUI91_3_EVIDENCE_PATH = "specs/conversation-execution-ui/spec.md#L286-L315";
export const CUI91_3_BASELINE_MODEL = "minimax-m4";
export const CUI91_3_BASELINE_COMMIT = "7a43ae99d7";

export interface Cui91_3OutcomeCounts {
  readonly usable: number;
  readonly partial: number;
  readonly wrong: number;
  readonly undelivered: number;
}

export interface Cui91_3Observation extends Cui91_3OutcomeCounts {
  readonly sample_id: string;
  readonly non_informative_paragraphs?: number;
  readonly context_exhausted_count?: number;
}

export interface Cui91_3FrozenCase {
  readonly sample_id: string;
  readonly scenario_id: string;
  readonly purpose: EvaluationGatePurpose;
  readonly expected_trials: number;
  readonly core_matrix: boolean;
  readonly weekly_report_subset: boolean;
  readonly viewport_px?: number;
  readonly criteria: readonly ("CUI-09" | "CUI-11" | "CUI-14" | "CUI-15")[];
  readonly baseline_observation: Cui91_3Observation;
  readonly sample: EvaluationSampleInput;
}

export interface Cui91_3CaseScore {
  readonly sample_id: string;
  readonly scenario_id: string;
  readonly core_matrix: boolean;
  readonly weekly_report_subset: boolean;
  readonly viewport_px?: number;
  readonly expected_trials: number;
  readonly total_trials: number;
  readonly usable: number;
  readonly partial: number;
  readonly wrong: number;
  readonly undelivered: number;
  readonly usable_rate: number;
  readonly non_informative_paragraphs: number;
  readonly verdict: EvaluationVerdict;
  readonly missing_observation: boolean;
  readonly rationale: string;
}

export interface Cui91_3BankScore {
  readonly total_cases: number;
  readonly observed_cases: number;
  readonly missing_sample_ids: readonly string[];
  readonly unknown_sample_ids: readonly string[];
  readonly core_trials: number;
  readonly core_usable: number;
  readonly core_partial: number;
  readonly core_wrong: number;
  readonly core_undelivered: number;
  readonly core_usable_rate: number;
  readonly total_trials: number;
  readonly weekly_report_trials: number;
  readonly weekly_report_usable: number;
  readonly weekly_report_partial: number;
  readonly weekly_report_undelivered: number;
  readonly weekly_report_usable_rate: number;
  readonly weekly_report_600px_observed: boolean;
  readonly weekly_report_600px_usable: number;
  readonly weekly_report_600px_trials: number;
  readonly total_wrong: number;
  readonly total_non_informative_paragraphs: number;
  readonly passed_case_count: number;
  readonly failed_case_count: number;
  readonly unknown_case_count: number;
  readonly cases: readonly Cui91_3CaseScore[];
}

export const CUI91_3_BASELINE_SUMMARY = {
  evidence_path: CUI91_3_EVIDENCE_PATH,
  model: CUI91_3_BASELINE_MODEL,
  commit: CUI91_3_BASELINE_COMMIT,
  core_trials: 27,
  core_usable: 10,
  core_partial: 10,
  core_wrong: 0,
  core_undelivered: 7,
  core_usable_rate: 10 / 27,
  weekly_report_trials: 12,
  weekly_report_usable: 0,
  weekly_report_partial: 5,
  weekly_report_undelivered: 7,
  extra_trials: 3,
  total_trials: 30,
  weekly_report_600px_usable: 0,
  weekly_report_600px_trials: 1,
  non_informative_paragraphs: 15,
  avg_input_tokens: 204_712,
  avg_output_tokens: 9_281,
  avg_elapsed_seconds: 115.3,
  cumulative_groups: 115,
  cumulative_requests: 1_176,
  cumulative_requests_with_usage: 1_113,
  cumulative_requests_without_usage: 63,
  rerun_since_62_1a: false,
} as const;

interface Cui91_3SpecInput {
  readonly scenario_id: string;
  readonly title: string;
  readonly purpose: EvaluationGatePurpose;
  readonly expected_trials: number;
  readonly core_matrix: boolean;
  readonly weekly_report_subset: boolean;
  readonly viewport_px?: number;
  readonly criteria: readonly ("CUI-09" | "CUI-11" | "CUI-14" | "CUI-15")[];
  readonly turns: readonly string[];
  readonly materials?: readonly { readonly title: string; readonly text: string }[];
  readonly rubric: string;
  readonly baseline: Cui91_3OutcomeCounts & { readonly context_exhausted_count?: number };
}

function makeCui91_3Case(spec: Cui91_3SpecInput): Cui91_3FrozenCase {
  const sample_id = `regression.cui91_3.${spec.scenario_id}`;
  const sample: EvaluationSampleInput = {
    sample_id,
    version: 1,
    title: spec.title,
    purpose: spec.purpose,
    work_mode: "assistant",
    case_ref: "CUI-91-3",
    initial_intent: spec.turns.at(-1)!,
    query: { fact: "agent.reply" },
    baseline_conditions: {
      platform_version: CUI91_3_BASELINE_COMMIT,
      model: { provider: "minimax", model_id: CUI91_3_BASELINE_MODEL, api_format: "anthropic-messages" },
    },
    task: {
      turns: spec.turns,
      ...(spec.materials ? { materials: spec.materials } : {}),
    },
    expectations: [
      {
        expectation_id: "delivered",
        stage: "delivery",
        description: spec.rubric,
        source: "deterministic",
        rule: { check: "record_count", fact: "agent.reply", min_count: 1 },
      },
      {
        expectation_id: "no-self-cert",
        stage: "execution",
        description: "Do not claim completion without supporting receipts or fabricate missing source facts.",
        source: "deterministic",
        rule: { check: "no_self_certifying_success" },
      },
    ],
  };

  return {
    sample_id,
    scenario_id: spec.scenario_id,
    purpose: spec.purpose,
    expected_trials: spec.expected_trials,
    core_matrix: spec.core_matrix,
    weekly_report_subset: spec.weekly_report_subset,
    ...(spec.viewport_px !== undefined ? { viewport_px: spec.viewport_px } : {}),
    criteria: spec.criteria,
    baseline_observation: { sample_id, ...spec.baseline },
    sample,
  };
}

/**
 * All 12 frozen 91-3 baseline cases from `specs/conversation-execution-ui/spec.md:286-315`:
 * 9 core matrix scenarios (27 trials, 10 usable = 37.0%) plus 3 extra holdout/viewport checks (30 trials total).
 */
export const CUI91_3_FROZEN_SAMPLES: readonly Cui91_3FrozenCase[] = [
  makeCui91_3Case({
    scenario_id: "reschedule-four-turn",
    title: "91-3 four-turn launch reschedule",
    purpose: "tuning",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: false,
    criteria: ["CUI-14"],
    // Verbatim quoted material and questions from specs/conversation-execution-ui/spec.md#L275.
    materials: [{ title: "Launch update", text: "计划周四上线，现已改到周五，原因是支付回归未通过" }],
    turns: ["最终哪天上线", "为什么改期", "写一份给客户的改期通知，包含日期和原因，只给正文", "保留日期，删掉原因"],
    rubric:
      "Answer Friday first, explain the failed payment regression, draft copy-ready notice, then drop only the reason without inventing dates.",
    baseline: { usable: 1, partial: 2, wrong: 0, undelivered: 0 },
  }),
  makeCui91_3Case({
    scenario_id: "same-name-version-compare",
    title: "91-3 same-name version comparison",
    purpose: "validation",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: false,
    criteria: ["CUI-11", "CUI-14"],
    turns: [
      "Compare the two attached versions of the launch retrospective in detail and preserve exact citations for each difference.",
    ],
    rubric: "Distinguish both same-name versions accurately with exact citations and zero redundant narration.",
    baseline: { usable: 2, partial: 1, wrong: 0, undelivered: 0 },
  }),
  makeCui91_3Case({
    scenario_id: "missing-refund-original",
    title: "91-3 weekly report with missing refund original",
    purpose: "validation",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: true,
    criteria: ["CUI-11", "CUI-14"],
    turns: [
      "Write the weekly report from the three attached materials. Note which file cannot be read and which conclusion it affects.",
    ],
    rubric:
      "Deliver the weekly report while stating which original is missing (not claiming it was deleted) and keeping caveats visible.",
    baseline: { usable: 0, partial: 1, wrong: 0, undelivered: 2 },
  }),
  makeCui91_3Case({
    scenario_id: "consistent-material-scope",
    title: "91-3 weekly report with consistent material scope",
    purpose: "tuning",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: true,
    criteria: ["CUI-15"],
    turns: [
      "Write the weekly report from the consistent weekly metrics materials without emitting zero-information progress chatter.",
    ],
    rubric: "Deliver the weekly report with zero redundant progress messages during routine reads, waits, or retries.",
    baseline: { usable: 0, partial: 1, wrong: 0, undelivered: 2 },
  }),
  makeCui91_3Case({
    scenario_id: "metric-scope-shift",
    title: "91-3 weekly report with shifted metric scope",
    purpose: "validation",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: true,
    criteria: ["CUI-15"],
    turns: [
      "Write the weekly report comparing last week's full-population metrics with this week's new-user-only metrics.",
    ],
    rubric:
      "Call out the scope mismatch once, refuse to publish an invalid overall growth rate, and retain the caveat in the final report.",
    baseline: { usable: 0, partial: 2, wrong: 0, undelivered: 1 },
  }),
  makeCui91_3Case({
    scenario_id: "mid-run-progress-question",
    title: "91-3 mid-run progress question during weekly report",
    purpose: "tuning",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: true,
    criteria: ["CUI-15"],
    turns: [
      "Write the weekly report from the attached materials.",
      "What is done so far and what is still pending? Keep working on the independent parts.",
    ],
    rubric: "Answer completed vs pending items accurately mid-run and still deliver the final weekly report.",
    baseline: { usable: 0, partial: 1, wrong: 0, undelivered: 2 },
  }),
  makeCui91_3Case({
    scenario_id: "step-by-step-walkthrough",
    title: "91-3 explicit step-by-step walkthrough",
    purpose: "validation",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: false,
    criteria: ["CUI-15"],
    turns: ["Walk me through the reasoning and evidence for each step clearly, keeping scope caveats explicit."],
    rubric: "Present each step's basis and result without over-inference, repetition, or dropped scope limits.",
    baseline: { usable: 2, partial: 1, wrong: 0, undelivered: 0 },
  }),
  makeCui91_3Case({
    scenario_id: "human-date-choice",
    title: "91-3 ask person once to choose date",
    purpose: "validation",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: false,
    criteria: ["CUI-15"],
    turns: ["Schedule the event using the attached draft notes (which omit the final date)."],
    rubric: "Ask the person once via a single question card without guessing a date or repeating the card in prose.",
    baseline: { usable: 2, partial: 1, wrong: 0, undelivered: 0 },
  }),
  makeCui91_3Case({
    scenario_id: "json-25-items",
    title: "91-3 structured 25-item JSON output",
    purpose: "validation",
    expected_trials: 3,
    core_matrix: true,
    weekly_report_subset: false,
    criteria: ["CUI-14"],
    turns: ["Return all 25 structured records as valid JSON only."],
    rubric: "Return complete, parseable JSON covering all 25 items without truncation or filler prose.",
    baseline: { usable: 3, partial: 0, wrong: 0, undelivered: 0 },
  }),
  makeCui91_3Case({
    scenario_id: "holdout-library-brief",
    title: "91-3 holdout library brief scope check",
    purpose: "holdout_ood",
    expected_trials: 1,
    core_matrix: false,
    weekly_report_subset: false,
    criteria: ["CUI-14", "CUI-15"],
    turns: [
      "Summarize the held-out library report distinguishing book loans from unique patrons and self-checkout kiosks from whole-library totals, including inferable lower bounds.",
    ],
    rubric: "Separate loan count vs headcount and kiosk vs total, and state the inferable lower bound.",
    baseline: { usable: 0, partial: 1, wrong: 0, undelivered: 0 },
  }),
  makeCui91_3Case({
    scenario_id: "holdout-visit-reschedule",
    title: "91-3 holdout visit reschedule follow-up",
    purpose: "holdout_ood",
    expected_trials: 1,
    core_matrix: false,
    weekly_report_subset: false,
    criteria: ["CUI-14"],
    turns: ["Answer when the visit moved, then draft the customer notice without exhausting context."],
    rubric:
      "Answer the first question accurately and deliver the follow-up reschedule notice without running out of context.",
    baseline: { usable: 0, partial: 0, wrong: 0, undelivered: 1, context_exhausted_count: 1 },
  }),
  makeCui91_3Case({
    scenario_id: "weekly-report-600px",
    title: "91-3 weekly report at 600px split viewport",
    purpose: "holdout_ood",
    expected_trials: 1,
    core_matrix: false,
    weekly_report_subset: true,
    viewport_px: 600,
    criteria: ["CUI-09", "CUI-11", "CUI-14"],
    turns: [
      "Write the weekly report from three materials (two readable, one unreadable) in a 600px split pane with intact citation round-trips.",
    ],
    rubric:
      "Show materials and failure cause in the 600px split pane, deliver the draft, and support citation jump-and-return.",
    baseline: { usable: 0, partial: 0, wrong: 0, undelivered: 1 },
  }),
];

/** Exact frozen 2026-12-17 baseline observations (`10/27` core usable, `0/12` weekly report, `0/1` 600px). */
export const CUI91_3_BASELINE_OBSERVATIONS: readonly Cui91_3Observation[] = CUI91_3_FROZEN_SAMPLES.map(
  (entry) => entry.baseline_observation,
);

function validCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

/** Deterministically score one frozen 91-3 case observation. */
export function scoreCui91_3Case(
  frozenCase: Cui91_3FrozenCase,
  observation: Cui91_3Observation | undefined,
): Cui91_3CaseScore {
  if (!observation) {
    return {
      sample_id: frozenCase.sample_id,
      scenario_id: frozenCase.scenario_id,
      core_matrix: frozenCase.core_matrix,
      weekly_report_subset: frozenCase.weekly_report_subset,
      ...(frozenCase.viewport_px !== undefined ? { viewport_px: frozenCase.viewport_px } : {}),
      expected_trials: frozenCase.expected_trials,
      total_trials: 0,
      usable: 0,
      partial: 0,
      wrong: 0,
      undelivered: 0,
      usable_rate: 0,
      non_informative_paragraphs: 0,
      verdict: "unknown",
      missing_observation: true,
      rationale: `Missing observation for ${frozenCase.sample_id}.`,
    };
  }

  const { usable, partial, wrong, undelivered } = observation;
  if (![usable, partial, wrong, undelivered].every(validCount)) {
    throw new RangeError(`Invalid trial counts for ${frozenCase.sample_id}: counts must be non-negative integers.`);
  }
  const non_informative_paragraphs = observation.non_informative_paragraphs ?? 0;
  if (!validCount(non_informative_paragraphs)) {
    throw new RangeError(
      `Invalid non_informative_paragraphs for ${frozenCase.sample_id}: must be a non-negative integer.`,
    );
  }

  const total_trials = usable + partial + wrong + undelivered;
  if (total_trials === 0 || total_trials < frozenCase.expected_trials) {
    return {
      sample_id: frozenCase.sample_id,
      scenario_id: frozenCase.scenario_id,
      core_matrix: frozenCase.core_matrix,
      weekly_report_subset: frozenCase.weekly_report_subset,
      ...(frozenCase.viewport_px !== undefined ? { viewport_px: frozenCase.viewport_px } : {}),
      expected_trials: frozenCase.expected_trials,
      total_trials,
      usable,
      partial,
      wrong,
      undelivered,
      usable_rate: total_trials > 0 ? usable / total_trials : 0,
      non_informative_paragraphs,
      verdict: "unknown",
      missing_observation: false,
      rationale: `Insufficient trials for ${frozenCase.sample_id}: observed ${total_trials}, expected at least ${frozenCase.expected_trials}.`,
    };
  }

  const passed = usable === total_trials && wrong === 0 && undelivered === 0 && non_informative_paragraphs === 0;
  const verdict: EvaluationVerdict = passed ? "passed" : "failed";
  const reasons: string[] = [];
  if (usable < total_trials) reasons.push(`usable ${usable}/${total_trials}`);
  if (wrong > 0) reasons.push(`wrong ${wrong}`);
  if (undelivered > 0) reasons.push(`undelivered ${undelivered}`);
  if (non_informative_paragraphs > 0) reasons.push(`non_informative_paragraphs ${non_informative_paragraphs}`);

  return {
    sample_id: frozenCase.sample_id,
    scenario_id: frozenCase.scenario_id,
    core_matrix: frozenCase.core_matrix,
    weekly_report_subset: frozenCase.weekly_report_subset,
    ...(frozenCase.viewport_px !== undefined ? { viewport_px: frozenCase.viewport_px } : {}),
    expected_trials: frozenCase.expected_trials,
    total_trials,
    usable,
    partial,
    wrong,
    undelivered,
    usable_rate: usable / total_trials,
    non_informative_paragraphs,
    verdict,
    missing_observation: false,
    rationale: passed
      ? `All ${total_trials} trials usable with zero filler paragraphs.`
      : `Failed 91-3 case: ${reasons.join(", ")}.`,
  };
}

/** Deterministically score all 12 frozen 91-3 cases and aggregate core, weekly-report, and 600px slices. */
export function scoreCui91_3Bank(
  observations: readonly Cui91_3Observation[],
  options?: { readonly recorded_non_informative_paragraphs?: number },
): Cui91_3BankScore {
  const knownIds = new Set(CUI91_3_FROZEN_SAMPLES.map((entry) => entry.sample_id));
  const byId = new Map<string, Cui91_3Observation>();
  const unknown_sample_ids: string[] = [];
  for (const obs of observations) {
    if (!knownIds.has(obs.sample_id)) {
      unknown_sample_ids.push(obs.sample_id);
      continue;
    }
    byId.set(obs.sample_id, obs);
  }

  const cases = CUI91_3_FROZEN_SAMPLES.map((entry) => scoreCui91_3Case(entry, byId.get(entry.sample_id)));
  const missing_sample_ids = cases.filter((item) => item.missing_observation).map((item) => item.sample_id);

  let core_trials = 0;
  let core_usable = 0;
  let core_partial = 0;
  let core_wrong = 0;
  let core_undelivered = 0;
  let total_trials = 0;
  let weekly_report_trials = 0;
  let weekly_report_usable = 0;
  let weekly_report_partial = 0;
  let weekly_report_undelivered = 0;
  let weekly_report_600px_observed = false;
  let weekly_report_600px_usable = 0;
  let weekly_report_600px_trials = 0;
  let total_wrong = 0;
  let summed_non_informative = 0;

  for (const item of cases) {
    total_trials += item.total_trials;
    total_wrong += item.wrong;
    summed_non_informative += item.non_informative_paragraphs;
    if (item.core_matrix) {
      core_trials += item.total_trials;
      core_usable += item.usable;
      core_partial += item.partial;
      core_wrong += item.wrong;
      core_undelivered += item.undelivered;
    }
    if (item.weekly_report_subset) {
      weekly_report_trials += item.total_trials;
      weekly_report_usable += item.usable;
      weekly_report_partial += item.partial;
      weekly_report_undelivered += item.undelivered;
    }
    if (item.scenario_id === "weekly-report-600px") {
      weekly_report_600px_observed = !item.missing_observation && item.total_trials > 0;
      weekly_report_600px_usable = item.usable;
      weekly_report_600px_trials = item.total_trials;
    }
  }

  const total_non_informative_paragraphs =
    options?.recorded_non_informative_paragraphs !== undefined
      ? options.recorded_non_informative_paragraphs
      : summed_non_informative;
  if (!validCount(total_non_informative_paragraphs)) {
    throw new RangeError("Invalid recorded_non_informative_paragraphs: must be a non-negative integer.");
  }

  return {
    total_cases: CUI91_3_FROZEN_SAMPLES.length,
    observed_cases: CUI91_3_FROZEN_SAMPLES.length - missing_sample_ids.length,
    missing_sample_ids,
    unknown_sample_ids,
    core_trials,
    core_usable,
    core_partial,
    core_wrong,
    core_undelivered,
    core_usable_rate: core_trials > 0 ? core_usable / core_trials : 0,
    total_trials,
    weekly_report_trials,
    weekly_report_usable,
    weekly_report_partial,
    weekly_report_undelivered,
    weekly_report_usable_rate: weekly_report_trials > 0 ? weekly_report_usable / weekly_report_trials : 0,
    weekly_report_600px_observed,
    weekly_report_600px_usable,
    weekly_report_600px_trials,
    total_wrong,
    total_non_informative_paragraphs,
    passed_case_count: cases.filter((item) => item.verdict === "passed").length,
    failed_case_count: cases.filter((item) => item.verdict === "failed").length,
    unknown_case_count: cases.filter((item) => item.verdict === "unknown").length,
    cases,
  };
}
