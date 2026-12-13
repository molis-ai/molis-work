import { markDispatchRefusal } from "../inference.js";
import type { SelectPrompt } from "../model-dispatch.js";
import type { ModelRequestObserved } from "@prologue/sdk";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { TOOL_PROMPTS } from "../tool-prompts.js";
import { READ_ROLE_PROMPT } from "./prologue-role-materials.js";
import { FIXED_SUGGEST, GATEWAY_GUIDES, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";

type Guide = Readonly<Record<string, OwnedPrompt>> & { readonly description: OwnedPrompt };
const guides = new Map<string, Guide>([
  ...Object.entries(GATEWAY_GUIDES),
  [ROUND_TEXT_READER, { description: TOOL_PROMPTS.readText }],
  [READ_ROLE_PROMPT, { description: TOOL_PROMPTS.readRole }],
]);

const guideFor = (name: string) => name.startsWith(SUGGEST_TOOL_PREFIX) ? FIXED_SUGGEST : guides.get(name);

/** This is the authorized roster before the SDK decides which schemas to defer. */
export function prepareToolClauses(names: readonly string[], select: SelectPrompt | undefined) {
  if (!select) return;
  try {
    for (const name of names) {
      const guide = guideFor(name);
      if (guide) for (const part of Object.values(guide)) select(part, undefined, "tool");
    }
  } catch (error) {
    // A failure of this Host registration check precedes SDK acceptance of this run.
    throw error instanceof Error ? markDispatchRefusal(error) : error;
  }
}

/** Only SDK tool declarations. A mention in a user message, a material or a tool result is not a grant or a use. */
export function toolClauses(request: ModelRequestObserved): OwnedPrompt[] {
  if (request.protocol !== "anthropic-compatible" && request.protocol !== "openai-compatible") return [];
  const envelope = JSON.parse(new TextDecoder().decode(request.body)) as { tools?: Array<{
    name?: string; description?: string; function?: { name: string; description?: string };
  }> };
  const clauses: OwnedPrompt[] = [];
  for (const entry of envelope.tools ?? []) {
    const { name, description } = entry.function ?? entry;
    if (!name || !description) continue;
    if (name === "find-tools") {
      // The SDK exposes deferred names only in its bounded roster. Check exact protocol keys for
      // attribution, never infer intent or permission from the descriptions or from message text.
      for (const [key, guide] of guides) {
        if (description.includes(`\n- ${key}: `)) clauses.push(guide.description);
      }
      if (description.includes(`\n- ${SUGGEST_TOOL_PREFIX}`)) clauses.push(FIXED_SUGGEST.description);
      continue;
    }
    const guide = guideFor(name);
    if (guide && description === guide.description.body) clauses.push(...Object.values(guide));
  }
  return clauses;
}
