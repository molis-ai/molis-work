import { randomUUID } from "node:crypto";
import { fencedMaterials, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { rankTextCandidates } from "@molis-ai/molis-work-storage";
import { reportedPromptTotal, reportedTokenTotal, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { memoryErrors } from "@molis-ai/molis-work-service-memory";
import { resolveModelPrompt } from "../agent-definitions/instructions.js";
import { MEMORY_RECALL } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration } from "../host-complete-text.js";
import { recordKeptMemoryReply } from "./memory-reply.js";

type Selection = NonNullable<NonNullable<PrologueNodeAdapterOptions["memory"]>["selection"]>;

/** A round uses its own model selection and dispatch grant. The model can only choose among local index matches. */
export function modelMemorySelection(home: string, generation = hostTextGeneration): Selection {
  return { algorithm: "molis-full-text-model", rank: rankTextCandidates, async select(input) {
    const generate = generation({ homeDirectory: home, selection: input.model });
    if (!generate) throw memoryErrors.unavailable("没有可用的文字模型");
    const data = fencedMaterials({ task: input.query, candidates: input.candidates }, randomUUID());
    const prompt = resolveModelPrompt(home, instructed(MEMORY_RECALL, data), MEMORY_RECALL.prompt_id);
    const result = await generate(prompt, { signal: input.signal, beforeDispatch: input.beforeDispatch, assertDispatchCurrent: input.assertCurrent,
      maxOutputTokens: "model-window", keepPartialOnCancel: true, structured: { name: "memory_selection", schema: {
        type: "object", additionalProperties: false, properties: { positions: { type: "array", items: { type: "integer" } } }, required: ["positions"],
      } } });
    result.validateResult();
    const allowed = new Set(input.candidates.map(candidate => candidate.position));
    const positions = (result.structured as { positions: number[] } | undefined)?.positions ?? [];
    if (!result.structured || result.kept || input.signal.aborted || positions.some(position => !allowed.has(position))) {
      recordKeptMemoryReply(home, input.caller, MEMORY_RECALL.prompt_id, result);
    }
    const outputTokens = reportedTokenTotal(result.usage, "output");
    const inputTokens = result.prompt_includes_cache === undefined ? undefined : reportedPromptTotal(result.usage, result.prompt_includes_cache);
    return { positions: [...new Set(positions.filter(position => allowed.has(position)))], usage: {
      ...(inputTokens === undefined ? {} : { inputTokens }), ...(outputTokens === undefined ? {} : { outputTokens }) } };
  } };
}
