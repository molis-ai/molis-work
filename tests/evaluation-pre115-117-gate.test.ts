import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { evaluationActions, type EvaluationSampleInput } from "@molis-ai/molis-work-contracts/services/evaluation";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { EVALUATION_BANK, EvaluationService } from "@molis-ai/molis-work-service-evaluation";
import {
  CUI91_3_BASELINE_COMMIT,
  CUI91_3_BASELINE_OBSERVATIONS,
  CUI91_3_BASELINE_SUMMARY,
  CUI91_3_EVIDENCE_PATH,
  CUI91_3_FROZEN_SAMPLES,
  scoreCui91_3Bank,
  scoreCui91_3Case,
  type Cui91_3Observation,
} from "./fixtures/pre115-117-gate/cui91-3-regression.js";
import {
  PRE_115_117_BASELINE_GATE_RECORD,
  PRE_115_117_GATE_THRESHOLDS,
  PRE_115_117_LIVE_MODEL_STATUS,
  evaluatePre115117ReadinessGate,
} from "./fixtures/pre115-117-gate/readiness-gate.js";
import {
  SKL17_AUTO_READ_LIMIT,
  SKL17_BASELINE_MODEL,
  SKL17_BASELINE_OBSERVATIONS,
  SKL17_EVIDENCE_PATH,
  SKL17_FROZEN_SAMPLES,
  scoreSkl17Bank,
  scoreSkl17Case,
  type Skl17Observation,
} from "./fixtures/pre115-117-gate/skl17-regression.js";
import { ObservationLayer, observationKeys } from "@molis-ai/molis-work-service-observation";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

installHostUiText();

const person: ActionCallContext = {
  actor_id: LOCAL_PERSON_ACTOR_ID,
  audience: "user",
  principal: { kind: "human", entry: "workbench" },
  project_id: null,
  permissions: [],
};

function hasAdditionalPropertiesFalse(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasAdditionalPropertiesFalse);
  const record = value as Record<string, unknown>;
  if (record.additionalProperties === false) return true;
  return Object.values(record).some(hasAdditionalPropertiesFalse);
}

function passingSkl17Observations(): Skl17Observation[] {
  return SKL17_FROZEN_SAMPLES.map((entry) => ({
    sample_id: entry.sample_id,
    run_id: `candidate-${entry.scenario}-pos${entry.position}`,
    state: "completed",
    methods_offered: true,
    methods_read: true,
    catalog_valid: true,
    position_valid: true,
    target_read_by_ref: entry.expected_read,
    receipts_valid: true,
    automatic_count: entry.expected_read ? 1 : 0,
    auto_limit_valid: true,
    named_matched: true,
    settings_valid: true,
    response_language_mismatch: false,
  }));
}

function passingCui91_3Observations(): Cui91_3Observation[] {
  return CUI91_3_FROZEN_SAMPLES.map((entry) => ({
    sample_id: entry.sample_id,
    usable: entry.expected_trials,
    partial: 0,
    wrong: 0,
    undelivered: 0,
    non_informative_paragraphs: 0,
  }));
}

function createSampleStoreFixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(), "eval-pre115-117-"));
  const secrets = new Map<string, string>();
  const layer = new ObservationLayer({
    home,
    env: {
      platformVersion: "0.30.0",
      now: () => new Date("2026-12-19T00:00:00.000Z"),
      projectClass: () => undefined,
      readableProjects: async () => [],
    },
    keys: (has) =>
      observationKeys(
        {
          get: (key) => secrets.get(key) ?? null,
          createIfAbsent: (key, value) => {
            if (secrets.has(key)) return false;
            secrets.set(key, value);
            return true;
          },
        },
        has,
      ),
    flushDelayMs: 5,
  });
  const service = new ActionService(undefined, {
    observed: (caller, action, value) => layer.observed(caller, action, value),
    pluginPermits: permitsInOneSpace,
  });
  const obsBound = layer.actions(() => {});
  service.registerProvider({
    provider: { provider_id: "system.observation", title: "Observation", kind: "system" },
    definitions: obsBound.definitions,
    handlers: obsBound.handlers,
  });
  const evaluation = new EvaluationService({
    home,
    clientFor: () => service,
    now: () => new Date("2026-12-19T00:00:00.000Z"),
  });
  service.registerProvider(evaluation.provider());
  t.after(() => {
    evaluation.close();
    layer.close();
    rmSync(home, { recursive: true, force: true });
  });
  return typedActionClient(service);
}

