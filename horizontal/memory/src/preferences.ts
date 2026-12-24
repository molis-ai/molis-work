import { actionErrorFromAvailability, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonSchema, JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingLayer, SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import {
  MEMORY_CONFIGURE_PERMISSION, MEMORY_EVERYWHERE, MEMORY_PROVIDER_ID, isCompleteMemoryPrefs,
  type MemoryCandidate, type MemoryConsumer, type MemoryLedgerPort, type MemoryPrefs,
  type MemoryPrefsChange, type MemoryPrefsView, type MemoryPreset, type MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import {
  bindSettingsHandlers, defineSettingsActions, type SettingSnapshot, type SettingsOwner, type SettingsOwnerScope,
  type SettingsRequestIdentity, type SettingsWriteReceipt,
} from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { switchesOf } from "./spaces.js";
import { memoryErrors, personOnly, type MemoryCaller } from "./support.js";

export { isCompleteMemoryPrefs as isCompletePrefs } from "@molis-ai/molis-work-contracts/services/memory";

/** The assisted base switches; Home creation explicitly persists reviewed instead. Completing a stored override never chooses whether a Home is new. */
export function defaultPrefs(preset: "reviewed" | "assisted" = "assisted"): MemoryPrefs {
  return {
    enabled: true, task_recall: true, form: true, auto: preset === "assisted", learn_from_work: true, learn_from_ui: true,
    // R8 product preset (F1/Q4): preserve automatic duplicate merging until the person chooses review.
    auto_merge: true,
  };
}

/** The ledger key of one scope's switches. A project without its own uses the project default. */
export const PERSONAL_PREFS_KEY = "personal";
export const PROJECT_DEFAULT_PREFS_KEY = "project-default";
export const projectPrefsKey = (projectId: string) => `project:${projectId}`;

/** Merge current preference layers; startup owns validation of stored profile completeness. */
export function completePrefs(...layers: Array<MemoryPrefsChange | null | undefined>): MemoryPrefs {
  const out = defaultPrefs();
  for (const layer of layers) for (const key of Object.keys(out) as (keyof MemoryPrefs)[])
    if (typeof layer?.[key] === "boolean") out[key] = layer[key];
  return out;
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

/** A person's chosen recipe changes only its four controls, preserving the learning choices. */
function presetPrefs(current: MemoryPrefs, preset: MemoryPreset): MemoryPrefs {
  if (preset === "off") return { ...current, enabled: false };
  return { ...current, enabled: true, task_recall: preset !== "manual", form: preset !== "manual", auto: preset === "assisted" };
}

/* ---- Preference layers ---- */

interface PreferenceLayer { revision: number; explicit: boolean }
const LAYER = "layer";

function preferenceLayer(ledger: MemoryLedgerPort, actor: string, profile: string, exists?: boolean): PreferenceLayer {
  const saved = ledger.prefsNote(actor, profile, LAYER);
  if (saved === null) return { revision: 0, explicit: exists ?? (ledger.prefs(actor, profile) !== null) };
  const layer = saved as PreferenceLayer | undefined;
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
    ledger.savePrefsNote(actor, profile, LAYER, { revision, explicit });
  });
}

/* ---- Settings value encoding & handlers ---- */

/** Settings values have a closed schema: the switches and nothing else. */
const preferenceSettingSchema: JsonSchema = { type: "object", properties: Object.fromEntries(Object.keys(defaultPrefs()).map(key => [key, { type: "boolean" }])),
  required: Object.keys(defaultPrefs()) };

const encodePreferenceSetting = (prefs: MemoryPrefs): JsonValue => ({ ...prefs });

/** The common settings handler checks the schema. This checks the Memory owner's rules. */
export function decodePreferenceSetting(value: JsonValue): MemoryPrefs {
  if (!isCompleteMemoryPrefs(value)) throw memoryErrors.invalid("Invalid memory preference value", { key: "workbench.memory.error.preferences-invalid" });
  return value;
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
    provider_default: encodePreferenceSetting(defaultPrefs("reviewed")),
    ...(baseLayer.explicit && { personal: encodePreferenceSetting(base) }),
    ...(own && { project: encodePreferenceSetting(own) }),
  }, effective_value: encodePreferenceSetting(completePrefs(base, own)) };
}

