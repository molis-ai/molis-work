import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PagesAiRequest } from "./action-schema.js";
import { PAGES_ACTION_ITEMS_OUTPUT, type PagesAiResult } from "./ai.js";
import { pagesErrors } from "./error.js";

type Reply = Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated">;

/**
 * The writing assistant's request, kept apart from the pure helpers in `ai.ts`: the editor's browser bundle imports those, and this file
 * raises errors (the SDK is Node-only).
 */
export async function runPagesAi(
  request: PagesAiRequest,
  completeText?: (prompt: PromptCall, output?: typeof PAGES_ACTION_ITEMS_OUTPUT) => Promise<Reply>,
): Promise<PagesAiResult> {
  const text = request.text.trim();
  if (!completeText) throw new ActionError("actions.model_required", "Writing assistant has no text model", { text_key: "common.error.model-required" });
  const actions = request.command === "actions";
  const reply = await completeText({
    prompt_id: "pages.writing-assistant",
    data: JSON.stringify({ command: request.command, style: request.style }),
    materials: { source: "pages.writing-assistant", text },
  }, actions ? PAGES_ACTION_ITEMS_OUTPUT : undefined);
  const flags = { ...(reply.json_invalid ? { json_invalid: true as const } : {}), ...(reply.truncated ? { truncated: true as const } : {}) };
  if (actions && !reply.json_invalid) {
    const items = (reply.value as { items: string[] }).items;
    if (!items.length) throw pagesErrors.invalid("Writing assistant returned no action items", { key: "pages.error.no-action-items" });
    return { text: reply.text, command: request.command, items, ...flags };
  }
  const output = reply.text.trim();
  if (!output) throw pagesErrors.invalid("Writing assistant returned no text", { key: "pages.error.no-text" });
  // “更短” promises a shorter text. One that is not shorter is still the person's paid result: it comes back marked, and they decide.
  const notShorter = request.command === "rewrite" && request.style === "concise" && output.length >= text.length;
  return { text: output, command: request.command, style: request.style, ...(notShorter ? { not_shorter: true } : {}), ...flags };
}
