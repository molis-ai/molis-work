import {
  EVALUATION_GATE_PURPOSES,
  type EvaluationExperimentView,
  type EvaluationGatePurpose,
  type EvaluationGateReason,
  type EvaluationLayerScore,
  type EvaluationRunView,
  type EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { addUsage } from "./usage.js";

type Runs = readonly EvaluationRunView[];
type Score = Pick<EvaluationExperimentView, "layers" | "gate" | "counterexamples" | "not_compared" | "judge_prompt_hashes">;

function bySample(runs: Runs): ReadonlyMap<string, Runs> {
  const held = new Map<string, EvaluationRunView[]>();
  for (const run of runs) held.set(run.sample_id, [...held.get(run.sample_id) ?? [], run]);
  return held;
}

/** Asked several times, a question is right only when it was right every time. */
function verdictOf(runs: Runs): EvaluationVerdict {
  if (runs.some(run => run.effective_verdict === "failed")) return "failed";
  return runs.some(run => run.effective_verdict === "unknown") ? "unknown" : "passed";
}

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

function gateOf(layers: readonly EvaluationLayerScore[], regressed: ReadonlySet<EvaluationGatePurpose>): EvaluationExperimentView["gate"] {
  const compared = new Map(layers.map(layer => [layer.purpose, layer])), reasons: EvaluationGateReason[] = [];
  if (!layers.length) reasons.push("nothing_comparable");
  else {
    if (!compared.has("validation")) reasons.push("validation_missing");
    if (!compared.has("holdout_ood")) reasons.push("holdout_missing");
  }
  if (regressed.has("validation")) reasons.push("validation_worse");
  if (regressed.has("holdout_ood")) reasons.push("holdout_worse");
  if (layers.some(layer => layer.candidate.unknown > layer.baseline.unknown)) reasons.push("less_evidence");
  const better = layers.some(layer => layer.candidate.passed > layer.baseline.passed);
  const before = addUsage(layers.map(layer => layer.baseline.usage)), after = addUsage(layers.map(layer => layer.candidate.usage));
  // A cost is compared only where both sides have the whole of it: a request nobody reported usage for is not a free one.
  const costs = [
    ...(before.requests_without_usage || after.requests_without_usage ? [] : [[before.input_tokens + before.output_tokens, after.input_tokens + after.output_tokens]]),
    ...(before.elapsed_ms === null || after.elapsed_ms === null || before.timed_runs !== after.timed_runs ? [] : [[before.elapsed_ms, after.elapsed_ms]]),
  ] as const;
  const cheaper = costs.some(([was, is]) => is! < was!), dearer = costs.some(([was, is]) => is! > was!);
  if (layers.length && !better && (!cheaper || dearer)) reasons.push("nothing_better");
  if (dearer) reasons.push("cost_worse");
  return { admitted: reasons.every(reason => reason === "cost_worse"), reasons };
}

/**
 * A change's score, question by question over those both sides answered under the same conditions. The gate is on the questions it was not tuned
 * on: one that was right and is now wrong stops it, however many others it fixed, and a change that is no better anywhere has nothing to be
 * kept for. What it costs is weighed only when the answers are no worse.
 */
export function scoreExperiment(baselineRuns: Runs, candidateRuns: Runs): Score {
  const before = bySample(baselineRuns), after = bySample(candidateRuns);
  const not_compared: Score["not_compared"][number][] = [], counterexamples: Score["counterexamples"][number][] = [];
  const compared = new Map<EvaluationGatePurpose, { readonly baseline: Runs; readonly candidate: Runs }[]>(), regressed = new Set<EvaluationGatePurpose>();
  for (const sample_id of [...new Set([...before.keys(), ...after.keys()])].sort(compareCodeUnits)) {
    const baseline = before.get(sample_id) ?? [], candidate = after.get(sample_id) ?? [], reason = whyNotCompared(baseline, candidate);
    if (reason) { not_compared.push({ sample_id, reason }); continue; }
    const purpose = baseline[0]!.sample_purpose as EvaluationGatePurpose;
    compared.set(purpose, [...compared.get(purpose) ?? [], { baseline, candidate }]);
    const worse = candidate.find(run => run.effective_verdict === "failed");
    if (worse && verdictOf(baseline) === "passed") {
      regressed.add(purpose);
      counterexamples.push({ sample_id, baseline_run_id: baseline[0]!.run_id, candidate_run_id: worse.run_id });
    }
  }
  const side = (questions: readonly Runs[]) => {
    const verdicts = questions.map(verdictOf), count = (verdict: EvaluationVerdict) => verdicts.filter(item => item === verdict).length;
    const { timed_runs: _, ...usage } = addUsage(questions.flat().map(run => run.usage));
    return { passed: count("passed"), failed: count("failed"), unknown: count("unknown"), usage };
  };
  const layers = EVALUATION_GATE_PURPOSES.flatMap((purpose): EvaluationLayerScore[] => {
    const questions = compared.get(purpose);
    return questions ? [{ purpose, compared: questions.length, baseline: side(questions.map(item => item.baseline)), candidate: side(questions.map(item => item.candidate)) }] : [];
  });
  const judge_prompt_hashes = [...new Set([...baselineRuns, ...candidateRuns].flatMap(run => run.expectation_results.flatMap(result => result.judge ? [result.judge.prompt_hash] : [])))].sort(compareCodeUnits);
  return { layers, gate: gateOf(layers, regressed), counterexamples, not_compared, judge_prompt_hashes };
}
