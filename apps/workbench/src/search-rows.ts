import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host/platform-surfaces";
/** Platform-owned pages' search rows (derived from `PLATFORM_SURFACES`; contains no plugins). */
export function platformSearchRows(): Array<[string, string, string]> {
  return PLATFORM_SURFACES.filter(surface => "search_row" in surface)
    .map(({ id, search_row }) => [id, search_row.selector, search_row.attribute]);
}