export function memorySettingHandlers(ledger: MemoryLedgerPort, assertActive: () => void) {
  const owner: SettingsOwner = {
    owner_id: MEMORY_PROVIDER_ID, errors: memoryErrors,
    read: (scope, keys) => ledger.transaction(() => { assertActive(); return keys.map(key => settingSnapshot(ledger, scope, key)); }),
    transaction: (scope, run) => ledger.transaction(() => {
      assertActive();
      const receiptProfile = ({ key, layer }: SettingsRequestIdentity) => layer === "personal"
        ? profileKey(key, layer, null)
        : scope.project_id ? projectPrefsKey(scope.project_id) : profileKey(key, layer, null);
      const receiptName = ({ key, layer, request_id }: SettingsRequestIdentity) => "receipt/" + JSON.stringify([key, layer, request_id]);
      return run({
        readCurrent(key) {
          const current = settingSnapshot(ledger, scope, key);
          if (current.state === "unavailable") throw memoryErrors.unavailable(current.reason, { key: "common.error.unavailable" });
          return current;
        },
        readReceipt: identity => (ledger.prefsNote(scope.actor_id, receiptProfile(identity), receiptName(identity)) ?? undefined) as SettingsWriteReceipt | undefined,
        writeChange({ key, layer, change }) {
          const profile = profileKey(key, layer, scope.project_id);
          const explicit = "set" in change;
          const prefs = explicit ? decodePreferenceSetting(change.set) : layer === "project" ? null
            : defaultPrefs("reviewed");
          savePreferenceLayer(ledger, scope.actor_id, profile, prefs, explicit, scope.project_id ?? undefined);
        },
        saveReceipt: (identity, receipt) => ledger.savePrefsNote(scope.actor_id, receiptProfile(identity), receiptName(identity), receipt),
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

export interface MemoryPreferencesApi {
  prefsFor(actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs;
  /** The switches a space is under: the person's own for everywhere and the personal space, else that project's. */
  prefsIn(actorId: string, space: string): MemoryPrefs;
  prefs(caller: MemoryCaller, scope?: MemoryScope): MemoryPrefsView;
  savePrefs(caller: MemoryCaller, scope: MemoryScope | undefined, input: MemoryPrefsChange | MemoryPreset): MemoryPrefsView;
  formAllowed(actorId: string, space: string): boolean;
  assertFormation(actorId: string, space: string, from: MemoryCandidate["from"], gate: boolean): void;
  /** A memory can be written and edited while memory is on in at least one of the spaces it is used in. */
  assertEnabled(actorId: string, spaces: readonly string[]): void;
}

/** One Home's effective switches and persisted recipes. */
export function createMemoryPreferences(ledger: MemoryLedgerPort): MemoryPreferencesApi {
  const prefsFor = (actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs => {
    const profiles = scope === "personal" ? [ledger.prefs(actorId, PERSONAL_PREFS_KEY)]
      : [ledger.prefs(actorId, PROJECT_DEFAULT_PREFS_KEY), projectId ? ledger.prefs(actorId, projectPrefsKey(projectId)) : null];
    if (profiles.some(profile => profile !== null && !isCompleteMemoryPrefs(profile)))
      throw memoryErrors.unavailable("Scope lacks complete memory settings", { key: "common.error.unavailable" });
    return completePrefs(...profiles);
  };
  const prefsIn = (actorId: string, space: string): MemoryPrefs => {
    const { scope, project_id } = switchesOf(space);
    return prefsFor(actorId, scope, project_id);
  };
  const formAllowed = (actorId: string, space: string): boolean => formationAllowed(prefsIn(actorId, MEMORY_EVERYWHERE), prefsIn(actorId, space));
  const assertEnabled = (actorId: string, spaces: readonly string[]): void => {
    if (!spaces.some(space => prefsIn(actorId, space).enabled))
      throw memoryErrors.off("Memory is disabled in this scope", { key: "workbench.memory.error.memory-off" });
  };
  const viewed = (caller: MemoryCaller, scope: MemoryScope | undefined) => {
    const target = scope ?? switchesOf(caller.project_id ?? MEMORY_EVERYWHERE).scope;
    if (target !== "project") return { scope: target, project_id: null };
    const project_id = switchesOf(caller.project_id ?? MEMORY_EVERYWHERE).project_id;
    if (!project_id) throw memoryErrors.scope("Project memory requires a project", { key: "workbench.memory.error.no-project" });
    return { scope: target, project_id };
  };
  return {
    prefsFor,
    prefsIn,
    prefs: (caller, scope) => {
      const where = viewed(caller, scope);
      return { ...where, prefs: prefsFor(caller.actor_id, where.scope, where.project_id) };
    },
    savePrefs: (caller, scope, input) => {
      personOnly(caller, "Only the person can change memory settings");
      if (typeof input === "string" && !["off", "manual", "reviewed", "assisted"].includes(input))
        throw memoryErrors.invalid("Unknown memory preset", { key: "common.error.invalid" });
      const where = viewed(caller, scope), current = prefsFor(caller.actor_id, where.scope, where.project_id);
      const next = typeof input === "string" ? presetPrefs(current, input) : completePrefs(current, input);
      savePreferenceLayer(ledger, caller.actor_id, where.project_id ? projectPrefsKey(where.project_id) : PERSONAL_PREFS_KEY, next, true);
      return { ...where, prefs: next };
    },
    formAllowed,
    assertFormation: (actorId, space, from, gate) => {
      assertEnabled(actorId, [space]);
      if (!formAllowed(actorId, space)) throw memoryErrors.off("Memory formation is disabled", { key: "workbench.memory.error.formation-off" });
      if (gate) return;
      const prefs = prefsIn(actorId, space);
      if ((from === "work" || from === "extraction") && !prefs.learn_from_work)
        throw memoryErrors.forbidden("Learning from work is disabled",
          { key: switchesOf(space).scope === "project" ? "workbench.memory.error.project-learning-off" : "workbench.memory.error.personal-learning-off" }, { reason: "suggestion-off" });
      if (from === "signal" && !prefs.learn_from_ui)
        throw memoryErrors.forbidden("Learning from UI activity is disabled", { key: "workbench.memory.error.activity-learning-off" });
    },
    assertEnabled,
  };
}
