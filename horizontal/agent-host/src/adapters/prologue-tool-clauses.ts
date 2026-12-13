import type { ModelRequestObserved } from "@prologue/sdk";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { TOOL_PROMPTS } from "../tool-prompts.js";
import { READ_ROLE_PROMPT } from "./prologue-role-materials.js";

const guides = new Map<string, OwnedPrompt>([
  [ROUND_TEXT_READER, TOOL_PROMPTS.readText],
  [READ_ROLE_PROMPT, TOOL_PROMPTS.readRole],
]);

/** Only SDK tool declarations. A mention in a user message, a material or a tool result is not a grant or a use. */
export function toolClauses(request: ModelRequestObserved): OwnedPrompt[] {
  if (request.protocol !== "anthropic-compatible" && request.protocol !== "openai-compatible") return [];
  const envelope = JSON.parse(new TextDecoder().decode(request.body)) as { tools?: Array<{
    name?: string; description?: string; function?: { name: string; description?: string };
  }> };
  const clauses: OwnedPrompt[] = [];
  for (const entry of envelope.tools ?? []) {
    const { name, description } = entry.function ?? entry;
    if (!name) continue;
    const guide = guides.get(name);
    if (guide && description === guide.body) clauses.push(guide);
  }
  return clauses;
}
