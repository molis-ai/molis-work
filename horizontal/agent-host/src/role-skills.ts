import { readFileSync } from "node:fs";
import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SkillRef } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { skillChoiceRow } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import type { PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";

/** How a round reads the Skills its role works with (`AgentRoleDeclaration.skills`): one English text the Agent Host owns. */
export const ROLE_SKILLS_PROMPT = internalPrompt("system:agent-host", "role-skills",
  readFileSync(new URL("../prompts/role-skills.md", import.meta.url), "utf8").trimEnd());

const ROLE_SKILLS_MATERIAL = "role-skills";

/** The Skills a round's role works with: its declared role's, then its Character's, each once. */
export function assembledSkills(...lists: ReadonlyArray<readonly SkillRef[] | undefined>): SkillRef[] {
  const seen = new Set<string>();
  return lists.flatMap(list => list ?? []).filter(ref => {
    const key = `${ref.source.plugin_id}\0${ref.skill_id}`;
    return !seen.has(key) && Boolean(seen.add(key));
  }).map(ref => structuredClone(ref));
}

/**
 * The list a round reads its role's Skills from, the instruction first, and the catalog actions it reads them with. Rows say what each
 * Skill is for and how to name it, never its body (`skillChoiceRow`, the same row every Skill list uses).
 */
export function roleSkillsMaterial(entries: readonly SkillCatalogEntry[], instruction: { readonly body: string; readonly use: PromptUse },
  tag: (materialId: string, start: number, end: number, use: PromptUse) => void): { material: AgentTextMaterial; actions: ExactActionReference[] } {
  const material = planTextMaterial({ material_id: ROLE_SKILLS_MATERIAL, title: "Role skills",
    text: `${instruction.body}\n\n${JSON.stringify(entries.map(skillChoiceRow))}` });
  tag(material.material_id, 0, instruction.body.length, instruction.use);
  const read = (capability_id: string) => ({ capability_id, provider_id: SKILLS_PROVIDER_ID });
  return { material, actions: [read(skillCatalogActions.readBodies.capability_id),
    ...(entries.some(entry => entry.resources.length) ? [read(skillCatalogActions.readResource.capability_id)] : [])] };
}
