import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PagesAiRequest } from "./action-schema.js";
import type { PagesAiResult } from "./ai.js";
import { pagesErrors } from "./error.js";

/**
 * The writing assistant's request, kept apart from the pure helpers in `ai.ts`: the editor's browser bundle imports those, and this file
 * raises errors (the SDK is Node-only).
 */
export async function runPagesAi(
  request: PagesAiRequest,
  completeText?: (prompt: PromptCall) => Promise<string>,
): Promise<PagesAiResult> {
  const text = request.text.trim();
  if (completeText) {
    const output = (await completeText({
      prompt_id: "pages.writing-assistant",
      data: JSON.stringify({ command: request.command, style: request.style }),
      materials: { source: "pages.writing-assistant", text },
    })).trim();
    if (!output) throw pagesErrors.invalid("模型没有返回文字");
    // “更短” promises a shorter text. One that is not shorter is still the person's paid result: it comes back marked, and they decide.
    const notShorter = request.command === "rewrite" && request.style === "concise" && output.length >= text.length;
    return { text: output, command: request.command, style: request.style, ...(notShorter ? { not_shorter: true } : {}) };
  }
  throw new ActionError("actions.connection_required", "请先配置文字模型，再使用写作助手");
}
