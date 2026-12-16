import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { DEFAULT_ASSISTANT_BUDGETS, type AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createConservativeCounter, DEFAULT_CONTEXT_WINDOW_TOKENS } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { promptIncludesCache } from "../inference.js";
import { defaultPagingOutputReserve, reservedOutputTokens } from "./prologue-run-params.js";
import type { ModelThinking } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import { randomUUID } from "node:crypto";
import { RUN_MATERIAL_BYTES, AGENT_REASONING_EFFORTS, agentTextMaterialContent, onDemandTextMaterial, planTextMaterial, type AgentCreateSessionRequest, type AgentRunBudget, type AgentImageMaterial, type AgentRunView, type AgentStartRequest, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptLayerOf } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { type PrologueModelConfiguration } from "./prologue.js";

/**
 * Effective context window for a Run (CHO-08): uses the model's stated `context_tokens` (or `defaultWindow` when omitted),
 * narrowed only by an explicit Host/session `budgetCap` (`budget.context_window_tokens`), never clamped to `defaultWindow`.
 */
export function effectiveContextWindow(
  statedWindow: number | undefined,
  defaultWindow: number | undefined,
  budgetCap?: number,
): { window_tokens: number; stated_window_tokens?: number; window_unknown?: true } | undefined {
  const base = statedWindow ?? defaultWindow;
  const windowTokens = base !== undefined
    ? (budgetCap !== undefined ? Math.min(base, budgetCap) : base)
    : budgetCap;
  if (windowTokens === undefined) return undefined;
  const windowUnknown = statedWindow === undefined && budgetCap === undefined;
  return {
    window_tokens: windowTokens,
    ...(statedWindow !== undefined && statedWindow !== windowTokens ? { stated_window_tokens: statedWindow } : {}),
    ...(windowUnknown ? { window_unknown: true as const } : {}),
  };
}

/** Estimate whether the input and reserved output fit the selected model's window. */
export function fitsModelInput(contextTokens: number | undefined, outputTokens: number | undefined, messages: readonly string[]): boolean {
  const window = contextTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS;
  const reserve = outputTokens ?? defaultPagingOutputReserve(window);
  const counter = createConservativeCounter();
  return messages.reduce((tokens, text) => tokens + counter.count(text).tokens, reserve) < window;
}

/**
 * How much context a Run takes before its earlier part is compacted. The person's rate for the model comes first: that share of the
 * window (the runtime's default one while the model states none), less when the reply needs the room. Otherwise the Agent's declared
 * share of a known window, or its fixed line.
 */
export function effectiveCompactionAboveTokens(
  compaction: { above_tokens: number; window_ratio?: number },
  context: Pick<NonNullable<AgentRunView["frozen"]["model_context"]>, "window_tokens" | "window_unknown" | "compact_at_percent"> | undefined,
  reply?: { protocol?: string; thinking?: ModelThinking; max_output_tokens?: number; budget?: AgentRunBudget | null },
): number {
  if (!context) return compaction.above_tokens;
  const { window_tokens: window, window_unknown, compact_at_percent: percent } = context;
  if (percent !== undefined) {
    const room = reservedOutputTokens(window, reply);
    return Math.max(1, Math.min(Math.floor(window * percent / 100), window - room));
  }
  return compaction.window_ratio !== undefined && !window_unknown ? Math.max(1, Math.floor(window * compaction.window_ratio)) : compaction.above_tokens;
}

/**
 * What a Run is frozen with at its start: the role, its prompts and tools, the model and how it is asked, its materials,
 * plan, budget and workspace. Recorded once and shown as history; nothing here is looked up again later.
 */
