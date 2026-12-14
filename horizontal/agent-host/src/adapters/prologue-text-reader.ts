import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ROUND_TEXT_READER, TEXT_READ_UNITS, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import { createConservativeCounter, createPrologueError, DEFAULT_CONTEXT_WINDOW_TOKENS, type DynamicTool } from "@prologue/sdk";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { defaultPagingOutputReserve } from "./prologue-run-params.js";

/** Bound the encoded observation, including escapes, UTF-8 bytes and its actual cursor.
 * Re-render at the reduced size so the next read resumes exactly where this one ends. */
export function textPageForModel(budgets: AssistantBudgets, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, selectPrompt?: SelectPrompt, outputTokens = defaultPagingOutputReserve(windowTokens)) {
  const counter = createConservativeCounter();
  const inputTokens = windowTokens - outputTokens;
  if (inputTokens < 1) throw createPrologueError("CONTEXT_BUDGET_EXCEEDED", TOOL_PROMPTS.pageBudget.body);
  return (body: string, offset: number, requested: number, encode: (text: string, next: number | null) => string) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length) throw new Error(toolReply(TOOL_PROMPTS.invalidOffset, selectPrompt));
    if (offset > 0 && body.codePointAt(offset - 1)! > 0xFFFF) throw new Error(toolReply(TOOL_PROMPTS.split, selectPrompt));
    if (!Number.isSafeInteger(requested) || requested < 1 || requested > budgets.untrustedChars) throw new Error(toolReply(TOOL_PROMPTS.invalidSize, selectPrompt));
    let characters = Math.min(requested, budgets.observationBytes);
    for (;;) {
      const text = cutCharacters(body.slice(offset, offset + 2 * characters), characters);
      const end = offset + text.length;
      const page = encode(text, end < body.length ? end : null);
      const fit = Math.min(budgets.untrustedChars / page.length, budgets.observationBytes / Buffer.byteLength(page), inputTokens / counter.count(page).tokens);
      if (fit >= 1) return { page, end };
      if (characters === 1) throw new Error(toolReply(TOOL_PROMPTS.pageBudget, selectPrompt));
      characters = Math.max(1, Math.min(characters - 1, Math.floor(characters * fit)));
    }
  };
}

/** The owner supplies only material frozen for this invocation and checks live authority at each read. */
export function roundTextReader(read: (id: string, offset: number, length: number, runId?: string) => Promise<TextRange | undefined>,
  sessionId: string, selectPrompt?: SelectPrompt): DynamicTool {
  return {
    registration: { name: ROUND_TEXT_READER, description: TOOL_PROMPTS.readText.body,
      parameters: { type: "object", additionalProperties: false, required: ["id", "offset"], properties: {
        id: { type: "string" }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1, maximum: TEXT_READ_UNITS },
      } }, effectKind: "read", timeoutMs: 10_000 },
    run: async ({ args, signal, origin }) => {
      if (origin?.session !== sessionId) throw new Error(toolReply(TOOL_PROMPTS.textSession, selectPrompt));
      signal?.throwIfAborted();
      const { id, offset, length = TEXT_READ_UNITS } = args;
      if (typeof id !== "string" || typeof offset !== "number" || typeof length !== "number") throw new Error(toolReply(TOOL_PROMPTS.textRange, selectPrompt));
      let result: TextRange | undefined;
      try {
        result = await read(id, offset, length, origin?.run);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof RangeError) throw new RangeError(toolReply(TOOL_PROMPTS.textRange, selectPrompt));
        throw error;
      }
      signal?.throwIfAborted();
      if (!result) throw new Error(toolReply(TOOL_PROMPTS.textMissing, selectPrompt));
      return JSON.stringify(result);
    },
  };
}
