import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import type { JudgmentEvaluateResult, JudgmentProvider, JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";

/** A Home with no model to judge with. */
export const NO_JUDGE: JudgmentProvider = { available: () => false,
  evaluate: async () => { throw new ActionError("actions.model_required", "No model to judge with", { text_key: "common.error.model-required" }); } };

/** One answer to a rule in the shape every model's comes back in; what is not given is absent, as a text model leaves it. */
export const judgmentAnswer = (record: Pick<JudgmentRuleRecord, "primitive">, given: Partial<JudgmentEvaluateResult> = {}): JudgmentEvaluateResult => ({
  primitive: record.primitive, choice: null, holds: null, probability: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model", ...given });

/** A provider that answers every rule with what `answer` says. */
export const judgeWith = (answer: (record: JudgmentRuleRecord, input: string, signal?: AbortSignal) => Partial<JudgmentEvaluateResult> | Promise<Partial<JudgmentEvaluateResult>>): JudgmentProvider => ({
  available: () => true, evaluate: async (record, input, signal) => judgmentAnswer(record, await answer(record, input, signal)) });

/** TypeSafe as the only model this Home has, so it judges; a test answers for the service itself. */
export async function connectTypeSafe(home: string): Promise<void> {
  const base_url = "https://judge.example/v1/systemone";
  const { credential_ref } = withConnectorConnections(home, store => {
    const connection = store.createToken({ serviceId: "model-api", displayName: "TypeSafe", token: "typesafe-fixture-key" });
    store.assertTarget(connection.connection_id, "model-api", new URL(base_url).origin);
    return connection;
  });
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    catalog.models.upsert({ credential_ref: credential_ref!, provider_id: "typesafe", display_name: "TypeSafe", base_url, api_format: "typesafe", models: [] });
  });
}
