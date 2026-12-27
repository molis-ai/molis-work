import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import {
  EVALUATION_GATE_PURPOSES,
  EVALUATION_STAGES,
  EVALUATION_WORK_MODES,
  type EvaluationExperimentView,
  type EvaluationGatePurpose,
  type EvaluationGateReason,
  type EvaluationJudgeCalibration,
  type EvaluationLayerScore,
  type EvaluationMetricsSummarizeInput,
  type EvaluationMetricsSummary,
  type EvaluationRunComparison,
  type EvaluationRunView,
  type EvaluationStage,
  type EvaluationUnknownReason,
  type EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationOutcome, ObservationSummaryTotals } from "@molis-ai/molis-work-contracts/services/observation";
import type { StoredRunWithOutcomes } from "./store.js";
import { addUsage, funnelOf } from "./unknown-and-funnel.js";

function stageVerdictOf(run: EvaluationRunView, stage: EvaluationStage): EvaluationVerdict {
  const items = run.expectation_results.filter(item => item.stage === stage);
  // A stage with no expectation was not evaluated. Reporting it as `passed` would let a two-stage sample claim all six
  // stages were covered; the closed verdict set has `unknown` for exactly this (PWA-51, PWA-54).
  if (items.length === 0) return "unknown";
  if (items.some(item => item.effective_verdict === "failed")) return "failed";
  if (items.some(item => item.effective_verdict === "unknown")) return "unknown";
  return "passed";
}

function formatModels(run: EvaluationRunView): string {
  if (run.model_run_info && run.model_run_info.mode !== "none") {
    return `${run.model_run_info.mode}:${run.model_run_info.provider ?? "unknown"}/${run.model_run_info.model_id ?? "unknown"}`;
  }
  return run.observed_conditions.models.map(m => `${m.provider}/${m.model_id}`).sort().join(",") || "none";
}

const formatIds = (items: readonly { readonly id: string }[]): string => items.map(item => item.id).sort().join(",") || "none";

/**
 * Compare two runs across the six evaluation stages while explicitly separating shared conditions from changed or
 * incomparable conditions (PWA-51, PWA-54). Two runs of different `sample_id` or `sample_purpose` are marked
 * `comparable: false` rather than producing a misleading improvement claim.
 */
export function compareEvaluationRuns(baseline: EvaluationRunView, candidate: EvaluationRunView): EvaluationRunComparison {
  const shared: string[] = [];
  const differences: string[] = [];
  let comparable = true;
  const check = (same: boolean, sharedText: string, diffText: string, breaks = false) => {
    if (same) shared.push(sharedText);
    else {
      if (breaks) comparable = false;
      differences.push(diffText);
    }
  };
  const pair = (label: string, before: string, after: string, diffLabel: string) =>
    check(before === after, `${label}=${before}`, `${diffLabel}: ${before} -> ${after}`);

  check(baseline.sample_id === candidate.sample_id, `sample_id=${baseline.sample_id}`,
    `Different samples: ${baseline.sample_id} vs ${candidate.sample_id}`, true);
  check(baseline.sample_version === candidate.sample_version, `sample_version=${baseline.sample_version}`,
    `Different versions of the sample: v${baseline.sample_version} vs v${candidate.sample_version}`, true);
  if (baseline.funnel.execution_basis !== candidate.funnel.execution_basis) {
    comparable = false;
    differences.push("Runs and completions are counted in different units, so history rows and pieces of work cannot be compared");
  }
  check(baseline.sample_purpose === candidate.sample_purpose, `purpose=${baseline.sample_purpose}`,
    `Different sample purposes (tuning and independent validation are not comparable): ${baseline.sample_purpose} vs ${candidate.sample_purpose}`, true);
  pair("execution_kind", baseline.execution_kind, candidate.execution_kind, "Execution kind changed");
  pair("platform", baseline.observed_conditions.platform_versions.join(",") || "none",
    candidate.observed_conditions.platform_versions.join(",") || "none", "Platform version changed");
  pair("model", formatModels(baseline), formatModels(candidate), "Model changed");
  pair("skills", formatIds(baseline.observed_conditions.skills), formatIds(candidate.observed_conditions.skills), "Skills changed");
  pair("plugins", formatIds(baseline.observed_conditions.plugins), formatIds(candidate.observed_conditions.plugins), "Plugin versions changed");
  if (baseline.coverage_limitations.length > 0 || candidate.coverage_limitations.length > 0) {
    differences.push(`Coverage limits: baseline(${baseline.coverage_limitations.length}) / candidate(${candidate.coverage_limitations.length})`);
  }

  const stage_diffs = EVALUATION_STAGES.map(stage => {
    const baseVerdict = stageVerdictOf(baseline, stage);
    const candVerdict = stageVerdictOf(candidate, stage);
    const baseMap = new Map(baseline.expectation_results.filter(r => r.stage === stage).map(r => [r.expectation_id, r.effective_verdict]));
    const candMap = new Map(candidate.expectation_results.filter(r => r.stage === stage).map(r => [r.expectation_id, r.effective_verdict]));
    const changed = Array.from(new Set([...baseMap.keys(), ...candMap.keys()])).sort().filter(id => baseMap.get(id) !== candMap.get(id));
    const summary = baseVerdict === candVerdict && changed.length === 0
      ? `Stage ${stage} stays ${candVerdict}`
      : `Stage ${stage} went from ${baseVerdict} to ${candVerdict} (expectations changed: ${changed.join(", ") || "none"})`;
    return { stage, baseline_verdict: baseVerdict, candidate_verdict: candVerdict, changed_expectation_ids: changed, summary };
  });

  return {
    sample_id: baseline.sample_id,
    baseline_run_id: baseline.run_id,
    candidate_run_id: candidate.run_id,
    comparable,
    shared_conditions: shared,
    incomparable_differences: differences,
    verdict_change: { from: baseline.effective_verdict, to: candidate.effective_verdict },
    usage: { baseline: baseline.usage, candidate: candidate.usage },
    stage_diffs,
  };
}

