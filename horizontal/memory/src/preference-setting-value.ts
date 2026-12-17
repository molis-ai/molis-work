import { MEMORY_CONSUMERS, MEMORY_FORMAL_KINDS, MEMORY_KINDS, MEMORY_LIFECYCLES,
  isCompleteMemoryPrefs, type MemoryPrefs } from "@molis-ai/molis-work-contracts/services/memory";
import type { JsonValue, JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import { memoryErrors } from "./errors.js";

const flag: JsonSchema = { type: "boolean" };
/** A scene name; which names are scenes is checked when the value is read (`isCompleteMemoryPrefs`), the platform naming no plugin. */
const sceneName: JsonSchema = { type: "string", minLength: 1, maxLength: 40 };
const options = (values: readonly string[]): JsonSchema => ({ type: "string", enum: [...values] });
const object = (properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema =>
  ({ type: "object", properties, required });

/** Settings values have a closed schema. Per-plugin rules use a list so installation ids remain values. */
export const preferenceSettingSchema = object({
  enabled: flag, task_recall: flag, form: flag, auto: flag, auto_merge: flag, learn_from_work: flag, learn_from_ui: flag,
  consumers: object(Object.fromEntries(MEMORY_CONSUMERS.map(key => [key, flag]))),
  plugins: { type: "array", items: object({ plugin_id: { type: "string", minLength: 1 }, allowed: flag,
    kinds: { type: "array", items: options(MEMORY_KINDS) } }) },
  class_restrictions: { type: "array", items: object({
    selector: object({ consumer: options(MEMORY_CONSUMERS), current_scene: sceneName, scene: sceneName,
      kind: options(MEMORY_FORMAL_KINDS), lifecycle: options(MEMORY_LIFECYCLES) }, ["consumer", "current_scene"]),
    read: options(["inherit", "explicit-only", "off"]), form: options(["inherit", "off"]),
  }) },
});

export function encodePreferenceSetting(prefs: MemoryPrefs): JsonValue {
  return { ...prefs, plugins: Object.keys(prefs.plugins).sort().map(plugin_id => ({ plugin_id, ...prefs.plugins[plugin_id]! })),
    class_restrictions: prefs.class_restrictions.map(rule => ({ ...rule, selector: { ...rule.selector } })) };
}

/** The common settings handler checks the schema. This checks unique ids and the Memory owner's rules. */
export function decodePreferenceSetting(value: JsonValue): MemoryPrefs {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray(value.plugins)) throw memoryErrors.invalid("Invalid memory preference value", { key: "workbench.memory.error.preferences-invalid" });
  const plugins = new Map<string, { allowed: JsonValue | undefined; kinds: JsonValue | undefined }>();
  for (const rule of value.plugins) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule) || typeof rule.plugin_id !== "string" || plugins.has(rule.plugin_id))
      throw memoryErrors.invalid("Invalid or duplicate plugin memory rule", { key: "workbench.memory.error.plugin-rule" });
    plugins.set(rule.plugin_id, { allowed: rule.allowed, kinds: rule.kinds });
  }
  const prefs = { ...value, plugins: Object.fromEntries(plugins) };
  if (!isCompleteMemoryPrefs(prefs)) throw memoryErrors.invalid("Invalid memory preference rule", { key: "workbench.memory.error.preferences-invalid" });
  return prefs;
}
