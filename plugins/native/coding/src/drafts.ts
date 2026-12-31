import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { planPromptMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type CodingDraftRequest, type CodingDraftResult, codingWriteDraft } from "./route-actions.js";
import { type CodingBeforeWrite, codingActionControl } from "./route-entry.js";
import type { CodingActivation } from "./route-activation.js";

/** The drafts that come back as fields; the others are plain text. */
const OUTPUTS: Partial<Record<CodingDraftRequest["prompt"], { name: string; schema: { readonly [keyword: string]: unknown } }>> = {
  "coding.commit-draft": { name: "coding_commit_message", schema: { type: "object", additionalProperties: false, required: ["title", "bullets"],
    properties: { title: { type: "string" }, bullets: { type: "array", items: { type: "string" } } } } },
  "coding.session-title": { name: "coding_session_title", schema: { type: "object", additionalProperties: false, required: ["title"],
    properties: { title: { type: "string", pattern: "\\S" } } } },
};

/**
 * One of Coding's drafts, asked for the same way from a page route, an action and a background job: `services.model` answers inside an
 * action, so Coding has one of its own for them. It alone declares `model:invoke`, so a person who refuses it stops only the drafts and
 * never the round that wanted one.
 */
export function codingDraft(context: PluginStartContext, input: CodingDraftRequest, beforeWrite: CodingBeforeWrite): Promise<CodingDraftResult> {
  if (!context.services?.actions) throw new ActionError("actions.unredeemed", "Action service is missing", { text_key: "common.error.unavailable" });
  return context.services.actions.invoke(codingWriteDraft, input, codingActionControl(beforeWrite));
}

export function codingDrafts({ context, route }: CodingActivation): void {
  route.action(codingWriteDraft, async ({ prompt, material, session_id, model_selection }) => {
    const model = context.services?.model;
    if (!model) throw new ActionError("actions.model_required", "Drafting requires a text model", { text_key: "common.error.model-required" });
    const output = OUTPUTS[prompt];
    const { materials, text_materials } = planPromptMaterials({ source: "draft", material }, "Draft material", AGENT_TEXT_MATERIAL_CHARS);
    const answer = await model.complete({ prompt_id: prompt, data: "", materials, names: session_id ? { kind: "coding_session", id: session_id, field: "title" } : undefined },
      { ...(text_materials ? { text_materials } : {}), ...(model_selection ? { selection: model_selection } : {}), ...(output ? { output } : {}) });
    return { text: answer.text, truncated: answer.truncated === true, ...(answer.json_invalid ? { json_invalid: true as const } : output ? { value: answer.value } : {}),
      usage: answer.usage ? { input: answer.usage.input_tokens, output: answer.usage.output_tokens } : null };
  });
}
