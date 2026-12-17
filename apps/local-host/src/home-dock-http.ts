import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type BoundActionClient, type SubjectOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { sendLocalWebRefusal, sendLocalWebJson as sendJson, readLocalWebBody as readBody } from "./web-http.js";
import { parseSceneFunctionKey } from "./judgment-rules-host.js";
import { homeActions } from "./home-actions.js";
import type { HomeOfferExecutionInput } from "./home-offer-actions.js";

export interface HomeDockHttpOptions { actions: BoundActionClient; invalidateWebView(): void }

/** Retains the public URL; configuration and discovery use the same system actions as other callers. */
export async function handleHomeDockJudgmentHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  options: HomeDockHttpOptions): Promise<boolean> {
  if (["/api/home/actions/choices", "/api/home/actions/prepare", "/api/home/actions/execute"].includes(url.pathname) && request.method === "POST") {
    try {
      const body: unknown = await readBody(request);
      const result = url.pathname.endsWith("/choices") ? await options.actions.invoke(homeActions.choices, body as { subject_kind?: string }) : url.pathname.endsWith("/execute")
        ? await options.actions.invoke(homeActions.execute, body as HomeOfferExecutionInput)
        : await options.actions.invoke(homeActions.offers, body as SubjectOffersInput);
      if (url.pathname.endsWith("/execute")) options.invalidateWebView();
      sendJson(response, 200, result);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    }
    return true;
  }
  if (url.pathname !== "/api/home/dock-judgment" || !["GET", "POST"].includes(request.method ?? "")) return false;
  try {
    if (request.method === "POST") {
      const functionKey = parseSceneFunctionKey(await readBody(request));
      if (functionKey === undefined) throw new ActionError("actions.input_invalid", "Expected a published function or an empty selection", { text_key: "workbench.home.error.choose-function" });
      await options.actions.invoke(homeActions.writeJudgment, { function_key: functionKey });
      options.invalidateWebView();
    }
    sendJson(response, 200, await options.actions.invoke(homeActions.readJudgment, {}));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}
