import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { automationRecommendationActions as actions } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { invokeAutomationRecommendation } from "./automation-recommendations.js";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
import type { ProjectRequestContext } from "./web-project-context.js";
import type { AutomationOfferHooks } from "./automation-proactive.js";

/**
 * The project's suggestions as the page asks for them (the report, a preference, saving it), and — only from a project page that has the
 * Assistant (`assistant`) — the Assistant's own look (`/offer`) and the person's switch for it (`/offers`).
 */
export async function handleAutomationRecommendationsHttp(context: ProjectRequestContext, assistant?: AutomationOfferHooks): Promise<boolean> {
  const { request, response, url, hostReference, localHost: host, serverOptions } = context;
  const root = "/api/automation/recommendations";
  const paths: Record<string, { method: string; definition: ActionDefinition<never, unknown>; scan: boolean }> = {
    [root]: { method: "GET", definition: actions.scan as ActionDefinition<never, unknown>, scan: true },
    [root + "/preference"]: { method: "POST", definition: actions.preference as ActionDefinition<never, unknown>, scan: false },
    [root + "/save"]: { method: "POST", definition: actions.save as ActionDefinition<never, unknown>, scan: false },
    ...(assistant ? { [root + "/offer"]: { method: "POST", definition: actions.offer as ActionDefinition<never, unknown>, scan: true } } : {}),
  };
  const offers = url.pathname === root + "/offers";
  const route = offers ? { method: request.method === "POST" ? "POST" : "GET", definition: (request.method === "POST" ? actions.setOffers : actions.offers) as ActionDefinition<never, unknown>, scan: false }
    : Object.hasOwn(paths, url.pathname) ? paths[url.pathname]! : undefined;
  if (!route) return false;
  const control = authorizationSettingsControl(request, response, host, serverOptions.assertAccountCurrent);
  try {
    control.assertCurrent();
    if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Project page required for suggestions", { text_key: "workbench.automation.error.entry-required" });
    if (request.method !== route.method) { sendMethodNotAllowed(response, [route.method]); return true; }
    if (!serverOptions.homeDirectory || !context.options.project) throw new ActionError("actions.missing", "Project selection required", { text_key: "workbench.authorization.error.project-required" });
    const input = route.method === "GET" || route.definition === actions.offer ? {} : await readLocalWebBody(request);
    const entry = await host.automationRecommendationEntry(hostReference, route.scan, assistant);
    const result = await invokeAutomationRecommendation({ host: { actionClient: host.projectCatalogActions.passiveClient, homeActionClient: () => host.homeActionClient() },
      request, reference: hostReference, entry, assertCurrent: control.assertCurrent }, route.definition, input as never);
    control.assertCurrent();
    sendLocalWebJson(response, 200, result);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}
