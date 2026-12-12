import type { AgentFrozenSkill } from "@molis-ai/molis-work-contracts/services/agent-host";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export const autoCatalog = {
  material_id: "coding-auto-skills",
  prompt_id: "coding.auto-skill-catalog",
  title: { key: "coding.agent-prompt.coding-auto-skill-catalog.title" },
} as const;

export const knowledgeCatalogId = "knowledge-catalog";

/** Restore the current display language from the resource identity, including Host-split catalog parts. */
export function materialLabel(item: { material_id: string; title?: string }): string | undefined {
  if (item.material_id === autoCatalog.material_id) return t.text(autoCatalog.title.key);
  if (item.material_id.startsWith(autoCatalog.material_id + ".")) {
    return t.text(autoCatalog.title.key) + " · " + item.material_id.slice(autoCatalog.material_id.length + 1);
  }
  if (item.material_id === knowledgeCatalogId) return t.text("coding.material.knowledge-catalog");
  return item.title;
}

/** Another plugin can reuse a method ID. Resolve display words only for methods of this installation. */
export function methodLabel(skill: Pick<AgentFrozenSkill, "name" | "origin" | "ref">): string {
  return skill.origin === "own" ? tryUiText(`coding.skill.${skill.ref.skill_id}.name`) ?? skill.name : skill.name;
}

type DisplaySkill = Pick<AgentFrozenSkill, "name" | "ref">;

/** Project the current menu's words onto the Host's picks. Never infer a match from an ID alone or write them back to a run. */
export function catalogLabels(choices: readonly DisplaySkill[]) {
  const names = new Map(choices.map(item => [skillSelectionKey(item.ref), item.name]));
  return (pick: DisplaySkill) => names.get(skillSelectionKey(pick.ref)) ?? pick.name;
}
