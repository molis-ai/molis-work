import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createConservativeCounter, DEFAULT_CONTEXT_WINDOW_TOKENS, type DynamicTool } from "@prologue/sdk";
import type { AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { reservedOutputTokens } from "./prologue-run-params.js";

export type InstructionPart = { body: string; on_demand_id?: string };
export const READ_ROLE_PROMPT = "read-role-prompt";

export function promptInstruction(prompt: Pick<AgentPromptText, "body" | "prompt_id" | "user_revision">): InstructionPart {
  return { body: prompt.body, ...(prompt.user_revision !== undefined ? { on_demand_id: prompt.prompt_id } : {}) };
}

/** Keep instructions in their original order and page the person's frozen text when it would overflow. */
export function rolePromptDelivery(parts: readonly InstructionPart[], windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, context: readonly string[] = [], defer = false, budgets = DEFAULT_ASSISTANT_BUDGETS) {
  const originals = new Map<string, string>();
  const materials: AgentTextMaterial[] = [];
  const inline = () => parts.map(part => part.body).join("\n\n");
  if (!parts.some(part => part.on_demand_id)) return { instructions: inline(), originals, materials };
  const units = parts.reduce((sum, part) => sum + part.body.length, Math.max(0, parts.length - 1) * "\n\n".length);
  if (!defer && units <= budgets.instructionChars) {
    const instructions = inline(), counter = createConservativeCounter();
    const tokens = context.reduce((sum, text) => sum + counter.count(text).tokens, counter.count(instructions).tokens);
    if (tokens < windowTokens - reservedOutputTokens(windowTokens)) return { instructions, originals, materials };
  }

  const instructions = parts.map(part => {
    const id = part.on_demand_id;
    if (!id) return part.body;
    originals.set(id, part.body);
    const pointer = `Read this role instruction using ${READ_ROLE_PROMPT} with prompt ${JSON.stringify(id)}, starting at offset 0 and following next_offset.`;
    materials.push({ material_id: `role-prompt:${id}`, title: id, text: pointer, delivery: "on-demand" });
    return pointer;
  }).join("\n\n");
  return { instructions, originals, materials };
}

/** Only this session's frozen originals are addressable. Offset is the UTF-16 cursor returned by the preceding read. */
export function rolePromptReader(originals: ReadonlyMap<string, string>, session: string, assertCurrent: () => void, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, budgets = DEFAULT_ASSISTANT_BUDGETS): DynamicTool {
  const counter = createConservativeCounter();
  const inputTokens = Math.max(1, windowTokens - reservedOutputTokens(windowTokens));
  return {
    registration: {
      name: READ_ROLE_PROMPT, description: "Read the next part of a role instruction attached to this run. Follow next_offset until null.",
      parameters: { type: "object", additionalProperties: false, required: ["prompt", "offset", "characters"], properties: {
        prompt: { type: "string" }, offset: { type: "integer", minimum: 0 },
        // The caller chooses a page that fits its window; the existing material and tool observation budgets bound a single reply.
        characters: { type: "integer", minimum: 1, maximum: budgets.untrustedChars },
      } }, effectKind: "read", timeoutMs: Number.MAX_SAFE_INTEGER,
    },
    run: async ({ args, origin, signal }) => {
      signal?.throwIfAborted();
      assertCurrent();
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
