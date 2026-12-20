import { actionErrorFromAvailability, LOCAL_PERSON_ACTOR_ID, requireSynchronous, type ActionAvailability, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingLayer, SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import { MEMORY_CONFIGURE_PERMISSION, MEMORY_PROVIDER_ID, memoryPreferenceMarkerPrefix, type MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { bindSettingsHandlers, defineSettingsActions, type SettingSnapshot, type SettingsOwner, type SettingsOwnerScope,
  type SettingsRequestIdentity, type SettingsWriteReceipt } from "@molis-ai/molis-work-plugin-sdk";
import { memoryErrors } from "./errors.js";
import { completePrefs, defaultPrefs, isCompletePrefs, PERSONAL_PREFS_KEY, PROJECT_DEFAULT_PREFS_KEY, projectPrefsKey } from "./prefs.js";
import { preferenceLayer, savePreferenceLayer } from "./preference-layers.js";
import { decodePreferenceSetting, encodePreferenceSetting, preferenceSettingSchema } from "./preference-setting-value.js";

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

function snapshot(ledger: MemoryLedgerPort, scope: SettingsOwnerScope, key: string): SettingSnapshot {
  const target = key === MEMORY_SETTING_KEYS.personal ? "personal" : "project";
  const baseKey = profileKey(key, "personal", null), base = ledger.prefs(scope.actor_id, baseKey);
  const baseLayer = preferenceLayer(ledger, scope.actor_id, baseKey, base !== null);
  const ownKey = target === "project" && scope.project_id ? projectPrefsKey(scope.project_id) : null;
  const own = ownKey ? ledger.prefs(scope.actor_id, ownKey) : null;
  const ownLayer = ownKey ? preferenceLayer(ledger, scope.actor_id, ownKey, own !== null) : null;
  const revision = JSON.stringify(["reviewed-1", baseLayer.revision, ownLayer?.revision ?? 0]);
  if (!isCompletePrefs(base) || own !== null && !isCompletePrefs(own) || ownLayer && ownLayer.explicit !== (own !== null)) {
    return { key, revision, state: "unavailable", reason: "Stored memory preferences are incomplete" };
  }
  return { key, state: "ok", revision, layer_revisions: { personal: String(baseLayer.revision), ...(ownLayer && { project: String(ownLayer.revision) }) }, layers: {
    provider_default: encodePreferenceSetting(defaultPrefs(target, "reviewed")),
    ...(baseLayer.explicit && { personal: encodePreferenceSetting(base) }),
    ...(own && { project: encodePreferenceSetting(own) }),
  }, effective_value: encodePreferenceSetting(completePrefs(target, base, own)) };
}

export function memorySettingHandlers(ledger: MemoryLedgerPort, assertActive: () => void) {
  const owner: SettingsOwner = {
    owner_id: MEMORY_PROVIDER_ID, errors: memoryErrors,
    read: (scope, keys) => ledger.transaction(() => { assertActive(); return keys.map(key => snapshot(ledger, scope, key)); }),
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
          const current = snapshot(ledger, scope, key);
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
  function availability(caller: ActionCallContext): ActionAvailability {
    return caller.actor_id === LOCAL_PERSON_ACTOR_ID && caller.audience === "user" && isDirectHuman(caller) && !caller.host_plugin && !caller.calling_plugin_uuid
      ? { available: true } : denied;
  }
  function forPerson(binding: ActionHandlerBinding): ActionHandlerBinding {
    return { ...binding, availability, handle(caller, input) {
      if (!availability(caller).available) throw actionErrorFromAvailability(denied);
      const current = () => { assertActive(); caller.memory_session?.assertCurrent(); };
      current();
      return binding.handle({ ...caller, assert_authority_current(ref, required) {
        requireSynchronous(caller.assert_authority_current?.(ref, required), "Memory preference authorization check must be synchronous"); current();
      } }, input);
    } };
  }
  return [forPerson(bound.read), forPerson(bound.write)];
}
