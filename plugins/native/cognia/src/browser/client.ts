import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { installActions, installAskReturns } from "./actions.js";
import { closeDialog } from "./dialog.js";
import { fold, openMaterial } from "./reading.js";
import { load, reload } from "./list.js";
import { cogniaPage, failure, noticeFailure, q } from "./page.js";
import { installSubmit } from "./submit.js";
import { mountCogniaWorkbench } from "./workbench.js";
import type { CogniaClientHost } from "./types.js";

const SEARCH_DELAY_MS = 220;

/**
 * Cognia's page in the workbench: the library list with its filters and selection, the reader for one material, and the dialog
 * that imports a folder, adds or edits a material, and asks the model. The Host answers every request through the plugin's
 * library routes; the page keeps only what it shows.
 */
export function cogniaClient(host: CogniaClientHost): void {
  const { root } = host;
  mountCogniaWorkbench(root);
  const page = cogniaPage(host, root);
  installSubmit(page);
  installActions(page);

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
    // The edit dialog saves to the material it opened on. A selection must not change it underneath.
    if (page.dialog.open) return;
    if (!page.opening && page.cur?.id === id && page.fixedRevision === undefined && root.dataset.expanded === "true") return;
    void openMaterial(page, id, undefined, { quiet: detail.quiet }).catch((error: unknown) => {
      const status = statusOf(error);
      if (status === 403 || status === 404) {
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      }
      if (!detail.quiet || status !== 404) noticeFailure(page, error);
    });
  }, { signal: host.scope.signal });

  if (host.onRefresh) host.scope.own(host.onRefresh(async ({ signal }) => {
    const material = page.cur;
    await load(page, signal);
    if (!material || signal.aborted || page.cur !== material || page.opening || page.dialog.open || page.fixedRevision !== undefined) return;
    try { await openMaterial(page, material.id, undefined, { refresh: signal }); }
    catch (error) {
      if (page.cur === material && !page.opening && !signal.aborted && !page.dialog.open && statusOf(error) === 404) fold(page);
      else throw error;
    }
  }));
  const modelReady = () => void reload(page);
  document.addEventListener("molis-work:model-ready", modelReady);
  host.scope.own(() => {
    document.removeEventListener("molis-work:model-ready", modelReady);
    clearTimeout(page.timer);
  });

  q<HTMLInputElement>(page, "[data-cognia-search]").addEventListener("input", () => {
    clearTimeout(page.timer);
    page.timer = window.setTimeout(() => void reload(page), SEARCH_DELAY_MS);
  });
  page.dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    void closeDialog(page).catch((error: unknown) => failure(page, error));
  });
  void reload(page);
  installAskReturns(page);
}
