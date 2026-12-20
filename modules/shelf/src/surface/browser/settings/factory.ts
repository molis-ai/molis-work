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
import type { ShelfHost } from "../types.js";
import { bindActionRows, bindSample, bindShortcutForm, showPermissions } from "./bind-actions.js";
import { bindModel, bindPanelKeys } from "./bind-basic.js";
import { bindDropWheel, bindHotkeys, installRecorder } from "./bind-hotkeys.js";
import { reloadPage } from "./reload.js";
import { markOccupied, refreshSettings, showSettingsLoadError } from "./save.js";
import type { SettingsPage } from "./types.js";

/** Mounts Shelf's device settings page inside its opaque srcdoc settings frame. */
export function shelfSettingsClient(host: ShelfHost): void {
  const root = host.root.matches("[data-shelf-settings]") ? host.root : host.root.querySelector<HTMLElement>("[data-shelf-settings]");
  if (!root) return;
  const page: SettingsPage = {
    api: host.pluginRoute(""),
    scope: host.scope,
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
  const bind = (scope: ParentNode): void => {
    const reload = () => reloadPage(page, bind);
    bindPanelKeys(page, scope);
    bindModel(page, scope, reload);
    bindShortcutForm(page, scope, reload);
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
    refreshSettings(page, root).catch((error) => {
      showSettingsLoadError(root, error, loadSettings);
    });
  };
  loadSettings();
}
