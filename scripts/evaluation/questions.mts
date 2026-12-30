import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EVALUATION_SAMPLE_PURPOSES, EVALUATION_SETS, evaluationActions, type EvaluationAnswer, type EvaluationPointResult, type EvaluationRoundQuestion, type EvaluationRoundDetail, type EvaluationRoundScope, type EvaluationSampleInput, type EvaluationRoundView, type EvaluationRunView,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { MEMORY_PROVIDER_ID, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { defaultPrefs, MEMORY_SETTING_KEYS, memorySettingActions } from "@molis-ai/molis-work-service-memory";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { EVALUATION_BANK, EVALUATION_BANK_NEEDS } from "@molis-ai/molis-work-service-evaluation";
import { MolisWorkLocalHost, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability, type LocalWebCatalogRunner } from "@molis-ai/molis-work-app-local-host/testing";
import { configureIsolatedModelProvider, startEvaluationStandInServer, STAND_IN_DUMMY_TOKEN } from "./stand-in-server.mjs";
import type { WorkloadModelConfig } from "./workload.mjs";

/** What `--questions` names: every shipped question, one set, or single questions by sample ID with commas between them. Undefined when it names none. */
export function parseQuestionsScope(value: string): EvaluationRoundScope | undefined {
  if (value === "all") return { kind: "all" };
  const set_id = EVALUATION_SETS.find(set => set === value);
  if (set_id) return { kind: "set", set_id };
  const sample_ids = [...new Set(value.split(",").map(id => id.trim()))];
  return sample_ids.every(id => EVALUATION_BANK.some(sample => sample.sample_id === id && sample.task && !sample.awaits)) ? { kind: "samples", sample_ids } : undefined;
}

/**
 * `--memory off`: the same questions with the person's memories closed to the Assistant, before anything is said. It neither uses nor keeps any, and
 * still finds earlier conversations: what memory adds is the difference. `--memory by-day`: only what is noted as each round ends, with the nightly tidying
 * and summing up off: what the nights add is the difference. Both go on record as questions of their own, and are reported as what they are.
 */
const CLOSED = (["personal", "project"] as const).map(scope => ({ capability_id: memoryActions.saveReader.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { scope, reader: "assistant", allowed: false } }));
const BY_DAY = (["personal", "project"] as const).map(scope => ({ capability_id: memorySettingActions.write.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { key: MEMORY_SETTING_KEYS[scope], layer: "personal", request_id: `by-day-${scope}`, change: { set: { ...defaultPrefs(), auto_merge: false } } } }));
const ARMS = { off: { name: "without-memory.", setup: CLOSED }, "by-day": { name: "by-day.", setup: BY_DAY } } as const;
export type QuestionsMemory = "on" | keyof typeof ARMS;
const inScope = (scope: EvaluationRoundScope) => EVALUATION_BANK.filter(sample => sample.task && !sample.awaits
  && (scope.kind === "all" || scope.kind === "set" && sample.set_id === scope.set_id || scope.kind === "samples" && scope.sample_ids.includes(sample.sample_id)));
/** One question for one of them, as a question of one's own. */
export const sampleForArm = (memory: keyof typeof ARMS, { set_id: _set, ...sample }: ReturnType<typeof inScope>[number]): EvaluationSampleInput =>
  ({ ...sample, sample_id: `${ARMS[memory].name}${sample.sample_id}`, purpose: "own", task: { ...sample.task!, setup: [...sample.task!.setup ?? [], ...ARMS[memory].setup] } });
const shippedOf = (sample_id: string) => EVALUATION_BANK.find(sample => Object.values(ARMS).some(arm => sample_id === `${arm.name}${sample.sample_id}`));

/** A model that judges apart from the one that answers (`--judge-model`): its own provider in the scratch Home, with its own key. */
export interface QuestionsJudge { readonly modelId: string; readonly baseUrl: string; readonly apiFormat: WorkloadModelConfig["apiFormat"]; readonly apiKey: string }

/** One time a question was done: what two ways of doing it are compared by. The Home it is on record in is deleted, so it goes along here. */
interface QuestionRun extends Pick<EvaluationRunView, "run_id" | "sample_id" | "sample_version" | "usage">, Partial<Pick<EvaluationAnswer, "reply" | "ended" | "memories" | "kept" | "earlier" | "recall_failed" | "took_ms">> {
  readonly purpose: EvaluationRunView["sample_purpose"];
  readonly verdict: EvaluationRunView["effective_verdict"];
  readonly points: readonly EvaluationPointResult[];
  /** Each thing looked at on its own: `answer` what was said, `kept` what was kept of the earlier conversations, `check-1`… the fixed checks. */
  readonly looked_at: Readonly<Record<string, EvaluationRunView["effective_verdict"]>>;
  /** What the Assistant did, by name and in order: whether it opened its memories itself shows here. */
  readonly did?: readonly string[];
  /** The memories the question cannot do without, and whether the model was handed each. A question that says nothing of memories has none of this. */
  readonly needs?: readonly { readonly text: string; readonly given: boolean }[];
}
interface QuestionsReport extends EvaluationRoundDetail {
  /** The questions right and wrong, those to tune on, to validate with and to hold out each on their own: they are never counted together. */
  readonly by_purpose: ReturnType<typeof talliesOf>;
  /**
   * For questions with earlier conversations, each thing looked at on its own and right only when it was right every time: the answers of those with
   * something to keep and of those with nothing to keep, and what was kept. A question's own verdict needs both, so it says less than these.
   * `times`: the same by single times, for a set too small to be read by whole questions.
   */
  readonly by_look?: ReturnType<typeof looksOf>;
  readonly runs: readonly QuestionRun[];
}

const talliesOf = (questions: readonly EvaluationRoundQuestion[]) => EVALUATION_SAMPLE_PURPOSES.flatMap(purpose => {
  const own = questions.filter(question => question.purpose === purpose), count = (verdict: EvaluationRoundQuestion["verdict"]) => own.filter(question => question.verdict === verdict).length;
  return own.length ? [{ purpose, total: own.length, passed: count("passed"), failed: count("failed"), unknown: count("unknown") }] : [];
});

const hasSomethingToKeep = (sample_id: string): boolean => EVALUATION_BANK.find(sample => sample.sample_id === sample_id)?.expectations
  .some(one => one.source === "evaluator" && one.rule.about === "kept" && one.rule.points?.some(point => point.point_id === "whole")) ?? false;
function looksOf(runs: readonly QuestionRun[]) {
  const with_before = runs.filter(run => EVALUATION_BANK.find(sample => sample.sample_id === (shippedOf(run.sample_id)?.sample_id ?? run.sample_id))?.task?.before), questions = [...new Set(with_before.map(run => run.sample_id))];
  return EVALUATION_SAMPLE_PURPOSES.flatMap(purpose => ([["answer", true], ["answer", false], ["kept", true], ["kept", false]] as const).flatMap(([look, to_keep]) => {
    const own = questions.filter(id => hasSomethingToKeep(shippedOf(id)?.sample_id ?? id) === to_keep).map(id => with_before.filter(run => run.sample_id === id && run.purpose === purpose)).filter(all => all.length);
    const right = own.filter(all => all.every(run => run.looked_at[look] === "passed")).length, wrong = own.filter(all => all.some(run => run.looked_at[look] === "failed")).length;
    return own.length ? [{ purpose, look, to_keep, total: own.length, passed: right, failed: wrong, unknown: own.length - right - wrong,
      times: { total: own.flat().length, passed: own.flat().filter(run => run.looked_at[look] === "passed").length, failed: own.flat().filter(run => run.looked_at[look] === "failed").length } }] : [];
  }));
}

function questionRun({ run_id, sample_id, sample_version, sample_purpose, usage, effective_verdict, answer, expectation_results }: EvaluationRunView): QuestionRun {
  const needs = EVALUATION_BANK_NEEDS.get(sample_id);
  return { run_id, sample_id, sample_version, purpose: sample_purpose, verdict: effective_verdict, usage, points: expectation_results.flatMap(result => result.judge?.points ?? []),
    looked_at: Object.fromEntries(expectation_results.map(result => [result.expectation_id, result.effective_verdict])),
    ...(answer ? { reply: answer.reply, ended: answer.ended, did: answer.steps.map(step => step.action), memories: answer.memories, ...(answer.kept ? { kept: answer.kept, earlier: answer.earlier } : {}), recall_failed: answer.recall_failed, took_ms: answer.took_ms } : {}),
    ...(needs && answer?.memories ? { needs: needs.map(text => ({ text, given: answer.memories!.some(memory => memory.text === text) })) } : {}) };
}

/**
 * The shipped questions, done as the settings page does them: one round through `evaluation.rounds.start`, each question in a process and Home of its
 * own, with the model this scratch Home is given. Returns the round as `evaluation.rounds.get` reads it, with what each question took and was given.
 */
export async function runQuestionsInHome(home: string, model: WorkloadModelConfig, scope: EvaluationRoundScope, times = 1, judge?: QuestionsJudge, memory: QuestionsMemory = "on"): Promise<QuestionsReport> {
  installHostUiText();
  const standIn = model.mode === "stand-in" ? await startEvaluationStandInServer() : undefined;
  let withCatalog!: LocalWebCatalogRunner;
  const host = new MolisWorkLocalHost({ homeDirectory: home, evaluation: true,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    actionAvailability: projectActionAvailability((settings, operation) => withCatalog(settings, operation), home) });
  try {
    withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    const answering = standIn ? "eval-stand-in" : "eval-live";
    await configureIsolatedModelProvider({ home, withCatalog, providerId: answering, displayName: standIn ? "Local Stand-in" : "Evaluation model",
      baseUrl: standIn?.baseUrl ?? model.baseUrl, apiFormat: model.apiFormat, modelId: model.modelId, apiKey: standIn ? STAND_IN_DUMMY_TOKEN : model.apiKey ?? "" });
    if (judge) await configureIsolatedModelProvider({ home, withCatalog, providerId: "eval-judge", displayName: "Judge model", baseUrl: judge.baseUrl, apiFormat: judge.apiFormat,
      modelId: judge.modelId, apiKey: judge.apiKey });
    const client = host.homeActionClient();
    const call = async <O>(action: ActionDefinition<never, O>, input: unknown): Promise<O> =>
      await client.invoke({ ...await host.localPersonContext(), actor_id: LOCAL_PERSON_ACTOR_ID }, action, input as never) as O;
    if (memory !== "on") {
      const samples = inScope(scope).map(sample => sampleForArm(memory, sample));
      for (const sample of samples) await call(evaluationActions.samplesPut as ActionDefinition<never, unknown>, sample);
      scope = { kind: "samples", sample_ids: samples.map(sample => sample.sample_id) };
    }
    // Both named: with a judge set up beside it, the Home's first text model need not be the one that answers.
    const round = await call<EvaluationRoundView>(evaluationActions.roundsStart as ActionDefinition<never, EvaluationRoundView>, { scope, times,
      model: { provider_id: answering, model_id: model.modelId }, ...(judge ? { judge: { model: { provider_id: "eval-judge", model_id: judge.modelId } } } : {}) });
    for (;;) {
      const detail = await call<EvaluationRoundDetail>(evaluationActions.roundsGet as ActionDefinition<never, EvaluationRoundDetail>, { round_id: round.round_id });
      if (detail.round.state !== "running") {
        const runs: QuestionRun[] = [];
        for (const run_id of detail.questions.flatMap(question => question.run_ids)) runs.push(questionRun(await call<EvaluationRunView>(evaluationActions.runsGet as ActionDefinition<never, EvaluationRunView>, { run_id })));
        const questions = detail.questions.map(question => { const shipped = shippedOf(question.sample_id); return shipped ? { ...question, set_id: shipped.set_id ?? null, purpose: shipped.purpose } : question; });
        const done = runs.map(run => ({ ...run, purpose: shippedOf(run.sample_id)?.purpose ?? run.purpose })), by_look = looksOf(done);
        return { ...detail, questions, by_purpose: talliesOf(questions), ...(by_look.length ? { by_look } : {}), runs: done };
      }
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  } finally {
    await host.close();
    await standIn?.close();
  }
}

/** What one run took and, where it matters, whether it was handed what it needs: a wrong answer that never got it is another fault than one that did. */
function renderRun({ verdict, usage, took_ms, memories = [], kept, earlier, looked_at, recall_failed, needs }: QuestionRun): string {
  const missing = needs?.filter(need => !need.given).length, given = `${memories.length} ${memories.length === 1 ? "memory" : "memories"} given`;
  return `      ${verdict}: ${usage.model_requests} model ${usage.model_requests === 1 ? "request" : "requests"}, ${usage.input_tokens} + ${usage.output_tokens} tokens in + out, ${took_ms === undefined ? "no time on record" : `${(took_ms / 1_000).toFixed(1)} s`}`
    + (kept ? `; answer ${looked_at.answer ?? "not looked at"}, ${kept.length} kept of the earlier conversations: ${looked_at.kept ?? "not looked at"}${earlier?.length ? `; learned from ${earlier.filter(one => one.learned).length} of ${earlier.length} messages` : ""}${earlier?.some(one => one.ended === "asked") ? ", and it asked something back on the way" : ""}` : "")
    + (recall_failed ? "; looking for memories failed" : "") + (needs ? `; ${given}, ${!needs.length ? "none needed" : missing ? "not the one it needs" : "with the one it needs"}` : memories.length ? `; ${given}` : "");
}

export function renderQuestions(detail: QuestionsReport): string {
  const { round } = detail, tallies = (questions: readonly EvaluationRoundQuestion[], indent: string) =>
    talliesOf(questions).map(({ purpose, total, passed, failed, unknown }) => `${indent}${purpose}: ${passed}/${total} right, ${failed} wrong, ${unknown} cannot tell`);
  return [
    `Round ${round.round_id}: ${round.state}${round.stopped_by ? ` (${round.stopped_by})` : ""}, model ${round.model.provider_id}/${round.model.model_id}, done ${round.times}x`,
    `All: ${round.usage.model_requests} model requests, ${round.usage.input_tokens + round.usage.output_tokens} tokens${round.usage.requests_without_usage ? ` (+${round.usage.requests_without_usage} unreported)` : ""}`,
    ...EVALUATION_SETS.flatMap(set_id => { const own = detail.questions.filter(question => question.set_id === set_id); return own.length ? [`  ${set_id}`, ...tallies(own, "    ")] : []; }),
    ...(detail.by_look ?? []).map(({ purpose, look, to_keep, total, passed, failed, unknown, times }) =>
      `    ${purpose}, ${look === "answer" ? "answers" : "what was kept"} where there is ${to_keep ? "something" : "nothing"} to keep: ${passed}/${total} right, ${failed} wrong, ${unknown} cannot tell; ${times.passed} of ${times.total} times`),
    ...detail.questions.flatMap(question => [`  [${question.verdict ?? "-"}] ${question.sample_id} (${question.purpose})${question.unknown_reasons.length ? ` ${question.unknown_reasons.join(",")}` : ""}`,
      ...detail.runs.filter(run => run.sample_id === question.sample_id).map(renderRun)]),
  ].join("\n") + "\n";
}
