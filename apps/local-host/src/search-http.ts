import type { IncomingMessage, ServerResponse } from "node:http";
import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { searchActions, type SearchOpenRequest, type SearchQueryRequest, type SearchReferencesRequest, type SearchScope } from "@molis-ai/molis-work-contracts/services/search";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";
import { responseAbortSignal } from "./web-entry-actions.js";

/**
 * Workbench transport for the system search; the bound client carries the local person's own authority and project. A
 * question card's reference field searches through `references` (T2): the action takes only the kinds and words asked.
 */
export async function handleSearchHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: (signal: AbortSignal) => BoundActionClient): Promise<boolean> {
  const routes: Record<string, "query" | "open" | "status" | "references"> = { "/api/search/query": "query", "/api/search/open": "open", "/api/search/status": "status", "/api/search/references": "references" };
  const route = routes[url.pathname];
  if (!route) return false;
  if (request.method !== (route === "status" ? "GET" : "POST")) { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  try {
    const client = actions(responseAbortSignal(response));
    if (route === "status") {
      const scope = url.searchParams.get("scope");
      sendJson(response, 200, await client.invoke(searchActions.status, scope ? { scope: scope as SearchScope } : {}));
    } else if (route === "references") {
      const { kinds, query, limit } = await readBody(request);
      sendJson(response, 200, await client.invoke(searchActions.references, { kinds, query, ...(limit === undefined ? {} : { limit }) } as SearchReferencesRequest));
    } else if (route === "open") {
      sendJson(response, 200, await client.invoke(searchActions.open, await readBody(request) as unknown as SearchOpenRequest));
    } else {
      sendJson(response, 200, await client.invoke(searchActions.query, await readBody(request) as unknown as SearchQueryRequest));
    }
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    if (!response.destroyed) writeLocalJson(response, failure.status, failure.body);
  }
  return true;
}