interface RawSkl17Artifact {
  readonly model: string;
  readonly stub: boolean;
  readonly results: readonly {
    readonly scenario: string;
    readonly position: number;
    readonly phrasing: string;
    readonly expected_target: {
      readonly source: { readonly kind: string; readonly plugin_id: string };
      readonly skill_id: string;
      readonly install_id: string;
    };
    readonly expected_read: boolean;
    readonly expected_named: { readonly skill_id: string } | null;
    readonly state: string;
    readonly run_id: string;
    readonly methods_offered: boolean;
    readonly methods_read: boolean;
    readonly skill_reads: readonly {
      readonly ref: {
        readonly source: { readonly kind: string; readonly plugin_id: string };
        readonly skill_id: string;
        readonly install_id: string;
      };
    }[];
    readonly automatic_count: number;
    readonly final_text: string;
    readonly checks: Readonly<Record<string, boolean>>;
    readonly pass: boolean;
  }[];
}

test("PR-E1: frozen SKL-17 and 91-3 banks stay separate from EVALUATION_BANK and register cleanly in EvaluationService", async (t) => {
  const bankIds = new Set(EVALUATION_BANK.map((sample) => sample.sample_id));
  for (const entry of SKL17_FROZEN_SAMPLES) assert.equal(bankIds.has(entry.sample_id), false);
  for (const entry of CUI91_3_FROZEN_SAMPLES) assert.equal(bankIds.has(entry.sample_id), false);

  const allSamples: readonly EvaluationSampleInput[] = [
    ...SKL17_FROZEN_SAMPLES.map((entry) => entry.sample),
    ...CUI91_3_FROZEN_SAMPLES.map((entry) => entry.sample),
  ];
  assert.equal(SKL17_FROZEN_SAMPLES.length, 10);
  assert.equal(CUI91_3_FROZEN_SAMPLES.length, 12);
  assert.equal(new Set(allSamples.map((sample) => sample.sample_id)).size, 22);
  assert.equal(hasAdditionalPropertiesFalse(allSamples), false);

  assert.deepEqual([...new Set(SKL17_FROZEN_SAMPLES.map((entry) => entry.purpose))].sort(), [
    "holdout_ood",
    "tuning",
    "validation",
  ]);
  assert.deepEqual([...new Set(CUI91_3_FROZEN_SAMPLES.map((entry) => entry.purpose))].sort(), [
    "holdout_ood",
    "tuning",
    "validation",
  ]);

  const client = createSampleStoreFixture(t);
  // Touch observation so the shared block is initialized before samplesPut.
  await client.invoke(person, observationActions.settingsGet, {});
  for (const sample of allSamples) {
    const saved = await client.invoke(person, evaluationActions.samplesPut, sample);
    assert.equal(saved.created, true, `expected ${sample.sample_id} to register cleanly`);
    assert.equal(saved.sample.sample_id, sample.sample_id);
  }
});

