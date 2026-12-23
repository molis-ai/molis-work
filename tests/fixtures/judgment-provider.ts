import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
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
