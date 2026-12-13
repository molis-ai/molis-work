import type { SearchHit, SearchQueryRequest, SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";

/** Shared by the palette group and the mention menu hint. Also embedded in the palette's browser script. */
export function searchHitCaption(hit: SearchHit, text: (key: string, args?: Record<string, string>) => string): string {
  const label = hit.partition_label;
  const place = label === null ? text("workbench.provider.home")
    : label.kind === "personal" ? text("workbench.global-search.personal-space") : label.title;
  return text("workbench.global-search.source-and-place", { source: hit.plugin_title, place });
}

/** Both mention menus return an array to their caller. Follow Search's cursor before handing it over. */
export async function mentionSearchHits(
  query: string,
  signal: AbortSignal,
  page: (body: SearchQueryRequest) => Promise<SearchQueryResponse>,
): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];
  const visited = new Set<string>();
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const found: SearchQueryResponse = await page({ query, scope: "all", limit: 8, ...(cursor ? { cursor } : {}) });
    hits.push(...found.hits);
    cursor = found.next_cursor;
    if (cursor && visited.has(cursor)) throw new Error("Search returned a repeated cursor");
    if (cursor) visited.add(cursor);
  } while (cursor);
  return hits;
}
