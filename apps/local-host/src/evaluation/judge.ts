import { randomBytes } from "node:crypto";
import type { EvaluationPointVerdict } from "@molis-ai/molis-work-contracts/services/evaluation";
import { EVALUATION_POINT_VERDICTS } from "@molis-ai/molis-work-contracts/services/evaluation";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { EvaluationJudge } from "@molis-ai/molis-work-service-evaluation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { EVALUATION_JUDGE } from "../agent-definitions/system-prompts.js";
import { hostTextForCommit, type HostCompleteText, type HostTextReceipt } from "../host-complete-text.js";
import { observeHostTextUsage } from "../host-text-observation.js";

const ANSWER_SCHEMA = { type: "object", properties: { points: { type: "array", items: { type: "object", properties: {
  point_id: { type: "string" }, verdict: { enum: EVALUATION_POINT_VERDICTS }, quote: { type: "string" },
}, required: ["point_id", "verdict", "quote"] } } }, required: ["points"] } as const;
interface Answer { readonly points: readonly { readonly point_id: string; readonly verdict: EvaluationPointVerdict; readonly quote: string }[] }

/**
 * The Home's text model as the evaluation's judge: one call over one delivered text and its points, answered in a fixed shape. Its usage is on
 * record as the platform's own check, never as the person's work. Undefined when no text model is set up.
 */
export function evaluationJudge(home: string, injected?: HostCompleteText | null): EvaluationJudge | undefined {
  const complete = hostTextForCommit(home, injected);
  if (!complete) return undefined;
  return async ({ request, text, points, done, board }, caller) => {
    const sent = materialPrompt(home, EVALUATION_JUDGE, fencedMaterials({ request, text, points, ...(done?.length ? { done } : {}), ...(board?.length ? { board } : {}) },
      randomBytes(8).toString("hex")));
    const observe = observeHostTextUsage(home, caller, EVALUATION_JUDGE.prompt_id);
    let receipt: HostTextReceipt | undefined;
    const answer = await withObservationSource("system_check", () => complete(sent.user, promptRequest(sent, {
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
