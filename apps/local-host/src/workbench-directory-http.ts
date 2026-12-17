import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionView, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectoryListSource, type DirectoryList, type DirectoryListInput, type DirectoryListRow } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { actionErrorResponse, directoryList } from "@molis-ai/molis-work-plugin-sdk";
import { platformSurface } from "@molis-ai/molis-work-ui-host";
import { hostLog } from "./host-log.js";
import { pluginTextOwner, tryOwnedTextRef } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RunningPluginText, RunningRelease } from "./running-plugin-text.js";
import { directoryWordResolver } from "./ui-text-provider.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson } from "./web-http.js";
import { responseAbortSignal } from "./web-entry-actions.js";

/** One plugin's part of the directory as the page draws it: words resolved, or that it could not be read just now. */
export type WorkbenchDirectoryGroup = { readonly plugin: string; readonly sections: ReadonlyArray<{ readonly title?: string; readonly rows: readonly DirectoryListRow[] }>; readonly more: number }
  | { readonly plugin: string; readonly unreadable: true };

const ROOM = 200;
const ownerOf = (view: ActionView) => view.provider.plugin_id ?? view.provider.provider_id;
/** A page the shell draws itself is named by its surface id; its rows come from the platform provider behind it. */
const providerOf = (surface: string) => platformSurface(surface)?.provider_id ?? surface;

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
    const asked = new Map((Array.isArray(body.plugins) ? body.plugins.filter((id): id is string => typeof id === "string") : []).map(id => [providerOf(id), id]));
    // The directory has room for a few screens of rows; whatever a plugin answers is kept to it, the rest counted.
    const limit = typeof body.limit === "number" && Number.isSafeInteger(body.limit) && body.limit > 0 ? Math.min(body.limit, ROOM) : ROOM;
    const sources = (await client.discover()).filter(view => isDirectoryListSource(view.action) && view.availability.available && asked.has(ownerOf(view)));
    const groups = await Promise.all(sources.map(async (view): Promise<WorkbenchDirectoryGroup> => {
      const plugin = asked.get(ownerOf(view))!;
      try {
        const answer = await client.invoke<DirectoryListInput, DirectoryList>({ capability_id: view.capability_id, provider_id: view.provider.provider_id, operation: view.operation, action: view.action }, { limit });
        const list = directoryList(answer.sections, limit);
        return { plugin, more: answer.more + list.more, sections: await wordsOf(view, list, running) };
      } catch (error) {
        if (signal.aborted) throw error;
        // One plugin that fails leaves the others be: its group says it could not be read, with a way to try again.
        if (!(error instanceof ActionError)) hostLog.warn("plugins", "directory_list_failed", error, { plugin_id: plugin });
        return { plugin, unreadable: true };
      }
    }));
    sendJson(response, 200, { groups: [...asked.values()].flatMap(id => groups.find(group => group.plugin === id) ?? []) });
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
