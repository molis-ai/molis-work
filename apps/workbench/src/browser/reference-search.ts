import type { DeepReadonly } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SearchReferencesRequest, SearchReferencesResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { Route } from "./shell/ports.js";

export function searchReferences(route: Route, body: DeepReadonly<SearchReferencesRequest>, options?: Pick<UiRequestInit, "signal" | "fallback">) {
  return molisWorkRequest<SearchReferencesResponse>(route("/api/search/references"), { body, ...options, readOnly: true });
}

/** Reference answers use the SDK's "<kind> <id>" value, regardless of where the question is shown. */
export function questionReferences(route: Route, fallback?: () => string) {
  return async (source: string, query: string) => {
    const { candidates } = await searchReferences(route, { kinds: source.split(","), query }, { fallback: fallback?.() });
    return { items: candidates.map(({ kind, id, label, plugin_title }) => ({ value: kind + " " + id, label, meta: plugin_title })) };
  };
}

/** The objects of one kind in this project that a name finds, by the names their owner gives them now: what a block about one of them can be about. */
export async function objectsOf(route: Route, kind: string, query: string, signal: AbortSignal): Promise<{ id: string; label: string }[]> {
  const { candidates } = await searchReferences(route, { kinds: [kind], query, limit: 24 }, { signal });
  return candidates.map(({ id, label }) => ({ id, label }));
}
