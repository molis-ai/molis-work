import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../tool-prompts.js";
import { textPageForModel } from "./prologue-text-reader.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createConservativeCounter, createPrologueError, DEFAULT_CONTEXT_WINDOW_TOKENS, type DynamicTool } from "@prologue/sdk";
import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ROLE_POINTER } from "../run-prompts.js";
import { composePrompt, fillPrompt, instructionBudgetText, type InstructionPart } from "@molis-ai/molis-work-service-prompts";
import { defaultPagingOutputReserve } from "./prologue-run-params.js";

export const READ_ROLE_PROMPT = "read-role-prompt";

export function promptInstruction(prompt: Pick<AgentPromptText, "body" | "prompt_id" | "owner_id">): InstructionPart {
  return { body: prompt.body, on_demand_id: prompt.owner_id ? `${prompt.owner_id}/${prompt.prompt_id}` : prompt.prompt_id };
}

/** Page the largest documents first, leaving short rules and host constraints in place and in order. */
export function rolePromptDelivery(parts: readonly InstructionPart[], windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, context: readonly string[] = [], defer = false, budgets = DEFAULT_ASSISTANT_BUDGETS, outputTokens = defaultPagingOutputReserve(windowTokens)) {
  const originals = new Map<string, string>();
  const materials: AgentTextMaterial[] = [];
  const bodies = parts.map(part => part.body);
  const delivered = () => ({ instructions: composePrompt("", ...bodies), originals, materials });
  if (!parts.some(part => part.on_demand_id)) return delivered();
  const counter = createConservativeCounter();
  const available = windowTokens - outputTokens - context.reduce((sum, text) => sum + counter.count(text).tokens, 0);
  const budget = parts.map(instructionBudgetText);
  let units = budget.reduce((sum, text) => sum + text.length, Math.max(0, parts.length - 1) * 2);
  if (!defer && units <= budgets.instructionChars && counter.count(budget.join("\n\n")).tokens < available) return delivered();

  // A prompt id is local to its owner. Two different owners may have chosen the same id.
  const candidates = parts.flatMap(({ body, on_demand_id: id }, index) => id ? [{ body, id, index, tokens: counter.count(body).tokens }] : []);
  let tokens = candidates.reduce((total, part) => total + part.tokens, counter.count(parts.filter(p => !p.on_demand_id).map(instructionBudgetText).join("\n\n")).tokens + 2 * parts.length);
  for (const part of candidates.sort((a, b) => b.tokens - a.tokens)) {
    const id = originals.has(part.id) ? `${part.id} [${part.index + 1}]` : part.id;
    const pointer = fillPrompt(ROLE_POINTER.body, { reader: READ_ROLE_PROMPT, id: JSON.stringify(id) });
    if (part.body.length <= pointer.length) continue;
    originals.set(id, part.body);
    bodies[part.index] = pointer;
    units += pointer.length - part.body.length;
    tokens += counter.count(pointer).tokens - part.tokens;
    materials.push({ material_id: `role-prompt:${id}`, title: id, text: pointer, delivery: "on-demand" });
    if (!defer && units <= budgets.instructionChars && tokens < available) break;
  }
  const result = delivered();
  // The runtime can fit just the pointers before it knows about the next tool reply. They are
  // unusable if the fixed prefix and output reserve already leave no room to read a page.
  if (originals.size && counter.count(result.instructions).tokens + outputTokens >= windowTokens) {
    throw createPrologueError("CONTEXT_BUDGET_EXCEEDED", TOOL_PROMPTS.pageBudget.body);
  }
  return result;
}

/** Only this session's frozen originals are addressable. Offset is the UTF-16 cursor returned by the preceding read. */
export function rolePromptReader(originals: ReadonlyMap<string, string>, session: string, assertCurrent: () => void | Promise<void>, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, budgets = DEFAULT_ASSISTANT_BUDGETS,
  select?: (id: string) => void, selectPrompt?: SelectPrompt, outputTokens = defaultPagingOutputReserve(windowTokens)): DynamicTool {
  const pageForModel = textPageForModel(budgets, windowTokens, selectPrompt, outputTokens);
  return {
    registration: {
      name: READ_ROLE_PROMPT, description: TOOL_PROMPTS.readRole.body,
      parameters: { type: "object", additionalProperties: false, required: ["prompt", "offset", "characters"], properties: {
        prompt: { type: "string" }, offset: { type: "integer", minimum: 0 },
        // The caller chooses a page that fits its window; the existing material and tool observation budgets bound a single reply.
        characters: { type: "integer", minimum: 1, maximum: budgets.untrustedChars },
      } }, effectKind: "read", timeoutMs: Number.MAX_SAFE_INTEGER,
    },
    run: async ({ args, origin, signal }) => {
      signal?.throwIfAborted();
      const checked = assertCurrent();
      if (checked) await checked;
      signal?.throwIfAborted();
      const { prompt, offset, characters } = args;
      if (typeof prompt !== "string" || origin?.session !== session) throw new Error(toolReply(TOOL_PROMPTS.roleMissing, selectPrompt));
      const body = originals.get(prompt);
      if (body === undefined) throw new Error(toolReply(TOOL_PROMPTS.roleMissing, selectPrompt));
      if (typeof offset !== "number" || typeof characters !== "number") throw new Error(toolReply(TOOL_PROMPTS.rolePage, selectPrompt));
      const { page, end } = pageForModel(body, offset, characters, (text, next_offset) => JSON.stringify({ text, next_offset }));
      if (end > offset) select?.(prompt);
      return page;
    },
  };
}
