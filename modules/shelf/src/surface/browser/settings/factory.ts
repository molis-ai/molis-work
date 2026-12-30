import type {} from "@molis-ai/molis-work-plugin-sdk";
import { defaultShelfHotKeys } from "../../../hotkeys.js";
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
    defaults: defaultShelfHotKeys(),
    settings: null,
    preferences: new Map(),
    recording: null,
  };
  const reload = (): Promise<void> => reloadPage(page, bind, editor.rows);
  const editor = installRecipeEditor(page, root, host, reload);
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
