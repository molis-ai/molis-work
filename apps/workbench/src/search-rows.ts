import { PLATFORM_SURFACES, type PlatformSurface } from "@molis-ai/molis-work-ui-host";
import { pluginRecordRows, pluginSearchRows } from "./plugin-workbench.js";

/** The rows a record opens from on its plugin's page, as declared in `manifest.ui.record_row`. */
export function recordRows(): Array<[string, string, string]> {
  return pluginRecordRows();
}

/** Platform-owned pages' search rows (derived from `PLATFORM_SURFACES`; contains no plugins). */
export function platformSearchRows(): Array<[string, string, string]> {
  return PLATFORM_SURFACES.flatMap((surface: PlatformSurface): [string, string, string][] =>
    surface.search_row ? [[surface.id, surface.search_row.selector, surface.search_row.attribute]] : []);
}

/** Every row a search hit is opened from: the plugins' declared `manifest.ui.search_row`s, then the platform's own pages'. */
export function searchRows(): Array<[string, string, string]> {
  return [...pluginSearchRows(), ...platformSearchRows()];
}
