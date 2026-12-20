import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installActions } from "./actions.js";
import { installAsks } from "./asks.js";
import { installEditor } from "./editor.js";
import { installDrop, stopImport } from "./importing.js";
import { bindRows, load, reload } from "./list.js";
import { installManage } from "./manage.js";
import { cogniaPage, noticeFailure, q } from "./page.js";
import { fold, openMaterial } from "./reading.js";
import { mountCogniaWorkbench } from "./workbench.js";
import type { CogniaClientHost } from "./types.js";

/**
 * Cognia's page in the workbench: the library list, whose search box also asks the model; the sheet a material or a draft is read
 * and written on; and the dialogs that bring in a folder and keep the domains and sources. The Host answers every request through
 * the plugin's library routes; the page keeps only what it shows.
 */
export function cogniaClient(host: CogniaClientHost): void {
  const { root } = host;
  mountCogniaWorkbench(root);
  const page = cogniaPage(host, root);
  const open = (id: string) => void openMaterial(page, id).catch((error: unknown) => noticeFailure(page, error, { retry: () => open(id) }));
  bindRows(page, open);
  installActions(page);
  installEditor(page);
  installManage(page);
  installDrop(page);

  // The workbench directory also lists materials outside this page's filters and loaded rows.
  root.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: unknown; intent?: string; quiet?: boolean }>).detail;
    const id = detail?.itemId;
    if (id === null) {
      // Returning from settings restores the pane, which may have its own reader open.
      if (detail.intent !== "restore" && !page.dialog.open) fold(page);
      return;
    }
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    if (page.dialog.open) return;
    if (!page.opening && !page.editing && page.cur?.material.id === id && page.fixedRevision === undefined && root.dataset.expanded === "true") return;
    void openMaterial(page, id, undefined, { quiet: detail.quiet }).catch((error: unknown) => {
      const status = statusOf(error);
      if (status === 403 || status === 404) {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      }
      if (!detail.quiet || status !== 404) noticeFailure(page, error);
    });
  }, { signal: host.scope.signal });

  if (host.onRefresh) host.scope.own(host.onRefresh(async ({ signal }) => {
    const open = page.cur;
    await load(page, signal);
    // What is being written, or read in a fixed version, is left as it is.
    if (!open || signal.aborted || page.cur !== open || page.opening || page.editing || page.fixedRevision !== undefined) return;
    try { await openMaterial(page, open.material.id, undefined, { refresh: signal }); }
    catch (error) {
      if (page.cur === open && !page.opening && !signal.aborted && !page.editing && statusOf(error) === 404) fold(page);
      else throw error;
    }
  }));
  const modelReady = () => void reload(page);
  document.addEventListener("molis-work:model-ready", modelReady);
  host.scope.own(() => {
    document.removeEventListener("molis-work:model-ready", modelReady);
    clearTimeout(page.timer);
    page.editing?.kept.stop();
  });
  page.dialog.addEventListener("close", () => stopImport(page));
  // A menu left open closes with the next press anywhere else.
  root.addEventListener("pointerdown", event => {
    const menu = q<HTMLDetailsElement>(page, "[data-cognia-more]");
    if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
  });
  void reload(page);
  installAsks(page);
}
