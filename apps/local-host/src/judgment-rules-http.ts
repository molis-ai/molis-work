import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dispatchFunctionsHttpRoute } from "./judgment-rules-http/routes.js";
import { declaredRuleTitle } from "./judgment-rules-host.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";

interface FunctionsHttpOptions {
  readonly actions: BoundActionClient;
  readonly homeDirectory?: string;
}

/** The page shows a plugin's rule under the name its plugin gives it in the page's language. The record keeps its own name. */
function withTitles(body: unknown, home: string): unknown {
  const { functions, function: one } = (body ?? {}) as { functions?: readonly JudgmentRuleRecord[]; function?: JudgmentRuleRecord };
  const titled = (record: JudgmentRuleRecord) => {
    const title = declaredRuleTitle(home, record);
    return title ? { ...record, title } : record;
  };
  return { ...(body as object), ...(functions && { functions: functions.map(titled) }), ...(one && { function: titled(one) }) };
}

export async function handleFunctionsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  options: FunctionsHttpOptions,
): Promise<boolean> {
  return dispatchNativePluginJsonHttp(request, response, url, {
    prefix: "/api/functions",
    async handle(input) {
      try {
        const answer = await dispatchFunctionsHttpRoute(options.actions, input);
        return answer && options.homeDirectory ? { ...answer, body: withTitles(answer.body, options.homeDirectory) } : answer;
      }
      catch (error) {
        if (error instanceof ActionError && error.text_key) return localizeActionErrorResponse(error);
        throw error;
      }
    },
  });
}