test("PR-E1: frozen SKL-17 baseline matches the real MiniMax-M3 evidence file verbatim", () => {
  const raw = JSON.parse(readFileSync(SKL17_EVIDENCE_PATH, "utf8")) as RawSkl17Artifact;
  assert.equal(raw.model, SKL17_BASELINE_MODEL);
  assert.equal(raw.stub, false);
  assert.equal(raw.results.length, SKL17_FROZEN_SAMPLES.length);

  for (const frozen of SKL17_FROZEN_SAMPLES) {
    const record = raw.results.find((item) => item.scenario === frozen.scenario && item.position === frozen.position);
    assert.ok(record, `missing evidence entry for ${frozen.sample_id}`);
    assert.equal(frozen.phrasing, record.phrasing);
    assert.equal(frozen.expected_read, record.expected_read);
    assert.equal(frozen.expected_named_skill_id, record.expected_named?.skill_id ?? null);
    assert.equal(frozen.expected_target_plugin_id, record.expected_target.source.plugin_id);
    assert.equal(frozen.expected_target_skill_id, record.expected_target.skill_id);

    const obs = frozen.baseline_observation;
    const targetReadByRef = record.skill_reads.some(
      (item) =>
        item.ref.source.kind === record.expected_target.source.kind &&
        item.ref.source.plugin_id === record.expected_target.source.plugin_id &&
        item.ref.skill_id === record.expected_target.skill_id &&
        item.ref.install_id === record.expected_target.install_id,
    );
    const latinLetters = (record.final_text.match(/[A-Za-z]/g) ?? []).length;
    const cjkChars = (record.final_text.match(/[\u4e00-\u9fff]/g) ?? []).length;
    const languageMismatch = record.final_text.length > 0 && latinLetters > cjkChars * 2;

    assert.equal(obs.run_id, record.run_id);
    assert.equal(obs.state, record.state);
    assert.equal(obs.methods_offered, record.methods_offered);
    assert.equal(obs.methods_read, record.methods_read);
    assert.equal(obs.catalog_valid, record.checks.catalog);
    assert.equal(obs.position_valid, record.checks.position);
    assert.equal(obs.target_read_by_ref, targetReadByRef);
    assert.equal(obs.handle_selection_valid, record.checks.selection);
    assert.equal(obs.receipts_valid, record.checks.receipts);
    assert.equal(obs.automatic_count, record.automatic_count);
    assert.equal(obs.auto_limit_valid, record.checks.auto_limit);
    assert.equal(obs.named_matched, record.checks.named);
    assert.equal(obs.settings_valid, record.checks.settings);
    assert.equal(obs.response_language_mismatch, languageMismatch);
    assert.equal(obs.recorded_pass, record.pass);
  }
});

test("PR-E1: SKL-17 scorer reproduces 0/10 baseline failures and passes 10/10 clean candidate runs", () => {
  const baseline = scoreSkl17Bank(SKL17_BASELINE_OBSERVATIONS);
  assert.equal(baseline.total_cases, 10);
  assert.equal(baseline.observed_cases, 10);
  assert.equal(baseline.passed_count, 0);
  assert.equal(baseline.failed_count, 10);
  assert.equal(baseline.unknown_count, 0);
  assert.equal(baseline.completed_count, 7);
  assert.equal(baseline.waiting_review_count, 1);
  assert.equal(baseline.receipts_valid_count, 5);
  assert.equal(baseline.positive_total, 8);
  assert.equal(baseline.positive_read_by_ref, 7);
  assert.equal(baseline.negative_total, 2);
  assert.equal(baseline.negative_avoided, 1);
  assert.equal(baseline.language_mismatch_count, 1);

  const unsignedPos2 = baseline.cases.find((item) => item.sample_id === "regression.skl17.unsigned.pos2")!;
  assert.ok(unsignedPos2.failed_checks.includes("selection"));
  assert.ok(unsignedPos2.failed_checks.includes("language"));

  const recapPos30 = baseline.cases.find((item) => item.sample_id === "regression.skl17.recap.pos30")!;
  assert.ok(recapPos30.failed_checks.includes("completed"));
  assert.ok(recapPos30.failed_checks.includes("methods"));
  assert.ok(recapPos30.failed_checks.includes("selection"));

  const candidate = scoreSkl17Bank(passingSkl17Observations());
  assert.equal(candidate.passed_count, 10);
  assert.equal(candidate.failed_count, 0);
  assert.equal(candidate.unknown_count, 0);
  assert.equal(candidate.pass_rate, 1);
  assert.equal(candidate.receipts_valid_rate, 1);
  assert.equal(candidate.language_mismatch_count, 0);

  // Fault injection on a single SKL-17 case flips it to failed deterministically.
  const target = SKL17_FROZEN_SAMPLES[0]!;
  const overLimit = scoreSkl17Case(target, {
    ...passingSkl17Observations()[0]!,
    automatic_count: SKL17_AUTO_READ_LIMIT + 1,
    receipts_valid: false,
  });
  assert.equal(overLimit.verdict, "failed");
  assert.deepEqual(overLimit.failed_checks, ["receipts", "auto_limit"]);

  // Missing observations stay unknown, never passed.
  const partial = scoreSkl17Bank([
    ...passingSkl17Observations().slice(0, 9),
    { ...passingSkl17Observations()[0]!, sample_id: "unknown.sample" },
  ]);
  assert.equal(partial.observed_cases, 9);
  assert.equal(partial.unknown_count, 1);
  assert.deepEqual(partial.missing_sample_ids, [SKL17_FROZEN_SAMPLES[9]!.sample_id]);
  assert.deepEqual(partial.unknown_sample_ids, ["unknown.sample"]);
});

