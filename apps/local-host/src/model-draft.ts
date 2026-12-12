import { randomUUID } from "node:crypto";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentOnDemandTextMaterial, type AgentDraftTextRequest, type AgentDraftTextResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { matchLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { resolveConfiguredHome } from "./product-home.js";
import { reportedTokenTotal } from "@molis-ai/molis-work-service-agent-host";
import { hostTextGeneration, type HostTextOptions, type HostTextRequestOptions } from "./host-complete-text.js";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { pluginPrompts } from "./plugin-instructions.js";
import { modelRoundLocale } from "./reply-language.js";
import { pluginModelStructure, pluginModelValue } from "./plugin-model-output.js";

const DRAFT_TASK_LINE: Record<string, (purpose: string) => string> = {
  zh: (purpose) => `${purpose}。只返回结果本身，不要加其他文字。`,
  en: (purpose) => `${purpose}. Return only the result itself, and do not add extra commentary.`,
  ja: (purpose) => `${purpose}。結果そのものだけを返してください。余計な説明は付けないでください。`,
};

/** A draft with access only to its supplied material through the owning Home Runtime; no workspace or durable conversation is created. */
export async function draftText(options: HostTextOptions, input: AgentDraftTextRequest,
  execution: Pick<HostTextRequestOptions, "signal" | "beforeDispatch" | "onProgress"> & { plugin?: Pick<HostPluginCaller, "plugin_id" | "declaration"> } = {}): Promise<AgentDraftTextResult> {
  for (const key of ["purpose", "material"] as const) {
    if (typeof input[key] !== "string" || !input[key].trim()) throw new ActionError("actions.input_invalid", "起草的说明或材料为空");
  }
  if (typeof input.prompt !== "string" || !/^[a-z0-9][a-z0-9.-]*$/u.test(input.prompt)) throw new ActionError("actions.input_invalid", "起草需要一份已登记的指令");
  if (!execution.plugin) throw new ActionError("actions.host_context_missing", "登记指令需要原插件调用身份");
  const { plugin_id, declaration } = execution.plugin;
  // Only the caller's cancellation or revocation ends this lifetime (Decision 88 / D8: no platform wall-clock timer).
  const lifetime = createExecutionLifetime({ signal: execution.signal });
  try {
    lifetime.assertActive();
    const home = options.homeDirectory ?? resolveConfiguredHome(), locale = modelRoundLocale(home);
    // Taken before the wait for authority: an edit saved meanwhile does not change what this draft was admitted with.
    const prompt = preparePrompt(home, { owner_id: plugin_id, prompt_id: input.prompt, data: "", caller: plugin_id, declared: pluginPrompts(declaration) });
    const structured = typeof input.output === "object" ? pluginModelStructure(structuredClone(input.output)) : undefined;
    await lifetime.wait(Promise.resolve(execution.beforeDispatch?.()));
    lifetime.assertActive();
    const generate = hostTextGeneration({ ...options, ...(input.model_selection ? { selection: input.model_selection } : {}) });
    if (!generate) throw new ActionError("actions.connection_required", "没有可用文字模型，请检查模型设置后重试");
    const materials: AgentOnDemandTextMaterial[] = [];
    const deliver = (text: string, title: string) => {
      if (text.length <= AGENT_TEXT_MATERIAL_CHARS) return undefined;
      const material_id = `material:${randomUUID()}`;
      materials.push({ material_id, title, text, delivery: "on-demand" });
      return `Read ${title} with read_text_material (material_id: ${material_id}).`;
    };
    const purpose = deliver(input.purpose, "draft purpose") ?? input.purpose;
    const material = deliver(input.material, "draft material") ?? fencedMaterials(input.material, "DRAFT_" + randomUUID().replaceAll("-", ""));
    const formatTask = DRAFT_TASK_LINE[matchLocale(locale, Object.keys(DRAFT_TASK_LINE), "zh")]!;
    const promptText = `${formatTask(purpose)}\n${material}`;
    const result = await generate(promptText, promptRequest(prompt,
      { signal: lifetime.signal, beforeDispatch: execution.beforeDispatch, onProgress: execution.onProgress,
        ...(materials.length ? { text_materials: materials } : {}), ...(structured && { structured }) }));
    lifetime.assertActive();
    const used = reportedTokenTotal(result.usage, "input"), output = reportedTokenTotal(result.usage, "output");
    return { text: result.value, truncated: result.kept === "truncated", ...pluginModelValue(structured, result.structured),
      usage: used !== undefined && output !== undefined ? { input: used, output } : null };
  } finally { lifetime.dispose(); }
}
