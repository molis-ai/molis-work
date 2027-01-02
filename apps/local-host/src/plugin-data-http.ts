import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginDataActions } from "@molis-ai/molis-work-contracts/platform/plugin";
import { hostLog } from "@molis-ai/molis-work-host-base";
import type { HostPersonEntry } from "./project-host-ports.js";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { pluginDataFilesFor } from "./plugin-data-export.js";
import { answerPluginRouteStream } from "./plugin-route-operations.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";

const PREFIX = "/api/plugin-trust/data/";

/**
 * The workbench's own door to taking a plugin's data out (S-plugin-data): where there is any, the export with how far it is, and the one fetch of a
 * file that is too large for the Shelf. As the person, whichever project the page is of; a plugin's page is refused. Leaving the page, or stopping
 * the request, stops the export.
 */
export async function handlePluginDataHttp(request: IncomingMessage, response: ServerResponse, url: URL, { localHost, home }: { localHost: HostPersonEntry; home: string | undefined }): Promise<boolean> {
  if (!url.pathname.startsWith(PREFIX)) return false;
  const route = url.pathname.slice(PREFIX.length), abort = requestAbortSignal(request, response, "Plugin data request ended"), { signal } = abort;
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot export plugin data", { text_key: "workbench.plugin-data.error.person-required" });
    const press = Object.freeze({ source: "web" as const, conversation_ref: "web:home", message_ref: `web:${randomUUID()}` });
    const client = bindLocalWebActions(localHost, undefined, LOCAL_OWNER_PERMISSIONS, { signal, user_action: () => press });
    if (request.method === "POST" && route === "places") {
      const { plugin_id } = await readLocalWebBody(request);
      sendLocalWebJson(response, 200, await client.invoke(pluginDataActions.places, { plugin_id: String(plugin_id ?? "") }));
      return true;
    }
    if (request.method === "POST" && route === "export") {
      const input = await readLocalWebBody(request);
      return await answerPluginRouteStream(response, async on_progress => ({ status: 200, body: await client.invoke(pluginDataActions.export, input as never, undefined, { on_progress }) }));
    }
    if (request.method === "GET" && route.startsWith("file/") && home) {
      const files = pluginDataFilesFor(home), id = decodeURIComponent(route.slice("file/".length)), found = files.take(id);
      if (!found) throw new ActionError("actions.missing", "No such export waits here", { text_key: "workbench.plugin-data.error.file-gone" });
      response.writeHead(200, { "content-length": found.size, "content-type": "application/zip", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(found.filename)}`, "cache-control": "no-store", "x-content-type-options": "nosniff" });
      try { await pipeline(createReadStream(found.file), response); } catch (error) {
        // They have not got it whole: it waits once more.
        files.back(id, found);
        if (!request.socket.destroyed) hostLog.warn("plugins", "plugin_data_send_failed", error);
        return true;
      }
      await files.done(found);
      return true;
    }
    throw new ActionError("actions.missing", "Not found", { text_key: "common.error.endpoint-not-found" });
  } catch (error) { if (!response.headersSent) sendLocalWebRefusal(response, error); return true; }
  finally { abort.dispose(); }
}
