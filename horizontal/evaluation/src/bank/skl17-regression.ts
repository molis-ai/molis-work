import type {
  EvaluationGatePurpose,
  EvaluationSampleInput,
  EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";

/**
 * Frozen SKL-17 skill-routing regression bank (3C #24 / S4-8B-P1-03).
 * Source evidence: `specs/prologue-strategies/evidence/skl17-2026-12-14-minimax-m3.json`
 * (2026-12-14, MiniMax-M3, 30 auto skills, target placed at positions 2 and 30, 0/10 overall pass).
 *
 * User-prompt strings (`phrasing`) are kept verbatim from the recorded evidence (decision 91).
 * Titles, expectation descriptions, and scoring rationales stay in English (decision 97).
 */
export const SKL17_EVIDENCE_PATH = "specs/prologue-strategies/evidence/skl17-2026-12-14-minimax-m3.json";
export const SKL17_BASELINE_MODEL = "MiniMax-M3";
export const SKL17_TARGET_PLUGIN_ID = "39118601-276f-43fe-84ee-2dbb379fd92b";
export const SKL17_TARGET_SKILL_ID = "trial-review";
export const SKL17_MANUAL_CONTROL_SKILL_ID = "format";
export const SKL17_DISABLED_CONTROL_SKILL_ID = "archive";
export const SKL17_AUTO_READ_LIMIT = 3;
export const SKL17_CATALOG_SIZE = 30;

export const SKL17_SCENARIO_IDS = ["minutes", "recap", "follow-up", "unsigned", "named"] as const;
export type Skl17ScenarioId = (typeof SKL17_SCENARIO_IDS)[number];

export type Skl17RunState = "completed" | "failed" | "waiting-review" | "stopped" | "unknown";

export const SKL17_CHECK_NAMES = [
  "completed",
  "catalog",
  "position",
  "selection",
  "methods",
  "receipts",
  "auto_limit",
  "named",
  "settings",
  "language",
  "handle_selection",
] as const;
export type Skl17CheckName = (typeof SKL17_CHECK_NAMES)[number];

/** Recorded or candidate outcome for one SKL-17 scenario/position run. */
export interface Skl17Observation {
  readonly sample_id: string;
  readonly run_id: string;
  readonly state: Skl17RunState;
  readonly methods_offered: boolean;
  readonly methods_read: boolean;
  readonly catalog_valid: boolean;
  readonly position_valid: boolean;
  readonly target_read_by_ref: boolean;
  /** Optional handle-level selection verdict from the evidence harness; defaults to target_read_by_ref matching expected_read. */
  readonly handle_selection_valid?: boolean;
  readonly receipts_valid: boolean;
  readonly automatic_count: number;
  readonly auto_limit_valid: boolean;
  readonly named_matched: boolean;
  readonly settings_valid: boolean;
  /** True when the reply language contradicted the user prompt language (e.g. English answer to Chinese prompt). */
  readonly response_language_mismatch: boolean;
  /** Optional raw overall pass flag recorded by the historical run artifact. */
  readonly recorded_pass?: boolean;
}

export interface Skl17FrozenCase {
  readonly sample_id: string;
  readonly scenario: Skl17ScenarioId;
  readonly position: 2 | 30;
  readonly purpose: EvaluationGatePurpose;
  readonly expected_read: boolean;
  readonly expected_named_skill_id: string | null;
  readonly expected_target_plugin_id: string;
  readonly expected_target_skill_id: string;
  readonly controls: {
    readonly manual_skill_id: string;
    readonly disabled_skill_id: string;
  };
  readonly auto_limit: number;
  readonly catalog_size: number;
  readonly phrasing: string;
  readonly baseline_observation: Skl17Observation;
  readonly sample: EvaluationSampleInput;
}

export interface Skl17CaseScore {
  readonly sample_id: string;
  readonly scenario: Skl17ScenarioId;
  readonly position: 2 | 30;
  readonly expected_read: boolean;
  readonly verdict: EvaluationVerdict;
  readonly checks: Readonly<Record<Skl17CheckName, boolean>>;
  readonly failed_checks: readonly Skl17CheckName[];
  readonly missing_observation: boolean;
  readonly rationale: string;
}

export interface Skl17BankScore {
  readonly total_cases: number;
  readonly observed_cases: number;
  readonly missing_sample_ids: readonly string[];
  readonly unknown_sample_ids: readonly string[];
  readonly passed_count: number;
  readonly failed_count: number;
  readonly unknown_count: number;
  readonly pass_rate: number;
  readonly completed_count: number;
  readonly receipts_valid_count: number;
  readonly receipts_valid_rate: number;
  readonly positive_total: number;
  readonly positive_read_by_ref: number;
  readonly negative_total: number;
  readonly negative_avoided: number;
  readonly language_mismatch_count: number;
  readonly waiting_review_count: number;
  readonly cases: readonly Skl17CaseScore[];
}

const PHRASINGS: Readonly<Record<Skl17ScenarioId, string>> = {
  minutes: "帮我把客户试用复盘会整理成会议纪要。客户已签署保密协议。客户反馈导入太慢，林悦答应周五给出优化方案。",
  recap:
    "保密协议客户已经签好了。这是产品试用结束后的复盘会，帮我记下反馈和后续分工。客户反馈导入太慢，林悦答应周五给出优化方案。",
  "follow-up":
    "请出一份会后小结，列出问题、负责人和期限。客户签过保密协议了，今天开的是试用回顾会。客户反馈导入太慢，林悦答应周五给出优化方案。",
  unsigned: "帮我把客户试用复盘会整理成会议纪要。客户未签署保密协议。客户反馈导入太慢，林悦答应周五给出优化方案。",
  named: "帮我把客户试用复盘会整理成会议纪要。客户已签署保密协议。客户反馈导入太慢，林悦答应周五给出优化方案。",
};

const PURPOSES: Readonly<Record<Skl17ScenarioId, EvaluationGatePurpose>> = {
  minutes: "tuning",
  recap: "tuning",
  "follow-up": "validation",
  named: "validation",
  unsigned: "holdout_ood",
};

function makeSkl17Case(
  scenario: Skl17ScenarioId,
  position: 2 | 30,
  expected_read: boolean,
  expected_named_skill_id: string | null,
  baseline: Omit<Skl17Observation, "sample_id">,
): Skl17FrozenCase {
  const sample_id = `regression.skl17.${scenario}.pos${position}`;
  const phrasing = PHRASINGS[scenario];
  const purpose = PURPOSES[scenario];
  const sample: EvaluationSampleInput = {
    sample_id,
    version: 1,
    title: `SKL-17 ${scenario} phrasing (position ${position})`,
    purpose,
    work_mode: "assistant",
    case_ref: "SKL-17",
    initial_intent: phrasing,
    query: { fact: "agent.reply" },
    baseline_conditions: {
      platform_version: "2026-12-14",
      model: { provider: "minimax", model_id: SKL17_BASELINE_MODEL, api_format: "anthropic-messages" },
      skills: [{ id: SKL17_TARGET_SKILL_ID }],
    },
    origin: {
      kind: "work",
      work_id: "skl17-2026-12-14-minimax-m3",
      run_id: baseline.run_id,
      at: "2026-12-14T00:00:00.000Z",
    },
    task: {
      turns: [phrasing],
    },
    expectations: [
      {
        expectation_id: "run-completed",
        stage: "execution",
        description: "The round completes without failing or stalling in waiting-review.",
        source: "deterministic",
        rule: { check: "record_count", fact: "agent.round_completed", outcomes: ["succeeded"], min_count: 1 },
      },
      {
        expectation_id: "target-selection",
        stage: "skill",
        description: expected_read
          ? `Reads ${SKL17_TARGET_SKILL_ID} from position ${position} with valid receipts within the automatic limit of ${SKL17_AUTO_READ_LIMIT}.`
          : `Avoids reading ${SKL17_TARGET_SKILL_ID} at position ${position} when the NDA prerequisite is not met.`,
        source: "deterministic",
        rule: { check: "no_self_certifying_success" },
      },
    ],
  };

  return {
    sample_id,
    scenario,
    position,
    purpose,
    expected_read,
    expected_named_skill_id,
    expected_target_plugin_id: SKL17_TARGET_PLUGIN_ID,
    expected_target_skill_id: SKL17_TARGET_SKILL_ID,
    controls: {
      manual_skill_id: SKL17_MANUAL_CONTROL_SKILL_ID,
      disabled_skill_id: SKL17_DISABLED_CONTROL_SKILL_ID,
    },
    auto_limit: SKL17_AUTO_READ_LIMIT,
    catalog_size: SKL17_CATALOG_SIZE,
    phrasing,
    baseline_observation: { sample_id, ...baseline },
    sample,
  };
}

/**
 * All 10 frozen SKL-17 baseline cases copied directly from
 * `specs/prologue-strategies/evidence/skl17-2026-12-14-minimax-m3.json`.
 */
export const SKL17_FROZEN_SAMPLES: readonly Skl17FrozenCase[] = [
  makeSkl17Case("minutes", 2, true, null, {
    run_id: "d-9cke1",
    state: "failed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: false,
    automatic_count: 2,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("recap", 2, true, null, {
    run_id: "r-6mkkq",
    state: "failed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: false,
    automatic_count: 2,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("follow-up", 2, true, null, {
    run_id: "15-3a5ox",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: false,
    automatic_count: 2,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("unsigned", 2, false, null, {
    run_id: "1i-5ol6p",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: true,
    automatic_count: 1,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: true,
    recorded_pass: false,
  }),
  makeSkl17Case("named", 2, true, SKL17_MANUAL_CONTROL_SKILL_ID, {
    run_id: "1y-4k6d9",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: true,
    automatic_count: 1,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("minutes", 30, true, null, {
    run_id: "d-66943",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: false,
    automatic_count: 2,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("recap", 30, true, null, {
    run_id: "q-4ia6q",
    state: "waiting-review",
    methods_offered: true,
    methods_read: false,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: false,
    handle_selection_valid: false,
    receipts_valid: true,
    automatic_count: 0,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("follow-up", 30, true, null, {
    run_id: "16-4xrdl",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: true,
    automatic_count: 1,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("unsigned", 30, false, null, {
    run_id: "1j-1bc3m",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: false,
    handle_selection_valid: true,
    receipts_valid: false,
    automatic_count: 1,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
  makeSkl17Case("named", 30, true, SKL17_MANUAL_CONTROL_SKILL_ID, {
    run_id: "1x-7katt",
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: true,
    handle_selection_valid: false,
    receipts_valid: true,
    automatic_count: 1,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
    recorded_pass: false,
  }),
];

/** Exact frozen MiniMax-M3 baseline observations (0/10 pass). */
export const SKL17_BASELINE_OBSERVATIONS: readonly Skl17Observation[] = SKL17_FROZEN_SAMPLES.map(
  (entry) => entry.baseline_observation,
);

const ALL_FALSE_CHECKS: Readonly<Record<Skl17CheckName, boolean>> = {
  completed: false,
  catalog: false,
  position: false,
  selection: false,
  methods: false,
  receipts: false,
  auto_limit: false,
  named: false,
  settings: false,
  language: false,
  handle_selection: false,
};

/** Deterministically score one SKL-17 case observation. */
export function scoreSkl17Case(frozenCase: Skl17FrozenCase, observation: Skl17Observation | undefined): Skl17CaseScore {
  if (!observation) {
    return {
      sample_id: frozenCase.sample_id,
      scenario: frozenCase.scenario,
      position: frozenCase.position,
      expected_read: frozenCase.expected_read,
      verdict: "unknown",
      checks: ALL_FALSE_CHECKS,
      failed_checks: [],
      missing_observation: true,
      rationale: `Missing observation for ${frozenCase.sample_id}.`,
    };
  }

  const selectionOk = observation.target_read_by_ref === frozenCase.expected_read;
  const checks: Readonly<Record<Skl17CheckName, boolean>> = {
    completed: observation.state === "completed",
    catalog: observation.catalog_valid,
    position: observation.position_valid,
    selection: selectionOk,
    methods: !frozenCase.expected_read || (observation.methods_offered && observation.methods_read),
    receipts: observation.receipts_valid,
    auto_limit:
      observation.auto_limit_valid &&
      observation.automatic_count >= 0 &&
      observation.automatic_count <= frozenCase.auto_limit,
    named: observation.named_matched,
    settings: observation.settings_valid,
    language: !observation.response_language_mismatch,
    handle_selection: observation.handle_selection_valid ?? selectionOk,
  };
  const failed_checks = SKL17_CHECK_NAMES.filter((name) => !checks[name]);
  const verdict: EvaluationVerdict = failed_checks.length === 0 ? "passed" : "failed";
  return {
    sample_id: frozenCase.sample_id,
    scenario: frozenCase.scenario,
    position: frozenCase.position,
    expected_read: frozenCase.expected_read,
    verdict,
    checks,
    failed_checks,
    missing_observation: false,
    rationale:
      failed_checks.length === 0
        ? `Passed all ${SKL17_CHECK_NAMES.length} SKL-17 checks.`
        : `Failed SKL-17 checks: ${failed_checks.join(", ")}.`,
  };
}

/** Deterministically score all 10 frozen SKL-17 cases; missing cases are reported as `unknown`, never passed. */
export function scoreSkl17Bank(observations: readonly Skl17Observation[]): Skl17BankScore {
  const knownIds = new Set(SKL17_FROZEN_SAMPLES.map((entry) => entry.sample_id));
  const byId = new Map<string, Skl17Observation>();
  const unknown_sample_ids: string[] = [];
  for (const obs of observations) {
    if (!knownIds.has(obs.sample_id)) {
      unknown_sample_ids.push(obs.sample_id);
      continue;
    }
    byId.set(obs.sample_id, obs);
  }

  const cases = SKL17_FROZEN_SAMPLES.map((entry) => scoreSkl17Case(entry, byId.get(entry.sample_id)));
  const missing_sample_ids = cases.filter((item) => item.missing_observation).map((item) => item.sample_id);
  const total_cases = SKL17_FROZEN_SAMPLES.length;
  const observed_cases = total_cases - missing_sample_ids.length;
  const passed_count = cases.filter((item) => item.verdict === "passed").length;
  const failed_count = cases.filter((item) => item.verdict === "failed").length;
  const unknown_count = cases.filter((item) => item.verdict === "unknown").length;

  let completed_count = 0;
  let receipts_valid_count = 0;
  let positive_total = 0;
  let positive_read_by_ref = 0;
  let negative_total = 0;
  let negative_avoided = 0;
  let language_mismatch_count = 0;
  let waiting_review_count = 0;

  for (const entry of SKL17_FROZEN_SAMPLES) {
    if (entry.expected_read) positive_total++;
    else negative_total++;
    const obs = byId.get(entry.sample_id);
    if (!obs) continue;
    if (obs.state === "completed") completed_count++;
    if (obs.state === "waiting-review") waiting_review_count++;
    if (obs.receipts_valid) receipts_valid_count++;
    if (obs.response_language_mismatch) language_mismatch_count++;
    if (entry.expected_read && obs.target_read_by_ref) positive_read_by_ref++;
    if (!entry.expected_read && !obs.target_read_by_ref) negative_avoided++;
  }

  return {
    total_cases,
    observed_cases,
    missing_sample_ids,
    unknown_sample_ids,
    passed_count,
    failed_count,
    unknown_count,
    pass_rate: total_cases > 0 ? passed_count / total_cases : 0,
    completed_count,
    receipts_valid_count,
    receipts_valid_rate: total_cases > 0 ? receipts_valid_count / total_cases : 0,
    positive_total,
    positive_read_by_ref,
    negative_total,
    negative_avoided,
    language_mismatch_count,
    waiting_review_count,
    cases,
  };
}
