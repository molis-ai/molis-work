import type { SearchHit } from "@molis-ai/molis-work-contracts/services/search";

/** Shared by the palette group and the mention menu hint. Also embedded in the palette's browser script. */
export function searchHitCaption(hit: SearchHit, text: (key: string, args?: Record<string, string>) => string): string {
  const label = hit.partition_label;
  const place = label === null ? text("workbench.provider.home")
    : label.kind === "personal" ? text("workbench.global-search.personal-space") : label.title;
  return text("workbench.global-search.source-and-place", { source: hit.plugin_title, place });
}
