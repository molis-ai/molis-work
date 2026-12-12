import type { WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { getCatalogSpec } from "./catalog.js";
import { CatalogLiveError, createCatalogHttp } from "./http.js";

/** Every connected search runs in the provider's instance. Only the Host sees the selected account's key. */
export function catalogWebSearchDrivers(connectorId: string): Record<string, WebSearchDriver> | undefined {
  const search = getCatalogSpec(connectorId).web_search;
  if (!search) return undefined;
  return {
    [`${connectorId}-web`]: {
      max_query_characters: search.max_query_characters,
      async search({ query, count }, control) {
        const account = control.account;
        if (!account) return { ok: false, kind: "needs_auth" };
        const http = createCatalogHttp(async (url, init) => {
          const response = await account.request({
            url, method: search.read_method, headers: Object.fromEntries(new Headers(init?.headers)),
            ...(typeof init?.body === "string" ? { body: init.body } : {}),
          });
          return new Response(response.body, { status: response.status, headers: response.headers });
        }, () => new Date(), control.signal);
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
