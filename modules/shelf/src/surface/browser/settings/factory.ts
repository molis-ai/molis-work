import type {} from "@molis-ai/molis-work-plugin-sdk";
import {
  CARBON_CMD_KEY,
  CARBON_CONTROL_KEY,
  CARBON_KEY_NAME,
  CARBON_OPTION_KEY,
  CARBON_SHIFT_KEY,
  KEYBOARD_CODE_TO_CARBON,
  MODIFIER_EVENT_CODES,
  defaultShelfHotKeys,
} from "../../../hotkeys.js";
import type { ShelfHost } from "../model.js";
import { bindActionRows, bindSample, showPermissions } from "./bind-actions.js";
import { installRecipeEditor } from "./editor.js";
import {
  bindDropWheel, bindHotkeys, bindModel, bindPanelKeys, installRecorder,
  markOccupied, refreshSettings, reloadPage, showSettingsLoadError, type SettingsPage,
} from "./save.js";

/** Mounts Shelf's device settings page inside its opaque srcdoc settings frame. */
export function shelfSettingsClient(host: ShelfHost): void {
  const root = host.root.matches("[data-shelf-settings]") ? host.root : host.root.querySelector<HTMLElement>("[data-shelf-settings]");
  if (!root) return;
  const page: SettingsPage = {
    api: host.pluginRoute(""),
    scope: host.scope,
    confirm: message => host.confirm(message),
    tables: {
      codes: KEYBOARD_CODE_TO_CARBON,
      names: CARBON_KEY_NAME,
      modifierCodes: MODIFIER_EVENT_CODES,
      defaults: defaultShelfHotKeys(),
      control: CARBON_CONTROL_KEY,
      option: CARBON_OPTION_KEY,
      shift: CARBON_SHIFT_KEY,
      cmd: CARBON_CMD_KEY,
    },
    settings: null,
    preferences: new Map(),
    recording: null,
  };
  const reload = (): Promise<void> => reloadPage(page, bind, editor.rows);
  const editor = installRecipeEditor(page, root, reload);
  const bind = (scope: ParentNode): void => {
    bindPanelKeys(page, scope);
    bindModel(page, scope, reload);
    bindActionRows(page, scope, reload);
    bindSample(page, scope);
    showPermissions(page, scope);
    bindDropWheel(page, scope);
    bindHotkeys(page, scope);
    markOccupied(page, scope);
  };
  installRecorder(page, cleanup => host.scope.own(cleanup));
  bind(root);
  const loadSettings = (): void => {
    refreshSettings(page, root).catch((error) => { showSettingsLoadError(root, error, loadSettings); });
  };
  loadSettings();
}
