import { actionErrorFromAvailability, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonSchema, JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingLayer, SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import {
  MEMORY_CONFIGURE_PERMISSION, MEMORY_CONSUMERS, MEMORY_FORMAL_KINDS, MEMORY_KINDS, MEMORY_LIFECYCLES,
  MEMORY_PROVIDER_ID, isCompleteMemoryPrefs, isMemoryClassRestrictions, memoryPreferenceMarkerPrefix,
  type MemoryCandidate, type MemoryConsumer, type MemoryKind, type MemoryLedgerPort, type MemoryPrefs,
  type MemoryPrefsChange, type MemoryPrefsView, type MemoryPreset, type MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import {
  bindSettingsHandlers, defineSettingsActions, type SettingSnapshot, type SettingsOwner, type SettingsOwnerScope,
  type SettingsRequestIdentity, type SettingsWriteReceipt,
} from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { memoryErrors, personOnly, placeOf, projectOf, type MemoryCaller } from "./support.js";

export { isCompleteMemoryPrefs as isCompletePrefs } from "@molis-ai/molis-work-contracts/services/memory";

/**
 * The assisted base switches; Home creation explicitly persists reviewed instead. Completing a stored override
 * never chooses whether a Home is new. External AI clients cannot read personal memories by default.
 */
export function defaultPrefs(scope: MemoryScope, preset: "reviewed" | "assisted" = "assisted"): MemoryPrefs {
  return {
    enabled: true, task_recall: true, form: true, auto: preset === "assisted", learn_from_work: true, learn_from_ui: true,
    // R8 product preset (F1/Q4): preserve automatic duplicate merging until the person chooses review.
    auto_merge: true,
    consumers: { assistant: true, agent: true, ui: true, plugin: true, mcp: scope === "project" },
    plugins: {}, class_restrictions: [],
  };
}

/** Kinds a plugin reads when the person set nothing for it: how they like things done, not personal background facts. */
export const PLUGIN_DEFAULT_KINDS: readonly MemoryKind[] = ["preference", "convention"];
/**
 * In a project, a plugin also reads the facts the person approved for that project (a port, a branch name): the same for every
 * plugin, never personal facts (user 2026-11-12, BL-1073). Any other scope, or none given, keeps the personal default.
 */
export const PLUGIN_PROJECT_DEFAULT_KINDS: readonly MemoryKind[] = ["preference", "convention", "fact"];
export const pluginDefaultKinds = (scope?: MemoryScope): readonly MemoryKind[] =>
  scope === "project" ? PLUGIN_PROJECT_DEFAULT_KINDS : PLUGIN_DEFAULT_KINDS;

/** The ledger key of one scope's switches. A project without its own uses the project default. */
export const PERSONAL_PREFS_KEY = "personal";
export const PROJECT_DEFAULT_PREFS_KEY = "project-default";
export const projectPrefsKey = (projectId: string) => `project:${projectId}`;

/** Merge current preference layers; startup owns validation of stored profile completeness. */
export function completePrefs(scope: MemoryScope, ...layers: Array<MemoryPrefsChange | null | undefined>): MemoryPrefs {
  const out = defaultPrefs(scope);
  for (const layer of layers) {
    if (!layer) continue;
    if (Object.hasOwn(layer, "class_restrictions")) {
      if (!isMemoryClassRestrictions(layer.class_restrictions)) throw memoryErrors.invalid("Invalid or duplicate memory class restriction", { key: "workbench.memory.error.class-rule" });
      out.class_restrictions = structuredClone(layer.class_restrictions);
    }
    for (const key of ["enabled", "task_recall", "form", "auto", "auto_merge", "learn_from_work", "learn_from_ui"] as const)
      if (typeof layer[key] === "boolean") out[key] = layer[key]!;
    if (layer.consumers && typeof layer.consumers === "object") for (const consumer of MEMORY_CONSUMERS)
      if (typeof layer.consumers[consumer] === "boolean") out.consumers[consumer] = layer.consumers[consumer];
    if (layer.plugins && typeof layer.plugins === "object") for (const [pluginId, rule] of Object.entries(layer.plugins)) {
      if (!rule || typeof rule.allowed !== "boolean") continue;
      const kinds = Array.isArray(rule.kinds) ? rule.kinds.filter((kind): kind is MemoryKind => MEMORY_KINDS.includes(kind)) : [...pluginDefaultKinds(scope)];
      out.plugins[pluginId] = { allowed: rule.allowed, kinds: [...new Set(kinds)] };
    }
  }
  return out;
}

/** Whether a consumer may read a scope's memories, and the kinds a plugin may read (`scope` picks the plugin default). */
export function consumerAccess(prefs: MemoryPrefs, consumer: MemoryConsumer, pluginId?: string | null, readMode: "explicit" | "task" = "task",
  scope?: MemoryScope): { allowed: boolean; kinds: readonly MemoryKind[] | null } {
  if (!prefs.enabled || (readMode === "task" && !prefs.task_recall) || !prefs.consumers[consumer]) return { allowed: false, kinds: null };
  if (consumer !== "plugin") return { allowed: true, kinds: null };
  const rule = pluginId ? prefs.plugins[pluginId] : undefined;
  if (rule) return { allowed: rule.allowed && rule.kinds.length > 0, kinds: rule.kinds };
  return { allowed: true, kinds: pluginDefaultKinds(scope) };
}

/**
 * Whether anything new may be formed in a scope: 允许记住 is set on the personal page and holds everywhere, so the scope's own switch
 * only narrows it. Memory switched off personally, or 允许记住 off there, stops candidates, suggestions and automatic keeps in every project too.
 */
export const formationAllowed = (personal: MemoryPrefs, own: MemoryPrefs): boolean =>
  personal.enabled && personal.form && own.form;

export const CONSUMER_LABELS: Record<MemoryConsumer, string> = {
  assistant: "Assistant", agent: "AI task execution", ui: "Interface suggestions", plugin: "Plugin", mcp: "External AI client",
};

const CONSUMER_LABEL_KEYS: Record<MemoryConsumer, string> = {
  assistant: "workbench.memory.consumer.assistant",
  agent: "workbench.memory.consumer.agent",
  ui: "workbench.memory.consumer.ui",
  plugin: "workbench.memory.consumer.plugin",
  mcp: "workbench.memory.consumer.mcp",
};

export const consumerLabel = (consumer: MemoryConsumer): string =>
  tryUiText(CONSUMER_LABEL_KEYS[consumer]) ?? CONSUMER_LABELS[consumer];

/** A person's chosen recipe changes only its four controls, preserving finer permissions and learning choices. */
function presetPrefs(current: MemoryPrefs, preset: MemoryPreset): MemoryPrefs {
  if (preset === "off") return { ...current, enabled: false };
  return { ...current, enabled: true, task_recall: preset !== "manual", form: preset !== "manual", auto: preset === "assisted" };
}

/* ---- Preference layers ---- */

interface PreferenceLayer { revision: number; explicit: boolean }

function preferenceLayer(ledger: MemoryLedgerPort, actor: string, profile: string, exists?: boolean): PreferenceLayer {
  const marker = ledger.marker(actor, memoryPreferenceMarkerPrefix(profile) + "layer");
  if (!marker) return { revision: 0, explicit: exists ?? (ledger.prefs(actor, profile) !== null) };
  const layer = marker.body as PreferenceLayer | null;
  if (!layer || !Number.isSafeInteger(layer.revision) || layer.revision < 1 || typeof layer.explicit !== "boolean")
    throw memoryErrors.unavailable("Cannot read the memory preference revision", { key: "common.error.unavailable" });
  return layer;
}

/** Keep the owner's normal preference rows and their revision in one commit, including a return to inheritance. */
export function savePreferenceLayer(ledger: MemoryLedgerPort, actor: string, profile: string, prefs: MemoryPrefs | null, explicit: boolean, projectId?: string): void {
  ledger.transaction(() => {
    const revision = preferenceLayer(ledger, actor, profile).revision + 1;
    if (prefs) ledger.savePrefs(actor, profile, prefs);
    else if (projectId && profile === projectPrefsKey(projectId)) ledger.deleteProjectPrefs(actor, projectId);
    else throw memoryErrors.invalid("Only project memory overrides can be removed", { key: "workbench.memory.error.project-override" });
    ledger.setMarker(actor, memoryPreferenceMarkerPrefix(profile) + "layer", { revision, explicit }, new Date().toISOString());
  });
}

/* ---- Settings value encoding & handlers ---- */

const flag: JsonSchema = { type: "boolean" };
/** A scene name; which names are scenes is checked when the value is read (`isCompleteMemoryPrefs`), the platform naming no plugin. */
const sceneName: JsonSchema = { type: "string", minLength: 1, maxLength: 40 };
const options = (values: readonly string[]): JsonSchema => ({ type: "string", enum: [...values] });
const object = (properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema =>
  ({ type: "object", properties, required });

/** Settings values have a closed schema. Per-plugin rules use a list so installation ids remain values. */
const preferenceSettingSchema = object({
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

function encodePreferenceSetting(prefs: MemoryPrefs): JsonValue {
  return { ...prefs, plugins: Object.keys(prefs.plugins).sort().map(plugin_id => ({ plugin_id, ...prefs.plugins[plugin_id]! })),
    class_restrictions: prefs.class_restrictions.map(rule => ({ ...rule, selector: { ...rule.selector } })) };
}

/** The common settings handler checks the schema. This checks unique ids and the Memory owner's rules. */
export function decodePreferenceSetting(value: JsonValue): MemoryPrefs {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray(value.plugins))
    throw memoryErrors.invalid("Invalid memory preference value", { key: "workbench.memory.error.preferences-invalid" });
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

export const MEMORY_SETTING_KEYS = { personal: "memory.personal_preferences", project: "memory.project_preferences" } as const;
const actions = defineSettingsActions({
  scope: "home",
  read: { capability_id: "memory.preferences.read",
    title: "Read memory preferences", description: "Let the person view current memory preferences and the choice made at each level.", permissions: [MEMORY_CONFIGURE_PERMISSION] },
  write: { capability_id: "memory.preferences.write", effect: "local_write",
    title: "Update memory preferences", description: "Apply or restore reviewed memory preferences as the local person.", permissions: [MEMORY_CONFIGURE_PERMISSION] },
});
const declaration: SettingsDeclaration = {
  entries: [
    { key: MEMORY_SETTING_KEYS.personal, title: { key: "workbench.scene.memory-personal" },
      layers: ["personal"], schema: preferenceSettingSchema, consequence: ["reach"] },
    { key: MEMORY_SETTING_KEYS.project, title: { key: "workbench.scene.memory-project" },
      layers: ["personal", "project"], schema: preferenceSettingSchema, consequence: ["reach"] },
  ],
  read: { capability_id: actions.read.capability_id },
  write: { capability_id: actions.write.capability_id },
};
export const memorySettingActions = actions;
export const memorySettingOwner = { provider_id: MEMORY_PROVIDER_ID, settings_entries: declaration };

function profileKey(key: string, layer: SettingLayer, project: string | null): string {
  if (key === MEMORY_SETTING_KEYS.personal && layer === "personal") return PERSONAL_PREFS_KEY;
  if (key === MEMORY_SETTING_KEYS.project) {
    if (layer === "personal") return PROJECT_DEFAULT_PREFS_KEY;
    if (layer === "project" && project) return projectPrefsKey(project);
  }
  throw memoryErrors.setting_invalid("Memory preference is not available at this layer", { key: "workbench.memory.error.preference-scope" });
}

function settingSnapshot(ledger: MemoryLedgerPort, scope: SettingsOwnerScope, key: string): SettingSnapshot {
  const target = key === MEMORY_SETTING_KEYS.personal ? "personal" : "project";
  const baseKey = profileKey(key, "personal", null), base = ledger.prefs(scope.actor_id, baseKey);
  const baseLayer = preferenceLayer(ledger, scope.actor_id, baseKey, base !== null);
  const ownKey = target === "project" && scope.project_id ? projectPrefsKey(scope.project_id) : null;
  const own = ownKey ? ledger.prefs(scope.actor_id, ownKey) : null;
  const ownLayer = ownKey ? preferenceLayer(ledger, scope.actor_id, ownKey, own !== null) : null;
  const revision = JSON.stringify(["reviewed-1", baseLayer.revision, ownLayer?.revision ?? 0]);
  if (!isCompleteMemoryPrefs(base) || own !== null && !isCompleteMemoryPrefs(own) || ownLayer && ownLayer.explicit !== (own !== null))
    return { key, revision, state: "unavailable", reason: "Stored memory preferences are incomplete" };
  return { key, state: "ok", revision, layer_revisions: { personal: String(baseLayer.revision), ...(ownLayer && { project: String(ownLayer.revision) }) }, layers: {
    provider_default: encodePreferenceSetting(defaultPrefs(target, "reviewed")),
    ...(baseLayer.explicit && { personal: encodePreferenceSetting(base) }),
    ...(own && { project: encodePreferenceSetting(own) }),
  }, effective_value: encodePreferenceSetting(completePrefs(target, base, own)) };
}

export function memorySettingHandlers(ledger: MemoryLedgerPort, assertActive: () => void) {
  const owner: SettingsOwner = {
    owner_id: MEMORY_PROVIDER_ID, errors: memoryErrors,
    read: (scope, keys) => ledger.transaction(() => { assertActive(); return keys.map(key => settingSnapshot(ledger, scope, key)); }),
    transaction: (scope, run) => ledger.transaction(() => {
      assertActive();
      const receiptKey = ({ key, layer, request_id }: SettingsRequestIdentity) => {
        const profile = layer === "personal"
          ? profileKey(key, layer, null)
          : scope.project_id ? projectPrefsKey(scope.project_id) : profileKey(key, layer, null);
        return memoryPreferenceMarkerPrefix(profile) + "receipt/" + JSON.stringify([key, layer, request_id]);
      };
      return run({
        readCurrent(key) {
          const current = settingSnapshot(ledger, scope, key);
          if (current.state === "unavailable") throw memoryErrors.unavailable(current.reason, { key: "common.error.unavailable" });
          return current;
        },
        readReceipt: identity => ledger.marker(scope.actor_id, receiptKey(identity))?.body as SettingsWriteReceipt | undefined,
        writeChange({ key, layer, change }) {
          const profile = profileKey(key, layer, scope.project_id);
          const explicit = "set" in change;
          const prefs = explicit ? decodePreferenceSetting(change.set) : layer === "project" ? null
            : defaultPrefs(key === MEMORY_SETTING_KEYS.personal ? "personal" : "project", "reviewed");
          savePreferenceLayer(ledger, scope.actor_id, profile, prefs, explicit, scope.project_id ?? undefined);
        },
        saveReceipt: (identity, receipt) => ledger.setMarker(scope.actor_id, receiptKey(identity), receipt, new Date().toISOString()),
      });
    }),
  };
  const bound = bindSettingsHandlers(actions, declaration, owner);
  const refusal = memoryErrors.forbidden("Only the person can manage memory preferences", { key: "workbench.memory.error.person-only" });
  const denied = { available: false, code: refusal.code, kind: refusal.kind, reason: refusal.message, text_key: refusal.text_key } as const;
  const availability = (caller: ActionCallContext): ActionAvailability =>
    isDirectLocalPerson(caller) ? { available: true } : denied;
  const forPerson = (binding: ActionHandlerBinding): ActionHandlerBinding => ({
    ...binding, availability,
    handle(caller, input) {
      if (!availability(caller).available) throw actionErrorFromAvailability(denied);
      const current = () => { assertActive(); caller.memory_session?.assertCurrent(); };
      current();
      return binding.handle({ ...caller, assert_authority_current(ref, required) {
        requireSynchronous(caller.assert_authority_current?.(ref, required), "Memory preference authorization check must be synchronous");
        current();
      } }, input);
    },
  });
  return [forPerson(bound.read), forPerson(bound.write)];
}

/* ---- Runtime preference accessors ---- */

export interface AssistantMemoryPrefs {
  form: boolean; use_personal: boolean; use_project: boolean; learn_personal: boolean; learn_project: boolean;
}
export interface MemoryPreferencesApi {
  prefsFor(actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs;
  prefs(caller: MemoryCaller, scope?: MemoryScope): MemoryPrefsView;
  savePrefs(caller: MemoryCaller, scope: MemoryScope | undefined, input: MemoryPrefsChange | MemoryPreset): MemoryPrefsView;
  assistantPrefs(actorId: string): AssistantMemoryPrefs;
  saveAssistantPrefs(actorId: string, input: Partial<AssistantMemoryPrefs>): AssistantMemoryPrefs;
  formAllowed(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): boolean;
  prefsAt(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs;
  assertFormation(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }, from: MemoryCandidate["from"], gate: boolean): void;
  assertEnabled(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): void;
}

/** One Home's effective switches, persisted recipes and the existing Assistant settings projection. */
export function createMemoryPreferences(ledger: MemoryLedgerPort): MemoryPreferencesApi {
  const prefsFor = (actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs => {
    const profiles = scope === "personal" ? [ledger.prefs(actorId, PERSONAL_PREFS_KEY)]
      : [ledger.prefs(actorId, PROJECT_DEFAULT_PREFS_KEY), projectId ? ledger.prefs(actorId, projectPrefsKey(projectId)) : null];
    if (profiles.some(profile => profile !== null && !isCompleteMemoryPrefs(profile)))
      throw memoryErrors.unavailable("Scope lacks complete memory settings", { key: "common.error.unavailable" });
    return completePrefs(scope, ...profiles);
  };
  const prefsAt = (actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs =>
    where.scope === "personal" ? prefsFor(actorId, "personal", null) : prefsFor(actorId, "project", projectOf(where.scope, where.owner, where.project));
  const formAllowedAt = (actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): boolean =>
    formationAllowed(prefsFor(actorId, "personal", null), prefsAt(actorId, where));
  const assertEnabled = (actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): void => {
    if (!prefsFor(actorId, where.scope, projectOf(where.scope, where.owner, where.project)).enabled)
      throw memoryErrors.off("Memory is disabled in this scope", { key: "workbench.memory.error.memory-off" });
  };
  const assistantPrefs = (actorId: string): AssistantMemoryPrefs => {
    const personal = prefsFor(actorId, "personal", null), projects = prefsFor(actorId, "project", null);
    return { form: personal.form, use_personal: personal.consumers.assistant, use_project: projects.consumers.assistant, learn_personal: personal.learn_from_work, learn_project: projects.learn_from_work };
  };
  return {
    prefsFor,
    prefs: (caller, scope = caller.project_id ? "project" : "personal") => {
      const where = placeOf(caller, scope);
      return { scope, project_id: where.project, prefs: prefsFor(caller.actor_id, scope, where.project) };
    },
    savePrefs: (caller, scope, input) => {
      personOnly(caller, "Only the person can change memory settings");
      if (typeof input === "string" && !["off", "manual", "reviewed", "assisted"].includes(input))
        throw memoryErrors.invalid("Unknown memory preset", { key: "common.error.invalid" });
      const target = scope ?? (caller.project_id ? "project" : "personal");
      const where = placeOf(caller, target);
      const current = prefsFor(caller.actor_id, target, where.project);
      const next = typeof input === "string" ? presetPrefs(current, input) : completePrefs(target, current, input);
      // Plugin rules replace one plugin at a time; a plugin not named keeps its rule.
      if (typeof input !== "string" && input.plugins) for (const [pluginId, rule] of Object.entries(input.plugins))
        if (rule && typeof rule.allowed === "boolean" && !Array.isArray(rule.kinds))
          next.plugins[pluginId] = { allowed: rule.allowed, kinds: current.plugins[pluginId]?.kinds ?? next.plugins[pluginId]!.kinds };
      savePreferenceLayer(ledger, caller.actor_id, target === "personal" ? PERSONAL_PREFS_KEY : projectPrefsKey(where.project!), next, true);
      return { scope: target, project_id: where.project, prefs: next };
    },
    assistantPrefs,
    saveAssistantPrefs: (actorId, input) => {
      const personal = prefsFor(actorId, "personal", null), projects = prefsFor(actorId, "project", null);
      if (typeof input.form === "boolean") { personal.form = input.form; projects.form = input.form; }
      if (typeof input.use_personal === "boolean") personal.consumers.assistant = input.use_personal;
      if (typeof input.use_project === "boolean") projects.consumers.assistant = input.use_project;
      if (typeof input.learn_personal === "boolean") personal.learn_from_work = input.learn_personal;
      if (typeof input.learn_project === "boolean") projects.learn_from_work = input.learn_project;
      ledger.transaction(() => {
        if (typeof input.form === "boolean" || typeof input.use_personal === "boolean" || typeof input.learn_personal === "boolean")
          savePreferenceLayer(ledger, actorId, PERSONAL_PREFS_KEY, personal, true);
        if (typeof input.form === "boolean" || typeof input.use_project === "boolean" || typeof input.learn_project === "boolean")
          savePreferenceLayer(ledger, actorId, PROJECT_DEFAULT_PREFS_KEY, projects, true);
      });
      return assistantPrefs(actorId);
    },
    formAllowed: formAllowedAt,
    prefsAt,
    assertFormation: (actorId, where, from, gate) => {
      assertEnabled(actorId, where);
      const prefs = prefsAt(actorId, where);
      if (!formAllowedAt(actorId, where)) throw memoryErrors.off("Memory formation is disabled", { key: "workbench.memory.error.formation-off" });
      if (gate) return;
      if ((from === "work" || from === "extraction") && !prefs.learn_from_work)
        throw memoryErrors.forbidden("Learning from work is disabled",
          { key: where.scope === "project" ? "workbench.memory.error.project-learning-off" : "workbench.memory.error.personal-learning-off" });
      if (from === "signal" && !prefs.learn_from_ui)
        throw memoryErrors.forbidden("Learning from UI activity is disabled", { key: "workbench.memory.error.activity-learning-off" });
    },
    assertEnabled,
  };
}
