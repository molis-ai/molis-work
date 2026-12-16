import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONSENT_PERMISSIONS, pluginConsentActions } from "./installed-plugin-consent-actions.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { localWebActionContext } from "./local-web-actions.js";
import { pluginConsentSettingsDoor } from "./settings-entry-doors.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import type { WebRequestContext } from "./web-route-table.js";

/** The Host settings transport has already passed the shared local control guard. It dispatches only these original actions: the person's agreements. */
export async function handlePluginConsentSettingsHttp({ request, response, url, localHost }: WebRequestContext, project?: LocalHostProjectReference): Promise<boolean> {
  const definition = (url.pathname === "/api/settings/plugin-consents/list" ? pluginConsentActions.list
    : url.pathname === "/api/settings/plugin-consents/revoke" ? pluginConsentActions.revoke
    : url.pathname === "/api/settings/plugin-consents/grant-default-source" ? pluginConsentActions.grantDefaultSource : undefined);
  if (request.method !== "POST" || !definition) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Settings request ended", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel); response.once("close", disconnected);
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot manage personal consent", { text_key: "common.error.forbidden" });
    if (project) throw new ActionError("actions.forbidden", "Plugin consent settings cannot be scoped to a project", { text_key: "common.error.forbidden" });
    const input = await readLocalWebBody(request);
    const caller = await localWebActionContext(localHost, project, PLUGIN_CONSENT_PERMISSIONS, controller.signal);
    const result = await pluginConsentSettingsDoor.enter(caller, null, entry => localHost.homeActionClient().invoke(entry, definition, input));
    sendLocalWebJson(response, 200, result);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
  return true;
}
