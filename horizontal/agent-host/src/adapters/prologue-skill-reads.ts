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

/** Large results carry the same identities on their first receipt. Further pages are not new catalog reads. */
export function rememberSkillReads(held: AgentRunSkillRead[], capability: string, text: string): void {
  let result: { source?: unknown; skill_reads?: AgentRunSkillRead[] } | null;
  try { result = JSON.parse(text); } catch { return; }
  const facts = result?.source === "untrusted-action-result" && Array.isArray(result.skill_reads)
    ? result.skill_reads : skillReadFacts(capability, result);
  for (const fact of facts) {
    if (!fact?.ref?.source || typeof fact.name !== "string") continue;
    if (!held.some(entry => skillSelectionKey(entry.ref) === skillSelectionKey(fact.ref))) held.push({ ref: fact.ref, name: fact.name });
  }
}
