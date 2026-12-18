import { PLATFORM_SURFACE_SEARCH_ROWS } from "@molis-ai/molis-work-ui-host/platform-client-paths";

/** Platform-owned pages only. Plugin rows come from the current directory. */
export function platformSearchRows(): Array<[string, string, string]> {
  return Object.entries(PLATFORM_SURFACE_SEARCH_ROWS).map(([id, row]) => [id, row.selector, row.attribute]);
}
