import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_CHARS, type AgentDraftTextRequest, type AgentDraftTextResult, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import {
  JUDGMENT_ANSWER,
  judgmentInput,
  judgmentResult,
  judgmentStructure,
  reportedTokenTotal,
  type AgentJudgment,
} from "@molis-ai/molis-work-service-agent-host";
import { declaredMethods } from "./agent-definitions/agent-definitions.js";
import { homeAgentDefinitions, preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import { DRAFT_RESULT } from "./prologue-inference-host.js";
import {
  hostTextGeneration,
  hostTextOrigin,
  mergeHostTextReceipts,
  observeHostTextUsage,
  textModelRequired,
  type HostTextGeneration,
  type HostTextOptions,
  type HostTextRequestOptions,
} from "./host-complete-text.js";
import { pluginModelStructure, pluginModelValue } from "./plugin-callers.js";
import { pluginPrompts } from "./plugin-instructions.js";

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

/**
 * The Host's short structured judgment (62-4B-1c): agent-host's `AgentJudgment` on the person's default text model. It is one
 * `hostTextGeneration` call, the path every Host model call takes, and adds nothing of its own: no retry, no other model, no clock.
 * A material too long for the window goes there whole, read on demand (decision 91). A judgment service the person connected
 * stays its callers' own optional route.
 */
export function hostJudgment(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): AgentJudgment {
  return async ({ questions, material, signal, beforeDispatch, onReceipt }) => {
    const generate = generation();
    if (!generate) throw textModelRequired();
    const input = judgmentInput({ questions, material });
    const prompt = preparePrompt(homeDirectory, { ...JUDGMENT_ANSWER, data: input.text, material_notice_offsets: input.material_notice_offsets });
    const observe = observeHostTextUsage(homeDirectory, hostTextOrigin(), JUDGMENT_ANSWER.prompt_id);
    const mergedReceipt = mergeHostTextReceipts(observe, onReceipt);
    const reply = await generate(prompt.user, promptRequest(prompt, { structured: judgmentStructure(questions),
      ...(signal ? { signal } : {}), ...(beforeDispatch ? { beforeDispatch } : {}), ...(mergedReceipt ? { onReceipt: mergedReceipt } : {}) }));
    // A withdrawn model or connection, or the caller's cancel, drops the answer (C-09).
    reply.validateResult();
    return judgmentResult(questions, reply);
  };
}
