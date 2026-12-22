import { FUNCTIONS_DEFAULT_MODEL } from "@molis-ai/molis-work-contracts/modules/functions";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import { typeSafeSource } from "../configured-models.js";
import { hostTextGeneration } from "../host-complete-text.js";
import { hostJudgment } from "../model-draft.js";
import { resolvePrologueInference } from "../prologue-inference-host.js";
import type { ContextualEvaluate } from "./judgment-service.js";
import { UNSURE_KEY, UNSURE_OPTION } from "./ranking.js";

/**
 * Who answers the selection bar's two questions: the person's default text model, or the judgment service they connected
 * (TypeSafe), which weighs every option instead of picking one. Both get the same wording and the same fenced material.
 */

/** Whether anything can answer now. Unreadable model settings count as yes: asking then fails, and the bar says it failed. */
export function contextualModelReady(home: string): boolean {
  if (typeSafeSource(home).source !== "none") return true;
  try { return Boolean(hostTextGeneration({ homeDirectory: home })); } catch { return true; }
}

export const contextualEvaluator = (home: string): ContextualEvaluate =>
  input => (typeSafeSource(home).source === "none" ? askDefaultModel : askTypeSafe)(home, input);

type Ask = (home: string, input: Parameters<ContextualEvaluate>[0]) => ReturnType<ContextualEvaluate>;

/** One structured pick per question on the default text model, which may also say that nothing stands out. */
const askDefaultModel: Ask = async (home, { state, questions, signal, recordUse }) => {
  let model: string | undefined;
  const asked = Object.fromEntries(Object.entries(questions).map(([name, { instructions, criteria }]) =>
    [name, { instructions, options: name === "next" ? { ...criteria, [UNSURE_KEY]: UNSURE_OPTION.body } : criteria }]));
  const result = await hostJudgment(home)({ questions: asked, material: state, signal,
    beforeDispatch: modelDispatch(() => signal.throwIfAborted(), recordUse), onReceipt: receipt => { model = receipt.configuredModel; } });
  if (!result.answers) throw new ActionError("actions.output_invalid", `Judgment answer not usable: ${result.kept}`, { text_key: "common.error.unavailable" });
  return { body: { answers: Object.fromEntries(Object.entries(result.answers).map(([name, choice]) => [name, { choice }])) }, ...(model ? { model } : {}) };
};

/** The connected judgment service, through the Home's Prologue inference; the key never leaves this process's memory. */
const askTypeSafe: Ask = async (home, { state, questions, signal, recordUse }) => {
  const selected = typeSafeSource(home);
  const configuration = JSON.stringify(selected.configuration);
  const inference = await resolvePrologueInference(home);
  const credential_ref = "typesafe:contextual";
  const body = await inference.evaluateTypeSafe({ endpoint: selected.endpoint, model: FUNCTIONS_DEFAULT_MODEL, state, questions,
    credential_ref, signal, beforeDispatch: modelDispatch(() => signal.throwIfAborted(), recordUse),
    // The connection may be changed while the question waits; an answer is only used from the one it was asked on.
    resolveCredential: ref => {
      if (ref !== credential_ref) return null;
      const current = typeSafeSource(home);
      return JSON.stringify(current.configuration) === configuration ? current.resolveCredential() : null;
    } });
  const model = (body as { model?: unknown }).model;
  return { body, model: typeof model === "string" ? model : FUNCTIONS_DEFAULT_MODEL };
};
