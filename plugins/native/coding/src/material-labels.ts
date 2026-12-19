import { STOPPED_ROUND_MATERIAL_PREFIX, type AgentFrozenSkill } from "@molis-ai/molis-work-contracts/services/agent-host";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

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
  if (item.material_id.startsWith("coding-earlier-words-")) return t.text("coding.material.earlier-words");
  if (item.material_id.startsWith("reask-")) return t.text("common.question.reask-draft");
  if (item.material_id.startsWith(STOPPED_ROUND_MATERIAL_PREFIX)) return t.text("common.material.stopped-round");
  if (item.material_id === knowledgeCatalogId) return t.text("coding.material.knowledge-catalog");
  return item.title;
}

type Labelled = { material_id: string; title?: string; subject?: { readonly kind: string; readonly id: string } };

/**
 * The labels of one round's materials together (CUI-11): a label another of them shares gains the end of its folder path, as far as tells
 * them apart; where no path can, its place among those of the same name. Undefined where `materialLabel` has none.
 */
export function materialLabels(items: readonly Labelled[]): (string | undefined)[] {
  const labels = items.map(materialLabel);
  const paths = items.map(item => item.subject?.kind === WORKSPACE_FILE_SUBJECT_KIND ? item.subject.id.slice(item.subject.id.indexOf(":") + 1).split("/") : null);
  return labels.map((label, index) => {
    const peers = label === undefined ? [] : labels.flatMap((other, at) => other === label ? [at] : []);
    if (peers.length < 2) return label;
    const path = paths[index];
    if (path && peers.every(at => paths[at])) for (let depth = 2; depth <= path.length; depth++) {
      const end = path.slice(-depth).join("/");
      if (peers.every(at => at === index || paths[at]!.slice(-depth).join("/") !== end)) return end;
    }
    return t.text("coding.material.nth", { name: label!, n: peers.indexOf(index) + 1 });
  });
}

export const BUILTIN_METHOD_WORDS: Readonly<Record<string, { name: string; description: string }>> = {
  "coding-review-change": { name: "coding.skill.coding-review-change.name", description: "coding.skill.coding-review-change.description" },
  "coding-diagnose-fix": { name: "coding.skill.coding-diagnose-fix.name", description: "coding.skill.coding-diagnose-fix.description" },
  "coding-implement-change": { name: "coding.skill.coding-implement-change.name", description: "coding.skill.coding-implement-change.description" },
  "coding-git-delivery": { name: "coding.skill.coding-git-delivery.name", description: "coding.skill.coding-git-delivery.description" },
};

export function ownMethodText(id: string, field: "name" | "description", original: string): string {
  const words = BUILTIN_METHOD_WORDS[id];
  return words ? tryUiText(words[field]) ?? original : original;
}

/** Another plugin can reuse a method ID. Resolve display words only for methods of this installation. */
export function methodLabel(skill: Pick<AgentFrozenSkill, "name" | "origin" | "ref">): string {
  return skill.origin === "own" ? ownMethodText(skill.ref.skill_id, "name", skill.name) : skill.name;
}

type DisplaySkill = Pick<AgentFrozenSkill, "name" | "ref">;

/** Project the current menu's words onto the Host's picks. Never infer a match from an ID alone or write them back to a run. */
export function catalogLabels(choices: readonly DisplaySkill[]) {
  const names = new Map(choices.map(item => [skillSelectionKey(item.ref), item.name]));
  return (pick: DisplaySkill) => names.get(skillSelectionKey(pick.ref)) ?? pick.name;
}