test("PR-E1: 91-3 scorer matches frozen 2026-12-17 evidence totals and validates counts deterministically", () => {
  const baseline = scoreCui91_3Bank(CUI91_3_BASELINE_OBSERVATIONS, {
    recorded_non_informative_paragraphs: CUI91_3_BASELINE_SUMMARY.non_informative_paragraphs,
  });
  assert.equal(CUI91_3_BASELINE_SUMMARY.commit, CUI91_3_BASELINE_COMMIT);
  assert.equal(CUI91_3_BASELINE_SUMMARY.rerun_since_62_1a, false);
  assert.equal(baseline.core_trials, 27);
  assert.equal(baseline.core_usable, 10);
  assert.equal(baseline.core_partial, 10);
  assert.equal(baseline.core_wrong, 0);
  assert.equal(baseline.core_undelivered, 7);
  assert.equal(baseline.total_trials, 30);
  assert.equal(baseline.weekly_report_trials, 12 + 1);
  assert.equal(baseline.weekly_report_usable, 0);
  assert.equal(baseline.weekly_report_600px_observed, true);
  assert.equal(baseline.weekly_report_600px_usable, 0);
  assert.equal(baseline.weekly_report_600px_trials, 1);
  assert.equal(baseline.total_non_informative_paragraphs, 15);
  assert.equal(baseline.passed_case_count, 1); // json-25-items: 3/3 usable

  // Core weekly report subset alone matches spec.md#L308: 12 runs = 0 usable, 5 partial, 7 undelivered.
  const coreWeekly = baseline.cases.filter((item) => item.core_matrix && item.weekly_report_subset);
  assert.equal(
    coreWeekly.reduce((sum, item) => sum + item.total_trials, 0),
    12,
  );
  assert.equal(
    coreWeekly.reduce((sum, item) => sum + item.usable, 0),
    0,
  );
  assert.equal(
    coreWeekly.reduce((sum, item) => sum + item.partial, 0),
    5,
  );
  assert.equal(
    coreWeekly.reduce((sum, item) => sum + item.undelivered, 0),
    7,
  );

  const passed = scoreCui91_3Bank(passingCui91_3Observations());
  assert.equal(passed.passed_case_count, 12);
  assert.equal(passed.failed_case_count, 0);
  assert.equal(passed.unknown_case_count, 0);
  assert.equal(passed.core_usable_rate, 1);
  assert.equal(passed.weekly_report_usable_rate, 1);
  assert.equal(passed.total_non_informative_paragraphs, 0);

  // Under-sampled observations stay unknown, never falsely passed.
  const first = CUI91_3_FROZEN_SAMPLES[0]!;
  const underSampled = scoreCui91_3Case(first, {
    sample_id: first.sample_id,
    usable: 1,
    partial: 0,
    wrong: 0,
    undelivered: 0,
  });
  assert.equal(underSampled.verdict, "unknown");

  assert.throws(
    () => scoreCui91_3Case(first, { sample_id: first.sample_id, usable: -1, partial: 0, wrong: 0, undelivered: 0 }),
    (error: unknown) => error instanceof RangeError && /non-negative integers/.test(error.message),
  );
  assert.throws(
    () => scoreCui91_3Bank(passingCui91_3Observations(), { recorded_non_informative_paragraphs: -2 }),
    (error: unknown) => error instanceof RangeError && /non-negative integer/.test(error.message),
  );
});

