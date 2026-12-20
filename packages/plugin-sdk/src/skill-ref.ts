import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry, SkillReadRefusal } from "@molis-ai/molis-work-contracts/services/skills";

/** The definitions catalog and observation records identify a Skill by its owner and skill ID. */
export const skillRefKey = (ref: SkillRef): string => `${ref.source.plugin_id}/${ref.skill_id}`;

/**
 * One key per exact Skill reference: every field of a `SkillSelection`, so two installations' Skills with the same `skill_id` never meet.
 * The Agent Host freezing a round and a plugin listing or de-duplicating its choices compare references with this one key. A leaf with
 * only a type import, so a page bundle can take it: `@molis-ai/molis-work-plugin-sdk/skill-ref`.
 */
export const skillSelectionKey = (ref: SkillSelection): string => JSON.stringify([ref.source.plugin_id, ref.skill_id, ref.install_id]);

/**
 * What a round's list of Skills it may pick by itself says of one Skill (specs/prologue-strategies/skill.md SKL-02): the exact reference
 * to read it by, and the words to judge it against the task — what it does, when to use it and when not to. The Assistant's round and a
 * plugin's round build their lists from this one row, so the model weighs the same facts wherever it runs. Never the body.
 */
export const skillChoiceRow = (entry: Pick<SkillCatalogEntry, "ref" | "name" | "description" | "resources" | "when_to_use" | "when_not_to_use">) => ({
  ref: entry.ref, name: entry.name, description: entry.description,
  ...(entry.resources.length ? { resources: entry.resources.map(item => item.path) } : {}),
  ...(entry.when_to_use ? { when_to_use: entry.when_to_use } : {}), ...(entry.when_not_to_use ? { when_not_to_use: entry.when_not_to_use } : {}) });

import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

const skillText = (key: string, fallback: string, values?: Parameters<UiTextTool["text"]>[1]): string => {
  const tool = Reflect.get(globalThis, "t") as Partial<UiTextTool> | undefined;
  return typeof tool?.text === "function" ? tool.text(key, values) ?? fallback : fallback;
};

/** Why a Skill the person named cannot be read now, each in localized words via full dictionary keys (no internal reason code). */
function namedSkillRefusedReason(reason: SkillReadRefusal): string {
  switch (reason) {
    case "plugin_disabled": return skillText("common.skill-refused.plugin-disabled", "its plugin is disabled; enable it in Settings and try again");
    case "resource_invalid": return skillText("common.skill-refused.resource-invalid", "its instructions or files are missing; reinstall it");
    case "requires_unmet": return skillText("common.skill-refused.requires-unmet", "a capability it needs is currently unavailable");
    case "connection_missing": return skillText("common.skill-refused.connection-missing", "a service it needs is not connected yet; connect it first");
    case "native_only": return skillText("common.skill-refused.native-only", "it can only run in the desktop app");
    case "not_applicable": return skillText("common.skill-refused.not-applicable", "it does not apply here");
    case "not_current": return skillText("common.skill-refused.not-current", "it was updated or removed; choose it again");
    case "off": return skillText("common.skill-refused.off", "it is turned off; turn it on under Skills in Settings");
    case "not_named": return skillText("common.skill-refused.not-named", "it was not selected for this round");
    case "over_limit": return skillText("common.skill-refused.over-limit", "automatically chosen skills already filled this round's skill allowance");
  }
}

/**
 * What a round says when Skills the person named cannot be read (SKL-16, the basic layer): the round did not start, nothing was swapped
 * in for them, each one with its own localized reason, and the three things the person can do. One sentence for the Assistant and for a
 * plugin's round, so a refusal reads the same wherever it happens. Internal enum codes stay out of person-facing text.
 */
export const namedSkillsRefused = (refused: ReadonlyArray<{ name: string; reason: SkillReadRefusal; detail?: string }>): string => {
  const separator = skillText("common.skill-refused.separator", "; ");
  const items = refused.map(one => {
    const why = namedSkillRefusedReason(one.reason);
    return one.detail
      ? skillText("common.skill-refused.item-detail", `Skill "${one.name}" can't be used right now: ${why} (${one.detail})`, { name: one.name, reason: why, detail: one.detail })
      : skillText("common.skill-refused.item", `Skill "${one.name}" can't be used right now: ${why}`, { name: one.name, reason: why });
  }).join(separator);
  return skillText(
    "common.skill-refused.summary",
    `This round didn't start, and no other skill was substituted. ${items}. Fix the issue and send again, choose another skill, or remove the skill and send directly.`,
    { items },
  );
};
