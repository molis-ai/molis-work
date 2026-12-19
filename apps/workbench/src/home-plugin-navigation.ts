import { readFileSync } from "node:fs";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginSideTab, type SideTab } from "./side-panel.js";
import { hostSurfaceDirectory } from "./plugin-catalog.js";
import type { PluginDirectory } from "./plugin-directory.js";

/**
 * Home views share their instance; a project side view keeps the project named by its route. A platform part (Shelf, 44B) is in no
 * plugin directory: its tab is drawn from the platform's own surface entry, in every project. A partition plugin whose side view
 * declares a chord (`ui.views[].keys`, e.g. Issues) has its tab in every partition too, showing the personal space's view (R14, batch 108).
 */
export function homePluginSideTabs(routePrefix = "", directory: PluginDirectory = []): SideTab[] {
  const surfaces = hostSurfaceDirectory();
  const personal = `/projects/${encodeURIComponent(PERSONAL_SPACE_PROJECT_ID)}`;
  return [...directory, ...surfaces].flatMap(entry => {
    const plugin = entry.plugin_id;
    const isHome = entry.home === true;
    return entry.ui.views.filter(view => view.slot === "side" && (isHome || view.keys))
      .map(view => {
        const keys = view.keys;
        const path = `/side/${encodeURIComponent(plugin)}/${encodeURIComponent(view.view_id)}`;
        return pluginSideTab({ ...view, plugin_id: plugin, ...(keys ? { keys } : {}) },
          !isHome && keys ? personal + path : routePrefix ? routePrefix + path : `/plugins/${encodeURIComponent(plugin)}?side=${encodeURIComponent(view.view_id)}`);
      });
  });
}

/** The chords frames hand to the shell: the Home tools', and ⌘\ / Ctrl+\, which collapses or opens the right side. */
export function homePluginKeys(directory?: PluginDirectory): string[] {
  return ["Mod+Backslash", ...homePluginSideTabs("", directory).flatMap(tab => tab.keys ? [tab.keys] : [])];
}

/**
 * In a side view, a Home tool's chord goes up to the shell, whose side panel answers it:
 * the chord works wherever the keyboard is. Inline in each document, outside the size-frozen page assets.
 */
export function homeToolKeysScript(keys = homePluginKeys()): string {
  return keys.length ? TOOL_KEYS + "(" + JSON.stringify(keys) + ");" : "";
}

const TOOL_KEYS = readFileSync(new URL("./home-tool-keys.js", import.meta.url), "utf8").trim();
