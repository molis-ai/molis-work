import { randomUUID } from "node:crypto";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentOnDemandTextMaterial, type AgentDraftTextRequest, type AgentDraftTextResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { MATERIALS_NOTICE, fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { reportedTokenTotal } from "@molis-ai/molis-work-service-agent-host";
import { hostTextGeneration, type HostTextOptions, type HostTextRequestOptions } from "./host-complete-text.js";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { pluginPrompts } from "./plugin-instructions.js";
import { pluginModelStructure, pluginModelValue } from "./plugin-model-output.js";

import { DRAFT_READ, DRAFT_RESULT } from "./draft-instructions.js";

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
    const home = options.homeDirectory;
    if (!home) throw new ActionError("actions.host_context_missing", "起草需要已登记指令的 Home");
    const materials: AgentOnDemandTextMaterial[] = [];
    const deliver = (text: string, title: string) => {
      if (text.length <= AGENT_TEXT_MATERIAL_CHARS) return text;
      const material_id = `material:${randomUUID()}`;
      materials.push({ material_id, title, text, delivery: "on-demand" });
      return { material_id };
    };
    const data = fencedMaterials({ source: "draft", purpose: deliver(input.purpose, "Draft purpose"), material: deliver(input.material, "Draft material") }, "DRAFT_" + randomUUID());
    const prompt = preparePrompt(home, { owner_id: plugin_id, prompt_id: input.prompt, data, caller: plugin_id,
      internal: materials.length ? [DRAFT_RESULT, DRAFT_READ] : [DRAFT_RESULT], accompanying: [MATERIALS_NOTICE], declared: pluginPrompts(declaration) });
    const structured = typeof input.output === "object" ? pluginModelStructure(structuredClone(input.output)) : undefined;
    await lifetime.wait(Promise.resolve(execution.beforeDispatch?.()));
    lifetime.assertActive();
    const generate = hostTextGeneration({ ...options, ...(input.model_selection ? { selection: input.model_selection } : {}) });
    if (!generate) throw new ActionError("actions.connection_required", "没有可用文字模型，请检查模型设置后重试");
    const result = await generate(prompt.user, promptRequest(prompt,
      { signal: lifetime.signal, beforeDispatch: execution.beforeDispatch, onProgress: execution.onProgress,
        ...(materials.length ? { text_materials: materials } : {}), ...(structured && { structured }) }));
    lifetime.assertActive();
    const used = reportedTokenTotal(result.usage, "input"), output = reportedTokenTotal(result.usage, "output");
    return { text: result.value, truncated: result.kept === "truncated", ...pluginModelValue(structured, result.structured),
      usage: used !== undefined && output !== undefined ? { input: used, output } : null };
  } finally { lifetime.dispose(); }
}
