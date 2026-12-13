import type { WebSearchReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { accountFetch } from "./accounts.js";
import { getCatalogSpec } from "./catalog.js";
import { CatalogLiveError, createCatalogHttp } from "./http.js";

/** Every connected search runs in the provider's instance. Only the Host sees the selected account's key. */
export function catalogWebSearchReaders(connectorId: string): Record<string, WebSearchReader> | undefined {
  const search = getCatalogSpec(connectorId).web_search;
  if (!search) return undefined;
  return {
    [`${connectorId}-web`]: {
      async search({ query, count }, control) {
        if (!control.account) return { ok: false, kind: "needs_auth" };
        const http = createCatalogHttp(accountFetch(control), () => new Date(), control.signal);
        const limit = search.max_results === undefined ? count : Math.min(count, search.max_results);
        try {
          const { json } = await http.json(search.request({ q: query, count: limit }));
          return { ok: true, results: search.read(json).slice(0, limit) };
        } catch (error) {
          if (!(error instanceof CatalogLiveError)) throw error;
          return { ok: false, kind: error.kind, status: error.status, retryAfterAt: error.retryAfterAt };
        }
      },
    },
  };
}
