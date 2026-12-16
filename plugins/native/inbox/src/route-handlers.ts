import { inboxErrors } from "./errors.js";
import type { ActionDefinition, BoundActionClient, ActionSceneBinding, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { inboxActions } from "./actions.js";
import type { InboxPluginRouteHandler, InboxPluginRouteRequest } from "./routes.js";

export interface InboxJudgmentChoice { readonly function_key: string; readonly name: string }
export interface InboxJudgmentSummary {
  readonly name: string | null;
  readonly enabled: boolean;
  readonly available: boolean;
  readonly reason: string | null;
}
export interface InboxJudgmentState { readonly summary?: InboxJudgmentSummary; readonly function_key: string | null; readonly functions: readonly InboxJudgmentChoice[]; readonly binding?: ActionSceneBinding | null; readonly capabilities?: readonly ActionView[] }
export interface InboxRouteHandlerPorts {
  actions: BoundActionClient;
}

function pageRequest(query: URLSearchParams): PageRequest {
  return { cursor: query.get("cursor"), ...(query.has("page_size") && { page_size: Number(query.get("page_size")) }) };
}

/** HTTP adapts presentation and path parameters; validation and business work belong to actions. */
export function createInboxRouteHandlers(options: InboxRouteHandlerPorts): Record<string, InboxPluginRouteHandler> {
  const run = async <I, O>(definition: ActionDefinition<I, O>, input: I) => {
    const body = await options.actions.invoke(definition, input);
    return { status: 200, body };
  };
  return {
    "inbox.list": ({ request }) => run(inboxActions.list, pageRequest(request.query)),
    "inbox.entry.status": ({ params, request }) => {
      if (!params.entry_key) throw inboxErrors.entry_not_found("Inbox status route has no entry key", { key: "common.error.not-found" });
      const input: InboxPluginRouteRequest["body"] = { ...request.body, entry_key: params.entry_key };
      return run(inboxActions.setStatus, input);
    },
    "inbox.pages.results": ({ request: { query } }) => run(inboxActions.pagesResults, { ...pageRequest(query),
      ...(query.has("entry_key") && { entry_keys: query.getAll("entry_key") }) }),
    "inbox.pages.generate": ({ request }) => run(inboxActions.generatePages, request.body),
    "inbox.judgment.read": () => run(inboxActions.readJudgment, {}),
    "inbox.judgment.write": ({ request }) => run(inboxActions.writeJudgment, request.body),
    "inbox.judgment.evaluate": ({ request }) => run(inboxActions.evaluateJudgment, request.body),
  };
}