export function freezeRunStart(input: { request: AgentStartRequest; role: NonNullable<AgentStartRequest["role"]>; model: PrologueModelConfiguration;
  textMaterials: readonly AgentTextMaterial[]; imageMaterials: readonly AgentImageMaterial[]; defaultWindow: number | undefined; callId?: string; budgets?: AssistantBudgets }): AgentRunView["frozen"] {
  const { budgets = DEFAULT_ASSISTANT_BUDGETS, request, role, model, textMaterials, imageMaterials, defaultWindow, callId } = input;
  // An effort goes out only to a model the person marked as taking one: otherwise the request is refused before it is sent.
  if (request.reasoning_effort !== undefined && !AGENT_REASONING_EFFORTS.includes(request.reasoning_effort)) throw new ActionError("actions.input_invalid", "Unknown reasoning effort", { text_key: "workbench.agent-host.error.effort-invalid" });
  if (request.reasoning_effort !== undefined && model.reasoning_effort !== true) {
    throw agentErrors.capability_unavailable("Selected model is not configured for reasoning effort", { key: "workbench.agent-host.error.effort-unsupported", args: { model: model.model } });
  }
  const resolvedWindow = defaultWindow !== undefined || model.context_tokens !== undefined || request.budget?.context_window_tokens !== undefined
    ? effectiveContextWindow(model.context_tokens, defaultWindow, request.budget?.context_window_tokens)
    : undefined;
  const modelContext = resolvedWindow && { ...resolvedWindow, prompt_includes_cache: promptIncludesCache(model.protocol),
    ...(model.compact_at_percent === undefined ? {} : { compact_at_percent: model.compact_at_percent }) };
  const compactionAboveTokens = role.compaction
    ? effectiveCompactionAboveTokens(role.compaction, modelContext, { protocol: model.protocol, thinking: model.thinking, max_output_tokens: model.max_output_tokens, budget: request.budget })
    : undefined;
  return {
    ...(role.subagent_workspaces ? { subagent_workspaces: structuredClone(role.subagent_workspaces) } : {}),
    ...(role.directories ? { directories: structuredClone(role.directories) } : {}),
    ...(role.character ? { character: structuredClone(role.character) } : {}),
    ...(role.character_skill_ids === undefined ? {} : { character_skill_ids: [...role.character_skill_ids] }),
    role_id: role.role_id,
    execution: role.execution,
    ...(callId ? { call_id: callId } : {}),
    ...(request.model_selection ? { provider_id: request.model_selection.provider_id } : {}),
    model_id: model.model,
    ...(role.compaction ? { compaction: { prompt_id: role.compaction.prompt.prompt_id, hash: role.compaction.prompt.hash, above_tokens: compactionAboveTokens! } } : {}),
    ...(role.ending_review ? { ending_review: { prompt_id: role.ending_review.prompt.prompt_id, hash: role.ending_review.prompt.hash,
      ...(role.ending_review.prompt.user_revision !== undefined ? { user_revision: role.ending_review.prompt.user_revision } : {}) } } : {}),
    prompts: role.prompts.map((prompt) => ({
      prompt_id: prompt.prompt_id,
      ...(prompt.owner_id ? { owner_id: prompt.owner_id } : {}),
      hash: prompt.hash,
      layer: promptLayerOf(prompt),
      ...(prompt.user_revision !== undefined ? { user_revision: prompt.user_revision } : {}),
    })),
    skills: (role.skills ?? []).map(({ body: _body, ...skill }) => structuredClone(skill)),
    ...(role.reply_locale ? { reply_locale: role.reply_locale } : {}),
    ...(request.action_tools === undefined ? {} : { action_tools: structuredClone(request.action_tools) }),
    ...(role.action_gateway ? { action_gateway: true as const } : {}),
    mcp_tools: request.mcp_tools ?? [],
    mcp_sources: request.mcp_sources ?? [],
    host_tools: [...role.host_tools],
    text_materials: textMaterials.map(material => {
      // Where each piece came from and the revision read for this round stay with the round; a reopened round shows them as they were.
      const item = {
        material_id: material.material_id,
        title: material.title,
        ...(material.subject ? { subject: structuredClone(material.subject) } : {}),
        ...(material.material_ref ? { material_ref: structuredClone(material.material_ref) } : {}),
        ...(material.read_revision ? { read_revision: material.read_revision } : {}),
        ...(material.delivery ? { delivery: material.delivery } : {}),
        ...(material.total_chars !== undefined ? { total_chars: material.total_chars } : {}),
        ...(material.delivered_chars !== undefined ? { delivered_chars: material.delivered_chars } : {}),
        ...(material.overflow_materials?.length ? { overflow_materials: structuredClone(material.overflow_materials) } : {}),
      };
      return material.source_version_uuid === undefined ? item : { ...item, source_version_uuid: material.source_version_uuid };
    }),
    ...(imageMaterials.length ? { image_materials: imageMaterials.map(({ material_id, title, media_type, attachment }) => ({ material_id, title, media_type, attachment: structuredClone(attachment) })) } : {}),
    ...(request.execution_plan ? { execution_plan: request.execution_plan } : {}),
    ...(request.continue_plan_of ? { continues_plan_of: request.continue_plan_of } : {}),
    ...(request.history === "digest" ? { history: "digest" as const } : {}),
    ...(model.thinking ? { thinking: model.thinking } : {}),
    ...(request.reasoning_effort ? { reasoning_effort: request.reasoning_effort } : {}),
    ...(modelContext ? { model_context: modelContext } : {}),
    budget: request.execution_plan ? { ...request.budget, max_turns: request.budget?.max_turns ?? Math.min(Number.MAX_SAFE_INTEGER, budgets.planBaseTurns + request.execution_plan.steps.length * budgets.planTurnsPerStep) } : request.budget ?? null,
    ...(request.workspace === "none" ? { workspace: "none" } : request.workspace === "business" ? { workspace: "business" } : { directory: structuredClone(request.directory) }),
  };
}

