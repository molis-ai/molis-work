import { openTable } from "./record-commands.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Dataset, DatasetPage } from "./types.js";

interface PlacementChange { mode?: string; from?: { kind?: string; id?: string }; to?: { kind?: string } }

/** What the rest of the workbench says to this page: a table moved or copied from the placement bar, a model becoming ready, the tab closing. */
export function installEvents(page: DatasetPage): void {
  const { s, scope } = page;
  const options = { signal: scope.signal };
  let selection = 0;
  page.host.root?.addEventListener("molis-work:select-item", event => {
    const id = (event as CustomEvent<{ itemId?: string | null }>).detail?.itemId;
    if (id === undefined) return;
    const intent = ++selection;
    if (!id || s.records.some(record => record.id === id)) return;
    event.preventDefault();
    const editor = s.editorSeq;
    const current = () => page.host.scope.alive && selection === intent && s.editorSeq === editor;
    void openTable(page, id, current).catch(error => { if (current()) page.showNote(messageOf(error), true); });
  }, { signal: page.host.scope.signal });
  const off = page.host.onRefresh?.(async ({ target, signal }) => {
    if (signal.aborted || (target?.topics && !target.topics.some(topic => topic === "self" || topic === "view:directory"))) return;
    const open = s.selected;
    await page.loadList(signal);
    if (signal.aborted || !open || open !== s.selected || (target?.subjects?.length && !target.subjects.some(subject => subject.kind === "dataset" && subject.id === open.id))) return;
    const summary = s.records.find(item => item.id === open.id);
    const clean = () => s.selected === open && !s.busy && !s.saveRun && !s.saveError && s.editRev === s.savedRev;
    if (!summary && !s.nextCursor) { if (clean()) page.closeEditor(); return; }
    if (clean() && summary?.version !== open.version) {
      let record: Dataset;
      try { record = (await page.request<{ dataset: Dataset }>("GET", page.api + "/" + encodeURIComponent(open.id), undefined, signal)).dataset; }
      catch (error) {
        if ((error as { code?: string }).code !== "dataset.not_found") throw error;
        if (!signal.aborted && clean()) page.closeEditor();
        return;
      }
      if (signal.aborted || !clean()) return;
      if (record.version > open.version) { await page.fillEditor(record, signal); return; }
    }
    await page.loadVersions(open.id, signal);
  });
  if (off) scope.own(off);
  const reload = () => void page.loadList().catch((error: unknown) => page.showNote(messageOf(error), true));
  // Moved or copied from the placement bar: this list changed; a table moved away is no longer here to edit.
  window.addEventListener("molis:placement-changed", (event) => {
    const detail: PlacementChange = (event as CustomEvent<PlacementChange | null>).detail || {};
    if (![detail.from && detail.from.kind, detail.to && detail.to.kind].includes("dataset")) return;
    if (detail.mode === "move" && detail.from && s.selected && s.selected.id === detail.from.id) page.closeEditor();
    reload();
  }, options);
  document.addEventListener("molis-work:model-ready", reload, options);
  window.addEventListener("beforeunload", (event) => {
    if (s.selected && (s.saveError || s.editRev > s.savedRev)) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, options);
}
