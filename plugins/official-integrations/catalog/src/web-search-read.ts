import { createCatalogHttp, CatalogLiveError, tokenContext } from "./http.js";
import { getCatalogSpec } from "./catalog.js";
import type { CatalogFetch, CatalogWebResult } from "./types.js";

/**
 * One web search through a connected search service with the person's key: one request to the service's own API, its answer read into
 * results with their addresses. A refusal is a `CatalogLiveError` the caller turns into its own words (needs_auth, rate_limited,
 * provider, network). The Host supplies a fetch guarded by its connection and call.
 */
export async function searchCatalogWeb(connectorId: string, input: {
  readonly token?: string;
  readonly query: string;
  readonly count: number;
  readonly fetch?: CatalogFetch;
  readonly signal?: AbortSignal;
}): Promise<CatalogWebResult[]> {
  const search = getCatalogSpec(connectorId).web_search;
  if (!search) throw new CatalogLiveError("provider", undefined, "这个服务不做网页搜索");
  // Every catalog search service is reached with the account's key; without one nothing is sent.
  if (!input.token) throw new CatalogLiveError("needs_auth", undefined, "先连上这个服务的账号");
  const fetchImpl = input.fetch ?? globalThis.fetch.bind(globalThis);
  const http = createCatalogHttp(fetchImpl, () => new Date(), input.signal);
  // The service's own limit, when its API has one; otherwise the count asked. What it answers is returned as it is.
  const asked = Math.max(1, Math.trunc(input.count)), count = search.max_results === undefined ? asked : Math.min(search.max_results, asked);
  const request = search.request(tokenContext(input.token), { q: input.query, count });
  const result = await http.json(request);
  return search.read(result.json).slice(0, count);
}