export function summarizeEvaluationMetrics(
  input: EvaluationMetricsSummarizeInput,
  stored: readonly StoredRunWithOutcomes[],
  selectedSampleCount: number,
  /** What the platform counted over the records the runs cited: all of them together, and each run's own. */
  evidence: { readonly totals?: ObservationSummaryTotals; readonly byRun: ReadonlyMap<string, ObservationSummaryTotals> },
): EvaluationMetricsSummary {
  const verdictCounts: Record<EvaluationVerdict, number> = { passed: 0, failed: 0, unknown: 0 };
  const unknownReasonCounts: Partial<Record<EvaluationUnknownReason, number>> = {};
  const workOutcomeCounts: Partial<Record<ObservationOutcome, number>> = {};
  let excludedExecutionRuns = 0;
  const unattributedInteractions = { presented: 0, viewed: 0, selected: 0, adopted: 0, modified_after_adoption: 0, undone_or_reworked: 0 };
  const interactions = Object.keys(unattributedInteractions) as (keyof typeof unattributedInteractions)[];
  for (const { view, outcomeCounts } of stored) {
    verdictCounts[view.effective_verdict] += 1;
    for (const reason of view.unknown_reasons) unknownReasonCounts[reason] = (unknownReasonCounts[reason] ?? 0) + 1;
    for (const [outcome, count] of Object.entries(outcomeCounts)) {
      if (typeof count === "number") {
        const key = outcome as ObservationOutcome;
        workOutcomeCounts[key] = (workOutcomeCounts[key] ?? 0) + count;
      }
    }
    const found = evidence.byRun.get(view.run_id), counted = funnelOf(found?.work);
    for (const stage of interactions) unattributedInteractions[stage] += Math.max(0, view.funnel[stage] - counted[stage]);
    const completeBasis = (found?.records.rows ?? 0) === view.observed_conditions.record_count;
    if (!completeBasis && (view.funnel.execution_basis !== "owner_work" ||
      counted.executed < view.funnel.executed || counted.completed < view.funnel.completed)) excludedExecutionRuns++;
  }

  const totals = { ...funnelOf(evidence.totals?.work), excluded_execution_runs: excludedExecutionRuns, unattributed_interactions: unattributedInteractions };
  for (const stage of interactions) totals[stage] += unattributedInteractions[stage];
  const denominator = stored.length;
  const evaluableCount = verdictCounts.passed + verdictCounts.failed;
  const evaluableRatio = denominator === 0 ? 0 : Number((evaluableCount / denominator).toFixed(4));

  const byWorkMode = EVALUATION_WORK_MODES.flatMap(mode => {
    const subset = stored.filter(({ view }) => view.work_mode === mode);
    if (subset.length === 0) return [];
    const counts = { passed: 0, failed: 0, unknown: 0 };
    for (const { view } of subset) counts[view.effective_verdict] += 1;
    return [{ work_mode: mode, denominator: subset.length, ...counts }];
  });

  return {
    purpose: input.purpose,
    window: { since: input.since ?? null, until: input.until ?? null },
    sample_count: new Set(stored.map(({ view }) => view.sample_id)).size,
    selected_sample_count: selectedSampleCount,
    denominator,
    evaluable_count: evaluableCount,
    evaluable_ratio: evaluableRatio,
    verdict_counts: verdictCounts,
    unknown_reason_counts: unknownReasonCounts,
    work_outcome_counts: workOutcomeCounts,
    funnel_totals: totals,
    by_work_mode: byWorkMode,
    usage_totals: addUsage(stored.map(({ view }) => view.usage)),
    judge_calibration: calibrationOf(stored.map(({ view }) => view)),
  };
}