export { RUN_MATERIAL_BYTES };

/** L5-16: UTF-8 includes the source header. Each staged resource and record consume at least one 4 KiB allocation. */
export function addMaterialBytes(total: number, text: string): number {
  const size = Buffer.byteLength(text);
  if (size > RUN_MATERIAL_BYTES.item) throw agentErrors.material_too_large("Material exceeds the per-item byte limit", { key: "common.error.agent-material-too-large" });
  const next = total + Math.max(size, RUN_MATERIAL_BYTES.minimumPerResource);
  if (next > RUN_MATERIAL_BYTES.batch) throw agentErrors.material_batch_too_large("Materials exceed the batch byte limit", { key: "common.error.agent-materials-too-large" });
  return next;
}

/** Validate the exact materials before any model or SDK run is started. */
export function validateRunAttachments(request: AgentStartRequest, supportsImages: boolean, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const pin = request.execution_plan?.source;
  const textMaterials = (request.text_materials ?? []).map(item => {
    if (pin && item.source_version_uuid === pin.version_uuid) return planTextMaterial(item, budgets.untrustedChars);
    if (request.workspace !== "business" || item.read_by_range || item.source_version_uuid !== undefined) return item;
    if (agentTextMaterialContent(item, Number.MAX_SAFE_INTEGER).length <= budgets.untrustedChars) return item;
    return onDemandTextMaterial(item);
  });
  let taskMaterialId: string | undefined;
  if (request.task.length > budgets.untrustedChars) {
    taskMaterialId = "round-task-" + randomUUID();
    textMaterials.push(onDemandTextMaterial({ material_id: taskMaterialId, title: "Current request", text: request.task }));
  }
  const ids = new Set<string>();
  let bytes = 0;
  for (const item of textMaterials) {
    bytes = addMaterialBytes(bytes, agentTextMaterialContent(item, budgets.untrustedChars));
    if (item.read_by_range) {
      if (request.workspace === "none" && item.material_id !== taskMaterialId) throw new ActionError("actions.input_invalid", "A tool-free session cannot page this material", { text_key: "workbench.agent-host.error.material-on-demand" });
      bytes = addMaterialBytes(bytes, item.title + "\n\n" + item.text);
    }
    if (ids.has(item.material_id)) throw new ActionError("actions.input_invalid", "Duplicate text material selection", { text_key: "workbench.agent-host.error.material-duplicate" });
    ids.add(item.material_id);
  }
  const imageMaterials = request.image_materials ?? [];
  if (new Set(imageMaterials.map(item => item.material_id)).size !== imageMaterials.length
    || imageMaterials.some(item => !item || item.attachment?.subject?.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND || !/^image\//.test(String(item.media_type)))) throw new ActionError("actions.input_invalid", "Duplicate or invalid image attachment", { text_key: "workbench.agent-host.error.images-invalid" });
  if (imageMaterials.length && !supportsImages) throw agentErrors.capability_unavailable("Image delivery is unavailable for this run", { key: "workbench.agent-host.error.images-unsupported" });
  return { textMaterials, imageMaterials, taskMaterialId };
}

export function assertSessionCreation(input: AgentCreateSessionRequest, workspaceNone: boolean | undefined, workspaceBusiness: boolean | undefined): void {
  if (input.workspace === "none" && (!workspaceNone || input.directory !== undefined || !input.actor_id?.trim())) {
    throw agentErrors.capability_unavailable("Cannot create the requested workspace-free session", { key: "common.error.invalid" });
  }
  if (input.workspace === "business" && (!workspaceBusiness || input.directory !== undefined || !input.actor_id?.trim())) {
    throw agentErrors.capability_unavailable("Cannot create the requested business session", { key: "common.error.invalid" });
  }
}
