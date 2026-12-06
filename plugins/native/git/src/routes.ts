import type { PluginRouteBinding, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { gitActions } from "./action-definitions.js";

type InputOf<T> = T extends ActionDefinition<infer Input, unknown> ? Input : never;

/** The folder a page read names (page state), or none for the project's output. */
const named = (request: { query?: Record<string, string | undefined> }) => request.query?.workspace_id ? { workspace_id: request.query.workspace_id } : {};
const page = (query: Record<string, string | undefined>) => ({
  ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
  ...(query.page_size !== undefined ? { page_size: Number(query.page_size) } : {}),
});

export function gitRoutes(context: PluginStartContext): PluginRouteBinding[] {
  return [bindPluginActionRoute(context, gitActions.state, request => ({ ...named(request), ...page(request.query),
      ...(request.query.part === "selection" ? { part: "selection" as const } : {}) })),
    bindPluginActionRoute(context, gitActions.results, request => ({ ...named(request), ...page(request.query),
      ...(request.query.review_id !== undefined ? { review_id: request.query.review_id } : {}) })),
    bindPluginActionRoute(context, gitActions.selectDiff, request => request.body as InputOf<typeof gitActions.selectDiff>),
    bindPluginActionRoute(context, gitActions.prepareIndex, request => request.body as InputOf<typeof gitActions.prepareIndex>),
    bindPluginActionRoute(context, gitActions.saveResult, request => request.body as InputOf<typeof gitActions.saveResult>),
    // Source control: the repository's state, whether a PR can be opened, the operations asked for, and a new one.
    bindPluginActionRoute(context, gitActions.summary, named),
    bindPluginActionRoute(context, gitActions.prSupport, named),
    bindPluginActionRoute(context, gitActions.conflict, request => ({ path: String(request.query?.path ?? ""), ...named(request) })),
    bindPluginActionRoute(context, gitActions.operations, request => ({ ...named(request), ...page(request.query),
      ...(request.query.operation_id !== undefined ? { operation_id: request.query.operation_id } : {}) })),
    bindPluginActionRoute(context, gitActions.prepareOperation, request => request.body as InputOf<typeof gitActions.prepareOperation>)];
}
