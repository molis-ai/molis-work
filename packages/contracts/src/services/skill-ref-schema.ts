import { objectSchema as object } from "../platform/object-schema.js";

// Shared here so the work executor and skills actions can use the same contracts without a runtime import cycle.
const id = { type: "string", minLength: 1, maxLength: 200 } as const;

/** `SKILL_BODY_READ_MAX_REFS` (`services/skills`, where its reason is written): also the most a round may select. */
export const SKILL_REFS_MAX = 20;

export const skillRefSchema = object({
  source: object({ kind: { const: "plugin" }, plugin_id: id }),
  skill_id: id,
});

export const skillSelectionSchema = object({
  ...skillRefSchema.properties, version: { type: "integer", minimum: 1 }, install_id: id, installation_generation: id,
});
