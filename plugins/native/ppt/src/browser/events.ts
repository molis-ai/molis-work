import { openDeck } from "./record-commands.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Ppt, PptPage } from "./types.js";

interface PlacementChange { mode?: string; from?: { kind?: string; id?: string }; to?: { kind?: string } }

/** What the rest of the workbench says to this page: a deck moved or copied from the placement bar, a model becoming ready, the tab closing. */
export function installEvents(page: PptPage): void {
  const { s } = page;
  let selection = 0;
  page.host.root?.addEventListener("molis-work:select-item", event => {
    const id = (event as CustomEvent<{ itemId?: string | null }>).detail?.itemId;
    if (id === undefined) return;
    const intent = ++selection;
    if (!id || s.records.some(record => record.id === id)) return;
    event.preventDefault();
    const editor = s.editorSeq;
    const current = () => page.host.scope.alive && selection === intent && s.editorSeq === editor;
    void openDeck(page, id, current).catch(error => { if (current()) page.showNote(messageOf(error), true); });
  }, { signal: page.host.scope.signal });
  const off = page.host.onRefresh?.(async ({ target, signal }) => {
    if (signal.aborted || (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:directory"))) return;
    const open = s.selected;
    await page.loadList(signal);
    if (signal.aborted || !open || open !== s.selected || (target?.subjects?.length && !target.subjects.some(subject => subject.kind === "presentation" && subject.id === open.id))) return;
    if (s.busy || s.saveRun || s.saveError || s.editRev !== s.savedRev) return;
    let record = s.records.find(item => item.id === open.id);
    if (!record && s.nextCursor) {
      try { record = (await page.request<{ presentation: Ppt }>("GET", page.api + "/" + encodeURIComponent(open.id), undefined, signal)).presentation; }
      catch (error) { if ((error as { code?: string }).code !== "ppt.not_found") throw error; }
    }
    if (signal.aborted || s.selected !== open || s.busy || s.saveRun || s.saveError || s.editRev !== s.savedRev) return;
    if (!record) page.closeEditor();
    else if (record.version > open.version) page.fillEditor(record);
  });
  if (off) page.host.scope.own(off);
  const reload = () => void page.loadList().catch((error: unknown) => page.showNote(messageOf(error), true));
  // Moved or copied from the placement bar: this list changed; a deck moved away is no longer here to edit.
  window.addEventListener("molis:placement-changed", (event) => {
    const detail: PlacementChange = (event as CustomEvent<PlacementChange | null>).detail || {};
    if (![detail.from && detail.from.kind, detail.to && detail.to.kind].includes("presentation")) return;
    if (detail.mode === "move" && detail.from && s.selected && s.selected.id === detail.from.id) page.closeEditor();
    reload();
  });
  document.addEventListener("molis-work:model-ready", reload);
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && (s.saveError || s.editRev > s.savedRev)) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}
