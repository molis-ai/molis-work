import { markDispatchRefusal } from "../inference.js";
import type { SelectPrompt } from "../model-dispatch.js";
import type { ModelRequestObserved } from "@prologue/sdk";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { TOOL_PROMPTS, WAIT_FILE, WAIT_QUERY } from "../tool-prompts.js";
import { STEP_PROGRESS_TOOL } from "../execution-plan.js";
import { SYMBOL_TOOL_PREFIX } from "../code-intelligence/symbol-tools.js";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ACTION_QUERY_CHECKER, FILE_PRESENT_CHECKER } from "./prologue-checkers.js";
import { READ_ROLE_PROMPT } from "./prologue-role-materials.js";
import { ACTION_EFFECTS, FIXED_SUGGEST, GATEWAY_GUIDES, GATEWAY_TOOLS, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";

/** Fixed tools have an immutable name. Discovered capabilities share a tool and instead have
 * an exact branch declaration. Both tables are local to the offering SDK session. */
export type ActionLabels = ReadonlyMap<string, OwnedPrompt>;
const capabilities = new Set<string>([GATEWAY_TOOLS.read, GATEWAY_TOOLS.change, GATEWAY_TOOLS.direct, GATEWAY_TOOLS.suggest]);
type Guide = Readonly<Record<string, OwnedPrompt>> & { readonly description: OwnedPrompt };
const guides = new Map<string, Guide>([
  ...Object.entries(GATEWAY_GUIDES),
  [STEP_PROGRESS_TOOL, { description: TOOL_PROMPTS.progress, step_id: TOOL_PROMPTS.progressStep, basis: TOOL_PROMPTS.progressBasis }],
  [SUBMIT_RESULT_TOOL, { description: TOOL_PROMPTS.submitResult }],
  [ROUND_TEXT_READER, { description: TOOL_PROMPTS.readText }],
  [READ_ROLE_PROMPT, { description: TOOL_PROMPTS.readRole }],
]);

// The SDK owns board-wait itself. The Host contributes only these two parameter schemas.
const checks = new Map<string, Guide>([
  [`${ACTION_QUERY_CHECKER.id}@${ACTION_QUERY_CHECKER.version}`, WAIT_QUERY],
  [`${FILE_PRESENT_CHECKER.id}@${FILE_PRESENT_CHECKER.version}`, WAIT_FILE],
]);
// Provider-facing function names cannot contain the pack's dot. The SDK preserves the
// scoped suffix and maps it back on invocation. Never count a roster entry without the suffix text.
const symbolWirePrefix = SYMBOL_TOOL_PREFIX.replaceAll(".", "_");
const guideFor = (name: string) => name.startsWith(SUGGEST_TOOL_PREFIX) ? FIXED_SUGGEST : guides.get(name);

/** This is the authorized roster before the SDK decides which schemas to defer. */
export function prepareToolClauses(names: readonly string[], select: SelectPrompt | undefined, fixed?: ActionLabels) {
  if (!select) return;
  try {
    if (names.some(name => capabilities.has(name))) {
      for (const part of Object.values(ACTION_EFFECTS)) select(part, undefined, "tool");
    }
    for (const name of names) {
      if (name === "board-wait") {
        for (const check of checks.values()) for (const part of Object.values(check)) select(part, undefined, "tool");
      }
      if (name.startsWith(SYMBOL_TOOL_PREFIX)) select(TOOL_PROMPTS.symbolPage, undefined, "tool");
      const effect = fixed?.get(name);
      if (effect) select(effect, undefined, "tool");
      const guide = guideFor(name);
      if (guide) for (const part of Object.values(guide)) select(part, undefined, "tool");
    }
  } catch (error) {
    // A failure of this Host registration check precedes SDK acceptance of this run.
    throw error instanceof Error ? markDispatchRefusal(error) : error;
  }
}

type Schema = { title?: string; description?: string; properties?: Record<string, Schema>; anyOf?: Schema[]; items?: Schema };
type Declaration = { name?: string; description?: string; input_schema?: Schema; parameters?: Schema };

/** Only SDK tool declarations. A mention in a user message, a material or a tool result is not a grant or a use. */
export function toolClauses(request: ModelRequestObserved, effects?: ActionLabels): OwnedPrompt[] {
  if (request.protocol !== "anthropic-compatible" && request.protocol !== "openai-compatible") return [];
  const envelope = JSON.parse(new TextDecoder().decode(request.body)) as { tools?: (Declaration & { function?: Declaration })[] };
  const clauses: OwnedPrompt[] = [];
  for (const entry of envelope.tools ?? []) {
    const { name, description, input_schema, parameters } = entry.function ?? entry;
    if (!name || !description) continue;
    if (name === "find-tools") {
      // The SDK exposes deferred names only in its bounded roster. Check exact protocol keys for
      // attribution, never infer intent or permission from the descriptions or from message text.
      for (const row of description.split("\n")) {
        const end = row.indexOf(": ");
        if (!row.startsWith("- ") || end <= 2) continue;
        const key = row.slice(2, end);
        const part = guideFor(key)?.description ?? effects?.get(key);
        if (part) clauses.push(part);
      }
      continue;
    }
    if (name.startsWith(symbolWirePrefix) && description.endsWith(TOOL_PROMPTS.symbolPage.body)) clauses.push(TOOL_PROMPTS.symbolPage);
    if (name === "board-wait") {
      const params = (input_schema ?? parameters)?.properties?.on?.items?.properties?.params;
      for (const branch of params?.anyOf ?? []) {
        const check = branch.title && checks.get(branch.title);
        if (!check) continue;
        for (const [key, part] of Object.entries(check)) {
          const field = key === "description" ? branch : branch.properties?.[key] ?? branch.properties?.status?.properties?.[key];
          // The SDK prefixes the root description with this checker's protocol key.
          const text = field?.description;
          if (key === "description" ? text?.endsWith(part.body) : text === part.body) clauses.push(part);
        }
      }
    }
    const effect = effects?.get(name);
    if (effect) clauses.push(effect);
    if (effects?.size && capabilities.has(name)) {
      const branches = (input_schema ?? parameters)?.properties?.input?.anyOf;
      for (const branch of branches ?? []) {
        const label = branch.description && effects.get(branch.description);
        if (label) clauses.push(label);
      }
    }
    const guide = guideFor(name);
    if (guide && description === guide.description.body) clauses.push(...Object.values(guide));
  }
  return clauses;
}
