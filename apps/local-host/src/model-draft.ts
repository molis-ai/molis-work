import { randomUUID } from "node:crypto";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  JUDGMENT_ANSWER,
  judgmentInput,
  judgmentResult,
  judgmentStructure,
  type AgentJudgment,
} from "@molis-ai/molis-work-service-agent-host";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import {
  hostTextGeneration, hostTextOrigin, mergeHostTextReceipts, observeHostTextUsage, textModelRequired, type HostTextGeneration,
} from "@molis-ai/molis-work-service-models";

/** Texts for one call: a short one goes in as it is, a long one whole as a material the model reads on demand. */
export function draftMaterials() {
  const materials: AgentOnDemandTextMaterial[] = [];
  return { materials, deliver(text: string, title: string) {
    if (text.length <= AGENT_TEXT_MATERIAL_CHARS) return text;
    const material_id = `material:${randomUUID()}`;
    materials.push({ material_id, title, text, delivery: "on-demand" });
    return { material_id };
  } };
}

/**
 * The Host's short structured judgment (62-4B-1c): agent-host's `AgentJudgment` on the person's default text model. It is one
 * `hostTextGeneration` call, the path every Host model call takes, and adds nothing of its own: no retry, no other model, no clock.
 * A material too long for the window goes there whole, read on demand (decision 91). Which model judges is `askJudgment`'s (judgment-model.ts);
 * this asks the text model it is given.
 */
export function hostJudgment(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AgentJudgment {
  return async ({ questions, material, signal, beforeDispatch, assertDispatchCurrent, onReceipt }) => {
    const generate = generation();
    if (!generate) throw textModelRequired();
    const input = judgmentInput({ questions, material });
    const prompt = preparePrompt(homeDirectory, { ...JUDGMENT_ANSWER, data: input.text, material_notice_offsets: input.material_notice_offsets });
    const observe = observeHostTextUsage(homeDirectory, hostTextOrigin(), JUDGMENT_ANSWER.prompt_id);
    const mergedReceipt = mergeHostTextReceipts(observe, onReceipt);
    const reply = await generate(prompt.user, promptRequest(prompt, { structured: judgmentStructure(questions),
      ...(signal ? { signal } : {}), ...(beforeDispatch ? { beforeDispatch } : {}), ...(assertDispatchCurrent ? { assertDispatchCurrent } : {}), ...(mergedReceipt ? { onReceipt: mergedReceipt } : {}) }));
    // A withdrawn model or connection, or the caller's cancel, drops the answer (C-09).
    reply.validateResult();
    return judgmentResult(questions, reply);
  };
}
