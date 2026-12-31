import type {
  EvaluationExpectationResult, EvaluationMade, EvaluationRoundDetail, EvaluationRoundQuestion, EvaluationRoundScope, EvaluationRoundView, EvaluationRunView, EvaluationTally, EvaluationVerdict,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { EVALUATION_BANK, EVALUATION_BANK_EXPECTATION_TEXTS, EVALUATION_BANK_TITLES } from "../../horizontal/evaluation/dist/bank/index.js";

/** Results of the Studio's eight questions as a page reads them: one to try, one wrong, one nobody could judge and five right. */

const NO_COST = { elapsed_ms: null, model_requests: 1, requests_without_usage: 0, input_tokens: 100, output_tokens: 10, cache_read_tokens: 0, matched_prompt_tokens: 0, matched_cache_read_tokens: 0, requests_without_cache_pair: 0 };
const BANK = EVALUATION_BANK.filter(sample => sample.set_id === "studio");
export const studioId = (id: string) => `bank.studio.${id}`;
export const madePlugin = (id: string) => `5b1f0c1e-1143-4b1d-9e10-0000000000${(BANK.findIndex(sample => sample.sample_id === studioId(id)) + 10).toString(16)}`;

export type StudioOutcome = "passed" | "to_try" | "wrong_check" | "wrong_plugin" | "wrong_both" | "not_used" | "unfinished" | "no_answer" | "decided" | "unjudged";
const words = (name: string) => ({ owner: "workbench", key: `workbench.evaluation.reason.${name}` });

export function studioRun(id: string, outcome: StudioOutcome, run_id = `run-${id}`): EvaluationRunView {
  const sample = BANK.find(one => one.sample_id === studioId(id))!;
  const trial = outcome === "to_try" || outcome === "decided" || outcome === "unjudged";
  const failed = { passed: [], to_try: [], decided: [], no_answer: [], unjudged: [], not_used: ["check-2"], wrong_check: ["check-3"], wrong_plugin: ["made"], wrong_both: ["made", "answer"], unfinished: ["check-1"] }[outcome] as readonly string[];
  const verdictOf = (expectation_id: string): EvaluationVerdict => outcome === "no_answer" ? "unknown" : failed.includes(expectation_id) ? "failed" : trial && expectation_id === "check-1" || outcome === "unjudged" && expectation_id === "answer" ? "unknown" : "passed";
  const reason = (expectation_id: string) => outcome === "no_answer" ? words("not-answered") : outcome === "unjudged" && expectation_id === "answer" ? words("judge-no-answer") : expectation_id !== "check-1" ? words("not-observed") : words(outcome === "unfinished" ? "plugin-unfinished" : outcome === "to_try" || outcome === "unjudged" ? "plugin-to-try" : "plugin-made");
  const expectation_results = sample.expectations.map(({ expectation_id, stage, source }): EvaluationExpectationResult => ({ expectation_id, stage, source, rule_id: expectation_id, rule_version: "1", automated_verdict: verdictOf(expectation_id),
    effective_verdict: verdictOf(expectation_id), verdict_source: "automated", unknown_reasons: verdictOf(expectation_id) !== "unknown" ? [] : outcome === "no_answer" ? ["not_answered"] : expectation_id === "answer" ? ["judge_unavailable"] : ["needs_trial"], rationale: reason(expectation_id), evidence_refs: [] }));
  const automated: EvaluationVerdict = failed.length ? "failed" : outcome === "passed" ? "passed" : "unknown";
  const made: EvaluationMade = { plugin_id: madePlugin(id), name: sample.title, ended: outcome === "unfinished" ? "unfinished" : trial ? "to_try" : "made", installed: outcome !== "unfinished", answered: [], took_ms: 26 * 60_000, usage: NO_COST,
    checks: [{ passed: 3, failed: 1, unverifiable: 0 }, { passed: 4, failed: 0, unverifiable: 0 }],
    requirements: trial ? [{ statement: "列出本周完成的待办", expected: "", result: "passed" }, { statement: "每周五 17:00 自动生成草稿", expected: "", result: "unverifiable" }, { statement: "点击「复制」后，内容能粘贴到其他应用", expected: "", result: "unverifiable" }]
      : outcome === "unfinished" ? [{ statement: "列出每一种药的到期日", expected: "", result: "passed" }, { statement: "快到期的排在最前面", expected: "", result: "failed" }, { statement: "能改到期日", expected: "", result: null }]
        : [{ statement: "能用", expected: "", result: "passed" }] };
  return { run_id, sample_id: sample.sample_id, sample_version: sample.version, sample_purpose: sample.purpose, work_mode: "assistant", project_id: null, execution_kind: "live_model",
    automated_verdict: automated, effective_verdict: outcome === "decided" ? "passed" : automated, verdict_source: outcome === "decided" ? "human_review" : "automated",
    unknown_reasons: outcome === "no_answer" ? ["not_answered"] : outcome === "unjudged" ? ["needs_trial", "judge_unavailable"] : trial ? ["needs_trial"] : [], failed_stages: [], coverage_limitations: [],
    observed_conditions: { platform_versions: [], models: [], skills: [], plugins: [], record_count: 0, source_classes: [] }, funnel: { execution_basis: "owner_work", presented: 0, viewed: 0, selected: 0, executed: 0, completed: 0, adopted: 0, modified_after_adoption: 0, undone_or_reworked: 0 },
    usage: NO_COST, expectation_results, human_reviews: [], evaluated_at: "2026-12-29T08:30:00.000Z", duration_ms: 1,
    ...(outcome === "no_answer" ? {} : { answer: { reply: "好了。", steps: outcome === "unfinished" || outcome === "not_used" ? [] : [{ action: "plugin.run", provider_id: madePlugin(id), made: true, change: false, outcome: "succeeded" }], board: [], ended: "finished", took_ms: 14_000, ...(outcome === "unfinished" ? { reply: "" } : {}), made } }) } as EvaluationRunView;
}

const tallyOf = (verdicts: readonly (EvaluationVerdict | null)[]): EvaluationTally => ({ total: verdicts.length, passed: verdicts.filter(one => one === "passed").length, failed: verdicts.filter(one => one === "failed").length, unknown: verdicts.filter(one => one === "unknown").length });

/** A round with these runs; a question without one is still to be done. */
export function studioRound(round_id: string, runs: readonly (EvaluationRunView | string)[], more: Partial<EvaluationRoundView> = {}): EvaluationRoundDetail {
  const questions = runs.map((given): EvaluationRoundQuestion => {
    const run = typeof given === "string" ? undefined : given, sample = BANK.find(one => one.sample_id === (run?.sample_id ?? studioId(given as string)))!;
    return { sample_id: sample.sample_id, sample_version: sample.version, set_id: "studio", purpose: sample.purpose, title: sample.title, title_text: EVALUATION_BANK_TITLES.get(sample.sample_id)!,
      expectation_texts: EVALUATION_BANK_EXPECTATION_TEXTS.get(`${sample.sample_id}@${sample.version}`)!, verdict: run?.effective_verdict ?? null, run_ids: run ? [run.run_id] : [], unknown_reasons: run?.unknown_reasons ?? [] };
  });
  const tally = tallyOf(questions.map(({ verdict }) => verdict)), scope: EvaluationRoundScope = { kind: "set", set_id: "studio" };
  return { round: { round_id, scope, state: "completed", model: { provider_id: "p1", model_id: "m1", provider_name: "DeepSeek" }, times: 1, platform_version: "1.0.4", started_at: "2026-12-29T08:05:00.000Z", ended_at: null, tally, usage: { ...NO_COST, timed_runs: 0 }, ...more },
    questions, sets: [{ set_id: "studio", tally }] };
}

/** Every question once, with the outcomes the page has to tell apart. */
export const STUDIO_RESULTS: readonly EvaluationRunView[] = [
  studioRun("units", "passed"), studioRun("expenses", "passed"), studioRun("weekly", "to_try"), studioRun("lending", "wrong_check"), studioRun("travel", "passed"), studioRun("outing", "no_answer"), studioRun("bills", "passed"), studioRun("medicine", "passed")];