/** Each judge beside the person who reviewed its marks: only a review of that very expectation says anything about it. */
function calibrationOf(runs: readonly EvaluationRunView[]): readonly EvaluationJudgeCalibration[] {
  const judges = new Map<string, { -readonly [Key in keyof EvaluationJudgeCalibration]: EvaluationJudgeCalibration[Key] }>();
  for (const result of runs.flatMap(run => run.expectation_results)) {
    const { judge, automated_verdict: marked, effective_verdict: reviewed } = result;
    if (!judge || result.verdict_source !== "human_review" || marked === "unknown" || reviewed === "unknown") continue;
    const key = JSON.stringify([judge.prompt_hash, judge.model?.provider ?? null, judge.model?.model_id ?? null]);
    const line = judges.get(key) ?? { prompt_hash: judge.prompt_hash, ...(judge.model ? { model: judge.model } : {}), reviewed: 0, agreed: 0, passed_wrongly: 0, failed_wrongly: 0 };
    line.reviewed++;
    if (marked === reviewed) line.agreed++; else if (marked === "passed") line.passed_wrongly++; else line.failed_wrongly++;
    judges.set(key, line);
  }
  return [...judges.values()];
}

type Runs = readonly EvaluationRunView[];
type ExperimentScore = Pick<EvaluationExperimentView, "layers" | "gate" | "counterexamples" | "not_compared" | "judge_prompt_hashes">;

function groupBySample(runs: Runs): ReadonlyMap<string, Runs> {
  const held = new Map<string, EvaluationRunView[]>();
  for (const run of runs) held.set(run.sample_id, [...held.get(run.sample_id) ?? [], run]);
  return held;
}

/** Asked several times, a question is right only when it was right every time. */
const groupVerdictOf = (runs: Runs): EvaluationVerdict =>
  runs.some(run => run.effective_verdict === "failed") ? "failed" : runs.some(run => run.effective_verdict === "unknown") ? "unknown" : "passed";

/** Who judged the runs: the same question marked by two judges shows the change of judge as well. */
const judgesOf = (runs: Runs): string[] => [...new Set(runs.flatMap(run => run.expectation_results.flatMap(({ judge }) =>
  judge ? [JSON.stringify([judge.prompt_hash, judge.model?.provider ?? null, judge.model?.model_id ?? null])] : [])))].sort(compareCodeUnits);

/** What the verdict rested on can no longer be read back, so the run says nothing about the change. */
const basisGone = (runs: Runs) => runs.some(run => run.unknown_reasons.some(reason => reason === "evidence_missing" || reason.startsWith("coverage_gap_")));

function whyNotCompared(baseline: Runs, candidate: Runs): EvaluationExperimentView["not_compared"][number]["reason"] | undefined {
  // What the person asks for themselves says nothing about whether a change holds for everyone.
  if ([...baseline, ...candidate].some(run => run.sample_purpose === "own")) return "own_question";
  if (!baseline.length || !candidate.length) return "one_side_only";
  if (new Set([...baseline, ...candidate].map(run => run.sample_version)).size > 1) return "different_version";
  if (basisGone(baseline) || basisGone(candidate)) return "basis_gone";
  const before = judgesOf(baseline), after = judgesOf(candidate);
  return before.length && after.length && before.join() !== after.join() ? "different_judge" : undefined;
}

type ComparedQuestion = { readonly baseline: Runs; readonly candidate: Runs };

/** Missing usage or time leaves that measure undecided. */
function comparableCosts(questions: readonly ComparedQuestion[]): [number, number][] {
  const usage = (side: "baseline" | "candidate") => addUsage(questions.flatMap(question => question[side].map(run => run.usage)));
  const before = usage("baseline"), after = usage("candidate"), trials = questions.reduce((sum, question) => sum + question.baseline.length, 0);
  const costs: [number, number][] = [];
  if (!before.requests_without_usage && !after.requests_without_usage) costs.push([before.input_tokens + before.output_tokens, after.input_tokens + after.output_tokens]);
  if (before.timed_runs === trials && after.timed_runs === trials && before.elapsed_ms !== null && after.elapsed_ms !== null) costs.push([before.elapsed_ms, after.elapsed_ms]);
  return costs;
}

