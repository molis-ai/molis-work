import { objectSchema as object } from "../platform/object-schema.js";

// Shared here so the work executor and skills actions can use the same contracts without a runtime import cycle.
const id = { type: "string", minLength: 1, maxLength: 200 } as const;

export const skillRefSchema = object({
  source: object({ kind: { const: "plugin" }, plugin_id: id }),
  skill_id: id,
});

export const skillSelectionSchema = object({
  ...skillRefSchema.properties, install_id: id,
});
