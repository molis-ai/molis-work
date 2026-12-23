import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dispatchFunctionsHttpRoute } from "./judgment-rules-http/routes.js";
import { dispatchNativePluginJsonHttp } from "./native-plugin-http.js";

interface FunctionsHttpOptions {
  readonly actions: BoundActionClient;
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
      try { return await dispatchFunctionsHttpRoute(options.actions, input); }
      catch (error) {
        if (error instanceof ActionError && error.text_key) return localizeActionErrorResponse(error);
        throw error;
      }
    },
  });
}
