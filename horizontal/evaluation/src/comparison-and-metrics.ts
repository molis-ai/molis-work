import {
  EVALUATION_STAGES,
  EVALUATION_WORK_MODES,
  type EvaluationJudgeCalibration,
  type EvaluationMetricsSummarizeInput,
  type EvaluationMetricsSummary,
  type EvaluationRunComparison,
  type EvaluationRunView,
  type EvaluationStage,
  type EvaluationUnknownReason,
  type EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { ObservationOutcome, ObservationSummaryTotals } from "@molis-ai/molis-work-contracts/services/observation";
import { funnelOf } from "./unknown-and-funnel.js";
import { addUsage } from "./usage.js";
import type { StoredRunWithOutcomes } from "./store.js";

function stageVerdictOf(run: EvaluationRunView, stage: EvaluationStage): EvaluationVerdict {
  const items = run.expectation_results.filter((item) => item.stage === stage);
  // A stage with no expectation was not evaluated. Reporting it as `passed` would let a two-stage sample claim all six
  // stages were covered; the closed verdict set has `unknown` for exactly this (PWA-51, PWA-54).
  if (items.length === 0) return "unknown";
  if (items.some((item) => item.effective_verdict === "failed")) return "failed";
  if (items.some((item) => item.effective_verdict === "unknown")) return "unknown";
  return "passed";
}

function formatModels(run: EvaluationRunView): string {
  if (run.model_run_info && run.model_run_info.mode !== "none") {
    return `${run.model_run_info.mode}:${run.model_run_info.provider ?? "unknown"}/${run.model_run_info.model_id ?? "unknown"}`;
  }
  if (run.observed_conditions.models.length > 0) {
    return run.observed_conditions.models.map((m) => `${m.provider}/${m.model_id}`).sort().join(",");
  }
  return "none";
}

function formatSkills(run: EvaluationRunView): string {
  return run.observed_conditions.skills.map((s) => s.id).sort().join(",") || "none";
}

function formatPlugins(run: EvaluationRunView): string {
  return run.observed_conditions.plugins.map((p) => p.id).sort().join(",") || "none";
}

/**
 * Compare two runs across the six evaluation stages while explicitly separating shared conditions from changed or
 * incomparable conditions (PWA-51, PWA-54). Two runs of different `sample_id` or `sample_purpose` are marked
 * `comparable: false` rather than producing a misleading improvement claim.
 */
export function compareEvaluationRuns(baseline: EvaluationRunView, candidate: EvaluationRunView): EvaluationRunComparison {
  const shared: string[] = [];
  const differences: string[] = [];
  let comparable = true;

  if (baseline.sample_id === candidate.sample_id) {
    shared.push(`sample_id=${baseline.sample_id}`);
  } else {
    comparable = false;
    differences.push(`样本不同：${baseline.sample_id} vs ${candidate.sample_id}`);
  }

  if (baseline.sample_version === candidate.sample_version) {
    shared.push(`sample_version=${baseline.sample_version}`);
  } else {
    comparable = false;
    differences.push(`样本预期版本不同：v${baseline.sample_version} vs v${candidate.sample_version}`);
  }

  if (baseline.funnel.execution_basis !== candidate.funnel.execution_basis) {
    comparable = false;
    differences.push("执行与完成的统计单位发生变化，历史记录条数与业务工作数无法直接比较");
  }

  if (baseline.sample_purpose === candidate.sample_purpose) {
    shared.push(`purpose=${baseline.sample_purpose}`);
  } else {
    comparable = false;
    differences.push(`样本用途不同（调优与独立验证不可混比）：${baseline.sample_purpose} vs ${candidate.sample_purpose}`);
  }

  if (baseline.execution_kind === candidate.execution_kind) {
    shared.push(`execution_kind=${baseline.execution_kind}`);
  } else {
    differences.push(`运行方式变化：${baseline.execution_kind} -> ${candidate.execution_kind}`);
  }

  const basePlatform = baseline.observed_conditions.platform_versions.join(",") || "none";
  const candPlatform = candidate.observed_conditions.platform_versions.join(",") || "none";
  if (basePlatform === candPlatform) shared.push(`platform=${basePlatform}`);
  else differences.push(`平台版本变化：${basePlatform} -> ${candPlatform}`);

  const baseModel = formatModels(baseline);
  const candModel = formatModels(candidate);
  if (baseModel === candModel) shared.push(`model=${baseModel}`);
  else differences.push(`模型条件变化：${baseModel} -> ${candModel}`);

  const baseSkills = formatSkills(baseline);
  const candSkills = formatSkills(candidate);
  if (baseSkills === candSkills) shared.push(`skills=${baseSkills}`);
  else differences.push(`Skill 变化：${baseSkills} -> ${candSkills}`);

  const basePlugins = formatPlugins(baseline);
  const candPlugins = formatPlugins(candidate);
  if (basePlugins === candPlugins) shared.push(`plugins=${basePlugins}`);
  else differences.push(`插件版本变化：${basePlugins} -> ${candPlugins}`);

  if (baseline.coverage_limitations.length > 0 || candidate.coverage_limitations.length > 0) {
    differences.push(
      `覆盖限制：baseline(${baseline.coverage_limitations.length}) / candidate(${candidate.coverage_limitations.length})`,
    );
  }

  const stageDiffs = EVALUATION_STAGES.map((stage) => {
    const baseVerdict = stageVerdictOf(baseline, stage);
    const candVerdict = stageVerdictOf(candidate, stage);
    const baseMap = new Map(
      baseline.expectation_results.filter((r) => r.stage === stage).map((r) => [r.expectation_id, r.effective_verdict]),
    );
    const candMap = new Map(
      candidate.expectation_results.filter((r) => r.stage === stage).map((r) => [r.expectation_id, r.effective_verdict]),
    );
    const ids = Array.from(new Set([...baseMap.keys(), ...candMap.keys()])).sort();
    const changed = ids.filter((id) => baseMap.get(id) !== candMap.get(id));
    const summary = baseVerdict === candVerdict && changed.length === 0
      ? `阶段 ${stage} 保持 ${candVerdict}`
      : `阶段 ${stage} 由 ${baseVerdict} 变为 ${candVerdict}（变更预期：${changed.join(", ") || "无"}）`;
    return {
      stage,
      baseline_verdict: baseVerdict,
      candidate_verdict: candVerdict,
      changed_expectation_ids: changed,
      summary,
    };
  });

  return {
    sample_id: baseline.sample_id,
    baseline_run_id: baseline.run_id,
    candidate_run_id: candidate.run_id,
    comparable,
    shared_conditions: shared,
    incomparable_differences: differences,
    verdict_change: {
      from: baseline.effective_verdict,
      to: candidate.effective_verdict,
    },
    usage: { baseline: baseline.usage, candidate: candidate.usage },
    stage_diffs: stageDiffs,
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
    for (const reason of view.unknown_reasons) {
      unknownReasonCounts[reason] = (unknownReasonCounts[reason] ?? 0) + 1;
    }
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

  const byWorkMode = EVALUATION_WORK_MODES.flatMap((mode) => {
    const subset = stored.filter(({ view }) => view.work_mode === mode);
    if (subset.length === 0) return [];
    let passed = 0;
    let failed = 0;
    let unknown = 0;
    for (const { view } of subset) {
      if (view.effective_verdict === "passed") passed += 1;
      else if (view.effective_verdict === "failed") failed += 1;
      else unknown += 1;
    }
    return [{
      work_mode: mode,
      denominator: subset.length,
      passed,
      failed,
      unknown,
    }];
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
