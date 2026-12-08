import { inboxErrors } from "./errors.js";
import type { BoundActionClient, ActionSceneBinding, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { inboxActions, type InboxPagesInput, type InboxStatusInput } from "./actions.js";
import type { InboxPluginRouteHandler } from "./routes.js";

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
  const run = async <Input, Output>(definition: import("@molis-ai/molis-work-contracts/platform/actions").ActionDefinition<Input, Output>, input: Input) => {
    const body = await options.actions.invoke(definition, input);
    return { status: 200, body };
  };
  return {
    "inbox.list": ({ request }) => run(inboxActions.list, pageRequest(request.query)),
    "inbox.entry.status": ({ params, request }) => {
      if (!params.entry_key) throw inboxErrors.entry_not_found("Inbox Entry 不存在");
      return run(inboxActions.setStatus, { ...request.body, entry_key: params.entry_key } as InboxStatusInput);
    },
    "inbox.pages.results": ({ request: { query } }) => run(inboxActions.pagesResults, { ...pageRequest(query),
      ...(query.has("entry_key") && { entry_keys: query.getAll("entry_key") }) }),
    "inbox.pages.generate": ({ request }) => run(inboxActions.generatePages, request.body as unknown as InboxPagesInput),
    "inbox.judgment.read": () => run(inboxActions.readJudgment, {}),
    "inbox.judgment.write": ({ request }) => run(inboxActions.writeJudgment, request.body as { function_key: string | null }),
    "inbox.judgment.evaluate": ({ request }) => run(inboxActions.evaluateJudgment, request.body as { entry_keys: string[] }),
  };
}
