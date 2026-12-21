import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebSearchSettingsView } from "@molis-ai/molis-work-contracts/services/web-search";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";
import { webSearchActions } from "./web-search-actions.js";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { responseAbortSignal } from "./web-entry-actions.js";

/**
 * 设置 › 网页搜索 (specs/assistant-service-connections §13.7 ②B): the page's facts and its one change, both through the actions as the
 * person — `connectors.web_search.sources@1` to draw it, `connectors.web_search.default.set@1` to pick another default. The page names
 * only the source; which sources there are and whether one can be the default is the action's to say.
 */
const DEFAULT_PATH = "/api/settings/web-search/default";

export async function webSearchSettingsView(host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects): Promise<WebSearchSettingsView | undefined> {
  return await bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS).invoke(webSearchActions.sources, {}) as WebSearchSettingsView;
}

export async function handleWebSearchSettingsHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, accountCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== DEFAULT_PATH) return false;
  if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  if ([...url.searchParams.keys()].length) { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Unexpected web search parameters", { text_key: "common.error.invalid" })); return true; }
  try {
    const { assertCurrent } = authorizationSettingsControl(request, response, host, accountCurrent);
    assertCurrent();
    const body = await readLocalWebBody(request, 1_024);
    // The name is checked here: a name the action does not take would otherwise be dropped. The action checks the value.
    if (Object.keys(body).join() !== "source_id") { sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid web search source request", { text_key: "common.error.invalid" })); return true; }
    const actions = bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS, { assertCurrent, signal: responseAbortSignal(response) });
    sendJson(response, 200, await actions.invoke(webSearchActions.set_default, body));
  } catch (error) { sendLocalWebRefusal(response, error); }
  return true;
}
