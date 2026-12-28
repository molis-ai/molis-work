import { bindContext } from "./context.js";
import { bindDocument, unwatchSave } from "./document.js";
import { bindEvents, bindLanding } from "./events.js";
import { bindImport, mountPagesWorkbench, renderPagesComments } from "./workbench.js";
import { createPage } from "./page.js";
import type { PagesEditorApi, PagesHost } from "./dom.js";

const uiText = globalThis.t;

/** Both the editor and comments mount only inside this frame. */
export function pagesClient(host: PagesHost, Editor: PagesEditorApi) {
  if (host.side) {
    host.root.innerHTML = renderPagesComments();
    Editor.mountComments({ messages: host.messages, translate: uiText.text, projectId: host.projectId, pluginRoute: (path) => host.pluginRoute(path),
      onRefresh: host.onRefresh, mountPluginClient: host.mountPluginClient, drafts: host.drafts });
    return;
  }
  mountPagesWorkbench(host.root);
  const page = createPage(host, Editor);
  if (host.realtime) page.els("[data-pages-team-control]").forEach(element => { element.hidden = false; });
  page.lifetime = host.mountPluginClient?.(page.bench);
  page.lifetime?.own(() => {
    ++page.selectionSeq;
    ++page.editorEpoch;
    clearTimeout(page.saveTimer);
    page.saveTimer = 0;
    page.closeRoom?.();
    unwatchSave(page);
    if (page.editor) Editor.destroy(page.editor);
    page.editor = null;
  });
  bindContext(page);
  bindLanding(page);
  bindDocument(page);
  bindImport(page);
  bindEvents(page);
  return page;
}
