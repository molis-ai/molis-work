import { messageOf, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PptPage } from "./types.js";

import { openDeck } from "./record-commands.js";

/** Record selection and model controls have their own intent. Stored data changes arrive on the page's refresh port. */
export function installEvents(page: PptPage): void {
  const { host, s } = page;
  const { signal } = host.scope;
  if (host.onRefresh) host.scope.own(host.onRefresh(event => page.refresh(event)));
  let selection: AbortController | undefined;
  // Opening a selected deck is a command like a row click: it holds the editor busy for its whole length.
  let holding: AbortController | undefined;
  page.el.bench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; intent?: string; quiet?: boolean }>).detail;
    if (detail?.itemId === undefined) return;
    selection?.abort();
    const id = detail.itemId;
    if (id === null) {
      if (s.selected && s.editRev === s.savedRev && !s.saveError && !s.saveRun) page.closeEditor();
      return;
    }
    if (typeof id !== "string" || !id || s.selected?.id === id) return;
    // A deck the list shows is the platform's row selection, as a click on it. Once the list has read its page, a deck beyond it
    // is opened here, held busy like a row click.
    const row = () => page.el.list.querySelector(`[data-ppt-id="${CSS.escape(id)}"]`);
    if (row()) return;
    const mine = selection = new AbortController();
    const current = AbortSignal.any([signal, mine.signal]);
    void s.directory.read(async () => {}).then(() => {
      if (current.aborted || row() || s.selected?.id === id) return;
      // A click command already running keeps its own hold.
      if (!s.busy || holding) { holding = mine; page.setBusy(true); }
      return openDeck(page, id, current).catch((error: unknown) => {
        if (current.aborted) return;
        if (!(detail.quiet || detail.intent === "restore") || statusOf(error) !== 404) page.showNote(messageOf(error), true);
      }).finally(() => {
        if (holding !== mine) return;
        holding = undefined;
        if (!signal.aborted) page.setBusy(false);
      });
    });
  }, { signal });
  document.addEventListener("molis-work:model-ready", () => {
    void host.actionAvailability({ capability_id: "ppt.outline_ai", version: 1 }).then(ai => {
      if (signal.aborted) return;
      s.aiAvailable = ai.available;
      s.aiUnavailableReason = ai.available ? "" : ai.reason;
      page.paintOutlineModes();
    }).catch((error: unknown) => { if (!signal.aborted) page.showNote(messageOf(error), true); });
  }, { signal });
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && (s.saveError || s.editRev > s.savedRev)) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, { signal });
}
