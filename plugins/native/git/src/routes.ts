import type { PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPluginActionRoute, chunkedJsonRoute } from "@molis-ai/molis-work-plugin-sdk";
import { gitActions } from "./action-definitions.js";

type InputOf<T> = T extends ActionDefinition<infer Input, unknown> ? Input : never;

/** The folder a page read names (page state), or none for the project's output. */
const named = (request: { query?: Record<string, string | undefined> }) => request.query?.workspace_id ? { workspace_id: request.query.workspace_id } : {};
/** A list read's cursor and page size, as the page sent them; the record filters (`review_id`, `operation_id`) come along. */
const paged = (request: { query?: Record<string, string | undefined> }, filter?: "review_id" | "operation_id") => {
  const query = request.query ?? {}, value = filter && query[filter];
  return { ...named(request), ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.page_size !== undefined ? { page_size: Number(query.page_size) } : {}), ...(filter && value !== undefined ? { [filter]: value } : {}) };
};

export function gitRoutes(context: PluginStartContext): PluginRouteBinding[] {
  return [bindPluginActionRoute(context, gitActions.state, request => paged(request)),
    bindPluginActionRoute(context, gitActions.results, request => paged(request, "review_id")),
    bindPluginActionRoute(context, gitActions.selectDiff, request => request.body as InputOf<typeof gitActions.selectDiff>),
    bindPluginActionRoute(context, gitActions.prepareIndex, request => request.body as InputOf<typeof gitActions.prepareIndex>),
    bindPluginActionRoute(context, gitActions.saveResult, request => request.body as InputOf<typeof gitActions.saveResult>),
    // Source control: the repository's state, whether a PR can be opened, the operations asked for, and a new one.
    bindPluginActionRoute(context, gitActions.summary, named),
    bindPluginActionRoute(context, gitActions.prSupport, named),
    bindPluginActionRoute(context, gitActions.conflict, request => ({ path: String(request.query?.path ?? ""), ...named(request) })),
    bindPluginActionRoute(context, gitActions.operations, request => paged(request, "operation_id")),
    chunkedJsonRoute(bindPluginActionRoute(context, gitActions.prepareOperation, request => request.body as InputOf<typeof gitActions.prepareOperation>))];
}
