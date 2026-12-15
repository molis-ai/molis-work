import { skillReadFacts } from "../round-skills.js";
import type { AgentRunSkillRead } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { GATEWAY_TOOLS } from "../gateway-prompts.js";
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

/** The catalog handles a read names, in its order (a body read's `refs`, a resource read's `ref`); a full selection has none. */
export function skillReadHandles(name: string, input: Record<string, unknown> | undefined): readonly (string | undefined)[] {
  const args = (name === GATEWAY_TOOLS.read ? input?.input : input) as { refs?: unknown; ref?: unknown } | undefined;
  const asked = Array.isArray(args?.refs) ? args.refs : args?.ref === undefined ? [] : [args.ref];
  return asked.map(value => typeof value === "string" ? value : undefined);
}

/** Only the result id is exposed to the model. Saved facts count only if the SDK reports success for the matching tool call. */
export type SkillReadPages = Record<string, { call_id: string; reads: (Pick<AgentRunSkillRead, "ref" | "name"> | null)[] }>;

/** A read's answers follow its request order, so the n-th answer was asked by the n-th handle. */
export function rememberSkillReads(held: AgentRunSkillRead[], capability: string, callId: string, text: string,
  handles: readonly (string | undefined)[], pages?: SkillReadPages): void {
  let result: { source?: unknown; id?: unknown } | null;
  try { result = JSON.parse(text); } catch { return; }
  const page = result?.source === "untrusted-action-result" && typeof result.id === "string" ? pages?.[result.id] : undefined;
  const facts = page?.call_id === callId ? page.reads : skillReadFacts(capability, result);
  facts.forEach((fact, at) => {
    if (!fact?.ref?.source || typeof fact.name !== "string") return;
    if (held.some(entry => skillSelectionKey(entry.ref) === skillSelectionKey(fact.ref))) return;
    const handle = handles[at];
    held.push({ ref: fact.ref, name: fact.name, call_id: callId, ...(handle ? { handle } : {}) });
  });
}
