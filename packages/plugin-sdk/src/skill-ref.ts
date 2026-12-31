import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";

export { stripSkillFrontmatter } from "./skill-frontmatter.js";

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
