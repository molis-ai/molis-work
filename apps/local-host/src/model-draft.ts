import { randomUUID } from "node:crypto";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentOnDemandTextMaterial, type AgentDraftTextRequest, type AgentDraftTextResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { reportedTokenTotal } from "@molis-ai/molis-work-service-agent-host";
import { hostTextGeneration, type HostTextOptions, type HostTextRequestOptions } from "./host-complete-text.js";
import { hostTextOrigin, observeHostTextUsage } from "./host-text-observation.js";
import { declaredMethods } from "./agent-definitions/agent-definitions.js";
import { homeAgentDefinitions } from "./agent-definitions/builtin-registrations.js";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { pluginPrompts } from "./plugin-instructions.js";
import { pluginModelStructure, pluginModelValue } from "./plugin-model-output.js";

import { DRAFT_RESULT } from "./draft-instructions.js";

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

/** A draft with access only to its supplied material through the owning Home Runtime; no workspace or durable conversation is created. */
export async function draftText(options: HostTextOptions, input: AgentDraftTextRequest,
  execution: Pick<HostTextRequestOptions, "signal" | "beforeDispatch" | "onProgress"> & {
    plugin?: Pick<HostPluginCaller, "plugin_id" | "declaration"> & {
      readonly install_id?: string;
      readonly declaration: HostPluginCaller["declaration"] & Pick<PluginDefinition, "methods">;
    };
  } = {}): Promise<AgentDraftTextResult> {
  if (typeof input.material !== "string" || !input.material.trim()) throw new ActionError("actions.input_invalid", "Empty drafting material", { text_key: "workbench.model-draft.error.material-required" });
  if (typeof input.prompt !== "string" || !/^[a-z0-9][a-z0-9.-]*$/u.test(input.prompt)) throw new ActionError("actions.input_invalid", "Draft prompt is not registered", { text_key: "common.error.invalid" });
  if (!execution.plugin) throw new ActionError("actions.host_context_missing", "Missing originating plugin identity", { text_key: "common.error.unavailable" });
  const { plugin_id, install_id, declaration } = execution.plugin;
  // Only the caller's cancellation or revocation ends this lifetime (Decision 88 / D8: no platform wall-clock timer).
  const lifetime = createExecutionLifetime({ signal: execution.signal });
  try {
    lifetime.assertActive();
    const home = options.homeDirectory;
    if (!home) throw new ActionError("actions.host_context_missing", "Missing Home for draft prompt", { text_key: "common.error.unavailable" });
    const { materials, deliver } = draftMaterials();
    const data = fencedMaterials({ source: "draft", material: deliver(input.material, "Draft material") }, "DRAFT_" + randomUUID());
    const declared_methods = declaration.methods !== undefined
      ? declaredMethods(declaration.manifest.methods ?? [], declaration.methods).methods
      : install_id !== undefined
        ? homeAgentDefinitions(home).installation(plugin_id, install_id)?.methods ?? []
        : [];
    const prompt = preparePrompt(home, { owner_id: plugin_id, prompt_id: input.prompt, data, caller: plugin_id,
      internal: [DRAFT_RESULT], material_notice_offsets: [0], declared: pluginPrompts(declaration), declared_methods });
    const structured = typeof input.output === "object" ? pluginModelStructure(structuredClone(input.output)) : undefined;
    await lifetime.wait(Promise.resolve(execution.beforeDispatch?.()));
    lifetime.assertActive();
    const generate = hostTextGeneration({ ...options, ...(input.model_selection ? { selection: input.model_selection } : {}) });
    if (!generate) throw new ActionError("actions.model_required", "No usable text model for drafting", { text_key: "common.error.model-required" });
    const onReceipt = observeHostTextUsage(home, hostTextOrigin({ ...(install_id ? { install_id } : {}) }), input.prompt);
    const result = await generate(prompt.user, promptRequest(prompt,
      { signal: lifetime.signal, beforeDispatch: execution.beforeDispatch, onProgress: execution.onProgress,
        ...(onReceipt ? { onReceipt } : {}),
        ...(materials.length ? { text_materials: materials } : {}), ...(structured && { structured }) }));
    lifetime.assertActive();
    const used = reportedTokenTotal(result.usage, "input"), output = reportedTokenTotal(result.usage, "output");
    return { text: result.value, truncated: result.kept === "truncated", ...pluginModelValue(structured, result.structured),
      usage: used !== undefined && output !== undefined ? { input: used, output } : null };
  } finally { lifetime.dispose(); }
}
