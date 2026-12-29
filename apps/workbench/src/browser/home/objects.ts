import type { SearchReferencesRequest, SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";

/** The objects of one kind in this project that a name finds, by the names their owner gives them now: what a block about one of them can be about. */
export async function objectsOf(route: (path: string) => string, kind: string, query: string, signal: AbortSignal): Promise<{ id: string; label: string }[]> {
  const body: SearchReferencesRequest = { kinds: [kind], query, limit: 24 };
  const { candidates } = await molisWorkRequest<SearchReferencesResponse>(route("/api/search/references"), { body, signal });
  return candidates.map(({ id, label }) => ({ id, label }));
}
