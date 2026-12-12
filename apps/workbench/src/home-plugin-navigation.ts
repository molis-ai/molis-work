import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { SHIPPED_WORKBENCH_PARTS } from "./host-surfaces.js";
import type { SidePanelPluginTab } from "./side-panel.js";
import { builtinPluginDirectory, hostSurfaceDirectory } from "./plugin-catalog.js";
import type { PluginDirectory } from "./plugin-directory.js";

/**
 * Home views share their instance; a project side view keeps the project named by its route. A platform part (Shelf, 44B) is in no
 * plugin directory: its tab is drawn from the platform's own surface entry, in every project. A partition plugin whose side view
 * declares a chord (`ui.views[].keys`, e.g. Issues) has its tab in every partition too, showing the personal space's view (R14, batch 108).
 */
export function homePluginSideTabs(routePrefix = "", directory: PluginDirectory = builtinPluginDirectory()): SidePanelPluginTab[] {
  const surfaces = hostSurfaceDirectory();
  const personal = `/projects/${encodeURIComponent(PERSONAL_SPACE_PROJECT_ID)}`;
  return SHIPPED_WORKBENCH_PARTS.filter(entry => entry.manifest.runtime?.scope === "home"
    || entry.manifest.ui.views?.some(view => view.slot === "side" && Boolean(view.keys))).flatMap(entry => {
    const manifestSideKeys = new Map((entry.manifest.ui.views ?? []).filter(view => view.slot === "side" && view.keys).map(view => [view.view_id, view.keys!]));
    const isHome = entry.manifest.runtime?.scope === "home";
    return ((directory.find(item => item.plugin_id === entry.manifest.plugin_uuid) ?? surfaces.find(item => item.plugin_id === entry.manifest.plugin_uuid))?.ui.views ?? [])
      .filter(view => view.slot === "side" && (isHome || Boolean(view.keys ?? manifestSideKeys.get(view.view_id))))
      .map(view => {
        const chord = view.keys ?? manifestSideKeys.get(view.view_id);
        return {
          key: `${entry.manifest.plugin_uuid}/${view.view_id}`, title: view.title,
          ...(view.context_binding ? { contextOwner: entry.manifest.plugin_uuid, contextSurface: entry.manifest.plugin_uuid } : {}),
          icon: (view.icon ?? "package") as PluginIconName, ...(view.order === undefined ? {} : { order: view.order }),
          src: !isHome && chord ? `${personal}/side/${encodeURIComponent(entry.manifest.plugin_uuid)}/${encodeURIComponent(view.view_id)}`
            : routePrefix ? `${routePrefix}/side/${encodeURIComponent(entry.manifest.plugin_uuid)}/${encodeURIComponent(view.view_id)}`
            : `/plugins/${encodeURIComponent(entry.manifest.plugin_uuid)}?side=${encodeURIComponent(view.view_id)}`,
          ...(chord ? { keys: chord } : {}),
        };
      });
  });
}

/** The chords frames hand to the shell: the Home tools', and ⌘\ / Ctrl+\, which collapses or opens the right side. */
function homePluginKeys(): string[] {
  return ["Mod+Backslash", ...homePluginSideTabs().flatMap(tab => tab.keys ? [tab.keys] : [])];
}

/**
 * In a frame (a side view, an embedded pane), a Home tool's chord goes up to the shell, whose side panel answers it:
 * the chord works wherever the keyboard is. Inline in each document, outside the size-frozen page assets.
 */
export function homeToolKeysScript(keys = homePluginKeys()): string {
  return keys.length ? `(()=>{if(window.top===window)return;const keys=${JSON.stringify(keys)};
addEventListener('keydown',event=>{const chord=(event.metaKey||event.ctrlKey?'Mod+':'')+(event.shiftKey?'Shift+':'')+(event.altKey?'Alt+':'')+String(event.code).replace(/^Key/,'');
if(event.repeat||event.isComposing||!keys.includes(chord))return;event.preventDefault();try{window.top.postMessage({type:'molis:side-key',keys:chord},location.origin);}catch{/* A shell from another origin cannot hear it. */}},true);})();` : "";
}
