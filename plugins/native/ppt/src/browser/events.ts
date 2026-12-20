import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { PPT_SUBJECT_KIND } from "../contract.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PptPage } from "./types.js";

import { openDeck } from "./record-commands.js";

const uiText = globalThis.t;

/** Record selection and model controls have their own intent. Stored data changes arrive on the page's refresh port. */
export function installEvents(page: PptPage): void {
  const { host, s } = page;
  const { signal } = host.scope;
  if (host.onRefresh) host.scope.own(host.onRefresh(event => page.refresh(event)));
  page.el.bench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; intent?: string; quiet?: boolean }>).detail;
    if (detail?.itemId === undefined) return;
    page.work.unchoose();
    const id = detail.itemId;
    if (id === null) {
      if (s.selected && !page.unsaved() && !s.saveRun) page.closeEditor();
      return;
    }
    if (typeof id !== "string" || !id || s.selected?.id === id) return;
    // A deck the list shows is the platform's row selection, as a click on it. Once the list has read its page, a deck beyond it
    // is opened here.
    const row = () => page.el.list.querySelector(`[data-ppt-id="${CSS.escape(id)}"]`);
    if (row()) return;
    void page.work.choose(async chosen => {
      const current = AbortSignal.any([signal, chosen]);
      await s.directory.read(async () => {});
      if (!current.aborted && !row() && s.selected?.id !== id) await openDeck(page, id, current);
    }).catch((error: unknown) => {
      if (!signal.aborted && (!(detail.quiet || detail.intent === "restore") || statusOf(error) !== 404)) page.showFailure(error);
    });
  }, { signal });
  // Before the bar moves this deck, store what has been typed. A failed save cancels the move.
  window.addEventListener("molis:placement-flush", event => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail?.mode === "move" && detail.object?.kind === PPT_SUBJECT_KIND && s.selected?.id === detail.object.id) detail.settle?.push(page.save());
  }, { signal });
  document.addEventListener("molis-work:model-ready", () => {
    void host.actionAvailability({ capability_id: "ppt.outline_ai" }).then(ai => {
      if (signal.aborted) return;
      s.aiAvailable = ai.available;
      s.aiUnavailableReason = ai.available ? "" : (ai.text_key ? tryUiText(ai.text_key, ai.text_args) : undefined) ?? uiText.text("ppt.outline.no-model");
      page.paintOutlineModes();
    }).catch((error: unknown) => { if (!signal.aborted) page.showFailure(error); });
  }, { signal });
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && page.unsaved()) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, { signal });
}
