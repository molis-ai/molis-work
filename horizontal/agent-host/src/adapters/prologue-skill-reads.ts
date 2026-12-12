import { skillReadFacts } from "../round-skills.js";
import type { AgentRunSkillRead } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { GATEWAY_TOOLS } from "./prologue-action-gateway.js";
import { agentActionToolName, MOLIS_ACTION_TOOL_PREFIX } from "./prologue-action-tools.js";

const reads = [skillCatalogActions.readBodies, skillCatalogActions.readResource].map(({ capability_id }) => ({
  capability_id, suffix: agentActionToolName({ capability_id, provider_id: SKILLS_PROVIDER_ID }, "").slice(MOLIS_ACTION_TOOL_PREFIX.length),
}));

/** Only these registered calls can record reads. Other capabilities can return arbitrary look-alike JSON. */
export function skillReadCapability(name: string, input: Record<string, unknown> | undefined): string | undefined {
  if (name.startsWith(MOLIS_ACTION_TOOL_PREFIX)) return reads.find(read => name.endsWith(read.suffix))?.capability_id;
  if (name === GATEWAY_TOOLS.read && input?.provider_id === SKILLS_PROVIDER_ID) return reads.find(read => read.capability_id === input.capability_id)?.capability_id;
  return undefined;
}

/** Only the result id is exposed to the model. Saved facts count only if the SDK reports success for the matching tool call. */
export type SkillReadPages = Record<string, { call_id: string; reads: AgentRunSkillRead[] }>;

export function rememberSkillReads(held: AgentRunSkillRead[], capability: string, callId: string, text: string, pages?: SkillReadPages): void {
  let result: { source?: unknown; id?: unknown } | null;
  try { result = JSON.parse(text); } catch { return; }
  const page = result?.source === "untrusted-action-result" && typeof result.id === "string" ? pages?.[result.id] : undefined;
  const facts = page?.call_id === callId ? page.reads : skillReadFacts(capability, result);
  for (const fact of facts) {
    if (!fact?.ref?.source || typeof fact.name !== "string") continue;
    if (!held.some(entry => skillSelectionKey(entry.ref) === skillSelectionKey(fact.ref))) held.push({ ref: fact.ref, name: fact.name });
  }
}
