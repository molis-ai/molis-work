import { actionErrorFromAvailability, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { JsonSchema } from "@molis-ai/molis-work-contracts/platform/json";
import type { SettingsDeclaration, SettingEntryDeclaration, SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindSettingsHandlers, defineSettingsActions } from "@molis-ai/molis-work-plugin-sdk";
import { METHOD_RECIPES, shelfErrors, type ShelfService } from "../index.js";
import type { ShelfPreferenceKey, ShelfDeviceSettings } from "../contract.js";

const rawShelfPreferences = defineSettingsActions({ scope: "home",
  read: { capability_id: "shelf.preferences.read", title: "Read Shelf device preferences", description: "Read the Shelf preferences on this device and the source of each setting.", permissions: ["shelf:read"] },
  write: { capability_id: "shelf.preferences.write", effect: "local_write", title: "Update Shelf device preferences", description: "Apply or reset a Shelf setting on this device.", permissions: ["shelf:read", "shelf:write"] },
});
export const shelfPreferences = {
  read: { ...rawShelfPreferences.read, action: { ...rawShelfPreferences.read.action,
    title_text: { key: "shelf.action.preferences-read.title" }, description_text: { key: "shelf.action.preferences-read.description" } } },
  write: { ...rawShelfPreferences.write, action: { ...rawShelfPreferences.write.action,
    title_text: { key: "shelf.action.preferences-write.title" }, description_text: { key: "shelf.action.preferences-write.description" } } },
};

const bool: JsonSchema = { type: "boolean" }, text: JsonSchema = { type: "string", minLength: 1 };
const object = (properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema => ({ type: "object", properties, required });
const array = (items: JsonSchema): JsonSchema => ({ type: "array", items });
const hotkey = object({ key_code: { type: "integer", minimum: 0, maximum: 255 }, carbon_modifiers: { type: "integer", minimum: 1, maximum: 65535 } });
const panel = object({ code: text, meta: bool, ctrl: bool, shift: bool, alt: bool });
// A name may be empty only for words that stand in for a built-in action; the writer checks that with the rest of the list.
const shortcut = object({ id: text, name: { type: "string" }, kinds: array(text), prompt: text, replaces: { type: "string", enum: [...METHOD_RECIPES] } }, ["id", "name", "kinds", "prompt"]);
function device(key: ShelfPreferenceKey, title: string, schema: JsonSchema, consequence?: SettingEntryDeclaration["consequence"]): SettingEntryDeclaration {
  return { key, title: { key: title }, layers: ["personal"], device_only: true, schema, ...(consequence && { consequence }) };
}
export const shelfSettings: SettingsDeclaration = {
  read: { capability_id: shelfPreferences.read.capability_id },
  write: { capability_id: shelfPreferences.write.capability_id },
  entries: [
    device("shelf.drop_wheel", "shelf.settings-ui.drop-wheel", bool),
    device("shelf.hotkeys", "shelf.settings-ui.global-hotkeys", object({ toggle: hotkey, capture: hotkey, files: hotkey })),
    device("shelf.panel_keys", "shelf.settings-ui.panel-keys", object({ hide: panel, paste: panel, copy: panel, delete: panel })),
    device("shelf.model", "shelf.settings-ui.ai-model-automatic-actions", object({provider_id: text, model_id: text}, []), ["cost", "external"]),
    device("shelf.action_bar", "shelf.settings-ui.action-bar", object({shortcuts: array(shortcut), action_order: array(text), hidden_actions: array(text)})),
  ],
};

export function bindShelfPreferences(context: PluginStartContext, store: () => ShelfService, remember: (settings: ShelfDeviceSettings) => void): ActionHandlerBinding[] {
  const bound = bindSettingsHandlers(shelfPreferences, shelfSettings, {
    owner_id: JSON.stringify([context.install_id, context.installation_generation]),
    errors: { setting_conflict: shelfErrors.conflict, setting_invalid: shelfErrors.invalid },
    read: (_scope, keys) => store().preferences.read(keys),
    async withWriteTransaction(scope, run) {
      const shelf = store();
      const result = await shelf.preferences.withWriteTransaction(scope, run);
      remember(shelf.settings());
      context.services?.ui?.invalidate();
      return result;
    },
  });
  function availability(caller: ActionCallContext) {
    if (!isDirectPerson(caller))
      return { available: false, code: "actions.forbidden", kind: "forbidden", reason: "Shelf preferences require the local user",
        text_key: "common.error.forbidden" } as const;
    return { available: true } as const;
  }
  return Object.values(bound).map(binding => ({ ...binding, availability, async handle(caller, input) {
    const state = availability(caller);
    if (!state.available) throw actionErrorFromAvailability(state);
    // The saved choice survives going offline. A receipt keeps the code, even when replayed in another language.
    const result = await binding.handle(caller, input) as SettingsValues;
    return { ...result, values: result.values.map(value => value.state === "ok" && value.value_unavailable
      ? { ...value, value_unavailable: tryUiText("shelf.settings-ui.selected-model-unavailable") } : value) };
  } }));
}
