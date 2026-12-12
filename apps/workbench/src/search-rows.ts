import { PLATFORM_SURFACES, type PlatformSurface } from "@molis-ai/molis-work-ui-host";
/** Platform-owned pages' search rows (derived from `PLATFORM_SURFACES`; contains no plugins). */
export function platformSearchRows(): Array<[string, string, string]> {
  return PLATFORM_SURFACES.flatMap((surface: PlatformSurface): [string, string, string][] =>
    surface.search_row ? [[surface.id, surface.search_row.selector, surface.search_row.attribute]] : []);
}