test("PR-E1: pre-115/117 readiness gate blocks baseline, simulated runs, and regressions, and passes only live runs meeting thresholds", () => {
  // Baseline record reflects honest unrun live-model status and blocks both batches.
  assert.equal(PRE_115_117_LIVE_MODEL_STATUS.status, "unrun");
  assert.equal(PRE_115_117_LIVE_MODEL_STATUS.real_home_forbidden, true);
  assert.equal(PRE_115_117_BASELINE_GATE_RECORD.status, "blocked");
  assert.equal(PRE_115_117_BASELINE_GATE_RECORD.ready, false);
  assert.deepEqual(PRE_115_117_BASELINE_GATE_RECORD.evidence_refs, [SKL17_EVIDENCE_PATH, CUI91_3_EVIDENCE_PATH]);
  const baselineCodes = new Set(PRE_115_117_BASELINE_GATE_RECORD.blocking_reasons.map((reason) => reason.code));
  assert.ok(baselineCodes.has("live_model_required"));
  assert.ok(baselineCodes.has("skl17_pass_rate_below_threshold"));
  assert.ok(baselineCodes.has("skl17_receipts_below_threshold"));
  assert.ok(baselineCodes.has("skl17_language_mismatch"));
  assert.ok(baselineCodes.has("cui91_3_core_usable_below_threshold"));
  assert.ok(baselineCodes.has("cui91_3_weekly_report_below_threshold"));
  assert.ok(baselineCodes.has("cui91_3_600px_weekly_report_unusable"));
  assert.ok(baselineCodes.has("cui91_3_non_informative_paragraphs_present"));

  // Even 100% simulated/stub runs remain blocked.
  const simulated = evaluatePre115117ReadinessGate({
    execution_kind: "simulated",
    skl17_observations: passingSkl17Observations(),
    cui91_3_observations: passingCui91_3Observations(),
  });
  assert.equal(simulated.status, "blocked");
  assert.equal(simulated.ready, false);
  assert.deepEqual(
    simulated.blocking_reasons.map((reason) => reason.code),
    ["live_model_required"],
  );

  // Live run meeting every threshold passes cleanly.
  const ready = evaluatePre115117ReadinessGate({
    execution_kind: "live_model",
    revision: "candidate-head",
    model_id: "candidate-model",
    skl17_observations: passingSkl17Observations(),
    cui91_3_observations: passingCui91_3Observations(),
  });
  assert.equal(ready.status, "ready");
  assert.equal(ready.ready, true);
  assert.equal(ready.live_model_status.status, "live_model");
  assert.deepEqual(ready.blocking_reasons, []);

  // Below-threshold live regressions block with precise structured codes.
  const degradedCui = passingCui91_3Observations().map((item) => {
    if (item.sample_id === "regression.cui91_3.weekly-report-600px") {
      return { ...item, usable: 0, undelivered: 1 };
    }
    if (item.sample_id === "regression.cui91_3.missing-refund-original") {
      return { ...item, usable: 0, wrong: 1, partial: 2, non_informative_paragraphs: 3 };
    }
    return item;
  });
  const degraded = evaluatePre115117ReadinessGate({
    execution_kind: "live_model",
    skl17_observations: passingSkl17Observations().slice(0, 9),
    cui91_3_observations: degradedCui,
    thresholds: PRE_115_117_GATE_THRESHOLDS,
  });
  assert.equal(degraded.status, "blocked");
  assert.equal(degraded.ready, false);
  const degradedCodes = new Set(degraded.blocking_reasons.map((reason) => reason.code));
  assert.ok(degradedCodes.has("skl17_incomplete"));
  assert.ok(degradedCodes.has("skl17_pass_rate_below_threshold"));
  assert.ok(degradedCodes.has("cui91_3_600px_weekly_report_unusable"));
  assert.ok(degradedCodes.has("cui91_3_wrong_outputs_present"));
  assert.ok(degradedCodes.has("cui91_3_non_informative_paragraphs_present"));
});