function gateOf(layers: readonly EvaluationLayerScore[], regressed: ReadonlySet<EvaluationGatePurpose>, questions: readonly ComparedQuestion[]): EvaluationExperimentView["gate"] {
  const compared = new Map(layers.map(layer => [layer.purpose, layer])), reasons: EvaluationGateReason[] = [];
  if (!layers.length) reasons.push("nothing_comparable");
  else {
    if (!compared.has("validation")) reasons.push("validation_missing");
    if (!compared.has("holdout_ood")) reasons.push("holdout_missing");
  }
  if (regressed.has("validation")) reasons.push("validation_worse");
  if (regressed.has("holdout_ood")) reasons.push("holdout_worse");
  if (layers.some(layer => layer.candidate.unknown > layer.baseline.unknown)) reasons.push("less_evidence");
  // Passing requires every trial to pass. Dropping a failed trial can change the displayed score
  // without a single new answer. Only like-for-like workloads can earn admission, even on quality.
  const sameTrials = questions.every(({ baseline, candidate }) => baseline.length === candidate.length);
  const better = sameTrials && layers.some(layer => layer.candidate.passed > layer.baseline.passed);
  const costs = sameTrials ? comparableCosts(questions) : [];
  const cheaper = costs.some(([was, is]) => is < was), dearer = costs.some(([was, is]) => is > was);
  if (layers.length && !better && (!cheaper || dearer)) reasons.push("nothing_better");
  if (dearer) reasons.push("cost_worse");
  return { admitted: reasons.every(reason => reason === "cost_worse"), reasons };
}

/**
 * A change's score, question by question over those both sides answered under the same conditions. The gate is on the questions it was not tuned
 * on: one that was right and is now wrong stops it, however many others it fixed, and a change that is no better anywhere has nothing to be
 * kept for. What it costs is weighed only when the answers are no worse.
 */
export function scoreExperiment(baselineRuns: Runs, candidateRuns: Runs): ExperimentScore {
  const before = groupBySample(baselineRuns), after = groupBySample(candidateRuns);
  const not_compared: ExperimentScore["not_compared"][number][] = [], counterexamples: ExperimentScore["counterexamples"][number][] = [];
  const compared = new Map<EvaluationGatePurpose, ComparedQuestion[]>(), regressed = new Set<EvaluationGatePurpose>();
  for (const sample_id of [...new Set([...before.keys(), ...after.keys()])].sort(compareCodeUnits)) {
    const baseline = before.get(sample_id) ?? [], candidate = after.get(sample_id) ?? [], reason = whyNotCompared(baseline, candidate);
    if (reason) { not_compared.push({ sample_id, reason }); continue; }
    const purpose = baseline[0]!.sample_purpose as EvaluationGatePurpose;
    compared.set(purpose, [...compared.get(purpose) ?? [], { baseline, candidate }]);
    const worse = candidate.find(run => run.effective_verdict === "failed");
    if (worse && groupVerdictOf(baseline) === "passed") {
      regressed.add(purpose);
      counterexamples.push({ sample_id, baseline_run_id: baseline[0]!.run_id, candidate_run_id: worse.run_id });
    }
  }
  const side = (questions: readonly Runs[]) => {
    const verdicts = questions.map(groupVerdictOf), count = (verdict: EvaluationVerdict) => verdicts.filter(item => item === verdict).length;
    const { timed_runs: _, ...usage } = addUsage(questions.flat().map(run => run.usage));
    return { passed: count("passed"), failed: count("failed"), unknown: count("unknown"), usage };
  };
  const layers = EVALUATION_GATE_PURPOSES.flatMap((purpose): EvaluationLayerScore[] => {
    const questions = compared.get(purpose);
    return questions ? [{ purpose, compared: questions.length, baseline: side(questions.map(item => item.baseline)), candidate: side(questions.map(item => item.candidate)) }] : [];
  });
  const judge_prompt_hashes = [...new Set([...baselineRuns, ...candidateRuns].flatMap(run => run.expectation_results.flatMap(result => result.judge ? [result.judge.prompt_hash] : [])))].sort(compareCodeUnits);
  return { layers, gate: gateOf(layers, regressed, [...compared.values()].flat()), counterexamples, not_compared, judge_prompt_hashes };
}
