import { LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  EVALUATION_SETS, evaluationActions, type EvaluationRoundDetail, type EvaluationRoundScope, type EvaluationRoundView, type EvaluationSetId,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, installHostUiText, projectActionAvailability, type LocalWebCatalogRunner } from "@molis-ai/molis-work-app-local-host";
import { configureIsolatedModelProvider, startEvaluationStandInServer, STAND_IN_DUMMY_TOKEN } from "./stand-in-server.mjs";
import type { WorkloadModelConfig } from "./workload.mjs";

export type QuestionsScope = "all" | EvaluationSetId;

export const isQuestionsScope = (value: string): value is QuestionsScope => value === "all" || (EVALUATION_SETS as readonly string[]).includes(value);

/**
 * The shipped questions, done as the settings page does them: one round through `evaluation.rounds.start`, each question in a process and Home of its
 * own, with the model this scratch Home is given. Returns the round as `evaluation.rounds.get` reads it.
 */
export async function runQuestionsInHome(home: string, model: WorkloadModelConfig, scope: QuestionsScope, times = 1): Promise<EvaluationRoundDetail> {
  installHostUiText();
  const standIn = model.mode === "stand-in" ? await startEvaluationStandInServer() : undefined;
  let withCatalog!: LocalWebCatalogRunner;
  const host = new MolisWorkLocalHost({ homeDirectory: home, evaluation: true,
    workspacesFor: projectId => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(projectId)),
    actionAvailability: projectActionAvailability((settings, operation) => withCatalog(settings, operation), home) });
  try {
    withCatalog = host.configurePersonalPlanning(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    await configureIsolatedModelProvider({ home, withCatalog, providerId: standIn ? "eval-stand-in" : "eval-live", displayName: standIn ? "Local Stand-in" : "Evaluation model",
      baseUrl: standIn?.baseUrl ?? model.baseUrl, apiFormat: model.apiFormat, modelId: model.modelId, apiKey: standIn ? STAND_IN_DUMMY_TOKEN : model.apiKey ?? "" });
    const client = host.homeActionClient();
    const call = async <O>(action: ActionDefinition<never, O>, input: unknown): Promise<O> =>
      await client.invoke({ ...await host.localPersonContext(), actor_id: LOCAL_PERSON_ACTOR_ID }, action, input as never) as O;
    const roundScope: EvaluationRoundScope = scope === "all" ? { kind: "all" } : { kind: "set", set_id: scope };
    const round = await call<EvaluationRoundView>(evaluationActions.roundsStart as ActionDefinition<never, EvaluationRoundView>, { scope: roundScope, times });
    for (;;) {
      const detail = await call<EvaluationRoundDetail>(evaluationActions.roundsGet as ActionDefinition<never, EvaluationRoundDetail>, { round_id: round.round_id });
      if (detail.round.state !== "running") return detail;
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  } finally {
    await host.close();
    await standIn?.close();
  }
}

export function renderQuestions(detail: EvaluationRoundDetail): string {
  const { round } = detail, tally = (t: { total: number; passed: number; failed: number; unknown: number }) => `${t.passed}/${t.total} right, ${t.failed} wrong, ${t.unknown} cannot tell`;
  return [
    `Round ${round.round_id}: ${round.state}${round.stopped_by ? ` (${round.stopped_by})` : ""}, model ${round.model.provider_id}/${round.model.model_id}, done ${round.times}x`,
    `All: ${tally(round.tally)}; ${round.usage.model_requests} model requests, ${round.usage.input_tokens + round.usage.output_tokens} tokens${round.usage.requests_without_usage ? ` (+${round.usage.requests_without_usage} unreported)` : ""}`,
    ...detail.sets.map(set => `  ${set.set_id}: ${tally(set.tally)}`),
    ...detail.questions.map(question => `  [${question.verdict ?? "-"}] ${question.sample_id} (${question.purpose})${question.unknown_reasons.length ? ` ${question.unknown_reasons.join(",")}` : ""}`),
  ].join("\n") + "\n";
}
