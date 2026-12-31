import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { PLUGIN_STUDIO_READ_PERMISSION, PLUGIN_STUDIO_RUN_PERMISSION } from "@molis-ai/molis-work-plugin-studio";
import { localWebActionContext } from "../local-web-actions.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import type { MolisWorkLocalHost } from "../project-host.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "../web-http.js";
import { studioSandboxPreviewHandle } from "./sandbox.js";

const ROUTE = /^\/api\/plugin-studio\/sandbox-copy\/([^/]+)\/(told|look)$/u;

/**
 * What trying a build in the installed one's place told, with what the entries say, and the build shown on a copy of one space
 * (S-studio-sandbox-contained). Both are of the person's own data, so they are no action: no answer an Agent, a workflow or an outside tool
 * gets has any of it or an address to it. Only the person's own page is answered here.
 *
 * Both are posts, though one only reads: a read is answered to any program of this computer that asks, a post to a page of the person's session.
 *
 * - `POST /api/plugin-studio/sandbox-copy/<build_uuid>/told`: the last try, 404 when there is none.
 * - `POST /api/plugin-studio/sandbox-copy/<build_uuid>/look` `{ partition_id }`: a copy made now, and the address of its page.
 */
export async function handlePluginStudioCopyHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string | undefined, localHost: MolisWorkLocalHost): Promise<boolean> {
  const match = ROUTE.exec(url.pathname), look = match?.[2] === "look";
  if (!match || !isUuid(match[1]) || request.method !== "POST") return false;
  const abort = requestAbortSignal(request, response, new ActionError("actions.cancelled", "The page went away", { text_key: "common.error.cancelled" }));
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot read what the Studio tried", { text_key: "common.error.forbidden" });
    const caller = await localWebActionContext(localHost, undefined, look ? [PLUGIN_STUDIO_RUN_PERMISSION] : [PLUGIN_STUDIO_READ_PERMISSION], abort.signal);
    if (!isDirectPerson(caller)) throw new ActionError("actions.forbidden", "Only the person reads what is in the copy", { text_key: "common.error.forbidden" });
    const sandbox = home === undefined ? undefined : studioSandboxPreviewHandle(home), body = await readLocalWebBody(request);
    if (look && typeof body.partition_id !== "string") throw new ActionError("actions.input_invalid", "A copy is of one space", { text_key: "common.error.invalid" });
    const answer = look ? await sandbox?.lookAtCopy(match[1], body.partition_id as string, abort.signal) : sandbox?.readRehearsal(match[1]);
    if (!answer) throw new ActionError("actions.missing", "This build was not tried on a copy", { text_key: "common.error.not-found" });
    response.setHeader("cache-control", "no-store");
    sendLocalWebJson(response, 200, answer);
  } catch (error) { sendLocalWebRefusal(response, error); }
  finally { abort.dispose(); }
  return true;
}
