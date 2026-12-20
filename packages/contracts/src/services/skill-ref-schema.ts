import { ActionError } from "../platform/action-errors.js";
import { objectSchema as object } from "../platform/object-schema.js";
import type { SkillRef } from "./agent-definitions.js";

// Shared here so the work executor and skills actions can use the same contracts without a runtime import cycle.
const id = { type: "string", minLength: 1, maxLength: 200 } as const;

export const skillRefSchema = object({
  source: object({ kind: { const: "plugin" }, plugin_id: id }),
  skill_id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,199}$" },
});

export const skillSelectionSchema = object({
  ...skillRefSchema.properties, install_id: id,
});

/** A role's or Character's Skills (`skills`): each named once, by plugin and Skill id. */
export function parseSkillRefs(value: unknown): SkillRef[] {
  const valid = (ref: unknown): ref is SkillRef => {
    const x = ref as Partial<SkillRef> | null;
    return typeof x === "object" && x !== null && x.source?.kind === "plugin" && typeof x.source.plugin_id === "string"
      && Boolean(x.source.plugin_id) && x.source.plugin_id.length <= 200 && typeof x.skill_id === "string" && /^[a-z0-9][a-z0-9-]{0,199}$/.test(x.skill_id);
  };
  if (!Array.isArray(value) || !value.every(valid)) throw new ActionError("actions.reference_invalid", "Expected a list of plugin skill references with a plugin_id and skill_id", { text_key: "common.error.invalid" });
  const keys = value.map(ref => `${ref.source.plugin_id}\0${ref.skill_id}`);
  if (new Set(keys).size !== keys.length) throw new ActionError("actions.reference_invalid", "Duplicate skill reference", { text_key: "common.error.invalid" });
  return value.map(ref => ({ source: { kind: "plugin", plugin_id: ref.source.plugin_id }, skill_id: ref.skill_id }));
}
