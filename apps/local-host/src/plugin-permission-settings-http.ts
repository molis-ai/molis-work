import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { localWebActionContext } from "./local-web-actions.js";
import { homePluginPermissionSettingsDoor } from "./settings-entry-doors.js";
import { PLUGIN_INSTALL_PERMISSIONS, PLUGIN_INSTALL_PROVIDER_ID, pluginInstallActions } from "./plugin-install-actions.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import type { WebRequestContext } from "./web-route-table.js";

const DOOR: Readonly<Record<string, { capability_id: string }>> = {
  "/api/settings/plugin-permissions/list": pluginInstallActions.homeInstalled,
};

/**
 * The Host settings door for the plugins that run as the Home's own instance (BL-700, S-94), shared by every project: what they hold. Installing
 * is the one consent for every declared permission (install means grant), so there is nothing to switch here. A package is installed in a
 * partition (batch 109-3): it is switched off, on and taken off at that partition's settings door, never here. The Host settings transport has
 * already passed the shared local control guard. The person's act has no project, and a plugin's page is refused.
 */
export async function handlePluginPermissionSettingsHttp({ request, response, url, localHost }: WebRequestContext): Promise<boolean> {
  const definition = Object.hasOwn(DOOR, url.pathname) ? DOOR[url.pathname] : undefined;
  if (request.method !== "POST" || !definition) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Permission settings request ended", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel); response.once("close", disconnected);
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot inspect permissions on behalf of the user", { text_key: "workbench.plugin-page.error.permissions" });
    const input = await readLocalWebBody(request);
    const caller = await localWebActionContext(localHost, undefined, PLUGIN_INSTALL_PERMISSIONS, controller.signal);
    const target = { capability_id: definition.capability_id, provider_id: PLUGIN_INSTALL_PROVIDER_ID };
    const result = await homePluginPermissionSettingsDoor.enter(caller, null, entry => localHost.homeActionClient().invoke(entry, target, input));
    sendLocalWebJson(response, 200, result);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally { request.off("aborted", cancel); response.off("close", disconnected); }
  return true;
}
