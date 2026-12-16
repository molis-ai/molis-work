import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionView, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectoryListSource, type DirectoryList, type DirectoryListInput, type DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RunningPluginText, RunningRelease } from "./running-plugin-text.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson } from "./web-http.js";
import { responseAbortSignal } from "./web-entry-actions.js";

/** One plugin's part of the directory as the page draws it: words resolved, or that it could not be read just now. */
export type WorkbenchDirectoryGroup = { readonly plugin: string; readonly sections: ReadonlyArray<{ readonly title?: string; readonly rows: readonly DirectoryListRow[] }>; readonly more: number }
  | { readonly plugin: string; readonly unreadable: true };

const ownerOf = (view: ActionView) => view.provider.plugin_id ?? view.provider.provider_id;

/**
 * The rows of the plugins whose pages are in front (decision 104). The page names them; each is asked through the directory of
 * actions as the person, so a plugin turned off or no longer granted simply has no group, and one that fails leaves the others be.
 */
export async function handleWorkbenchDirectoryHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: (signal: AbortSignal) => BoundActionClient,
  running: (release: RunningRelease) => Promise<RunningPluginText | null>): Promise<boolean> {
  if (url.pathname !== "/api/directory/list") return false;
  if (request.method !== "POST") { sendJson(response, 405, { error: "请求方法不受支持" }); return true; }
  try {
    const body = await readBody(request), signal = responseAbortSignal(response), client = actions(signal);
    const asked = Array.isArray(body.plugins) ? body.plugins.filter((id): id is string => typeof id === "string") : [];
    const limit = typeof body.limit === "number" && Number.isSafeInteger(body.limit) && body.limit > 0 ? body.limit : 60;
    const sources = (await client.discover()).filter(view => isDirectoryListSource(view.action) && view.availability.available && asked.includes(ownerOf(view)));
    const groups = await Promise.all(sources.map(async (view): Promise<WorkbenchDirectoryGroup> => {
      const plugin = ownerOf(view);
      try {
        const list = await client.invoke<DirectoryListInput, DirectoryList>({ capability_id: view.capability_id, provider_id: view.provider.provider_id, operation: view.operation, action: view.action }, { limit });
        return { plugin, more: list.more, sections: await wordsOf(view, list, running) };
      } catch (error) {
        if (signal.aborted) throw error;
        if (!(error instanceof ActionError)) throw error;
        return { plugin, unreadable: true };
      }
    }));
    sendJson(response, 200, { groups: asked.flatMap(id => groups.find(group => group.plugin === id) ?? []) });
  } catch (error) {
    const failure = actionErrorResponse(error);
    if (!response.destroyed) sendJson(response, failure.status, failure.body);
  }
  return true;
}

/** A section named in the plugin's own words is read from the release that is running, in the page's language. */
async function wordsOf(view: ActionView, list: DirectoryList, running: (release: RunningRelease) => Promise<RunningPluginText | null>) {
  const named = list.sections.some(section => section.title_text), id = view.provider.plugin_id;
  const release = named && id ? await running({ plugin_id: id, ...(view.provider.plugin_install_id ? { install_id: view.provider.plugin_install_id } : {}) }) : null;
  const resolve = release && directoryWordResolver(release.reader);
  return list.sections.map(({ title, title_text, rows }) => {
    const ref = resolve && title_text && tryOwnedTextRef(title_text, pluginTextOwner(release!.manifest));
    const words = title ?? (ref ? "key" in ref ? resolve(ref, "") : ref.literal : "");
    return { ...(words ? { title: words } : {}), rows };
  });
}
