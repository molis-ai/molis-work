import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createConservativeCounter, DEFAULT_CONTEXT_WINDOW_TOKENS, type DynamicTool } from "@prologue/sdk";
import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ROLE_POINTER } from "../run-prompts.js";
import { composePrompt, fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { windowOutputCeiling } from "./prologue-frozen.js";

export type InstructionPart = { body: string; on_demand_id?: string };
export const READ_ROLE_PROMPT = "read-role-prompt";

export function promptInstruction(prompt: Pick<AgentPromptText, "body" | "prompt_id" | "owner_id">): InstructionPart {
  return { body: prompt.body, on_demand_id: prompt.owner_id ? `${prompt.owner_id}/${prompt.prompt_id}` : prompt.prompt_id };
}

/** Page the largest documents first, leaving short rules and host constraints in place and in order. */
export function rolePromptDelivery(parts: readonly InstructionPart[], windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, context: readonly string[] = [], defer = false, budgets = DEFAULT_ASSISTANT_BUDGETS, outputTokens = windowOutputCeiling(windowTokens)) {
  const originals = new Map<string, string>();
  const materials: AgentTextMaterial[] = [];
  const bodies = parts.map(part => part.body);
  const delivered = () => ({ instructions: composePrompt("", ...bodies), originals, materials });
  if (!parts.some(part => part.on_demand_id)) return delivered();
  const counter = createConservativeCounter();
  const available = windowTokens - outputTokens - context.reduce((sum, text) => sum + counter.count(text).tokens, 0);
  let units = bodies.reduce((sum, text) => sum + text.length, Math.max(0, parts.length - 1) * 2);
  if (!defer && units <= budgets.instructionChars && counter.count(bodies.join("\n\n")).tokens < available) return delivered();

  // A prompt id is local to its owner. Two different owners may have chosen the same id.
  const candidates = parts.flatMap(({ body, on_demand_id: id }, index) => id ? [{ body, id, index, tokens: counter.count(body).tokens }] : []);
  let tokens = candidates.reduce((total, part) => total + part.tokens, counter.count(parts.filter(p => !p.on_demand_id).map(p => p.body).join("\n\n")).tokens + 2 * parts.length);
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
  return delivered();
}

/** Only this session's frozen originals are addressable. Offset is the UTF-16 cursor returned by the preceding read. */
export function rolePromptReader(originals: ReadonlyMap<string, string>, session: string, assertCurrent: () => void | Promise<void>, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, budgets = DEFAULT_ASSISTANT_BUDGETS): DynamicTool {
  const counter = createConservativeCounter();
  const inputTokens = Math.max(1, windowTokens - windowOutputCeiling(windowTokens));
  return {
    registration: {
      name: READ_ROLE_PROMPT, description: "Read the next part of a registered instruction for this run. Follow next_offset until null.",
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
      const body = origin?.session === session && typeof args.prompt === "string" ? originals.get(args.prompt) : undefined;
      if (body === undefined) throw new Error("The requested role instruction is unavailable in this session.");
      const { offset, characters: count } = args;
      if (typeof offset !== "number" || typeof count !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > body.length || !Number.isSafeInteger(count) || count < 1 || count > budgets.untrustedChars)
        throw new Error("Invalid role instruction page.");
      // Not a cut: the offset is refused when it falls inside one character (the unit before it starts a surrogate pair).
      if (offset > 0 && body.codePointAt(offset - 1)! > 0xFFFF) throw new Error("The offset splits a character.");
      // Page the actual encoded observation. Escaping, Unicode and the model window affect how much fits on a page.
      let characters = count;
      for (;;) {
        const text = cutCharacters(body.slice(offset, offset + 2 * characters), characters);
        const next = offset + text.length;
        const page = JSON.stringify({ text, next_offset: next < body.length ? next : null });
        if (characters === 1 || (page.length <= budgets.untrustedChars && Buffer.byteLength(page) <= budgets.observationBytes && counter.count(page).tokens <= inputTokens)) return page;
        characters = Math.max(1, Math.floor(characters / 2));
      }
    },
  };
}
