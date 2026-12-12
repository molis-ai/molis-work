import { bindContext } from "./context.js";
import { bindDocument } from "./document.js";
import { bindEvents } from "./events.js";
import { bindImport } from "./import.js";
import { bindLanding } from "./landing.js";
import { createPage } from "./page.js";
import type { PagesHost } from "./types.js";

const uiText = globalThis.t;

/**
 * The Pages workbench client: library, autosave, ProseMirror host. In the side view it mounts the comments panel; in the stage it
 * binds the page the server drew. Listeners are bound in the order the page's parts depend on each other: the context and the
 * landing first, the document and the import dialog before the events that use them.
 */
export function pagesClient(host: PagesHost) {
  const Editor = window.MolisWorkPagesEditor;
  if (host.side) {
    Editor.mountComments({ messages: host.messages, translate: uiText.text, projectId: host.projectId, pluginRoute: (path) => host.pluginRoute(path),
      onRefresh: host.onRefresh, mountPluginClient: host.mountPluginClient, drafts: host.drafts });
    return;
  }
  const page = createPage(host, Editor);
  if (!page) return;
  if (host.realtime) page.els("[data-pages-team-control]").forEach(element => { element.hidden = false; });
  bindContext(page);
  bindLanding(page);
  page.lifetime = host.mountPluginClient?.(page.bench);
  page.lifetime?.signal?.addEventListener("abort", () => page.closeRoom?.(), { once: true });
  bindDocument(page);
  bindImport(page);
  bindEvents(page);
}
