import { randomBytes } from "node:crypto";
import type { EvaluationPointVerdict } from "@molis-ai/molis-work-contracts/services/evaluation";
import { EVALUATION_POINT_VERDICTS } from "@molis-ai/molis-work-contracts/services/evaluation";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { EvaluationJudge, EvaluationJudgeQuestion } from "@molis-ai/molis-work-service-evaluation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { EVALUATION_JUDGE } from "../agent-definitions/system-prompts.js";
import { hostTextForCommit, hostTextGeneration, type HostCompleteText, type HostTextReceipt } from "../host-complete-text.js";
import { observeHostTextUsage } from "../host-text-observation.js";

const ANSWER_SCHEMA = { type: "object", properties: { points: { type: "array", items: { type: "object", properties: {
  point_id: { type: "string" }, verdict: { enum: EVALUATION_POINT_VERDICTS }, quote: { type: "string" },
}, required: ["point_id", "verdict", "quote"] } } }, required: ["points"] } as const;
interface Answer { readonly points: readonly { readonly point_id: string; readonly verdict: EvaluationPointVerdict; readonly quote: string }[] }

/** What one step's input or result gives the judge at most, and all steps' together. The run keeps every word; the judge reads within these. */
const STEP_CHARS = 1_200, DONE_CHARS = 24_000;

/**
 * The steps as the judge is given them. A long input or result is cut and says how much is left out. If they are still too long, the earliest
 * steps that changed nothing give up their words first; every step stays on the list. Otherwise a long round's material goes out of line and
 * the judge reads it a piece at a time, which can outlast its turns.
 */
function stepsForJudge(done: NonNullable<EvaluationJudgeQuestion["done"]>) {
  const cut = (text: string | undefined) => text === undefined || text.length <= STEP_CHARS ? text : `${text.slice(0, STEP_CHARS)} [${text.length - STEP_CHARS} more characters not shown]`;
  const steps = done.map(step => ({ ...step, input: cut(step.input), result: cut(step.result) }));
  let total = steps.reduce((sum, step) => sum + (step.input?.length ?? 0) + (step.result?.length ?? 0), 0);
  return steps.map(step => {
    const own = (step.input?.length ?? 0) + (step.result?.length ?? 0);
    if (total <= DONE_CHARS || step.change || !own) return step;
    total -= own;
    const { input: _input, result: _result, ...rest } = step;
    return { ...rest, words_not_shown: true };
  });
}

/**
 * The Home's text model as the evaluation's judge: one call over one delivered text and its points, answered in a fixed shape. Its usage is on
 * record as the platform's own check, never as the person's work. Undefined only when judging is explicitly disabled (`injected === null`).
 */
export function evaluationJudge(home: string, injected?: HostCompleteText | null): EvaluationJudge | undefined {
  if (injected === null) return undefined;
  const injectedComplete = injected ? hostTextForCommit(home, injected) : undefined;
  return async ({ request, text, points, done, board, model }, caller) => {
    // A judge the round named is that model, asked as it is now; one it no longer has is a failure, never the Home's model in its place.
    const chosen = injectedComplete ?? (model ? hostTextGeneration({ homeDirectory: home, selection: model }) : hostTextForCommit(home));
    if (!chosen) {
      throw new Error(model
        ? `The judge's model is not set up: ${model.provider_id}/${model.model_id}`
        : "The Home has no default text model set up for the judge");
    }
    const sent = materialPrompt(home, EVALUATION_JUDGE, fencedMaterials({ request, text, points, ...(done?.length ? { done: stepsForJudge(done) } : {}), ...(board?.length ? { board } : {}) },
      randomBytes(8).toString("hex")));
    const observe = observeHostTextUsage(home, caller, EVALUATION_JUDGE.prompt_id);
    let receipt: HostTextReceipt | undefined;
    const answer = await withObservationSource("system_check", () => chosen(sent.user, promptRequest(sent, {
      signal: caller.signal, beforeDispatch: () => caller.beforeEffect(), structured: { name: "evaluation_judge", schema: ANSWER_SCHEMA },
      onReceipt: value => { receipt = value; observe?.(value); },
    })));
    answer.validateResult();
    if (answer.structured === undefined) throw new Error("The judge's answer is not in the shape asked for");
    const used = receipt?.attempts.filter(attempt => attempt.outcome === "completed").at(-1);
    return {
      prompt_hash: sent.use.hash, ...(used ? { model: { provider: used.protocol, model_id: used.model } } : {}),
      points: (answer.structured as Answer).points.map(({ point_id, verdict, quote }) => ({ point_id, verdict, ...(quote ? { quote } : {}) })),
    };
  };
}
